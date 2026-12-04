//! Capture audio. Sous Windows : WASAPI, avec capture par application
//! (Windows 10 version 2004 ou plus récent), sans pilote virtuel.
//!  - Vocal : uniquement l'arbre de processus de l'application vocale ;
//!  - Jeu   : uniquement l'arbre de processus du jeu détecté (rien sans jeu) ;
//!  - Applications : une piste par application qui joue du son (Spotify, Firefox…),
//!            SAUF le jeu, l'application vocale, la soundboard, Clipo et les
//!            exclusions choisies par l'utilisateur ;
//!  - Micro : la voix nettoyée publiée par la soundboard (Echobox) quand elle est ouverte,
//!            sinon le périphérique d'entrée (rôle « Console », jamais un appareil CABLE) ;
//!  - Soundboard : voir `soundboard.rs` (tube nommé, pas WASAPI).
//! Tout est ouvert en mode partagé : aucun appareil n'est jamais pris en exclusif.

#[cfg(windows)]
use crate::audio::nap;
use crate::audio::{AppTracks, Kind, Shared, Track};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

/// Appareil VB-Cable (ou autre câble virtuel) : jamais pris pour le vrai micro.
pub fn is_virtual_cable(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("cable") && (n.contains("vb-audio") || n.contains("cable output") || n.contains("cable input") || n.starts_with("cable"))
}

/// Applications à capturer pour la piste Jeu quand aucun jeu n'est détecté.
/// `candidates` : processus qui ont une session audio ; `excluded` : processus à ne
/// jamais entendre (vocal, soundboard, Clipo, et leurs descendants).
/// La capture d'un processus inclut ses descendants : on ne capture donc pas un
/// processus dont un descendant est exclu (on perdrait l'exclusion), ni un processus
/// dont un ancêtre est déjà capturé (il serait entendu deux fois).
pub fn choose_apps(candidates: &[u32], excluded: &HashSet<u32>, parents: &HashMap<u32, u32>, max: usize) -> Vec<u32> {
    let cands: HashSet<u32> = candidates.iter().copied().filter(|p| *p != 0 && !excluded.contains(p)).collect();
    // Processus dont un descendant est exclu.
    let mut tainted: HashSet<u32> = HashSet::new();
    for &e in excluded {
        tainted.extend(crate::watch::ancestors(parents, e));
    }
    let usable: HashSet<u32> = cands.iter().copied().filter(|p| !tainted.contains(p)).collect();
    let mut out: Vec<u32> = usable
        .iter()
        .copied()
        .filter(|&p| !crate::watch::ancestors(parents, p).iter().any(|a| usable.contains(a)))
        .collect();
    out.sort_unstable();
    out.truncate(max);
    out
}

/// Applications à capturer chacune sur sa piste : (PID, exécutable).
/// `sessions` : processus ayant une session audio. Les processus exclus (vocal,
/// soundboard, Clipo, jeu, exclusions de l'utilisateur) le sont avec leurs descendants.
pub fn plan_apps(
    sessions: &[u32],
    excluded: &HashSet<u32>,
    game: u32,
    parents: &HashMap<u32, u32>,
    names: &HashMap<u32, String>,
    user_exclude: &[String],
) -> Vec<(u32, String)> {
    let mut ex: Vec<u32> = excluded.iter().copied().collect();
    if game != 0 {
        ex.push(game);
    }
    ex.extend(
        names
            .iter()
            .filter(|(_, n)| crate::audio::is_excluded_app(n, user_exclude))
            .map(|(&pid, _)| pid),
    );
    let all = crate::watch::descendants(parents, &ex);
    choose_apps(sessions, &all, parents, usize::MAX)
        .into_iter()
        .filter_map(|pid| names.get(&pid).map(|n| (pid, n.clone())))
        .collect()
}

#[cfg(not(windows))]
pub fn apps_loop(_reg: Arc<AppTracks>, shared: Arc<Shared>) {
    while !shared.stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(windows)]
