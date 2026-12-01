//! Pistes audio : chaque source (jeu, vocal, micro) écrit en continu dans un
//! tampon circulaire sur disque, calé sur une horloge commune. Au moment du
//! clip, on relit exactement la fenêtre de temps de la vidéo.

use crate::config::Config;
use crate::watch::Apps;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime};

pub const RATE: u64 = 48_000;
/// Octets par trame : 16 bits stéréo.
pub const FRAME: usize = 4;
/// Écart toléré avant de combler par du silence (50 ms).
const GAP_TOL: u64 = RATE / 20;
/// Avance tolérée avant d'ignorer un paquet (200 ms).
const LEAD_TOL: u64 = RATE / 5;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Game,
    Voice,
    Mic,
    Soundboard,
    /// Une application (Spotify, Firefox…), une piste par exécutable.
    App,
}

impl Kind {
    pub fn label(&self) -> &'static str {
        match self {
            Kind::Game => "Jeu",
            Kind::Voice => "Vocal",
            Kind::Mic => "Micro",
            Kind::Soundboard => "Soundboard",
            Kind::App => "Application",
        }
    }
}

/// Nombre maximal de pistes d'applications en même temps.
pub const MAX_APP_TRACKS: usize = 6;
/// Sources par piste d'application (plusieurs processus racines du même programme).
pub const APP_SLOTS: usize = 2;
/// En dessous de ce niveau (≈ −60 dBFS), un paquet est considéré comme du silence.
const LOUD: i16 = 32;

struct Ring {
    file: File,
    /// Capacité en trames.
    cap: u64,
    /// Nombre total de trames écrites depuis l'origine (position sur la ligne de temps).
    written: u64,
}

impl Ring {
    fn open(path: &Path, cap: u64) -> std::io::Result<Ring> {
        let file = OpenOptions::new().read(true).write(true).create(true).truncate(true).open(path)?;
        file.set_len(cap * FRAME as u64)?;
        Ok(Ring { file, cap, written: 0 })
    }

    fn write_at(&mut self, frame: u64, data: &[u8]) -> std::io::Result<()> {
        let mut pos = frame % self.cap;
        let mut rest = data;
        while !rest.is_empty() {
            let room = ((self.cap - pos) as usize) * FRAME;
            let n = rest.len().min(room);
            self.file.seek(SeekFrom::Start(pos * FRAME as u64))?;
            self.file.write_all(&rest[..n])?;
            rest = &rest[n..];
            pos = 0;
        }
        Ok(())
    }

    fn silence_until(&mut self, frame: u64) {
        let start = self.written.max(frame.saturating_sub(self.cap));
        let zeros = vec![0u8; 16_384 * FRAME];
        let mut f = start;
        while f < frame {
            let n = ((frame - f) as usize).min(16_384);
            let _ = self.write_at(f, &zeros[..n * FRAME]);
            f += n as u64;
        }
        self.written = frame;
    }

    /// Lit `count` trames à partir de `start` dans `out` ; ce qui n'existe pas reste à zéro.
    fn read_into(&mut self, start: i64, count: u64, out: &mut [u8]) {
        let lo = self.written.saturating_sub(self.cap) as i64;
        let hi = self.written as i64;
        let a = start.max(lo);
        let b = (start + count as i64).min(hi);
        if b <= a {
            return;
        }
        let mut f = a as u64;
        let end = b as u64;
        while f < end {
            let pos = f % self.cap;
            let n = (end - f).min(self.cap - pos);
            let off = ((f as i64 - start) as usize) * FRAME;
            let len = n as usize * FRAME;
            if self.file.seek(SeekFrom::Start(pos * FRAME as u64)).is_err()
                || self.file.read_exact(&mut out[off..off + len]).is_err()
            {
                break;
            }
            f += n;
        }
    }
}

/// Une piste audio : une ou plusieurs sources (emplacements), chacune dans son
/// tampon circulaire sur disque, toutes calées sur la même horloge. À la lecture,
/// les sources sont additionnées.
pub struct Track {
    pub kind: Kind,
    /// Nom affiché (et écrit dans le clip).
    pub label: String,
    epoch: Instant,
    cap: u64,
    /// Retard appliqué aux paquets reçus (trames).
    delay: u64,
    path: PathBuf,
    slots: Vec<Mutex<Option<Ring>>>,
    /// Vrai dès qu'une source alimente réellement la piste.
    pub active: AtomicBool,
    /// Piste d'application : nom de l'exécutable en minuscules (vide sinon).
    pub key: String,
    /// Position (trames) de la fin du dernier paquet audible ; 0 = jamais.
    pub last_loud: std::sync::atomic::AtomicU64,
}

