'use strict';
const TAURI = window.__TAURI__;
const invoke = TAURI.core.invoke;
const fileSrc = TAURI.core.convertFileSrc;
const listen = TAURI.event.listen;
const dialog = TAURI.dialog;

const $ = (s, r = document) => r.querySelector(s);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
let uidSeq = Date.now();
const uid = () => (uidSeq++).toString(36);

function fmt(t, tenths = true) {
  t = Math.max(0, t);
  const m = Math.floor(t / 60), s = t - m * 60;
  return tenths ? `${m}:${s.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
}
function fmtBuffer(sec) {
  return sec < 60 ? `${sec} dernières secondes` : sec === 60 ? 'la dernière minute' : `${sec / 60} dernières minutes`;
}
// Disposition du clavier (AZERTY…) : les raccourcis globaux sont des touches physiques,
// affichées avec la lettre réellement imprimée sur le clavier.
let layout = null;
navigator.keyboard?.getLayoutMap?.().then(m => { layout = m; }).catch(() => {});
const KEY_NAMES = {
  Space: 'Espace', Escape: 'Échap', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Delete: 'Suppr', Backspace: 'Retour arrière', Enter: 'Entrée', Shift: 'Maj', Home: 'Début', End: 'Fin',
  PageUp: 'Page préc.', PageDown: 'Page suiv.', Insert: 'Inser', PrintScreen: 'Impr. écran',
  ScrollLock: 'Arrêt défil.', Plus: '+',
};
function prettyKey(k) {
  if (!k) return 'Aucun';
  return k.split('+').map(p => {
    if (/^(Key[A-Z]|Digit\d)$/.test(p)) return (layout?.get(p) || p.replace(/^Key|^Digit/, '')).toUpperCase();
    if (/^Numpad/.test(p)) return p.replace(/^Numpad/, 'Num ');
    return KEY_NAMES[p] || p;
  }).join(' + ');
}

// Raccourcis de l'éditeur : identifiés par le caractère de la touche (e.key), et non par
// sa position physique, pour que « Ctrl + Z » soit bien la touche Z sur un clavier AZERTY.
function comboOf(e) {
  let k = e.key;
  if (!k || ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'Dead', 'Unidentified', 'OS', 'Process'].includes(k)) return null;
  if (k === ' ' || k === 'Spacebar') k = 'Space';
  else if (k === '+') k = 'Plus';
  else if (k.length === 1) k = k.toUpperCase();
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(k);
  return parts.join('+');
}

const EDITOR_ACTIONS = [
  ['play', 'Lecture / pause', 'Space'],
  ['split', 'Couper à la tête de lecture', 'S'],
  ['join', 'Refusionner des morceaux coupés (Ctrl+clic pour en choisir plusieurs)', 'F'],
  ['delete', 'Supprimer la sélection', 'C'],
  ['undo', 'Annuler', 'Ctrl+Z'],
  ['redo', 'Rétablir', 'Ctrl+Y'],
  ['back', 'Retour aux clips', 'Escape'],
  ['seekBack', 'Reculer d\'une seconde', 'ArrowLeft'],
  ['seekFwd', 'Avancer d\'une seconde', 'ArrowRight'],
  ['frameBack', 'Image précédente', 'Shift+ArrowLeft'],
  ['frameFwd', 'Image suivante', 'Shift+ArrowRight'],
  ['subs', 'Ouvrir / fermer les sous-titres', 'U'],
  ['addSub', 'Ajouter un sous-titre à la tête de lecture', 'T'],
  ['posCenterH', 'Centrer horizontalement (sous-titres ou texte choisi)', 'Ctrl+E'],
  ['posCenter', 'Centrer au milieu de l\'image', 'Ctrl+Shift+E'],
  ['posUp', 'Monter de 2 %', 'Ctrl+ArrowUp'],
  ['posDown', 'Descendre de 2 %', 'Ctrl+ArrowDown'],
  ['posLeft', 'Décaler à gauche de 2 %', 'Ctrl+ArrowLeft'],
  ['posRight', 'Décaler à droite de 2 %', 'Ctrl+ArrowRight'],
  ['deleteClip', 'Supprimer le clip', ''],
  ['extract', 'Extraire l\'audio', ''],
];
function editorKeys() {
  const m = {};
  for (const [id, , def] of EDITOR_ACTIONS) m[id] = cfg?.editor_keys?.[id] ?? def;
  return m;
}
function toast(msg, opts = {}) {
  const t = el('div', 'toast' + (opts.error ? ' err' : ''));
  t.append(el('span', null, msg));
  if (opts.action) {
    const a = el('a', null, opts.action.label);
    a.onclick = opts.action.run;
    t.append(a);
  }
  $('#toasts').append(t);
  setTimeout(() => t.remove(), opts.error ? 7000 : 4000);
}
const fail = e => toast(String(e), { error: true });

// Menu contextuel (clic droit). Entrées : { label, run, color, on, danger, disabled, key },
// { head: 'Titre' }, { sep: true } ou { sep: 'Titre de section' }.
function closeCtxMenu() { document.querySelector('.vmenu')?.remove(); }
function placeMenu(m, x, y) {
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
  m.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
  const away = e => { if (!m.contains(e.target)) close(); };
  const key = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  function close() {
    m.remove();
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', key, true);
  }
  setTimeout(() => {
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key, true);
  });
  return close;
}
function ctxMenu(ev, items) {
  ev.preventDefault?.();
  ev.stopPropagation?.();
  closeCtxMenu();
  const m = el('div', 'vmenu ctx');
  let close = () => m.remove();
  for (const it of items) {
    if (!it) continue;
    if (it.head) { m.append(el('div', 'vmhead', it.head)); continue; }
    if (it.sep) { m.append(el('div', 'vmsep', it.sep === true ? '' : it.sep)); continue; }
    const b = el('button', 'vmitem' + (it.on ? ' on' : '') + (it.danger ? ' danger' : ''));
    b.disabled = !!it.disabled;
    const d = el('i', it.color ? null : 'none');
    if (it.color) d.style.background = it.color;
    b.append(d, el('span', null, it.label));
    if (it.key) b.append(el('kbd', null, it.key));
    b.onclick = () => { close(); it.run(); };
    m.append(b);
  }
  close = placeMenu(m, ev.clientX, ev.clientY);
}
// Coordonnées d'un événement, pour ouvrir un second menu au même endroit.
const ptOf = ev => ({ clientX: ev.clientX, clientY: ev.clientY });

// Une couleur par piste, reprise dans le panneau Son et dans la timeline.
const TRACK_COLORS = ['#4f9dff', '#b07bff', '#3ecf8e', '#f5b83d', '#ff7ab8', '#5ad1d1', '#ff8a5c', '#a3d65c', '#8f9bff', '#d9a066'];
const ICON_LOW = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/></svg>';
const ICON_HIGH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>';

// ───────────────────────────── État général ─────────────────────────────
let cfg = null;
let status = null;
let clips = [];

// État de la piste Soundboard dans les réglages.
// Applications : celles qui ont une piste en ce moment (avec « Exclure ») et les exclues.
function paintApps() {
  if (!cfg || !status) return;
  const now = $('#s-apps-now');
  if (!now) return;
  const ex = cfg.app_exclude || [];
  const exKey = n => n.trim().toLowerCase().replace(/\.exe$/, '');
  const sig = JSON.stringify([status.apps, ex, cfg.record_apps]);
  if (now.dataset.sig === sig) return;
  now.dataset.sig = sig;
  now.textContent = '';
  const apps = (status.apps || []).filter(a => !ex.some(x => exKey(x) === exKey(a.exe)));
  if (!cfg.record_apps) now.append(el('small', 'note', 'désactivé'));
  else if (!status.buffering) now.append(el('small', 'note', 'le buffer est arrêté'));
  else if (!apps.length) now.append(el('small', 'note', 'aucune application ne joue de son'));
  for (const a of apps) {
    const chip = el('span', 'chip' + (a.active ? ' on' : ''), a.name);
    chip.title = a.exe;
    const b = el('button', 'x', 'Exclure');
    b.onclick = async e => { e.preventDefault(); await setConfig({ app_exclude: [...ex, a.exe] }); fillSettings(); };
    chip.append(b);
    now.append(chip);
  }
  const box = $('#s-apps-ex');
  box.textContent = '';
  for (const x of ex) {
    const chip = el('span', 'chip', x);
    const b = el('button', 'x', '×');
    b.title = 'Ne plus exclure';
    b.onclick = async e => { e.preventDefault(); await setConfig({ app_exclude: ex.filter(y => y !== x) }); fillSettings(); };
    chip.append(b);
    box.append(chip);
  }
}

function paintMicSourceState() {
  const n = $('#s-micsb-state');
  if (!n || !status || !cfg) return;
  n.textContent = !cfg.mic_from_soundboard
    ? 'désactivé : la piste Micro enregistre toujours le périphérique'
    : {
        soundboard: 'en cours : ta voix nettoyée par la soundboard, sans les sons',
        device: 'soundboard fermée ou trop ancienne (Echobox 0.7.3+) : périphérique utilisé',
      }[status.mic_source] ?? 'quand Echobox est ouverte, sa voix débruitée (sans les sons) remplace le périphérique';
}

function paintSoundboardState() {
  paintMicSourceState();
  const n = $('#s-sbstate');
  if (!n || !status) return;
  n.textContent = {
    off: '',
    absent: 'soundboard fermée : la piste reprendra à son lancement',
    no_stream: status.soundboard_error
      ? `soundboard ouverte, mais pas de flux : ${status.soundboard_error}`
      : 'soundboard ouverte, connexion en cours (le buffer doit être actif)',
    ok: 'connectée : uniquement les sons, sans la voix',
  }[status.soundboard] ?? '';
}

async function refreshStatus() {
  try {
    [cfg, status] = await Promise.all([invoke('get_config'), invoke('get_status')]);
  } catch (e) { return; }
  const pill = $('#status');
  const key = prettyKey(cfg.hotkey);
  pill.className = 'pill';
  let text, title = 'Cliquer pour désactiver le buffer';
  if (!status.ffmpeg_ok) { pill.classList.add('warn'); text = 'ffmpeg introuvable'; title = 'Ouvrir le diagnostic'; }
  else if (status.video_trouble) { pill.classList.add('warn'); text = "Capture de l'écran impossible"; title = 'Ouvrir le diagnostic'; }
  else if (status.buffering) { pill.classList.add('on'); text = `Actif · ${fmt(cfg.buffer_seconds, false)} · ${key}`; }
  else if (!cfg.buffer_enabled) {
    text = cfg.buffer_mode === 'manual' && cfg.toggle_hotkey ? `Désactivé · ${prettyKey(cfg.toggle_hotkey)} pour l'activer` : 'Désactivé';
    title = 'Cliquer pour activer le buffer';
  } else if (status.waiting_game) {
    pill.classList.add('idle');
    text = 'En veille · aucun jeu lancé';
    title = "Le buffer démarre tout seul au lancement d'un jeu. Cliquer pour le désactiver.";
  } else text = 'Démarrage…';
  $('#status-text').textContent = text;
  pill.title = title;
  refreshKeyHints();
  paintSoundboardState();
  paintApps();
  $('#btn-clip').disabled = !status.buffering;
  $('#empty-key').textContent = key;
  $('#empty-len').textContent = (cfg.buffer_seconds === 60 ? '' : 'les ') + fmtBuffer(cfg.buffer_seconds);
  if (!$('#settings').hidden) {
    const parts = [];
    if (status.encoder) parts.push(`Encodeur : ${status.encoder}`);
    if (cfg.record_game) parts.push(status.game ? `Jeu isolé : ${status.game}` : 'Aucun jeu détecté (piste Jeu vide)');
    if (cfg.record_voice) parts.push(`${cfg.voice_app} ${status.voice_detected ? 'détecté' : 'non détecté'}`);
    $('#s-encoder').textContent = parts.join(' · ');
  }
}

async function setConfig(patch) {
  try {
    cfg = await invoke('set_config', { cfg: { ...cfg, ...patch } });
  } catch (e) {
    fail(e);
    cfg = await invoke('get_config');
    if (!$('#settings').hidden) fillSettings();
  }
  refreshStatus();
}

async function openDiagnostics() {
  $('#diag-text').textContent = await invoke('get_diagnostics').catch(String);
  $('#diag').hidden = false;
}
$('#status').onclick = () => {
  if (!cfg) return;
  // En cas de souci de capture, la pastille ouvre le diagnostic.
  if (status && (status.video_trouble || !status.ffmpeg_ok)) { openDiagnostics(); return; }
  setConfig({ buffer_enabled: !cfg.buffer_enabled });
};
$('#diag').onclick = e => { if (e.target.id === 'diag' || e.target.closest('[data-close]')) $('#diag').hidden = true; };
$('#diag-copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('#diag-text').textContent); toast('Journal copié.'); } catch (e) { fail('Copie impossible : sélectionnez le texte à la main.'); }
};
$('#btn-clip').onclick = () => invoke('save_clip_now');

// ───────────────────────────── Pages ─────────────────────────────
// Bibliothèque des clips et page des montages : deux onglets dans l'en-tête.
let page = 'clips';
function showPage(name) {
  page = name;
  for (const b of $('#tabs').children) b.classList.toggle('on', b.dataset.tab === name);
  $('#tabs').hidden = false;
  $('#library').hidden = name !== 'clips';
  $('#montages').hidden = name !== 'montages';
  if (name === 'montages') window.refreshMontages?.();
}
for (const b of $('#tabs').children) b.onclick = () => { if (!ed && !window.montageOpen?.()) showPage(b.dataset.tab); };

// ── Sélection de plusieurs clips (case à cocher, Ctrl + clic, Maj + clic) pour un montage,
// dans l'ordre choisi.
let libSel = [];
let libAnchor = null;
function paintSelection() {
  const n = libSel.length;
  $('#lib-select').hidden = n === 0;
  $('#lib-sel-count').textContent = n === 1 ? '1 clip choisi' : `${n} clips choisis`;
  for (const card of $('#grid').children) {
    const k = libSel.indexOf(card.dataset.path);
    card.classList.toggle('picked', k >= 0);
    const badge = card.querySelector('.pickbox');
    if (badge) badge.textContent = k >= 0 ? String(k + 1) : '';
  }
}
function togglePick(path) {
  const k = libSel.indexOf(path);
  if (k >= 0) libSel.splice(k, 1); else libSel.push(path);
  libAnchor = path;
  paintSelection();
}
// Maj + clic : tous les clips affichés entre le dernier choisi et celui-ci, ajoutés dans l'ordre affiché.
function pickRange(path, shown) {
  const paths = shown.map(c => c.path);
  const a = paths.indexOf(libAnchor ?? path), b = paths.indexOf(path);
  if (a < 0) { togglePick(path); return; }
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  const range = a <= b ? paths.slice(lo, hi + 1) : paths.slice(lo, hi + 1).reverse();
  for (const x of range) if (!libSel.includes(x)) libSel.push(x);
  libAnchor = path;
  paintSelection();
}
$('#lib-sel-clear').onclick = () => { libSel = []; paintSelection(); };
$('#lib-sel-montage').onclick = () => window.createMontage?.(libSel.slice()).then(ok => { if (ok) { libSel = []; paintSelection(); } });
$('#lib-sel-add').onclick = e => window.appendMenu?.(e, libSel.slice(), () => { libSel = []; paintSelection(); });

