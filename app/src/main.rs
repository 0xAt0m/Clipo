// Clipo — client en tâche de fond (zone de notification) + fenêtre à la demande.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod screenpick;

use base64::Engine as _;
use clipo_core::clip::{self, ClipInfo};
use clipo_core::config::Config;
use clipo_core::export::{self, Project};
use clipo_core::ffmpeg::{self, MediaInfo};
use clipo_core::montage;
use clipo_core::subtitles;
use clipo_core::tracking;
use clipo_core::transfer;
use clipo_core::{Engine, Status};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::path::BaseDirectory;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt as _;
use tauri_plugin_updater::UpdaterExt as _;

struct AppState {
    engine: Mutex<Engine>,
    saving: AtomicBool,
    overlay_seq: AtomicU32,
    /// Raccourci d'activation du buffer, lisible sans verrouiller le moteur.
    toggle_key: Mutex<String>,
    /// Mise à jour trouvée au démarrage, en attente de l'accord de l'utilisateur.
    update: Mutex<Option<tauri_plugin_updater::Update>>,
    /// Une transcription à la fois (elle occupe déjà plusieurs cœurs).
    transcribing: AtomicBool,
    /// Suivi d'objet en cours (Montage) et demande d'annulation.
    tracking: AtomicBool,
    track_cancel: AtomicBool,
}

// ───────────────────────────── Mises à jour ─────────────────────────────
// Une seule vérification, au démarrage. Rien n'est installé sans l'accord de
// l'utilisateur. Les mises à jour sont signées : une installation de Clipo
// n'accepte que celles signées avec la clé du projet (clé publique dans tauri.conf.json).

#[derive(serde::Serialize, Clone)]
struct UpdateInfo {
    version: String,
    current: String,
    notes: String,
}

fn update_info(u: &tauri_plugin_updater::Update) -> UpdateInfo {
    UpdateInfo { version: u.version.clone(), current: u.current_version.clone(), notes: u.body.clone().unwrap_or_default() }
}

/// Interroge GitHub. Une version trouvée est mémorisée (et annoncée dans le menu de
/// l'icône et la fenêtre) ; `notify` : notification Windows en plus (démarrage).
async fn find_update(app: &AppHandle, notify: bool) -> Result<Option<UpdateInfo>, String> {
    // Avant de quitter pour lancer l'installateur : arrêt propre de la capture
    // (ffmpeg doit être fermé pour que l'installateur puisse le remplacer).
    let h = app.clone();
    let updater = app
        .updater_builder()
        .on_before_exit(move || {
            // lock() et non try_lock() : si le verrou était pris à cet instant,
            // la capture restait ouverte et bloquait l'installateur.
            if let Ok(mut e) = h.state::<AppState>().engine.lock() {
                e.stop_buffer();
            }
        })
        .build()
        .map_err(|e| e.to_string())?;
    let found = updater.check().await.map_err(|e| e.to_string())?;
    Ok(found.map(|u| {
        let info = update_info(&u);
        *app.state::<AppState>().update.lock().unwrap() = Some(u);
        announce_update(app, &info, notify);
        info
    }))
}

fn check_update(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = find_update(&app, true).await {
            eprintln!("[clipo] vérification des mises à jour : {e}");
        }
    });
}

#[derive(serde::Serialize)]
struct UpdateCheck {
    /// Version installée.
    current: String,
    /// Version disponible, le cas échéant.
    update: Option<UpdateInfo>,
}

/// Réglages → « Rechercher les mises à jour ».
#[tauri::command]
async fn check_update_now(app: AppHandle) -> Result<UpdateCheck, String> {
    let current = app.package_info().version.to_string();
    let update = find_update(&app, false)
        .await
        .map_err(|e| format!("Recherche impossible (connexion à GitHub ?) : {e}"))?;
    Ok(UpdateCheck { current, update })
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Avertissement (une fois par lancement) : la carte graphique n'encode pas, par exemple
/// parce que son pilote est trop ancien pour le ffmpeg livré. Rien n'est changé à la
/// capture : c'est à l'utilisateur de mettre le pilote à jour.
fn warn_encoder(app: &AppHandle, hint: &str) {
    static SHOWN: AtomicBool = AtomicBool::new(false);
    if SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    let mut body = hint.to_string();
    if let Some(first) = body.get_mut(0..1) {
        first.make_ascii_uppercase();
    }
    let _ = app
        .notification()
        .builder()
        .title("Clipo encode avec le processeur")
        .body(format!("{body}. Les clips peuvent être saccadés ou figés."))
        .show();
    let _ = app.emit("encoder-warning", hint.to_string());
}

/// Annonce : entrée dans le menu de l'icône, bandeau dans la fenêtre, et notification
/// Windows si `notify`.
fn announce_update(app: &AppHandle, info: &UpdateInfo, notify: bool) {
    if notify {
        let _ = app
            .notification()
            .builder()
            .title(format!("Clipo {} est disponible", info.version))
            .body("Ouvrez Clipo (ou le menu de son icône) pour l'installer.")
            .show();
    }
    if let Some(tray) = app.tray_by_id("clipo") {
        let _ = tray.set_tooltip(Some(format!("Clipo · mise à jour {} disponible", info.version)));
        if let Ok(menu) = tray_menu(app, Some(&info.version)) {
            let _ = tray.set_menu(Some(menu));
        }
    }
    let _ = app.emit("update-available", info.clone());
}

#[tauri::command]
fn get_update(state: State<AppState>) -> Option<UpdateInfo> {
    state.update.lock().unwrap().as_ref().map(update_info)
}

/// Télécharge, vérifie la signature et lance l'installateur (Clipo se ferme puis redémarre).
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let update = app.state::<AppState>().update.lock().unwrap().clone().ok_or("Aucune mise à jour en attente.")?;
    let h = app.clone();
    let mut done = 0usize;
    update
        .download_and_install(
            move |chunk, total| {
                done += chunk;
                if let Some(t) = total.filter(|t| *t > 0) {
                    let _ = h.emit("update-progress", done as f64 / t as f64);
                }
            },
            || {},
        )
        .await
        .map_err(|e| format!("Mise à jour impossible : {e}"))?;
    // Sous Windows, l'installateur a déjà pris le relais ; ailleurs, on redémarre.
    app.restart();
}

