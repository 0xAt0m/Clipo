'use strict';
// Espace Montage : page « Montages » et éditeur de montage (plusieurs clips, pistes,
// calques, transitions, points-clés, suivi, formats et export).
// Le modèle est celui de core/src/montage.rs ; l'aperçu le compose sur un canvas.
// La Retouche rapide (app.js) n'est pas touchée : seules des entrées y mènent ici.
(function () {
  const CT = window.ClipoText;

  // ───────────────────────────── Raccourcis ─────────────────────────────
  // Mêmes touches que la Retouche rapide quand l'action est la même.
  const MONTAGE_ACTIONS = [
    ['play', 'Lecture / pause', 'Space'],
    ['split', 'Couper à la tête de lecture (lame)', 'S'],
    ['ripple', 'Supprimer et refermer le trou', 'C'],
    ['lift', 'Retirer en laissant le trou', 'Delete'],
    ['undo', 'Annuler', 'Ctrl+Z'],
    ['redo', 'Rétablir', 'Ctrl+Y'],
    ['back', 'Retour aux montages', 'Escape'],
    ['seekBack', 'Reculer d\'une seconde', 'ArrowLeft'],
    ['seekFwd', 'Avancer d\'une seconde', 'ArrowRight'],
    ['frameBack', 'Image précédente', 'Shift+ArrowLeft'],
    ['frameFwd', 'Image suivante', 'Shift+ArrowRight'],
    ['prevEdit', 'Coupe précédente', 'ArrowUp'],
    ['nextEdit', 'Coupe suivante', 'ArrowDown'],
    ['snap', 'Magnétisme oui / non', 'N'],
    ['zoomIn', 'Zoom avant sur la timeline', 'Plus'],
    ['zoomOut', 'Zoom arrière sur la timeline', '-'],
    ['zoomFit', 'Toute la timeline', 'Shift+Z'],
    ['key', 'Point-clé à la tête de lecture', 'K'],
    ['addText', 'Ajouter un texte', 'T'],
    ['duplicate', 'Dupliquer la sélection', 'Ctrl+D'],
    ['selectAll', 'Tout sélectionner', 'Ctrl+A'],
    ['export', 'Exporter', 'Ctrl+E'],
  ];
  const REPEAT = new Set(['undo', 'redo', 'seekBack', 'seekFwd', 'frameBack', 'frameFwd', 'zoomIn', 'zoomOut', 'prevEdit', 'nextEdit']);
  function montageKeys() {
    const m = {};
    for (const [id, , def] of MONTAGE_ACTIONS) m[id] = cfg?.montage_keys?.[id] ?? def;
    return m;
  }

  // ───────────────────────────── Constantes ─────────────────────────────
  const FORMATS = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350] };
  const SAFE_ZONES = [[0, 0, 1, 0.09, 'Onglets'], [0, 0.79, 1, 1, 'Légende'], [0.85, 0.38, 1, 0.79, 'Boutons']];
  const TRANSITIONS = [
    ['fade', 'Fondu enchaîné'], ['fadeblack', 'Fondu au noir'], ['fadewhite', 'Fondu au blanc'],
    ['slideleft', 'Glissement'], ['zoomin', 'Zoom'], ['wipeleft', 'Volet'],
  ];
  const TR_NAME = Object.fromEntries([...TRANSITIONS, ['slideright', 'Glissement →'], ['slideup', 'Glissement ↑'], ['slidedown', 'Glissement ↓'], ['wiperight', 'Volet →']]);
  const EASES = [['inout', 'Douce'], ['linear', 'Linéaire'], ['in', 'Accélère'], ['out', 'Ralentit'], ['hold', 'Palier']];
  const LANE_ORDER = ['Jeu', 'Vocal', 'Micro', 'Soundboard'];
  const PLATFORM_LIMITS = [['TikTok', 600], ['Instagram Reels', 180], ['YouTube Shorts', 180]];
  const LANE_COLORS = { Musique: '#ff7ab8', Sons: '#5ad1d1' };

  // ───────────────────────────── État ─────────────────────────────
  let M = null; // éditeur ouvert
  let summaries = [];
  window.montageOpen = () => !!M;

  const sep = p => (p.includes('\\') ? '\\' : '/');
  const baseName = p => p.split(/[\\/]/).pop();
  const stemOf = p => baseName(p).replace(/\.[^.]+$/, '');
  // Pistes séparées d'un clip (fichiers préparés par Clipo à côté du clip).
  function trackFiles(src) {
    if (!src.tracks?.length) return [];
    const s = sep(src.path);
    const dir = src.path.slice(0, src.path.lastIndexOf(s));
    return src.tracks.map((_, i) => `${dir}${s}.clipo${s}${stemOf(src.path)}${s}track${i}.m4a`);
  }
  const lenOf = it => Math.max(0, it.src_out - it.src_in);
  const endOf = it => it.start + lenOf(it);
  const srcOf = id => M.m.sources.find(s => s.id === id);
  const isVisual = it => it.track[0] === 'V';
  const vnum = t => Number(t.slice(1)) || 1;
  const laneOfAudioItem = it => it.track.slice(2);
  function sourceLanes(src) {
    if (!src || src.kind === 'image') return [];
    if (src.tracks?.length) return src.tracks.slice();
    return src.audio_streams > 0 ? [src.kind === 'audio' ? 'Sons' : 'Son'] : [];
  }
  function newId(prefix) {
    let n = 0;
    for (const x of [...M.m.sources, ...M.m.items]) {
      const k = x.id.startsWith(prefix) ? Number(x.id.slice(prefix.length)) : NaN;
      if (k > n) n = k;
    }
    return `${prefix}${n + 1}`;
  }
  const canvasSize = () => FORMATS[M.m.format] || FORMATS['16:9'];
  const fmtDate = ms => new Date(ms).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
  const defaultName = () => `Montage du ${new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}`;
  const duration = () => M.m.items.reduce((a, it) => (lenOf(it) > 0.01 ? Math.max(a, endOf(it)) : a), 0);

  // ───────────────────────────── Page « Montages » ─────────────────────────────
  async function refreshMontages() {
    try { summaries = await invoke('montage_list'); } catch (e) { fail(e); return; }
    $('#tab-mcount').textContent = summaries.length ? String(summaries.length) : '';
    if ($('#montages').hidden) return;
    const grid = $('#mt-grid');
    grid.textContent = '';
    $('#mt-empty').hidden = summaries.length > 0;
    for (const s of summaries) {
      const card = el('div', 'card');
      card.tabIndex = 0;
      const thumb = el('div', 'thumb' + (s.format === '9:16' ? ' tall' : ''));
      if (s.thumb) thumb.style.backgroundImage = `url("${fileSrc(s.thumb)}")`;
      thumb.append(el('span', 'dur', fmt(s.duration, false)), el('span', 'fmtbadge', s.format));
      if (s.missing) thumb.append(el('span', 'missbadge', s.missing > 1 ? `${s.missing} fichiers introuvables` : '1 fichier introuvable'));
      const actions = el('div', 'actions');
      const bRen = el('button', 'btn', 'Renommer'), bDup = el('button', 'btn', 'Dupliquer'), bDel = el('button', 'btn danger', 'Supprimer');
      actions.append(bRen, bDup, bDel);
      thumb.append(actions);
      const meta = el('div', 'meta');
      const name = el('div', 'name', s.name);
      meta.append(name, el('div', 'date', `Modifié le ${fmtDate(s.modified_ms)} · ${s.clips} morceau${s.clips > 1 ? 'x' : ''}`));
      card.append(thumb, meta);
      const open = () => openMontage(s.id, 'montages');
      card.onclick = open;
      card.onkeydown = e => { if (e.key === 'Enter' && e.target === card) open(); };
      const rename = () => inlineRename(name, s.name, async v => {
        try { await invoke('montage_rename', { id: s.id, name: v }); } catch (err) { fail(err); }
        refreshMontages();
      });
      const dup = async () => { try { await invoke('montage_duplicate', { id: s.id }); toast('Montage dupliqué.'); } catch (err) { fail(err); } refreshMontages(); };
      const del = async () => {
        const ok = await dialog.confirm(`Supprimer le montage « ${s.name} » ? Les clips ne sont pas supprimés.`, { title: 'Clipo', kind: 'warning' });
        if (!ok) return;
        try { await invoke('montage_delete', { id: s.id }); } catch (err) { fail(err); }
        refreshMontages();
      };
      bRen.onclick = e => { e.stopPropagation(); rename(); };
      bDup.onclick = e => { e.stopPropagation(); dup(); };
      bDel.onclick = e => { e.stopPropagation(); del(); };
      card.oncontextmenu = e => ctxMenu(e, [
        { head: s.name },
        { label: 'Ouvrir', run: open },
        { label: 'Renommer', run: rename },
        { label: 'Dupliquer', run: dup },
        { sep: true },
        { label: 'Supprimer', danger: true, run: del },
      ]);
      grid.append(card);
    }
  }
  window.refreshMontages = refreshMontages;

  function inlineRename(node, current, commit) {
    const input = el('input');
    input.type = 'text';
    input.value = current;
    node.textContent = '';
    node.append(input);
    input.onclick = e => e.stopPropagation();
    input.focus();
    input.select();
    let done = false;
    const end = save => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      if (save && v && v !== current) commit(v); else node.textContent = current;
    };
    input.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); };
    input.onblur = () => end(true);
  }

  $('#mt-new').onclick = () => openPicker([], async paths => { if (paths.length) await createMontage(paths); }, 'Choisissez les clips du nouveau montage, dans l\'ordre.');

  // Nouveau montage avec ces clips à la suite (ordre donné).
  async function createMontage(paths, opts = {}) {
    if (!paths.length) return false;
    const fmt0 = cfg?.montage_preset === 'tiktok' ? '9:16' : '16:9';
    let id;
    try {
      toast(paths.length > 1 ? `Création du montage (${paths.length} clips)…` : 'Création du montage…');
      id = await invoke('montage_create', { paths, name: defaultName(), format: fmt0 });
    } catch (e) { fail(e); return false; }
    await openMontage(id, opts.fromEditor ? 'clips' : page);
    return true;
  }
  async function appendToMontage(id, paths, opts = {}) {
    try { await invoke('montage_append', { id, paths }); } catch (e) { fail(e); return false; }
    await openMontage(id, opts.fromEditor ? 'clips' : page);
    toast(paths.length > 1 ? `${paths.length} clips ajoutés à la fin du montage.` : 'Clip ajouté à la fin du montage.');
    return true;
  }
  async function appendMenu(ev, paths, done) {
    const list = await invoke('montage_list').catch(() => []);
    if (!list.length) { toast('Aucun montage : utilisez « Montage » pour en créer un.'); return; }
    ctxMenu(ev, [
      { head: 'Ajouter à la fin de' },
      ...list.slice(0, 12).map(m => ({ label: `« ${m.name} »`, run: async () => { if (await appendToMontage(m.id, paths)) done?.(); } })),
    ]);
  }
  window.createMontage = createMontage;
  window.appendToMontage = appendToMontage;
  window.appendMenu = appendMenu;

  // ───────────────────────────── Ouverture ─────────────────────────────
  async function openMontage(id, from) {
    if (ed) await teardownEditor();
    if (M) await closeMontageEditor(true);
    let loaded;
    try { loaded = await invoke('montage_load', { id }); } catch (e) { fail(e); showPage(from === 'clips' ? 'clips' : 'montages'); return; }
    const m = JSON.parse(loaded.json);
    M = {
      id, m, from: from || 'montages', missing: new Set(loaded.missing), t: 0, playing: false, clock: 0,
      undo: [], redo: [], sel: new Set(), pps: 0, media: new Map(), audios: new Map(), images: new Map(),
      waves: new Map(), raf: 0, saveTimer: 0, snap: cfg?.montage_snap !== false, tracking: null, drawBox: false,
      off: [document.createElement('canvas'), document.createElement('canvas')], logoImg: null, duck: 1,
    };
    normalize();
    $('#library').hidden = true;
    $('#montages').hidden = true;
    $('#editor').hidden = true;
    $('#tabs').hidden = true;
    $('#meditor').hidden = false;
    $('#me-back').textContent = M.from === 'clips' ? '← Clips' : '← Montages';
    $('#me-title').textContent = m.name;
    paintFormat();
    paintMissing();
    buildTransPalette();
    for (const s of m.sources) loadWaves(s);
    for (const it of m.items) if (it.kind === 'image') loadImage(srcOf(it.source)?.path).catch(() => {});
    loadLogo();
    fitZoom();
    renderAll();
    seekTo(0);
    M.last = performance.now();
    loop();
  }
  window.openMontage = openMontage;

  // Ferme l'éditeur (enregistre, libère les fichiers), puis revient à la page d'origine.
  async function closeMontageEditor(silent) {
    if (!M) return;
    const s = M;
    pausePlay();
    cancelAnimationFrame(s.raf);
    clearTimeout(s.saveTimer);
    const save = saveNow(s);
    for (const v of s.media.values()) { v.pause?.(); v.removeAttribute('src'); v.load?.(); v.remove?.(); }
    for (const a of s.audios.values()) { a.pause(); a.removeAttribute('src'); a.load(); }
    M = null;
    $('#meditor').hidden = true;
    await save;
    if (!silent) showPage(s.from === 'clips' ? 'clips' : 'montages');
    refreshMontages();
  }
  window.closeMontageEditor = closeMontageEditor;
  $('#me-back').onclick = () => closeMontageEditor();

  // Projet abîmé ou incomplet : valeurs par défaut, éléments triés.
  function normalize() {
    const m = M.m;
    m.version = m.version || 1;
    m.sources = m.sources || [];
    m.items = (m.items || []).filter(it => lenOf(it) > 0.01);
    m.transitions = (m.transitions || []).filter(t => m.items.some(it => it.id === t.after));
    m.lanes = m.lanes || [];
    m.layout = { mode: 'blur', zoom: 1.12, offset: 0, auto: true, blur: 0.5, dim: 0.25, follow: false, ...(m.layout || {}) };
    m.duck = { on: true, amount: 0.6, lanes: [], ...(m.duck || {}) };
    m.logo = { show: null, corner: null, ...(m.logo || {}) };
    if (m.safe == null) m.safe = true;
    for (const it of m.items) {
      it.tf = { x: 0.5, y: 0.5, s: 1, r: 0, o: 1, ...(it.tf || {}) };
      it.keys = (it.keys || []).sort((a, b) => a.t - b.t);
      it.gain = it.gain ?? 1;
      it.tracks = it.tracks || [];
      it.follow = it.follow || [];
      it.fade_in = it.fade_in || 0;
      it.fade_out = it.fade_out || 0;
      if (it.w == null) it.w = 0.3;
      const n = sourceLanes(srcOf(it.source)).length;
      while (it.tracks.length < n) it.tracks.push({ gain: 1, env: [], mutes: [] });
      for (const tm of it.tracks) { tm.env = tm.env || []; tm.mutes = tm.mutes || []; if (tm.gain == null) tm.gain = 1; }
    }
    m.items.sort((a, b) => a.start - b.start);
  }

  // ───────────────────────────── Modifications ─────────────────────────────
  function snapshot() {
    M.undo.push(JSON.stringify(M.m));
    M.redo = [];
  }
  function mutate(fn, opts = {}) {
    snapshot();
    fn();
    changed(opts);
  }
  function changed(opts = {}) {
    normalize();
    autoLayout();
    renderTimeline();
    if (!opts.keepInspector) renderInspector();
    paintApprox();
    scheduleSave();
  }
  function restore(from, to) {
    const prev = from.pop();
    if (!prev) return;
    to.push(JSON.stringify(M.m));
    M.m = JSON.parse(prev);
    M.sel = new Set([...M.sel].filter(id => M.m.items.some(it => it.id === id)));
    $('#me-title').textContent = M.m.name;
    paintFormat();
    changed();
    seekTo(Math.min(M.t, duration()));
  }
  const undo = () => restore(M.undo, M.redo);
  const redo = () => restore(M.redo, M.undo);

  function scheduleSave() {
    clearTimeout(M.saveTimer);
    $('#me-saved').textContent = '';
    const s = M;
    M.saveTimer = setTimeout(() => saveNow(s), 500);
  }
  async function saveNow(s) {
    clearTimeout(s.saveTimer);
    s.m.modified_ms = Date.now();
    try {
      await invoke('montage_save', { json: JSON.stringify(s.m) });
      if (M === s) $('#me-saved').textContent = 'Enregistré';
    } catch (e) { fail(e); }
  }

  // ───────────────────────────── Médias de l'aperçu ─────────────────────────────
  async function loadImage(path) {
    if (!path) throw new Error('image');
    if (M.images.has(path)) return M.images.get(path);
    const url = await invoke('read_data_url', { path });
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej('Image illisible.'); img.src = url; });
    if (M) M.images.set(path, img);
    return img;
  }
  async function loadLogo() {
    M.logoImg = null;
    if (!cfg?.logo?.path) return;
    try {
      const url = await invoke('read_data_url', { path: cfg.logo.path });
      const img = new Image();
      img.src = url;
      await img.decode();
      if (M) M.logoImg = img;
    } catch (e) { /* logo illisible : pas d'aperçu */ }
  }
  function loadWaves(src) {
    if (!src || M.waves.has(src.id) || M.missing.has(src.id)) return;
    const lanes = sourceLanes(src);
    if (!lanes.length) return;
    const files = trackFiles(src);
    const list = [];
    M.waves.set(src.id, list);
    const session = M;
    lanes.forEach((_, j) => {
      const path = files[j] || src.path;
      invoke('waveform', { path, stream: files[j] ? 0 : 0 }).then(w => { if (M === session) { list[j] = w; drawAllWaves(); } }).catch(() => {});
    });
  }

  // Une balise vidéo par morceau visible (deux pendant une transition), créées à la demande.
  function videoFor(it) {
    let v = M.media.get(it.id);
    if (!v) {
      const src = srcOf(it.source);
      v = document.createElement('video');
      v.preload = 'auto';
      v.playsInline = true;
      v.muted = !!src.tracks?.length || src.kind === 'clip';
      v.src = fileSrc(src.path);
      v.lastUse = performance.now();
      M.media.set(it.id, v);
    }
    v.lastUse = performance.now();
    return v;
  }
  function audioFor(key, path) {
    let a = M.audios.get(key);
    if (!a) {
      a = new Audio(fileSrc(path));
      a.preload = 'auto';
      a.lastUse = performance.now();
      M.audios.set(key, a);
    }
    a.lastUse = performance.now();
    return a;
  }
  // Libère les médias inutilisés depuis quelques secondes.
  function gcMedia() {
    const now = performance.now();
    for (const [k, v] of M.media) if (now - v.lastUse > 4000) { v.pause(); v.removeAttribute('src'); v.load(); M.media.delete(k); }
    for (const [k, a] of M.audios) if (now - a.lastUse > 4000) { a.pause(); a.removeAttribute('src'); a.load(); M.audios.delete(k); }
  }

  // ───────────────────────────── Courbes ─────────────────────────────
  function ease(kind, p) {
    switch (kind) {
      case 'linear': return p;
      case 'in': return p * p;
      case 'out': return 1 - (1 - p) * (1 - p);
      case 'hold': return 0;
      default: return p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p);
    }
  }
  // Transformation d'un élément au temps du média u (même calcul que l'export).
  function tfAt(it, u) {
    const k = it.keys;
    if (!k.length) return { ...it.tf };
    if (u <= k[0].t) return pick(k[0]);
    const last = k[k.length - 1];
    if (u >= last.t) return pick(last);
    for (let i = 0; i < k.length - 1; i++) {
      if (u < k[i + 1].t) {
        const a = k[i], b = k[i + 1];
        const e = ease(a.ease, (u - a.t) / Math.max(1e-3, b.t - a.t));
        const o = {};
        for (const p of ['x', 'y', 's', 'r', 'o']) o[p] = a[p] + (b[p] - a[p]) * e;
        return o;
      }
    }
    return pick(last);
  }
  const pick = k => ({ x: k.x, y: k.y, s: k.s, r: k.r, o: k.o });
  function envAt(env, u) {
    if (!env?.length) return 1;
    const e = [...env].sort((a, b) => a.t - b.t);
    if (e.length === 1) return e[0].v;
    if (u <= e[0].t) return e[0].v;
    if (u >= e[e.length - 1].t) return e[e.length - 1].v;
    for (let i = 0; i < e.length - 1; i++) if (u < e[i + 1].t) return e[i].v + (e[i + 1].v - e[i].v) * ((u - e[i].t) / Math.max(1e-3, e[i + 1].t - e[i].t));
    return 1;
  }
  function followAt(pts, u) {
    if (pts.length < 2) return null;
    if (u <= pts[0].t) return pts[0];
    if (u >= pts[pts.length - 1].t) return pts[pts.length - 1];
    for (let i = 0; i < pts.length - 1; i++) {
      if (u < pts[i + 1].t) {
        const a = pts[i], b = pts[i + 1], k = (u - a.t) / Math.max(1e-3, b.t - a.t);
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
      }
    }
    return pts[pts.length - 1];
  }
  const mediaT = (it, t) => it.src_in + (t - it.start);

  // ───────────────────────────── Cadrage (comme l'export) ─────────────────────────────
  // Rectangle source (sx, sy, sw, sh) → destination (dx, dy, dw, dh) du premier plan, et fond.
  function frameGeom(src, W, H, it, u) {
    const sw = src.width || 1920, sh = src.height || 1080;
    const lay = M.m.layout;
    const same = Math.abs(sw / sh - W / H) / (W / H) < 0.02;
    if (same) return { fg: [0, 0, sw, sh, 0, 0, W, H], bg: false };
    const f = lay.follow && it.follow?.length >= 2 ? followAt(it.follow, u) : null;
    const pos = (fc, full, keep) => (full <= keep ? 0 : f ? clamp(fc * full - keep / 2, 0, full - keep) : (full - keep) / 2);
    if (lay.mode === 'fill') {
      const k = Math.max(W / sw, H / sh) * Math.max(1, lay.zoom);
      const ew = sw * k, eh = sh * k;
      const ox = pos(f?.x, ew, W), oy = pos(f?.y, eh, H);
      return { fg: [ox / k, oy / k, W / k, H / k, 0, 0, W, H], bg: false };
    }
    const k = Math.min(W / sw, H / sh) * clamp(lay.zoom, 0.5, 4);
    const ew = sw * k, eh = sh * k, cw = Math.min(ew, W), ch = Math.min(eh, H);
    const ox = pos(f?.x, ew, cw), oy = (eh - ch) / 2;
    const y = clamp((H - ch) / 2 + lay.offset * H, 0, H - ch);
    return { fg: [ox / k, oy / k, cw / k, ch / k, (W - cw) / 2, y, cw, ch], bg: true };
  }
  function drawFramed(g, media, src, W, H, it, u, scale) {
    const geo = frameGeom(src, W, H, it, u);
    const tf = tfAt(it, u);
    g.save();
    if (Math.abs(tf.s - 1) > 1e-4 || Math.abs(tf.x - 0.5) > 1e-4 || Math.abs(tf.y - 0.5) > 1e-4 || Math.abs(tf.r) > 1e-4) {
      g.translate(W * tf.x, H * tf.y);
      g.rotate((tf.r * Math.PI) / 180);
      g.scale(tf.s, tf.s);
      g.translate(-W / 2, -H / 2);
    }
    if (geo.bg) {
      const sw = src.width || 1920, sh = src.height || 1080;
      const k = Math.max(W / sw, H / sh);
      const sigma = (2 + M.m.layout.blur * 28) * 4 * scale;
      g.filter = `blur(${sigma.toFixed(1)}px) brightness(${(1 - M.m.layout.dim * 0.6).toFixed(2)})`;
      const cw = W / k, ch = H / k;
      try { g.drawImage(media, (sw - cw) / 2, (sh - ch) / 2, cw, ch, -W * 0.05, -H * 0.05, W * 1.1, H * 1.1); } catch (e) { /* image pas prête */ }
      g.filter = 'none';
    }
    try { g.drawImage(media, ...geo.fg); } catch (e) { /* image pas prête */ }
    g.restore();
  }

  // ───────────────────────────── Composition de l'aperçu ─────────────────────────────
  const v1Items = () => M.m.items.filter(it => it.track === 'V1').sort((a, b) => a.start - b.start);
  function transitionAt(t) {
    const v1 = v1Items();
    for (let i = 0; i < v1.length - 1; i++) {
      const a = v1[i], b = v1[i + 1];
      if (b.start - endOf(a) > 0.02) continue;
      const tr = M.m.transitions.find(x => x.after === a.id);
      if (!tr) continue;
      const d = Math.min(tr.dur, lenOf(a), lenOf(b));
      const c = endOf(a);
      if (t >= c - d / 2 && t < c + d / 2) return { a, b, tr, p: (t - (c - d / 2)) / d };
    }
    return null;
  }
  function mediaOf(it) {
    const src = srcOf(it.source);
    if (!src || M.missing.has(src.id)) return null;
    if (src.kind === 'image') return M.images.get(src.path) || null;
    return videoFor(it);
  }
  function drawV1Item(g, it, t, W, H, scale) {
    const src = srcOf(it.source);
    const media = mediaOf(it);
    if (!media) {
      g.fillStyle = '#300';
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#f88';
      g.font = `${Math.round(H * 0.04)}px Segoe UI, sans-serif`;
      g.textAlign = 'center';
      g.fillText('Fichier introuvable', W / 2, H / 2);
      return;
    }
    drawFramed(g, media, src, W, H, it, mediaT(it, t), scale);
  }
  function offCanvas(i, W, H) {
    const c = M.off[i];
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext('2d');
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    return [c, g];
  }
  function drawTransition(g, x, t, W, H, scale) {
    const [ca, ga] = offCanvas(0, W, H), [cb, gb] = offCanvas(1, W, H);
    drawV1Item(ga, x.a, t, W, H, scale);
    drawV1Item(gb, x.b, t, W, H, scale);
    const p = clamp(x.p, 0, 1);
    switch (x.tr.kind) {
      case 'fadeblack': case 'fadewhite':
        g.drawImage(p < 0.5 ? ca : cb, 0, 0);
        g.fillStyle = x.tr.kind === 'fadeblack' ? '#000' : '#fff';
        g.globalAlpha = p < 0.5 ? p * 2 : (1 - p) * 2;
        g.fillRect(0, 0, W, H);
        g.globalAlpha = 1;
        break;
      case 'slideleft': g.drawImage(ca, -p * W, 0); g.drawImage(cb, (1 - p) * W, 0); break;
      case 'slideright': g.drawImage(ca, p * W, 0); g.drawImage(cb, -(1 - p) * W, 0); break;
      case 'slideup': g.drawImage(ca, 0, -p * H); g.drawImage(cb, 0, (1 - p) * H); break;
      case 'slidedown': g.drawImage(ca, 0, p * H); g.drawImage(cb, 0, -(1 - p) * H); break;
      case 'wipeleft': g.drawImage(ca, 0, 0); g.drawImage(cb, W * (1 - p), 0, W * p, H, W * (1 - p), 0, W * p, H); break;
      case 'wiperight': g.drawImage(ca, 0, 0); g.drawImage(cb, 0, 0, W * p, H, 0, 0, W * p, H); break;
      case 'zoomin': {
        g.drawImage(cb, 0, 0);
        const k = 1 + p;
        g.globalAlpha = 1 - p;
        g.drawImage(ca, (W - W * k) / 2, (H - H * k) / 2, W * k, H * k);
        g.globalAlpha = 1;
        break;
      }
      default: g.drawImage(ca, 0, 0); g.globalAlpha = p; g.drawImage(cb, 0, 0); g.globalAlpha = 1;
    }
  }
  function drawLayer(g, it, t, W, H) {
    const src = srcOf(it.source);
    const media = mediaOf(it);
    const u = mediaT(it, t);
    const tf = tfAt(it, u);
    const sw = src?.width || media?.naturalWidth || media?.videoWidth || 1;
    const sh = src?.height || media?.naturalHeight || media?.videoHeight || 1;
    const bw = it.w * W * tf.s, bh = bw * (sh / sw);
    g.save();
    g.globalAlpha = clamp(tf.o, 0, 1);
    g.translate(tf.x * W, tf.y * H);
    g.rotate((tf.r * Math.PI) / 180);
    if (media) { try { g.drawImage(media, -bw / 2, -bh / 2, bw, bh); } catch (e) { /* pas prête */ } }
    else { g.fillStyle = 'rgba(255,80,80,.5)'; g.fillRect(-bw / 2, -bh / 2, bw, bh); }
    g.restore();
    return { x: tf.x * W - bw / 2, y: tf.y * H - bh / 2, w: bw, h: bh };
  }
  // Texte : même moteur que la Retouche rapide, avec la transformation à points-clés.
  function textObj(it, t) {
    const tf = tfAt(it, it.src_in + (t - it.start));
    const st = styleOf(it);
    return {
      text: it.text,
      x: tf.x, y: tf.y, start: it.start, end: endOf(it),
      style: { ...st, size: st.size * tf.s, rotation: (st.rotation || 0) + tf.r, opacity: (st.opacity ?? 1) * clamp(tf.o, 0, 1) },
    };
  }
  function logoRect(W, H, spec) {
    const short = Math.min(W, H);
    const lw = clamp(spec.size, 0.03, 0.6) * short;
    const lh = lw * (spec.aspect || 1);
    const m = clamp(spec.margin, 0, 0.3) * short;
    const right = spec.corner.endsWith('r'), bottom = spec.corner.startsWith('b');
    let x = right ? W - lw - m : m;
    let y = bottom ? H - lh - m : m;
    if (H > W * 1.5) {
      if (bottom) y = Math.min(y, SAFE_ZONES[1][1] * H - lh - m); else y = Math.max(y, SAFE_ZONES[0][3] * H + m);
      const side = SAFE_ZONES[2];
      if (right && y + lh > side[1] * H && y < side[3] * H) x = Math.min(x, side[0] * W - lw - m);
    }
    return [Math.max(0, x), Math.max(0, y), lw, lh];
  }
  window.clipoLogoRect = logoRect;
  function logoSpec() {
    if (!cfg?.logo?.path || !M.logoImg) return null;
    const spec = { ...cfg.logo, aspect: M.logoImg.naturalHeight / M.logoImg.naturalWidth };
    if (M.m.logo.show === false) return null;
    if (M.m.logo.corner) spec.corner = M.m.logo.corner;
    return spec;
  }

  // Dessine l'image du montage au temps t sur g (W×H). Retourne les boîtes des calques.
  function compose(g, t, W, H, opts = {}) {
    const scale = W / canvasSize()[0];
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    const x = transitionAt(t);
    if (x) drawTransition(g, x, t, W, H, scale);
    else {
      const it = v1Items().find(i => t >= i.start && t < endOf(i));
      if (it) drawV1Item(g, it, t, W, H, scale);
    }
    const boxes = new Map();
    const layers = M.m.items.filter(it => isVisual(it) && it.track !== 'V1' && t >= it.start && t < endOf(it))
      .sort((a, b) => vnum(a.track) - vnum(b.track) || a.start - b.start);
    for (const it of layers) {
      if (it.kind === 'text') {
        const r = CT.drawText(g, W, H, textObj(it, t), t);
        if (r) boxes.set(it.id, r);
      } else boxes.set(it.id, drawLayer(g, it, t, W, H));
    }
    if (opts.logo !== false && cfg?.logo_on_montage) {
      const spec = logoSpec();
      if (spec) {
        const [lx, ly, lw, lh] = logoRect(W, H, spec);
        g.globalAlpha = spec.opacity;
        g.drawImage(M.logoImg, lx, ly, lw, lh);
        g.globalAlpha = 1;
      }
    }
    return boxes;
  }

  // ───────────────────────────── Lecture ─────────────────────────────
  function loop() {
    if (!M) return;
    const now = performance.now();
    const dt = (now - M.last) / 1000;
    M.last = now;
    if (M.playing) {
      M.t += dt;
      if (M.t >= duration()) { M.t = duration(); pausePlay(); }
    }
    syncMedia();
    draw();
    paintPlayhead();
    if (Math.floor(now / 1000) !== M.gcSec) { M.gcSec = Math.floor(now / 1000); gcMedia(); }
    M.raf = requestAnimationFrame(loop);
  }
  function draw() {
    const cv = $('#me-canvas');
    const [CW, CH] = canvasSize();
    const W = Math.round(CW / 2), H = Math.round(CH / 2);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d');
    M.boxes = compose(g, M.t, W, H);
    drawGuides();
    $('#me-time').textContent = `${fmt(M.t)} / ${fmt(duration())}`;
  }
  // Médias à l'heure : chaque élément actif lit son média au bon instant.
  function syncMedia() {
    const t = M.t;
    const x = transitionAt(t);
    const visible = new Set();
    for (const it of M.m.items) {
      const src = srcOf(it.source);
      if (!src || M.missing.has(src.id) || src.kind === 'image' || it.kind === 'text') continue;
      const pre = x && x.b === it ? 1 : 0;
      const post = x && x.a === it ? 1 : 0;
      const active = (t >= it.start - (pre ? 1 : 0) && t < endOf(it) + (post ? 1 : 0)) || (x && (x.a === it || x.b === it));
      if (!active && !(t >= it.start - 0.6 && t < it.start)) continue;
      const u = clamp(mediaT(it, t), 0, Math.max(0, (src.duration || 1e9) - 0.04));
      const inRange = t >= it.start && t < endOf(it);
      if (src.kind !== 'audio') {
        const v = videoFor(it);
        visible.add(v);
        syncEl(v, u, M.playing && active, active);
        v.volume = src.tracks?.length || src.kind === 'clip' ? 0 : clamp(volumeAt(it, 0, t, src) * (inRange ? 1 : 0), 0, 1);
        v.muted = !!src.tracks?.length || src.kind === 'clip';
      }
      // Pistes séparées (ou fichier son) : une balise audio par piste.
      const lanes = sourceLanes(src);
      const files = src.kind === 'audio' ? [src.path] : trackFiles(src);
      lanes.forEach((lane, j) => {
        if (!files[j]) return;
        const a = audioFor(`${it.id}:${j}`, files[j]);
        syncEl(a, u, M.playing && inRange, inRange);
        a.volume = inRange ? clamp(volumeAt(it, j, t, src), 0, 1) : 0;
      });
    }
    for (const [, v] of M.media) if (!visible.has(v) && !v.paused) v.pause();
  }
  function syncEl(e, u, play, near) {
    if (!near) { if (!e.paused) e.pause(); return; }
    if (play) {
      if (Math.abs(e.currentTime - u) > 0.25) e.currentTime = u;
      if (e.paused) e.play().catch(() => {});
    } else {
      if (!e.paused) e.pause();
      if (Math.abs(e.currentTime - u) > 0.03 && !e.seeking) e.currentTime = u;
    }
  }
  // Volume d'une piste d'un élément à l'instant t (enveloppe, passages muets, fondus,
  // piste, atténuation de la musique). Plafonné à 100 % dans l'aperçu.
  function volumeAt(it, j, t, src) {
    const lanes = sourceLanes(src);
    const laneName = it.kind === 'audio' ? laneOfAudioItem(it) : lanes[j];
    const lane = M.m.lanes.find(l => l.name === laneName);
    if (lane?.mute) return 0;
    const tm = it.tracks[j] || { gain: 1, env: [], mutes: [] };
    const u = mediaT(it, t);
    if (tm.mutes.some(m => u >= m.start && u < m.end)) return 0;
    let v = it.gain * tm.gain * (lane?.volume ?? 1) * envAt(tm.env, u);
    const local = t - it.start, len = lenOf(it);
    const x = transitionAt(t);
    const fi = Math.max(it.fade_in, x && x.b === it ? Math.min(x.tr.dur, len) / 2 : 0);
    const fo = Math.max(it.fade_out, x && x.a === it ? Math.min(x.tr.dur, len) / 2 : 0);
    if (fi > 0.01 && local < fi) v *= local / fi;
    if (fo > 0.01 && len - local < fo) v *= Math.max(0, len - local) / fo;
    if (it.track === 'A:Musique' && M.m.duck.on) v *= duckFactor(t);
    return v;
  }
  // Atténuation de la musique (approchée) : voix détectée sur la forme d'onde des pistes voix.
  function duckFactor(t) {
    let speaking = false;
    for (const it of M.m.items) {
      if (it.kind === 'audio' || !(t >= it.start && t < endOf(it))) continue;
      const src = srcOf(it.source);
      sourceLanes(src).forEach((lane, j) => {
        if (!isVoiceLane(lane)) return;
        const w = M.waves.get(src.id)?.[j];
        const k = Math.floor(mediaT(it, t) * 50);
        if (w && w[k] > 60 && (it.tracks[j]?.gain ?? 1) > 0) speaking = true;
      });
    }
    const target = speaking ? 1 / (1 + M.m.duck.amount * 19) ** 0.5 : 1;
    M.duck += (target - M.duck) * (target < M.duck ? 0.5 : 0.05);
    return M.duck;
  }
  function isVoiceLane(name) {
    if (M.m.duck.lanes?.length) return M.m.duck.lanes.includes(name);
    return /vocal|micro|voix|discord/i.test(name);
  }
  function playPlay() {
    if (M.t >= duration() - 0.05) M.t = 0;
    M.playing = true;
    M.last = performance.now();
    $('#me-play').textContent = '❚❚';
  }
  function pausePlay() {
    if (!M) return;
    M.playing = false;
    for (const v of M.media.values()) v.pause();
    for (const a of M.audios.values()) a.pause();
    $('#me-play').textContent = '▶';
  }
  function seekTo(t) {
    M.t = clamp(t, 0, Math.max(0, duration()));
    paintPlayhead();
  }
  $('#me-play').onclick = () => (M.playing ? pausePlay() : playPlay());

  // ───────────────────────────── Repères sur l'aperçu ─────────────────────────────
  function drawGuides() {
    const cv = $('#me-guides');
    const st = $('#me-stage');
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(st.clientWidth * dpr)), H = Math.max(1, Math.round(st.clientHeight * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d');
    g.clearRect(0, 0, W, H);
    // Zones sûres (9:16) : cachées par TikTok et Instagram.
    if (M.m.format === '9:16' && M.m.safe) {
      g.save();
      for (const [x0, y0, x1, y1, label] of SAFE_ZONES) {
        g.fillStyle = 'rgba(255, 70, 70, .16)';
        g.fillRect(x0 * W, y0 * H, (x1 - x0) * W, (y1 - y0) * H);
        g.strokeStyle = 'rgba(255, 90, 90, .7)';
        g.setLineDash([6 * dpr, 4 * dpr]);
        g.strokeRect(x0 * W + 0.5, y0 * H + 0.5, (x1 - x0) * W - 1, (y1 - y0) * H - 1);
        g.fillStyle = 'rgba(255, 190, 190, .9)';
        g.font = `${11 * dpr}px Segoe UI, sans-serif`;
        g.fillText(label, x0 * W + 6 * dpr, y0 * H + 15 * dpr);
      }
      g.restore();
    }
    // Calque choisi : cadre.
    const [CW] = canvasSize();
    const k = W / (CW / 2);
    for (const id of M.sel) {
      const b = M.boxes?.get(id);
      if (!b) continue;
      g.strokeStyle = '#ff5c38';
      g.lineWidth = 1.5 * dpr;
      g.setLineDash([]);
      g.strokeRect(b.x * k, b.y * k, b.w * k, b.h * k);
    }
    // Suivi : cadre de l'objet suivi à cet instant.
    const it = selectedItem();
    if (it?.trk && M.t >= it.start && M.t < endOf(it)) {
      const r = trackBoxAt(it, mediaT(it, M.t), W, H);
      if (r) {
        g.strokeStyle = '#3ecf8e';
        g.lineWidth = 2 * dpr;
        g.setLineDash([5 * dpr, 3 * dpr]);
        g.strokeRect(r.x, r.y, r.w, r.h);
        g.setLineDash([]);
      }
    }
    paintHits(W / dpr, H / dpr);
  }
  // Zones cliquables sur l'aperçu : calques à déplacer, cadre du suivi à corriger.
  function paintHits(W, H) {
    const box = $('#me-hits');
    if (M.drawBox) return;
    const [CW] = canvasSize();
    const k = W / (CW / 2);
    const want = [];
    for (const [id, b] of M.boxes || []) want.push({ id, x: b.x * k, y: b.y * k, w: b.w * k, h: b.h * k });
    const it = selectedItem();
    if (it?.trk && M.t >= it.start && M.t < endOf(it)) {
      const r = trackBoxAt(it, mediaT(it, M.t), W, H);
      if (r) want.push({ id: '__track', ...r });
    }
    const sig = JSON.stringify(want.map(w => [w.id, Math.round(w.x), Math.round(w.y), Math.round(w.w), Math.round(w.h)]));
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.textContent = '';
    for (const w of want) {
      const d = el('div', 'mhit' + (w.id === '__track' ? ' trk' : '') + (M.sel.has(w.id) ? ' sel' : ''));
      Object.assign(d.style, { left: `${w.x}px`, top: `${w.y}px`, width: `${Math.max(8, w.w)}px`, height: `${Math.max(8, w.h)}px` });
      d.title = w.id === '__track' ? 'Glisser pour corriger le suivi : il repart de cet instant' : 'Glisser pour déplacer · molette pour la taille';
      d.onpointerdown = e => (w.id === '__track' ? dragTrackBox(e, it, w) : dragLayer(e, w.id));
      if (w.id !== '__track') d.onwheel = e => { e.preventDefault(); resizeLayer(w.id, e.deltaY < 0 ? 1.05 : 1 / 1.05); };
      box.append(d);
    }
  }
  function stageRect() { return $('#me-stage').getBoundingClientRect(); }
  // Déplacement d'un calque sur l'aperçu : position de base, ou point-clé à la tête de lecture.
  function dragLayer(e, id) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const it = M.m.items.find(x => x.id === id);
    if (!it) return;
    selectOnly(id);
    const r = stageRect();
    const u = mediaT(it, M.t);
    const tf0 = tfAt(it, u);
    const x0 = e.clientX, y0 = e.clientY;
    let pushed = false;
    drag(e, ev => {
      if (!pushed) { if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 3) return; snapshot(); pushed = true; }
      setProp(it, u, { x: clamp(tf0.x + (ev.clientX - x0) / r.width, -0.5, 1.5), y: clamp(tf0.y + (ev.clientY - y0) / r.height, -0.5, 1.5) });
      M.stageEdit = true;
    }, () => { if (pushed) { M.stageEdit = false; changed(); } });
  }
  function resizeLayer(id, f) {
    const it = M.m.items.find(x => x.id === id);
    if (!it) return;
    mutate(() => {
      if (it.kind === 'text') { it.style = { ...styleOf(it), size: clamp(styleOf(it).size * f, 0.01, 0.4) }; }
      else it.w = clamp(it.w * f, 0.02, 3);
    }, { keepInspector: false });
  }
  // Valeur d'une propriété : point-clé à l'instant u si l'élément en a, sinon valeur de base.
  function setProp(it, u, patch) {
    if (!it.keys.length) { Object.assign(it.tf, patch); return; }
    let k = it.keys.find(k => Math.abs(k.t - u) < 1 / 60);
    if (!k) {
      k = { t: u, ...tfAt(it, u), ease: 'inout' };
      it.keys.push(k);
      it.keys.sort((a, b) => a.t - b.t);
    }
    Object.assign(k, patch);
  }

  // ───────────────────────────── Timeline ─────────────────────────────
  const ROW_H = { V1: 50, V: 32, A: 42 };
  function vTracks() {
    const used = new Set(M.m.items.filter(isVisual).map(it => vnum(it.track)));
    const top = Math.max(2, ...used) + (used.has(Math.max(2, ...used)) ? 1 : 0);
    const out = [];
    for (let n = top; n >= 1; n--) out.push(`V${n}`);
    return out;
  }
  // Pistes audio : une par piste source (Jeu, Vocal…), puis Musique et Sons.
  function audioLanes() {
    const names = new Set();
    for (const it of M.m.items) {
      if (it.kind === 'audio' || it.kind === 'text' || it.kind === 'image') continue;
      for (const n of sourceLanes(srcOf(it.source))) names.add(n);
    }
    const order = n => { const i = LANE_ORDER.indexOf(n); return i < 0 ? 50 : i; };
    return [...names].sort((a, b) => order(a) - order(b) || a.localeCompare(b, 'fr')).concat(['Musique', 'Sons']);
  }
  function rows() {
    const r = vTracks().map(t => ({ kind: 'v', track: t, h: t === 'V1' ? ROW_H.V1 : ROW_H.V }));
    for (const lane of audioLanes()) r.push({ kind: 'a', lane, track: lane === 'Musique' || lane === 'Sons' ? `A:${lane}` : null, h: ROW_H.A });
    return r;
  }
  const laneColor = (lane, i) => LANE_COLORS[lane] || TRACK_COLORS[Math.max(0, LANE_ORDER.indexOf(lane) >= 0 ? LANE_ORDER.indexOf(lane) : i) % TRACK_COLORS.length];
  function fitZoom() {
    const w = $('#me-tl-scroll').clientWidth || 900;
    M.pps = clamp((w - 30) / Math.max(5, duration() + 2), 4, 400);
  }
  function setZoom(pps, anchorX) {
    const sc = $('#me-tl-scroll');
    const at = anchorX ?? sc.clientWidth / 2;
    const tAt = (sc.scrollLeft + at) / M.pps;
    M.pps = clamp(pps, 2, 600);
    renderTimeline();
    sc.scrollLeft = tAt * M.pps - at;
  }

  function renderAll() {
    autoLayout();
    renderTimeline();
    renderInspector();
    paintApprox();
    refreshMontageHints();
  }

  function renderTimeline() {
    if (!M) return;
    const R = rows();
    const pps = M.pps;
    const D = Math.max(duration() + 5, ($('#me-tl-scroll').clientWidth || 800) / pps);
    const inner = $('#me-tl-inner');
    inner.style.width = `${Math.ceil(D * pps)}px`;
    renderRuler(D);
    const heads = $('#me-tl-head');
    heads.textContent = '';
    heads.append(el('div', 'mhead ruler-gap'));
    const box = $('#me-rows');
    box.textContent = '';
    const names = audioLanes();
    R.forEach((row, ri) => {
      const line = el('div', 'mrow ' + row.kind + (row.track === 'V1' ? ' v1' : ''));
      line.style.height = `${row.h}px`;
      line.dataset.track = row.track || '';
      line.dataset.lane = row.lane || '';
      const head = el('div', 'mhead ' + row.kind);
      head.style.height = `${row.h}px`;
      if (row.kind === 'v') {
        head.append(el('b', null, row.track), el('small', null, row.track === 'V1' ? 'clips' : 'calques'));
      } else {
        const c = laneColor(row.lane, names.indexOf(row.lane));
        head.style.setProperty('--c', c);
        line.style.setProperty('--c', c);
        const lane = M.m.lanes.find(l => l.name === row.lane) || { name: row.lane, volume: 1, mute: false };
        const nm = el('b', null, row.lane);
        const mute = el('button', 'ico' + (lane.mute ? ' on' : ''), lane.mute ? 'M' : 'M');
        mute.title = lane.mute ? 'Réactiver la piste' : 'Couper toute la piste';
        mute.onclick = () => mutate(() => { setLane(row.lane, { mute: !lane.mute }); });
        const r = el('input');
        r.type = 'range'; r.min = 0; r.max = 2; r.step = 0.05; r.value = lane.volume;
        r.title = `Volume de la piste ${row.lane} : ${Math.round(lane.volume * 100)} %`;
        let pushed = false;
        r.oninput = () => { if (!pushed) { snapshot(); pushed = true; } setLane(row.lane, { volume: Number(r.value) }); r.title = `Volume de la piste ${row.lane} : ${Math.round(Number(r.value) * 100)} %`; drawAllWaves(); scheduleSave(); paintApprox(); };
        r.onchange = () => { pushed = false; };
        head.classList.toggle('off', !!lane.mute);
        head.append(nm, mute, r);
        if (row.lane === 'Musique') {
          const d = el('button', 'ico duck' + (M.m.duck.on ? ' on' : ''), '↓');
          d.title = M.m.duck.on ? 'Musique atténuée quand quelqu\'un parle (cliquer pour désactiver)' : 'Atténuer la musique quand quelqu\'un parle';
          d.onclick = () => mutate(() => { M.m.duck.on = !M.m.duck.on; });
          head.append(d);
        }
      }
      heads.append(head);
      if (row.kind === 'v') renderVRow(line, row, pps);
      else renderARow(line, row, pps, names.indexOf(row.lane));
      box.append(line);
    });
    drawAllWaves();
    paintPlayhead();
  }
  function setLane(name, patch) {
    let l = M.m.lanes.find(x => x.name === name);
    if (!l) { l = { name, volume: 1, mute: false }; M.m.lanes.push(l); }
    Object.assign(l, patch);
  }

  function renderRuler(D) {
    const ru = $('#me-ruler');
    ru.textContent = '';
    const pps = M.pps;
    const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120];
    const step = steps.find(s => s * pps >= 70) || 300;
    for (let t = 0; t <= D; t += step) {
      const tick = el('span', 'tick', fmt(t, step < 1));
      tick.style.left = `${t * pps}px`;
      ru.append(tick);
    }
    ru.onpointerdown = e => {
      if (e.button !== 0) return;
      const r = ru.getBoundingClientRect();
      const at = ev => seekTo((ev.clientX - r.left) / M.pps);
      pausePlay();
      at(e);
      drag(e, at);
    };
  }

  function itemLabel(it) {
    if (it.kind === 'text') return `T  ${it.text.split('\n')[0]}`;
    return srcOf(it.source)?.name || '?';
  }

  function renderVRow(line, row, pps) {
    const items = M.m.items.filter(it => it.track === row.track);
    for (const it of items) {
      const src = srcOf(it.source);
      const d = el('div', `mitem ${it.kind}` + (M.sel.has(it.id) ? ' sel' : '') + (src && M.missing.has(src.id) ? ' missing' : ''));
      d.dataset.id = it.id;
      d.style.left = `${it.start * pps}px`;
      d.style.width = `${Math.max(3, lenOf(it) * pps)}px`;
      const lab = el('span', 'lab', itemLabel(it));
      d.append(lab);
      if (it.follow?.length && M.m.layout.follow) d.append(el('span', 'badge', '⌖'));
      if (it.trk) d.title = `Suivi : ${it.trk.points.length} points`;
      for (const k of it.keys) {
        const kx = (k.t - it.src_in) * pps;
        if (kx < 0 || kx > lenOf(it) * pps) continue;
        const dia = el('i', 'kf');
        dia.style.left = `${kx}px`;
        dia.title = `Point-clé ${fmt(it.start + k.t - it.src_in)} · glisser pour le déplacer · clic droit pour le supprimer`;
        dia.onpointerdown = e => dragKey(e, it, k);
        dia.oncontextmenu = e => ctxMenu(e, [{ head: 'Point-clé' }, { label: 'Aller à ce point', run: () => seekTo(it.start + k.t - it.src_in) }, { label: 'Supprimer le point-clé', danger: true, run: () => mutate(() => { it.keys = it.keys.filter(x => x !== k); }) }]);
        d.append(dia);
      }
      for (const side of ['l', 'r']) {
        const h = el('div', 'handle ' + side);
        h.onpointerdown = e => startTrim(e, it, side);
        d.append(h);
      }
      d.onpointerdown = e => startMove(e, it);
      d.oncontextmenu = e => itemMenu(e, it);
      line.append(d);
    }
    if (row.track === 'V1') {
      // Coupes de V1 : transition (badge) entre deux morceaux qui se touchent.
      const v1 = v1Items();
      for (let i = 0; i < v1.length - 1; i++) {
        const a = v1[i], b = v1[i + 1];
        if (b.start - endOf(a) > 0.02) continue;
        const tr = M.m.transitions.find(x => x.after === a.id);
        const c = el('button', 'cut' + (tr ? ' on' : ''), tr ? TR_NAME[tr.kind] || tr.kind : '+');
        c.style.left = `${endOf(a) * pps}px`;
        if (tr) c.style.width = `${Math.max(18, tr.dur * pps)}px`;
        c.title = tr ? `${TR_NAME[tr.kind] || tr.kind}, ${tr.dur.toFixed(2).replace('.', ',')} s · cliquer pour changer` : 'Ajouter une transition';
        c.dataset.after = a.id;
        c.onpointerdown = e => e.stopPropagation();
        c.onclick = e => transitionMenu(e, a.id);
        line.append(c);
      }
    }
    line.onpointerdown = e => { if (e.target === line) emptyClick(e); };
    line.oncontextmenu = e => { if (e.target === line) emptyMenu(e, row); };
  }

  function renderARow(line, row, pps, ri) {
    const color = laneColor(row.lane, ri);
    // Éléments sons (Musique, Sons) ou pistes des clips.
    const segs = [];
    if (row.track) {
      for (const it of M.m.items.filter(x => x.track === row.track)) segs.push({ it, j: 0, own: true });
    } else {
      for (const it of M.m.items) {
        if (it.kind === 'audio' || it.kind === 'text' || it.kind === 'image') continue;
        const j = sourceLanes(srcOf(it.source)).indexOf(row.lane);
        if (j >= 0) segs.push({ it, j, own: false });
      }
    }
    for (const { it, j, own } of segs) {
      const d = el('div', 'maseg' + (M.sel.has(it.id) ? ' sel' : '') + (own ? ' own' : ''));
      d.style.left = `${it.start * pps}px`;
      d.style.width = `${Math.max(3, lenOf(it) * pps)}px`;
      d.style.setProperty('--c', color);
      d.dataset.id = it.id;
      d.dataset.j = j;
      const cv = el('canvas');
      d.append(cv);
      if (own) d.append(el('span', 'lab', itemLabel(it)));
      // Passages muets.
      const tm = it.tracks[j] || { mutes: [] };
      for (const mu of tm.mutes) {
        const a = Math.max(mu.start, it.src_in), b = Math.min(mu.end, it.src_out);
        if (b - a < 0.01) continue;
        const z = el('div', 'mute');
        z.style.left = `${(a - it.src_in) * pps}px`;
        z.style.width = `${(b - a) * pps}px`;
        z.title = 'Son coupé · glisser pour déplacer, tirer un bord, clic droit pour réactiver';
        z.onpointerdown = e => dragMute(e, it, j, mu, z);
        z.oncontextmenu = e => ctxMenu(e, [{ head: 'Passage muet' }, { label: 'Réactiver le son ici', run: () => mutate(() => { tm.mutes = tm.mutes.filter(x => x !== mu); }) }]);
        d.append(z);
      }
      // Fondus (poignées en haut, à gauche et à droite).
      for (const side of ['in', 'out']) {
        const f = el('div', 'fade ' + side);
        const v = side === 'in' ? it.fade_in : it.fade_out;
        f.style.width = `${Math.max(0, v * pps)}px`;
        const grip = el('i', 'fgrip');
        grip.title = side === 'in' ? 'Fondu d\'entrée : glisser' : 'Fondu de sortie : glisser';
        grip.onpointerdown = e => dragFade(e, it, side);
        f.append(grip);
        d.append(f);
      }
      if (own) for (const side of ['l', 'r']) { const h = el('div', 'handle ' + side); h.onpointerdown = e => startTrim(e, it, side); d.append(h); }
      d.onpointerdown = e => audioSegDown(e, it, j, own, d);
      d.ondblclick = e => addEnvPoint(e, it, j, d);
      d.oncontextmenu = e => audioMenu(e, it, j, d);
      line.append(d);
    }
    line.onpointerdown = e => { if (e.target === line) emptyClick(e); };
    line.oncontextmenu = e => { if (e.target === line) emptyMenu(e, row); };
  }

  // Formes d'onde, volume appliqué, et enveloppe (ligne et points).
  function drawAllWaves() {
    if (!M) return;
    const dpr = window.devicePixelRatio || 1;
    for (const d of document.querySelectorAll('#me-rows .maseg')) {
      const it = M.m.items.find(x => x.id === d.dataset.id);
      if (!it) continue;
      const j = Number(d.dataset.j);
      const src = srcOf(it.source);
      const cv = d.querySelector('canvas');
      const W = Math.max(1, Math.round(d.clientWidth * dpr)), H = Math.max(1, Math.round(d.clientHeight * dpr));
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      const g = cv.getContext('2d');
      g.clearRect(0, 0, W, H);
      const peaks = M.waves.get(src?.id)?.[j];
      const color = getComputedStyle(d).getPropertyValue('--c') || '#4f9dff';
      g.fillStyle = color;
      const len = lenOf(it);
      for (let x = 0; x < W; x++) {
        const t0 = it.start + (x / W) * len, t1 = it.start + ((x + 1) / W) * len;
        const vol = Math.min(2, volumeAtRaw(it, j, (t0 + t1) / 2, src));
        let m = 0;
        if (peaks) for (let k = Math.floor(mediaT(it, t0) * 50); k <= Math.floor(mediaT(it, t1) * 50) && k < peaks.length; k++) if (peaks[k] > m) m = peaks[k];
        else m = 40;
        const h = Math.max(1, Math.min(1, (m / 255) * vol) * (H - 4));
        g.globalAlpha = vol < 0.01 ? 0.2 : 0.85;
        g.fillRect(x, (H - h) / 2, 1, h);
      }
      g.globalAlpha = 1;
      // Enveloppe : ligne blanche (100 % = un tiers depuis le haut, 0 en bas).
      const tm = it.tracks[j];
      const yOf = v => H - 2 * dpr - (clamp(v, 0, 3) / 3) * (H - 4 * dpr) * 1.0;
      g.strokeStyle = 'rgba(255,255,255,.85)';
      g.lineWidth = 1.2 * dpr;
      g.beginPath();
      for (let x = 0; x <= W; x += 2) {
        const u = it.src_in + (x / W) * len;
        const y = yOf(envAt(tm?.env, u) * (tm?.gain ?? 1) * it.gain * 1.5);
        if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
      d.querySelectorAll('.envpt').forEach(n => n.remove());
      for (const k of tm?.env || []) {
        if (k.t < it.src_in || k.t > it.src_out) continue;
        const p = el('i', 'envpt');
        p.style.left = `${((k.t - it.src_in) / len) * 100}%`;
        p.style.top = `${yOf(k.v * (tm.gain ?? 1) * it.gain * 1.5) / dpr}px`;
        p.title = `Volume ${Math.round(k.v * 100)} % · glisser · clic droit pour supprimer`;
        p.onpointerdown = e => dragEnvPoint(e, it, j, k, d);
        p.oncontextmenu = e => ctxMenu(e, [{ head: `Point de volume ${Math.round(k.v * 100)} %` }, { label: 'Supprimer ce point', danger: true, run: () => mutate(() => { tm.env = tm.env.filter(x => x !== k); }) }]);
        d.append(p);
      }
    }
  }
  // Volume sans plafond (pour l'affichage).
  function volumeAtRaw(it, j, t, src) {
    const lanes = sourceLanes(src);
    const laneName = it.kind === 'audio' ? laneOfAudioItem(it) : lanes[j];
    const lane = M.m.lanes.find(l => l.name === laneName);
    if (lane?.mute) return 0;
    const tm = it.tracks[j] || { gain: 1, env: [], mutes: [] };
    const u = mediaT(it, t);
    if (tm.mutes.some(m => u >= m.start && u < m.end)) return 0;
    let v = it.gain * tm.gain * (lane?.volume ?? 1) * envAt(tm.env, u);
    const local = t - it.start, len = lenOf(it);
    if (it.fade_in > 0.01 && local < it.fade_in) v *= local / it.fade_in;
    if (it.fade_out > 0.01 && len - local < it.fade_out) v *= Math.max(0, len - local) / it.fade_out;
    return v;
  }

  function paintPlayhead() {
    if (!M) return;
    $('#me-playhead').style.left = `${M.t * M.pps}px`;
    // La tête de lecture reste visible pendant la lecture.
    if (M.playing) {
      const sc = $('#me-tl-scroll');
      const x = M.t * M.pps;
      if (x > sc.scrollLeft + sc.clientWidth - 40) sc.scrollLeft = x - 80;
    }
  }

  // ── Magnétisme : bords des autres éléments, tête de lecture, début.
  function snapTime(t, exclude, extra = []) {
    if (!M.snap) return t;
    const tol = 8 / M.pps;
    let best = t, bd = tol;
    const cands = [0, M.t, ...extra];
    for (const it of M.m.items) {
      if (exclude.has(it.id)) continue;
      cands.push(it.start, endOf(it));
    }
    for (const c of cands) { const d = Math.abs(c - t); if (d < bd) { bd = d; best = c; } }
    return best;
  }

  function selectedItem() {
    if (M.sel.size !== 1) return null;
    return M.m.items.find(it => M.sel.has(it.id)) || null;
  }
  function selectOnly(id) {
    M.sel = new Set(id ? [id] : []);
    for (const n of document.querySelectorAll('#me-rows .mitem, #me-rows .maseg')) n.classList.toggle('sel', M.sel.has(n.dataset.id));
    renderInspector();
  }
  function toggleSel(id) {
    if (M.sel.has(id)) M.sel.delete(id); else M.sel.add(id);
    for (const n of document.querySelectorAll('#me-rows .mitem, #me-rows .maseg')) n.classList.toggle('sel', M.sel.has(n.dataset.id));
    renderInspector();
  }
  function emptyClick(e) {
    if (e.button !== 0) return;
    pausePlay();
    const r = $('#me-rows').getBoundingClientRect();
    const at = ev => seekTo(Math.max(0, (ev.clientX - r.left) / M.pps));
    at(e);
    if (!e.ctrlKey) selectOnly(null);
    drag(e, at);
  }
  // Ligne de la timeline sous la souris.
  function rowAt(clientY) {
    for (const line of document.querySelectorAll('#me-rows .mrow')) {
      const r = line.getBoundingClientRect();
      if (clientY >= r.top && clientY < r.bottom) return line;
    }
    return null;
  }
  // Déplacement par glisser-déposer (plusieurs éléments si sélectionnés), vers une autre piste vidéo.
  function startMove(e, it) {
    if (e.button !== 0 || e.target.classList.contains('handle') || e.target.classList.contains('kf')) return;
    e.stopPropagation();
    pausePlay();
    if (e.ctrlKey || e.metaKey) { toggleSel(it.id); return; }
    if (!M.sel.has(it.id)) selectOnly(it.id);
    const moving = M.m.items.filter(x => M.sel.has(x.id));
    const starts = new Map(moving.map(x => [x.id, x.start]));
    const ex = new Set(moving.map(x => x.id));
    const x0 = e.clientX;
    let pushed = false, dropTrack = null;
    drag(e, ev => {
      if (!pushed) { if (Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - e.clientY) < 6) return; snapshot(); pushed = true; }
      let dt = (ev.clientX - x0) / M.pps;
      // Magnétisme sur le bord gauche ou droit de l'élément saisi.
      const s0 = starts.get(it.id);
      const sL = snapTime(s0 + dt, ex), sR = snapTime(s0 + dt + lenOf(it), ex) - lenOf(it);
      if (sL !== s0 + dt) dt = sL - s0; else if (sR !== s0 + dt) dt = sR - s0;
      dt = Math.max(dt, -Math.min(...moving.map(x => starts.get(x.id))));
      for (const x of moving) x.start = starts.get(x.id) + dt;
      // Changement de piste : un seul élément, vers une autre piste du même genre.
      const line = rowAt(ev.clientY);
      dropTrack = null;
      if (moving.length === 1 && line?.dataset.track) {
        const tr = line.dataset.track;
        const okV = isVisual(it) && tr[0] === 'V' && !(it.kind === 'text' && tr === 'V1');
        const okA = it.track.startsWith('A:') && tr.startsWith('A:');
        if ((okV || okA) && tr !== it.track) dropTrack = tr;
      }
      for (const n of document.querySelectorAll('#me-rows .mrow')) n.classList.toggle('drop', !!dropTrack && n.dataset.track === dropTrack);
      for (const x of moving) {
        const n = document.querySelector(`#me-rows .mitem[data-id="${x.id}"]`);
        if (n) n.style.left = `${x.start * M.pps}px`;
        for (const s of document.querySelectorAll(`#me-rows .maseg[data-id="${x.id}"]`)) s.style.left = `${x.start * M.pps}px`;
      }
    }, () => {
      if (!pushed) { seekIfOutside(it); return; }
      if (dropTrack) it.track = dropTrack;
      for (const x of moving) resolveOverlap(x);
      changed();
    });
  }
  function seekIfOutside(it) {
    if (M.t < it.start || M.t >= endOf(it)) seekTo(it.start);
  }
  // Après un déplacement : pas de chevauchement sur une même piste. En V1, les morceaux
  // suivants sont poussés ; sur les autres pistes, l'élément monte d'une piste.
  function resolveOverlap(it) {
    const same = () => M.m.items.filter(x => x !== it && x.track === it.track && x.start < endOf(it) - 0.01 && endOf(x) > it.start + 0.01);
    if (!same().length) return;
    if (it.track === 'V1') {
      const hit = same().sort((a, b) => a.start - b.start)[0];
      // Déposé sur la première moitié d'un morceau : avant lui ; sinon après.
      if (it.start < hit.start + lenOf(hit) / 2) it.start = Math.min(it.start, hit.start);
      else it.start = endOf(hit);
      const shift = endOf(it) - Math.min(...M.m.items.filter(x => x !== it && x.track === 'V1' && endOf(x) > it.start + 0.01).map(x => x.start));
      if (shift > 0) for (const x of M.m.items) if (x !== it && x.track === 'V1' && x.start >= it.start - 0.01 - (x === hit && it.start === hit.start ? 0 : 0)) x.start += shift;
      return;
    }
    if (it.track.startsWith('A:')) {
      const hit = same().sort((a, b) => a.start - b.start)[0];
      it.start = endOf(hit);
      return resolveOverlap(it);
    }
    let n = vnum(it.track) + 1;
    while (n < 20) {
      it.track = `V${n}`;
      if (!same().length) return;
      n++;
    }
  }
  // Rognage d'un bord : limites du média et voisins sur la piste.
  function startTrim(e, it, side) {
    if (e.button !== 0) return;
    e.stopPropagation();
    pausePlay();
    selectOnly(it.id);
    const src = srcOf(it.source);
    const unlimited = !src || src.kind === 'image' || it.kind === 'text';
    const s0 = it.start, a0 = it.src_in, b0 = it.src_out;
    const others = M.m.items.filter(x => x !== it && x.track === it.track);
    const prevEnd = Math.max(0, ...others.filter(x => endOf(x) <= s0 + 0.01).map(endOf));
    const nextStart = Math.min(1e9, ...others.filter(x => x.start >= s0 + (b0 - a0) - 0.01).map(x => x.start));
    const x0 = e.clientX;
    let pushed = false;
    drag(e, ev => {
      if (!pushed) { if (Math.abs(ev.clientX - x0) < 2) return; snapshot(); pushed = true; }
      let d = (ev.clientX - x0) / M.pps;
      if (side === 'l') {
        let ns = snapTime(s0 + d, new Set([it.id]));
        d = ns - s0;
        d = Math.max(d, prevEnd - s0, unlimited ? -1e9 : -a0);
        d = Math.min(d, b0 - a0 - 0.1);
        it.start = s0 + d;
        it.src_in = unlimited && it.kind !== 'clip' && it.kind !== 'video' ? 0 : a0 + d;
        if (unlimited) it.src_out = it.src_in + (b0 - a0 - d);
      } else {
        let ne = snapTime(s0 + (b0 - a0) + d, new Set([it.id]));
        d = ne - (s0 + (b0 - a0));
        d = Math.min(d, nextStart - (s0 + b0 - a0), unlimited ? 1e9 : (src.duration || 1e9) - b0);
        d = Math.max(d, -(b0 - a0 - 0.1));
        it.src_out = b0 + d;
      }
      renderTimeline();
      seekTo(side === 'l' ? it.start : endOf(it) - 0.03);
    }, () => { if (pushed) changed(); });
  }
  function dragKey(e, it, k) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const t0 = k.t, x0 = e.clientX;
    let pushed = false;
    drag(e, ev => {
      if (!pushed) { if (Math.abs(ev.clientX - x0) < 2) return; snapshot(); pushed = true; }
      k.t = clamp(t0 + (ev.clientX - x0) / M.pps, it.src_in, it.src_out);
      seekTo(it.start + k.t - it.src_in);
      renderTimeline();
    }, () => { if (pushed) changed(); else seekTo(it.start + k.t - it.src_in); });
  }
  function dragMute(e, it, j, mu, z) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const r = z.getBoundingClientRect();
    const mode = e.clientX - r.left < 6 ? 'l' : r.right - e.clientX < 6 ? 'r' : 'm';
    const a0 = mu.start, b0 = mu.end, x0 = e.clientX;
    let pushed = false;
    drag(e, ev => {
      if (!pushed) { if (Math.abs(ev.clientX - x0) < 2) return; snapshot(); pushed = true; }
      const d = (ev.clientX - x0) / M.pps;
      if (mode === 'l') mu.start = clamp(a0 + d, 0, b0 - 0.1);
      else if (mode === 'r') mu.end = Math.max(a0 + 0.1, b0 + d);
      else { mu.start = Math.max(0, a0 + d); mu.end = mu.start + (b0 - a0); }
      z.style.left = `${(Math.max(mu.start, it.src_in) - it.src_in) * M.pps}px`;
      z.style.width = `${(Math.min(mu.end, it.src_out) - Math.max(mu.start, it.src_in)) * M.pps}px`;
    }, () => { if (pushed) changed(); });
  }
  function dragFade(e, it, side) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const v0 = side === 'in' ? it.fade_in : it.fade_out, x0 = e.clientX;
    let pushed = false;
    drag(e, ev => {
      if (!pushed) { snapshot(); pushed = true; }
      const d = (ev.clientX - x0) / M.pps * (side === 'in' ? 1 : -1);
      const v = clamp(v0 + d, 0, lenOf(it) / 2);
      if (side === 'in') it.fade_in = v; else it.fade_out = v;
      renderTimeline();
    }, () => { if (pushed) changed(); });
  }
  function audioSegDown(e, it, j, own, d) {
    if (e.button !== 0 || e.target.closest('.mute, .fade, .envpt, .handle')) return;
    if (own) { startMove(e, it); return; }
    e.stopPropagation();
    pausePlay();
    if (e.ctrlKey || e.metaKey) { toggleSel(it.id); return; }
    selectOnly(it.id);
    const r = $('#me-rows').getBoundingClientRect();
    const at = ev => seekTo(Math.max(0, (ev.clientX - r.left) / M.pps));
    at(e);
    drag(e, at);
  }
  // Points d'enveloppe : double-clic pour en ajouter, glisser pour régler.
  function envFromY(d, clientY, it, tm) {
    const r = d.getBoundingClientRect();
    const v = ((r.bottom - 2 - clientY) / Math.max(1, r.height - 4)) * 3 / 1.5;
    return clamp(v / Math.max(1e-3, (tm.gain ?? 1) * it.gain), 0, 4);
  }
  function addEnvPoint(e, it, j, d) {
    if (e.target.closest('.mute, .fade, .envpt')) return;
    const r = d.getBoundingClientRect();
    const u = it.src_in + ((e.clientX - r.left) / r.width) * lenOf(it);
    const tm = it.tracks[j];
    mutate(() => {
      if (!tm.env.length) tm.env.push({ t: it.src_in, v: 1 }, { t: it.src_out, v: 1 });
      tm.env.push({ t: u, v: envFromY(d, e.clientY, it, tm) });
      tm.env.sort((a, b) => a.t - b.t);
    });
  }
  function dragEnvPoint(e, it, j, k, d) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const tm = it.tracks[j];
    const r = d.getBoundingClientRect();
    let pushed = false;
    drag(e, ev => {
      if (!pushed) { snapshot(); pushed = true; }
      k.t = clamp(it.src_in + ((ev.clientX - r.left) / r.width) * lenOf(it), it.src_in, it.src_out);
      k.v = envFromY(d, ev.clientY, it, tm);
      tm.env.sort((a, b) => a.t - b.t);
      drawAllWaves();
    }, () => { if (pushed) changed(); });
  }

  // ── Menus contextuels
  function itemMenu(e, it) {
    if (!M.sel.has(it.id)) selectOnly(it.id);
    const t = clamp((e.clientX - $('#me-rows').getBoundingClientRect().left) / M.pps, it.start, endOf(it));
    const src = srcOf(it.source);
    ctxMenu(e, [
      { head: itemLabel(it) },
      { label: 'Couper ici', key: prettyKey(montageKeys().split), run: () => { seekTo(t); splitAt(t, [it]); } },
      { label: 'Dupliquer à la tête de lecture', run: () => duplicate([it], M.t) },
      it.track === 'V1' && { label: 'Transition à la fin…', run: () => transitionMenu(ptOf(e), it.id) },
      isVisual(it) && { label: 'Point-clé ici', key: prettyKey(montageKeys().key), run: () => { seekTo(t); addKey(it); } },
      it.keys.length && { label: 'Effacer les points-clés', run: () => mutate(() => { it.keys = []; }) },
      src && src.kind !== 'image' && it.kind !== 'audio' && { label: 'Suivre un objet à partir d\'ici…', run: () => { seekTo(t); startTrackDraw(it); } },
      src && M.missing.has(src.id) && { label: 'Retrouver le fichier…', run: () => relink(src) },
      { sep: true },
      { label: 'Supprimer et refermer le trou', key: prettyKey(montageKeys().ripple), danger: true, run: () => deleteSel(true) },
      { label: 'Retirer (laisser le trou)', key: prettyKey(montageKeys().lift), danger: true, run: () => deleteSel(false) },
    ]);
  }
  function audioMenu(e, it, j, d) {
    const r = d.getBoundingClientRect();
    const u = it.src_in + ((e.clientX - r.left) / r.width) * lenOf(it);
    const t = it.start + (u - it.src_in);
    const src = srcOf(it.source);
    const lane = it.kind === 'audio' ? laneOfAudioItem(it) : sourceLanes(src)[j];
    const tm = it.tracks[j];
    if (!M.sel.has(it.id)) selectOnly(it.id);
    ctxMenu(e, [
      { head: `${lane} · ${itemLabel(it)} · ${fmt(t)}` },
      { label: `Baisser « ${lane} » ici pendant 3 s`, run: () => mutate(() => duckEnv(tm, u, Math.min(u + 3, it.src_out), 0.3)) },
      { label: `Couper le son de « ${lane} » ici (2 s)`, run: () => mutate(() => { tm.mutes.push({ start: u, end: Math.min(u + 2, it.src_out) }); }) },
      { label: 'Ajouter un point de volume ici', run: () => mutate(() => { if (!tm.env.length) tm.env.push({ t: it.src_in, v: 1 }, { t: it.src_out, v: 1 }); tm.env.push({ t: u, v: envAt(tm.env, u) }); tm.env.sort((a, b) => a.t - b.t); }) },
      tm.env.length && { label: 'Effacer l\'enveloppe de volume', run: () => mutate(() => { tm.env = []; }) },
      tm.mutes.length && { label: 'Réactiver tout le son de cette piste', run: () => mutate(() => { tm.mutes = []; }) },
      { sep: 'Fondus du morceau' },
      { label: 'Fondu d\'entrée 0,5 s', on: Math.abs(it.fade_in - 0.5) < 0.01, run: () => mutate(() => { it.fade_in = Math.min(0.5, lenOf(it) / 2); }) },
      { label: 'Fondu de sortie 0,5 s', on: Math.abs(it.fade_out - 0.5) < 0.01, run: () => mutate(() => { it.fade_out = Math.min(0.5, lenOf(it) / 2); }) },
      (it.fade_in || it.fade_out) && { label: 'Sans fondus', run: () => mutate(() => { it.fade_in = 0; it.fade_out = 0; }) },
    ]);
  }
  // Baisse une enveloppe de a à b (rampes de 0,15 s), sans toucher au reste.
  function duckEnv(tm, a, b, v) {
    const base = u => envAt(tm.env, u);
    const before = base(a - 0.15), after = base(b + 0.15);
    tm.env = tm.env.filter(k => k.t < a - 0.15 || k.t > b + 0.15);
    tm.env.push({ t: Math.max(0, a - 0.15), v: before }, { t: a, v }, { t: b, v }, { t: b + 0.15, v: after });
    tm.env.sort((x, y) => x.t - y.t);
  }
  function emptyMenu(e, row) {
    const t = Math.max(0, (e.clientX - $('#me-rows').getBoundingClientRect().left) / M.pps);
    seekTo(t);
    const items = [{ head: `${row.track || row.lane} · ${fmt(t)}` }];
    if (row.kind === 'v') {
      items.push({ label: 'Ajouter des clips ici…', run: () => addClips() });
      items.push({ label: 'Ajouter une vidéo ou une image ici…', run: () => addMedia(row.track === 'V1' ? 'V1' : row.track) });
      items.push({ label: 'Ajouter un texte ici', run: () => addText(row.track === 'V1' ? null : row.track) });
    } else if (row.track) {
      items.push({ label: row.lane === 'Musique' ? 'Ajouter une musique ici…' : 'Ajouter un son ici…', run: () => addAudio(row.track) });
    }
    ctxMenu(e, items);
  }
  function transitionMenu(ev, afterId) {
    const tr = M.m.transitions.find(x => x.after === afterId);
    const set = patch => mutate(() => {
      let x = M.m.transitions.find(y => y.after === afterId);
      if (!x) { x = { after: afterId, kind: 'fade', dur: 0.5 }; M.m.transitions.push(x); }
      Object.assign(x, patch);
    });
    ctxMenu(ev, [
      { head: 'Transition' },
      ...TRANSITIONS.map(([k, label]) => ({ label, on: tr?.kind === k, run: () => set({ kind: k }) })),
      { sep: 'Durée' },
      ...[0.25, 0.5, 1, 1.5].map(d => ({ label: `${String(d).replace('.', ',')} s`, on: tr && Math.abs(tr.dur - d) < 0.01, run: () => set({ dur: d }) })),
      tr && { sep: true },
      tr && { label: 'Retirer la transition', danger: true, run: () => mutate(() => { M.m.transitions = M.m.transitions.filter(x => x.after !== afterId); }) },
    ]);
  }
  // Palette : glisser une transition sur une coupe de V1.
  function buildTransPalette() {
    const pal = $('#me-trans');
    pal.textContent = '';
    for (const [k, label] of TRANSITIONS) {
      const b = el('button', 'trchip', label);
      b.title = `${label} : glisser entre deux morceaux de V1`;
      b.onpointerdown = e => {
        if (e.button !== 0) return;
        const ghost = el('div', 'trghost', label);
        document.body.append(ghost);
        const move = ev => {
          ghost.style.left = `${ev.clientX + 8}px`;
          ghost.style.top = `${ev.clientY + 8}px`;
          for (const c of document.querySelectorAll('#me-rows .cut')) {
            const r = c.getBoundingClientRect();
            c.classList.toggle('hot', Math.abs(ev.clientX - (r.left + r.width / 2)) < 30 && Math.abs(ev.clientY - (r.top + r.height / 2)) < 40);
          }
        };
        move(e);
        drag(e, move, () => {
          ghost.remove();
          const hot = document.querySelector('#me-rows .cut.hot');
          if (hot) {
            const after = hot.dataset.after;
            mutate(() => {
              M.m.transitions = M.m.transitions.filter(x => x.after !== after);
              M.m.transitions.push({ after, kind: k, dur: 0.5 });
            });
          } else {
            // Sans dépôt : sur la coupe à la fin du morceau choisi.
            const it = selectedItem();
            if (it?.track === 'V1' && v1Items().some(b2 => Math.abs(b2.start - endOf(it)) < 0.02)) {
              mutate(() => { M.m.transitions = M.m.transitions.filter(x => x.after !== it.id); M.m.transitions.push({ after: it.id, kind: k, dur: 0.5 }); });
            } else toast('Glissez la transition sur une coupe entre deux morceaux de V1.');
          }
        });
      };
      pal.append(b);
    }
  }

  // ── Outils
  // Lame : coupe à t les éléments choisis, ou tous ceux sous la tête de lecture.
  function splitAt(t, only) {
    const list = (only || (M.sel.size ? M.m.items.filter(it => M.sel.has(it.id)) : M.m.items)).filter(it => t > it.start + 0.05 && t < endOf(it) - 0.05);
    if (!list.length) { toast('Placez la tête de lecture à l\'intérieur d\'un morceau.'); return; }
    mutate(() => {
      for (const it of list) {
        const b = JSON.parse(JSON.stringify(it));
        b.id = newId('i');
        const u = mediaT(it, t);
        it.src_out = u;
        b.start = t;
        b.src_in = u;
        if (it.kind === 'image' || it.kind === 'text') { b.src_in = 0; b.src_out = lenOf(it) === 0 ? 0 : b.src_out - u; it.src_out = u; }
        // La transition éventuelle passe au second morceau ; les fondus se partagent.
        for (const tr of M.m.transitions) if (tr.after === it.id) tr.after = b.id;
        it.fade_out = 0;
        b.fade_in = 0;
        M.m.items.push(b);
      }
    });
  }
  function deleteSel(ripple) {
    const list = M.m.items.filter(it => M.sel.has(it.id));
    if (!list.length) { toast('Cliquez d\'abord un élément de la timeline.'); return; }
    pausePlay();
    mutate(() => {
      for (const it of list.sort((a, b) => b.start - a.start)) {
        M.m.items = M.m.items.filter(x => x !== it);
        if (ripple) for (const x of M.m.items) if (x.track === it.track && x.start >= endOf(it) - 0.01) x.start -= lenOf(it);
      }
      M.sel.clear();
    });
  }
  function duplicate(list, at) {
    if (!list.length) return;
    mutate(() => {
      const first = Math.min(...list.map(x => x.start));
      for (const it of list) {
        const c = JSON.parse(JSON.stringify(it));
        c.id = newId('i');
        c.start = at + (it.start - first);
        M.m.items.push(c);
        resolveOverlap(c);
      }
    });
  }
  function addKey(it) {
    it = it || selectedItem();
    if (!it || !isVisual(it)) { toast('Choisissez un clip ou un calque.'); return; }
    if (M.t < it.start || M.t > endOf(it)) { toast('Placez la tête de lecture sur l\'élément.'); return; }
    const u = mediaT(it, M.t);
    mutate(() => {
      if (!it.keys.length) it.keys.push({ t: u, ...it.tf, ease: 'inout' });
      else setProp(it, u, {});
    });
  }
  // Coupe précédente / suivante (bords des éléments).
  function jumpEdit(dir) {
    const ts = [0, ...M.m.items.flatMap(it => [it.start, endOf(it)])].sort((a, b) => a - b);
    const t = dir < 0 ? [...ts].reverse().find(x => x < M.t - 0.01) : ts.find(x => x > M.t + 0.01);
    if (t != null) seekTo(t);
  }

  // ── Ajouts
  // Insère des éléments de V1 à t : coupe le morceau sous t et décale la suite.
  function insertV1(items, t) {
    const under = v1Items().find(it => t > it.start + 0.05 && t < endOf(it) - 0.05);
    if (under) splitAtRaw(under, t);
    const total = items.reduce((a, it) => a + lenOf(it), 0);
    for (const x of M.m.items) if (x.track === 'V1' && x.start >= t - 0.01) x.start += total;
    let at = t;
    for (const it of items) { it.start = at; at += lenOf(it); M.m.items.push(it); }
  }
  function splitAtRaw(it, t) {
    const b = JSON.parse(JSON.stringify(it));
    b.id = newId('i');
    const u = mediaT(it, t);
    it.src_out = u;
    b.start = t;
    b.src_in = u;
    for (const tr of M.m.transitions) if (tr.after === it.id) tr.after = b.id;
    M.m.items.push(b);
  }
  async function mediaSource(path) {
    const known = M.m.sources.find(s => s.path === path);
    if (known) return known;
    const r = await invoke('montage_media', { path });
    const s = r.source;
    s.id = newId('s');
    M.m.sources.push(s);
    loadWaves(s);
    if (s.kind === 'image') await loadImage(path).catch(() => {});
    return s;
  }
  function itemFor(src, track, start) {
    const n = sourceLanes(src).length;
    const it = {
      id: newId('i'), kind: src.kind === 'clip' ? 'clip' : src.kind, track, source: src.id, start,
      src_in: 0, src_out: src.kind === 'image' ? 4 : src.duration || 4, gain: 1,
      tracks: Array.from({ length: n }, () => ({ gain: 1, env: [], mutes: [] })),
      fade_in: 0, fade_out: 0, tf: { x: 0.5, y: 0.5, s: 1, r: 0, o: 1 }, keys: [], w: 0.3, follow: [],
    };
    // Calque : taille raisonnable, hors des zones sûres en 9:16.
    if (track !== 'V1' && M.m.format === '9:16') it.tf.y = 0.3;
    return it;
  }
  function freeVTrack(t0, t1) {
    for (let n = 2; n < 20; n++) {
      const tr = `V${n}`;
      if (!M.m.items.some(x => x.track === tr && x.start < t1 && endOf(x) > t0)) return tr;
    }
    return 'V20';
  }
  async function addClips() {
    openPicker([], async paths => {
      if (!paths.length) return;
      const srcs = [];
      for (const p of paths) { try { srcs.push(await mediaSource(p)); } catch (e) { fail(e); } }
      if (!srcs.length) return;
      mutate(() => insertV1(srcs.map(s => itemFor(s, 'V1', 0)), M.t));
    }, 'Cliquez les clips dans l\'ordre voulu ; ils seront insérés à la tête de lecture.');
  }
  async function addMedia(track) {
    const path = await dialog.open({ multiple: false, filters: [{ name: 'Vidéo ou image', extensions: ['mp4', 'mkv', 'mov', 'webm', 'avi', 'png', 'jpg', 'jpeg', 'gif', 'webp'] }] });
    if (!path) return;
    let src;
    try { src = await mediaSource(path); } catch (e) { fail(e); return; }
    if (src.kind === 'audio') { toast('Ce fichier n\'a pas d\'image : ajouté comme son.'); return addAudioSrc(src, 'A:Sons'); }
    mutate(() => {
      if (track === 'V1') insertV1([itemFor(src, 'V1', 0)], M.t);
      else {
        const it = itemFor(src, 'V2', M.t);
        it.track = track && track !== 'V1' ? track : freeVTrack(M.t, M.t + lenOf(it));
        M.m.items.push(it);
        resolveOverlap(it);
        M.sel = new Set([it.id]);
      }
    });
  }
  async function addAudio(track) {
    const path = await dialog.open({ multiple: false, filters: [{ name: 'Son', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'] }] });
    if (!path) return;
    let src;
    try { src = await mediaSource(path); } catch (e) { fail(e); return; }
    addAudioSrc(src, track);
  }
  function addAudioSrc(src, track) {
    mutate(() => {
      const it = itemFor(src, track, track === 'A:Musique' ? 0 : M.t);
      it.kind = 'audio';
      if (!it.tracks.length) it.tracks.push({ gain: 1, env: [], mutes: [] });
      if (track === 'A:Musique') {
        // Musique de fond : sur toute la durée du montage, un peu plus bas, avec fondus.
        it.src_out = Math.min(src.duration || 60, Math.max(5, duration()));
        it.gain = 0.35;
        it.fade_in = 0.5;
        it.fade_out = 1.5;
      }
      M.m.items.push(it);
      resolveOverlap(it);
      M.sel = new Set([it.id]);
    });
    if (track === 'A:Musique' && !M.m.items.some(it => it.kind !== 'audio' && sourceLanes(srcOf(it.source)).some(isVoiceLane))) {
      toast('Aucune piste Vocal ou Micro : la musique ne sera pas atténuée.');
    }
  }
  function addText(track) {
    const t0 = M.t;
    mutate(() => {
      const st = { ...CT.DEFAULT_STYLE };
      const it = {
        id: newId('i'), kind: 'text', track: 'V2', source: '', start: t0, src_in: 0, src_out: 3, gain: 1, tracks: [],
        fade_in: 0, fade_out: 0, tf: { x: 0.5, y: M.m.format === '9:16' ? 0.2 : 0.15, s: 1, r: 0, o: 1 }, keys: [], w: 0.3, follow: [],
        text: 'Texte', style: st,
      };
      it.track = track && track !== 'V1' ? track : freeVTrack(t0, t0 + 3);
      M.m.items.push(it);
      resolveOverlap(it);
      M.sel = new Set([it.id]);
    });
    const ta = $('#me-insp-body textarea');
    if (ta) { ta.focus(); ta.select(); }
  }
  $('#me-add-clip').onclick = () => addClips();
  $('#me-add-media').onclick = () => addMedia(null);
  $('#me-add-text').onclick = () => addText(null);
  $('#me-add-music').onclick = () => addAudio('A:Musique');
  $('#me-add-sound').onclick = () => addAudio('A:Sons');
  $('#me-split').onclick = () => splitAt(M.t);
  $('#me-ripple').onclick = () => deleteSel(true);
  $('#me-lift').onclick = () => deleteSel(false);
  $('#me-undo').onclick = () => undo();
  $('#me-redo').onclick = () => redo();
  $('#me-snap').onclick = () => toggleSnap();
  function toggleSnap() {
    M.snap = !M.snap;
    $('#me-snap').classList.toggle('on', M.snap);
    setConfig({ montage_snap: M.snap });
    toast(M.snap ? 'Magnétisme activé.' : 'Magnétisme désactivé.');
  }

  // ── Choix de clips de la bibliothèque (ordre des clics).
  function openPicker(initial, done, note) {
    let picked = initial.slice();
    const grid = $('#me-pick-grid');
    $('#me-pick-note').textContent = note;
    const paint = () => {
      grid.textContent = '';
      const q = fold($('#me-pick-search').value);
      for (const c of clips.filter(c => !q || fold([c.name, c.game].join(' ')).includes(q))) {
        const k = picked.indexOf(c.path);
        const card = el('button', 'pickcard' + (k >= 0 ? ' on' : ''));
        const th = el('div', 'thumb');
        if (c.thumb) th.style.backgroundImage = `url("${fileSrc(c.thumb)}")`;
        th.append(el('span', 'dur', fmt(c.duration, false)));
        if (k >= 0) th.append(el('span', 'pickno', String(k + 1)));
        card.append(th, el('span', 'nm', c.name));
        card.onclick = () => { if (k >= 0) picked.splice(k, 1); else picked.push(c.path); paint(); };
        grid.append(card);
      }
      $('#me-pick-go').disabled = !picked.length;
      $('#me-pick-go').textContent = picked.length > 1 ? `Ajouter ${picked.length} clips` : 'Ajouter';
    };
    $('#me-pick-search').value = '';
    $('#me-pick-search').oninput = paint;
    paint();
    $('#me-pick').hidden = false;
    $('#me-pick-go').onclick = () => { $('#me-pick').hidden = true; done(picked); };
    $('#me-pick-search').focus();
  }
  $('#me-pick').onclick = e => { if (e.target.id === 'me-pick' || e.target.closest('[data-close]')) $('#me-pick').hidden = true; };

  // ───────────────────────────── Format et mise en page ─────────────────────────────
  function paintFormat() {
    for (const b of $('#me-formats').children) b.classList.toggle('on', b.dataset.format === M.m.format);
    const [W, H] = canvasSize();
    const st = $('#me-stage');
    st.style.aspectRatio = `${W} / ${H}`;
    st.style.setProperty('--ar', W / H);
  }
  for (const b of $('#me-formats').children) {
    b.onclick = () => {
      if (!M || M.m.format === b.dataset.format) return;
      mutate(() => {
        M.m.format = b.dataset.format;
        // Mise en page par défaut du 9:16 : fond flouté, clip légèrement agrandi.
        if (M.m.format !== '16:9' && M.m.layout.zoom === 1) M.m.layout.zoom = 1.12;
      });
      paintFormat();
    };
  }
  // Position verticale automatique du clip (9:16, 4:5, 1:1) : il se décale pour laisser
  // voir les textes du haut (titre) et du bas (sous-titres), sans chevauchement.
  function autoLayout() {
    const lay = M.m.layout;
    if (!lay.auto || lay.mode !== 'blur') return;
    const [W, H] = canvasSize();
    const first = v1Items().map(it => srcOf(it.source)).find(s => s && s.width);
    if (!first) return;
    const sw = first.width, sh = first.height;
    if (Math.abs(sw / sh - W / H) / (W / H) < 0.02) { lay.offset = 0; return; }
    const k = Math.min(W / sw, H / sh) * clamp(lay.zoom, 0.5, 4);
    const ch = Math.min(sh * k, H) / H;
    let topLimit = 0, bottomLimit = 1;
    const c = document.createElement('canvas');
    c.width = 108; c.height = Math.round((108 * H) / W);
    const g = c.getContext('2d');
    for (const it of M.m.items.filter(x => x.kind === 'text')) {
      const t = it.start + Math.min(lenOf(it) / 2, 1);
      const o = textObj(it, t);
      o.style = { ...o.style, animIn: 'none', animOut: 'none' };
      const r = CT.drawText(g, c.width, c.height, o, t);
      if (!r) continue;
      const y0 = r.y / c.height, y1 = (r.y + r.h) / c.height;
      if ((y0 + y1) / 2 < 0.5) topLimit = Math.max(topLimit, y1 + 0.015);
      else bottomLimit = Math.min(bottomLimit, y0 - 0.015);
    }
    const center = (1 - ch) / 2;
    let top = center;
    if (top < topLimit) top = topLimit;
    if (top + ch > bottomLimit) top = bottomLimit - ch;
    if (top < topLimit) top = (topLimit + bottomLimit - ch) / 2; // pas la place : au milieu
    lay.offset = clamp(top, 0, 1 - ch) - center;
  }

  // Ce qui n'est pas exact dans l'aperçu, dit clairement.
  function paintApprox() {
    const notes = [];
    const over = M.m.items.some(it => it.gain > 1.001 || it.tracks.some(t => t.gain > 1.001 || t.env.some(k => k.v > 1.001))) || M.m.lanes.some(l => l.volume > 1.001);
    if (over) notes.push('volumes au-dessus de 100 % : entendus seulement à l\'export');
    if (M.m.duck.on && M.m.items.some(it => it.track === 'A:Musique')) notes.push('atténuation de la musique approchée');
    if (M.m.transitions.some(t => !['fade', 'fadeblack', 'fadewhite'].includes(t.kind))) notes.push('transitions proches du rendu final, pas identiques');
    const vertical = M.m.format !== '16:9' && M.m.layout.mode === 'blur';
    if (vertical) notes.push('flou du fond approché');
    const n = $('#me-approx');
    n.hidden = !notes.length;
    n.textContent = notes.length ? `Aperçu approché : ${notes.join(' · ')}.` : '';
  }

  // ───────────────────────────── Fichiers introuvables ─────────────────────────────
  function paintMissing() {
    const bar = $('#me-missing');
    bar.textContent = '';
    const list = M.m.sources.filter(s => M.missing.has(s.id));
    bar.hidden = !list.length;
    if (!list.length) return;
    bar.append(el('span', null, list.length > 1 ? `${list.length} fichiers sont introuvables (déplacés ou supprimés) : le montage est gardé, ils sont en rouge.` : `« ${baseName(list[0].path)} » est introuvable (déplacé ou supprimé) : le montage est gardé, il est en rouge.`));
    for (const s of list.slice(0, 4)) {
      const b = el('button', 'btn', `Retrouver ${baseName(s.path)}…`);
      b.onclick = () => relink(s);
      bar.append(b);
    }
  }
  // Retrouver un fichier : même nom dans les dossiers de clips, sinon choix à la main.
  async function relink(src) {
    const found = await invoke('montage_find', { name: baseName(src.path) }).catch(() => []);
    let path = null;
    if (found.length === 1) {
      const ok = await dialog.confirm(`Clipo a trouvé « ${baseName(src.path)} » ici :\n${found[0]}\n\nL'utiliser ?`, { title: 'Clipo', kind: 'info' });
      if (ok) path = found[0];
    }
    if (!path) {
      const ext = src.path.split('.').pop();
      path = await dialog.open({ multiple: false, title: `Où est « ${baseName(src.path)} » ?`, filters: [{ name: 'Média', extensions: [ext, 'mp4', 'mkv', 'mov', 'webm', 'png', 'jpg', 'gif', 'mp3', 'wav'] }] });
    }
    if (!path) return;
    mutate(() => {
      src.path = path;
      M.missing.delete(src.id);
    });
    for (const [k, v] of M.media) { const it = M.m.items.find(x => x.id === k); if (it?.source === src.id) { v.removeAttribute('src'); v.load(); M.media.delete(k); } }
    M.waves.delete(src.id);
    loadWaves(src);
    if (src.kind === 'image') loadImage(path).catch(() => {});
    paintMissing();
    toast('Fichier retrouvé.');
  }

  // ───────────────────────────── Inspecteur ─────────────────────────────
  function renderInspector() {
    if (!M) return;
    const body = $('#me-insp-body');
    body.textContent = '';
    const it = selectedItem();
    if (M.sel.size > 1) {
      $('#me-insp-title').textContent = `${M.sel.size} éléments`;
      body.append(el('p', 'note', 'Glissez-les ensemble sur la timeline, ou supprimez-les.'));
      return;
    }
    if (!it) { montagePanel(body); return; }
    const src = srcOf(it.source);
    $('#me-insp-title').textContent = { clip: 'Clip', video: 'Vidéo', image: 'Image', audio: it.track === 'A:Musique' ? 'Musique' : 'Son', text: 'Texte' }[it.kind] || 'Élément';
    let pushed = false;
    const edit = fn => {
      if (!pushed) { snapshot(); pushed = true; setTimeout(() => { pushed = false; }, 600); }
      fn();
      renderTimeline();
      scheduleSave();
      paintApprox();
    };
    if (src) body.append(el('div', 'insp-name', src.name));
    const timing = el('div', 'tworow');
    timing.append(numField('Début (s)', it.start, 0.1, v => edit(() => { it.start = Math.max(0, v); resolveOverlap(it); })),
      numField('Durée (s)', lenOf(it), 0.1, v => edit(() => {
        const max = src && src.kind !== 'image' && it.kind !== 'text' ? (src.duration || 1e9) - it.src_in : 1e9;
        it.src_out = it.src_in + clamp(v, 0.1, max);
      })));
    body.append(timing);
    if (it.kind === 'text') {
      const box = el('div');
      body.append(box);
      textInspector(box, it, fn => edit(() => { fn(); delete it.color; delete it.size; }));
    }
    // Son : morceau, pistes, fondus.
    const lanes = it.kind === 'audio' ? [laneOfAudioItem(it)] : sourceLanes(src);
    if (lanes.length) {
      const sec = section(body, 'Son', true);
      sec.append(rangeField('Volume du morceau', it.gain, 0, 2, 0.05, v => `${Math.round(v * 100)} %`, v => edit(() => { it.gain = v; })));
      if (it.kind !== 'audio') lanes.forEach((name, j) => {
        const tm = it.tracks[j];
        const f = rangeField(name, tm.gain, 0, 2, 0.05, v => `${Math.round(v * 100)} %`, v => edit(() => { tm.gain = v; }));
        f.style.setProperty('--c', laneColor(name, j));
        f.classList.add('lanef');
        sec.append(f);
      });
      sec.append(rangeField('Fondu d\'entrée', it.fade_in, 0, Math.min(5, lenOf(it) / 2), 0.05, v => `${v.toFixed(2).replace('.', ',')} s`, v => edit(() => { it.fade_in = v; })));
      sec.append(rangeField('Fondu de sortie', it.fade_out, 0, Math.min(5, lenOf(it) / 2), 0.05, v => `${v.toFixed(2).replace('.', ',')} s`, v => edit(() => { it.fade_out = v; })));
      sec.append(el('p', 'note', 'Volume par passage : double-clic sur une piste de la timeline pour poser un point, clic droit pour baisser 3 s ou couper un passage.'));
      if (it.kind === 'audio') {
        const sel = el('select');
        sel.append(new Option('Musique (atténuée sous les voix)', 'A:Musique'), new Option('Sons', 'A:Sons'));
        sel.value = it.track;
        sel.onchange = () => mutate(() => { it.track = sel.value; resolveOverlap(it); });
        sec.append(fieldRow('Piste', sel));
      }
    }
    if (isVisual(it)) transformPanel(body, it, edit);
    if (src && src.kind !== 'image' && src.kind !== 'audio') trackingPanel(body, it);
    if (it.kind === 'text' || it.kind === 'image' || (isVisual(it) && it.track !== 'V1')) followLayerPanel(body, it);
    const del = el('button', 'btn danger', 'Supprimer');
    del.onclick = () => deleteSel(true);
    body.append(del);
  }
  function section(body, title, open) {
    const d = el('details', 'stsec');
    d.open = !!open;
    d.append(el('summary', null, title));
    const inner = el('div', 'stbody');
    d.append(inner);
    body.append(d);
    return inner;
  }
  function fieldRow(label, input) {
    const f = el('label', 'field inline');
    f.append(el('span', null, label), input);
    return f;
  }
  function numField(label, value, step, onChange) {
    const f = el('label', 'field');
    const i = el('input');
    i.type = 'number'; i.step = step; i.value = value.toFixed(2);
    i.onchange = () => onChange(Number(i.value) || 0);
    f.append(el('span', null, label), i);
    return f;
  }
  function rangeField(label, value, min, max, step, show, onInput) {
    const f = el('label', 'field');
    const lab = el('span', null, `${label} : ${show(value)}`);
    const r = el('input');
    r.type = 'range'; r.min = min; r.max = max; r.step = step; r.value = value;
    r.oninput = () => { lab.textContent = `${label} : ${show(Number(r.value))}`; onInput(Number(r.value)); };
    f.append(lab, r);
    return f;
  }

  // Transformation : valeurs à la tête de lecture, points-clés, préréglages.
  function transformPanel(body, it, edit) {
    const sec = section(body, it.track === 'V1' ? 'Zoom et position' : 'Position, taille, rotation, opacité', true);
    const u = clamp(mediaT(it, M.t), it.src_in, it.src_out);
    const tf = tfAt(it, u);
    const atKey = it.keys.find(k => Math.abs(k.t - u) < 1 / 60);
    const info = el('p', 'note', it.keys.length ? (atKey ? '◆ Point-clé à cet instant : les réglages le modifient.' : 'Les réglages créent un point-clé à la tête de lecture.') : 'Sans point-clé : réglage fixe. « Point-clé ici » pour animer.');
    sec.append(info);
    const set = (p, v) => edit(() => setProp(it, u, { [p]: v }));
    if (it.track !== 'V1' && it.kind !== 'text') sec.append(rangeField('Largeur', it.w, 0.02, 1.5, 0.01, v => `${Math.round(v * 100)} %`, v => edit(() => { it.w = v; })));
    sec.append(rangeField('Horizontal', tf.x, -0.5, 1.5, 0.005, v => `${Math.round((v - 0.5) * 100)} %`, v => set('x', v)));
    sec.append(rangeField('Vertical', tf.y, -0.5, 1.5, 0.005, v => `${Math.round((v - 0.5) * 100)} %`, v => set('y', v)));
    sec.append(rangeField(it.track === 'V1' ? 'Zoom' : 'Échelle', tf.s, 0.1, 4, 0.01, v => `${Math.round(v * 100)} %`, v => set('s', v)));
    sec.append(rangeField('Rotation', tf.r, -180, 180, 1, v => `${Math.round(v)}°`, v => set('r', v)));
    if (it.track !== 'V1') sec.append(rangeField('Opacité', tf.o, 0, 1, 0.01, v => `${Math.round(v * 100)} %`, v => set('o', v)));
    const row = el('div', 'btnrow');
    const bk = el('button', 'btn small', '◆ Point-clé ici');
    bk.title = `Point-clé à la tête de lecture (${prettyKey(montageKeys().key)})`;
    bk.onclick = () => addKey(it);
    row.append(bk);
    if (atKey) {
      const sel = el('select');
      for (const [v, l] of EASES) sel.append(new Option(`Courbe : ${l}`, v));
      sel.value = atKey.ease || 'inout';
      sel.onchange = () => mutate(() => { atKey.ease = sel.value; });
      sel.title = 'Courbe d\'accélération vers le point-clé suivant';
      const bd = el('button', 'btn small ghost', 'Supprimer ce point');
      bd.onclick = () => mutate(() => { it.keys = it.keys.filter(k => k !== atKey); });
      row.append(sel, bd);
    }
    if (it.keys.length) {
      const bc = el('button', 'btn small ghost', `Effacer les ${it.keys.length} points`);
      bc.onclick = () => mutate(() => { it.keys = []; });
      row.append(bc);
    }
    sec.append(row);
    if (it.keys.length) {
      const nav = el('div', 'btnrow');
      const prev = el('button', 'btn small', '◀ Point précédent'), next = el('button', 'btn small', 'Point suivant ▶');
      prev.onclick = () => { const k = [...it.keys].reverse().find(k => k.t < u - 0.01); if (k) { seekTo(it.start + k.t - it.src_in); renderInspector(); } };
      next.onclick = () => { const k = it.keys.find(k => k.t > u + 0.01); if (k) { seekTo(it.start + k.t - it.src_in); renderInspector(); } };
      nav.append(prev, next);
      sec.append(nav);
    }
    const ps = section(body, 'Animations en un clic', true);
    const grid = el('div', 'presetgrid');
    const presets = [
      ['Zoom avant progressif', 'zoomin'], ['« Punch » zoom', 'punch'], ['Secousse', 'shake'],
      ['Apparition', 'appear'], ['Glissement', 'slide'],
    ];
    for (const [label, kind] of presets) {
      const b = el('button', 'btn small', label);
      b.onclick = () => applyPreset(it, kind);
      grid.append(b);
    }
    ps.append(grid, el('p', 'note', 'À partir de la tête de lecture (apparition et glissement : au début de l\'élément). Les points-clés créés restent modifiables.'));
  }
  // Préréglages d'animation : points-clés en temps du média.
  function applyPreset(it, kind) {
    const len = lenOf(it);
    const local = clamp(M.t - it.start, 0, len);
    const u0 = it.src_in + local;
    const base = tfAt(it, u0);
    const K = (dt, patch, e = 'inout') => ({ t: clamp(u0 + dt, it.src_in, it.src_out), ...base, ...patch, ease: e });
    mutate(() => {
      let keys = [];
      if (kind === 'zoomin') {
        const d = Math.max(0.5, Math.min(3, len - local));
        keys = [K(0, {}), K(d, { s: base.s * 1.3 })];
      } else if (kind === 'punch') {
        keys = [K(0, {}, 'out'), K(0.08, { s: base.s * 1.35 }, 'hold'), K(0.55, { s: base.s * 1.35 }, 'inout'), K(0.75, {})];
      } else if (kind === 'shake') {
        keys = [K(0, {}, 'linear')];
        for (let i = 1; i <= 8; i++) keys.push(K(i * 0.05, { x: base.x + (i % 2 ? 0.015 : -0.015) * (1 - i / 9), r: base.r + (i % 2 ? 1.5 : -1.5) * (1 - i / 9), s: base.s * 1.04 }, 'linear'));
        keys.push(K(0.45, {}));
      } else if (kind === 'appear') {
        const start = it.src_in;
        const b0 = tfAt(it, start);
        keys = [{ t: start, ...b0, o: it.track === 'V1' ? b0.o : 0, s: b0.s * (it.track === 'V1' ? 1.15 : 0.8), ease: 'out' }, { t: Math.min(it.src_out, start + 0.35), ...b0, ease: 'inout' }];
      } else if (kind === 'slide') {
        const start = it.src_in;
        const b0 = tfAt(it, start);
        keys = [{ t: start, ...b0, x: b0.x - 0.6, ease: 'out' }, { t: Math.min(it.src_out, start + 0.4), ...b0, ease: 'inout' }];
      }
      const t0 = keys[0].t, t1 = keys[keys.length - 1].t;
      it.keys = it.keys.filter(k => k.t < t0 - 1e-3 || k.t > t1 + 1e-3).concat(keys).sort((a, b) => a.t - b.t);
    });
    if (kind === 'appear' || kind === 'slide') seekTo(it.start);
  }

  // ── Suivi d'un objet : tracer un cadre sur l'aperçu, Clipo le suit.
  function trackingPanel(body, it) {
    const sec = section(body, 'Suivi d\'un objet', true);
    const b = el('button', 'btn small', it.trk ? 'Nouveau suivi à partir d\'ici…' : 'Suivre un objet…');
    b.title = 'Tracez un cadre autour d\'un objet ou d\'un joueur sur l\'aperçu';
    b.onclick = () => startTrackDraw(it);
    sec.append(b);
    if (!it.trk) {
      sec.append(el('p', 'note', 'Tracez un cadre sur l\'aperçu : Clipo suit l\'objet et crée des points-clés modifiables. Pour un zoom qui suit, un texte ou un sticker qui suit, ou un recadrage 9:16 qui suit l\'action.'));
      return;
    }
    const p = it.trk.points;
    sec.append(el('p', 'note', `Suivi de ${fmt(it.start + p[0].t - it.src_in)} à ${fmt(it.start + p[p.length - 1].t - it.src_in)} (${p.length} points). Glissez le cadre vert sur l'aperçu pour corriger : le suivi repart de là.`));
    const row = el('div', 'presetgrid');
    const zoom = el('button', 'btn small' + (it.trk.uses?.includes('zoom') ? ' on' : ''), 'Zoom qui suit');
    zoom.onclick = () => { useTrack(it, 'zoom'); };
    const reframe = el('button', 'btn small' + (it.trk.uses?.includes('follow') ? ' on' : ''), 'Recadrage qui suit l\'action');
    reframe.title = 'Formats 9:16, 1:1, 4:5 : le cadre suit l\'objet au lieu de rester centré';
    reframe.onclick = () => useTrack(it, 'follow');
    const layer = el('button', 'btn small', 'Un calque suit…');
    layer.onclick = e => {
      const cands = M.m.items.filter(x => x !== it && isVisual(x) && x.track !== 'V1' && x.start < endOf(it) && endOf(x) > it.start);
      if (!cands.length) { toast('Ajoutez d\'abord un texte ou une image au-dessus de ce clip.'); return; }
      ctxMenu(e, [{ head: 'Calque qui suit l\'objet' }, ...cands.map(x => ({ label: itemLabel(x), run: () => useTrack(it, { layer: x.id }) }))]);
    };
    const clear = el('button', 'btn small ghost', 'Effacer le suivi');
    clear.onclick = () => mutate(() => { delete it.trk; it.follow = []; });
    row.append(zoom, reframe, layer, clear);
    sec.append(row);
  }
  // Calque : choisir un clip suivi à suivre.
  function followLayerPanel(body, it) {
    const tracked = M.m.items.filter(x => x.trk && x.start < endOf(it) && endOf(x) > it.start);
    if (!tracked.length) return;
    const sec = section(body, 'Suivre un objet', false);
    for (const x of tracked) {
      const b = el('button', 'btn small', `Suivre l'objet de « ${itemLabel(x)} »`);
      b.onclick = () => useTrack(x, { layer: it.id });
      sec.append(b);
    }
  }

  // Source → cadre de l'aperçu (et inverse) pour un élément de V1 ou un calque vidéo.
  function srcToCanvas(it, u, px, py, W, H) {
    const src = srcOf(it.source);
    if (it.track !== 'V1') {
      const tf = tfAt(it, u);
      const bw = it.w * W * tf.s, bh = bw * ((src.height || 1) / (src.width || 1));
      const a = (tf.r * Math.PI) / 180, dx = (px - 0.5) * bw, dy = (py - 0.5) * bh;
      return [tf.x * W + dx * Math.cos(a) - dy * Math.sin(a), tf.y * H + dx * Math.sin(a) + dy * Math.cos(a)];
    }
    const geo = frameGeom(src, W, H, it, u);
    const [sx, sy, sw, sh, dx, dy, dw, dh] = geo.fg;
    const fx = px * (src.width || 1920), fy = py * (src.height || 1080);
    let x = dx + ((fx - sx) / sw) * dw, y = dy + ((fy - sy) / sh) * dh;
    const tf = tfAt(it, u);
    const a = (tf.r * Math.PI) / 180;
    const cx = x - W / 2, cy = y - H / 2;
    x = W * tf.x + tf.s * (cx * Math.cos(a) - cy * Math.sin(a));
    y = H * tf.y + tf.s * (cx * Math.sin(a) + cy * Math.cos(a));
    return [x, y];
  }
  function canvasToSrc(it, u, x, y, W, H) {
    const src = srcOf(it.source);
    // Inverse numérique (quelques itérations de Newton suffisent : transformation affine).
    let px = 0.5, py = 0.5;
    for (let i = 0; i < 6; i++) {
      const [x0, y0] = srcToCanvas(it, u, px, py, W, H);
      const [x1] = srcToCanvas(it, u, px + 0.01, py, W, H);
      const [, y2] = srcToCanvas(it, u, px, py + 0.01, W, H);
      const ax = (x1 - x0) / 0.01 || 1, ay = (y2 - y0) / 0.01 || 1;
      px += (x - x0) / ax;
      py += (y - y0) / ay;
    }
    return [clamp(px, 0, 1), clamp(py, 0, 1), src];
  }
  function trackBoxAt(it, u, W, H) {
    const p = it.trk.points;
    if (u < p[0].t - 0.05 || u > p[p.length - 1].t + 0.05) return null;
    const c = followAt(p, u) || p[0];
    const [x0, y0] = srcToCanvas(it, u, c.x - it.trk.w / 2, c.y - it.trk.h / 2, W, H);
    const [x1, y1] = srcToCanvas(it, u, c.x + it.trk.w / 2, c.y + it.trk.h / 2, W, H);
    return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
  }
  // Mode « tracer un cadre » sur l'aperçu.
  function startTrackDraw(it) {
    if (M.t < it.start || M.t >= endOf(it)) seekTo(it.start + 0.01);
    pausePlay();
    selectOnly(it.id);
    M.drawBox = true;
    const hits = $('#me-hits');
    hits.textContent = '';
    hits.dataset.sig = '';
    const veil = el('div', 'drawveil');
    veil.append(el('div', 'picktip', 'Tracez un cadre autour de l\'objet à suivre · Échap pour annuler'));
    hits.append(veil);
    const rect = el('div', 'drawrect');
    const end = () => { M.drawBox = false; veil.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); end(); } };
    document.addEventListener('keydown', onKey, true);
    veil.onpointerdown = e => {
      e.stopPropagation();
      const r = veil.getBoundingClientRect();
      const x0 = e.clientX - r.left, y0 = e.clientY - r.top;
      veil.append(rect);
      let box = null;
      drag(e, ev => {
        const x1 = clamp(ev.clientX - r.left, 0, r.width), y1 = clamp(ev.clientY - r.top, 0, r.height);
        box = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
        Object.assign(rect.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
      }, () => {
        end();
        if (!box || box.w < 6 || box.h < 6) { toast('Cadre trop petit : tracez-le en maintenant le clic.'); return; }
        runTracking(it, mediaT(it, M.t), box, r.width, r.height);
      });
    };
  }
  async function runTracking(it, u, box, W, H, merge) {
    const [ax, ay, src] = canvasToSrc(it, u, box.x, box.y, W, H);
    const [bx, by] = canvasToSrc(it, u, box.x + box.w, box.y + box.h, W, H);
    const job = {
      path: src.path, start: u, end: Math.min(it.src_out, u + 60),
      x: (ax + bx) / 2, y: (ay + by) / 2, w: Math.max(0.01, Math.abs(bx - ax)), h: Math.max(0.01, Math.abs(by - ay)),
    };
    $('#me-track-bar').style.width = '0%';
    $('#me-tracking').hidden = false;
    let pts;
    try { pts = await invoke('track_object', { job }); } catch (e) { $('#me-tracking').hidden = true; if (!String(e).includes('annulé')) fail(e); return; }
    $('#me-tracking').hidden = true;
    if (!M) return;
    mutate(() => {
      const keep = merge && it.trk ? it.trk.points.filter(p => p.t < u - 0.02) : [];
      it.trk = { w: job.w, h: job.h, uses: merge && it.trk ? it.trk.uses || [] : [], points: keep.concat(pts.map(p => ({ t: p.t, x: p.x, y: p.y }))) };
      for (const use of it.trk.uses) applyTrackUse(it, use);
    });
    const lost = pts.filter(p => p.score < 0.5).length;
    toast(lost ? 'Suivi terminé, avec des passages incertains : corrigez le cadre vert si besoin.' : 'Suivi terminé : choisissez son usage dans le panneau.');
  }
  $('#me-track-cancel').onclick = () => invoke('track_cancel');
  // Correction : on déplace le cadre suivi, le suivi repart de cet instant.
  function dragTrackBox(e, it, w) {
    if (e.button !== 0) return;
    e.stopPropagation();
    pausePlay();
    const r = stageRect();
    const x0 = e.clientX, y0 = e.clientY;
    const node = e.currentTarget;
    let moved = false;
    drag(e, ev => {
      moved = true;
      node.style.left = `${w.x + ev.clientX - x0}px`;
      node.style.top = `${w.y + ev.clientY - y0}px`;
    }, () => {
      if (!moved) return;
      const box = { x: w.x + (node.offsetLeft - w.x), y: w.y + (node.offsetTop - w.y), w: w.w, h: w.h };
      runTracking(it, mediaT(it, M.t), box, r.width, r.height, true);
    });
  }
  function useTrack(it, use) {
    mutate(() => {
      it.trk.uses = it.trk.uses || [];
      const key = typeof use === 'string' ? use : `layer:${use.layer}`;
      if (!it.trk.uses.some(u => (typeof u === 'string' ? u : `layer:${u.layer}`) === key)) it.trk.uses.push(use);
      applyTrackUse(it, use);
    });
    if (use === 'follow' && M.m.format === '16:9') toast('Le recadrage qui suit l\'action sert en 9:16, 1:1 ou 4:5 : changez de format en haut.');
  }
  // Applique le suivi : zoom qui suit, recadrage, ou calque qui suit.
  function applyTrackUse(it, use) {
    const pts = it.trk.points;
    if (use === 'follow') {
      it.follow = pts.map(p => ({ t: p.t, x: p.x, y: p.y }));
      M.m.layout.follow = true;
      return;
    }
    const [CW, CH] = canvasSize();
    if (use === 'zoom') {
      // Le cadre zoomé reste centré sur l'objet : rampe d'entrée et de sortie de 0,4 s.
      const s = 1.8;
      const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
      const saved = it.keys;
      it.keys = [];
      const keys = [];
      const center = p => {
        const [x, y] = srcToCanvas(it, p.t, p.x, p.y, CW, CH);
        const lim = (s - 1) / 2;
        return { x: clamp(0.5 - s * (x / CW - 0.5), 0.5 - lim, 0.5 + lim), y: clamp(0.5 - s * (y / CH - 0.5), 0.5 - lim, 0.5 + lim) };
      };
      keys.push({ t: Math.max(it.src_in, t0 - 0.4), x: 0.5, y: 0.5, s: 1, r: 0, o: 1, ease: 'inout' });
      for (const p of pts) keys.push({ t: p.t, ...center(p), s, r: 0, o: 1, ease: 'linear' });
      keys.push({ t: Math.min(it.src_out, t1 + 0.4), x: 0.5, y: 0.5, s: 1, r: 0, o: 1, ease: 'inout' });
      it.keys = saved.filter(k => k.t < keys[0].t - 1e-3 || k.t > keys[keys.length - 1].t + 1e-3).concat(keys).sort((a, b) => a.t - b.t);
      return;
    }
    const L = M.m.items.find(x => x.id === use.layer);
    if (!L) return;
    // Le calque garde son écart avec l'objet au premier instant commun.
    const tStart = Math.max(L.start, it.start + pts[0].t - it.src_in);
    const at = t => it.src_in + (t - it.start);
    const p0 = followAt(pts, at(tStart)) || pts[0];
    const [cx0, cy0] = srcToCanvas(it, at(tStart), p0.x, p0.y, CW, CH);
    const lt = tfAt(L, L.src_in + (tStart - L.start));
    const dx = lt.x - cx0 / CW, dy = lt.y - cy0 / CH;
    const keys = [];
    for (const p of pts) {
      const t = it.start + p.t - it.src_in;
      if (t < L.start - 1e-3 || t > endOf(L) + 1e-3) continue;
      const [x, y] = srcToCanvas(it, p.t, p.x, p.y, CW, CH);
      keys.push({ t: L.src_in + (t - L.start), x: x / CW + dx, y: y / CH + dy, s: lt.s, r: lt.r, o: lt.o, ease: 'linear' });
    }
    if (keys.length) L.keys = keys;
  }

  // Panneau du montage (rien de choisi).
  function montagePanel(body) {
    $('#me-insp-title').textContent = 'Montage';
    const m = M.m;
    const lay = m.layout;
    const vertical = m.format !== '16:9';
    const sec = section(body, 'Mise en page', true);
    if (!vertical) sec.append(el('p', 'note', 'Format 16:9 : les clips de jeu remplissent l\'image. En 9:16 (TikTok, Reels, Shorts) : clip au premier plan sur un fond flouté.'));
    const mode = el('div', 'segbtns');
    for (const [v, l] of [['blur', 'Fond flouté'], ['fill', 'Plein cadre']]) {
      const b = el('button', 'btn small' + (lay.mode === v ? ' on' : ''), l);
      b.onclick = () => mutate(() => { lay.mode = v; });
      mode.append(b);
    }
    sec.append(mode);
    let pushed = false;
    const edit = fn => { if (!pushed) { snapshot(); pushed = true; setTimeout(() => { pushed = false; }, 600); } fn(); autoLayout(); scheduleSave(); paintApprox(); };
    sec.append(rangeField('Zoom du clip', lay.zoom, 0.6, 2.5, 0.01, v => `${Math.round(v * 100)} %`, v => edit(() => { lay.zoom = v; })));
    if (lay.mode === 'blur') {
      const auto = el('input');
      auto.type = 'checkbox';
      auto.checked = lay.auto;
      auto.onchange = () => mutate(() => { lay.auto = auto.checked; });
      sec.append(fieldRow('Position auto selon les textes', auto));
      if (!lay.auto) sec.append(rangeField('Position verticale', lay.offset, -0.5, 0.5, 0.005, v => `${Math.round(v * 100)} %`, v => edit(() => { lay.offset = v; })));
      sec.append(rangeField('Flou du fond', lay.blur, 0, 1, 0.05, v => `${Math.round(v * 100)} %`, v => edit(() => { lay.blur = v; })));
      sec.append(rangeField('Assombrir le fond', lay.dim, 0, 1, 0.05, v => `${Math.round(v * 100)} %`, v => edit(() => { lay.dim = v; })));
    }
    const fol = el('input');
    fol.type = 'checkbox';
    fol.checked = lay.follow;
    fol.onchange = () => mutate(() => { lay.follow = fol.checked; });
    sec.append(fieldRow('Recadrage qui suit l\'action', fol));
    if (!M.m.items.some(it => it.follow?.length)) sec.append(el('p', 'note', 'Pour suivre l\'action : choisissez un clip, « Suivre un objet… », puis « Recadrage qui suit l\'action ».'));

    const snd = section(body, 'Musique', false);
    const duck = el('input');
    duck.type = 'checkbox';
    duck.checked = m.duck.on;
    duck.onchange = () => mutate(() => { m.duck.on = duck.checked; });
    snd.append(fieldRow('Atténuer quand quelqu\'un parle', duck));
    snd.append(rangeField('Force', m.duck.amount, 0, 1, 0.05, v => `${Math.round(v * 100)} %`, v => edit(() => { m.duck.amount = v; })));
    const lanes = audioLanes().filter(l => l !== 'Musique' && l !== 'Sons');
    if (lanes.length) {
      const chips = el('div', 'chips');
      for (const l of lanes) {
        const on = isVoiceLane(l);
        const b = el('button', 'btn small' + (on ? ' on' : ''), l);
        b.title = 'Pistes qui déclenchent l\'atténuation';
        b.onclick = () => mutate(() => {
          const cur = lanes.filter(isVoiceLane);
          m.duck.lanes = on ? cur.filter(x => x !== l) : [...cur, l];
          if (!m.duck.lanes.length) m.duck.lanes = ['—'];
        });
        chips.append(b);
      }
      snd.append(el('span', 'note', 'Déclenchée par :'), chips);
    }

    const lg = section(body, 'Logo de chaîne', false);
    if (!cfg?.logo?.path) {
      lg.append(el('p', 'note', 'Aucun logo : Réglages → Montage → Logo.'));
    } else {
      const show = el('select');
      show.append(new Option('Comme dans les réglages', ''), new Option('Masqué pour ce montage', 'hide'));
      show.value = m.logo.show === false ? 'hide' : '';
      show.onchange = () => mutate(() => { m.logo.show = show.value === 'hide' ? false : null; });
      lg.append(fieldRow('Logo', show));
      const corner = el('select');
      corner.append(new Option('Coin des réglages', ''), new Option('Haut gauche', 'tl'), new Option('Haut droite', 'tr'), new Option('Bas gauche', 'bl'), new Option('Bas droite', 'br'));
      corner.value = m.logo.corner || '';
      corner.onchange = () => mutate(() => { m.logo.corner = corner.value || null; });
      lg.append(fieldRow('Coin', corner));
    }
    const sz = section(body, 'Aperçu', false);
    const safe = el('input');
    safe.type = 'checkbox';
    safe.checked = m.safe;
    safe.onchange = () => mutate(() => { m.safe = safe.checked; });
    sz.append(fieldRow('Zones cachées TikTok / Instagram (9:16)', safe));
    sz.append(el('p', 'note', 'Zones cachées par les boutons et la légende des applications. Le logo et le clip placé automatiquement n\'y vont jamais.'));
  }

  // ───────────────────────────── Export ─────────────────────────────
  function askExport() {
    if (!M) return;
    pausePlay();
    const sheet = $('#me-export-sheet');
    let preset = cfg.montage_preset || 'tiktok', fps = cfg.montage_fps || 60, mb = cfg.montage_mb || 20;
    const hasLogo = !!cfg.logo?.path;
    $('#me-x-logo-row').hidden = !hasLogo;
    $('#me-x-logo').checked = hasLogo && cfg.logo_on_montage !== false;
    $('#me-x-logo-note').textContent = M.m.logo.show === false ? '(masqué pour ce montage)' : '';
    const paint = async () => {
      for (const b of sheet.querySelectorAll('[data-mpreset]')) b.classList.toggle('on', b.dataset.mpreset === preset);
      $('#me-x-fps').hidden = preset !== 'tiktok';
      $('#me-x-mb').hidden = preset !== 'discord';
      for (const b of $('#me-x-fps').children) b.classList.toggle('on', Number(b.dataset.fps) === fps);
      for (const b of $('#me-x-mb').children) b.classList.toggle('on', Number(b.dataset.mb) === mb);
      const info = await invoke('montage_output_info', { job: jobFor(preset, fps, mb) }).catch(() => null);
      if (!info) return;
      $('#me-x-info').textContent = `${info.width} × ${info.height} · ${Math.round(info.fps)} i/s · ${fmt(info.duration, false)} · enregistré dans le dossier des clips, sous-dossier « Montages ».`;
      const warn = [];
      if (preset === 'tiktok') {
        const over = PLATFORM_LIMITS.filter(([, s]) => info.duration > s);
        if (over.length) warn.push(`Trop long pour ${over.map(([n, s]) => `${n} (${s / 60} min)`).join(', ')}.`);
        if (M.m.format !== '9:16') warn.push(`Format ${M.m.format} : TikTok, Reels et Shorts sont pensés pour le 9:16.`);
      }
      $('#me-x-warn').hidden = !warn.length;
      $('#me-x-warn').textContent = warn.join(' ');
    };
    for (const b of sheet.querySelectorAll('[data-mpreset]')) b.onclick = () => { preset = b.dataset.mpreset; paint(); };
    for (const b of $('#me-x-fps').children) b.onclick = () => { fps = Number(b.dataset.fps); paint(); };
    for (const b of $('#me-x-mb').children) b.onclick = () => { mb = Number(b.dataset.mb); paint(); };
    paint();
    sheet.hidden = false;
    $('#me-x-go').onclick = async () => {
      sheet.hidden = true;
      const logo = hasLogo && $('#me-x-logo').checked;
      setConfig({ montage_preset: preset, montage_fps: fps, montage_mb: mb, ...(hasLogo ? { logo_on_montage: logo } : {}) });
      runMontageExport(preset, fps, mb, logo);
    };
    $('#me-x-go').focus();
  }
  $('#me-export-sheet').onclick = e => { if (e.target.id === 'me-export-sheet' || e.target.closest('[data-close]')) $('#me-export-sheet').hidden = true; };
  $('#me-export').onclick = askExport;

  function jobFor(preset, fps, mb) {
    return { montage: M.m, output: '', preset, fps: preset === 'tiktok' ? fps : null, target_mb: preset === 'discord' ? mb : null, sequence: null, logo: null };
  }
  async function runMontageExport(preset, fps, mb, logo) {
    if (M.missing.size) { toast('Retrouvez d\'abord les fichiers introuvables (bandeau rouge).', { error: true }); return; }
    await saveNow(M);
    const job = jobFor(preset, fps, mb);
    $('#export-title').textContent = 'Préparation des textes…';
    $('#export-bar').style.width = '0%';
    $('#exporting').hidden = false;
    try {
      const info = await invoke('montage_output_info', { job });
      job.sequence = await buildSequence(info.width, info.height, info.duration);
      job.output = await invoke('montage_output', { name: M.m.name });
      $('#export-title').textContent = 'Export du montage…';
      $('#export-bar').style.width = '0%';
      const out = await invoke('montage_export', { job, withLogo: logo });
      $('#exporting').hidden = true;
      showShare(out, 'Enregistré dans le dossier des clips, sous-dossier « Montages ».');
    } catch (e) {
      fail(e);
    }
    $('#exporting').hidden = true;
  }
  // Textes (animés, à points-clés, qui suivent un objet) : une image par changement, 30 i/s au plus.
  async function buildSequence(W, H, tot) {
    const texts = M.m.items.filter(it => it.kind === 'text' && lenOf(it) > 0.04);
    if (!texts.length) return null;
    await CT.loadFonts('fonts/');
    const state = t => JSON.stringify(texts.map(it => {
      if (t < it.start || t >= endOf(it)) return 0;
      const o = textObj(it, t);
      return [CT.textState(o, t), Math.round(o.x * 2000), Math.round(o.y * 2000), Math.round(o.style.size * 4000), Math.round(o.style.rotation * 10), Math.round(o.style.opacity * 100)];
    }));
    const steps = [];
    let last = null;
    const n = Math.ceil(tot * 30);
    for (let i = 0; i <= n; i++) {
      const t = Math.min(tot, i / 30);
      const k = state(t);
      if (k !== last) { steps.push({ t, k }); last = k; }
    }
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
        for (const it of texts) if (t >= it.start && t < endOf(it)) CT.drawText(g, W, H, textObj(it, t), t);
        png = await invoke('write_overlay', { dataUrl: c.toDataURL('image/png') });
        done.set(k, png);
      }
      const next = i + 1 < steps.length ? steps[i + 1].t : tot;
      frames.push({ png, dur: Math.max(0.001, next - t) });
      $('#export-bar').style.width = `${Math.round(((i + 1) / steps.length) * 100)}%`;
    }
    return invoke('write_sequence', { frames });
  }

  // ───────────────────────────── Titre, clavier, molette ─────────────────────────────
  $('#me-title').onclick = () => {
    if (!M || $('#me-title').querySelector('input')) return;
    inlineRename($('#me-title'), M.m.name, v => { mutate(() => { M.m.name = v.slice(0, 80); }); $('#me-title').textContent = M.m.name; });
  };

  const RUN = {
    play: () => (M.playing ? pausePlay() : playPlay()),
    split: () => splitAt(M.t),
    ripple: () => deleteSel(true),
    lift: () => deleteSel(false),
    undo, redo,
    back: () => closeMontageEditor(),
    seekBack: () => seekTo(M.t - 1),
    seekFwd: () => seekTo(M.t + 1),
    frameBack: () => seekTo(M.t - 1 / 30),
    frameFwd: () => seekTo(M.t + 1 / 30),
    prevEdit: () => jumpEdit(-1),
    nextEdit: () => jumpEdit(1),
    snap: toggleSnap,
    zoomIn: () => setZoom(M.pps * 1.4),
    zoomOut: () => setZoom(M.pps / 1.4),
    zoomFit: () => { fitZoom(); renderTimeline(); },
    key: () => addKey(),
    addText: () => addText(null),
    duplicate: () => duplicate(M.m.items.filter(it => M.sel.has(it.id)), M.t),
    selectAll: () => { M.sel = new Set(M.m.items.map(it => it.id)); renderTimeline(); renderInspector(); },
    export: askExport,
  };
  window.addEventListener('keydown', e => {
    // Page « Montages » : Échap revient aux clips.
    if (!M) {
      if (page === 'montages' && !$('#montages').hidden && e.key === 'Escape' && !MODALS.some(m => !$(m).hidden)) showPage('clips');
      return;
    }
    if (!$('#exporting').hidden || MODALS.some(m => !$(m).hidden) || !$('#me-tracking').hidden || M.drawBox) return;
    if (isTextField(e.target)) { if (e.key === 'Escape') e.target.blur(); return; }
    const combo = comboOf(e);
    if (!combo) return;
    const keys = montageKeys();
    const action = Object.keys(keys).find(a => keys[a] === combo);
    if (!action) return;
    e.preventDefault();
    if (e.repeat && !REPEAT.has(action)) return;
    RUN[action]();
  });
  $('#me-timeline').addEventListener('wheel', e => {
    if (!M || !e.ctrlKey) return;
    e.preventDefault();
    const sc = $('#me-tl-scroll');
    const x = e.clientX - sc.getBoundingClientRect().left;
    setZoom(M.pps * (e.deltaY < 0 ? 1.2 : 1 / 1.2), x);
  }, { passive: false });
  // Têtes de piste alignées sur le défilement vertical.
  $('#me-tl-scroll').addEventListener('scroll', () => { $('#me-tl-head').scrollTop = $('#me-tl-scroll').scrollTop; });
  window.addEventListener('resize', () => { if (M) { renderTimeline(); } });
  // Un clic sur la timeline ou l'aperçu rend le clavier à l'éditeur.
  for (const id of ['#me-timeline', '#me-stage']) {
    $(id).addEventListener('pointerdown', e => {
      const a = document.activeElement;
      if (a && a !== document.body && isTextField(a) && !(e.target instanceof Element && e.target.closest('.mhead'))) a.blur();
    }, true);
  }
  $('#me-hits').addEventListener('pointerdown', e => {
    if (!M || e.target !== $('#me-hits')) return;
    selectOnly(null);
  });
  $('#me-stage').oncontextmenu = e => {
    if (!M) return;
    pausePlay();
    const it = v1Items().find(i => M.t >= i.start && M.t < endOf(i));
    ctxMenu(e, [
      { head: `Image · ${fmt(M.t)}` },
      { label: 'Ajouter un texte ici', run: () => addText(null) },
      { label: 'Ajouter une image ou une vidéo ici…', run: () => addMedia(null) },
      it && { label: 'Suivre un objet ici…', run: () => startTrackDraw(it) },
      M.m.format === '9:16' && { label: M.m.safe ? 'Masquer les zones cachées' : 'Afficher les zones cachées', run: () => mutate(() => { M.m.safe = !M.m.safe; }) },
    ]);
  };

  function refreshMontageHints() {
    const k = montageKeys();
    const tip = (id, label, action) => { $(id).title = `${label} (${prettyKey(k[action])})`; };
    tip('#me-play', 'Lecture', 'play');
    tip('#me-split', 'Couper à la tête de lecture', 'split');
    tip('#me-ripple', 'Supprimer et refermer le trou', 'ripple');
    tip('#me-lift', 'Retirer en laissant le trou', 'lift');
    tip('#me-undo', 'Annuler', 'undo');
    tip('#me-redo', 'Rétablir', 'redo');
    tip('#me-snap', 'Magnétisme : bords et tête de lecture', 'snap');
    $('#me-snap').classList.toggle('on', !!M?.snap);
    for (const n of document.querySelectorAll('kbd[data-mkey]')) n.textContent = prettyKey(k[n.dataset.mkey]);
  }

  // ───────────────────────────── Réglages ─────────────────────────────
  function fillMontageSettings() {
    const box = $('#s-mkeys');
    box.textContent = '';
    const keys = montageKeys();
    for (const [id, label, def] of MONTAGE_ACTIONS) {
      const row = el('div', 'row sub');
      row.append(el('span', null, label));
      const btn = el('button', 'btn key', prettyKey(keys[id]));
      btn.onclick = e => { e.preventDefault(); captureKey(btn, id, def); };
      const group = el('span', 'group');
      if (keys[id]) {
        const clear = el('button', 'btn ghost', 'Retirer');
        clear.onclick = async e => { e.preventDefault(); await setConfig({ montage_keys: { ...(cfg.montage_keys || {}), [id]: '' } }); fillSettings(); };
        group.append(clear);
      }
      group.append(btn);
      row.append(group);
      box.append(row);
    }
    // Logo.
    const L = cfg.logo || {};
    $('#s-logo-state').textContent = L.path ? `${baseName(L.path)} · ajouté à l'export quand « Ajouter mon logo » est cochée` : 'PNG transparent conseillé ; ajouté automatiquement à l\'export (case « Ajouter mon logo »)';
    $('#s-logo').textContent = L.path ? 'Changer…' : 'Importer…';
    $('#s-logo-clear').hidden = !L.path;
    $('#s-logo-opts').hidden = !L.path;
    $('#s-logo-corner').value = L.corner || 'br';
    $('#s-logo-size').value = L.size ?? 0.16;
    $('#s-logo-margin').value = L.margin ?? 0.035;
    $('#s-logo-opacity').value = L.opacity ?? 0.9;
    paintLogoValues();
    paintLogoPreview();
    refreshMontageHints();
  }
  window.fillMontageSettings = fillMontageSettings;
  function paintLogoValues() {
    $('#s-logo-size-val').textContent = `${Math.round(Number($('#s-logo-size').value) * 100)} % du petit côté`;
    $('#s-logo-margin-val').textContent = `${Math.round(Number($('#s-logo-margin').value) * 1000) / 10} %`;
    $('#s-logo-opacity-val').textContent = `${Math.round(Number($('#s-logo-opacity').value) * 100)} %`;
  }
  let logoPrevImg = null, logoPrevPath = '';
  async function paintLogoPreview() {
    const L = cfg.logo || {};
    if (!L.path) return;
    if (logoPrevPath !== L.path) {
      logoPrevPath = L.path;
      logoPrevImg = null;
      try {
        const img = new Image();
        img.src = await invoke('read_data_url', { path: L.path });
        await img.decode();
        logoPrevImg = img;
      } catch (e) { /* illisible */ }
    }
    const spec = { corner: $('#s-logo-corner').value, size: Number($('#s-logo-size').value), margin: Number($('#s-logo-margin').value), opacity: Number($('#s-logo-opacity').value) };
    for (const id of ['#s-logo-prev-h', '#s-logo-prev-v']) {
      const c = $(id);
      const g = c.getContext('2d');
      const gr = g.createLinearGradient(0, 0, c.width, c.height);
      gr.addColorStop(0, '#2b3a55'); gr.addColorStop(1, '#5a2b3f');
      g.fillStyle = gr;
      g.fillRect(0, 0, c.width, c.height);
      if (id.endsWith('v')) {
        g.fillStyle = 'rgba(255,70,70,.18)';
        for (const [x0, y0, x1, y1] of SAFE_ZONES) g.fillRect(x0 * c.width, y0 * c.height, (x1 - x0) * c.width, (y1 - y0) * c.height);
      }
      if (!logoPrevImg) continue;
      const [x, y, w, h] = logoRect(c.width, c.height, { ...spec, aspect: logoPrevImg.naturalHeight / logoPrevImg.naturalWidth });
      g.globalAlpha = spec.opacity;
      g.drawImage(logoPrevImg, x, y, w, h);
      g.globalAlpha = 1;
    }
  }
  function captureKey(btn, id, def) {
    btn.classList.add('rec');
    btn.textContent = 'Appuyez…';
    const stop = () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onClick, true); btn.classList.remove('rec'); };
    const onClick = () => { stop(); fillSettings(); };
    const onKey = async ev => {
      ev.preventDefault();
      ev.stopPropagation();
      const combo = comboOf(ev);
      if (!combo) return;
      stop();
      const keys = montageKeys();
      const taken = MONTAGE_ACTIONS.find(([o]) => o !== id && keys[o] === combo);
      if (taken) { toast(`${prettyKey(combo)} sert déjà à « ${taken[1]} ».`); fillSettings(); return; }
      const next = { ...(cfg.montage_keys || {}) };
      if (combo === def) delete next[id]; else next[id] = combo;
      await setConfig({ montage_keys: next });
      fillSettings();
    };
    window.addEventListener('keydown', onKey, true);
    setTimeout(() => window.addEventListener('pointerdown', onClick, true), 0);
  }
  $('#s-mkeys-reset').onclick = async e => { e.preventDefault(); await setConfig({ montage_keys: {} }); fillSettings(); };
  $('#s-logo').onclick = async e => {
    e.preventDefault();
    const path = await dialog.open({ multiple: false, filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
    if (!path) return;
    try {
      const copy = await invoke('import_logo', { path });
      await setConfig({ logo: { ...(cfg.logo || {}), path: copy } });
      fillSettings();
      toast('Logo importé : cochez « Ajouter mon logo » à l\'export.');
    } catch (err) { fail(err); }
  };
  $('#s-logo-clear').onclick = async e => { e.preventDefault(); await setConfig({ logo: { ...(cfg.logo || {}), path: '' } }); fillSettings(); };
  for (const [id, key] of [['#s-logo-size', 'size'], ['#s-logo-margin', 'margin'], ['#s-logo-opacity', 'opacity']]) {
    $(id).oninput = () => { paintLogoValues(); paintLogoPreview(); };
    $(id).onchange = () => setConfig({ logo: { ...(cfg.logo || {}), [key]: Number($(id).value) } });
  }
  $('#s-logo-corner').onchange = () => { paintLogoPreview(); setConfig({ logo: { ...(cfg.logo || {}), corner: $('#s-logo-corner').value } }); };

  listen('track-progress', e => { $('#me-track-bar').style.width = `${Math.round(e.payload * 100)}%`; });
  refreshMontages();
})();