// ───────────────────────────── Bibliothèque ─────────────────────────────
// Recherche (nom, jeu, date) et filtre par jeu.
const NO_GAME = '\u0000';
let libQuery = '';
let libGame = '';
const fold = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const clipDate = c => new Date(c.created_ms).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
// Jeux connus (clips existants), du plus courant au moins courant.
function knownGames() {
  const n = new Map();
  for (const c of clips) if (c.game) n.set(c.game, (n.get(c.game) || 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).map(([g]) => g);
}

// Choix du jeu d'un clip : jeux déjà connus, ou un nom tapé.
function gameMenu(ev, current, onPick) {
  ev.preventDefault?.();
  ev.stopPropagation?.();
  closeCtxMenu();
  const m = el('div', 'vmenu gamemenu');
  m.append(el('div', 'vmhead', 'Jeu du clip'));
  const input = el('input');
  input.type = 'text';
  input.value = current || '';
  input.placeholder = 'Nom du jeu';
  input.spellcheck = false;
  m.append(input);
  let close = () => m.remove();
  const pick = g => { close(); onPick((g || '').trim() || null); };
  const list = el('div');
  m.append(list);
  const fill = () => {
    list.textContent = '';
    const q = fold(input.value);
    for (const g of knownGames().filter(g => !q || fold(g).includes(q)).slice(0, 12)) {
      const b = el('button', 'vmitem' + (g === current ? ' on' : ''));
      b.append(el('i', 'none'), el('span', null, g));
      b.onclick = () => pick(g);
      list.append(b);
    }
  };
  fill();
  input.oninput = fill;
  input.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Enter') pick(input.value);
    if (e.key === 'Escape') close();
  };
  if (current) {
    m.append(el('div', 'vmsep'));
    const none = el('button', 'vmitem');
    none.append(el('i', 'none'), el('span', null, 'Aucun jeu'));
    none.onclick = () => pick(null);
    m.append(none);
  }
  close = placeMenu(m, ev.clientX, ev.clientY);
  input.focus();
  input.select();
}
async function setClipGame(c, game) {
  try { await invoke('set_clip_game', { path: c.path, game }); } catch (e) { fail(e); return false; }
  c.game = game || null;
  return true;
}

async function refreshLibrary(freshPath) {
  try { clips = await invoke('list_clips'); } catch (e) { fail(e); return; }
  renderLibrary(freshPath);
}

function renderGameChips() {
  const box = $('#lib-games');
  box.textContent = '';
  const games = knownGames();
  const none = clips.filter(c => !c.game).length;
  if (libGame && libGame !== NO_GAME && !games.includes(libGame)) libGame = '';
  if (!games.length) return;
  const chip = (label, value, count) => {
    const b = el('button', 'gfilter' + (libGame === value ? ' on' : ''));
    b.append(el('span', null, label), el('small', null, String(count)));
    b.onclick = () => { libGame = libGame === value ? '' : value; renderLibrary(); };
    box.append(b);
  };
  chip('Tous', '', clips.length);
  for (const g of games) chip(g, g, clips.filter(c => c.game === g).length);
  if (none) chip('Sans jeu', NO_GAME, none);
}

function renderLibrary(freshPath) {
  const grid = $('#grid');
  grid.textContent = '';
  $('#empty').hidden = clips.length > 0;
  $('#lib-bar').hidden = clips.length === 0;
  renderGameChips();
  const words = fold(libQuery).split(/\s+/).filter(Boolean);
  const shown = clips.filter(c => {
    if (libGame === NO_GAME ? c.game : libGame && c.game !== libGame) return false;
    if (!words.length) return true;
    const hay = fold([c.name, c.game, c.source, clipDate(c)].join(' '));
    return words.every(w => hay.includes(w));
  });
  $('#lib-none').hidden = !clips.length || shown.length > 0;
  libSel = libSel.filter(p => clips.some(c => c.path === p));
  for (const c of shown) {
    const card = el('div', 'card' + (c.path === freshPath ? ' fresh' : ''));
    card.tabIndex = 0;
    card.dataset.path = c.path;
    const thumb = el('div', 'thumb');
    if (c.thumb) thumb.style.backgroundImage = `url("${fileSrc(c.thumb)}")`;
    thumb.append(el('span', 'dur', fmt(c.duration, false)));
    const actions = el('div', 'actions');
    const bRename = el('button', 'btn', 'Renommer');
    const bShow = el('button', 'btn', 'Dossier');
    const bDel = el('button', 'btn danger', 'Supprimer');
    actions.append(bRename, bShow, bDel);
    thumb.append(actions);
    // Case de sélection pour un montage (numéro = ordre dans le montage).
    const pick = el('button', 'pickbox');
    pick.title = 'Choisir pour un montage (Ctrl + clic ou Maj + clic sur la vignette aussi)';
    pick.setAttribute('aria-label', `Choisir ${c.name} pour un montage`);
    pick.onclick = e => { e.stopPropagation(); if (e.shiftKey) pickRange(c.path, shown); else togglePick(c.path); };
    thumb.append(pick);
    const meta = el('div', 'meta');
    const name = el('div', 'name', c.name);
    const date = el('div', 'date', clipDate(c) +
      (c.tracks.length ? ` · ${c.tracks.length} pistes` : '') + (c.source && c.source !== c.game ? ` · ${c.source}` : ''));
    const game = el('button', 'gametag' + (c.game ? '' : ' none'), c.game || '+ Jeu');
    game.title = c.game ? 'Jeu du clip : cliquer pour le changer' : 'Ranger ce clip dans un jeu';
    const changeGame = ev => gameMenu(ev, c.game, async g => { if (await setClipGame(c, g)) renderLibrary(); });
    game.onclick = e => { e.stopPropagation(); changeGame(e); };
    meta.append(name, game, date);
    card.append(thumb, meta);
    card.onclick = e => {
      if (e.ctrlKey || e.metaKey) { togglePick(c.path); return; }
      if (e.shiftKey) { pickRange(c.path, shown); return; }
      openEditor(c);
    };
    card.onkeydown = e => { if (e.key === 'Enter' && e.target === card) openEditor(c); };
    bShow.onclick = e => { e.stopPropagation(); invoke('reveal', { path: c.path }); };
    const del = async () => {
      const ok = await dialog.confirm(`Supprimer définitivement « ${c.name} » ?`, { title: 'Clipo', kind: 'warning' });
      if (!ok) return;
      try { await invoke('delete_clip', { path: c.path }); } catch (err) { fail(err); }
      refreshLibrary();
    };
    bDel.onclick = e => { e.stopPropagation(); del(); };
    const rename = () => {
      const input = el('input');
      input.type = 'text';
      input.value = c.name;
      name.textContent = '';
      name.append(input);
      input.onclick = ev => ev.stopPropagation();
      input.focus();
      input.select();
      let done = false;
      const commit = async save => {
        if (done) return;
        done = true;
        if (save && input.value.trim() && input.value.trim() !== c.name) {
          try { await invoke('rename_clip', { path: c.path, name: input.value }); } catch (err) { fail(err); }
        }
        refreshLibrary();
      };
      input.onkeydown = ev => {
        ev.stopPropagation();
        if (ev.key === 'Enter') commit(true);
        if (ev.key === 'Escape') commit(false);
      };
      input.onblur = () => commit(true);
    };
    bRename.onclick = e => { e.stopPropagation(); rename(); };
    card.oncontextmenu = e => ctxMenu(e, [
      { head: c.name },
      { label: 'Ouvrir dans l\'éditeur', run: () => openEditor(c) },
      { label: libSel.includes(c.path) ? 'Retirer de la sélection' : 'Choisir pour un montage', run: () => togglePick(c.path) },
      { label: libSel.length > 1 && libSel.includes(c.path) ? `Montage avec les ${libSel.length} clips choisis` : 'Nouveau montage avec ce clip', run: () => {
        const list = libSel.length > 1 && libSel.includes(c.path) ? libSel.slice() : [c.path];
        window.createMontage?.(list).then(ok => { if (ok) { libSel = []; paintSelection(); } });
      } },
      { label: 'Renommer', run: rename },
      { label: c.game ? `Changer le jeu (${c.game})` : 'Ranger dans un jeu…', run: () => changeGame(ptOf(e)) },
      c.game && { label: `Voir les clips de ${c.game}`, run: () => { libGame = c.game; renderLibrary(); } },
      { label: 'Afficher dans le dossier', run: () => invoke('reveal', { path: c.path }) },
      { sep: true },
      { label: 'Supprimer', danger: true, run: del },
    ]);
    grid.append(card);
  }
  paintSelection();
}
$('#lib-search').oninput = () => { libQuery = $('#lib-search').value; renderLibrary(); };
$('#lib-search').onkeydown = e => { if (e.key === 'Escape' && $('#lib-search').value) { e.stopPropagation(); $('#lib-search').value = ''; libQuery = ''; renderLibrary(); } };
$('#lib-clear').onclick = () => { $('#lib-search').value = ''; libQuery = ''; libGame = ''; renderLibrary(); };

// ───────────────────────────── Éditeur ─────────────────────────────
const video = $('#video');
let ed = null;

const pieceLen = p => p.end - p.start;
const total = () => ed.project.pieces.reduce((a, p) => a + pieceLen(p), 0);
const offsetOf = i => ed.project.pieces.slice(0, i).reduce((a, p) => a + pieceLen(p), 0);
function locate(t) {
  const ps = ed.project.pieces;
  let off = 0;
  for (let i = 0; i < ps.length; i++) {
    const len = pieceLen(ps[i]);
    if (t < off + len || i === ps.length - 1) {
      return { i, p: ps[i], off, local: ps[i].start + clamp(t - off, 0, len) };
    }
    off += len;
  }
}

// ── Trame fixe
// La ligne de temps garde toujours la même échelle : le clip principal sur toute sa
// durée d'origine, et chaque vidéo insérée sur toute sa durée. Les poignées ne
// déplacent que les bords ; les parties retirées restent visibles, grisées.
// Le montage (ordre et bornes des morceaux) reste la seule vérité ; l'axe affiché
// en découle : un morceau principal est placé à sa position dans le clip, une vidéo
// insérée occupe un bloc ancré à l'instant du clip où elle a été insérée (`at`).

// Remet un projet ancien ou abîmé dans un état affichable sur la trame fixe.
function normalizeProject() {
  const ps = ed.project.pieces;
  let lastEnd = 0, prev = null;
  for (const p of ps) {
    if (!p.src) {
      // Un morceau principal ne peut pas revenir en arrière dans le clip.
      if (p.start < lastEnd) p.start = Math.min(lastEnd, p.end - 0.1);
      lastEnd = p.end;
    } else {
      if (typeof p.at !== 'number') p.at = lastEnd;
      if (p.at < lastEnd) p.at = lastEnd;
      if (!p.blk) p.blk = prev && prev.src === p.src && prev.at === p.at && prev.end <= p.start + 0.01 ? prev.blk : uid();
      p.dur = p.dur ?? p.end;
      lastEnd = Math.max(lastEnd, p.at);
    }
    prev = p;
  }
  ed.project.pieces = ps.filter(p => p.end - p.start >= 0.05);
  // Durée d'un bloc inséré : la plus grande des durées connues de ses morceaux.
  const dur = new Map();
  for (const p of ed.project.pieces) if (p.src) dur.set(p.blk, Math.max(dur.get(p.blk) || 0, p.dur, p.end));
  for (const p of ed.project.pieces) if (p.src) p.dur = dur.get(p.blk);
}

// Disposition de la trame : segments de fond et, pour chaque morceau, sa base
// (position affichée de l'instant 0 de sa source) et ses bornes de rognage.
function trame() {
  const ps = ed.project.pieces, D0 = ed.duration;
  const segs = [], place = new Map();
  let A = 0, X = 0, block = null;
  ps.forEach((p, i) => {
    if (!p.src) {
      block = null;
      const prev = ps[i - 1], next = ps[i + 1];
      const lo = prev && !prev.src ? prev.end : A;
      const hi = next ? (next.src ? next.at : next.start) : D0;
      place.set(p.id, { base: X - A, lo, hi });
      return;
    }
    if (!block || block.blk !== p.blk) {
      segs.push({ type: 'main', s0: A, s1: p.at, x: X });
      X += p.at - A;
      A = p.at;
      block = { type: 'ext', blk: p.blk, x: X, len: p.dur };
      segs.push(block);
      X += p.dur;
    }
    const prev = ps[i - 1], next = ps[i + 1];
    const lo = prev && prev.src && prev.blk === p.blk ? prev.end : 0;
    const hi = next && next.src && next.blk === p.blk ? next.start : p.dur;
    place.set(p.id, { base: block.x, lo, hi });
  });
  segs.push({ type: 'main', s0: A, s1: D0, x: X });
  X += D0 - A;
  return { segs, place, D: Math.max(X, 0.01) };
}

// Temps du montage → position sur la trame. `end` : à une jonction, le bord droit
// du morceau précédent plutôt que le bord gauche du suivant.
function dispOf(t, end = false, L = trame()) {
  const ps = ed.project.pieces;
  let off = 0;
  for (let i = 0; i < ps.length; i++) {
    const len = pieceLen(ps[i]);
    if (end ? t <= off + len : t < off + len) return L.place.get(ps[i].id).base + ps[i].start + clamp(t - off, 0, len);
    off += len;
  }
  const last = ps[ps.length - 1];
  return L.place.get(last.id).base + last.end;
}

// Position sur la trame → temps du montage (dans une partie grisée : début du
// morceau gardé suivant).
function timeOf(x, L = trame()) {
  const ps = ed.project.pieces;
  let off = 0;
  for (const p of ps) {
    const x0 = L.place.get(p.id).base + p.start, x1 = x0 + pieceLen(p);
    if (x < x0) return off;
    if (x <= x1) return off + (x - x0);
    off += pieceLen(p);
  }
  return off;
}

