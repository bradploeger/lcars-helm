//! Makes the Windows key alone call Helm. Combinations such as Win+E keep working.

use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

static ALONE: AtomicBool = AtomicBool::new(false);
/// Marks key presses sent by Helm, so that the hook leaves them be.
const OURS: usize = 0x4845_4C4D;
/// A key code that no keyboard has. Windows sees a combination and leaves its own menu closed.
const NOTHING: VIRTUAL_KEY = VIRTUAL_KEY(0xE8);

/// The hook has a thread of its own, so that typing never waits for the rest of Helm.
pub fn start() {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Relaxed) {
        return;
    }
    std::thread::spawn(|| unsafe {
        if let Err(e) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), None, 0) {
            crate::send(json!({ "event": "problem", "text": format!("The Windows key is not connected: {e}") }));
            return;
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).as_bool() {}
    });
}

unsafe extern "system" fn on_key(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let key = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        if key.dwExtraInfo != OURS {
            let win = key.vkCode == VK_LWIN.0 as u32 || key.vkCode == VK_RWIN.0 as u32;
            let down = matches!(wparam.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            if win && down {
                // Holding the key repeats it. Only the first one counts, and not together with Ctrl, Alt or Shift.
                let others = [VK_CONTROL, VK_MENU, VK_SHIFT].iter().any(|k| GetAsyncKeyState(k.0 as i32) < 0);
                if GetAsyncKeyState(key.vkCode as i32) >= 0 {
                    ALONE.store(!others, Relaxed);
                }
            } else if win && ALONE.swap(false, Relaxed) {
                press(&[(NOTHING, false), (NOTHING, true), (VIRTUAL_KEY(key.vkCode as u16), true)]);
                crate::send(json!({ "event": "key" }));
                return LRESULT(1);
            } else if down {
                ALONE.store(false, Relaxed);
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

/// Sends keys: each a code, and true for letting go.
pub fn press(keys: &[(VIRTUAL_KEY, bool)]) {
    let inputs: Vec<INPUT> = keys
        .iter()
        .map(|&(vk, up)| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT { wVk: vk, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, dwExtraInfo: OURS, ..Default::default() },
            },
        })
        .collect();
    unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
}