impl Track {
    pub fn new(kind: Kind, epoch: Instant, path: &Path, seconds: u64) -> std::io::Result<Track> {
        Track::with_slots(kind, kind.label().to_string(), epoch, path, seconds, 1, 0)
    }

    pub fn with_slots(
        kind: Kind,
        label: String,
        epoch: Instant,
        path: &Path,
        seconds: u64,
        slots: usize,
        delay_ms: u64,
    ) -> std::io::Result<Track> {
        let cap = seconds * RATE;
        let t = Track {
            kind,
            label,
            epoch,
            cap,
            delay: delay_ms * RATE / 1000,
            path: path.to_path_buf(),
            slots: (0..slots.max(1)).map(|_| Mutex::new(None)).collect(),
            active: AtomicBool::new(false),
            key: String::new(),
            last_loud: Default::default(),
        };
        // Le premier emplacement est créé tout de suite : une erreur disque se voit au démarrage.
        *t.slots[0].lock().unwrap() = Some(Ring::open(&t.slot_path(0), cap)?);
        Ok(t)
    }

    pub fn slot_count(&self) -> usize {
        self.slots.len()
    }

    fn slot_path(&self, i: usize) -> PathBuf {
        if i == 0 {
            self.path.clone()
        } else {
            self.path.with_extension(format!("{i}.pcm"))
        }
    }

    /// Fichiers de tampon créés par la piste (à effacer à l'arrêt).
    pub fn files(&self) -> Vec<PathBuf> {
        (0..self.slots.len()).map(|i| self.slot_path(i)).collect()
    }

    fn frames_at(&self, t: Instant) -> u64 {
        (t.saturating_duration_since(self.epoch).as_micros() as u64) * RATE / 1_000_000
    }

    /// Ajoute un paquet PCM (16 bits stéréo 48 kHz) reçu à l'instant `arrival`.
    pub fn push(&self, data: &[u8], arrival: Instant) {
        self.push_slot(0, data, arrival)
    }

    /// Comme `push`, dans l'emplacement `slot` (créé au premier usage).
    pub fn push_slot(&self, slot: usize, data: &[u8], arrival: Instant) {
        let n = (data.len() / FRAME) as u64;
        if n == 0 || slot >= self.slots.len() {
            return;
        }
        let end = self.frames_at(arrival) + self.delay;
        let start = end.saturating_sub(n);
        let loud = data[..(n as usize) * FRAME]
            .chunks_exact(2)
            .any(|c| i16::from_le_bytes([c[0], c[1]]).unsigned_abs() > LOUD as u16);
        if loud {
            self.last_loud.fetch_max(end.max(1), Ordering::Relaxed);
        }
        let mut guard = self.slots[slot].lock().unwrap();
        if guard.is_none() {
            match Ring::open(&self.slot_path(slot), self.cap) {
                Ok(r) => *guard = Some(r),
                Err(_) => return,
            }
        }
        let r = guard.as_mut().unwrap();
        if start > r.written + GAP_TOL {
            r.silence_until(start);
        } else if r.written > start + LEAD_TOL {
            return;
        }
        let at = r.written;
        if r.write_at(at, &data[..(n as usize) * FRAME]).is_ok() {
            r.written += n;
        }
    }

    /// Lit `count` trames à partir de la trame `start` ; ce qui n'existe pas est du silence.
    /// Les emplacements sont additionnés (avec écrêtage).
    pub fn read(&self, start: i64, count: u64) -> Vec<u8> {
        let mut out = vec![0u8; count as usize * FRAME];
        let mut tmp: Vec<u8> = Vec::new();
        let mut first = true;
        for slot in &self.slots {
            let mut guard = slot.lock().unwrap();
            let Some(r) = guard.as_mut() else { continue };
            if first {
                r.read_into(start, count, &mut out);
                first = false;
                continue;
            }
            tmp.clear();
            tmp.resize(out.len(), 0);
            r.read_into(start, count, &mut tmp);
            for (o, t) in out.chunks_exact_mut(2).zip(tmp.chunks_exact(2)) {
                let sum = i16::from_le_bytes([o[0], o[1]]) as i32 + i16::from_le_bytes([t[0], t[1]]) as i32;
                let v = sum.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                o.copy_from_slice(&v.to_le_bytes());
            }
        }
        out
    }
}

