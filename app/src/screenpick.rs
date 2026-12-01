//! Pipette d'écran : couleur du pixel sous la souris, n'importe où sur le bureau
//! (tous les écrans). Un clic gauche prend la couleur, un clic droit ou Échap annule.
//! Les clics sont interceptés (crochet souris bas niveau) : ils n'atteignent pas la
//! fenêtre survolée.

use std::sync::atomic::{AtomicU8, Ordering};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{GetDC, GetPixel, ReleaseDC, CLR_INVALID};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetCursorPos, PeekMessageW, SetWindowsHookExW, TranslateMessage,
    UnhookWindowsHookEx, MSG, PM_REMOVE, WH_MOUSE_LL, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_RBUTTONDOWN, WM_RBUTTONUP,
};

// 0 : en attente ; 1 : gauche enfoncé ; 2 : gauche relâché (couleur prise) ;
// 3 : droit enfoncé ; 4 : droit relâché (annulé).
static STATE: AtomicU8 = AtomicU8::new(0);

unsafe extern "system" fn mouse_hook(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code >= 0 {
        let msg = wp as u32;
        if matches!(msg, WM_LBUTTONDOWN | WM_LBUTTONUP | WM_RBUTTONDOWN | WM_RBUTTONUP) {
            let cur = STATE.load(Ordering::SeqCst);
            let next = match (cur, msg) {
                (0, WM_LBUTTONDOWN) => 1,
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

fn pixel(x: i32, y: i32) -> Option<String> {
    unsafe {
        let dc = GetDC(std::ptr::null_mut());
        if dc.is_null() {
            return None;
        }
        let c = GetPixel(dc, x, y);
        ReleaseDC(std::ptr::null_mut(), dc);
        (c != CLR_INVALID).then(|| format!("#{:02x}{:02x}{:02x}", c & 0xff, (c >> 8) & 0xff, (c >> 16) & 0xff))
    }
}

/// Attend le clic (60 s au plus). `on_move` reçoit la couleur survolée à chaque changement.
/// Renvoie la couleur et la position (pixels physiques de l'écran), ou None si annulé.
pub fn pick(mut on_move: impl FnMut(&str)) -> Result<Option<(String, i32, i32)>, String> {
    STATE.store(0, Ordering::SeqCst);
    unsafe {
        let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), GetModuleHandleW(std::ptr::null()), 0);
        if hook.is_null() {
            return Err("Pipette d'écran indisponible.".into());
        }
        let start = Instant::now();
        let mut last = String::new();
        let mut taken: Option<(String, i32, i32)> = None;
        let mut msg: MSG = std::mem::zeroed();
        let result = loop {
            // Le crochet n'est appelé que pendant le traitement des messages de ce fil.
            while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let mut pt = POINT { x: 0, y: 0 };
            GetCursorPos(&mut pt);
            let state = STATE.load(Ordering::SeqCst);
            if state == 0 {
                if let Some(c) = pixel(pt.x, pt.y) {
                    if c != last {
                        on_move(&c);
                        last = c.clone();
                    }
                    taken = Some((c, pt.x, pt.y));
                }
            }
            match state {
                2 => break taken,
                4 => break None,
                _ => {}
            }
            if (GetAsyncKeyState(VK_ESCAPE as i32) as u16) & 0x8000 != 0 || start.elapsed() > Duration::from_secs(60) {
                break None;
            }
            std::thread::sleep(Duration::from_millis(12));
        };
        UnhookWindowsHookEx(hook);
        Ok(result)
    }
}
