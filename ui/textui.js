'use strict';
// Éditeur : textes stylés, sous-titres automatiques, préréglages de style.
// Le rendu (aperçu et export) passe par ClipoText (textrender.js).

const T = window.ClipoText;
T.loadFonts('fonts/');

// ───────────────────────────── Styles ─────────────────────────────

// Anciens textes (avant les styles) : même apparence qu'avant.
function styleOf(o) {
  if (o.style) return { ...T.DEFAULT_STYLE, ...o.style };
  return { ...T.DEFAULT_STYLE, font: 'Segoe UI', bold: true, size: o.size ?? 0.09, color: o.color || '#ffffff',
    strokeWidth: 0.12, shadow: false, animIn: 'none', animOut: 'none' };
}
const textForRender = o => ({ ...o, style: styleOf(o) });

const BUILTIN_PRESETS = [
  { name: 'Classique', style: { font: 'Montserrat', bold: true, size: 0.08, color: '#ffffff', strokeWidth: 0.14, strokeColor: '#000000', shadow: true, box: false, upper: false, gradient: false, hlBox: false, hlColor: '#ffd400', animIn: 'pop', animOut: 'fade' } },
  { name: 'TikTok jaune', style: { font: 'Montserrat', bold: true, size: 0.075, color: '#ffffff', strokeWidth: 0.16, strokeColor: '#000000', shadow: true, box: false, upper: true, gradient: false, hlBox: false, hlColor: '#ffd400', hlScale: 1.12, animIn: 'pop', animOut: 'none' } },
  { name: 'Encadré gaming', style: { font: 'Bangers', bold: false, size: 0.085, color: '#ffffff', strokeWidth: 0.1, strokeColor: '#000000', shadow: true, box: false, upper: true, letterSpacing: 0.03, gradient: false, hlBox: true, hlBoxColor: '#7c4dff', hlScale: 1.08, animIn: 'pop', animOut: 'none' } },
  { name: 'Néon', style: { font: 'Orbitron', bold: true, size: 0.07, color: '#bff8ff', strokeWidth: 0, shadow: true, shadowColor: '#00e5ff', shadowOpacity: 1, shadowBlur: 0.5, shadowX: 0, shadowY: 0, box: false, gradient: false, hlBox: false, hlColor: '#ff4fd8', animIn: 'fade', animOut: 'fade' } },
  { name: 'Manuscrit', style: { font: 'Permanent Marker', bold: false, size: 0.08, color: '#ffffff', strokeWidth: 0.08, strokeColor: '#000000', shadow: true, box: false, upper: false, gradient: false, hlBox: false, hlColor: '#7cffb2', animIn: 'slide', animOut: 'fade' } },
  { name: 'Rétro arcade', style: { font: 'Press Start 2P', bold: false, size: 0.05, color: '#ffe14d', gradient: true, color2: '#ff6a00', gradAngle: 180, strokeWidth: 0.22, strokeColor: '#1a0033', shadow: false, box: false, upper: true, hlBox: false, hlColor: '#ffffff', animIn: 'pop', animOut: 'none' } },
  { name: 'Bandeau', style: { font: 'Poppins', bold: true, size: 0.06, color: '#ffffff', strokeWidth: 0, shadow: false, box: true, boxColor: '#000000', boxOpacity: 0.6, boxPad: 0.35, boxRadius: 0.2, upper: false, gradient: false, hlBox: false, hlColor: '#ffd400', animIn: 'slide', animOut: 'slide' } },
  { name: 'Machine à écrire', style: { font: 'VT323', bold: false, size: 0.08, color: '#e8ffe8', strokeWidth: 0, shadow: true, shadowColor: '#000000', shadowBlur: 0.05, box: true, boxColor: '#000000', boxOpacity: 0.7, upper: false, gradient: false, hlBox: false, hlColor: '#7CFF7C', animIn: 'typewriter', animOut: 'fade' } },
];

const ANIMS = [['none', 'Aucune'], ['fade', 'Fondu'], ['pop', 'Pop'], ['slide', 'Glissement'], ['typewriter', 'Machine à écrire']];

let systemFonts = null;
async function loadSystemFonts() {
  if (systemFonts) return systemFonts;
  try { systemFonts = await invoke('system_fonts'); } catch (e) { systemFonts = []; }
  return systemFonts;
}

// Sélecteur de police : liste avec aperçu de chaque police.
function openFontPicker(anchor, current, pick) {
  document.querySelector('.fontpop')?.remove();
  const pop = el('div', 'fontpop');
  const search = el('input');
  search.type = 'text';
  search.placeholder = 'Rechercher une police';
  search.spellcheck = false;
  const list = el('div', 'fontlist');
  pop.append(search, list);
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 300))}px`;
  pop.style.top = `${Math.min(r.bottom + 4, innerHeight - 380)}px`;
  const item = fam => {
    const it = el('div', 'fontitem' + (fam === current ? ' on' : ''), fam);
    it.style.fontFamily = `"${fam}", "Segoe UI", sans-serif`;
    it.onclick = () => { pick(fam); close(); };
    return it;
  };
  const paint = async () => {
    const q = search.value.trim().toLowerCase();
    list.textContent = '';
    const cats = [...new Set(T.FONTS.map(f => f.cat))];
    for (const cat of cats) {
      const fams = T.FONTS.filter(f => f.cat === cat && f.family.toLowerCase().includes(q));
      if (!fams.length) continue;
      list.append(el('div', 'fontcat', cat));
      for (const f of fams) list.append(item(f.family));
    }
    const sys = (await loadSystemFonts()).filter(f => f.toLowerCase().includes(q));
    if (sys.length) {
      list.append(el('div', 'fontcat', 'Installées sur Windows'));
      for (const f of sys) list.append(item(f));
    }
  };
  const close = () => { pop.remove(); window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', esc, true); };
  const outside = e => { if (!pop.contains(e.target) && e.target !== anchor) close(); };
  const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('keydown', esc, true);
  search.oninput = paint;
  paint();
  search.focus();
}

// Panneau de style, partagé par les textes et les sous-titres.
// `get()` rend le style courant ; `apply(patch)` le modifie (annulation gérée par l'appelant).
// ── Couleur avec pipette : un clic n'importe où sur l'écran (tous les écrans) prend sa
// couleur ; sur la vidéo de l'éditeur, c'est la couleur exacte de l'image.
// (La pipette du sélecteur de Windows ne fonctionne pas dans Clipo.)
function colorField(value, title, onChange) {
  const box = el('span', 'colorfield');
  const c = el('input');
  c.type = 'color'; c.value = value; c.title = title;
  c.oninput = () => onChange(c.value, false);
  c.onchange = () => onChange(c.value, true);
  const pick = el('button', 'ico pipette');
  pick.type = 'button';
  pick.title = 'Pipette : cliquer n\'importe où sur l\'écran pour prendre une couleur';
  pick.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>';
  pick.onclick = async () => {
    const v = await pickColor();
    if (!v) return;
    c.value = v;
    onChange(v, true);
  };
  box.append(c, pick);
  box.input = c;
  return box;
}

let picking = null;
let screenPickOk = true;

// Pipette d'écran (Windows) : bandeau avec la couleur survolée ; clic gauche pour la
// prendre, clic droit ou Échap pour annuler. Sinon, pipette sur la vidéo de l'éditeur.
async function pickColor() {
  if (picking) { picking.cancel(); return null; }
  if (!screenPickOk) return pickVideoColor();
  const bar = el('div', 'screenpick');
  const sw = el('i');
  const code = el('b', null, '');
  bar.append(sw, el('span', null, 'Clique n\'importe où sur l\'écran pour prendre la couleur · clic droit ou Échap pour annuler'), code);
  document.body.append(bar);
  const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); } };
  document.addEventListener('keydown', onKey, true);
  let un = null;
  picking = { cancel: () => {} };
  try {
    un = await listen('screen-pick', e => { sw.style.background = e.payload; code.textContent = e.payload; });
    const r = await invoke('pick_screen_color');
    if (!r) return null;
    // Sur la vidéo de l'éditeur : couleur de l'image elle-même (sans l'interface).
    if (r.client && ed) {
      const v = await colorAt(r.client[0], r.client[1]).catch(() => null);
      if (v) return v;
    }
    return r.color;
  } catch (e) {
    screenPickOk = false;
    picking = null;
    bar.remove();
    return pickVideoColor();
  } finally {
    un?.();
    bar.remove();
    document.removeEventListener('keydown', onKey, true);
    if (picking && !picking.video) picking = null;
  }
}

function pickVideoColor() {
  if (picking) { picking.cancel(); return Promise.resolve(null); }
  const stage = $('#overlays')?.parentElement;
  if (!stage || !ed) { toast('Ouvre un clip pour prendre une couleur dans la vidéo.'); return Promise.resolve(null); }
  return new Promise(resolve => {
    const veil = el('div', 'pickveil');
    const tip = el('div', 'picktip', 'Clique sur la vidéo pour prendre une couleur · Échap pour annuler');
    const dot = el('div', 'pickdot');
    veil.append(tip, dot);
    stage.append(veil);
    const done = v => {
      veil.remove();
      document.removeEventListener('keydown', onKey, true);
      picking = null;
      resolve(v);
    };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); done(null); } };
    document.addEventListener('keydown', onKey, true);
    picking = { video: true, cancel: () => done(null) };
    veil.onpointermove = e => {
      const r = veil.getBoundingClientRect();
      dot.style.left = `${e.clientX - r.left}px`;
      dot.style.top = `${e.clientY - r.top}px`;
    };
    veil.onpointerdown = async e => {
      e.stopPropagation();
      e.preventDefault();
      const v = await colorAt(e.clientX, e.clientY);
      if (!v) { toast('Clique sur l\'image de la vidéo.'); return; }
      done(v);
    };
  });
}

const hex2 = n => n.toString(16).padStart(2, '0');

// Couleur de la vidéo visible au point (x, y) de l'écran.
async function colorAt(x, y) {
  const v = [...document.querySelectorAll('.stage video')].find(o => o.style.visibility !== 'hidden' && o.videoWidth);
  if (!v) return null;
  const r = v.getBoundingClientRect();
  const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
  const w = v.videoWidth * k, h = v.videoHeight * k;
  const fx = (x - r.left - (r.width - w) / 2) / w, fy = (y - r.top - (r.height - h) / 2) / h;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
  const px = Math.min(v.videoWidth - 1, Math.floor(fx * v.videoWidth));
  const py = Math.min(v.videoHeight - 1, Math.floor(fy * v.videoHeight));
  try {
    const cv = document.createElement('canvas');
    cv.width = 1; cv.height = 1;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(v, px, py, 1, 1, 0, 0, 1, 1);
    const d = g.getImageData(0, 0, 1, 1).data;
    return `#${hex2(d[0])}${hex2(d[1])}${hex2(d[2])}`;
  } catch (err) {
    // Image protégée (autre origine) : ffmpeg lit le pixel dans le fichier.
    const loc = locate(ed.T);
    try {
      return await invoke('pick_color', { path: loc.p.src || ed.clip.path, t: v.currentTime, x: px, y: py });
    } catch (e2) { fail(e2); return null; }
  }
}

