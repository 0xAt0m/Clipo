# Clipo

Clips de jeu et montage de base pour Windows 10/11, en version minimaliste.

- **Un raccourci** (Alt + F10 par défaut) enregistre les X dernières secondes ou minutes.
- **Pistes son séparées** : Jeu (le jeu seul, sans la musique à côté), Vocal (Discord), Micro — sans pilote ni câble virtuel.
- **Montage simple** : volume par piste avec formes d'onde, durée ajustable en glissant les bords, coupes (y compris au milieu), texte, image, vidéo insérée.
- **Export compressé** : Original, 100 Mo, 50 Mo ou 10 Mo (le dernier choix est mémorisé).
- **Clips d'autres logiciels** : ajoutez leur dossier (SteelSeries GG, OBS…) dans Réglages → Bibliothèque ; les pistes audio séparées sont reconnues.
- **Léger** : par défaut, le buffer ne tourne que pendant un jeu ; hors jeu, seul un petit processus reste en fond. La fenêtre (et son moteur web) est détruite dès qu'on la ferme.
- **Raccourcis configurables** : clip, activation du buffer et toutes les touches de l'éditeur (Réglages → Raccourcis).

## Installer

1. Onglet **Actions** du dépôt → dernier build réussi → artefact **Clipo-installateur**.
   (Ou onglet **Releases** si une version `v*` a été publiée.)
2. Lancer `Clipo_x.y.z_x64-setup.exe`. Windows SmartScreen affiche un avertissement
   (l'installateur n'est pas signé) : « Informations complémentaires » → « Exécuter quand même ».

Pour publier une version : `git tag v0.1.0 && git push --tags`.

## Utiliser

