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
    const c = el('input');
    c.type = 'color'; c.value = get()[key] || '#ffffff';
    c.oninput = () => apply({ [key]: c.value });
    c.onchange = () => apply(null, true);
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
    if (p) { apply({ ...p.style }, true); opts.rebuild?.(); }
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
        await setConfig({ text_presets: [...list, { name: n, style }] });
        toast(`Style « ${n} » enregistré.`);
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
  if (mic >= 0) out.push({ key: tr[mic].name, name: 'Toi', audio_index: first + mic });
  if (voc >= 0) out.push({ key: tr[voc].name, name: 'Discord', audio_index: first + voc, friends: true });
  if (!out.length) out.push({ key: 'Son', name: 'Voix', audio_index: 0 });
  return out.map((t, i) => ({ ...t, color: SPEAKER_COLORS[i % SPEAKER_COLORS.length], off: false }));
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
      const r = await invoke('transcribe', { job: { clip: clip.path, audio_index: t.audio_index, model: cfg.subtitle_model, language: cfg.subtitle_lang, voices: !!t.friends } });
      language = r.language || language;
      const voices = [...new Set(r.words.map(w => w.voice).filter(v => v != null))].sort();
      if (t.friends && voices.length > 1) {
        // Plusieurs amis sur la même piste : une voix (et une couleur) chacun.
        const base = found.length;
        voices.forEach(v => found.push({ ...t, key: `${t.key}#${v}`, name: `Ami ${v + 1}` }));
        for (const w of r.words) words.push({ ...w, spk: base + voices.indexOf(w.voice ?? voices[0]) });
      } else {
        found.push(t);
        for (const w of r.words) words.push({ ...w, spk: found.length - 1 });
      }
    }
  } catch (e) {
    subJobs.delete(clip.path);
    paintSubs();
    fail(e);
    return;
  }
  found.forEach((t, i) => { t.color = SPEAKER_COLORS[i % SPEAKER_COLORS.length]; });
  subJobs.delete(clip.path);
  words.sort((a, b) => a.start - b.start);
  const maxWords = prev?.maxWords || 4;
  const subs = {
    enabled: true, x: prev?.x ?? 0.5, y: prev?.y ?? 0.8, maxWords, language, model: cfg.subtitle_model,
    style: prev?.style || (cfg.subtitle_style && typeof cfg.subtitle_style === 'object' ? cfg.subtitle_style : { ...BUILTIN_PRESETS[2].style }),
    // Noms, couleurs et choix d'une génération précédente conservés.
    tracks: found.map(t => {
      const old = prev?.tracks?.find(p => p.key === t.key);
      const { friends, ...rest } = t;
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
function subsMontage() {
  const S = ed?.project.subs;
  if (!S || !S.enabled || !S.groups?.length) return null;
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
    const lab = $('#tl-sub-lane .sublabel');
    if (lab) lab.textContent = job.text;
    return;
  }
  renderTimeline();
  if (ed.sel?.type === 'subs') { $('#inspector').dataset.id = ''; renderInspector(); }
}

function subsInspector(body) {
  const S = ed.project.subs;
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
    body.append(go);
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
      nm.onchange = () => edit(() => { t.name = nm.value.trim() || t.key; }, true);
      const c = el('input'); c.type = 'color'; c.value = t.color; c.title = 'Couleur du mot prononcé';
      c.oninput = () => edit(() => { t.color = c.value; });
      c.onchange = () => { pushed = false; };
      const mg = el('select', 'merge');
      mg.title = 'Cette voix est en fait celle de…';
      mg.append(new Option('≡', ''));
      S.tracks.forEach((o, j) => { if (j !== i) mg.append(new Option(`= ${o.name}`, j)); });
      mg.disabled = S.tracks.length < 2;
      mg.onchange = () => {
        if (mg.value === '') return;
        const to = Number(mg.value);
        edit(() => mergeVoice(i, to), true);
        toast(`« ${t.name} » fusionnée avec « ${S.tracks[to > i ? to - 1 : to].name} ».`);
        $('#inspector').dataset.id = '';
        renderInspector();
      };
      r.append(cb, nm, c, mg);
      v.append(r);
    });
    body.append(v);
  }

  const fw = el('label', 'field');
  const lw = el('span', null, `Mots par groupe : ${S.maxWords || 4}`);
  const rw = el('input'); rw.type = 'range'; rw.min = 2; rw.max = 5; rw.step = 1; rw.value = S.maxWords || 4;
  rw.oninput = () => { lw.textContent = `Mots par groupe : ${rw.value}`; };
  rw.onchange = () => { edit(() => regroup(Number(rw.value)), true); fillLines(); };
  fw.append(lw, rw);
  body.append(fw);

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
      const tb = el('button', 'tc', fmt(gp.start));
      tb.title = 'Aller à cette ligne';
      tb.style.setProperty('--c', S.tracks?.[gp.spk || 0]?.color || '#888');
      tb.onclick = () => { const t = srcToMontage(gp.start); if (t != null) seek(t + 0.01); else toast('Cette ligne tombe dans une partie retirée.'); };
      const multi = (S.tracks?.length || 0) > 1;
      const sp = el('select', 'spk');
      if (multi) {
        sp.title = 'Voix de cette ligne';
        S.tracks.forEach((t, j) => sp.append(new Option(t.name, j)));
        sp.value = gp.spk || 0;
        sp.onchange = () => {
          edit(() => {
            gp.spk = Number(sp.value);
            for (const w of gp.words) if ('spk' in w) w.spk = gp.spk;
            if (gp.manual) gp.words = retimeManual(gp, gp.words.map(w => w.text).join(' ')) || gp.words;
          }, true);
          tb.style.setProperty('--c', S.tracks[gp.spk]?.color || '#888');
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
      inp.onfocus = () => { const t = srcToMontage(gp.start); if (t != null) seek(t + 0.01); };
      const x = el('button', 'ico', '✕');
      x.title = 'Supprimer la ligne';
      x.onclick = () => { edit(() => { S.groups = S.groups.filter(g => g !== gp); }, true); fillLines(); };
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
  list.addEventListener('change', e => { if (e.target.classList?.contains('spk')) lastSpk = Number(e.target.value); });
  lines.append(add);

  const stbox = el('div', 'stwrap');
  body.append(stbox);
  const build = () => {
    stbox.textContent = '';
    styleEditor(stbox, () => ({ ...T.SUB_STYLE, ...(S.style || {}) }), (patch, final) => {
      if (patch) edit(() => { S.style = { ...T.SUB_STYLE, ...(S.style || {}), ...patch }; }, final);
      else pushed = false;
    }, { subtitles: true, rebuild: build });
  };
  build();

  const acts = el('div', 'subacts');
  const def = el('button', 'btn small', 'Style par défaut');
  def.title = 'Utiliser ce style pour les sous-titres des prochains clips';
  def.onclick = async () => { await setConfig({ subtitle_style: { ...T.SUB_STYLE, ...(S.style || {}) } }); toast('Style par défaut des sous-titres enregistré.'); };
  const re = el('button', 'btn small', 'Régénérer');
  re.title = 'Refaire la transcription (les corrections seront perdues)';
  re.onclick = generateSubs;
  const rm = el('button', 'btn small danger', 'Supprimer');
  rm.onclick = () => { mutate(() => { delete ed.project.subs; ed.sel = { type: 'subs' }; }); };
  acts.append(def, re, rm);
  body.append(acts);
}

// Ligne « Sous-titres » de la timeline.
function renderSubsRow(L, pct) {
  const row = $('#tl-sub-row');
  const lane = $('#tl-sub-lane');
  if (!row || !lane) return;
  const S = ed.project.subs;
  const job = subJobs.get(ed.clip.path);
  row.hidden = !S && !job;
  lane.textContent = '';
  if (job) lane.append(el('span', 'sublabel', job.text));
  if (!S) return;
  row.classList.toggle('off', !S.enabled);
  for (const gp of S.groups) {
    const s = srcToMontage(gp.start);
    if (s == null) continue;
    const e = srcToMontage(Math.max(gp.start, gp.end - 0.001)) ?? s + 0.3;
    const b = el('div', 'subbar' + (ed.sel?.type === 'subs' ? ' sel' : ''));
    const x0 = dispOf(s, false, L), x1 = dispOf(Math.max(e, s + 0.05), true, L);
    b.style.left = pct(x0);
    b.style.width = pct(Math.max(0.05, x1 - x0));
    b.style.setProperty('--c', S.tracks?.[gp.spk || 0]?.color || '#7c4dff');
    if (S.tracks?.[gp.spk || 0]?.off) b.style.opacity = 0.3;
    b.title = gp.words.map(w => w.text).join(' ');
    b.onpointerdown = ev => { ev.stopPropagation(); select({ type: 'subs' }); seek(s + 0.01); };
    lane.append(b);
  }
}

// Glisser les sous-titres sur l'image pour les placer.
function bindSubsHit() {
  const hit = $('#subs-hit');
  hit.onpointerdown = e => {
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
}
function bindSubtitleSettings() {
  $('#s-sub-auto').onchange = () => setConfig({ subtitles_auto: $('#s-sub-auto').checked });
  $('#s-sub-files').onchange = () => setConfig({ subtitle_files: $('#s-sub-files').checked });
  $('#s-sub-lang').onchange = () => setConfig({ subtitle_lang: $('#s-sub-lang').value });
  $('#s-sub-model').onchange = () => setConfig({ subtitle_model: $('#s-sub-model').value });
  $('#t-subs').onclick = selectSubs;
  bindSubsHit();
  listen('subtitle-progress', onSubProgress);
  refreshSubModels();
}
bindSubtitleSettings();
