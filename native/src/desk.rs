//! Windows on the screen, the taskbar, and the space that apps get.

use crate::{bars, log, shell, Fallible};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use windows::core::{w, BOOL, PWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::Threading::*;
use windows::Win32::UI::WindowsAndMessaging::*;

static HELM: AtomicU32 = AtomicU32::new(0);
static FRAMES: Mutex<Vec<isize>> = Mutex::new(vec![]);
static REFIT: AtomicBool = AtomicBool::new(false);
/// The windows that Helm moved, with how often it still may and since when that counts.
static MOVES: Mutex<Option<HashMap<isize, (f32, Instant)>>> = Mutex::new(None);
/// Windows just sent to another screen, to be fitted into the space there.
static MOVED: Mutex<Vec<isize>> = Mutex::new(vec![]);
static SPACES: Mutex<Vec<Space>> = Mutex::new(vec![]);

/// The part of one screen that Helm gives to apps.
#[derive(Clone)]
struct Space {
    /// Helm's name for the screen.
    screen: String,
    monitor: RECT,
    space: RECT,
    /// Large windows fill the space. Otherwise they only stay clear of the edge.
    fill: bool,
}

/// Whether Helm may move or resize this window now. Another program can always want something else, and then
/// Helm gives in instead of keeping it up: five times in a row, and after that once in 20 seconds.
fn may_move(h: HWND, why: &str) -> bool {
    let mut moves = MOVES.lock().unwrap();
    let (left, since) = moves.get_or_insert_default().entry(h.0 as isize).or_insert((5.0, Instant::now()));
    *left = (*left + since.elapsed().as_secs_f32() / 20.0).min(5.0);
    *since = Instant::now();
    let may = *left >= 1.0;
    if may {
        *left -= 1.0;
        log(&format!("{why} {}", program(h).unwrap_or_default()));
    }
    may
}

pub fn text(r: RECT) -> String {
    format!("{},{},{},{}", r.left, r.top, r.right, r.bottom)
}

fn hwnd(n: isize) -> HWND {
    HWND(n as _)
}

// ---- Watching ----

/// Reports the open windows, the front one and the battery whenever they change.
pub fn watch(helm: u32) {
    if HELM.swap(helm, Relaxed) != 0 {
        return;
    }
    // When Helm is gone, however that happened, Windows gets everything back.
    std::thread::spawn(move || unsafe {
        if let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, helm) {
            WaitForSingleObject(process, INFINITE);
            log("Helm is gone");
            restore();
            std::process::exit(0);
        }
    });
    std::thread::spawn(|| {
        let (mut told, mut front, mut known, mut stray) = (String::new(), 0, vec![], HashMap::new());
        loop {
            let windows = open_windows();
            let now = unsafe { GetForegroundWindow() };
            // While Helm itself is in front, the app before it still counts as the one in use.
            if owner(now) != HELM.load(Relaxed) || !windows.iter().any(|w| w.0 == front) {
                front = if windows.iter().any(|w| w.0 == now.0 as isize) { now.0 as isize } else { 0 };
            }
            let spaces = SPACES.lock().unwrap().clone();
            let there = monitors();
            // While a screen is coming or going, nobody can tell yet which window belongs where.
            let settled = spaces.iter().all(|s| there.contains(&s.monitor));
            let list: Vec<_> = windows
                .iter()
                .map(|(h, title, exe)| {
                    let screen = space_of(hwnd(*h), &spaces).filter(|_| settled).map(|s| &s.screen);
                    let small = unsafe { IsIconic(hwnd(*h)) }.as_bool();
                    json!({ "handle": h, "title": title, "exe": exe, "screen": screen, "small": small })
                })
                .collect();
            let state = json!({ "event": "state", "windows": list, "front": front, "battery": battery() });
            let text = state.to_string();
            if text != told {
                crate::send(state);
                told = text;
            }
            let all: Vec<isize> = windows.iter().map(|w| w.0).collect();
            let new: Vec<isize> = all.iter().copied().filter(|h| !known.contains(h)).collect();
            if settled {
                keep_spaces(&all, new, &mut stray);
                known = all;
            }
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

pub fn set_frames(windows: Vec<isize>) {
    *FRAMES.lock().unwrap() = windows;
    lower_frames();
}

/// The frames lie behind every app.
fn lower_frames() {
    let frames = FRAMES.lock().unwrap().clone();
    let mut order: Vec<HWND> = vec![];
    unsafe extern "system" fn add(h: HWND, all: LPARAM) -> BOOL {
        (*(all.0 as *mut Vec<HWND>)).push(h);
        true.into()
    }
    let _ = unsafe { EnumWindows(Some(add), LPARAM(&mut order as *mut _ as isize)) };
    let last_app = order.iter().rposition(|&h| counts(h));
    for h in frames.into_iter().map(hwnd) {
        // Chromium moves its windows along when the space for apps changes, but a frame covers its whole screen.
        let mut r = RECT::default();
        let whole = areas(unsafe { MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) }).map(|(all, _)| all);
        if let (Some(all), Ok(())) = (whole, unsafe { GetWindowRect(h, &mut r) }) {
            if all != r && may_move(h, "frame back") {
                let _ = unsafe { SetWindowPos(h, None, all.left, all.top, all.right - all.left, all.bottom - all.top, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS) };
            }
        }
        if order.iter().position(|&o| o == h) < last_app {
            let _ = unsafe { SetWindowPos(h, Some(HWND_BOTTOM), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS) };
        }
    }
}

// ---- Screens ----

fn monitors() -> Vec<RECT> {
    unsafe extern "system" fn add(_: HMONITOR, _: HDC, r: *mut RECT, all: LPARAM) -> BOOL {
        (*(all.0 as *mut Vec<RECT>)).push(*r);
        true.into()
    }
    let mut all: Vec<RECT> = vec![];
    let _ = unsafe { EnumDisplayMonitors(None, None, Some(add), LPARAM(&mut all as *mut _ as isize)) };
    all
}

/// The whole of a screen, and the part that apps have.
fn areas(monitor: HMONITOR) -> Option<(RECT, RECT)> {
    let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
    unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool().then_some((info.rcMonitor, info.rcWork))
}

fn areas_at(r: &RECT) -> Option<(RECT, RECT)> {
    areas(unsafe { MonitorFromRect(r, MONITOR_DEFAULTTONEAREST) })
}

/// For a minimized window, this is the screen it comes back on.
fn space_of(h: HWND, spaces: &[Space]) -> Option<&Space> {
    let (monitor, _) = areas(unsafe { MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) })?;
    spaces.iter().find(|s| s.monitor == monitor)
}

/// Is there while Helm has hidden the taskbar, and says whether explorer.exe should show it all the time again.
fn note() -> PathBuf {
    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default()).join("Helm").join("taskbar.json")
}

/// Tells every window about a new space. That waits for answers, so it happens on the side and skips windows that hang.
fn tell_work_area() {
    std::thread::spawn(|| unsafe {
        SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(SPI_SETWORKAREA.0 as usize), LPARAM(0), SMTO_ABORTIFHUNG, 200, None);
    });
}

