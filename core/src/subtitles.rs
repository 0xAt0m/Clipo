//! Sous-titres automatiques : transcription locale avec whisper.cpp.
//!
//! Chaîne : piste audio du clip (Micro si elle existe) → WAV 16 kHz mono →
//! détection de la voix (Silero) → silences mis à zéro → whisper-cli avec
//! horodatage au mot (DTW) → mots gardés seulement dans les zones de parole.
//!
//! Sans la détection de voix, Whisper invente du texte dans les silences
//! (« Sous-titrage Société Radio-Canada », « Merci. ») ; l'option `--vad`
//! intégrée à whisper-cli ne recale pas les horodatages des mots, d'où la
//! mise à zéro des silences ici, qui garde la trame temporelle d'origine.

use crate::ffmpeg;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Modèle de transcription proposé.
#[derive(Serialize, Clone, Debug)]
pub struct Model {
    pub id: &'static str,
    pub label: &'static str,
    pub file: &'static str,
    /// Taille du fichier (octets), pour la progression et la vérification.
    pub size: u64,
    /// Préréglage d'alignement au mot de whisper.cpp (`-dtw`).
    pub dtw: &'static str,
    pub note: &'static str,
}

pub const MODELS: &[Model] = &[
    Model {
        id: "turbo",
        label: "Précis (large-v3-turbo)",
        file: "ggml-large-v3-turbo-q5_0.bin",
        size: 574_041_195,
        dtw: "large.v3.turbo",
        note: "574 Mo · recommandé",
    },
    Model {
        id: "small",
        label: "Rapide (small)",
        file: "ggml-small-q5_1.bin",
        size: 190_085_487,
        dtw: "small",
        note: "190 Mo · plus d'erreurs",
    },
];

pub const VAD_FILE: &str = "ggml-silero-v5.1.2.bin";
/// Empreintes de voix (CAM++, 3D-Speaker, licence Apache 2.0) : distingue les amis
/// d'une même piste Discord. Téléchargé une fois, au premier usage.
pub const VOICE_FILE: &str = "campplus-voix.onnx";
const VOICE_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx";
const VOICE_SIZE: u64 = 28_281_165;
const HF: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";
const HF_VAD: &str = "https://huggingface.co/ggml-org/whisper-vad/resolve/main/";

pub fn model(id: &str) -> Option<&'static Model> {
    MODELS.iter().find(|m| m.id == id)
}

/// Dossier des modèles téléchargés.
pub fn models_dir() -> PathBuf {
    crate::config::data_dir().join("modeles")
}

#[derive(Serialize, Clone, Debug)]
pub struct ModelState {
    #[serde(flatten)]
    pub model: Model,
    pub installed: bool,
}

pub fn list_models() -> Vec<ModelState> {
    let dir = models_dir();
    MODELS
        .iter()
        .map(|m| ModelState { model: m.clone(), installed: is_installed(&dir, m) })
        .collect()
}

fn is_installed(dir: &Path, m: &Model) -> bool {
    std::fs::metadata(dir.join(m.file)).map(|x| x.len() == m.size).unwrap_or(false)
}

fn download(url: &str, dest: &Path, expected: Option<u64>, progress: &dyn Fn(u64, u64)) -> Result<(), String> {
    if let Some(d) = dest.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let agent = ureq::AgentBuilder::new().try_proxy_from_env(true).build();
    let resp = agent
        .get(url)
        .call()
        .map_err(|e| format!("Téléchargement impossible : {e}"))?;
    let total = resp
        .header("Content-Length")
        .and_then(|v| v.parse::<u64>().ok())
        .or(expected)
        .unwrap_or(0);
    let part = dest.with_extension("part");
    let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut reader = resp.into_reader();
    let mut buf = vec![0u8; 1 << 16];
    let mut done = 0u64;
    let mut last = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("Téléchargement interrompu : {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if done - last > 1 << 20 {
            last = done;
            progress(done, total);
        }
    }
    drop(out);
    if let Some(size) = expected {
        if done != size {
            let _ = std::fs::remove_file(&part);
            return Err("Téléchargement incomplet : réessayez.".into());
        }
    }
    std::fs::rename(&part, dest).map_err(|e| e.to_string())?;
    progress(done, total.max(done));
    Ok(())
}

