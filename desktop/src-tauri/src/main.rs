#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod logs;
mod secrets;
mod settings;
mod supervisor;
mod tray;

use serde::Serialize;
use serde_json::{json, Value};
use settings::Settings;
use std::{
    path::{Path, PathBuf},
    sync::{atomic::Ordering::SeqCst, Arc, Mutex},
};
use supervisor::{Paths, Supervisor};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

type Sup<'a> = State<'a, Arc<Supervisor>>;
struct DataDir(PathBuf);
struct Sys(Mutex<System>);

/// Backend methods the window may call directly. Anything involving credentials has its own command.
const ALLOWED: &[&str] = &[
    "state", "search", "playlists", "playlist.create", "playlist.rename", "playlist.delete", "playlist.removeTrack", "playlist.addUrl",
    "playlist.addTrack", "play.playlist", "play.track", "play.url", "control", "ytdlp.version", "ytdlp.update", "spotify.test", "prefs", "prefs.set",
    "cache.clear", "live.install", "stats", "stats.reset",
];

#[tauri::command]
async fn rpc(sup: Sup<'_>, method: String, params: Value) -> Result<Value, String> {
    if !ALLOWED.contains(&method.as_str()) {
        return Err("Not allowed.".into());
    }
    let reply = sup.call(&method, params).await;
    if method == "prefs.set" {
        sup.refresh_tray();
    }
    reply
}

#[tauri::command]
fn bot_state(sup: Sup) -> Value {
    sup.state()
}

#[tauri::command]
async fn bot_control(sup: Sup<'_>, action: String) -> Result<(), String> {
    match action.as_str() {
        "start" => sup.start_bot().await,
        "stop" => sup.stop_bot().await,
        "restart" => {
            sup.stop_bot().await?;
            sup.start_bot().await
        }
        _ => Err("Unknown action.".into()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsView {
    connect_on_launch: bool,
    start_with_windows: bool,
    spotify_id: Option<String>,
    has_token: bool,
    has_spotify_secret: bool,
    version: String,
}

#[tauri::command]
fn get_settings(app: AppHandle, sup: Sup, dir: State<DataDir>) -> SettingsView {
    let s = settings::load(&dir.0);
    SettingsView {
        connect_on_launch: s.connect_on_launch,
        start_with_windows: app.autolaunch().is_enabled().unwrap_or(false),
        spotify_id: s.spotify_id,
        has_token: sup.secrets.has("discord"),
        has_spotify_secret: sup.secrets.has("spotify"),
        version: app.package_info().version.to_string(),
    }
}

#[tauri::command]
fn set_options(app: AppHandle, dir: State<DataDir>, connect_on_launch: bool, start_with_windows: bool) -> Result<(), String> {
    let auto = app.autolaunch();
    if auto.is_enabled().unwrap_or(false) != start_with_windows {
        if start_with_windows { auto.enable() } else { auto.disable() }.map_err(|e| format!("Windows refused the change: {e}"))?;
    }
    settings::save(&dir.0, &Settings { connect_on_launch, ..settings::load(&dir.0) })
}

/// The token goes in and never comes back out to the window.
#[tauri::command]
async fn save_token(sup: Sup<'_>, token: String) -> Result<(), String> {
    let t = token.trim();
    let t = t.strip_prefix("Bot ").unwrap_or(t);
    if t.is_empty() {
        sup.stop_bot().await?;
        return sup.secrets.clear("discord");
    }
    if t.split('.').count() != 3 || t.len() < 50 || t.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(if tray::spanish(&sup.data()) {
            "Eso no parece un token de bot. Copialo de la página Bot del Portal de desarrolladores de Discord."
        } else {
            "That does not look like a bot token. Copy it from the Bot page of the Discord Developer Portal."
        }
        .into());
    }
    sup.secrets.set("discord", t)
}

#[tauri::command]
fn save_spotify(sup: Sup, dir: State<DataDir>, id: String, secret: String) -> Result<(), String> {
    let (id, secret) = (id.trim(), secret.trim());
    settings::save(&dir.0, &Settings { spotify_id: (!id.is_empty()).then(|| id.into()), ..settings::load(&dir.0) })?;
    if id.is_empty() {
        sup.secrets.clear("spotify")?;
    } else if !secret.is_empty() {
        sup.secrets.set("spotify", secret)?;
    }
    sup.push_spotify();
    Ok(())
}

#[tauri::command]
fn read_log(sup: Sup) -> Vec<String> {
    sup.logs.tail(500)
}

/// CPU and private memory, split into the bot, the tools it starts, and this window.
#[tauri::command]
async fn usage(sup: Sup<'_>, sys: State<'_, Sys>) -> Result<Value, String> {
    let mut s = sys.0.lock().unwrap_or_else(|e| e.into_inner());
    s.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_cpu().with_memory());
    let (me, bot) = (std::process::id(), sup.pid.load(SeqCst));
    let mut sums = [(0.0f32, 0u64); 3];
    for (pid, p) in s.processes() {
        let slot = if pid.as_u32() == bot {
            0
        } else {
            // Walk up to whichever of the two it descends from.
            let mut at = Some(*pid);
            let mut found = None;
            for _ in 0..8 {
                let Some(x) = at else { break };
                if x.as_u32() == bot { found = Some(1); break }
                if x.as_u32() == me { found = Some(2); break }
                at = s.process(x).and_then(|q| q.parent());
            }
            let Some(f) = found else { continue };
            f
        };
        sums[slot].0 += p.cpu_usage();
        sums[slot].1 += p.virtual_memory(); // on Windows this is the private commit, which does not double-count shared pages
    }
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f32;
    let part = |(cpu, memory): (f32, u64)| json!({ "cpu": cpu / cores, "memory": memory });
    Ok(json!({ "bot": part(sums[0]), "tools": part(sums[1]), "window": part(sums[2]) }))
}

#[tauri::command]
fn open_link(app: AppHandle, sup: Sup, target: String) -> Result<(), String> {
    let o = app.opener();
    match target.as_str() {
        "portal" => o.open_url("https://discord.com/developers/applications", None::<&str>),
        "spotify" => o.open_url("https://developer.spotify.com/dashboard", None::<&str>),
        "logs" => o.open_path(sup.logs.dir.to_string_lossy(), None::<&str>),
        "invite" => {
            // View channels, send messages, embed links, read history, connect, speak.
            let state = sup.state();
            let id = state["user"]["id"].as_str().filter(|s| s.chars().all(|c| c.is_ascii_digit())).ok_or("Start the bot first.")?;
            o.open_url(format!("https://discord.com/oauth2/authorize?client_id={id}&scope=bot&permissions=3230720"), None::<&str>)
        }
        _ => return Err("Unknown link.".into()),
    }
    .map_err(|e| e.to_string())
}

/// Opens the window, or brings it forward. While the app sits in the tray the window does not exist at all:
/// its web view would keep over 200 MB of memory for nothing.
pub fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    // Creating a window inside an event handler can deadlock on Windows, so it happens on its own thread.
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = open_window(&app) {
            app.state::<Arc<Supervisor>>().log("error", &format!("Could not open the window: {e}"));
        }
    });
}

