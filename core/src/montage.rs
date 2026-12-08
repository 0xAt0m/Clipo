//! Espace Montage : projets à plusieurs clips, enregistrés à part des clips, et leur export.
//!
//! Un montage est un fichier JSON versionné (`"version": 1`) rangé dans
//! `<dossier des clips>/.clipo/montages/<id>.json`. Il référence ses médias par chemin
//! (`sources`) et place des éléments (`items`) sur des pistes :
//! - `V1` : les clips (et vidéos ou images plein cadre), les uns après les autres ;
//! - `V2`, `V3`… : calques (images, stickers, vidéos, textes), au-dessus de V1 ;
//! - `A:Musique`, `A:Sons` : sons ajoutés (MP3, WAV). La musique peut être atténuée
//!   quand quelqu'un parle.
//!
//! Le son d'un clip reste séparé par piste (Jeu, Vocal, Micro, Soundboard…) : chaque
//! élément garde un réglage par piste (volume, enveloppe, passages muets). Les volumes,
//! enveloppes, passages muets, points-clés et le suivi d'un média sont en **temps du
//! média** : ils restent accrochés à l'action quand on rogne ou déplace le morceau.
//!
//! L'export construit un graphe `filter_complex` ffmpeg à partir de ce modèle. Il
//! réutilise l'encodage en deux passes de `export.rs` (taille cible) sans le modifier :
//! les projets de la Retouche rapide restent exportés exactement comme avant.

use crate::export;
use crate::ffmpeg;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const VERSION: u32 = 1;

// ───────────────────────────── Modèle ─────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Source {
    pub id: String,
    /// "clip" (clip de la bibliothèque), "video", "image" ou "audio".
    pub kind: String,
    pub path: String,
    pub name: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    /// Noms des pistes séparées (Jeu, Vocal…), vide pour un fichier à une seule piste.
    pub tracks: Vec<String>,
    /// La première piste audio du fichier est le mixage (les pistes séparées suivent).
    pub mix_first: bool,
    pub audio_streams: u32,
}

impl Source {
    /// Pistes audio de la source, dans l'ordre : (nom de la piste de montage, flux ffmpeg).
    pub fn lanes(&self) -> Vec<(String, u32)> {
        if self.kind == "image" {
            return vec![];
        }
        if !self.tracks.is_empty() {
            let first = u32::from(self.mix_first);
            return self.tracks.iter().enumerate().map(|(j, n)| (n.clone(), first + j as u32)).collect();
        }
        if self.audio_streams > 0 {
            return vec![(if self.kind == "audio" { "Sons".into() } else { "Son".into() }, 0)];
        }
        vec![]
    }
}

/// Point d'enveloppe de volume (temps du média, volume 0..4).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct VolKey {
    pub t: f64,
    pub v: f64,
}

/// Passage (temps du média).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Span {
    pub start: f64,
    pub end: f64,
}

/// Réglage d'une piste audio d'un élément.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct TrackMix {
    pub gain: f64,
    /// Enveloppe : points-clés dessinés sur la forme d'onde (vide = volume constant).
    pub env: Vec<VolKey>,
    /// Passages muets.
    pub mutes: Vec<Span>,
}

impl Default for TrackMix {
    fn default() -> Self {
        TrackMix { gain: 1.0, env: vec![], mutes: vec![] }
    }
}

/// Transformation d'un calque ou du clip lui-même : centre (fraction du cadre),
/// échelle, rotation (degrés), opacité.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Tf {
    pub x: f64,
    pub y: f64,
    pub s: f64,
    pub r: f64,
    pub o: f64,
}

impl Default for Tf {
    fn default() -> Self {
        Tf { x: 0.5, y: 0.5, s: 1.0, r: 0.0, o: 1.0 }
    }
}

/// Point-clé de transformation (temps du média) ; `ease` : courbe vers le point suivant
/// ("linear", "in", "out", "inout" ou "hold").
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct TfKey {
    pub t: f64,
    pub x: f64,
    pub y: f64,
    pub s: f64,
    pub r: f64,
    pub o: f64,
    pub ease: String,
}

impl Default for TfKey {
    fn default() -> Self {
        TfKey { t: 0.0, x: 0.5, y: 0.5, s: 1.0, r: 0.0, o: 1.0, ease: "inout".into() }
    }
}

/// Point de suivi : centre de l'objet suivi dans l'image source (fractions), temps du média.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Point {
    pub t: f64,
    pub x: f64,
    pub y: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Item {
    pub id: String,
    /// "clip", "video", "image", "audio" ou "text".
    pub kind: String,
    /// "V1", "V2"… ou "A:Musique", "A:Sons".
    pub track: String,
    pub source: String,
    /// Position sur la timeline (s).
    pub start: f64,
    /// Partie du média utilisée (temps du média). Image et texte : 0 → durée.
    pub src_in: f64,
    pub src_out: f64,
    /// Volume du morceau (toutes pistes).
    pub gain: f64,
    /// Réglage par piste audio du média (même ordre que `Source::lanes`).
    pub tracks: Vec<TrackMix>,
    pub fade_in: f64,
    pub fade_out: f64,
    pub tf: Tf,
    pub keys: Vec<TfKey>,
    /// Calque : largeur à l'échelle 1, en fraction de la largeur du cadre.
    pub w: f64,
    /// Suivi de l'action (recadrage 9:16 qui suit l'action).
    pub follow: Vec<Point>,
    /// Texte : contenu et style (rendus par l'interface).
    pub text: String,
    pub style: serde_json::Value,
}

impl Default for Item {
    fn default() -> Self {
        Item {
            id: String::new(),
            kind: "clip".into(),
            track: "V1".into(),
            source: String::new(),
            start: 0.0,
            src_in: 0.0,
            src_out: 0.0,
            gain: 1.0,
            tracks: vec![],
            fade_in: 0.0,
            fade_out: 0.0,
            tf: Tf::default(),
            keys: vec![],
            w: 0.3,
            follow: vec![],
            text: String::new(),
            style: serde_json::Value::Null,
        }
    }
}

impl Item {
    pub fn len(&self) -> f64 {
        (self.src_out - self.src_in).max(0.0)
    }
    pub fn is_empty(&self) -> bool {
        self.len() < 0.01
    }
    pub fn end(&self) -> f64 {
        self.start + self.len()
    }
    pub fn is_visual(&self) -> bool {
        self.track.starts_with('V')
    }
    fn track_mix(&self, j: usize) -> TrackMix {
        self.tracks.get(j).cloned().unwrap_or_default()
    }
}

/// Transition entre un morceau de V1 (`after`) et le suivant, centrée sur la coupe.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Transition {
    pub after: String,
    /// "fade" (fondu enchaîné), "fadeblack", "fadewhite", "slideleft", "slideright",
    /// "slideup", "slidedown", "zoomin", "wipeleft", "wiperight".
    pub kind: String,
    pub dur: f64,
}

impl Default for Transition {
    fn default() -> Self {
        Transition { after: String::new(), kind: "fade".into(), dur: 0.5 }
    }
}

pub const TRANSITIONS: [&str; 10] =
    ["fade", "fadeblack", "fadewhite", "slideleft", "slideright", "slideup", "slidedown", "zoomin", "wipeleft", "wiperight"];

/// Réglage d'une piste audio de la timeline (tous les morceaux qui y jouent).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Lane {
    pub name: String,
    pub volume: f64,
    pub mute: bool,
}

impl Default for Lane {
    fn default() -> Self {
        Lane { name: String::new(), volume: 1.0, mute: false }
    }
}

/// Mise en page d'un clip dont les proportions ne sont pas celles du cadre (9:16…).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Layout {
    /// "blur" : fond flouté + clip au premier plan sur toute la largeur ;
    /// "fill" : le clip remplit le cadre (côtés coupés).
    pub mode: String,
    /// Agrandissement du premier plan (1 = toute la largeur).
    pub zoom: f64,
    /// Décalage vertical du premier plan (fraction de la hauteur du cadre).
    pub offset: f64,
    /// Décalage calculé automatiquement selon les textes (l'interface l'écrit dans `offset`).
    pub auto: bool,
    /// Flou du fond (0..1) et assombrissement (0..1).
    pub blur: f64,
    pub dim: f64,
    /// Le cadre suit l'action (points `follow` des morceaux) au lieu de rester centré.
    pub follow: bool,
}

impl Default for Layout {
    fn default() -> Self {
        Layout { mode: "blur".into(), zoom: 1.12, offset: 0.0, auto: true, blur: 0.5, dim: 0.25, follow: false }
    }
}

/// Atténuation automatique de la musique quand quelqu'un parle.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Duck {
    pub on: bool,
    /// Force de l'atténuation (0..1).
    pub amount: f64,
    /// Pistes qui déclenchent l'atténuation (vide : Vocal et Micro).
    pub lanes: Vec<String>,
}

impl Default for Duck {
    fn default() -> Self {
        Duck { on: true, amount: 0.6, lanes: vec![] }
    }
}

/// Logo de chaîne pour ce montage (None : réglage général).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct LogoChoice {
    pub show: Option<bool>,
    /// "tl", "tr", "bl", "br".
    pub corner: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Montage {
    pub version: u32,
    pub id: String,
    pub name: String,
    pub created_ms: u64,
    pub modified_ms: u64,
    /// "16:9", "9:16", "1:1" ou "4:5".
    pub format: String,
    /// Images par seconde (0 = celles des clips, 60 au plus).
    pub fps: f64,
    pub sources: Vec<Source>,
    pub items: Vec<Item>,
    pub transitions: Vec<Transition>,
    pub lanes: Vec<Lane>,
    pub layout: Layout,
    pub duck: Duck,
    pub logo: LogoChoice,
    /// Zones sûres affichées sur l'aperçu (9:16).
    pub safe: bool,
}

impl Default for Montage {
    fn default() -> Self {
        Montage {
            version: VERSION,
            id: String::new(),
            name: String::new(),
            created_ms: 0,
            modified_ms: 0,
            format: "16:9".into(),
            fps: 0.0,
            sources: vec![],
            items: vec![],
            transitions: vec![],
            lanes: vec![],
            layout: Layout::default(),
            duck: Duck::default(),
            logo: LogoChoice::default(),
            safe: true,
        }
    }
}

