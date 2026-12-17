use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Connect the bot as soon as the app opens.
    pub connect_on_launch: bool,
    /// Not secret; the Spotify client secret is stored with the credentials.
    pub spotify_id: Option<String>,
    /// The "still running in the tray" notice was shown.
    pub tray_notice_shown: bool,
}

pub fn load(dir: &Path) -> Settings {
    fs::read(dir.join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save(dir: &Path, s: &Settings) -> Result<(), String> {
    let tmp = dir.join("settings.json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(tmp, dir.join("settings.json")).map_err(|e| e.to_string())
}