/// État partagé entre les fils de capture.
pub struct Shared {
    pub stop: AtomicBool,
    /// Application vocale et jeu, suivis en permanence par le moteur.
    pub apps: Arc<Apps>,
    pub mic: String,
    pub cfg: Config,
}

/// Pistes d'applications : créées quand une application joue du son, retirées
/// quand plus rien d'elle ne reste dans le tampon.
pub struct AppTracks {
    list: Mutex<Vec<Arc<Track>>>,
    dir: PathBuf,
    epoch: Instant,
    seconds: u64,
    next: std::sync::atomic::AtomicU32,
}

impl AppTracks {
    pub fn new(dir: &Path, epoch: Instant, seconds: u64) -> AppTracks {
        AppTracks { list: Mutex::new(Vec::new()), dir: dir.to_path_buf(), epoch, seconds, next: Default::default() }
    }

    pub fn list(&self) -> Vec<Arc<Track>> {
        self.list.lock().unwrap().clone()
    }

    /// Piste de l'exécutable `exe` (créée au besoin ; None si la limite est atteinte).
    pub fn get_or_create(&self, exe: &str) -> Option<Arc<Track>> {
        let key = exe.to_lowercase();
        let mut list = self.list.lock().unwrap();
        if let Some(t) = list.iter().find(|t| t.key == key) {
            return Some(t.clone());
        }
        if list.len() >= MAX_APP_TRACKS {
            return None;
        }
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let path = self.dir.join(format!("app{id}.pcm"));
        let mut t = Track::with_slots(Kind::App, friendly_name(exe), self.epoch, &path, self.seconds, APP_SLOTS, 0).ok()?;
        t.key = key;
        let t = Arc::new(t);
        list.push(t.clone());
        Some(t)
    }

    /// Retire les pistes sans capture en cours dont tout le son est sorti du tampon
    /// (ou qui n'ont jamais rien joué d'audible).
    pub fn prune(&self, capturing: &std::collections::HashSet<String>) {
        let now = (self.epoch.elapsed().as_micros() as u64) * RATE / 1_000_000;
        let keep_frames = (self.seconds + 5) * RATE;
        let mut gone = Vec::new();
        self.list.lock().unwrap().retain(|t| {
            if capturing.contains(&t.key) {
                return true;
            }
            let loud = t.last_loud.load(Ordering::Relaxed);
            let keep = loud != 0 && now.saturating_sub(loud) < keep_frames;
            if !keep {
                gone.push(t.files());
            }
            keep
        });
        for f in gone.into_iter().flatten() {
            let _ = std::fs::remove_file(f);
        }
    }

    pub fn files(&self) -> Vec<PathBuf> {
        self.list.lock().unwrap().iter().flat_map(|t| t.files()).collect()
    }
}

/// Nom affiché d'une application d'après son exécutable.
pub fn friendly_name(exe: &str) -> String {
    let stem = exe.rsplit(['\\', '/']).next().unwrap_or(exe);
    let stem = stem.strip_suffix(".exe").or_else(|| stem.strip_suffix(".EXE")).unwrap_or(stem);
    let known = [
        ("spotify", "Spotify"),
        ("firefox", "Firefox"),
        ("chrome", "Chrome"),
        ("msedge", "Edge"),
        ("opera", "Opera"),
        ("opera_gx", "Opera GX"),
        ("brave", "Brave"),
        ("vivaldi", "Vivaldi"),
        ("vlc", "VLC"),
        ("deezer", "Deezer"),
        ("applemusic", "Apple Music"),
        ("itunes", "iTunes"),
        ("tidal", "Tidal"),
        ("steamwebhelper", "Steam"),
        ("steam", "Steam"),
        ("teams", "Teams"),
        ("ms-teams", "Teams"),
        ("slack", "Slack"),
        ("whatsapp", "WhatsApp"),
        ("telegram", "Telegram"),
        ("obs64", "OBS"),
        ("mpc-hc64", "MPC-HC"),
        ("wmplayer", "Lecteur Windows Media"),
        ("music.ui", "Lecteur multimédia"),
    ];
    let lower = stem.to_lowercase();
    if let Some((_, n)) = known.iter().find(|(k, _)| *k == lower) {
        return n.to_string();
    }
    let mut c = stem.chars();
    match c.next() {
        Some(f) => f.to_uppercase().chain(c).collect(),
        None => "Application".into(),
    }
}