pub fn apps_loop(reg: Arc<AppTracks>, shared: Arc<Shared>) {
    win::apps(&reg, &shared);
}

#[cfg(windows)]
pub fn capture_loop(track: Arc<Track>, shared: Arc<Shared>) {
    let _ = wasapi::initialize_mta();
    while !shared.stop.load(Ordering::Relaxed) {
        let voice = shared.apps.voice_pid.load(Ordering::Relaxed);
        let game = shared.apps.game_pid.load(Ordering::Relaxed);
        let result = match track.kind {
            Kind::Voice if voice == 0 => {
                track.active.store(false, Ordering::Relaxed);
                nap(&shared, Duration::from_secs(1));
                continue;
            }
            Kind::Voice => win::app(&track, &shared, 0, voice, &|| {
                shared.apps.voice_pid.load(Ordering::Relaxed) == voice
            }),
            Kind::Game if game != 0 => {
                // Jeu détecté : on n'enregistre que lui (la musique à côté reste hors du clip).
                win::app(&track, &shared, 0, game, &|| shared.apps.game_pid.load(Ordering::Relaxed) == game)
            }
            Kind::Game => {
                // Sans jeu, la piste Jeu reste vide : chaque application a sa piste.
                track.active.store(false, Ordering::Relaxed);
                nap(&shared, Duration::from_secs(1));
                continue;
            }
            Kind::Mic => mic_or_soundboard(&track, &shared),
            Kind::Soundboard | Kind::App => Ok(()),
        };
        if let Err(e) = result {
            eprintln!("[clipo] capture {} : {e}", track.label);
        }
        track.active.store(false, Ordering::Relaxed);
        nap(&shared, Duration::from_secs(1));
    }
}

/// Piste Micro : la voix déjà nettoyée par la soundboard si elle la publie (et si l'option
/// est active), sinon le périphérique. Pendant la capture du périphérique, on regarde chaque
/// seconde si le tube de la voix est apparu, pour y passer ; s'il se ferme (soundboard quittée
/// ou relancée), on revient au périphérique au tour suivant.
#[cfg(windows)]
fn mic_or_soundboard(track: &Track, shared: &Shared) -> Result<(), String> {
    use crate::soundboard::{run_stream, voice_pipe_available, VOICE_PIPE_NAME};
    use std::cell::Cell;
    use std::time::Instant;
    let apps = &shared.apps;
    let prefer = shared.cfg.mic_from_soundboard;
    let pid = apps.soundboard_pid.load(Ordering::Relaxed);
    if prefer && pid != 0 && voice_pipe_available() {
        if let Ok(pipe) = std::fs::OpenOptions::new().read(true).open(VOICE_PIPE_NAME) {
            apps.mic_from_soundboard.store(true, Ordering::Relaxed);
            let keep = || !shared.stop.load(Ordering::Relaxed) && apps.soundboard_pid.load(Ordering::Relaxed) == pid;
            let result = run_stream(pipe, track, &keep, &|| {});
            apps.mic_from_soundboard.store(false, Ordering::Relaxed);
            return result.map_err(|e| format!("voix de la soundboard : {e}"));
        }
    }
    apps.mic_from_soundboard.store(false, Ordering::Relaxed);
    let last = Cell::new(Instant::now());
    let keep = || {
        if !prefer || last.get().elapsed() < Duration::from_secs(1) {
            return true;
        }
        last.set(Instant::now());
        !(apps.soundboard_pid.load(Ordering::Relaxed) != 0 && voice_pipe_available())
    };
    win::mic(track, shared, &keep)
}

#[cfg(windows)]
mod win {
    use super::*;
    use crate::audio::FRAME;
    use std::sync::atomic::AtomicBool;
    use std::time::Instant;
    use wasapi::{AudioClient, DeviceEnumerator, Direction, SampleType, SessionState, StreamMode, WaveFormat};

