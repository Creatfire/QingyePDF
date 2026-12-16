#![cfg_attr(windows, windows_subsystem = "windows")]
// SPDX-License-Identifier: AGPL-3.0-only
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
};
use tauri::{Manager, RunEvent, WebviewWindow, WebviewWindowBuilder, WindowEvent};

#[cfg(windows)]
const HOME: &str = "http://tauri.localhost/ui/index.html";
#[cfg(not(windows))]
const HOME: &str = "tauri://localhost/ui/index.html";
#[cfg(windows)]
const VIEWER: &str = "http://tauri.localhost/vendor/pdfjs/web/viewer.html?file=";
#[cfg(not(windows))]
const VIEWER: &str = "tauri://localhost/vendor/pdfjs/web/viewer.html?file=";

struct Bridge {
    tx: mpsc::Sender<Value>,
    child: Mutex<std::process::Child>,
    _runtime: tempfile::TempDir,
}
impl Bridge {
    fn send(&self, message: Value) -> Result<(), String> {
        self.tx.send(message).map_err(|_| "后台服务已退出".into())
    }
}
#[tauri::command]
fn dispatch(
    window: WebviewWindow,
    bridge: tauri::State<Bridge>,
    id: u64,
    channel: String,
    args: Vec<Value>,
) -> Result<(), String> {
    if window.label() != "main"
        || window.url().map_err(|e| e.to_string())?.as_str() != HOME
        || matches!(
            channel.as_str(),
            "drop" | "error" | "newListener" | "removeListener"
        )
    {
        return Err("不允许此操作".into());
    }
    bridge.send(json!({"id":id,"channel":channel,"args":args}))
}
#[tauri::command]
fn drag(window: WebviewWindow) {
    let _ = window.start_dragging();
}
#[tauri::command]
fn report(app: tauri::AppHandle, message: String) {
    if std::env::var_os("QY_TAURI_TEST").is_some()
        && (message == "smoke: PASS" || message.starts_with("smoke: FAIL"))
    {
        let _ = app
            .state::<Bridge>()
            .send(json!({"event":"test-end","ok":message=="smoke: PASS"}));
    }
    eprintln!("WebView: {message}");
}

// Keep labels, localizations and command callbacks in the shared window shell.
fn install_menu(w: &WebviewWindow, menus: &Value) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, SubmenuBuilder};
    let app = w.app_handle();
    let menu = Menu::new(app)?;
    for group in menus.as_array().into_iter().flatten() {
        let mut sub = SubmenuBuilder::new(app, group["label"].as_str().unwrap_or(""));
        if group["role"] == "windowMenu" {
            sub = sub.minimize().maximize();
        }
        for entry in group["submenu"].as_array().into_iter().flatten() {
            let label = entry["label"].as_str().unwrap_or("");
            sub = match entry["role"].as_str().unwrap_or("") {
                "undo" => sub.undo_with_text(label),
                "redo" => sub.redo_with_text(label),
                "cut" => sub.cut_with_text(label),
                "copy" => sub.copy_with_text(label),
                "paste" => sub.paste_with_text(label),
                "selectAll" => sub.select_all_with_text(label),
                "services" => sub.services_with_text(label),
                "hide" => sub.hide_with_text(label),
                "hideOthers" => sub.hide_others_with_text(label),
                "unhide" => sub.show_all_with_text(label),
                "togglefullscreen" => sub.fullscreen_with_text(label),
                _ if entry["type"] == "separator" => sub.separator(),
                _ if entry["accelerator"] == "Cmd+Q" => sub.quit_with_text(label),
                _ => {
                    let item = MenuItem::with_id(
                        app,
                        entry["id"].as_str().unwrap_or(""),
                        label,
                        true,
                        entry["accelerator"].as_str(),
                    )?;
                    sub.item(&item)
                }
            };
        }
        menu.append(&sub.build()?)?;
    }
    app.set_menu(menu)?;
    Ok(())
}

