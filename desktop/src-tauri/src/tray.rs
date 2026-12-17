use crate::{show_window, supervisor::Supervisor};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Wry,
};

/// The language chosen in the app, read from the backend's preferences.
pub fn spanish(data: &Path) -> bool {
    let saved = std::fs::read(data.join("preferences.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    saved.map(|p| p["language"] == "es").unwrap_or(false)
}

pub struct TrayItems {
    open: MenuItem<Wry>,
    exit: MenuItem<Wry>,
    status: MenuItem<Wry>,
    start: MenuItem<Wry>,
    stop: MenuItem<Wry>,
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str, on: bool| MenuItem::with_id(app, id, text, on, None::<&str>);
    let status = item("status", "Bot: offline", false)?;
    let start = item("start", "Start bot", true)?;
    let stop = item("stop", "Stop bot", false)?;
    let (open, exit) = (item("open", "Open dashboard", true)?, item("exit", "Exit completely", true)?);
    let menu = Menu::with_items(app, &[
        &open, &status, &PredefinedMenuItem::separator(app)?,
        &start, &stop, &PredefinedMenuItem::separator(app)?,
        &exit,
    ])?;
    app.manage(TrayItems { open, exit, status, start, stop });
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().expect("bundled icon").clone())
        .tooltip("DiscordMusic: offline")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_window(tray.app_handle());
            }
        })
        .on_menu_event(|app, e| {
            let sup = app.state::<Arc<Supervisor>>().inner().clone();
            match e.id().as_ref() {
                "open" => show_window(app),
                "start" => {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = sup.start_bot().await {
                            sup.log("error", &e);
                            show_window(&app);
                        }
                    });
                }
                "stop" => {
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = sup.stop_bot().await {
                            sup.log("error", &e);
                        }
                    });
                }
                "exit" => quit(app),
                _ => {}
            }
        })
        .build(app)?;
    Ok(())
}

fn quit(app: &AppHandle) {
    let app = app.clone();
    // Off the UI thread: waiting for the bot to disconnect must not freeze the window.
    std::thread::spawn(move || {
        app.state::<Arc<Supervisor>>().shutdown();
        app.exit(0);
    });
}

pub fn refresh(app: &AppHandle, s: &Value) {
    let Some(items) = app.try_state::<TrayItems>() else { return };
    let status = s["status"].as_str().unwrap_or("offline");
    let song = s["players"].as_array().into_iter().flatten().find_map(|p| p["current"]["title"].as_str());
    let idle = matches!(status, "offline" | "error");
    let es = spanish(&app.state::<Arc<Supervisor>>().data());
    let status_text = match (es, status) {
        (true, "online") => "en línea",
        (true, "connecting") => "conectando",
        (true, "reconnecting") => "reconectando",
        (true, "error") => "necesita atención",
        (true, _) => "desconectado",
        (false, s) => s,
    };
    let _ = items.open.set_text(if es { "Abrir DiscordMusic" } else { "Open dashboard" });
    let _ = items.exit.set_text(if es { "Salir por completo" } else { "Exit completely" });
    let _ = items.start.set_text(if es { "Iniciar bot" } else { "Start bot" });
    let _ = items.stop.set_text(if es { "Detener bot" } else { "Stop bot" });
    let _ = items.status.set_text(format!("Bot: {status_text}"));
    let _ = items.start.set_enabled(idle);
    let _ = items.stop.set_enabled(!idle);
    let tip: String = format!("DiscordMusic: {}", song.unwrap_or(status_text)).chars().take(120).collect();
    if let Some(t) = app.tray_by_id("main") {
        let _ = t.set_tooltip(Some(tip));
    }
}