    fn err<E: std::fmt::Debug>(e: E) -> String {
        format!("{e:?}")
    }

    /// Lit un client WASAPI déjà créé jusqu'à l'arrêt, une erreur, ou `keep() == false`.
    fn stream(mut client: AudioClient, track: &Track, slot: usize, shared: &Shared, keep: &dyn Fn() -> bool) -> Result<(), String> {
        let format = WaveFormat::new(16, 16, SampleType::Int, 48_000, 2, None);
        // Mode partagé uniquement (jamais exclusif : cela bloquerait la soundboard sur CABLE).
        let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 };
        client.initialize_client(&format, Direction::Capture, mode, None).map_err(err)?;
        let event = client.set_get_eventhandle().map_err(err)?;
        let capture = client.get_audiocaptureclient().map_err(err)?;
        client.start_stream().map_err(err)?;
        track.active.store(true, Ordering::Relaxed);

        let mut buf = vec![0u8; 48_000 * FRAME];
        let result = loop {
            if shared.stop.load(Ordering::Relaxed) || !keep() {
                break Ok(());
            }
            let mut failed = None;
            loop {
                match capture.get_next_packet_size() {
                    Ok(Some(n)) if n > 0 => {
                        let need = n as usize * FRAME;
                        if buf.len() < need {
                            buf.resize(need, 0);
                        }
                        match capture.read_from_device(&mut buf) {
                            Ok((frames, _)) => track.push_slot(slot, &buf[..frames as usize * FRAME], Instant::now()),
                            Err(e) => {
                                failed = Some(err(e));
                                break;
                            }
                        }
                    }
                    Ok(_) => break,
                    Err(e) => {
                        failed = Some(err(e));
                        break;
                    }
                }
            }
            if let Some(e) = failed {
                break Err(e);
            }
            // Une application silencieuse n'émet aucun événement : l'expiration est normale.
            let _ = event.wait_for_event(200);
        };
        let _ = client.stop_stream();
        result
    }

    /// Une application (et ses descendants), dans l'emplacement `slot`.
    pub fn app(track: &Track, shared: &Shared, slot: usize, pid: u32, keep: &dyn Fn() -> bool) -> Result<(), String> {
        let client = AudioClient::new_application_loopback_client(pid, true).map_err(err)?;
        stream(client, track, slot, shared, keep)
    }

    /// Micro : rôle « Console » de Windows (le rôle « Communications » peut être
    /// tenu par VB-Cable), et jamais un appareil CABLE.
    pub fn mic(track: &Track, shared: &Shared, keep: &dyn Fn() -> bool) -> Result<(), String> {
        let en = DeviceEnumerator::new().map_err(err)?;
        let col = en.get_device_collection(Direction::Capture).map_err(err)?;
        let wanted = if shared.mic == "default" || shared.mic.is_empty() {
            let d = en.get_default_device_for_role(Direction::Capture, wasapi::Role::Console).map_err(err)?;
            d.get_friendlyname().map_err(err)?
        } else {
            shared.mic.clone()
        };
        let name = if is_virtual_cable(&wanted) {
            // Repli : le premier vrai micro.
            let n = col.get_nbr_devices().unwrap_or(0);
            let real = (0..n)
                .filter_map(|i| col.get_device_at_index(i).ok())
                .filter_map(|d| d.get_friendlyname().ok())
                .find(|n| !is_virtual_cable(n))
                .ok_or("aucun micro réel (seuls des appareils CABLE sont présents)")?;
            eprintln!("[clipo] micro : « {wanted} » est un câble virtuel, utilisation de « {real} »");
            real
        } else {
            wanted
        };
        let dev = col.get_device_with_name(&name).map_err(err)?;
        let client = dev.get_iaudioclient().map_err(err)?;
        stream(client, track, 0, shared, keep)
    }

    /// Processus qui ont une session audio ouverte (active ou en pause) sur une sortie.
    fn audio_sessions() -> Vec<u32> {
        let mut pids = Vec::new();
        let Ok(en) = DeviceEnumerator::new() else { return pids };
        let Ok(col) = en.get_device_collection(Direction::Render) else { return pids };
        for i in 0..col.get_nbr_devices().unwrap_or(0) {
            let Ok(dev) = col.get_device_at_index(i) else { continue };
            let Ok(mgr) = dev.get_iaudiosessionmanager() else { continue };
            let Ok(list) = mgr.get_audiosessionenumerator() else { continue };
            for k in 0..list.get_count().unwrap_or(0) {
                let Ok(s) = list.get_session(k) else { continue };
                if matches!(s.get_state(), Ok(SessionState::Expired) | Err(_)) {
                    continue;
                }
                if let Ok(pid) = s.get_process_id() {
                    if pid != 0 && !pids.contains(&pid) {
                        pids.push(pid);
                    }
                }
            }
        }
        pids
    }

    struct Worker {
        keep: Arc<AtomicBool>,
        key: String,
        slot: usize,
        thread: std::thread::JoinHandle<()>,
    }

    /// Pistes d'applications : chaque seconde, la liste des applications qui ont une
    /// session audio est relue ; chacune est capturée dans sa piste (créée au besoin).
    pub fn apps(reg: &Arc<AppTracks>, shared: &Arc<Shared>) {
        let mut workers: HashMap<u32, Worker> = HashMap::new();
        let mut full_logged = false;
        while !shared.stop.load(Ordering::Relaxed) {
            let wanted = {
                let parents = shared.apps.parents.lock().unwrap().clone();
                let names = shared.apps.names.lock().unwrap().clone();
                let game = shared.apps.game_pid.load(Ordering::Relaxed);
                plan_apps(&audio_sessions(), &shared.apps.excluded(), game, &parents, &names, &shared.cfg.app_exclude)
            };
            // Arrête les captures devenues inutiles (ou dont le fil s'est terminé).
            workers.retain(|pid, w| {
                if wanted.iter().any(|(p, _)| p == pid) && !w.thread.is_finished() {
                    return true;
                }
                w.keep.store(false, Ordering::Relaxed);
                false
            });
            for (pid, exe) in wanted {
                if workers.contains_key(&pid) {
                    continue;
                }
                let Some(track) = reg.get_or_create(&exe) else {
                    if !full_logged {
                        eprintln!("[clipo] trop d'applications à la fois : « {exe} » n'a pas de piste");
                        full_logged = true;
                    }
                    continue;
                };
                let used: HashSet<usize> = workers.values().filter(|w| w.key == track.key).map(|w| w.slot).collect();
                let Some(slot) = (0..track.slot_count()).find(|s| !used.contains(s)) else { continue };
                let keep = Arc::new(AtomicBool::new(true));
                let (k, t, sh) = (keep.clone(), track.clone(), shared.clone());
                let thread = std::thread::spawn(move || {
                    let _ = wasapi::initialize_mta();
                    if let Err(e) = app(&t, &sh, slot, pid, &|| k.load(Ordering::Relaxed)) {
                        eprintln!("[clipo] capture {} (PID {pid}) : {e}", t.label);
                    }
                    t.active.store(false, Ordering::Relaxed);
                });
                workers.insert(pid, Worker { keep, key: track.key.clone(), slot, thread });
            }
            let capturing: HashSet<String> = workers.values().map(|w| w.key.clone()).collect();
            reg.prune(&capturing);
            nap(shared, Duration::from_secs(1));
        }
        for w in workers.values() {
            w.keep.store(false, Ordering::Relaxed);
        }
        for (_, w) in workers {
            let _ = w.thread.join();
        }
    }

    pub fn list_mics() -> Vec<String> {
        let _ = wasapi::initialize_mta();
        let mut v = Vec::new();
        if let Ok(en) = DeviceEnumerator::new() {
            if let Ok(col) = en.get_device_collection(Direction::Capture) {
                let n = col.get_nbr_devices().unwrap_or(0);
                for i in 0..n {
                    if let Ok(d) = col.get_device_at_index(i) {
                        if let Ok(name) = d.get_friendlyname() {
                            // Les câbles virtuels ne sont pas proposés comme micro.
                            if !is_virtual_cable(&name) {
                                v.push(name);
                            }
                        }
                    }
                }
            }
        }
        v
    }
}

