//! The part of Helm that talks to Windows. The rest of Helm is HTML, CSS and JavaScript, and runs this
//! program, sending one JSON command per line and getting one JSON answer or event per line back.
//!
//! `helm-native`          serves commands until its input closes, then puts Windows back as it was
//! `helm-native shell`    is what Windows starts at sign-in once Helm replaces explorer.exe
//! `helm-native restore`  gives everything back to explorer.exe

#![windows_subsystem = "windows"]

mod apps;
mod bars;
mod desk;
mod files;
mod keys;
mod shell;

use serde_json::{json, Value};
use std::fs::File;
use std::io::{BufRead, Write};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use windows::Win32::UI::HiDpi::*;

pub type Fallible<T> = Result<T, Box<dyn std::error::Error>>;

static OUT: Mutex<()> = Mutex::new(());

/// Sends one line to Helm. When Helm is gone there is nobody to tell, so a failure is ignored.
pub fn send(value: Value) {
    let _lock = OUT.lock();
    let mut out = std::io::stdout();
    let _ = writeln!(out, "{value}").and_then(|_| out.flush());
}

/// Notes what Helm does to the screen in %APPDATA%\Helm\log.txt, starting over each time. It names programs, never
/// titles, and it stays on this PC.
pub fn log(text: &str) {
    static LOG: OnceLock<Option<Mutex<(File, Instant, usize)>>> = OnceLock::new();
    let log = LOG.get_or_init(|| {
        let folder = std::path::PathBuf::from(std::env::var_os("APPDATA")?).join("Helm");
        std::fs::create_dir_all(&folder).ok()?;
        Some(Mutex::new((File::create(folder.join("log.txt")).ok()?, Instant::now(), 0)))
    });
    if let Some(Ok(mut log)) = log.as_ref().map(|l| l.lock()) {
        log.2 += 1;
        if log.2 < 5000 {
            let time = log.1.elapsed().as_secs_f32();
            let _ = writeln!(log.0, "{time:.2} {text}");
        }
    }
}

fn main() {
    // Without this, Windows gives made-up positions on screens with scaling.
    let _ = unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    match std::env::args().nth(1).as_deref() {
        Some("shell") => shell::watch(),
        Some("restore") => {
            let _ = shell::uninstall();
            desk::restore();
            shell::start_explorer();
        }
        _ => serve(),
    }
}

fn serve() {
    // A crash last time may have left the taskbar hidden.
    desk::restore();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(command) = serde_json::from_str::<Value>(&line) else { continue };
        let id = command["id"].clone();
        let what = command["do"].as_str().unwrap_or_default().to_string();
        let answer = move || {
            send(match run(&command) {
                Ok(value) => json!({ "id": id, "value": value }),
                Err(e) => json!({ "id": id, "error": e.to_string() }),
            })
        };
        // These can wait on a slow disk, or on a question that Windows asks first. The rest goes on meanwhile.
        if matches!(what.as_str(), "list" | "open") {
            std::thread::spawn(answer);
        } else {
            answer();
        }
    }
    desk::restore();
}

fn run(c: &Value) -> Fallible<Value> {
    let entry = || c["entry"].as_str().unwrap_or_default();
    let window = || c["window"].as_i64().unwrap_or_default() as isize;
    Ok(match c["do"].as_str().unwrap_or_default() {
        "hello" => {
            desk::watch(c["pid"].as_u64().unwrap_or_default() as u32);
            json!({ "explorer": shell::explorer_running(), "installed": shell::installed() })
        }
        "up" => json!(shell::tell_watcher()),
        "apps" => json!(apps::list()?.into_iter().map(|(id, name)| json!({ "id": id, "name": name })).collect::<Vec<_>>()),
        "open" => apps::open(entry()).map(|_| Value::Null)?,
        "list" => files::list(c["folder"].as_str().unwrap_or_default())?,
        "stop" => json!(apps::stop(entry())),
        "show" => desk::show(window()).map(|_| Value::Null)?,
        "close" => desk::close(window()).map(|_| Value::Null)?,
        "move" => desk::send_to(window(), c["screen"].as_str().unwrap_or_default()).map(|_| Value::Null)?,
        "frame" => {
            desk::set_frames(c["windows"].as_array().into_iter().flatten().filter_map(|w| w.as_i64()).map(|w| w as isize).collect());
            Value::Null
        }
        "space" => desk::take_space(c["spaces"].as_array().map_or(&[], |s| s)).map(|_| Value::Null)?,
        "keys" => {
            keys::start();
            Value::Null
        }
        "startup" => json!(shell::run_startup_programs()),
        "install" => shell::install(c["program"].as_str().unwrap_or_default()).map(|_| Value::Null)?,
        "uninstall" => shell::uninstall().map(|_| Value::Null)?,
        "explorer" => {
            desk::restore();
            json!(shell::start_explorer())
        }
        other => return Err(format!("unknown command {other}").into()),
    })
}