/// Télécharge le modèle (et le détecteur de voix) s'ils manquent.
pub fn ensure_model(id: &str, progress: &dyn Fn(u64, u64)) -> Result<PathBuf, String> {
    let m = model(id).ok_or("Modèle inconnu.")?;
    let dir = models_dir();
    let vad = dir.join(VAD_FILE);
    if !vad.exists() {
        download(&format!("{HF_VAD}{VAD_FILE}"), &vad, None, &|_, _| {})?;
    }
    let path = dir.join(m.file);
    if !is_installed(&dir, m) {
        download(&format!("{HF}{}", m.file), &path, Some(m.size), progress)?;
    }
    Ok(path)
}

/// Mot reconnu, horodaté sur le temps du clip (secondes).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Word {
    pub text: String,
    pub start: f64,
    pub end: f64,
    /// Confiance (0..1) : l'éditeur signale les mots douteux.
    #[serde(default)]
    pub p: f64,
    /// Voix reconnue dans la piste (0, 1…) quand plusieurs personnes y parlent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Transcript {
    pub language: String,
    pub model: String,
    pub words: Vec<Word>,
    /// Profil reconnu pour chaque voix (`Word::voice`), quand il y en a un.
    #[serde(default)]
    pub voice_profiles: Vec<Option<String>>,
}

/// Ami mémorisé : son empreinte vocale (normée), pour le reconnaître dans un clip.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ProfileRef {
    pub id: String,
    pub emb: Vec<f32>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Job {
    pub clip: String,
    /// Piste audio du fichier à transcrire (index parmi les pistes audio).
    pub audio_index: u32,
    pub model: String,
    /// "auto" ou code de langue ("fr", "en"…).
    pub language: String,
    /// Reconnaître les différentes voix de la piste (piste Discord : plusieurs amis).
    #[serde(default)]
    pub voices: bool,
    /// Amis mémorisés à rechercher parmi les voix de la piste.
    #[serde(default)]
    pub profiles: Vec<ProfileRef>,
}

/// Étapes rapportées à l'interface.
#[derive(Serialize, Clone, Debug)]
pub struct Progress {
    pub stage: &'static str,
    /// 0..1 dans l'étape.
    pub p: f64,
}

/// Commande sans fenêtre console, en priorité basse sous Windows (le jeu et
/// l'enregistrement passent avant la transcription).
fn quiet(exe: &Path) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
        c.creation_flags(0x0800_0000 | 0x0000_4000);
    }
    c
}

/// Zones de parole (secondes) lues dans la sortie de whisper-vad-speech-segments :
/// « Speech segment 0: start = 624.00, end = 1085.00 » (centièmes de seconde).
pub fn parse_vad(out: &str) -> Vec<(f64, f64)> {
    let num = |s: &str| s.trim().trim_end_matches(',').parse::<f64>().ok();
    out.lines()
        .filter(|l| l.trim_start().starts_with("Speech segment"))
        .filter_map(|l| {
            let a = l.split("start = ").nth(1)?.split(',').next()?;
            let b = l.split("end = ").nth(1)?;
            Some((num(a)? / 100.0, num(b)? / 100.0))
        })
        .collect()
}

/// Met à zéro les échantillons hors des zones de parole (± `pad` secondes)
/// d'un WAV PCM 16 bits mono.
pub fn gate_wav(bytes: &mut [u8], speech: &[(f64, f64)], pad: f64) -> Result<(), String> {
    // Recherche des blocs « fmt » et « data ».
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("WAV invalide.".into());
    }
    let mut pos = 12;
    let mut rate = 16000u32;
    let mut data = None;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let len = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body = pos + 8;
        if id == b"fmt " && body + 8 <= bytes.len() {
            rate = u32::from_le_bytes(bytes[body + 4..body + 8].try_into().unwrap());
        } else if id == b"data" {
            data = Some((body, len.min(bytes.len() - body)));
            break;
        }
        pos = body + len + (len & 1);
    }
    let (start, len) = data.ok_or("WAV sans données.")?;
    let samples = len / 2;
    let keep = |i: usize| {
        let t = i as f64 / rate as f64;
        speech.iter().any(|&(a, b)| t >= a - pad && t <= b + pad)
    };
    for i in 0..samples {
        if !keep(i) {
            bytes[start + 2 * i] = 0;
            bytes[start + 2 * i + 1] = 0;
        }
    }
    Ok(())
}