#[cfg(windows)]
pub fn list_mics() -> Vec<String> {
    // Fil dédié : l'initialisation COM ne doit pas toucher le fil appelant.
    std::thread::spawn(win::list_mics).join().unwrap_or_default()
}

/// Hors Windows (développement) : chaque piste reçoit une sinusoïde distincte.
#[cfg(not(windows))]
pub fn capture_loop(track: Arc<Track>, shared: Arc<Shared>) {
    use std::time::Instant;
    let freq = match track.kind {
        Kind::Game => 330.0f32,
        Kind::Voice => 550.0,
        Kind::Mic => 880.0,
        Kind::Soundboard => 1320.0,
        Kind::App => 1760.0,
    };
    track.active.store(true, Ordering::Relaxed);
    let mut phase = 0u64;
    let start = Instant::now();
    while !shared.stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(10));
        let target = start.elapsed().as_micros() as u64 * 48 / 1000;
        let n = (target - phase) as usize;
        let mut buf = Vec::with_capacity(n * 4);
        for i in 0..n {
            let t = (phase + i as u64) as f32 / 48_000.0;
            let v = ((t * freq * std::f32::consts::TAU).sin() * 8000.0) as i16;
            buf.extend_from_slice(&v.to_le_bytes());
            buf.extend_from_slice(&v.to_le_bytes());
        }
        phase = target;
        track.push(&buf, Instant::now());
    }
}

