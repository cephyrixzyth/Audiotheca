//! Bridge to `audiotheca-plugin-host`, the native program that runs third-party plugins
//! (VST3, AU, LV2, CLAP) for Studio. It is started on first use and spoken to with one JSON
//! object per line on its stdin/stdout. Studio never passes file paths for renders: audio goes
//! in and out as bytes, through temporary files this module owns.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager, State};

/// Commands the web view may send as they are. Renders go through `plugin_render`.
const PASS_THROUGH: &[&str] = &["ping", "list", "scan", "edit", "close-editor"];
/// Rendered audio larger than this is refused (about 40 minutes of stereo 32-bit at 96 kHz).
const MAX_AUDIO_BYTES: usize = 2 * 1024 * 1024 * 1024;

type Pending = Arc<Mutex<HashMap<u64, Sender<Value>>>>;
/// Where the host's progress events (scan steps) go.
pub type EventSink = Arc<dyn Fn(Value) + Send + Sync>;

fn app_events(app: &tauri::AppHandle) -> EventSink {
    let app = app.clone();
    Arc::new(move |value| {
        let _ = app.emit("plugin-host-event", value);
    })
}

struct Running {
    child: Child,
    stdin: ChildStdin,
}

pub struct PluginHost {
    running: Mutex<Option<Running>>,
    pending: Pending,
    next: AtomicU64,
    binary: Option<PathBuf>,
    work: PathBuf,
}

impl PluginHost {
    pub fn new(binary: Option<PathBuf>, home: &Path) -> Self {
        let work = home.join("plugin-host");
        let renders = work.join("renders");
        let _ = std::fs::create_dir_all(&renders);
        clear_stale_renders(&renders);
        PluginHost {
            running: Mutex::new(None),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next: AtomicU64::new(1),
            binary,
            work,
        }
    }

    fn ensure_started(&self, events: &EventSink) -> Result<(), String> {
        let mut guard = self
            .running
            .lock()
            .map_err(|_| "plugin host lock poisoned")?;
        if let Some(run) = guard.as_mut() {
            if run.child.try_wait().map(|s| s.is_none()).unwrap_or(false) {
                return Ok(());
            }
            *guard = None;
            self.fail_all("The plugin host stopped (a plugin may have crashed).");
        }
        let binary = self
            .binary
            .as_ref()
            .ok_or("The plugin host is not installed with this copy of Audiotheca.")?;
        let mut child = Command::new(binary)
            .arg(self.work.join("cache"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start the plugin host: {e}"))?;
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take();
        let pending = self.pending.clone();
        let handle = events.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let Ok(value) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(id) = value.get("id").and_then(Value::as_u64) {
                    if let Some(tx) = pending.lock().ok().and_then(|mut p| p.remove(&id)) {
                        let _ = tx.send(value);
                    }
                } else if value.get("event").is_some() {
                    handle(value);
                }
            }
            // The host exited: wake everyone still waiting.
            if let Ok(mut p) = pending.lock() {
                for (_, tx) in p.drain() {
                    let _ = tx.send(json!({"ok": false, "error": "The plugin host stopped (a plugin may have crashed)."}));
                }
            }
        });
        if let Some(stderr) = stderr {
            let log = self.work.join("host.log");
            rotate_log(&log, HOST_LOG_LIMIT);
            std::thread::spawn(move || {
                let mut file = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(log)
                    .ok();
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    if let Some(f) = file.as_mut() {
                        let _ = writeln!(f, "{line}");
                    }
                }
            });
        }
        *guard = Some(Running { child, stdin });
        Ok(())
    }

    fn is_running(&self) -> bool {
        match self.running.lock() {
            Ok(mut guard) => guard
                .as_mut()
                .map(|run| run.child.try_wait().map(|s| s.is_none()).unwrap_or(false))
                .unwrap_or(false),
            Err(_) => false,
        }
    }

    fn fail_all(&self, message: &str) {
        if let Ok(mut p) = self.pending.lock() {
            for (_, tx) in p.drain() {
                let _ = tx.send(json!({"ok": false, "error": message}));
            }
        }
    }

    /// Sends one request and waits for its answer (no time limit: plugin windows stay open
    /// as long as the person needs).
    pub fn call(&self, events: &EventSink, cmd: &str, args: Value) -> Result<Value, String> {
        self.ensure_started(events)?;
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let mut request = match args {
            Value::Object(map) => map,
            Value::Null => serde_json::Map::new(),
            _ => return Err("Plugin host arguments must be an object.".into()),
        };
        request.insert("id".into(), json!(id));
        request.insert("cmd".into(), json!(cmd));
        let (tx, rx) = channel();
        self.pending.lock().map_err(|_| "lock")?.insert(id, tx);
        {
            let mut guard = self.running.lock().map_err(|_| "lock")?;
            let run = guard.as_mut().ok_or("The plugin host is not running.")?;
            let line = serde_json::to_string(&Value::Object(request)).map_err(|e| e.to_string())?;
            if writeln!(run.stdin, "{line}")
                .and_then(|_| run.stdin.flush())
                .is_err()
            {
                self.pending.lock().map_err(|_| "lock")?.remove(&id);
                return Err("The plugin host is not responding.".into());
            }
        }
        // The host can exit between the start check and the write above, after its
        // reader thread has already woken everyone who was waiting. Nothing would
        // then answer this request, so keep checking that the host is still alive.
        let answer = loop {
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(value) => break value,
                Err(RecvTimeoutError::Disconnected) => {
                    return Err("The plugin host stopped.".to_string())
                }
                Err(RecvTimeoutError::Timeout) => {
                    if self.is_running() {
                        continue;
                    }
                    // Leave time for an answer that was already on its way.
                    if let Ok(value) = rx.recv_timeout(Duration::from_millis(500)) {
                        break value;
                    }
                    if let Ok(mut pending) = self.pending.lock() {
                        pending.remove(&id);
                    }
                    return Err("The plugin host stopped (a plugin may have crashed).".to_string());
                }
            }
        };
        if answer.get("ok").and_then(Value::as_bool) == Some(false) {
            return Err(answer
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Plugin host error")
                .to_string());
        }
        Ok(answer)
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.running.lock() {
            if let Some(mut run) = guard.take() {
                let _ = writeln!(run.stdin, "{{\"id\":0,\"cmd\":\"quit\"}}");
                let _ = run.stdin.flush();
                for _ in 0..20 {
                    if run.child.try_wait().map(|s| s.is_some()).unwrap_or(true) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                let _ = run.child.kill();
            }
        }
    }

    fn temp_file(&self, label: &str) -> PathBuf {
        let n = self.next.fetch_add(1, Ordering::SeqCst);
        self.work
            .join("renders")
            .join(format!("{}-{n}-{label}.wav", std::process::id()))
    }
}