/// Un exécutable figure-t-il dans la liste d'exclusions (avec ou sans « .exe ») ?
pub fn is_excluded_app(exe: &str, exclude: &[String]) -> bool {
    let norm = |s: &str| {
        let s = s.trim().to_lowercase();
        s.strip_suffix(".exe").map(str::to_string).unwrap_or(s)
    };
    let e = norm(exe);
    !e.is_empty() && exclude.iter().any(|x| norm(x) == e)
}

pub struct AudioEngine {
    epoch: Instant,
    epoch_sys: SystemTime,
    pub tracks: Vec<Arc<Track>>,
    /// Pistes d'applications (dynamiques).
    pub app_tracks: Arc<AppTracks>,
    shared: Arc<Shared>,
    threads: Vec<JoinHandle<()>>,
    files: Vec<PathBuf>,
}

impl AudioEngine {
    pub fn start(cfg: &Config, dir: &Path, apps: Arc<Apps>) -> Result<AudioEngine, String> {
        let epoch = Instant::now();
        let epoch_sys = SystemTime::now();
        let shared = Arc::new(Shared { stop: AtomicBool::new(false), apps, mic: cfg.mic.clone(), cfg: cfg.clone() });
        let mut kinds = Vec::new();
        if cfg.record_game {
            kinds.push(Kind::Game);
        }
        if cfg.record_voice {
            kinds.push(Kind::Voice);
        }
        if cfg.record_mic && cfg.mic != "none" {
            kinds.push(Kind::Mic);
        }
        if cfg.record_soundboard && !cfg.soundboard_app.is_empty() {
            kinds.push(Kind::Soundboard);
        }
        let seconds = cfg.buffer_seconds as u64 + 30;
        let mut tracks = Vec::new();
        let mut threads = Vec::new();
        let mut files = Vec::new();

        for (i, kind) in kinds.into_iter().enumerate() {
            let path = dir.join(format!("audio{i}.pcm"));
            let (label, slots, delay) = match kind {
                Kind::Game => (kind.label().to_string(), 1, 0),
                Kind::Soundboard => (cfg.soundboard_label.clone(), 1, cfg.soundboard_offset_ms.max(0) as u64),
                _ => (kind.label().to_string(), 1, 0),
            };
            let track = Arc::new(
                Track::with_slots(kind, label, epoch, &path, seconds, slots, delay)
                    .map_err(|e| format!("tampon audio : {e}"))?,
            );
            files.extend(track.files());
            tracks.push(track.clone());
            let shared = shared.clone();
            if kind == Kind::Soundboard {
                // La lecture du tube peut bloquer si la soundboard se fige : ce fil
                // n'est pas attendu à l'arrêt (il s'arrête seul au prochain paquet).
                std::thread::spawn(move || crate::soundboard::capture_loop(track, shared));
            } else if kind == Kind::Mic && cfg.mic_from_soundboard {
                // Idem pour le micro quand il peut venir du tube de la soundboard
                // (voir capture::mic_or_soundboard).
                std::thread::spawn(move || crate::capture::capture_loop(track, shared));
            } else {
                threads.push(std::thread::spawn(move || crate::capture::capture_loop(track, shared)));
            }
        }
        let app_tracks = Arc::new(AppTracks::new(dir, epoch, seconds));
        if cfg.record_apps {
            let (reg, sh) = (app_tracks.clone(), shared.clone());
            threads.push(std::thread::spawn(move || crate::capture::apps_loop(reg, sh)));
        }
        Ok(AudioEngine { epoch, epoch_sys, tracks, app_tracks, shared, threads, files })
    }