// Morceau affiché sous la position x (null dans une partie grisée).
function pieceAt(x, L = trame()) {
  return ed.project.pieces.find(p => {
    const x0 = L.place.get(p.id).base + p.start;
    return x >= x0 && x <= x0 + pieceLen(p);
  }) || null;
}

// Les calques sont accrochés à la trame (dx0, dx1) : ils restent sur le même instant
// du clip quand on rogne, et disparaissent s'ils tombent dans une partie retirée.
function anchorOverlay(o, L = trame()) {
  o.dx0 = dispOf(o.start, false, L);
  o.dx1 = Math.max(o.dx0, dispOf(o.end, true, L));
}
function syncOverlays() {
  const L = trame();
  for (const o of ed.project.overlays) {
    if (typeof o.dx0 !== 'number') anchorOverlay(o, L);
    o.start = timeOf(o.dx0, L);
    o.end = Math.max(o.start, timeOf(o.dx1, L));
  }
}

function extVideo(path) {
  let v = ed.ext.get(path);
  if (!v) {
    v = el('video');
    v.playsInline = true;
    v.preload = 'auto';
    v.src = fileSrc(path);
    v.style.visibility = 'hidden';
    $('#stage').insertBefore(v, $('#overlays'));
    ed.ext.set(path, v);
  }
  return v;
}
const elFor = p => (p.src ? extVideo(p.src) : video);
const allVideos = () => [video, ...ed.ext.values()];

function showOnly(v) {
  for (const o of allVideos()) {
    o.style.visibility = o === v ? 'visible' : 'hidden';
    if (o !== v) o.pause();
  }
}

// ── Passages muets : une piste coupée sur une partie du clip (temps du clip d'origine).
const mutesOf = i => (ed.project.mutes || []).filter(m => m.track === i);
const isMuted = (i, t) => t != null && (ed.project.mutes || []).some(m => m.track === i && t >= m.start && t < m.end);
// Instant du clip d'origine en cours de lecture (null sur une vidéo insérée).
function clipTimeNow() {
  const p = ed.project.pieces[ed.cur];
  return p && !p.src ? video.currentTime : null;
}
// Instant du clip d'origine ↔ position sur la trame.
function clipToTrame(t, L = trame()) {
  for (const s of L.segs) if (s.type === 'main' && t >= s.s0 - 1e-6 && t <= s.s1 + 1e-6) return s.x + (t - s.s0);
  return null;
}
function trameToClip(x, L = trame()) {
  for (const s of L.segs) if (s.type === 'main' && x >= s.x - 1e-6 && x <= s.x + (s.s1 - s.s0) + 1e-6) return s.s0 + (x - s.x);
  return null;
}
// Coupe le son de la piste `i` de a à b (fusionné avec les passages muets qui le touchent).
function addMute(i, a, b) {
  const list = ed.project.mutes || (ed.project.mutes = []);
  a = clamp(a, 0, ed.duration);
  b = clamp(b, a + 0.1, ed.duration);
  for (const m of list.filter(m => m.track === i && m.start <= b + 0.05 && m.end >= a - 0.05)) {
    a = Math.min(a, m.start);
    b = Math.max(b, m.end);
    list.splice(list.indexOf(m), 1);
  }
  const m = { id: uid(), track: i, start: a, end: b };
  list.push(m);
  return m;
}
function trackNames() {
  return ed.clip.tracks.length ? ed.clip.tracks.map(t => t.name) : ['Son'];
}
// Clic droit sur la trame : couper le son d'une piste (ou de toutes) à partir de là.
function muteHere(tracks, x, L = trame()) {
  const t = trameToClip(x, L);
  if (t == null) { toast('Ce passage est une vidéo insérée : son volume se règle en la sélectionnant.'); return; }
  const len = Math.min(2, ed.duration - t);
  if (len < 0.1) { toast('Placez-vous avant la fin du clip.'); return; }
  mutate(() => { for (const i of tracks) addMute(i, t, t + len); });
  toast(tracks.length > 1 ? 'Son coupé sur 2 s : tirez les bords de la zone hachurée pour l\'ajuster.' : `« ${trackNames()[tracks[0]]} » coupée sur 2 s : tirez les bords de la zone hachurée pour l'ajuster.`);
}

function applyVolumes() {
  const pr = ed.project;
  const tc = clipTimeNow();
  const vol = i => (isMuted(i, tc) ? 0 : clamp(pr.volumes[i] ?? 1, 0, 1));
  const set = (m, v) => { if (Math.abs(m.volume - v) > 1e-3) m.volume = v; };
  if (ed.audios.length) {
    video.muted = true;
    ed.audios.forEach((a, i) => set(a, vol(i)));
  } else {
    video.muted = false;
    set(video, vol(0));
  }
  for (const p of pr.pieces) if (p.src) extVideo(p.src).volume = clamp(p.volume ?? 1, 0, 1);
}

function syncAudio() {
  const p = ed.project.pieces[ed.cur];
  const onMain = p && !p.src;
  for (const a of ed.audios) {
    if (!onMain || !ed.playing) { if (!a.paused) a.pause(); continue; }
    if (Math.abs(a.currentTime - video.currentTime) > 0.12) a.currentTime = video.currentTime;
    if (a.paused && !video.paused) a.play().catch(() => {});
  }
}

function seek(t) {
  ed.T = clamp(t, 0, total());
  const loc = locate(ed.T);
  ed.cur = loc.i;
  const v = elFor(loc.p);
  showOnly(v);
  v.currentTime = loc.local;
  if (!loc.p.src) for (const a of ed.audios) a.currentTime = loc.local;
  if (ed.playing) v.play().catch(() => {});
  syncAudio();
}

function startPiece(i) {
  ed.cur = i;
  const p = ed.project.pieces[i];
  const v = elFor(p);
  showOnly(v);
  v.currentTime = p.start;
  if (!p.src) for (const a of ed.audios) a.currentTime = p.start;
  ed.T = offsetOf(i);
  v.play().catch(() => {});
}

function play() {
  if (ed.T >= total() - 0.05) ed.T = 0;
  ed.playing = true;
  seek(ed.T);
  $('#play').textContent = '❚❚';
}
function pause() {
  if (!ed) return;
  ed.playing = false;
  for (const v of allVideos()) v.pause();
  for (const a of ed.audios) a.pause();
  $('#play').textContent = '▶';
}

function tick() {
  if (!ed) return;
  if (ed.playing) {
    const ps = ed.project.pieces;
    const p = ps[ed.cur];
    const v = elFor(p);
    if (v.currentTime >= p.end - 0.015 || v.ended) {
      if (ed.cur + 1 < ps.length) startPiece(ed.cur + 1);
      else { pause(); ed.T = total(); }
    } else if (!v.seeking) {
      ed.T = offsetOf(ed.cur) + Math.max(0, v.currentTime - p.start);
    }
    syncAudio();
  }
  if ((ed.project.mutes || []).length) applyVolumes();
  const tot = total();
  const lane = $('#tl-pieces');
  const L = trame();
  $('#playhead').style.left = `${lane.offsetLeft + (dispOf(ed.T, false, L) / L.D) * lane.clientWidth - 1}px`;
  $('#time').textContent = `${fmt(ed.T)} / ${fmt(tot)}`;
  drawTextLayer();
  for (const node of $('#overlays').children) {
    const o = ed.project.overlays.find(x => x.id === node.dataset.id);
    node.style.display = o && ed.T >= o.start && ed.T < o.end ? '' : 'none';
    // Texte : le dessin est sur le canvas, le nœud ne sert qu'à le saisir.
    const b = o?.type === 'text' && ed.bboxes?.get(o.id);
    if (b) { node.style.width = `${b.w}px`; node.style.height = `${b.h}px`; }
  }
  ed.raf = requestAnimationFrame(tick);
}

// Mémorise l'état avant une modification (pour Annuler) ; une nouvelle modification
// efface ce qui pouvait être rétabli.
function snapshot() {
  ed.undo.push(JSON.stringify(ed.project));
  if (ed.undo.length > 60) ed.undo.shift();
  ed.redo = [];
}
// Modifications : chaque action passe par ici (annulation + sauvegarde).
function mutate(fn) {
  snapshot();
  fn();
  changed();
}
function changed() {
  syncOverlays();
  renderTimeline();
  renderOverlays();
  renderInspector();
  applyVolumes();
  scheduleSave();
}
function scheduleSave() {
  clearTimeout(ed.saveTimer);
  const clipPath = ed.clip.path, json = JSON.stringify(ed.project);
  ed.saveTimer = setTimeout(() => invoke('save_project', { clipPath, json }).catch(() => {}), 400);
}
function restore(from, to) {
  if (!ed) return;
  const prev = from.pop();
  if (!prev) return;
  to.push(JSON.stringify(ed.project));
  ed.project = JSON.parse(prev);
  // Le panneau des sous-titres reste ouvert (et se redessine avec le projet rétabli).
  ed.sel = ed.sel?.type === 'subs' && ed.project.subs ? { type: 'subs' } : null;
  $('#inspector').dataset.id = '';
  changed();
  seek(Math.min(ed.T, total()));
}
const undo = () => ed && restore(ed.undo, ed.redo);
const redo = () => ed && restore(ed.redo, ed.undo);

function splitAt(t) {
  const loc = locate(t);
  if (loc.local - loc.p.start < 0.1 || loc.p.end - loc.local < 0.1) return false;
  const a = { ...loc.p, id: uid(), end: loc.local };
  const b = { ...loc.p, id: uid(), start: loc.local };
  ed.project.pieces.splice(loc.i, 1, a, b);
  return true;
}

function doSplit() {
  const loc = locate(ed.T);
  if (loc.local - loc.p.start < 0.1 || loc.p.end - loc.local < 0.1) {
    toast('Placez la tête de lecture à l\'intérieur d\'un morceau.');
    return;
  }
  mutate(() => { splitAt(ed.T); ed.sel = null; });
  seek(ed.T);
}

// Deux morceaux qui se suivent sans partie retirée entre eux (une simple coupe).
const joinable = (a, b) => !!a && !!b && (a.src || null) === (b.src || null) && (a.blk || null) === (b.blk || null) && Math.abs(a.end - b.start) < 0.02;
const selectedPieces = () => (ed.sel?.type === 'piece' ? new Set(ed.sel.ids || [ed.sel.id]) : new Set());

// Refusionne : les morceaux choisis (Ctrl+clic) qui se suivent ; un seul morceau choisi,
// avec son voisin ; sans choix, la coupe sous la tête de lecture.
function doJoin() {
  const ps = ed.project.pieces;
  const sel = selectedPieces();
  const pairs = [];
  for (let i = 0; i + 1 < ps.length; i++) {
    if (!joinable(ps[i], ps[i + 1])) continue;
    const a = sel.has(ps[i].id), b = sel.has(ps[i + 1].id);
    if (sel.size > 1 ? a && b : false) pairs.push(i);
  }
  if (!pairs.length && sel.size === 1) {
    const i = ps.findIndex(p => sel.has(p.id));
    if (joinable(ps[i], ps[i + 1])) pairs.push(i);
    else if (i > 0 && joinable(ps[i - 1], ps[i])) pairs.push(i - 1);
  }
  if (!pairs.length && !sel.size) {
    for (let i = 0; i + 1 < ps.length; i++) {
      if (joinable(ps[i], ps[i + 1]) && Math.abs(offsetOf(i + 1) - ed.T) < 0.25) { pairs.push(i); break; }
    }
  }
  if (!pairs.length) {
    toast(sel.size
      ? 'Rien à refusionner : choisis des morceaux qui se suivent, sans partie retirée entre eux.'
      : 'Clique un morceau (Ctrl+clic pour plusieurs) ou place la tête de lecture sur une coupe.');
    return;
  }
  pause();
  const T = ed.T;
  let keep = null;
  mutate(() => {
    for (const i of pairs.reverse()) {
      ps[i].end = ps[i + 1].end;
      ps.splice(i + 1, 1);
      keep = ps[i].id;
    }
    ed.sel = { type: 'piece', id: keep };
  });
  seek(Math.min(T, total()));
  toast(pairs.length > 1 ? `${pairs.length} coupes refusionnées.` : 'Morceaux refusionnés.');
}

function doDelete() {
  if (!ed.sel) { toast('Cliquez d\'abord un morceau ou un calque.'); return; }
  if (ed.sel.type === 'subs') {
    if (ed.project.subs) mutate(() => { delete ed.project.subs; });
    return;
  }
  if (ed.sel.type === 'ov') {
    mutate(() => {
      ed.project.overlays = ed.project.overlays.filter(o => o.id !== ed.sel.id);
      ed.sel = null;
    });
    return;
  }
  if (ed.project.pieces.length < 2) { toast('Il doit rester au moins un morceau.'); return; }
  pause();
  const ids = selectedPieces();
  const i = ed.project.pieces.findIndex(p => ids.has(p.id));
  if (i < 0) return;
  if (ids.size >= ed.project.pieces.length) { toast('Il doit rester au moins un morceau.'); return; }
  const at = offsetOf(i);
  mutate(() => { ed.project.pieces = ed.project.pieces.filter(p => !ids.has(p.id)); ed.sel = null; });
  seek(Math.min(at, total()));
}

async function addVideo() {
  const path = await dialog.open({ multiple: false, filters: [{ name: 'Vidéo', extensions: ['mp4', 'mkv', 'mov', 'webm', 'avi'] }] });
  if (!path) return;
  let info;
  try { info = await invoke('probe_media', { path }); } catch (e) { fail(e); return; }
  if (!info.has_video || !info.duration) { toast('Ce fichier ne contient pas de vidéo lisible.', { error: true }); return; }
  pause();
  const piece = { id: uid(), src: path, start: 0, end: info.duration, dur: info.duration, volume: 1, blk: uid() };
  const at = ed.T;
  mutate(() => {
    const ps = ed.project.pieces;
    const here = locate(at);
    if (here.p.src) {
      // Tête sur une vidéo insérée : la nouvelle se place juste après elle.
      piece.at = here.p.at;
      let idx = here.i;
      while (idx + 1 < ps.length && ps[idx + 1].blk === here.p.blk) idx++;
      ps.splice(idx + 1, 0, piece);
    } else {
      splitAt(at);
      const loc = locate(at);
      // Après la coupe, la tête est au début d'un morceau, sauf en toute fin de montage.
      const after = at - loc.off >= 0.1;
      const idx = after ? loc.i + 1 : loc.i;
      piece.at = after ? loc.p.end : loc.p.start;
      ps.splice(idx, 0, piece);
    }
    ed.sel = { type: 'piece', id: piece.id };
  });
  seek(offsetOf(ed.project.pieces.indexOf(piece)));
}