impl Montage {
    pub fn source(&self, id: &str) -> Option<&Source> {
        self.sources.iter().find(|s| s.id == id)
    }
    /// Durée du montage : fin du dernier élément.
    pub fn duration(&self) -> f64 {
        self.items.iter().filter(|i| !i.is_empty()).map(|i| i.end()).fold(0.0, f64::max)
    }
    /// Morceaux de V1, dans l'ordre.
    pub fn v1(&self) -> Vec<&Item> {
        let mut v: Vec<&Item> = self.items.iter().filter(|i| i.track == "V1" && !i.is_empty()).collect();
        v.sort_by(|a, b| a.start.total_cmp(&b.start));
        v
    }
    fn lane(&self, name: &str) -> Lane {
        self.lanes.iter().find(|l| l.name == name).cloned().unwrap_or(Lane { name: name.into(), ..Lane::default() })
    }
    /// Sources dont le fichier est introuvable (déplacé ou supprimé).
    pub fn missing(&self) -> Vec<String> {
        self.sources.iter().filter(|s| !Path::new(&s.path).exists()).map(|s| s.id.clone()).collect()
    }
}

/// Taille de base du cadre selon le format.
pub fn canvas(format: &str) -> (u32, u32) {
    match format {
        "9:16" => (1080, 1920),
        "1:1" => (1080, 1080),
        "4:5" => (1080, 1350),
        _ => (1920, 1080),
    }
}

/// Zones cachées par l'interface de TikTok et d'Instagram en 9:16 (fractions du cadre :
/// x0, y0, x1, y1) : onglets en haut, légende en bas, boutons à droite.
pub const SAFE_ZONES: [(f64, f64, f64, f64); 3] = [(0.0, 0.0, 1.0, 0.09), (0.0, 0.79, 1.0, 1.0), (0.85, 0.38, 1.0, 0.79)];

pub fn is_vertical(w: u32, h: u32) -> bool {
    h as f64 > w as f64 * 1.5
}

// ───────────────────────────── Logo ─────────────────────────────

/// Logo de chaîne (Réglages → Montage → Logo).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct LogoSpec {
    pub path: String,
    /// "tl", "tr", "bl", "br".
    pub corner: String,
    /// Largeur, en fraction du petit côté du cadre.
    pub size: f64,
    /// Marge, en fraction du petit côté du cadre.
    pub margin: f64,
    pub opacity: f64,
    /// Hauteur / largeur de l'image (lue dans le fichier à l'export).
    pub aspect: f64,
}

impl Default for LogoSpec {
    fn default() -> Self {
        LogoSpec { path: String::new(), corner: "br".into(), size: 0.16, margin: 0.035, opacity: 0.9, aspect: 1.0 }
    }
}

/// Rectangle du logo (x, y, largeur, hauteur en pixels). En 9:16, le coin choisi est
/// déplacé hors des zones cachées par TikTok et Instagram.
pub fn logo_rect(w: u32, h: u32, spec: &LogoSpec) -> (i64, i64, i64, i64) {
    let short = w.min(h) as f64;
    let lw = ((spec.size.clamp(0.03, 0.6) * short).round() as i64).max(2) & !1;
    let lh = ((lw as f64 * spec.aspect.clamp(0.05, 20.0)).round() as i64).max(2) & !1;
    let m = (spec.margin.clamp(0.0, 0.3) * short).round() as i64;
    let (fw, fh) = (w as f64, h as f64);
    let right = spec.corner.ends_with('r');
    let bottom = spec.corner.starts_with('b');
    let mut x = if right { w as i64 - lw - m } else { m };
    let mut y = if bottom { h as i64 - lh - m } else { m };
    if is_vertical(w, h) {
        let (top, foot, side) = (SAFE_ZONES[0], SAFE_ZONES[1], SAFE_ZONES[2]);
        if bottom {
            y = y.min((foot.1 * fh) as i64 - lh - m);
        } else {
            y = y.max((top.3 * fh) as i64 + m);
        }
        // Colonne des boutons à droite : le logo passe à sa gauche.
        let (y0, y1) = (y as f64, (y + lh) as f64);
        if right && y1 > side.1 * fh && y0 < side.3 * fh {
            x = x.min((side.0 * fw) as i64 - lw - m);
        }
    }
    (x.max(0), y.max(0), lw, lh)
}

// ───────────────────────────── Expressions ─────────────────────────────

fn n3(v: f64) -> String {
    let s = format!("{v:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-0" {
        "0".into()
    } else {
        s.to_string()
    }
}

fn ease_expr(ease: &str, p: &str) -> String {
    match ease {
        "linear" => p.to_string(),
        "in" => format!("{p}*{p}"),
        "out" => format!("(1-(1-{p})*(1-{p}))"),
        "hold" => "0".into(),
        _ => format!("if(lt({p},0.5),2*{p}*{p},1-2*(1-{p})*(1-{p}))"),
    }
}

/// Courbe par morceaux (points triés) en expression ffmpeg de la variable `u`
/// (arbre équilibré : la profondeur reste faible même avec beaucoup de points).
pub fn curve(points: &[(f64, f64, &str)], u: &str) -> String {
    match points.len() {
        0 => "0".into(),
        1 => n3(points[0].1),
        _ => {
            if points.iter().all(|p| (p.1 - points[0].1).abs() < 1e-9) {
                return n3(points[0].1);
            }
            let last = points.len() - 1;
            fn seg(points: &[(f64, f64, &str)], i: usize, u: &str) -> String {
                let (t0, v0, e) = points[i];
                let (t1, v1, _) = points[i + 1];
                if (v1 - v0).abs() < 1e-9 || e == "hold" {
                    return n3(v0);
                }
                let d = (t1 - t0).max(1e-3);
                let p = format!("(({u}-{})/{})", n3(t0), n3(d));
                format!("({}+{}*{})", n3(v0), n3(v1 - v0), ease_expr(e, &p))
            }
            fn tree(points: &[(f64, f64, &str)], lo: usize, hi: usize, u: &str) -> String {
                if hi - lo == 1 {
                    return seg(points, lo, u);
                }
                let mid = (lo + hi) / 2;
                format!("if(lt({u},{}),{},{})", n3(points[mid].0), tree(points, lo, mid, u), tree(points, mid, hi, u))
            }
            format!(
                "if(lt({u},{}),{},if(gte({u},{}),{},{}))",
                n3(points[0].0),
                n3(points[0].1),
                n3(points[last].0),
                n3(points[last].1),
                tree(points, 0, last, u)
            )
        }
    }
}

fn prop_curve(keys: &[TfKey], f: impl Fn(&TfKey) -> f64, base: f64, u: &str) -> String {
    if keys.is_empty() {
        return n3(base);
    }
    let pts: Vec<(f64, f64, &str)> = keys.iter().map(|k| (k.t, f(k), k.ease.as_str())).collect();
    curve(&pts, u)
}

fn sorted_keys(keys: &[TfKey]) -> Vec<TfKey> {
    let mut k = keys.to_vec();
    k.sort_by(|a, b| a.t.total_cmp(&b.t));
    k
}

/// Expressions des coins de destination (perspective, sens « destination ») d'une
/// transformation d'un cadre `w`×`h` : centre (x, y), échelle s, rotation r (degrés).
fn corner_exprs(w: u32, h: u32, x: &str, y: &str, s: &str, r: &str) -> Vec<String> {
    let (cw, ch) = (w as f64 / 2.0, h as f64 / 2.0);
    let rad = format!("(({r})*PI/180)");
    let mut out = Vec::new();
    for (px, py) in [(0.0, 0.0), (w as f64, 0.0), (0.0, h as f64), (w as f64, h as f64)] {
        let (dx, dy) = (px - cw, py - ch);
        out.push(format!("{w}*({x})+({s})*({}*cos({rad})-({})*sin({rad}))", n3(dx), n3(dy)));
        out.push(format!("{h}*({y})+({s})*({}*sin({rad})+({})*cos({rad}))", n3(dx), n3(dy)));
    }
    out
}

fn perspective(w: u32, h: u32, keys: &[TfKey], base: &Tf, u: &str) -> String {
    let keys = sorted_keys(keys);
    let x = prop_curve(&keys, |k| k.x, base.x, u);
    let y = prop_curve(&keys, |k| k.y, base.y, u);
    let s = prop_curve(&keys, |k| k.s, base.s, u);
    let r = prop_curve(&keys, |k| k.r, base.r, u);
    let c = corner_exprs(w, h, &x, &y, &s, &r);
    format!(
        "perspective=x0='{}':y0='{}':x1='{}':y1='{}':x2='{}':y2='{}':x3='{}':y3='{}':sense=destination:eval=frame",
        c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]
    )
}

fn is_identity(tf: &Tf) -> bool {
    (tf.x - 0.5).abs() < 1e-6 && (tf.y - 0.5).abs() < 1e-6 && (tf.s - 1.0).abs() < 1e-6 && tf.r.abs() < 1e-6
}

// ───────────────────────────── Export ─────────────────────────────

/// Préréglages d'export du Montage.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct ExportJob {
    pub montage: Montage,
    pub output: String,
    /// "tiktok" (TikTok / Reels / Shorts), "discord" ou "original".
    pub preset: String,
    /// Images par seconde imposées (TikTok : 30 ou 60).
    pub fps: Option<f64>,
    /// Discord : taille maximale en Mo.
    pub target_mb: Option<u32>,
    /// Textes : suite d'images (ffconcat) rendue par l'interface à la taille de sortie.
    pub sequence: Option<String>,
    /// Logo de chaîne (None : pas de logo).
    pub logo: Option<LogoSpec>,
}

impl Default for ExportJob {
    fn default() -> Self {
        ExportJob { montage: Montage::default(), output: String::new(), preset: "tiktok".into(), fps: None, target_mb: None, sequence: None, logo: None }
    }
}

/// Taille, cadence et durée de la vidéo exportée (l'interface rend les textes à cette taille).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct OutputInfo {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration: f64,
}

/// Limites de durée des plateformes (secondes), signalées à l'export.
pub const PLATFORM_LIMITS: [(&str, f64); 3] = [("TikTok", 600.0), ("Instagram Reels", 180.0), ("YouTube Shorts", 180.0)];