function styleEditor(body, get, apply, opts = {}) {
  const sec = (title, open) => {
    const d = el('details', 'stsec');
    d.open = !!open;
    d.append(el('summary', null, title));
    const inner = el('div', 'stbody');
    d.append(inner);
    body.append(d);
    return inner;
  };
  const row = (box, label, input) => {
    const f = el('label', 'field inline');
    f.append(el('span', null, label), input);
    box.append(f);
    return input;
  };
  const range = (box, label, key, min, max, step, fmtv) => {
    const f = el('label', 'field');
    const lab = el('span');
    const r = el('input');
    r.type = 'range'; r.min = min; r.max = max; r.step = step; r.value = get()[key] ?? 0;
    const show = () => { lab.textContent = `${label} : ${fmtv ? fmtv(Number(r.value)) : r.value}`; };
    show();
    r.oninput = () => { show(); apply({ [key]: Number(r.value) }); };
    r.onchange = () => apply(null, true);
    f.append(lab, r);
    box.append(f);
    return r;
  };
  const color = (box, label, key) => {
    const c = colorField(get()[key] || '#ffffff', label, (v, final) => {
      if (final) apply({ [key]: v }, true);
      else apply({ [key]: v });
    });
    return row(box, label, c);
  };
  const check = (box, label, key, after) => {
    const c = el('input');
    c.type = 'checkbox'; c.checked = !!get()[key];
    c.onchange = () => { apply({ [key]: c.checked }, true); after?.(); };
    return row(box, label, c);
  };
  const select = (box, label, key, options) => {
    const s = el('select');
    for (const [v, l] of options) s.append(new Option(l, v));
    s.value = get()[key];
    s.onchange = () => apply({ [key]: s.value }, true);
    return row(box, label, s);
  };
  const pct = v => `${Math.round(v * 100)} %`;

  // Préréglages
  const pre = el('div', 'presetrow');
  const ps = el('select');
  const fillPresets = () => {
    ps.textContent = '';
    ps.append(new Option('Préréglage…', ''));
    const g1 = el('optgroup'); g1.label = 'Clipo';
    BUILTIN_PRESETS.forEach((p, i) => g1.append(new Option(p.name, `b${i}`)));
    ps.append(g1);
    const mine = cfg.text_presets || [];
    if (mine.length) {
      const g2 = el('optgroup'); g2.label = 'Mes styles';
      mine.forEach((p, i) => g2.append(new Option(p.name, `u${i}`)));
      ps.append(g2);
    }
  };
  fillPresets();
  ps.onchange = () => {
    const v = ps.value;
    const p = v[0] === 'b' ? BUILTIN_PRESETS[+v.slice(1)] : (cfg.text_presets || [])[+v.slice(1)];
    if (p) {
      apply({ ...p.style }, true);
      if (p.layout && opts.applyLayout) opts.applyLayout(p.layout);
      opts.rebuild?.();
    }
  };
  const save = el('button', 'btn small', 'Enregistrer');
  save.title = 'Enregistrer ce style comme préréglage';
  save.onclick = e => {
    e.preventDefault();
    const name = el('input');
    name.type = 'text'; name.placeholder = 'Nom du style'; name.maxLength = 40;
    pre.replaceChildren(name);
    name.focus();
    const done = async ok => {
      const n = name.value.trim();
      if (ok && n) {
        const { x, y, ...style } = get();
        const list = (cfg.text_presets || []).filter(p => p.name !== n);
        const layout = opts.layout?.();
        await setConfig({ text_presets: [...list, layout ? { name: n, style, layout } : { name: n, style }] });
        toast(layout ? `Style « ${n} » enregistré (avec la position et les mots par groupe).` : `Style « ${n} » enregistré.`);
      }
      pre.replaceChildren(ps, save, del);
      fillPresets();
    };
    name.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') done(true); if (ev.key === 'Escape') done(false); };
    name.onblur = () => done(true);
  };
  const del = el('button', 'btn small ghost', '✕');
  del.title = 'Supprimer le préréglage choisi (mes styles)';
  del.onclick = async e => {
    e.preventDefault();
    const v = ps.value;
    if (v[0] !== 'u') { toast('Choisissez d\'abord un de vos styles dans la liste.'); return; }
    const list = [...(cfg.text_presets || [])];
    const [gone] = list.splice(+v.slice(1), 1);
    await setConfig({ text_presets: list });
    fillPresets();
    toast(`Style « ${gone.name} » supprimé.`);
  };
  pre.append(ps, save, del);
  body.append(pre);

  // Police
  const f1 = sec('Police', true);
  const fb = el('button', 'btn fontbtn', get().font);
  fb.style.fontFamily = `"${get().font}", "Segoe UI", sans-serif`;
  fb.onclick = e => {
    e.preventDefault();
    openFontPicker(fb, get().font, fam => {
      apply({ font: fam }, true);
      fb.textContent = fam;
      fb.style.fontFamily = `"${fam}", "Segoe UI", sans-serif`;
    });
  };
  f1.append(fb);
  range(f1, 'Taille', 'size', 0.02, 0.3, 0.005, v => `${Math.round(v * 1000) / 10} %`);
  const toggles = el('div', 'toggles');
  const tog = (label, key, title) => {
    const b = el('button', 'btn tog' + (get()[key] ? ' on' : ''), label);
    b.title = title;
    b.onclick = e => { e.preventDefault(); const v = !get()[key]; apply({ [key]: v }, true); b.classList.toggle('on', v); };
    toggles.append(b);
  };
  tog('G', 'bold', 'Gras');
  tog('I', 'italic', 'Italique');
  tog('AA', 'upper', 'Majuscules');
  if (!opts.subtitles) {
    for (const [v, label, title] of [['left', '⇤', 'Aligner à gauche'], ['center', '≡', 'Centrer'], ['right', '⇥', 'Aligner à droite']]) {
      const b = el('button', 'btn tog' + (get().align === v ? ' on' : ''), label);
      b.title = title;
      b.dataset.align = v;
      b.onclick = e => {
        e.preventDefault();
        apply({ align: v }, true);
        for (const x of toggles.querySelectorAll('[data-align]')) x.classList.toggle('on', x.dataset.align === v);
      };
      toggles.append(b);
    }
  }
  f1.append(toggles);

  // Couleur
  const f2 = sec('Couleur');
  color(f2, opts.subtitles ? 'Texte' : 'Couleur', 'color');
  check(f2, 'Dégradé', 'gradient');
  color(f2, 'Seconde couleur', 'color2');
  range(f2, 'Angle du dégradé', 'gradAngle', 0, 360, 5, v => `${v}°`);
  range(f2, 'Opacité', 'opacity', 0.1, 1, 0.05, pct);

  if (opts.subtitles) {
    const f7 = sec('Mot prononcé', true);
    color(f7, 'Couleur (une seule voix)', 'hlColor');
    check(f7, 'Dans un encadré', 'hlBox');
    range(f7, 'Agrandissement', 'hlScale', 1, 1.4, 0.01, v => `${Math.round((v - 1) * 100)} %`);
  }

  const f3 = sec('Contour et ombre');
  range(f3, 'Contour', 'strokeWidth', 0, 0.4, 0.01, pct);
  color(f3, 'Couleur du contour', 'strokeColor');
  check(f3, 'Ombre', 'shadow');
  color(f3, 'Couleur de l\'ombre', 'shadowColor');
  range(f3, 'Flou', 'shadowBlur', 0, 0.8, 0.01, pct);
  range(f3, 'Décalage', 'shadowY', -0.3, 0.3, 0.01, pct);
  range(f3, 'Opacité de l\'ombre', 'shadowOpacity', 0, 1, 0.05, pct);

  const f4 = sec('Fond');
  check(f4, 'Encadré', 'box');
  color(f4, 'Couleur du fond', 'boxColor');
  range(f4, 'Opacité du fond', 'boxOpacity', 0, 1, 0.05, pct);
  range(f4, 'Marge', 'boxPad', 0, 1, 0.05, pct);
  range(f4, 'Arrondi', 'boxRadius', 0, 1, 0.05, pct);

  const f5 = sec('Espacement et rotation');
  range(f5, 'Lettres', 'letterSpacing', -0.1, 0.4, 0.01, pct);
  range(f5, 'Lignes', 'lineHeight', 0.8, 2, 0.05, v => v.toFixed(2));
  if (!opts.subtitles) range(f5, 'Rotation', 'rotation', -180, 180, 1, v => `${v}°`);

  const f6 = sec('Animation');
  select(f6, 'Entrée', 'animIn', ANIMS);
  select(f6, 'Sortie', 'animOut', ANIMS.filter(a => a[0] !== 'typewriter' || !opts.subtitles));
  range(f6, 'Durée', 'animDur', 0.05, 1.5, 0.05, v => `${v.toFixed(2)} s`);
}

// Inspecteur d'un texte : contenu + style.
function textInspector(body, o, edit) {
  const f = el('label', 'field');
  const ta = el('textarea');
  ta.value = o.text;
  ta.oninput = () => edit(() => { o.text = ta.value; });
  f.append(el('span', null, 'Contenu'), ta);
  body.append(f);
  const box = el('div', 'stwrap');
  body.append(box);
  const build = () => {
    box.textContent = '';
    styleEditor(box, () => styleOf(o), patch => {
      if (!patch) return;
      edit(() => { o.style = { ...styleOf(o), ...patch }; delete o.color; delete o.size; });
    }, { rebuild: build });
  };
  build();
}

// ───────────────────────────── Calque de texte (aperçu) ─────────────────────────────

function drawTextLayer() {
  const c = $('#textlayer');
  if (!c || !ed) return;
  const st = $('#stage');
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(st.clientWidth * dpr)), H = Math.max(1, Math.round(st.clientHeight * dpr));
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);
  ed.bboxes = ed.bboxes || new Map();
  for (const o of ed.project.overlays) {
    if (o.type !== 'text') continue;
    const r = T.drawText(g, W, H, textForRender(o), ed.T);
    if (r) ed.bboxes.set(o.id, { w: r.w / dpr, h: r.h / dpr });
  }
  const sm = subsMontage();
  ed.subsBox = sm ? T.drawSubtitles(g, W, H, sm, ed.T) : null;
  followSubs();
  if (ed.subsBox) ed.subsBox = { x: ed.subsBox.x / dpr, y: ed.subsBox.y / dpr, w: ed.subsBox.w / dpr, h: ed.subsBox.h / dpr };
  const hit = $('#subs-hit');
  if (hit) {
    hit.style.display = ed.subsBox ? '' : 'none';
    if (ed.subsBox) {
      hit.style.left = `${ed.subsBox.x + ed.subsBox.w / 2}px`;
      hit.style.top = `${ed.subsBox.y + ed.subsBox.h / 2}px`;
      hit.style.width = `${ed.subsBox.w}px`;
      hit.style.height = `${ed.subsBox.h}px`;
    }
  }
}

// ───────────────────────────── Sous-titres ─────────────────────────────

const SPEAKER_COLORS = ['#7c4dff', '#ff5c38', '#00c2ff', '#3ecf8e', '#ffd400', '#ff4fd8'];
const subJobs = new Map(); // clip → { text, p }
let subModels = null;

async function refreshSubModels() {
  try { subModels = await invoke('subtitle_models'); } catch (e) { subModels = { available: false, models: [] }; }
  return subModels;
}

// Pistes à transcrire : ta voix (Micro) et celle de tes amis (Vocal / Discord).
// Sans pistes séparées : le son du clip.
function subtitleTracks(clip) {
  const first = clip.mix_first ? 1 : 0;
  const tr = clip.tracks || [];
  const out = [];
  const mic = tr.findIndex(t => /micro|^mic/i.test(t.name));
  const voc = tr.findIndex(t => /vocal|discord|voice|voix/i.test(t.name));
  if (mic >= 0) out.push({ key: tr[mic].name, name: 'Toi', audio_index: first + mic, me: true });
  if (voc >= 0) out.push({ key: tr[voc].name, name: 'Discord', audio_index: first + voc, friends: true });
  if (!out.length) out.push({ key: 'Son', name: 'Voix', audio_index: 0 });
  return out.map((t, i) => ({ ...t, color: SPEAKER_COLORS[i % SPEAKER_COLORS.length], off: false }));
}

