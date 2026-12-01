//! Piste « Soundboard » : les sons de la soundboard seuls, sans la voix.
//!
//! La capture par application de Windows prend tous les flux d'un processus,
//! quel que soit l'appareil de sortie : pour la soundboard, cela mêlerait le flux
//! du casque (sons) et celui de CABLE Input (voix + sons). La soundboard publie donc
//! elle-même une copie de son mélange « sons seuls » dans un tube nommé, que Clipo lit.
//!
//! Protocole (version 1), tout en petit-boutiste :
//!   en-tête de 16 octets :
//!     0  magic        4 octets  "SBCL"
//!     4  version      u16       1
//!     6  canaux       u16       1 ou 2 (au-delà : les deux premiers sont gardés)
//!     8  fréquence    u32       ex. 44100 ou 48000
//!     12 format       u16       1 = flottant 32 bits, 2 = entier 16 bits
//!     14 réservé      u16       0
//!   puis des trames entrelacées, en continu (silence compris), sans découpage.
//! Clipo est le seul client ; il se reconnecte tout seul si la soundboard redémarre.
//!
//! Echobox 0.7.3+ publie aussi, dans un second tube et avec le même protocole, ta voix
//! seule après sa réduction de bruit (sans les sons) : la piste « Micro » la préfère au
//! périphérique quand elle existe (voir `capture::mic_or_soundboard`).

use crate::audio::{nap, Shared, Track, RATE};
use std::io::Read;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const PIPE_NAME: &str = r"\\.\pipe\SoundboardW11.Clipo";
/// Voix nettoyée par la soundboard, sans les sons (mono 48 kHz en pratique).
pub const VOICE_PIPE_NAME: &str = r"\\.\pipe\Echobox.Voice";

/// Le tube de la voix attend un client, sans s'y connecter (une connexion le prendrait :
/// un seul client par tube). Faux si la soundboard ne le publie pas ou s'il est déjà pris.
#[cfg(windows)]
pub fn voice_pipe_available() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn WaitNamedPipeW(name: *const u16, timeout_ms: u32) -> i32;
    }
    let name: Vec<u16> = VOICE_PIPE_NAME.encode_utf16().chain(std::iter::once(0)).collect();
    // 1 ms : on ne veut pas attendre, seulement savoir si une instance est libre.
    unsafe { WaitNamedPipeW(name.as_ptr(), 1) != 0 }
}

#[cfg(not(windows))]
pub fn voice_pipe_available() -> bool {
    false
}
pub const MAGIC: &[u8; 4] = b"SBCL";
pub const HEADER_LEN: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Header {
    pub channels: u16,
    pub rate: u32,
    /// 1 = f32, 2 = i16.
    pub format: u16,
}

pub fn parse_header(b: &[u8]) -> Result<Header, String> {
    if b.len() < HEADER_LEN || &b[0..4] != MAGIC {
        return Err("en-tête du flux soundboard invalide".into());
    }
    let u16_at = |i: usize| u16::from_le_bytes([b[i], b[i + 1]]);
    let version = u16_at(4);
    if version != 1 {
        return Err(format!("version {version} du flux soundboard non prise en charge"));
    }
    let h = Header { channels: u16_at(6), rate: u32::from_le_bytes([b[8], b[9], b[10], b[11]]), format: u16_at(12) };
    if h.channels == 0 || !(8_000..=192_000).contains(&h.rate) || !(h.format == 1 || h.format == 2) {
        return Err(format!("flux soundboard inattendu : {h:?}"));
    }
    Ok(h)
}

/// Convertit le flux reçu en PCM 16 bits stéréo 48 kHz (format des tampons de Clipo).
pub struct Decoder {
    h: Header,
    rest: Vec<u8>,
    /// Trames d'entrée en attente pour le rééchantillonnage.
    input: Vec<[f32; 2]>,
    /// Position de lecture (en trames d'entrée) dans `input`.
    pos: f64,
    step: f64,
}

impl Decoder {
    pub fn new(h: Header) -> Decoder {
        // Deux trames d'historique (silence) pour l'interpolation du tout début.
        Decoder { h, rest: Vec::new(), input: vec![[0.0; 2]; 2], pos: 1.0, step: h.rate as f64 / RATE as f64 }
    }

    fn sample(&self, b: &[u8]) -> f32 {
        if self.h.format == 1 {
            f32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0
        }
    }

