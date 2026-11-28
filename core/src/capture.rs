//! Capture audio. Sous Windows : WASAPI, avec capture par application
//! (Windows 10 version 2004 ou plus récent), sans pilote virtuel.
//!  - Vocal : uniquement l'arbre de processus de l'application vocale ;
//!  - Jeu   : uniquement l'arbre de processus du jeu détecté ; si aucun jeu
//!            n'est détecté, chaque application qui joue du son, capturée à part
//!            puis mélangée, SAUF l'application vocale, la soundboard et Clipo ;
//!  - Micro : périphérique d'entrée (rôle « Console », jamais un appareil CABLE) ;
//!  - Soundboard : voir `soundboard.rs` (tube nommé, pas WASAPI).
//! Tout est ouvert en mode partagé : aucun appareil n'est jamais pris en exclusif.

#[cfg(windows)]
use crate::audio::nap;
use crate::audio::{Kind, Shared, Track};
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
            Kind::Game => win::per_app(&track, &shared),
            Kind::Mic => win::mic(&track, &shared),
            Kind::Soundboard => Ok(()),
        };
        if let Err(e) = result {
            eprintln!("[clipo] capture {} : {e}", track.label);
        }
        track.active.store(false, Ordering::Relaxed);
        nap(&shared, Duration::from_secs(1));
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use crate::audio::{FRAME, GAME_SLOTS};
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
    pub fn mic(track: &Track, shared: &Shared) -> Result<(), String> {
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
        stream(client, track, 0, shared, &|| true)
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
        slot: usize,
        thread: std::thread::JoinHandle<()>,
    }

    /// Piste Jeu sans jeu détecté : chaque application qui joue du son est capturée à
    /// part dans son emplacement, sauf le vocal, la soundboard et Clipo. Se termine dès
    /// qu'un jeu est détecté.
    pub fn per_app(track: &Arc<Track>, shared: &Arc<Shared>) -> Result<(), String> {
        let mut workers: HashMap<u32, Worker> = HashMap::new();
        let mut last_slot: HashMap<u32, usize> = HashMap::new();
        let slots = track.slot_count().min(GAME_SLOTS);
        while !shared.stop.load(Ordering::Relaxed) && shared.apps.game_pid.load(Ordering::Relaxed) == 0 {
            let excluded = shared.apps.excluded();
            let parents = shared.apps.parents.lock().unwrap().clone();
            let wanted = choose_apps(&audio_sessions(), &excluded, &parents, slots);
            // Arrête les captures devenues inutiles (ou dont le fil s'est terminé).
            workers.retain(|pid, w| {
                let alive = !w.thread.is_finished();
                if wanted.contains(pid) && alive {
                    return true;
                }
                w.keep.store(false, Ordering::Relaxed);
                false
            });
            for pid in wanted {
                if workers.contains_key(&pid) {
                    continue;
                }
                let used: HashSet<usize> = workers.values().map(|w| w.slot).collect();
                // Une application garde de préférence son emplacement précédent.
                let slot = last_slot
                    .get(&pid)
                    .copied()
                    .filter(|s| !used.contains(s))
                    .or_else(|| (0..slots).find(|s| !used.contains(s) && !last_slot.values().any(|v| v == s)))
                    .or_else(|| (0..slots).find(|s| !used.contains(s)));
                let Some(slot) = slot else { break };
                last_slot.insert(pid, slot);
                let keep = Arc::new(AtomicBool::new(true));
                let (k, t, sh) = (keep.clone(), track.clone(), shared.clone());
                let thread = std::thread::spawn(move || {
                    let _ = wasapi::initialize_mta();
                    if let Err(e) = app(&t, &sh, slot, pid, &|| k.load(Ordering::Relaxed)) {
                        eprintln!("[clipo] capture Jeu (PID {pid}) : {e}");
                    }
                });
                workers.insert(pid, Worker { keep, slot, thread });
            }
            track.active.store(true, Ordering::Relaxed);
            nap(shared, Duration::from_secs(1));
        }
        for w in workers.values() {
            w.keep.store(false, Ordering::Relaxed);
        }
        for (_, w) in workers {
            let _ = w.thread.join();
        }
        Ok(())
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
pub fn monitor_rect(_index: u32) -> Option<(i32, i32, i32, i32)> {
    None
}