pub fn output_info(job: &ExportJob) -> OutputInfo {
    let m = &job.montage;
    let (cw, ch) = canvas(&m.format);
    let v1 = m.v1();
    let src_fps = v1
        .iter()
        .filter_map(|i| m.source(&i.source))
        .filter(|s| s.kind != "image" && s.fps > 1.0)
        .map(|s| s.fps)
        .fold(0.0, f64::max);
    let mut fps = if m.fps > 1.0 { m.fps } else if src_fps > 1.0 { src_fps } else { 30.0 };
    fps = fps.min(60.0);
    let duration = m.duration();
    let (mut w, mut h) = (cw, ch);
    match job.preset.as_str() {
        "tiktok" => {
            fps = job.fps.unwrap_or(if fps > 45.0 { 60.0 } else { 30.0 });
        }
        "discord" => {
            let (_, _, max_h, max_fps) = export::budget(job.target_mb.unwrap_or(20), duration);
            let short = w.min(h);
            if short > max_h {
                let k = max_h as f64 / short as f64;
                w = ((w as f64 * k) as u32) & !1;
                h = ((h as f64 * k) as u32) & !1;
            }
            fps = fps.min(max_fps);
        }
        _ => {
            // Original : la définition des clips (1440p → cadre agrandi d'autant).
            let src_short = v1.iter().filter_map(|i| m.source(&i.source)).map(|s| s.width.min(s.height)).max().unwrap_or(1080);
            if src_short > 1080 {
                let k = src_short as f64 / 1080.0;
                w = ((w as f64 * k).round() as u32) & !1;
                h = ((h as f64 * k).round() as u32) & !1;
            }
        }
    }
    if let Some(f) = job.fps.filter(|f| *f > 1.0) {
        fps = f.min(60.0);
    }
    OutputInfo { width: w, height: h, fps, duration }
}

struct Graph {
    inputs: Vec<String>,
    fc: Vec<String>,
    n: usize,
    label: usize,
}

impl Graph {
    fn input(&mut self, args: Vec<String>) -> usize {
        self.inputs.extend(args);
        self.n += 1;
        self.n - 1
    }
    fn lab(&mut self, p: &str) -> String {
        self.label += 1;
        format!("{p}{}", self.label)
    }
}

fn even(v: f64) -> u32 {
    ((v.round().max(2.0)) as u32) & !1
}

/// Cadrage d'une image source `sw`×`sh` dans le cadre `w`×`h` : chaîne de filtres à
/// appliquer à un flux (étiquette `inp`) ; renvoie l'étiquette du résultat.
#[allow(clippy::too_many_arguments)]
fn frame_into(g: &mut Graph, inp: &str, sw: u32, sh: u32, w: u32, h: u32, lay: &Layout, follow: &[Point], u: &str) -> String {
    let (sw, sh) = (sw.max(2) as f64, sh.max(2) as f64);
    let (fw_, fh_) = (w as f64, h as f64);
    let same = ((sw / sh) - (fw_ / fh_)).abs() / (fw_ / fh_) < 0.02;
    let out = g.lab("fr");
    if same {
        g.fc.push(format!("[{inp}]scale={w}:{h},setsar=1[{out}]"));
        return out;
    }
    let pts: Vec<(f64, f64, &str)> = follow.iter().map(|p| (p.t, p.x, "linear")).collect();
    let pts_y: Vec<(f64, f64, &str)> = follow.iter().map(|p| (p.t, p.y, "linear")).collect();
    let follow_on = lay.follow && follow.len() >= 2;
    let zoom = lay.zoom.clamp(0.5, 4.0);
    // Position du cadre (0..1) dans l'image agrandie : centré, ou suivant l'action.
    let pos = |pts: &Vec<(f64, f64, &str)>, full: u32, keep: u32| -> String {
        if full <= keep {
            return "0".into();
        }
        let room = full - keep;
        if follow_on {
            format!("'clip(({})*{full}-{},0,{room})'", curve(pts, u), keep / 2)
        } else {
            format!("{}", room / 2)
        }
    };
    if lay.mode == "fill" {
        let k = (fw_ / sw).max(fh_ / sh) * zoom.max(1.0);
        let (ew, eh) = (even(sw * k).max(w), even(sh * k).max(h));
        g.fc.push(format!(
            "[{inp}]scale={ew}:{eh},crop={w}:{h}:{}:{},setsar=1[{out}]",
            pos(&pts, ew, w),
            pos(&pts_y, eh, h)
        ));
        return out;
    }
    // Fond : le même clip agrandi pour remplir le cadre, flouté et assombri ;
    // premier plan : le clip (légèrement agrandi) sur toute la largeur.
    let k = (fw_ / sw).min(fh_ / sh) * zoom;
    let (ew, eh) = (even(sw * k), even(sh * k));
    let (cw, ch) = (ew.min(w), eh.min(h));
    let (bgi, fgi, bg, fg) = (g.lab("bi"), g.lab("fi"), g.lab("bg"), g.lab("fg"));
    let (sw4, sh4) = (even(fw_ / 4.0), even(fh_ / 4.0));
    let sigma = 2.0 + lay.blur.clamp(0.0, 1.0) * 28.0;
    let dim = lay.dim.clamp(0.0, 1.0) * 0.5;
    g.fc.push(format!("[{inp}]split[{bgi}][{fgi}]"));
    g.fc.push(format!(
        "[{bgi}]scale={sw4}:{sh4}:force_original_aspect_ratio=increase,crop={sw4}:{sh4},gblur=sigma={},scale={w}:{h},eq=brightness=-{},setsar=1[{bg}]",
        n3(sigma),
        n3(dim)
    ));
    g.fc.push(format!("[{fgi}]scale={ew}:{eh},crop={cw}:{ch}:{}:{},setsar=1[{fg}]", pos(&pts, ew, cw), (eh - ch) / 2));
    let y = ((h - ch) as f64 / 2.0 + lay.offset * fh_).clamp(0.0, (h - ch) as f64).round() as i64;
    g.fc.push(format!("[{bg}][{fg}]overlay=x={}:y={y}[{out}]", (w - cw) / 2));
    out
}

/// Expression du volume d'une enveloppe (temps du média `u`).
fn envelope_expr(env: &[VolKey], u: &str) -> String {
    let mut e = env.to_vec();
    e.sort_by(|a, b| a.t.total_cmp(&b.t));
    let pts: Vec<(f64, f64, &str)> = e.iter().map(|k| (k.t, k.v.clamp(0.0, 4.0), "linear")).collect();
    curve(&pts, u)
}

const ANORM: &str = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";

/// Pistes qui déclenchent l'atténuation de la musique.
fn is_voice_lane(m: &Montage, name: &str) -> bool {
    if m.duck.lanes.is_empty() {
        let l = name.to_lowercase();
        ["vocal", "micro", "voix", "discord"].iter().any(|k| l.contains(k))
    } else {
        m.duck.lanes.iter().any(|x| x == name)
    }
}

