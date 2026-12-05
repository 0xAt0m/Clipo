//! Transfert vers un autre PC : export et import des réglages, profils et clips.
//!
//! Une archive `.zip` (sans compression : les vidéos sont déjà compressées) contient :
//! - `clipo-transfert.json` : le manifeste (contenu, tailles, chemins d'origine) ;
//! - `reglages/config.json` : toute la configuration (raccourcis, voix mémorisées,
//!   styles de texte, sous-titres…) et `reglages/son.*`, le son de confirmation choisi ;
//! - `clips/<n>/<nom>.mp4` et `clips/<n>/clipo/…` : chaque clip et son dossier annexe
//!   (projet de montage, pistes séparées, vignette) ;
//! - `fichiers/<n>/<nom>` : images et vidéos insérées dans les montages, qui vivaient
//!   ailleurs sur l'ancien PC.
//!
//! À l'import, les chemins de l'ancien PC écrits dans les projets de montage sont
//! remplacés par ceux du nouveau.

use crate::clip::sidecar_dir;
use crate::config::{data_dir, Config};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const MANIFEST: &str = "clipo-transfert.json";
const FORMAT: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct ClipEntry {
    /// Nom du fichier vidéo (ex. « Clip_2026-12-01_20-15-00.mp4 »).
    pub name: String,
    /// Chemin sur le PC d'origine.
    pub original: String,
    pub size: u64,
    pub modified_ms: u64,
    /// Le clip a un projet de montage.
    pub edited: bool,
    /// Venu d'un dossier supplémentaire (SteelSeries GG, OBS…).
    pub extra: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct FileEntry {
    pub name: String,
    pub original: String,
    pub size: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Manifest {
    pub format: u32,
    pub app_version: String,
    /// Date de l'export (heure locale, lisible).
    pub created: String,
    pub settings: bool,
    /// Nom du son de confirmation inclus (reglages/son.wav), le cas échéant.
    pub sound: Option<String>,
    pub voice_profiles: usize,
    pub text_presets: usize,
    pub clips: Vec<ClipEntry>,
    pub files: Vec<FileEntry>,
    pub total_bytes: u64,
}

/// Ce qu'un export contiendrait, pour l'afficher avant de choisir.
#[derive(Serialize, Clone, Debug, Default)]
pub struct ExportPlan {
    pub clips: usize,
    pub clips_bytes: u64,
    pub edited: usize,
    pub extra_clips: usize,
    pub extra_bytes: u64,
    pub voice_profiles: usize,
    pub text_presets: usize,
}

#[derive(Deserialize, Clone, Debug)]
pub struct ExportOptions {
    pub settings: bool,
    pub clips: bool,
    /// Clips des dossiers supplémentaires aussi.
    pub extra_clips: bool,
}

#[derive(Deserialize, Clone, Debug)]
pub struct ImportOptions {
    pub settings: bool,
    pub clips: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct ImportReport {
    pub settings: bool,
    pub clips_added: usize,
    /// Clips déjà présents (même nom, même taille) : laissés tels quels.
    pub clips_skipped: usize,
    pub files: usize,
}

/// Clip à exporter : chemin, et s'il vient d'un dossier supplémentaire.
fn collect_clips(cfg: &Config, extra: bool) -> Vec<(PathBuf, bool)> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |p: PathBuf, is_extra: bool, out: &mut Vec<(PathBuf, bool)>| {
        if seen.insert(p.to_string_lossy().to_lowercase()) {
            out.push((p, is_extra));
        }
    };
    let mut main = Vec::new();
    crate::clip::scan_videos(Path::new(&cfg.clips_dir), 0, &mut main);
    for p in main {
        push(p, false, &mut out);
    }
    if extra {
        for d in &cfg.extra_dirs {
            let mut v = Vec::new();
            crate::clip::scan_videos(Path::new(d), 3, &mut v);
            for p in v {
                push(p, true, &mut out);
            }
        }
    }
    out
}

fn has_project(clip: &Path) -> bool {
    sidecar_dir(clip).join("project.json").is_file()
}

pub fn plan(cfg: &Config) -> ExportPlan {
    let mut p = ExportPlan {
        voice_profiles: cfg.voice_profiles.len(),
        text_presets: cfg.text_presets.len(),
        ..Default::default()
    };
    for (clip, extra) in collect_clips(cfg, true) {
        let size = std::fs::metadata(&clip).map(|m| m.len()).unwrap_or(0) + dir_size(&sidecar_dir(&clip));
        if extra {
            p.extra_clips += 1;
            p.extra_bytes += size;
        } else {
            p.clips += 1;
            p.clips_bytes += size;
        }
        if has_project(&clip) {
            p.edited += 1;
        }
    }
    p
}

fn dir_size(dir: &Path) -> u64 {
    walk(dir).iter().filter_map(|(p, _)| std::fs::metadata(p).ok()).map(|m| m.len()).sum()
}

/// Fichiers d'un dossier, récursivement, avec leur chemin relatif (séparateur « / »).
fn walk(dir: &Path) -> Vec<(PathBuf, String)> {
    fn go(base: &Path, dir: &Path, out: &mut Vec<(PathBuf, String)>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                go(base, &p, out);
            } else if ft.is_file() {
                if let Ok(rel) = p.strip_prefix(base) {
                    let rel: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
                    out.push((p, rel.join("/")));
                }
            }
        }
    }
    let mut out = Vec::new();
    go(dir, dir, &mut out);
    out
}