function addText(x = 0.5, y = 0.5) {
  const o = { id: uid(), type: 'text', text: 'Texte', style: { ...ClipoText.DEFAULT_STYLE }, x, y,
    start: ed.T, end: Math.min(ed.T + 3, Math.max(total(), ed.T + 0.5)) };
  mutate(() => { anchorOverlay(o); ed.project.overlays.push(o); ed.sel = { type: 'ov', id: o.id }; });
  const ta = $('#insp-body textarea');
  if (ta) { ta.focus(); ta.select(); }
}

async function addImage() {
  const path = await dialog.open({ multiple: false, filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] });
  if (!path) return;
  try { await loadImage(path); } catch (e) { fail(e); return; }
  const o = { id: uid(), type: 'image', src: path, w: 0.3, x: 0.5, y: 0.5,
    start: ed.T, end: Math.min(ed.T + 3, Math.max(total(), ed.T + 0.5)) };
  mutate(() => { anchorOverlay(o); ed.project.overlays.push(o); ed.sel = { type: 'ov', id: o.id }; });
}

// Les images passent par des URL de données : pas de restriction d'origine à l'export.
async function loadImage(path) {
  if (ed.images.has(path)) return ed.images.get(path);
  const url = await invoke('read_data_url', { path });
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej('Image illisible.'); img.src = url; });
  ed.images.set(path, img);
  return img;
}

// ── Rendu
function renderTimeline() {
  const lane = $('#tl-pieces');
  lane.textContent = '';
  const L = trame();
  const pct = x => `${(x / L.D) * 100}%`;
  // Fond : toute la durée d'origine, hachurée (ce qui n'est pas gardé reste visible).
  for (const s of L.segs) {
    const len = s.type === 'main' ? s.s1 - s.s0 : s.len;
    if (len <= 0) continue;
    const g = el('div', 'seg' + (s.type === 'ext' ? ' ext' : ''));
    g.style.left = pct(s.x);
    g.style.width = pct(len);
    g.title = 'Partie retirée : glissez le bord d\'un morceau voisin pour la récupérer';
    lane.append(g);
  }
  for (const p of ed.project.pieces) {
    const d = el('div', 'piece' + (p.src ? ' ext' : '') + (ed.sel?.type === 'piece' && (ed.sel.ids || [ed.sel.id]).includes(p.id) ? ' sel' : ''), fmt(pieceLen(p)));
    const pl = L.place.get(p.id);
    d.style.left = pct(pl.base + p.start);
    d.style.width = pct(pieceLen(p));
    // Poignées : maintenir le clic gauche sur un bord et glisser ; la trame ne bouge pas.
    for (const side of ['l', 'r']) {
      const h = el('div', 'handle ' + side);
      h.title = 'Glisser pour ajuster le début ou la fin';
      h.onpointerdown = e => startTrim(e, p.id, side);
      d.append(h);
    }
    lane.append(d);
  }
  renderWaveRows();
  const ovs = $('#tl-overlays');
  ovs.textContent = '';
  $('#tl-ov-row').hidden = ed.project.overlays.length === 0;
  for (const o of ed.project.overlays) {
    const hidden = o.end - o.start < 0.05;
    const b = el('div', 'ovbar' + (ed.sel?.type === 'ov' && ed.sel.id === o.id ? ' sel' : ''), o.type === 'text' ? o.text.split('\n')[0] : 'Image');
    b.style.left = pct(o.dx0);
    b.style.width = pct(Math.max(0.05, o.dx1 - o.dx0));
    if (hidden) { b.style.opacity = 0.4; b.title = 'Ce calque tombe dans une partie retirée'; }
    const grip = el('div', 'grip');
    b.append(grip);
    if (((o.dx1 - o.dx0) / L.D) * ovs.clientWidth < 26) b.classList.add('narrow');
    b.oncontextmenu = e => {
      select({ type: 'ov', id: o.id });
      ctxMenu(e, [
        { head: o.type === 'text' ? `Texte « ${o.text.split('\n')[0].slice(0, 30)} »` : 'Image' },
        { label: 'Aller au début', run: () => seek(o.start + 0.01) },
        { label: 'Dupliquer à la tête de lecture', run: () => {
          const len = o.end - o.start;
          const c = { ...JSON.parse(JSON.stringify(o)), id: uid(), start: ed.T, end: Math.min(total(), ed.T + len) };
          mutate(() => { anchorOverlay(c); ed.project.overlays.push(c); ed.sel = { type: 'ov', id: c.id }; });
        } },
        { sep: true },
        { label: 'Supprimer le calque', danger: true, run: doDelete },
      ]);
    };
    b.onpointerdown = e => {
      if (e.button === 2) return;
      e.stopPropagation();
      const resize = e.target === grip;
      const x0 = e.clientX, s0 = o.dx0, e0 = o.dx1, w = ovs.clientWidth;
      const D = L.D;
      let pushed = false;
      select({ type: 'ov', id: o.id });
      drag(e, ev => {
        const dt = ((ev.clientX - x0) / w) * D;
        if (Math.abs(ev.clientX - x0) < 3 && !pushed) return;
        if (!pushed) { snapshot(); pushed = true; }
        const cur = ed.project.overlays.find(x => x.id === o.id);
        if (!cur) return;
        if (resize) cur.dx1 = clamp(e0 + dt, s0 + 0.2, D);
        else {
          const len = e0 - s0;
          cur.dx0 = clamp(s0 + dt, 0, Math.max(0, D - len));
          cur.dx1 = cur.dx0 + len;
        }
        syncOverlays();
        const node = [...ovs.children].find(n => n.classList.contains('sel'));
        if (node) {
          node.style.left = pct(cur.dx0);
          node.style.width = pct(cur.dx1 - cur.dx0);
        }
      }, () => { if (pushed) changed(); });
    };
    ovs.append(b);
  }
  renderSubsRow(L, pct);
}

function startTrim(e, id, side) {
  if (e.button === 2) return;
  e.stopPropagation();
  pause();
  const lane = $('#tl-pieces');
  // L'échelle est celle de la trame, fixe : le bord suit exactement la souris.
  const L0 = trame();
  const secPerPx = L0.D / lane.clientWidth;
  const p0 = ed.project.pieces.find(x => x.id === id);
  const { lo, hi } = L0.place.get(id);
  const x0 = e.clientX, s0 = p0.start, e0 = p0.end;
  let pushed = false;
  select({ type: 'piece', id });
  drag(e, ev => {
    const dt = (ev.clientX - x0) * secPerPx;
    if (!pushed) {
      if (Math.abs(ev.clientX - x0) < 2) return;
      snapshot();
      pushed = true;
    }
    const p = ed.project.pieces.find(x => x.id === id);
    if (!p) return;
    if (side === 'l') p.start = clamp(s0 + dt, lo, e0 - 0.2);
    else p.end = clamp(e0 + dt, s0 + 0.2, hi);
    syncOverlays();
    renderTimeline();
    // L'aperçu montre l'image du nouveau bord.
    const i = ed.project.pieces.indexOf(p);
    seek(offsetOf(i) + (side === 'l' ? 0 : pieceLen(p) - 0.04));
  }, () => { if (pushed) changed(); });
}

// Une ligne par piste : volume à gauche, forme d'onde alignée sur la vidéo à droite.
function renderWaveRows() {
  const box = $('#tl-waves');
  box.textContent = '';
  const pr = ed.project;
  const names = ed.clip.tracks.length ? ed.clip.tracks.map(t => t.name) : ['Son'];
  names.forEach((name, i) => {
    const row = el('div', 'tl-row wave-row');
    row.style.setProperty('--c', TRACK_COLORS[i % TRACK_COLORS.length]);
    const gut = el('div', 'gut');
    const title = el('span', 'tname', name);
    title.title = name;
    const range = el('input');
    range.type = 'range'; range.min = 0; range.max = 2; range.step = 0.05; range.value = pr.volumes[i] ?? 1;
    range.setAttribute('aria-label', `Volume ${name}`);
    range.title = "Au-delà de 100 %, l'amplification s'entend dans le fichier exporté";
    const val = el('span', 'tval', `${Math.round((pr.volumes[i] ?? 1) * 100)} %`);
    let pushed = false;
    const apply = v => {
      if (!pushed) { snapshot(); pushed = true; }
      pr.volumes[i] = v;
      range.value = v;
      val.textContent = `${Math.round(v * 100)} %`;
      row.classList.toggle('off', v === 0);
      applyVolumes();
      drawWaves();
      scheduleSave();
    };
    range.oninput = () => apply(Number(range.value));
    range.onchange = () => { pushed = false; };
    const low = el('button', 'ico'), high = el('button', 'ico');
    low.innerHTML = ICON_LOW; high.innerHTML = ICON_HIGH;
    low.title = 'Couper le son'; high.title = 'Volume normal (100 %)';
    low.setAttribute('aria-label', `Couper ${name}`); high.setAttribute('aria-label', `${name} à 100 %`);
    low.onclick = () => { apply(0); pushed = false; };
    high.onclick = () => { apply(1); pushed = false; };
    row.classList.toggle('off', (pr.volumes[i] ?? 1) === 0);
    gut.append(title, low, range, high, val);
    const lane = el('div', 'wave');
    lane.dataset.track = i;
    lane.append(el('canvas'));
    renderMutes(lane, i);
    row.append(gut, lane);
    box.append(row);
  });
  drawWaves();
}

// Zones hachurées des passages muets d'une piste : glisser pour déplacer, tirer un bord
// pour la durée, clic droit pour réactiver le son.
function renderMutes(lane, i) {
  const L = trame();
  const W = $('#tl-pieces').clientWidth || 1;
  for (const m of mutesOf(i)) {
    const x0 = clipToTrame(m.start, L), x1 = clipToTrame(m.end, L);
    if (x0 == null || x1 == null) continue;
    const z = el('div', 'mute');
    z.style.left = `${(x0 / L.D) * 100}%`;
    z.style.width = `${(Math.max(0.05, x1 - x0) / L.D) * 100}%`;
    z.title = `Son coupé de ${fmt(m.start)} à ${fmt(m.end)} (temps du clip) · glisser pour déplacer, tirer un bord pour ajuster, clic droit pour réactiver`;
    const narrow = ((x1 - x0) / L.D) * W < 26;
    const gl = el('div', 'grip l'), gr = el('div', 'grip r');
    if (!narrow) z.append(gl, gr);
    if (((x1 - x0) / L.D) * W > 46) z.append(el('span', null, 'muet'));
    z.oncontextmenu = e => ctxMenu(e, [
      { head: `${trackNames()[i]} · son coupé ${fmt(m.start)} → ${fmt(m.end)}` },
      { label: 'Réactiver le son ici', run: () => mutate(() => { ed.project.mutes = ed.project.mutes.filter(x => x.id !== m.id); }) },
      mutesOf(i).length > 1 && { label: `Réactiver tout le son de « ${trackNames()[i]} »`, run: () => mutate(() => { ed.project.mutes = ed.project.mutes.filter(x => x.track !== i); }) },
    ]);
    z.onpointerdown = e => {
      if (e.button === 2) return;
      e.stopPropagation();
      const mode = e.target === gl ? 'l' : e.target === gr ? 'r' : 'm';
      const cx = e.clientX, a0 = m.start, b0 = m.end, secPerPx = L.D / W;
      let pushed = false;
      drag(e, ev => {
        if (!pushed && Math.abs(ev.clientX - cx) < 3) return;
        if (!pushed) { snapshot(); pushed = true; }
        const cur = (ed.project.mutes || []).find(x => x.id === m.id);
        if (!cur) return;
        const dt = Math.round((ev.clientX - cx) * secPerPx * 20) / 20;
        if (mode === 'l') cur.start = clamp(a0 + dt, 0, b0 - 0.1);
        else if (mode === 'r') cur.end = clamp(b0 + dt, a0 + 0.1, ed.duration);
        else { const len = b0 - a0; cur.start = clamp(a0 + dt, 0, ed.duration - len); cur.end = cur.start + len; }
        const p0 = clipToTrame(cur.start, L), p1 = clipToTrame(cur.end, L);
        if (p0 != null && p1 != null) { z.style.left = `${(p0 / L.D) * 100}%`; z.style.width = `${(Math.max(0.05, p1 - p0) / L.D) * 100}%`; }
        applyVolumes();
      }, () => {
        if (!pushed) { seek(timeOf(clipToTrame(m.start, L) ?? 0, L) + 0.01); return; }
        // Passages qui se touchent : fusionnés.
        const cur = ed.project.mutes.find(x => x.id === m.id);
        if (cur) { ed.project.mutes = ed.project.mutes.filter(x => x !== cur); addMute(i, cur.start, cur.end); }
        changed();
      });
    };
    lane.append(z);
  }
}