/// Construit la commande ffmpeg de l'export d'un montage.
pub fn plan(job: &ExportJob) -> Result<(export::Plan, OutputInfo), String> {
    let m = &job.montage;
    if m.version > VERSION {
        return Err("Ce montage vient d'une version plus récente de Clipo.".into());
    }
    let info = output_info(job);
    let (w, h, fps) = (info.width, info.height, info.fps);
    let total = info.duration;
    if total < 0.05 {
        return Err("Le montage est vide.".into());
    }
    let mut g = Graph { inputs: vec![], fc: vec![], n: 0, label: 0 };
    let f = n3(fps);
    let vnorm = "format=yuv420p,setsar=1";
    // Flux audio par bus : voix (déclenche l'atténuation), musique, reste.
    let (mut voice, mut music, mut rest): (Vec<String>, Vec<String>, Vec<String>) = (vec![], vec![], vec![]);

    // Son d'un élément : une entrée par piste du média, coupée, réglée et placée.
    let mut add_audio = |g: &mut Graph, it: &Item, src: &Source, input: usize, lead: f64, fade_in: f64, fade_out: f64| {
        let len = it.len();
        for (j, (lane_name, stream)) in src.lanes().into_iter().enumerate() {
            let lane = if it.kind == "audio" { m.lane(it.track.trim_start_matches("A:")) } else { m.lane(&lane_name) };
            let mix = it.track_mix(j);
            let gain = (it.gain * mix.gain * lane.volume).clamp(0.0, 4.0);
            if lane.mute || gain < 1e-4 {
                continue;
            }
            let u = format!("({}+t)", n3(it.src_in));
            let mut chain = format!(
                "[{input}:a:{stream}]asetpts=PTS-STARTPTS,atrim=start={}:duration={},asetpts=PTS-STARTPTS,{ANORM}",
                n3(lead),
                n3(len)
            );
            let mutes: Vec<String> = mix
                .mutes
                .iter()
                .filter(|s| s.end > it.src_in && s.start < it.src_out && s.end - s.start > 0.01)
                .map(|s| format!("between(t,{},{})", n3((s.start - it.src_in).max(0.0)), n3(s.end - it.src_in)))
                .collect();
            if !mutes.is_empty() {
                chain.push_str(&format!(",volume=0:enable='{}'", mutes.join("+")));
            }
            if mix.env.len() >= 2 {
                chain.push_str(&format!(",volume='{}':eval=frame", envelope_expr(&mix.env, &u)));
            } else if let Some(k) = mix.env.first() {
                chain.push_str(&format!(",volume={}", n3(k.v.clamp(0.0, 4.0))));
            }
            chain.push_str(&format!(",volume={}", n3(gain)));
            let fi = fade_in.min(len / 2.0);
            let fo = fade_out.min(len / 2.0);
            if fi > 0.01 {
                chain.push_str(&format!(",afade=t=in:st=0:d={}", n3(fi)));
            }
            if fo > 0.01 {
                chain.push_str(&format!(",afade=t=out:st={}:d={}", n3(len - fo), n3(fo)));
            }
            let ms = (it.start * 1000.0).round() as i64;
            if ms > 0 {
                chain.push_str(&format!(",adelay=delays={ms}:all=1"));
            }
            let out = g.lab("a");
            g.fc.push(format!("{chain}[{out}]"));
            if it.track == "A:Musique" {
                music.push(out);
            } else if it.kind != "audio" && is_voice_lane(m, &lane_name) {
                voice.push(out);
            } else {
                rest.push(out);
            }
        }
    };

    // ── V1 : morceaux à la suite, trous en noir, transitions par xfade.
    let v1 = m.v1();
    let trans_after = |id: &str| m.transitions.iter().find(|t| t.after == id && t.dur > 0.01);
    let mut acc: Option<(String, f64)> = None; // (étiquette, durée)
    let mut cursor = 0.0;
    let mut prev_end_trans: f64 = 0.0;
    for (k, it) in v1.iter().enumerate() {
        let src = m.source(&it.source).ok_or_else(|| format!("Média introuvable pour « {} ».", it.id))?;
        let start = it.start.max(cursor);
        let skip = start - it.start;
        let len = it.len() - skip;
        if len < 0.02 {
            continue;
        }
        let src_in = it.src_in + skip;
        // Trou avant ce morceau : noir.
        if start - cursor > 0.01 {
            let gl = g.lab("gap");
            g.fc.push(format!("color=c=black:s={w}x{h}:r={f}:d={},{vnorm}[{gl}]", n3(start - cursor)));
            acc = Some(match acc {
                None => (gl, start - cursor),
                Some((a, d)) => {
                    let o = g.lab("cat");
                    g.fc.push(format!("[{a}][{gl}]concat=n=2:v=1:a=0[{o}]"));
                    (o, d + start - cursor)
                }
            });
            prev_end_trans = 0.0;
        }
        let next = v1.get(k + 1).filter(|n| n.start - (start + len) < 0.02);
        let tr_next = next.and_then(|_| trans_after(&it.id)).map(|t| t.dur.min(len).min(next.unwrap().len()));
        let pre = prev_end_trans / 2.0;
        let post = tr_next.unwrap_or(0.0) / 2.0;
        let (avail_pre, avail_post) = if src.kind == "image" {
            (pre, post)
        } else {
            (pre.min(src_in), post.min((src.duration - it.src_out).max(0.0)))
        };
        let seg_len = len + pre + post;
        let idx = if src.kind == "image" {
            g.input(vec!["-loop".into(), "1".into(), "-framerate".into(), f.clone(), "-t".into(), n3(seg_len), "-i".into(), src.path.clone()])
        } else {
            g.input(vec![
                "-ss".into(),
                n3(src_in - avail_pre),
                "-t".into(),
                n3(len + avail_pre + avail_post),
                "-i".into(),
                src.path.clone(),
            ])
        };
        // Temps du média de chaque image du segment.
        let base = src_in - pre;
        let mut head = format!("[{idx}:v:0]setpts=PTS-STARTPTS,fps={f}");
        if src.kind != "image" && (pre - avail_pre > 0.01 || post - avail_post > 0.01) {
            // Pas d'images au-delà du bord : image figée pendant la transition.
            head.push_str(&format!(
                ",tpad=start_mode=clone:start_duration={}:stop_mode=clone:stop_duration={}",
                n3(pre - avail_pre),
                n3(post - avail_post)
            ));
        }
        head.push_str(&format!(",trim=duration={},setpts=PTS-STARTPTS", n3(seg_len)));
        let hl = g.lab("src");
        g.fc.push(format!("{head}[{hl}]"));
        let u_t = format!("({}+t)", n3(base));
        let mut cur = frame_into(&mut g, &hl, src.width, src.height, w, h, &m.layout, &it.follow, &u_t);
        if !it.keys.is_empty() || !is_identity(&it.tf) {
            let u_n = format!("({}+in/{f})", n3(base));
            let o = g.lab("zm");
            g.fc.push(format!("[{cur}]{}[{o}]", perspective(w, h, &it.keys, &it.tf, &u_n)));
            cur = o;
        }
        let seg = g.lab("seg");
        g.fc.push(format!("[{cur}]{vnorm}[{seg}]"));
        acc = Some(match acc {
            None => (seg, seg_len),
            Some((a, d)) if prev_end_trans > 0.01 => {
                let tr = m
                    .transitions
                    .iter()
                    .find(|t| v1.get(k.wrapping_sub(1)).map(|p| p.id == t.after).unwrap_or(false))
                    .map(|t| t.kind.clone())
                    .unwrap_or_else(|| "fade".into());
                let kind = if TRANSITIONS.contains(&tr.as_str()) { tr } else { "fade".into() };
                let o = g.lab("xf");
                g.fc.push(format!(
                    "[{a}][{seg}]xfade=transition={kind}:duration={}:offset={}[{o}]",
                    n3(prev_end_trans),
                    n3(d - prev_end_trans)
                ));
                (o, d + seg_len - prev_end_trans)
            }
            Some((a, d)) => {
                let o = g.lab("cat");
                g.fc.push(format!("[{a}][{seg}]concat=n=2:v=1:a=0[{o}]"));
                (o, d + seg_len)
            }
        });
        if src.kind != "image" {
            add_audio(&mut g, &Item { src_in, start, src_out: src_in + len, ..(*it).clone() }, src, idx, avail_pre, it.fade_in.max(pre), it.fade_out.max(post));
        }
        prev_end_trans = tr_next.unwrap_or(0.0);
        cursor = start + len;
    }
    // Fond noir jusqu'à la fin (calques ou sons après le dernier clip).
    let mut vlabel = match acc {
        Some((a, d)) if d + 0.01 >= total => a,
        Some((a, d)) => {
            let gl = g.lab("gap");
            g.fc.push(format!("color=c=black:s={w}x{h}:r={f}:d={},{vnorm}[{gl}]", n3(total - d)));
            let o = g.lab("cat");
            g.fc.push(format!("[{a}][{gl}]concat=n=2:v=1:a=0[{o}]"));
            o
        }
        None => {
            let gl = g.lab("gap");
            g.fc.push(format!("color=c=black:s={w}x{h}:r={f}:d={},{vnorm}[{gl}]", n3(total)));
            gl
        }
    };

    // ── Calques (V2, V3…) : images, stickers et vidéos, du plus bas au plus haut.
    let mut layers: Vec<&Item> = m
        .items
        .iter()
        .filter(|i| i.is_visual() && i.track != "V1" && !i.is_empty() && (i.kind == "image" || i.kind == "video" || i.kind == "clip"))
        .collect();
    let tnum = |t: &str| t.trim_start_matches('V').parse::<u32>().unwrap_or(2);
    layers.sort_by(|a, b| tnum(&a.track).cmp(&tnum(&b.track)).then(a.start.total_cmp(&b.start)));
    for it in layers {
        let Some(src) = m.source(&it.source) else { continue };
        let len = it.len();
        let gif = src.path.to_lowercase().ends_with(".gif");
        let idx = if src.kind == "image" && gif {
            g.input(vec!["-ignore_loop".into(), "0".into(), "-t".into(), n3(len), "-i".into(), src.path.clone()])
        } else if src.kind == "image" {
            g.input(vec!["-loop".into(), "1".into(), "-framerate".into(), f.clone(), "-t".into(), n3(len), "-i".into(), src.path.clone()])
        } else {
            g.input(vec!["-ss".into(), n3(it.src_in), "-t".into(), n3(len), "-i".into(), src.path.clone()])
        };
        let bw = even(it.w.clamp(0.01, 4.0) * w as f64);
        let aspect = if src.width > 0 { src.height as f64 / src.width as f64 } else { 1.0 };
        let bh = even(bw as f64 * aspect);
        let keys = sorted_keys(&it.keys);
        let mut chain = format!("[{idx}:v:0]setpts=PTS-STARTPTS,fps={f},scale={bw}:{bh},format=rgba");
        let o_varies = keys.iter().any(|k| (k.o - keys[0].o).abs() > 1e-6);
        if o_varies {
            let o = prop_curve(&keys, |k| k.o, it.tf.o, &format!("({}+T)", n3(it.src_in)));
            chain.push_str(&format!(",geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip({o},0,1)'"));
        } else {
            let o = keys.first().map(|k| k.o).unwrap_or(it.tf.o);
            if o < 0.999 {
                chain.push_str(&format!(",colorchannelmixer=aa={}", n3(o.clamp(0.0, 1.0))));
            }
        }
        let first = keys.first().cloned().unwrap_or(TfKey { x: it.tf.x, y: it.tf.y, s: it.tf.s, r: it.tf.r, o: it.tf.o, ..TfKey::default() });
        let s_const = keys.iter().all(|k| (k.s - first.s).abs() < 1e-6);
        let r_zero = keys.iter().all(|k| k.r.abs() < 1e-6) && (keys.is_empty() && it.tf.r.abs() < 1e-6 || !keys.is_empty());
        let (x, y);
        if s_const && r_zero {
            // Déplacement seul : mise à l'échelle une fois, position par image.
            let (sw, sh) = (even(bw as f64 * first.s), even(bh as f64 * first.s));
            chain.push_str(&format!(",scale={sw}:{sh}"));
            let u = format!("({}+t-{})", n3(it.src_in), n3(it.start));
            x = format!("'{}*({})-{}'", w, prop_curve(&keys, |k| k.x, it.tf.x, &u), sw / 2);
            y = format!("'{}*({})-{}'", h, prop_curve(&keys, |k| k.y, it.tf.y, &u), sh / 2);
        } else {
            let u = format!("({}+in/{f})", n3(it.src_in));
            chain.push_str(&format!(",pad={w}:{h}:{}:{}:color=black@0,format=yuva420p,", (w - bw) / 2, (h - bh) / 2));
            chain.push_str(&perspective(w, h, &keys, &it.tf, &u));
            x = "0".into();
            y = "0".into();
        }
        chain.push_str(&format!(",setpts=PTS+{}/TB", n3(it.start)));
        let ll = g.lab("ly");
        g.fc.push(format!("{chain}[{ll}]"));
        let o = g.lab("ov");
        g.fc.push(format!(
            "[{vlabel}][{ll}]overlay=x={x}:y={y}:eof_action=pass:enable='between(t,{},{})'[{o}]",
            n3(it.start),
            n3(it.end())
        ));
        vlabel = o;
        if src.kind != "image" {
            add_audio(&mut g, it, src, idx, 0.0, it.fade_in, it.fade_out);
        }
    }

    // ── Sons ajoutés (musique, effets).
    for it in m.items.iter().filter(|i| i.track.starts_with("A:") && !i.is_empty()) {
        let Some(src) = m.source(&it.source) else { continue };
        let idx = g.input(vec!["-ss".into(), n3(it.src_in), "-t".into(), n3(it.len()), "-i".into(), src.path.clone()]);
        add_audio(&mut g, it, src, idx, 0.0, it.fade_in, it.fade_out);
    }

    // ── Textes (rendus par l'interface) puis logo, par-dessus tout.
    if let Some(seq) = &job.sequence {
        let idx = g.input(vec!["-f".into(), "concat".into(), "-safe".into(), "0".into(), "-i".into(), seq.clone()]);
        let o = g.lab("tx");
        g.fc.push(format!("[{idx}:v:0]format=rgba,scale={w}:{h}[sq{o}];[{vlabel}][sq{o}]overlay=0:0:eof_action=pass:format=auto[{o}]"));
        vlabel = o;
    }
    if let Some(spec) = logo_for(job) {
        let idx = g.input(vec!["-loop".into(), "1".into(), "-i".into(), spec.path.clone()]);
        let (x, y, lw, lh) = logo_rect(w, h, &spec);
        let o = g.lab("lg");
        g.fc.push(format!(
            "[{idx}:v:0]scale={lw}:{lh},format=rgba,colorchannelmixer=aa={}[im{o}];[{vlabel}][im{o}]overlay=x={x}:y={y}:shortest=1[{o}]",
            n3(spec.opacity.clamp(0.05, 1.0))
        ));
        vlabel = o;
    }
    let vout = g.lab("vout");
    g.fc.push(format!("[{vlabel}]format=yuv420p,trim=duration={}[{vout}]", n3(total)));

    // ── Mixage : voix, musique atténuée quand quelqu'un parle, reste.
    let rate = if job.preset == "tiktok" { 44100 } else { 48000 };
    let bus = |g: &mut Graph, list: &[String]| -> Option<String> {
        match list.len() {
            0 => None,
            1 => Some(list[0].clone()),
            n => {
                let o = g.lab("bus");
                let ins: String = list.iter().map(|l| format!("[{l}]")).collect();
                g.fc.push(format!("{ins}amix=inputs={n}:normalize=0:duration=longest[{o}]"));
                Some(o)
            }
        }
    };
    let voice_bus = bus(&mut g, &voice);
    let music_bus = bus(&mut g, &music);
    let rest_bus = bus(&mut g, &rest);
    let mut finals: Vec<String> = vec![];
    match (voice_bus, music_bus) {
        (Some(v), Some(mu)) if m.duck.on => {
            let (v1l, sc, du) = (g.lab("vo"), g.lab("sc"), g.lab("duck"));
            let a = m.duck.amount.clamp(0.0, 1.0);
            g.fc.push(format!("[{v}]asplit=2[{v1l}][{sc}]"));
            g.fc.push(format!(
                "[{mu}][{sc}]sidechaincompress=threshold=0.02:ratio={}:attack=15:release=400:makeup=1[{du}]",
                n3(1.0 + a * 19.0)
            ));
            finals.push(v1l);
            finals.push(du);
        }
        (v, mu) => {
            finals.extend(v);
            finals.extend(mu);
        }
    }
    finals.extend(rest_bus);
    let aout = g.lab("aout");
    let tail = format!("alimiter=limit=0.97,aresample={rate},apad,atrim=duration={}[{aout}]", n3(total));
    match finals.len() {
        0 => g.fc.push(format!("anullsrc=r={rate}:cl=stereo,atrim=duration={}[{aout}]", n3(total))),
        1 => g.fc.push(format!("[{}]{tail}", finals[0])),
        n => {
            let ins: String = finals.iter().map(|l| format!("[{l}]")).collect();
            g.fc.push(format!("{ins}amix=inputs={n}:normalize=0:duration=longest,{tail}"));
        }
    }

    let mut args: Vec<String> = vec!["-y".into()];
    args.extend(g.inputs);
    args.extend(["-filter_complex".into(), g.fc.join(";"), "-map".into(), format!("[{vout}]")]);
    let sv = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<String>>();
    let r = vec!["-r".to_string(), n3(fps)];
    let (video, audio, two_pass) = match job.preset.as_str() {
        "discord" => {
            let (vk, ak, _, _) = export::budget(job.target_mb.unwrap_or(20), total);
            (
                [sv(&["-c:v", "libx264", "-preset", "medium", "-pix_fmt", "yuv420p", "-b:v"]), vec![format!("{vk}k")], r].concat(),
                [sv(&["-c:a", "aac", "-b:a"]), vec![format!("{ak}k")]].concat(),
                true,
            )
        }
        "tiktok" => (
            [sv(&["-c:v", "libx264", "-preset", "medium", "-crf", "19", "-profile:v", "high", "-pix_fmt", "yuv420p"]), r].concat(),
            sv(&["-c:a", "aac", "-b:a", "192k", "-ar", "44100"]),
            false,
        ),
        _ => (
            [sv(&["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"]), r].concat(),
            sv(&["-c:a", "aac", "-b:a", "192k"]),
            false,
        ),
    };
    // Le son est pris dans [aout] (la sélection se fait au lancement, comme dans export.rs).
    let mut a = vec!["-map".to_string(), format!("[{aout}]")];
    a.extend(audio);
    Ok((export::Plan { args, video, audio: a, two_pass, duration: total }, info))
}

