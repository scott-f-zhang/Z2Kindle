// Cover generator, sized to the device screen. Three styles (book.yaml `cover.style`):
//   plain     black-on-white title page with the chapter list (default)
//   figures   title + a collage of figures from the notes (auto-picked or listed)
//   abstract  title card over generative art: flow | contours | mosaic | orbits | network | circuit | lanes | tree | merge | mesh
// Used by build_epub.js; can also run alone:
//   node build/cover.js <project> [--edition E] [--style S] [--art A] [--seed N]
//        [--palette P] [--count N] [--out file.png]
//   node build/cover.js <project> --gallery     # render every style/art into work/covers/<edition>/ + contact.png
//   node build/cover.js <project> --gallery --style abstract   # only the generative arts
const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ARTS = ['flow', 'contours', 'mosaic', 'orbits', 'network', 'circuit', 'lanes', 'tree', 'merge', 'mesh', 'pointers', 'pipeline', 'automaton'];
const PALETTES = {
  mono:   { bg: '#f4f4f1', ink: ['#111111', '#3a3a3a', '#6b6b6b', '#9d9d9d', '#cfcfcf'] },
  ink:    { bg: '#f3efe6', ink: ['#1d3557', '#457b9d', '#a8dadc', '#e63946', '#2a2a2a'] },
  forest: { bg: '#eef0e8', ink: ['#283618', '#606c38', '#dda15e', '#bc6c25', '#1b1b1b'] },
  dusk:   { bg: '#f5efe9', ink: ['#22223b', '#4a4e69', '#9a8c98', '#c9ada7', '#e07a5f'] },
};

// ---------- deterministic randomness + value noise ----------
function hashStr(s) { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return h >>> 0; }
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function noise2(rand) {
  const P = 256, g = Array.from({ length: P * P }, rand);
  const at = (i, j) => g[((i % P + P) % P) * P + ((j % P + P) % P)];
  const sm = t => t * t * (3 - 2 * t);
  const n = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y), fx = sm(x - i), fy = sm(y - j);
    const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), d = at(i + 1, j + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  return (x, y) => (n(x, y) * 0.6 + n(x * 2.1 + 17, y * 2.1 + 9) * 0.28 + n(x * 4.3 + 3, y * 4.3 + 41) * 0.12);
}

// ---------- image helpers (figures style) ----------
function imageSize(buf) {
  if (buf.readUInt32BE(0) === 0x89504e47) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  if (buf[0] === 0xff && buf[1] === 0xd8) {                       // JPEG: find SOFn
    for (let i = 2; i < buf.length - 9;) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
      i += 2 + len;
    }
  }
  return [4, 3];
}
const dataUri = (buf, f) => `data:image/${/\.jpe?g$/i.test(f) ? 'jpeg' : 'png'};base64,${buf.toString('base64')}`;

// Figures used in the notes, one candidate per chapter (largest file ≈ richest picture), spread over the book.
function autoFigures(p, chapterFiles, count) {
  const per = [];
  for (const f of chapterFiles) {
    const refs = [...fs.readFileSync(f, 'utf8').matchAll(/!\[[^\n]*?\]\(([^)\s]+\.(?:png|jpe?g))\)/gi)].map(m => m[1]);
    const ok = refs.map(r => p.path(r)).filter(fp => fs.existsSync(fp)).map(fp => {
      const [w, h] = imageSize(fs.readFileSync(fp)); return { fp, w, h, size: fs.statSync(fp).size };
    }).filter(x => x.w / x.h < 3.2 && x.h / x.w < 2);           // skip extreme strips
    if (ok.length) per.push(ok.sort((a, b) => b.size - a.size)[0].fp);
  }
  if (per.length <= count) return per;
  return Array.from({ length: count }, (_, i) => per[Math.round(i * (per.length - 1) / (count - 1 || 1))]);
}