fn shell(w: &WebviewWindow, v: &Value) -> tauri::Result<()> {
    match v["action"].as_str().unwrap_or_default() {
        "hide" => w.hide(),
        "show" => w.show(),
        "focus" => w.set_focus(),
        "maximize" => w.maximize(),
        "unmaximize" => w.unmaximize(),
        "minimize" => w.minimize(),
        "restore" => w.unminimize(),
        "fullscreen" => w.set_fullscreen(v["value"] == true),
        "pin" => w.set_always_on_top(v["value"] == true),
        "title" => w.set_title(v["value"].as_str().unwrap_or("青页 PDF")),
        "close" => w.close(),
        "exit" => {
            w.app_handle().exit(v["value"].as_i64().unwrap_or(0) as i32);
            Ok(())
        }
        _ => Ok(()),
    }
}
fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let started = std::time::Instant::now();
    // The Windows resource resolver can return a verbatim path. Node's main
    // module resolver expects a conventional drive path (or a relative path).
    #[cfg(windows)]
    let res = std::env::current_exe()?
        .parent()
        .ok_or("Missing program directory")?
        .to_owned();
    #[cfg(not(windows))]
    let res = app.path().resource_dir()?;
    let runtime = tempfile::Builder::new().prefix("qingye-").tempdir()?;
    let dir = runtime.path();
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;
    for program in ["node", "qingye-convert"] {
        let compressed = std::fs::File::open(res.join(format!("{program}.zst")))?;
        let mut options = std::fs::OpenOptions::new();
        #[cfg(unix)]
        options.mode(0o700);
        let dest = options
            .write(true)
            .create_new(true)
            .open(dir.join(format!("{program}{}", std::env::consts::EXE_SUFFIX)))?;
        zstd::stream::copy_decode(compressed, dest)?;
    }
    if std::env::var_os("QY_TAURI_TEST").is_some() {
        eprintln!("Runtime directory: {}", dir.display());
        eprintln!("Runtime extraction: {} ms", started.elapsed().as_millis());
    }
    let mut command = Command::new(dir.join(format!("node{}", std::env::consts::EXE_SUFFIX)));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .arg("service/host.cjs")
        .args(std::env::args_os().skip(1))
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env("QY_DESKTOP", std::env::current_exe()?)
        .env("QINGYE_RUST_ONLY", "1")
        .current_dir(&res)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel::<Value>();
    thread::spawn(move || {
        for v in rx {
            if writeln!(input, "{v}").is_err() {
                break;
            }
        }
    });
    app.manage(Bridge {
        tx,
        child: Mutex::new(child),
        _runtime: runtime,
    });
    let builder =
        WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("ui/index.html".into()))
            .title("青页 PDF")
            .inner_size(1360., 940.)
            .min_inner_size(920., 640.);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14., 12.));
    let w = builder
        .on_navigation(|url| matches!(url.as_str(), HOME | VIEWER))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()?;
    let handle = app.handle().clone();
    thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                eprintln!("Invalid service response");
                continue;
            };
            let result = match v["type"].as_str() {
                Some("menu") => install_menu(&w, &v["menus"]),
                Some("window") => shell(&w, &v),
                Some("test") if std::env::var_os("QY_TAURI_TEST").is_some() => {
                    w.eval(include_str!("../service/smoke.js"))
                }
                _ => w.eval(format!("window.__qyReceive?.({line})")),
            };
            if let Err(err) = result {
                eprintln!("{err}");
            }
        }
        let state = handle.state::<Bridge>();
        let code = state
            .child
            .lock()
            .unwrap()
            .wait()
            .ok()
            .and_then(|s| s.code())
            .unwrap_or(1);
        handle.exit(code);
    });
    Ok(())
}
fn window_event(w: &tauri::Window, event: &WindowEvent) {
    let v = match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            json!({"event":"close"})
        }
        WindowEvent::Focused(f) => json!({"event":"focus","value":f}),
        WindowEvent::Resized(_) => json!({
            "event":"resize",
            "fullscreen":w.is_fullscreen().unwrap_or(false),
            "maximized":w.is_maximized().unwrap_or(false)
        }),
        WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
            json!({"event":"drop","paths":paths})
        }
        _ => return,
    };
    let _ = w.state::<Bridge>().send(v);
}

fn app_event(app: &tauri::AppHandle, event: RunEvent) {
    let Some(state) = app.try_state::<Bridge>() else {
        return;
    };
    match event {
        RunEvent::ExitRequested {
            api, code: None, ..
        } => {
            api.prevent_exit();
            let _ = state.send(json!({"event":"quit"}));
        }
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let paths: Vec<_> = urls.iter().filter_map(|u| u.to_file_path().ok()).collect();
            let _ = state.send(json!({"event":"drop","paths":paths}));
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            let _ = state.send(json!({"event":"activate"}));
        }
        RunEvent::Exit => {
            let mut child = state.child.lock().unwrap();
            let _ = child.kill();
            let _ = child.wait();
            let _ = std::fs::remove_dir_all(state._runtime.path());
        }
        _ => (),
    }
}

fn main() {
    tauri::Builder::default()
        .setup(setup)
        .invoke_handler(tauri::generate_handler![dispatch, drag, report])
        .on_menu_event(|app, event| {
            if let Some(state) = app.try_state::<Bridge>() {
                let _ = state.send(json!({"event":"menu","id":event.id().as_ref()}));
            }
        })
        .on_window_event(window_event)
        .build(tauri::generate_context!())
        .expect("启动青页 PDF 失败")
        .run(app_event);
}
