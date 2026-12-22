//! Windows on the screen, the taskbar, and the space that apps get.

use crate::Fallible;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Duration;
use windows::core::{w, BOOL, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::Threading::*;
use windows::Win32::UI::WindowsAndMessaging::*;

const MONITORINFOF_PRIMARY: u32 = 1;

static HELM: AtomicU32 = AtomicU32::new(0);
static FRAME: AtomicIsize = AtomicIsize::new(0);
static REFIT: AtomicBool = AtomicBool::new(false);
/// The space Helm gives apps, and the one Windows made of it.
static SPACE: Mutex<Option<(RECT, RECT)>> = Mutex::new(None);

fn hwnd(n: isize) -> HWND {
    HWND(n as _)
}

// ---- Watching ----

/// Reports the open windows, the front one and the battery whenever they change.
pub fn watch(helm: u32) {
    if HELM.swap(helm, Relaxed) != 0 {
        return;
    }
    std::thread::spawn(|| {
        let (mut told, mut front, mut known, mut stray) = (String::new(), 0, vec![], HashMap::new());
        loop {
            let windows = open_windows();
            let now = unsafe { GetForegroundWindow() };
            // While Helm itself is in front, the app before it still counts as the one in use.
            if owner(now) != HELM.load(Relaxed) || !windows.iter().any(|w| w.0 == front) {
                front = if windows.iter().any(|w| w.0 == now.0 as isize) { now.0 as isize } else { 0 };
            }
            let list: Vec<_> = windows.iter().map(|(h, title, exe)| json!({ "handle": h, "title": title, "exe": exe })).collect();
            let state = json!({ "event": "state", "windows": list, "front": front, "battery": battery() });
            let text = state.to_string();
            if text != told {
                crate::send(state);
                told = text;
            }
            let all: Vec<isize> = windows.iter().map(|w| w.0).collect();
            let new: Vec<isize> = all.iter().copied().filter(|h| !known.contains(h)).collect();
            keep_space(&all, &new, &mut stray);
            known = all;
            std::thread::sleep(Duration::from_millis(400));
        }
    });
}

/// Handle, title and program of each window a person would call open, the front one first.
fn open_windows() -> Vec<(isize, String, String)> {
    let mut all: Vec<HWND> = vec![];
    unsafe extern "system" fn add(h: HWND, all: LPARAM) -> BOOL {
        (*(all.0 as *mut Vec<HWND>)).push(h);
        true.into()
    }
    let _ = unsafe { EnumWindows(Some(add), LPARAM(&mut all as *mut _ as isize)) };
    all.into_iter().filter(|&h| counts(h)).filter_map(|h| Some((h.0 as isize, title(h)?, program(h)?))).collect()
}

fn counts(h: HWND) -> bool {
    unsafe {
        let style = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
        let mut cloaked = 0u32; // set for windows of another desktop and for sleeping Store apps
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as _, 4);
        let app = style & WS_EX_APPWINDOW.0 != 0;
        let hidden = style & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0;
        let owned = GetWindow(h, GW_OWNER).is_ok_and(|o| !o.is_invalid());
        IsWindowVisible(h).as_bool() && cloaked == 0 && (app || !hidden && !owned) && owner(h) != HELM.load(Relaxed) && !class(h).starts_with("Progman")
    }
}

fn class(h: HWND) -> String {
    let mut text = [0u16; 64];
    let n = unsafe { GetClassNameW(h, &mut text) } as usize;
    String::from_utf16_lossy(&text[..n])
}

fn title(h: HWND) -> Option<String> {
    let mut text = [0u16; 256];
    let n = unsafe { GetWindowTextW(h, &mut text) } as usize;
    (n > 0).then(|| String::from_utf16_lossy(&text[..n]))
}

fn owner(h: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    pid
}

fn program(h: HWND) -> Option<String> {
    let name = program_of(owner(h))?;
    if name != "applicationframehost.exe" {
        return Some(name);
    }
    // Store apps share one program for their frames. The app itself owns a window inside it.
    struct Search(u32, u32);
    unsafe extern "system" fn look(child: HWND, search: LPARAM) -> BOOL {
        let search = &mut *(search.0 as *mut Search);
        let pid = owner(child);
        if pid != search.0 {
            search.1 = pid;
        }
        (pid == search.0).into()
    }
    let mut search = Search(owner(h), 0);
    let _ = unsafe { EnumChildWindows(Some(h), Some(look), LPARAM(&mut search as *mut _ as isize)) };
    program_of(search.1).or(Some(name))
}