fn show_main(app: &AppHandle) {
    // Un seul appel à la fois : le démarrage, l'icône et une deuxième instance (rappel
    // hors du fil principal) pouvaient créer la fenêtre en même temps. Sans attendre :
    // créer une fenêtre hors du fil principal attend ce fil, qui ne doit donc jamais
    // rester bloqué ici ; l'appel déjà en cours montre la fenêtre de toute façon.
    static LOCK: Mutex<u32> = Mutex::new(0);
    let mut n = match LOCK.try_lock() {
        Ok(n) => n,
        Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => return,
    };
    if let Some(w) = main_window(app) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    // La fenêtre est détruite à la fermeture : aucun moteur web ne tourne en fond.
    // Nom nouveau à chaque création : Tauri retire une fenêtre fermée de sa liste par son
    // nom, une fois l'événement de destruction traité. Si une nouvelle fenêtre portait le
    // même nom entre-temps, c'est elle qui était retirée : toutes ses demandes échouaient
    // alors avec « failed to acquire webview reference » (formes d'onde, état du buffer…).
    *n += 1;
    // Créée cachée : elle prend sa place (écran, taille, état) avant d'apparaître.
    let built = WebviewWindowBuilder::new(app, format!("main-{}", *n), WebviewUrl::App("index.html".into()))
        .title("Clipo")
        .inner_size(1240.0, 800.0)
        .min_inner_size(960.0, 620.0)
        .visible(false)
        .build();
    if let Ok(w) = built {
        restore_window(&w);
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Fenêtre principale ouverte, quel que soit son numéro.
fn main_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with("main-"))
        .max_by_key(|(label, _)| label.trim_start_matches("main-").parse::<u32>().unwrap_or(0))
        .map(|(_, w)| w)
}

/// Joue un fichier .wav (bloquant : à appeler hors du fil principal).
#[cfg(windows)]
fn play_wav(path: &Path) {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "winmm")]
    extern "system" {
        fn PlaySoundW(sound: *const u16, module: isize, flags: u32) -> i32;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SND_FILENAME | SND_NODEFAULT (lecture synchrone)
    unsafe {
        PlaySoundW(wide.as_ptr(), 0, 0x0002_0000 | 0x0002);
    }
}

#[cfg(not(windows))]
fn play_wav(_path: &Path) {}

/// Signal de confirmation : fichier choisi par l'utilisateur, sinon son intégré.
fn beep(app: &AppHandle, ok: bool) {
    let cfg = app.state::<AppState>().engine.lock().unwrap().cfg.clone();
    if !cfg.sound_enabled {
        return;
    }
    let (built_ok, built_err) = clipo_core::sound::install(&clipo_core::config::data_dir().join("sons"));
    let custom = PathBuf::from(&cfg.sound_file);
    let file = if !ok {
        built_err
    } else if !cfg.sound_file.is_empty() && custom.exists() {
        custom
    } else {
        built_ok
    };
    play_wav(&file);
}

/// Note brève à l'activation ou à la désactivation du buffer.
fn blip(app: &AppHandle, on: bool) {
    if !app.state::<AppState>().engine.lock().unwrap().cfg.sound_enabled {
        return;
    }
    let (file_on, file_off) = clipo_core::sound::install_toggle(&clipo_core::config::data_dir().join("sons"));
    play_wav(if on { &file_on } else { &file_off });
}

/// Allume ou éteint le buffer (raccourci, menu, pastille), sans bloquer l'appelant.
fn toggle_buffer(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut cfg = app.state::<AppState>().engine.lock().unwrap().cfg.clone();
        cfg.buffer_enabled = !cfg.buffer_enabled;
        let on = cfg.buffer_enabled;
        match apply_config(&app, cfg) {
            Ok(_) => blip(&app, on),
            Err(e) => {
                beep(&app, false);
                let _ = app.emit("clip-error", e);
            }
        }
    });
}

/// Sauve le contenu du buffer dans un clip, sans bloquer l'interface.
fn save_clip(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.saving.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let job = state.engine.lock().unwrap().clip_job();
        // Bip de confirmation dès que l'appui est pris en compte (buffer actif) : la
        // sauvegarde attend ensuite la fin du segment en cours (jusqu'à 2 s) puis assemble
        // le clip avec ffmpeg, ce qui retardait le bip de plusieurs secondes. Un échec
        // ultérieur joue toujours le son d'erreur.
        // Sur son propre fil : la lecture du son est bloquante et ne doit pas décaler
        // l'instant de l'appui, qui fixe la fin du clip.
        if job.is_ok() {
            let a = app.clone();
            std::thread::spawn(move || beep(&a, true));
        }
        let result = job.and_then(|j| j.run());
        state.saving.store(false, Ordering::SeqCst);
        match result {
            Ok(info) => {
                let _ = app.emit("clip-saved", &info);
            }
            Err(e) => {
                beep(&app, false);
                let _ = app.emit("clip-error", e);
            }
        }
    });
}

/// Enregistre les raccourcis globaux : clip, et activation du buffer (facultatif).
fn register_hotkeys(app: &AppHandle, clip: &str, toggle: &str) -> Result<(), String> {
    let shortcuts = app.global_shortcut();
    let _ = shortcuts.unregister_all();
    *app.state::<AppState>().toggle_key.lock().unwrap() = String::new();
    shortcuts
        .register(clip)
        .map_err(|e| format!("Raccourci « {clip} » indisponible : {e}"))?;
    if !toggle.is_empty() {
        shortcuts
            .register(toggle)
            .map_err(|e| format!("Raccourci « {toggle} » indisponible : {e}"))?;
        *app.state::<AppState>().toggle_key.lock().unwrap() = toggle.to_string();
    }
    Ok(())
}

/// Le raccourci pressé est-il celui qui allume ou éteint le buffer ?
fn is_toggle_key(app: &AppHandle, pressed: &Shortcut) -> bool {
    let toggle = app.state::<AppState>().toggle_key.lock().unwrap().clone();
    !toggle.is_empty() && toggle.parse::<Shortcut>().map(|s| s.id() == pressed.id()).unwrap_or(false)
}

fn apply_autostart(app: &AppHandle, on: bool) {
    let manager = app.autolaunch();
    let _ = if on { manager.enable() } else { manager.disable() };
}

