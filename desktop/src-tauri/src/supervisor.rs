//! Runs the bot backend as a separate process, talks to it over private pipes and restarts it if it crashes.
use crate::{logs::Logs, secrets::Secrets, settings};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::SeqCst},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;
use windows::Win32::{Foundation::HANDLE, System::JobObjects::*};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const CRASH_WINDOW: Duration = Duration::from_secs(300);
const MAX_CRASHES: usize = 5;

type Reply = Result<Value, String>;

/// Every process in the job dies when the last handle closes, so nothing outlives this app, even if it is killed.
struct Job(HANDLE);
// SAFETY: a job handle is only a kernel reference and may be used from any thread.
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Job {
    fn new() -> windows::core::Result<Self> {
        unsafe {
            let job = CreateJobObjectW(None, None)?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info as *const _ as *const _, size_of_val(&info) as u32)?;
            Ok(Self(job))
        }
    }
    fn add(&self, child: &Child) -> windows::core::Result<()> {
        unsafe { AssignProcessToJobObject(self.0, HANDLE(child.as_raw_handle())) }
    }
}

pub struct Paths {
    pub node: PathBuf,
    pub entry: PathBuf,
    pub vendor: PathBuf,
    pub data: PathBuf,
}

pub struct Supervisor {
    app: AppHandle,
    paths: Paths,
    pub secrets: Secrets,
    pub logs: Logs,
    job: Option<Job>,
    stdin: Mutex<Option<ChildStdin>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Reply>>>,
    next_id: AtomicU64,
    pub pid: AtomicU32,
    /// The user wants the bot connected; survives crashes of the backend.
    wanted: AtomicBool,
    exiting: AtomicBool,
    crashes: Mutex<Vec<Instant>>,
    /// Last known bot state. "backend" tells whether the process itself is up.
    state: Mutex<Value>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Supervisor {
    pub fn new(app: AppHandle, paths: Paths) -> Arc<Self> {
        Arc::new(Self {
            app,
            secrets: Secrets::new(&paths.data),
            logs: Logs::new(&paths.data),
            paths,
            job: Job::new().ok(),
            stdin: Mutex::default(),
            pending: Mutex::default(),
            next_id: AtomicU64::new(1),
            pid: AtomicU32::new(0),
            wanted: AtomicBool::new(false),
            exiting: AtomicBool::new(false),
            crashes: Mutex::default(),
            state: Mutex::new(offline("starting", None)),
        })
    }

    pub fn data(&self) -> PathBuf {
        self.paths.data.clone()
    }

    /// Re-reads the language for the tray menu.
    pub fn refresh_tray(&self) {
        crate::tray::refresh(&self.app, &self.state());
    }

    fn say(&self, en: &str, es: &str) -> String {
        if crate::tray::spanish(&self.paths.data) { es } else { en }.to_string()
    }

    pub fn state(&self) -> Value {
        lock(&self.state).clone()
    }

    fn set_state(&self, s: Value) {
        *lock(&self.state) = s.clone();
        crate::tray::refresh(&self.app, &s);
        let _ = self.app.emit("state", s);
    }

    pub fn log(&self, level: &str, message: &str) {
        let time = now_iso();
        self.logs.write(&time, level, message);
        let _ = self.app.emit("log", json!({ "time": time, "level": level, "message": message }));
    }

    pub fn spawn(self: &Arc<Self>) {
        if self.exiting.load(SeqCst) {
            return;
        }
        let mut cmd = Command::new(&self.paths.node);
        cmd.args(["--optimize-for-size", "--max-semi-space-size=1"]) // favour memory over speed
            .arg(&self.paths.entry)
            .arg("--data").arg(&self.paths.data)
            .arg("--vendor").arg(&self.paths.vendor)
            .env_remove("NODE_OPTIONS")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let m = format!("The bot program could not start: {e}. Reinstalling the app should fix this.");
                self.log("error", &m);
                return self.set_state(offline("failed", Some(&m)));
            }
        };
        if let Some(Err(e)) = self.job.as_ref().map(|j| j.add(&child)) {
            self.log("warn", &format!("job object: {e}"));
        }
        self.pid.store(child.id(), SeqCst);
        *lock(&self.stdin) = child.stdin.take();