/// Logo à appliquer : choix du montage (masqué, autre coin) par-dessus le réglage général.
fn logo_for(job: &ExportJob) -> Option<LogoSpec> {
    let mut spec = job.logo.clone()?;
    if spec.path.is_empty() || job.montage.logo.show == Some(false) {
        return None;
    }
    if let Some(c) = &job.montage.logo.corner {
        if ["tl", "tr", "bl", "br"].contains(&c.as_str()) {
            spec.corner = c.clone();
        }
    }
    Some(spec)
}

/// Ajoute le logo de chaîne à un export de la Retouche rapide (case « Ajouter mon logo »),
/// sans rien changer d'autre à sa commande. `w`×`h` : taille de la vidéo exportée.
pub fn add_logo(plan: &mut export::Plan, spec: &LogoSpec, w: u32, h: u32) {
    let Some(fpos) = plan.args.iter().position(|a| a == "-filter_complex") else { return };
    let Some(mpos) = plan.args.iter().position(|a| a == "-map") else { return };
    let n = plan.args[..fpos].iter().filter(|a| *a == "-i").count();
    let label = plan.args[mpos + 1].trim_matches(|c| c == '[' || c == ']').to_string();
    let (x, y, lw, lh) = logo_rect(w, h, spec);
    let fc = format!(
        "{};[{n}:v:0]scale={lw}:{lh},format=rgba,colorchannelmixer=aa={}[logo_im];[{label}][logo_im]overlay=x={x}:y={y}:shortest=1[logo_out]",
        plan.args[fpos + 1],
        n3(spec.opacity.clamp(0.05, 1.0))
    );
    plan.args[fpos + 1] = fc;
    plan.args[mpos + 1] = "[logo_out]".into();
    let logo_in = ["-loop".to_string(), "1".into(), "-i".into(), spec.path.clone()];
    plan.args.splice(fpos..fpos, logo_in);
}

/// Taille de la vidéo produite par un export de la Retouche rapide (même calcul que `export::plan`).
pub fn retouche_size(p: &export::Project, main: &ffmpeg::MediaInfo) -> (u32, u32) {
    let (mut w, mut h) = (main.width & !1, main.height & !1);
    if let Some(mb) = p.target_mb {
        let planned: f64 = p.pieces.iter().map(|x| (x.end - x.start).max(0.0)).sum();
        let (_, _, max_h, _) = export::budget(mb, planned);
        if h > max_h {
            w = ((w as f64 * max_h as f64 / h as f64) as u32) & !1;
            h = max_h;
        }
    }
    (w, h)
}

/// Lit le rapport hauteur/largeur du logo.
pub fn with_logo_aspect(ffmpeg_path: &Path, mut spec: LogoSpec) -> LogoSpec {
    if let Ok(i) = ffmpeg::probe(ffmpeg_path, Path::new(&spec.path)) {
        if i.width > 0 {
            spec.aspect = i.height as f64 / i.width as f64;
        }
    }
    spec
}

/// Lance une commande préparée (une ou deux passes) ; `plan.audio` commence par la
/// sélection du son (`-map [étiquette]`).
pub fn run_plan(ffmpeg_path: &Path, plan: &export::Plan, output: &str, log: &Path, progress: &dyn Fn(f64)) -> Result<PathBuf, String> {
    let out = PathBuf::from(output);
    if let Some(d) = out.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let base = |extra: &[String]| -> Vec<String> {
        let mut v = plan.args.clone();
        v.extend(plan.video.iter().cloned());
        v.extend(extra.iter().cloned());
        v
    };
    let total = n3(plan.duration);
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<String>>();
    let result = if plan.two_pass {
        let stats = log.with_extension("passe").to_string_lossy().into_owned();
        let mut first = base(&s(&["-pass", "1", "-passlogfile", &stats]));
        // Le son est décodé mais jeté : le graphe n'a pas de sortie inutilisée.
        first.extend(plan.audio[..2].iter().cloned());
        first.extend(s(&["-c:a", "pcm_s16le", "-t", &total, "-f", "null", "-"]));
        let r = export::run_pass(ffmpeg_path, &first, log, plan.duration, &|x| progress(x * 0.45)).and_then(|_| {
            let mut second = base(&s(&["-pass", "2", "-passlogfile", &stats]));
            second.extend(plan.audio.iter().cloned());
            second.extend(s(&["-movflags", "+faststart", "-t", &total, output]));
            export::run_pass(ffmpeg_path, &second, log, plan.duration, &|x| progress(0.45 + x * 0.55))
        });
        for suffix in ["-0.log", "-0.log.mbtree", "-0.log.temp", "-0.log.mbtree.temp"] {
            let _ = std::fs::remove_file(format!("{stats}{suffix}"));
        }
        r
    } else {
        let mut one = base(&[]);
        one.extend(plan.audio.iter().cloned());
        one.extend(s(&["-movflags", "+faststart", "-t", &total, output]));
        export::run_pass(ffmpeg_path, &one, log, plan.duration, progress)
    };
    if let Err(e) = result {
        let _ = std::fs::remove_file(&out);
        return Err(e);
    }
    progress(1.0);
    Ok(out)
}

/// Lance l'export d'un montage et rapporte la progression (0..1).
pub fn run(ffmpeg_path: &Path, job: &ExportJob, log: &Path, progress: &dyn Fn(f64)) -> Result<PathBuf, String> {
    let missing = job.montage.missing();
    if let Some(s) = missing.first().and_then(|id| job.montage.source(id)) {
        return Err(format!("Fichier introuvable : {}\nRetrouvez-le depuis le montage avant d'exporter.", s.path));
    }
    let mut job = job.clone();
    if let Some(l) = job.logo.take() {
        job.logo = Some(with_logo_aspect(ffmpeg_path, l));
    }
    let (plan, _) = plan(&job)?;
    run_plan(ffmpeg_path, &plan, &job.output, log, progress)
}

