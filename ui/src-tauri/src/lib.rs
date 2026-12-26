use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, RunEvent, State, WindowEvent,
};
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

mod plugin_host;
mod studio_files;

const API_PORT_MIN: u16 = 8787;
const API_PORT_MAX: u16 = 8797;

enum ApiProcess {
    Sidecar(CommandChild),
    Python(Child),
}

struct ApiChild(Mutex<Option<ApiProcess>>);
struct ApiPort(Option<u16>);
struct AppHome(PathBuf);
/// Studio project files the app was asked to open (command line, double-click, "Open with").
struct PendingOpens(Mutex<Vec<String>>);

/// Files Studio opens by double-click or "Open with".
const STUDIO_OPEN_EXTENSIONS: &[&str] = &["audiotheca"];
/// Files Studio may read by path after the person picked them in a dialog.
const STUDIO_READ_EXTENSIONS: &[&str] = &["audiotheca"];
const STUDIO_PROJECT_SIGNATURE: &[u8] = b"Audiotheca spatial project\n";
const STUDIO_MAX_FILE: u64 = 4 * 1024 * 1024 * 1024;

fn has_extension(path: &Path, allowed: &[&str]) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| allowed.iter().any(|a| a.eq_ignore_ascii_case(e)))
        .unwrap_or(false)
}

/// Keeps the arguments that name existing Studio project files.
fn studio_files<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .filter(|a| !a.starts_with('-'))
        .filter(|a| {
            let p = Path::new(a);
            has_extension(p, STUDIO_OPEN_EXTENSIONS) && p.is_file()
        })
        .collect()
}

fn queue_opens(app: &tauri::AppHandle, files: Vec<String>) {
    if files.is_empty() {
        return;
    }
    if let Some(state) = app.try_state::<PendingOpens>() {
        if let Ok(mut list) = state.0.lock() {
            list.extend(files);
        }
    }
    show_main_window(app);
    let _ = app.emit("studio-open-files", ());
}

pub(crate) fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn portable_home_from_config(exe_dir: &Path) -> Option<PathBuf> {
    let config_path = exe_dir.join("portable.json");
    let raw = std::fs::read_to_string(&config_path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    if value.get("relative_to_exe").and_then(|v| v.as_bool()) != Some(true) {
        return None;
    }
    let home_rel = value.get("audiotheca_home").and_then(|v| v.as_str()).unwrap_or("data");
    Some(exe_dir.join(home_rel))
}

fn workspace_root() -> PathBuf {
    if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."))
    } else if let Ok(home) = std::env::var("AUDIOTHECA_HOME") {
        PathBuf::from(home)
    } else if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            if let Some(portable) = portable_home_from_config(exe_dir) {
                return portable;
            }
            return exe_dir.to_path_buf();
        }
        PathBuf::from(".")
    } else {
        PathBuf::from(".")
    }
}

fn app_home_dir(app: &tauri::App) -> PathBuf {
    if let Ok(home) = std::env::var("AUDIOTHECA_HOME") {
        return PathBuf::from(home);
    }
    if let Ok(data) = app.path().app_data_dir() {
        return data;
    }
    workspace_root()
}

fn append_startup_log(home: &Path, message: &str) {
    if let Err(err) = (|| -> std::io::Result<()> {
        std::fs::create_dir_all(home)?;
        let path = home.join("audiotheca-desktop.log");
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)?;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        writeln!(file, "[{stamp}] {message}")?;
        Ok(())
    })() {
        eprintln!("[audiotheca] could not write startup log: {err}");
    }
}

fn sidecar_env(
    app: &tauri::App,
    root: &Path,
) -> (String, Option<String>) {
    let home = root.to_string_lossy().to_string();
    let engine = app
        .shell()
        .sidecar("audiotheca-engine")
        .ok()
        .and_then(|_| engine_resource_path(app));
    (home, engine.map(|p| p.to_string_lossy().to_string()))
}

fn engine_resource_path(app: &tauri::App) -> Option<PathBuf> {
    let executable_name = format!("audiotheca-engine{}", std::env::consts::EXE_SUFFIX);
    if let Ok(current) = std::env::current_exe() {
        let sibling = current.with_file_name(executable_name);
        if sibling.is_file() {
            return Some(sibling);
        }
    }
    let resource = app.path().resource_dir().ok()?;
    for dir in [resource.clone(), resource.join("binaries")] {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("audiotheca-engine") {
                    return Some(entry.path());
                }
            }
        }
    }
    None
}

