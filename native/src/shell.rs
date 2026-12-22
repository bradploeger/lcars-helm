//! Running in place of explorer.exe.
//!
//! Windows starts the program named in this user's Winlogon "Shell" value at sign-in. Helm puts this small
//! program there, not Helm itself, so that there is always something to fall back on.

use crate::{apps, desk, Fallible};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::time::{Duration, Instant};
use windows::core::{w, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::System::Registry::*;
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::*;

const WINLOGON: PCWSTR = w!(r"Software\Microsoft\Windows NT\CurrentVersion\Winlogon");
const READY: PCWSTR = w!(r"Local\HelmReady");

fn value() -> Option<String> {
    unsafe {
        let mut text = [0u16; 1024];
        let mut size = std::mem::size_of_val(&text) as u32;
        RegGetValueW(HKEY_CURRENT_USER, WINLOGON, w!("Shell"), RRF_RT_REG_SZ, None, Some(text.as_mut_ptr() as _), Some(&mut size)).ok().ok()?;
        Some(String::from_utf16_lossy(&text[..(size as usize / 2).saturating_sub(1)]))
    }
}

fn set_value(text: &str) -> windows::core::Result<()> {
    unsafe {
        let bytes: Vec<u8> = text.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
        RegSetKeyValueW(HKEY_CURRENT_USER, WINLOGON, w!("Shell"), REG_SZ.0, Some(bytes.as_ptr() as _), bytes.len() as u32).ok()
    }
}

pub fn installed() -> bool {
    value().is_some_and(|v| v.to_lowercase().contains("helm-native"))
}

/// Makes `program` (a copy of this one) what Windows starts at sign-in, for this user only.
pub fn install(program: &str) -> Fallible<()> {
    if !std::path::Path::new(program).is_file() {
        return Err(format!("{program} is missing").into());
    }
    if value().is_some() && !installed() {
        return Err("another program already replaces explorer.exe".into());
    }
    Ok(set_value(&format!("\"{program}\" shell"))?)
}

pub fn uninstall() -> Fallible<()> {
    if installed() {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, WINLOGON, w!("Shell")).ok()? };
    }
    Ok(())
}

pub fn explorer_running() -> bool {
    unsafe { FindWindowW(w!("Shell_TrayWnd"), None) }.is_ok()
}

/// Brings up the Windows desktop. Explorer.exe only does that while it is the one named for sign-in,
/// and opens a file window otherwise, so Helm's value steps aside for a moment.
pub fn start_explorer() -> bool {
    if explorer_running() {
        return true;
    }
    let ours = value().filter(|_| installed());
    let _ = uninstall();
    let folder = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let started = Command::new(format!(r"{folder}\explorer.exe")).spawn().is_ok();
    let since = Instant::now();
    while started && !explorer_running() && since.elapsed() < Duration::from_secs(15) {
        std::thread::sleep(Duration::from_millis(200));
    }
    if let Some(ours) = ours {
        let _ = set_value(&ours);
    }
    explorer_running()
}

// ---- At sign-in ----

/// Tells `watch` that Helm is on the screen and working. False when nobody is watching.
pub fn tell_watcher() -> bool {
    unsafe {
        let Ok(ready) = OpenEventW(EVENT_MODIFY_STATE, false, READY) else { return false };
        let _ = SetEvent(ready);
        let _ = CloseHandle(ready);
        true
    }
}

fn helm() -> Option<PathBuf> {
    // This program lives in resources\native, two folders below Helm.exe.
    Some(std::env::current_exe().ok()?.ancestors().nth(3)?.join("Helm.exe"))
}

/// Starts Helm in place of explorer.exe and stays by. If Helm does not come up, or stops twice, explorer.exe
/// gets its place back.
pub fn watch() {
    // The way out when nothing else works: hold Shift while signing in.
    if unsafe { GetAsyncKeyState(VK_SHIFT.0 as i32) } < 0 {
        start_explorer();
        return;
    }
    // Lets the welcome screen go. Explorer.exe does the same.
    for name in [w!("ShellDesktopSwitchEvent"), w!(r"Global\msgina: ShellReadyEvent")] {
        unsafe {
            if let Ok(event) = OpenEventW(EVENT_MODIFY_STATE, false, name) {
                let _ = SetEvent(event);
                let _ = CloseHandle(event);
            }
        }
    }
    // Without this, minimized windows would sit on the screen as small title bars.
    unsafe {
        let mut m = MINIMIZEDMETRICS { cbSize: std::mem::size_of::<MINIMIZEDMETRICS>() as u32, ..Default::default() };
        let size = m.cbSize;
        if SystemParametersInfoW(SPI_GETMINIMIZEDMETRICS, size, Some(&mut m as *mut _ as _), Default::default()).is_ok() {
            m.iArrange = MINIMIZEDMETRICS_ARRANGE(m.iArrange.0 | ARW_HIDE);
            let _ = SystemParametersInfoW(SPI_SETMINIMIZEDMETRICS, size, Some(&mut m as *mut _ as _), Default::default());
        }
    }

    for _ in 0..2 {
        let Some(mut child) = helm().and_then(|p| Command::new(p).arg("--shell").spawn().ok()) else { break };
        if !came_up(&mut child) {
            let _ = child.kill();
            break;
        }
        match child.wait() {
            // Helm stopped because it was asked to, and has already brought up what should come next.
            Ok(status) if status.success() => return,
            _ => desk::restore(),
        }
    }
    desk::restore();
    let _ = uninstall();
    start_explorer();
}