/// Assemble les jetons de whisper (`-ojf`) en mots, horodatés par l'alignement
/// DTW, et garde ceux qui tombent dans une zone de parole.
pub fn words_from_json(json: &serde_json::Value, speech: &[(f64, f64)]) -> Vec<Word> {
    let mut words: Vec<Word> = Vec::new();
    let segs = json["transcription"].as_array().cloned().unwrap_or_default();
    for seg in &segs {
        for tok in seg["tokens"].as_array().cloned().unwrap_or_default() {
            let raw = tok["text"].as_str().unwrap_or("");
            let text = raw.trim();
            if text.is_empty() || raw.starts_with("[_") || raw.starts_with('[') && raw.ends_with(']') {
                continue;
            }
            let dtw = tok["t_dtw"].as_f64().unwrap_or(-1.0);
            let t = if dtw >= 0.0 { dtw / 100.0 } else { tok["offsets"]["from"].as_f64().unwrap_or(0.0) / 1000.0 };
            let p = tok["p"].as_f64().unwrap_or(1.0);
            let punct = text.chars().all(|c| !c.is_alphanumeric());
            // Suites de points ou de symboles inventées dans les fins de phrase.
            if punct && text.chars().count() > 3 {
                continue;
            }
            if let Some(last) = words.last_mut() {
                if !raw.starts_with(' ') || punct {
                    // Suite du mot (« faud » + « rait ») ou ponctuation (« ! » : espace insécable à la française).
                    if punct && raw.starts_with(' ') && matches!(text, "!" | "?" | ":" | ";") {
                        last.text.push('\u{a0}');
                    }
                    last.text.push_str(text);
                    last.p = last.p.min(p);
                    continue;
                }
            }
            if punct {
                continue;
            }
            words.push(Word { text: text.to_string(), start: t, end: t, p, voice: None });
        }
    }
    let region = |t: f64| speech.iter().copied().find(|&(a, b)| t >= a - 0.3 && t <= b + 0.3);
    let mut out = Vec::new();
    for i in 0..words.len() {
        let Some((a, b)) = region(words[i].start) else { continue };
        let next = words.get(i + 1).map(|w| w.start).unwrap_or(f64::MAX);
        let mut w = words[i].clone();
        w.start = w.start.max(a - 0.05).max(0.0);
        w.end = next.min(w.start + 0.8).min(b + 0.15).max(w.start + 0.08);
        w.start = (w.start * 1000.0).round() / 1000.0;
        w.end = (w.end * 1000.0).round() / 1000.0;
        out.push(w);
    }
    out
}

/// Segments « 0.318 -- 6.865 speaker_00 » de sherpa-onnx-offline-speaker-diarization.
pub fn parse_voices(out: &str) -> Vec<(f64, f64, u32)> {
    out.lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            let a = it.next()?.parse::<f64>().ok()?;
            if it.next()? != "--" {
                return None;
            }
            let b = it.next()?.parse::<f64>().ok()?;
            let spk = it.next()?.strip_prefix("speaker_")?.parse::<u32>().ok()?;
            Some((a, b, spk))
        })
        .collect()
}

/// Attribue à chaque mot la voix du segment qui le contient (ou du plus proche,
/// à moins d'une demi-seconde). Les voix sont renumérotées dans l'ordre d'apparition.
pub fn assign_voices(words: &mut [Word], segs: &[(f64, f64, u32)]) -> Vec<u32> {
    let mut order: Vec<u32> = Vec::new();
    for w in words.iter_mut() {
        let mid = (w.start + w.end) / 2.0;
        let best = segs
            .iter()
            .map(|&(a, b, k)| (if mid < a { a - mid } else if mid > b { mid - b } else { 0.0 }, k))
            .filter(|&(d, _)| d <= 0.5)
            .min_by(|x, y| x.0.partial_cmp(&y.0).unwrap());
        w.voice = best.map(|(_, k)| match order.iter().position(|&o| o == k) {
            Some(i) => i as u32,
            None => {
                order.push(k);
                (order.len() - 1) as u32
            }
        });
    }
    // Mots sans voix : celle du mot précédent (ou suivant).
    let mut last = None;
    for w in words.iter_mut() {
        if w.voice.is_none() {
            w.voice = last;
        }
        last = w.voice;
    }
    let mut next = None;
    for w in words.iter_mut().rev() {
        if w.voice.is_none() {
            w.voice = next;
        }
        next = w.voice;
    }
    order
}