/// Applique une configuration : moteur, raccourci, démarrage automatique.
fn apply_config(app: &AppHandle, cfg: Config) -> Result<Config, String> {
    let state = app.state::<AppState>();
    let (cfg, old, engine_result) = {
        let mut engine = state.engine.lock().unwrap();
        let old = (engine.cfg.hotkey.clone(), engine.cfg.toggle_hotkey.clone());
        let result = engine.set_config(cfg);
        (engine.cfg.clone(), old, result)
    };
    apply_autostart(app, cfg.autostart);
    let mut hotkey_result = Ok(());
    if (cfg.hotkey.clone(), cfg.toggle_hotkey.clone()) != old {
        hotkey_result = register_hotkeys(app, &cfg.hotkey, &cfg.toggle_hotkey);
        if hotkey_result.is_err() {
            // On garde les anciens raccourcis plutôt que de laisser l'app sans raccourci.
            let _ = register_hotkeys(app, &old.0, &old.1);
            let mut engine = state.engine.lock().unwrap();
            let mut fixed = engine.cfg.clone();
            fixed.hotkey = old.0;
            fixed.toggle_hotkey = old.1;
            let _ = engine.set_config(fixed);
        }
    }
    let _ = app.emit("status-changed", ());
    engine_result?;
    hotkey_result?;
    let current = state.engine.lock().unwrap().cfg.clone();
    Ok(current)
}

// ───────────────────────────── Commandes ─────────────────────────────

#[tauri::command]
fn get_config(state: State<AppState>) -> Config {
    state.engine.lock().unwrap().cfg.clone()
}

#[tauri::command(async)]
fn set_config(app: AppHandle, cfg: Config) -> Result<Config, String> {
    apply_config(&app, cfg)
}

#[tauri::command(async)]
fn get_status(state: State<AppState>) -> Status {
    state.engine.lock().unwrap().status()
}

#[tauri::command]
fn save_clip_now(app: AppHandle) {
    save_clip(&app);
}

#[tauri::command]
fn toggle_buffer_now(app: AppHandle) {
    toggle_buffer(&app);
}

#[tauri::command(async)]
fn list_clips(state: State<AppState>) -> Vec<ClipInfo> {
    let (ffmpeg, dir, extra) = {
        let e = state.engine.lock().unwrap();
        (e.ffmpeg.clone(), PathBuf::from(&e.cfg.clips_dir), e.cfg.extra_dirs.clone())
    };
    clip::list_clips(&ffmpeg, &dir, &extra)
}

/// Prépare un clip pour l'éditeur (sépare les pistes d'un fichier venu d'un autre logiciel).
#[tauri::command(async)]
fn prepare_clip(state: State<AppState>, path: String) -> Result<ClipInfo, String> {
    let ffmpeg = state.engine.lock().unwrap().ffmpeg.clone();
    clip::prepare_clip(&ffmpeg, Path::new(&path))
}

/// Forme d'onde d'une piste audio (50 points par seconde, 0-255).
#[tauri::command(async)]
fn waveform(state: State<AppState>, path: String, stream: u32) -> Result<Vec<u8>, String> {
    let ffmpeg = state.engine.lock().unwrap().ffmpeg.clone();
    ffmpeg::waveform(&ffmpeg, Path::new(&path), stream, 50)
}

#[tauri::command(async)]
fn get_diagnostics(state: State<AppState>) -> String {
    state.engine.lock().unwrap().diagnostics()
}

#[tauri::command(async)]
fn test_sound(app: AppHandle) {
    beep(&app, true);
}

#[tauri::command(async)]
fn delete_clip(path: String) -> Result<(), String> {
    clip::delete_clip(Path::new(&path))
}

#[tauri::command(async)]
fn rename_clip(path: String, name: String) -> Result<ClipInfo, String> {
    clip::rename_clip(Path::new(&path), &name)
}

/// Range un clip dans un jeu (vide : aucun jeu).
#[tauri::command]
fn set_clip_game(path: String, game: Option<String>) -> Result<(), String> {
    clip::set_game(Path::new(&path), game.as_deref())
}

#[tauri::command]
fn reveal(path: String) {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer").arg("/select,").arg(&path).spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = path;
    }
}

#[tauri::command(async)]
fn load_project(clip_path: String) -> Option<String> {
    std::fs::read_to_string(clip::sidecar_dir(Path::new(&clip_path)).join("project.json")).ok()
}

#[tauri::command(async)]
fn save_project(clip_path: String, json: String) -> Result<(), String> {
    let dir = clip::sidecar_dir(Path::new(&clip_path));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("project.json"), json).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn probe_media(state: State<AppState>, path: String) -> Result<MediaInfo, String> {
    let ffmpeg = state.engine.lock().unwrap().ffmpeg.clone();
    ffmpeg::probe(&ffmpeg, Path::new(&path))
}