// Position (x, y : centre du sous-titre, fraction de l'image) et mots par groupe par défaut.
function subLayout() {
  const l = cfg.subtitle_layout && typeof cfg.subtitle_layout === 'object' ? cfg.subtitle_layout : {};
  return {
    x: Number.isFinite(l.x) ? l.x : 0.5,
    y: Number.isFinite(l.y) ? l.y : 0.8,
    maxWords: Number.isFinite(l.maxWords) ? l.maxWords : 4,
  };
}
const POSITIONS = [['top', 'Haut', 0.15], ['middle', 'Milieu', 0.5], ['bottom', 'Bas', 0.8]];

// ── Voix mémorisées (Réglages → Sous-titres) : toi et tes amis.
const voiceProfiles = () => (Array.isArray(cfg.voice_profiles) ? cfg.voice_profiles : []);
const profileById = id => (id ? voiceProfiles().find(p => p.id === id) : null);
const myProfile = () => voiceProfiles().find(p => p.me);
const friendProfiles = () => voiceProfiles().filter(p => !p.me && Array.isArray(p.emb) && p.emb.length);

function normVec(v) {
  const n = Math.hypot(...v);
  return n > 0 ? v.map(x => x / n) : v;
}

async function saveProfiles(list) {
  await setConfig({ voice_profiles: list });
  // Le clip ouvert suit tout de suite (les autres en s'ouvrant ou à l'export).
  if (ed?.project?.subs && syncTracksFromProfiles(ed.project.subs)) {
    renderTimeline();
    if (ed.sel?.type === 'subs') { $('#inspector').dataset.id = ''; renderInspector(); }
    scheduleSave();
  }
}

// Passages (temps du clip) où parle la voix `spk`, 30 s au plus.
function voiceRanges(S, spk) {
  const out = [];
  let total = 0;
  for (const g of S.groups) {
    if ((g.spk || 0) !== spk || g.manual) continue;
    const a = g.words[0].start, b = g.words[g.words.length - 1].end;
    if (b - a < 0.2) continue;
    const last = out[out.length - 1];
    if (last && a - last[1] < 0.3) last[1] = b; else out.push([a, b]);
    total += b - a;
    if (total > 30) break;
  }
  return out;
}

// Bouton ★ d'une voix : crée ou complète le profil (nom, couleur, empreinte vocale).
async function rememberVoice(S, i, nameInput, quietToast) {
  const t = S.tracks[i];
  const list = voiceProfiles().map(p => ({ ...p }));
  if (t.me || /micro|^mic/i.test(t.key)) {
    let me = list.find(p => p.me);
    if (!me) { me = { id: 'moi', me: true }; list.push(me); }
    Object.assign(me, { name: t.name, color: t.color });
    t.profile = me.id;
    await saveProfiles(list);
    toast(`Profil « ${t.name} » enregistré : ta piste Micro prendra ce nom et cette couleur.`);
    return true;
  }
  if (/^(Ami \d+|Discord|Voix)$/.test(t.name) && !t.profile) {
    toast('Donne d\'abord un prénom à cette voix, puis clique sur ★.');
    nameInput?.focus();
    nameInput?.select();
    return false;
  }
  const ranges = voiceRanges(S, i);
  if (!ranges.length) { toast('Cette voix ne parle pas assez dans ce clip.', { error: true }); return false; }
  if (!quietToast) toast('Analyse de la voix…');
  let emb;
  try {
    emb = await invoke('voice_embedding', { clip: ed.clip.path, audioIndex: t.audio_index, ranges });
  } catch (e) { fail(e); return false; }
  let p = list.find(x => x.id === t.profile) || list.find(x => !x.me && x.name.toLowerCase() === t.name.toLowerCase());
  if (p && Array.isArray(p.emb) && p.emb.length === emb.length) {
    // Profil existant : l'empreinte devient la moyenne des clips mémorisés.
    const n = p.n || 1;
    p.emb = normVec(p.emb.map((x, k) => x * n + emb[k]));
    p.n = n + 1;
  } else if (p) {
    p.emb = emb; p.n = 1;
  } else {
    p = { id: 'p' + Date.now().toString(36), emb, n: 1 };
    list.push(p);
  }
  Object.assign(p, { name: t.name, color: t.color });
  t.profile = p.id;
  t.key = `profil:${p.id}`;
  await saveProfiles(list);
  toast(p.n > 1 ? `Voix de ${t.name} complétée (${p.n} clips) : elle sera encore mieux reconnue.` : `Voix de ${t.name} mémorisée : elle sera reconnue dans les prochains clips.`);
  return true;
}

// Nom ou couleur changés dans l'éditeur sur une voix mémorisée : le profil suit.
function syncProfile(t) {
  if (!t.profile) return;
  const list = voiceProfiles().map(p => (p.id === t.profile ? { ...p, name: t.name, color: t.color } : p));
  saveProfiles(list);
}

const STAGES = { download: 'Téléchargement du modèle (une seule fois)', audio: 'Lecture de la piste', vad: 'Détection de la parole', transcribe: 'Transcription', voices: 'Reconnaissance des voix', done: 'Terminé' };

async function generateSubs() {
  if (!ed) return;
  const clip = ed.clip;
  if (subJobs.has(clip.path)) return;
  const m = subModels || await refreshSubModels();
  if (!m.available) { toast('Le module de transcription manque dans cette installation.', { error: true }); return; }
  const tracks = subtitleTracks(clip);
  const prev = ed.project.subs;
  const job = { text: 'Préparation…', p: 0, track: '' };
  subJobs.set(clip.path, job);
  paintSubs();
  const words = [];
  const found = []; // voix finales : une par piste, ou une par ami sur la piste Discord
  let language = cfg.subtitle_lang;
  try {
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      job.track = tracks.length > 1 ? `${t.name} (${i + 1}/${tracks.length})` : '';
      const profiles = t.friends ? friendProfiles().map(p => ({ id: p.id, emb: p.emb })) : [];
      const r = await invoke('transcribe', { job: { clip: clip.path, audio_index: t.audio_index, model: cfg.subtitle_model, language: cfg.subtitle_lang, voices: !!t.friends, profiles } });
      language = r.language || language;
      const voices = [...new Set(r.words.map(w => w.voice).filter(v => v != null))].sort((a, b) => a - b);
      const known = r.voice_profiles || [];
      if (t.friends && voices.length) {
        // Amis sur la piste Discord : une voix (et une couleur) chacun ; un ami mémorisé
        // reprend son prénom et sa couleur.
        const base = found.length;
        let unknown = 0;
        const single = voices.length === 1 && !known[voices[0]];
        voices.forEach(v => {
          const pid = known[v];
          if (pid) found.push({ ...t, key: `profil:${pid}`, profile: pid });
          else found.push({ ...t, key: single ? t.key : `${t.key}#${v}`, name: single ? t.name : `Ami ${++unknown}` });
        });
        for (const w of r.words) words.push({ ...w, spk: base + voices.indexOf(w.voice ?? voices[0]) });
      } else {
        const me = t.me && myProfile();
        found.push(me ? { ...t, profile: me.id } : t);
        for (const w of r.words) words.push({ ...w, spk: found.length - 1 });
      }
    }
  } catch (e) {
    subJobs.delete(clip.path);
    paintSubs();
    fail(e);
    return;
  }
  // Couleurs : celle du profil, sinon une couleur libre de la palette.
  const used = new Set(found.map(t => profileById(t.profile)?.color).filter(Boolean));
  const free = SPEAKER_COLORS.filter(c => !used.has(c));
  let ci = 0;
  found.forEach(t => {
    const p = profileById(t.profile);
    if (p) { t.name = p.name; t.color = p.color; }
    else t.color = free[ci++ % free.length] || SPEAKER_COLORS[0];
  });
  subJobs.delete(clip.path);
  words.sort((a, b) => a.start - b.start);
  const lay = subLayout();
  const maxWords = prev?.maxWords || lay.maxWords;
  const subs = {
    enabled: true, x: prev?.x ?? lay.x, y: prev?.y ?? lay.y, maxWords, language, model: cfg.subtitle_model,
    style: prev?.style || (cfg.subtitle_style && typeof cfg.subtitle_style === 'object' ? cfg.subtitle_style : { ...BUILTIN_PRESETS[2].style }),
    // Noms, couleurs et choix d'une génération précédente conservés.
    tracks: found.map(t => {
      const old = prev?.tracks?.find(p => p.key === t.key);
      const { friends, ...rest } = t;
      if (t.profile) return old ? { ...rest, off: old.off } : rest;
      return old ? { ...rest, name: old.name, color: old.color, off: old.off } : rest;
    }),
    groups: T.groupWords(words, { maxWords }).map(gp => ({ ...gp, id: uid() })),
  };
  const n = words.length;
  if (ed && ed.clip.path === clip.path) {
    mutate(() => { ed.project.subs = subs; ed.sel = { type: 'subs' }; });
    paintSubs();
  } else {
    // Éditeur fermé entre-temps : le résultat est rangé dans le projet du clip.
    let saved = {};
    try { saved = JSON.parse(await invoke('load_project', { clipPath: clip.path })) || {}; } catch (e) { /* pas de projet */ }
    saved.subs = subs;
    await invoke('save_project', { clipPath: clip.path, json: JSON.stringify(saved) }).catch(() => {});
  }
  toast(n ? `Sous-titres prêts : ${n} mots (${clip.name}).` : `Aucune parole détectée dans ${clip.name}.`);
}

function onSubProgress(e) {
  const { clip, stage, p } = e.payload;
  const job = subJobs.get(clip);
  if (!job) return;
  job.p = p;
  const pc = stage === 'download' || stage === 'transcribe' ? ` ${Math.round(p * 100)} %` : '';
  job.text = `${STAGES[stage] || stage}${job.track && stage !== 'download' ? ` · ${job.track}` : ''}…${pc}`;
  paintSubs(true);
}

// Temps du clip → temps du montage (null dans une partie retirée).
function srcToMontage(ts) {
  let off = 0;
  for (const p of ed.project.pieces) {
    const len = pieceLen(p);
    if (!p.src && ts >= p.start - 1e-6 && ts < p.end) return off + ts - p.start;
    off += len;
  }
  return null;
}

// Sous-titres placés sur le temps du montage, prêts à dessiner (mis en cache).
// Voix liées à un profil : nom et couleur suivent toujours le profil (Réglages →
// Sous-titres), dans tous les clips. La piste Micro suit ton profil.
function syncTracksFromProfiles(S) {
  if (!S?.tracks?.length) return false;
  const me = myProfile();
  let changed = false;
  for (const t of S.tracks) {
    if (!t.profile && me && (t.me || /micro|^mic/i.test(t.key || ''))) { t.profile = me.id; changed = true; }
    const p = profileById(t.profile);
    if (!p) continue;
    if (p.name && t.name !== p.name) { t.name = p.name; changed = true; }
    if (p.color && t.color !== p.color) { t.color = p.color; changed = true; }
  }
  return changed;
}

function subsMontage() {
  const S = ed?.project.subs;
  if (!S || !S.enabled || !S.groups?.length) return null;
  syncTracksFromProfiles(S);
  const sig = JSON.stringify([ed.project.pieces.map(p => [p.src, p.start, p.end]), S]);
  if (ed.subsSig === sig) return ed.subsCache;
  const groups = [];
  for (const gp of S.groups) {
    if (S.tracks?.[gp.spk || 0]?.off) continue;
    const words = [];
    for (const w of gp.words) {
      const s = srcToMontage(w.start);
      if (s == null) continue;
      const e = srcToMontage(Math.max(w.start, w.end - 0.001));
      words.push({ ...w, start: s, end: e != null && e > s ? e : s + Math.max(0.08, w.end - w.start) });
    }
    if (!words.length) continue;
    const s0 = srcToMontage(gp.start);
    const start = Math.min(s0 ?? words[0].start, words[0].start);
    let end = srcToMontage(Math.max(gp.start, gp.end - 0.001));
    if (end == null || end <= start) end = words[words.length - 1].end + 0.3;
    groups.push({ spk: gp.spk || 0, start, end: end + 0.001, words });
  }
  groups.sort((a, b) => a.start - b.start);
  // Une voix n'affiche jamais deux groupes à la fois.
  for (let i = 0; i < groups.length; i++) {
    const next = groups.slice(i + 1).find(g => g.spk === groups[i].spk);
    if (next && groups[i].end > next.start) groups[i].end = next.start;
  }
  ed.subsSig = sig;
  ed.subsCache = {
    x: S.x ?? 0.5, y: S.y ?? 0.8, style: S.style,
    speakers: (S.tracks || []).map(t => ({ name: t.name, color: (S.tracks.length > 1 ? t.color : null) })),
    groups,
  };
  return ed.subsCache;
}