fn open_window(app: &AppHandle) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("DiscordMusic")
        .inner_size(1120.0, 740.0)
        .min_inner_size(860.0, 600.0)
        .center()
        .decorations(false)
        .background_color(tauri::window::Color(32, 32, 32, 255))
        .build()
        .map(|_| ())
}

/// Closing only removes the window; the bot and the tray icon stay. Returns false the first time, so the page can explain that the bot keeps running.
#[tauri::command]
fn close_window(app: AppHandle, dir: State<DataDir>, confirmed: bool) -> bool {
    let s = settings::load(&dir.0);
    if !s.tray_notice_shown && !confirmed {
        return false;
    }
    if !s.tray_notice_shown {
        let _ = settings::save(&dir.0, &Settings { tray_notice_shown: true, ..s });
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.destroy();
    }
    true
}

fn paths(app: &AppHandle, data: &Path) -> tauri::Result<Paths> {
    // Development only: run the backend straight from the source tree, optionally with a test entry point.
    #[cfg(debug_assertions)]
    if let Ok(entry) = std::env::var("DM_BOT_ENTRY") {
        let vendor = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vendor");
        return Ok(Paths { node: vendor.join("node.exe"), entry: entry.into(), vendor, data: data.into() });
    }
    // Node does not accept the \\?\ prefix that resolved paths may carry.
    let res = app.path().resource_dir()?;
    let res = PathBuf::from(res.to_string_lossy().trim_start_matches(r"\\?\")).join("resources");
    let vendor = res.join("vendor");
    Ok(Paths { node: vendor.join("node.exe"), entry: res.join("bot").join("bot.mjs"), vendor, data: data.into() })
}

fn data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    #[cfg(debug_assertions)]
    if let Ok(d) = std::env::var("DM_DATA_DIR") {
        return Ok(d.into());
    }
    app.path().app_data_dir()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_window(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            rpc, bot_state, bot_control, get_settings, set_options, save_token, save_spotify, read_log, usage, open_link, close_window
        ])
        .setup(|app| {
            let h = app.handle().clone();
            let data = data_dir(&h)?;
            std::fs::create_dir_all(&data)?;
            let sup = Supervisor::new(h.clone(), paths(&h, &data)?);
            if settings::load(&data).connect_on_launch && sup.secrets.has("discord") {
                sup.want();
            }
            app.manage(sup.clone());
            app.manage(DataDir(data));
            app.manage(Sys(Mutex::new(System::new())));
            tray::build(&h)?;
            if !std::env::args().any(|a| a == "--hidden") {
                open_window(&h)?;
            }
            sup.spawn();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start DiscordMusic")
        .run(|app, e| match e {
            // No code means "the last window closed", which is not a reason to stop the bot.
            tauri::RunEvent::ExitRequested { api, code: None, .. } => api.prevent_exit(),
            tauri::RunEvent::Exit => app.state::<Arc<Supervisor>>().shutdown(),
            _ => {}
        });
}