fn millis(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Chaînes d'un projet de montage qui désignent un fichier existant hors du clip
/// (vidéo insérée, image d'un calque).
fn external_paths(project: &serde_json::Value, out: &mut Vec<String>) {
    match project {
        serde_json::Value::String(s) => {
            let p = Path::new(s);
            if s.len() < 1024 && p.is_absolute() && p.is_file() {
                out.push(s.clone());
            }
        }
        serde_json::Value::Array(a) => a.iter().for_each(|v| external_paths(v, out)),
        serde_json::Value::Object(o) => o.values().for_each(|v| external_paths(v, out)),
        _ => {}
    }
}

/// Remplace les chemins de l'ancien PC ; renvoie vrai si quelque chose a changé.
fn rewrite_paths(v: &mut serde_json::Value, map: &HashMap<String, String>) -> bool {
    match v {
        serde_json::Value::String(s) => match map.get(s.as_str()) {
            Some(n) => {
                *s = n.clone();
                true
            }
            None => false,
        },
        serde_json::Value::Array(a) => a.iter_mut().fold(false, |acc, x| rewrite_paths(x, map) | acc),
        serde_json::Value::Object(o) => o.values_mut().fold(false, |acc, x| rewrite_paths(x, map) | acc),
        _ => false,
    }
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "fichier".into())
}

/// Copie avec progression (octets copiés depuis le début du transfert).
fn copy_progress(r: &mut impl Read, w: &mut impl Write, done: &mut u64, total: u64, progress: &dyn Fn(f64)) -> std::io::Result<()> {
    let mut buf = vec![0u8; 1 << 20];
    let mut last = 0u64;
    loop {
        let n = r.read(&mut buf)?;
        if n == 0 {
            return Ok(());
        }
        w.write_all(&buf[..n])?;
        *done += n as u64;
        if *done - last >= 8 << 20 {
            last = *done;
            progress(if total > 0 { (*done as f64 / total as f64).min(1.0) } else { 0.0 });
        }
    }
}

struct Pending {
    src: PathBuf,
    name: String,
    size: u64,
}

/// Chemin libre pour une archive datée dans `dir` (« Clipo-export-2026-12-01.zip »).
pub fn export_path(dir: &Path) -> PathBuf {
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut out = dir.join(format!("Clipo-export-{day}.zip"));
    let mut k = 2;
    while out.exists() {
        out = dir.join(format!("Clipo-export-{day} ({k}).zip"));
        k += 1;
    }
    out
}