#[cfg(not(windows))]
pub fn list_mics() -> Vec<String> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cables_are_not_mics() {
        assert!(is_virtual_cable("CABLE Output (VB-Audio Virtual Cable)"));
        assert!(is_virtual_cable("CABLE Input (VB-Audio Virtual Cable)"));
        assert!(!is_virtual_cable("Microphone (FIFINE K669)"));
        assert!(!is_virtual_cable("Casque (Corsair HS70 Wireless)"));
    }

    #[test]
    fn app_plan() {
        // 1 explorer → 10 discord, 20 echobox, 30 steam → 31 jeu, 40 firefox → 41 onglet, 50 spotify, 60 messagerie
        let parents: HashMap<u32, u32> =
            [(1, 0), (10, 1), (20, 1), (30, 1), (31, 30), (40, 1), (41, 40), (50, 1), (60, 1)].into_iter().collect();
        let names: HashMap<u32, String> = [
            (1, "explorer.exe"), (10, "Discord.exe"), (20, "Echobox.exe"), (30, "steam.exe"), (31, "Game.exe"),
            (40, "firefox.exe"), (41, "firefox.exe"), (50, "Spotify.exe"), (60, "Signal.exe"),
        ]
        .into_iter()
        .map(|(p, n)| (p, n.to_string()))
        .collect();
        let excluded: HashSet<u32> = [10, 20].into_iter().collect();
        let sessions = [10, 20, 30, 31, 41, 50, 60];
        // En jeu : le jeu, Discord, Echobox et Steam (parent du jeu) n'ont pas de piste d'application.
        let got = plan_apps(&sessions, &excluded, 31, &parents, &names, &["signal".into()]);
        assert_eq!(got, vec![(41, "firefox.exe".into()), (50, "Spotify.exe".into())]);
        // Sans jeu : Steam a sa piste ; Signal reste exclu.
        let got = plan_apps(&sessions, &excluded, 0, &parents, &names, &["Signal.exe".into()]);
        assert_eq!(got.iter().map(|g| g.0).collect::<Vec<_>>(), vec![30, 41, 50]);
    }

    #[test]
    fn app_choice() {
        // 1 explorer → 10 discord, 20 soundboard, 40 navigateur → 41 onglet ; 50 lecteur de musique.
        let parents: HashMap<u32, u32> =
            [(1, 0), (10, 1), (11, 10), (20, 1), (40, 1), (41, 40), (50, 1), (99, 0)].into_iter().collect();
        let excluded: HashSet<u32> = [10, 11, 20, 99].into_iter().collect();
        // L'onglet et son navigateur ont chacun une session : seul le navigateur est capturé.
        let got = choose_apps(&[11, 20, 40, 41, 50, 99], &excluded, &parents, 8);
        assert_eq!(got, vec![40, 50]);
        // Explorer a une session, mais Discord et la soundboard sont ses enfants : il est écarté,
        // et ses autres descendants restent capturés un par un.
        let got = choose_apps(&[1, 41, 50], &excluded, &parents, 8);
        assert_eq!(got, vec![41, 50]);
        // Limite du nombre d'emplacements.
        assert_eq!(choose_apps(&[40, 50], &excluded, &parents, 1).len(), 1);
    }
}