fn voices_dir(ffmpeg_path: &Path) -> PathBuf {
    ffmpeg_path.parent().unwrap_or(Path::new(".")).join("voices")
}

pub fn voices_available(ffmpeg_path: &Path) -> bool {
    voices_dir(ffmpeg_path).join(if cfg!(windows) { "sherpa-onnx-offline-speaker-diarization.exe" } else { "sherpa-onnx-offline-speaker-diarization" }).exists()
}

/// Reconnaissance des voix (sherpa-onnx : segmentation pyannote + empreintes CAM++).
fn diarize(ffmpeg_path: &Path, wav: &Path, progress: &dyn Fn(Progress)) -> Result<Vec<(f64, f64, u32)>, String> {
    let dir = voices_dir(ffmpeg_path);
    let exe = dir.join(if cfg!(windows) { "sherpa-onnx-offline-speaker-diarization.exe" } else { "sherpa-onnx-offline-speaker-diarization" });
    let model = voice_model(progress)?;
    progress(Progress { stage: "voices", p: 0.0 });
    let out = quiet(&exe)
        .arg("--clustering.cluster-threshold=0.6")
        .arg(format!("--segmentation.pyannote-model={}", dir.join("segmentation.onnx").display()))
        .arg(format!("--embedding.model={}", model.display()))
        .args(["--min-duration-on=0.3", "--min-duration-off=0.5"])
        .arg(wav)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("Reconnaissance des voix impossible : {e}"))?;
    Ok(parse_voices(&String::from_utf8_lossy(&out.stdout)))
}

fn voice_model(progress: &dyn Fn(Progress)) -> Result<PathBuf, String> {
    let model = models_dir().join(VOICE_FILE);
    if !std::fs::metadata(&model).map(|m| m.len() == VOICE_SIZE).unwrap_or(false) {
        download(VOICE_URL, &model, Some(VOICE_SIZE), &|d, t| {
            progress(Progress { stage: "download", p: if t > 0 { d as f64 / t as f64 } else { 0.0 } })
        })?;
    }
    Ok(model)
}

fn embed_tool(ffmpeg_path: &Path) -> PathBuf {
    voices_dir(ffmpeg_path).join(if cfg!(windows) { "clipo-voix.exe" } else { "clipo-voix" })
}

pub fn profiles_available(ffmpeg_path: &Path) -> bool {
    embed_tool(ffmpeg_path).exists()
}

/// Empreinte vocale (normée) de chaque groupe de passages du WAV ; `None` si trop court.
fn embeddings(ffmpeg_path: &Path, wav: &Path, groups: &[Vec<(f64, f64)>]) -> Result<Vec<Option<Vec<f32>>>, String> {
    let model = voice_model(&|_| {})?;
    let args: Vec<String> = groups
        .iter()
        .map(|g| g.iter().map(|(a, b)| format!("{a:.3}:{b:.3}")).collect::<Vec<_>>().join(","))
        .collect();
    let out = quiet(&embed_tool(ffmpeg_path))
        .arg(&model)
        .arg(wav)
        .args(&args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("Empreinte vocale impossible : {e}"))?;
    Ok(parse_embeddings(&String::from_utf8_lossy(&out.stdout), groups.len()))
}

pub fn parse_embeddings(out: &str, n: usize) -> Vec<Option<Vec<f32>>> {
    let mut v: Vec<Option<Vec<f32>>> = out
        .lines()
        .map(|l| {
            let x: Vec<f32> = l.split_whitespace().filter_map(|t| t.parse().ok()).collect();
            normalize(x)
        })
        .collect();
    v.resize(n, None);
    v.truncate(n);
    v
}