function drawWaves() {
  const L = trame();
  const dpr = window.devicePixelRatio || 1;
  // Parties gardées, en positions de trame.
  const kept = ed.project.pieces.filter(p => !p.src).map(p => {
    const b = L.place.get(p.id).base;
    return [b + p.start, b + p.end];
  });
  [...$('#tl-waves').querySelectorAll('.wave')].forEach((row, i) => {
    const cv = row.firstChild;
    const W = Math.max(1, Math.round(row.clientWidth * dpr)), H = Math.max(1, Math.round(row.clientHeight * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d');
    g.clearRect(0, 0, W, H);
    const peaks = ed.waves[i];
    const vol = clamp(ed.project.volumes[i] ?? 1, 0, 2);
    g.fillStyle = TRACK_COLORS[i % TRACK_COLORS.length];
    const per = L.D / W;
    for (const s of L.segs) {
      const xa = Math.round((s.x / L.D) * W);
      const len = s.type === 'main' ? s.s1 - s.s0 : s.len;
      const xb = Math.round(((s.x + len) / L.D) * W);
      if (s.type === 'ext' || !peaks) {
        g.globalAlpha = 0.35;
        g.fillRect(xa, H / 2, Math.max(1, xb - xa - 1), 1);
        continue;
      }
      for (let x = xa; x < xb; x++) {
        const d = (x + 0.5) * per;
        const on = kept.some(([a, b]) => d >= a && d <= b);
        g.globalAlpha = (vol === 0 ? 0.25 : 0.9) * (on ? 1 : 0.25);
        const t0 = s.s0 + (x * per - s.x), t1 = t0 + per;
        let m = 0;
        for (let k = Math.max(0, Math.floor(t0 * 50)); k <= Math.floor(t1 * 50) && k < peaks.length; k++) if (peaks[k] > m) m = peaks[k];
        const h = Math.max(1, Math.min(1, (m / 255) * (vol === 0 ? 1 : vol)) * (H - 2));
        g.fillRect(x, (H - h) / 2, 1, h);
      }
    }
    g.globalAlpha = 1;
  });
}

function drag(e, onMove, onEnd) {
  e.preventDefault();
  const move = ev => onMove(ev);
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    if (onEnd) onEnd();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function select(sel) {
  ed.sel = sel;
  renderTimeline();
  for (const n of $('#overlays').children) n.classList.toggle('sel', sel?.type === 'ov' && sel.id === n.dataset.id);
  renderInspector();
}

function renderOverlays() {
  const box = $('#overlays');
  box.textContent = '';
  for (const o of ed.project.overlays) {
    const n = el('div', 'ov ' + o.type + (ed.sel?.type === 'ov' && ed.sel.id === o.id ? ' sel' : ''));
    n.dataset.id = o.id;
    n.style.left = `${o.x * 100}%`;
    n.style.top = `${o.y * 100}%`;
    if (o.type === 'text') {
      n.title = 'Glisser pour déplacer';
    } else {
      n.style.width = `${o.w * 100}%`;
      const img = el('img');
      loadImage(o.src).then(i => { img.src = i.src; }).catch(() => {});
      n.append(img);
    }
    n.onpointerdown = e => {
      e.stopPropagation();
      select({ type: 'ov', id: o.id });
      const r = box.getBoundingClientRect();
      const x0 = e.clientX, y0 = e.clientY, ox = o.x, oy = o.y;
      let pushed = false;
      drag(e, ev => {
        if (!pushed) {
          if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 3) return;
          snapshot();
          pushed = true;
        }
        const cur = ed.project.overlays.find(x => x.id === o.id);
        if (!cur) return;
        cur.x = clamp(ox + (ev.clientX - x0) / r.width, 0, 1);
        cur.y = clamp(oy + (ev.clientY - y0) / r.height, 0, 1);
        n.style.left = `${cur.x * 100}%`;
        n.style.top = `${cur.y * 100}%`;
      }, () => { if (pushed) scheduleSave(); });
    };
    box.append(n);
  }
}

function renderInspector() {
  if (ed.sel?.type === 'subs') {
    const panel = $('#inspector');
    $('#side').hidden = false;
    if (panel.dataset.id === 'subs' && !panel.hidden) return;
    panel.hidden = false;
    panel.dataset.id = 'subs';
    $('#insp-body').textContent = '';
    subsInspector($('#insp-body'));
    return;
  }
  const o = ed.sel?.type === 'ov' && ed.project.overlays.find(x => x.id === ed.sel.id);
  const ext = ed.sel?.type === 'piece' && ed.project.pieces.find(p => p.id === ed.sel.id && p.src);
  const panel = $('#inspector');
  const side = $('#side');
  if (ext) {
    // Vidéo insérée : son volume se règle ici.
    side.hidden = false;
    panel.hidden = false;
    if (panel.dataset.id === ext.id) return;
    panel.dataset.id = ext.id;
    $('#insp-title').textContent = 'Vidéo insérée';
    const body = $('#insp-body');
    body.textContent = '';
    const f = el('label', 'field');
    const range = el('input');
    range.type = 'range'; range.min = 0; range.max = 2; range.step = 0.05; range.value = ext.volume ?? 1;
    const lab = el('span', null, `Volume : ${Math.round((ext.volume ?? 1) * 100)} %`);
    range.oninput = () => { ext.volume = Number(range.value); lab.textContent = `Volume : ${Math.round(ext.volume * 100)} %`; applyVolumes(); scheduleSave(); };
    f.append(lab, range);
    body.append(f);
    return;
  }
  if (!o) { panel.hidden = true; side.hidden = true; panel.dataset.id = ''; return; }
  side.hidden = false;
  if (panel.dataset.id === o.id && !panel.hidden) return;
  panel.hidden = false;
  panel.dataset.id = o.id;
  $('#insp-title').textContent = o.type === 'text' ? 'Texte' : 'Image';
  const body = $('#insp-body');
  body.textContent = '';
  let pushed = false;
  const edit = fn => {
    if (!pushed) { snapshot(); pushed = true; }
    fn();
    renderOverlays();
    renderTimeline();
    scheduleSave();
  };
  const field = (label, input, inline) => {
    const f = el('label', 'field' + (inline ? ' inline' : ''));
    f.append(el('span', null, label), input);
    body.append(f);
    return input;
  };
  if (o.type === 'text') {
    textInspector(body, o, edit);
  } else {
    const size = field('Taille', el('input'));
    size.type = 'range'; size.min = 0.05; size.max = 1; size.step = 0.01; size.value = o.w;
    size.oninput = () => edit(() => { o.w = Number(size.value); });
  }
  const start = field('Début (s)', el('input'), true);
  start.type = 'number'; start.min = 0; start.step = 0.1; start.value = o.start.toFixed(1);
  const dur = field('Durée (s)', el('input'), true);
  dur.type = 'number'; dur.min = 0.2; dur.step = 0.1; dur.value = (o.end - o.start).toFixed(1);
  const timing = () => edit(() => {
    const s = clamp(Number(start.value) || 0, 0, total());
    const d = Math.max(0.2, Number(dur.value) || 0.2);
    o.start = s;
    o.end = Math.min(total(), s + d);
    anchorOverlay(o);
  });
  start.onchange = timing;
  dur.onchange = timing;
  const del = el('button', 'btn danger', 'Supprimer le calque');
  del.onclick = doDelete;
  body.append(del);
}

// ── Navigation dans la timeline
// Cliquer la timeline ou l'image rend le clavier à l'éditeur : Espace relance la
// lecture au lieu de taper un espace dans le champ de texte qui avait le focus.
function releaseTextFocus(e) {
  const a = document.activeElement;
  if (!a || a === document.body || !isTextField(a)) return;
  if (e.target instanceof Element && e.target.closest('.inline-edit, .gut')) return;
  a.blur();
}
$('#timeline').addEventListener('pointerdown', releaseTextFocus, true);
$('#stage').addEventListener('pointerdown', releaseTextFocus, true);

// Position sur la trame sous la souris.
function trameX(ev, L = trame()) {
  const r = $('#tl-pieces').getBoundingClientRect();
  return clamp((ev.clientX - r.left) / r.width, 0, 1) * L.D;
}

// Clic droit sur la timeline : actions à cet endroit.
$('#timeline').oncontextmenu = e => {
  if (!ed || e.target.closest('.gut')) return;
  const L = trame();
  const x = trameX(e, L);
  const t = timeOf(x, L);
  pause();
  seek(t);
  const hit = pieceAt(x, L);
  const names = trackNames();
  const wave = e.target.closest('.wave');
  const items = [];
  if (wave) {
    const i = Number(wave.dataset.track);
    items.push({ head: `Piste « ${names[i]} » · ${fmt(t)}` });
    items.push({ label: `Couper le son de « ${names[i]} » ici`, run: () => muteHere([i], x, L) });
    if (mutesOf(i).length) items.push({ label: `Réactiver tout le son de « ${names[i]} »`, run: () => mutate(() => { ed.project.mutes = ed.project.mutes.filter(m => m.track !== i); }) });
    if (names.length > 1) items.push({ label: 'Couper le son de toutes les pistes ici', run: () => muteHere(names.map((_, k) => k), x, L) });
    items.push({ sep: true });
  } else {
    items.push({ head: `Vidéo · ${fmt(t)}` });
  }
  if (hit) {
    if (ed.sel?.type !== 'subs') select({ type: 'piece', id: hit.id });
    items.push({ label: 'Couper ici', key: prettyKey(editorKeys().split), run: doSplit });
    items.push({ label: 'Supprimer ce morceau', run: () => { select({ type: 'piece', id: hit.id }); doDelete(); }, disabled: ed.project.pieces.length < 2 });
    const i = ed.project.pieces.indexOf(hit);
    const ps = ed.project.pieces;
    if (joinable(ps[i - 1], hit) || joinable(hit, ps[i + 1])) items.push({ label: 'Refusionner avec le morceau voisin', run: () => { select({ type: 'piece', id: hit.id }); doJoin(); } });
    items.push({ sep: true });
  }
  items.push(...subInsertItems(t));
  items.push({ label: 'Ajouter un texte ici', run: addText });
  items.push({ label: 'Insérer une image ici…', run: addImage });
  items.push({ label: 'Insérer une vidéo ici…', run: addVideo });
  if (!wave) items.push({ sep: true }, { label: names.length > 1 ? 'Couper le son de toutes les pistes ici' : 'Couper le son ici', run: () => muteHere(names.map((_, k) => k), x, L) });
  ctxMenu(e, items);
};

$('#timeline').onpointerdown = e => {
  if (!ed || e.button === 2 || e.target.closest('.gut')) return;
  const lane = $('#tl-pieces');
  const L = trame();
  const xOf = ev => {
    const r = lane.getBoundingClientRect();
    return clamp((ev.clientX - r.left) / r.width, 0, 1) * L.D;
  };
  const x = xOf(e);
  const hit = pieceAt(x, L);
  const overPieces = e.target.closest('#tl-pieces');
  // Ctrl+clic : ajoute ou retire un morceau de la sélection (pour refusionner, F).
  if ((e.ctrlKey || e.metaKey) && overPieces && hit) {
    const ids = selectedPieces();
    if (ids.has(hit.id)) ids.delete(hit.id); else ids.add(hit.id);
    const list = ed.project.pieces.filter(p => ids.has(p.id)).map(p => p.id);
    select(list.length ? { type: 'piece', id: list.includes(hit.id) ? hit.id : list[0], ids: list } : null);
    return;
  }
  // Panneau des sous-titres ouvert : il reste ouvert et suit la tête de lecture.
  if (ed.sel?.type !== 'subs') select(overPieces && hit ? { type: 'piece', id: hit.id } : null);
  seek(timeOf(x, L));
  drag(e, ev => seek(timeOf(xOf(ev), L)));
};
$('#overlays').onpointerdown = e => ed && e.button !== 2 && ed.sel?.type !== 'subs' && select(null);
// Clic droit sur l'image : sous-titre ou texte à cet instant (le texte à cet endroit).
$('#stage').oncontextmenu = e => {
  if (!ed) return;
  pause();
  const r = $('#overlays').getBoundingClientRect();
  const x = clamp((e.clientX - r.left) / r.width, 0.02, 0.98), y = clamp((e.clientY - r.top) / r.height, 0.02, 0.98);
  ctxMenu(e, [
    { head: `Image · ${fmt(ed.T)}` },
    ...subInsertItems(ed.T),
    { label: 'Ajouter un texte ici', run: () => addText(x, y) },
    { label: 'Insérer une image ici…', run: addImage },
  ]);
};

$('#play').onclick = () => (ed.playing ? pause() : play());
$('#t-split').onclick = doSplit;
$('#t-join').onclick = doJoin;
$('#t-delete').onclick = doDelete;
$('#t-undo').onclick = undo;
$('#t-redo').onclick = redo;
$('#t-text').onclick = () => addText();
$('#t-sub').onclick = () => insertSub(null);
$('#t-image').onclick = addImage;
$('#t-video').onclick = addVideo;
$('#ed-back').onclick = closeEditor;
$('#ed-delete').onclick = () => deleteCurrentClip();
// Ouvre ce clip dans l'espace Montage : nouveau montage, ou ajout à un montage existant.
// La retouche est enregistrée d'abord (elle est reprise), puis le clip est libéré.
$('#ed-montage').onclick = async e => {
  if (!ed) return;
  pause();
  const clip = ed.clip;
  const go = async run => {
    if (!ed || ed.clip !== clip) return;
    clearTimeout(ed.saveTimer);
    await invoke('save_project', { clipPath: clip.path, json: JSON.stringify(ed.project) }).catch(() => {});
    await run();
  };
  const list = await invoke('montage_list').catch(() => []);
  ctxMenu(e, [
    { head: 'Espace Montage' },
    { label: 'Nouveau montage avec ce clip', run: () => go(() => window.createMontage?.([clip.path], { fromEditor: true })) },
    list.length && { sep: 'Ajouter à la fin de' },
    ...list.slice(0, 8).map(m => ({ label: `« ${m.name} »`, run: () => go(() => window.appendToMontage?.(m.id, [clip.path], { fromEditor: true })) })),
  ]);
};
$('#ed-audio').onclick = () => askExtract();

// Supprime le clip ouvert sans repasser par la bibliothèque.
async function deleteCurrentClip() {
  if (!ed) return;
  pause();
  const clip = ed.clip;
  const ok = await dialog.confirm(`Supprimer définitivement « ${clip.name} » ?`, { title: 'Clipo', kind: 'warning' });
  if (!ok || !ed || ed.clip !== clip) return;
  // Les fichiers du clip doivent être libérés avant la suppression (Windows).
  await teardownEditor();
  try { await invoke('delete_clip', { path: clip.path }); toast(`« ${clip.name} » supprimé.`); } catch (err) { fail(err); }
  $('#editor').hidden = true;
  showPage('clips');
  refreshLibrary();
}

// ── Extraction audio : une ou plusieurs pistes, montage appliqué, MP3 ou WAV.
function askExtract() {
  if (!ed) return;
  pause();
  const names = ed.clip.tracks.length ? ed.clip.tracks.map(t => t.name) : ['Son'];
  const box = $('#audio-tracks');
  box.textContent = '';
  const picked = new Set(ed.extractPicked ?? names.map((_, i) => i));
  let mode = cfg.extract_separate ? 'separate' : 'mix';
  let format = cfg.extract_format === 'wav' ? 'wav' : 'mp3';
  const paint = () => {
    for (const b of $('#audio-mode').children) {
      b.classList.toggle('on', b.dataset.mode === mode);
      b.disabled = picked.size < 2;
    }
    for (const b of $('#audio-format').children) b.classList.toggle('on', b.dataset.format === format);
    $('#audio-go').disabled = picked.size === 0;
    $('#audio-go').textContent = picked.size < 2 || mode === 'mix' ? 'Extraire' : `Extraire ${picked.size} fichiers`;
  };
  names.forEach((name, i) => {
    const lab = el('label');
    lab.style.setProperty('--c', TRACK_COLORS[i % TRACK_COLORS.length]);
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = picked.has(i);
    cb.onchange = () => { if (cb.checked) picked.add(i); else picked.delete(i); paint(); };
    const vol = Math.round((ed.project.volumes[i] ?? 1) * 100);
    const nm = mutesOf(i).length;
    lab.append(cb, el('span', 'sw'), el('span', null, name), el('small', 'note', [vol === 100 ? '' : ` volume ${vol} %`, nm ? ` ${nm} passage${nm > 1 ? 's' : ''} muet${nm > 1 ? 's' : ''}` : ''].filter(Boolean).join(' ·')));
    box.append(lab);
  });
  for (const b of $('#audio-mode').children) b.onclick = () => { mode = b.dataset.mode; paint(); };
  for (const b of $('#audio-format').children) b.onclick = () => { format = b.dataset.format; paint(); };
  paint();
  $('#audio-sheet').hidden = false;
  $('#audio-go').onclick = async () => {
    const tracks = [...picked].sort((a, b) => a - b);
    if (!tracks.length) return;
    $('#audio-sheet').hidden = true;
    ed.extractPicked = tracks;
    const separate = mode === 'separate' && tracks.length > 1;
    if (format !== cfg.extract_format || separate !== cfg.extract_separate) setConfig({ extract_format: format, extract_separate: separate });
    runExtract(tracks, tracks.map(i => names[i]), separate, format);
  };
  $('#audio-go').focus();
}
$('#audio-sheet').onclick = e => { if (e.target.id === 'audio-sheet' || e.target.closest('[data-close]')) $('#audio-sheet').hidden = true; };

const exportMutes = () => (ed.project.mutes || []).map(m => ({ track: m.track, start: m.start, end: m.end }));

async function runExtract(tracks, names, separate, format) {
  const pr = ed.project;
  $('#export-title').textContent = 'Extraction de l\'audio…';
  $('#export-bar').style.width = '0%';
  $('#exporting').hidden = false;
  try {
    const job = {
      project: {
        main: ed.clip.path,
        track_count: ed.clip.tracks.length,
        mix_first: ed.clip.mix_first,
        volumes: pr.volumes.slice(),
        pieces: pr.pieces.map(p => ({ src: p.src || null, start: p.start, end: p.end, volume: p.volume ?? 1 })),
        mutes: exportMutes(),
        overlays: [],
        output: '',
        target_mb: null,
      },
      tracks, names, separate, format, dir: '', base: ed.clip.name,
    };
    const files = await invoke('extract_audio', { job });
    $('#exporting').hidden = true;
    showAudio(files);
  } catch (e) {
    fail(e);
  }
  $('#exporting').hidden = true;
}

function dragFiles(e, files) {
  if (e.button !== 0) return;
  const x0 = e.clientX, y0 = e.clientY;
  const move = ev => {
    if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 6) return;
    stop();
    invoke('plugin:drag|start_drag', { item: files, image: dragIcon(), onEvent: new TAURI.core.Channel() })
      .catch(err => fail(`Glisser-déposer indisponible : ${err}`));
  };
  const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', stop);
}

let audioPreview = null;
async function showAudio(files) {
  const box = $('#audio-files');
  box.textContent = '';
  $('#audio-share-title').textContent = files.length > 1 ? `${files.length} fichiers audio prêts` : 'Audio prêt';
  for (const path of files) {
    const size = await invoke('file_size', { path }).catch(() => 0);
    const row = el('div', 'afile');
    row.title = 'Maintenir le clic et glisser le fichier';
    const play = el('button', 'ap', '▶');
    play.title = 'Écouter';
    play.onpointerdown = e => e.stopPropagation();
    play.onclick = e => {
      e.stopPropagation();
      if (audioPreview && audioPreview.dataset.path === path && !audioPreview.paused) { audioPreview.pause(); play.textContent = '▶'; return; }
      stopAudioPreview();
      audioPreview = new Audio(fileSrc(path));
      audioPreview.dataset.path = path;
      audioPreview.onended = () => { play.textContent = '▶'; };
      audioPreview.play().catch(() => {});
      for (const b of box.querySelectorAll('.ap')) b.textContent = '▶';
      play.textContent = '❚❚';
    };
    const meta = el('div');
    meta.append(el('div', 'an', path.split(/[\\/]/).pop()), el('div', 'as', `${(size / 1e6).toFixed(1).replace('.', ',')} Mo`));
    row.append(play, meta, el('span', 'as', '⠿'));
    row.onpointerdown = e => dragFiles(e, [path]);
    box.append(row);
  }
  $('#audio-reveal').onclick = () => invoke('reveal', { path: files[0] });
  $('#audio-save').onclick = async () => {
    const dir = await dialog.open({ directory: true, defaultPath: cfg.clips_dir });
    if (!dir) return;
    try {
      const saved = await invoke('copy_files', { files, dir });
      toast(saved.length > 1 ? `${saved.length} fichiers enregistrés.` : `Enregistré : ${saved[0].split(/[\\/]/).pop()}`,
        { action: { label: 'Afficher', run: () => invoke('reveal', { path: saved[0] }) } });
    } catch (err) { fail(err); }
  };
  $('#audio-share').hidden = false;
}
function stopAudioPreview() {
  if (audioPreview) { audioPreview.pause(); audioPreview.removeAttribute('src'); audioPreview.load(); audioPreview = null; }
}
$('#audio-share').onclick = e => {
  if (e.target.id === 'audio-share' || e.target.closest('[data-close]')) { stopAudioPreview(); $('#audio-share').hidden = true; }
};
$('#ed-export').onclick = askExport;
$('#ed-copy').onclick = () => runExport('original', 'copy');

// Renommer depuis l'éditeur : clic sur le nom.
$('#ed-title').onclick = () => {
  if (!ed || $('#ed-title').querySelector('input')) return;
  const title = $('#ed-title');
  const input = el('input');
  input.type = 'text';
  input.value = ed.clip.name;
  title.textContent = '';
  title.append(input);
  input.focus();
  input.select();
  let done = false;
  const commit = async save => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (!save || !name || name === ed.clip.name) { title.textContent = ed.clip.name; return; }
    // Windows refuse de renommer un fichier ouvert : on libère le clip, puis on le rouvre.
    const clip = ed.clip, at = ed.T;
    await teardownEditor();
    let next = clip;
    try { next = await invoke('rename_clip', { path: clip.path, name }); } catch (err) { fail(err); }
    await openEditor(next);
    if (ed) seek(Math.min(at, total()));
  };
  input.onkeydown = ev => {
    ev.stopPropagation();
    if (ev.key === 'Enter') commit(true);
    if (ev.key === 'Escape') commit(false);
  };
  input.onblur = () => commit(true);
};