fn came_up(child: &mut Child) -> bool {
    unsafe {
        let Ok(ready) = CreateEventW(None, true, false, READY) else { return false };
        let since = Instant::now();
        let mut up = false;
        while !up && since.elapsed() < Duration::from_secs(45) && matches!(child.try_wait(), Ok(None)) {
            up = WaitForSingleObject(ready, 250) == WAIT_OBJECT_0;
        }
        let _ = CloseHandle(ready);
        up
    }
}

/// Starts the programs that explorer.exe would start at sign-in. Returns how many.
pub fn run_startup_programs() -> usize {
    let mut started = 0;
    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const RUN32: &str = r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved";
    for (root, key, approved) in [(HKEY_LOCAL_MACHINE, RUN, "Run"), (HKEY_LOCAL_MACHINE, RUN32, "Run32"), (HKEY_CURRENT_USER, RUN, "Run")] {
        for (name, command) in values(root, key) {
            if allowed(root, &format!(r"{APPROVED}\{approved}"), &name) {
                let (program, arguments) = split(&command);
                started += apps::execute(&program, &arguments).is_ok() as usize;
            }
        }
    }
    for (root, base) in [(HKEY_LOCAL_MACHINE, "ProgramData"), (HKEY_CURRENT_USER, "APPDATA")] {
        let folder = PathBuf::from(std::env::var_os(base).unwrap_or_default()).join(r"Microsoft\Windows\Start Menu\Programs\Startup");
        for file in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let name = file.file_name().to_string_lossy().into_owned();
            if !name.eq_ignore_ascii_case("desktop.ini") && allowed(root, &format!(r"{APPROVED}\StartupFolder"), &name) {
                started += apps::execute(&file.path().to_string_lossy(), "").is_ok() as usize;
            }
        }
    }
    started
}

/// Text values of a key, with things like %ProgramFiles% filled in.
fn values(root: HKEY, key: &str) -> Vec<(String, String)> {
    let mut found = vec![];
    unsafe {
        let mut open = HKEY::default();
        if RegOpenKeyExW(root, &HSTRING::from(key), None, KEY_READ, &mut open).is_err() {
            return found;
        }
        for i in 0.. {
            let mut name = [0u16; 512];
            let mut n = name.len() as u32;
            if RegEnumValueW(open, i, Some(PWSTR(name.as_mut_ptr())), &mut n, None, None, None, None).is_err() {
                break;
            }
            let mut text = vec![0u16; 4096];
            let mut size = (text.len() * 2) as u32;
            if RegGetValueW(open, None, PCWSTR(name.as_ptr()), RRF_RT_REG_SZ, None, Some(text.as_mut_ptr() as _), Some(&mut size)).is_ok() {
                let end = (size as usize / 2).saturating_sub(1);
                found.push((String::from_utf16_lossy(&name[..n as usize]), String::from_utf16_lossy(&text[..end])));
            }
        }
        let _ = RegCloseKey(open);
    }
    found
}

/// Whether the program is still switched on under Startup apps in Task Manager. An odd first byte means off.
fn allowed(root: HKEY, key: &str, name: &str) -> bool {
    let mut data = [0u8; 64];
    let mut size = data.len() as u32;
    let found = unsafe { RegGetValueW(root, &HSTRING::from(key), &HSTRING::from(name), RRF_RT_REG_BINARY, None, Some(data.as_mut_ptr() as _), Some(&mut size)) };
    found.is_err() || data[0] & 1 == 0
}

/// Splits a command line into the program and the rest.
fn split(command: &str) -> (String, String) {
    let command = command.trim();
    if let Some(rest) = command.strip_prefix('"') {
        let (program, arguments) = rest.split_once('"').unwrap_or((rest, ""));
        return (program.into(), arguments.trim().into());
    }
    // Without quotes, a path with spaces ends at the first .exe.
    let end = command.to_lowercase().find(".exe").map(|i| i + 4).or_else(|| command.find(' ')).unwrap_or(command.len());
    match (command.get(..end), command.get(end..)) {
        (Some(program), Some(arguments)) => (program.into(), arguments.trim().into()),
        _ => (command.into(), String::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::split;

    #[test]
    fn splits_command_lines() {
        for (command, program, arguments) in [
            (r#""C:\Program Files\A\a.exe" /background"#, r"C:\Program Files\A\a.exe", "/background"),
            (r"C:\Program Files\A b\a.exe -x 1", r"C:\Program Files\A b\a.exe", "-x 1"),
            (r"C:\a\B.EXE", r"C:\a\B.EXE", ""),
            ("rundll32 a.dll,b", "rundll32", "a.dll,b"),
        ] {
            assert_eq!(split(command), (program.to_string(), arguments.to_string()));
        }
    }
}