fn program_of(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut path = [0u16; 1024];
        let mut n = path.len() as u32;
        let done = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut n);
        let _ = CloseHandle(process);
        done.ok()?;
        Some(String::from_utf16_lossy(&path[..n as usize]).rsplit('\\').next()?.to_lowercase())
    }
}

fn battery() -> Option<u8> {
    let mut status = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut status).ok()? };
    (status.BatteryFlag & 128 == 0 && status.BatteryLifePercent <= 100).then_some(status.BatteryLifePercent)
}

// ---- Acting on windows ----

pub fn show(window: isize) -> Fallible<()> {
    let h = hwnd(window);
    unsafe {
        if !IsWindow(Some(h)).as_bool() {
            return Err("it is not open any more".into());
        }
        if IsIconic(h).as_bool() {
            let _ = ShowWindow(h, SW_RESTORE);
        }
        // Windows only lets the program in front hand over the front, so act as part of it for a moment.
        let (me, front) = (GetCurrentThreadId(), GetWindowThreadProcessId(GetForegroundWindow(), None));
        let joined = front != 0 && front != me && AttachThreadInput(me, front, true).as_bool();
        let _ = BringWindowToTop(h);
        let _ = SetForegroundWindow(h);
        if joined {
            let _ = AttachThreadInput(me, front, false);
        }
    }
    Ok(())
}

pub fn close(window: isize) -> Fallible<()> {
    unsafe { PostMessageW(Some(hwnd(window)), WM_CLOSE, WPARAM(0), LPARAM(0))? };
    Ok(())
}

// ---- The frame, the taskbar and the space for apps ----

pub fn set_frame(window: isize) -> Fallible<()> {
    FRAME.store(window, Relaxed);
    lower_frame();
    Ok(())
}

/// The frame lies behind every app.
fn lower_frame() {
    let h = hwnd(FRAME.load(Relaxed));
    if !h.is_invalid() {
        let _ = unsafe { SetWindowPos(h, Some(HWND_BOTTOM), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) };
    }
}

/// Holds the space that apps had before Helm, for as long as Helm has taken it.
fn note() -> PathBuf {
    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("Helm").join("taskbar.json")
}

fn work_area() -> RECT {
    let mut r = RECT::default();
    let _ = unsafe { SystemParametersInfoW(SPI_GETWORKAREA, 0, Some(&mut r as *mut _ as _), Default::default()) };
    r
}

/// Returns what Windows made of it.
fn set_work_area(mut r: RECT) -> windows::core::Result<RECT> {
    unsafe {
        SystemParametersInfoW(SPI_SETWORKAREA, 0, Some(&mut r as *mut _ as _), Default::default())?;
    }
    // Tell every window. That waits for answers, so it happens on the side and skips windows that hang.
    std::thread::spawn(|| unsafe {
        SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(SPI_SETWORKAREA.0 as usize), LPARAM(0), SMTO_ABORTIFHUNG, 200, None);
    });
    Ok(work_area())
}

fn taskbars() -> Vec<HWND> {
    unsafe {
        let mut found: Vec<HWND> = FindWindowW(w!("Shell_TrayWnd"), None).into_iter().collect();
        let mut other = None;
        while let Ok(h) = FindWindowExW(None, other, w!("Shell_SecondaryTrayWnd"), None) {
            found.push(h);
            other = Some(h);
        }
        found
    }
}

/// Gives apps this part of the main screen, and hides the taskbar.
pub fn take_space(left: i32, top: i32, right: i32, bottom: i32) -> Fallible<()> {
    if right - left < 200 || bottom - top < 150 {
        return Err("the screen is too small".into());
    }
    let mut space = SPACE.lock().unwrap();
    if space.is_none() {
        let r = work_area();
        std::fs::create_dir_all(note().parent().unwrap())?;
        std::fs::write(note(), json!([r.left, r.top, r.right, r.bottom]).to_string())?;
    }
    let r = RECT { left, top, right, bottom };
    *space = Some((r, set_work_area(r)?));
    REFIT.store(true, Relaxed);
    Ok(())
}

