//! Export d'un montage : coupes, volumes par piste, vidéos insérées, calques.

use crate::ffmpeg::{self, MediaInfo};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Piece {
    /// None = clip principal ; sinon chemin d'une vidéo ou image insérée.
    #[serde(default)]
    pub src: Option<String>,
    pub start: f64,
    pub end: f64,
    /// Volume de la vidéo insérée.
    #[serde(default = "one")]
    pub volume: f64,
}

fn one() -> f64 {
    1.0
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Overlay {
    /// Image PNG transparente à la taille de la vidéo, produite par l'interface.
    pub png: String,
    pub start: f64,
    pub end: f64,
}

/// Passage où une piste du clip principal est muette (temps du clip d'origine).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Mute {
    pub track: usize,
    pub start: f64,
    pub end: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Project {
    pub main: String,
    /// Nombre de pistes séparées du clip (0 = fichier ordinaire).
    #[serde(default)]
    pub track_count: usize,
    #[serde(default)]
    pub mix_first: bool,
    /// Volume par piste (ou volume unique si pas de pistes séparées).
    #[serde(default)]
    pub volumes: Vec<f64>,
    pub pieces: Vec<Piece>,
    #[serde(default)]
    pub overlays: Vec<Overlay>,
    /// Textes et sous-titres animés : suite d'images transparentes (fichier ffconcat,
    /// une image par changement d'état), sur le temps du montage.
    #[serde(default)]
    pub sequence: Option<String>,
    pub output: String,
    /// Taille maximale du fichier en Mo (None = qualité d'origine).
    #[serde(default)]
    pub target_mb: Option<u32>,
    /// Passages muets par piste.
    #[serde(default)]
    pub mutes: Vec<Mute>,
}

impl Project {
    /// Filtre qui rend la piste `track` muette sur ses passages coupés, avant toute
    /// coupe (t = temps du clip d'origine) ; vide si la piste n'en a pas.
    fn mute_filter(&self, track: usize) -> String {
        let parts: Vec<String> = self
            .mutes
            .iter()
            .filter(|m| m.track == track && m.end - m.start > 0.01)
            .map(|m| format!("between(t,{:.3},{:.3})", m.start.max(0.0), m.end))
            .collect();
        if parts.is_empty() {
            String::new()
        } else {
            format!("volume=0:enable='{}',", parts.join("+"))
        }
    }
}

pub(crate) fn is_image(path: &str) -> bool {
    let l = path.to_lowercase();
    [".png", ".jpg", ".jpeg", ".webp", ".bmp"].iter().any(|e| l.ends_with(e))
}

pub struct Plan {
    /// Entrées, filtres et sélection des flux.
    pub args: Vec<String>,
    /// Encodage vidéo (sans le numéro de passe).
    pub video: Vec<String>,
    pub audio: Vec<String>,
    /// Vrai si l'encodage se fait en deux passes (taille cible).
    pub two_pass: bool,
    pub duration: f64,
}

/// Réglages d'encodage pour tenir dans `mb` mégaoctets : (débit vidéo kbit/s, débit audio, hauteur max, ips max).
pub(crate) fn budget(mb: u32, duration: f64) -> (u32, u32, u32, f64) {
    // Marge de 6 % pour l'enrobage du conteneur.
    let total_kbps = (mb as f64 * 8000.0 * 0.94) / duration.max(1.0);
    let audio = if total_kbps < 700.0 { 64 } else if total_kbps < 2500.0 { 96 } else { 128 };
    let video = (total_kbps - audio as f64).max(80.0) as u32;
    let (height, fps) = match video {
        0..=699 => (480, 30.0),
        700..=1799 => (720, 30.0),
        1800..=3999 => (720, 60.0),
        4000..=7999 => (1080, 60.0),
        _ => (4320, 120.0),
    };
    (video, audio, height, fps)
}

/// Construit la commande ffmpeg. `probe` renseigne chaque fichier source.
pub fn plan(p: &Project, probe: &dyn Fn(&str) -> Result<MediaInfo, String>) -> Result<Plan, String> {
    if p.pieces.is_empty() {
        return Err("Le montage est vide.".into());
    }
    let main = probe(&p.main)?;
    if !main.has_video || main.width == 0 {
        return Err("Le clip principal n'a pas de piste vidéo lisible.".into());
    }
    let mut w = main.width & !1;
    let mut h = main.height & !1;
    let mut fps = if main.fps > 1.0 { main.fps.min(120.0) } else { 60.0 };
    let planned: f64 = p.pieces.iter().map(|x| (x.end - x.start).max(0.0)).sum();
    let size = p.target_mb.map(|mb| budget(mb, planned));
    if let Some((_, _, max_h, max_fps)) = size {
        if h > max_h {
            w = ((w as f64 * max_h as f64 / h as f64) as u32) & !1;
            h = max_h;
        }
        fps = fps.min(max_fps);
    }

    let mut inputs: Vec<String> = vec!["-i".into(), p.main.clone()];
    let mut next_input = 1usize;
    let mut fc: Vec<String> = Vec::new();
    let mut total = 0.0;
    let vnorm = format!(
        "scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps},format=yuv420p"
    );
    let anorm = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";
    let vol = |i: usize| p.volumes.get(i).copied().unwrap_or(1.0).clamp(0.0, 4.0);

    for (k, piece) in p.pieces.iter().enumerate() {
        let d = piece.end - piece.start;
        if d <= 0.01 {
            return Err("Un segment du montage a une durée nulle.".into());
        }
        total += d;
        let silence = format!("anullsrc=r=48000:cl=stereo,atrim=duration={d:.3},{anorm}[a{k}]");
        match &piece.src {
            None => {
                fc.push(format!(
                    "[0:v:0]trim=start={:.3}:end={:.3},setpts=PTS-STARTPTS,{vnorm}[v{k}]",
                    piece.start, piece.end
                ));
                let cut = format!("atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS", piece.start, piece.end);
                if p.track_count > 0 {
                    let first = if p.mix_first { 1 } else { 0 };
                    let mut labels = String::new();
                    for j in 0..p.track_count {
                        fc.push(format!("[0:a:{}]{}{cut},volume={:.3},{anorm}[a{k}t{j}]", first + j, p.mute_filter(j), vol(j)));
                        labels.push_str(&format!("[a{k}t{j}]"));
                    }
                    if p.track_count > 1 {
                        fc.push(format!(
                            "{labels}amix=inputs={}:normalize=0:duration=longest,alimiter=limit=0.97,{anorm},apad,atrim=duration={d:.3}[a{k}]",
                            p.track_count
                        ));
                    } else {
                        fc.push(format!("{labels}apad,atrim=duration={d:.3}[a{k}]"));
                    }
                } else if main.audio_streams > 0 {
                    fc.push(format!("[0:a:0]{}{cut},volume={:.3},{anorm},apad,atrim=duration={d:.3}[a{k}]", p.mute_filter(0), vol(0)));
                } else {
                    fc.push(silence);
                }
            }
            Some(src) => {
                let idx = next_input;
                next_input += 1;
                if is_image(src) {
                    inputs.extend(["-loop".into(), "1".into(), "-t".into(), format!("{d:.3}"), "-i".into(), src.clone()]);
                    fc.push(format!("[{idx}:v:0]setpts=PTS-STARTPTS,{vnorm}[v{k}]"));
                    fc.push(silence);
                } else {
                    let info = probe(src)?;
                    if !info.has_video {
                        return Err(format!("Pas de vidéo dans : {src}"));
                    }
                    inputs.extend(["-i".into(), src.clone()]);
                    fc.push(format!(
                        "[{idx}:v:0]trim=start={:.3}:end={:.3},setpts=PTS-STARTPTS,{vnorm}[v{k}]",
                        piece.start, piece.end
                    ));
                    if info.audio_streams > 0 {
                        fc.push(format!(
                            "[{idx}:a:0]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,volume={:.3},{anorm},apad,atrim=duration={d:.3}[a{k}]",
                            piece.start,
                            piece.end,
                            piece.volume.clamp(0.0, 4.0)
                        ));
                    } else {
                        fc.push(silence);
                    }
                }
            }
        }
    }

    let n = p.pieces.len();
    let chain: String = (0..n).map(|k| format!("[v{k}][a{k}]")).collect();
    fc.push(format!("{chain}concat=n={n}:v=1:a=1[vc][ac]"));

    let mut vlabel = "vc".to_string();
    for (i, o) in p.overlays.iter().enumerate() {
        let idx = next_input;
        next_input += 1;
        inputs.extend(["-i".into(), o.png.clone()]);
        let out = format!("vo{i}");
        fc.push(format!(
            "[{vlabel}][{idx}:v:0]overlay=0:0:enable='between(t,{:.3},{:.3})'[{out}]",
            o.start, o.end
        ));
        vlabel = out;
    }
    if let Some(seq) = &p.sequence {
        let idx = next_input;
        inputs.extend(["-f".into(), "concat".into(), "-safe".into(), "0".into(), "-i".into(), seq.clone()]);
        fc.push(format!("[{idx}:v:0]format=rgba,scale={w}:{h}[seq];[{vlabel}][seq]overlay=0:0:eof_action=pass:format=auto[vt]"));
        vlabel = "vt".into();
    }

    let mut args: Vec<String> = vec!["-y".into()];
    args.extend(inputs);
    args.extend(["-filter_complex".into(), fc.join(";"), "-map".into(), format!("[{vlabel}]")]);
    let sv = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<String>>();
    let (video, audio) = match size {
        Some((vk, ak, _, _)) => (
            [sv(&["-c:v", "libx264", "-preset", "medium", "-pix_fmt", "yuv420p", "-b:v"]), vec![format!("{vk}k")]].concat(),
            [sv(&["-c:a", "aac", "-b:a"]), vec![format!("{ak}k")]].concat(),
        ),
        None => (
            sv(&["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"]),
            sv(&["-c:a", "aac", "-b:a", "192k"]),
        ),
    };
    Ok(Plan { args, video, audio, two_pass: size.is_some(), duration: total })
}

pub(crate) fn run_pass(
    ffmpeg_path: &Path,
    args: &[String],
    log: &Path,
    duration: f64,
    progress: &dyn Fn(f64),
) -> Result<(), String> {
    let mut child = ffmpeg::command(ffmpeg_path)
        .args(["-loglevel", "error", "-nostats", "-progress", "pipe:1"])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(File::create(log).map(Stdio::from).unwrap_or_else(|_| Stdio::null()))
        .spawn()
        .map_err(|e| format!("ffmpeg introuvable : {e}"))?;
    if let Some(stdout) = child.stdout.take() {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(v) = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms=")) {
                if let Ok(us) = v.trim().parse::<f64>() {
                    progress((us / 1e6 / duration).clamp(0.0, 1.0));
                }
            }
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!("L'export a échoué.\n{}", ffmpeg::log_tail(log, 4)));
    }
    Ok(())
}