const EDITOR_RUN = {
  play: () => (ed.playing ? pause() : play()),
  split: doSplit,
  join: doJoin,
  delete: doDelete,
  undo,
  redo,
  back: closeEditor,
  seekBack: () => seek(ed.T - 1),
  seekFwd: () => seek(ed.T + 1),
  frameBack: () => seek(ed.T - 1 / 30),
  frameFwd: () => seek(ed.T + 1 / 30),
  subs: () => (ed.sel?.type === 'subs' ? select(null) : selectSubs()),
  addSub: () => insertSub(null),
  posCenterH: () => placeSelection('centerH'),
  posCenter: () => placeSelection('center'),
  posUp: () => placeSelection('up'),
  posDown: () => placeSelection('down'),
  posLeft: () => placeSelection('left'),
  posRight: () => placeSelection('right'),
  deleteClip: () => deleteCurrentClip(),
  extract: () => askExtract(),
};
const REPEATABLE = new Set(['undo', 'redo', 'seekBack', 'seekFwd', 'frameBack', 'frameFwd', 'posUp', 'posDown', 'posLeft', 'posRight']);
const MODALS = ['#settings', '#diag', '#export-sheet', '#share', '#audio-sheet', '#audio-share', '#me-export-sheet', '#me-pick', '#tr-export', '#tr-import'];
const isTextField = t => t instanceof Element &&
  t.matches('textarea, select, input:not([type=range]):not([type=checkbox]):not([type=color]):not([type=radio])');

window.addEventListener('keydown', e => {
  if (!$('#exporting').hidden) return;
  // Une fenêtre est ouverte : Échap la ferme, les raccourcis de l'éditeur sont inactifs.
  const modal = MODALS.find(m => !$(m).hidden);
  if (modal) {
    if (e.key === 'Escape') {
      e.preventDefault();
      // Le Montage écoute aussi Échap : la même touche ne doit pas aussi quitter l'éditeur.
      e.stopImmediatePropagation();
      document.activeElement?.blur?.();
      closeModal(modal);
    }
    return;
  }
  if (!ed) return;
  // Saisie de texte : les touches vont au champ ; Échap en sort.
  if (isTextField(e.target)) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  const combo = comboOf(e);
  if (!combo) return;
  const keys = editorKeys();
  const action = Object.keys(keys).find(a => keys[a] === combo);
  if (!action) return;
  e.preventDefault();
  if (e.repeat && !REPEATABLE.has(action)) return;
  EDITOR_RUN[action]();
});

// Les infobulles et l'aide affichent les raccourcis actuels.
function refreshKeyHints() {
  const k = editorKeys();
  const tip = (id, label, action) => { $(id).title = `${label} (${prettyKey(k[action])})`; };
  tip('#play', 'Lecture', 'play');
  tip('#t-split', 'Couper à la tête de lecture', 'split');
  tip('#t-join', 'Refusionner des morceaux coupés (Ctrl+clic pour en choisir plusieurs)', 'join');
  tip('#t-delete', 'Supprimer la sélection', 'delete');
  tip('#t-undo', 'Annuler', 'undo');
  tip('#t-redo', 'Rétablir', 'redo');
  tip('#ed-back', 'Retour aux clips', 'back');
  if (k.deleteClip) tip('#ed-delete', 'Supprimer ce clip', 'deleteClip');
  if (k.extract) tip('#ed-audio', 'Extraire une ou plusieurs pistes audio', 'extract');
  for (const n of document.querySelectorAll('kbd[data-key]')) n.textContent = prettyKey(k[n.dataset.key]);
}

async function openEditor(clip) {
  // Fichier venu d'un autre logiciel (SteelSeries GG, OBS…) : ses pistes audio sont séparées ici.
  try { clip = await invoke('prepare_clip', { path: clip.path }); } catch (e) { fail(e); }
  let saved = null;
  try { saved = JSON.parse(await invoke('load_project', { clipPath: clip.path })); } catch (e) { /* pas de projet */ }
  ed = { clip, project: null, sel: null, T: 0, cur: 0, playing: false, undo: [], redo: [], audios: [], ext: new Map(), images: new Map(), waves: [], duration: 0 };
  $('#library').hidden = true;
  $('#montages').hidden = true;
  $('#tabs').hidden = true;
  $('#editor').hidden = false;
  $('#ed-title').textContent = clip.name;
  $('#ed-title').title = 'Cliquer pour renommer';
  paintEditorGame();
  $('#side').hidden = true;
  video.src = fileSrc(clip.path);
  await new Promise(res => {
    video.onloadedmetadata = res;
    video.onerror = res;
  });
  if (!ed) return;
  if (!video.videoWidth) {
    toast('Impossible de lire ce clip.', { error: true });
    closeEditor();
    return;
  }
  const duration = isFinite(video.duration) ? video.duration : clip.duration;
  ed.duration = duration;
  const stage = $('#stage');
  stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
  stage.style.setProperty('--ar', video.videoWidth / video.videoHeight);
  ed.audios = clip.tracks.map(t => {
    const a = new Audio(fileSrc(t.file));
    a.preload = 'auto';
    return a;
  });
  const n = Math.max(1, clip.tracks.length);
  const fresh = { volumes: Array(n).fill(1), pieces: [{ id: uid(), src: null, start: 0, end: duration, volume: 1 }], overlays: [] };
  const valid = saved && Array.isArray(saved.pieces) && saved.pieces.length &&
    saved.pieces.every(p => p.src || p.end <= duration + 0.05);
  ed.project = valid ? { ...fresh, ...saved } : fresh;
  for (const p of ed.project.pieces) if (!p.src) p.end = Math.min(p.end, duration);
  // Anciens projets : une piste « muette » devient un volume à zéro.
  if (ed.project.muted) { ed.project.muted.forEach((m, i) => { if (m) ed.project.volumes[i] = 0; }); delete ed.project.muted; }
  while (ed.project.volumes.length < n) ed.project.volumes.push(1);
  if (!Array.isArray(ed.project.mutes)) ed.project.mutes = [];
  normalizeProject();
  syncOverlays();
  const session = ed;
  const sources = clip.tracks.length ? clip.tracks.map(t => t.file) : [clip.path];
  sources.forEach((path, i) => invoke('waveform', { path, stream: 0 })
    .then(w => { if (ed === session) { ed.waves[i] = w; drawWaves(); } }).catch(() => {}));
  for (const o of ed.project.overlays) if (o.type === 'image') loadImage(o.src).catch(() => {});
  renderTimeline();
  renderOverlays();
  renderInspector();
  applyVolumes();
  seek(0);
  tick();
  if (cfg.subtitles_auto && !ed.project.subs && !subJobs.has(clip.path)) {
    await refreshSubModels();
    if (subModels?.available) generateSubs();
  }
}

// Jeu du clip, à côté de son nom.
function paintEditorGame() {
  const b = $('#ed-game');
  b.textContent = ed.clip.game || '+ Jeu';
  b.classList.toggle('none', !ed.clip.game);
}
$('#ed-game').onclick = e => {
  if (!ed) return;
  const clip = ed.clip;
  gameMenu(e, clip.game, async g => {
    if (!(await setClipGame(clip, g))) return;
    const c = clips.find(x => x.path === clip.path);
    if (c) c.game = clip.game;
    if (ed?.clip === clip) paintEditorGame();
  });
};

// Sauve le projet et libère tous les fichiers du clip.
async function teardownEditor() {
  if (!ed) return;
  pause();
  cancelAnimationFrame(ed.raf);
  clearTimeout(ed.saveTimer);
  const save = invoke('save_project', { clipPath: ed.clip.path, json: JSON.stringify(ed.project) }).catch(() => {});
  for (const v of ed.ext.values()) { v.removeAttribute('src'); v.load(); v.remove(); }
  for (const a of ed.audios) { a.removeAttribute('src'); a.load(); }
  video.removeAttribute('src');
  video.load();
  ed = null;
  await save;
  await new Promise(r => setTimeout(r, 150));
}

async function closeEditor() {
  await teardownEditor();
  $('#editor').hidden = true;
  showPage('clips');
  refreshLibrary();
}