/// Fenêtre au premier plan.
#[derive(Clone, Copy, Debug, Default)]
pub struct Foreground {
    pub hwnd: u64,
    pub pid: u32,
    /// La fenêtre couvre tout son écran (plein écran ou fenêtré sans bordure).
    pub fullscreen: bool,
}

#[cfg(windows)]
mod win32 {
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub struct Rect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }
    #[repr(C)]
    #[derive(Default)]
    pub struct MonitorInfo {
        pub cb_size: u32,
        pub rc_monitor: Rect,
        pub rc_work: Rect,
        pub flags: u32,
    }
    pub type MonitorEnumProc = unsafe extern "system" fn(isize, isize, *mut Rect, isize) -> i32;
    #[link(name = "user32")]
    extern "system" {
        pub fn GetForegroundWindow() -> isize;
        pub fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        pub fn GetWindowRect(hwnd: isize, rect: *mut Rect) -> i32;
        pub fn IsWindow(hwnd: isize) -> i32;
        pub fn IsIconic(hwnd: isize) -> i32;
        pub fn MonitorFromWindow(hwnd: isize, flags: u32) -> isize;
        pub fn GetMonitorInfoW(monitor: isize, info: *mut MonitorInfo) -> i32;
        pub fn EnumDisplayMonitors(hdc: isize, clip: *const Rect, callback: MonitorEnumProc, data: isize) -> i32;
    }
    #[link(name = "shell32")]
    extern "system" {
        pub fn SHQueryUserNotificationState(state: *mut i32) -> i32;
    }
}

#[cfg(windows)]
pub fn foreground() -> Option<Foreground> {
    use win32::*;
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd == 0 {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return None;
        }
        let mut rect = Rect::default();
        let mut fullscreen = false;
        if GetWindowRect(hwnd, &mut rect) != 0 {
            // MONITOR_DEFAULTTONEAREST
            let monitor = MonitorFromWindow(hwnd, 2);
            let mut info = MonitorInfo { cb_size: std::mem::size_of::<MonitorInfo>() as u32, ..Default::default() };
            if monitor != 0 && GetMonitorInfoW(monitor, &mut info) != 0 {
                let m = info.rc_monitor;
                fullscreen = rect.left <= m.left && rect.top <= m.top && rect.right >= m.right && rect.bottom >= m.bottom;
            }
        }
        Some(Foreground { hwnd: hwnd as u64, pid, fullscreen })
    }
}

/// La fenêtre existe-t-elle encore ?
#[cfg(windows)]
pub fn window_alive(hwnd: u64) -> bool {
    unsafe { win32::IsWindow(hwnd as isize) != 0 }
}

