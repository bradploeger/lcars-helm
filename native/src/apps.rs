//! The installed apps, and opening them.

use crate::keys;
use crate::Fallible;
use std::path::{Path, PathBuf};
use std::process::Command;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::System::Com::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

/// Runs shell work on a thread of its own. The thread gets a hidden window from COM, and one that stayed
/// around without reading its messages would hold up the rest of Windows.
fn with_com<T: Send>(work: impl FnOnce() -> Result<T, String> + Send) -> Fallible<T> {
    std::thread::scope(|s| {
        s.spawn(|| unsafe {
            let ready = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            let result = work();
            if ready.is_ok() {
                CoUninitialize();
            }
            result
        })
        .join()
        .unwrap_or_else(|_| Err("it stopped halfway".into()))
        .map_err(Into::into)
    })
}

/// Every app with its id. Store apps are included.
pub fn list() -> Fallible<Vec<(String, String)>> {
    let mut found = with_com(|| from_apps_folder().map_err(|e| e.to_string())).unwrap_or_default();
    if found.is_empty() {
        found = from_start_menu();
    }
    found.retain(|(id, name)| wanted(id, name));
    found.sort_by_key(|(_, name)| name.to_lowercase());
    found.dedup_by(|a, b| a.0 == b.0);
    Ok(found)
}

fn from_apps_folder() -> windows::core::Result<Vec<(String, String)>> {
    let mut found = vec![];
    unsafe {
        let folder: IShellItem = SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None)?;
        let items: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
        loop {
            let mut next = [None];
            let mut count = 0;
            if items.Next(&mut next, Some(&mut count)).is_err() || count == 0 {
                break;
            }
            let Some(item) = next[0].take() else { break };
            if let (Ok(name), Ok(id)) = (text(&item, SIGDN_NORMALDISPLAY), text(&item, SIGDN_PARENTRELATIVEPARSING)) {
                found.push((format!("app:{id}"), name));
            }
        }
    }
    Ok(found)
}

unsafe fn text(item: &IShellItem, kind: SIGDN) -> Fallible<String> {
    let raw = item.GetDisplayName(kind)?;
    let text = raw.to_string();
    CoTaskMemFree(Some(raw.0 as _));
    Ok(text?)
}

fn from_start_menu() -> Vec<(String, String)> {
    let mut found = vec![];
    for root in ["ProgramData", "APPDATA"].iter().filter_map(std::env::var_os) {
        shortcuts(&PathBuf::from(root).join(r"Microsoft\Windows\Start Menu\Programs"), &mut found);
    }
    found
}

fn shortcuts(folder: &Path, found: &mut Vec<(String, String)>) {
    for path in std::fs::read_dir(folder).into_iter().flatten().flatten().map(|e| e.path()) {
        if path.is_dir() {
            shortcuts(&path, found);
        } else if path.extension().is_some_and(|x| x.eq_ignore_ascii_case("lnk")) {
            let name = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
            found.push((format!("file:{}", path.display()), name));
        }
    }
}

/// Leaves out what is not an app: web links, manuals, uninstallers.
fn wanted(id: &str, name: &str) -> bool {
    let (id, name) = (id.to_lowercase(), name.to_lowercase());
    !(name.contains("uninstall")
        || name.starts_with("readme")
        || id.starts_with("app:http")
        || [".url", ".txt", ".chm", ".html", ".htm", ".pdf", ".rtf"].iter().any(|x| id.ends_with(x)))
}

pub fn open(entry: &str) -> Fallible<()> {
    let (kind, what) = entry.split_once(':').ok_or("unknown entry")?;
    match kind {
        // Store apps can be started without explorer.exe. Others have to go through the apps folder.
        "app" if what.contains('!') => with_com(|| unsafe {
            let manager: windows::core::Result<IApplicationActivationManager> = CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER);
            manager.and_then(|m| m.ActivateApplication(&HSTRING::from(what), None, AO_NONE)).map(|_| ()).map_err(|e| e.message())
        }),
        "app" => execute(&format!(r"shell:AppsFolder\{what}"), ""),
        "file" => execute(what, ""),
        // Lets Windows ask which app to use.
        "with" => execute("rundll32.exe", &format!("shell32.dll,OpenAs_RunDLL {what}")),
        "settings" => execute(&format!("ms-settings:{what}"), ""),
        "web" => execute(&format!("https://{what}"), ""),
        "sys" => system(what),
        _ => Err("unknown entry".into()),
    }
}

/// Opens a file, program or address the way a double click does.
pub fn execute(what: &str, arguments: &str) -> Fallible<()> {
    // Programs expect to start in their own folder.
    let folder = Path::new(what).parent().filter(|p| p.is_absolute()).map(|p| HSTRING::from(p.as_os_str()));
    let (what, arguments) = (HSTRING::from(what), HSTRING::from(arguments));
    with_com(|| {
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
            lpFile: PCWSTR(what.as_ptr()),
            lpParameters: PCWSTR(arguments.as_ptr()),
            lpDirectory: folder.as_ref().map_or(PCWSTR::null(), |f| PCWSTR(f.as_ptr())),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        unsafe { ShellExecuteExW(&mut info) }.map_err(|e| e.message())
    })
}

fn shutdown(arguments: &[&str]) -> Fallible<()> {
    let status = hidden("shutdown.exe").args(arguments).status()?;
    if status.success() { Ok(()) } else { Err("Windows refused".into()) }
}

fn hidden(program: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new(program);
    command.creation_flags(0x0800_0000); // no console window
    command
}

fn system(what: &str) -> Fallible<()> {
    match what {
        "lock" => unsafe { windows::Win32::System::Shutdown::LockWorkStation()? },
        "sleep" => {
            if !unsafe { windows::Win32::System::Power::SetSuspendState(false, false, false) } {
                return Err("Windows refused".into());
            }
        }
        "restart" => shutdown(&["/r", "/t", "20"])?,
        "shutdown" => shutdown(&["/s", "/t", "20"])?,
        "quick" => with_win(VK_A),
        "notifications" => with_win(VK_N),
        _ => return Err("unknown entry".into()),
    }
    Ok(())
}

fn with_win(key: VIRTUAL_KEY) {
    keys::press(&[(VK_LWIN, false), (key, false), (key, true), (VK_LWIN, true)]);
}

/// Calls off what can still be called off.
pub fn stop(entry: &str) -> bool {
    matches!(entry, "sys:restart" | "sys:shutdown") && shutdown(&["/a"]).is_ok()
}