/// The host log starts a fresh file once it passes this size; one older file is kept.
const HOST_LOG_LIMIT: u64 = 2 * 1024 * 1024;

fn rotate_log(log: &Path, limit: u64) {
    let too_big = std::fs::metadata(log)
        .map(|m| m.len() > limit)
        .unwrap_or(false);
    if too_big {
        let mut old = log.as_os_str().to_owned();
        old.push(".1");
        let old = PathBuf::from(old);
        let _ = std::fs::remove_file(&old);
        let _ = std::fs::rename(log, old);
    }
}

/// A render is refused past an hour of audio, so a file this old is no longer in use.
const STALE_RENDER: Duration = Duration::from_secs(6 * 60 * 60);

/// Removes render files a crash or forced quit left behind (each can be gigabytes).
fn clear_stale_renders(renders: &Path) {
    let Ok(entries) = std::fs::read_dir(renders) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_wav = path.extension().and_then(|e| e.to_str()) == Some("wav");
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .map(|age| age > STALE_RENDER)
            .unwrap_or(false);
        if is_wav && old && path.is_file() {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Finds the host next to the app (development builds, portable installs) or in its resources.
pub fn find_binary(app: &tauri::App) -> Option<PathBuf> {
    let name = format!("audiotheca-plugin-host{}", std::env::consts::EXE_SUFFIX);
    if let Ok(path) = std::env::var("AUDIOTHECA_PLUGIN_HOST") {
        let p = PathBuf::from(path);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let sibling = exe.with_file_name(&name);
        if sibling.is_file() {
            return Some(sibling);
        }
    }
    let resource = app.path().resource_dir().ok()?;
    let host = resource.join("plugin-host");
    [
        host.join(&name),
        // macOS keeps the host as an app bundle so its windows behave like any app's.
        host.join("audiotheca-plugin-host.app")
            .join("Contents")
            .join("MacOS")
            .join(&name),
        resource.join(&name),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

/// Keeps only the request fields the host needs, so the web view cannot pass file paths.
pub fn render_request(
    header: &Value,
    input: Option<&Path>,
    output: &Path,
) -> Result<Value, String> {
    let chain = header
        .get("chain")
        .and_then(Value::as_array)
        .ok_or("A render needs a plugin chain.")?;
    if chain.is_empty() || chain.len() > 32 {
        return Err("A plugin chain holds 1 to 32 plugins.".into());
    }
    let mut out = serde_json::Map::new();
    out.insert("chain".into(), Value::Array(chain.clone()));
    out.insert("output".into(), json!(output.to_string_lossy()));
    out.insert(
        "input".into(),
        input
            .map(|p| json!(p.to_string_lossy()))
            .unwrap_or(Value::Null),
    );
    for key in ["sampleRate", "length", "tail", "bpm"] {
        if let Some(v) = header.get(key).and_then(Value::as_f64) {
            if !v.is_finite() || v < 0.0 {
                return Err(format!("{key} must be a positive number."));
            }
            out.insert(key.into(), json!(v));
        }
    }
    if let Some(length) = out.get("length").and_then(Value::as_f64) {
        if length > 3600.0 {
            return Err("Renders are limited to an hour.".into());
        }
    }
    if let Some(notes) = header.get("notes").and_then(Value::as_array) {
        if notes.len() > 100_000 {
            return Err("Too many notes for one render.".into());
        }
        out.insert("notes".into(), Value::Array(notes.clone()));
    }
    Ok(Value::Object(out))
}

#[tauri::command]
pub async fn plugin_host_call(
    app: tauri::AppHandle,
    cmd: String,
    args: Value,
) -> Result<Value, String> {
    if !PASS_THROUGH.contains(&cmd.as_str()) {
        return Err(format!(
            "The plugin host does not take '{cmd}' from Studio."
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let host = app.state::<PluginHost>();
        host.call(&app_events(&app), &cmd, args)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Renders audio (the request body, a WAV file, or nothing for an instrument) through a
/// plugin chain described in the `x-render` header (JSON, percent-encoded). Answers with a
/// 32-bit float WAV.
#[tauri::command]
pub async fn plugin_render(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let header = request
        .headers()
        .get("x-render")
        .and_then(|v| v.to_str().ok())
        .and_then(crate::percent_decode)
        .ok_or("Missing the render description.")?;
    let header: Value = serde_json::from_str(&header).map_err(|e| e.to_string())?;
    let body = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        _ => Vec::new(),
    };
    if body.len() > MAX_AUDIO_BYTES {
        return Err("This audio is too large to render.".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let host = app.state::<PluginHost>();
        let input = if body.is_empty() {
            None
        } else {
            Some(host.temp_file("in"))
        };
        let output = host.temp_file("out");
        if let Some(path) = &input {
            std::fs::write(path, &body).map_err(|e| e.to_string())?;
        }
        let args = render_request(&header, input.as_deref(), &output);
        let result = args.and_then(|a| host.call(&app_events(&app), "render", a));
        if let Some(path) = &input {
            let _ = std::fs::remove_file(path);
        }
        let read = result.and_then(|_| std::fs::read(&output).map_err(|e| e.to_string()));
        let _ = std::fs::remove_file(&output);
        read
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn plugin_host_available(host: State<PluginHost>) -> bool {
    host.binary.is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn render_request_keeps_only_known_fields() {
        let header = json!({
            "chain": [{"id": "VST3-Gain"}],
            "input": "/etc/passwd",
            "output": "/tmp/evil.wav",
            "sampleRate": 48000.0,
            "bpm": 120.0,
            "notes": [{"pitch": 60, "time": 0.0, "length": 1.0}]
        });
        let out = render_request(&header, None, Path::new("/work/out.wav")).unwrap();
        assert_eq!(out["output"], "/work/out.wav");
        assert_eq!(out["input"], Value::Null);
        assert_eq!(out["sampleRate"], 48000.0);
        assert_eq!(out["notes"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn host_log_rotates_past_the_limit() {
        let dir = std::env::temp_dir().join(format!("audiotheca-host-log-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let log = dir.join("host.log");
        std::fs::write(&log, vec![b'x'; 64]).unwrap();
        rotate_log(&log, 1024);
        assert!(log.is_file(), "a small log is left alone");
        rotate_log(&log, 16);
        assert!(!log.exists());
        assert_eq!(std::fs::read(dir.join("host.log.1")).unwrap().len(), 64);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn call_fails_instead_of_waiting_when_the_host_is_gone() {
        let home =
            std::env::temp_dir().join(format!("audiotheca-host-gone-{}", std::process::id()));
        // A program that exits at once stands in for a host that crashed on start.
        // cmd.exe reads stdin and stays alive. where.exe without a pattern exits immediately.
        let quick_exit = if cfg!(windows) { "where" } else { "true" };
        let binary = which(quick_exit).expect("missing quick-exit fixture");
        let host = PluginHost::new(Some(binary), &home);
        let sink: EventSink = Arc::new(|_| {});
        let started = std::time::Instant::now();
        let result = host.call(&sink, "list", Value::Null);
        assert!(result.is_err());
        assert!(started.elapsed() < Duration::from_secs(10));
        let _ = std::fs::remove_dir_all(&home);
    }

    fn which(name: &str) -> Option<PathBuf> {
        let paths = std::env::var_os("PATH")?;
        std::env::split_paths(&paths)
            .map(|dir| dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX)))
            .find(|p| p.is_file())
    }

    #[test]
    fn startup_clears_only_old_render_files() {
        let home =
            std::env::temp_dir().join(format!("audiotheca-host-clean-{}", std::process::id()));
        let renders = home.join("plugin-host").join("renders");
        std::fs::create_dir_all(&renders).unwrap();
        let long_ago = std::time::SystemTime::now() - STALE_RENDER - Duration::from_secs(60);
        for name in ["123-4-out.wav", "notes.txt"] {
            std::fs::write(renders.join(name), b"stale").unwrap();
            let file = std::fs::File::options()
                .write(true)
                .open(renders.join(name))
                .unwrap();
            file.set_modified(long_ago).unwrap();
        }
        // A render another window is writing right now.
        std::fs::write(renders.join("123-5-in.wav"), b"fresh").unwrap();
        let _host = PluginHost::new(None, &home);
        assert!(!renders.join("123-4-out.wav").exists());
        assert!(renders.join("123-5-in.wav").exists());
        assert!(renders.join("notes.txt").exists());
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn render_request_refuses_bad_input() {
        assert!(render_request(&json!({"chain": []}), None, Path::new("/o.wav")).is_err());
        assert!(render_request(&json!({}), None, Path::new("/o.wav")).is_err());
        assert!(render_request(
            &json!({"chain": [{}], "length": 9999.0}),
            None,
            Path::new("/o.wav")
        )
        .is_err());
        assert!(render_request(
            &json!({"chain": [{}], "tail": -1.0}),
            None,
            Path::new("/o.wav")
        )
        .is_err());
    }

    /// Talks to a real host build: AUDIOTHECA_PLUGIN_HOST names the binary and
    /// AUDIOTHECA_PLUGIN_HOST_BUILD the CMake build holding the test plugins.
    #[test]
    fn renders_through_a_real_host_when_one_is_built() {
        let (Ok(binary), Ok(build)) = (
            std::env::var("AUDIOTHECA_PLUGIN_HOST"),
            std::env::var("AUDIOTHECA_PLUGIN_HOST_BUILD"),
        ) else {
            return;
        };
        let home =
            std::env::temp_dir().join(format!("audiotheca-host-test-{}", std::process::id()));
        let host = PluginHost::new(Some(PathBuf::from(binary)), &home);
        let seen = Arc::new(Mutex::new(0usize));
        let counter = seen.clone();
        let events: EventSink = Arc::new(move |_| *counter.lock().unwrap() += 1);
        let pong = host.call(&events, "ping", json!({})).expect("ping");
        assert!(pong["formats"].as_str().unwrap_or("").contains("CLAP"));
        let clap = Path::new(&build).join("HostTestGain_artefacts/Release/CLAP");
        let found = host
            .call(&events, "scan", json!({"rescan": true, "paths": [clap]}))
            .expect("scan");
        let gain = found["plugins"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["format"] == "CLAP" && p["name"] == "Host Test Gain")
            .cloned()
            .expect("CLAP gain plugin");
        assert!(*seen.lock().unwrap() > 0, "scan reports progress");
        let output = host.temp_file("out");
        let request = render_request(&json!({"chain": [{"id": gain["id"]}], "sampleRate": 48000.0, "length": 0.5, "tail": 0.0}), None, &output).unwrap();
        let done = host.call(&events, "render", request).expect("render");
        assert_eq!(done["sampleRate"].as_f64(), Some(48000.0));
        assert!(std::fs::metadata(&output)
            .map(|m| m.len() > 44)
            .unwrap_or(false));
        let err = host.call(&events, "render", json!({"chain": [{"id": "CLAP-Nothing"}], "output": host.temp_file("x").to_string_lossy(), "length": 0.1}));
        assert!(err.unwrap_err().contains("Nothing"));
        host.stop();
        let _ = std::fs::remove_dir_all(home);
    }
}
