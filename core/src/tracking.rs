//! Suivi d'un objet (tracking) dans un clip, pour le Montage.
//!
//! L'utilisateur trace un cadre autour d'un objet sur l'aperçu. ffmpeg décode le passage
//! en petit (320 px de large, niveaux de gris, 15 images/s) et Rust cherche, image après
//! image, l'endroit qui ressemble le plus au gabarit (corrélation croisée normalisée), à
//! deux échelles : grossière autour de la position prévue, puis fine. Le gabarit se met
//! à jour doucement quand la correspondance est sûre ; quand l'objet est perdu, la zone
//! de recherche s'élargit. Les positions sont ensuite lissées puis simplifiées en
//! quelques points-clés, que l'utilisateur peut corriger : le suivi repart du point corrigé.
//!
//! Limites : le cadre garde sa taille (pas de suivi du zoom ni de la rotation de l'objet),
//! et un objet masqué longtemps ou qui change beaucoup d'aspect peut être perdu.

use crate::ffmpeg;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};

/// Largeur des images analysées et cadence d'analyse.
pub const WIDTH: usize = 320;
pub const FPS: f64 = 15.0;

/// Position suivie : centre et taille du cadre (fractions de l'image), temps du média,
/// et confiance (0..1).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TrackPoint {
    pub t: f64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub score: f64,
}

#[derive(Deserialize, Clone, Debug)]
pub struct TrackJob {
    pub path: String,
    /// Passage à suivre (temps du média).
    pub start: f64,
    pub end: f64,
    /// Cadre de départ, à `start` (fractions de l'image : centre et taille).
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone)]
pub struct Img {
    pub w: usize,
    pub h: usize,
    pub p: Vec<f32>,
}

impl Img {
    pub fn from_gray(w: usize, h: usize, data: &[u8]) -> Img {
        Img { w, h, p: data.iter().map(|&v| v as f32).collect() }
    }
    fn at(&self, x: usize, y: usize) -> f32 {
        self.p[y * self.w + x]
    }
    /// Réduction d'un facteur entier (moyenne des blocs).
    fn down(&self, k: usize) -> Img {
        if k <= 1 {
            return self.clone();
        }
        let (w, h) = ((self.w / k).max(1), (self.h / k).max(1));
        let mut p = vec![0.0; w * h];
        let n = (k * k) as f32;
        for y in 0..h {
            for x in 0..w {
                let mut s = 0.0;
                for dy in 0..k {
                    for dx in 0..k {
                        s += self.at((x * k + dx).min(self.w - 1), (y * k + dy).min(self.h - 1));
                    }
                }
                p[y * w + x] = s / n;
            }
        }
        Img { w, h, p }
    }
    fn crop(&self, x: usize, y: usize, w: usize, h: usize) -> Img {
        let mut p = Vec::with_capacity(w * h);
        for yy in 0..h {
            for xx in 0..w {
                p.push(self.at((x + xx).min(self.w - 1), (y + yy).min(self.h - 1)));
            }
        }
        Img { w, h, p }
    }
}

/// Sommes cumulées (moyenne et variance d'une zone en temps constant).
struct Integral {
    w: usize,
    s: Vec<f64>,
    q: Vec<f64>,
}

impl Integral {
    fn new(img: &Img) -> Integral {
        let w = img.w + 1;
        let mut s = vec![0.0; w * (img.h + 1)];
        let mut q = vec![0.0; w * (img.h + 1)];
        for y in 0..img.h {
            let (mut rs, mut rq) = (0.0, 0.0);
            for x in 0..img.w {
                let v = img.at(x, y) as f64;
                rs += v;
                rq += v * v;
                s[(y + 1) * w + x + 1] = s[y * w + x + 1] + rs;
                q[(y + 1) * w + x + 1] = q[y * w + x + 1] + rq;
            }
        }
        Integral { w, s, q }
    }
    fn sums(&self, x: usize, y: usize, w: usize, h: usize) -> (f64, f64) {
        let a = |v: &Vec<f64>| v[(y + h) * self.w + x + w] - v[y * self.w + x + w] - v[(y + h) * self.w + x] + v[y * self.w + x];
        (a(&self.s), a(&self.q))
    }
}

struct Template {
    img: Img,
    mean: f32,
    norm: f32,
}

impl Template {
    fn new(img: Img) -> Template {
        let n = img.p.len() as f32;
        let mean = img.p.iter().sum::<f32>() / n;
        let norm = img.p.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>().sqrt().max(1e-3);
        Template { img, mean, norm }
    }
}