| Action | Comment |
|---|---|
| Enregistrer un clip | Raccourci global, bouton « Enregistrer un clip », ou clic droit sur l'icône de la zone de notification. Un son Windows confirme. |
| Activer / désactiver le buffer | Alt + F9, clic sur la pastille, ou menu de l'icône. |
| Retoucher un clip | Cliquer un clip (Retouche rapide). **Couper** (S) à la tête de lecture, cliquer un morceau, **Supprimer** (C). Ctrl+Z annule, Ctrl+Y rétablit, Échap revient aux clips. |
| Assembler plusieurs clips | Cocher des vignettes (case, Ctrl + clic ou Maj + clic) puis **Montage**, ou bouton **Montage** dans la Retouche rapide (nouveau montage ou ajout à un montage existant). Voir [Montage](#montage). |
| Retrouver ses montages | Onglet **Montages** à côté des clips : ouvrir, renommer, dupliquer, supprimer. Enregistrement automatique. |
| Régler le son | Curseur par piste, à gauche de sa forme d'onde. |
| Ajouter | **+ Texte**, **+ Image** (calques à déplacer à la souris), **+ Vidéo** (insérée à la tête de lecture). |
| Ajuster la durée | Maintenir le clic gauche sur un bord d'un morceau et glisser. La trame garde la durée d'origine : seuls les bords bougent, les parties retirées restent hachurées et se récupèrent en glissant un bord. |
| Partager | Choisir le niveau de compression (et, si vous voulez, **Ajouter mon logo**), puis glisser le fichier dans Discord. |
| Extraire l'audio | **Extraire l'audio** : cocher une ou plusieurs pistes, un seul fichier mélangé ou un fichier par piste, MP3 ou WAV. Le montage (coupes, volumes) est appliqué. |
| Supprimer le clip | Bouton **Supprimer le clip** dans l'éditeur (ou depuis la bibliothèque). |

Les clips sont des `.mp4` standards : première piste audio = mixage (lisible partout),
pistes suivantes = Jeu / Vocal / Micro / Soundboard. Le dossier `.clipo` à côté des clips contient les
vignettes, les pistes pour l'aperçu et les projets de montage.

### Quand le buffer tourne

Réglages → Clip → **Buffer actif** :

| Mode | Comportement |
|---|---|
| Uniquement en jeu (défaut) | Démarre dès qu'un jeu est détecté, s'arrête 10 s après sa fermeture. Pastille bleue « En veille » hors jeu : aucune capture, GPU au repos. |
| En permanence | Tourne tout le temps, même sur le bureau (sollicite le GPU). |
| Au raccourci | Alt + F9 (modifiable) l'allume et l'éteint, avec une note brève aiguë ou grave. |

**Lancer le buffer au démarrage de Clipo** (Réglages → Clip) : allumé ou éteint au lancement, quel que soit le mode (par défaut : éteint en mode « Au raccourci », allumé sinon).

Dans tous les modes, le raccourci d'activation, la pastille et le menu de l'icône servent d'interrupteur.

### Raccourcis

Tous modifiables dans Réglages → Raccourcis (cliquer la touche, puis appuyer sur la nouvelle).

| Action | Défaut |
|---|---|
| Enregistrer un clip (global) | Alt + F10 |
| Activer / désactiver le buffer (global) | Alt + F9 |
| Lecture / pause | Espace |
| Couper à la tête de lecture | S |
| Supprimer la sélection | C |
| Annuler / Rétablir | Ctrl + Z / Ctrl + Y |
| Retour aux clips | Échap |
| Reculer / avancer d'une seconde | ← / → |
| Image précédente / suivante | Maj + ← / Maj + → |
| Supprimer le clip / Extraire l'audio | aucun (à choisir) |

Les raccourcis de l'éditeur suivent la lettre imprimée sur la touche (AZERTY compris).

Le **Montage** a sa propre section dans Réglages → Raccourcis. Les actions communes gardent les mêmes touches (Espace, S, C, Ctrl + Z / Y, Échap, flèches) ; en plus :

| Action (Montage) | Défaut |
|---|---|
| Retirer en laissant le trou | Suppr |
| Retour aux montages | Échap |
| Coupe précédente / suivante | ↑ / ↓ |
| Magnétisme oui / non | N |
| Zoom de la timeline / toute la timeline | + et - / Maj + Z (et Ctrl + molette) |
| Point-clé à la tête de lecture | K |
| Ajouter un texte | T |
| Dupliquer / tout sélectionner | Ctrl + D / Ctrl + A |
| Exporter | Ctrl + E |

### Discord

Rien à configurer dans Discord. Windows fournit directement à Clipo le son de l'application
indiquée dans Réglages → Son → Application (`Discord.exe`).

### Piste « Jeu »

Clipo isole le son de l'application au premier plan en plein écran (ou fenêtré sans bordure) et
la garde comme « jeu » tant qu'elle tourne. La musique ou le navigateur à côté ne sont pas
enregistrés. Si la détection se trompe, indiquez le nom de l'exécutable dans Réglages → Son → Jeu.
Tant qu'aucun jeu n'est détecté, la piste Jeu reste vide.

### Pistes d'applications

Chaque application qui joue du son (Spotify, Firefox, Chrome…) est enregistrée sur sa propre
piste, nommée d'après elle, sauf le jeu, l'application vocale, la soundboard, Clipo et les
applications exclues (Réglages → Son). 6 applications au plus en même temps. Un clip ne garde
que les pistes des applications audibles pendant le clip. La séparation se fait par processus :
tous les onglets d'un navigateur partagent la même piste.

### Piste « Soundboard »

Uniquement les sons de la soundboard Echobox (`Echobox.exe`), sans la voix. La capture par
application de Windows ne peut pas servir ici : elle prend tous les flux d'un processus,
quel que soit l'appareil de sortie, donc aussi le flux voix + sons envoyé à CABLE Input.
La soundboard publie elle-même une copie de son mélange « sons seuls » dans le tube nommé
`\\.\pipe\SoundboardW11.Clipo` (protocole décrit dans `core/src/soundboard.rs`). Clipo s'y
reconnecte seul quand la soundboard démarre ou redémarre. Réglages → Son : activation, nom de
la piste, exécutable, retard (40 ms par défaut).

Le micro utilise le rôle « Console » de Windows et n'est jamais un appareil CABLE.
Aucun appareil n'est ouvert en mode exclusif.

### Ce qui est filmé

Quand un jeu est détecté, Clipo ne filme que sa fenêtre (pas le second écran). Un jeu est
l'application au premier plan lancée par Steam, Ubisoft Connect, Epic, Battle.net, Riot, EA… ou
occupant tout l'écran. Sans jeu détecté, c'est l'écran choisi dans Réglages → Vidéo qui est filmé.

### Sous-titres automatiques

Bouton **Sous-titres** de l'éditeur (ou Réglages → Sous-titres → « Générer à l'ouverture d'un clip »).

- **Transcription locale** avec [whisper.cpp](https://github.com/ggml-org/whisper.cpp) : rien n'est envoyé en ligne. Le modèle est téléchargé une seule fois (Précis, large-v3-turbo, 574 Mo, par défaut ; ou Rapide, small, 190 Mo). La carte graphique sert si elle est disponible (Vulkan), sinon le processeur, en priorité basse : le jeu et l'enregistrement passent avant.
- **Voix** : la piste Micro (toi) et la piste Vocal (Discord) sont transcrites séparément ; sur la piste Discord, chaque ami est reconnu (sherpa-onnx, modèle de 28 Mo téléchargé une fois) et reçoit sa couleur. Sans pistes séparées : le son du clip.
- **Style TikTok / Shorts** : groupes de 2 à 5 mots, mot prononcé surligné (couleur de sa voix), apparition animée. Mêmes options de style que les textes.
- **Correction** : chaque ligne se corrige dans le panneau (les mots incertains sont signalés) et peut changer de voix ; « + Ajouter une ligne ici » ajoute un passage non transcrit à la tête de lecture ; une voix se renomme, change de couleur, se masque, ou se fusionne avec une autre (menu ≡, quand un ami est compté deux fois).
- **Voix mémorisées** : ☆ à côté d'une voix (après lui avoir donné un prénom) garde son empreinte vocale, localement ; dans les clips suivants, elle est reconnue et prend son prénom et sa couleur. Ton profil fixe le nom et la couleur de la piste Micro. Liste dans Réglages → Sous-titres.
- **Durée** : glisser une ligne sur la bande « Sous-titres » la déplace, tirer ses bords change sa durée ; réglage fin (Début, Fin) dans le panneau, qui reste ouvert et suit la lecture (touche U).
- **Placement** : boutons Haut, Milieu, Bas et Centrer ; Ctrl+E centre horizontalement, Ctrl+Maj+E place au milieu, Ctrl+flèches déplacent de 2 % (aussi pour un texte sélectionné).
- **Style par défaut** : style, position et mots par groupe (« Par défaut » dans le panneau, ou Réglages → Sous-titres avec aperçu) ; un style enregistré depuis les sous-titres garde sa position.
- **Voix → ami mémorisé** : menu ≡ d'une voix, « → prénom ».
- **Export** : sous-titres incrustés ; en option (Réglages), un `.srt` et un `.ass` à côté de la vidéo.

### Textes

Polices embarquées (grasses, manuscrites, rétro, gaming…) et polices installées sur Windows, avec aperçu ; taille, couleur ou dégradé, gras, italique, majuscules, contour, ombre, encadré, opacité, espacement des lettres et des lignes, alignement, rotation ; animations d'entrée et de sortie (fondu, pop, glissement, machine à écrire). Un style s'enregistre comme préréglage réutilisable.

### Montage

Pour assembler plusieurs clips (un TikTok, un best-of…). La Retouche rapide reste l'éditeur d'un clip seul ; un montage ne modifie jamais ses clips.

- **Timeline** : V1 pour les clips, V2 et au-dessus pour les images, vidéos et textes ; une ligne de son par piste (Jeu, Vocal, Micro, Soundboard) avec sa forme d'onde, plus Musique et Sons. Lame (S), suppression qui referme le trou (C) ou non (Suppr), rognage par les bords, déplacement, magnétisme, annuler / rétablir sans limite.
- **Son** : volume par piste, par morceau et par passage (double-clic sur une forme d'onde pour poser un point, glisser pour le régler), fondus d'entrée et de sortie, passage muet sur une piste, musique de fond baissée sous les voix (dosage réglable).
- **Image** : transitions à glisser entre deux morceaux (fondu enchaîné, au noir, au blanc, glissement, zoom, volet) ; textes animés ; images et stickers (taille, rotation, opacité) ; points-clés avec courbes douces ; effets en un clic (zoom progressif, punch zoom, secousse, apparition, glissement).
- **Suivi d'un objet** : tracer un cadre sur l'aperçu ; Clipo suit l'objet (sur une petite version du clip, annulable) pour un texte ou un sticker qui suit, un zoom qui suit ou un recadrage 9:16 qui suit l'action. Glisser le cadre vert corrige le suivi à partir de cet instant.
- **Formats** : 16:9, 9:16 (1080 × 1920), 1:1, 4:5, modifiables à tout moment. En 9:16 : fond flouté et assombri, clip légèrement agrandi et placé selon les textes ; zones cachées par TikTok et Instagram affichables.
- **Export** : TikTok / Reels / Shorts (H.264, AAC 44,1 kHz, 30 ou 60 i/s, limites de durée signalées), Discord (100, 50 ou 20 Mo) ou Original, dans le dossier des clips, sous-dossier `Montages`.
- **Logo de chaîne** : Réglages → Montage → Logo (coin, taille, marge, opacité, aperçu). Case « Ajouter mon logo » à l'export du montage et au Partager de la Retouche rapide ; en 9:16, placé hors des zones cachées.
- **Fichiers** : chaque montage est un fichier `.clipo/montages/<id>.json` qui pointe vers les clips. Un clip déplacé ou supprimé est signalé en rouge, avec une proposition pour le retrouver ; le montage n'est jamais perdu.
- **Aperçu** : composé en direct, au plus près de l'export. Quand il est approché (flou du fond, musique baissée sous les voix, transitions autres que les fondus, volumes au-dessus de 100 %), une étiquette jaune le dit.

### Partager et enregistrer une copie

**Partager** prépare un fichier compressé temporaire et l'affiche dans une fenêtre : glissez-le
dans Discord. **Enregistrer une copie** crée un nouveau clip avec le montage, sans toucher à l'original.

### Mises à jour

Au démarrage, Clipo lit `latest.json` dans la dernière release GitHub. Si une version plus
récente existe : notification Windows, entrée « Installer la mise à jour » dans le menu de
l'icône, bandeau dans la fenêtre. Rien n'est installé sans clic. Réglages → Application →
Mises à jour : version installée et bouton « Rechercher » pour vérifier à la demande. L'installateur est vérifié
(signature) avant d'être lancé, puis Clipo redémarre.

Publier : monter la version (`app/tauri.conf.json`, `app/Cargo.toml`, `core/Cargo.toml`),
écrire `notes/v<version>.md`, pousser sur `main`. Le build signe l'installateur avec le secret
`TAURI_SIGNING_PRIVATE_KEY` du dépôt et publie la release avec `latest.json`. Sans ce secret,
rien n'est publié. **La clé privée ne doit jamais être perdue** : sans elle, les installations
existantes ne pourront plus accepter de mise à jour.

### Son de confirmation

Deux notes brèves, la seconde un ton plus haut. Réglages → Clip permet de le couper ou de le
remplacer par n'importe quel fichier `.wav`.

### Changer de PC

Réglages → **Changer de PC** :

1. Sur l'ancien PC, **Exporter…** : cocher « Réglages et profils » (raccourcis, pistes,
   sous-titres, voix mémorisées, styles de texte, son de confirmation) et/ou « Clips et
   montages » (vidéos, projets de montage, images et vidéos insérées), puis choisir le dossier
   où enregistrer l'archive (`Clipo-export-AAAA-MM-JJ.zip`). Les clips des dossiers supplémentaires (SteelSeries, OBS…)
   sont facultatifs.
2. Copier ce fichier sur le nouveau PC (clé USB, disque, cloud).
3. Sur le nouveau PC, **Importer…** et choisir le fichier.

Les clips arrivent dans le dossier des clips du nouveau PC, avec leur date d'origine ; un clip
déjà présent n'est pas dupliqué (l'import peut être relancé sans risque). Les chemins écrits
dans les montages sont adaptés. Le dossier des clips, l'écran et le micro du nouveau PC sont
gardés (le micro de l'archive est repris s'il existe ici) ; les voix et styles déjà
présents sur le nouveau PC sont conservés.

### En cas de problème de capture

Si la pastille devient orange, cliquez dessus : le diagnostic affiche le journal, à copier.
Clipo bascule de lui-même sur une méthode de capture de secours (plus lourde) si la méthode
légère échoue.

## Fonctionnement

```
core/   moteur (Rust, sans interface)
  recorder.rs  ffmpeg capture l'écran (ddagrab) → encodeur GPU → segments de 2 s, purge continue
  capture.rs   WASAPI : capture par application (vocal, jeu, ou chaque appli hors jeu), micro
  soundboard.rs  piste Soundboard : lecture du tube nommé publié par la soundboard
  watch.rs     suivi permanent et léger du jeu, du vocal, de la soundboard et des processus
  audio.rs     tampon circulaire par piste, calé sur une horloge commune
  clip.rs      assemblage du clip (vidéo copiée sans réencodage) + bibliothèque
  export.rs    retouche rapide → commande ffmpeg
  montage.rs   espace Montage : projet versionné, graphe ffmpeg (transitions, enveloppes, 9:16, logo)
  tracking.rs  suivi d'objet (corrélation de gabarit sur images réduites, lissage)
app/    application Tauri : zone de notification, raccourci global, commandes
ui/     interface (HTML/CSS/JS sans dépendance ni étape de build)
```

Encodeur choisi automatiquement : NVIDIA NVENC, AMD AMF, Intel Quick Sync, sinon x264.

## Limites connues

- **Windows 10 version 2004 minimum** (capture audio par application).
- Le buffer vidéo est écrit sur disque dans `%TEMP%\Clipo` (≈ 110 Mo par minute à 15 Mbit/s).
- Résolution « Native » = chemin sans copie, le plus léger. 1080p/720p passent par le processeur.
- Certains jeux en plein écran exclusif ou protégés par anti-triche peuvent bloquer la capture
  d'écran ou le raccourci : utiliser le mode fenêtré sans bordure.
- Si le son paraît décalé de l'image : Réglages → Décalage du son.
- L'aperçu plafonne le volume à 100 % ; l'amplification (jusqu'à 200 %) s'applique à l'export.
- Montage : le suivi d'objet garde la taille du cadre de départ (il suit la position, pas un zoom de l'objet) ; les montages ne sont pas encore inclus dans « Changer de PC ».

## Développer

Prérequis : Rust, `cargo install tauri-cli --version "^2"`, et un `ffmpeg.exe` (build GPL de
[BtbN](https://github.com/BtbN/FFmpeg-Builds/releases)) copié dans `app/resources/`.

```
cargo test -p clipo-core      # tests du moteur
cd app && cargo tauri dev     # application en mode développement
cd app && cargo tauri build   # installateur dans target/release/bundle/nsis
```

ffmpeg est distribué sous licence GPL ; Clipo l'appelle comme programme séparé.