    /// Accès en lecture, utilisable sans verrouiller le moteur.
    pub fn reader(&self) -> AudioReader {
        let mut tracks = self.tracks.clone();
        tracks.extend(self.app_tracks.list());
        AudioReader { epoch_sys: self.epoch_sys, tracks }
    }

    pub fn stop(mut self) {
        self.shared.stop.store(true, Ordering::SeqCst);
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
        let _ = self.epoch;
        self.tracks.clear();
        self.files.extend(self.app_tracks.files());
        for f in &self.files {
            let _ = std::fs::remove_file(f);
        }
    }
}

#[derive(Clone)]
pub struct AudioReader {
    epoch_sys: SystemTime,
    pub tracks: Vec<Arc<Track>>,
}

impl AudioReader {
    fn frames_of(&self, t: SystemTime, offset_ms: i32) -> i64 {
        let us = match t.duration_since(self.epoch_sys) {
            Ok(d) => d.as_micros() as i64,
            Err(e) => -(e.duration().as_micros() as i64),
        };
        (us - offset_ms as i64 * 1000) * RATE as i64 / 1_000_000
    }

    /// La piste a-t-elle joué quelque chose d'audible depuis `start` ?
    /// Les pistes fixes (jeu, vocal, micro, soundboard) sont toujours gardées.
    pub fn keep_in_clip(&self, track: usize, start: SystemTime, offset_ms: i32) -> bool {
        let t = &self.tracks[track];
        if t.kind != Kind::App {
            return true;
        }
        let loud = t.last_loud.load(Ordering::Relaxed);
        loud != 0 && loud as i64 > self.frames_of(start, offset_ms)
    }

    /// Extrait la fenêtre [start, end] d'une piste et l'écrit en WAV.
    pub fn write_wav(
        &self,
        track: usize,
        start: SystemTime,
        end: SystemTime,
        offset_ms: i32,
        out: &Path,
    ) -> Result<(), String> {
        let to_frames = |t: SystemTime| -> i64 {
            let us = match t.duration_since(self.epoch_sys) {
                Ok(d) => d.as_micros() as i64,
                Err(e) => -(e.duration().as_micros() as i64),
            };
            (us - offset_ms as i64 * 1000) * RATE as i64 / 1_000_000
        };
        let a = to_frames(start);
        let b = to_frames(end).max(a);
        let data = self.tracks[track].read(a, (b - a) as u64);
        let mut f = File::create(out).map_err(|e| e.to_string())?;
        let len = data.len() as u32;
        let mut h = Vec::with_capacity(44);
        h.extend_from_slice(b"RIFF");
        h.extend_from_slice(&(36 + len).to_le_bytes());
        h.extend_from_slice(b"WAVEfmt ");
        h.extend_from_slice(&16u32.to_le_bytes());
        h.extend_from_slice(&1u16.to_le_bytes());
        h.extend_from_slice(&2u16.to_le_bytes());
        h.extend_from_slice(&(RATE as u32).to_le_bytes());
        h.extend_from_slice(&(RATE as u32 * FRAME as u32).to_le_bytes());
        h.extend_from_slice(&(FRAME as u16).to_le_bytes());
        h.extend_from_slice(&16u16.to_le_bytes());
        h.extend_from_slice(b"data");
        h.extend_from_slice(&len.to_le_bytes());
        f.write_all(&h).and_then(|_| f.write_all(&data)).map_err(|e| e.to_string())
    }
}