/// La fenêtre est-elle réduite dans la barre des tâches ?
#[cfg(windows)]
pub fn window_minimized(hwnd: u64) -> bool {
    unsafe { win32::IsIconic(hwnd as isize) != 0 }
}

/// Une application Direct3D est-elle en plein écran exclusif ? La capture de sa fenêtre
/// (Windows Graphics Capture) ne reçoit alors plus d'images.
#[cfg(windows)]
pub fn exclusive_fullscreen() -> bool {
    // QUNS_RUNNING_D3D_FULL_SCREEN
    let mut state = 0i32;
    unsafe { win32::SHQueryUserNotificationState(&mut state) == 0 && state == 3 }
}

/// La fenêtre couvre-t-elle tout l'écran `index` (plein écran ou fenêtré sans bordure) ?
/// Filmer la fenêtre n'apporte alors rien de plus que filmer l'écran, et peut échouer :
/// un jeu réglé en 3840×2160 « sans bordure » sur un écran 2560×1440 a une fenêtre plus
/// grande que l'écran ; sa capture donne un cadre 3840×2160, noir hors de la partie
/// visible (2560×1440 dans le coin), et figé. L'écran montre, lui, ce qu'on voit.
#[cfg(windows)]
pub fn window_covers_monitor(hwnd: u64, index: u32) -> bool {
    let mut r = win32::Rect::default();
    if unsafe { win32::GetWindowRect(hwnd as isize, &mut r) } == 0 {
        return false;
    }
    let Some((x, y, w, h)) = monitor_rect(index) else { return false };
    r.left <= x && r.top <= y && r.right >= x + w && r.bottom >= y + h
}

/// Taille de la fenêtre (largeur, hauteur), pour relancer la capture quand elle change.
#[cfg(windows)]
pub fn window_size(hwnd: u64) -> Option<(i32, i32)> {
    let mut r = win32::Rect::default();
    (unsafe { win32::GetWindowRect(hwnd as isize, &mut r) } != 0).then(|| (r.right - r.left, r.bottom - r.top))
}

/// Position et taille (x, y, largeur, hauteur) d'un écran ; 0 = écran principal.
#[cfg(windows)]
pub fn monitor_rect(index: u32) -> Option<(i32, i32, i32, i32)> {
    use win32::*;
    unsafe extern "system" fn collect(_monitor: isize, _hdc: isize, rect: *mut Rect, data: isize) -> i32 {
        let list = &mut *(data as *mut Vec<Rect>);
        if !rect.is_null() {
            list.push(*rect);
        }
        1
    }
    let mut list: Vec<Rect> = Vec::new();
    unsafe {
        EnumDisplayMonitors(0, std::ptr::null(), collect, &mut list as *mut Vec<Rect> as isize);
    }
    // L'écran principal a son coin en (0, 0) ; les autres suivent de gauche à droite.
    list.sort_by_key(|r| (!(r.left == 0 && r.top == 0), r.left, r.top));
    list.get(index as usize)
        .or(list.first())
        .map(|r| (r.left, r.top, r.right - r.left, r.bottom - r.top))
}

#[cfg(not(windows))]
pub fn foreground() -> Option<Foreground> {
    None
}

#[cfg(not(windows))]
pub fn window_alive(_hwnd: u64) -> bool {
    false
}

#[cfg(not(windows))]
pub fn window_minimized(_hwnd: u64) -> bool {
    false
}

#[cfg(not(windows))]
pub fn exclusive_fullscreen() -> bool {
    false
}

#[cfg(not(windows))]
pub fn window_covers_monitor(_hwnd: u64, _index: u32) -> bool {
    false
}

#[cfg(not(windows))]
pub fn window_size(_hwnd: u64) -> Option<(i32, i32)> {
    None
}

#[cfg(not(windows))]
pub fn monitor_rect(_index: u32) -> Option<(i32, i32, i32, i32)> {
    None
}