/// Corrélation normalisée du gabarit à la position (x, y) (coin haut-gauche).
fn ncc(img: &Img, ii: &Integral, t: &Template, x: usize, y: usize) -> f32 {
    let (tw, th) = (t.img.w, t.img.h);
    let n = (tw * th) as f64;
    let (s, q) = ii.sums(x, y, tw, th);
    let var = (q - s * s / n).max(0.0);
    if var < 1e-6 {
        return 0.0;
    }
    let mut cross = 0.0f32;
    for yy in 0..th {
        let row = (y + yy) * img.w + x;
        let trow = yy * tw;
        for xx in 0..tw {
            cross += img.p[row + xx] * (t.img.p[trow + xx] - t.mean);
        }
    }
    cross / (var.sqrt() as f32 * t.norm)
}

/// Meilleure position du gabarit dans un rayon `r` autour de (cx, cy) (coin haut-gauche),
/// avec un pas `step`.
fn search(img: &Img, ii: &Integral, t: &Template, cx: f64, cy: f64, r: f64, step: usize) -> (usize, usize, f32) {
    let max_x = img.w.saturating_sub(t.img.w);
    let max_y = img.h.saturating_sub(t.img.h);
    let x0 = (cx - r).floor().clamp(0.0, max_x as f64) as usize;
    let x1 = (cx + r).ceil().clamp(0.0, max_x as f64) as usize;
    let y0 = (cy - r).floor().clamp(0.0, max_y as f64) as usize;
    let y1 = (cy + r).ceil().clamp(0.0, max_y as f64) as usize;
    let mut best = (cx.clamp(0.0, max_x as f64) as usize, cy.clamp(0.0, max_y as f64) as usize, -2.0f32);
    let mut y = y0;
    while y <= y1 {
        let mut x = x0;
        while x <= x1 {
            let s = ncc(img, ii, t, x, y);
            if s > best.2 {
                best = (x, y, s);
            }
            x += step;
        }
        y += step;
    }
    best
}

/// Suit le cadre (centre `cx`, `cy`, taille `bw`×`bh`, en pixels de la première image)
/// d'image en image. Renvoie, pour chaque image, centre (pixels) et confiance.
pub struct Tracker {
    k: usize,
    tpl: Template,
    first: Template,
    pos: (f64, f64),
    vel: (f64, f64),
    radius: f64,
    lost: u32,
    bw: f64,
    bh: f64,
}

impl Tracker {
    pub fn new(first: &Img, cx: f64, cy: f64, bw: f64, bh: f64) -> Tracker {
        // Échelle de travail : gabarit d'environ 28 px de large.
        let k = ((bw.max(bh) / 28.0).floor() as usize).max(1);
        let img = first.down(k);
        let (tw, th) = (((bw / k as f64).round() as usize).clamp(6, img.w), ((bh / k as f64).round() as usize).clamp(6, img.h));
        let x = ((cx / k as f64) - tw as f64 / 2.0).round().clamp(0.0, (img.w - tw) as f64) as usize;
        let y = ((cy / k as f64) - th as f64 / 2.0).round().clamp(0.0, (img.h - th) as f64) as usize;
        let tpl = Template::new(img.crop(x, y, tw, th));
        let first = Template::new(tpl.img.clone());
        Tracker { k, tpl, first, pos: (x as f64, y as f64), vel: (0.0, 0.0), radius: (tw.max(th) as f64 * 0.8).max(6.0), lost: 0, bw, bh }
    }

    /// Image suivante : centre (pixels de l'image d'origine) et confiance.
    pub fn step(&mut self, frame: &Img) -> (f64, f64, f64) {
        let img = frame.down(self.k);
        let ii = Integral::new(&img);
        let (tw, th) = (self.tpl.img.w, self.tpl.img.h);
        let pred = (self.pos.0 + self.vel.0, self.pos.1 + self.vel.1);
        let r = if self.lost > 0 { (self.radius * (1.0 + self.lost as f64)).min(img.w.max(img.h) as f64) } else { self.radius };
        // Grossier (pas de 2) puis fin autour du meilleur.
        let step = if r > 12.0 { 2 } else { 1 };
        let (x, y, _) = search(&img, &ii, &self.tpl, pred.0, pred.1, r, step);
        let (mut bx, mut by, mut s) = search(&img, &ii, &self.tpl, x as f64, y as f64, step as f64 + 1.0, 1);
        // Gabarit d'origine : rattrape une dérive du gabarit mis à jour.
        let (ox, oy, os) = search(&img, &ii, &self.first, x as f64, y as f64, step as f64 + 2.0, 1);
        if os > s + 0.05 {
            (bx, by, s) = (ox, oy, os);
        }
        if s >= 0.5 {
            let np = (bx as f64, by as f64);
            self.vel = ((np.0 - self.pos.0) * 0.7, (np.1 - self.pos.1) * 0.7);
            self.pos = np;
            self.lost = 0;
            if s > 0.8 {
                // Mise à jour douce du gabarit (changements d'éclairage, de pose…).
                let patch = img.crop(bx, by, tw, th);
                let mut p = self.tpl.img.clone();
                for (a, b) in p.p.iter_mut().zip(patch.p.iter()) {
                    *a = *a * 0.9 + b * 0.1;
                }
                self.tpl = Template::new(p);
            }
        } else {
            // Perdu : on garde la dernière position et on cherche plus large.
            self.vel = (0.0, 0.0);
            self.lost += 1;
        }
        let k = self.k as f64;
        ((self.pos.0 + tw as f64 / 2.0) * k, (self.pos.1 + th as f64 / 2.0) * k, s.clamp(0.0, 1.0) as f64)
    }

