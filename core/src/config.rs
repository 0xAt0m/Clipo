use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Config {
    /// Dossier où sont rangés les clips.
    pub clips_dir: String,
    /// Durée conservée en mémoire tampon (secondes).
    pub buffer_seconds: u32,
    /// Raccourci global, ex. "Alt+F10".
    pub hotkey: String,
    pub fps: u32,
    /// Hauteur de sortie ; 0 = résolution native de l'écran (chemin le plus léger).
    pub height: u32,
    pub bitrate_mbps: u32,
    /// Index de l'écran capturé.
    pub monitor: u32,
    pub capture_cursor: bool,
    /// Capturer uniquement la fenêtre du jeu détecté (sinon l'écran entier).
    pub capture_window: bool,
    /// Méthode de capture choisie : "auto" (capture Windows d'abord), "wgc" ou "dda"
    /// (Desktop Duplication, écran seulement).
    pub capture_method: String,
    /// Exécutable de l'application vocale isolée sur sa propre piste.
    pub voice_app: String,
    /// Jeu isolé sur sa piste : "auto" (application en plein écran) ou nom d'exécutable.
    pub game_app: String,
    /// "default", "none" ou nom du périphérique.
    pub mic: String,
    pub record_game: bool,
    pub record_voice: bool,
    pub record_mic: bool,
    /// Piste « Micro » : quand la soundboard (Echobox 0.7.3+) est ouverte, prendre ta voix
    /// déjà nettoyée (réduction de bruit), sans les sons, publiée dans un tube nommé, au lieu du
    /// périphérique. Soundboard fermée : retour au périphérique.
    pub mic_from_soundboard: bool,
    /// Une piste par application qui joue du son (Spotify, Firefox…), hors jeu,
    /// vocal, soundboard et Clipo.
    pub record_apps: bool,
    /// Exécutables à ne jamais enregistrer sur une piste d'application.
    pub app_exclude: Vec<String>,
    /// Piste « Soundboard » : les sons de la soundboard seuls, reçus par un tube nommé.
    pub record_soundboard: bool,
    /// Exécutable de la soundboard.
    pub soundboard_app: String,
    /// Nom affiché de la piste Soundboard.
    pub soundboard_label: String,
    /// Retard appliqué à la piste Soundboard (ms) : la soundboard envoie ses sons un
    /// peu avant qu'ils ne soient réellement joués.
    pub soundboard_offset_ms: i32,
    pub autostart: bool,
    /// Interrupteur du buffer (pastille, menu, raccourci). En mode « manual »,
    /// il repart éteint à chaque lancement.
    pub buffer_enabled: bool,
    /// Allumer le buffer au lancement de Clipo. Absent des anciennes configurations :
    /// déduit du mode (éteint en mode « au raccourci », allumé sinon).
    pub buffer_on_launch: Option<bool>,
    /// Quand le buffer tourne : "game" (pendant un jeu), "always" (en permanence)
    /// ou "manual" (allumé et éteint au raccourci).
    pub buffer_mode: String,
    /// Raccourci global qui allume ou éteint le buffer (vide = aucun).
    pub toggle_hotkey: String,
    /// Raccourcis de l'éditeur modifiés par l'utilisateur (action → touche) ;
    /// les actions absentes gardent leur raccourci par défaut.
    pub editor_keys: std::collections::BTreeMap<String, String>,
    /// Décalage appliqué aux pistes audio (ms, positif = audio retardé).
    pub audio_offset_ms: i32,
    /// Fichier .wav joué à l'enregistrement d'un clip (vide = son intégré).
    pub sound_file: String,
    pub sound_enabled: bool,
    /// Dernier niveau de compression choisi à l'export : "original", "10", "50", "100".
    pub export_preset: String,
    /// Dossiers supplémentaires affichés dans la bibliothèque (clips SteelSeries, etc.).
    pub extra_dirs: Vec<String>,
    /// Derniers choix de l'extraction audio : "mp3" ou "wav", et un fichier par piste.
    pub extract_format: String,
    pub extract_separate: bool,
    /// Sous-titres automatiques activés par défaut à l'ouverture d'un clip.
    pub subtitles_auto: bool,
    /// Modèle de transcription : "turbo" (précis) ou "small" (rapide).
    pub subtitle_model: String,
    /// Langue parlée : "auto" ou code ("fr", "en"…).
    pub subtitle_lang: String,
    /// Créer aussi un .srt et un .ass à côté de la vidéo exportée.
    pub subtitle_files: bool,
    /// Style par défaut des sous-titres (mêmes options que les textes).
    pub subtitle_style: serde_json::Value,
    /// Position ({ x, y }) et mots par groupe des sous-titres des prochains clips.
    pub subtitle_layout: serde_json::Value,
    /// Styles de texte enregistrés par l'utilisateur ({ name, style }).
    pub text_presets: Vec<serde_json::Value>,
    /// Voix mémorisées ({ id, name, color, me, emb, n }) : toi (piste Micro) et tes amis,
    /// reconnus d'un clip à l'autre par leur empreinte vocale.
    pub voice_profiles: Vec<serde_json::Value>,
    /// Raccourcis de l'espace Montage modifiés par l'utilisateur (action → touche).
    pub montage_keys: std::collections::BTreeMap<String, String>,
    /// Logo de chaîne (Réglages → Montage → Logo) ; chemin vide = aucun logo.
    pub logo: crate::montage::LogoSpec,
    /// Case « Ajouter mon logo » de l'export du Montage et du partage de la Retouche rapide.
    pub logo_on_montage: bool,
    pub logo_on_share: bool,
    /// Derniers choix de l'export du Montage : "tiktok", "discord" ou "original" ;
    /// images par seconde (TikTok) ; taille (Discord, Mo).
    pub montage_preset: String,
    pub montage_fps: u32,
    pub montage_mb: u32,
    /// Magnétisme de la timeline du Montage.
    pub montage_snap: bool,
}

