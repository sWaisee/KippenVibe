/* kv3d.js – 3D-Ansicht der ASCII-Raucherpause (Stand: spielbarer Kern, Zone 1 "Raucherecke")
 *
 * Eigener kleiner Software-Renderer: Dreiecke und ASCII-Billboards werden in ein Zeichenraster
 * gerechnet (je Zelle ein Zeichen, eine Farbe und eine Tiefe) und dann auf ein <canvas> geschrieben.
 *
 * Die Spiellogik bleibt komplett in SMOKE.html. Diese Datei liest den Spielstand über window.KV
 * und löst Aktionen (ziehen, einsammeln, Boss hauen) nur über die Funktionen dort aus.
 *
 * Koordinaten: Meter, y zeigt nach oben. Der Spieler startet bei (0, 0, 0) und schaut nach +z.
 * Hinter dem Start steht die Hauswand (z = -3), vorne (z = 14) der Zaun, links und rechts je ein Tor.
 */
(() => {
  'use strict';
  const KV = window.KV;
  const $ = id => document.getElementById(id);
  const canvas = $('world3d'), wrap = $('world3dwrap'), sceneWrap = $('scenewrap'), viewBtn = $('viewbtn');
  if (!KV || !canvas || !wrap || !sceneWrap || !viewBtn) return;
  const ctx = canvas.getContext('2d');
  const bankEl = $('bank'), rateEl = $('rate'), statusEl = $('status');

  const FG = '#b8c4a6', DIM = '#6b7562', SKIN = '#e0b48a';
  const { HOT, EMBER, METAL, WOOD } = KV;

  // ---- Zeichenraster --------------------------------------------------------
  // Auflösung = Schriftgröße der Welt. Kleiner = mehr Zeichen = mehr Details (und mehr Rechenarbeit).
  // HUD und Hand haben eine eigene, feste Schriftgröße und bleiben so immer gut lesbar.
  const RES = [12, 10, 8, 7, 6, 5, 4];
  const RES_KEY = 'ascii-raucherpause-aufloesung';
  let resLevel = 4;                 // Standard: 6 px
  try { const v = localStorage.getItem(RES_KEY); if (v !== null && +v >= 0 && +v < RES.length) resLevel = +v; } catch (e) {}
  const fontOf = px => `${px}px "Cascadia Mono", Consolas, "Courier New", monospace`;
  let FONT_PX = RES[resLevel], FONT = fontOf(FONT_PX);
  const HFOV = 75 * Math.PI / 180;   // horizontaler Blickwinkel
  const NEAR = 0.08;                 // alles näher als 8 cm vor der Kamera wird abgeschnitten
  const FOG = 110;                   // ab dieser Entfernung (m) ist alles nur noch ganz dunkel
  const BIG = 1.3;                   // ab so vielen Zellen pro Kunstzeichen wird ein großes, scharfes Zeichen gezeichnet
  let cssW = 800, cssH = 480, CW = 7, CH = 14, COLS = 1, ROWS = 1, N = 1, FX = 1, FY = 1;
  let gch = [], gcol = [], zb = new Float32Array(1), owner = new Int32Array(1);
  let bigs = [];                     // große Zeichen dieses Bildes (owner[i] = Index + 1)
  let HUD_PX = 13, HFONT = fontOf(13), HCW = 8, HCH = 15, HCOLS = 1, HROWS = 1;

  function resize() {
    cssW = Math.max(320, innerWidth);   // das Spiel füllt das ganze Fenster
    cssH = Math.max(240, innerHeight);
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    FONT_PX = RES[resLevel]; FONT = fontOf(FONT_PX);
    ctx.font = FONT;
    CW = Math.max(1, Math.round((ctx.measureText('M').width || FONT_PX * 0.6) * dpr)) / dpr;
    CH = Math.round(FONT_PX * 1.15 * dpr) / dpr;
    bufferReset(dpr);
    COLS = Math.max(40, Math.floor(cssW / CW));
    ROWS = Math.max(20, Math.floor(cssH / CH));
    N = COLS * ROWS;
    gch = new Array(N).fill(' ');
    gcol = new Array(N).fill('');
    zb = new Float32Array(N);
    owner = new Int32Array(N);
    FX = (COLS / 2) / Math.tan(HFOV / 2);
    FY = FX * CW / CH;               // Zeichen sind höher als breit
    HUD_PX = Math.max(12, Math.min(20, Math.round(cssH / 50)));
    HFONT = fontOf(HUD_PX);
    ctx.font = HFONT;
    HCW = ctx.measureText('M').width || HUD_PX * 0.6;
    HCH = HUD_PX * 1.15;
    HCOLS = Math.floor(cssW / HCW);
    HROWS = Math.floor(cssH / HCH);
  }

  // Wo hat ein Zeichen Striche? Je Zeichen einmal in ein kleines Canvas gemalt und als 8x8-Karte gemerkt.
  // Große Zeichen verdecken nur die Zellen, in denen sie wirklich Striche haben (sonst gäbe es dunkle Kästen).
  const MN = 8, maskCache = new Map();
  const mcv = document.createElement('canvas'), mctx = mcv.getContext('2d', { willReadFrequently: true });
  function glyphMask(ch) {
    let m = maskCache.get(ch);
    if (m) return m;
    const F = 48;
    mctx.font = fontOf(F);
    const w = Math.max(8, Math.ceil(mctx.measureText('M').width)), h = Math.ceil(F * 1.15);
    if (mcv.width !== w || mcv.height !== h) { mcv.width = w; mcv.height = h; }
    mctx.clearRect(0, 0, w, h);
    mctx.font = fontOf(F);
    mctx.textBaseline = 'top';
    mctx.fillStyle = '#fff';
    mctx.fillText(ch, 0, F * 0.08);
    const px = mctx.getImageData(0, 0, w, h).data;
    m = new Uint8Array(MN * MN);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (px[(y * w + x) * 4 + 3] > 90) m[Math.min(MN - 1, y * MN / h | 0) * MN + Math.min(MN - 1, x * MN / w | 0)] = 1;
    maskCache.set(ch, m);
    return m;
  }

  // Eigener Bildpuffer: Die Zeichen werden als fertige Pixelmasken direkt in ein ImageData geschrieben
  // und dann mit einem einzigen putImageData aufs Canvas gebracht. Das ist viel schneller als
  // zehntausende fillText- oder drawImage-Aufrufe pro Bild, mit und ohne Grafikkarte.
  const BG = [8, 10, 7];
  let fb = null, fb32 = null, slotW = 8, slotH = 14, gmasks = new Map();
  const gcv = document.createElement('canvas'), gctx = gcv.getContext('2d', { willReadFrequently: true });
  const LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const pack = (r, g, b) => LE ? (255 << 24 | b << 16 | g << 8 | r) >>> 0 : (r << 24 | g << 16 | b << 8 | 255) >>> 0;
  const BG32 = pack(...BG);
  function bufferReset(dpr) {
    slotW = Math.round(CW * dpr); slotH = Math.round(CH * dpr);
    fb = ctx.createImageData(canvas.width, canvas.height);
    fb32 = new Uint32Array(fb.data.buffer);
    gmasks = new Map();
    gcv.width = slotW; gcv.height = slotH;
  }
  // Deckkraft je Pixel für ein Zeichen in Zellgröße (0..255)
  function maskOf(ch) {
    let m = gmasks.get(ch);
    if (m) return m;
    const dpr = slotW / CW;
    gctx.clearRect(0, 0, slotW, slotH);
    gctx.font = fontOf(FONT_PX * dpr);
    gctx.textBaseline = 'top';
    gctx.fillStyle = '#fff';
    gctx.fillText(ch, 0, Math.max(1, FONT_PX * 0.08) * dpr);
    const d = gctx.getImageData(0, 0, slotW, slotH).data;
    m = new Uint8Array(slotW * slotH);
    let any = false;
    for (let i = 0; i < m.length; i++) { m[i] = d[i * 4 + 3]; if (m[i]) any = true; }
    if (!any) m = null;
    gmasks.set(ch, m || false);
    return m;
  }
  // CSS-Farbe ('rgb(r,g,b)' oder '#rrggbb') -> [r, g, b], gecacht
  const rgbCache = new Map();
  function rgbOf(c) {
    let v = rgbCache.get(c);
    if (v) return v;
    if (c[0] === '#') {
      let h = c.slice(1);
      if (h.length === 3) h = h.split('').map(x => x + x).join('');
      const n = parseInt(h.slice(0, 6), 16) || 0;
      v = [n >> 16 & 255, n >> 8 & 255, n & 255];
    } else {
      const m = c.match(/\d+/g) || [184, 196, 166];
      v = [+m[0], +m[1], +m[2]];
    }
    rgbCache.set(c, v);
    return v;
  }

  // ---- Farben ---------------------------------------------------------------
  // 17 Helligkeitsstufen je Farbe als fertige CSS-Strings (gecacht, damit pro Bild keine neuen entstehen)
  const shadeCache = new Map();
  function shades(hex) {
    hex = hex || FG;
    let s = shadeCache.get(hex);
    if (s) return s;
    let h = hex.replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16) || 0, r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255;
    s = [];
    for (let i = 0; i <= 16; i++) {
      const f = 0.12 + 0.88 * i / 16;
      s.push(`rgb(${r * f | 0},${g * f | 0},${b * f | 0})`);
    }
    shadeCache.set(hex, s);
    return s;
  }

  // ---- Materialien ----------------------------------------------------------
  // Helligkeit -> Zeichen. Ein Muster (pat) kann pro Zelle ein eigenes Zeichen liefern,
  // '' (Zelle bleibt durchsichtig) oder null (dann gilt die Helligkeitsskala).
  // Über PV wählt das Muster eine der Farben des Materials.
  const RAMP = '.,:;-=+*#%@';
  let PV = 0;
  const frac = v => v - Math.floor(v);
  const hash2 = (a, b) => {
    let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  function mat(colors, o = {}) {
    return { cs: [].concat(colors).map(shades), ramp: o.ramp || RAMP, pat: o.pat || null, amb: o.amb ?? 0.35, glow: !!o.glow };
  }
  const M = {
    paving: mat(['#5a6050', '#3a3f34'], {
      ramp: '.,:;;=', amb: 0.25, pat: (x, y, z, d) => {
        if (d < 12) {
          const fx = frac(x), fz = frac(z);
          if (fx < 0.06 || fz < 0.06) { PV = 1; return fx < 0.06 && fz < 0.06 ? '+' : fx < 0.06 ? '|' : '-'; }
        }
        return hash2(Math.floor(x * 5), Math.floor(z * 5)) < 0.06 ? "'" : null;
      }
    }),
    grass: mat(['#4f7f3f', '#34592b'], {
      pat: (x, y, z, d) => {
        if (d > 40) return '.';
        const h = hash2(Math.floor(x * 3), Math.floor(z * 3));
        PV = h < 0.5 ? 0 : 1;
        return h < 0.12 ? '"' : h < 0.3 ? ',' : h < 0.45 ? "'" : '.';
      }
    }),
    brick: mat(['#9a5540', '#4e443c'], {
      pat: (x, y, z, d) => {
        if (d > 25) return null;
        const row = Math.floor(y / 0.25);
        if (frac(y / 0.25) < 0.14) { PV = 1; return '_'; }
        if (frac((x + z + (row % 2 ? 0.25 : 0)) / 0.5) < 0.07) { PV = 1; return '|'; }
        return null;
      }
    }),
    wood: mat(WOOD, { pat: (x, y) => frac(y * 12) < 0.3 ? '=' : null }),
    metal: mat(METAL),
    door: mat(['#2f6b4a', '#1d4430'], { pat: (x, y) => { if (frac(y * 2) < 0.08) { PV = 1; return '-'; } return null; } }),
    glass: mat('#5a7f8c', { ramp: '  ..', amb: 0.6 }),
    window: mat('#ffd98a', { ramp: '#', glow: true, pat: (x, y) => (frac(x * 1.5) < 0.06 || frac(y * 1.5) < 0.06) ? '+' : '#' }),
    lamp: mat(HOT, { ramp: '@', glow: true }),
    bin: mat('#3f6b5a', { pat: (x, y) => frac(y * 6) < 0.25 ? '=' : '|' }),
    fence: mat('#8a7658', {
      pat: (x, y, z) => y > 0.95 ? '=' : frac((x + z) * 4) < 0.45 ? '|' : ''
    }),
    post: mat('#6e5e46'),
    pile: mat(['#cfc6b0', '#c98f4e', '#8a8474'], {
      amb: 0.45, pat: (x, y, z) => {
        const v = Math.floor(hash2(Math.floor(x / 0.22), Math.floor(y / 0.08) + 31 * Math.floor(z / 0.22)) * 6);
        PV = v === 1 ? 1 : v === 3 ? 2 : 0;
        return '=#=~=-'[v];
      }
    }),
    crate: mat(['#e0483a', '#f1ead8'], { pat: (x, y) => { if (frac(y / 0.32) < 0.25) { PV = 1; return 'i'; } return '#'; } })
  };

  // ---- Geometrie ------------------------------------------------------------
  const L = (() => { const v = [0.4, 0.85, -0.3], l = Math.hypot(...v); return v.map(c => c / l); })();
  function addTri(list, a, b, c, m) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, nl = Math.hypot(nx, ny, nz) || 1;
    const lit = m.glow ? 1 : m.amb + (1 - m.amb) * Math.abs((nx * L[0] + ny * L[1] + nz * L[2]) / nl);
    list.push({ a, b, c, m, lit });
  }
  function quad(list, a, b, c, d, m) { addTri(list, a, b, c, m); addTri(list, a, c, d, m); }
  function box(list, x0, y0, z0, x1, y1, z1, m) {
    const p = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    quad(list, p[0], p[1], p[2], p[3], m);
    quad(list, p[5], p[4], p[7], p[6], m);
    quad(list, p[4], p[0], p[3], p[7], m);
    quad(list, p[1], p[5], p[6], p[2], m);
    quad(list, p[3], p[2], p[6], p[7], m);   // ohne Boden: den sieht man nie
  }
  const fenceX = (S, x, z0, z1) => quad(S, [x, 0, z0], [x, 0, z1], [x, 1.1, z1], [x, 1.1, z0], M.fence);
  const fenceZ = (S, z, x0, x1) => quad(S, [x0, 0, z], [x1, 0, z], [x1, 1.1, z], [x0, 1.1, z], M.fence);

  // Hof: x -10..10, z -3..14. Tore links und rechts bei z 4,5 bis 7,5 (dort laufen die Besucher durch).
  const GATE = [4.5, 7.5];
  const statics = [];
  function buildWorld() {
    const S = statics;
    quad(S, [-10, 0, -3.5], [10, 0, -3.5], [10, 0, 14], [-10, 0, 14], M.paving);
    // Wiese rundherum (vier Flächen, damit sie sich nicht mit dem Pflaster überlappen)
    const F = 220;
    quad(S, [-F, 0, -F], [-10, 0, -F], [-10, 0, F], [-F, 0, F], M.grass);
    quad(S, [10, 0, -F], [F, 0, -F], [F, 0, F], [10, 0, F], M.grass);
    quad(S, [-10, 0, -F], [10, 0, -F], [10, 0, -3.5], [-10, 0, -3.5], M.grass);
    quad(S, [-10, 0, 14], [10, 0, 14], [10, 0, F], [-10, 0, F], M.grass);
    // Hauswand mit Notausgang, Fenstern und Spiegel
    box(S, -10, 0, -3.6, 10, 5, -3, M.brick);
    box(S, 4.8, 0, -3.0, 6.2, 2.2, -2.94, M.door);
    box(S, -8.6, 2.8, -3.0, -6.4, 4.2, -2.96, M.window);
    box(S, 6.6, 2.8, -3.0, 8.8, 4.2, -2.96, M.window);
    box(S, -4.1, 0.7, -3.0, -2.3, 2.3, -2.96, M.metal);      // Spiegelrahmen
    box(S, -3.95, 0.85, -2.96, -2.45, 2.15, -2.94, M.glass);
    // Bank an der Wand
    box(S, -7.2, 0.42, -2.6, -5.0, 0.5, -2.0, M.wood);
    box(S, -7.2, 0.6, -2.95, -5.0, 1.0, -2.85, M.wood);
    box(S, -7.1, 0, -2.5, -6.95, 0.42, -2.1, M.metal);
    box(S, -5.25, 0, -2.5, -5.1, 0.42, -2.1, M.metal);
    // Standaschenbecher, Mülleimer, Laterne
    box(S, 1.4, 0, -1.9, 1.6, 0.85, -1.7, M.metal);
    box(S, 1.25, 0.85, -2.05, 1.75, 0.95, -1.55, M.metal);
    box(S, 8.3, 0, -2.6, 8.9, 0.8, -2.0, M.bin);
    box(S, -8.6, 0, 6.9, -8.45, 3.2, 7.05, M.metal);
    box(S, -8.8, 3.2, 6.7, -8.25, 3.45, 7.25, M.lamp);
    // Zaun mit Torpfosten
    for (const x of [-10, 10]) {
      fenceX(S, x, -3, GATE[0]);
      fenceX(S, x, GATE[1], 14);
      for (const z of GATE) box(S, x - 0.08, 0, z - 0.08, x + 0.08, 1.4, z + 0.08, M.post);
    }
    fenceZ(S, 14, -10, 10);
  }

  // ---- Kippenberg als Höhenfeld ---------------------------------------------
  // Die 19 Spalten des 2D-Bergs laufen entlang z, quer dazu (x) fällt der Berg zu den Seiten ab.
  const PW = KV.PILE_W, PILE_CX = 7, PILE_CZ = 3, PILE_DX = 0.45, PILE_DZ = 0.3, STUB_H = 0.14;
  const PROF = Array.from({ length: 9 }, (_, j) => Math.max(0, 1 - ((j - 4) / 5) ** 2));
  let pileKey = -1, pileTris = [], pileHs = new Array(PW).fill(0);
  const pileVert = (i, j) => (i < 0 || i >= PW || j < 0 || j > 8) ? 0 : pileHs[i] * PROF[j];
  const pileX = j => PILE_CX + (j - 4) * PILE_DX;
  const pileZ = i => PILE_CZ + (i - (PW - 1) / 2) * PILE_DZ;
  function rebuildPile() {
    const p = KV.pile;
    pileHs = p.map((v, i) => ((p[i - 1] || 0) + 2 * v + (p[i + 1] || 0)) / 4 * STUB_H);
    pileTris = [];
    for (let i = -1; i < PW; i++)
      for (let j = -1; j < 9; j++) {
        const P = (ii, jj) => [pileX(jj), pileVert(ii, jj), pileZ(ii)];
        const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
        if (a[1] + b[1] + c[1] + d[1] === 0) continue;
        quad(pileTris, a, b, c, d, M.pile);
      }
  }
  // Bodenhöhe an (x, z): auf dem Berg kann man hochlaufen
  function groundAt(x, z) {
    const fi = (z - PILE_CZ) / PILE_DZ + (PW - 1) / 2, fj = (x - PILE_CX) / PILE_DX + 4;
    if (fi < -1 || fi > PW || fj < -1 || fj > 9) return 0;
    const i0 = Math.floor(fi), j0 = Math.floor(fj), u = fi - i0, v = fj - j0;
    const a = pileVert(i0, j0), b = pileVert(i0 + 1, j0), c = pileVert(i0, j0 + 1), d = pileVert(i0 + 1, j0 + 1);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  }
  const pileTop = () => { let k = 0; for (let i = 1; i < PW; i++) if (pileHs[i] > pileHs[k]) k = i; return k; };

  // ---- Kamera & Rastern -----------------------------------------------------
  const cam = { x: 0, y: 1.62, z: 0 };
  let cyaw = 1, syaw = 0, cpit = 1, spit = 0;
  function vtx(p) {
    const dx = p[0] - cam.x, dy = p[1] - cam.y, dz = p[2] - cam.z;
    const x1 = dx * cyaw - dz * syaw, z1 = dx * syaw + dz * cyaw;
    return { x: x1, y: dy * cpit - z1 * spit, z: dy * spit + z1 * cpit, wx: p[0], wy: p[1], wz: p[2] };
  }
  const lerpV = (a, b, t) => ({
    x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t,
    wx: a.wx + (b.wx - a.wx) * t, wy: a.wy + (b.wy - a.wy) * t, wz: a.wz + (b.wz - a.wz) * t
  });
  function clipNear(poly) {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], ain = a.z >= NEAR, bin = b.z >= NEAR;
      if (ain) out.push(a);
      if (ain !== bin) out.push(lerpV(a, b, (NEAR - a.z) / (b.z - a.z)));
    }
    return out;
  }
  function project(v) {
    const iz = 1 / v.z;
    v.sx = COLS / 2 + v.x * iz * FX;
    v.sy = ROWS / 2 - v.y * iz * FY;
    v.iz = iz; v.ax = v.wx * iz; v.ay = v.wy * iz; v.az = v.wz * iz;
  }
  function raster(p0, p1, p2, m, lit) {
    const area = (p1.sx - p0.sx) * (p2.sy - p0.sy) - (p1.sy - p0.sy) * (p2.sx - p0.sx);
    if (Math.abs(area) < 1e-9) return;
    const x0 = Math.max(0, Math.floor(Math.min(p0.sx, p1.sx, p2.sx))), x1 = Math.min(COLS - 1, Math.ceil(Math.max(p0.sx, p1.sx, p2.sx)));
    const y0 = Math.max(0, Math.floor(Math.min(p0.sy, p1.sy, p2.sy))), y1 = Math.min(ROWS - 1, Math.ceil(Math.max(p0.sy, p1.sy, p2.sy)));
    if (x0 > x1 || y0 > y1) return;
    const inv = 1 / area, rl = m.ramp.length;
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const w0 = ((p1.sx - px) * (p2.sy - py) - (p1.sy - py) * (p2.sx - px)) * inv;
        if (w0 < 0) continue;
        const w1 = ((p2.sx - px) * (p0.sy - py) - (p2.sy - py) * (p0.sx - px)) * inv;
        if (w1 < 0) continue;
        const w2 = 1 - w0 - w1;
        if (w2 < 0) continue;
        const iz = w0 * p0.iz + w1 * p1.iz + w2 * p2.iz, i = y * COLS + x;
        if (iz <= zb[i]) continue;
        const d = 1 / iz, s = m.glow ? 1 : lit * (0.22 + 0.78 * Math.max(0, 1 - d / FOG));
        let ch = null;
        PV = 0;
        if (m.pat) {
          ch = m.pat((w0 * p0.ax + w1 * p1.ax + w2 * p2.ax) * d, (w0 * p0.ay + w1 * p1.ay + w2 * p2.ay) * d,
            (w0 * p0.az + w1 * p1.az + w2 * p2.az) * d, d, s);
          if (ch === '') continue;   // durchsichtig (z. B. Lücke im Zaun)
        }
        if (!ch) ch = m.ramp[Math.min(rl - 1, s * rl | 0)];
        zb[i] = iz; gch[i] = ch; gcol[i] = m.cs[PV][Math.min(16, s * 16 | 0)]; owner[i] = 0;
      }
    }
  }
  function drawTris(list) {
    for (const t of list) {
      let poly = [vtx(t.a), vtx(t.b), vtx(t.c)];
      if (poly[0].z < NEAR || poly[1].z < NEAR || poly[2].z < NEAR) {
        if (poly[0].z < NEAR && poly[1].z < NEAR && poly[2].z < NEAR) continue;
        poly = clipNear(poly);
        if (poly.length < 3) continue;
      }
      for (const v of poly) project(v);
      for (let i = 1; i + 1 < poly.length; i++) raster(poly[0], poly[i], poly[i + 1], t.m, t.lit);
    }
  }

  // ---- Billboards: ASCII-Bilder im Raum ------------------------------------
  // Ein Billboard dreht sich immer zur Kamera und wird mit der Entfernung kleiner oder größer
  // (Zeichen werden dabei einfach weggelassen oder vervielfacht). So bleibt die 2D-Kunst erhalten.
  // lh = Höhe einer Kunstzeile in Metern. o.bottom: (x, y, z) ist die Unterkante statt der Mitte.
  const V = [0, 0, 0];
  function viewOf(x, y, z) {
    const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
    const x1 = dx * cyaw - dz * syaw, z1 = dx * syaw + dz * cyaw;
    V[0] = x1; V[1] = dy * cpit - z1 * spit; V[2] = dy * spit + z1 * cpit;
  }
  function sprite(x, y, z, lines, col, lh, o = {}) {
    viewOf(x, y, z);
    if (V[2] < 0.3) return null;
    const iz = 1 / V[2];
    let s = FY * lh * iz;
    if (o.maxS && s > o.maxS) s = o.maxS;
    const sx = COLS / 2 + V[0] * iz * FX, sy = ROWS / 2 - V[1] * iz * FY;
    let w = 0;
    for (const l of lines) if (l.length > w) w = l.length;
    const hgt = lines.length * s, wid = w * s;
    const left = sx - wid / 2, top = o.bottom ? sy - hgt : sy - hgt / 2;
    const rect = { x0: left, y0: top, x1: left + wid, y1: top + hgt, d: V[2] };
    if (rect.x1 < 0 || rect.x0 > COLS || rect.y1 < 0 || rect.y0 > ROWS) return null;
    const fog = o.glow ? 1 : Math.max(0, 1 - V[2] / FOG);
    const lv = Math.max(2, Math.min(16, (0.3 + 0.7 * fog) * 16 | 0));
    const zv = iz * 1.002;           // ein Hauch näher als die Fläche, auf der es steht
    const colOf = (r, c, ch) => shades(o.colFn ? o.colFn(r, c, ch) : col)[lv];
    if (s < 0.45) {
      // winzig: nur ein einziges Zeichen aus der Mitte des Bildes
      const xx = Math.floor(sx), yy = Math.floor(o.bottom ? sy - 0.5 : sy);
      if (xx < 0 || xx >= COLS || yy < 0 || yy >= ROWS) return rect;
      const r = lines.length >> 1, line = lines[r] || '', c = line.search(/\S/);
      if (c < 0) return rect;
      const i = yy * COLS + xx;
      if (zv > zb[i]) { zb[i] = zv; gch[i] = line[c]; gcol[i] = colOf(r, c, line[c]); owner[i] = 0; }
      return rect;
    }
    if (s >= BIG) {
      // groß: jedes Kunstzeichen wird ein großes, scharfes Zeichen statt eines Blocks aus Kopien
      for (let r = 0; r < lines.length; r++) {
        const line = lines[r];
        for (let c = 0; c < line.length; c++) {
          const ch = line[c];
          if (ch === ' ') continue;
          const gx = left + c * s, gy = top + r * s;
          const bx0 = Math.max(0, Math.round(gx)), bx1 = Math.min(COLS, Math.round(gx + s));
          const by0 = Math.max(0, Math.round(gy)), by1 = Math.min(ROWS, Math.round(gy + s));
          if (bx0 >= bx1 || by0 >= by1) continue;
          const id = bigs.length + 1, mask = glyphMask(ch), claimed = [];
          for (let yy = by0; yy < by1; yy++) {
            const v0 = Math.max(0, Math.floor((yy - gy) / s * MN)), v1 = Math.min(MN - 1, Math.ceil((yy + 1 - gy) / s * MN) - 1);
            for (let xx = bx0; xx < bx1; xx++) {
              const i = yy * COLS + xx;
              if (zv <= zb[i]) continue;
              const u0 = Math.max(0, Math.floor((xx - gx) / s * MN)), u1 = Math.min(MN - 1, Math.ceil((xx + 1 - gx) / s * MN) - 1);
              let ink = false;
              for (let v = v0; v <= v1 && !ink; v++) for (let u = u0; u <= u1; u++) if (mask[v * MN + u]) { ink = true; break; }
              if (!ink) continue;     // hier ist nur Luft: dahinter bleibt sichtbar
              zb[i] = zv; gch[i] = ' '; owner[i] = id; claimed.push(i);
            }
          }
          if (claimed.length) bigs.push({ x: gx, y: gy, s, ch, col: colOf(r, c, ch), bx0, bx1, by0, by1, claimed });
        }
      }
      return rect;
    }
    const ya = Math.max(0, Math.floor(top)), yb = Math.min(ROWS - 1, Math.ceil(top + hgt) - 1);
    const xa = Math.max(0, Math.floor(left)), xb = Math.min(COLS - 1, Math.ceil(left + wid) - 1);
    for (let yy = ya; yy <= yb; yy++) {
      const r = Math.floor((yy + 0.5 - top) / s), line = lines[r];
      if (!line) continue;
      for (let xx = xa; xx <= xb; xx++) {
        const c = Math.floor((xx + 0.5 - left) / s), ch = line[c];
        if (!ch || ch === ' ') continue;
        const i = yy * COLS + xx;
        if (zv <= zb[i]) continue;
        zb[i] = zv; gch[i] = ch; gcol[i] = colOf(r, c, ch); owner[i] = 0;
      }
    }
    return rect;
  }

  // Anklickbare Dinge des aktuellen Bildes; das Fadenkreuz wählt das vorderste
  let targets = [], hover = null;
  function target(rect, x, y, z, label, reach, act) {
    if (!rect) return;
    targets.push({ rect, dist: Math.hypot(x - cam.x, y - cam.y, z - cam.z), label, reach, act });
  }

  // ---- Spieler & Steuerung --------------------------------------------------
  const player = { x: 0, z: 0, feet: 0, vy: 0, yaw: 0, pitch: -0.08, walk: 0, moving: false, ground: true };
  const BOUNDS = { x0: -9.6, x1: 9.6, z0: -2.6, z1: 13.6 };
  const keys = new Set();
  let jumpQueued = false, locked = false, noLock = false, active = false;
  let menuOpen = false, suppressPause = false, mouseDown = false, holdClock = 0;
  const mouse = { x: -1, y: -1 };
  // Einstellungen (bleiben gespeichert)
  const OPT_KEY = 'ascii-raucherpause-3d-optionen';
  const opt = { sens: 1, fullscreen: true };
  try { Object.assign(opt, JSON.parse(localStorage.getItem(OPT_KEY) || '{}')); } catch (e) {}
  const saveOpt = () => { try { localStorage.setItem(OPT_KEY, JSON.stringify(opt)); } catch (e) {} };

  function update(dt) {
    const sai = Math.min(10, KV.saiyan);
    const run = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 1.7 : 1;
    const sp = (3.6 + sai * 0.25) * run;
    let mx = 0, mz = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) mz += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) mz -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) mx += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) mx -= 1;
    const len = Math.hypot(mx, mz);
    player.moving = len > 0;
    if (len) {
      mx /= len; mz /= len;
      const s = Math.sin(player.yaw), c = Math.cos(player.yaw);
      player.x += (s * mz + c * mx) * sp * dt;
      player.z += (c * mz - s * mx) * sp * dt;
      player.walk += dt * sp * 2.4;
    }
    player.x = Math.max(BOUNDS.x0, Math.min(BOUNDS.x1, player.x));
    player.z = Math.max(BOUNDS.z0, Math.min(BOUNDS.z1, player.z));
    // Schwerkraft; auf den Kippenberg läuft man einfach hinauf
    const g = groundAt(player.x, player.z);
    if (jumpQueued && player.ground) player.vy = 6.2 + sai * 0.35;
    jumpQueued = false;
    player.vy -= 20 * dt;
    player.feet += player.vy * dt;
    player.ground = player.feet <= g;
    if (player.ground) { player.feet = g; player.vy = 0; }
    const ph = KV.phase;
    const shake = ph === 'cough' ? (Math.random() - 0.5) * 0.02 : KV.pukeT > 0 ? Math.sin(performance.now() / 40) * 0.015 : 0;
    cam.x = player.x;
    cam.z = player.z;
    cam.y = player.feet + 1.62 + (player.moving && player.ground ? Math.sin(player.walk) * 0.035 : 0);
    cyaw = Math.cos(player.yaw); syaw = Math.sin(player.yaw);
    cpit = Math.cos(player.pitch + shake); spit = Math.sin(player.pitch + shake);
  }

  function act(viaKey) {
    if (hover && hover.dist <= hover.reach) { hover.act(); return; }
    if (!viaKey) KV.turboClick();      // ins Leere geklickt: ziehen bzw. anzünden
  }

  function tryLock() {
    // Vollbild und Maus einfangen gehen nur direkt nach einem Klick oder Tastendruck
    if (opt.fullscreen && !document.fullscreenElement && document.documentElement.requestFullscreen)
      document.documentElement.requestFullscreen().catch(() => {});
    try {
      const p = canvas.requestPointerLock && canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => { noLock = true; });
      if (!canvas.requestPointerLock) noLock = true;
    } catch (err) { noLock = true; }
    // manche Browser verweigern den Pointer Lock ohne Fehlermeldung: dann eben ohne weiterspielen
    setTimeout(() => { if (!locked && !menuOpen) noLock = true; }, 600);
  }
  function openMenu(tab) {
    if (tab !== undefined) { menuTab = tab; menuScroll = 0; }
    menuOpen = true;
    keys.clear(); mouseDown = false;
    if (locked) { suppressPause = true; document.exitPointerLock(); }
    canvas.style.cursor = 'default';
  }
  function closeMenu() {
    menuOpen = false;
    canvas.style.cursor = 'crosshair';
    tryLock();
  }

  canvas.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (menuOpen) { menuClick(); return; }
    if (KV.cut) return;
    if (!locked) {
      tryLock();                     // bei jedem Klick erneut versuchen (nach Esc sperren Browser kurz)
      if (noLock) { act(false); mouseDown = true; holdClock = 0; }
      return;
    }
    act(false);
    mouseDown = true; holdClock = 0;   // gedrückt halten = weiter ziehen
  });
  window.addEventListener('mouseup', e => { if (e.button === 0) mouseDown = false; });
  canvas.addEventListener('mousemove', e => {
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top;
  });
  canvas.addEventListener('wheel', e => {
    if (!menuOpen) return;
    e.preventDefault();
    menuScroll += Math.sign(e.deltaY) * 3;
  }, { passive: false });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('pointerlockchange', () => {
    locked = document.pointerLockElement === canvas;
    if (locked) {
      noLock = false;
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    } else {
      keys.clear(); mouseDown = false;
      // Esc gedrückt: das Spiel pausiert ins Menü (nicht, wenn wir die Maus selbst freigegeben haben)
      if (active && !menuOpen && !suppressPause && !KV.cut) openMenu();
      suppressPause = false;
    }
  });
  document.addEventListener('pointerlockerror', () => { noLock = true; });
  document.addEventListener('mousemove', e => {
    // ohne Pointer Lock: mit gedrückter rechter Maustaste umsehen
    if (!active || menuOpen || KV.cut || !(locked || (noLock && (e.buttons & 2)))) return;
    const k = 0.0024 * opt.sens;
    player.yaw += e.movementX * k;
    player.pitch = Math.max(-1.35, Math.min(1.35, player.pitch - e.movementY * k));
  });
  const GAME_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space', 'KeyE'];
  window.addEventListener('keydown', e => {
    if (!active || KV.cut) return;
    if (e.code === 'Tab') { e.preventDefault(); if (!e.repeat) (menuOpen ? closeMenu() : openMenu()); return; }
    if (menuOpen) {
      const d = '1234567'.indexOf(e.key);
      if (e.code === 'Escape') { e.preventDefault(); closeMenu(); }
      else if (d >= 0 && d < TABS.length) { menuTab = d; menuScroll = 0; }
      else if (e.code === 'KeyQ' || e.code === 'ArrowLeft') { menuTab = (menuTab + TABS.length - 1) % TABS.length; menuScroll = 0; }
      else if (e.code === 'KeyE' || e.code === 'ArrowRight') { menuTab = (menuTab + 1) % TABS.length; menuScroll = 0; }
      else if (e.code === 'ArrowDown' || e.code === 'KeyS') menuScroll += 2;
      else if (e.code === 'ArrowUp' || e.code === 'KeyW') menuScroll -= 2;
      else return;
      e.preventDefault();
      return;
    }
    if (!(locked || canvas.matches(':hover'))) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); setRes(resLevel + 1); return; }
    if (e.key === '-') { e.preventDefault(); setRes(resLevel - 1); return; }
    if (e.code === 'KeyF') { e.preventDefault(); if (!e.repeat) toggleFs(); return; }
    if (!(locked || noLock) || !GAME_KEYS.includes(e.code)) return;
    e.preventDefault();
    if (e.code === 'Space') { if (!e.repeat) jumpQueued = true; return; }
    if (e.code === 'KeyE') { if (!e.repeat) act(true); return; }
    keys.add(e.code);
  });
  window.addEventListener('keyup', e => { keys.delete(e.code); });
  window.addEventListener('blur', () => { keys.clear(); mouseDown = false; });

  // ---- eigene Partikel der 3D-Ansicht ---------------------------------------
  // Rauch der Helfer, Qualm über dem Berg, Glitzern, fliegende Stummel. Rein zur Optik.
  let fx = [];
  function puff(x, y, z, lh, o = {}) {
    fx.push({ x, y, z, vx: o.vx || (Math.random() - 0.5) * 0.15 * lh, vy: o.vy ?? 2.2 * lh, vz: o.vz || (Math.random() - 0.5) * 0.15 * lh,
      life: o.life || 2.4, max: o.life || 2.4, lh, kind: o.kind || 'smoke', col: o.col, g: o.g || 0, tx: o.tx, tz: o.tz });
  }
  function fxTick(dt) {
    for (const p of fx) {
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.vy -= p.g * dt;
      if (p.kind === 'smoke') { p.vx *= 0.99; p.vz *= 0.99; }
      p.life -= dt;
      if (p.kind === 'butt' && p.life <= 0) {
        // der Stummel landet: kurzer Funkenregen
        for (let k = 0; k < 5; k++) puff(p.x, p.y, p.z, 0.1, { kind: 'spark', vx: (Math.random() - 0.5) * 2, vy: Math.random() * 2, vz: (Math.random() - 0.5) * 2, g: 6, life: 0.5, col: EMBER });
      }
    }
    fx = fx.filter(p => p.life > 0 && p.y > -0.2);
  }
  function drawFx() {
    const sm = KV.brand.smoke;
    for (const p of fx) {
      const a = p.life / p.max;
      if (p.kind === 'smoke') {
        const set = a > 0.66 ? 'oO()' : a > 0.33 ? '~S°)' : ".'`:";
        const ch = set[(Math.floor(p.x * 7 + p.y * 3) % 4 + 4) % 4];
        sprite(p.x, p.y, p.z, [ch], p.col || sm[a > 0.66 ? 1 : 2], p.lh, { maxS: 3 });
      } else if (p.kind === 'spark') {
        sprite(p.x, p.y, p.z, [a > 0.5 ? '*' : '+'], p.col || '#ffffff', p.lh, { glow: true, maxS: 2 });
      } else if (p.kind === 'butt') {
        sprite(p.x, p.y, p.z, ['='], '#cfc6b0', 0.1, { maxS: 2 });
      }
    }
  }

  // ---- Spielobjekte als Billboards ------------------------------------------
  const SKY = { drache: 14, ufo: 18, mond: 46, galaxie: 64, urknall: 84 };
  // Zone 1 (Hof) hat die untere Etage, die anderen stehen schon mal sichtbar in der Ferne
  function helperSpot(i, h) {
    if (i < 9) return { x: -8 + i * 2, y: 0, z: 12.4, lh: 0.42 };
    if (i < 18) return { x: -32 + (i - 9) * 8, y: SKY[h.id] || 0, z: 34, lh: 1.6 };
    return { x: -60 + (i - 18) * 15, y: SKY[h.id] || 0, z: 75, lh: 3.2 };
  }
  let smokeClock = 0;
  function drawHelpers(dt) {
    smokeClock += dt;
    const doSmoke = smokeClock > 0.45;
    if (doSmoke) smokeClock = 0;
    KV.HELPERS.forEach((h, i) => {
      const n = KV.helperCount(h);
      if (!n) return;
      const p = helperSpot(i, h), colW = p.lh * CW / CH;
      let low = h.art[1];
      if (h.id === 'slot') {
        const shown = KV.spinning ? Array.from({ length: 3 }, () => '7$#@'[Math.random() * 4 | 0]).join('') : KV.reels.join('');
        low = ' |' + shown + '|o';
      }
      for (let k = 0; k < n; k++)
        sprite(p.x, p.y + k * 2 * p.lh, p.z, [h.art[0], low], h.color, p.lh, { bottom: true, glow: !!SKY[h.id] });
      if (doSmoke && h.sx) {
        const sx = h.sx[Math.random() * h.sx.length | 0], w = Math.max(h.art[0].length, low.length);
        const lv = Math.random() * n | 0;
        puff(p.x + (sx + 0.5 - w / 2) * colW, p.y + (2 * lv + (h.so === 0 ? 1.5 : 2.2)) * p.lh, p.z, p.lh * 0.6, { vy: 1.4 * p.lh });
      }
    });
  }

  function drawProps(now) {
    const fl = Math.floor(now / 180);
    // Schilder
    sprite(0.5, 3.0, -2.9, ['RAUCHERBEREICH'], HOT, 0.38, { bottom: true });
    sprite(5.5, 2.3, -2.9, ['[ NOTAUSGANG ]'], '#5fd05f', 0.16, { bottom: true, glow: true });
    // Spiegel: zeigt die eigene Figur (mit Kopfbedeckung oder Super-Saiyajin-Haaren)
    const ch = KV.char, b = KV.brand, face = KV.face(), hat = KV.hat() || [];
    const hair = KV.saiyan ? ['   /\\/\\/\\/\\/\\', '  /\\/\\/\\/\\/\\/\\'] : [];
    const lines = [...hair, ...hat, ...face], nTop = hair.length + hat.length;
    sprite(-3.2, 1.5, -2.9, lines, ch.color || FG, 0.115, {
      colFn: r => r < hair.length ? HOT : r < nTop ? (ch.hatColor || b.frame) : (ch.color || FG)
    });
    // Glückskippen (Kleeblätter am Wandfuß) und 100-Kippen-Filter (auf dem Fensterbrett)
    for (let k = 0, n = KV.stages(KV.owned.glueck); k < n; k++) sprite(-9.4 + k * 0.6, 0, -2.85, ['♣'], '#5fd05f', 0.3, { bottom: true });
    for (let k = 0, n = KV.stages(KV.owned.filter); k < n; k++) sprite(-8.3 + k * 0.55, 2.8, -2.9, ['[#]'], '#c98f4e', 0.22, { bottom: true });
    // lose Bierflaschen neben den Kästen
    for (let k = 0, n = KV.owned.bier % 10; k < n; k++) sprite(-8.9 + (k % 5) * 0.18, 0, -0.9 + Math.floor(k / 5) * 0.2, ['i', 'U'], '#e8b83a', 0.14, { bottom: true });
    // Prestige-Sterne am Himmel über dem Hof
    for (let k = 0, n = Math.min(KV.prestige, 8); k < n; k++) {
      const hot = (fl + k) % 2;
      sprite(-7 + k * 2, 13 + (k % 2) * 1.5, 9, ['\\|/', `=${hot ? '@' : '*'}=`, '/|\\'], '#f1ead8', 0.55,
        { glow: true, colFn: (r, c) => r === 1 && c === 1 ? (hot ? HOT : EMBER) : '#f1ead8' });
    }
  }
  const dyn = [];
  function buildDyn() {
    dyn.length = 0;
    // Bierkästen: zwei nebeneinander, dann gestapelt
    const crates = KV.owned.bier ? KV.cratesFor(KV.owned.bier) : 0;
    for (let k = 0; k < crates; k++) {
      const x = -9.5, z = -2.5 + (k % 2) * 0.5, y = Math.floor(k / 2) * 0.32;
      box(dyn, x, y, z, x + 0.42, y + 0.3, z + 0.34, M.crate);
    }
  }

  function drawPileStuff(now, dt) {
    // Qualm über dem Gipfel
    if (KV.pileCount > 0 && Math.random() < dt * 1.5) {
      const k = pileTop();
      puff(pileX(4), pileHs[k] + 0.1, pileZ(k), 0.12, { life: 3 });
    }
    // Shiny-Kippe
    const sh = KV.shiny;
    if (sh) {
      const z = pileZ(sh.col), x = pileX(4), y = pileVert(sh.col, 4) + 0.08, fl = Math.floor(now / 180);
      const sc = k => KV.SHINY_COLORS[(fl + k) % KV.SHINY_COLORS.length];
      const r = sprite(x, y, z, [fl % 2 ? '*=+' : '+=*'], '#ffffff', 0.18, { glow: true, colFn: (rr, c) => sc(c) });
      target(r, x, y, z, 'Shiny-Kippe', 3.2, () => KV.collectShiny());
      if (Math.random() < dt * 6) puff(x + (Math.random() - 0.5) * 0.4, y + Math.random() * 0.3, z + (Math.random() - 0.5) * 0.4, 0.12,
        { kind: 'spark', vy: 0.4, life: 0.6, col: sc(Math.random() * 4 | 0) });
    }
  }

  // Alien-Kippen fallen irgendwo in den Hof: hinrennen!
  const dropMeta = new WeakMap();
  function drawDrops(now) {
    const W = KV.W, H = KV.H, fl = Math.floor(now / 180);
    KV.drops.forEach(d => {
      let m = dropMeta.get(d);
      if (!m) dropMeta.set(d, m = { z: 0.5 + Math.random() * 11 });
      const x = (d.x / W) * 18 - 9, y = (H - 1 - d.y) * 0.3 + 0.05;
      const r = sprite(x, y, m.z, [fl % 2 ? '[=*' : '[=@'], KV.ALIEN, 0.16, { glow: true, bottom: true });
      target(r, x, y, m.z, 'Alien-Kippe', 3, () => { const i = KV.drops.indexOf(d); if (i >= 0) KV.collectDrop(i); });
    });
  }

  // Besucher laufen quer durch den Hof, von Tor zu Tor
  function drawVisitor() {
    const s = KV.visitor;
    if (!s) return;
    const v = s.v, fr = Math.floor(s.t / 3);
    const set = s.rear > 0 ? v.rearFrames : v.frames, f = set[fr % set.length], hop = v.hop ? fr % 2 : 0;
    const x = ((s.x + s.w / 2) / KV.W) * 26 - 13, z = 6;
    const y = (v.sky ? 3 + (KV.H - 1 - s.y) * 0.35 : 0) + hop * 0.12;
    const r = sprite(x, y, z, f, v.color, 0.36, { bottom: true });
    if (!s.paid) target(r, x, y + 0.5, z, v.name, 9, () => KV.hitVisitor());
  }

  // Der Arzt kommt durchs rechte Tor auf dich zu, schüttelt den Kopf und geht wieder
  function drawDoc() {
    const d = KV.doc;
    if (!d) return;
    const dist = 1.5 + Math.max(0, d.x - KV.DOC_STOP) * 0.11;
    let dx = 10.5 - player.x, dz = 6 - player.z;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const x = player.x + dx * dist, z = player.z + dz * dist;
    const shake = d.state === 'shake', hs = shake ? [-1, 0, 1, 0][Math.floor(d.t / 3) % 4] : 0;
    const pad = s => (hs > 0 ? ' ' : '') + (hs < 0 ? s.slice(1) : s);
    const lines = [pad('  _+_'), pad(' (-_-)'), ' /[+]\\', shake || Math.floor(d.t / 2) % 2 ? '  / \\' : '   |'];
    const r = sprite(x, groundAt(x, z), z, lines, '#f4f4f4', 0.38, { bottom: true, colFn: (rr, c, ch) => ch === '+' ? '#e0483a' : '#f4f4f4' });
    target(r, x, 1, z, 'Arzt', 9, () => KV.hitDoc());
  }

  // Bosse marschieren von vorne (hinter dem Zaun) auf dich zu. Kommt er an, ist die Zeit um.
  let lastBoss = null, bossT0 = 0, bossTotal = 1;
  function drawBoss(now) {
    const b = KV.boss;
    if (!b) { lastBoss = null; return; }
    if (b !== lastBoss) { lastBoss = b; bossT0 = now; bossTotal = Math.max(1000, b.end - now); }
    const frac = Math.max(0, Math.min(1, (b.end - now) / bossTotal));
    const dist = 2.6 + 40 * frac;
    let dx = 0 - player.x, dz = 60 - player.z;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    const x = player.x + dx * dist, z = player.z + dz * dist;
    const r = sprite(x, 0, z, b.b.art, b.b.color, 0.22, { bottom: true, glow: true });
    target(r, x, 1.3, z, b.gift ? `${b.b.name} (Klick = Kippen)` : `${b.b.name} hauen`, 99, () => KV.hitBoss());
  }

  // ---- Rauch und Effekte aus dem Spiel --------------------------------------
  // Die Partikel der 2D-Simulation, die am Mund entstehen, werden in die 3D-Welt übertragen:
  // beim ersten Auftauchen merkt sich jedes Teilchen Mundposition und Blickrichtung,
  // danach wird seine 2D-Bewegung (x = nach vorn, y = nach oben) in den Raum umgerechnet.
  const pmeta = new WeakMap();
  const S_PART = 0.085;              // Meter pro 2D-Zelle
  const A = (lines, col, o) => ({ lines, col, ...o });
  function partArt(p) {
    const a = p.life / p.max, b = KV.brand, c = b.smoke[a > 0.66 ? 0 : a > 0.33 ? 1 : 2];
    switch (p.kind) {
      case 'ring': return a > 0.8 ? A(['o'], c) : a > 0.55 ? A(['()'], c) : A([' .-.', '(   )', " '-'"], c, { big: true });
      case 'skull': return a > 0.85 ? A(['o'], c) : a > 0.65 ? A(['(xx)'], c) : A(['.-"-.', '(x x)', ' |=|'], c, { big: true });
      case 'ghost': return a > 0.85 ? A(['o'], c) : a > 0.65 ? A(['(oo)'], c)
        : A([' .-.', '(o o)', Math.floor(p.life / 3) % 2 ? '|/\\/|' : '|\\/\\|'], c, { big: true });
      case 'glyph': return A([p.chars[Math.floor(p.life / (p.rate || 4)) % p.chars.length]], p.color || c, { glow: !!p.color });
      case 'spark': return A([a > 0.5 ? '*' : '+'], p.color || '#ffffff', { glow: true });
      case 'bolt': return A(['/', ' \\', '/', ' \\', '/'], p.life % 2 ? '#ffffff' : HOT, { glow: true, big: true });
      case 'puke': return A([p.vy === 0 ? '~' : 'o%:,'[(Math.round(p.x) + Math.round(p.y)) % 4]], '#8fbf3a');
      case 'bubble': return a > 0.7 ? A(['o'], p.color) : a > 0.4 ? A(['O'], p.color) : a > 0.1 ? A(['( )'], p.color) : A(["'*'"], '#ffffff');
      case 'rocket': return A(['^', "'"], HOT, { glow: true, colFn: r => r ? EMBER : HOT });
      case 'lion': return lionArt(p, a, c);
      default: {
        const set = a > 0.66 ? 'oO()' : a > 0.33 ? '~S°)' : ".'`:";
        return A([set[(Math.floor(p.x * 3 + p.y) % 4 + 4) % 4]], p.color || c);
      }
    }
  }
  function lionArt(p, a, c) {
    const { MANE, LION } = KV;
    if (a > 0.85) return A(['(:)'], c);
    if (a > 0.68) return A([' .^^^.', '{(o.o)}', " 'vvv'"], MANE, { big: true, colFn: (r, k) => r === 1 && k >= 1 && k <= 5 ? LION : MANE });
    const roar = KV.lionRoars(p), fade = a < 0.18, faceL = roar ? KV.LION_ROAR : KV.LION_FACE;
    const rows = KV.LION_MANE.length, isFace = [];
    const lines = KV.LION_MANE.map((m, i) => {
      const f = faceL[i] || '', w = Math.max(m.length, f.length);
      let s = '';
      isFace[i] = [];
      for (let k = 0; k < w; k++) {
        let ch = f[k] && f[k] !== ' ' ? f[k] : (m[k] || ' ');
        isFace[i][k] = !!(f[k] && f[k] !== ' ');
        if (fade && !((k + i + p.life) % 3)) ch = ' ';
        s += ch;
      }
      return s;
    });
    if (roar) { lines.unshift('     ROAAR!'); isFace.unshift([]); }
    return A(lines, MANE, { big: true, colFn: (r, k) => fade ? c : roar && r === 0 ? HOT : isFace[r] && isFace[r][k] ? LION : MANE });
  }
  function drawSimParticles() {
    const { CIG_X, MOUTH_ROW, H } = KV;
    for (const p of KV.particles) {
      let m = pmeta.get(p);
      if (!m) {
        const dx = p.x - (CIG_X + 1), dy = p.y - MOUTH_ROW;
        const ok = p.kind !== 'butt' && dx >= -3 && dx <= 40 && dy >= -15 && dy <= 3;
        m = ok ? { ok, ox: cam.x + syaw * 0.25, oy: cam.y - 0.12, oz: cam.z + cyaw * 0.25, fs: syaw, fc: cyaw, lat: (Math.random() - 0.5) * 0.5 } : { ok: false };
        pmeta.set(p, m);
      }
      if (!m.ok) continue;
      const along = (p.x - CIG_X - 1) * S_PART;
      const up = (MOUTH_ROW - p.y) * (p.kind === 'puke' ? m.oy / (H - 1 - MOUTH_ROW) : S_PART);
      const lat = m.lat * Math.max(0, along);
      const x = m.ox + m.fs * along + m.fc * lat, z = m.oz + m.fc * along - m.fs * lat;
      const art = partArt(p);
      if (art) sprite(x, Math.max(0.02, m.oy + up), z, art.lines, art.col, 0.13, { colFn: art.colFn, glow: art.glow, maxS: art.big ? 10 : 3.5 });
    }
  }

  // Wenn eine Zigarette aufgeraucht ist, fliegt der Stummel aus der Hand auf den Berg
  let prevPhase = KV.phase;
  function watchPhase() {
    const ph = KV.phase;
    if (prevPhase === 'done' && ph === 'idle') {
      const k = Math.random() * PW | 0, tx = pileX(2 + Math.random() * 4), tz = pileZ(k), ty = groundAt(tx, tz);
      const x = cam.x + syaw * 0.4 + cyaw * 0.25, z = cam.z + cyaw * 0.4 - syaw * 0.25, y = cam.y - 0.3, T = 1.1, g = 9.8;
      puff(x, y, z, 0.1, { kind: 'butt', vx: (tx - x) / T, vz: (tz - z) / T, vy: (ty - y) / T + g * T / 2, g, life: T });
    }
    prevPhase = ph;
  }

  // ---- Himmel ---------------------------------------------------------------
  function drawSky(now) {
    const tw = Math.floor(now / 500);
    for (let y = 0; y < ROWS; y++)
      for (let x = 0; x < COLS; x++) {
        const i = y * COLS + x;
        if (zb[i] !== 0) continue;
        const vx = (x + 0.5 - COLS / 2) / FX, vy = -(y + 0.5 - ROWS / 2) / FY;
        const wy = vy * cpit + spit, z1 = -vy * spit + cpit;
        const wx = vx * cyaw + z1 * syaw, wz = -vx * syaw + z1 * cyaw;
        const el = Math.atan2(wy, Math.hypot(wx, wz));
        if (el < 0.015) continue;
        // ein Stern pro Himmelszelle (Raster so fein wie die Auflösung, sonst gäbe es Punkte-Klötzchen)
        const h = hash2(Math.floor(Math.atan2(wx, wz) * FX), Math.floor(el * FY));
        if (h < 0.006) {
          const big = h < 0.0008;
          gch[i] = big ? '*' : (Math.floor(h * 5000) + tw) % 9 === 0 ? '+' : '.';
          gcol[i] = big ? '#fff6c8' : DIM;
        }
      }
  }

  // ---- HUD-Ebene --------------------------------------------------------------
  // Feste Schriftgröße (HUD-Zellen), wird nach der Welt aufs Canvas geschrieben.
  // Befehle: Text { x, y, s, col, panel?, bg?, px? (eigene Schriftgröße), alpha?, glow? } oder { rect, x, y, w, h, bg }
  let hudCmds = [];
  function put(x, y, s, col, panel) {
    if (y < 0 || y >= HROWS) return;
    hudCmds.push({ x: x * HCW, y: y * HCH, s, col, panel });
  }
  const center = (y, s, col, panel) => put(Math.floor((HCOLS - s.length) / 2), y, s, col, panel);
  let msg = '', msgUntil = 0;        // kurze Meldung der 3D-Ansicht (z. B. neue Auflösung)
  function flash(s, ms = 1800) { msg = s; msgUntil = performance.now() + ms; }
  const rnd = (a, b) => a + Math.random() * (b - a);

  // ---- Rauch und Funken direkt vor der Kamera (Pixel-Koordinaten) -------------
  let hp = [];
  function hpuff(x, y, o) {
    hp.push({ x, y, vx: o.vx || 0, vy: o.vy || 0, life: o.life || 1, max: o.life || 1, ch: o.ch || 'o', px: o.px || HUD_PX,
      grow: o.grow || 0, col: o.col || FG, alpha: o.alpha ?? 0.6, g: o.g || 0, wob: o.wob || 0, glow: o.glow || 0, seed: Math.random() * 6 });
  }
  function hudFxTick(dt) {
    for (const p of hp) {
      p.x += (p.vx + (p.wob ? Math.sin(p.life * 3 + p.seed) * p.wob : 0)) * dt;
      p.y += p.vy * dt;
      p.vy += p.g * dt;
      p.vx *= 0.985;
      p.px += p.grow * dt;
      p.life -= dt;
    }
    hp = hp.filter(p => p.life > 0);
    if (hp.length > 400) hp.splice(0, hp.length - 400);
  }
  function drawHudFx() {
    for (const p of hp) {
      const a = p.life / p.max;
      hudCmds.push({ x: p.x, y: p.y, s: p.ch, col: p.col, px: p.px, alpha: p.alpha * Math.min(1, a * 1.6), glow: p.glow });
    }
  }

  // ---- Die Hand ---------------------------------------------------------------
  // Rechte Hand von hinten, die Kippe steckt zwischen Zeige- und Mittelfinger (Filter über den Fingerkuppen).
  const HAND = [
    "        ,--.--.--.",
    "       /  |  |  | \\",
    "      |   |  |  |  |",
    "      |   '--'--'  |__",
    "      |  .-------.  |  `.",
    "       \\ '-------'  |    \\",
    "        \\           |     |",
    "         \\          /     |",
    "          |        /     /",
    "          |       |     /",
    "          |       |    /"
  ];
  const SKIN_D = '#a87e5c', ASH = '#8a8474';
  let hOffX = 0, hOffY = 0, ash = 0, smokeAcc = 0, cloudAcc = 0, sparkAcc = 0;

  function drawHand(now, dt) {
    const ph = KV.phase, b = KV.brand, t = KV.t, fl = Math.floor(now / 110);
    const px = Math.round(HUD_PX * 1.2), cw = HCW * px / HUD_PX, chh = HCH * px / HUD_PX;
    const T = (x, y, s, col, o) => hudCmds.push({ x, y, s, col, px, ...o });
    const lit = ['rest', 'drag', 'hold', 'exhale', 'cough'].includes(ph);
    // Wohin die Hand will: zum Ziehen an den Mund, zum Anzünden etwas hoch, sonst unten rechts
    let tx = 0, ty = 0;
    if (ph === 'drag' || ph === 'hold') { tx = -cssW * 0.15; ty = -cssH * 0.17; }
    else if (ph === 'light') { tx = -cssW * 0.06; ty = -cssH * 0.07; }
    else if (ph === 'idle') ty = cssH * 0.03;
    if (KV.pukeT > 0) ty = cssH * 0.35;
    const e = Math.min(1, dt * 6);
    hOffX += (tx - hOffX) * e; hOffY += (ty - hOffY) * e;
    const bob = player.moving && player.ground ? Math.sin(player.walk) * chh * 0.35 : Math.sin(now / 900) * chh * 0.12;
    const shake = ph === 'cough' ? rnd(-0.5, 0.5) * cw : 0;
    const ox = cssW * 0.6 + hOffX + shake, oy = cssH - (HAND.length + 0.4) * chh + hOffY + bob;

    if (KV.pukeT > 0) center(HROWS - 6, ' *würg* ... *KOTZ* ', '#8fbf3a', true);

    // Hand: Umriss etwas dunkler als die Haut
    HAND.forEach((l, i) => {
      T(ox, oy + i * chh, l.replace(/[.'`\-,]/g, ' '), SKIN);
      T(ox, oy + i * chh, l.replace(/[^.'`\-,]/g, ' '), SKIN_D);
    });

    const cy = oy - chh;                       // Zeile der Kippe, direkt über den Fingerkuppen
    if (ph === 'idle' && KV.pukeT === 0) {
      // Schachtel in der Hand
      const n = KV.packCount, name = (b.name || '').toUpperCase().slice(0, 9);
      const pk = [' .-----------.', n > 0 ? ' | ||||||||| |' : ' |           |', ' |===========|',
        ` | ${name.padEnd(9)} |`, ` |  ${(n + ' St.').padEnd(8)} |`, " '-----------'"];
      pk.forEach((l, i) => T(ox + 4 * cw, oy - (pk.length - 1.5) * chh + i * chh, l, i === 3 ? (b.accent || HOT) : (b.frame || FG)));
      T(ox + 2 * cw, oy - (pk.length + 0.2) * chh, n > 0 ? '[Klick] anzünden' : '[Klick] neue Schachtel', DIM);
      ash = 0;
      return;
    }
    if (KV.pukeT > 0) return;

    if (KV.pipe) {
      // Pfeife: Kopf links, Mundstück zwischen den Fingern
      const bx = ox + 2 * cw;
      T(bx, cy - chh, '.---.', WOOD);
      T(bx, cy, '|', WOOD); T(bx + 4 * cw, cy, '|', WOOD);
      T(bx + cw, cy, ph === 'drag' ? '@@@' : ph === 'done' ? '...' : ph === 'light' ? '%%%' : '***',
        ph === 'drag' ? HOT : ph === 'done' ? DIM : ph === 'light' ? '#8a6a3a' : EMBER, ph === 'drag' ? { glow: 16, glowCol: '#ff9a2a' } : {});
      T(bx + 5 * cw, cy, '==========]', '#d8c9a8');
      T(bx, cy + chh, "'---'", WOOD);
      if (ph === 'light' && t > 4) T(bx + 1.5 * cw, cy - 2 * chh, fl % 2 ? '(\\' : '/)', HOT, { glow: 14 });
      if (lit) tipSmoke(bx + 2 * cw, cy - chh, dt, b, px, ph);
      return;
    }

    // Zigarette: [Asche][Glut][Papier][Filter], die Kippe brennt beim Ziehen sichtbar herunter
    const f = b.filter ? '[' + (b.filter[1] || '#').repeat(5) + ']' : '';
    const fEnd = ox + 17 * cw, fStart = fEnd - f.length * cw;
    const prog = ph === 'drag' ? Math.min(1, t / ((b.drag || 8) + 1)) : 0;
    const paperN = Math.max(0, Math.round((KV.cigLen - prog) * 3));
    if (lit) ash += dt * (ph === 'drag' ? 1.4 : 0.3);
    if (ph === 'light' || ph === 'done') ash = 0;
    const paperX = fStart - paperN * cw, emberX = paperX - cw;
    if (ash >= 4.2) {
      // Asche fällt ab
      for (let k = 0; k < 4; k++) hpuff(emberX - k * cw, cy, { ch: '%', col: ASH, px, vx: rnd(-20, 10), vy: rnd(0, 40), g: 900, life: 0.9, alpha: 1 });
      ash = 0;
    }
    const ashN = Math.floor(ash), ashX = emberX - ashN * cw;
    if (f) T(fStart, cy, f, b.filterColor || '#c98f4e');
    // Papier mit feinem Schatten darunter
    if (paperN) { T(paperX, cy, '='.repeat(paperN), b.paper || '#f1ead8'); T(paperX, cy + chh * 0.32, '-'.repeat(paperN), '#4a4a40', { px: px * 0.7 }); }
    if (ph === 'done') { T(emberX + cw, cy, '.', b.smoke[2]); return; }
    if (ph === 'light') {
      T(emberX + cw * 0.2, cy, '|', b.paper || '#f1ead8');
      const fx = emberX - cw * 0.6;
      if (b.lighter === 'match') {
        // Streichholz
        T(fx - 2 * cw, cy + chh, '/', WOOD); T(fx - 3 * cw, cy + 2 * chh, '/', WOOD);
        T(fx - cw, cy, '@', '#e0483a');
        if (t > 3) T(fx - cw, cy - chh, fl % 2 ? '(' : ')', HOT, { glow: 16 });
      } else {
        // Zippo
        const zx = fx - 4 * cw, zy = cy + 0.4 * chh;
        if (t > 4) {
          T(fx - cw, cy - chh, fl % 3 === 0 ? '(\\' : fl % 3 === 1 ? '/)' : '()', HOT, { glow: 18, glowCol: '#ff8a2a' });
          T(fx - cw * 0.5, cy - 0.3 * chh, "'", EMBER);
        }
        [' _||_', '|=##=|', '|    |', "'----'"].forEach((l, i) => T(zx, zy + i * chh, l, METAL));
      }
      return;
    }
    // Glut und Asche
    const hot = ph === 'drag';
    T(emberX, cy, hot ? (fl % 2 ? '@' : '#') : '*', hot ? (fl % 2 ? HOT : '#fff6c8') : EMBER, { glow: hot ? 20 : 8, glowCol: hot ? '#ff9a2a' : '#b0401a' });
    if (ashN) T(ashX, cy, '%'.repeat(ashN), ASH);
    if (b.fire) {
      T(ashX - cw, cy, fl % 2 ? '<' : '(', HOT, { glow: 14 });
      T(emberX, cy - chh * 0.8, fl % 2 ? '(' : ')', EMBER, { glow: 10 });
    }
    // Extra-Kippen zwischen den anderen Fingern ("Abwechselnd rauchen")
    for (let k = 0, n = KV.extraCount(); k < n; k++) {
      const glow = KV.extraGlow(k), y = cy - (k + 1) * chh * 0.85, x = fEnd + (1 + k * 1.5) * cw;
      T(x, y, '======[##]', glow ? '#fff6c8' : '#f1ead8');
      T(x - cw, y, glow ? '@' : '*', glow ? HOT : EMBER, { glow: glow ? 14 : 0 });
    }
    tipSmoke(emberX + cw * 0.3, cy - chh * 0.4, dt, b, px, ph);
  }

  // Rauchfaden von der Glut, Funken beim Ziehen, Wolke beim Ausatmen
  function tipSmoke(x, y, dt, b, px, ph) {
    smokeAcc += dt * 14;
    while (smokeAcc >= 1) {
      smokeAcc--;
      hpuff(x + rnd(-3, 3), y, { ch: '(){}~'[Math.random() * 5 | 0], col: b.smoke[1], px: px * 0.75, grow: px * 0.5,
        vx: rnd(-10, 10), vy: rnd(-55, -35), wob: 18, life: rnd(1.2, 2.2), alpha: 0.55 });
    }
    if (ph === 'drag') {
      sparkAcc += dt * 9;
      while (sparkAcc >= 1) {
        sparkAcc--;
        hpuff(x + rnd(-4, 4), y + rnd(0, 6), { ch: Math.random() < 0.5 ? '*' : '.', col: Math.random() < 0.5 ? HOT : EMBER, px: px * 0.6,
          vx: rnd(-40, 40), vy: rnd(-60, 10), g: 220, life: rnd(0.3, 0.6), alpha: 1, glow: 8 });
      }
    }
    if (ph === 'exhale' || ph === 'cough') {
      cloudAcc += dt * (ph === 'cough' ? 40 : 22);
      while (cloudAcc >= 1) {
        cloudAcc--;
        hpuff(cssW * 0.5 + rnd(-40, 40), cssH * 0.98, { ch: 'Oo0()'[Math.random() * 5 | 0], col: b.smoke[0], px: px * 1.3, grow: px * 3.2,
          vx: rnd(-140, 140), vy: rnd(-190, -70), wob: 25, life: rnd(1.1, 1.8), alpha: 0.2 });
      }
    }
  }

  // ---- Menü (Tab) -----------------------------------------------------------
  // Die Menüs lesen die echten Knöpfe der Seite aus (Shop, Buffs, Marken ...) und klicken sie an.
  // So gilt überall genau dieselbe Spiellogik wie in der 2D-Ansicht.
  const TABS = ['Upgrades', 'Buffs', 'Marken', 'Figuren', 'Aufstieg', 'Cutscenes', 'Optionen'];
  let menuTab = 0, menuScroll = 0, menuHits = [], hoverKey = null, MW = 60, rows = [], fpsText = '';
  const $el = id => document.getElementById(id);
  const txt = e => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
  const btns = id => [...($el(id) ? $el(id).querySelectorAll('button') : [])];
  const isOn = b => b.classList.contains('active') || b.classList.contains('on');
  const cOf = (b, d = FG) => (b.style.getPropertyValue('--c') || '').trim() || d;
  const clip = (s, n) => s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s;
  function wrapText(s, w) {
    const out = [];
    for (const para of s.split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        if (line && (line + ' ' + word).length > w) { out.push(line); line = word; }
        else line = line ? line + ' ' + word : word;
      }
      out.push(line);
    }
    return out;
  }
  const line = (s, col = FG) => rows.push({ segs: [{ s, col }] });
  const gap = () => rows.push({ segs: [] });
  function head(s) {
    if (rows.length) gap();
    rows.push({ segs: [{ s, col: HOT }] });
    rows.push({ segs: [{ s: '-'.repeat(Math.min(MW, s.length)), col: DIM }] });
  }
  // Eintrag über mehrere Zeilen, als Ganzes anklickbar
  function entry(key, lines, act, dis) {
    lines.forEach(l => rows.push({ segs: [].concat(l), key, act, dis }));
  }
  // Knöpfe nebeneinander, mit Umbruch
  function chips(list, prefix = '') {
    let cur = { segs: prefix ? [{ s: prefix, col: FG }] : [] }, w = prefix.length;
    list.forEach((c, i) => {
      const s = `[ ${clip(c.label, MW - 6)} ]`;
      if (w + s.length > MW && cur.segs.length) { rows.push(cur); cur = { segs: [] }; w = 0; }
      cur.segs.push({ s, col: c.dis ? DIM : c.on ? '#080a07' : (c.col || FG), bg: c.on && !c.dis ? (c.col || HOT) : null,
        act: c.dis ? null : c.act, key: (c.key || 'chip') + i, x: w });
      w += s.length + 1;
    });
    if (cur.segs.length) rows.push(cur);
  }
  function slider(label, v, set, key, shown) {
    const n = 24, k = Math.round(Math.max(0, Math.min(1, v)) * n);
    rows.push({ segs: [{ s: label.padEnd(18), col: FG },
      { s: '[' + '#'.repeat(k) + '-'.repeat(n - k) + ']', col: HOT, act: set, key, slider: true },
      { s: ' ' + (shown || `${Math.round(v * 100)} %`), col: DIM }] });
  }
  const setRange = (el, f) => {
    if (!el) return;
    el.value = String(Math.round(Math.max(0, Math.min(1, f)) * 100));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const BUILD = [
    function upgrades() {
      chips(btns('bulk').map(b => ({ label: txt(b), on: isOn(b), act: () => b.click(), col: HOT, key: 'bulk' })), 'Kaufmenge: ');
      gap();
      btns('shop').forEach((b, i) => {
        const sp = b.querySelectorAll('span'), name = txt(sp[0]), fx = txt(sp[1]), price = txt(sp[2]), dis = b.disabled;
        entry('shop' + i, [
          [{ s: clip(name, MW - price.length - 2).padEnd(MW - price.length), col: dis ? DIM : FG }, { s: price, col: dis ? DIM : HOT }],
          { s: '   ' + clip(fx, MW - 3), col: dis ? '#4a5042' : DIM }
        ], () => b.click(), dis);
      });
    },
    function buffs() {
      head('Dauerhafte Buffs (schalten sich von selbst frei)');
      [...($el('permbuffs') ? $el('permbuffs').children : [])].forEach(e => wrapText(txt(e), MW).forEach(l => line(l, e.classList.contains('on') ? '#5fd05f' : DIM)));
      head('Buffs auf Zeit (kaufen)');
      btns('tempbuffs').forEach((b, i) => {
        const sp = b.querySelectorAll('span'), dis = b.disabled, on = isOn(b);
        entry('tb' + i, [
          [{ s: clip(txt(sp[0]), MW - txt(sp[2]).length - 2).padEnd(MW - txt(sp[2]).length), col: on ? '#5fd05f' : dis ? DIM : FG },
            { s: txt(sp[2]), col: on ? '#5fd05f' : dis ? DIM : HOT }],
          ...wrapText(txt(sp[1]), MW - 3).map(l => ({ s: '   ' + l, col: DIM })), { s: '', col: DIM }
        ], () => b.click(), dis);
      });
    },
    function brands() {
      line(`Gerade: ${KV.brand.name} · noch ${KV.packCount} Stück in der Schachtel`, HOT);
      gap();
      chips(btns('brands').map(b => ({ label: txt(b), on: isOn(b), dis: b.disabled, act: () => b.click(), col: cOf(b), key: 'br' })));
      gap();
      line('Eine neue Marke gilt ab der nächsten Zigarette.', DIM);
    },
    function figures() {
      chips(btns('chars').map(b => ({ label: txt(b), on: isOn(b), dis: b.disabled, act: () => b.click(), col: cOf(b), key: 'ch' })));
      gap();
      wrapText(txt($el('stats')), MW).forEach(l => line(l, DIM));
      line('Deine Figur siehst du im Spiegel an der Hauswand.', DIM);
    },
    function rise() {
      const info = {
        prestige: 'Alle Kippen und Upgrades fangen bei null an, Charaktere und Sorten bleiben. Dafür gibt es einen Zigaretten-Stern, der alle Boni verdoppelt.',
        saiyan: 'Leuchtende Haare und viel mehr Kippen aus Shiny-Kippen. In 3D läufst du schneller und springst höher.',
        storybuy: 'Eine neue Kippen-Story zum Lesen (unten), manche mit eigener Cutscene.'
      };
      for (const id of ['prestige', 'saiyan', 'storybuy']) {
        const b = $el(id);
        if (!b || b.hidden) continue;
        entry('rise' + id, [{ s: txt(b).replace(/\[\s*|\s*\]/g, ''), col: b.disabled ? DIM : HOT },
          ...wrapText(info[id], MW - 3).map(l => ({ s: '   ' + l, col: DIM })), { s: '', col: DIM }], () => b.click(), b.disabled);
      }
      const folder = $el('storyfolder');
      if (folder && !folder.hidden) {
        head(txt(folder.querySelector('summary')));
        chips(btns('storylist').map(b => ({ label: txt(b), on: isOn(b), act: () => b.click(), col: HOT, key: 'st' })));
        const st = $el('storytext');
        if (st && !st.hidden) { gap(); wrapText(txt(st), MW).forEach((l, i) => line(l, i === 0 ? HOT : FG)); }
      }
    },
    function scenes() {
      line(txt($el('scenefolder') && $el('scenefolder').querySelector('summary')), HOT);
      gap();
      chips(btns('scenelist').map(b => ({ label: txt(b), act: () => { closeMenuQuiet(); b.click(); }, col: FG, key: 'sc' })));
    },
    function options() {
      head('Ton');
      const mus = $el('tonmusik'), sfx = $el('tonsfx');
      chips([mus, sfx].filter(Boolean).map(b => ({ label: txt(b), on: isOn(b), act: () => b.click(), col: HOT, key: 'snd' })));
      if ($el('tonmusvol')) slider('Musik', +$el('tonmusvol').value / 100, f => setRange($el('tonmusvol'), f), 'mv');
      if ($el('tonsfxvol')) slider('Sounds', +$el('tonsfxvol').value / 100, f => setRange($el('tonsfxvol'), f), 'sv');
      head('Grafik');
      chips([{ label: '−', act: () => setRes(resLevel - 1), col: HOT, key: 'r-' }], 'Auflösung:  ');
      rows[rows.length - 1].segs.push({ s: ` ${FONT_PX} px · ${COLS}×${ROWS} Zeichen · ${fpsText} `, col: FG },
        { s: '[ + ]', col: HOT, act: () => setRes(resLevel + 1), key: 'r+' });
      chips([{ label: opt.fullscreen ? 'an' : 'aus', on: opt.fullscreen, col: HOT, key: 'fs',
        act: () => { opt.fullscreen = !opt.fullscreen; saveOpt(); if (!opt.fullscreen && document.fullscreenElement) document.exitFullscreen(); } }], 'Vollbild:   ');
      slider('Maus-Tempo', opt.sens / 2, f => { opt.sens = Math.max(0.2, f * 2); saveOpt(); }, 'ms', `${opt.sens.toFixed(1)}x`);
      head('Ansicht');
      chips([{ label: 'zur alten 2D-Ansicht wechseln', act: () => setView(false), col: FG, key: 'v2' }]);
      head('Steuerung');
      ['WASD / Pfeile  laufen          Maus      umsehen',
        'Klick          ziehen, einsammeln (gedrückt halten = weiter ziehen)',
        'E              benutzen        Leertaste springen     Shift  rennen',
        'Tab            Menü            Esc       Pause        + / -  Auflösung   F  Vollbild'].forEach(l => line(clip(l, MW), DIM));
      head('Spielstand');
      chips([{ label: 'Fortschritt zurücksetzen', act: () => $el('reset') && $el('reset').click(), col: '#e0483a', key: 'rs' }]);
    }
  ];
  function closeMenuQuiet() { menuOpen = false; canvas.style.cursor = 'crosshair'; }

  function drawMenu() {
    const hits = [];
    const pw = Math.min(HCOLS - 4, 104), ph = Math.max(16, HROWS - 4), x0 = Math.floor((HCOLS - pw) / 2), y0 = 2;
    MW = pw - 6;
    const X = c => (x0 + c) * HCW, Y = r => (y0 + r) * HCH;
    hudCmds.push({ rect: true, x: X(0), y: Y(0), w: pw * HCW, h: ph * HCH, bg: 'rgba(8,10,7,0.93)' });
    put(x0, y0, '+' + '-'.repeat(pw - 2) + '+', DIM);
    put(x0, y0 + ph - 1, '+' + '-'.repeat(pw - 2) + '+', DIM);
    for (let r = 1; r < ph - 1; r++) { put(x0, y0 + r, '|', DIM); put(x0 + pw - 1, y0 + r, '|', DIM); }
    put(x0 + 3, y0 + 1, 'ASCII-RAUCHERPAUSE', HOT);
    const bank = txt(bankEl);
    put(x0 + pw - 3 - bank.length, y0 + 1, bank, HOT);
    put(x0 + 3, y0 + 2, clip(txt(rateEl), pw - 6), DIM);
    // Reiter
    let cx = 3;
    TABS.forEach((name, i) => {
      const s = ` ${i + 1} ${name} `, on = i === menuTab, key = 'tab' + i;
      if (on || hoverKey === key) hudCmds.push({ rect: true, x: X(cx), y: Y(4), w: s.length * HCW, h: HCH, bg: on ? HOT : 'rgba(255,210,74,0.15)' });
      put(x0 + cx, y0 + 4, s, on ? '#080a07' : FG);
      hits.push({ x0: X(cx), y0: Y(4), x1: X(cx + s.length), y1: Y(5), key, act: () => { menuTab = i; menuScroll = 0; } });
      cx += s.length + 1;
    });
    put(x0 + 1, y0 + 5, '-'.repeat(pw - 2), '#2a2f26');
    // Inhalt
    rows = [];
    try { BUILD[menuTab](); } catch (err) { console.error('Menü:', err); line('(Fehler beim Aufbauen dieses Menüs)', '#e0483a'); }
    const top = 7, vis = ph - top - 3, maxScroll = Math.max(0, rows.length - vis);
    menuScroll = Math.max(0, Math.min(maxScroll, menuScroll));
    for (let k = 0; k < vis; k++) {
      const r = rows[menuScroll + k];
      if (!r) break;
      const yy = top + k;
      if (r.act && !r.dis) {
        if (hoverKey === r.key) hudCmds.push({ rect: true, x: X(3) - 3, y: Y(yy), w: (MW + 1) * HCW, h: HCH, bg: 'rgba(255,210,74,0.13)' });
        hits.push({ x0: X(3), y0: Y(yy), x1: X(3 + MW), y1: Y(yy + 1), key: r.key, act: r.act });
      }
      let c = 0;
      for (const sg of r.segs) {
        const sx = sg.x !== undefined ? sg.x : c;
        if (sg.bg) hudCmds.push({ rect: true, x: X(3 + sx), y: Y(yy), w: sg.s.length * HCW, h: HCH, bg: sg.bg });
        else if (sg.act && hoverKey === sg.key) hudCmds.push({ rect: true, x: X(3 + sx), y: Y(yy), w: sg.s.length * HCW, h: HCH, bg: 'rgba(255,210,74,0.18)' });
        put(x0 + 3 + sx, y0 + yy, sg.s, sg.col);
        if (sg.act) hits.push({ x0: X(3 + sx), y0: Y(yy), x1: X(3 + sx + sg.s.length), y1: Y(yy + 1), key: sg.key, act: sg.act, slider: sg.slider });
        c = sx + sg.s.length;
      }
    }
    if (maxScroll > 0) {
      // Bildlaufleiste
      const bh = Math.max(1, Math.round(vis * vis / rows.length)), by = Math.round((vis - bh) * menuScroll / maxScroll);
      for (let k = 0; k < vis; k++) put(x0 + pw - 2, y0 + top + k, k >= by && k < by + bh ? '#' : ':', k >= by && k < by + bh ? HOT : '#2a2f26');
    }
    // Fußzeile
    const go = '[ Weiter spielen ]';
    if (hoverKey === 'go') hudCmds.push({ rect: true, x: X(3), y: Y(ph - 2), w: go.length * HCW, h: HCH, bg: 'rgba(255,210,74,0.2)' });
    put(x0 + 3, y0 + ph - 2, go, HOT);
    hits.push({ x0: X(3), y0: Y(ph - 2), x1: X(3 + go.length), y1: Y(ph - 1), key: 'go', act: () => closeMenu() });
    const hint = 'Tab / Esc: zurück ins Spiel · 1-7 / Q E: Reiter · Mausrad: blättern';
    put(x0 + pw - 3 - Math.min(hint.length, pw - 26), y0 + ph - 2, clip(hint, pw - 26), DIM);
    const st = statusEl.textContent;
    if (st) center(y0 + ph, ` ${st} `, FG, true);
    menuHits = hits;
    const h = hits.find(h => mouse.x >= h.x0 && mouse.x < h.x1 && mouse.y >= h.y0 && mouse.y < h.y1);
    hoverKey = h ? h.key : null;
  }
  function menuClick() {
    const h = menuHits.find(h => mouse.x >= h.x0 && mouse.x < h.x1 && mouse.y >= h.y0 && mouse.y < h.y1);
    if (!h) return;
    if (h.slider) {
      // Klick auf den Regler: Stelle innerhalb von [ ... ] bestimmt den Wert
      h.act(Math.max(0, Math.min(1, (mouse.x - h.x0 - HCW) / (h.x1 - h.x0 - 2 * HCW))));
    } else h.act();
  }

  function hud(now, dt) {
    hudCmds = [];
    // Fadenkreuz und Ziel (Treffer werden im Weltraster geprüft)
    hover = null;
    const cx = COLS / 2, cyy = ROWS / 2;
    for (const t of targets) {
      const r = t.rect, m = 0.6 + 0.5 * (FONT_PX < 8 ? 8 / FONT_PX : 1);
      if (cx >= r.x0 - m && cx <= r.x1 + m && cyy >= r.y0 - m && cyy <= r.y1 + m && (!hover || t.dist < hover.dist)) hover = t;
    }
    drawHudFx();
    drawHand(now, dt);
    if (menuOpen) { drawMenu(); return; }
    const near = hover && hover.dist <= hover.reach;
    const ch = near ? '[+]' : '+';
    hudCmds.push({ x: cssW / 2 - ch.length * HCW / 2, y: cssH / 2 - HCH / 2, s: ch, col: near ? HOT : FG });
    if (hover) {
      const s = near ? ` [Klick] ${hover.label} ` : ` ${hover.label} – näher ran `;
      hudCmds.push({ x: cssW / 2 - s.length * HCW / 2, y: cssH / 2 + HCH, s, col: near ? HOT : DIM, panel: true });
    }
    // Kontostand und Meldungen
    put(1, 0, ` ${bankEl.textContent} `, HOT, true);
    put(1, 1, ` ${rateEl.textContent} `, FG, true);
    const tip = ' Tab: Menü (Shop, Buffs, Marken ...) ';
    put(HCOLS - tip.length - 1, 0, tip, DIM, true);
    const st = statusEl.textContent;
    if (st) center(HROWS - 1, ` ${st} `, FG, true);
    if (now < msgUntil) center(5, ` ${msg} `, HOT, true);
    const b = KV.boss;
    if (b) {
      const left = Math.max(0, Math.ceil((b.end - now) / 1000)), w = 24;
      const frac = b.gift ? 1 : Math.max(0, b.hp / b.max), fill = Math.round(frac * w);
      const col = b.gift ? HOT : frac > 0.5 ? '#5fd05f' : frac > 0.25 ? HOT : '#e0483a';
      center(3, ` ${b.gift ? '★ ' + b.b.name + ' ★' : 'BOSS: ' + b.b.name}  [${'#'.repeat(fill)}${'-'.repeat(w - fill)}]  ${left} s `, col, true);
    }
    const warn = $el('bosswarn');
    if (warn && warn.classList.contains('on')) center(3, ` ${txt(warn)} `, '#e0483a', true);
    if (!locked && !noLock) {
      const lines = ['', '   KLICKEN ZUM SPIELEN   ', '',
        ' WASD / Pfeile   laufen ', ' Maus            umsehen ', ' Klick           ziehen, einsammeln ',
        ' E               benutzen ', ' Leertaste       springen ', ' Shift           rennen ',
        ' Tab             Menü: Shop, Buffs, Marken ... ', ' Esc             Pause ', ''];
      const w = Math.max(...lines.map(l => l.length)) + 2, y0 = Math.floor(HROWS / 2 - lines.length / 2) - 2;
      lines.forEach((l, i) => put(Math.floor((HCOLS - w) / 2), y0 + i, (' ' + l).padEnd(w), i === 1 ? HOT : FG, true));
    } else if (noLock && !locked) {
      put(1, HROWS - 2, ' rechte Maustaste halten = umsehen ', DIM, true);
    }
  }

  // ---- Ausgabe aufs Canvas --------------------------------------------------
  function blit() {
    ctx.textBaseline = 'top';
    // 1. normale Zeichen: Pixelmasken direkt in den Bildpuffer
    const dy = Math.max(1, FONT_PX * 0.08), sw = slotW, sh = slotH, W = fb.width, Hh = fb.height;
    fb32.fill(BG32);
    const [br, bgc, bb] = BG;
    for (let i = 0; i < N; i++) {
      const c = gch[i];
      if (c === ' ' || !c) continue;
      const m = maskOf(c);
      if (!m) continue;
      const [r, g, b] = rgbOf(gcol[i] || FG);
      const ox = (i % COLS) * sw, oy = Math.floor(i / COLS) * sh;
      if (ox + sw > W || oy + sh > Hh) continue;
      const full = pack(r, g, b);
      for (let y = 0, k = 0; y < sh; y++) {
        let o = (oy + y) * W + ox;
        for (let x = 0; x < sw; x++, k++, o++) {
          const a = m[k];
          if (!a) continue;
          fb32[o] = a === 255 ? full : pack(br + ((r - br) * a >> 8), bgc + ((g - bgc) * a >> 8), bb + ((b - bb) * a >> 8));
        }
      }
    }
    ctx.putImageData(fb, 0, 0);
    // 2. große Zeichen. Wurde ein Teil ihrer Zellen später von etwas Näherem überschrieben,
    //    wird genau dort ausgeschnitten (sonst würde das große Zeichen darüber gemalt).
    for (let k = 0; k < bigs.length; k++) {
      const g = bigs[k], id = k + 1;
      let lost = 0;
      for (const i of g.claimed) if (owner[i] !== id) lost++;
      if (lost === g.claimed.length) continue;
      ctx.save();
      if (lost) {
        ctx.beginPath();
        for (let yy = g.by0; yy < g.by1; yy++)
          for (let xx = g.bx0; xx < g.bx1; xx++) {
            const i = yy * COLS + xx;
            if (owner[i] === id || !g.claimed.includes(i)) ctx.rect(xx * CW, yy * CH, CW + 0.3, CH + 0.3);
          }
        ctx.clip();
      }
      ctx.font = fontOf(Math.round(FONT_PX * g.s * 2) / 2);
      ctx.fillStyle = g.col;
      ctx.fillText(g.ch, g.x * CW, g.y * CH + dy * g.s);
      ctx.restore();
    }
    // 3. HUD (eigene Schriftgrößen, Transparenz, Leuchten)
    let curF = '';
    for (const c of hudCmds) {
      if (c.rect) { ctx.fillStyle = c.bg; ctx.fillRect(c.x, c.y, c.w, c.h); continue; }
      const k = c.px ? c.px / HUD_PX : 1, f = c.px ? fontOf(Math.round(c.px)) : HFONT;
      if (f !== curF) { ctx.font = f; curF = f; }
      if (c.panel) { ctx.fillStyle = 'rgba(13,15,12,0.88)'; ctx.fillRect(c.x, c.y, c.s.length * HCW * k, HCH * k); }
      ctx.globalAlpha = c.alpha ?? 1;
      if (c.glow) { ctx.shadowColor = c.glowCol || c.col; ctx.shadowBlur = c.glow; }
      ctx.fillStyle = c.col || FG;
      ctx.fillText(c.s, c.x, c.y + 1);
      if (c.glow) ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    }
  }

  const perf = { geo: 0, sprites: 0, blit: 0 };
  function render(now, dt) {
    const t0 = performance.now();
    gch.fill(' '); gcol.fill(''); zb.fill(0); owner.fill(0);
    targets = []; bigs = [];
    if (KV.pileCount !== pileKey) { pileKey = KV.pileCount; rebuildPile(); }
    drawTris(statics);
    drawTris(pileTris);
    buildDyn();
    drawTris(dyn);
    const t1 = performance.now();
    const off = DEBUG_OFF;
    if (!off.has('props')) drawProps(now);
    if (!off.has('helpers')) drawHelpers(dt);
    drawPileStuff(now, dt);
    drawDrops(now);
    drawVisitor();
    drawDoc();
    drawBoss(now);
    if (!off.has('sim')) drawSimParticles();
    if (!off.has('fx')) drawFx();
    drawSky(now);
    hud(now, dt);
    const t2 = performance.now();
    blit();
    const t3 = performance.now();
    perf.geo = perf.geo * 0.9 + (t1 - t0) * 0.1; perf.sprites = perf.sprites * 0.9 + (t2 - t1) * 0.1; perf.blit = perf.blit * 0.9 + (t3 - t2) * 0.1;
  }

  const DEBUG_OFF = new Set();       // Ebenen zum Testen ausblenden: KV3D.off.add('sim')
  let last = performance.now(), ema = 16, slow = 0, fpsClock = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    const raw = now - last, dt = Math.min(0.05, raw / 1000);
    last = now;
    if (!active || document.hidden) return;
    if (KV.cut) {
      // während einer Cutscene die Maus freigeben, damit man sie wegklicken kann
      if (locked) { suppressPause = true; document.exitPointerLock(); }
      return;
    }
    if (mouseDown && (locked || noLock) && !menuOpen && (holdClock += dt) > 0.14) { holdClock = 0; act(false); }
    // Bildrate messen; ist es dauerhaft zu langsam, wird die Auflösung eine Stufe gröber
    ema = ema * 0.95 + Math.min(200, raw) * 0.05;
    slow = ema > 45 ? slow + dt : 0;
    if (slow > 3 && resLevel > 0) { setRes(resLevel - 1); flash(`Zu langsam: Auflösung auf ${FONT_PX} px verringert`, 3000); }
    if ((fpsClock += dt) > 0.5) { fpsClock = 0; fpsText = `${Math.round(1000 / ema)} fps`; }
    // Flammen-Marke: im ganzen Hof züngeln Flammen aus dem Boden
    if (KV.brand.fire && Math.random() < dt * 25)
      puff((Math.random() - 0.5) * 19, 0.05, -2.5 + Math.random() * 16, 0.14, { kind: 'spark', vy: 1.2, life: 0.7, col: Math.random() < 0.5 ? HOT : EMBER });
    update(dt);
    watchPhase();
    fxTick(dt);
    hudFxTick(dt);
    render(now, dt);
  }

  // ---- Vollbild-Layout und Umschalten 2D / 3D ---------------------------------
  // In 3D füllt das Spiel das ganze Fenster. Die normale Seite (Shop, Knöpfe ...) bleibt darunter
  // erhalten und wird von den Menüs bedient. Cutscenes liegen weiterhin darüber.
  const style = document.createElement('style');
  style.textContent = `
    body.kv3d { overflow: hidden; }
    body.kv3d #world3dwrap { position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 40; background: #080a07; margin: 0; }
    body.kv3d #world3d { border: 0; }`;
  document.head.appendChild(style);

  const VIEW_KEY = 'ascii-raucherpause-ansicht3d';   // Standard ist 3D, '2d' nur wenn ausdrücklich gewählt
  function setView(on) {
    active = on;
    KV.view3d = on;                  // SMOKE.html zeichnet die 2D-Szene dann nicht mehr
    document.body.classList.toggle('kv3d', on);
    wrap.hidden = !on;
    sceneWrap.hidden = on;
    viewBtn.textContent = on ? '[ 2D-Ansicht ]' : '[ 3D-Ansicht ]';
    viewBtn.classList.toggle('active', on);
    viewBtn.style.setProperty('--c', HOT);
    menuOpen = false;
    if (on) { resize(); canvas.style.cursor = 'crosshair'; }
    else {
      if (locked) { suppressPause = true; document.exitPointerLock(); }
      if (document.fullscreenElement) document.exitFullscreen();
    }
    try { localStorage.setItem(VIEW_KEY, on ? '3d' : '2d'); } catch (e) {}
  }
  viewBtn.addEventListener('click', () => setView(!active));

  function setRes(l) {
    l = Math.max(0, Math.min(RES.length - 1, l));
    if (l === resLevel) return;
    resLevel = l;
    try { localStorage.setItem(RES_KEY, String(l)); } catch (e) {}
    resize();
    slow = 0;
    flash(`Auflösung: ${FONT_PX} px · ${COLS}×${ROWS} Zeichen`);
  }
  function toggleFs() {
    if (document.fullscreenElement) { opt.fullscreen = false; document.exitFullscreen(); }
    else { opt.fullscreen = true; if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); }
    saveOpt();
  }
  document.addEventListener('fullscreenchange', () => { if (active) setTimeout(resize, 60); });
  window.addEventListener('resize', () => { if (active) resize(); });
  let start3d = true;
  try { start3d = localStorage.getItem(VIEW_KEY) !== '2d'; } catch (e) {}
  buildWorld();
  setView(start3d);
  window.KV3D = { player, cam, off: DEBUG_OFF, perf, openMenu, get menuTab() { return menuTab; }, set menuTab(v) { menuTab = v; } };   // zum Ausprobieren in der Konsole
  requestAnimationFrame(frame);
})();
