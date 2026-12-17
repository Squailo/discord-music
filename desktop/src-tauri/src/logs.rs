//! A small rotating log file (two files of at most 1 MB). Messages arrive already redacted by the backend.
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

const MAX: u64 = 1_000_000;

pub struct Logs {
    pub dir: PathBuf,
    lock: Mutex<()>,
}

impl Logs {
    pub fn new(data: &Path) -> Self {
        let dir = data.join("logs");
        let _ = fs::create_dir_all(&dir);
        Self { dir, lock: Mutex::new(()) }
    }
    fn file(&self) -> PathBuf {
        self.dir.join("discordmusic.log")
    }
    pub fn write(&self, time: &str, level: &str, message: &str) {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let file = self.file();
        if fs::metadata(&file).map(|m| m.len() > MAX).unwrap_or(false) {
            let _ = fs::rename(&file, self.dir.join("discordmusic.old.log"));
        }
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(file) {
            let _ = writeln!(f, "{time} {level:<5} {}", message.replace('\n', "\n    "));
        }
    }
    pub fn tail(&self, lines: usize) -> Vec<String> {
        let text = fs::read(self.file()).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        let all: Vec<&str> = text.lines().collect();
        all[all.len().saturating_sub(lines)..].iter().map(|s| s.to_string()).collect()
    }
}