/// Export de la Retouche rapide avec le logo de chaîne : même commande que `export::run`,
/// logo superposé en dernier.
pub fn run_retouche_with_logo(ffmpeg_path: &Path, p: &export::Project, logo: &LogoSpec, log: &Path, progress: &dyn Fn(f64)) -> Result<PathBuf, String> {
    let main = ffmpeg::probe(ffmpeg_path, Path::new(&p.main))?;
    let mut plan = export::plan(p, &|f| ffmpeg::probe(ffmpeg_path, Path::new(f)))?;
    let (w, h) = retouche_size(p, &main);
    add_logo(&mut plan, &with_logo_aspect(ffmpeg_path, logo.clone()), w, h);
    let mut audio = vec!["-map".to_string(), "[ac]".to_string()];
    audio.extend(plan.audio.iter().cloned());
    plan.audio = audio;
    run_plan(ffmpeg_path, &plan, &p.output, log, progress)
}

// ───────────────────────────── Création ─────────────────────────────

/// Clip à ajouter à un montage : son analyse et sa retouche rapide éventuelle.
#[derive(Clone, Debug, Default)]
pub struct Seed {
    pub path: String,
    pub name: String,
    pub info: ffmpeg::MediaInfo,
    pub tracks: Vec<String>,
    pub mix_first: bool,
    /// Projet de la Retouche rapide (project.json), s'il existe.
    pub project: Option<serde_json::Value>,
}

fn new_id(prefix: &str, n: &mut u32) -> String {
    *n += 1;
    format!("{prefix}{n}")
}

/// Identifiant libre pour un nouvel élément ou une nouvelle source.
fn fresh(m: &Montage, prefix: &str) -> u32 {
    let ids = m.sources.iter().map(|s| s.id.as_str()).chain(m.items.iter().map(|i| i.id.as_str()));
    ids.filter_map(|id| id.strip_prefix(prefix).and_then(|n| n.parse::<u32>().ok())).max().unwrap_or(0)
}

fn source_for(m: &mut Montage, path: &str, make: impl FnOnce(String) -> Source) -> String {
    if let Some(s) = m.sources.iter().find(|s| s.path == path) {
        return s.id.clone();
    }
    let mut n = fresh(m, "s");
    let id = new_id("s", &mut n);
    m.sources.push(make(id.clone()));
    id
}

fn num(v: &serde_json::Value, k: &str) -> Option<f64> {
    v.get(k).and_then(|x| x.as_f64())
}

/// Ajoute des clips à la suite (fin de V1), dans l'ordre donné. Les retouches rapides
/// (coupes, volumes par piste, passages muets, vidéos insérées, textes et images) sont
/// reprises ; les clips et leurs retouches ne sont pas modifiés.
pub fn append_clips(m: &mut Montage, seeds: &[Seed]) {
    let mut at = m.v1().last().map(|i| i.end()).unwrap_or(0.0);
    let mut n = fresh(m, "i");
    for seed in seeds {
        let sid = source_for(m, &seed.path, |id| Source {
            id,
            kind: "clip".into(),
            path: seed.path.clone(),
            name: seed.name.clone(),
            duration: seed.info.duration,
            width: seed.info.width,
            height: seed.info.height,
            fps: seed.info.fps,
            tracks: seed.tracks.clone(),
            mix_first: seed.mix_first,
            audio_streams: seed.info.audio_streams,
        });
        let lanes = m.source(&sid).map(|s| s.lanes().len()).unwrap_or(0);
        let p = seed.project.as_ref();
        let volumes: Vec<f64> = p
            .and_then(|p| p.get("volumes")).and_then(|v| v.as_array())
            .map(|a| a.iter().map(|x| x.as_f64().unwrap_or(1.0)).collect())
            .unwrap_or_default();
        let mutes: Vec<(usize, f64, f64)> = p
            .and_then(|p| p.get("mutes")).and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| Some((x.get("track")?.as_u64()? as usize, num(x, "start")?, num(x, "end")?)))
                    .collect()
            })
            .unwrap_or_default();
        let mix = |j: usize| TrackMix {
            gain: volumes.get(j).copied().unwrap_or(1.0).clamp(0.0, 4.0),
            env: vec![],
            mutes: mutes.iter().filter(|m| m.0 == j).map(|m| Span { start: m.1, end: m.2 }).collect(),
        };
        let pieces: Vec<serde_json::Value> = p
            .and_then(|p| p.get("pieces")).and_then(|v| v.as_array()).cloned()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| vec![serde_json::json!({ "start": 0.0, "end": seed.info.duration })]);
        let clip_start = at;
        for piece in pieces {
            let (Some(s), Some(e)) = (num(&piece, "start"), num(&piece, "end")) else { continue };
            if e - s < 0.05 {
                continue;
            }
            let src = piece.get("src").and_then(|x| x.as_str()).filter(|x| !x.is_empty());
            let item = match src {
                None => Item {
                    id: new_id("i", &mut n),
                    kind: "clip".into(),
                    source: sid.clone(),
                    start: at,
                    src_in: s,
                    src_out: e.min(if seed.info.duration > 0.0 { seed.info.duration } else { e }),
                    tracks: (0..lanes).map(mix).collect(),
                    ..Item::default()
                },
                Some(ext) => {
                    let image = export::is_image(ext);
                    let ext_id = source_for(m, ext, |id| Source {
                        id,
                        kind: if image { "image".into() } else { "video".into() },
                        path: ext.into(),
                        name: Path::new(ext).file_stem().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default(),
                        duration: num(&piece, "dur").unwrap_or(e),
                        audio_streams: u32::from(!image),
                        ..Source::default()
                    });
                    let vol = num(&piece, "volume").unwrap_or(1.0);
                    Item {
                        id: new_id("i", &mut n),
                        kind: if image { "image".into() } else { "video".into() },
                        source: ext_id,
                        start: at,
                        src_in: if image { 0.0 } else { s },
                        src_out: if image { e - s } else { e },
                        gain: vol.clamp(0.0, 4.0),
                        tracks: vec![TrackMix::default()],
                        ..Item::default()
                    }
                }
            };
            at = item.end();
            m.items.push(item);
        }
        // Textes et images de la retouche : calques sur V2, au même instant.
        if let Some(ovs) = p.and_then(|p| p.get("overlays")).and_then(|v| v.as_array()) {
            for o in ovs {
                let (Some(s), Some(e)) = (num(o, "start"), num(o, "end")) else { continue };
                if e - s < 0.05 {
                    continue;
                }
                let tf = Tf { x: num(o, "x").unwrap_or(0.5), y: num(o, "y").unwrap_or(0.5), ..Tf::default() };
                match o.get("type").and_then(|x| x.as_str()) {
                    Some("text") => m.items.push(Item {
                        id: new_id("i", &mut n),
                        kind: "text".into(),
                        track: "V2".into(),
                        start: clip_start + s,
                        src_in: 0.0,
                        src_out: e - s,
                        text: o.get("text").and_then(|x| x.as_str()).unwrap_or("").into(),
                        style: o.get("style").cloned().unwrap_or(serde_json::Value::Null),
                        tf,
                        ..Item::default()
                    }),
                    Some("image") => {
                        let Some(path) = o.get("src").and_then(|x| x.as_str()) else { continue };
                        let iid = source_for(m, path, |id| Source {
                            id,
                            kind: "image".into(),
                            path: path.into(),
                            name: Path::new(path).file_stem().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default(),
                            ..Source::default()
                        });
                        m.items.push(Item {
                            id: new_id("i", &mut n),
                            kind: "image".into(),
                            track: "V2".into(),
                            source: iid,
                            start: clip_start + s,
                            src_in: 0.0,
                            src_out: e - s,
                            w: num(o, "w").unwrap_or(0.3),
                            tf,
                            ..Item::default()
                        });
                    }
                    _ => {}
                }
            }
        }
    }
}

/// Nouveau montage avec ces clips à la suite.
pub fn from_clips(id: &str, name: &str, format: &str, now_ms: u64, seeds: &[Seed]) -> Montage {
    let mut m = Montage { id: id.into(), name: name.into(), format: format.into(), created_ms: now_ms, modified_ms: now_ms, ..Montage::default() };
    append_clips(&mut m, seeds);
    m
}

// ───────────────────────────── Rangement ─────────────────────────────

pub fn dir(clips_dir: &Path) -> PathBuf {
    clips_dir.join(".clipo").join("montages")
}

fn file(clips_dir: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Identifiant de montage invalide.".into());
    }
    Ok(dir(clips_dir).join(format!("{id}.json")))
}

pub fn new_montage_id(now_ms: u64) -> String {
    let r: u32 = (std::process::id() ^ (now_ms as u32).rotate_left(7)) % 1_000_000;
    format!("m{now_ms}{r:06}")
}

/// Résumé d'un montage pour la page « Montages ».
#[derive(Serialize, Clone, Debug)]
pub struct Summary {
    pub id: String,
    pub name: String,
    pub duration: f64,
    pub modified_ms: u64,
    pub format: String,
    /// Vignette : celle du premier clip.
    pub thumb: Option<String>,
    pub clips: usize,
    pub missing: usize,
}

pub fn load(clips_dir: &Path, id: &str) -> Result<Montage, String> {
    let text = std::fs::read_to_string(file(clips_dir, id)?).map_err(|e| format!("Montage illisible : {e}"))?;
    parse(&text)
}

pub fn parse(text: &str) -> Result<Montage, String> {
    let m: Montage = serde_json::from_str(text).map_err(|e| format!("Montage illisible : {e}"))?;
    if m.version > VERSION {
        return Err("Ce montage vient d'une version plus récente de Clipo : mettez Clipo à jour.".into());
    }
    Ok(m)
}

/// Enregistre le texte JSON tel quel (l'interface y garde aussi ses propres champs),
/// après avoir vérifié qu'il se relit.
pub fn save_json(clips_dir: &Path, json: &str) -> Result<Montage, String> {
    let m = parse(json)?;
    let path = file(clips_dir, &m.id)?;
    std::fs::create_dir_all(dir(clips_dir)).map_err(|e| e.to_string())?;
    // Écriture dans un fichier voisin puis remplacement : jamais de montage à moitié écrit.
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| format!("Enregistrement impossible : {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Enregistrement impossible : {e}"))?;
    Ok(m)
}

pub fn save(clips_dir: &Path, m: &Montage) -> Result<(), String> {
    save_json(clips_dir, &serde_json::to_string_pretty(m).map_err(|e| e.to_string())?).map(|_| ())
}