/// Lance l'export et rapporte la progression (0..1).
pub fn run(ffmpeg_path: &Path, p: &Project, log: &Path, progress: &dyn Fn(f64)) -> Result<PathBuf, String> {
    let plan = plan(p, &|f| ffmpeg::probe(ffmpeg_path, Path::new(f)))?;
    let out = PathBuf::from(&p.output);
    if let Some(d) = out.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let tail = |extra: &[&str]| -> Vec<String> {
        let mut v = plan.args.clone();
        v.extend(plan.video.iter().cloned());
        v.extend(extra.iter().map(|x| x.to_string()));
        v
    };
    let total = format!("{:.3}", plan.duration);
    let result = if plan.two_pass {
        // Deux passes : la taille du fichier respecte la cible.
        let stats = log.with_extension("passe").to_string_lossy().into_owned();
        let first = tail(&["-pass", "1", "-passlogfile", &stats, "-map", "[ac]", "-c:a", "pcm_s16le", "-t", &total, "-f", "null", "-"]);
        let r = run_pass(ffmpeg_path, &first, log, plan.duration, &|x| progress(x * 0.45)).and_then(|_| {
            let mut second = tail(&["-pass", "2", "-passlogfile", &stats, "-map", "[ac]"]);
            second.extend(plan.audio.iter().cloned());
            second.extend(["-movflags".into(), "+faststart".into(), "-t".into(), total.clone(), p.output.clone()]);
            run_pass(ffmpeg_path, &second, log, plan.duration, &|x| progress(0.45 + x * 0.55))
        });
        for suffix in ["-0.log", "-0.log.mbtree", "-0.log.temp", "-0.log.mbtree.temp"] {
            let _ = std::fs::remove_file(format!("{stats}{suffix}"));
        }
        r
    } else {
        let mut one = tail(&["-map", "[ac]"]);
        one.extend(plan.audio.iter().cloned());
        one.extend(["-movflags".into(), "+faststart".into(), "-t".into(), total.clone(), p.output.clone()]);
        run_pass(ffmpeg_path, &one, log, plan.duration, progress)
    };
    if let Err(e) = result {
        let _ = std::fs::remove_file(&out);
        return Err(e);
    }
    progress(1.0);
    Ok(out)
}

