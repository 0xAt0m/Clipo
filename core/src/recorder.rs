//! Buffer vidéo roulant : ffmpeg capture l'écran et écrit des segments MPEG-TS
//! de 2 secondes ; les plus anciens sont supprimés au fur et à mesure.

use crate::config::Config;
use crate::ffmpeg::{self, Grab, Pipeline};
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};

pub const SEGMENT_SECS: u64 = 2;
/// Segments figés d'affilée (capture d'une fenêtre) avant de repasser sur l'écran.
const FROZEN_LIMIT: u32 = 3;

#[derive(Clone, Debug)]
pub struct Segment {
    pub path: PathBuf,
    pub run: u32,
    pub index: u32,
    pub created: SystemTime,
}

pub struct Recorder {
    dir: PathBuf,
    stop: Arc<AtomicBool>,
    /// Nombre de redémarrages consécutifs ratés (diagnostic).
    pub failures: Arc<AtomicU32>,
    thread: Option<JoinHandle<()>>,
}

fn spawn(ffmpeg: &Path, cfg: &Config, enc: Pipeline, dir: &Path, run: u32, hwnd: u64) -> std::io::Result<Child> {
    let log = File::create(dir.join("recorder.log"))?;
    let pattern = dir.join(format!("r{run:04}_%06d.ts"));
    ffmpeg::command(ffmpeg)
        .args(["-loglevel", "warning", "-y"])
        .args(ffmpeg::capture_args(cfg, enc, hwnd))
        .args(["-an", "-f", "segment", "-segment_format", "mpegts"])
        .args(["-segment_time", &SEGMENT_SECS.to_string(), "-reset_timestamps", "0"])
        .arg(pattern)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::from(log))
        .spawn()
}

fn quit(child: &mut Child) {
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(b"q");
    }
    for _ in 0..30 {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub fn list_segments(dir: &Path) -> Vec<Segment> {
    let mut v = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir) else { return v };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        // r0001_000042.ts
        let Some(stem) = name.strip_suffix(".ts").and_then(|s| s.strip_prefix('r')) else { continue };
        let Some((run, index)) = stem.split_once('_') else { continue };
        let (Ok(run), Ok(index)) = (run.parse(), index.parse()) else { continue };
        let Ok(meta) = e.metadata() else { continue };
        let Ok(created) = meta.created().or_else(|_| meta.modified()) else { continue };
        v.push(Segment { path: e.path(), run, index, created });
    }
    v.sort_by_key(|s| (s.run, s.index));
    v
}