// Ligne corrigée à la main : mêmes mots → mêmes temps ; sinon, temps répartis
// selon la longueur des mots.
function retime(gp, text) {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  if (parts.length === gp.words.length) return gp.words.map((w, i) => ({ ...w, text: parts[i], p: 1 }));
  const t0 = gp.words[0].start, t1 = Math.max(gp.words[gp.words.length - 1].end, t0 + 0.2);
  const tot = parts.reduce((a, p) => a + p.length + 1, 0);
  let acc = 0;
  return parts.map(p => {
    const s = t0 + ((t1 - t0) * acc) / tot;
    acc += p.length + 1;
    return { text: p, start: s, end: t0 + ((t1 - t0) * acc) / tot, p: 1, spk: gp.spk };
  });
}

// Ligne du clip sous la tête de lecture (temps du clip), ou la dernière commencée.
function subLineAt() {
  const S = ed?.project.subs;
  if (!S?.groups?.length) return null;
  const loc = locate(ed.T);
  if (loc.p.src) return null;
  const t = loc.local;
  let best = null;
  for (const g of S.groups) {
    if (g.start <= t + 0.01) best = g;
    if (g.start <= t && t < g.end) return g;
  }
  return best;
}

// Le panneau suit la lecture : la ligne en cours est surlignée et reste visible.
function followSubs() {
  if (ed?.sel?.type !== 'subs') return;
  const list = document.querySelector('#insp-body .sublines');
  if (!list) return;
  const g = subLineAt();
  const id = g?.id || '';
  if (list.dataset.cur === id) return;
  list.dataset.cur = id;
  for (const r of list.children) r.classList.toggle('cur', r.dataset.id === id);
  const row = id && list.querySelector(`.subline[data-id="${id}"]`);
  if (row && !list.contains(document.activeElement)) {
    const top = row.offsetTop - list.offsetTop, bottom = top + row.offsetHeight;
    if (top < list.scrollTop || bottom > list.scrollTop + list.clientHeight) list.scrollTop = top - list.clientHeight / 3;
  }
  ed.subLine = id || ed.subLine;
  paintTiming?.();
}

// Nouveaux début et fin d'une ligne (temps du clip) : ses mots suivent.
function retimeLine(gp, a, b) {
  const s0 = gp.start, e0 = Math.max(gp.end, s0 + 0.01);
  a = Math.max(0, a);
  b = Math.max(a + 0.2, b);
  const k = (b - a) / (e0 - s0);
  gp.words = gp.words.map(w => ({ ...w, start: a + (w.start - s0) * k, end: a + (w.end - s0) * k }));
  gp.start = a;
  gp.end = b;
}
let paintTiming = null;

// Placement de la sélection (calque texte ou image), sinon des sous-titres.
function placeSelection(kind) {
  if (!ed) return;
  const o = ed.sel?.type === 'ov' && ed.project.overlays.find(x => x.id === ed.sel.id);
  const S = ed.project.subs;
  const target = o || S;
  if (!target) { toast('Rien à placer : génère des sous-titres ou sélectionne un texte.'); return; }
  const step = 0.02;
  const cl = v => Math.min(0.98, Math.max(0.02, Math.round(v * 1000) / 1000));
  mutate(() => {
    if (kind === 'centerH') target.x = 0.5;
    else if (kind === 'center') { target.x = 0.5; target.y = 0.5; }
    else if (kind === 'top') { target.x = 0.5; target.y = 0.15; }
    else if (kind === 'middle') { target.x = 0.5; target.y = 0.5; }
    else if (kind === 'bottom') { target.x = 0.5; target.y = 0.8; }
    else if (kind === 'up') target.y = cl((target.y ?? 0.5) - step);
    else if (kind === 'down') target.y = cl((target.y ?? 0.5) + step);
    else if (kind === 'left') target.x = cl((target.x ?? 0.5) - step);
    else if (kind === 'right') target.x = cl((target.x ?? 0.5) + step);
  });
}

// « C'est Lucas » : la voix prend un profil déjà mémorisé (nom, couleur), et son
// empreinte est complétée avec ce clip pour mieux le reconnaître la prochaine fois.
async function assignProfile(S, i, pid, edit) {
  const p = profileById(pid);
  const t = S.tracks[i];
  if (!p || !t) return;
  const other = S.tracks.findIndex((x, j) => j !== i && x.profile === pid);
  if (other >= 0) {
    // Ce profil est déjà sur une autre voix du clip (profils inversés) : les deux
    // voix échangent leur profil, sans rien fusionner. Pour fusionner, « = … ».
    const o = S.tracks[other];
    const mine = profileById(t.profile);
    edit(() => {
      Object.assign(t, { profile: p.id, name: p.name, color: p.color, key: p.me ? t.key : `profil:${p.id}` });
      if (mine) Object.assign(o, { profile: mine.id, name: mine.name, color: mine.color, key: mine.me ? o.key : `profil:${mine.id}` });
      else Object.assign(o, { profile: undefined, name: unknownName(S), color: freeColor(S), key: `${o.key}~${Date.now().toString(36)}` });
    }, true);
    toast(mine ? `Profils échangés : « ${p.name} » et « ${mine.name} ». Ctrl+Z pour annuler.` : `Cette voix est maintenant « ${p.name} », l'autre redevient « ${o.name} ». Ctrl+Z pour annuler.`);
    return;
  }
  edit(() => { Object.assign(t, { profile: p.id, name: p.name, color: p.color, key: p.me ? t.key : `profil:${p.id}` }); }, true);
  if (!p.me && !(t.me || /micro|^mic/i.test(t.key)) && t.audio_index != null) {
    const ok = await rememberVoice(S, i, null, true);
    if (ok) return;
  }
  toast(`Cette voix est maintenant « ${p.name} ».`);
}

// Nom « Ami N » libre et couleur pas encore prise dans le clip.
function unknownName(S) {
  let n = 1;
  while (S.tracks.some(t => t.name === `Ami ${n}`)) n++;
  return `Ami ${n}`;
}
function freeColor(S) {
  const used = new Set(S.tracks.map(t => t.color));
  return SPEAKER_COLORS.find(c => !used.has(c)) || SPEAKER_COLORS[S.tracks.length % SPEAKER_COLORS.length];
}

// Voix d'une ligne choisie dans son menu : une voix du clip (index), « new » (nouvelle
// voix « Ami N ») ou « p:id » (voix mémorisée, ajoutée au clip si elle n'y est pas).
function voiceForLine(S, value) {
  if (value === 'new') {
    S.tracks.push({ key: `manuel#${freshId()}`, name: unknownName(S), color: freeColor(S) });
    return S.tracks.length - 1;
  }
  if (value.startsWith('p:')) {
    const p = profileById(value.slice(2));
    const j = S.tracks.findIndex(t => t.profile === value.slice(2));
    if (j >= 0 || !p) return Math.max(j, 0);
    S.tracks.push({ key: `profil:${p.id}`, profile: p.id, name: p.name, color: p.color, ...(p.me ? { me: true } : {}) });
    return S.tracks.length - 1;
  }
  return Number(value);
}

const freshId = () => Date.now().toString(36) + uid();

// Passage d'une ligne (mots `from` à `to` exclu, toute la ligne par défaut) attribué à
// la voix `k` : la ligne est coupée en deux ou trois si besoin. Renvoie la ligne de `k`.
function setLineVoice(S, gp, k, from = 0, to = gp.words.length) {
  const n = gp.words.length;
  from = Math.max(0, Math.min(from, n));
  to = Math.max(from, Math.min(to, n));
  if (to === from) { from = 0; to = n; }
  const old = gp.spk || 0;
  const parts = [[0, from, old], [from, to, k], [to, n, old]].filter(([a, b]) => b > a);
  const out = parts.map(([a, b, spk], i) => {
    const ws = gp.words.slice(a, b).map(w => ('spk' in w ? { ...w, spk } : w));
    return {
      ...gp, id: i === 0 ? gp.id : freshId(), spk, words: ws,
      start: a === 0 ? gp.start : ws[0].start,
      end: b === n ? gp.end : ws[ws.length - 1].end,
    };
  });
  const at = S.groups.indexOf(gp);
  if (at < 0) return gp;
  S.groups.splice(at, 1, ...out);
  return out.find(g => g.spk === k && g.words.length === to - from) || out[0];
}

// Attribue une ligne (ou les mots sélectionnés) à une voix du clip, mémorisée ou nouvelle.
function pickLineVoice(gp, value, from, to) {
  const S = ed.project.subs;
  // Après une annulation, le projet est rechargé : on retrouve la ligne par son id.
  gp = S?.groups.find(g => g.id === gp.id);
  if (!gp) return;
  const before = S.tracks.length;
  snapshot();
  const k = voiceForLine(S, value);
  const part = from != null && (from > 0 || to < gp.words.length);
  const g = setLineVoice(S, gp, k, from, to);
  ed.subLine = g.id;
  if (ed.sel?.type !== 'subs') ed.sel = { type: 'subs' };
  $('#inspector').dataset.id = '';
  changed();
  const t = S.tracks[k];
  if (S.tracks.length > before && !t.profile) {
    // Nouvelle voix : on peut la nommer tout de suite.
    const nm = document.querySelector(`#insp-body .voice:nth-child(${k + 1}) input[type=text]`);
    nm?.focus();
    nm?.select();
    toast(`${part ? 'Passage attribué' : 'Ligne attribuée'} à une nouvelle voix : donne-lui un prénom (★ pour la mémoriser). Ctrl+Z pour annuler.`);
  } else {
    toast(`${part ? 'Passage attribué' : 'Ligne attribuée'} à « ${t.name} ». Ctrl+Z pour annuler.`);
  }
}

// Mots d'une ligne couverts par la sélection du champ texte (toute la ligne sans sélection).
function selectedWords(gp, inp) {
  if (!inp || inp.selectionStart == null || inp.selectionStart === inp.selectionEnd) return [0, gp.words.length];
  if (inp.value !== gp.words.map(w => w.text).join(' ')) return [0, gp.words.length];
  const a = inp.selectionStart, b = inp.selectionEnd;
  let pos = 0, from = -1, to = -1;
  gp.words.forEach((w, i) => {
    const s = pos, e = pos + w.text.length;
    if (e > a && s < b) { if (from < 0) from = i; to = i + 1; }
    pos = e + 1;
  });
  return from < 0 ? [0, gp.words.length] : [from, to];
}