/// Crée l'archive `dest`. `progress` reçoit l'avancement entre 0 et 1.
pub fn export(cfg: &Config, opts: &ExportOptions, app_version: &str, dest: &Path, progress: &dyn Fn(f64)) -> Result<Manifest, String> {
    if !opts.settings && !opts.clips {
        return Err("Rien à exporter : cochez les réglages ou les clips.".into());
    }
    let mut m = Manifest {
        format: FORMAT,
        app_version: app_version.into(),
        created: chrono::Local::now().format("%d/%m/%Y %H:%M").to_string(),
        settings: opts.settings,
        ..Default::default()
    };
    let mut files: Vec<Pending> = Vec::new();

    if opts.settings {
        m.voice_profiles = cfg.voice_profiles.len();
        m.text_presets = cfg.text_presets.len();
        let s = Path::new(&cfg.sound_file);
        if !cfg.sound_file.is_empty() && s.is_file() {
            let ext = s.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_else(|| "wav".into());
            let name = format!("reglages/son.{ext}");
            files.push(Pending { src: s.to_path_buf(), size: std::fs::metadata(s).map(|x| x.len()).unwrap_or(0), name: name.clone() });
            m.sound = Some(name);
        }
    }

    if opts.clips {
        let clips_root = Path::new(&cfg.clips_dir);
        let mut externals: Vec<String> = Vec::new();
        let clips = collect_clips(cfg, opts.extra_clips);
        let originals: HashSet<String> = clips.iter().map(|(p, _)| p.to_string_lossy().into_owned()).collect();
        for (i, (clip, extra)) in clips.iter().enumerate() {
            let Ok(md) = std::fs::metadata(clip) else { continue };
            let name = file_name(clip);
            files.push(Pending { src: clip.clone(), name: format!("clips/{i}/{name}"), size: md.len() });
            let side = sidecar_dir(clip);
            for (p, rel) in walk(&side) {
                let size = std::fs::metadata(&p).map(|x| x.len()).unwrap_or(0);
                files.push(Pending { src: p, name: format!("clips/{i}/clipo/{rel}"), size });
            }
            let edited = side.join("project.json").is_file();
            if edited {
                if let Some(v) = std::fs::read_to_string(side.join("project.json")).ok().and_then(|s| serde_json::from_str(&s).ok()) {
                    let mut found = Vec::new();
                    external_paths(&v, &mut found);
                    // Une vidéo insérée qui est elle-même un clip exporté n'est pas copiée deux fois,
                    // ni un fichier rangé dans le dossier des clips (son dossier annexe).
                    for f in found {
                        if !originals.contains(&f) && !Path::new(&f).starts_with(clips_root) && !externals.contains(&f) {
                            externals.push(f);
                        }
                    }
                }
            }
            m.clips.push(ClipEntry {
                name,
                original: clip.to_string_lossy().into_owned(),
                size: md.len(),
                modified_ms: md.modified().map(millis).unwrap_or(0),
                edited,
                extra: *extra,
            });
        }
        for (i, f) in externals.iter().enumerate() {
            let p = Path::new(f);
            let size = std::fs::metadata(p).map(|x| x.len()).unwrap_or(0);
            let name = file_name(p);
            files.push(Pending { src: p.to_path_buf(), name: format!("fichiers/{i}/{name}"), size });
            m.files.push(FileEntry { name, original: f.clone(), size });
        }
    }
    m.total_bytes = files.iter().map(|f| f.size).sum();

    if let Some(d) = dest.parent() {
        std::fs::create_dir_all(d).map_err(|e| format!("Dossier inaccessible : {e}"))?;
    }
    // Écrit à côté puis renommé : une archive interrompue ne passe jamais pour complète.
    let part = dest.with_extension("zip.part");
    let result = (|| -> Result<(), String> {
        let out = File::create(&part).map_err(|e| format!("Création de l'archive impossible : {e}"))?;
        let mut zip = ZipWriter::new(BufWriter::with_capacity(1 << 20, out));
        let small = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let err = |e: zip::result::ZipError| format!("Écriture de l'archive impossible : {e}");
        let io = |e: std::io::Error| format!("Écriture de l'archive impossible : {e}");

        zip.start_file(MANIFEST, small).map_err(err)?;
        zip.write_all(serde_json::to_string_pretty(&m).map_err(|e| e.to_string())?.as_bytes()).map_err(io)?;
        if opts.settings {
            zip.start_file("reglages/config.json", small).map_err(err)?;
            zip.write_all(serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?.as_bytes()).map_err(io)?;
        }
        let mut done = 0u64;
        for f in &files {
            let mut src = match File::open(&f.src) {
                Ok(s) => BufReader::with_capacity(1 << 20, s),
                // Un fichier du dossier annexe disparu entre-temps (vignette régénérée…) n'empêche rien.
                Err(_) if f.name.contains("/clipo/") => continue,
                Err(e) => return Err(format!("Lecture impossible de {} : {e}", f.src.display())),
            };
            let opts = small.large_file(f.size >= 0xFFFF_0000);
            zip.start_file(f.name.as_str(), opts).map_err(err)?;
            copy_progress(&mut src, &mut zip, &mut done, m.total_bytes, progress).map_err(io)?;
        }
        let mut inner = zip.finish().map_err(err)?;
        inner.flush().map_err(io)?;
        Ok(())
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    let _ = std::fs::remove_file(dest);
    std::fs::rename(&part, dest).map_err(|e| format!("Enregistrement de l'archive impossible : {e}"))?;
    progress(1.0);
    Ok(m)
}

fn open(path: &Path) -> Result<ZipArchive<BufReader<File>>, String> {
    let f = File::open(path).map_err(|e| format!("Fichier illisible : {e}"))?;
    ZipArchive::new(BufReader::with_capacity(1 << 20, f)).map_err(|_| "Ce fichier n'est pas une archive Clipo.".to_string())
}

fn read_text(zip: &mut ZipArchive<BufReader<File>>, name: &str) -> Option<String> {
    let mut f = zip.by_name(name).ok()?;
    let mut s = String::new();
    f.read_to_string(&mut s).ok()?;
    Some(s)
}

/// Contenu d'une archive, pour le montrer avant l'import.
pub fn inspect(path: &Path) -> Result<Manifest, String> {
    let mut zip = open(path)?;
    let text = read_text(&mut zip, MANIFEST).ok_or("Ce fichier n'est pas une archive Clipo.")?;
    let m: Manifest = serde_json::from_str(&text).map_err(|_| "Archive Clipo illisible.".to_string())?;
    if m.format > FORMAT {
        return Err("Cette archive vient d'une version plus récente de Clipo : mettez Clipo à jour.".into());
    }
    Ok(m)
}

/// Réglages de l'archive, adaptés à ce PC : le dossier des clips, l'écran et un micro
/// absent d'ici restent ceux d'ici ; les voix et styles d'ici absents de l'archive sont gardés.
pub fn merge_config(current: &Config, mut imported: Config, mics: &[String], sound: Option<String>) -> Config {
    imported.clips_dir = current.clips_dir.clone();
    imported.monitor = current.monitor;
    imported.capture_method = current.capture_method.clone();
    let mic_ok = ["default", "none"].contains(&imported.mic.as_str()) || mics.iter().any(|m| m == &imported.mic);
    if !mic_ok {
        imported.mic = current.mic.clone();
    }
    let mut dirs: Vec<String> = imported.extra_dirs.iter().filter(|d| Path::new(d).is_dir()).cloned().collect();
    for d in &current.extra_dirs {
        if !dirs.contains(d) {
            dirs.push(d.clone());
        }
    }
    imported.extra_dirs = dirs;
    imported.sound_file = match sound {
        Some(s) => s,
        None if Path::new(&imported.sound_file).is_file() => imported.sound_file,
        None => String::new(),
    };
    let id = |v: &serde_json::Value| v.get("id").and_then(|x| x.as_str()).map(str::to_string);
    let ids: HashSet<String> = imported.voice_profiles.iter().filter_map(id).collect();
    for p in &current.voice_profiles {
        if id(p).is_some_and(|i| !ids.contains(&i)) {
            imported.voice_profiles.push(p.clone());
        }
    }
    let name = |v: &serde_json::Value| v.get("name").and_then(|x| x.as_str()).map(str::to_string);
    let names: HashSet<String> = imported.text_presets.iter().filter_map(name).collect();
    for p in &current.text_presets {
        if name(p).is_none_or(|n| !names.contains(&n)) {
            imported.text_presets.push(p.clone());
        }
    }
    imported.sanitized()
}

/// Chemin relatif sûr (pas de « .. », pas de racine) sous `base`.
fn safe_join(base: &Path, rel: &str) -> Option<PathBuf> {
    let rel = Path::new(rel);
    if rel.components().all(|c| matches!(c, Component::Normal(_))) && rel.components().next().is_some() {
        Some(base.join(rel))
    } else {
        None
    }
}

/// Nom de fichier sans séparateur ni caractère interdit sous Windows.
fn clean_name(name: &str) -> String {
    let s: String = name
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') && !c.is_control())
        .collect();
    let s = s.trim_matches(|c| c == '.' || c == ' ').to_string();
    if s.is_empty() { "clip.mp4".into() } else { s }
}

/// Où ranger `name` dans `dir` : `Err(chemin)` si le même fichier (nom, éventuellement
/// suffixé « (2) »… par un import précédent, et même taille) y est déjà, sinon `Ok` avec
/// le premier nom libre.
fn place(dir: &Path, name: &str, size: u64) -> Result<PathBuf, PathBuf> {
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut out = dir.join(name);
    let mut k = 2;
    loop {
        match std::fs::metadata(&out) {
            Ok(md) if md.is_file() && md.len() == size => return Err(out),
            Err(_) if !sidecar_dir(&out).exists() => return Ok(out),
            _ => {}
        }
        out = dir.join(format!("{stem} ({k}){ext}"));
        k += 1;
    }
}

/// Écrit l'entrée dans `dst` (via un fichier temporaire).
fn extract(zip: &mut ZipArchive<BufReader<File>>, name: &str, dst: &Path, done: &mut u64, total: u64, progress: &dyn Fn(f64)) -> Result<(), String> {
    let mut entry = zip.by_name(name).map_err(|e| format!("Archive incomplète ({name}) : {e}"))?;
    if let Some(d) = dst.parent() {
        std::fs::create_dir_all(d).map_err(|e| format!("Dossier inaccessible : {e}"))?;
    }
    let part = PathBuf::from(format!("{}.part", dst.display()));
    let r = (|| -> std::io::Result<()> {
        let mut out = BufWriter::with_capacity(1 << 20, File::create(&part)?);
        copy_progress(&mut entry, &mut out, done, total, progress)?;
        out.flush()
    })();
    if let Err(e) = r {
        let _ = std::fs::remove_file(&part);
        return Err(format!("Copie impossible vers {} : {e}", dst.display()));
    }
    std::fs::rename(&part, dst).map_err(|e| format!("Copie impossible vers {} : {e}", dst.display()))
}

/// Importe l'archive. Renvoie les réglages à appliquer (si demandés) et le bilan.
/// Les clips vont dans le dossier des clips de ce PC ; un clip déjà présent n'est pas remplacé.
pub fn import(
    path: &Path,
    current: &Config,
    mics: &[String],
    opts: &ImportOptions,
    progress: &dyn Fn(f64),
) -> Result<(Option<Config>, ImportReport), String> {
    let m = inspect(path)?;
    let mut zip = open(path)?;
    let mut report = ImportReport::default();
    let mut done = 0u64;
    let total = if opts.clips { m.total_bytes } else { 0 };
    let clips_dir = PathBuf::from(&current.clips_dir);
    // Ancien chemin → nouveau, pour les projets de montage.
    let mut map: HashMap<String, String> = HashMap::new();
    let mut projects: Vec<PathBuf> = Vec::new();

    if opts.clips && !m.clips.is_empty() {
        std::fs::create_dir_all(&clips_dir).map_err(|e| format!("Dossier des clips inaccessible : {e}"))?;
        let names: Vec<String> = zip.file_names().filter_map(|n| n.ok().map(|s| s.into_owned())).collect();
        for (i, c) in m.clips.iter().enumerate() {
            let target = match place(&clips_dir, &clean_name(&c.name), c.size) {
                Ok(t) => t,
                Err(existing) => {
                    report.clips_skipped += 1;
                    map.insert(c.original.clone(), existing.to_string_lossy().into_owned());
                    continue;
                }
            };
            extract(&mut zip, &format!("clips/{i}/{}", c.name), &target, &mut done, total, progress)?;
            let side = sidecar_dir(&target);
            let prefix = format!("clips/{i}/clipo/");
            for n in names.iter().filter(|n| n.starts_with(&prefix)) {
                let Some(dst) = safe_join(&side, &n[prefix.len()..]) else { continue };
                extract(&mut zip, n, &dst, &mut done, total, progress)?;
            }
            if c.modified_ms > 0 {
                if let Ok(f) = File::options().write(true).open(&target) {
                    let _ = f.set_modified(UNIX_EPOCH + Duration::from_millis(c.modified_ms));
                }
            }
            if side.join("project.json").is_file() {
                projects.push(side.join("project.json"));
            }
            map.insert(c.original.clone(), target.to_string_lossy().into_owned());
            report.clips_added += 1;
        }
        // Fichiers insérés dans les montages : rangés avec les clips, dans un dossier caché.
        let files_dir = clips_dir.join(".clipo").join("fichiers-importes");
        for (i, f) in m.files.iter().enumerate() {
            let target = match place(&files_dir, &clean_name(&f.name), f.size) {
                Ok(t) => {
                    extract(&mut zip, &format!("fichiers/{i}/{}", f.name), &t, &mut done, total, progress)?;
                    t
                }
                Err(existing) => existing,
            };
            map.insert(f.original.clone(), target.to_string_lossy().into_owned());
            report.files += 1;
        }
        for p in &projects {
            let Some(mut v) = std::fs::read_to_string(p).ok().and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()) else {
                continue;
            };
            if rewrite_paths(&mut v, &map) {
                let _ = std::fs::write(p, v.to_string());
            }
        }
    }

    let mut cfg = None;
    if opts.settings && m.settings {
        let text = read_text(&mut zip, "reglages/config.json").ok_or("Réglages absents de l'archive.")?;
        let imported: Config = serde_json::from_str(&text).map_err(|_| "Réglages de l'archive illisibles.".to_string())?;
        let sound = match &m.sound {
            Some(name) => {
                let ext = Path::new(name).extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_else(|| "wav".into());
                let dst = data_dir().join("sons").join(format!("importe.{ext}"));
                let mut d = 0u64;
                extract(&mut zip, name, &dst, &mut d, 0, &|_| {})?;
                Some(dst.to_string_lossy().into_owned())
            }
            None => None,
        };
        cfg = Some(merge_config(current, imported, mics, sound));
        report.settings = true;
    }
    progress(1.0);
    Ok((cfg, report))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("clipo-transfer-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn scan_count(dir: &Path) -> usize {
        let mut v = Vec::new();
        crate::clip::scan_videos(dir, 0, &mut v);
        v.len()
    }

    #[test]
    fn round_trip() {
        let old = tmp("old");
        let new = tmp("new");
        let old_clips = old.join("clips");
        std::fs::create_dir_all(&old_clips).unwrap();
        let image = old.join("logo.png");
        std::fs::write(&image, b"png").unwrap();
        let a = old_clips.join("Clip_A.mp4");
        let b = old_clips.join("Clip_B.mp4");
        std::fs::write(&a, vec![1u8; 3 << 20]).unwrap();
        std::fs::write(&b, b"bbbb").unwrap();
        let side = sidecar_dir(&a);
        std::fs::create_dir_all(&side).unwrap();
        std::fs::write(side.join("meta.json"), r#"{"tracks":["Jeu"],"mix_first":false,"duration":3.0}"#).unwrap();
        std::fs::write(side.join("track0.m4a"), b"aac").unwrap();
        let project = serde_json::json!({
            "pieces": [{ "src": null }, { "src": b.to_string_lossy() }],
            "overlays": [{ "type": "image", "src": image.to_string_lossy() }]
        });
        std::fs::write(side.join("project.json"), project.to_string()).unwrap();

        let old_cfg = Config {
            clips_dir: old_clips.to_string_lossy().into_owned(),
            hotkey: "Alt+F8".into(),
            monitor: 2,
            mic: "Micro du portable".into(),
            voice_profiles: vec![serde_json::json!({ "id": "moi", "name": "Arthur" })],
            text_presets: vec![serde_json::json!({ "name": "Titre", "style": {} })],
            ..Config::default()
        };
        let plan = plan(&old_cfg);
        assert_eq!((plan.clips, plan.edited), (2, 1));

        let archive = old.join("export.zip");
        let opts = ExportOptions { settings: true, clips: true, extra_clips: false };
        let m = export(&old_cfg, &opts, "1.5.0", &archive, &|_| {}).unwrap();
        assert_eq!(m.clips.len(), 2);
        assert_eq!(m.files.len(), 1, "l'image du calque est incluse, pas le clip inséré");
        assert!(!old.join("export.zip.part").exists());

        let new_clips = new.join("Videos").join("Clipo");
        // Un clip différent portant le même nom existe déjà sur le nouveau PC.
        std::fs::create_dir_all(&new_clips).unwrap();
        std::fs::write(new_clips.join("Clip_B.mp4"), b"autre").unwrap();
        let cur = Config {
            clips_dir: new_clips.to_string_lossy().into_owned(),
            monitor: 0,
            voice_profiles: vec![serde_json::json!({ "id": "ami", "name": "Léo" })],
            ..Config::default()
        };
        let (cfg, rep) = import(&archive, &cur, &[], &ImportOptions { settings: true, clips: true }, &|_| {}).unwrap();
        assert_eq!((rep.clips_added, rep.clips_skipped, rep.files), (2, 0, 1));
        let cfg = cfg.unwrap();
        assert_eq!(cfg.hotkey, "Alt+F8");
        assert_eq!(cfg.clips_dir, cur.clips_dir);
        assert_eq!(cfg.monitor, 0);
        assert_eq!(cfg.mic, "default", "micro absent de ce PC : on garde celui d'ici");
        assert_eq!(cfg.voice_profiles.len(), 2);
        assert_eq!(cfg.text_presets.len(), 1);

        let new_a = new_clips.join("Clip_A.mp4");
        assert_eq!(std::fs::metadata(&new_a).unwrap().len(), 3 << 20);
        let mtime = |p: &Path| millis(std::fs::metadata(p).unwrap().modified().unwrap());
        assert_eq!(mtime(&new_a), mtime(&a), "date d'origine gardée (ordre de la bibliothèque)");
        let new_b = new_clips.join("Clip_B (2).mp4");
        assert_eq!(std::fs::read(&new_b).unwrap(), b"bbbb");
        assert!(sidecar_dir(&new_a).join("track0.m4a").is_file());
        let p: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(sidecar_dir(&new_a).join("project.json")).unwrap()).unwrap();
        assert_eq!(p["pieces"][1]["src"], new_b.to_string_lossy().as_ref());
        let img = p["overlays"][0]["src"].as_str().unwrap();
        assert!(img.starts_with(new_clips.join(".clipo").join("fichiers-importes").to_string_lossy().as_ref()));
        assert_eq!(std::fs::read(img).unwrap(), b"png");

        // Deuxième import : rien n'est dupliqué.
        let (_, rep) = import(&archive, &cur, &[], &ImportOptions { settings: false, clips: true }, &|_| {}).unwrap();
        assert_eq!((rep.clips_added, rep.clips_skipped), (0, 2));
        assert_eq!(std::fs::read_dir(new_clips.join(".clipo").join("fichiers-importes")).unwrap().count(), 1);
        assert_eq!(scan_count(&new_clips), 3);

        let _ = std::fs::remove_dir_all(&old);
        let _ = std::fs::remove_dir_all(&new);
    }

    #[test]
    fn refuses_other_zip_and_escapes() {
        let d = tmp("bad");
        let z = d.join("x.zip");
        let mut w = ZipWriter::new(File::create(&z).unwrap());
        w.start_file("autre.txt", SimpleFileOptions::default().compression_method(CompressionMethod::Stored)).unwrap();
        w.write_all(b"x").unwrap();
        w.finish().unwrap();
        assert!(inspect(&z).is_err());
        assert!(safe_join(&d, "../evil").is_none());
        assert!(safe_join(&d, "a/b.json").is_some());
        let _ = std::fs::remove_dir_all(&d);
    }
}