/// Lit une image du disque sous forme d'URL de données (pour les calques).
#[tauri::command(async)]
fn read_data_url(path: String) -> Result<String, String> {
    let bytes = std::fs::read(&path).map_err(|e| format!("Image illisible : {e}"))?;
    if bytes.len() > 40 * 1024 * 1024 {
        return Err("Image trop volumineuse (40 Mo maximum).".into());
    }
    let lower = path.to_lowercase();
    let mime = if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".bmp") {
        "image/bmp"
    } else {
        "image/jpeg"
    };
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Écrit un calque (PNG rendu par l'interface) dans un fichier temporaire.
#[tauri::command(async)]
fn write_overlay(state: State<AppState>, data_url: String) -> Result<String, String> {
    let b64 = data_url.split_once(',').map(|(_, b)| b).ok_or("Calque invalide.")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Calque invalide : {e}"))?;
    let dir = state.engine.lock().unwrap().log_dir().join("overlays");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let n = state.overlay_seq.fetch_add(1, Ordering::Relaxed);
    let path = dir.join(format!("calque_{n}.png"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

// ───────────────────────────── Sous-titres ─────────────────────────────

#[derive(serde::Serialize)]
struct SubtitleModels {
    /// Le module de transcription est livré avec cette installation.
    available: bool,
    /// Les profils de voix (empreintes) sont utilisables.
    profiles: bool,
    models: Vec<subtitles::ModelState>,
}

#[tauri::command(async)]
fn subtitle_models(state: State<AppState>) -> SubtitleModels {
    let ffmpeg = state.engine.lock().unwrap().ffmpeg.clone();
    SubtitleModels {
        available: subtitles::available(&ffmpeg),
        profiles: subtitles::profiles_available(&ffmpeg),
        models: subtitles::list_models(),
    }
}

#[derive(serde::Serialize, Clone)]
struct TranscribeProgress {
    clip: String,
    stage: &'static str,
    p: f64,
}

/// Transcrit une piste d'un clip en arrière-plan (hors du fil de l'interface,
/// processus en priorité basse) ; la progression arrive par « subtitle-progress ».
#[tauri::command(async)]
fn transcribe(app: AppHandle, state: State<AppState>, job: subtitles::Job) -> Result<subtitles::Transcript, String> {
    if state.transcribing.swap(true, Ordering::SeqCst) {
        return Err("Une transcription est déjà en cours.".into());
    }
    let (ffmpeg, work) = {
        let e = state.engine.lock().unwrap();
        (e.ffmpeg.clone(), e.log_dir().join("transcription"))
    };
    let clip = job.clip.clone();
    let r = subtitles::transcribe(&ffmpeg, &work, &job, &|p| {
        let _ = app.emit("subtitle-progress", TranscribeProgress { clip: clip.clone(), stage: p.stage, p: p.p });
    });
    state.transcribing.store(false, Ordering::SeqCst);
    r
}

/// Pipette : couleur d'un pixel de la vidéo (quand l'aperçu ne peut pas être lu).
#[tauri::command(async)]
fn pick_color(state: State<AppState>, path: String, t: f64, x: u32, y: u32) -> Result<String, String> {
    let ffmpeg = state.engine.lock().unwrap().ffmpeg.clone();
    let out = clipo_core::ffmpeg::command(&ffmpeg)
        .args(["-loglevel", "error", "-ss", &format!("{:.3}", t.max(0.0)), "-i", &path, "-frames:v", "1", "-vf"])
        .arg(format!("crop=1:1:{x}:{y},format=rgb24"))
        .args(["-f", "rawvideo", "pipe:1"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    match out.stdout.as_slice() {
        [r, g, b, ..] => Ok(format!("#{r:02x}{g:02x}{b:02x}")),
        _ => Err("Couleur introuvable à cet endroit.".into()),
    }
}

#[derive(serde::Serialize)]
struct ScreenPick {
    color: String,
    /// Position dans la fenêtre de Clipo (pixels CSS) si le clic y a eu lieu.
    client: Option<(f64, f64)>,
}

/// Pipette d'écran : couleur n'importe où sur le bureau, deuxième écran compris.
#[tauri::command]
async fn pick_screen_color(app: AppHandle) -> Result<Option<ScreenPick>, String> {
    #[cfg(windows)]
    {
        let h = app.clone();
        let picked = tauri::async_runtime::spawn_blocking(move || {
            screenpick::pick(|c| {
                let _ = h.emit("screen-pick", c.to_string());
            })
        })
        .await
        .map_err(|e| e.to_string())??;
        Ok(picked.map(|(color, x, y)| {
            let client = main_window(&app).and_then(|w| {
                let p = w.inner_position().ok()?;
                let s = w.inner_size().ok()?;
                let k = w.scale_factor().ok()?;
                let (dx, dy) = (x - p.x, y - p.y);
                (dx >= 0 && dy >= 0 && (dx as u32) < s.width && (dy as u32) < s.height).then(|| (dx as f64 / k, dy as f64 / k))
            });
            ScreenPick { color, client }
        }))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("Pipette d'écran disponible sous Windows seulement.".into())
    }
}

/// Empreinte vocale des passages d'une voix (création ou enrichissement d'un profil).
#[tauri::command(async)]
fn voice_embedding(state: State<AppState>, clip: String, audio_index: u32, ranges: Vec<(f64, f64)>) -> Result<Vec<f32>, String> {
    let (ffmpeg, work) = {
        let e = state.engine.lock().unwrap();
        (e.ffmpeg.clone(), e.log_dir().join("transcription"))
    };
    subtitles::embed_clip(&ffmpeg, &work, &clip, audio_index, &ranges)
}

#[tauri::command(async)]
fn system_fonts() -> Vec<String> {
    subtitles::system_fonts()
}

#[derive(serde::Deserialize)]
struct SeqFrame {
    /// Image écrite par write_overlay.
    png: String,
    /// Durée d'affichage (s).
    dur: f64,
}

/// Écrit la liste ffconcat des images de textes animés (à côté des images).
#[tauri::command(async)]
fn write_sequence(state: State<AppState>, frames: Vec<SeqFrame>) -> Result<String, String> {
    if frames.is_empty() {
        return Err("Aucune image.".into());
    }
    let dir = state.engine.lock().unwrap().log_dir().join("overlays");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = |f: &SeqFrame| -> Result<String, String> {
        let p = PathBuf::from(&f.png);
        if p.parent() != Some(dir.as_path()) {
            return Err("Image hors du dossier des calques.".into());
        }
        Ok(p.file_name().unwrap_or_default().to_string_lossy().into_owned())
    };
    let mut list = String::from("ffconcat version 1.0\n");
    for f in &frames {
        list.push_str(&format!("file '{}'\nduration {:.4}\n", name(f)?, f.dur.max(0.001)));
    }
    // ffmpeg ignore la durée de la dernière entrée sans cette répétition.
    list.push_str(&format!("file '{}'\n", name(frames.last().unwrap())?));
    let n = state.overlay_seq.fetch_add(1, Ordering::Relaxed);
    let path = dir.join(format!("textes_{n}.ffconcat"));
    std::fs::write(&path, list).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// Écrit un fichier de sous-titres (.srt ou .ass) à côté d'une vidéo exportée.
#[tauri::command(async)]
fn write_sidecar(output: String, ext: String, content: String) -> Result<String, String> {
    if !["srt", "ass"].contains(&ext.as_str()) {
        return Err("Format inconnu.".into());
    }
    let out = PathBuf::from(&output);
    if !out.exists() {
        return Err("Vidéo introuvable.".into());
    }
    let path = out.with_extension(&ext);
    // BOM UTF-8 : les lecteurs Windows lisent alors les accents correctement.
    std::fs::write(&path, format!("\u{feff}{content}")).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn export_project(app: AppHandle, state: State<AppState>, project: Project, logo: Option<bool>) -> Result<String, String> {
    let (ffmpeg, log, spec) = {
        let e = state.engine.lock().unwrap();
        (e.ffmpeg.clone(), e.log_dir().join("export.log"), e.cfg.logo.clone())
    };
    let progress = |p: f64| {
        let _ = app.emit("export-progress", p);
    };
    // Case « Ajouter mon logo » : seul ajout au partage de la Retouche rapide.
    let result = if logo == Some(true) && !spec.path.is_empty() && Path::new(&spec.path).exists() {
        montage::run_retouche_with_logo(&ffmpeg, &project, &spec, &log, &progress)
    } else {
        export::run(&ffmpeg, &project, &log, &progress)
    };
    let _ = std::fs::remove_dir_all(state.engine.lock().unwrap().log_dir().join("overlays"));
    result.map(|p| p.to_string_lossy().into_owned())
}

/// Chemin de sortie d'un export : « share » = fichier temporaire à partager
/// (effacé au prochain lancement), « copy » = nouvelle copie dans le dossier des clips.
#[tauri::command(async)]
fn plan_output(state: State<AppState>, kind: String, name: String) -> Result<String, String> {
    let e = state.engine.lock().unwrap();
    let path = if kind == "share" {
        let dir = e.log_dir().join("partage");
        std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
        dir.join(format!("{name}.mp4"))
    } else {
        let dir = PathBuf::from(&e.cfg.clips_dir);
        std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
        clip::copy_path(&dir, &name)
    };
    Ok(path.to_string_lossy().into_owned())
}

/// Extrait une ou plusieurs pistes audio du montage dans le dossier de partage temporaire.
#[tauri::command(async)]
fn extract_audio(app: AppHandle, state: State<AppState>, mut job: export::AudioJob) -> Result<Vec<String>, String> {
    let (ffmpeg, log, dir) = {
        let e = state.engine.lock().unwrap();
        (e.ffmpeg.clone(), e.log_dir().join("extraction.log"), e.log_dir().join("partage"))
    };
    job.dir = dir.to_string_lossy().into_owned();
    let outs = export::run_audio(&ffmpeg, &job, &log, &|p| {
        let _ = app.emit("export-progress", p);
    })?;
    Ok(outs.into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

/// Copie des fichiers dans un dossier choisi ; renvoie les chemins créés.
#[tauri::command(async)]
fn copy_files(files: Vec<String>, dir: String) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for f in files {
        let src = PathBuf::from(&f);
        let name = src.file_name().ok_or("Nom de fichier invalide.")?;
        let mut dst = PathBuf::from(&dir).join(name);
        // Ne remplace jamais un fichier existant.
        let mut k = 2;
        while dst.exists() {
            let stem = src.file_stem().unwrap_or_default().to_string_lossy();
            let ext = src.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
            dst = PathBuf::from(&dir).join(format!("{stem} ({k}){ext}"));
            k += 1;
        }
        std::fs::copy(&src, &dst).map_err(|e| format!("Copie impossible : {e}"))?;
        out.push(dst.to_string_lossy().into_owned());
    }
    Ok(out)
}

#[tauri::command(async)]
fn file_size(path: String) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

#[tauri::command(async)]
fn list_mics() -> Vec<String> {
    clipo_core::capture::list_mics()
}


// ───────────────────────────── Montage ─────────────────────────────

fn clips_dir(state: &State<AppState>) -> PathBuf {
    PathBuf::from(&state.engine.lock().unwrap().cfg.clips_dir)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[tauri::command(async)]
fn montage_list(state: State<AppState>) -> Vec<montage::Summary> {
    montage::list(&clips_dir(&state))
}

#[derive(serde::Serialize)]
struct LoadedMontage {
    /// Le fichier tel qu'enregistré (l'interface y garde aussi ses propres champs).
    json: String,
    /// Sources dont le fichier est introuvable.
    missing: Vec<String>,
}

#[tauri::command(async)]
fn montage_load(state: State<AppState>, id: String) -> Result<LoadedMontage, String> {
    let dir = clips_dir(&state);
    let m = montage::load(&dir, &id)?;
    let json = std::fs::read_to_string(montage::dir(&dir).join(format!("{id}.json"))).map_err(|e| e.to_string())?;
    Ok(LoadedMontage { json, missing: m.missing() })
}

#[tauri::command(async)]
fn montage_save(state: State<AppState>, json: String) -> Result<(), String> {
    montage::save_json(&clips_dir(&state), &json).map(|_| ())
}

/// Média de la bibliothèque ou d'un fichier, prêt à entrer dans un montage.
fn seed_for(ffmpeg: &Path, path: &str) -> Result<montage::Seed, String> {
    let info = clip::prepare_clip(ffmpeg, Path::new(path))?;
    let media = ffmpeg::probe(ffmpeg, Path::new(path))?;
    let project = std::fs::read_to_string(clip::sidecar_dir(Path::new(path)).join("project.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());
    Ok(montage::Seed {
        path: path.to_string(),
        name: info.name.clone(),
        info: media,
        tracks: info.tracks.iter().map(|t| t.name.clone()).collect(),
        mix_first: info.mix_first,
        project,
    })
}

/// Nouveau montage avec ces clips à la suite, dans cet ordre ; renvoie son identifiant.
#[tauri::command(async)]
fn montage_create(state: State<AppState>, paths: Vec<String>, name: String, format: String) -> Result<String, String> {
    let ffmpeg = state.engine.lock().unwrap().ffmpeg.clone();
    let seeds = paths.iter().map(|p| seed_for(&ffmpeg, p)).collect::<Result<Vec<_>, _>>()?;
    let now = now_ms();
    let id = montage::new_montage_id(now);
    let m = montage::from_clips(&id, &name, &format, now, &seeds);
    montage::save(&clips_dir(&state), &m)?;
    Ok(id)
}

/// Ajoute des clips à la fin d'un montage existant.
#[tauri::command(async)]
fn montage_append(state: State<AppState>, id: String, paths: Vec<String>) -> Result<(), String> {
    let ffmpeg = state.engine.lock().unwrap().ffmpeg.clone();
    let dir = clips_dir(&state);
    let mut m = montage::load(&dir, &id)?;
    let seeds = paths.iter().map(|p| seed_for(&ffmpeg, p)).collect::<Result<Vec<_>, _>>()?;
    montage::append_clips(&mut m, &seeds);
    m.modified_ms = now_ms();
    montage::save(&dir, &m)
}

/// Analyse d'un média à ajouter à la timeline (clip, vidéo, image ou son).
#[derive(serde::Serialize)]
struct MediaSource {
    source: montage::Source,
    /// Pistes séparées pour l'aperçu (fichiers .m4a), dans l'ordre des pistes.
    track_files: Vec<String>,
}

#[tauri::command(async)]
fn montage_media(state: State<AppState>, path: String) -> Result<MediaSource, String> {
    let ffmpeg = state.engine.lock().unwrap().ffmpeg.clone();
    let lower = path.to_lowercase();
    let image = [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"].iter().any(|e| lower.ends_with(e));
    let audio = [".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac"].iter().any(|e| lower.ends_with(e));
    let media = ffmpeg::probe(&ffmpeg, Path::new(&path))?;
    let name = Path::new(&path).file_stem().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
    let mut source = montage::Source {
        id: String::new(),
        kind: if image { "image".into() } else if audio || !media.has_video { "audio".into() } else { "video".into() },
        path: path.clone(),
        name,
        duration: media.duration,
        width: media.width,
        height: media.height,
        fps: media.fps,
        audio_streams: media.audio_streams,
        ..Default::default()
    };
    let mut track_files = vec![];
    if source.kind == "video" {
        // Clip de la bibliothèque (ou vidéo à plusieurs pistes) : pistes séparées.
        if let Ok(info) = clip::prepare_clip(&ffmpeg, Path::new(&path)) {
            if !info.tracks.is_empty() {
                source.kind = "clip".into();
                source.tracks = info.tracks.iter().map(|t| t.name.clone()).collect();
                source.mix_first = info.mix_first;
                track_files = info.tracks.iter().map(|t| t.file.clone()).collect();
            } else if clip::sidecar_dir(Path::new(&path)).join("meta.json").exists() {
                source.kind = "clip".into();
            }
        }
    }
    Ok(MediaSource { source, track_files })
}

#[tauri::command(async)]
fn montage_rename(state: State<AppState>, id: String, name: String) -> Result<(), String> {
    let dir = clips_dir(&state);
    let mut m = montage::load(&dir, &id)?;
    let clean: String = name.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(80).collect();
    if clean.is_empty() {
        return Err("Nom invalide.".into());
    }
    m.name = clean;
    m.modified_ms = now_ms();
    montage::save(&dir, &m)
}

#[tauri::command(async)]
fn montage_duplicate(state: State<AppState>, id: String) -> Result<montage::Summary, String> {
    let m = montage::duplicate(&clips_dir(&state), &id, now_ms())?;
    Ok(montage::summary(&m))
}

#[tauri::command(async)]
fn montage_delete(state: State<AppState>, id: String) -> Result<(), String> {
    montage::delete(&clips_dir(&state), &id)
}

/// Fichiers du même nom dans les dossiers de clips (clip déplacé ou renommé de dossier).
#[tauri::command(async)]
fn montage_find(state: State<AppState>, name: String) -> Vec<String> {
    let (dir, extra) = {
        let e = state.engine.lock().unwrap();
        (PathBuf::from(&e.cfg.clips_dir), e.cfg.extra_dirs.clone())
    };
    let mut dirs = vec![dir];
    dirs.extend(extra.into_iter().map(PathBuf::from));
    montage::find_by_name(&name, &dirs)
}

#[tauri::command(async)]
fn montage_output_info(job: montage::ExportJob) -> montage::OutputInfo {
    montage::output_info(&job)
}

/// Export d'un montage ; le logo vient des réglages si `with_logo`.
#[tauri::command(async)]
fn montage_export(app: AppHandle, state: State<AppState>, mut job: montage::ExportJob, with_logo: bool) -> Result<String, String> {
    let (ffmpeg, log, spec) = {
        let e = state.engine.lock().unwrap();
        (e.ffmpeg.clone(), e.log_dir().join("montage.log"), e.cfg.logo.clone())
    };
    job.logo = (with_logo && !spec.path.is_empty() && Path::new(&spec.path).exists()).then_some(spec);
    let result = montage::run(&ffmpeg, &job, &log, &|p| {
        let _ = app.emit("export-progress", p);
    });
    let _ = std::fs::remove_dir_all(state.engine.lock().unwrap().log_dir().join("overlays"));
    result.map(|p| p.to_string_lossy().into_owned())
}

/// Chemin de sortie d'un montage exporté : dossier des clips, sous-dossier « Montages ».
#[tauri::command(async)]
fn montage_output(state: State<AppState>, name: String) -> Result<String, String> {
    let dir = clips_dir(&state).join("Montages");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let clean: String = name.chars().map(|c| if r#"<>:"/\|?*"#.contains(c) || c.is_control() { '_' } else { c }).collect();
    let clean = clean.trim().trim_end_matches('.').to_string();
    let base = if clean.is_empty() { "Montage".to_string() } else { clean };
    let mut out = dir.join(format!("{base}.mp4"));
    let mut k = 2;
    while out.exists() {
        out = dir.join(format!("{base} ({k}).mp4"));
        k += 1;
    }
    Ok(out.to_string_lossy().into_owned())
}

/// Suivi d'un objet (progression par « track-progress », annulable).
#[tauri::command(async)]
fn track_object(app: AppHandle, state: State<AppState>, job: tracking::TrackJob) -> Result<Vec<tracking::TrackPoint>, String> {
    if state.tracking.swap(true, Ordering::SeqCst) {
        return Err("Un suivi est déjà en cours.".into());
    }
    state.track_cancel.store(false, Ordering::SeqCst);
    let ffmpeg = state.engine.lock().unwrap().ffmpeg.clone();
    let r = tracking::run(&ffmpeg, &job, &state.track_cancel, &|p| {
        let _ = app.emit("track-progress", p);
    });
    state.tracking.store(false, Ordering::SeqCst);
    r
}

#[tauri::command]
fn track_cancel(state: State<AppState>) {
    state.track_cancel.store(true, Ordering::SeqCst);
}

/// Logo choisi dans les réglages : copié dans le dossier de Clipo (l'original peut bouger).
#[tauri::command(async)]
fn import_logo(path: String) -> Result<String, String> {
    let src = PathBuf::from(&path);
    let ext = src.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_else(|| "png".into());
    if !["png", "jpg", "jpeg", "webp"].contains(&ext.as_str()) {
        return Err("Choisissez une image PNG (transparente de préférence), JPG ou WebP.".into());
    }
    let dir = clipo_core::config::data_dir().join("logo");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dst = dir.join(format!("logo_{}.{ext}", now_ms()));
    std::fs::copy(&src, &dst).map_err(|e| format!("Copie du logo impossible : {e}"))?;
    // Anciens logos copiés : retirés.
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            if e.path() != dst {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    Ok(dst.to_string_lossy().into_owned())
}

// ───────────────────────── Fenêtre : état à la fermeture ─────────────────────────
// À l'ouverture, Clipo reprend l'écran, la position, la taille et l'état (maximisée,
// plein écran) de sa dernière fermeture.

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default)]
struct WinState {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    maximized: bool,
    fullscreen: bool,
}

static WIN_STATE: Mutex<Option<WinState>> = Mutex::new(None);

fn win_file() -> PathBuf {
    clipo_core::config::data_dir().join("fenetre.json")
}

fn load_win_state() -> Option<WinState> {
    let mut g = WIN_STATE.lock().unwrap();
    if g.is_none() {
        *g = std::fs::read_to_string(win_file()).ok().and_then(|s| serde_json::from_str(&s).ok());
    }
    g.clone()
}

/// Mémorise l'état de la fenêtre (en mémoire ; écrit sur le disque à la fermeture).
fn remember_window(w: &tauri::Window) {
    if w.is_minimized().unwrap_or(false) || !w.is_visible().unwrap_or(false) {
        return;
    }
    let mut st = load_win_state().unwrap_or_default();
    st.maximized = w.is_maximized().unwrap_or(false);
    st.fullscreen = w.is_fullscreen().unwrap_or(false);
    if !st.maximized && !st.fullscreen {
        if let (Ok(p), Ok(s)) = (w.outer_position(), w.inner_size()) {
            st.x = p.x;
            st.y = p.y;
            st.w = s.width;
            st.h = s.height;
        }
    } else if let Ok(Some(m)) = w.current_monitor() {
        // Agrandie sur un autre écran que sa dernière position normale : on la ramène
        // sur cet écran, pour qu'elle s'y rouvre.
        let (mp, ms) = (m.position(), m.size());
        let inside = st.x + 40 >= mp.x && st.x + 40 < mp.x + ms.width as i32 && st.y + 20 >= mp.y && st.y + 20 < mp.y + ms.height as i32;
        if !inside || st.w == 0 {
            st.w = (ms.width * 3 / 4).max(900);
            st.h = (ms.height * 3 / 4).max(600);
            st.x = mp.x + (ms.width as i32 - st.w as i32) / 2;
            st.y = mp.y + (ms.height as i32 - st.h as i32) / 2;
        }
    }
    *WIN_STATE.lock().unwrap() = Some(st);
}

fn save_win_state() {
    if let Some(st) = WIN_STATE.lock().unwrap().clone() {
        if let Some(d) = win_file().parent() {
            let _ = std::fs::create_dir_all(d);
        }
        let _ = std::fs::write(win_file(), serde_json::to_string(&st).unwrap_or_default());
    }
}

/// Applique l'état mémorisé à une fenêtre encore cachée, si son écran existe toujours.
fn restore_window(w: &tauri::WebviewWindow) {
    let Some(st) = load_win_state() else { return };
    if st.w < 200 || st.h < 200 {
        return;
    }
    let on_screen = w.available_monitors().unwrap_or_default().iter().any(|m| {
        let (p, s) = (m.position(), m.size());
        // Le haut de la fenêtre (barre de titre) doit être visible sur cet écran.
        st.x + 60 >= p.x && st.x + 60 < p.x + s.width as i32 && st.y + 10 >= p.y && st.y + 10 < p.y + s.height as i32
    });
    if !on_screen {
        return;
    }
    let _ = w.set_position(tauri::PhysicalPosition::new(st.x, st.y));
    let _ = w.set_size(tauri::PhysicalSize::new(st.w, st.h));
    if st.fullscreen {
        let _ = w.set_fullscreen(true);
    } else if st.maximized {
        let _ = w.maximize();
    }
}

// ───────────────────────── Transfert vers un autre PC ─────────────────────────

/// Ce que contiendrait un export (nombre de clips, tailles, profils).
#[tauri::command(async)]
fn transfer_plan(state: State<AppState>) -> transfer::ExportPlan {
    let cfg = state.engine.lock().unwrap().cfg.clone();
    transfer::plan(&cfg)
}

#[derive(serde::Serialize)]
struct ExportDone {
    path: String,
    manifest: transfer::Manifest,
}

/// Crée l'archive de transfert dans le dossier `dir` (nom daté, jamais un fichier existant) ;
/// progression par l'événement « transfer-progress ».
#[tauri::command(async)]
fn export_transfer(app: AppHandle, state: State<AppState>, dir: String, opts: transfer::ExportOptions) -> Result<ExportDone, String> {
    let cfg = state.engine.lock().unwrap().cfg.clone();
    let version = app.package_info().version.to_string();
    let dest = transfer::export_path(Path::new(&dir));
    let manifest = transfer::export(&cfg, &opts, &version, &dest, &|p| {
        let _ = app.emit("transfer-progress", p);
    })?;
    Ok(ExportDone { path: dest.to_string_lossy().into_owned(), manifest })
}

#[tauri::command(async)]
fn inspect_transfer(path: String) -> Result<transfer::Manifest, String> {
    transfer::inspect(Path::new(&path))
}

/// Importe une archive : clips dans le dossier des clips d'ici, réglages adaptés à ce PC.
#[tauri::command(async)]
fn import_transfer(app: AppHandle, state: State<AppState>, path: String, opts: transfer::ImportOptions) -> Result<transfer::ImportReport, String> {
    let current = state.engine.lock().unwrap().cfg.clone();
    let mics = clipo_core::capture::list_mics();
    let (cfg, report) = transfer::import(Path::new(&path), &current, &mics, &opts, &|p| {
        let _ = app.emit("transfer-progress", p);
    })?;
    if let Some(cfg) = cfg {
        apply_config(&app, cfg)?;
    }
    Ok(report)
}

// ───────────────────────────── Démarrage ─────────────────────────────

/// Menu de l'icône ; `update` : version disponible à installer, le cas échéant.
fn tray_menu(app: &AppHandle, update: Option<&str>) -> tauri::Result<Menu<tauri::Wry>> {
    let open = MenuItem::with_id(app, "open", "Ouvrir Clipo", true, None::<&str>)?;
    let clip = MenuItem::with_id(app, "clip", "Enregistrer un clip", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Activer / désactiver le buffer", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quitter", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    match update {
        Some(v) => {
            let up = MenuItem::with_id(app, "update", format!("Installer la mise à jour {v}…"), true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            Menu::with_items(app, &[&up, &sep2, &open, &clip, &toggle, &sep, &quit])
        }
        None => Menu::with_items(app, &[&open, &clip, &toggle, &sep, &quit]),
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = tray_menu(app, None)?;
    let mut tray = TrayIconBuilder::with_id("clipo")
        .tooltip("Clipo")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            // La fenêtre affiche le bandeau de mise à jour et son bouton « Installer ».
            "update" => show_main(app),
            "clip" => save_clip(app),
            "toggle" => toggle_buffer(app),
            "quit" => {
                save_win_state();
                app.state::<AppState>().engine.lock().unwrap().stop_buffer();
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Hors du fil principal : créer la fenêtre depuis ce rappel (fil principal,
            // message d'une autre instance) bloquerait Clipo sous Windows.
            let app = app.clone();
            tauri::async_runtime::spawn(async move { show_main(&app) });
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if is_toggle_key(app, shortcut) {
                        toggle_buffer(app);
                    } else {
                        save_clip(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            get_config,
            set_config,
            get_status,
            save_clip_now,
            toggle_buffer_now,
            get_update,
            install_update,
            set_clip_game,
            check_update_now,
            app_version,
            extract_audio,
            copy_files,
            list_clips,
            delete_clip,
            rename_clip,
            reveal,
            load_project,
            save_project,
            probe_media,
            read_data_url,
            write_overlay,
            export_project,
            list_mics,
            transfer_plan,
            export_transfer,
            inspect_transfer,
            import_transfer,
            prepare_clip,
            waveform,
            get_diagnostics,
            test_sound,
            plan_output,
            file_size,
            subtitle_models,
            transcribe,
            voice_embedding,
            pick_color,
            pick_screen_color,
            system_fonts,
            write_sequence,
            write_sidecar,
            montage_list,
            montage_load,
            montage_save,
            montage_create,
            montage_append,
            montage_media,
            montage_rename,
            montage_duplicate,
            montage_delete,
            montage_find,
            montage_output_info,
            montage_export,
            montage_output,
            track_object,
            track_cancel,
            import_logo
        ])
        .on_window_event(|window, event| {
            if !window.label().starts_with("main-") {
                return;
            }
            match event {
                tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => remember_window(window),
                tauri::WindowEvent::CloseRequested { .. } => {
                    remember_window(window);
                    save_win_state();
                }
                tauri::WindowEvent::Destroyed => save_win_state(),
                _ => {}
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            // ffmpeg est livré avec l'application ; à défaut, celui du PATH.
            let bundled = handle
                .path()
                .resolve("resources/ffmpeg.exe", BaseDirectory::Resource)
                .ok()
                .filter(|p| p.exists());
            let ffmpeg = bundled.unwrap_or_else(|| PathBuf::from("ffmpeg"));
            let cfg = Config::load().sanitized();
            let (hotkey, toggle) = (cfg.hotkey.clone(), cfg.toggle_hotkey.clone());
            app.manage(AppState {
                engine: Mutex::new(Engine::new(cfg, ffmpeg)),
                saving: AtomicBool::new(false),
                overlay_seq: AtomicU32::new(0),
                toggle_key: Mutex::new(String::new()),
                update: Mutex::new(None),
                transcribing: AtomicBool::new(false),
                tracking: AtomicBool::new(false),
                track_cancel: AtomicBool::new(false),
            });
            build_tray(&handle)?;
            // Une seule vérification des mises à jour, au démarrage.
            check_update(&handle);
            if let Err(e) = register_hotkeys(&handle, &hotkey, &toggle) {
                eprintln!("[clipo] {e}");
            }
            // Surveillance : démarre le buffer quand un jeu se lance (selon le mode),
            // l'arrête après sa fermeture, et bascule sur la capture de secours si
            // la capture légère échoue. Le premier passage est immédiat ; la détection
            // de l'encodeur prend une à deux secondes, hors du fil principal.
            // Pilote NVIDIA trop ancien pour le ffmpeg livré : avertissement dès le démarrage,
            // sans attendre que le buffer démarre.
            let h = handle.clone();
            std::thread::spawn(move || {
                let ffmpeg = h.state::<AppState>().engine.lock().unwrap().ffmpeg.clone();
                if let Some(hint) = clipo_core::ffmpeg::nvenc_driver_hint(&ffmpeg) {
                    warn_encoder(&h, &hint);
                }
            });
            let h = handle.clone();
            std::thread::spawn(move || loop {
                let state = h.state::<AppState>();
                let busy = state.saving.load(Ordering::SeqCst);
                // Détection de la capture hors du verrou (longue au premier lancement
                // après une mise à jour, le temps que Windows analyse le nouveau ffmpeg).
                let pending = state.engine.lock().unwrap().pending_detection();
                if let Some((ffmpeg, cfg, log)) = pending {
                    let pipe = clipo_core::ffmpeg::detect_pipeline(&ffmpeg, &cfg, &log, 0);
                    let hint = {
                        let mut e = state.engine.lock().unwrap();
                        e.set_detected(pipe);
                        e.encoder_hint()
                    };
                    if let Some(hint) = hint {
                        warn_encoder(&h, &hint);
                    }
                }
                let changed = state.engine.lock().unwrap().maintain(busy);
                if changed {
                    let _ = h.emit("status-changed", ());
                }
                std::thread::sleep(std::time::Duration::from_secs(2));
            });
            if !std::env::args().any(|a| a == "--minimized") {
                show_main(&handle);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("erreur au démarrage de Clipo");

    app.run(|app, event| match event {
        // Fermer la fenêtre ne quitte pas : Clipo reste dans la zone de notification.
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            save_win_state();
            app.state::<AppState>().engine.lock().unwrap().stop_buffer();
        }
        _ => {}
    });
}