impl Default for Config {
    fn default() -> Self {
        let clips = dirs::video_dir()
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Clipo");
        Config {
            clips_dir: clips.to_string_lossy().into_owned(),
            buffer_seconds: 60,
            hotkey: "Alt+F10".into(),
            fps: 60,
            height: 0,
            bitrate_mbps: 15,
            monitor: 0,
            capture_cursor: true,
            capture_window: true,
            capture_method: "auto".into(),
            voice_app: "Discord.exe".into(),
            game_app: "auto".into(),
            mic: "default".into(),
            record_game: true,
            record_voice: true,
            record_mic: true,
            mic_from_soundboard: true,
            record_apps: true,
            app_exclude: Vec::new(),
            record_soundboard: true,
            soundboard_app: "Echobox.exe".into(),
            soundboard_label: "Soundboard".into(),
            soundboard_offset_ms: 40,
            autostart: false,
            buffer_enabled: true,
            buffer_on_launch: None,
            buffer_mode: "game".into(),
            toggle_hotkey: "Alt+F9".into(),
            editor_keys: Default::default(),
            audio_offset_ms: 0,
            sound_file: String::new(),
            sound_enabled: true,
            export_preset: "100".into(),
            extra_dirs: Vec::new(),
            extract_format: "mp3".into(),
            extract_separate: false,
            subtitles_auto: false,
            subtitle_model: "turbo".into(),
            subtitle_lang: "fr".into(),
            subtitle_files: false,
            subtitle_style: serde_json::Value::Null,
            subtitle_layout: serde_json::Value::Null,
            text_presets: Vec::new(),
            voice_profiles: Vec::new(),
            montage_keys: Default::default(),
            logo: Default::default(),
            logo_on_montage: true,
            logo_on_share: false,
            montage_preset: "tiktok".into(),
            montage_fps: 60,
            montage_mb: 20,
            montage_snap: true,
        }
    }
}

pub fn data_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Clipo")
}

