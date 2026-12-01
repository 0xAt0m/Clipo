//! Pipette d'écran : couleur du pixel sous la souris, n'importe où sur le bureau
//! (tous les écrans). Un clic gauche prend la couleur, un clic droit ou Échap annule.
//! Les clics sont interceptés (crochet souris bas niveau) : ils n'atteignent pas la
//! fenêtre survolée.
//!
//! Le crochet bas niveau bloque toute la souris de Windows tant qu'il n'a pas répondu :
//! chaque mouvement attend que le fil du crochet traite son message. Il a donc son
//! propre fil, qui ne fait qu'attendre les messages (GetMessage) et répond aussitôt.
//! La lecture des pixels, lente (le bureau composé par DWM est relu), se fait sur un
//! autre fil, limitée à une trentaine de fois par seconde et seulement quand la souris
//! a bougé. Sinon, avec une souris à 1000 Hz, les mouvements s'accumulent et le curseur
//! traîne plusieurs secondes derrière la main.

use std::sync::atomic::{AtomicI32, AtomicU8, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetPixel, ReleaseDC,
    SelectObject, CLR_INVALID, SRCCOPY,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetCursorPos, GetMessageW, PeekMessageW, PostThreadMessageW, SetWindowsHookExW,
    TranslateMessage, UnhookWindowsHookEx, MSG, MSLLHOOKSTRUCT, PM_NOREMOVE, WH_MOUSE_LL, WM_LBUTTONDOWN,
    WM_LBUTTONUP, WM_QUIT, WM_RBUTTONDOWN, WM_RBUTTONUP,
};

// 0 : en attente ; 1 : gauche enfoncé ; 2 : gauche relâché (couleur prise) ;
// 3 : droit enfoncé ; 4 : droit relâché (annulé).
static STATE: AtomicU8 = AtomicU8::new(0);
// Position du clic gauche (pixels physiques).
static CLICK_X: AtomicI32 = AtomicI32::new(0);
static CLICK_Y: AtomicI32 = AtomicI32::new(0);

// Doit rester très court : Windows attend sa réponse avant de bouger le curseur.
unsafe extern "system" fn mouse_hook(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code >= 0 {
        let msg = wp as u32;
        if matches!(msg, WM_LBUTTONDOWN | WM_LBUTTONUP | WM_RBUTTONDOWN | WM_RBUTTONUP) {
            let cur = STATE.load(Ordering::SeqCst);
            let next = match (cur, msg) {
                (0, WM_LBUTTONDOWN) => {
                    let info = &*(lp as *const MSLLHOOKSTRUCT);
                    CLICK_X.store(info.pt.x, Ordering::SeqCst);
                    CLICK_Y.store(info.pt.y, Ordering::SeqCst);
                    1
                }
                (0, WM_RBUTTONDOWN) => 3,
                (1, WM_LBUTTONUP) => 2,
                (3, WM_RBUTTONUP) => 4,
                (c, _) => c,
            };
            STATE.store(next, Ordering::SeqCst);
            return 1;
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wp, lp)
}

/// Fil du crochet : installe le crochet, puis ne fait que traiter les messages
/// jusqu'à WM_QUIT. Envoie son identifiant (ou None si le crochet a échoué).
fn hook_thread(ready: mpsc::Sender<Option<u32>>) {
    unsafe {
        let mut msg: MSG = std::mem::zeroed();
        // Crée la file de messages du fil avant de donner son identifiant.
        PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
        let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), GetModuleHandleW(std::ptr::null()), 0);
        if hook.is_null() {
            let _ = ready.send(None);
            return;
        }
        let _ = ready.send(Some(GetCurrentThreadId()));
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        UnhookWindowsHookEx(hook);
    }
}

/// Couleur d'un pixel de l'écran : copie 1×1 en mémoire (bien plus rapide que
/// GetPixel directement sur l'écran).
fn pixel(x: i32, y: i32) -> Option<String> {
    unsafe {
        let screen = GetDC(std::ptr::null_mut());
        if screen.is_null() {
            return None;
        }
        let mem = CreateCompatibleDC(screen);
        let bmp = CreateCompatibleBitmap(screen, 1, 1);
        let mut c = CLR_INVALID;
        if !mem.is_null() && !bmp.is_null() {
            let old = SelectObject(mem, bmp);
            if BitBlt(mem, 0, 0, 1, 1, screen, x, y, SRCCOPY) != 0 {
                c = GetPixel(mem, 0, 0);
            }
            SelectObject(mem, old);
        }
        if !bmp.is_null() {
            DeleteObject(bmp);
        }
        if !mem.is_null() {
            DeleteDC(mem);
        }
        ReleaseDC(std::ptr::null_mut(), screen);
        (c != CLR_INVALID).then(|| format!("#{:02x}{:02x}{:02x}", c & 0xff, (c >> 8) & 0xff, (c >> 16) & 0xff))
    }
}

/// Attend le clic (60 s au plus). `on_move` reçoit la couleur survolée à chaque changement.
/// Renvoie la couleur et la position (pixels physiques de l'écran), ou None si annulé.
pub fn pick(mut on_move: impl FnMut(&str)) -> Result<Option<(String, i32, i32)>, String> {
    STATE.store(0, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    let worker = std::thread::Builder::new()
        .name("pipette-crochet".into())
        .spawn(move || hook_thread(tx))
        .map_err(|e| e.to_string())?;
    let Ok(Some(tid)) = rx.recv() else {
        let _ = worker.join();
        return Err("Pipette d'écran indisponible.".into());
    };

    let start = Instant::now();
    let mut last_color = String::new();
    let mut last_pos: Option<(i32, i32)> = None;
    let result = loop {
        match STATE.load(Ordering::SeqCst) {
            2 => {
                // Le clic n'a rien changé à l'écran (il a été intercepté) : on relit le
                // pixel exactement là où il a eu lieu.
                let (x, y) = (CLICK_X.load(Ordering::SeqCst), CLICK_Y.load(Ordering::SeqCst));
                break pixel(x, y).map(|c| (c, x, y));
            }
            4 => break None,
            0 => {
                let mut pt = POINT { x: 0, y: 0 };
                unsafe { GetCursorPos(&mut pt) };
                if last_pos != Some((pt.x, pt.y)) {
                    last_pos = Some((pt.x, pt.y));
                    if let Some(c) = pixel(pt.x, pt.y) {
                        if c != last_color {
                            on_move(&c);
                            last_color = c;
                        }
                    }
                }
            }
            _ => {}
        }
        let esc = unsafe { GetAsyncKeyState(VK_ESCAPE as i32) as u16 } & 0x8000 != 0;
        if esc || start.elapsed() > Duration::from_secs(60) {
            break None;
        }
        std::thread::sleep(Duration::from_millis(30));
    };

    unsafe { PostThreadMessageW(tid, WM_QUIT, 0, 0) };
    let _ = worker.join();
    Ok(result)
}