/// Extraction audio : une ou plusieurs pistes du clip, montage appliqué
/// (coupes et volumes), en MP3 ou WAV.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AudioJob {
    /// Montage (seuls `main`, `track_count`, `mix_first`, `volumes` et `pieces` servent).
    pub project: Project,
    /// Pistes à extraire (indices des pistes séparées ; 0 pour un fichier ordinaire).
    pub tracks: Vec<usize>,
    /// Noms des pistes extraites, dans le même ordre (pour nommer les fichiers).
    pub names: Vec<String>,
    /// Vrai : un fichier par piste ; faux : un seul fichier qui les mélange.
    pub separate: bool,
    /// "mp3" ou "wav".
    pub format: String,
    /// Dossier de sortie et nom de base des fichiers.
    pub dir: String,
    pub base: String,
}

/// Nom de fichier sans caractères interdits par Windows.
fn file_safe(s: &str) -> String {
    let t: String = s.chars().map(|c| if r#"<>:"/\|?*"#.contains(c) || c.is_control() { '_' } else { c }).collect();
    let t = t.trim().trim_end_matches('.').to_string();
    if t.is_empty() { "audio".into() } else { t }
}

/// Construit la commande ffmpeg de l'extraction et la liste des fichiers produits.
pub fn audio_plan(job: &AudioJob, main_audio_streams: u32) -> Result<(Vec<String>, Vec<PathBuf>, f64), String> {
    let p = &job.project;
    if p.pieces.is_empty() {
        return Err("Le montage est vide.".into());
    }
    if job.tracks.is_empty() {
        return Err("Cochez au moins une piste.".into());
    }
    if main_audio_streams == 0 {
        return Err("Ce clip n'a pas de son.".into());
    }
    let ext = match job.format.as_str() {
        "wav" => "wav",
        "mp3" => "mp3",
        f => return Err(format!("Format audio inconnu : {f}")),
    };
    let available = if p.track_count > 0 { p.track_count } else { 1 };
    if let Some(&bad) = job.tracks.iter().find(|&&t| t >= available) {
        return Err(format!("Piste {bad} absente du clip."));
    }
    let anorm = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";
    let vol = |i: usize| p.volumes.get(i).copied().unwrap_or(1.0).clamp(0.0, 4.0);
    let first = if p.track_count > 0 && p.mix_first { 1 } else { 0 };
    let mut fc = Vec::new();
    let mut total = 0.0;
    for (k, piece) in p.pieces.iter().enumerate() {
        let d = piece.end - piece.start;
        if d <= 0.01 {
            return Err("Un segment du montage a une durée nulle.".into());
        }
        total += d;
        for &j in &job.tracks {
            match piece.src {
                // Clip principal : la piste demandée, coupée et à son volume.
                None => fc.push(format!(
                    "[0:a:{}]{}atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,volume={:.3},{anorm},apad,atrim=duration={d:.3}[p{k}t{j}]",
                    first + j,
                    p.mute_filter(j),
                    piece.start,
                    piece.end,
                    vol(j)
                )),
                // Vidéo ou image insérée : n'appartient à aucune piste du clip, silence.
                Some(_) => fc.push(format!("anullsrc=r=48000:cl=stereo,atrim=duration={d:.3},{anorm}[p{k}t{j}]")),
            }
        }
    }
    let n = p.pieces.len();
    for &j in &job.tracks {
        let chain: String = (0..n).map(|k| format!("[p{k}t{j}]")).collect();
        fc.push(format!("{chain}concat=n={n}:v=0:a=1[t{j}]"));
    }
    let dir = PathBuf::from(&job.dir);
    let base = file_safe(&job.base);
    let name_of = |i: usize| job.names.get(i).cloned().unwrap_or_else(|| format!("Piste {}", i + 1));
    let mut maps: Vec<(String, PathBuf)> = Vec::new();
    if job.separate || job.tracks.len() == 1 {
        for (i, &j) in job.tracks.iter().enumerate() {
            maps.push((format!("[t{j}]"), dir.join(format!("{base} - {}.{ext}", file_safe(&name_of(i))))));
        }
    } else {
        let ins: String = job.tracks.iter().map(|j| format!("[t{j}]")).collect();
        fc.push(format!("{ins}amix=inputs={}:normalize=0:duration=longest,alimiter=limit=0.97[mix]", job.tracks.len()));
        let names: Vec<String> = (0..job.tracks.len()).map(name_of).collect();
        maps.push(("[mix]".into(), dir.join(format!("{base} - {}.{ext}", file_safe(&names.join(" + "))))));
    }
    let mut args: Vec<String> = vec!["-y".into(), "-i".into(), p.main.clone(), "-filter_complex".into(), fc.join(";")];
    for (label, out) in &maps {
        args.extend(["-map".into(), label.clone(), "-vn".into()]);
        if ext == "mp3" {
            args.extend(["-c:a".into(), "libmp3lame".into(), "-b:a".into(), "192k".into()]);
        } else {
            args.extend(["-c:a".into(), "pcm_s16le".into()]);
        }
        args.extend(["-t".into(), format!("{total:.3}"), out.to_string_lossy().into_owned()]);
    }
    Ok((args, maps.into_iter().map(|(_, o)| o).collect(), total))
}

/// Lance l'extraction audio et rapporte la progression (0..1).
pub fn run_audio(ffmpeg_path: &Path, job: &AudioJob, log: &Path, progress: &dyn Fn(f64)) -> Result<Vec<PathBuf>, String> {
    let info = ffmpeg::probe(ffmpeg_path, Path::new(&job.project.main))?;
    let (args, outs, total) = audio_plan(job, info.audio_streams)?;
    std::fs::create_dir_all(&job.dir).map_err(|e| e.to_string())?;
    if let Err(e) = run_pass(ffmpeg_path, &args, log, total, progress) {
        for o in &outs {
            let _ = std::fs::remove_file(o);
        }
        return Err(e.replace("L'export a échoué", "L'extraction a échoué"));
    }
    progress(1.0);
    Ok(outs)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(audio: u32) -> MediaInfo {
        MediaInfo { duration: 30.0, width: 1921, height: 1080, fps: 60.0, audio_streams: audio, has_video: true, audio_titles: vec![] }
    }

    fn plan_for(p: &Project) -> Plan {
        plan(p, &|f| Ok(info(if f == "b.mp4" { 0 } else { 4 }))).unwrap()
    }

    #[test]
    fn plan_builds_cut_with_tracks_and_overlay() {
        let p = Project {
            main: "clip.mp4".into(),
            track_count: 3,
            mix_first: true,
            volumes: vec![1.0, 0.0, 9.0],
            pieces: vec![
                Piece { src: None, start: 0.0, end: 4.0, volume: 1.0 },
                Piece { src: Some("b.mp4".into()), start: 1.0, end: 2.0, volume: 0.5 },
                Piece { src: None, start: 7.0, end: 10.0, volume: 1.0 },
            ],
            overlays: vec![Overlay { png: "o.png".into(), start: 1.0, end: 3.0 }],
            sequence: Some("textes.ffconcat".into()),
            output: "out.mp4".into(),
            target_mb: None,
            mutes: vec![Mute { track: 1, start: 2.0, end: 3.5 }, Mute { track: 1, start: 8.0, end: 9.0 }],
        };
        let plan = plan(&p, &|f| Ok(info(if f == "b.mp4" { 0 } else { 4 }))).unwrap();
        assert!((plan.duration - 8.0).abs() < 1e-9);
        let fc = &plan.args[plan.args.iter().position(|a| a == "-filter_complex").unwrap() + 1];
        assert!(fc.contains("concat=n=3:v=1:a=1"));
        assert!(fc.contains("[0:a:1]") && fc.contains("[0:a:3]"), "pistes séparées après le mixage");
        assert!(fc.contains("volume=4.000"), "volume borné");
        assert!(fc.contains("scale=1920:1080"), "dimensions paires");
        assert!(fc.contains("anullsrc"), "vidéo insérée sans son = silence");
        assert!(fc.contains("[vc][2:v:0]overlay=0:0:enable='between(t,1.000,3.000)'"));
        assert!(fc.contains("[3:v:0]format=rgba,scale=1920:1080[seq];[vo0][seq]overlay"), "textes animés par-dessus les calques");
        assert!(plan.args.windows(6).any(|w| w == ["-f", "concat", "-safe", "0", "-i", "textes.ffconcat"]));
        assert_eq!(plan.args[plan.args.iter().position(|a| a == "-map").unwrap() + 1], "[vt]");
        assert!(!plan.two_pass);
        assert!(fc.contains("[0:a:2]volume=0:enable='between(t,2.000,3.500)+between(t,8.000,9.000)',atrim=start=0.000"), "passages muets de la piste 1, avant la coupe");
        assert!(fc.contains("[0:a:1]atrim"), "piste sans passage muet inchangée");
        let small = plan_for(&Project { target_mb: Some(10), ..p.clone() });
        assert!(small.two_pass && small.video.contains(&"9272k".to_string()), "{:?}", small.video);
        let discord = plan_for(&Project { target_mb: Some(20), ..p.clone() });
        assert!(discord.two_pass && discord.video.contains(&"18672k".to_string()), "{:?}", discord.video);
    }

    #[test]
    fn audio_extraction_plan() {
        let project = Project {
            main: "clip.mp4".into(),
            track_count: 4,
            mix_first: true,
            volumes: vec![1.0, 0.5, 1.0, 2.0],
            pieces: vec![
                Piece { src: None, start: 1.0, end: 3.0, volume: 1.0 },
                Piece { src: Some("b.mp4".into()), start: 0.0, end: 1.0, volume: 1.0 },
                Piece { src: None, start: 5.0, end: 6.5, volume: 1.0 },
            ],
            overlays: vec![],
            sequence: None,
            output: String::new(),
            target_mb: None,
            mutes: vec![Mute { track: 3, start: 5.5, end: 6.0 }],
        };
        let job = AudioJob {
            project: project.clone(),
            tracks: vec![2, 3],
            names: vec!["Micro".into(), "Soundboard".into()],
            separate: false,
            format: "mp3".into(),
            dir: "/tmp/x".into(),
            base: "Clip: test".into(),
        };
        let (args, outs, total) = audio_plan(&job, 5).unwrap();
        assert!((total - 4.5).abs() < 1e-9);
        let fc = &args[4];
        assert!(fc.contains("[0:a:3]atrim=start=1.000:end=3.000") && fc.contains("[0:a:4]"), "piste 0 = mixage, décalage de 1");
        assert!(fc.contains("volume=2.000"));
        assert!(fc.contains("[0:a:4]volume=0:enable='between(t,5.500,6.000)',atrim"), "passage muet dans l'extraction");
        assert!(fc.contains("concat=n=3:v=0:a=1[t2]") && fc.contains("amix=inputs=2"));
        assert!(!fc.contains("[0:a:1]"), "pistes non cochées absentes");
        assert_eq!(outs.len(), 1);
        assert!(outs[0].to_string_lossy().ends_with("Clip_ test - Micro + Soundboard.mp3"));
        assert!(args.contains(&"libmp3lame".to_string()));
        let sep = AudioJob { separate: true, format: "wav".into(), ..job.clone() };
        let (args, outs, _) = audio_plan(&sep, 5).unwrap();
        assert_eq!(outs.len(), 2);
        assert!(args.contains(&"pcm_s16le".to_string()) && !args[4].contains("amix"));
        assert!(audio_plan(&AudioJob { tracks: vec![4], ..job.clone() }, 5).is_err());
        assert!(audio_plan(&AudioJob { tracks: vec![], ..job.clone() }, 5).is_err());
        assert!(audio_plan(&job, 0).is_err());
    }

    #[test]
    fn empty_project_is_rejected() {
        let p = Project { main: "a".into(), track_count: 0, mix_first: false, volumes: vec![], pieces: vec![], overlays: vec![], sequence: None, output: "o".into(), target_mb: None, mutes: vec![] };
        assert!(plan(&p, &|_| Ok(info(1))).is_err());
    }
}