    pub fn feed(&mut self, data: &[u8]) -> Vec<u8> {
        self.rest.extend_from_slice(data);
        let width = if self.h.format == 1 { 4 } else { 2 };
        let frame = width * self.h.channels as usize;
        let whole = self.rest.len() / frame * frame;
        for f in self.rest[..whole].chunks_exact(frame) {
            let l = self.sample(&f[..width]);
            let r = if self.h.channels > 1 { self.sample(&f[width..2 * width]) } else { l };
            self.input.push([l, r]);
        }
        self.rest.drain(..whole);
        self.resample()
    }

    /// Interpolation cubique (Catmull-Rom) ; simple copie si l'entrée est déjà à 48 kHz.
    fn resample(&mut self) -> Vec<u8> {
        let mut out = Vec::new();
        let to_i16 = |v: f32| ((v.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes();
        if self.h.rate as u64 == RATE {
            for fr in &self.input[2..] {
                out.extend_from_slice(&to_i16(fr[0]));
                out.extend_from_slice(&to_i16(fr[1]));
            }
            let keep = self.input.len().saturating_sub(2);
            self.input.drain(..keep);
            return out;
        }
        while self.pos + 2.0 < self.input.len() as f64 {
            let i = self.pos.floor() as usize;
            let t = (self.pos - i as f64) as f32;
            for c in 0..2 {
                let p0 = self.input[i - 1][c];
                let p1 = self.input[i][c];
                let p2 = self.input[i + 1][c];
                let p3 = self.input[i + 2][c];
                let v = p1
                    + 0.5 * t * (p2 - p0 + t * (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3 + t * (3.0 * (p1 - p2) + p3 - p0)));
                out.extend_from_slice(&to_i16(v));
            }
            self.pos += self.step;
        }
        // On garde une trame avant la position courante (historique de l'interpolation).
        let drop = (self.pos.floor() as usize).saturating_sub(1);
        self.input.drain(..drop);
        self.pos -= drop as f64;
        out
    }
}

/// Lit un flux complet (en-tête puis données) et l'écrit dans la piste.
/// S'arrête à la fin du flux, à une erreur, ou quand `keep` devient faux.
pub fn run_stream(mut r: impl Read, track: &Track, keep: &dyn Fn() -> bool, connected: &dyn Fn()) -> Result<(), String> {
    let mut head = [0u8; HEADER_LEN];
    r.read_exact(&mut head).map_err(|e| format!("lecture de l'en-tête : {e}"))?;
    let mut dec = Decoder::new(parse_header(&head)?);
    connected();
    let mut buf = vec![0u8; 32 * 1024];
    while keep() {
        let n = r.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(());
        }
        let pcm = dec.feed(&buf[..n]);
        if !pcm.is_empty() {
            track.push(&pcm, Instant::now());
            track.active.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

/// Boucle de capture : attend la soundboard, se connecte à son tube, se reconnecte.
pub fn capture_loop(track: Arc<Track>, shared: Arc<Shared>) {
    let apps = shared.apps.clone();
    while !shared.stop.load(Ordering::Relaxed) {
        let pid = apps.soundboard_pid.load(Ordering::Relaxed);
        if pid == 0 {
            apps.soundboard_stream.store(false, Ordering::Relaxed);
            track.active.store(false, Ordering::Relaxed);
            nap(&shared, Duration::from_secs(1));
            continue;
        }
        // Le tube n'existe que si la soundboard le publie (version à jour).
        let set_error = |e: String| *apps.soundboard_error.lock().unwrap() = e;
        match std::fs::OpenOptions::new().read(true).open(PIPE_NAME) {
            Ok(pipe) => {
                let keep = || !shared.stop.load(Ordering::Relaxed) && apps.soundboard_pid.load(Ordering::Relaxed) == pid;
                let connected = || {
                    set_error(String::new());
                    apps.soundboard_stream.store(true, Ordering::Relaxed);
                };
                if let Err(e) = run_stream(pipe, &track, &keep, &connected) {
                    set_error(format!("flux interrompu : {e}"));
                }
            }
            Err(e) => set_error(explain_open_error(&e)),
        }
        apps.soundboard_stream.store(false, Ordering::Relaxed);
        track.active.store(false, Ordering::Relaxed);
        nap(&shared, Duration::from_secs(2));
    }
    apps.soundboard_stream.store(false, Ordering::Relaxed);
}

/// Message lisible pour un échec d'ouverture du tube.
pub fn explain_open_error(e: &std::io::Error) -> String {
    match e.raw_os_error() {
        Some(2) => "la soundboard ne publie pas de flux (version trop ancienne ?)".into(),
        Some(5) => "accès refusé : la soundboard et Clipo ne tournent pas avec les mêmes droits (l'une est lancée en administrateur ?)".into(),
        Some(231) => "flux déjà utilisé par un autre programme".into(),
        _ => format!("connexion impossible : {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::{Kind, FRAME};

    fn header(channels: u16, rate: u32, format: u16) -> Vec<u8> {
        let mut h = MAGIC.to_vec();
        h.extend_from_slice(&1u16.to_le_bytes());
        h.extend_from_slice(&channels.to_le_bytes());
        h.extend_from_slice(&rate.to_le_bytes());
        h.extend_from_slice(&format.to_le_bytes());
        h.extend_from_slice(&0u16.to_le_bytes());
        h
    }

    #[test]
    fn header_checks() {
        assert!(parse_header(&header(2, 48_000, 1)).is_ok());
        assert!(parse_header(&header(2, 48_000, 3)).is_err());
        assert!(parse_header(b"XXXX000000000000").is_err());
        let mut v2 = header(2, 48_000, 1);
        v2[4] = 2;
        assert!(parse_header(&v2).is_err());
    }

    #[test]
    fn passthrough_48k_float_split_packets() {
        let mut d = Decoder::new(parse_header(&header(2, 48_000, 1)).unwrap());
        let mut bytes = Vec::new();
        for i in 0..100 {
            bytes.extend_from_slice(&(i as f32 / 200.0).to_le_bytes());
            bytes.extend_from_slice(&(-0.5f32).to_le_bytes());
        }
        // Paquets coupés au milieu d'un échantillon.
        let mut out = d.feed(&bytes[..333]);
        out.extend(d.feed(&bytes[333..]));
        assert_eq!(out.len(), 100 * FRAME);
        let s = |k: usize| i16::from_le_bytes([out[k * 2], out[k * 2 + 1]]);
        assert_eq!(s(1), -16384);
        assert_eq!(s(99 * 2), (99.0 / 200.0 * 32767.0f32).round() as i16);
    }

    #[test]
    fn resample_44k_mono_int16() {
        let mut d = Decoder::new(parse_header(&header(1, 44_100, 2)).unwrap());
        let mut bytes = Vec::new();
        // 1 s d'une sinusoïde à 440 Hz.
        for i in 0..44_100 {
            let v = ((i as f64 * 440.0 * std::f64::consts::TAU / 44_100.0).sin() * 16_000.0) as i16;
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        let mut out = Vec::new();
        for chunk in bytes.chunks(1234) {
            out.extend(d.feed(chunk));
        }
        let frames = out.len() / FRAME;
        assert!((47_990..=48_000).contains(&frames), "{frames} trames");
        // Mono dupliqué sur les deux canaux, amplitude conservée.
        let s = |k: usize| i16::from_le_bytes([out[k * 2], out[k * 2 + 1]]);
        let peak = (0..frames).map(|f| s(f * 2).unsigned_abs()).max().unwrap();
        assert!((15_500..=16_400).contains(&peak), "crête {peak}");
        assert_eq!(s(1000 * 2), s(1000 * 2 + 1));
    }

    #[test]
    fn stream_into_track() {
        let dir = std::env::temp_dir().join(format!("clipo-sb-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let track = Track::new(Kind::Soundboard, Instant::now(), &dir.join("sb.pcm"), 5).unwrap();
        let mut data = header(2, 48_000, 1);
        for _ in 0..4800 {
            data.extend_from_slice(&0.25f32.to_le_bytes());
            data.extend_from_slice(&0.25f32.to_le_bytes());
        }
        let mut connected = false;
        let flag = std::cell::Cell::new(false);
        run_stream(&data[..], &track, &|| true, &|| flag.set(true)).unwrap();
        connected |= flag.get();
        assert!(connected);
        assert!(track.active.load(Ordering::Relaxed));
        let all = track.read(0, 48_000 * 2);
        assert!(all.chunks_exact(2).any(|c| i16::from_le_bytes([c[0], c[1]]) == 8192));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