/// Without explorer.exe, nobody else decides about the space, so Helm sets it.
fn set_work_area(mut r: RECT) -> windows::core::Result<()> {
    unsafe { SystemParametersInfoW(SPI_SETWORKAREA, 0, Some(&mut r as *mut _ as _), Default::default()) }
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

/// Gives apps these parts of the screens, and hides the taskbars.
pub fn take_space(wanted: &[Value]) -> Fallible<()> {
    let mut held = SPACES.lock().unwrap();
    let mut spaces: Vec<Space> = vec![];
    for w in wanted {
        let n = |key: &str| w[key].as_f64().unwrap_or_default().round() as i32;
        let space = RECT { left: n("left"), top: n("top"), right: n("right"), bottom: n("bottom") };
        if space.right - space.left < 200 || space.bottom - space.top < 150 {
            return Err("the screen is too small".into());
        }
        let (monitor, _) = areas_at(&space).ok_or("the screen is gone")?;
        let screen = w["screen"].as_str().unwrap_or_default().to_string();
        spaces.push(Space { screen, monitor, space, fill: w["fill"].as_bool().unwrap_or(true) });
    }
    if shell::explorer_running() {
        if held.is_empty() {
            // Written first, so that a crash halfway can be put right.
            let hides = bars::taskbar_hides();
            std::fs::create_dir_all(note().parent().unwrap())?;
            std::fs::write(note(), json!({ "show": !hides }).to_string())?;
            if !hides {
                bars::hide_taskbar(true);
            }
        }
        bars::reserve(spaces.iter().map(|s| (s.monitor, s.space)).collect());
    } else {
        for s in &spaces {
            set_work_area(s.space)?;
        }
        tell_work_area();
    }
    for s in &spaces {
        log(&format!("screen {} space {} got {}", text(s.monitor), text(s.space), areas_at(&s.space).map_or(String::new(), |(_, work)| text(work))));
    }
    *held = spaces;
    REFIT.store(true, Relaxed);
    Ok(())
}

/// Keeps the taskbars and the frames in their place, and fits windows into the spaces.
fn keep_spaces(all: &[isize], mut new: Vec<isize>, stray: &mut HashMap<isize, (RECT, u8)>) {
    let spaces = SPACES.lock().unwrap().clone();
    if spaces.is_empty() {
        return;
    }
    for bar in taskbars() {
        if unsafe { IsWindowVisible(bar) }.as_bool() && may_move(bar, "hide taskbar of") {
            let _ = unsafe { ShowWindow(bar, SW_HIDE) };
        }
    }
    lower_frames();
    let moved = std::mem::take(&mut *MOVED.lock().unwrap());
    new.extend(&moved);
    let again = REFIT.swap(false, Relaxed);
    if again {
        stray.clear();
        new = all.to_vec();
    }
    MOVES.lock().unwrap().get_or_insert_default().retain(|&h, _| unsafe { IsWindow(Some(hwnd(h))) }.as_bool());
    for h in new {
        if let Some(s) = space_of(hwnd(h), &spaces) {
            fit(hwnd(h), s);
        }
    }
    // A maximized window that ignores the space for over a second is placed by hand, once.
    stray.retain(|h, _| all.contains(h));
    for &h in all {
        let Some(s) = space_of(hwnd(h), &spaces) else { continue };
        let (monitor, times) = stray.entry(h).or_insert((s.monitor, 0));
        if *monitor != s.monitor {
            (*monitor, *times) = (s.monitor, 0);
        }
        match *times {
            0..=3 => *times = if strays(hwnd(h), s) { *times + 1 } else { 0 },
            4 if may_move(hwnd(h), "too large") => {
                let _ = unsafe { ShowWindowAsync(hwnd(h), SW_RESTORE) };
                *times = 5;
            }
            // Twice, since a window can still be busy with its change of size.
            5 | 6 => {
                place(hwnd(h), s.space);
                *times += 1;
            }
            _ => {}
        }
    }
}

fn place(h: HWND, r: RECT) {
    let _ = unsafe { SetWindowPos(h, None, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS) };
}

/// Far enough from the space to be more than the invisible border of a maximized window.
fn off(r: RECT, space: RECT) -> bool {
    (r.left - space.left).abs() + (r.right - space.right).abs() + (r.top - space.top).abs() > 48
}

/// True for a maximized window that does not keep to the space.
fn strays(h: HWND, s: &Space) -> bool {
    let mut r = RECT::default();
    // Full screen is meant to cover the frame.
    unsafe { IsZoomed(h).as_bool() && GetWindowRect(h, &mut r).is_ok() && r != s.monitor && off(r, s.space) }
}

fn can_fill(h: HWND) -> bool {
    let style = unsafe { GetWindowLongPtrW(h, GWL_STYLE) } as u32;
    style & WS_MAXIMIZEBOX.0 != 0 && style & WS_THICKFRAME.0 != 0
}

/// Large windows fill the space. Small ones are moved into it. Windows itself looks after maximized ones.
fn fit(h: HWND, s: &Space) {
    let space = s.space;
    unsafe {
        let mut r = RECT::default();
        if IsIconic(h).as_bool() || GetWindowRect(h, &mut r).is_err() || r == s.monitor || IsZoomed(h).as_bool() {
            return;
        }
        let (w, t) = (r.right - r.left, r.bottom - r.top);
        if s.fill && can_fill(h) && w * 2 > space.right - space.left && t * 2 > space.bottom - space.top {
            if may_move(h, "fill") {
                let _ = ShowWindowAsync(h, SW_MAXIMIZE);
            }
            return;
        }
        let x = r.left.min(space.right - w).max(space.left);
        let y = r.top.min(space.bottom - t).max(space.top);
        if (x, y) != (r.left, r.top) && may_move(h, "move inside") {
            let _ = SetWindowPos(h, None, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
        }
    }
}

/// Moves a window to the middle of another screen. A maximized one is maximized there.
pub fn send_to(window: isize, screen: &str) -> Fallible<()> {
    let spaces = SPACES.lock().unwrap().clone();
    let to = spaces.iter().find(|s| s.screen == screen).ok_or("the screen is gone")?;
    let h = hwnd(window);
    unsafe {
        let mut now = WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
        GetWindowPlacement(h, &mut now)?;
        let (mut r, full) = (RECT::default(), IsZoomed(h).as_bool());
        GetWindowRect(h, &mut r)?;
        if !full && spaces.iter().any(|s| s.monitor == r) {
            return Err("it fills the whole screen".into()); // a game or a film, better left alone
        }
        let was = if full || IsIconic(h).as_bool() { now.rcNormalPosition } else { r };
        let (sw, st) = (to.space.right - to.space.left, to.space.bottom - to.space.top);
        let (w, t) = (was.right - was.left, was.bottom - was.top);
        let (w, t) = if can_fill(h) { (w.min(sw), t.min(st)) } else { (w, t) };
        let (x, y) = (to.space.left + ((sw - w) / 2).max(0), to.space.top + ((st - t) / 2).max(0));
        if full || IsIconic(h).as_bool() {
            let _ = ShowWindowAsync(h, SW_RESTORE);
        }
        SetWindowPos(h, None, x, y, w, t, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS)?;
        if full {
            let _ = ShowWindowAsync(h, SW_MAXIMIZE);
        }
    }
    MOVED.lock().unwrap().push(window);
    Ok(())
}

/// Gives the taskbars and the space back, also after a crash.
pub fn restore() {
    let taken = !std::mem::take(&mut *SPACES.lock().unwrap()).is_empty();
    let note = std::fs::read_to_string(note()).ok();
    if !taken && note.is_none() {
        return;
    }
    if shell::explorer_running() {
        if taken {
            bars::reserve(vec![]);
        }
        // Helm 0.2 left a list here, and only ever ran where the taskbar was shown.
        let show = note.is_some_and(|n| serde_json::from_str::<Value>(&n).is_ok_and(|n| n["show"].as_bool().unwrap_or(true)));
        if show {
            bars::hide_taskbar(false);
        }
        for bar in taskbars() {
            let _ = unsafe { ShowWindow(bar, SW_SHOWNA) };
        }
    } else {
        for all in monitors() {
            let _ = set_work_area(all);
        }
    }
    // Explorer.exe answers this by working out the space again.
    tell_work_area();
    std::thread::sleep(Duration::from_millis(500));
    log("everything is given back");
    let _ = std::fs::remove_file(self::note());
}
