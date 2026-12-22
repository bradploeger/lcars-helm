//! Reserves the edges of the screens while explorer.exe runs.
//!
//! Explorer.exe decides which part of a screen apps get, and undoes any change made behind its back. So Helm asks
//! for the edges the way a taskbar does. When Helm is gone, explorer.exe gives the edges back to apps.

use std::collections::HashMap;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::OnceLock;
use std::time::Duration;
use windows::core::w;
use windows::Win32::Foundation::*;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

/// The screen and the part of it for apps, for every screen. The answer comes when explorer.exe has been told.
type Order = (Vec<(RECT, RECT)>, Sender<()>);
type Bars = HashMap<(i32, i32, u32), (HWND, RECT)>;

/// Takes the edges around these spaces, and gives back all others.
pub fn reserve(spaces: Vec<(RECT, RECT)>) {
    static ORDERS: OnceLock<Sender<Order>> = OnceLock::new();
    let orders = ORDERS.get_or_init(|| {
        let (send, receive) = channel();
        std::thread::spawn(|| serve(receive));
        send
    });
    let (done, wait) = channel();
    let _ = orders.send((spaces, done));
    let _ = wait.recv_timeout(Duration::from_secs(5));
}

/// Every bar needs a window, though nobody ever sees it, and windows need a thread that reads their messages.
fn serve(orders: Receiver<Order>) {
    let mut bars = Bars::new();
    loop {
        if let Ok((spaces, done)) = orders.recv_timeout(Duration::from_millis(50)) {
            arrange(&mut bars, &spaces);
            let _ = done.send(());
        }
        let mut m = MSG::default();
        while unsafe { PeekMessageW(&mut m, None, 0, 0, PM_REMOVE) }.as_bool() {
            unsafe { DispatchMessageW(&m) };
        }
    }
}

fn data(h: HWND) -> APPBARDATA {
    APPBARDATA { cbSize: std::mem::size_of::<APPBARDATA>() as u32, hWnd: h, uCallbackMessage: WM_APP, ..Default::default() }
}

fn arrange(bars: &mut Bars, spaces: &[(RECT, RECT)]) {
    let mut wanted = HashMap::new();
    for &(m, s) in spaces {
        let edges = [
            (ABE_LEFT, RECT { right: s.left, ..m }),
            (ABE_TOP, RECT { bottom: s.top, ..m }),
            (ABE_RIGHT, RECT { left: s.right, ..m }),
            (ABE_BOTTOM, RECT { top: s.bottom, ..m }),
        ];
        wanted.extend(edges.into_iter().filter(|(_, r)| r.right > r.left && r.bottom > r.top).map(|(edge, r)| ((m.left, m.top, edge), r)));
    }
    bars.retain(|key, (h, _)| {
        let keep = wanted.contains_key(key);
        if !keep {
            unsafe {
                SHAppBarMessage(ABM_REMOVE, &mut data(*h));
                let _ = DestroyWindow(*h);
            }
        }
        keep
    });
    for (key, rc) in wanted {
        let h = match bars.get(&key) {
            Some((_, before)) if *before == rc => continue,
            Some(&(h, _)) => h,
            None => {
                let Ok(h) = (unsafe { CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, w!("STATIC"), None, WS_POPUP, rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top, None, None, None, None) }) else { continue };
                unsafe { SHAppBarMessage(ABM_NEW, &mut data(h)) };
                h
            }
        };
        bars.insert(key, (h, rc));
        let mut d = APPBARDATA { uEdge: key.2, rc, ..data(h) };
        unsafe { SHAppBarMessage(ABM_SETPOS, &mut d) };
        crate::log(&format!("edge {} asked {} got {}", key.2, crate::desk::text(rc), crate::desk::text(d.rc)));
    }
}

/// Whether the taskbar hides by itself, which also makes explorer.exe give its place to apps.
pub fn taskbar_hides() -> bool {
    unsafe { SHAppBarMessage(ABM_GETSTATE, &mut data(HWND::default())) as u32 & ABS_AUTOHIDE != 0 }
}

pub fn hide_taskbar(hide: bool) {
    let mut d = APPBARDATA { lParam: LPARAM(if hide { ABS_AUTOHIDE as isize } else { ABS_ALWAYSONTOP as isize }), ..data(HWND::default()) };
    d.hWnd = unsafe { FindWindowW(w!("Shell_TrayWnd"), None) }.unwrap_or_default();
    unsafe { SHAppBarMessage(ABM_SETSTATE, &mut d) };
}