fn normalize(x: Vec<f32>) -> Option<Vec<f32>> {
    let n = x.iter().map(|a| a * a).sum::<f32>().sqrt();
    if x.len() < 16 || !(n > 0.0) {
        return None;
    }
    Some(x.into_iter().map(|a| a / n).collect())
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() {
        return -1.0;
    }
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Seuils de ressemblance (cosinus des empreintes CAM++).
const SAME_VOICE: f32 = 0.45;
const SAME_VOICE_AGAIN: f32 = 0.6;

/// Associe chaque voix du clip (étiquette de la reconnaissance) à un ami mémorisé :
/// meilleures paires d'abord, un ami par voix ; une deuxième voix très proche d'un ami
/// déjà pris (la même personne coupée en deux) le rejoint.
pub fn match_profiles(labels: &[(u32, Vec<f32>)], profiles: &[ProfileRef]) -> Vec<(u32, usize)> {
    let mut pairs: Vec<(f32, u32, usize)> = Vec::new();
    for (k, e) in labels {
        for (i, p) in profiles.iter().enumerate() {
            pairs.push((cosine(e, &p.emb), *k, i));
        }
    }
    pairs.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut out: Vec<(u32, usize)> = Vec::new();
    for &(sim, k, i) in &pairs {
        if out.iter().any(|&(l, _)| l == k) {
            continue;
        }
        let taken = out.iter().any(|&(_, j)| j == i);
        if (!taken && sim >= SAME_VOICE) || (taken && sim >= SAME_VOICE_AGAIN) {
            out.push((k, i));
        }
    }
    out
}

/// Empreinte vocale de passages d'une piste d'un clip (création d'un profil d'ami).
pub fn embed_clip(ffmpeg_path: &Path, work: &Path, clip: &str, audio_index: u32, ranges: &[(f64, f64)]) -> Result<Vec<f32>, String> {
    if !profiles_available(ffmpeg_path) {
        return Err("La reconnaissance des voix est absente de cette installation.".into());
    }
    std::fs::create_dir_all(work).map_err(|e| e.to_string())?;
    let wav = work.join("profil.wav");
    extract_wav(ffmpeg_path, clip, audio_index, &wav)?;
    let r = embeddings(ffmpeg_path, &wav, &[ranges.to_vec()]);
    let _ = std::fs::remove_file(&wav);
    r?.into_iter().next().flatten().ok_or_else(|| "Passage trop court pour reconnaître cette voix.".into())
}

fn extract_wav(ffmpeg_path: &Path, clip: &str, audio_index: u32, wav: &Path) -> Result<(), String> {
    let ok = ffmpeg::command(ffmpeg_path)
        .args(["-loglevel", "error", "-y", "-i", clip, "-map"])
        .arg(format!("0:a:{audio_index}"))
        .args(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact"])
        .arg(wav)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if ok { Ok(()) } else { Err("Impossible de lire la piste audio du clip.".into()) }
}

/// Outils livrés à côté de ffmpeg.exe.
pub fn tool(ffmpeg_path: &Path, name: &str) -> PathBuf {
    let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    ffmpeg_path.parent().unwrap_or(Path::new(".")).join("whisper").join(exe)
}

pub fn available(ffmpeg_path: &Path) -> bool {
    tool(ffmpeg_path, "whisper-cli").exists()
}

/// Transcrit une piste d'un clip. `progress` reçoit l'étape et l'avancement.
pub fn transcribe(ffmpeg_path: &Path, work: &Path, job: &Job, progress: &dyn Fn(Progress)) -> Result<Transcript, String> {
    let m = model(&job.model).ok_or("Modèle inconnu.")?;
    let cli = tool(ffmpeg_path, "whisper-cli");
    let vad_exe = tool(ffmpeg_path, "whisper-vad-speech-segments");
    if !cli.exists() {
        return Err("Le module de transcription est absent de cette installation.".into());
    }
    let model_path = ensure_model(&job.model, &|done, total| {
        progress(Progress { stage: "download", p: if total > 0 { done as f64 / total as f64 } else { 0.0 } })
    })?;
    let vad_model = models_dir().join(VAD_FILE);
    std::fs::create_dir_all(work).map_err(|e| e.to_string())?;
    let wav = work.join("voix.wav");

    // 1. Piste audio → WAV 16 kHz mono (en-tête minimal pour gate_wav).
    progress(Progress { stage: "audio", p: 0.0 });
    extract_wav(ffmpeg_path, &job.clip, job.audio_index, &wav)?;

    // 2. Zones de parole.
    progress(Progress { stage: "vad", p: 0.0 });
    let out = quiet(&vad_exe)
        .args(["-vm"])
        .arg(&vad_model)
        .arg("-f")
        .arg(&wav)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("Détection de la voix impossible : {e}"))?;
    let speech = parse_vad(&String::from_utf8_lossy(&out.stdout));
    if speech.is_empty() {
        let _ = std::fs::remove_file(&wav);
        return Ok(Transcript { language: job.language.clone(), model: job.model.clone(), words: vec![], voice_profiles: vec![] });
    }
    let mut bytes = std::fs::read(&wav).map_err(|e| e.to_string())?;
    gate_wav(&mut bytes, &speech, 0.25)?;
    std::fs::write(&wav, bytes).map_err(|e| e.to_string())?;

    // 3. Transcription, sur les trois quarts des cœurs, en priorité basse.
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let threads = (threads * 3 / 4).clamp(2, 8).to_string();
    let base = work.join("transcription");
    let mut child = quiet(&cli)
        .arg("-m")
        .arg(&model_path)
        .arg("-f")
        .arg(&wav)
        .args(["-l", if job.language.is_empty() { "auto" } else { &job.language }])
        .args(["-t", &threads, "-sns", "-mc", "0", "-nfa", "-dtw", m.dtw, "-ojf", "-np", "-pp", "-of"])
        .arg(&base)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Transcription impossible : {e}"))?;
    let mut log = String::new();
    if let Some(err) = child.stderr.take() {
        for line in BufReader::new(err).lines().map_while(Result::ok) {
            // « whisper_print_progress_callback: progress =  25% »
            if let Some(v) = line.split("progress =").nth(1) {
                if let Ok(pc) = v.trim().trim_end_matches('%').trim().parse::<f64>() {
                    progress(Progress { stage: "transcribe", p: pc / 100.0 });
                }
            } else if log.len() < 4000 {
                log.push_str(&line);
                log.push('\n');
            }
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    // Plusieurs voix sur la piste (amis sur Discord) : qui parle quand.
    let voices = if job.voices && status.success() && voices_available(ffmpeg_path) {
        match diarize(ffmpeg_path, &wav, progress) {
            Ok(v) => Some(v),
            Err(e) => {
                eprintln!("[clipo] voix : {e}");
                None
            }
        }
    } else {
        None
    };
    // Amis mémorisés : leurs voix prennent l'étiquette 1000 + n° du profil.
    let voices = match voices {
        Some(mut segs) if !job.profiles.is_empty() && profiles_available(ffmpeg_path) => {
            let mut labels: Vec<u32> = segs.iter().map(|s| s.2).collect();
            labels.sort();
            labels.dedup();
            let groups: Vec<Vec<(f64, f64)>> =
                labels.iter().map(|k| segs.iter().filter(|s| s.2 == *k).map(|s| (s.0, s.1)).collect()).collect();
            match embeddings(ffmpeg_path, &wav, &groups) {
                Ok(embs) => {
                    let known: Vec<(u32, Vec<f32>)> =
                        labels.iter().zip(embs).filter_map(|(k, e)| e.map(|e| (*k, e))).collect();
                    for (k, i) in match_profiles(&known, &job.profiles) {
                        for s in segs.iter_mut().filter(|s| s.2 == k) {
                            s.2 = 1000 + i as u32;
                        }
                    }
                }
                Err(e) => eprintln!("[clipo] empreintes : {e}"),
            }
            Some(segs)
        }
        v => v,
    };
    let _ = std::fs::remove_file(&wav);
    let json_path = base.with_extension("json");
    if !status.success() || !json_path.exists() {
        let tail: Vec<&str> = log.lines().rev().take(4).collect();
        return Err(format!("La transcription a échoué.\n{}", tail.into_iter().rev().collect::<Vec<_>>().join("\n")));
    }
    let text = std::fs::read_to_string(&json_path).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&json_path);
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("Résultat illisible : {e}"))?;
    let language = json["result"]["language"].as_str().unwrap_or(&job.language).to_string();
    let mut words = words_from_json(&json, &speech);
    let mut voice_profiles = Vec::new();
    if let Some(v) = voices.filter(|v| !v.is_empty()) {
        let order = assign_voices(&mut words, &v);
        voice_profiles = order
            .iter()
            .map(|&k| k.checked_sub(1000).and_then(|i| job.profiles.get(i as usize)).map(|p| p.id.clone()))
            .collect();
    }
    progress(Progress { stage: "done", p: 1.0 });
    Ok(Transcript { language, model: job.model.clone(), words, voice_profiles })
}

/// Familles de polices installées sur Windows (registre), pour le sélecteur.
pub fn system_fonts() -> Vec<String> {
    #[allow(unused_mut)]
    let mut names = std::collections::BTreeSet::new();
    #[cfg(windows)]
    for key in [
        r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
        r"HKCU\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
    ] {
        let mut c = Command::new("reg");
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000);
        }
        if let Ok(out) = c.args(["query", key]).stdin(Stdio::null()).stderr(Stdio::null()).output() {
            for line in String::from_utf8_lossy(&out.stdout).lines() {
                if let Some(name) = line.split("    REG_SZ").next() {
                    for fam in font_families(name.trim()) {
                        names.insert(fam);
                    }
                }
            }
        }
    }
    names.into_iter().collect()
}