fn can_bind(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

fn pick_api_port() -> Option<u16> {
    // Prefer a free port without killing foreign listeners on 8787–8797.
    for port in API_PORT_MIN..=API_PORT_MAX {
        if can_bind(port) {
            if port != API_PORT_MIN {
                eprintln!("[audiotheca] Port {API_PORT_MIN} busy — using {port} for API");
            }
            return Some(port);
        }
    }
    eprintln!("[audiotheca] No free API port in {API_PORT_MIN}-{API_PORT_MAX}");
    None
}

fn spawn_api_server(app: &tauri::App, root: &Path, port: u16) -> Option<ApiProcess> {
    let port_str = port.to_string();
    let (home, engine) = sidecar_env(app, root);
    append_startup_log(
        &PathBuf::from(&home),
        &format!("spawn_api_server port={port} engine={}", engine.is_some()),
    );

    if let Ok(mut sidecar) = app.shell().sidecar("api-server") {
        sidecar = sidecar
            .env("AUDIOTHECA_HOME", &home)
            .env("AUDIOTHECA_NO_RELOAD", "1")
            .env("AUDIOTHECA_API_PORT", &port_str);
        if let Some(engine_path) = &engine {
            sidecar = sidecar.env("AUDIOTHECA_ENGINE", engine_path);
        }
        match sidecar.spawn() {
            Ok((_rx, child)) => {
                let msg = format!("API sidecar started on port {port} (AUDIOTHECA_HOME={home})");
                eprintln!("[audiotheca] {msg}");
                append_startup_log(&PathBuf::from(&home), &msg);
                return Some(ApiProcess::Sidecar(child));
            }
            Err(err) => {
                let msg = format!("API sidecar spawn failed: {err}");
                eprintln!("[audiotheca] {msg}");
                append_startup_log(&PathBuf::from(&home), &msg);
            }
        }
    } else {
        let msg = "API sidecar binary not found in bundle";
        eprintln!("[audiotheca] {msg}");
        append_startup_log(&PathBuf::from(&home), msg);
    }

    let python_cwd = if cfg!(debug_assertions) {
        workspace_root()
    } else {
        root.to_path_buf()
    };

    for launcher in ["python", "python3", "py"] {
        let mut cmd = Command::new(launcher);
        cmd.current_dir(&python_cwd);
        if launcher == "py" {
            cmd.arg("-3");
        }
        cmd.args(["-m", "api.server"]);
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::null());
        cmd.stderr(Stdio::null());
        cmd.env("AUDIOTHECA_HOME", &home);
        cmd.env("PYTHONUNBUFFERED", "1");
        cmd.env("AUDIOTHECA_NO_RELOAD", "1");
        cmd.env("AUDIOTHECA_API_PORT", &port_str);
        if let Some(engine_path) = &engine {
            cmd.env("AUDIOTHECA_ENGINE", engine_path);
        }

        if let Ok(child) = cmd.spawn() {
            eprintln!("[audiotheca] API server started via {launcher} on port {port}");
            return Some(ApiProcess::Python(child));
        }
    }

    eprintln!("[audiotheca] Could not start API — build sidecars or install Python");
    None
}

fn stop_api_server(state: &ApiChild) {
    if let Ok(mut guard) = state.0.lock() {
        if let Some(process) = guard.take() {
            match process {
                ApiProcess::Sidecar(child) => {
                    let _ = child.kill();
                    eprintln!("[audiotheca] API sidecar stopped");
                }
                ApiProcess::Python(mut child) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    eprintln!("[audiotheca] API server stopped");
                }
            }
        }
    }
}

#[tauri::command]
fn api_base_url(port: State<ApiPort>) -> Result<String, String> {
    port.0
        .map(|number| format!("http://127.0.0.1:{number}/api"))
        .ok_or_else(|| format!("Ports {API_PORT_MIN}–{API_PORT_MAX} are occupied. Close another instance and reopen Audiotheca."))
}

#[tauri::command]
fn workspace_path(home: State<AppHome>) -> String {
    home.0.display().to_string()
}