// ---------- shared text block ----------
function ctx(p, opts) {
  const [W, H] = p.device.screen || [1980, 2640];
  const c = { ...(p.cfg.cover || {}), ...opts };
  const zh = p.lang.toLowerCase().startsWith('zh');
  const font = c.font || (zh ? 'PingFang SC, Noto Sans CJK SC, Source Han Sans SC, Microsoft YaHei, sans-serif' : 'Helvetica Neue, Arial, sans-serif');
  const k = W / 1980;                                              // layouts designed at 1980 px wide
  const T = (x, y, size, text, weight = 400, fill = '#000', anchor = 'start') =>
    `<text x="${x * k}" y="${y * k}" font-family="${font}" font-weight="${weight}" font-size="${size * k}" fill="${fill}" text-anchor="${anchor}">${esc(text)}</text>`;
  let pal = c.palette || (p.device.color ? 'ink' : 'mono');
  pal = Array.isArray(pal) ? { bg: '#f4f4f1', ink: pal } : (PALETTES[pal] || PALETTES.mono);
  return {
    W, H, k, c, zh, T, pal,
    heading: c.heading || p.cfg.title || '', sub: c.subheading || '',
    tagline: c.tagline || p.cfg.subtitle || '', footer: c.footer || `${p.device.name || ''}`,
    seed: hashStr(String(p.cfg.title || '') + ':' + (c.seed ?? 1)),
    author: c.show_author === false ? '' : require('./lib').bookMeta(p).authors.map(a => a.name).join(zh ? '、' : ', '),
  };
}
// heading / subheading / rule / tagline starting at design-y `y0`; returns [svg, bottom design-y]
// rough rendered width of a string in em (bold sans): CJK full width, Latin by letter class
const emWidth = t => [...String(t)].reduce((w, c) => w + (/[\u2e80-\uffef]/.test(c) ? 1 : /[A-Z]/.test(c) ? 0.72
  : /[mwMW]/.test(c) ? 0.9 : /[ilj.,'·:;|!]/.test(c) ? 0.3 : c === ' ' ? 0.28 : 0.6), 0);
// fit a line into `width`: break a too-long heading at a space into two lines, then shrink if still too wide
function fitLines(text, size, width, allowWrap) {
  const t = String(text || '');
  if (emWidth(t) * size <= width) return [[t], size];
  const words = t.split(' ');
  if (allowWrap && words.length > 1) {
    let best = null;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' '), b = words.slice(i).join(' '), w = Math.max(emWidth(a), emWidth(b));
      if (!best || w < best[2]) best = [a, b, w];
    }
    return [[best[0], best[1]], Math.min(size, Math.floor(width / best[2]))];
  }
  return [[t], Math.floor(width / emWidth(t))];
}
function titleBlock(x, y0, width, X) {
  const { k, T, heading, sub, tagline, author } = X;
  const [hl, hs] = fitLines(heading, 150, width, true), [sl, ss] = fitLines(sub, 116, width, false);
  let y = y0 + 150 - (150 - hs) * 0.6, s = '';
  hl.forEach((line, i) => { if (i) y += hs * 1.15; s += T(x, y, hs, line, 700); });
  if (sub) { y += 190 - (150 - hs) * 0.4; s += T(x, y, ss, sl[0], 700); }
  y += 90; s += `<rect x="${x * k}" y="${y * k}" width="${width * k}" height="${10 * k}" fill="#000"/>`;
  if (tagline) { y += 130; s += T(x, y, 62, tagline, 400, '#333'); }
  if (author) { y += 110; s += T(x, y, 60, author, 700, '#111'); }
  return [s, y];
}
const svgDoc = (X, body, bg = '#fff') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${X.W}" height="${X.H}"><rect width="${X.W}" height="${X.H}" fill="${bg}"/>${body}</svg>`;

// ---------- style: plain ----------
function plain(p, chapterFiles, X) {
  const { W, H, k, T, zh, footer } = X;
  const titles = chapterFiles.map(f => (fs.readFileSync(f, 'utf8').match(/^# (.+)$/m) || [, ''])[1]
    .replace(/\s+/g, ' ').replace(/\s*[（(][^（()）]*[）)]\s*$/, '').trim());     // drop trailing "(English title)"
  const [tb, yEnd] = titleBlock(200, 410, W / k - 400, X);
  const headY = Math.max(1170, yEnd + 170), top = headY + 120, bottom = (H / k) - 330;
  // one column if it fits, else two narrower columns, else no list
  let step = 78, cols = 1;
  if (Math.floor((bottom - top) / step) < titles.length) { step = 70; cols = 2; }
  const room = Math.floor((bottom - top) / step), shown = titles.length <= room * cols ? titles : [];
  const perCol = Math.max(1, Math.ceil(shown.length / cols));                    // balance the columns
  const maxLen = cols === 1 ? 34 : 15, colW = (W / k - 400) / cols;
  const list = shown.map((t, i) => T(200 + Math.floor(i / perCol) * colW, top + (i % perCol) * step, cols === 1 ? 54 : 46,
    t.length > maxLen ? t.slice(0, maxLen - 1) + '…' : t, 400, '#222')).join('');
  return svgDoc(X, `<rect x="${120 * k}" y="${120 * k}" width="${W - 240 * k}" height="${H - 240 * k}" fill="none" stroke="#000" stroke-width="${6 * k}"/>
${tb}${shown.length ? T(200, headY, 60, zh ? '章节' : 'Chapters', 700) : ''}${list}
${footer ? T(200, H / k - 200, 48, footer, 400, '#555') : ''}`);
}

// ---------- style: figures ----------
function figures(p, chapterFiles, X) {
  const { W, H, k, T, c, footer } = X;
  const count = Math.max(1, Math.min(9, c.count || 6));
  const list = Array.isArray(c.figures) ? c.figures.map(f => p.path(f)) : autoFigures(p, chapterFiles, count);
  if (!list.length) { console.warn('cover: no figures found, falling back to plain'); return plain(p, chapterFiles, X); }
  const [tb, yEnd] = titleBlock(160, 150, W / k - 320, X);
  const top = (yEnd + 90) * k, left = 160 * k, right = W - 160 * k, bottom = H - 260 * k, gap = 36 * k;
  const n = list.length, cols = n <= 2 ? 1 : n <= 6 ? 2 : 3, rows = Math.ceil(n / cols);
  const tw = (right - left - gap * (cols - 1)) / cols, th = (bottom - top - gap * (rows - 1)) / rows, pad = 28 * k;
  const tiles = list.map((fp, i) => {
    const r = Math.floor(i / cols), lastRow = r === rows - 1, inRow = lastRow ? n - r * cols : cols;
    const rowW = inRow * tw + (inRow - 1) * gap, x0 = left + (right - left - rowW) / 2 + (i - r * cols) * (tw + gap), y0 = top + r * (th + gap);
    const buf = fs.readFileSync(fp);
    return `<rect x="${x0}" y="${y0}" width="${tw}" height="${th}" fill="#fff" stroke="#111" stroke-width="${4 * k}"/>
<image x="${x0 + pad}" y="${y0 + pad}" width="${tw - 2 * pad}" height="${th - 2 * pad}" preserveAspectRatio="xMidYMid meet" xlink:href="${dataUri(buf, fp)}"/>`;
  }).join('\n');
  return svgDoc(X, `${tb}${tiles}${footer ? T(160, H / k - 150, 48, footer, 400, '#555') : ''}`);
}

// ---------- style: abstract ----------
function art(kind, X) {
  const { W, H, k, pal } = X;
  const rand = rng(X.seed), pick = a => a[Math.floor(rand() * a.length)], N = noise2(rand);
  const out = [];
  if (kind === 'flow') {
    const f = 0.0016 / k, step = 9 * k;
    for (let i = 0; i < 900; i++) {
      let x = rand() * W, y = rand() * H; const pts = [];
      for (let s = 0; s < 70 && x > -20 && x < W + 20 && y > -20 && y < H + 20; s++) {
        pts.push(`${x.toFixed(1)} ${y.toFixed(1)}`); const a = N(x * f, y * f) * Math.PI * 4;
        x += Math.cos(a) * step; y += Math.sin(a) * step;
      }
      if (pts.length > 4) out.push(`<path d="M${pts.join('L')}" fill="none" stroke="${pick(pal.ink)}" stroke-width="${(1.5 + rand() * 6) * k}" stroke-linecap="round" opacity="0.85"/>`);
    }
  } else if (kind === 'contours') {
    const cs = 18 * k, nx = Math.ceil(W / cs) + 1, ny = Math.ceil(H / cs) + 1, f = 0.0011 / k;
    const v = Array.from({ length: ny }, (_, j) => Array.from({ length: nx }, (_, i) => N(i * cs * f, j * cs * f)));
    let lo = Infinity, hi = -Infinity; v.flat().forEach(z => { lo = Math.min(lo, z); hi = Math.max(hi, z); });
    const levels = 18;
    for (let l = 1; l < levels; l++) {
      const t = lo + (hi - lo) * l / levels, segs = [];
      for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
        const q = [v[j][i], v[j][i + 1], v[j + 1][i + 1], v[j + 1][i]], P = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
        const cross = [];
        for (let e = 0; e < 4; e++) {
          const a = q[e], b = q[(e + 1) % 4];
          if ((a < t) !== (b < t)) { const u = (t - a) / (b - a), A = P[e], B = P[(e + 1) % 4]; cross.push([(A[0] + (B[0] - A[0]) * u) * cs, (A[1] + (B[1] - A[1]) * u) * cs]); }
        }
        for (let m = 0; m + 1 < cross.length; m += 2) segs.push(`M${cross[m][0].toFixed(1)} ${cross[m][1].toFixed(1)}L${cross[m + 1][0].toFixed(1)} ${cross[m + 1][1].toFixed(1)}`);
      }
      const major = l % 4 === 0;
      out.push(`<path d="${segs.join('')}" fill="none" stroke="${pal.ink[major ? 0 : 1 + (l % (pal.ink.length - 1))]}" stroke-width="${(major ? 6 : 2.5) * k}" stroke-linecap="round"/>`);
    }
  } else if (kind === 'mosaic') {
    const cols = 6, s = W / cols, rows = Math.ceil(H / s);
    for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
      const x = q * s, y = r * s, bg = pick(pal.ink); let fg = pick(pal.ink); if (fg === bg) fg = pal.bg;
      out.push(`<rect x="${x}" y="${y}" width="${s + 1}" height="${s + 1}" fill="${bg}"/>`);
      const kind2 = Math.floor(rand() * 5), cx = x + (rand() < 0.5 ? 0 : s), cy = y + (rand() < 0.5 ? 0 : s);
      if (kind2 === 0) out.push(`<path d="M${cx} ${cy}L${cx === x ? x + s : x} ${cy}A${s} ${s} 0 0 ${(cx === x) === (cy === y) ? 1 : 0} ${cx} ${cy === y ? y + s : y}Z" fill="${fg}"/>`);
      else if (kind2 === 1) out.push(`<circle cx="${x + s / 2}" cy="${y + s / 2}" r="${s * 0.34}" fill="${fg}"/>`);
      else if (kind2 === 2) out.push(`<path d="M${x} ${y}L${x + s} ${y + s}L${rand() < 0.5 ? x : x + s} ${rand() < 0.5 ? y + s : y}Z" fill="${fg}"/>`);
      else if (kind2 === 3) for (let b = 0; b < 4; b++) out.push(`<rect x="${x}" y="${y + b * s / 4}" width="${s + 1}" height="${s / 8}" fill="${fg}"/>`);
      else out.push(`<circle cx="${x + s / 2}" cy="${y + s / 2}" r="${s * 0.36}" fill="none" stroke="${fg}" stroke-width="${s * 0.1}"/><circle cx="${x + s / 2}" cy="${y + s / 2}" r="${s * 0.1}" fill="${fg}"/>`);
    }
  } else if (kind === 'orbits') {
    for (let c = 0; c < 4; c++) {
      const cx = rand() * W, cy = H * (0.25 + rand() * 0.75), rings = 10 + Math.floor(rand() * 14);
      for (let i = 1; i <= rings; i++) {
        const r = i * (34 + rand() * 30) * k, len = 2 * Math.PI * r, dash = rand() < 0.5 ? '' : ` stroke-dasharray="${(len * (0.1 + rand() * 0.5)).toFixed(0)} ${(len * rand() * 0.4).toFixed(0)}"`;
        out.push(`<circle cx="${cx.toFixed(0)}" cy="${cy.toFixed(0)}" r="${r.toFixed(0)}" fill="none" stroke="${pick(pal.ink)}" stroke-width="${(2 + rand() * 12) * k}"${dash} transform="rotate(${(rand() * 360).toFixed(0)} ${cx.toFixed(0)} ${cy.toFixed(0)})"/>`);
      }
    }
  } else if (kind === 'network') {
    // a social-network drawing: separated communities, k-nearest links inside them,
    // preferential attachment that grows one hub per community, dashed weak ties between them
    const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
    const nComm = 5 + Math.floor(rand() * 2), centers = [];
    for (let tries = 0; centers.length < nComm && tries < 2000; tries++) {   // spread communities out
      const c = [W * (0.13 + rand() * 0.74), H * (0.40 + rand() * 0.50)];
      if (centers.every(([x, y]) => (x - c[0]) ** 2 + (y - c[1]) ** 2 > (0.27 * W) ** 2)) centers.push(c);
    }
    const nodes = [];
    centers.forEach(([cx, cy], c) => {
      const m = 9 + Math.floor(rand() * 6), spread = (75 + rand() * 35) * k;
      for (let i = 0; i < m; i++) nodes.push({ x: cx + gauss() * spread, y: cy + gauss() * spread, c, deg: 0 });
    });
    for (let i = 0; i < 12; i++) nodes.push({ x: W * (0.04 + rand() * 0.92), y: H * (0.04 + rand() * 0.94), c: -1 - i, deg: 0 });
    const edges = new Map(), key = (i, j) => (i < j ? `${i}-${j}` : `${j}-${i}`);
    const link = (i, j) => { if (i !== j && !edges.has(key(i, j))) { edges.set(key(i, j), [i, j]); nodes[i].deg++; nodes[j].deg++; } };
    const d2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
    nodes.forEach((a, i) => {
      const near = nodes.map((b, j) => [d2(a, b), j]).filter(([, j]) => j !== i).sort((p, q) => p[0] - q[0]);
      for (let s = 0; s < 2; s++) link(i, near[s][1]);
    });
    centers.forEach((_, c) => {                                       // rich get richer inside each community
      const mem = nodes.map((n, i) => [n, i]).filter(([n]) => n.c === c).map(([, i]) => i);
      for (let s = 0; s < mem.length; s++) {
        const tot = mem.reduce((z, i) => z + nodes[i].deg, 0); let r = rand() * tot, j = 0;
        while ((r -= nodes[mem[j]].deg) > 0 && j < mem.length - 1) j++;
        link(mem[Math.floor(rand() * mem.length)], mem[j]);
      }
    });
    const hubs = new Set(centers.map((_, c) => nodes.reduce((b, n, i) => (n.c === c && (b < 0 || n.deg > nodes[b].deg) ? i : b), -1)));
    const hubList = [...hubs];
    hubList.forEach((h, i) => link(h, hubList[(i + 1) % hubList.length]));   // weak ties: hubs bridge communities
    for (let s = 0; s < 4; s++) { const i = Math.floor(rand() * nodes.length), j = Math.floor(rand() * nodes.length); if (nodes[i].c !== nodes[j].c) link(i, j); }
    const maxDeg = Math.max(...nodes.map(n => n.deg));
    for (const [i, j] of edges.values()) {
      const a = nodes[i], b = nodes[j], weak = a.c !== b.c;
      out.push(`<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${weak ? pal.ink[2] : pal.ink[1]}" stroke-width="${(weak ? 3.5 : 5) * k}"${weak ? ` stroke-dasharray="${14 * k} ${10 * k}"` : ''} stroke-linecap="round"/>`);
    }
    nodes.forEach((n, i) => {
      const hub = hubs.has(i), r = (hub ? 40 : 13 + 20 * Math.sqrt(n.deg / maxDeg)) * k;
      const fill = hub ? pal.ink[0] : (n.c >= 0 && n.c % 2 === 0 ? pal.ink[3] : pal.bg);
      out.push(`<circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${r.toFixed(1)}" fill="${fill}" stroke="${pal.ink[0]}" stroke-width="${4 * k}"/>`);
      if (hub) out.push(`<circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${(r * 0.38).toFixed(1)}" fill="${pal.bg}"/>`);
    });
  } else if (kind === 'circuit') {
    // a circuit board: chips with pins, traces routed on a grid with 45-degree bends, via pads
    const g = 44 * k, nx = Math.floor(W / g), ny = Math.floor(H / g);
    const used = Array.from({ length: ny + 1 }, () => new Uint8Array(nx + 1));
    const free = (i, j) => i > 0 && j > 0 && i < nx && j < ny && !used[j][i];
    const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
    const chips = [], pins = [];
    for (let tries = 0; chips.length < 3 && tries < 400; tries++) {   // chips sit below the title card
      const w = 5 + Math.floor(rand() * 5), h = 4 + Math.floor(rand() * 4);
      const i0 = 3 + Math.floor(rand() * (nx - w - 6)), j0 = Math.floor(ny * 0.48) + Math.floor(rand() * (ny * 0.42 - h));
      if (chips.some(c => i0 < c.i0 + c.w + 4 && c.i0 < i0 + w + 4 && j0 < c.j0 + c.h + 4 && c.j0 < j0 + h + 4)) continue;
      chips.push({ i0, j0, w, h });
      for (let j = j0 - 1; j <= j0 + h + 1; j++) for (let i = i0 - 1; i <= i0 + w + 1; i++) if (used[j]) used[j][i] = 1;
      for (let i = i0 + 1; i < i0 + w; i++) { pins.push([i, j0 - 1, 6]); pins.push([i, j0 + h + 1, 2]); }
      for (let j = j0 + 1; j < j0 + h; j++) { pins.push([i0 - 1, j, 4]); pins.push([i0 + w + 1, j, 0]); }
    }
    const traces = [];
    const route = (i, j, d, maxLen) => {
      const pts = [[i, j]];
      for (let s = 0; s < maxLen; s++) {
        if (s > 2 && rand() < 0.16) d = (d + (rand() < 0.5 ? 1 : 7)) % 8;    // bend by 45 degrees
        const [di, dj] = DIRS[d], ni = i + di, nj = j + dj;
        if (!free(ni, nj) || (di && dj && (used[j][ni] && used[nj][i]))) break;  // no crossing on diagonals
        i = ni; j = nj; used[j][i] = 1; pts.push([i, j]);
      }
      if (pts.length > 2) traces.push(pts);
    };
    pins.forEach(([i, j, d]) => { if (rand() < 0.8) route(i, j, d, 8 + Math.floor(rand() * 40)); });
    for (let s = 0; s < 70; s++) {                                     // free-running traces fill the board
      const i = 1 + Math.floor(rand() * (nx - 1)), j = 1 + Math.floor(rand() * (ny - 1));
      if (free(i, j)) { used[j][i] = 1; route(i, j, Math.floor(rand() * 8), 6 + Math.floor(rand() * 30)); }
    }
    traces.forEach((pts, t) => {
      const wide = t % 5 === 0, sw = (wide ? 9 : 5) * k;
      out.push(`<path d="M${pts.map(([i, j]) => `${i * g} ${j * g}`).join('L')}" fill="none" stroke="${pal.ink[wide ? 0 : 1]}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"/>`);
      const [ei, ej] = pts[pts.length - 1];
      out.push(`<circle cx="${ei * g}" cy="${ej * g}" r="${13 * k}" fill="${pal.bg}" stroke="${pal.ink[0]}" stroke-width="${6 * k}"/>`);
    });
    chips.forEach(({ i0, j0, w, h }) => {
      for (const [i, j] of pins.filter(([i, j]) => i >= i0 - 1 && i <= i0 + w + 1 && j >= j0 - 1 && j <= j0 + h + 1)) {
        const x = i * g, y = j * g;
        out.push(`<rect x="${x - 9 * k}" y="${y - 9 * k}" width="${18 * k}" height="${18 * k}" fill="${pal.ink[2]}"/>`);
      }
      out.push(`<rect x="${i0 * g}" y="${j0 * g}" width="${w * g}" height="${h * g}" rx="${8 * k}" fill="${pal.ink[0]}"/>`);
      out.push(`<circle cx="${(i0 + 0.7) * g}" cy="${(j0 + 0.7) * g}" r="${10 * k}" fill="${pal.bg}"/>`);
    });
  } else if (kind === 'lanes') {
    // SIMT lanes, drawn only with vertical parallel lines: lines come in warps of 16 lanes;
    // lanes of a warp break at the same heights (lockstep issue); a divergent segment runs one
    // part of the warp, then the other part; each warp stalls at its own times (latency hiding)
    const lanes = 16, pitch = 11 * k, lw = 4.5 * k, gap = 46 * k, warpW = lanes * pitch;
    const nWarp = Math.floor((W + gap) / (warpW + gap)), x0 = (W - (nWarp * (warpW + gap) - gap)) / 2;
    for (let w = 0; w < nWarp; w++) {
      const shade = rand() < 0.3 ? pal.ink[1] : pal.ink[0], segs = [], ghost = [];
      let y = -rand() * 400 * k;
      while (y < H) {
        const len = (60 + rand() * 170) * k;
        const r = rand();
        if (r < 0.18) {                                        // divergence: mask, then its complement
          const split = 2 + Math.floor(rand() * (lanes - 3)), len2 = (50 + rand() * 120) * k;
          for (let l = 0; l < lanes; l++) (l < split ? segs : ghost).push([l, y, y + len]);
          for (let l = 0; l < lanes; l++) (l < split ? ghost : segs).push([l, y + len + 14 * k, y + len + 14 * k + len2]);
          y += len + len2 + 28 * k;
        } else {
          for (let l = 0; l < lanes; l++) segs.push([l, y, y + len]);
          y += len + (r < 0.42 ? (90 + rand() * 260) * k : 14 * k); // long stall, or next instruction
        }
      }
      const d = a => a.map(([l, a0, a1]) => `M${(x0 + w * (warpW + gap) + l * pitch + pitch / 2).toFixed(1)} ${a0.toFixed(1)}V${a1.toFixed(1)}`).join('');
      if (ghost.length) out.push(`<path d="${d(ghost)}" stroke="${pal.ink[3]}" stroke-width="${lw * 0.45}" opacity="0.6"/>`);
      out.push(`<path d="${d(segs)}" stroke="${shade}" stroke-width="${lw}"/>`);
    }
  } else if (kind === 'tree') {
    // a game / search tree growing from under the title card: MAX (▲) and MIN (▽) layers alternate,
    // leaves are terminal states; alpha-beta cuts leave dashed ghost stubs; one principal line is bold
    const D = 4, yTop = H * 0.47, yBot = H - 340 * k;
    let root, nLeaf, best = null;
    for (let tries = 0; tries < 400; tries++) {
      let leaves = 0;
      const grow = (d, cut) => {
        const n = { d, cut, kids: [] };
        if (d < D && !cut) {
          const b = d === 0 ? 3 : rand() < 0.35 ? 3 : 2;
          for (let i = 0; i < b; i++) n.kids.push(grow(d + 1, d >= 1 && i > 0 && rand() < 0.25));
        }
        if (!n.kids.length) leaves++;
        return n;
      };
      const t = grow(0, false), score = Math.abs(leaves - 22);
      if (!best || score < best[0]) best = [score, t, leaves];
      if (score <= 3) break;
    }
    [, root, nLeaf] = best;
    const step = (W * 0.9) / nLeaf; let li = 0;
    const place = n => {
      n.y = yTop + (yBot - yTop) * n.d / D;
      if (!n.kids.length) n.x = W * 0.05 + step * (li++ + 0.5);
      else { n.kids.forEach(place); n.x = n.kids.reduce((z, c) => z + c.x, 0) / n.kids.length; }
    };
    place(root);
    for (let n = root; n; ) {                                   // principal variation
      n.pv = true; const live = n.kids.filter(c => !c.cut); n = live.length ? pick(live) : null;
    }
    const r = Math.min(34 * k, step * 0.36), edges = [], nodes = [];
    const walk = n => n.kids.forEach(c => {
      const pv = n.pv && c.pv, x1 = n.x.toFixed(1), y1 = n.y.toFixed(1), x2 = c.x.toFixed(1), y2 = c.y.toFixed(1);
      edges.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c.cut ? pal.ink[3] : pv ? pal.ink[0] : pal.ink[1]}" stroke-width="${(pv ? 14 : c.cut ? 4 : 6) * k}"${c.cut ? ` stroke-dasharray="${12 * k} ${9 * k}"` : ''} stroke-linecap="round"/>`);
      if (c.cut) {                                              // pruning mark across the cut edge
        const mx = (n.x + c.x) / 2, my = (n.y + c.y) / 2, s = 14 * k;
        edges.push(`<path d="M${mx - s} ${my - s}L${mx + s} ${my + s}M${mx + s} ${my - s}L${mx - s} ${my + s}" stroke="${pal.ink[0]}" stroke-width="${5 * k}" stroke-linecap="round"/>`);
      }
      walk(c);
    });
    walk(root);
    const draw = n => {
      const x = n.x, y = n.y, leaf = !n.kids.length && !n.cut;
      const sw = 5 * k, fillMax = n.pv ? pal.ink[0] : pal.ink[1];
      if (n.cut) nodes.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r * 0.55).toFixed(1)}" fill="${pal.bg}" stroke="${pal.ink[3]}" stroke-width="${sw}" stroke-dasharray="${6 * k} ${5 * k}"/>`);
      else if (leaf) nodes.push(`<rect x="${(x - r * 0.7).toFixed(1)}" y="${(y - r * 0.7).toFixed(1)}" width="${(r * 1.4).toFixed(1)}" height="${(r * 1.4).toFixed(1)}" fill="${n.pv ? pal.ink[0] : pal.ink[3]}" stroke="${pal.ink[0]}" stroke-width="${sw}"/>`);
      else if (n.d % 2 === 0) nodes.push(`<path d="M${x} ${y - r}L${x + r * 1.1} ${y + r * 0.8}L${x - r * 1.1} ${y + r * 0.8}Z" fill="${fillMax}" stroke="${pal.ink[0]}" stroke-width="${sw}" stroke-linejoin="round"/>`);
      else nodes.push(`<path d="M${x} ${y + r}L${x + r * 1.1} ${y - r * 0.8}L${x - r * 1.1} ${y - r * 0.8}Z" fill="${n.pv ? pal.ink[2] : pal.bg}" stroke="${pal.ink[0]}" stroke-width="${sw}" stroke-linejoin="round"/>`);
      n.kids.forEach(draw);
    };
    draw(root);
    out.push(...edges, ...nodes);
  } else if (kind === 'merge') {
    // merge sort drawn with bars: an unsorted row splits into halves down to single bars,
    // then the halves merge back, each merged group sorted, until one sorted row remains
    const n = 8, D = 3, rows = 2 * D + 1, yTop = H * 0.44, yBot = H - 320 * k;
    const vals = Array.from({ length: n }, (_, i) => i + 1);
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [vals[i], vals[j]] = [vals[j], vals[i]]; }
    const rowH = (yBot - yTop) / rows, barMax = rowH * 0.74, gap0 = 70 * k;
    const pitch = (W * 0.74 - gap0 * (n - 1)) / n;          // widest row: every bar on its own
    const layout = d => {                                     // x of each slot when groups have size n/2^d
      const size = n >> d, gap = gap0 * Math.sqrt(d / D), xs = [];
      for (let i = 0; i < n; i++) xs.push(i * pitch + Math.floor(i / size) * gap);
      const w = xs[n - 1] + pitch; return xs.map(x => x + (W - w) / 2);
    };
    const groupsAt = (d, sorted) => {
      const size = n >> d, g = [];
      for (let s = 0; s < n; s += size) { const a = vals.slice(s, s + size); g.push(sorted ? a.sort((p, q) => p - q) : a); }
      return g.flat();
    };
    const plan = [];                                          // [depth, sorted?] per row, top to bottom
    for (let d = 0; d <= D; d++) plan.push([d, false]);
    for (let d = D - 1; d >= 0; d--) plan.push([d, true]);
    const centers = [];
    plan.forEach(([d, sorted], r) => {
      const xs = layout(d), row = d === D ? vals : groupsAt(d, sorted), base = yTop + (r + 1) * rowH - rowH * 0.12;
      const last = r === rows - 1, size = n >> d, cs = [];
      row.forEach((v, i) => {
        const h = barMax * (0.12 + 0.88 * v / n);
        const fill = last ? pal.ink[0] : sorted ? pal.ink[1] : (r === 0 ? pal.ink[2] : pal.ink[3]);
        out.push(`<rect x="${xs[i].toFixed(1)}" y="${(base - h).toFixed(1)}" width="${(pitch * 0.7).toFixed(1)}" height="${h.toFixed(1)}" fill="${fill}"/>`);
      });
      for (let s = 0; s < n; s += size) cs.push([(xs[s] + xs[s + size - 1] + pitch * 0.7) / 2, base]);
      centers.push({ cs, top: base - barMax - 10 * k, base: base + 8 * k });
    });
    for (let r = 0; r + 1 < rows; r++) {                       // connectors between a group and its halves / merge
      const A = centers[r], B = centers[r + 1], down = A.cs.length < B.cs.length;
      const parents = down ? A.cs : B.cs, kids = down ? B.cs : A.cs;
      kids.forEach((c, i) => {
        const p = parents[Math.floor(i / 2)], y1 = A.base, y2 = B.top;
        const [x1, x2] = down ? [p[0], c[0]] : [c[0], p[0]];
        out.push(`<path d="M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}" stroke="${pal.ink[2]}" stroke-width="${5 * k}" fill="none" stroke-linecap="round"/>`);
      });
    }
  } else if (kind === 'mesh') {
    // a tiny 3D scene: flat-shaded cubes on a perspective floor grid, lit by a point light that
    // casts projected shadows; back faces are culled and faces painted back to front
    const yTop = H * 0.45, yBot = H - 300 * k;
    const sub = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const norm = a => { const l = Math.hypot(...a); return a.map(v => v / l); };
    const eye = [1.5, 7.5, 17], at = [0, 0.8, 0];
    const wv = norm(sub(eye, at)), uv = norm(cross([0, 1, 0], wv)), vv = cross(wv, uv);
    const cam = p => { const d = sub(p, eye); return [dot(d, uv), dot(d, vv), dot(d, wv)]; };
    const proj = p => { const c = cam(p); return [c[0] / -c[2], c[1] / -c[2], -c[2]]; };
    const light = [-7 + rand() * 2, 11, 7];
    const cubes = [], spots = [[-2.2, 0.4], [2.0, -2.2], [1.9, 2.4]];
    [1.35, 0.95, 0.7].forEach((s, i) => {
      const x = spots[i][0] + (rand() - 0.5) * 0.6, z = spots[i][1] + (rand() - 0.5) * 0.6;
      const a = rand() * Math.PI / 2, ca = Math.cos(a), sa = Math.sin(a);
      const V = [];
      for (const dx of [-1, 1]) for (const dy of [-1, 1]) for (const dz of [-1, 1])
        V.push([x + s * (dx * ca + dz * sa), s + s * dy, z + s * (-dx * sa + dz * ca)]);
      cubes.push({ V, c: [x, s, z] });
    });
    const FACES = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
    const shadowOf = P => { const t = light[1] / (light[1] - P[1]); return [light[0] + (P[0] - light[0]) * t, 0, light[2] + (P[2] - light[2]) * t]; };
    const hull = pts => {                                    // monotone chain, 2D
      const s = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const lo = [], up = [];
      for (const p of s) { while (lo.length > 1 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
      for (const p of s.reverse()) { while (up.length > 1 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
      return lo.slice(0, -1).concat(up.slice(0, -1));
    };
    // fit the cubes and their shadows into the art area
    const all = cubes.flatMap(cb => cb.V.concat(cb.V.map(shadowOf))).map(proj);
    const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const S = Math.min(W * 0.84 / (x1 - x0), (yBot - yTop - 80 * k) / (y1 - y0));
    const ox = W / 2 - S * (x0 + x1) / 2, oy = (yTop + 80 * k + yBot) / 2 + S * (y0 + y1) / 2;
    const scr = p => { const q = proj(p); return [ox + S * q[0], oy - S * q[1]]; };
    const pts = a => a.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L');
    const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const [dk, lt] = [hex(pal.ink[0]), hex(pal.ink[4] || pal.bg)];
    const shade = t => '#' + dk.map((v, i) => Math.round(v + (lt[i] - v) * t).toString(16).padStart(2, '0')).join('');
    const grid = [];                                         // floor grid, clipped in front of the eye
    const seg = (a, b) => {
      const ca = cam(a)[2], cb = cam(b)[2], near = -1.5;
      if (ca > near && cb > near) return;
      if (ca > near) a = a.map((v, i) => v + (b[i] - v) * (ca - near) / (ca - cb));
      if (cb > near) b = b.map((v, i) => v + (a[i] - v) * (cb - near) / (cb - ca));
      let [p, q] = [scr(a), scr(b)];                         // keep the part below yTop (screen space)
      if (p[1] < yTop && q[1] < yTop) return;
      if (p[1] < yTop) p = [p[0] + (q[0] - p[0]) * (yTop - p[1]) / (q[1] - p[1]), yTop];
      if (q[1] < yTop) q = [q[0] + (p[0] - q[0]) * (yTop - q[1]) / (p[1] - q[1]), yTop];
      grid.push(`M${pts([p, q])}`);
    };
    for (let g = -14; g <= 14; g++) { seg([g, 0, -30], [g, 0, 12]); }
    for (let g = -30; g <= 12; g++) { seg([-14, 0, g], [14, 0, g]); }
    out.push(`<path d="${grid.join('')}" stroke="${pal.ink[3]}" stroke-width="${3 * k}" fill="none"/>`);
    cubes.forEach(cb => out.push(`<path d="M${pts(hull(cb.V.map(shadowOf).map(scr)))}Z" fill="${pal.ink[2]}" opacity="0.55"/>`));
    const faces = [];
    cubes.forEach(cb => FACES.forEach(f => {
      const P = f.map(i => cb.V[i]), ctr = P.reduce((a, p) => a.map((v, i) => v + p[i] / 4), [0, 0, 0]);
      const n = norm(sub(ctr, cb.c));
      if (dot(n, sub(eye, ctr)) <= 0) return;                // back-face culling
      const lam = Math.max(0, dot(n, norm(sub(light, ctr))));
      faces.push({ P, depth: Math.hypot(...sub(ctr, eye)), t: 0.2 + 0.8 * lam });
    }));
    faces.sort((a, b) => b.depth - a.depth);                 // painter's algorithm
    faces.forEach(f => out.push(`<path d="M${pts(f.P.map(scr))}Z" fill="${shade(f.t)}" stroke="${pal.ink[0]}" stroke-width="${6 * k}" stroke-linejoin="round"/>`));
    const lp = scr(light), r = 26 * k;                       // the light, if it lands in view
    if (lp[1] > yTop + 60 * k && lp[1] < H - 300 * k) out.push(`<circle cx="${lp[0].toFixed(1)}" cy="${lp[1].toFixed(1)}" r="${r}" fill="${pal.bg}" stroke="${pal.ink[0]}" stroke-width="${5 * k}"/>`);
  } else if (kind === 'pointers') {
    // box-circle diagrams of a heap: a box is a location, the circle inside it its value; pointer
    // values are dots with arrows to the location they hold. A linked list of three-field structs,
    // an alias (two pointers into one int), a pointer to a pointer, a dangling reference (dashed
    // box crossed out) and an unreachable garbage node (faded, dashed)
    const yTop = H * 0.47, yBot = H - 320 * k, n = 4;
    const cs = Math.min(W * 0.1, (yBot - yTop) / 7), pd = cs * 0.14, sw = 6 * k;
    const ah = (x1, y1, x2, y2, col, w = sw) => {              // arrowhead at (x2, y2), pointing along the end tangent
      const a = Math.atan2(y2 - y1, x2 - x1), L = 30 * k, s = 0.42;
      return `<path d="M${x2.toFixed(1)} ${y2.toFixed(1)}L${(x2 - L * Math.cos(a - s)).toFixed(1)} ${(y2 - L * Math.sin(a - s)).toFixed(1)}L${(x2 - L * Math.cos(a + s)).toFixed(1)} ${(y2 - L * Math.sin(a + s)).toFixed(1)}Z" fill="${col}" stroke="${col}" stroke-width="${w * 0.5}" stroke-linejoin="round"/>`;
    };
    const arrows = [], boxes = [];
    const arrow = (x1, y1, cx1, cy1, cx2, cy2, x2, y2, col = pal.ink[0], dash = false) => {
      arrows.push(`<path d="M${x1.toFixed(1)} ${y1.toFixed(1)}C${cx1.toFixed(1)} ${cy1.toFixed(1)} ${cx2.toFixed(1)} ${cy2.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round"${dash ? ` stroke-dasharray="${16 * k} ${11 * k}"` : ''}/>`);
      arrows.push(ah(cx2, cy2, x2, y2, col));
    };
    const cell = (x, y, v, o = {}) => {                       // v: 'val' | 'ptr' | 'null' | 'empty'
      const s = o.s || cs, ink = o.faded ? pal.ink[3] : pal.ink[0], dash = o.dash ? ` stroke-dasharray="${14 * k} ${10 * k}"` : '';
      boxes.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${s.toFixed(1)}" height="${s.toFixed(1)}" fill="${pal.bg}" stroke="${ink}" stroke-width="${sw}"${dash}/>`);
      const cx = x + s / 2, cy = y + s / 2, r = s * 0.3;
      if (v !== 'empty') boxes.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${v === 'val' ? (o.faded ? pal.ink[4] : pal.ink[2]) : pal.bg}" stroke="${ink}" stroke-width="${sw * 0.8}"/>`);
      if (v === 'ptr') boxes.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(r * 0.3).toFixed(1)}" fill="${ink}"/>`);
      if (v === 'null') boxes.push(`<path d="M${(cx - r * 0.7).toFixed(1)} ${(cy + r * 0.7).toFixed(1)}L${(cx + r * 0.7).toFixed(1)} ${(cy - r * 0.7).toFixed(1)}" stroke="${ink}" stroke-width="${sw * 0.8}" stroke-linecap="round"/>`);
      if (o.cross) boxes.push(`<path d="M${(x + s * 0.2).toFixed(1)} ${(y + s * 0.2).toFixed(1)}L${(x + s * 0.8).toFixed(1)} ${(y + s * 0.8).toFixed(1)}M${(x + s * 0.8).toFixed(1)} ${(y + s * 0.2).toFixed(1)}L${(x + s * 0.2).toFixed(1)} ${(y + s * 0.8).toFixed(1)}" stroke="${pal.ink[1]}" stroke-width="${sw}" stroke-linecap="round"/>`);
      return { x, y, cx, cy, s };
    };
    const struct = (x, y, last, faded) => {                   // fields a (int), next (struct T *), b (int *)
      const ink = faded ? pal.ink[3] : pal.ink[0];
      boxes.push(`<rect x="${(x - pd).toFixed(1)}" y="${(y - pd).toFixed(1)}" width="${(cs + 2 * pd).toFixed(1)}" height="${(3 * cs + 2 * pd).toFixed(1)}" rx="${(pd * 1.2).toFixed(1)}" fill="${faded ? pal.bg : pal.ink[4]}" stroke="${ink}" stroke-width="${sw * 1.3}"${faded ? ` stroke-dasharray="${18 * k} ${12 * k}"` : ''}/>`);
      const a = cell(x, y, 'val', { faded }), nx = cell(x, y + cs, last ? 'null' : 'ptr', { faded }), b = cell(x, y + 2 * cs, 'ptr', { faded });
      return [a, b, nx];
    };
    // the list: n structs across the middle band, gently staggered
    const span = W * 0.8, gap = (span - n * cs) / (n - 1), x0 = (W - span) / 2;
    const yMid = yTop + cs * 1.55;
    const nodes = Array.from({ length: n }, (_, i) => {
      const x = x0 + i * (cs + gap), y = yMid + (i % 2 ? 1 : -1) * cs * 0.18 + (rand() - 0.5) * cs * 0.2;
      return { x, y, f: struct(x, y, i === n - 1, false) };
    });
    nodes.forEach((nd, i) => {                                 // next pointers
      if (i === n - 1) return;
      const a = nd.f[2], b = nodes[i + 1];
      arrow(a.cx, a.cy, a.cx + gap * 0.75, a.cy, b.x - gap * 0.6, b.y + cs * 0.5, b.x - pd - 4 * k, b.y + cs * 0.5);
    });
    // roots: list head, a second pointer into the list, and a pointer to the head pointer
    const rootY = yTop - cs * 0.1, rs = cs * 0.75;
    const head = cell(nodes[0].x + (cs - rs) / 2, rootY, 'ptr', { s: rs });
    const mid = cell(nodes[2].x + (cs - rs) / 2, rootY, 'ptr', { s: rs });
    const pp = cell((head.x + mid.x) / 2, rootY, 'ptr', { s: rs });
    arrow(head.cx, head.cy, head.cx, head.cy + rs * 0.5, nodes[0].x + cs / 2, nodes[0].y - cs * 0.6, nodes[0].x + cs / 2, nodes[0].y - pd - 4 * k);
    arrow(mid.cx, mid.cy, mid.cx, mid.cy + rs * 0.5, nodes[2].x + cs / 2, nodes[2].y - cs * 0.6, nodes[2].x + cs / 2, nodes[2].y - pd - 4 * k);
    arrow(pp.cx, pp.cy, pp.cx - rs * 0.6, pp.cy - rs * 1.1, head.x + rs * 1.6, head.cy - rs * 0.9, head.x + rs + 4 * k, head.cy - rs * 0.15);
    // ints on the bottom row: node 0 and node 1 alias one int; node 2 owns one; node 3 dangles
    const iy = yBot - cs * 1.1;
    const intA = cell((nodes[0].f[1].cx + nodes[1].f[1].cx) / 2 - cs / 2, iy, 'val');
    const intB = cell(nodes[2].x, iy + cs * 0.05, 'val');
    const dang = cell(nodes[3].x, iy, 'empty', { dash: true, cross: true });
    const down = (src, dst, dx, col, dash) => arrow(src.cx, src.cy, src.cx, src.cy + cs * 0.9, dst.cx - dx, dst.y - cs * 0.7, dst.cx, dst.y - 4 * k, col, dash);
    down(nodes[0].f[1], intA, -cs * 0.25);
    down(nodes[1].f[1], intA, cs * 0.25);
    down(nodes[2].f[1], intB, 0);
    down(nodes[3].f[1], dang, cs * 0.2, pal.ink[1], true);
    // garbage: an unreachable struct between the int row and the list, still pointing at an int
    const gs = cs * 0.62, gx = (intA.x + intA.s + intB.x) / 2 - gs, gy = iy + cs * 0.35;
    const gb = [cell(gx, gy, 'val', { s: gs, faded: true }), cell(gx + gs, gy, 'ptr', { s: gs, faded: true })];
    boxes.unshift(`<rect x="${(gx - pd).toFixed(1)}" y="${(gy - pd).toFixed(1)}" width="${(2 * gs + 2 * pd).toFixed(1)}" height="${(gs + 2 * pd).toFixed(1)}" rx="${pd.toFixed(1)}" fill="${pal.bg}" stroke="${pal.ink[3]}" stroke-width="${sw * 1.2}" stroke-dasharray="${18 * k} ${12 * k}"/>`);
    arrow(gb[1].cx, gb[1].cy, gb[1].cx + gs * 0.5, gb[1].cy - gs * 0.9, intB.x - gs * 0.7, intB.cy - gs * 0.4, intB.x - 4 * k, intB.cy, pal.ink[3]);
    out.push(...boxes, ...arrows);
  } else if (kind === 'pipeline') {
    // a five-stage pipeline diagram (instructions down, clock cycles across) in the textbook
    // glyphs: instruction memory, register file (right half shaded = read, left half = write),
    // ALU, data memory. A load-use bubble delays the later instructions by one cycle; forwarding
    // arrows run from one instruction's ALU / memory output into the next one's ALU input.
    // A clock square wave runs across the top.
    const yTop = H * 0.47, yBot = H - 300 * k, m = 90 * k, n = 5, slots = 10;
    const sw = (W - 2 * m) / slots, rh = (yBot - yTop - 90 * k) / n, g = Math.min(sw * 0.9, rh * 0.74), lw = 6 * k;
    const ink = pal.ink[0], under = [], glyphs = [], fwd = [];
    const clk = []; for (let s = 0; s <= slots; s++) { const x = m + s * sw; clk.push(`${s ? 'L' : 'M'}${x.toFixed(1)} ${(yTop + 50 * k).toFixed(1)}V${(yTop).toFixed(1)}H${(x + sw / 2).toFixed(1)}V${(yTop + 50 * k).toFixed(1)}`); }
    under.push(`<path d="${clk.join('')}H${(W - m).toFixed(1)}" fill="none" stroke="${pal.ink[1]}" stroke-width="${4 * k}" stroke-linejoin="round"/>`);
    for (let s = 0; s <= slots; s++) under.push(`<path d="M${(m + s * sw).toFixed(1)} ${(yTop + 70 * k).toFixed(1)}V${(yBot).toFixed(1)}" stroke="${pal.ink[3]}" stroke-width="${2.5 * k}" stroke-dasharray="${10 * k} ${12 * k}"/>`);
    const mem = (cx, cy, shade) => glyphs.push(`<rect x="${(cx - g * 0.32).toFixed(1)}" y="${(cy - g * 0.42).toFixed(1)}" width="${(g * 0.64).toFixed(1)}" height="${(g * 0.84).toFixed(1)}" fill="${shade ? pal.ink[2] : pal.bg}" stroke="${ink}" stroke-width="${lw}"/>`);
    const reg = (cx, cy, half) => {                             // half: 'r' read (right shaded) | 'w' write (left shaded)
      const w = g * 0.36, h = g * 0.84, x = cx - w / 2, y = cy - h / 2;
      glyphs.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${pal.bg}" stroke="${ink}" stroke-width="${lw}"/>`);
      glyphs.push(`<rect x="${(half === 'r' ? cx : x).toFixed(1)}" y="${y.toFixed(1)}" width="${(w / 2).toFixed(1)}" height="${h.toFixed(1)}" fill="${pal.ink[2]}" stroke="${ink}" stroke-width="${lw}"/>`);
    };
    const alu = (cx, cy) => {                                   // the notched ALU outline
      const w = g * 0.46, h = g * 0.9, x = cx - w / 2, y = cy - h / 2;
      const pts = [[x, y], [x + w, y + h * 0.28], [x + w, y + h * 0.72], [x, y + h], [x, y + h * 0.6], [x + w * 0.3, y + h * 0.5], [x, y + h * 0.4]];
      glyphs.push(`<path d="M${pts.map(([a, b]) => `${a.toFixed(1)} ${b.toFixed(1)}`).join('L')}Z" fill="${pal.ink[4]}" stroke="${ink}" stroke-width="${lw}" stroke-linejoin="round"/>`);
      return { xin: x, xout: x + w, y: cy };
    };
    const rows = [];
    for (let r = 0; r < n; r++) {
      const cy = yTop + 90 * k + (r + 0.5) * rh;
      let start = r + (r >= 2 ? 1 : 0); const t = [];                 // slot of each stage
      for (let s = 0; s < 5; s++) t.push(start + s + (r === 1 && s >= 2 ? 1 : 0));
      const X = s => m + (t[s] + 0.5) * sw;
      under.push(`<path d="M${X(0).toFixed(1)} ${cy.toFixed(1)}H${X(4).toFixed(1)}" stroke="${ink}" stroke-width="${lw}"/>`);
      mem(X(0), cy, false); reg(X(1), cy, 'r'); const a = alu(X(2), cy); mem(X(3), cy, r === 0); reg(X(4), cy, 'w');
      for (let s = 0; s < 4; s++) if (t[s + 1] - t[s] === 1) {      // pipeline registers between stages
        const x = m + (t[s] + 1) * sw;
        glyphs.push(`<rect x="${(x - 5 * k).toFixed(1)}" y="${(cy - g * 0.5).toFixed(1)}" width="${(10 * k).toFixed(1)}" height="${g.toFixed(1)}" fill="${pal.ink[1]}"/>`);
      }
      if (r === 1) {                                              // the load-use bubble
        const bx = m + (t[1] + 1.5) * sw;
        glyphs.push(`<circle cx="${bx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(g * 0.34).toFixed(1)}" fill="${pal.bg}" stroke="${pal.ink[1]}" stroke-width="${lw}" stroke-dasharray="${12 * k} ${9 * k}"/>`);
      }
      rows.push({ cy, X, a, t });
    }
    const curve = (x1, y1, x2, y2) => {
      const c1 = [x1 + sw * 0.25, y1 + (y2 - y1) * 0.55], c2 = [x2 - sw * 0.35, y2 - (y2 - y1) * 0.15];
      fwd.push(`<path d="M${x1.toFixed(1)} ${y1.toFixed(1)}C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${ink}" stroke-width="${lw * 1.2}" stroke-linecap="round"/>`);
      const a = Math.atan2(y2 - c2[1], x2 - c2[0]), L = 30 * k, s = 0.42;
      fwd.push(`<path d="M${x2.toFixed(1)} ${y2.toFixed(1)}L${(x2 - L * Math.cos(a - s)).toFixed(1)} ${(y2 - L * Math.sin(a - s)).toFixed(1)}L${(x2 - L * Math.cos(a + s)).toFixed(1)} ${(y2 - L * Math.sin(a + s)).toFixed(1)}Z" fill="${ink}"/>`);
      fwd.push(`<circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="${(9 * k).toFixed(1)}" fill="${ink}"/>`);
    };
    const R = rows;
    curve(R[0].X(3) + g * 0.32, R[0].cy + g * 0.2, R[1].a.xin, R[1].cy - g * 0.22);   // MEM -> EX after the bubble
    curve(R[1].a.xout, R[1].cy + g * 0.1, R[2].a.xin, R[2].cy - g * 0.22);           // EX/MEM -> EX
    curve(R[2].X(3) + g * 0.32, R[2].cy + g * 0.2, R[4].a.xin, R[4].cy - g * 0.22);  // MEM/WB -> EX, two rows down
    out.push(...under, ...glyphs, ...fwd);
  } else if (kind === 'automaton') {
    // the textbook DFA for binary numbers divisible by three: states q0 (start, accept), q1, q2 in a
    // row, paired arcs between neighbours, self-loops on the ends, a start arrow; below it a Turing
    // machine tape holding 110 (six) with the head past the input
    const yTop = H * 0.47, yBot = H - 300 * k, m = 150 * k, lw = 7 * k, ink = pal.ink[0];
    const r = Math.min(W * 0.085, (yBot - yTop) * 0.16), cy = yTop + (yBot - yTop) * 0.4;
    const xs = [m + r + 130 * k, 0, W - m - r]; xs[1] = (xs[0] + xs[2]) / 2;
    const edges = [], nodes = [], labels = [];
    const f = v => v.toFixed(1);
    const head = (x2, y2, a) => { const L = 34 * k, s = 0.4; return `<path d="M${f(x2)} ${f(y2)}L${f(x2 - L * Math.cos(a - s))} ${f(y2 - L * Math.sin(a - s))}L${f(x2 - L * Math.cos(a + s))} ${f(y2 - L * Math.sin(a + s))}Z" fill="${ink}"/>`; };
    const label = (x, y, t) => labels.push(`<text x="${f(x)}" y="${f(y)}" font-family="'Times New Roman', Times, serif" font-style="italic" font-size="${f(54 * k)}" fill="${ink}" text-anchor="middle" dominant-baseline="central">${t}</text>`);
    const arc = (i, j, up, t) => {                              // quadratic arc from state i to j, above (up) or below
      const s = up ? -1 : 1, a0 = (i < j ? 0 : Math.PI) + s * (i < j ? 0.55 : -0.55), a1 = (i < j ? Math.PI : 0) - s * (i < j ? 0.55 : -0.55);
      const x1 = xs[i] + r * Math.cos(a0), y1 = cy + r * Math.sin(a0), x2 = xs[j] + r * Math.cos(a1), y2 = cy + r * Math.sin(a1);
      const qx = (x1 + x2) / 2, qy = cy + s * r * 1.25;
      edges.push(`<path d="M${f(x1)} ${f(y1)}Q${f(qx)} ${f(qy)} ${f(x2)} ${f(y2)}" fill="none" stroke="${ink}" stroke-width="${lw}" stroke-linecap="round"/>`);
      edges.push(head(x2, y2, Math.atan2(y2 - qy, x2 - qx)));
      label(qx, (y1 + 2 * qy + y2) / 4 + s * 44 * k, t);
    };
    const loop = (i, t) => {                                    // self-loop above the state
      const a0 = -Math.PI / 2 - 0.5, a1 = -Math.PI / 2 + 0.5;
      const x1 = xs[i] + r * Math.cos(a0), y1 = cy + r * Math.sin(a0), x2 = xs[i] + r * Math.cos(a1), y2 = cy + r * Math.sin(a1);
      const c1 = [xs[i] - r * 1.15, cy - r * 2.3], c2 = [xs[i] + r * 1.15, cy - r * 2.3];
      edges.push(`<path d="M${f(x1)} ${f(y1)}C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(x2)} ${f(y2)}" fill="none" stroke="${ink}" stroke-width="${lw}" stroke-linecap="round"/>`);
      edges.push(head(x2, y2, Math.atan2(y2 - c2[1], x2 - c2[0])));
      label(xs[i], cy - r * 2.3, t);
    };
    arc(0, 1, true, '1'); arc(1, 0, false, '1'); arc(1, 2, true, '0'); arc(2, 1, false, '0');
    loop(0, '0'); loop(2, '1');
    const sx = xs[0] - r - 120 * k;                             // start arrow
    edges.push(`<path d="M${f(sx)} ${f(cy)}H${f(xs[0] - r - 4 * k)}" stroke="${ink}" stroke-width="${lw}" stroke-linecap="round"/>`, head(xs[0] - r - 2 * k, cy, 0));
    xs.forEach((x, i) => {
      nodes.push(`<circle cx="${f(x)}" cy="${f(cy)}" r="${f(r)}" fill="${i === 0 ? pal.ink[4] : pal.bg}" stroke="${ink}" stroke-width="${lw}"/>`);
      if (i === 0) nodes.push(`<circle cx="${f(x)}" cy="${f(cy)}" r="${f(r * 0.8)}" fill="none" stroke="${ink}" stroke-width="${lw}"/>`);
      nodes.push(`<text x="${f(x)}" y="${f(cy)}" font-family="'Times New Roman', Times, serif" font-style="italic" font-size="${f(r * 0.62)}" fill="${ink}" text-anchor="middle" dominant-baseline="central">q<tspan font-size="${f(r * 0.4)}" dy="${f(r * 0.16)}">${i}</tspan></text>`);
    });
    // the tape: cells across the bottom band, input 110 then blanks, head under the first blank
    const nc = 9, cw = (W - 2 * m) / nc, ty = yBot - cw * 1.25, sym = ['1', '1', '0', '⊔', '⊔', '⊔', '⊔', '⊔', '⊔'], hp = 3;
    for (let c = 0; c < nc; c++) {
      const x = m + c * cw;
      nodes.push(`<rect x="${f(x)}" y="${f(ty)}" width="${f(cw)}" height="${f(cw)}" fill="${c === hp ? pal.ink[4] : pal.bg}" stroke="${ink}" stroke-width="${lw * 0.8}"/>`);
      nodes.push(`<text x="${f(x + cw / 2)}" y="${f(ty + cw / 2)}" font-family="'Times New Roman', Times, serif" font-size="${f(cw * 0.5)}" fill="${c < 3 ? ink : pal.ink[2]}" text-anchor="middle" dominant-baseline="central">${sym[c]}</text>`);
    }
    nodes.push(`<path d="M${f(W - m)} ${f(ty)}h${f(60 * k)}M${f(W - m)} ${f(ty + cw)}h${f(60 * k)}" stroke="${ink}" stroke-width="${lw * 0.8}" stroke-dasharray="${12 * k} ${10 * k}"/>`);
    const hx = m + (hp + 0.5) * cw, hy = ty - 18 * k;           // the head: a triangle pointing down at its cell
    nodes.push(`<path d="M${f(hx)} ${f(hy)}L${f(hx - cw * 0.32)} ${f(hy - cw * 0.5)}L${f(hx + cw * 0.32)} ${f(hy - cw * 0.5)}Z" fill="${ink}"/>`);
    out.push(...edges, ...nodes, ...labels);
  } else throw new Error(`unknown cover art "${kind}" (choose: ${ARTS.join(', ')})`);
  return out.join('\n');
}
function abstract(p, chapterFiles, X) {
  const { W, H, k, T, c, footer, pal } = X;
  const kind = c.art || ARTS[X.seed % ARTS.length];
  const [tb, yEnd] = titleBlock(240, 300, W / k - 480, X);
  const cardH = (yEnd + 120 - 260) * k;
  const card = `<rect x="${160 * k}" y="${260 * k}" width="${W - 320 * k}" height="${cardH}" fill="#fff" stroke="#111" stroke-width="${6 * k}"/>`;
  const foot = footer ? `<rect x="${160 * k}" y="${H - 250 * k}" width="${W - 320 * k}" height="${120 * k}" fill="#fff" stroke="#111" stroke-width="${4 * k}"/>${T(W / k / 2, H / k - 172, 46, footer, 400, '#333', 'middle')}` : '';
  return svgDoc(X, `${art(kind, X)}\n${card}${tb}${foot}`, pal.bg);
}

// ---------- entry points ----------
const STYLES = { plain, figures, abstract };
function renderCover(p, chapterFiles, outFile, opts = {}) {
  const X = ctx(p, opts);
  const style = X.c.style || 'plain';
  if (!STYLES[style]) throw new Error(`unknown cover style "${style}" (choose: ${Object.keys(STYLES).join(', ')})`);
  const svg = STYLES[style](p, chapterFiles, X);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, new Resvg(svg, { font: { loadSystemFonts: true } }).render().asPng());
  return outFile;
}
const makeCover = (p, chapterFiles, outFile) => renderCover(p, chapterFiles, outFile);

function gallery(p, chapterFiles, dir, opts = {}) {
  const abstracts = ARTS.map(a => [`abstract-${a}`, { style: 'abstract', art: a }]);
  const onlyAbstract = opts.style === 'abstract';             // --style abstract: just the generative arts
  const variants = onlyAbstract ? abstracts
    : [['plain', {}], ['figures', { style: 'figures' }], ['figures-3', { style: 'figures', count: 3 }], ...abstracts];
  const files = variants.map(([name, o]) => [name, renderCover(p, chapterFiles, path.join(dir, `${name}.png`), { ...opts, ...o })]);
  const [W, H] = p.device.screen || [1980, 2640], tw = 360, th = Math.round(tw * H / W), cols = 4, rows = Math.ceil(files.length / cols);
  const cells = files.map(([name, f], i) => {
    const x = 30 + (i % cols) * (tw + 30), y = 30 + Math.floor(i / cols) * (th + 80);
    return `<image x="${x}" y="${y}" width="${tw}" height="${th}" xlink:href="data:image/png;base64,${fs.readFileSync(f).toString('base64')}"/><rect x="${x}" y="${y}" width="${tw}" height="${th}" fill="none" stroke="#999"/><text x="${x + tw / 2}" y="${y + th + 44}" font-family="Helvetica, Arial, sans-serif" font-size="28" text-anchor="middle">${name}</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${30 + cols * (tw + 30)}" height="${30 + rows * (th + 80)}"><rect width="100%" height="100%" fill="#fff"/>${cells}</svg>`;
  const contact = path.join(dir, 'contact.png');
  fs.writeFileSync(contact, new Resvg(svg, { font: { loadSystemFonts: true } }).render().asPng());
  return [files, contact];
}

module.exports = { makeCover, renderCover, ARTS, PALETTES };

if (require.main === module) {
  const { loadProject, parseArgs, chapterFiles } = require('./lib');
  const argv = process.argv.slice(2), gallery_ = argv.includes('--gallery');
  const a = parseArgs(argv.filter(x => x !== '--gallery'));
  const { out, ...opts } = a.opts;
  const p = loadProject(a.target, a.edition), ch = chapterFiles(p);
  if (gallery_) {
    const [files, contact] = gallery(p, ch, out || path.join(p.work, 'covers', p.edition), opts);
    files.forEach(([n, f]) => console.log(`${n.padEnd(18)} ${f}`)); console.log('contact sheet ->', contact);
  } else {
    console.log('cover ->', renderCover(p, ch, out || path.join(p.work, `epub-${p.id}`, 'cover.png'), opts));
  }
}