/// Undoes what explorer.exe or a screen change did to the frame, and fits windows into the space.
fn keep_space(all: &[isize], new: &[isize], stray: &mut HashMap<isize, u8>) {
    let mut held = SPACE.lock().unwrap();
    let Some((space, got)) = held.as_mut() else { return };
    let space = *space;
    for bar in taskbars() {
        if unsafe { IsWindowVisible(bar) }.as_bool() {
            let _ = unsafe { ShowWindow(bar, SW_HIDE) };
        }
    }
    if work_area() != *got {
        *got = set_work_area(space).unwrap_or(*got);
        REFIT.store(true, Relaxed);
    }
    // When Windows does not go along, Helm places large windows itself.
    let agreed = *got == space;
    drop(held);
    lower_frame();
    if REFIT.swap(false, Relaxed) {
        stray.clear();
        for (h, ..) in open_windows() {
            fit(hwnd(h), space, true, agreed);
        }
    } else {
        for &h in new {
            fit(hwnd(h), space, false, agreed);
        }
    }
    // A maximized window that ignores the space for over a second is placed by hand, once.
    stray.retain(|h, _| all.contains(h));
    for &h in all {
        let times = stray.entry(h).or_default();
        match *times {
            0..=3 => *times = if strays(hwnd(h), space) { *times + 1 } else { 0 },
            4 => {
                let _ = unsafe { ShowWindowAsync(hwnd(h), SW_RESTORE) };
                *times = 5;
            }
            // Twice, since a window can still be busy with its change of size.
            5 | 6 => {
                place(hwnd(h), space);
                *times += 1;
            }
            _ => {}
        }
    }
}

fn place(h: HWND, r: RECT) {
    let _ = unsafe { SetWindowPos(h, None, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS) };
}

/// True for a maximized window on the main screen that does not keep to the space.
fn strays(h: HWND, space: RECT) -> bool {
    let (mut monitor, mut r) = (MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() }, RECT::default());
    unsafe {
        IsZoomed(h).as_bool()
            && GetWindowRect(h, &mut r).is_ok()
            && GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &mut monitor).as_bool()
            && monitor.dwFlags & MONITORINFOF_PRIMARY != 0
            && r != monitor.rcMonitor // full screen is meant to cover the frame
            && (r.left - space.left).abs() + (r.right - space.right).abs() + (r.top - space.top).abs() > 48
    }
}

/// Large windows fill the space. Small ones are moved into it.
fn fit(h: HWND, space: RECT, again: bool, agreed: bool) {
    unsafe {
        let mut monitor = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        let main = GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &mut monitor).as_bool() && monitor.dwFlags & MONITORINFOF_PRIMARY != 0;
        let mut r = RECT::default();
        if !main || IsIconic(h).as_bool() || GetWindowRect(h, &mut r).is_err() || r == monitor.rcMonitor {
            return;
        }
        let (sw, st) = (space.right - space.left, space.bottom - space.top);
        if IsZoomed(h).as_bool() {
            // Windows does not always resize a full window when the space changes.
            if again && (r.left - space.left).abs() + (r.right - space.right).abs() + (r.top - space.top).abs() > 48 {
                let _ = ShowWindowAsync(h, SW_RESTORE);
                let _ = ShowWindowAsync(h, SW_MAXIMIZE);
            }
            return;
        }
        let style = GetWindowLongPtrW(h, GWL_STYLE) as u32;
        let (w, t) = (r.right - r.left, r.bottom - r.top);
        if style & WS_MAXIMIZEBOX.0 != 0 && style & WS_THICKFRAME.0 != 0 && w * 2 > sw && t * 2 > st {
            if !agreed {
                return place(h, space);
            }
            let _ = ShowWindowAsync(h, SW_MAXIMIZE);
            return;
        }
        let x = r.left.min(space.right - w).max(space.left);
        let y = r.top.min(space.bottom - t).max(space.top);
        if (x, y) != (r.left, r.top) {
            let _ = SetWindowPos(h, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
        }
    }
}

/// Puts the taskbar and the space for apps back, also after a crash.
pub fn restore() {
    let mut space = SPACE.lock().unwrap();
    *space = None;
    let Ok(text) = std::fs::read_to_string(note()) else { return };
    for bar in taskbars() {
        let _ = unsafe { ShowWindow(bar, SW_SHOWNA) };
    }
    if let Ok([left, top, right, bottom]) = serde_json::from_str::<[i32; 4]>(&text) {
        if set_work_area(RECT { left, top, right, bottom }).is_err() {
            return;
        }
        for (h, ..) in open_windows() {
            fit(hwnd(h), RECT { left, top, right, bottom }, true, true);
        }
    }
    let _ = std::fs::remove_file(note());
}