// Menu « Attribuer à… » (clic droit sur un sous-titre) : voix du clip, voix mémorisées
// absentes du clip, nouvelle voix.
function voiceMenu(ev, title, cur, onPick, opts = {}) {
  ev.preventDefault?.();
  ev.stopPropagation?.();
  const S = ed.project.subs;
  document.querySelector('.vmenu')?.remove();
  const m = el('div', 'vmenu');
  m.append(el('div', 'vmhead', title));
  const item = (label, color, value, on) => {
    const b = el('button', 'vmitem' + (on ? ' on' : ''));
    const d = el('i');
    if (color) d.style.background = color;
    b.append(d, el('span', null, label));
    b.onclick = () => { close(); onPick(value); };
    m.append(b);
  };
  if (!opts.noTracks) S.tracks.forEach((t, j) => item(t.name, t.color, String(j), j === cur));
  const absent = voiceProfiles().filter(p => !S.tracks.some(t => t.profile === p.id));
  if (absent.length) {
    m.append(el('div', 'vmsep', 'Voix mémorisées'));
    absent.forEach(p => item(p.name, p.color, 'p:' + p.id));
  }
  m.append(el('div', 'vmsep'));
  item('+ Nouvelle voix', null, 'new');
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(4, Math.min(ev.clientX, innerWidth - r.width - 4)) + 'px';
  m.style.top = Math.max(4, Math.min(ev.clientY, innerHeight - r.height - 4)) + 'px';
  const away = e => { if (!m.contains(e.target)) close(); };
  const key = e => { if (e.key === 'Escape') close(); };
  function close() {
    m.remove();
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', key, true);
  }
  setTimeout(() => {
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key, true);
  });
}

// « Cette voix est la même que… » : la voix `from` rejoint `to` et disparaît de la liste.
function mergeVoice(from, to) {
  const S = ed.project.subs;
  for (const g of S.groups) {
    let k = g.spk || 0;
    if (k === from) k = to;
    if (k > from) k -= 1;
    g.spk = k;
    for (const w of g.words) if ('spk' in w) w.spk = k;
  }
  S.tracks.splice(from, 1);
  regroup(S.maxWords || 4);
}

// Ligne ajoutée à la main à la tête de lecture (passage que Whisper n'a pas entendu).
function addSubLine(spk) {
  const S = ed.project.subs;
  const loc = locate(ed.T);
  if (loc.p.src) return null;
  const t = loc.local;
  const gp = { id: uid(), spk, start: t, end: t + 1.5, manual: true, words: [{ text: '…', start: t, end: t + 1.5, p: 1, spk }] };
  S.groups.push(gp);
  S.groups.sort((a, b) => a.start - b.start);
  return gp;
}

// Texte d'une ligne ajoutée à la main : ~0,38 s par mot, sans empiéter sur la ligne suivante de la même voix.
function retimeManual(gp, text) {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const S = ed.project.subs;
  const next = S.groups.filter(g => g !== gp && (g.spk || 0) === (gp.spk || 0) && g.start > gp.start + 0.05).map(g => g.start);
  const limit = next.length ? Math.min(...next) - 0.02 : Infinity;
  const t0 = gp.start, t1 = Math.max(t0 + 0.4, Math.min(t0 + Math.max(1, parts.length * 0.38), limit));
  gp.end = t1;
  const tot = parts.reduce((a, p) => a + p.length + 1, 0);
  let acc = 0;
  return parts.map(p => {
    const st = t0 + ((t1 - t0) * acc) / tot;
    acc += p.length + 1;
    return { text: p, start: st, end: t0 + ((t1 - t0) * acc) / tot, p: 1, spk: gp.spk };
  });
}

function regroup(maxWords) {
  const S = ed.project.subs;
  const words = S.groups.flatMap(g => g.words.map(w => ({ ...w, spk: g.spk || 0 }))).sort((a, b) => a.start - b.start);
  S.groups = T.groupWords(words, { maxWords }).map(gp => ({ ...gp, id: uid() }));
  S.maxWords = maxWords;
}

function selectSubs() {
  if (!ed) return;
  if (!ed.project.subs && !subJobs.has(ed.clip.path)) {
    ed.sel = { type: 'subs' };
    renderTimeline();
    renderInspector();
    return;
  }
  select({ type: 'subs' });
}

// Met à jour le panneau sans le reconstruire pendant une saisie.
function paintSubs(progressOnly) {
  if (!ed) return;
  const job = subJobs.get(ed.clip.path);
  const bar = $('#subs-progress');
  if (progressOnly && bar && job) {
    bar.querySelector('i').style.width = `${Math.round(job.p * 100)}%`;
    $('#subs-progress-text').textContent = job.text;
    const lab = $('#tl-subs .sublabel');
    if (lab) lab.textContent = job.text;
    return;
  }
  renderTimeline();
  if (ed.sel?.type === 'subs') { $('#inspector').dataset.id = ''; renderInspector(); }
}