/// « Arial Bold Italic (TrueType) » → « Arial » ; « Cambria & Cambria Math » → les deux.
pub fn font_families(entry: &str) -> Vec<String> {
    const STYLES: &[&str] = &[
        "Bold", "Italic", "Oblique", "Light", "Semilight", "SemiLight", "Semibold", "SemiBold", "Demibold", "Black",
        "Heavy", "Medium", "Thin", "ExtraLight", "Extralight", "ExtraBold", "Extrabold", "UltraLight", "Regular",
        "Condensed", "Semicondensed", "SemiCondensed", "Narrow", "Variable", "Display", "Text", "Small",
    ];
    let base = entry.split(" (").next().unwrap_or(entry).trim();
    if base.is_empty() || base.starts_with("HKEY") {
        return vec![];
    }
    base.split(" & ")
        .map(|part| {
            let mut words: Vec<&str> = part.split_whitespace().collect();
            while words.len() > 1 && STYLES.contains(words.last().unwrap()) {
                words.pop();
            }
            words.join(" ")
        })
        .filter(|f| !f.is_empty() && !f.starts_with('@'))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vad_output_is_parsed() {
        let out = "Detected 2 speech segments:\nSpeech segment 0: start = 624.00, end = 1085.00\nSpeech segment 1: start = 2445.00, end = 2534.00\n";
        assert_eq!(parse_vad(out), vec![(6.24, 10.85), (24.45, 25.34)]);
    }

    #[test]
    fn gate_zeroes_silence_only() {
        // WAV 16 kHz mono, 1 s de signal constant.
        let n = 16000usize;
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&((36 + n * 2) as u32).to_le_bytes());
        b.extend_from_slice(b"WAVEfmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&16000u32.to_le_bytes());
        b.extend_from_slice(&32000u32.to_le_bytes());
        b.extend_from_slice(&2u16.to_le_bytes());
        b.extend_from_slice(&16u16.to_le_bytes());
        b.extend_from_slice(b"data");
        b.extend_from_slice(&((n * 2) as u32).to_le_bytes());
        for _ in 0..n {
            b.extend_from_slice(&1000i16.to_le_bytes());
        }
        gate_wav(&mut b, &[(0.5, 0.6)], 0.0).unwrap();
        let s = |i: usize| i16::from_le_bytes([b[44 + 2 * i], b[45 + 2 * i]]);
        assert_eq!(s(0), 0);
        assert_eq!(s(8800), 1000);
        assert_eq!(s(12000), 0);
    }

    #[test]
    fn tokens_become_words_in_speech_only() {
        let json = serde_json::json!({ "transcription": [
            { "tokens": [
                { "text": "[_BEG_]", "t_dtw": -1, "p": 0.9, "offsets": { "from": 0 } },
                { "text": " Ah", "t_dtw": 628, "p": 0.5, "offsets": { "from": 0 } },
                { "text": " faud", "t_dtw": 662, "p": 0.9, "offsets": { "from": 0 } },
                { "text": "rait", "t_dtw": 674, "p": 0.99, "offsets": { "from": 0 } },
                { "text": " 4", "t_dtw": 916, "p": 0.6, "offsets": { "from": 0 } },
                { "text": "64", "t_dtw": 982, "p": 0.9, "offsets": { "from": 0 } },
                { "text": " minutes", "t_dtw": 1048, "p": 0.9, "offsets": { "from": 0 } },
                { "text": " !", "t_dtw": 1060, "p": 0.9, "offsets": { "from": 0 } },
                { "text": "........", "t_dtw": 1070, "p": 0.1, "offsets": { "from": 0 } }
            ]},
            { "tokens": [
                { "text": " Merci", "t_dtw": 3068, "p": 0.3, "offsets": { "from": 0 } }
            ]}
        ]});
        let w = words_from_json(&json, &[(6.24, 10.85)]);
        let texts: Vec<&str> = w.iter().map(|x| x.text.as_str()).collect();
        assert_eq!(texts, vec!["Ah", "faudrait", "464", "minutes\u{a0}!"], "hallucination hors parole retirée");
        assert!((w[0].start - 6.28).abs() < 1e-9 && (w[0].end - 6.62).abs() < 1e-9);
        assert!((w[2].start - 9.16).abs() < 1e-9 && (w[2].p - 0.6).abs() < 1e-9);
        assert!(w[3].end <= 11.0 + 1e-9);
    }

    #[test]
    fn voices_are_parsed_and_assigned() {
        let out = "Started\n1.680 -- 2.880 speaker_01\n15.980 -- 16.550 speaker_00\n";
        let segs = parse_voices(out);
        assert_eq!(segs, vec![(1.68, 2.88, 1), (15.98, 16.55, 0)]);
        let w = |t: &str, s: f64| Word { text: t.into(), start: s, end: s + 0.2, p: 1.0, voice: None };
        let mut words = vec![w("et", 1.8), w("là", 5.0), w("vais", 16.1), w("faire", 16.7)];
        assign_voices(&mut words, &segs);
        let v: Vec<Option<u32>> = words.iter().map(|x| x.voice).collect();
        // speaker_01 parle en premier : il devient la voix 0.
        assert_eq!(v, vec![Some(0), Some(0), Some(1), Some(1)]);
    }

    #[test]
    fn profils_reconnus() {
        let e = |a: f32, b: f32| normalize(vec![a, b, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]).unwrap();
        let profiles = vec![ProfileRef { id: "tom".into(), emb: e(1.0, 0.0) }, ProfileRef { id: "lea".into(), emb: e(0.0, 1.0) }];
        // Voix 0 ≈ Léa, voix 1 ≈ Tom, voix 2 inconnue, voix 3 ≈ Tom encore (coupé en deux).
        let labels = vec![(0, e(0.1, 1.0)), (1, e(1.0, 0.2)), (2, e(-1.0, 0.05)), (3, e(1.0, 0.3))];
        let mut m = match_profiles(&labels, &profiles);
        m.sort();
        assert_eq!(m, vec![(0, 1), (1, 0), (3, 0)]);
        let out = "0.5 0.5 0.5 0.5 0.5 0.5 0.5 0.5 0.5 0.5 0.5 0.5 0.5 0.5 0.5 0.5\n-\n";
        let v = parse_embeddings(out, 3);
        assert!(v[0].is_some() && v[1].is_none() && v[2].is_none());
    }

    #[test]
    fn font_names_are_families() {
        assert_eq!(font_families("Arial Bold Italic (TrueType)"), vec!["Arial"]);
        assert_eq!(font_families("Cambria & Cambria Math (TrueType)"), vec!["Cambria", "Cambria Math"]);
        assert_eq!(font_families("Segoe UI Semibold (TrueType)"), vec!["Segoe UI"]);
        assert_eq!(font_families("Bahnschrift (TrueType)"), vec!["Bahnschrift"]);
    }
}