pub fn summary(m: &Montage) -> Summary {
    let v1 = m.v1();
    let thumb = v1
        .iter()
        .filter_map(|i| m.source(&i.source))
        .find(|s| s.kind == "clip" || s.kind == "video")
        .map(|s| crate::clip::sidecar_dir(Path::new(&s.path)).join("thumb.jpg"))
        .filter(|p| p.exists())
        .map(|p| p.to_string_lossy().into_owned());
    Summary {
        id: m.id.clone(),
        name: m.name.clone(),
        duration: m.duration(),
        modified_ms: m.modified_ms,
        format: m.format.clone(),
        thumb,
        clips: v1.len(),
        missing: m.missing().len(),
    }
}

/// Montages du dossier des clips, du plus récemment modifié au plus ancien.
pub fn list(clips_dir: &Path) -> Vec<Summary> {
    let Ok(rd) = std::fs::read_dir(dir(clips_dir)) else { return vec![] };
    let mut v: Vec<Summary> = rd
        .flatten()
        .filter(|e| e.path().extension().map(|x| x == "json").unwrap_or(false))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|t| parse(&t).ok())
        .map(|m| summary(&m))
        .collect();
    v.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    v
}

pub fn delete(clips_dir: &Path, id: &str) -> Result<(), String> {
    std::fs::remove_file(file(clips_dir, id)?).map_err(|e| format!("Suppression impossible : {e}"))
}

pub fn duplicate(clips_dir: &Path, id: &str, now_ms: u64) -> Result<Montage, String> {
    let mut m = load(clips_dir, id)?;
    m.id = new_montage_id(now_ms);
    m.name = format!("{} (copie)", m.name);
    m.created_ms = now_ms;
    m.modified_ms = now_ms;
    save(clips_dir, &m)?;
    Ok(m)
}

/// Fichiers portant ce nom dans les dossiers donnés (clip déplacé : proposition de le retrouver).
pub fn find_by_name(name: &str, dirs: &[PathBuf]) -> Vec<String> {
    let mut found = Vec::new();
    for d in dirs {
        let mut files = Vec::new();
        scan(d, 4, &mut files);
        for f in files {
            if f.file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case(name)).unwrap_or(false) {
                found.push(f.to_string_lossy().into_owned());
            }
        }
    }
    found.sort();
    found.dedup();
    found
}