impl Config {
    pub fn path() -> PathBuf {
        data_dir().join("config.json")
    }

    pub fn load() -> Config {
        std::fs::read_to_string(Self::path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self) -> Result<(), String> {
        let p = Self::path();
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        let s = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(p, s).map_err(|e| e.to_string())
    }

    /// Valeurs bornées pour éviter les configurations absurdes.
    pub fn sanitized(mut self) -> Config {
        self.buffer_seconds = self.buffer_seconds.clamp(10, 600);
        self.fps = if self.fps >= 60 { 60 } else { 30 };
        self.bitrate_mbps = self.bitrate_mbps.clamp(2, 60);
        self.audio_offset_ms = self.audio_offset_ms.clamp(-1000, 1000);
        self.soundboard_offset_ms = self.soundboard_offset_ms.clamp(0, 500);
        self.soundboard_app = self.soundboard_app.trim().to_string();
        let mut seen = std::collections::HashSet::new();
        self.app_exclude = self
            .app_exclude
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && seen.insert(s.to_lowercase()))
            .take(64)
            .collect();
        // La soundboard s'appelle désormais Echobox : l'ancien nom par défaut suit.
        if self.soundboard_app.eq_ignore_ascii_case("Soundboard.exe") {
            self.soundboard_app = "Echobox.exe".into();
        }
        let label = self.soundboard_label.trim();
        self.soundboard_label = if label.is_empty() { "Soundboard".into() } else { label.chars().take(24).collect() };
        if !["auto", "wgc", "dda"].contains(&self.capture_method.as_str()) {
            self.capture_method = "auto".into();
        }
        if self.game_app.trim().is_empty() {
            self.game_app = "auto".into();
        }
        // Discord accepte 20 Mo sans Nitro : l'ancien préréglage 10 Mo devient 20 Mo.
        if self.export_preset == "10" {
            self.export_preset = "20".into();
        }
        if !["original", "20", "50", "100"].contains(&self.export_preset.as_str()) {
            self.export_preset = "100".into();
        }
        if self.hotkey.trim().is_empty() {
            self.hotkey = "Alt+F10".into();
        }
        if !["game", "always", "manual"].contains(&self.buffer_mode.as_str()) {
            self.buffer_mode = "game".into();
        }
        if self.buffer_on_launch.is_none() {
            self.buffer_on_launch = Some(self.buffer_mode != "manual");
        }
        self.toggle_hotkey = self.toggle_hotkey.trim().to_string();
        if self.toggle_hotkey.eq_ignore_ascii_case(&self.hotkey) {
            self.toggle_hotkey.clear();
        }
        self.editor_keys.retain(|k, v| !k.is_empty() && v.len() < 40);
        self.montage_keys.retain(|k, v| !k.is_empty() && v.len() < 40);
        if !["tiktok", "discord", "original"].contains(&self.montage_preset.as_str()) {
            self.montage_preset = "tiktok".into();
        }
        self.montage_fps = if self.montage_fps <= 30 { 30 } else { 60 };
        if ![20, 50, 100].contains(&self.montage_mb) {
            self.montage_mb = 20;
        }
        if !["tl", "tr", "bl", "br"].contains(&self.logo.corner.as_str()) {
            self.logo.corner = "br".into();
        }
        self.logo.size = self.logo.size.clamp(0.04, 0.5);
        self.logo.margin = self.logo.margin.clamp(0.0, 0.2);
        self.logo.opacity = self.logo.opacity.clamp(0.1, 1.0);
        if crate::subtitles::model(&self.subtitle_model).is_none() {
            self.subtitle_model = "turbo".into();
        }
        let lang = self.subtitle_lang.trim().to_lowercase();
        self.subtitle_lang = if lang.is_empty() || lang.len() > 5 { "auto".into() } else { lang };
        self.text_presets.truncate(100);
        self.voice_profiles.retain(|p| p.get("id").and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty()));
        self.voice_profiles.truncate(50);
        self
    }
}