        let stderr = child.stderr.take().expect("piped");
        let me = self.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                me.log("warn", &line);
            }
        });
        let stdout = child.stdout.take().expect("piped");
        let me = self.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                me.on_line(&line);
            }
            let status = child.wait().map(|s| s.to_string()).unwrap_or_default();
            me.on_exit(&status);
        });
    }

    fn on_line(self: &Arc<Self>, line: &str) {
        let Ok(mut v) = serde_json::from_str::<Value>(line) else { return };
        if let Some(id) = v["id"].as_u64() {
            if let Some(tx) = lock(&self.pending).remove(&id) {
                let reply = match v["error"].as_str() {
                    Some(e) => Err(e.to_string()),
                    None => Ok(v["result"].take()),
                };
                let _ = tx.send(reply);
            }
            return;
        }
        let mut data = v["data"].take();
        match v["event"].as_str() {
            Some("ready") => {
                self.set_state(offline("running", None));
                self.push_spotify();
                let me = self.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(p) = me.call("playlists", json!({})).await {
                        let _ = me.app.emit("playlists", p);
                    }
                    if me.wanted.load(SeqCst) {
                        if let Err(e) = me.start_bot().await {
                            me.log("error", &e);
                        }
                    }
                });
            }
            Some("state") => {
                data["backend"] = "running".into();
                self.set_state(data);
            }
            Some("playlists") => {
                let _ = self.app.emit("playlists", data);
            }
            Some("log") => {
                let s = |k: &str| data[k].as_str().unwrap_or_default();
                self.logs.write(s("time"), s("level"), s("message"));
                let _ = self.app.emit("log", &data);
            }
            _ => {}
        }
    }

    fn on_exit(self: &Arc<Self>, status: &str) {
        self.pid.store(0, SeqCst);
        *lock(&self.stdin) = None;
        lock(&self.pending).clear(); // drops the senders: every waiting call fails right away
        if self.exiting.load(SeqCst) {
            return;
        }
        let count = {
            let mut c = lock(&self.crashes);
            c.retain(|t| t.elapsed() < CRASH_WINDOW);
            c.push(Instant::now());
            c.len()
        };
        if count > MAX_CRASHES {
            let m = self.say("The bot keeps stopping unexpectedly. Check the log in Settings, then start it again.", "El bot se cierra una y otra vez. Mirá el registro en Ajustes y volvé a iniciarlo.");
            self.log("error", &m);
            return self.set_state(offline("failed", Some(&m)));
        }
        let wait = 1u64 << (count - 1);
        self.log("warn", &format!("The bot process stopped unexpectedly ({status}). Restarting in {wait}s"));
        self.set_state(offline("restarting", Some(&self.say("The bot stopped unexpectedly and is restarting.", "El bot se cerró de golpe y se está reiniciando."))));
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(wait));
            me.spawn();
        });
    }

    fn send(&self, v: &Value) -> Result<(), String> {
        let mut g = lock(&self.stdin);
        let s = g.as_mut().ok_or("The bot process is not running.")?;
        writeln!(s, "{v}").and_then(|_| s.flush()).map_err(|_| "The bot process is not responding.".into())
    }

    pub async fn call(&self, method: &str, params: Value) -> Reply {
        let id = self.next_id.fetch_add(1, SeqCst);
        let (tx, rx) = oneshot::channel();
        lock(&self.pending).insert(id, tx);
        if let Err(e) = self.send(&json!({ "id": id, "method": method, "params": params })) {
            lock(&self.pending).remove(&id);
            return Err(e);
        }
        match tokio::time::timeout(Duration::from_secs(200), rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err("The bot process stopped before answering.".into()),
            Err(_) => {
                lock(&self.pending).remove(&id);
                Err("The bot took too long to answer.".into())
            }
        }
    }

    pub fn push_spotify(self: &Arc<Self>) {
        let params = json!({ "id": settings::load(&self.paths.data).spotify_id, "secret": self.secrets.get("spotify") });
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            let _ = me.call("spotify.configure", params).await;
        });
    }

    pub fn want(&self) {
        self.wanted.store(true, SeqCst);
    }

    pub async fn start_bot(self: &Arc<Self>) -> Result<(), String> {
        let token = self.secrets.get("discord").ok_or_else(|| self.say("Add your Discord bot token in Settings first.", "Primero agregá el token de tu bot en Ajustes."))?;
        self.want();
        match self.state()["backend"].as_str() {
            Some("running") => self.call("bot.start", json!({ "token": token })).await.map(|_| ()),
            Some("failed") => {
                // It gave up after repeated crashes. Starting again is an explicit request, so try afresh.
                lock(&self.crashes).clear();
                self.set_state(offline("starting", None));
                self.spawn();
                Ok(())
            }
            _ => Ok(()), // starting up: the "ready" event connects the bot
        }
    }

    pub async fn stop_bot(&self) -> Result<(), String> {
        self.wanted.store(false, SeqCst);
        if self.state()["backend"] != "running" {
            return Ok(());
        }
        self.call("bot.stop", json!({})).await.map(|_| ())
    }

    /// Asks the backend to disconnect cleanly and waits for it. The job object covers the case where it hangs.
    pub fn shutdown(&self) {
        if self.exiting.swap(true, SeqCst) {
            return;
        }
        let _ = self.send(&json!({ "id": 0, "method": "shutdown" }));
        let until = Instant::now() + Duration::from_secs(4);
        while self.pid.load(SeqCst) != 0 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

fn offline(backend: &str, error: Option<&str>) -> Value {
    let status = match backend {
        "failed" => "error",
        "restarting" => "reconnecting",
        _ => "offline",
    };
    json!({ "backend": backend, "status": status, "error": error, "ping": null, "user": null, "guilds": [], "players": [] })
}

/// Current UTC time as ISO 8601, without pulling in a date library.
fn now_iso() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let s = d.as_secs() % 86400;
    let z = (d.as_secs() / 86400) as i64 + 719468;
    let (era, doe) = (z.div_euclid(146097), z.rem_euclid(146097));
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let day = doy - (153 * mp + 2) / 5 + 1;
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", s / 3600, s / 60 % 60, s % 60, d.subsec_millis())
}