fn scan(dir: &Path, depth: u32, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            let hidden = p.file_name().map(|n| n.to_string_lossy().starts_with('.')).unwrap_or(true);
            if depth > 0 && !hidden {
                scan(&p, depth - 1, out);
            }
        } else {
            out.push(p);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clip_src(id: &str, path: &str, dur: f64) -> Source {
        Source {
            id: id.into(),
            kind: "clip".into(),
            path: path.into(),
            name: path.into(),
            duration: dur,
            width: 2560,
            height: 1440,
            fps: 60.0,
            tracks: vec!["Jeu".into(), "Vocal".into(), "Micro".into(), "Soundboard".into()],
            mix_first: true,
            audio_streams: 5,
        }
    }

    fn piece(id: &str, src: &str, start: f64, a: f64, b: f64) -> Item {
        Item { id: id.into(), source: src.into(), start, src_in: a, src_out: b, tracks: vec![TrackMix::default(); 4], ..Item::default() }
    }

    fn base() -> Montage {
        Montage {
            id: "m1".into(),
            sources: vec![clip_src("s1", "a.mp4", 30.0), clip_src("s2", "b.mp4", 20.0)],
            items: vec![piece("i1", "s1", 0.0, 2.0, 7.0), piece("i2", "s2", 5.0, 0.0, 4.0)],
            ..Montage::default()
        }
    }

    fn fc(plan: &export::Plan) -> String {
        plan.args[plan.args.iter().position(|a| a == "-filter_complex").unwrap() + 1].clone()
    }

    fn job(m: Montage, preset: &str) -> ExportJob {
        ExportJob { montage: m, output: "o.mp4".into(), preset: preset.into(), ..ExportJob::default() }
    }

    #[test]
    fn transitions_use_handles_and_keep_duration() {
        let mut m = base();
        m.transitions.push(Transition { after: "i1".into(), kind: "fadeblack".into(), dur: 1.0 });
        let (plan, info) = super::plan(&job(m, "original")).unwrap();
        let f = fc(&plan);
        assert!((plan.duration - 9.0).abs() < 1e-9, "la durée ne change pas : {}", plan.duration);
        assert_eq!((info.width, info.height), (2560, 1440), "Original : définition des clips");
        // Morceau 1 : 0,5 s d'images après sa fin ; morceau 2 : aucune image avant 0, image figée.
        assert!(plan.args.windows(4).any(|w| w == ["-ss", "2", "-t", "5.5"]), "{:?}", plan.args);
        assert!(plan.args.windows(4).any(|w| w == ["-ss", "0", "-t", "4"]), "{:?}", plan.args);
        assert!(f.contains("tpad=start_mode=clone:start_duration=0.5:stop_mode=clone:stop_duration=0"), "{f}");
        assert!(f.contains("xfade=transition=fadeblack:duration=1:offset=4.5"), "{f}");
        // Son : court fondu automatique de part et d'autre de la coupe.
        assert!(f.contains("afade=t=out:st=4.5:d=0.5"), "{f}");
        assert!(f.contains("afade=t=in:st=0:d=0.5"), "{f}");
        assert!(f.contains("adelay=delays=5000:all=1"), "deuxième morceau placé à 5 s");
    }

    #[test]
    fn gaps_are_black_and_unknown_transition_falls_back() {
        let mut m = base();
        m.items[1].start = 7.0;
        m.transitions.push(Transition { after: "i1".into(), kind: "n'importe".into(), dur: 1.0 });
        let (plan, _) = super::plan(&job(m, "original")).unwrap();
        let f = fc(&plan);
        assert!(f.contains("color=c=black:s=2560x1440:r=60:d=2"), "{f}");
        assert!(!f.contains("xfade"), "pas de transition au-dessus d'un trou");
        assert!((plan.duration - 11.0).abs() < 1e-9);
    }

    #[test]
    fn volume_envelopes_mutes_fades_and_lanes() {
        let mut m = base();
        m.items[0].tracks[1] = TrackMix {
            gain: 0.8,
            env: vec![VolKey { t: 3.0, v: 1.0 }, VolKey { t: 3.2, v: 0.2 }, VolKey { t: 6.0, v: 0.2 }, VolKey { t: 6.2, v: 1.0 }],
            mutes: vec![Span { start: 4.0, end: 5.0 }, Span { start: 20.0, end: 21.0 }],
        };
        m.items[0].fade_in = 0.3;
        m.items[0].gain = 0.5;
        m.lanes = vec![Lane { name: "Soundboard".into(), volume: 1.0, mute: true }, Lane { name: "Jeu".into(), volume: 2.0, mute: false }];
        let (plan, _) = super::plan(&job(m, "original")).unwrap();
        let f = fc(&plan);
        assert!(f.contains("[0:a:2]asetpts=PTS-STARTPTS,atrim=start=0:duration=5"), "Vocal = flux 2 (mixage en premier) : {f}");
        assert!(f.contains("volume=0:enable='between(t,2,3)'"), "passage muet en temps du morceau : {f}");
        assert!(!f.contains("between(t,18"), "passage hors du morceau ignoré");
        assert!(f.contains("volume='if(lt((2+t),3),1,if(gte((2+t),6.2),1,"), "enveloppe en temps du média : {f}");
        assert!(f.contains("eval=frame"));
        assert!(f.contains("volume=0.4,afade=t=in:st=0:d=0.3"), "morceau 0,5 × piste 0,8 : {f}");
        assert!(f.contains("[0:a:1]") && f.contains("volume=1,"), "Jeu : 0,5 × piste 2 = 1 : {f}");
        assert!(!f.contains("[0:a:4]"), "piste Soundboard coupée : absente");
        assert!(f.contains("alimiter=limit=0.97"));
    }

    #[test]
    fn vertical_layout_blur_and_follow() {
        let mut m = base();
        m.format = "9:16".into();
        m.layout.offset = -0.1;
        let (plan, info) = super::plan(&job(m.clone(), "tiktok")).unwrap();
        let f = fc(&plan);
        assert_eq!((info.width, info.height, info.fps), (1080, 1920, 60.0));
        assert!(f.contains("gblur=sigma=16"), "fond flouté : {f}");
        assert!(f.contains("eq=brightness=-0.125"), "fond assombri");
        // Premier plan : largeur 1080 × 1,12 = 1210, recadré à 1080 au centre.
        assert!(f.contains("scale=1210:680,crop=1080:680:65:0"), "{f}");
        assert!(f.contains("overlay=x=0:y=428"), "décalé vers le haut de 10 % : {f}");
        assert!(f.contains("aresample=44100"), "AAC 44,1 kHz");
        assert!(plan.audio.contains(&"44100".to_string()));
        // Recadrage qui suit l'action, en plein cadre.
        m.layout = Layout { mode: "fill".into(), follow: true, ..Layout::default() };
        m.items[0].follow = vec![Point { t: 2.0, x: 0.2, y: 0.5 }, Point { t: 7.0, x: 0.8, y: 0.5 }];
        let (plan, _) = super::plan(&job(m, "tiktok")).unwrap();
        let f = fc(&plan);
        assert!(f.contains("crop=1080:1920:'clip((if(lt((2+t),2),0.2,if(gte((2+t),7),0.8,"), "{f}");
    }

    #[test]
    fn keyframes_zoom_and_layers() {
        let mut m = base();
        m.sources.push(Source { id: "s3".into(), kind: "image".into(), path: "sticker.png".into(), width: 400, height: 200, ..Source::default() });
        m.items[0].keys = vec![
            TfKey { t: 3.0, ..TfKey::default() },
            TfKey { t: 4.0, s: 1.6, x: 0.4, ..TfKey::default() },
        ];
        m.items.push(Item {
            id: "l1".into(),
            kind: "image".into(),
            track: "V2".into(),
            source: "s3".into(),
            start: 1.0,
            src_in: 0.0,
            src_out: 3.0,
            w: 0.25,
            keys: vec![TfKey { t: 0.0, x: 0.2, ease: "linear".into(), ..TfKey::default() }, TfKey { t: 2.0, x: 0.8, ..TfKey::default() }],
            ..Item::default()
        });
        m.items.push(Item {
            id: "l2".into(),
            kind: "image".into(),
            track: "V3".into(),
            source: "s3".into(),
            start: 2.0,
            src_in: 0.0,
            src_out: 1.0,
            keys: vec![TfKey { t: 0.0, r: 0.0, o: 0.0, ..TfKey::default() }, TfKey { t: 0.5, r: 20.0, o: 1.0, s: 1.3, ..TfKey::default() }],
            ..Item::default()
        });
        let (plan, _) = super::plan(&job(m, "original")).unwrap();
        let f = fc(&plan);
        assert!(f.contains("perspective=x0='2560*(if(lt((2+in/60),3),0.5,if(gte((2+in/60),4),0.4,"), "zoom du clip, temps du média : {f}");
        assert!(f.contains("sense=destination:eval=frame"));
        // Calque qui se déplace : position par image, mise à l'échelle unique.
        assert!(f.contains("scale=640:320,format=rgba,scale=640:320"), "{f}");
        assert!(f.contains("overlay=x='2560*(if(lt((0+t-1),0),0.2,if(gte((0+t-1),2),0.8,(0.2+0.6*(((0+t-1)-0)/2)))))-320'"), "{f}");
        assert!(f.contains("enable='between(t,1,4)'"));
        // Calque qui tourne et apparaît : opacité par image, perspective.
        assert!(f.contains("geq=r='r(X,Y)'"), "{f}");
        assert!(f.contains("pad=2560:1440:"), "{f}");
        assert!(f.find("between(t,1,4)").unwrap() < f.find("between(t,2,3)").unwrap(), "V2 sous V3");
    }

    #[test]
    fn music_is_ducked_under_voices() {
        let mut m = base();
        m.sources.push(Source { id: "mu".into(), kind: "audio".into(), path: "musique.mp3".into(), duration: 120.0, audio_streams: 1, ..Source::default() });
        m.items.push(Item { id: "a1".into(), kind: "audio".into(), track: "A:Musique".into(), source: "mu".into(), start: 0.0, src_in: 10.0, src_out: 19.0, gain: 0.5, ..Item::default() });
        let (plan, _) = super::plan(&job(m.clone(), "original")).unwrap();
        let f = fc(&plan);
        assert!(plan.args.windows(4).any(|w| w == ["-ss", "10", "-t", "9"]));
        assert!(f.contains("asplit=2"), "{f}");
        assert!(f.contains("sidechaincompress=threshold=0.02:ratio=12.4"), "{f}");
        m.duck.on = false;
        let (plan, _) = super::plan(&job(m, "original")).unwrap();
        assert!(!fc(&plan).contains("sidechaincompress"));
    }

    #[test]
    fn logo_stays_out_of_safe_zones() {
        let spec = LogoSpec { corner: "br".into(), size: 0.2, margin: 0.03, ..LogoSpec::default() };
        // 16:9 : coin réel.
        assert_eq!(logo_rect(1920, 1080, &spec), (1920 - 216 - 32, 1080 - 216 - 32, 216, 216));
        // 9:16 : au-dessus de la légende et à gauche des boutons.
        let (x, y, w, h) = logo_rect(1080, 1920, &spec);
        assert!(y + h <= (0.79 * 1920.0) as i64, "{y}");
        assert!(x + w <= (0.85 * 1080.0) as i64, "{x}");
        let top = LogoSpec { corner: "tl".into(), ..spec.clone() };
        let (_, y, _, _) = logo_rect(1080, 1920, &top);
        assert!(y >= (0.09 * 1920.0) as i64);
        // Montage : logo masqué ou déplacé.
        let mut m = base();
        m.format = "9:16".into();
        let mut j = job(m.clone(), "tiktok");
        j.logo = Some(LogoSpec { path: "logo.png".into(), ..spec.clone() });
        let (p, _) = super::plan(&j).unwrap();
        assert!(fc(&p).contains("colorchannelmixer=aa=0.9"), "{}", fc(&p));
        assert!(p.args.windows(4).any(|w| w == ["-loop", "1", "-i", "logo.png"]));
        j.montage.logo.show = Some(false);
        assert!(!super::plan(&j).unwrap().0.args.contains(&"logo.png".to_string()));
        j.montage.logo = LogoChoice { show: None, corner: Some("tl".into()) };
        let (x, _, _, _) = logo_rect(1080, 1920, &LogoSpec { corner: "tl".into(), ..spec.clone() });
        assert!(fc(&super::plan(&j).unwrap().0).contains(&format!("overlay=x={x}:")));
    }

    #[test]
    fn logo_on_quick_edit_share_keeps_its_command() {
        let p = export::Project {
            main: "clip.mp4".into(),
            track_count: 0,
            mix_first: false,
            volumes: vec![],
            pieces: vec![export::Piece { src: None, start: 0.0, end: 4.0, volume: 1.0 }],
            overlays: vec![],
            sequence: None,
            output: "o.mp4".into(),
            target_mb: Some(20),
            mutes: vec![],
        };
        let info = ffmpeg::MediaInfo { duration: 10.0, width: 2560, height: 1440, fps: 60.0, audio_streams: 1, has_video: true, audio_titles: vec![] };
        let mut plan = export::plan(&p, &|_| Ok(info.clone())).unwrap();
        let before = fc(&plan);
        let (w, h) = retouche_size(&p, &info);
        assert_eq!((w, h), (2560, 1440), "4 s en 20 Mo : définition d'origine");
        add_logo(&mut plan, &LogoSpec { path: "logo.png".into(), ..LogoSpec::default() }, w, h);
        let after = fc(&plan);
        assert!(after.starts_with(&before), "le graphe d'origine n'est pas modifié");
        assert!(after.contains("[1:v:0]scale=230:230"), "{after}");
        assert_eq!(plan.args[plan.args.iter().position(|a| a == "-map").unwrap() + 1], "[logo_out]");
        assert!(plan.args.windows(5).any(|w| w == ["-loop", "1", "-i", "logo.png", "-filter_complex"]));
    }

    #[test]
    fn create_from_quick_edit_and_append() {
        let info = ffmpeg::MediaInfo { duration: 30.0, width: 1920, height: 1080, fps: 60.0, audio_streams: 4, has_video: true, audio_titles: vec![] };
        let project = serde_json::json!({
            "volumes": [1.0, 0.5, 0.0],
            "pieces": [
                { "id": "a", "src": null, "start": 1.0, "end": 4.0 },
                { "id": "b", "src": "insert.mp4", "start": 0.0, "end": 2.0, "dur": 5.0, "volume": 0.7 },
                { "id": "c", "src": null, "start": 10.0, "end": 12.0 }
            ],
            "mutes": [{ "track": 1, "start": 2.0, "end": 3.0 }],
            "overlays": [{ "type": "text", "text": "GG", "x": 0.5, "y": 0.2, "start": 0.5, "end": 2.0, "style": { "font": "Bangers" } }]
        });
        let seed = Seed { path: "c1.mp4".into(), name: "c1".into(), info: info.clone(), tracks: vec!["Jeu".into(), "Vocal".into(), "Micro".into()], mix_first: true, project: Some(project) };
        let plain = Seed { path: "c2.mp4".into(), name: "c2".into(), info, tracks: vec![], mix_first: false, project: None };
        let mut m = from_clips("m9", "Test", "9:16", 5, &[seed.clone(), plain]);
        let v1 = m.v1();
        assert_eq!(v1.len(), 4);
        assert_eq!((v1[0].src_in, v1[0].src_out, v1[0].start), (1.0, 4.0, 0.0));
        assert_eq!(v1[1].kind, "video");
        assert_eq!((v1[1].start, v1[1].gain), (3.0, 0.7));
        assert_eq!(v1[2].start, 5.0);
        assert_eq!(v1[3].start, 7.0);
        assert_eq!(v1[3].len(), 30.0);
        assert_eq!(v1[0].tracks[1].gain, 0.5);
        assert_eq!(v1[0].tracks[1].mutes, vec![Span { start: 2.0, end: 3.0 }]);
        assert_eq!(v1[0].tracks.len(), 3);
        let text = m.items.iter().find(|i| i.kind == "text").unwrap();
        assert_eq!((text.start, text.len(), text.text.as_str()), (0.5, 1.5, "GG"));
        assert_eq!(m.sources.len(), 3, "une source par fichier");
        append_clips(&mut m, &[seed]);
        assert_eq!(m.v1().len(), 7);
        assert_eq!(m.sources.len(), 3, "même clip : même source");
        let ids: std::collections::HashSet<_> = m.items.iter().map(|i| i.id.clone()).collect();
        assert_eq!(ids.len(), m.items.len(), "identifiants uniques");
        // Relu tel quel.
        let back: Montage = serde_json::from_str(&serde_json::to_string(&m).unwrap()).unwrap();
        assert_eq!(back, m);
    }

    #[test]
    fn storage_and_missing_files() {
        let d = std::env::temp_dir().join(format!("clipo-montage-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let clip = d.join("Clip_1.mp4");
        std::fs::write(&clip, b"x").unwrap();
        let mut m = base();
        m.id = new_montage_id(1);
        m.sources[0].path = clip.to_string_lossy().into_owned();
        save(&d, &m).unwrap();
        let json = std::fs::read_to_string(dir(&d).join(format!("{}.json", m.id))).unwrap();
        assert!(json.contains("\"version\": 1"));
        let list = list(&d);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].missing, 1, "b.mp4 introuvable");
        assert_eq!(load(&d, &m.id).unwrap().missing(), vec!["s2".to_string()]);
        assert!(find_by_name("clip_1.MP4", &[d.clone()]).len() == 1);
        let copy = duplicate(&d, &m.id, 2).unwrap();
        assert_ne!(copy.id, m.id);
        assert_eq!(super::list(&d).len(), 2);
        delete(&d, &m.id).unwrap();
        assert!(load(&d, "../config").is_err(), "identifiant refusé");
        assert!(parse(r#"{"version": 2}"#).is_err(), "version future refusée");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn curve_is_balanced_and_clamped() {
        let pts: Vec<(f64, f64, &str)> = (0..64).map(|i| (i as f64, (i % 2) as f64, "linear")).collect();
        let e = curve(&pts, "u");
        let depth = e.chars().fold((0i32, 0i32), |(d, m), c| match c {
            '(' => (d + 1, m.max(d + 1)),
            ')' => (d - 1, m),
            _ => (d, m),
        });
        assert!(depth.1 < 40, "profondeur {}", depth.1);
        assert_eq!(curve(&[(0.0, 2.0, "inout"), (1.0, 2.0, "inout")], "u"), "2");
    }
}