#[tauri::command]
fn hide_main_window(app: tauri::AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    window.hide().map_err(|e| e.to_string())
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle, api_child: State<'_, ApiChild>) -> Result<(), String> {
    stop_api_server(&api_child);
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn take_pending_opens(pending: State<PendingOpens>) -> Vec<String> {
    pending.0.lock().map(|mut list| std::mem::take(&mut *list)).unwrap_or_default()
}

/// Reads a Studio project (or, later, another supported file) the person chose.
/// Runs off the main thread so a large project does not freeze the window.
#[tauri::command(async)]
fn read_studio_file(path: String) -> Result<tauri::ipc::Response, String> {
    let path = PathBuf::from(path);
    if !has_extension(&path, STUDIO_READ_EXTENSIONS) {
        return Err("Studio cannot open this kind of file.".into());
    }
    studio_files::read_project(&path, STUDIO_MAX_FILE)
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

/// Saves a Studio project. Only `.audiotheca` files that start with the project signature are written.
/// Runs off the main thread so a large project does not freeze the window.
#[tauri::command(async)]
fn write_studio_project(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the project's bytes.".into());
    };
    let path = request
        .headers()
        .get("x-studio-path")
        .and_then(|v| v.to_str().ok())
        .and_then(percent_decode)
        .map(PathBuf::from)
        .ok_or("Missing the file path.")?;
    if !has_extension(&path, &["audiotheca"]) || !bytes.starts_with(STUDIO_PROJECT_SIGNATURE) {
        return Err("Only Studio projects can be saved here.".into());
    }
    if bytes.len() as u64 > STUDIO_MAX_FILE {
        return Err("This project is too large to save.".into());
    }
    studio_files::write_project(&path, bytes).map_err(|e| e.to_string())
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn quit_from_tray(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<ApiChild>() {
        stop_api_server(&state);
    }
    app.exit(0);
}

#[cfg(desktop)]
fn setup_system_tray(app: &tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "tray-show", "Show Audiotheca", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "tray-quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
    let icon = match app.default_window_icon() {
        Some(icon) => icon.clone(),
        None => {
            eprintln!("[audiotheca] tray: missing default window icon — skipping tray");
            return Ok(());
        }
    };

    let _tray = TrayIconBuilder::new()
        .icon(icon)
        .menu(&menu)
        .tooltip("Audiotheca")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-show" => show_main_window(app),
            "tray-quit" => quit_from_tray(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg(desktop)]
fn wire_close_requested(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let handle = app.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = handle.emit("close-requested", ());
            }
        });
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // A second launch (double-clicking a project while the app runs) hands its files to this one.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        let files = studio_files(argv.into_iter().skip(1));
        if files.is_empty() {
            show_main_window(app);
        } else {
            queue_opens(app, files);
        }
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            api_base_url,
            workspace_path,
            hide_main_window,
            quit_app,
            take_pending_opens,
            read_studio_file,
            write_studio_project,
            plugin_host::plugin_host_call,
            plugin_host::plugin_render,
            plugin_host::plugin_host_available
        ])
        .setup(|app| {
            let root = app_home_dir(app);
            if let Err(err) = std::fs::create_dir_all(&root) {
                eprintln!("[audiotheca] could not create app home {root:?}: {err}");
            }
            append_startup_log(&root, "Audiotheca desktop starting");
            app.manage(AppHome(root.clone()));
            app.manage(PendingOpens(Mutex::new(studio_files(std::env::args().skip(1)))));
            let api_port = pick_api_port();
            app.manage(ApiPort(api_port));
            let child = api_port.and_then(|port| spawn_api_server(app, &root, port));
            app.manage(ApiChild(Mutex::new(child)));
            app.manage(plugin_host::PluginHost::new(plugin_host::find_binary(app), &root));

            // The main window is built here rather than from the config alone, so panels the page
            // opens with window.open (Studio and dashboard panels in their own window) get a real
            // desktop window. Only blank pop-ups the page fills itself are allowed; links to other
            // pages keep going through the opener plugin.
            #[cfg(desktop)]
            {
                if let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() {
                    match tauri::WebviewWindowBuilder::from_config(app.handle(), &config)
                        .map(|builder| builder.on_new_window(panel_window_policy).build())
                    {
                        Ok(Ok(_)) => {}
                        Ok(Err(err)) | Err(err) => {
                            append_startup_log(&root, &format!("main window failed: {err}"));
                            return Err(err.into());
                        }
                    }
                }
            }

            #[cfg(desktop)]
            {
                if let Err(err) = setup_system_tray(app) {
                    eprintln!("[audiotheca] system tray unavailable: {err}");
                    append_startup_log(&root, &format!("system tray unavailable: {err}"));
                }
                wire_close_requested(&app.handle());
            }

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            match event {
                #[cfg(target_os = "macos")]
                RunEvent::Opened { urls } => {
                    let files = studio_files(
                        urls.iter()
                            .filter_map(|u| u.to_file_path().ok())
                            .map(|p| p.display().to_string()),
                    );
                    queue_opens(app_handle, files);
                }
                RunEvent::Exit | RunEvent::ExitRequested { .. } => {
                    if let Some(state) = app_handle.try_state::<ApiChild>() {
                        stop_api_server(&state);
                    }
                    if let Some(host) = app_handle.try_state::<plugin_host::PluginHost>() {
                        host.stop();
                    }
                }
                _ => {}
            }
        });
}

/// Panel windows open as `about:blank` and are filled by the page, which needs the default
/// pop-up so the page keeps a handle to it. Anything else is refused here.
#[cfg(desktop)]
fn panel_window_policy<R: tauri::Runtime>(
    url: tauri::Url,
    _features: tauri::webview::NewWindowFeatures,
) -> tauri::webview::NewWindowResponse<R> {
    if url.as_str() == "about:blank" {
        tauri::webview::NewWindowResponse::Allow
    } else {
        tauri::webview::NewWindowResponse::Deny
    }
}