/// Attente interruptible.
pub fn nap(shared: &Shared, total: Duration) {
    let step = Duration::from_millis(100);
    let mut left = total;
    while !shared.stop.load(Ordering::Relaxed) && !left.is_zero() {
        let d = left.min(step);
        std::thread::sleep(d);
        left -= d;
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn app_names_and_exclusions() {
        assert_eq!(friendly_name("Spotify.exe"), "Spotify");
        assert_eq!(friendly_name("firefox.exe"), "Firefox");
        assert_eq!(friendly_name("msedge.exe"), "Edge");
        assert_eq!(friendly_name("monappli.exe"), "Monappli");
        assert!(is_excluded_app("Signal.exe", &["signal".into()]));
        assert!(is_excluded_app("signal.exe", &[" Signal.EXE ".into()]));
        assert!(!is_excluded_app("Spotify.exe", &["signal".into()]));
    }

    #[test]
    fn app_tracks_registry() {
        let dir = std::env::temp_dir().join(format!("clipo-apps-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let epoch = Instant::now() - Duration::from_secs(30);
        let reg = AppTracks::new(&dir, epoch, 10);
        let sp = reg.get_or_create("Spotify.exe").unwrap();
        assert!(Arc::ptr_eq(&sp, &reg.get_or_create("spotify.exe").unwrap()), "une piste par exécutable");
        assert_eq!(sp.label, "Spotify");
        let ff = reg.get_or_create("firefox.exe").unwrap();
        // Spotify joue maintenant ; Firefox n'a jamais rien joué d'audible.
        let loud: Vec<u8> = (0..4800).flat_map(|_| 8000i16.to_le_bytes()).collect();
        sp.push(&loud, Instant::now());
        let quiet = vec![0u8; 4800 * 2];
        ff.push(&quiet, Instant::now());
        // Lecture au moment du clip : seule la piste audible est gardée.
        let reader = AudioReader { epoch_sys: SystemTime::now() - Duration::from_secs(30), tracks: reg.list() };
        let start = SystemTime::now() - Duration::from_secs(5);
        assert!(reader.keep_in_clip(0, start, 0));
        assert!(!reader.keep_in_clip(1, start, 0));
        assert!(!reader.keep_in_clip(0, SystemTime::now() + Duration::from_secs(5), 0), "son antérieur au clip");
        // Plus de capture : Firefox (jamais audible) disparaît, Spotify reste (son encore dans le tampon).
        reg.prune(&Default::default());
        let left: Vec<String> = reg.list().iter().map(|t| t.label.clone()).collect();
        assert_eq!(left, vec!["Spotify".to_string()]);
        // Limite du nombre de pistes.
        for k in 0..10 {
            let _ = reg.get_or_create(&format!("a{k}.exe"));
        }
        assert_eq!(reg.list().len(), MAX_APP_TRACKS);
        let _ = std::fs::remove_dir_all(&dir);
    }

    use super::*;

    fn pcm(frames: usize, value: i16) -> Vec<u8> {
        let mut v = Vec::with_capacity(frames * FRAME);
        for _ in 0..frames * 2 {
            v.extend_from_slice(&value.to_le_bytes());
        }
        v
    }

    fn sample(buf: &[u8], frame: usize) -> i16 {
        i16::from_le_bytes([buf[frame * FRAME], buf[frame * FRAME + 1]])
    }

    #[test]
    fn silence_fills_gaps_and_ring_wraps() {
        let dir = std::env::temp_dir().join(format!("clipo-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let epoch = Instant::now();
        let t = Track::new(Kind::Game, epoch, &dir.join("a.pcm"), 2).unwrap();
        // 10 ms de son arrivant à t = 10 ms : trames 0..480.
        t.push(&pcm(480, 1000), epoch + Duration::from_millis(10));
        // Paquet contigu, légèrement en retard : pas de trou.
        t.push(&pcm(480, 2000), epoch + Duration::from_millis(25));
        // Long silence puis reprise à t = 1 s.
        t.push(&pcm(480, 3000), epoch + Duration::from_millis(1000));
        let all = t.read(0, 48_000);
        assert_eq!(sample(&all, 0), 1000);
        assert_eq!(sample(&all, 479), 1000);
        assert_eq!(sample(&all, 480), 2000);
        assert_eq!(sample(&all, 959), 2000);
        assert_eq!(sample(&all, 960), 0);
        assert_eq!(sample(&all, 47_519), 0);
        assert_eq!(sample(&all, 47_520), 3000);
        assert_eq!(sample(&all, 47_999), 3000);
        // Au-delà de la capacité (2 s) : les vieilles données sont remplacées.
        t.push(&pcm(480, 4000), epoch + Duration::from_millis(2500));
        let late = t.read(119_520, 480);
        assert_eq!(sample(&late, 0), 4000);
        let gone = t.read(0, 480);
        assert_eq!(sample(&gone, 0), 0, "hors fenêtre = silence");
        // Lecture avant l'origine et après la fin : silence, sans panique.
        let edge = t.read(-100, 200);
        assert_eq!(edge.len(), 200 * FRAME);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
