//! Test de bout en bout du moteur (hors Windows : mire vidéo + sinusoïdes).
use clipo_core::{clip, config::Config, export, ffmpeg, montage, Engine};
use std::path::{Path, PathBuf};

fn main() {
    let out = PathBuf::from(std::env::args().nth(1).unwrap_or("/tmp/clipo-test".into()));
    let _ = std::fs::remove_dir_all(&out);
    let ff = PathBuf::from("ffmpeg");
    let mut cfg = Config::default();
    cfg.clips_dir = out.to_string_lossy().into_owned();
    cfg.buffer_seconds = 10;
    cfg.fps = 30;
    let mut eng = Engine::new(cfg, ff.clone());
    eng.start_buffer().expect("start");
    println!("status: {:?}", eng.status());
    std::thread::sleep(std::time::Duration::from_secs(15));
    let job = eng.clip_job().expect("job");
    let t = std::time::Instant::now();
    let info = job.run().expect("clip");
    println!("clip en {:?}: {:#?}", t.elapsed(), info);
    let m = ffmpeg::probe(&ff, Path::new(&info.path)).unwrap();
    println!("probe clip: {m:?}");
    // Mixage + une piste par source (Jeu, Vocal, Micro, Soundboard).
    assert_eq!(m.audio_streams as usize, info.tracks.len() + 1);
    assert!((m.duration - info.duration).abs() < 0.3, "durée {} vs {}", m.duration, info.duration);
    assert!(info.duration >= 10.0 && info.duration <= 13.0);
    eng.stop_buffer();

    // Montage : on retire le milieu, on baisse une piste, on coupe une autre.
    let project = export::Project {
        main: info.path.clone(),
        track_count: info.tracks.len(),
        mix_first: info.mix_first,
        volumes: vec![1.0, 0.0, 0.5],
        pieces: vec![
            export::Piece { src: None, start: 0.0, end: 3.0, volume: 1.0 },
            export::Piece { src: Some(info.path.clone()), start: 1.0, end: 2.5, volume: 0.8 },
            export::Piece { src: None, start: 6.0, end: 9.0, volume: 1.0 },
        ],
        overlays: std::env::args().nth(2).map(|png| vec![export::Overlay { png, start: 1.0, end: 4.0 }]).unwrap_or_default(),
        sequence: None,
        output: out.join("export.mp4").to_string_lossy().into_owned(),
        target_mb: None,
        mutes: vec![],
    };
    let r = export::run(&ff, &project, &out.join("export.log"), &|p| print!("\r{:.0}%", p * 100.0)).expect("export");
    let m = ffmpeg::probe(&ff, &r).unwrap();
    println!("\nprobe export: {m:?}");
    assert!((m.duration - 7.5).abs() < 0.2);
    // Export compressé : 1 Mo maximum.
    let small = export::Project { target_mb: Some(1), output: out.join("petit.mp4").to_string_lossy().into_owned(), ..project.clone() };
    let r = export::run(&ff, &small, &out.join("export.log"), &|_| {}).expect("export 1 Mo");
    let bytes = std::fs::metadata(&r).unwrap().len();
    let m = ffmpeg::probe(&ff, &r).unwrap();
    println!("export 1 Mo : {} octets, {m:?}", bytes);
    assert!(bytes <= 1_000_000 && bytes > 600_000, "taille {bytes}");
    // Fichier multi-pistes venu d'ailleurs : pistes séparées à l'ouverture.
    let foreign = out.join("externe").join("jeu").join("steel.mp4");
    std::fs::create_dir_all(foreign.parent().unwrap()).unwrap();
    std::fs::copy(&info.path, &foreign).unwrap();
    let f = clip::prepare_clip(&ff, &foreign).unwrap();
    println!("externe : {:?} mix_first={}", f.tracks.iter().map(|t| &t.name).collect::<Vec<_>>(), f.mix_first);
    assert_eq!(f.tracks.len(), info.tracks.len());
    assert!(f.mix_first);
    let wave = ffmpeg::waveform(&ff, std::path::Path::new(&f.tracks[0].file), 0, 50).unwrap();
    println!("forme d'onde : {} points, max {}", wave.len(), wave.iter().max().unwrap());
    let extra = vec![out.join("externe").to_string_lossy().into_owned()];
    let list = clip::list_clips(&ff, &out, &extra);
    println!("bibliothèque: {:?}", list.iter().map(|c| (&c.name, c.duration, c.thumb.is_some(), &c.source)).collect::<Vec<_>>());
    montage_case(&ff, &out, &info);
    let renamed = clip::rename_clip(Path::new(&info.path), "Mon clip: test?").unwrap();
    println!("renommé: {} / pistes {:?}", renamed.path, renamed.tracks.iter().map(|t| Path::new(&t.file).exists()).collect::<Vec<_>>());
    println!("OK");
}