function subsInspector(body) {
  const S = ed.project.subs;
  syncTracksFromProfiles(S);
  const job = subJobs.get(ed.clip.path);
  $('#insp-title').textContent = 'Sous-titres';
  if (job) {
    const box = el('div', 'subjob');
    const bar = el('div', 'bar');
    bar.id = 'subs-progress';
    const i = el('i');
    i.style.width = `${Math.round(job.p * 100)}%`;
    bar.append(i);
    const t = el('p', 'note', job.text);
    t.id = 'subs-progress-text';
    box.append(t, bar, el('p', 'note', 'Tu peux continuer à monter, changer de clip ou enregistrer : la transcription tourne en arrière-plan.'));
    body.append(box);
    if (!S) return;
  }
  if (!S) {
    const tracks = subtitleTracks(ed.clip);
    body.append(el('p', 'note', `Transcription locale, sans rien envoyer en ligne. Pistes : ${tracks.map(t => `${t.key}${t.key === 'Son' ? '' : ` (${t.name})`}`).join(', ')}.`));
    const m = subModels?.models?.find(x => x.id === cfg.subtitle_model);
    if (m && !m.installed) body.append(el('p', 'note', `Premier usage : le modèle « ${m.label} » (${m.note.split(' · ')[0]}) sera téléchargé une fois.`));
    const go = el('button', 'btn primary', 'Générer les sous-titres');
    go.onclick = generateSubs;
    const own = el('button', 'btn', 'Les écrire moi-même');
    own.title = 'Ajoute un premier sous-titre à la tête de lecture (raccourci T, ou clic droit sur la vidéo ou la timeline)';
    own.onclick = () => insertSub(null);
    body.append(go, own);
    return;
  }
  let pushed = false;
  const edit = (fn, final) => {
    if (!pushed) { snapshot(); pushed = true; }
    fn();
    if (final) pushed = false;
    renderTimeline();
    scheduleSave();
  };

  const on = el('input');
  on.type = 'checkbox'; on.checked = S.enabled;
  on.onchange = () => edit(() => { S.enabled = on.checked; }, true);
  const f0 = el('label', 'field inline');
  f0.append(el('span', null, 'Incruster dans la vidéo'), on);
  body.append(f0);

  // Voix : une couleur par piste.
  if (S.tracks?.length) {
    const v = el('div', 'voices');
    S.tracks.forEach((t, i) => {
      const r = el('div', 'voice');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !t.off; cb.title = 'Afficher cette voix';
      cb.onchange = () => edit(() => { t.off = !cb.checked; }, true);
      const nm = el('input'); nm.type = 'text'; nm.value = t.name; nm.title = `Piste ${t.key}`;
      nm.onchange = () => { edit(() => { t.name = nm.value.trim() || t.key; }, true); syncProfile(t); };
      const c = colorField(t.color, 'Couleur du mot prononcé', (v, final) => {
        edit(() => { t.color = v; }, final);
        if (final) syncProfile(t);
      });
      const star = el('button', 'ico star' + (t.profile ? ' on' : ''), t.profile ? '★' : '☆');
      star.title = t.profile ? 'Voix mémorisée : clique pour la compléter avec ce clip' : 'Mémoriser cette voix (prénom, couleur, empreinte vocale)';
      star.disabled = !(t.me || /micro|^mic/i.test(t.key)) && subModels && subModels.profiles === false;
      star.onclick = async () => {
        star.disabled = true;
        const ok = await rememberVoice(S, i, nm);
        star.disabled = false;
        if (ok) { edit(() => {}, true); star.textContent = '★'; star.classList.add('on'); star.title = 'Voix mémorisée : clique pour la compléter avec ce clip'; }
      };
      const mg = el('select', 'merge');
      mg.title = 'Cette voix est en fait celle de…';
      mg.append(new Option('≡', ''));
      if (S.tracks.length > 1) {
        const g1 = el('optgroup'); g1.label = 'Même voix que (fusionner)';
        S.tracks.forEach((o, j) => { if (j !== i) g1.append(new Option(`= ${o.name}`, j)); });
        mg.append(g1);
      }
      const profs = voiceProfiles().filter(p => p.id !== t.profile);
      if (profs.length) {
        const g2 = el('optgroup'); g2.label = 'C\'est (voix mémorisée)';
        profs.forEach(p => g2.append(new Option(`→ ${p.name}`, `p:${p.id}`)));
        mg.append(g2);
      }
      const micro = t.me || /micro|^mic/i.test(t.key || '');
      const lines = S.groups.filter(g => (g.spk || 0) === i).length;
      const g3 = el('optgroup'); g3.label = 'Cette voix';
      if (t.profile && !micro) g3.append(new Option(`✕ Ce n'est pas ${t.name} (retirer le profil)`, 'unlink'));
      if (!lines && S.tracks.length > 1) g3.append(new Option('🗑 Supprimer cette voix (aucune ligne)', 'drop'));
      if (g3.children.length) mg.append(g3);
      mg.disabled = mg.options.length < 2;
      mg.onchange = async () => {
        if (mg.value === '') return;
        if (mg.value === 'unlink') {
          const was = t.name;
          edit(() => { Object.assign(t, { profile: undefined, name: unknownName(S), color: freeColor(S), key: `${t.key}~${freshId()}` }); }, true);
          toast(`Ce n'est plus « ${was} ». Ctrl+Z pour annuler.`);
          $('#inspector').dataset.id = '';
          renderInspector();
          return;
        }
        if (mg.value === 'drop') {
          edit(() => {
            S.tracks.splice(i, 1);
            for (const g of S.groups) {
              if ((g.spk || 0) > i) { g.spk -= 1; for (const w of g.words) if ('spk' in w) w.spk = g.spk; }
            }
          }, true);
          $('#inspector').dataset.id = '';
          renderInspector();
          return;
        }
        if (mg.value.startsWith('p:')) {
          await assignProfile(S, i, mg.value.slice(2), edit);
          $('#inspector').dataset.id = '';
          renderInspector();
          return;
        }
        const to = Number(mg.value);
        edit(() => mergeVoice(i, to), true);
        toast(`« ${t.name} » fusionnée avec « ${S.tracks[to > i ? to - 1 : to].name} ».`);
        $('#inspector').dataset.id = '';
        renderInspector();
      };
      r.append(cb, nm, c, star, mg);
      v.append(r);
    });
    body.append(v);
    const addV = el('button', 'btn small', '+ Ajouter une voix');
    addV.title = 'Une voix que la détection n\'a pas trouvée : attribue-lui ensuite ses lignes (clic droit sur un sous-titre)';
    addV.onclick = ev => voiceMenu(ev, 'Ajouter au clip…', -1, val => {
      edit(() => voiceForLine(S, val), true);
      $('#inspector').dataset.id = '';
      renderInspector();
      if (val === 'new') { const nm = document.querySelector(`#insp-body .voice:nth-child(${S.tracks.length}) input[type=text]`); nm?.focus(); nm?.select(); }
    }, { noTracks: true });
    body.append(addV);
  }

  const fw = el('label', 'field');
  const lw = el('span', null, `Mots par groupe : ${S.maxWords || 4}`);
  const rw = el('input'); rw.type = 'range'; rw.min = 2; rw.max = 5; rw.step = 1; rw.value = S.maxWords || 4;
  rw.oninput = () => { lw.textContent = `Mots par groupe : ${rw.value}`; };
  rw.onchange = () => { edit(() => regroup(Number(rw.value)), true); fillLines(); };
  fw.append(lw, rw);
  body.append(fw);

  // Position : boutons (et raccourcis Ctrl+E, Ctrl+Maj+E, Ctrl+flèches).
  const pos = el('div', 'subpos');
  pos.append(el('span', null, 'Position'));
  for (const [id, label] of [['top', 'Haut'], ['middle', 'Milieu'], ['bottom', 'Bas'], ['centerH', 'Centrer']]) {
    const b = el('button', 'btn small', label);
    b.type = 'button';
    b.title = { top: 'En haut de l\'image', middle: 'Au centre de l\'image (Ctrl+Maj+E)', bottom: 'En bas de l\'image', centerH: 'Centrer horizontalement (Ctrl+E)' }[id];
    b.onclick = () => placeSelection(id);
    pos.append(b);
  }
  body.append(pos);

  // Lignes : correction du texte avant l'incrustation.
  const lines = el('details', 'stsec');
  lines.open = true;
  lines.append(el('summary', null, `Texte (${S.groups.length} lignes)`));
  const list = el('div', 'sublines');
  lines.append(list);
  body.append(lines);
  const fillLines = () => {
    list.textContent = '';
    lines.querySelector('summary').textContent = `Texte (${S.groups.length} lignes)`;
    for (const gp of S.groups) {
      const r = el('div', 'subline');
      r.dataset.id = gp.id;
      const tb = el('button', 'tc', fmt(gp.start));
      tb.title = 'Aller à cette ligne';
      tb.style.setProperty('--c', S.tracks?.[gp.spk || 0]?.color || '#888');
      tb.onclick = () => { const t = srcToMontage(gp.start); if (t != null) seek(t + 0.01); else toast('Cette ligne tombe dans une partie retirée.'); };
      const multi = (S.tracks?.length || 0) > 0;
      const sp = el('select', 'spk');
      if (multi) {
        sp.title = 'Voix de cette ligne';
        S.tracks.forEach((t, j) => sp.append(new Option(t.name, j)));
        const absent = voiceProfiles().filter(p => !S.tracks.some(t => t.profile === p.id));
        if (absent.length) {
          const g = el('optgroup'); g.label = 'Voix mémorisée';
          absent.forEach(p => g.append(new Option(`→ ${p.name}`, `p:${p.id}`)));
          sp.append(g);
        }
        sp.append(new Option('+ Nouvelle voix', 'new'));
        sp.value = gp.spk || 0;
        sp.onchange = () => {
          const added = !/^\d+$/.test(sp.value);
          edit(() => {
            gp.spk = voiceForLine(S, sp.value);
            for (const w of gp.words) if ('spk' in w) w.spk = gp.spk;
            if (gp.manual) gp.words = retimeManual(gp, gp.words.map(w => w.text).join(' ')) || gp.words;
          }, true);
          tb.style.setProperty('--c', S.tracks[gp.spk]?.color || '#888');
          if (added) { lastSpk = gp.spk; $('#inspector').dataset.id = ''; renderInspector(); }
        };
      }
      const inp = el('input');
      inp.type = 'text';
      inp.value = gp.words.map(w => w.text).join(' ');
      inp.dataset.id = gp.id;
      const doubt = gp.words.filter(w => w.p != null && w.p < 0.45).map(w => w.text);
      if (doubt.length) { inp.classList.add('doubt'); inp.title = `Mots incertains : ${doubt.join(', ')}`; }
      inp.onchange = () => {
        const words = gp.manual ? retimeManual(gp, inp.value) : retime(gp, inp.value);
        edit(() => {
          if (!words) S.groups = S.groups.filter(g => g !== gp);
          else gp.words = words;
        }, true);
        if (!words) fillLines();
        else { inp.classList.remove('doubt'); inp.title = ''; }
      };
      inp.onfocus = () => { ed.subLine = gp.id; paintTiming?.(); const t = srcToMontage(gp.start); if (t != null) seek(t + 0.01); };
      const x = el('button', 'ico', '✕');
      x.title = 'Supprimer la ligne';
      x.onclick = () => { edit(() => { S.groups = S.groups.filter(g => g !== gp); }, true); fillLines(); };
      r.oncontextmenu = ev => {
        const [from, to] = ev.target === inp ? selectedWords(gp, inp) : [0, gp.words.length];
        const part = from > 0 || to < gp.words.length;
        voiceMenu(ev, part ? `« ${gp.words.slice(from, to).map(w => w.text).join(' ')} » est dit par…` : 'Cette ligne est dite par…', part ? -1 : gp.spk || 0,
          v => pickLineVoice(gp, v, from, to));
      };
      if (!r.title) r.title = 'Clic droit : attribuer la ligne (ou les mots sélectionnés) à une voix';
      if (multi) { r.classList.add('multi'); r.append(tb, sp, inp, x); }
      else r.append(tb, inp, x);
      list.append(r);
    }
  };
  fillLines();
  let lastSpk = 0;
  const add = el('button', 'btn small', '+ Ajouter une ligne ici');
  add.title = 'Ajoute une ligne à la tête de lecture, pour un passage non transcrit';
  add.onclick = () => {
    let gp = null;
    edit(() => { gp = addSubLine(Math.min(lastSpk, (S.tracks?.length || 1) - 1)); }, true);
    if (!gp) { toast('Placez la tête de lecture sur le clip principal.'); return; }
    fillLines();
    const inp = list.querySelector(`input[data-id="${gp.id}"]`);
    if (inp) { inp.scrollIntoView({ block: 'nearest' }); inp.focus(); inp.select(); }
  };
  list.addEventListener('change', e => { if (e.target.classList?.contains('spk') && /^\d+$/.test(e.target.value)) lastSpk = Number(e.target.value); });
  lines.append(add);

  // Durée de la ligne en cours : début et fin, au dixième de seconde.
  const timing = el('div', 'subtiming');
  const tLab = el('span', 'note');
  const field = (label, key) => {
    const box = el('label', 'tfield');
    const minus = el('button', 'ico', '−'); minus.type = 'button'; minus.title = `${label} −0,1 s`;
    const inp = el('input'); inp.type = 'number'; inp.step = '0.1'; inp.min = '0';
    const plus = el('button', 'ico', '+'); plus.type = 'button'; plus.title = `${label} +0,1 s`;
    const set = v => {
      const gp = S.groups.find(g => g.id === ed.subLine);
      if (!gp || !Number.isFinite(v)) return;
      edit(() => { if (key === 'start') retimeLine(gp, v, gp.end); else retimeLine(gp, gp.start, v); S.groups.sort((a, b) => a.start - b.start); }, true);
      paintTiming();
      const row = list.querySelector(`.subline[data-id="${gp.id}"] .tc`);
      if (row) row.textContent = fmt(gp.start);
    };
    minus.onclick = () => { const gp = S.groups.find(g => g.id === ed.subLine); if (gp) set(Math.round((gp[key] - 0.1) * 100) / 100); };
    plus.onclick = () => { const gp = S.groups.find(g => g.id === ed.subLine); if (gp) set(Math.round((gp[key] + 0.1) * 100) / 100); };
    inp.onchange = () => set(Number(inp.value));
    box.append(el('span', null, label), minus, inp, plus);
    box.input = inp;
    return box;
  };
  const fStart = field('Début', 'start'), fEnd = field('Fin', 'end');
  timing.append(tLab, fStart, fEnd);
  lines.append(timing);
  paintTiming = () => {
    if (!timing.isConnected) { paintTiming = null; return; }
    const gp = S.groups.find(g => g.id === ed.subLine);
    timing.classList.toggle('off', !gp);
    if (!gp) { tLab.textContent = 'Clique une ligne pour régler sa durée (ou tire ses bords sur la bande « Sous-titres »).'; return; }
    tLab.textContent = `« ${gp.words.map(w => w.text).join(' ').slice(0, 40)} » · ${(gp.end - gp.start).toFixed(1).replace('.', ',')} s`;
    if (document.activeElement !== fStart.input) fStart.input.value = gp.start.toFixed(2);
    if (document.activeElement !== fEnd.input) fEnd.input.value = gp.end.toFixed(2);
  };
  ed.subLine = subLineAt()?.id || null;
  paintTiming();

  const stbox = el('div', 'stwrap');
  body.append(stbox);
  const build = () => {
    stbox.textContent = '';
    styleEditor(stbox, () => ({ ...T.SUB_STYLE, ...(S.style || {}) }), (patch, final) => {
      if (patch) edit(() => { S.style = { ...T.SUB_STYLE, ...(S.style || {}), ...patch }; }, final);
      else pushed = false;
    }, {
      subtitles: true, rebuild: build,
      layout: () => ({ x: S.x ?? 0.5, y: S.y ?? 0.8, maxWords: S.maxWords || 4 }),
      applyLayout: l => {
        edit(() => {
          if (Number.isFinite(l.x)) S.x = l.x;
          if (Number.isFinite(l.y)) S.y = l.y;
          if (l.maxWords && l.maxWords !== (S.maxWords || 4)) regroup(l.maxWords);
        }, true);
        rw.value = S.maxWords || 4; lw.textContent = `Mots par groupe : ${rw.value}`;
        fillLines();
      },
    });
  };
  build();

  const acts = el('div', 'subacts');
  const def = el('button', 'btn small', 'Par défaut');
  def.title = 'Utiliser ce style, cette position et ce nombre de mots pour les sous-titres des prochains clips';
  def.onclick = async () => {
    await setConfig({
      subtitle_style: { ...T.SUB_STYLE, ...(S.style || {}) },
      subtitle_layout: { x: S.x ?? 0.5, y: S.y ?? 0.8, maxWords: S.maxWords || 4 },
    });
    toast('Style, position et mots par groupe enregistrés par défaut pour les prochains clips.');
  };
  const re = el('button', 'btn small', 'Régénérer');
  re.title = 'Refaire la transcription (les corrections seront perdues)';
  re.onclick = generateSubs;
  const rm = el('button', 'btn small danger', 'Supprimer');
  rm.onclick = () => { mutate(() => { delete ed.project.subs; ed.sel = { type: 'subs' }; }); };
  acts.append(def, re, rm);
  body.append(acts);
}