// ── Export
function renderOverlayPng(o, W, H) {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  if (o.type === 'text') {
    const px = o.size * H;
    g.font = `700 ${px}px "Segoe UI", Arial, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = px * 0.12;
    g.strokeStyle = '#000';
    g.fillStyle = o.color;
    const lines = o.text.split('\n');
    const lh = px * 1.15;
    lines.forEach((line, i) => {
      const y = o.y * H + (i - (lines.length - 1) / 2) * lh;
      g.strokeText(line, o.x * W, y);
      g.fillText(line, o.x * W, y);
    });
  } else {
    const img = ed.images.get(o.src);
    if (!img) return null;
    const w = o.w * W, h = w * (img.naturalHeight / img.naturalWidth);
    g.drawImage(img, o.x * W - w / 2, o.y * H - h / 2, w, h);
  }
  return c.toDataURL('image/png');
}

const PRESETS = { original: null, 100: 100, 50: 50, 20: 20 };

function askExport() {
  pause();
  const sheet = $('#export-sheet');
  let choice = cfg.export_preset in PRESETS ? cfg.export_preset : '100';
  const paint = () => { for (const b of sheet.querySelectorAll('[data-preset]')) b.classList.toggle('on', b.dataset.preset === choice); };
  for (const b of sheet.querySelectorAll('[data-preset]')) b.onclick = () => { choice = b.dataset.preset; paint(); };
  paint();
  // Logo de chaîne : une simple case, montrée seulement quand un logo est choisi.
  const hasLogo = !!cfg.logo?.path;
  $('#export-logo-row').hidden = !hasLogo;
  $('#export-logo').checked = hasLogo && !!cfg.logo_on_share;
  sheet.hidden = false;
  $('#export-go').onclick = () => {
    sheet.hidden = true;
    const logo = hasLogo && $('#export-logo').checked;
    // Le dernier choix devient le choix par défaut.
    if (choice !== cfg.export_preset || (hasLogo && logo !== !!cfg.logo_on_share)) setConfig({ export_preset: choice, ...(hasLogo ? { logo_on_share: logo } : {}) });
    runExport(choice, 'share', logo);
  };
  $('#export-go').focus();
}
$('#export-sheet').onclick = e => { if (e.target.id === 'export-sheet' || e.target.closest('[data-close]')) $('#export-sheet').hidden = true; };

// kind : 'share' = fichier temporaire à glisser ailleurs ; 'copy' = nouvelle copie dans la bibliothèque.
async function runExport(preset, kind, logo = false) {
  pause();
  const W = video.videoWidth & ~1, H = video.videoHeight & ~1;
  const tot = total();
  const pr = ed.project;
  $('#export-title').textContent = kind === 'copy' ? 'Enregistrement de la copie…' : 'Préparation du fichier…';
  $('#export-bar').style.width = '0%';
  $('#exporting').hidden = false;
  try {
    const overlays = [];
    for (const o of pr.overlays) {
      if (o.type === 'text') continue; // textes : suite d'images animées, plus bas
      const start = clamp(o.start, 0, tot), end = clamp(o.end, 0, tot);
      if (end - start < 0.05) continue;
      if (o.type === 'image') await loadImage(o.src);
      const dataUrl = renderOverlayPng(o, W, H);
      if (!dataUrl) continue;
      overlays.push({ png: await invoke('write_overlay', { dataUrl }), start, end });
    }
    // Textes et sous-titres (animés) : une suite d'images transparentes.
    $('#export-title').textContent = 'Préparation des textes et sous-titres…';
    const sequence = await buildTextSequence(W, H, tot);
    $('#export-title').textContent = kind === 'copy' ? 'Enregistrement de la copie…' : 'Préparation du fichier…';
    $('#export-bar').style.width = '0%';
    const target = PRESETS[preset];
    const project = {
      main: ed.clip.path,
      track_count: ed.clip.tracks.length,
      mix_first: ed.clip.mix_first,
      volumes: pr.volumes.slice(),
      pieces: pr.pieces.map(p => ({ src: p.src || null, start: p.start, end: p.end, volume: p.volume ?? 1 })),
      mutes: exportMutes(),
      overlays,
      sequence,
      output: await invoke('plan_output', { kind, name: ed.clip.name }),
      target_mb: target,
    };
    const out = await invoke('export_project', { project, logo });
    $('#exporting').hidden = true;
    try {
      const subs = await writeSubtitleFiles(out, W, H);
      if (subs.length) toast('Sous-titres .srt et .ass créés à côté de la vidéo.', { action: { label: 'Afficher', run: () => invoke('reveal', { path: subs[0] }) } });
    } catch (e) { fail(e); }
    if (kind === 'copy') {
      if (ed.clip.game) invoke('set_clip_game', { path: out, game: ed.clip.game }).catch(() => {});
      const name = out.split(/[\\/]/).pop();
      toast(`Copie enregistrée : ${name}`, { action: { label: 'Afficher', run: () => invoke('reveal', { path: out }) } });
    } else {
      showShare(out);
    }
  } catch (e) {
    fail(e);
  }
  $('#exporting').hidden = true;
}

// Fenêtre de partage : le fichier se glisse directement dans Discord.
let shareIcon = null;
function dragIcon() {
  if (shareIcon) return shareIcon;
  const c = document.createElement('canvas');
  c.width = 96; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#ff5c38';
  g.beginPath(); g.roundRect(0, 0, 96, 64, 10); g.fill();
  g.fillStyle = '#fff';
  g.beginPath(); g.moveTo(40, 20); g.lineTo(40, 44); g.lineTo(60, 32); g.closePath(); g.fill();
  return (shareIcon = c.toDataURL('image/png'));
}
async function showShare(path, note = 'Fichier temporaire : il n\'est pas ajouté à vos clips.') {
  $('#share-note').textContent = note;
  const size = await invoke('file_size', { path }).catch(() => 0);
  const name = path.split(/[\\/]/).pop();
  $('#share-name').textContent = name;
  $('#share-size').textContent = `${(size / 1e6).toFixed(1).replace('.', ',')} Mo`;
  const v = $('#share-video');
  v.src = fileSrc(path);
  const tile = $('#share-file');
  tile.onpointerdown = e => {
    if (e.button !== 0) return;
    const x0 = e.clientX, y0 = e.clientY;
    const move = ev => {
      if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 6) return;
      stop();
      v.pause();
      invoke('plugin:drag|start_drag', { item: [path], image: dragIcon(), onEvent: new TAURI.core.Channel() })
        .catch(err => fail(`Glisser-déposer indisponible : ${err}`));
    };
    const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  };
  $('#share-reveal').onclick = () => invoke('reveal', { path });
  $('#share').hidden = false;
}
function closeShare() {
  const v = $('#share-video');
  v.pause(); v.removeAttribute('src'); v.load();
  $('#share').hidden = true;
}
function closeModal(sel) {
  if (sel === '#share') closeShare();
  else if (sel === '#audio-share') { stopAudioPreview(); $(sel).hidden = true; }
  else $(sel).hidden = true;
}
$('#share').onclick = e => {
  if (e.target.id === 'share' || e.target.closest('[data-close]')) closeShare();
};

// ───────────────────────────── Réglages ─────────────────────────────
function fillSettings() {
  fillSubtitleSettings();
  $('#s-buffer').value = String(cfg.buffer_seconds);
  $('#s-hotkey').textContent = prettyKey(cfg.hotkey);
  $('#s-toggle').textContent = prettyKey(cfg.toggle_hotkey);
  $('#s-toggle-clear').hidden = !cfg.toggle_hotkey;
  $('#s-mode').value = cfg.buffer_mode;
  $('#s-onlaunch').checked = cfg.buffer_on_launch !== false;
  paintUpdateRow();
  if (!appVersion) invoke('app_version').then(v => { appVersion = v; paintUpdateRow(); }).catch(() => {});
  $('#s-mode-hint').textContent = {
    game: "démarre au lancement d'un jeu, s'arrête 10 s après sa fermeture",
    always: 'tourne tout le temps, même sans jeu (sollicite le GPU)',
    manual: cfg.toggle_hotkey ? `${prettyKey(cfg.toggle_hotkey)} l'allume et l'éteint` : 'choisissez ci-dessous un raccourci pour l\'allumer et l\'éteindre',
  }[cfg.buffer_mode] || '';
  fillEditorKeys();
  window.fillMontageSettings?.();
  $('#s-dir').textContent = cfg.clips_dir;
  $('#s-dir').title = cfg.clips_dir;
  $('#s-game').checked = cfg.record_game;
  $('#s-voice').checked = cfg.record_voice;
  $('#s-voiceapp').value = cfg.voice_app;
  $('#s-mic-on').checked = cfg.record_mic;
  $('#s-micsb').checked = cfg.mic_from_soundboard;
  $('#s-sb').checked = cfg.record_soundboard;
  $('#s-apps').checked = cfg.record_apps;
  $('#s-apps-now').dataset.sig = '';
  paintApps();
  $('#s-sblabel').value = cfg.soundboard_label;
  $('#s-sbname').textContent = cfg.soundboard_label;
  $('#s-sbapp').value = cfg.soundboard_app;
  $('#s-sboff').value = String(cfg.soundboard_offset_ms);
  $('#s-sboff-val').textContent = `${cfg.soundboard_offset_ms} ms`;
  paintSoundboardState();
  $('#s-height').value = String(cfg.height);
  $('#s-fps').value = String(cfg.fps);
  $('#s-bitrate').value = cfg.bitrate_mbps;
  $('#s-bitrate-val').textContent = `${cfg.bitrate_mbps} Mbit/s`;
  $('#s-monitor').value = String(cfg.monitor);
  $('#s-cursor').checked = cfg.capture_cursor;
  $('#s-window').checked = cfg.capture_window;
  $('#s-method').value = cfg.capture_method || 'auto';
  $('#s-autostart').checked = cfg.autostart;
  $('#s-offset').value = cfg.audio_offset_ms;
  $('#s-offset-val').textContent = `${cfg.audio_offset_ms} ms`;
  $('#s-gameapp').value = cfg.game_app === 'auto' ? '' : cfg.game_app;
  $('#s-sound-on').checked = cfg.sound_enabled;
  $('#s-sound').textContent = cfg.sound_file ? cfg.sound_file.split(/[\\/]/).pop() : 'Son intégré';
  $('#s-sound-reset').hidden = !cfg.sound_file;
  const dirs = $('#s-dirs');
  dirs.textContent = '';
  cfg.extra_dirs.forEach((d, i) => {
    const row = el('div', 'dir');
    const name = el('span', null, d);
    name.title = d;
    const rm = el('button', 'btn ghost', 'Retirer');
    rm.onclick = async () => { await setConfig({ extra_dirs: cfg.extra_dirs.filter((_, k) => k !== i) }); fillSettings(); refreshLibrary(); };
    row.append(name, rm);
    dirs.append(row);
  });
}

async function openSettings() {
  if (!cfg) return;
  $('#settings').hidden = false;
  fillSettings();
  refreshStatus();
  const mic = $('#s-mic');
  mic.textContent = '';
  mic.append(new Option('Micro par défaut', 'default'));
  try {
    for (const name of await invoke('list_mics')) mic.append(new Option(name, name));
  } catch (e) { /* liste indisponible */ }
  if (cfg.mic !== 'default' && ![...mic.options].some(o => o.value === cfg.mic)) mic.append(new Option(cfg.mic, cfg.mic));
  mic.value = cfg.mic;
}

function bindSettings() {
  $('#btn-settings').onclick = openSettings;
  $('#settings').onclick = e => { if (e.target.id === 'settings' || e.target.closest('[data-close]')) $('#settings').hidden = true; };
  const on = (id, key, read) => { $(id).onchange = () => setConfig({ [key]: read($(id)) }); };
  on('#s-buffer', 'buffer_seconds', e => Number(e.value));
  on('#s-game', 'record_game', e => e.checked);
  on('#s-voice', 'record_voice', e => e.checked);
  on('#s-voiceapp', 'voice_app', e => e.value.trim());
  on('#s-mic-on', 'record_mic', e => e.checked);
  on('#s-micsb', 'mic_from_soundboard', e => e.checked);
  on('#s-mic', 'mic', e => e.value);
  on('#s-sb', 'record_soundboard', e => e.checked);
  on('#s-apps', 'record_apps', e => e.checked);
  $('#s-apps-add').onkeydown = async e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    let v = $('#s-apps-add').value.trim();
    if (!v) return;
    if (!/\.exe$/i.test(v)) v += '.exe';
    $('#s-apps-add').value = '';
    await setConfig({ app_exclude: [...(cfg.app_exclude || []), v] });
    fillSettings();
  };
  $('#s-sblabel').onchange = async () => { await setConfig({ soundboard_label: $('#s-sblabel').value.trim() || 'Soundboard' }); fillSettings(); };
  on('#s-sbapp', 'soundboard_app', e => e.value.trim() || 'Echobox.exe');
  on('#s-onlaunch', 'buffer_on_launch', e => e.checked);
  on('#s-sboff', 'soundboard_offset_ms', e => Number(e.value));
  $('#s-sboff').oninput = () => { $('#s-sboff-val').textContent = `${$('#s-sboff').value} ms`; };
  on('#s-height', 'height', e => Number(e.value));
  on('#s-fps', 'fps', e => Number(e.value));
  on('#s-bitrate', 'bitrate_mbps', e => Number(e.value));
  on('#s-monitor', 'monitor', e => Number(e.value));
  on('#s-cursor', 'capture_cursor', e => e.checked);
  on('#s-window', 'capture_window', e => e.checked);
  on('#s-method', 'capture_method', e => e.value);
  $('#s-diag').onclick = e => { e.preventDefault(); openDiagnostics(); };
  on('#s-autostart', 'autostart', e => e.checked);
  on('#s-offset', 'audio_offset_ms', e => Number(e.value));
  on('#s-gameapp', 'game_app', e => e.value.trim() || 'auto');
  on('#s-sound-on', 'sound_enabled', e => e.checked);
  $('#s-sound').onclick = async e => {
    e.preventDefault();
    const file = await dialog.open({ multiple: false, filters: [{ name: 'Son WAV', extensions: ['wav'] }] });
    if (file) { await setConfig({ sound_file: file }); fillSettings(); invoke('test_sound'); }
  };
  $('#s-sound-reset').onclick = async e => { e.preventDefault(); await setConfig({ sound_file: '' }); fillSettings(); };
  $('#s-sound-test').onclick = e => { e.preventDefault(); invoke('test_sound'); };
  $('#s-dir-add').onclick = async e => {
    e.preventDefault();
    const dir = await dialog.open({ directory: true });
    if (dir && !cfg.extra_dirs.includes(dir)) { await setConfig({ extra_dirs: [...cfg.extra_dirs, dir] }); fillSettings(); refreshLibrary(); }
  };
  $('#s-bitrate').oninput = () => { $('#s-bitrate-val').textContent = `${$('#s-bitrate').value} Mbit/s`; };
  $('#s-offset').oninput = () => { $('#s-offset-val').textContent = `${$('#s-offset').value} ms`; };
  $('#s-dir').onclick = async e => {
    e.preventDefault();
    const dir = await dialog.open({ directory: true, defaultPath: cfg.clips_dir });
    if (dir) { await setConfig({ clips_dir: dir }); fillSettings(); refreshLibrary(); }
  };
  $('#s-mode').onchange = async () => { await setConfig({ buffer_mode: $('#s-mode').value }); fillSettings(); };
  bindGlobalKey($('#s-hotkey'), 'hotkey', 'toggle_hotkey');
  bindGlobalKey($('#s-toggle'), 'toggle_hotkey', 'hotkey');
  $('#s-toggle-clear').onclick = async e => { e.preventDefault(); await setConfig({ toggle_hotkey: '' }); fillSettings(); };
  $('#s-keys-reset').onclick = async e => { e.preventDefault(); await setConfig({ editor_keys: {} }); fillSettings(); };
  $('#s-tr-export').onclick = e => { e.preventDefault(); openTransferExport(); };
  $('#s-tr-import').onclick = e => { e.preventDefault(); openTransferImport(); };
}

// Raccourci global (fonctionne en jeu) : une combinaison se terminant par une vraie touche.
// Il est enregistré par position physique, comme l'exige Windows.
function bindGlobalKey(btn, key, other) {
  btn.onclick = e => {
    e.preventDefault();
    btn.classList.add('rec');
    btn.textContent = 'Appuyez…';
    const stop = () => { btn.classList.remove('rec'); window.removeEventListener('keydown', onKey, true); fillSettings(); };
    const onKey = async ev => {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === 'Escape') { stop(); return; }
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(ev.key)) return;
      const ok = /^(Key[A-Z]|Digit\d|F\d{1,2}|Numpad\d|Home|End|Insert|Delete|PageUp|PageDown|Pause|ScrollLock|PrintScreen)$/.test(ev.code);
      if (!ok) return;
      const parts = [];
      if (ev.ctrlKey) parts.push('Ctrl');
      if (ev.altKey) parts.push('Alt');
      if (ev.shiftKey) parts.push('Shift');
      if (!parts.length && !/^F\d/.test(ev.code)) { toast('Ajoutez Ctrl, Alt ou Maj à la touche.'); return; }
      parts.push(ev.code);
      const combo = parts.join('+');
      window.removeEventListener('keydown', onKey, true);
      btn.classList.remove('rec');
      if (combo === cfg[other]) { toast('Ce raccourci sert déjà à une autre action.'); fillSettings(); return; }
      await setConfig({ [key]: combo });
      fillSettings();
    };
    window.addEventListener('keydown', onKey, true);
  };
}

// Raccourcis de l'éditeur : une ligne par action, chaque touche se change d'un clic.
function fillEditorKeys() {
  const box = $('#s-keys');
  box.textContent = '';
  const keys = editorKeys();
  for (const [id, label] of EDITOR_ACTIONS) {
    const row = el('div', 'row sub');
    row.append(el('span', null, label));
    const btn = el('button', 'btn key', prettyKey(keys[id]));
    btn.onclick = e => { e.preventDefault(); captureEditorKey(btn, id); };
    const group = el('span', 'group');
    if (keys[id]) {
      const clear = el('button', 'btn ghost', 'Retirer');
      clear.title = 'Aucun raccourci pour cette action';
      clear.onclick = async e => {
        e.preventDefault();
        const [, , def] = EDITOR_ACTIONS.find(([a]) => a === id);
        const next = { ...(cfg.editor_keys || {}) };
        if (def === '') delete next[id]; else next[id] = '';
        await setConfig({ editor_keys: next });
        fillSettings();
      };
      group.append(clear);
    }
    group.append(btn);
    row.append(group);
    box.append(row);
  }
}

// Toute touche est acceptée, Échap compris ; un clic ailleurs annule la saisie.
function captureEditorKey(btn, id) {
  btn.classList.add('rec');
  btn.textContent = 'Appuyez…';
  const stop = () => {
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('pointerdown', onClick, true);
    btn.classList.remove('rec');
  };
  const onClick = () => { stop(); fillSettings(); };
  const onKey = async ev => {
    ev.preventDefault();
    ev.stopPropagation();
    const combo = comboOf(ev);
    if (!combo) return;
    stop();
    const keys = editorKeys();
    const taken = EDITOR_ACTIONS.find(([other]) => other !== id && keys[other] === combo);
    if (taken) { toast(`${prettyKey(combo)} sert déjà à « ${taken[1]} ».`); fillSettings(); return; }
    const [, , def] = EDITOR_ACTIONS.find(([a]) => a === id);
    const next = { ...(cfg.editor_keys || {}) };
    if (combo === def) delete next[id]; else next[id] = combo;
    await setConfig({ editor_keys: next });
    fillSettings();
  };
  window.addEventListener('keydown', onKey, true);
  setTimeout(() => window.addEventListener('pointerdown', onClick, true), 0);
}

// ─────────────────────── Changer de PC : export / import ───────────────────────
const fmtBytes = b => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} Go` : `${Math.max(0, Math.round(b / 1e6))} Mo`).replace('.', ',');
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
function profilesNote(voices, presets) {
  const parts = ['raccourcis, pistes, sous-titres'];
  if (voices) parts.push(plural(voices, 'voix mémorisée', 'voix mémorisées'));
  if (presets) parts.push(plural(presets, 'style de texte', 'styles de texte'));
  return parts.join(', ');
}
function bindModal(id) {
  $(id).onclick = e => { if (e.target === $(id) || e.target.closest('[data-close]')) $(id).hidden = true; };
}
bindModal('#tr-export');
bindModal('#tr-import');

async function runTransfer(title, job) {
  $('#export-title').textContent = title;
  $('#export-bar').style.width = '0%';
  $('#exporting').hidden = false;
  try { return await job(); } finally { $('#exporting').hidden = true; }
}

async function openTransferExport() {
  let plan;
  try { plan = await invoke('transfer_plan'); } catch (e) { fail(e); return; }
  $('#tr-x-settings-note').textContent = profilesNote(plan.voice_profiles, plan.text_presets);
  $('#tr-x-clips-note').textContent = plan.clips
    ? `${plural(plan.clips, 'clip', 'clips')}${plan.edited ? ` dont ${plan.edited} monté${plan.edited > 1 ? 's' : ''}` : ''}, ${fmtBytes(plan.clips_bytes)}`
    : 'aucun clip';
  $('#tr-x-clips').checked = plan.clips > 0;
  $('#tr-x-extra-row').hidden = !plan.extra_clips;
  $('#tr-x-extra-note').textContent = `SteelSeries, OBS… : ${plural(plan.extra_clips, 'clip', 'clips')}, ${fmtBytes(plan.extra_bytes)}`;
  $('#tr-x-extra').checked = false;
  const paint = () => {
    $('#tr-x-extra').disabled = !$('#tr-x-clips').checked;
    $('#tr-x-go').disabled = !$('#tr-x-settings').checked && !$('#tr-x-clips').checked;
  };
  $('#tr-x-settings').onchange = paint;
  $('#tr-x-clips').onchange = paint;
  paint();
  $('#tr-export').hidden = false;
  $('#tr-x-go').onclick = async () => {
    const opts = { settings: $('#tr-x-settings').checked, clips: $('#tr-x-clips').checked, extra_clips: $('#tr-x-clips').checked && $('#tr-x-extra').checked };
    // Choix d'un dossier (l'archive y prend un nom daté) : même boîte de dialogue que le reste de Clipo.
    let dir;
    try { dir = await dialog.open({ directory: true, title: "Dossier où enregistrer l'archive" }); } catch (e) { fail(e); return; }
    if (!dir) return;
    $('#tr-export').hidden = true;
    try {
      const { path, manifest: m } = await runTransfer('Export vers un autre PC…', () => invoke('export_transfer', { dir, opts }));
      const what = [m.settings ? 'réglages' : null, m.clips.length ? plural(m.clips.length, 'clip', 'clips') : null].filter(Boolean).join(' et ');
      toast(`Export terminé : ${what} (${fmtBytes(m.total_bytes)}), ${path.split(/[\\/]/).pop()}.`, { action: { label: 'Afficher', run: () => invoke('reveal', { path }) } });
    } catch (e) { fail(e); }
  };
}

async function openTransferImport() {
  const path = await dialog.open({ multiple: false, filters: [{ name: 'Archive Clipo', extensions: ['zip'] }] });
  if (!path) return;
  let m;
  try { m = await invoke('inspect_transfer', { path }); } catch (e) { fail(e); return; }
  const edited = m.clips.filter(c => c.edited).length;
  const bytes = m.clips.reduce((a, c) => a + c.size, 0);
  $('#tr-i-from').textContent = `Archive du ${m.created}${m.app_version ? ` (Clipo ${m.app_version})` : ''}.`;
  $('#tr-i-settings-row').hidden = !m.settings;
  $('#tr-i-settings').checked = m.settings;
  $('#tr-i-settings-note').textContent = profilesNote(m.voice_profiles, m.text_presets);
  $('#tr-i-clips-row').hidden = !m.clips.length;
  $('#tr-i-clips').checked = m.clips.length > 0;
  $('#tr-i-clips-note').textContent = `${plural(m.clips.length, 'clip', 'clips')}${edited ? ` dont ${edited} monté${edited > 1 ? 's' : ''}` : ''}, ${fmtBytes(bytes)}`;
  const paint = () => { $('#tr-i-go').disabled = !$('#tr-i-settings').checked && !$('#tr-i-clips').checked; };
  $('#tr-i-settings').onchange = paint;
  $('#tr-i-clips').onchange = paint;
  paint();
  $('#tr-import').hidden = false;
  $('#tr-i-go').onclick = async () => {
    const opts = { settings: $('#tr-i-settings').checked, clips: $('#tr-i-clips').checked };
    $('#tr-import').hidden = true;
    try {
      const r = await runTransfer('Import en cours…', () => invoke('import_transfer', { path, opts }));
      const parts = [];
      if (r.settings) parts.push('réglages appliqués');
      if (r.clips_added) parts.push(`${plural(r.clips_added, 'clip ajouté', 'clips ajoutés')}`);
      if (r.clips_skipped) parts.push(`${r.clips_skipped} déjà présent${r.clips_skipped > 1 ? 's' : ''}`);
      toast(`Import terminé : ${parts.join(', ') || 'rien à importer'}.`);
    } catch (e) { fail(e); }
    cfg = await invoke('get_config');
    if (!$('#settings').hidden) fillSettings();
    refreshStatus();
    refreshLibrary();
  };
}

// ───────────────────────────── Démarrage ─────────────────────────────
// ── Mise à jour : annoncée par un bandeau ; rien n'est installé sans clic.
let pendingUpdate = null;
function showUpdate(u) {
  pendingUpdate = u;
  if (sessionStorage.getItem('clipo-update-later') === u.version) return;
  $('#update-text').textContent = `Clipo ${u.version} est disponible (version actuelle : ${u.current}).`;
  $('#update-bar').title = u.notes || '';
  $('#update-go').disabled = false;
  $('#update-later').hidden = false;
  $('#update-bar').hidden = false;
}
$('#update-later').onclick = () => {
  try { sessionStorage.setItem('clipo-update-later', pendingUpdate?.version ?? ''); } catch (e) {}
  $('#update-bar').hidden = true;
};
async function installUpdate() {
  if (!pendingUpdate) return;
  if (ed) await closeEditor();
  // Montage ouvert : enregistré avant que Clipo se ferme.
  await window.closeMontageEditor?.(true);
  $('#update-go').disabled = true;
  $('#update-later').hidden = true;
  $('#update-text').textContent = `Téléchargement de Clipo ${pendingUpdate.version}…`;
  $('#update-bar').hidden = false;
  $('#s-upd-install').disabled = true;
  $('#s-upd-state').textContent = `téléchargement de Clipo ${pendingUpdate.version}…`;
  try {
    // Clipo se ferme, l'installateur affiche sa progression, puis Clipo redémarre.
    await invoke('install_update');
  } catch (err) {
    fail(err);
    $('#s-upd-install').disabled = false;
    paintUpdateRow();
    showUpdate(pendingUpdate);
  }
}
$('#update-go').onclick = installUpdate;

// Réglages → Application → Mises à jour.
let appVersion = '';
function paintUpdateRow(msg) {
  const btn = $('#s-upd-install');
  btn.hidden = !pendingUpdate;
  if (pendingUpdate) btn.textContent = `Installer la ${pendingUpdate.version}`;
  $('#s-upd-state').textContent = msg
    ?? (pendingUpdate ? `Clipo ${pendingUpdate.version} est disponible (installée : ${pendingUpdate.current})` : `version installée : ${appVersion || '…'}`);
}
$('#s-upd-install').onclick = e => { e.preventDefault(); installUpdate(); };
$('#s-upd-check').onclick = async e => {
  e.preventDefault();
  const b = $('#s-upd-check');
  b.disabled = true;
  b.textContent = 'Recherche…';
  try {
    const r = await invoke('check_update_now');
    appVersion = r.current;
    if (r.update) { showUpdate(r.update); paintUpdateRow(); }
    else { pendingUpdate = null; paintUpdateRow(`Clipo est à jour (version ${r.current})`); }
  } catch (err) {
    paintUpdateRow(String(err));
  }
  b.disabled = false;
  b.textContent = 'Rechercher';
};

async function init() {
  bindSettings();
  await refreshStatus();
  await refreshLibrary();
  setInterval(refreshStatus, 3000);
  window.addEventListener('resize', () => ed && drawWaves());
  listen('clip-saved', e => {
    toast('Clip enregistré.');
    if (!ed) refreshLibrary(e.payload.path);
  });
  listen('clip-error', e => fail(e.payload));
  listen('status-changed', refreshStatus);
  listen('update-available', e => showUpdate(e.payload));
  listen('encoder-warning', e => toast(`Clipo encode avec le processeur : ${e.payload}.`, { error: true }));
  listen('update-progress', e => {
    $('#update-text').textContent = `Téléchargement de Clipo ${pendingUpdate?.version ?? ''}… ${Math.round(e.payload * 100)} %`;
  });
  invoke('get_update').then(u => u && showUpdate(u)).catch(() => {});
  listen('export-progress', e => { $('#export-bar').style.width = `${Math.round(e.payload * 100)}%`; });
  listen('transfer-progress', e => { $('#export-bar').style.width = `${Math.round(e.payload * 100)}%`; });
}
init();