    pub fn size(&self) -> (f64, f64) {
        (self.bw, self.bh)
    }
}

/// Lissage centré (moyenne glissante sur 5 images) ; les images perdues reprennent la
/// position voisine.
pub fn smooth(points: &[TrackPoint]) -> Vec<TrackPoint> {
    let n = points.len();
    let mut out = points.to_vec();
    for i in 0..n {
        let (a, b) = (i.saturating_sub(2), (i + 3).min(n));
        let good: Vec<&TrackPoint> = points[a..b].iter().filter(|p| p.score >= 0.5).collect();
        if good.is_empty() {
            continue;
        }
        out[i].x = good.iter().map(|p| p.x).sum::<f64>() / good.len() as f64;
        out[i].y = good.iter().map(|p| p.y).sum::<f64>() / good.len() as f64;
    }
    out
}

/// Simplification (Ramer-Douglas-Peucker) : garde les points nécessaires pour rester à
/// moins de `tol` (fraction de l'image) de la trajectoire.
pub fn simplify(points: &[TrackPoint], tol: f64) -> Vec<TrackPoint> {
    if points.len() <= 2 {
        return points.to_vec();
    }
    fn rec(p: &[TrackPoint], a: usize, b: usize, tol: f64, keep: &mut Vec<bool>) {
        if b <= a + 1 {
            return;
        }
        let (pa, pb) = (&p[a], &p[b]);
        let span = (pb.t - pa.t).max(1e-9);
        let mut worst = (0.0, a);
        for (i, q) in p.iter().enumerate().take(b).skip(a + 1) {
            let k = (q.t - pa.t) / span;
            let (ex, ey) = (pa.x + (pb.x - pa.x) * k, pa.y + (pb.y - pa.y) * k);
            let d = ((q.x - ex).powi(2) + (q.y - ey).powi(2)).sqrt();
            if d > worst.0 {
                worst = (d, i);
            }
        }
        if worst.0 > tol {
            keep[worst.1] = true;
            rec(p, a, worst.1, tol, keep);
            rec(p, worst.1, b, tol, keep);
        }
    }
    let mut keep = vec![false; points.len()];
    keep[0] = true;
    *keep.last_mut().unwrap() = true;
    rec(points, 0, points.len() - 1, tol, &mut keep);
    points.iter().zip(keep).filter(|(_, k)| *k).map(|(p, _)| p.clone()).collect()
}