/// Espace Montage : deux morceaux du clip avec une transition, en 9:16 (fond flouté),
/// zoom à points-clés, sticker animé, musique atténuée sous les voix, texte et logo.
fn montage_case(ff: &Path, out: &Path, info: &clip::ClipInfo) {
    let run = |args: &[&str]| {
        let ok = ffmpeg::command(ff).args(["-loglevel", "error", "-y"]).args(args).status().map(|s| s.success()).unwrap_or(false);
        assert!(ok, "ffmpeg {args:?}");
    };
    let p = |name: &str| out.join(name).to_string_lossy().into_owned();
    run(&["-f", "lavfi", "-i", "color=c=orange@0.9:s=300x200,format=rgba", "-frames:v", "1", &p("sticker.png")]);
    run(&["-f", "lavfi", "-i", "color=c=white:s=256x128,format=rgba", "-frames:v", "1", &p("logo.png")]);
    run(&["-f", "lavfi", "-i", "sine=f=440:d=20", "-c:a", "libmp3lame", &p("musique.mp3")]);
    run(&["-f", "lavfi", "-i", "color=c=white:s=880x120,format=rgba,pad=1080:1920:100:200:color=black@0", "-frames:v", "1", &p("texte.png")]);
    std::fs::write(out.join("textes.ffconcat"), "ffconcat version 1.0\nfile 'texte.png'\nduration 2\nfile 'texte.png'\n").unwrap();

    let probe = ffmpeg::probe(ff, Path::new(&info.path)).unwrap();
    let seed = montage::Seed {
        path: info.path.clone(),
        name: info.name.clone(),
        info: probe,
        tracks: info.tracks.iter().map(|t| t.name.clone()).collect(),
        mix_first: info.mix_first,
        project: Some(serde_json::json!({ "pieces": [{ "start": 0.0, "end": 3.0 }, { "start": 5.0, "end": 8.0 }], "volumes": [1.0, 0.5] })),
    };
    let mut m = montage::from_clips("mtest", "Test", "9:16", 1, &[seed]);
    let first = m.v1()[0].id.clone();
    m.transitions.push(montage::Transition { after: first, kind: "slideleft".into(), dur: 0.6 });
    m.items[1].keys = vec![
        montage::TfKey { t: 5.5, ..Default::default() },
        montage::TfKey { t: 6.5, s: 1.5, ..Default::default() },
    ];
    m.sources.push(montage::Source { id: "st".into(), kind: "image".into(), path: p("sticker.png"), width: 300, height: 200, ..Default::default() });
    m.sources.push(montage::Source { id: "mu".into(), kind: "audio".into(), path: p("musique.mp3"), duration: 20.0, audio_streams: 1, ..Default::default() });
    m.items.push(montage::Item {
        id: "st1".into(), kind: "image".into(), track: "V2".into(), source: "st".into(), start: 1.0, src_in: 0.0, src_out: 3.0, w: 0.3,
        keys: vec![montage::TfKey { t: 0.0, o: 0.0, r: -10.0, ..Default::default() }, montage::TfKey { t: 1.0, o: 1.0, r: 10.0, x: 0.7, ..Default::default() }],
        ..Default::default()
    });
    m.items.push(montage::Item { id: "mu1".into(), kind: "audio".into(), track: "A:Musique".into(), source: "mu".into(), start: 0.0, src_in: 2.0, src_out: 8.0, gain: 0.4, fade_out: 1.0, ..Default::default() });
    let mut job = montage::ExportJob {
        montage: m,
        output: p("montage.mp4"),
        preset: "tiktok".into(),
        fps: Some(30.0),
        sequence: Some(p("textes.ffconcat")),
        logo: Some(montage::LogoSpec { path: p("logo.png"), ..Default::default() }),
        ..Default::default()
    };
    let t = std::time::Instant::now();
    let r = montage::run(ff, &job, &out.join("montage.log"), &|_| {}).expect("export du montage");
    let mm = ffmpeg::probe(ff, &r).unwrap();
    println!("montage 9:16 en {:?} : {mm:?}", t.elapsed());
    assert_eq!((mm.width, mm.height), (1080, 1920));
    assert!((mm.duration - 6.0).abs() < 0.15, "durée {}", mm.duration);
    assert_eq!(mm.audio_streams, 1);
    job.preset = "discord".into();
    job.target_mb = Some(1);
    job.output = p("montage-discord.mp4");
    let r = montage::run(ff, &job, &out.join("montage.log"), &|_| {}).expect("export Discord");
    let bytes = std::fs::metadata(&r).unwrap().len();
    println!("montage Discord 1 Mo : {bytes} octets");
    assert!(bytes <= 1_000_000, "taille {bytes}");

    // Retouche rapide partagée avec le logo (case « Ajouter mon logo »).
    let quick = export::Project {
        main: info.path.clone(),
        track_count: info.tracks.len(),
        mix_first: info.mix_first,
        volumes: vec![],
        pieces: vec![export::Piece { src: None, start: 1.0, end: 4.0, volume: 1.0 }],
        overlays: vec![],
        sequence: None,
        output: p("retouche-logo.mp4"),
        target_mb: Some(1),
        mutes: vec![],
    };
    let r = montage::run_retouche_with_logo(ff, &quick, &montage::LogoSpec { path: p("logo.png"), ..Default::default() }, &out.join("logo.log"), &|_| {}).expect("partage avec logo");
    let lm = ffmpeg::probe(ff, &r).unwrap();
    println!("retouche + logo : {lm:?}");
    assert!((lm.duration - 3.0).abs() < 0.15);

    // Suivi : un carré qui traverse l'image (100 → 420 px en 4 s sur 640 px).
    run(&["-filter_complex", "color=c=gray:s=640x360:r=30:d=4,noise=alls=20:allf=t[bg];color=c=white:s=40x40:r=30:d=4,drawbox=x=10:y=10:w=20:h=20:c=black:t=fill[b];[bg][b]overlay=x='100+t*80':y=150", "-c:v", "libx264", &p("suivi.mp4")]);
    let job = clipo_core::tracking::TrackJob { path: p("suivi.mp4"), start: 0.0, end: 4.0, x: 120.0 / 640.0, y: 170.0 / 360.0, w: 50.0 / 640.0, h: 50.0 / 360.0 };
    let keys = clipo_core::tracking::run(ff, &job, &std::sync::atomic::AtomicBool::new(false), &|_| {}).expect("suivi");
    let last = keys.last().unwrap();
    println!("suivi : {} points-clés, dernier {:.2} s à x={:.3}", keys.len(), last.t, last.x);
    let want = (120.0 + last.t * 80.0) / 640.0;
    assert!((last.x - want).abs() < 0.02 && (last.y - 170.0 / 360.0).abs() < 0.02, "suivi {:?}", last);
}