// Sous-titres de la timeline : une ligne par voix, pour lire et ajuster séparément
// des voix qui parlent en même temps.
function renderSubsRow(L, pct) {
  const box = $('#tl-subs');
  if (!box) return;
  const S = ed.project.subs;
  const job = subJobs.get(ed.clip.path);
  syncTracksFromProfiles(S);
  box.textContent = '';
  if (!S && !job) return;
  const W = $('#tl-pieces').clientWidth || 1;
  const voices = S?.tracks?.length ? S.tracks : [{ name: 'Sous-titres', color: '#7c4dff' }];
  const lanes = voices.map((t, k) => {
    const row = el('div', 'tl-row sub-row' + (S && (!S.enabled || t.off) ? ' off' : ''));
    row.style.setProperty('--c', t.color || '#7c4dff');
    const gut = el('div', 'gut');
    const nm = el('span', 'tname', t.name);
    nm.title = S ? `Sous-titres de ${t.name}${t.off ? ' (masqués)' : ''}` : 'Sous-titres';
    gut.append(el('i', 'vdot'), nm);
    if (S) {
      const add = el('button', 'ico add', '+');
      add.title = `Ajouter un sous-titre de ${t.name} à la tête de lecture`;
      add.onclick = () => insertSub(k);
      gut.append(add);
    }
    const lane = el('div', 'lane subs');
    lane.dataset.spk = k;
    if (k === 0 && job) lane.append(el('span', 'sublabel', job.text));
    if (S) {
      lane.title = `Double-clic : ajouter un sous-titre de ${t.name} ici · clic droit : plus d'actions`;
      lane.ondblclick = ev => { if (ev.target === lane) insertSub(k, timeOf(trameX(ev, L), L)); };
      lane.oncontextmenu = ev => {
        if (ev.target !== lane) return;
        const tt = timeOf(trameX(ev, L), L);
        pause();
        seek(tt);
        ctxMenu(ev, [{ head: `${t.name} · ${fmt(tt)}` }, ...subInsertItems(tt, k), { label: 'Ajouter un texte ici', run: () => addText() }]);
      };
    }
    row.append(gut, lane);
    box.append(row);
    return lane;
  });
  if (!S) return;
  for (const gp of S.groups) {
    const s = srcToMontage(gp.start);
    if (s == null) continue;
    const e = srcToMontage(Math.max(gp.start, gp.end - 0.001)) ?? s + 0.3;
    const lane = lanes[gp.spk || 0] || lanes[0];
    const b = el('div', 'subbar' + (ed.sel?.type === 'subs' ? ' sel' : ''));
    b.dataset.id = gp.id;
    const x0 = dispOf(s, false, L), x1 = dispOf(Math.max(e, s + 0.05), true, L);
    b.style.left = pct(x0);
    b.style.width = pct(Math.max(0.05, x1 - x0));
    // Sous-titre très court : les poignées passent à l'extérieur, toute la barre sert à le déplacer.
    if (((x1 - x0) / L.D) * W < 26) b.classList.add('narrow');
    const text = gp.words.map(w => w.text).join(' ');
    if (((x1 - x0) / L.D) * W > 40) b.append(el('span', 'subtxt', text));
    b.title = text + ' · glisser pour déplacer, tirer un bord pour la durée, double-clic pour modifier, clic droit pour plus d\'actions';
    b.oncontextmenu = ev => {
      ed.subLine = gp.id;
      if (ed.sel?.type !== 'subs') select({ type: 'subs' }); else renderTimeline();
      pause();
      const p = ptOf(ev);
      ctxMenu(ev, [
        { head: `« ${text.slice(0, 40)} »` },
        { label: 'Modifier le texte', run: () => editSubText(gp.id) },
        { label: 'Changer de voix…', run: () => voiceMenu(p, 'Cette ligne est dite par…', gp.spk || 0, v => pickLineVoice(gp, v)) },
        { label: 'Aller au début', run: () => { const t0 = srcToMontage(gp.start); if (t0 != null) seek(t0 + 0.01); } },
        { label: 'Ajouter un sous-titre juste après', run: () => { const t1 = srcToMontage(Math.max(gp.start, gp.end - 0.001)); insertSub(gp.spk || 0, (t1 ?? s) + 0.05); } },
        { sep: true },
        { label: 'Supprimer ce sous-titre', danger: true, run: () => { mutate(() => { S.groups = S.groups.filter(g => g.id !== gp.id); }); refreshSubsPanel(); } },
      ]);
    };
    b.ondblclick = ev => { ev.stopPropagation(); editSubText(gp.id); };
    if (gp.id === ed.subLine && ed.sel?.type === 'subs') b.classList.add('cur');
    const gl = el('div', 'grip l'), gr = el('div', 'grip');
    b.append(gl, gr);
    b.onpointerdown = ev => {
      if (ev.button === 2) return;
      ev.stopPropagation();
      const mode = ev.target === gl ? 'l' : ev.target === gr ? 'r' : 'm';
      const cx = ev.clientX, w = lane.clientWidth, D = L.D;
      const a0 = gp.start, e0 = gp.end;
      let pushed = false;
      ed.subLine = gp.id;
      if (ed.sel?.type !== 'subs') select({ type: 'subs' }); else { paintTiming?.(); renderTimeline(); }
      seek(s + 0.01);
      drag(ev, e2 => {
        if (!pushed && Math.abs(e2.clientX - cx) < 3) return;
        if (!pushed) { snapshot(); pushed = true; }
        const dt = Math.round(((e2.clientX - cx) / w) * D * 20) / 20;
        if (mode === 'l') retimeLine(gp, Math.min(a0 + dt, e0 - 0.2), e0);
        else if (mode === 'r') retimeLine(gp, a0, Math.max(e0 + dt, a0 + 0.2));
        else retimeLine(gp, Math.max(0, a0 + dt), Math.max(0, a0 + dt) + (e0 - a0));
        renderTimeline();
        paintTiming?.();
      }, () => {
        if (!pushed) return;
        S.groups.sort((a, b) => a.start - b.start);
        changed();
        const row = document.querySelector(`#insp-body .subline[data-id="${gp.id}"] .tc`);
        if (row) row.textContent = fmt(gp.start);
      });
    };
    lane.append(b);
  }
}

// ── Ajout de sous-titres à la main

// Sous-titres vides (sans transcription), pour écrire soi-même : une voix par piste.
function ensureSubs() {
  if (ed.project.subs) return ed.project.subs;
  const lay = subLayout();
  const me = myProfile();
  const tracks = subtitleTracks(ed.clip).map(t => {
    const { friends, ...rest } = t;
    return t.me && me ? { ...rest, profile: me.id, name: me.name, color: me.color } : rest;
  });
  ed.project.subs = {
    enabled: true, x: lay.x, y: lay.y, maxWords: lay.maxWords, manual: true,
    style: cfg.subtitle_style && typeof cfg.subtitle_style === 'object' ? cfg.subtitle_style : { ...BUILTIN_PRESETS[2].style },
    tracks, groups: [],
  };
  return ed.project.subs;
}

let lastSubSpk = 0;

// Entrées « Ajouter un sous-titre ici » d'un menu : une par voix (celle de la ligne cliquée en premier).
function subInsertItems(t, first) {
  const S = ed.project.subs;
  const voices = S?.tracks?.length ? S.tracks : subtitleTracks(ed.clip).map(v => (v.me && myProfile() ? { ...v, name: myProfile().name, color: myProfile().color } : v));
  const key = prettyKey(editorKeys().addSub);
  if (voices.length < 2) return [{ label: 'Ajouter un sous-titre ici', key, run: () => insertSub(0, t) }];
  const order = voices.map((v, k) => k);
  const top = first ?? Math.min(lastSubSpk, voices.length - 1);
  order.sort((a, b) => (a === top ? -1 : b === top ? 1 : a - b));
  return [
    { sep: 'Ajouter un sous-titre ici' },
    ...order.map(k => ({ label: voices[k].name, color: voices[k].color, key: k === top ? key : '', run: () => insertSub(k, t) })),
    { sep: true },
  ];
}

// Ajoute un sous-titre de la voix `spk` (null : la dernière utilisée) à l'instant `at`
// du montage, puis ouvre tout de suite sa saisie.
function insertSub(spk, at = ed?.T) {
  if (!ed) return;
  const loc = locate(at);
  if (loc.p.src) { toast('Les sous-titres se placent sur le clip principal, pas sur une vidéo insérée.'); return; }
  pause();
  const created = !ed.project.subs;
  let gp = null;
  mutate(() => {
    const S = ensureSubs();
    const n = S.tracks?.length || 1;
    spk = clamp(spk ?? lastSubSpk, 0, n - 1);
    const t = loc.local;
    let end = Math.min(t + 1.5, ed.duration);
    // Sans empiéter sur la ligne suivante de la même voix.
    const next = S.groups.filter(g => (g.spk || 0) === spk && g.start > t + 0.05).map(g => g.start);
    if (next.length) end = Math.max(t + 0.3, Math.min(end, Math.min(...next) - 0.02));
    end = Math.max(end, t + 0.2);
    gp = { id: uid(), spk, start: t, end, manual: true, words: [{ text: '…', start: t, end, p: 1, spk }] };
    S.groups.push(gp);
    S.groups.sort((a, b) => a.start - b.start);
    ed.subLine = gp.id;
  });
  lastSubSpk = spk;
  seek(at);
  refreshSubsPanel();
  editSubText(gp.id, { fresh: true, created });
}

// Le panneau des sous-titres, s'il est ouvert, reprend la liste des lignes.
function refreshSubsPanel() {
  if (ed?.sel?.type !== 'subs') return;
  $('#inspector').dataset.id = '';
  renderInspector();
}

// Saisie du texte d'un sous-titre directement sur la timeline (Entrée valide, Échap annule).
// Une fois validée, le clavier revient à l'éditeur (Espace = lecture).
function editSubText(id, opts = {}) {
  document.querySelector('.inline-edit')?.remove();
  const S = ed?.project.subs;
  const gp = S?.groups.find(g => g.id === id);
  if (!gp) return;
  const bar = document.querySelector(`#tl-subs .subbar[data-id="${id}"]`);
  const box = el('div', 'inline-edit');
  const voice = S.tracks?.[gp.spk || 0];
  if (voice) box.style.setProperty('--c', voice.color);
  const lab = el('span', null, voice?.name || 'Sous-titre');
  const input = el('input');
  input.type = 'text';
  input.value = opts.fresh ? '' : gp.words.map(w => w.text).join(' ');
  input.placeholder = 'Texte du sous-titre · Entrée pour valider';
  input.spellcheck = true;
  box.append(lab, input);
  document.body.append(box);
  const r = bar?.getBoundingClientRect() || $('#stage').getBoundingClientRect();
  const w = 340;
  box.style.left = `${clamp(r.left + (bar ? 0 : r.width / 2 - w / 2), 6, innerWidth - w - 6)}px`;
  box.style.top = `${clamp(bar ? r.top - 40 : r.bottom - 60, 6, innerHeight - 46)}px`;
  box.style.width = `${w}px`;
  let done = false;
  const finish = save => {
    if (done) return;
    done = true;
    box.remove();
    const S2 = ed?.project.subs;
    const g = S2?.groups.find(x => x.id === id);
    if (!g) return;
    const v = input.value.trim();
    if (!save || !v) {
      // Nouveau sous-titre laissé vide : il disparaît (et les sous-titres créés pour lui).
      if (opts.fresh) {
        S2.groups = S2.groups.filter(x => x.id !== id);
        if (opts.created && !S2.groups.length) { delete ed.project.subs; if (ed.sel?.type === 'subs') ed.sel = { type: 'subs' }; }
        changed();
        refreshSubsPanel();
      }
      return;
    }
    const words = g.manual ? retimeManual(g, v) : retime(g, v);
    if (!words) return;
    if (!opts.fresh) snapshot();
    g.words = words;
    if (!g.manual) g.end = Math.max(g.end, words[words.length - 1].end);
    changed();
    refreshSubsPanel();
  };
  input.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  input.onblur = () => finish(true);
  input.focus();
  input.select();
}

// Glisser les sous-titres sur l'image pour les placer.
function bindSubsHit() {
  const hit = $('#subs-hit');
  hit.oncontextmenu = e => {
    const gp = subLineAt();
    if (!gp) return;
    pause();
    select({ type: 'subs' });
    ed.subLine = gp.id;
    const p = ptOf(e);
    const text = gp.words.map(w => w.text).join(' ');
    ctxMenu(e, [
      { head: `« ${text.slice(0, 40)} »` },
      { label: 'Modifier le texte', run: () => editSubText(gp.id) },
      { label: 'Changer de voix…', run: () => voiceMenu(p, `« ${text} » est dit par…`, gp.spk || 0, v => pickLineVoice(gp, v)) },
      { label: 'Supprimer ce sous-titre', danger: true, run: () => { mutate(() => { ed.project.subs.groups = ed.project.subs.groups.filter(g => g.id !== gp.id); }); refreshSubsPanel(); } },
      { sep: true },
      ...subInsertItems(ed.T),
      { label: 'Ajouter un texte ici', run: () => addText() },
    ]);
  };
  hit.onpointerdown = e => {
    if (e.button === 2) return;
    if (!ed?.project.subs) return;
    e.stopPropagation();
    select({ type: 'subs' });
    const S = ed.project.subs;
    const r = $('#overlays').getBoundingClientRect();
    const x0 = e.clientX, y0 = e.clientY, ox = S.x ?? 0.5, oy = S.y ?? 0.8;
    let pushed = false;
    drag(e, ev => {
      if (!pushed) {
        if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 3) return;
        snapshot();
        pushed = true;
      }
      S.x = clamp(ox + (ev.clientX - x0) / r.width, 0.05, 0.95);
      S.y = clamp(oy + (ev.clientY - y0) / r.height, 0.05, 0.97);
    }, () => { if (pushed) scheduleSave(); });
  };
}