/// Suit un objet dans un fichier vidéo. `cancel` arrête le calcul ; `progress` (0..1).
/// Renvoie les points-clés lissés et simplifiés (temps du média).
pub fn run(ffmpeg_path: &Path, job: &TrackJob, cancel: &AtomicBool, progress: &dyn Fn(f64)) -> Result<Vec<TrackPoint>, String> {
    let info = ffmpeg::probe(ffmpeg_path, Path::new(&job.path))?;
    if !info.has_video || info.width == 0 {
        return Err("Pas de vidéo à suivre.".into());
    }
    let dur = (job.end - job.start).max(0.0);
    if dur < 0.2 {
        return Err("Passage trop court pour le suivi.".into());
    }
    let w = WIDTH;
    let h = (((WIDTH as f64 * info.height as f64 / info.width as f64) / 2.0).round() as usize * 2).max(2);
    let mut child = ffmpeg::command(ffmpeg_path)
        .args(["-loglevel", "error", "-ss", &format!("{:.3}", job.start.max(0.0)), "-t", &format!("{dur:.3}"), "-i"])
        .arg(&job.path)
        .args(["-an", "-vf", &format!("fps={FPS},scale={w}:{h},format=gray"), "-f", "rawvideo", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("ffmpeg introuvable : {e}"))?;
    let mut out = child.stdout.take().ok_or("ffmpeg sans sortie")?;
    let mut buf = vec![0u8; w * h];
    let total = (dur * FPS).ceil().max(1.0);
    let mut tracker: Option<Tracker> = None;
    let mut points = Vec::new();
    let mut i = 0usize;
    loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Suivi annulé.".into());
        }
        if out.read_exact(&mut buf).is_err() {
            break;
        }
        let img = Img::from_gray(w, h, &buf);
        let t = job.start + i as f64 / FPS;
        let (cx, cy, s) = match &mut tracker {
            None => {
                let tr = Tracker::new(&img, job.x * w as f64, job.y * h as f64, job.w * w as f64, job.h * h as f64);
                tracker = Some(tr);
                (job.x * w as f64, job.y * h as f64, 1.0)
            }
            Some(tr) => tr.step(&img),
        };
        points.push(TrackPoint { t, x: cx / w as f64, y: cy / h as f64, w: job.w, h: job.h, score: s });
        i += 1;
        progress((i as f64 / total).min(1.0));
    }
    let _ = child.wait();
    if points.len() < 2 {
        return Err("Aucune image lue pour le suivi.".into());
    }
    Ok(simplify(&smooth(&points), 0.004))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Image de bruit fixe (graine) avec un carré texturé à (x, y).
    fn frame(w: usize, h: usize, x: f64, y: f64, seed: u32) -> Img {
        let mut s = seed;
        let mut rnd = || {
            s = s.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (s >> 24) as f32
        };
        let mut p: Vec<f32> = (0..w * h).map(|_| 60.0 + rnd() * 0.25).collect();
        for yy in 0..20 {
            for xx in 0..20 {
                let (px, py) = (x as usize + xx, y as usize + yy);
                if px < w && py < h {
                    p[py * w + px] = if (xx / 4 + yy / 4) % 2 == 0 { 230.0 } else { 20.0 };
                }
            }
        }
        Img { w, h, p }
    }

    #[test]
    fn follows_a_moving_object() {
        let (w, h) = (320, 180);
        let mut x = 40.0;
        let y = 80.0;
        let mut tr = Tracker::new(&frame(w, h, x, y, 7), x + 10.0, y + 10.0, 22.0, 22.0);
        for i in 1..60 {
            x += 3.5;
            let (cx, cy, s) = tr.step(&frame(w, h, x, y + (i as f64 * 0.3).sin() * 6.0, 7 + i));
            assert!(s > 0.6, "image {i} : confiance {s}");
            assert!((cx - (x + 10.0)).abs() <= 2.0, "image {i} : x {cx} au lieu de {}", x + 10.0);
            assert!((cy - (y + 10.0 + (i as f64 * 0.3).sin() * 6.0)).abs() <= 2.0, "image {i} : y {cy}");
        }
    }

    #[test]
    fn finds_the_object_again_after_losing_it() {
        let (w, h) = (320, 180);
        let mut tr = Tracker::new(&frame(w, h, 50.0, 50.0, 1), 60.0, 60.0, 22.0, 22.0);
        // Objet caché trois images (bruit seul), puis réapparu plus loin.
        for i in 0..3 {
            let mut f = frame(w, h, 50.0, 50.0, 100 + i);
            f.p.iter_mut().for_each(|v| *v = 60.0 + (*v % 7.0));
            tr.step(&f);
        }
        let (cx, cy, s) = tr.step(&frame(w, h, 90.0, 70.0, 200));
        assert!(s > 0.6 && (cx - 100.0).abs() <= 2.0 && (cy - 80.0).abs() <= 2.0, "{cx} {cy} {s}");
    }

    #[test]
    fn smoothing_and_simplification() {
        let pts: Vec<TrackPoint> = (0..60)
            .map(|i| TrackPoint { t: i as f64 / 15.0, x: 0.2 + i as f64 * 0.01 + if i % 2 == 0 { 0.002 } else { -0.002 }, y: 0.5, w: 0.1, h: 0.1, score: 1.0 })
            .collect();
        let s = smooth(&pts);
        assert!((s[30].x - (0.2 + 0.3)).abs() < 0.002);
        let k = simplify(&s, 0.004);
        assert!(k.len() <= 4, "trajectoire droite : {} points", k.len());
        assert_eq!(k.first().unwrap().t, 0.0);
        assert_eq!(k.last().unwrap().t, pts.last().unwrap().t);
    }
}