impl Recorder {
    /// `game_hwnd` : fenêtre du jeu détecté (0 = aucune). Quand elle change,
    /// la capture est relancée sur la nouvelle cible.
    pub fn start(ffmpeg: PathBuf, cfg: Config, enc: Pipeline, dir: PathBuf, game_hwnd: Arc<AtomicU64>) -> Recorder {
        let stop = Arc::new(AtomicBool::new(false));
        let failures = Arc::new(AtomicU32::new(0));
        let (stop2, failures2, dir2) = (stop.clone(), failures.clone(), dir.clone());
        let thread = std::thread::spawn(move || {
            let keep = Duration::from_secs(cfg.buffer_seconds as u64 + 3 * SEGMENT_SECS + 4);
            let mut run = 0u32;
            // Fenêtre dont la capture a échoué : on reste alors sur l'écran.
            let mut bad_hwnd = 0u64;
            let target = |bad: u64| -> u64 {
                if !cfg.capture_window || enc.grab != Grab::Wgc {
                    return 0;
                }
                let h = game_hwnd.load(Ordering::Relaxed);
                let usable = h != 0
                    && h != bad
                    && crate::capture::window_alive(h)
                    && crate::capture::window_visible(h)
                    && !crate::capture::window_minimized(h);
                if usable { h } else { 0 }
            };
            while !stop2.load(Ordering::Relaxed) {
                run += 1;
                let started = SystemTime::now();
                let hwnd = target(bad_hwnd);
                let mut child = match spawn(&ffmpeg, &cfg, enc, &dir2, run, hwnd) {
                    Ok(c) => c,
                    Err(_) => {
                        failures2.fetch_add(1, Ordering::Relaxed);
                        std::thread::sleep(Duration::from_secs(2));
                        continue;
                    }
                };
                // Capture d'une fenêtre : les segments terminés sont vérifiés un à un ; si
                // l'image ne bouge plus du tout pendant FROZEN_LIMIT segments, la fenêtre
                // ne livre plus d'images (cachée, remplacée par une autre fenêtre du jeu,
                // plein écran exclusif…) et l'on repasse sur l'écran.
                let mut checked = 0u32;
                let small = cfg.bitrate_mbps as u64 * 1_000_000 / 8 * SEGMENT_SECS / 3;
                let mut frozen = 0u32;
                // Supervision : purge des vieux segments, relance si ffmpeg s'arrête
                // (changement de résolution, invite UAC, écran verrouillé…).
                loop {
                    if stop2.load(Ordering::Relaxed) {
                        quit(&mut child);
                        break;
                    }
                    // Le jeu est apparu, a disparu ou a été réduit : nouvelle cible.
                    if target(bad_hwnd) != hwnd {
                        quit(&mut child);
                        break;
                    }
                    if matches!(child.try_wait(), Ok(Some(_)) | Err(_)) {
                        let lived = started.elapsed().unwrap_or_default();
                        if lived > Duration::from_secs(10) {
                            failures2.store(0, Ordering::Relaxed);
                        } else if hwnd != 0 && crate::capture::window_alive(hwnd) {
                            // Cette fenêtre refuse la capture : on n'insiste pas.
                            bad_hwnd = hwnd;
                            let _ = std::fs::copy(dir2.join("recorder.log"), dir2.join("recorder-fenetre.log"));
                            break;
                        } else if hwnd != 0 {
                            break;
                        } else {
                            failures2.fetch_add(1, Ordering::Relaxed);
                        }
                        // Attente croissante pour ne pas marteler le système.
                        let wait = failures2.load(Ordering::Relaxed).min(10) as u64;
                        for _ in 0..(1 + wait) * 10 {
                            if stop2.load(Ordering::Relaxed) {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(100));
                        }
                        break;
                    }
                    if hwnd != 0 {
                        let done: Vec<Segment> = {
                            let mut v: Vec<Segment> = list_segments(&dir2).into_iter().filter(|s| s.run == run).collect();
                            v.pop(); // en cours d'écriture
                            v.into_iter().filter(|s| s.index >= checked).collect()
                        };
                        for s in done {
                            checked = s.index + 1;
                            // Une image figée se compresse presque à rien : seuls les segments
                            // bien plus petits que le débit prévu sont décodés (coût processeur).
                            let size = std::fs::metadata(&s.path).map(|m| m.len()).unwrap_or(u64::MAX);
                            if size > small {
                                frozen = 0;
                                continue;
                            }
                            match ffmpeg::segment_frozen(&ffmpeg, &s.path, &dir2.join("freeze.log")) {
                                Some(true) => frozen += 1,
                                Some(false) => frozen = 0,
                                None => {}
                            }
                        }
                        if frozen >= FROZEN_LIMIT {
                            bad_hwnd = hwnd;
                            let _ = std::fs::write(
                                dir2.join("recorder-fenetre.log"),
                                format!("Fenêtre {hwnd} : image figée pendant {} s, capture de l'écran à la place.\n", frozen as u64 * SEGMENT_SECS),
                            );
                            quit(&mut child);
                            break;
                        }
                    }
                    let now = SystemTime::now();
                    for s in list_segments(&dir2) {
                        let old = now.duration_since(s.created).map(|d| d > keep).unwrap_or(false);
                        if old || s.run + 1 < run {
                            let _ = std::fs::remove_file(&s.path);
                        }
                    }
                    std::thread::sleep(Duration::from_millis(500));
                }
            }
        });
        Recorder { dir, stop, failures, thread: Some(thread) }
    }

    pub fn segments(&self) -> Vec<Segment> {
        list_segments(&self.dir)
    }

    pub fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        for s in list_segments(&self.dir) {
            let _ = std::fs::remove_file(&s.path);
        }
    }
}