// ───────────────────────────── Export des textes ─────────────────────────────

// Textes et sous-titres → suite d'images (une par changement d'état, 30 i/s au plus).
async function buildTextSequence(W, H, tot) {
  const texts = ed.project.overlays.filter(o => o.type === 'text' && o.end - o.start >= 0.05).map(o => ({ ...textForRender(o), start: clamp(o.start, 0, tot), end: clamp(o.end, 0, tot) }));
  const sub = subsMontage();
  if (!texts.length && !sub) return null;
  const key = t => JSON.stringify([texts.map(o => T.textState(o, t)), sub ? T.subState(sub, t) : null]);
  const steps = [];
  let last = null;
  const n = Math.ceil(tot * 30);
  for (let i = 0; i <= n; i++) {
    const t = Math.min(tot, i / 30);
    const k = key(t);
    if (k !== last) { steps.push({ t, k }); last = k; }
  }
  await T.loadFonts('fonts/');
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const done = new Map();
  const frames = [];
  for (let i = 0; i < steps.length; i++) {
    const { t, k } = steps[i];
    let png = done.get(k);
    if (!png) {
      g.clearRect(0, 0, W, H);
      for (const o of texts) T.drawText(g, W, H, o, t);
      if (sub) T.drawSubtitles(g, W, H, sub, t);
      png = await invoke('write_overlay', { dataUrl: c.toDataURL('image/png') });
      done.set(k, png);
    }
    const next = i + 1 < steps.length ? steps[i + 1].t : tot;
    frames.push({ png, dur: Math.max(0.001, next - t) });
    $('#export-bar').style.width = `${Math.round(((i + 1) / steps.length) * 100)}%`;
  }
  return invoke('write_sequence', { frames });
}

// .srt et .ass à côté de la vidéo exportée (option des réglages).
async function writeSubtitleFiles(out, W, H) {
  const sub = subsMontage();
  if (!cfg.subtitle_files || !sub || !sub.groups.length) return [];
  const files = [];
  files.push(await invoke('write_sidecar', { output: out, ext: 'srt', content: T.toSrt(sub.groups) }));
  files.push(await invoke('write_sidecar', { output: out, ext: 'ass', content: T.toAss(sub.groups, sub.style, W, H) }));
  return files;
}

// ───────────────────────────── Réglages ─────────────────────────────

async function fillSubtitleSettings() {
  $('#s-sub-auto').checked = !!cfg.subtitles_auto;
  $('#s-sub-files').checked = !!cfg.subtitle_files;
  $('#s-sub-lang').value = cfg.subtitle_lang || 'fr';
  const m = await refreshSubModels();
  const sel = $('#s-sub-model');
  sel.textContent = '';
  for (const x of m.models) sel.append(new Option(`${x.label} · ${x.installed ? 'installé' : x.note.split(' · ')[0] + ' à télécharger'}`, x.id));
  sel.value = cfg.subtitle_model;
  $('#s-sub-state').textContent = m.available ? '' : 'module absent de cette installation';
  fillVoiceProfiles();
  fillDefaultSubStyle();
}

// Réglages → Sous-titres → Voix mémorisées.
function fillVoiceProfiles() {
  const box = $('#s-voices');
  box.textContent = '';
  const list = voiceProfiles();
  $('#s-me-add').hidden = !!myProfile();
  if (!list.length) {
    box.append(el('p', 'note', 'Aucune voix mémorisée. Dans l\'éditeur, donne un prénom à une voix puis clique sur ☆ : elle sera reconnue dans les prochains clips, avec son nom et sa couleur.'));
    return;
  }
  for (const p of list) {
    const r = el('div', 'vprofile');
    const nm = el('input'); nm.type = 'text'; nm.value = p.name || ''; nm.maxLength = 32;
    nm.onchange = () => saveProfiles(voiceProfiles().map(x => (x.id === p.id ? { ...x, name: nm.value.trim() || x.name } : x)));
    const c = colorField(p.color || '#7c4dff', 'Couleur de cette voix', (v, final) => {
      if (final) saveProfiles(voiceProfiles().map(x => (x.id === p.id ? { ...x, color: v } : x)));
    });
    const info = el('small', null, p.me ? 'ta piste Micro' : `reconnue par sa voix · ${p.n || 1} clip${(p.n || 1) > 1 ? 's' : ''}`);
    const x = el('button', 'ico', '✕');
    x.title = 'Oublier cette voix';
    x.onclick = async () => { await saveProfiles(voiceProfiles().filter(q => q.id !== p.id)); fillVoiceProfiles(); };
    r.append(nm, c, info, x);
    box.append(r);
  }
}

// Réglages → Sous-titres → Style par défaut, avec aperçu.
function defaultSubStyle() {
  return { ...T.SUB_STYLE, ...(cfg.subtitle_style && typeof cfg.subtitle_style === 'object' ? cfg.subtitle_style : BUILTIN_PRESETS[2].style) };
}
function paintSubPreview(guides) {
  const c = $('#s-sub-preview');
  if (!c) return;
  const g = c.getContext('2d');
  const W = c.width, H = c.height;
  const grd = g.createLinearGradient(0, 0, W, H);
  grd.addColorStop(0, '#2b2f4a'); grd.addColorStop(1, '#4a2b3a');
  g.fillStyle = grd;
  g.fillRect(0, 0, W, H);
  const words = ['Exemple', 'de', 'sous-titre'].map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.4, p: 1 }));
  const me = myProfile();
  const lay = subLayout();
  const sub = { x: lay.x, y: lay.y, style: defaultSubStyle(), speakers: [{ name: me?.name || 'Toi', color: me?.color || null }], groups: [{ spk: 0, start: 0, end: 1.2, words }] };
  T.drawSubtitles(g, W, H, sub, 0.5);
  if (guides) {
    g.save();
    g.strokeStyle = 'rgba(255,255,255,.35)';
    g.setLineDash([8, 8]);
    g.lineWidth = 2;
    g.beginPath();
    if (lay.x === 0.5) { g.moveTo(W / 2, 0); g.lineTo(W / 2, H); }
    if (lay.y === 0.5) { g.moveTo(0, H / 2); g.lineTo(W, H / 2); }
    g.stroke();
    g.restore();
  }
}
function fillDefaultSubStyle() {
  const wrap = $('#s-sub-style .stwrap');
  wrap.textContent = '';
  let timer = 0;
  const saveLayout = l => {
    cfg.subtitle_layout = { ...subLayout(), ...l };
    setConfig({ subtitle_layout: cfg.subtitle_layout });
    paintSubPreview();
  };
  // Position et mots par groupe.
  const lay = subLayout();
  // Position : glisser l'exemple sur l'aperçu, boutons pour centrer exactement,
  // flèches (1 %) pour affiner.
  const prow = el('div', 'subpos');
  const pval = el('small', 'posval');
  const showPos = () => { const l = subLayout(); pval.textContent = `${Math.round(l.x * 100)} % · ${Math.round(l.y * 100)} %`; };
  const posBtn = (label, title, fn) => { const bt = el('button', 'btn small', label); bt.type = 'button'; bt.title = title; bt.onclick = () => { saveLayout(fn(subLayout())); showPos(); }; return bt; };
  prow.append(el('span', null, 'Position'));
  for (const [id, label, y] of POSITIONS) prow.append(posBtn(label, `Centré, ${Math.round(y * 100)} % de la hauteur`, () => ({ x: 0.5, y })));
  prow.append(
    posBtn('↔ Centrer', 'Centrer horizontalement', () => ({ x: 0.5 })),
    posBtn('↕ Centrer', 'Centrer verticalement (milieu exact de l\'image)', () => ({ y: 0.5 })),
    posBtn('↑', 'Monter de 1 %', l => ({ y: clamp(l.y - 0.01, 0.03, 0.97) })),
    posBtn('↓', 'Descendre de 1 %', l => ({ y: clamp(l.y + 0.01, 0.03, 0.97) })),
    pval,
  );
  showPos();
  const cv = $('#s-sub-preview');
  cv.title = 'Glisse l\'exemple pour placer les sous-titres (aimanté au centre ; Maj pour le désactiver)';
  cv.onpointerdown = e => {
    const r = cv.getBoundingClientRect();
    const l0 = subLayout(), x0 = e.clientX, y0 = e.clientY;
    cv.setPointerCapture(e.pointerId);
    let last = null;
    cv.onpointermove = ev => {
      let x = clamp(l0.x + (ev.clientX - x0) / r.width, 0.05, 0.95);
      let y = clamp(l0.y + (ev.clientY - y0) / r.height, 0.03, 0.97);
      if (!ev.shiftKey) { if (Math.abs(x - 0.5) < 0.015) x = 0.5; if (Math.abs(y - 0.5) < 0.015) y = 0.5; }
      last = { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
      cfg.subtitle_layout = { ...subLayout(), ...last };
      paintSubPreview(true);
      showPos();
    };
    cv.onpointerup = () => {
      cv.onpointermove = cv.onpointerup = null;
      if (last) saveLayout(last);
      paintSubPreview();
    };
  };
  const wrow = el('label', 'field');
  const wl = el('span', null, `Mots par groupe : ${lay.maxWords}`);
  const wr = el('input'); wr.type = 'range'; wr.min = 2; wr.max = 5; wr.step = 1; wr.value = lay.maxWords;
  wr.oninput = () => { wl.textContent = `Mots par groupe : ${wr.value}`; };
  wr.onchange = () => saveLayout({ maxWords: Number(wr.value) });
  wrow.append(wl, wr);
  wrap.append(prow, wrow, el('p', 'note', 'Astuce : glisse l\'exemple sur l\'aperçu pour le placer où tu veux. Dans l\'éditeur, place et règle les sous-titres d\'un clip puis clique sur « Par défaut », ou enregistre-les comme style (la position est gardée) et choisis-le ici.'));
  styleEditor(wrap, defaultSubStyle, (patch, final) => {
    if (!patch) return;
    cfg.subtitle_style = { ...defaultSubStyle(), ...patch };
    paintSubPreview();
    clearTimeout(timer);
    timer = setTimeout(() => setConfig({ subtitle_style: cfg.subtitle_style }), final ? 0 : 400);
  }, {
    subtitles: true, rebuild: fillDefaultSubStyle,
    layout: () => subLayout(),
    applyLayout: l => saveLayout({ x: l.x, y: l.y, maxWords: l.maxWords }),
  });
  paintSubPreview();
}
function bindSubtitleSettings() {
  $('#s-sub-auto').onchange = () => setConfig({ subtitles_auto: $('#s-sub-auto').checked });
  $('#s-sub-files').onchange = () => setConfig({ subtitle_files: $('#s-sub-files').checked });
  $('#s-sub-lang').onchange = () => setConfig({ subtitle_lang: $('#s-sub-lang').value });
  $('#s-sub-model').onchange = () => setConfig({ subtitle_model: $('#s-sub-model').value });
  $('#t-subs').onclick = selectSubs;
  $('#s-me-add').onclick = async () => {
    const list = voiceProfiles().map(p => ({ ...p }));
    if (!list.some(p => p.me)) list.unshift({ id: 'moi', me: true, name: 'Toi', color: SPEAKER_COLORS[0] });
    await saveProfiles(list);
    fillVoiceProfiles();
    paintSubPreview();
  };
  $('#s-sub-style-reset').onclick = async () => {
    await setConfig({ subtitle_style: { ...T.SUB_STYLE, ...BUILTIN_PRESETS[2].style }, subtitle_layout: null });
    fillDefaultSubStyle();
  };
  bindSubsHit();
  listen('subtitle-progress', onSubProgress);
  refreshSubModels();
}
bindSubtitleSettings();
