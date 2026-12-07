//! Nom lisible du jeu enregistré, rangé avec chaque clip (recherche et tri par jeu).
//!
//! Le nom de l'exécutable est souvent obscur (« FactoryGame-Win64-Shipping »). On
//! préfère, dans l'ordre : le dossier du jeu dans la bibliothèque d'un lanceur
//! (Steam, Epic, GOG, Xbox, Riot, Ubisoft, EA…), qui porte presque toujours le nom
//! du jeu ; sinon le titre de sa fenêtre ; sinon l'exécutable, nettoyé.

use std::path::Path;

/// Dossiers de bibliothèque : le dossier qui suit le dernier de ces repères est le jeu.
const LIBRARIES: &[&[&str]] = &[
    &["steamapps", "common"],
    &["epic games"],
    &["gog galaxy", "games"],
    &["gog games"],
    &["xboxgames"],
    &["riot games"],
    &["ubisoft game launcher", "games"],
    &["ea games"],
    &["origin games"],
    &["rockstar games"],
    &["battle.net", "games"],
    &["amazon games", "library"],
    &["heroic"],
];

/// Dossiers qui ne nomment pas un jeu (le lanceur lui-même, un dossier technique).
const NOT_A_GAME: &[&str] = &["launcher", "epic online services", "directxredist", "steamworks shared", "riot client", "common", "content"];

/// Nom du jeu d'après le chemin de son exécutable, s'il est dans une bibliothèque connue.
pub fn from_path(exe: &Path) -> Option<String> {
    let parts: Vec<String> = exe
        .parent()?
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    let low: Vec<String> = parts.iter().map(|p| p.to_lowercase()).collect();
    for lib in LIBRARIES {
        let n = lib.len();
        if low.len() <= n {
            continue;
        }
        for i in (0..=low.len() - n - 1).rev() {
            if lib.iter().enumerate().all(|(k, w)| low[i + k] == *w) {
                let name = parts[i + n].trim();
                if !name.is_empty() && !NOT_A_GAME.contains(&name.to_lowercase().as_str()) {
                    return Some(name.to_string());
                }
            }
        }
    }
    None
}

/// Titre de fenêtre utilisable comme nom de jeu (court, pas un titre technique).
fn from_title(title: &str) -> Option<String> {
    let t = title.trim();
    let n = t.chars().count();
    if n < 2 || n > 60 {
        return None;
    }
    let low = t.to_lowercase();
    if ["unreal", "unity", "direct3d", "d3d", "opengl", "vulkan", "window", "default ime"].iter().any(|k| low == *k || low.starts_with(&format!("{k} "))) {
        return None;
    }
    Some(t.to_string())
}

/// Exécutable nettoyé : « FactoryGame-Win64-Shipping.exe » → « FactoryGame ».
pub fn from_exe(exe_name: &str) -> String {
    let mut s = exe_name.trim().to_string();
    if s.to_lowercase().ends_with(".exe") {
        s.truncate(s.len() - 4);
    }
    for suffix in ["-win64-shipping", "-wingdk-shipping", "-win64-test", "_x64", "-x64", "_dx12", "_dx11", "64"] {
        if s.to_lowercase().ends_with(suffix) && s.len() > suffix.len() + 1 {
            s.truncate(s.len() - suffix.len());
        }
    }
    s.trim_matches(|c: char| c == '-' || c == '_' || c == ' ').to_string()
}

/// Nom affiché du jeu : bibliothèque du lanceur, titre de la fenêtre, exécutable.
pub fn label(exe: Option<&Path>, exe_name: &str, window_title: &str) -> String {
    exe.and_then(from_path)
        .or_else(|| from_title(window_title))
        .unwrap_or_else(|| from_exe(exe_name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn p(s: &str) -> PathBuf {
        PathBuf::from(s.replace('\\', "/"))
    }

    #[test]
    fn game_names() {
        let sat = p(r"D:\SteamLibrary\steamapps\common\Satisfactory\FactoryGame\Binaries\Win64\FactoryGame-Win64-Shipping.exe");
        assert_eq!(label(Some(&sat), "FactoryGame-Win64-Shipping.exe", "Satisfactory  "), "Satisfactory");
        let sdv = p(r"C:\Program Files (x86)\Steam\steamapps\common\Stardew Valley\Stardew Valley.exe");
        assert_eq!(label(Some(&sdv), "Stardew Valley.exe", ""), "Stardew Valley");
        let fn_ = p(r"C:\Program Files\Epic Games\Fortnite\FortniteGame\Binaries\Win64\FortniteClient-Win64-Shipping.exe");
        assert_eq!(label(Some(&fn_), "FortniteClient-Win64-Shipping.exe", "Fortnite  "), "Fortnite");
        let val = p(r"C:\Riot Games\VALORANT\live\ShooterGame\Binaries\Win64\VALORANT-Win64-Shipping.exe");
        assert_eq!(label(Some(&val), "VALORANT-Win64-Shipping.exe", ""), "VALORANT");
        // Hors bibliothèque : le titre de la fenêtre, sinon l'exécutable nettoyé.
        let other = p(r"C:\Jeux\mc\javaw.exe");
        assert_eq!(label(Some(&other), "javaw.exe", "Minecraft 1.21.4"), "Minecraft 1.21.4");
        assert_eq!(label(Some(&other), "FactoryGame-Win64-Shipping.exe", ""), "FactoryGame");
        assert_eq!(label(None, "eldenring.exe", "   "), "eldenring");
        // Le lanceur lui-même n'est pas un jeu.
        let launcher = p(r"C:\Program Files\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe");
        assert_eq!(from_path(&launcher), None);
    }
}
