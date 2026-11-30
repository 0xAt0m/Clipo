// Rendu commun des textes et des sous-titres sur un canvas.
// Le même code dessine l'aperçu de l'éditeur et les images de l'export :
// ce qu'on voit avant l'export est exactement ce qui est incrusté.
(function (root) {
  'use strict';

  // Polices embarquées (licence SIL OFL, fichiers dans fonts/).
  const FONTS = [
    { family: 'Montserrat', cat: 'Simples', weights: [400, 800], italic: true },
    { family: 'Poppins', cat: 'Simples', weights: [400, 700], italic: true },
    { family: 'Anton', cat: 'Grasses', weights: [400] },
    { family: 'Bebas Neue', cat: 'Grasses', weights: [400] },
    { family: 'Bungee', cat: 'Grasses', weights: [400] },
    { family: 'Luckiest Guy', cat: 'Grasses', weights: [400] },
    { family: 'Bangers', cat: 'Gaming', weights: [400] },
    { family: 'Black Ops One', cat: 'Gaming', weights: [400] },
    { family: 'Russo One', cat: 'Gaming', weights: [400] },
    { family: 'Orbitron', cat: 'Gaming', weights: [800] },
    { family: 'Permanent Marker', cat: 'Manuscrites', weights: [400] },
    { family: 'Caveat', cat: 'Manuscrites', weights: [700] },
    { family: 'Pacifico', cat: 'Manuscrites', weights: [400] },
    { family: 'Lobster', cat: 'Manuscrites', weights: [400] },
    { family: 'Press Start 2P', cat: 'Rétro', weights: [400] },
    { family: 'VT323', cat: 'Rétro', weights: [400] },
    { family: 'Monoton', cat: 'Rétro', weights: [400] },
    { family: 'Righteous', cat: 'Rétro', weights: [400] },
  ];
  const slug = f => f.toLowerCase().replace(/ /g, '-');

  let fontsReady = null;
  // Charge les polices embarquées (une fois). `base` : dossier des fichiers.
  function loadFonts(base = 'fonts/') {
    if (fontsReady) return fontsReady;
    const jobs = [];
    for (const f of FONTS) {
      for (const w of f.weights) {
        for (const style of f.italic ? ['normal', 'italic'] : ['normal']) {
          const face = new FontFace(f.family, `url(${base}${slug(f.family)}-latin-${w}-${style}.woff2)`, { weight: String(w), style });
          document.fonts.add(face);
          jobs.push(face.load().catch(() => {}));
        }
      }
    }
    fontsReady = Promise.all(jobs);
    return fontsReady;
  }

  const DEFAULT_STYLE = {
    font: 'Montserrat', bold: true, italic: false, size: 0.08, upper: false,
    color: '#ffffff', gradient: false, color2: '#ffd400', gradAngle: 90,
    strokeWidth: 0.14, strokeColor: '#000000',
    shadow: true, shadowColor: '#000000', shadowOpacity: 0.6, shadowBlur: 0.1, shadowX: 0.03, shadowY: 0.06,
    box: false, boxColor: '#000000', boxOpacity: 0.55, boxPad: 0.3, boxRadius: 0.3,
    opacity: 1, letterSpacing: 0, lineHeight: 1.15, align: 'center', rotation: 0,
    animIn: 'pop', animOut: 'fade', animDur: 0.25,
    // Sous-titres : mot prononcé mis en valeur.
    hlColor: '#ffd400', hlScale: 1.12, hlBox: false, hlBoxColor: '#7c4dff',
  };
  const SUB_STYLE = { ...DEFAULT_STYLE, font: 'Montserrat', size: 0.075, upper: true, strokeWidth: 0.16, animIn: 'pop', animOut: 'none', animDur: 0.15 };
  const withDefaults = s => ({ ...DEFAULT_STYLE, ...(s || {}) });

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const easeOut = p => 1 - Math.pow(1 - p, 3);
  const easeBack = p => { const c = 1.9; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); };
  const q = (v, n = 40) => Math.round(v * n) / n; // quantification de l'état (export)

  function hexA(hex, a) {
    const h = (hex || '#000000').replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function fontCss(s, px) {
    const f = FONTS.find(x => x.family === s.font);
    let weight = s.bold ? 700 : 400;
    if (f) weight = s.bold ? Math.max(...f.weights) : Math.min(...f.weights);
    const italic = s.italic ? 'italic ' : '';
    return `${italic}${weight} ${px}px "${s.font}", "Segoe UI", Arial, sans-serif`;
  }

  // Espace entre mots : un peu plus large que celui de la police, pour que le mot
  // agrandi ou encadré (surlignage) ne touche pas ses voisins.
  const wordGap = (g, s, px) => g.measureText(' ').width + px * (s.hlBox ? 0.36 : 0.12);

  // ── État animé d'un élément à l'instant t (sert aussi de clé pour l'export).
  function animState(s, start, end, t, textLen) {
    if (t < start || t >= end) return null;
    const d = Math.max(0.05, s.animDur || 0.25);
    const st = { a: 1, k: 1, dy: 0, chars: textLen };
    const inP = clamp((t - start) / d, 0, 1);
    const outP = clamp((end - t) / d, 0, 1);
    const apply = (kind, p, out) => {
      if (kind === 'fade') st.a *= easeOut(p);
      else if (kind === 'pop') { st.k *= out ? 0.7 + 0.3 * easeOut(p) : 0.6 + 0.4 * easeBack(p); st.a *= clamp(p * 2.5, 0, 1); }
      else if (kind === 'slide') { st.dy += (out ? -1 : 1) * (1 - easeOut(p)) * 0.6; st.a *= easeOut(p); }
      else if (kind === 'typewriter') {
        const td = Math.max(d, textLen * 0.035);
        const tp = out ? clamp((end - t) / td, 0, 1) : clamp((t - start) / td, 0, 1);
        st.chars = Math.round(textLen * tp);
      }
    };
    apply(s.animIn, inP, false);
    if (s.animOut && s.animOut !== 'none') apply(s.animOut, outP, true);
    st.a = q(st.a); st.k = q(st.k, 100); st.dy = q(st.dy, 100);
    return st;
  }

  // ── Dessin d'un bloc de lignes (texte libre) ou de mots (sous-titres).
  // runs : [[{text, hl}]] par ligne. Retourne la boîte englobante.
  function drawBlock(g, W, H, s, x, y, lines, st) {
    const px = s.size * H;
    g.save();
    g.globalAlpha = clamp(s.opacity, 0, 1) * st.a;
    g.font = fontCss(s, px);
    try { g.letterSpacing = `${(s.letterSpacing || 0) * px}px`; } catch (e) { /* ancien moteur */ }
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    const space = wordGap(g, s, px);
    const lh = px * (s.lineHeight || 1.15);
    const measured = lines.map(words => {
      const ws = words.map(w => ({ ...w, w: g.measureText(w.text).width }));
      const width = ws.reduce((a, w) => a + w.w, 0) + space * Math.max(0, ws.length - 1);
      return { ws, width };
    });
    const bw = Math.max(1, ...measured.map(l => l.width));
    const bh = lh * lines.length;
    const cx = x * W, cy = y * H + st.dy * px;
    g.translate(cx, cy);
    if (s.rotation) g.rotate((s.rotation * Math.PI) / 180);
    if (st.k !== 1) g.scale(st.k, st.k);
    const left = s.align === 'left' ? -bw / 2 : s.align === 'right' ? bw / 2 : 0;

    if (s.box) {
      const pad = (s.boxPad ?? 0.3) * px;
      const r = (s.boxRadius ?? 0.3) * px;
      g.fillStyle = hexA(s.boxColor, s.boxOpacity ?? 0.55);
      g.beginPath();
      if (g.roundRect) g.roundRect(-bw / 2 - pad, -bh / 2 - pad * 0.6, bw + 2 * pad, bh + pad * 1.2, r);
      else g.rect(-bw / 2 - pad, -bh / 2 - pad * 0.6, bw + 2 * pad, bh + pad * 1.2);
      g.fill();
    }

    let fill = s.color;
    if (s.gradient) {
      const a = ((s.gradAngle ?? 90) * Math.PI) / 180;
      const dx = (Math.sin(a) * bw) / 2, dy = (-Math.cos(a) * bh) / 2;
      const gr = g.createLinearGradient(-dx, -dy, dx, dy);
      gr.addColorStop(0, s.color);
      gr.addColorStop(1, s.color2 || s.color);
      fill = gr;
    }

    // Position de chaque mot.
    const placed = [];
    measured.forEach((l, i) => {
      const ly = -bh / 2 + lh * (i + 0.5);
      let lx = s.align === 'left' ? left : s.align === 'right' ? left - l.width : -l.width / 2;
      for (const w of l.ws) { placed.push({ ...w, x: lx, y: ly }); lx += w.w + space; }
    });

    const sw = (s.strokeWidth || 0) * px;
    const pass = (mode) => {
      for (const w of placed) {
        if (!w.text) continue;
        g.save();
        g.translate(w.x + w.w / 2, w.y);
        if (w.hl && s.hlScale && s.hlScale !== 1) g.scale(w.hlK || s.hlScale, w.hlK || s.hlScale);
        if (mode === 'hlbox' && w.hl && s.hlBox) {
          const p = px * 0.18;
          g.fillStyle = s.hlBoxColor || '#7c4dff';
          g.beginPath();
          if (g.roundRect) g.roundRect(-w.w / 2 - p, -px * 0.62, w.w + 2 * p, px * 1.24, px * 0.22); else g.rect(-w.w / 2 - p, -px * 0.62, w.w + 2 * p, px * 1.24);
          g.fill();
        } else if (mode === 'stroke' && sw > 0) {
          g.lineWidth = sw; g.strokeStyle = s.strokeColor; g.textAlign = 'center';
          g.strokeText(w.text, 0, 0);
        } else if (mode === 'shadow') {
          g.shadowColor = hexA(s.shadowColor, s.shadowOpacity ?? 0.6);
          g.shadowBlur = (s.shadowBlur || 0) * px;
          g.shadowOffsetX = (s.shadowX || 0) * px;
          g.shadowOffsetY = (s.shadowY || 0) * px;
          g.textAlign = 'center';
          if (sw > 0) { g.lineWidth = sw; g.strokeStyle = s.strokeColor; g.strokeText(w.text, 0, 0); }
          else { g.fillStyle = '#000'; g.fillText(w.text, 0, 0); }
        } else if (mode === 'fill') {
          g.textAlign = 'center';
          g.fillStyle = w.hl && !s.hlBox ? s.hlColor : fill;
          if (s.gradient && !(w.hl && !s.hlBox)) g.translate(-(w.x + w.w / 2), -w.y), g.fillText(w.text, w.x + w.w / 2, w.y);
          else g.fillText(w.text, 0, 0);
        }
        g.restore();
      }
    };
    if (s.hlBox) pass('hlbox');
    if (s.shadow) pass('shadow');
    pass('stroke');
    pass('fill');
    g.restore();
    return { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh };
  }

  // ── Texte libre de l'éditeur. o = { text, x, y, start, end, style }
  function textState(o, t) {
    const s = withDefaults(o.style);
    const txt = s.upper ? o.text.toUpperCase() : o.text;
    const st = animState(s, o.start, o.end, t, txt.length);
    return st && { ...st };
  }
  function drawText(g, W, H, o, t) {
    const s = withDefaults(o.style);
    let txt = s.upper ? o.text.toUpperCase() : o.text;
    const st = animState(s, o.start, o.end, t, txt.length);
    if (!st) return null;
    if (st.chars < txt.length) txt = txt.slice(0, st.chars);
    const lines = txt.split('\n').map(l => [{ text: l }]);
    return drawBlock(g, W, H, s, o.x, o.y, lines, st);
  }

  // ── Sous-titres. sub = { x, y, style, groups: [{ start, end, words: [{ text, start, end }] }] }
  // Le temps t est celui du montage ; les groupes sont déjà placés sur ce temps.
  // Plusieurs voix (piste Micro, piste Vocal…) : chaque groupe porte `spk`, l'index
  // de sa voix dans sub.speakers ({ name, color }). Le mot prononcé prend la couleur
  // de sa voix ; deux voix qui parlent en même temps s'empilent.
  function groupsAt(sub, t) {
    return (sub.groups || []).filter(gp => t >= gp.start && t < gp.end && !gp.off)
      .sort((x, y) => (x.spk || 0) - (y.spk || 0));
  }
  function speakerStyle(sub, s, gp) {
    const sp = sub.speakers?.[gp.spk || 0];
    if (!sp || !sp.color) return s;
    return s.hlBox ? { ...s, hlBoxColor: sp.color } : { ...s, hlColor: sp.color };
  }
  function highlight(gp, t) {
    let hi = -1;
    gp.words.forEach((w, i) => { if (t >= w.start) hi = i; });
    const hp = hi >= 0 ? clamp((t - gp.words[hi].start) / 0.1, 0, 1) : 1;
    return { hi, hp };
  }
  function subState(sub, t) {
    const gps = groupsAt(sub, t);
    if (!gps.length) return null;
    const s = { ...SUB_STYLE, ...(sub.style || {}) };
    return gps.map(gp => {
      const st = animState(s, gp.start, gp.end, t, 1);
      const { hi, hp } = highlight(gp, t);
      return { g: gp.start, s: gp.spk || 0, ...st, hi, hp: q(hp, 10) };
    });
  }
  function drawSubtitles(g, W, H, sub, t) {
    const gps = groupsAt(sub, t);
    if (!gps.length) return null;
    const base = { ...SUB_STYLE, ...(sub.style || {}) };
    let y = sub.y ?? 0.78, box = null;
    // La première voix à sa place, les suivantes au-dessus.
    for (const gp of gps) {
      const s = speakerStyle(sub, base, gp);
      const st = animState(s, gp.start, gp.end, t, 1);
      if (!st) continue;
      const { hi, hp } = highlight(gp, t);
      g.save();
      const px = s.size * H;
      g.font = fontCss(s, px);
      const maxW = W * 0.9;
      const lines = [[]];
      let cur = 0;
      const space = wordGap(g, s, px);
      gp.words.forEach((w, i) => {
        const text = s.upper ? w.text.toUpperCase() : w.text;
        const ww = g.measureText(text).width;
        if (lines[lines.length - 1].length && cur + space + ww > maxW) { lines.push([]); cur = 0; }
        const hl = i === hi;
        lines[lines.length - 1].push({ text, hl, hlK: hl ? 1 + ((s.hlScale || 1) - 1) * easeOut(hp) : 1 });
        cur += (cur ? space : 0) + ww;
      });
      g.restore();
      const r = drawBlock(g, W, H, s, sub.x ?? 0.5, y, lines, st);
      box = box ? { x: Math.min(box.x, r.x), y: Math.min(box.y, r.y), w: Math.max(box.x + box.w, r.x + r.w) - Math.min(box.x, r.x), h: box.y + box.h - Math.min(box.y, r.y) } : r;
      y -= (lines.length * (s.lineHeight || 1.15) + 0.35) * s.size;
    }
    return box;
  }

  // ── Mots → groupes de 2 à 5 mots.
  function groupWords(words, opts = {}) {
    // Une voix à la fois : chaque piste est découpée séparément, puis tout est trié.
    const spks = [...new Set(words.map(w => w.spk || 0))];
    if (spks.length > 1) {
      return spks.flatMap(k => groupWords(words.filter(w => (w.spk || 0) === k), opts).map(gp => ({ ...gp, spk: k })))
        .sort((a, b) => a.start - b.start);
    }
    const maxWords = opts.maxWords || 4, maxChars = opts.maxChars || 24, minWords = Math.min(2, maxWords);
    const groups = [];
    let cur = [];
    const flush = () => { if (cur.length) groups.push(cur); cur = []; };
    words.forEach((w, i) => {
      const prev = cur[cur.length - 1];
      const chars = cur.reduce((a, x) => a + x.text.length + 1, 0) + w.text.length;
      if (prev && (w.start - prev.end > 0.6 || cur.length >= maxWords || (chars > maxChars && cur.length >= minWords))) flush();
      cur.push(w);
      if (/[.!?…]$/.test(w.text) || (/[,;:]$/.test(w.text) && cur.length >= minWords)) flush();
    });
    flush();
    return groups.map((ws, i) => {
      const next = groups[i + 1];
      const start = ws[0].start;
      let end = Math.max(ws[ws.length - 1].end + 0.35, start + 0.6);
      if (next) end = Math.min(end, next[0].start);
      return { start, end, spk: ws[0].spk || 0, words: ws.map(w => ({ ...w })) };
    });
  }

  // ── Sous-titres → fichiers texte (.srt, .ass) sur le temps du montage.
  function tc(t, sep) {
    const ms = Math.max(0, Math.round(t * 1000));
    const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, r = ms % 1000;
    const p = (n, l = 2) => String(n).padStart(l, '0');
    return sep === '.' ? `${h}:${p(m)}:${p(s)}.${p(Math.floor(r / 10))}` : `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
  }
  function toSrt(groups) {
    return groups.map((gp, i) => `${i + 1}\n${tc(gp.start)} --> ${tc(gp.end)}\n${gp.words.map(w => w.text).join(' ')}\n`).join('\n');
  }
  function toAss(groups, style, W, H) {
    const s = { ...SUB_STYLE, ...(style || {}) };
    const bgr = hex => { const h = (hex || '#ffffff').replace('#', ''); return `&H00${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase(); };
    const px = Math.round(s.size * H);
    const head = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Clipo,${s.font},${px},${bgr(s.hlColor)},${bgr(s.color)},${bgr(s.strokeColor)},&H80000000,${s.bold ? -1 : 0},${s.italic ? -1 : 0},0,0,100,100,0,0,1,${Math.round(s.strokeWidth * px * 0.5)},${s.shadow ? 2 : 0},2,20,20,${Math.round((1 - (0.78 + s.size / 2)) * H)},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
    const ev = groups.map(gp => {
      // Karaoké : chaque mot prend la couleur de surlignage quand il est prononcé.
      const parts = gp.words.map((w, i) => {
        const next = gp.words[i + 1];
        const dur = Math.max(1, Math.round(((next ? next.start : gp.end) - w.start) * 100));
        const lead = i === 0 ? Math.max(0, Math.round((w.start - gp.start) * 100)) : 0;
        const txt = (s.upper ? w.text.toUpperCase() : w.text).replace(/[{}]/g, '');
        return (lead ? `{\\k${lead}}` : '') + `{\\k${dur}}${txt}`;
      });
      return `Dialogue: 0,${tc(gp.start, '.')},${tc(gp.end, '.')},Clipo,,0,0,0,,${parts.join(' ')}`;
    });
    return head + ev.join('\n') + '\n';
  }

  root.ClipoText = { FONTS, DEFAULT_STYLE, SUB_STYLE, loadFonts, drawText, textState, drawSubtitles, subState, groupWords, toSrt, toAss, fontCss };
})(typeof window !== 'undefined' ? window : globalThis);
