/**
 * Parametric 3D gorge and diversion cutaway for the Site Passport.
 *
 * The scene is generated from a site's gross/net head, conveyance length, valley slope, design
 * flow and matched turbine class. Rendering uses the vendored Three.js r149 global
 * (`window.THREE`) with a procedural PMREM studio environment, canvas-generated PBR textures,
 * custom water shaders and a damped orbit camera. When Three.js or a WebGL context is not
 * available, a projected Canvas2D drawing of the same parametric model is rendered instead.
 *
 * Both modes project five engineering anchors (intake crest, head drop, penstock, powerhouse,
 * eco-flow datum) to CSS pixels and hand them to `onCallouts` so the caller can place HTML pins.
 * No text is drawn into the WebGL scene.
 */

import { t, onLangChange } from './i18n.js';

const CALLOUT_IDS = ['intakeElev', 'netHead', 'penstockLen', 'powerhouse', 'ecoFlow'];
const TURBINE_CLASSES = ['Pelton', 'Francis', 'Kaplan', 'Turgo'];
const PRESET_NAMES = ['overview', 'intake', 'turbine', 'section', 'reset'];

const DEFAULT_SCENARIO = {
  scenario: 'normal',
  multiplier: 1,
  ecoStress: false,
  ecoCompliant: true,
  spillRatio: 0,
  turbineSpeedRatio: 0.85,
  bypassLevelRatio: 1,
};

// Stage background (renderer clear colour, written raw so it matches the CSS token exactly).
const STAGE_BG = { compact: 0xece8df, theater: 0xe3ded3 };
const VIGNETTE = {
  compact: ['#f1eee7', '#e9e4da', '#dcd6ca'],
  theater: ['#ebe7de', '#e0dbd0', '#cfc8bb'],
};

// sRGB palette (converted to linear before use as material colours).
const PAL = {
  concrete: 0xbab5ab,
  plinth: 0x3f3d39,
  steel: 0x6b737b,
  steelDark: 0x353c43,
  runner: 0xa7adb2,
  copperWire: 0xc07a45,
  crane: 0xb59d5c,
  cobble: 0xd8d2c8,
  gravelBar: 0xf1ece1,
  strata: 0xffffff,
  glass: 0xe4eef2,
  waterShallow: 0x5aa7a4,
  waterDeep: 0x1c5a7e,
  waterSection: 0x2b6f8d,
  foam: 0xf2f5f3,
  skyZenith: 0xa9c3d6,
  skyHorizon: 0xeceee9,
  sun: 0xfff1de,
  copper: 0xc84b31,
  gaugeFrame: 0x2c3238,
};

// Terrain classes (sRGB 0..255), shared by the WebGL vertex colours and the Canvas2D fallback.
const GROUND = {
  turf: [126, 134, 101],
  turfDry: [156, 152, 120],
  scree: [170, 162, 147],
  gravel: [181, 174, 160],
  granite: [146, 140, 132],
  rockDark: [109, 104, 97],
  pad: [190, 184, 172],
  wetBank: [118, 110, 98],
  soil: [96, 84, 70],
};

// Strata sequence for the Canvas2D fallback section faces (bottom to top).
const STRATA_2D = ['#5d5a55', '#8f8780', '#6f716b', '#a39b90', '#7b7770', '#b6ad9e', '#8a8279', '#a28b6d'];

const FOV_DEG = 30;
const HEADPOND_NX = 28;
const HEADPOND_NZ = 72;
const PHI_MIN = 0.12;
const PHI_MAX = 1.56;
const SUN_DIR = normalize3([-0.5, 0.78, 0.62]);

// ---------------------------------------------------------------------------
// Numeric helpers and deterministic noise
// ---------------------------------------------------------------------------

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, k) {
  return a + (b - a) * k;
}

function smooth01(k) {
  const x = clamp(k, 0, 1);
  return x * x * (3 - 2 * x);
}

function easeInOutCubic(k) {
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
}

function num(v, fallback) {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? fallback : n;
}

function normalize3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const LATTICE_N = 256;

function makeLattice(seed) {
  const rnd = mulberry32(seed);
  const g = new Float32Array(LATTICE_N * LATTICE_N);
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  return g;
}

/** Smooth value noise in [0,1]; wraps every `period` lattice cells (tileable textures). */
function latticeNoise(g, x, y, period = LATTICE_N) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const x0 = ((xi % period) + period) % period;
  const y0 = ((yi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const a = g[y0 * LATTICE_N + x0];
  const b = g[y0 * LATTICE_N + x1];
  const c = g[y1 * LATTICE_N + x0];
  const d = g[y1 * LATTICE_N + x1];
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(g, x, y, octaves = 4, period = LATTICE_N) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * latticeNoise(g, x * freq, y * freq, Math.min(LATTICE_N, period * freq));
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

function mixRgb(a, b, k) {
  const w = clamp(k, 0, 1);
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
}

function prefersReducedMotionQuery() {
  try {
    return window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Procedural texture canvases (generated once per page, shared by every instance)
// ---------------------------------------------------------------------------

const CANVAS_CACHE = new Map();

function cachedCanvas(key, build) {
  if (!CANVAS_CACHE.has(key)) CANVAS_CACHE.set(key, build());
  return CANVAS_CACHE.get(key);
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/**
 * Converts a greyscale height canvas into a tangent-space normal map (Sobel, wrapped edges).
 * Normal maps keep relief smooth under magnification, unlike derivative-based bump maps.
 */
function heightToNormal(src, strength) {
  const w = src.width;
  const h = src.height;
  const data = src.getContext('2d').getImageData(0, 0, w, h).data;
  const H = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) H[i] = data[i * 4] / 255;
  const at = (x, y) => H[((y + h) % h) * w + ((x + w) % w)];
  const out = makeCanvas(w, h);
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx =
        at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy =
        at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      // Canvas rows grow downward while texture v grows upward (flipY), hence +gy for the green channel.
      let nx = -gx * strength;
      let ny = gy * strength;
      let nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const i = (y * w + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/** Draws a filled circle plus its wrapped copies so the texture tiles seamlessly. */
function dotWrapped(ctx, x, y, r, size) {
  for (const ox of [-size, 0, size]) {
    for (const oy of [-size, 0, size]) {
      const cx = x + ox;
      const cy = y + oy;
      if (cx < -r || cy < -r || cx > size + r || cy > size + r) continue;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function paintGround() {
  const S = 512;
  const g = makeLattice(0x51a7);
  const albedo = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const actx = albedo.getContext('2d');
  const bctx = bump.getContext('2d');
  const aImg = actx.createImageData(S, S);
  const bImg = bctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const nx = (x / S) * 8;
      const ny = (y / S) * 8;
      const base = fbm(g, nx, ny, 5, 8);
      const grain = latticeNoise(g, (x / S) * 128 + 3, (y / S) * 128 + 7, 128);
      const v = clamp(0.76 + (base - 0.5) * 0.46 + (grain - 0.5) * 0.16, 0, 1);
      const i = (y * S + x) * 4;
      aImg.data[i] = v * 255;
      aImg.data[i + 1] = v * 250;
      aImg.data[i + 2] = v * 241;
      aImg.data[i + 3] = 255;
      const b = clamp(base * 0.7 + grain * 0.3, 0, 1) * 255;
      bImg.data[i] = b;
      bImg.data[i + 1] = b;
      bImg.data[i + 2] = b;
      bImg.data[i + 3] = 255;
    }
  }
  actx.putImageData(aImg, 0, 0);
  bctx.putImageData(bImg, 0, 0);
  const rnd = mulberry32(0x9a11);
  for (let k = 0; k < 1100; k++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 0.5 + rnd() * 1.3;
    const dark = rnd() < 0.6;
    actx.fillStyle = dark ? 'rgba(44, 40, 36, 0.24)' : 'rgba(248, 244, 236, 0.26)';
    dotWrapped(actx, x, y, r, S);
    bctx.fillStyle = dark ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.35)';
    dotWrapped(bctx, x, y, r, S);
  }
  actx.lineWidth = 1;
  bctx.lineWidth = 1.2;
  for (let k = 0; k < 18; k++) {
    let x = rnd() * S;
    let y = rnd() * S;
    let ang = rnd() * Math.PI * 2;
    actx.strokeStyle = 'rgba(50, 45, 40, 0.30)';
    bctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
    actx.beginPath();
    bctx.beginPath();
    actx.moveTo(x, y);
    bctx.moveTo(x, y);
    const steps = 10 + Math.floor(rnd() * 16);
    for (let s = 0; s < steps; s++) {
      ang += (rnd() - 0.5) * 0.9;
      x += Math.cos(ang) * 6;
      y += Math.sin(ang) * 6;
      actx.lineTo(x, y);
      bctx.lineTo(x, y);
    }
    actx.stroke();
    bctx.stroke();
  }
  return { albedo, normal: heightToNormal(bump, 1.6) };
}

function paintStrata() {
  const S = 512;
  const g = makeLattice(0x5747);
  const rnd = mulberry32(0x2d1f);
  // Each lithology: base colour, grain contrast, lamination strength.
  const kinds = {
    bedrock: { c: [92, 89, 85], grain: 0.1, lam: 0 },
    granite: { c: [168, 160, 150], grain: 0.16, lam: 0 },
    schist: { c: [118, 120, 113], grain: 0.08, lam: 0.06 },
    quartzite: { c: [196, 189, 175], grain: 0.07, lam: 0.02 },
    gneiss: { c: [143, 134, 123], grain: 0.1, lam: 0.05 },
    weathered: { c: [170, 148, 118], grain: 0.08, lam: 0.01 },
  };
  const order = ['granite', 'schist', 'gneiss', 'quartzite', 'schist', 'granite', 'weathered', 'gneiss', 'quartzite', 'schist', 'granite'];
  // Bands are listed top (canvas y = 0) to bottom; the bottom band is the bedrock.
  const tops = [];
  let y0 = S - 72;
  tops.push({ y0, kind: 'bedrock' });
  let idx = 0;
  while (y0 > 0) {
    const th = 34 + rnd() * 60;
    y0 -= th;
    tops.push({ y0, kind: order[idx % order.length], tone: 0.94 + rnd() * 0.1 });
    idx += 1;
  }
  tops.sort((a, b) => a.y0 - b.y0);
  const albedo = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const actx = albedo.getContext('2d');
  const bctx = bump.getContext('2d');
  const aImg = actx.createImageData(S, S);
  const bImg = bctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const warp =
        Math.sin((x / S) * Math.PI * 4 + 1.3) * 7 +
        Math.sin((x / S) * Math.PI * 10 + 0.4) * 2 +
        (fbm(g, (x / S) * 6, (y / S) * 6, 3, 6) - 0.5) * 14;
      const yy = y + warp;
      let band = tops[0];
      let next = tops.length > 1 ? tops[1].y0 : S;
      for (let k = tops.length - 1; k >= 0; k--) {
        if (yy >= tops[k].y0) {
          band = tops[k];
          next = k + 1 < tops.length ? tops[k + 1].y0 : S + 72;
          break;
        }
      }
      const K = kinds[band.kind];
      const fine = latticeNoise(g, (x / S) * 192, (y / S) * 192, 192);
      const mid = fbm(g, (x / S) * 12 + 5, (y / S) * 12 + 9, 3, 12);
      let shade = (band.tone || 1) * (1 + (fine - 0.5) * K.grain * 2 + (mid - 0.5) * 0.08);
      if (K.lam > 0) {
        const lam = Math.sin(yy * 0.85 + (latticeNoise(g, (x / S) * 24, (y / S) * 6, 24) - 0.5) * 5);
        shade *= 1 + lam * K.lam;
      }
      // Soft darkening toward each bedding plane.
      const edge = Math.min(Math.abs(yy - band.y0), Math.abs(next - yy));
      shade *= 0.9 + 0.1 * smooth01(edge / 3.5);
      const i = (y * S + x) * 4;
      aImg.data[i] = clamp(K.c[0] * shade, 0, 255);
      aImg.data[i + 1] = clamp(K.c[1] * shade, 0, 255);
      aImg.data[i + 2] = clamp(K.c[2] * shade, 0, 255);
      aImg.data[i + 3] = 255;
      const b = clamp(0.55 + (fine - 0.5) * 0.35 + (mid - 0.5) * 0.4 - (1 - smooth01(edge / 3)) * 0.25, 0, 1) * 255;
      bImg.data[i] = b;
      bImg.data[i + 1] = b;
      bImg.data[i + 2] = b;
      bImg.data[i + 3] = 255;
    }
  }
  actx.putImageData(aImg, 0, 0);
  bctx.putImageData(bImg, 0, 0);
  // Sparse mineral flecks and a few vertical joints.
  for (let k = 0; k < 1400; k++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const dark = rnd() < 0.5;
    actx.fillStyle = dark ? 'rgba(40, 38, 35, 0.22)' : 'rgba(240, 236, 228, 0.2)';
    dotWrapped(actx, x, y, 0.5 + rnd() * 0.8, S);
  }
  for (let k = 0; k < 7; k++) {
    let x = rnd() * S;
    let y = rnd() * S;
    actx.strokeStyle = 'rgba(46, 42, 38, 0.26)';
    bctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    actx.lineWidth = 1;
    bctx.lineWidth = 1.2;
    actx.beginPath();
    bctx.beginPath();
    actx.moveTo(x, y);
    bctx.moveTo(x, y);
    const len = 24 + rnd() * 50;
    for (let s = 0; s < len; s += 5) {
      x += (rnd() - 0.5) * 2.5;
      y += 5;
      actx.lineTo(x, y);
      bctx.lineTo(x, y);
    }
    actx.stroke();
    bctx.stroke();
  }
  return { albedo, normal: heightToNormal(bump, 1.2) };
}

function paintConcrete() {
  const S = 256;
  const g = makeLattice(0xc0c0);
  const rnd = mulberry32(0xb0a2);
  const boardH = 64;
  const tones = Array.from({ length: S / boardH }, () => 0.965 + rnd() * 0.04);
  const albedo = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const actx = albedo.getContext('2d');
  const bctx = bump.getContext('2d');
  const aImg = actx.createImageData(S, S);
  const bImg = bctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    const board = Math.floor(y / boardH);
    const yIn = y % boardH;
    for (let x = 0; x < S; x++) {
      const mottled = fbm(g, (x / S) * 8, (y / S) * 8, 4, 8);
      const grain = latticeNoise(g, (x / S) * 6 + board * 3, (y / S) * 96, 96);
      let v = tones[board] * (0.95 + (mottled - 0.5) * 0.12) * (0.99 + (grain - 0.5) * 0.03);
      let b = 0.6 + (mottled - 0.5) * 0.25 + (grain - 0.5) * 0.06;
      if (yIn === 0) {
        v *= 0.88;
        b = 0.3;
      } else if (yIn === 1) {
        v *= 1.01;
        b = 0.66;
      }
      const i = (y * S + x) * 4;
      aImg.data[i] = clamp(v * 238, 0, 255);
      aImg.data[i + 1] = clamp(v * 234, 0, 255);
      aImg.data[i + 2] = clamp(v * 226, 0, 255);
      aImg.data[i + 3] = 255;
      const bv = clamp(b, 0, 1) * 255;
      bImg.data[i] = bv;
      bImg.data[i + 1] = bv;
      bImg.data[i + 2] = bv;
      bImg.data[i + 3] = 255;
    }
  }
  actx.putImageData(aImg, 0, 0);
  bctx.putImageData(bImg, 0, 0);
  // Form-tie holes on a regular grid.
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const x = 32 + col * 64;
      const y = 16 + row * 64;
      actx.fillStyle = 'rgba(90, 86, 80, 0.4)';
      bctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
      dotWrapped(actx, x, y, 1.8, S);
      dotWrapped(bctx, x, y, 1.8, S);
    }
  }
  return { albedo, normal: heightToNormal(bump, 1.4) };
}

function paintSteel() {
  const S = 256;
  const g = makeLattice(0x57ee);
  const albedo = makeCanvas(S, S);
  const rough = makeCanvas(S, S);
  const actx = albedo.getContext('2d');
  const rctx = rough.getContext('2d');
  const aImg = actx.createImageData(S, S);
  const rImg = rctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const streak =
        latticeNoise(g, (x / S) * 3, (y / S) * 160, 160) * 0.6 + latticeNoise(g, (x / S) * 7 + 5, (y / S) * 90, 90) * 0.4;
      const blot = fbm(g, (x / S) * 4, (y / S) * 4, 3, 4);
      let a = 0.86 + (streak - 0.5) * 0.12 + (blot - 0.5) * 0.12;
      let r = 0.46 + (streak - 0.5) * 0.22 + (blot - 0.5) * 0.14;
      const dx = Math.min(x, S - 1 - x);
      if (dx < 2) {
        a *= 0.6;
        r = 0.72;
      } else if (dx < 4) {
        a *= 1.06;
        r = 0.3;
      }
      const i = (y * S + x) * 4;
      const av = clamp(a, 0, 1) * 255;
      aImg.data[i] = av;
      aImg.data[i + 1] = av;
      aImg.data[i + 2] = av;
      aImg.data[i + 3] = 255;
      const rv = clamp(r, 0, 1) * 255;
      rImg.data[i] = rv;
      rImg.data[i + 1] = rv;
      rImg.data[i + 2] = rv;
      rImg.data[i + 3] = 255;
    }
  }
  actx.putImageData(aImg, 0, 0);
  rctx.putImageData(rImg, 0, 0);
  return { albedo, rough };
}

function paintCobbles() {
  const S = 256;
  const rnd = mulberry32(0xc0bb);
  const albedo = makeCanvas(S, S);
  const bump = makeCanvas(S, S);
  const actx = albedo.getContext('2d');
  const bctx = bump.getContext('2d');
  actx.fillStyle = '#4b453d';
  actx.fillRect(0, 0, S, S);
  bctx.fillStyle = '#000';
  bctx.fillRect(0, 0, S, S);
  for (let k = 0; k < 900; k++) {
    actx.fillStyle = rnd() < 0.5 ? 'rgba(120,110,95,0.35)' : 'rgba(30,27,24,0.35)';
    dotWrapped(actx, rnd() * S, rnd() * S, 0.6 + rnd(), S);
  }
  const palette = [
    [119, 116, 110],
    [133, 122, 108],
    [94, 100, 103],
    [141, 125, 105],
    [108, 101, 91],
    [156, 146, 132],
    [112, 105, 95],
    [125, 130, 133],
  ];
  const stones = [];
  for (let k = 0; k < 190; k++) {
    const rx = 5 + rnd() * 13;
    stones.push({ x: rnd() * S, y: rnd() * S, rx, ry: rx * (0.55 + rnd() * 0.4), rot: rnd() * Math.PI, c: palette[Math.floor(rnd() * palette.length)] });
  }
  for (const s of stones) {
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        const cx = s.x + ox;
        const cy = s.y + oy;
        if (cx < -s.rx || cy < -s.rx || cx > S + s.rx || cy > S + s.rx) continue;
        for (const [ctx, isBump] of [
          [actx, false],
          [bctx, true],
        ]) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(s.rot);
          ctx.scale(1, s.ry / s.rx);
          const grad = ctx.createRadialGradient(-s.rx * 0.25, -s.rx * 0.25, s.rx * 0.1, 0, 0, s.rx);
          if (isBump) {
            grad.addColorStop(0, '#ffffff');
            grad.addColorStop(0.7, '#9a9a9a');
            grad.addColorStop(1, '#2a2a2a');
          } else {
            const [r, gg, b] = s.c;
            grad.addColorStop(0, `rgb(${Math.min(255, r * 1.22)},${Math.min(255, gg * 1.22)},${Math.min(255, b * 1.22)})`);
            grad.addColorStop(0.75, `rgb(${r},${gg},${b})`);
            grad.addColorStop(1, `rgb(${r * 0.58},${gg * 0.58},${b * 0.58})`);
          }
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(0, 0, s.rx, 0, Math.PI * 2);
          ctx.fill();
          if (!isBump) {
            ctx.fillStyle = 'rgba(255,255,255,0.22)';
            ctx.beginPath();
            ctx.ellipse(-s.rx * 0.32, -s.rx * 0.38, s.rx * 0.32, s.rx * 0.16, -0.4, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }
    }
  }
  return { albedo, normal: heightToNormal(bump, 2.2) };
}

function paintSprite() {
  const S = 64;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.65)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, S, S);
  return c;
}

function paintGauge() {
  const W = 32;
  const H = 256;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#f3f1ea';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#1d2329';
  ctx.fillRect(0, 0, 3, H);
  const step = H / 25;
  for (let k = 0; k < 25; k++) {
    const y = k * step;
    const major = k % 5 === 0;
    const left = Math.floor(k / 5) % 2 === 0;
    ctx.fillRect(left ? 3 : W - 18, y + 1, major ? 15 : 9, Math.max(2, step * 0.42));
  }
  ctx.fillRect(W - 3, 0, 3, H);
  return c;
}

/** Diagonal drafting hatch (white on transparent) used to mark a datum surface. */
function paintHatch() {
  const S = 64;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(255,255,255,0.38)';
  ctx.fillRect(0, 0, S, S);
  ctx.strokeStyle = 'rgba(255,255,255,1)';
  ctx.lineWidth = 3;
  for (let k = -S; k <= S * 2; k += 16) {
    ctx.beginPath();
    ctx.moveTo(k, 0);
    ctx.lineTo(k + S, S);
    ctx.stroke();
  }
  return c;
}

function paintCoil() {
  const W = 128;
  const H = 32;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#2b2019';
  ctx.fillRect(0, 0, W, H);
  for (let x = 0; x < W; x += 8) {
    const grad = ctx.createLinearGradient(x, 0, x + 6, 0);
    grad.addColorStop(0, '#7a4524');
    grad.addColorStop(0.45, '#e0a070');
    grad.addColorStop(1, '#8a4f2a');
    ctx.fillStyle = grad;
    ctx.fillRect(x, 4, 6, H - 8);
  }
  ctx.fillStyle = '#3a3f44';
  ctx.fillRect(0, 0, W, 3);
  ctx.fillRect(0, H - 3, W, 3);
  return c;
}

function paintContactShadow() {
  const S = 128;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(S, S);
  const inner = 0.3;
  const soft = 0.2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = Math.max(Math.abs(x / S - 0.5) - inner, 0);
      const dy = Math.max(Math.abs(y / S - 0.5) - inner, 0);
      const d = Math.hypot(dx, dy);
      const a = 1 - smooth01(d / soft);
      const i = (y * S + x) * 4;
      img.data[i] = 30;
      img.data[i + 1] = 26;
      img.data[i + 2] = 22;
      img.data[i + 3] = a * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// ---------------------------------------------------------------------------
// Parametric site model (pure; shared by the WebGL scene and the Canvas2D fallback)
// ---------------------------------------------------------------------------

function normalizeSite(raw = {}) {
  const gross = clamp(num(raw.gross_head_m, 60), 1, 2500);
  const net = clamp(num(raw.net_head_m, gross * 0.94), 0.5, gross);
  const length = clamp(num(raw.conveyance_length_m, 1500), 50, 40000);
  const slope = clamp(num(raw.slope_deg, 12), 0, 70);
  const qDesign = clamp(num(raw.q_design_m3s, 5), 0.01, 5000);
  const eco = clamp(num(raw.eco_flow_m3s, qDesign * 0.15), 0, qDesign);
  const qTurbine = clamp(num(raw.q_turbine_m3s, qDesign - eco), 0, qDesign);
  const requested = String(raw.turbine_class || '').toLowerCase();
  const turbine =
    TURBINE_CLASSES.find((c) => c.toLowerCase() === requested) || (net > 250 ? 'Pelton' : net > 40 ? 'Francis' : 'Kaplan');
  return { gross, net, length, slope, qDesign, eco, qTurbine, turbine };
}

/** Powerhouse layout per turbine class (local metres-free scene units above the floor slab). */
function unitLayout(turbine) {
  switch (turbine) {
    case 'Pelton':
      return { axis: 'z', axisY: 0.36, uz: 0.05, pitHX: 0.36, pitZ0: -0.22, pitD: 0.42, inlet: [-0.62, 0.12, 0.05] };
    case 'Turgo':
      return { axis: 'z', axisY: 0.34, uz: 0.02, pitHX: 0.36, pitZ0: -0.22, pitD: 0.42, inlet: [-0.62, 0.15, 0.17] };
    case 'Kaplan':
      return { axis: 'y', axisY: -0.14, uz: 0.02, pitHX: 0.5, pitZ0: -0.46, pitD: 0.7, inlet: [-0.62, -0.08, -0.3] };
    default:
      return { axis: 'y', axisY: -0.1, uz: 0.02, pitHX: 0.55, pitZ0: -0.5, pitD: 0.52, inlet: [-0.62, -0.1, -0.34] };
  }
}

function buildModel(site) {
  const seed = hashString(
    `${site.gross.toFixed(2)}|${site.length.toFixed(0)}|${site.slope.toFixed(2)}|${site.turbine}|${site.qDesign.toFixed(3)}`
  );
  const rng = mulberry32(seed);
  const lat = makeLattice(seed ^ 0x9e3779b9);
  const N = (x, y) => latticeNoise(lat, x + 64.37, y + 91.71);
  const F = (x, y, oct = 4) => fbm(lat, x + 17.3, y + 43.1, oct);

  const W = 12;
  const xMin = -W / 2;
  const xMax = W / 2;
  const span = clamp(5.6 + 1.5 * Math.log10(site.length / 500), 5.2, 8.2);
  const xI = -span / 2 - 0.35;
  const xP = span / 2 - 0.35;
  const dropH = clamp(0.5 + 1.3 * Math.log10(Math.max(site.gross, 2) / 3), 0.5, 4.1);
  const sf = clamp((site.slope - 2) / 28, 0, 1);
  const cw = clamp(0.2 + 0.12 * Math.log10(site.qDesign + 1), 0.2, 0.58);
  const fp = lerp(0.55, 0.12, sf);
  const f = cw + fp;
  const weirH = clamp(0.22 + 0.05 * dropH, 0.22, 0.4);
  const depthN = clamp(0.1 + 0.035 * Math.log10(site.qDesign + 1), 0.1, 0.2);
  const cd = depthN + 0.08;
  const crestY = 0.2 + dropH * 0.45;
  const tailY = crestY - dropH;
  const bedI = crestY - weirH;
  const bedP = tailY - depthN;
  const ph1 = rng() * Math.PI * 2;
  const ph2 = rng() * Math.PI * 2;
  const stepPhase = rng() * Math.PI * 2;
  const amp = lerp(0.2, 0.08, sf);
  const zc = (x) => amp * Math.sin(x * 0.55 + ph1) + amp * 0.4 * Math.sin(x * 1.27 + ph2);

  const thalweg = (x) => {
    if (x <= xI) return bedI + (xI - x) * 0.03;
    if (x >= xP) return bedP - (x - xP) * 0.035;
    const u = (x - xI) / (xP - xI);
    const prof = u - 0.06 * Math.sin(2 * Math.PI * u) + 0.012 * Math.sin(9 * Math.PI * u + stepPhase) * Math.sin(Math.PI * u);
    return bedI - (bedI - bedP) * prof;
  };
  const thalwegSlope = (x) => -(thalweg(x + 0.04) - thalweg(x - 0.04)) / 0.08;
  const bank = (x) => thalweg(x) + cd;

  const ridgeBase = crestY + 0.55 + 0.9 * sf + 0.12 * dropH;
  const ridgeFar = (x) => Math.max(ridgeBase + (F(x * 0.32, 3.3, 3) - 0.5) * 0.9 - (x - xI) * 0.04, bank(x) + 1.05);
  const wFar = lerp(3.0, 1.75, sf) + 0.1 * dropH;
  const wNear = wFar * 0.9;
  const zCut = f + wNear * 0.42;
  const zFar = -(f + wFar + 0.8);
  const pExp = lerp(1.3, 0.92, sf);
  const hillShape = (k) => Math.pow(lerp(k, 0.5 - 0.5 * Math.cos(Math.PI * k), 0.55), pExp);

  const layout = unitLayout(site.turbine);
  // Machine-hall floor sits above tailwater so the runner pit stays dry and visible.
  const padY = tailY + 0.28;
  // hx/hz: levelled pad half-extents; bhx/bhz: powerhouse building half-extents.
  const PH = { x: xP, z: zc(xP) - (f + 0.66), hx: 0.95, hz: 0.72, bhx: 0.8, bhz: 0.55, padY };
  const bayZ0 = PH.z + 0.48;
  const bayZ1 = zc(xP) - cw * 0.2;
  const BAY = { x: xP, hx: layout.pitHX + 0.02, zMid: (bayZ0 + bayZ1) / 2, hz: Math.max(0.05, (bayZ1 - bayZ0) / 2), floor: bedP - 0.05 };

  const rawHeight = (x, z) => {
    const zr = z - zc(x);
    const az = Math.abs(zr);
    if (az <= cw) return thalweg(x) + cd * (zr / cw) * (zr / cw);
    const b = bank(x);
    const toe = Math.min(1, (az - cw) / 0.15);
    let y = b + 0.045 * Math.min(1, (az - cw) / Math.max(0.05, fp)) + (N(x * 2.1, z * 2.1) - 0.5) * 0.035 * toe;
    if (az > f) {
      const far = zr < 0;
      const width = far ? wFar : wNear;
      const top = far ? ridgeFar(x) : b + (ridgeFar(x) - b) * 0.62;
      const rise = top - b;
      const k = (az - f) / width;
      let h = rise * hillShape(Math.min(k, 1));
      if (k > 1) h = rise + (k - 1) * width * 0.12;
      const fade = smooth01((az - f) / 0.35);
      const ridged = 1 - Math.abs(2 * N(x * 0.9 + 11, zr * 0.35 + 5) - 1);
      const gully = Math.pow(ridged, 3) * 0.2 * rise * Math.min(1, k * 1.6);
      const bumps = (F(x * 0.75, z * 0.75, 4) - 0.5) * 0.5 * Math.pow(Math.max(rise, 0.1), 0.8) * Math.min(1, k * 1.4);
      y += Math.max(0.02, h - gully + bumps) * fade;
    }
    return y;
  };

  const padWeight = (x, z) => {
    const d = Math.max(Math.abs(x - PH.x) - PH.hx, Math.abs(z - PH.z) - PH.hz);
    return d <= 0 ? 1 : 1 - smooth01(d / 0.3);
  };

  const height = (x, z) => {
    let y = rawHeight(x, z);
    const wp = padWeight(x, z);
    if (wp > 0) y = lerp(y, PH.padY, wp);
    const dBay = Math.max(Math.abs(x - BAY.x) - BAY.hx, Math.abs(z - BAY.zMid) - BAY.hz);
    if (dBay < 0.1) {
      const wb = dBay <= 0 ? 1 : 1 - smooth01(dBay / 0.1);
      y = Math.min(y, lerp(y, BAY.floor, wb));
    }
    return y;
  };

  // River-aligned terrain rows: dense across the channel, sparse up the slopes.
  const rows = [];
  const nFar = 22;
  const nCh = 8;
  const nNear = 10;
  for (let i = 0; i <= nFar; i++) {
    const s = i / nFar;
    rows.push(zFar + (-cw - zFar) * (1 - Math.pow(1 - s, 1.25)));
  }
  for (let i = 1; i <= nCh; i++) rows.push(-cw + (2 * cw * i) / nCh);
  for (let i = 1; i <= nNear; i++) rows.push(cw + (zCut - cw) * Math.pow(i / nNear, 1.2));
  const rowWeights = rows.map((o) => {
    if (Math.abs(o) <= f + 0.25) return 1;
    if (o > 0) return clamp(1 - (o - (f + 0.25)) / Math.max(0.2, zCut - (f + 0.25)), 0, 1);
    return clamp(1 - (-o - (f + 0.25)) / Math.max(0.2, -zFar - (f + 0.25)), 0, 1);
  });
  const rowChannel = rows.map((o) => Math.abs(o) <= cw + 1e-6);
  const rowZ = (x, k) => rows[k] + zc(x) * rowWeights[k];

  // Weir extent: from the far abutment to the near abutment (or the cut face). An abutment is
  // where the ground both under the headpond and below the weir rises clear of the crest, so the
  // pool never outflanks the weir.
  const xW = xI;
  const zcW = zc(xW);
  const abutH = (z) => Math.min(height(xW + 0.2, z), height(xW - 0.12, z), height(xW - 0.45, z));
  let zA = zcW - f - 0.4;
  for (let zr = -cw; zr > zFar - zcW + 0.3; zr -= 0.04) {
    if (abutH(zcW + zr) > crestY + 0.12) {
      zA = zcW + zr - 0.12;
      break;
    }
  }
  let zB = zCut - 0.012;
  for (let zr = cw; zcW + zr < zCut - 0.012; zr += 0.04) {
    if (abutH(zcW + zr) > crestY + 0.12) {
      zB = Math.min(zCut - 0.012, zcW + zr + 0.12);
      break;
    }
  }

  // Penstock: a near-level headrace along the far hillside contour, then a steep drop to the
  // powerhouse inlet. Positions are solved against the terrain so the pipe rests on the slope.
  const pipeR = clamp(0.06 + 0.03 * Math.log10(site.qDesign + 1), 0.065, 0.15);
  const uK = lerp(0.7, 0.52, clamp((dropH - 0.5) / 3.2, 0, 1));
  const yHead0 = crestY - 0.32;
  const yHead1 = yHead0 - 0.05 - 0.04 * dropH;
  const inletW = { x: PH.x + layout.inlet[0], y: PH.padY + layout.inlet[1], z: PH.z + layout.inlet[2] };
  const solveContour = (x, target) => {
    const zcx = zc(x);
    let prevZr = -(f + 0.14);
    let prevH = height(x, zcx + prevZr);
    if (prevH >= target) return prevZr;
    for (let zr = prevZr - 0.04; zr > zFar - zcx + 0.35; zr -= 0.04) {
      const h = height(x, zcx + zr);
      if (h >= target) {
        const k = (target - prevH) / Math.max(1e-4, h - prevH);
        return prevZr + (zr - prevZr) * k;
      }
      prevZr = zr;
      prevH = h;
    }
    return prevZr;
  };
  // Headrace samples follow the far-hillside contour up to the knee.
  const kneeX = xI + uK * (xP - xI);
  const NS = 30;
  const xs0 = xI - 0.12;
  const samples = [];
  for (let i = 0; i <= NS; i++) {
    const x = lerp(xs0, kneeX, i / NS);
    const u = (x - xI) / (xP - xI);
    const target = lerp(yHead0, yHead1, clamp(u / uK, 0, 1));
    samples.push({ x, zr: solveContour(x, target), target });
  }
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i < samples.length - 1; i++) {
      samples[i].zs = samples[i - 1].zr * 0.25 + samples[i].zr * 0.5 + samples[i + 1].zr * 0.25;
    }
    for (let i = 1; i < samples.length - 1; i++) samples[i].zr = samples[i].zs;
  }
  const pipePts = [];
  const intakeBack = { x: xI - 0.42, z: zcW - (cw + 0.6) };
  pipePts.push({ x: intakeBack.x, y: yHead0 + pipeR + 0.05, z: intakeBack.z });
  samples.forEach((smp, i) => {
    if (i === 0) return;
    const z = zc(smp.x) + smp.zr;
    pipePts.push({ x: smp.x, y: Math.max(smp.target + pipeR + 0.05, height(smp.x, z) + pipeR + 0.03), z });
  });
  // Pressure shaft: straight down the fall line from the knee to the powerhouse wall, riding
  // on piers where the slope sags below the grade line and hugging the ground elsewhere.
  const K = pipePts[pipePts.length - 1];
  const wallX = PH.x - PH.bhx;
  const E = { x: wallX - 0.16, y: PH.padY + pipeR + 0.04, z: inletW.z };
  const ND = 18;
  const drop = [];
  for (let i = 1; i <= ND; i++) {
    const s = i / ND;
    const x = lerp(K.x, E.x, s);
    const z = lerp(K.z, E.z, smooth01(s * 1.15));
    const grade = lerp(K.y, E.y, Math.pow(s, 0.85));
    drop.push({ x, z, y: Math.max(grade, height(x, z) + pipeR + 0.03), floor: height(x, z) + pipeR + 0.02 });
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < drop.length - 1; i++) {
      const prev = i === 0 ? K.y : drop[i - 1].y;
      drop[i].ys = Math.max(drop[i].floor, prev * 0.25 + drop[i].y * 0.5 + drop[i + 1].y * 0.25);
    }
    for (let i = 0; i < drop.length - 1; i++) drop[i].y = drop[i].ys;
  }
  drop.forEach((d) => pipePts.push({ x: d.x, y: d.y, z: d.z }));
  pipePts.push({ x: wallX + 0.04, y: lerp(E.y, inletW.y, 0.6), z: inletW.z });
  pipePts.push({ x: inletW.x, y: inletW.y, z: inletW.z });
  let pipeLen = 0;
  const segLen = [];
  for (let i = 1; i < pipePts.length; i++) {
    const a = pipePts[i - 1];
    const b = pipePts[i];
    const l = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    segLen.push(l);
    pipeLen += l;
  }
  let pipeMid = pipePts[0];
  for (let i = 0, acc = 0; i < segLen.length; i++) {
    if (acc + segLen[i] >= pipeLen / 2) {
      const k = (pipeLen / 2 - acc) / Math.max(1e-6, segLen[i]);
      const a = pipePts[i];
      const b = pipePts[i + 1];
      pipeMid = { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k) };
      break;
    }
    acc += segLen[i];
  }

  const xMid = lerp(xW + 0.7, xP - 0.2, 0.5);
  const ecoDepth = depthN * 0.72;
  // Water stage for a flow level (1 = mean flow): depth scales with flow below the mean, and
  // above it climbs to bank-full and just onto the floodplain. Returns depth and half-width.
  const stage = (level) => {
    const depth = level <= 1 ? depthN * level : lerp(depthN, cd + 0.03, clamp((level - 1) / 0.4, 0, 1));
    const half = depth <= cd ? cw * Math.sqrt(clamp(depth / cd, 0.02, 1)) : cw + fp * clamp((depth - cd) / 0.045, 0, 1);
    return { depth, half };
  };
  // Head dimension stands in free air over the tailwater downstream of the powerhouse, clear of
  // the building in the overview, beside the downstream cut face.
  const xD = Math.max(xP + 0.9, xMax - 0.6);
  const zD = zc(xD);

  const unitW = { x: PH.x, y: PH.padY + layout.axisY, z: PH.z + layout.uz };

  // Bounds for camera fitting.
  const baseY = Math.min(thalweg(xMax), PH.padY - layout.pitD - 0.06, BAY.floor) - 0.55 - 0.05 * dropH;
  let maxY = crestY + 0.6;
  for (let i = 0; i <= 24; i++) {
    const x = lerp(xMin, xMax, i / 24);
    maxY = Math.max(maxY, height(x, zFar), height(x, lerp(zFar, -f, 0.25)));
  }
  const bounds = { minX: xMin, maxX: xMax, minY: baseY - 0.2, maxY, minZ: zFar, maxZ: zCut + 0.08 };

  return {
    site,
    seed,
    lat,
    W,
    xMin,
    xMax,
    xI,
    xP,
    xW,
    dropH,
    sf,
    cw,
    fp,
    f,
    weirH,
    depthN,
    cd,
    crestY,
    tailY,
    bedI,
    bedP,
    zc,
    thalweg,
    thalwegSlope,
    bank,
    ridgeFar,
    zCut,
    zFar,
    height,
    padWeight,
    rows,
    rowZ,
    rowChannel,
    layout,
    PH,
    BAY,
    zA,
    zB,
    pipeR,
    pipePts,
    pipeMid,
    kneeX,
    weir: { xc: 0.04, xo: 0.36, xa: 0.64 },
    inletW,
    unitW,
    xMid,
    ecoDepth,
    stage,
    xD,
    zD,
    baseY,
    bounds,
  };
}

/** Converts a What-If cutaway state into the visual quantities animated by the scene. */
function scenarioVisual(state) {
  const s = state || DEFAULT_SCENARIO;
  const mult = clamp(num(s.multiplier, 1), 0.3, 2);
  // Bypass stage (1 = mean flow). A 30 % drought leaves a low-water thread between gravel
  // bars; a 25 % wet year runs the reach bank-full. A low bypassLevelRatio pulls it down further.
  let level = mult < 1 ? 1 - (1 - mult) * 2.4 : 1 + (mult - 1) * 1.6;
  const blr = num(s.bypassLevelRatio, 1);
  if (blr < 1) level *= Math.max(0.5, blr);
  level = clamp(level, 0.2, 1.5);
  // spillRatio saturates at 1, so the flow multiplier keeps a wet year visibly above a normal one.
  const spillRatio = clamp(num(s.spillRatio, 0), 0, 1);
  let spill = clamp(spillRatio * mult * mult, 0, 1.3);
  if (s.scenario === 'wet_25') spill = Math.max(spill, 0.45);
  if (spill < 0.04) spill = 0;
  const headRise = spill > 0 ? 0.01 + 0.06 * spill : mult < 1 ? -0.03 : 0;
  return {
    level,
    spill,
    headRise,
    stress: s.ecoStress ? 1 : 0,
    speed: clamp(num(s.turbineSpeedRatio, 0.85), 0, 1.5),
    downstream: clamp(1 + (mult - 1) * 1.3, 0.5, 1.4),
  };
}

function groundColor(M, x, y, z, ny) {
  const zr = z - M.zc(x);
  const az = Math.abs(zr);
  const steep = clamp((1 - ny) / 0.5, 0, 1);
  const n1 = latticeNoise(M.lat, x * 1.7 + 13, z * 1.7 + 29);
  const n2 = latticeNoise(M.lat, x * 4.1 + 3, z * 4.1 + 71);
  let c;
  if (az <= M.cw * 1.02) {
    c = GROUND.wetBank;
  } else if (M.padWeight(x, z) > 0.55) {
    c = mixRgb(GROUND.pad, GROUND.gravel, n2 * 0.6);
  } else if (az <= M.f) {
    c = mixRgb(GROUND.gravel, GROUND.turf, smooth01((n1 - 0.3) * 2.2) * 0.7);
  } else {
    const rel = clamp((y - M.bank(x)) / Math.max(0.3, M.ridgeFar(x) - M.bank(x)), 0, 1.3);
    let base = mixRgb(GROUND.turf, GROUND.turfDry, smooth01(rel * 1.3 - 0.25 + (n1 - 0.5) * 0.7));
    base = mixRgb(base, GROUND.scree, smooth01((steep - 0.16) / 0.24) * 0.85);
    const cliff = smooth01((steep - 0.4) / 0.28);
    base = mixRgb(base, n2 > 0.48 ? GROUND.granite : GROUND.rockDark, cliff);
    c = base;
  }
  const j = 0.93 + n2 * 0.12;
  return [c[0] * j, c[1] * j, c[2] * j];
}

// ---------------------------------------------------------------------------
// Three.js geometry helpers
// ---------------------------------------------------------------------------

/** BoxGeometry whose UVs are scaled to world size (k texture repeats per scene unit). */
function boxGeo(THREE, w, h, d, k = 2) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.getAttribute('uv');
  const dims = [
    [d, h],
    [d, h],
    [w, d],
    [w, d],
    [w, h],
    [w, h],
  ];
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, uv.getX(i) * dims[f][0] * k, uv.getY(i) * dims[f][1] * k);
    }
  }
  return g;
}

function mergeGeometries(THREE, items) {
  let vTotal = 0;
  let iTotal = 0;
  const prepared = [];
  const sources = new Set();
  for (const it of items) {
    sources.add(it.geo);
    const g = it.matrix ? it.geo.clone().applyMatrix4(it.matrix) : it.geo;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    prepared.push({ g, owned: g !== it.geo });
    const count = g.getAttribute('position').count;
    vTotal += count;
    iTotal += g.index ? g.index.count : count;
  }
  const P = new Float32Array(vTotal * 3);
  const Nn = new Float32Array(vTotal * 3);
  const U = new Float32Array(vTotal * 2);
  const I = vTotal > 65535 ? new Uint32Array(iTotal) : new Uint16Array(iTotal);
  let vo = 0;
  let io = 0;
  for (const { g } of prepared) {
    const pos = g.getAttribute('position');
    const nor = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    for (let k = 0; k < pos.count; k++) {
      const o = (vo + k) * 3;
      P[o] = pos.getX(k);
      P[o + 1] = pos.getY(k);
      P[o + 2] = pos.getZ(k);
      Nn[o] = nor.getX(k);
      Nn[o + 1] = nor.getY(k);
      Nn[o + 2] = nor.getZ(k);
      if (uv) {
        U[(vo + k) * 2] = uv.getX(k);
        U[(vo + k) * 2 + 1] = uv.getY(k);
      }
    }
    if (g.index) {
      for (let k = 0; k < g.index.count; k++) I[io + k] = g.index.getX(k) + vo;
      io += g.index.count;
    } else {
      for (let k = 0; k < pos.count; k++) I[io + k] = vo + k;
      io += pos.count;
    }
    vo += pos.count;
  }
  for (const p of prepared) if (p.owned) p.g.dispose();
  for (const s of sources) s.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(Nn, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(U, 2));
  out.setIndex(new THREE.BufferAttribute(I, 1));
  out.computeBoundingSphere();
  return out;
}

/** Collects static parts per material key so each material costs one draw call. */
class PartBin {
  constructor(THREE) {
    this.THREE = THREE;
    this.bins = new Map();
  }

  add(key, geo, matrix = null) {
    if (!this.bins.has(key)) this.bins.set(key, []);
    this.bins.get(key).push({ geo, matrix: matrix ? matrix.clone() : null });
  }

  build(parent, materials, opts = {}) {
    const meshes = {};
    for (const [key, items] of this.bins) {
      if (!items.length || !materials[key]) continue;
      const geo = mergeGeometries(this.THREE, items);
      const mesh = new this.THREE.Mesh(geo, materials[key]);
      mesh.castShadow = opts.noShadow?.includes(key) ? false : true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      meshes[key] = mesh;
    }
    this.bins.clear();
    return meshes;
  }
}

function composeMatrix(THREE, pos, quat = null, scale = null) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(pos[0], pos[1], pos[2]),
    quat || new THREE.Quaternion(),
    scale ? new THREE.Vector3(scale[0], scale[1], scale[2]) : new THREE.Vector3(1, 1, 1)
  );
}

function quatFromTo(THREE, from, to) {
  return new THREE.Quaternion().setFromUnitVectors(from.clone().normalize(), to.clone().normalize());
}

/** Indexed ribbon grid (nx along the flow, nz across) with a per-vertex foam attribute. */
function createRibbon(THREE, nx, nz) {
  const geo = new THREE.BufferGeometry();
  const count = (nx + 1) * (nz + 1);
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  geo.setAttribute('aFoam', new THREE.BufferAttribute(new Float32Array(count), 1));
  const idx = [];
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      const a = i * (nz + 1) + j;
      const b = (i + 1) * (nz + 1) + j;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  geo.setIndex(idx);
  geo.userData.nx = nx;
  geo.userData.nz = nz;
  return geo;
}

/** Writes ribbon vertices from `fn(i, j, out)`; out = {x,y,z,u,v,foam}. */
function fillRibbon(geo, fn) {
  const { nx, nz } = geo.userData;
  const pos = geo.getAttribute('position');
  const uv = geo.getAttribute('uv');
  const foam = geo.getAttribute('aFoam');
  const out = { x: 0, y: 0, z: 0, u: 0, v: 0, foam: 0 };
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= nz; j++) {
      out.foam = 0;
      fn(i, j, out);
      const k = i * (nz + 1) + j;
      pos.setXYZ(k, out.x, out.y, out.z);
      uv.setXY(k, out.u, out.v);
      foam.setX(k, out.foam);
    }
  }
  pos.needsUpdate = true;
  uv.needsUpdate = true;
  foam.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
}

/** Parametric surface (u,v in [0,1]) as an indexed BufferGeometry. */
function surfaceGeo(THREE, nu, nv, fn) {
  const pos = [];
  const uvs = [];
  const idx = [];
  const p = new THREE.Vector3();
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      fn(i / nu, j / nv, p);
      pos.push(p.x, p.y, p.z);
      uvs.push(i / nu, j / nv);
    }
  }
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const a = i * (nv + 1) + j;
      const b = (i + 1) * (nv + 1) + j;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Swept tube along `centerFn(s)` with per-sample radius and a partial cross-section arc
 * (used for the cut-open Francis spiral casing).
 */
function sweptTubeGeo(THREE, steps, radial, centerFn, radiusFn, arcStart, arcLength) {
  const pos = [];
  const uvs = [];
  const idx = [];
  const c = new THREE.Vector3();
  const c2 = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3();
  for (let i = 0; i <= steps; i++) {
    const s = i / steps;
    centerFn(s, c);
    centerFn(Math.min(1, s + 1e-3), c2);
    if (s >= 1) {
      centerFn(s - 1e-3, c2);
      tan.subVectors(c, c2).normalize();
    } else {
      tan.subVectors(c2, c).normalize();
    }
    side.crossVectors(tan, up).normalize();
    const r = radiusFn(s);
    for (let j = 0; j <= radial; j++) {
      const a = arcStart + (arcLength * j) / radial;
      const px = c.x + side.x * Math.cos(a) * r + up.x * Math.sin(a) * r;
      const py = c.y + side.y * Math.cos(a) * r + up.y * Math.sin(a) * r;
      const pz = c.z + side.z * Math.cos(a) * r + up.z * Math.sin(a) * r;
      pos.push(px, py, pz);
      uvs.push(s * 4, j / radial);
    }
  }
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j;
      const b = (i + 1) * (radial + 1) + j;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------------------------
// GLSL
// ---------------------------------------------------------------------------

const WATER_VERT = /* glsl */ `
attribute float aFoam;
varying vec2 vUv;
varying float vFoam;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
#ifdef SHORE
attribute float aShore;
varying float vShore;
#endif
void main() {
  vUv = uv;
  vFoam = aFoam;
  #ifdef SHORE
  vShore = aShore;
  #endif
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const WATER_FRAG = /* glsl */ `
uniform float uTime;
uniform float uSpeed;
uniform float uOpacity;
uniform float uFoamBoost;
uniform float uRipple;
uniform vec2 uStreak;
uniform vec3 uShallow;
uniform vec3 uDeep;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFoamColor;
varying vec2 vUv;
varying float vFoam;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
#ifdef SHORE
varying float vShore;
#endif

float h21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float ripple(vec2 p) {
  return vnoise(p) * 0.6 + vnoise(p * 2.3 + 7.1) * 0.3 + vnoise(p * 5.1 + 3.7) * 0.1;
}

void main() {
  #ifdef SHORE
  // Pool clipped to the valley: vShore is water level minus terrain height.
  if (vShore <= 0.0) discard;
  #endif
  float t = uTime * uSpeed;
  vec2 p = vec2(vUv.x * 5.0 - t * 1.4, vUv.y * 2.4);
  vec2 q = vec2(vUv.x * 9.0 - t * 2.2, vUv.y * 4.2 + 3.0);
  float e = 0.12;
  float h0 = ripple(p) + 0.5 * ripple(q);
  float hx = ripple(p + vec2(e, 0.0)) + 0.5 * ripple(q + vec2(e, 0.0));
  float hy = ripple(p + vec2(0.0, e)) + 0.5 * ripple(q + vec2(0.0, e));
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 baseN = faceforward(vWorldNormal, -V, vWorldNormal);
  vec3 n = normalize(baseN + vec3(h0 - hx, 0.0, h0 - hy) * uRipple * (1.0 + vFoam * 0.8));
  float ndv = clamp(dot(n, V), 0.0, 1.0);
  float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 R = reflect(-V, n);
  vec3 sky = mix(uHorizon, uZenith, smoothstep(-0.05, 0.7, R.y));
  #ifdef SHORE
  float depth = smoothstep(0.0, 0.3, vShore);
  float edge = 1.0 - smoothstep(0.0, 0.022, vShore);
  #else
  float across = abs(vUv.y * 2.0 - 1.0);
  float depth = clamp(1.0 - across * across, 0.0, 1.0);
  float edge = smoothstep(0.74, 1.0, across);
  #endif
  vec3 body = mix(uShallow, uDeep, depth * 0.85);
  vec3 col = mix(body, sky, clamp(fres * 1.1, 0.0, 0.8));
  float spec = pow(max(dot(R, uSunDir), 0.0), 90.0);
  col += uSunColor * spec * 0.8;
  float streak = vnoise(vec2(vUv.x * 3.0 * uStreak.x - t * 2.6, vUv.y * 26.0 * uStreak.y)) *
    vnoise(vec2(vUv.x * 7.0 * uStreak.x - t * 3.4, vUv.y * 11.0 * uStreak.y + 5.0));
  float foamAmt = clamp(smoothstep(0.24, 0.5, streak) * (vFoam + uFoamBoost) + edge * (0.1 + vFoam * 0.4), 0.0, 1.0);
  col = mix(col, uFoamColor, foamAmt * 0.85);
  #ifdef SHORE
  float alpha = mix(0.62, 0.95, smoothstep(0.0, 0.1, vShore)) + foamAmt * 0.2 + fres * 0.1;
  #else
  float alpha = mix(0.6, 0.9, depth) + foamAmt * 0.25 + fres * 0.15;
  #endif
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0) * uOpacity);
  #include <tonemapping_fragment>
  #include <encodings_fragment>
}
`;

const BG_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.9999, 1.0);
}
`;

const BG_FRAG = /* glsl */ `
uniform vec3 uCenter;
uniform vec3 uMid;
uniform vec3 uEdge;
uniform float uAspect;
varying vec2 vUv;
void main() {
  vec2 p = vUv - vec2(0.5, 0.56);
  p.x *= uAspect;
  float d = length(p) / (0.5 * max(uAspect, 1.0));
  vec3 c = mix(uCenter, uMid, smoothstep(0.0, 0.75, d));
  c = mix(c, uEdge, smoothstep(0.75, 1.5, d));
  gl_FragColor = vec4(c, 1.0);
  #include <encodings_fragment>
}
`;

const SPRAY_VERT = /* glsl */ `
attribute vec3 aSeed;
uniform float uTime;
uniform float uIntensity;
uniform float uSize;
uniform float uScale;
uniform float uSpan;
uniform vec3 uOrigin;
varying float vAlpha;
void main() {
  float life = fract(uTime * (0.5 + aSeed.y * 0.45) + aSeed.x * 7.13);
  vec3 p = uOrigin + vec3(
    life * (0.18 + aSeed.z * 0.32),
    life * (0.3 + aSeed.y * 0.22) - life * life * 0.75,
    (aSeed.x - 0.5) * uSpan + (aSeed.z - 0.5) * 0.06 * life
  );
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uSize * (0.45 + aSeed.z) * (1.0 - life * 0.5) * uScale / max(0.1, -mv.z);
  vAlpha = (1.0 - life) * uIntensity;
  gl_Position = projectionMatrix * mv;
}
`;

const SPRAY_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uColor;
varying float vAlpha;
void main() {
  vec4 s = texture2D(uMap, gl_PointCoord);
  gl_FragColor = vec4(uColor, s.a * vAlpha * 0.85);
  #include <tonemapping_fragment>
  #include <encodings_fragment>
}
`;

// ---------------------------------------------------------------------------
// Public component
// ---------------------------------------------------------------------------

export class HydroCutaway3D {
  constructor(container, options = {}) {
    this.container = container;
    this.variant = options.variant === 'theater' ? 'theater' : 'compact';
    this._onCallouts = typeof options.onCallouts === 'function' ? options.onCallouts : null;
    this._calloutsVisible = this.variant === 'theater';
    this.mode = 'none';
    this.site = null;
    this.model = null;
    this.scenarioState = { ...DEFAULT_SCENARIO };
    this._visGoal = scenarioVisual(DEFAULT_SCENARIO);
    this._vis = { ...this._visGoal };

    this._paused = false;
    this._disposed = false;
    this._inView = true;
    this._size = { w: 0, h: 0 };
    this._rafId = 0;
    this._lastFrame = 0;
    this._lastRender = 0;
    this._needsRender = false;
    this._forceCallouts = false;
    this._time = 0;
    this._runnerAngle = 0;

    this._cam = { theta: 0.6, phi: 1.05, radius: 14, tx: 0, ty: 0, tz: 0 };
    this._goal = { ...this._cam };
    this._tween = null;
    this._presets = null;
    this._userMoved = false;
    this._pointers = new Map();
    this._dragMode = 'orbit';
    this._pinchDist = 0;
    this._lastCallouts = null;

    this._gl = null;
    this._c2d = null;
    this.canvas = null;
    this._resizeObserver = null;
    this._intersection = null;

    this._tick = (now) => this._frame(now);
    this._onPointerDown = (e) => this._handlePointerDown(e);
    this._onPointerMove = (e) => this._handlePointerMove(e);
    this._onPointerUp = (e) => this._handlePointerUp(e);
    this._onWheel = (e) => this._handleWheel(e);
    this._onDblClick = (e) => {
      e.preventDefault();
      this.setCameraPreset('reset');
    };
    this._onKeyDown = (e) => this._handleKey(e);
    this._onContextMenu = (e) => e.preventDefault();
    this._onContextLost = (e) => this._handleContextLost(e);

    this._mql = prefersReducedMotionQuery();
    this._reduced = Boolean(this._mql?.matches);
    this._onMotionPref = () => {
      this._reduced = Boolean(this._mql?.matches);
      this._requestRender();
    };
    try {
      this._mql?.addEventListener?.('change', this._onMotionPref);
    } catch {
      // Older engines expose only addListener; motion preference then applies on next mount.
    }
    // Keep the canvas label and the fallback caption in the active UI language.
    this._offLang = onLangChange(() => {
      this.canvas?.setAttribute('aria-label', t('cutaway.theater_title'));
      if (this.mode === 'canvas2d') this._requestRender();
    });
  }

  // ----- public API --------------------------------------------------------

  mount(siteParams, scenarioState = null) {
    if (this._disposed || !this.container) return;
    this._stopLoop();
    this.site = normalizeSite(siteParams || {});
    this.model = buildModel(this.site);
    if (scenarioState) this.scenarioState = { ...this.scenarioState, ...scenarioState };
    this._visGoal = scenarioVisual(this.scenarioState);
    this._vis = { ...this._visGoal };
    this._time = 0;
    this._runnerAngle = 0;

    // Old materials survive until the new scene's first frame so shader programs are reused.
    this._teardownScene({ deferMaterials: true });
    this._size = this._measure();
    if (this.mode !== 'webgl' && this.mode !== 'canvas2d') {
      this._removeStaleCanvases();
      if (!this._initWebGL(this._size)) this._initCanvas2D(this._size);
    }
    if (this.mode === 'webgl') {
      try {
        this._buildScene();
      } catch (err) {
        console.warn('Cutaway 3D scene build failed; using the 2D drawing.', err);
        this._teardownScene();
        this._destroyRenderer({ lost: false });
        this._initCanvas2D(this._size);
      }
    }
    this._computePresets();
    this._applyPreset('overview', false);
    this._userMoved = false;
    this._observe();
    this._lastCallouts = null;
    this._requestRender(true);
  }

  updateScenario(state) {
    if (this._disposed) return;
    this.scenarioState = { ...this.scenarioState, ...(state || {}) };
    this._visGoal = scenarioVisual(this.scenarioState);
    if (this._reduced) this._vis = { ...this._visGoal };
    this._requestRender();
  }

  setCameraPreset(name, { animate = true } = {}) {
    if (this._disposed || !this.model) return;
    if (!PRESET_NAMES.includes(name)) return;
    if (!this._presets) this._computePresets();
    this._applyPreset(name === 'reset' ? 'overview' : name, animate && !this._reduced);
    this._userMoved = name !== 'reset' && name !== 'overview';
    this._requestRender();
  }

  resetCamera() {
    this.setCameraPreset('reset');
  }

  setCalloutsVisible(visible) {
    const next = Boolean(visible);
    if (next === this._calloutsVisible) return;
    this._calloutsVisible = next;
    this._lastCallouts = null;
    if (!next) {
      if (this._onCallouts && !this._disposed) {
        this._onCallouts(CALLOUT_IDS.map((id) => ({ id, x: 0, y: 0, visible: false })));
      }
      return;
    }
    this._requestRender(true);
  }

  setPaused(paused) {
    const next = Boolean(paused);
    if (next === this._paused) return;
    this._paused = next;
    if (next) {
      this._stopLoop();
    } else {
      this._lastFrame = 0;
      this._requestRender(true);
    }
  }

  resize() {
    if (this._disposed) return;
    const size = this._measure(true);
    if (size.w < 2 || size.h < 2) return;
    if (size.w === this._size.w && size.h === this._size.h) return;
    this._size = size;
    if (this.mode === 'webgl' && this._gl) {
      this._gl.renderer.setSize(size.w, size.h, false);
      this._gl.camera.aspect = size.w / size.h;
      this._gl.camera.updateProjectionMatrix();
      if (this._gl.spray) this._gl.spray.material.uniforms.uScale.value = size.h * this._gl.renderer.getPixelRatio() * 0.5;
      if (this._gl.bgMat) this._gl.bgMat.uniforms.uAspect.value = size.w / size.h;
    } else if (this.mode === 'canvas2d' && this._c2d) {
      this._sizeCanvas2D(size);
    }
    const wasUntouched = !this._userMoved && !this._tween;
    this._computePresets();
    if (wasUntouched) this._applyPreset('overview', false);
    this._requestRender(true);
  }

  getMode() {
    return this.mode === 'webgl' ? 'webgl' : 'canvas2d';
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._stopLoop();
    this._unobserve();
    try {
      this._mql?.removeEventListener?.('change', this._onMotionPref);
    } catch {
      // Listener API missing; nothing to remove.
    }
    this._offLang?.();
    this._offLang = null;
    this._teardownScene();
    this._destroyRenderer({ lost: false });
    this._destroyCanvas2D();
    this._onCallouts = null;
    this._pointers.clear();
  }

  // ----- lifecycle internals -------------------------------------------------

  _measure(strict = false) {
    const w = Math.round(this.container?.clientWidth || 0);
    const h = Math.round(this.container?.clientHeight || 0);
    if (strict) return { w, h };
    if (w >= 2 && h >= 2) return { w, h };
    if (this._size.w >= 2 && this._size.h >= 2) return { ...this._size };
    return { w: 336, h: 224 };
  }

  _removeStaleCanvases() {
    this.container.querySelectorAll(':scope > canvas.cutaway-canvas').forEach((el) => el.remove());
  }

  _styleCanvas(canvas) {
    canvas.className = 'cutaway-canvas';
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', t('cutaway.theater_title'));
  }

  _initWebGL(size) {
    const THREE = window.THREE;
    if (!THREE || typeof THREE.WebGLRenderer !== 'function') return false;
    const canvas = document.createElement('canvas');
    const attrs = {
      alpha: false,
      antialias: true,
      depth: true,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    };
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', attrs) || canvas.getContext('webgl', attrs);
    } catch {
      gl = null;
    }
    if (!gl) return false;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias: true, alpha: false });
    } catch {
      return false;
    }
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.physicallyCorrectLights = true;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    const dprCap = this.variant === 'theater' ? 2 : 1.5;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
    renderer.setSize(size.w, size.h, false);
    renderer.setClearColor(STAGE_BG[this.variant], 1);
    this._styleCanvas(canvas);
    this.container.appendChild(canvas);
    canvas.addEventListener('webglcontextlost', this._onContextLost, false);
    this._bindCanvas(canvas);
    const camera = new THREE.PerspectiveCamera(FOV_DEG, size.w / size.h, 0.05, 200);
    // texCache: canvas -> { srgb, linear } textures shared by every scene this renderer builds.
    this._gl = { THREE, renderer, camera, scene: null, env: null, res: null, retired: [], texCache: new Map() };
    this.canvas = canvas;
    this.mode = 'webgl';
    return true;
  }

  _initCanvas2D(size) {
    const canvas = document.createElement('canvas');
    this._styleCanvas(canvas);
    const ctx = canvas.getContext('2d');
    this.container.appendChild(canvas);
    this._bindCanvas(canvas);
    this.canvas = canvas;
    this._c2d = { canvas, ctx, dpr: 1, w: size.w, h: size.h };
    this._sizeCanvas2D(size);
    this.mode = 'canvas2d';
  }

  _sizeCanvas2D(size) {
    const c = this._c2d;
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.dpr = dpr;
    c.w = size.w;
    c.h = size.h;
    c.canvas.width = Math.max(1, Math.round(size.w * dpr));
    c.canvas.height = Math.max(1, Math.round(size.h * dpr));
  }

  _bindCanvas(canvas) {
    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('pointermove', this._onPointerMove);
    canvas.addEventListener('pointerup', this._onPointerUp);
    canvas.addEventListener('pointercancel', this._onPointerUp);
    canvas.addEventListener('wheel', this._onWheel, { passive: false });
    canvas.addEventListener('dblclick', this._onDblClick);
    canvas.addEventListener('keydown', this._onKeyDown);
    canvas.addEventListener('contextmenu', this._onContextMenu);
  }

  _unbindCanvas(canvas) {
    if (!canvas) return;
    canvas.removeEventListener('pointerdown', this._onPointerDown);
    canvas.removeEventListener('pointermove', this._onPointerMove);
    canvas.removeEventListener('pointerup', this._onPointerUp);
    canvas.removeEventListener('pointercancel', this._onPointerUp);
    canvas.removeEventListener('wheel', this._onWheel);
    canvas.removeEventListener('dblclick', this._onDblClick);
    canvas.removeEventListener('keydown', this._onKeyDown);
    canvas.removeEventListener('contextmenu', this._onContextMenu);
    canvas.removeEventListener('webglcontextlost', this._onContextLost);
  }

  _observe() {
    if (!this._resizeObserver && typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(this.container);
    }
    if (!this._intersection && typeof IntersectionObserver === 'function') {
      this._intersection = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        const inView = Boolean(entry?.isIntersecting);
        if (inView === this._inView) return;
        this._inView = inView;
        if (inView) {
          this._lastFrame = 0;
          this._requestRender(true);
        } else {
          this._stopLoop();
        }
      });
      this._intersection.observe(this.container);
    }
  }

  _unobserve() {
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this._intersection?.disconnect();
    this._intersection = null;
  }

  _handleContextLost(e) {
    if (this._disposed) return;
    e?.preventDefault?.();
    this._stopLoop();
    this._teardownScene();
    this._destroyRenderer({ lost: true });
    this._initCanvas2D(this._measure());
    this._computePresets();
    this._lastCallouts = null;
    this._requestRender(true);
  }

  _teardownScene({ deferMaterials = false } = {}) {
    const G = this._gl;
    if (!G) return;
    const res = G.res;
    if (G.scene) {
      G.scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.isLight && obj.shadow?.map) obj.shadow.dispose();
      });
      G.scene.background = null;
      G.scene.environment = null;
    }
    if (res) G.retired.push(...res.materials);
    if (!deferMaterials) this._flushRetired();
    G.scene = null;
    G.res = null;
    G.refs = null;
    G.spray = null;
  }

  /** Disposes materials of a replaced scene (after the replacement has compiled its programs). */
  _flushRetired() {
    const G = this._gl;
    if (!G || !G.retired.length) return;
    for (const m of G.retired) m.dispose();
    G.retired.length = 0;
  }

  _destroyRenderer({ lost }) {
    const G = this._gl;
    if (!G) return;
    this._unbindCanvas(this.canvas);
    this._flushRetired();
    for (const pair of G.texCache.values()) {
      for (const tx of Object.values(pair)) tx.dispose();
    }
    G.texCache.clear();
    try {
      G.env?.dispose();
    } catch {
      // Render target already released with the context.
    }
    try {
      G.renderer.dispose();
      if (!lost) G.renderer.forceContextLoss();
    } catch {
      // A lost context can reject cleanup calls; the canvas is discarded either way.
    }
    this.canvas?.remove();
    this.canvas = null;
    this._gl = null;
    this.mode = 'none';
  }

  _destroyCanvas2D() {
    if (!this._c2d) return;
    this._unbindCanvas(this._c2d.canvas);
    this._c2d.canvas.remove();
    if (this.canvas === this._c2d.canvas) this.canvas = null;
    this._c2d = null;
    if (this.mode === 'canvas2d') this.mode = 'none';
  }

  // ----- render loop ----------------------------------------------------------

  _requestRender(forceCallouts = false) {
    if (forceCallouts) this._forceCallouts = true;
    this._needsRender = true;
    this._ensureLoop();
  }

  _ensureLoop() {
    if (this._rafId || this._paused || this._disposed || !this._inView) return;
    if (this.mode !== 'webgl' && this.mode !== 'canvas2d') return;
    this._rafId = requestAnimationFrame(this._tick);
  }

  _stopLoop() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
    this._rafId = 0;
    this._lastFrame = 0;
  }

  _frame(now) {
    this._rafId = 0;
    if (this._disposed || this._paused) return;
    const dt = this._lastFrame ? clamp((now - this._lastFrame) / 1000, 0, 0.1) : 1 / 60;
    this._lastFrame = now;
    const camMoving = this._stepCamera(now, dt);
    const visChanging = this._stepScenario(dt);
    const live = !this._reduced;
    if (live) {
      this._time += dt;
      this._runnerAngle += dt * this._runnerOmega();
    }
    const interactive = camMoving || visChanging || this._needsRender || this._pointers.size > 0;
    if (interactive || (live && now - this._lastRender >= 1000 / 30)) {
      this._renderNow();
      this._lastRender = now;
      this._needsRender = false;
    }
    if (camMoving || visChanging || live || this._needsRender) this._ensureLoop();
    else this._lastFrame = 0;
  }

  _runnerOmega() {
    const base = { Pelton: 2.4, Turgo: 2.2, Francis: 1.7, Kaplan: 1.3 }[this.site?.turbine] || 1.6;
    return base * this._vis.speed;
  }

  _renderNow() {
    if (this._size.w < 2 || this._size.h < 2) return;
    if (this.mode === 'webgl' && this._gl?.scene) {
      this._renderWebGL();
    } else if (this.mode === 'canvas2d' && this._c2d) {
      this._render2D();
    } else {
      return;
    }
    this._emitCallouts();
  }

  // ----- camera -------------------------------------------------------------------

  _eyeFrom(c) {
    const sp = Math.sin(c.phi);
    return [c.tx + c.radius * sp * Math.sin(c.theta), c.ty + c.radius * Math.cos(c.phi), c.tz + c.radius * sp * Math.cos(c.theta)];
  }

  /** Projects world points with a pinhole model matching the WebGL camera (no THREE needed). */
  _makeProjector(c, w, h) {
    const eye = this._eyeFrom(c);
    const fwd = normalize3([c.tx - eye[0], c.ty - eye[1], c.tz - eye[2]]);
    let right = normalize3([-fwd[2], 0, fwd[0]]);
    if (!Number.isFinite(right[0]) || Math.hypot(right[0], right[2]) < 1e-6) right = [1, 0, 0];
    const up = [
      right[1] * fwd[2] - right[2] * fwd[1],
      right[2] * fwd[0] - right[0] * fwd[2],
      right[0] * fwd[1] - right[1] * fwd[0],
    ];
    const focal = h / 2 / Math.tan((FOV_DEG * Math.PI) / 360);
    return {
      eye,
      fwd,
      focal,
      project: (x, y, z) => {
        const dx = x - eye[0];
        const dy = y - eye[1];
        const dz = z - eye[2];
        const d = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
        if (d < 0.05) return null;
        const px = dx * right[0] + dy * right[1] + dz * right[2];
        const py = dx * up[0] + dy * up[1] + dz * up[2];
        return { x: w / 2 + (px * focal) / d, y: h / 2 - (py * focal) / d, d };
      },
    };
  }

  _fitRadius(target, theta, phi, pts, margin) {
    const w = Math.max(2, this._size.w || 336);
    const h = Math.max(2, this._size.h || 224);
    const fits = (radius) => {
      const proj = this._makeProjector({ theta, phi, radius, tx: target[0], ty: target[1], tz: target[2] }, w, h);
      for (const p of pts) {
        const s = proj.project(p[0], p[1], p[2]);
        if (!s) return false;
        if (Math.abs(s.x - w / 2) > (w / 2) * margin || Math.abs(s.y - h / 2) > (h / 2) * margin) return false;
      }
      return true;
    };
    let lo = 0.6;
    let hi = 90;
    for (let i = 0; i < 26; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    return hi;
  }

  _computePresets() {
    const M = this.model;
    if (!M) return;
    const B = M.bounds;
    const corners = [];
    for (const x of [B.minX, B.maxX]) for (const y of [B.minY, B.maxY]) for (const z of [B.minZ, B.maxZ]) corners.push([x, y, z]);
    const boxPts = (x0, x1, y0, y1, z0, z1) => {
      const out = [];
      for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) out.push([x, y, z]);
      return out;
    };
    const midY = (B.minY + B.maxY) / 2;
    const overviewTarget = [0.15, midY - 0.15, (B.minZ + B.maxZ) / 2 + 0.25];
    const overview = { theta: 0.62, phi: 1.07, target: overviewTarget };
    overview.radius = this._fitRadius(overviewTarget, overview.theta, overview.phi, corners, 0.94);

    const zcW = M.zc(M.xW);
    const intakeTarget = [M.xW - 0.25, M.crestY - 0.05, zcW - M.cw * 0.4];
    const intake = { theta: -0.55, phi: 1.0, target: intakeTarget };
    intake.radius = this._fitRadius(
      intakeTarget,
      intake.theta,
      intake.phi,
      boxPts(M.xW - 1.2, M.xW + 1.1, M.bedI - 0.25, M.crestY + 0.35, zcW - M.f - 0.75, zcW + M.cw + 0.3),
      0.9
    );

    // Horizontal-shaft wheels sit above the floor; vertical units are framed down into the pit.
    const U = M.unitW;
    const vertical = M.layout.axis === 'y';
    const turbineTarget = vertical ? [U.x, U.y + 0.16, M.PH.z + 0.12] : [U.x, M.PH.padY + 0.32, M.PH.z + 0.1];
    const turbine = { theta: 0.2, phi: vertical ? 1.3 : 1.3, target: turbineTarget };
    const yLo = vertical ? U.y - 0.36 : M.PH.padY - 0.2;
    turbine.radius = Math.max(
      1.7,
      this._fitRadius(
        turbineTarget,
        turbine.theta,
        turbine.phi,
        boxPts(M.PH.x - 0.82, M.PH.x + 0.82, yLo, M.PH.padY + 0.86, M.PH.z - 0.5, M.PH.z + 0.6),
        0.95
      )
    );

    const sectionTarget = [0, midY, M.zCut];
    const section = { theta: 0, phi: Math.PI / 2 - 0.035, target: sectionTarget };
    section.radius = this._fitRadius(sectionTarget, section.theta, section.phi, corners, 0.95);

    this._presets = { overview, intake, turbine, section };
    this._radiusLimits = [1.0, overview.radius * 1.9];
  }

  _applyPreset(name, animate) {
    const p = this._presets?.[name];
    if (!p) return;
    const to = { theta: p.theta, phi: p.phi, radius: p.radius, tx: p.target[0], ty: p.target[1], tz: p.target[2] };
    if (animate) {
      const from = { ...this._cam };
      let dTheta = to.theta - from.theta;
      dTheta = ((((dTheta + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
      to.theta = from.theta + dTheta;
      this._tween = { from, to, start: performance.now(), dur: 700 };
      this._goal = { ...to };
    } else {
      this._tween = null;
      this._cam = { ...to };
      this._goal = { ...to };
    }
  }

  _stepCamera(now, dt) {
    if (this._tween) {
      const tw = this._tween;
      const k = clamp((now - tw.start) / tw.dur, 0, 1);
      const e = easeInOutCubic(k);
      for (const key of Object.keys(tw.to)) this._cam[key] = lerp(tw.from[key], tw.to[key], e);
      if (k >= 1) this._tween = null;
      return true;
    }
    const k = this._reduced ? 1 : 1 - Math.exp(-dt * 11);
    let moving = false;
    for (const key of ['theta', 'phi', 'radius', 'tx', 'ty', 'tz']) {
      const d = this._goal[key] - this._cam[key];
      if (Math.abs(d) > 1e-4) {
        this._cam[key] += d * k;
        moving = true;
      } else {
        this._cam[key] = this._goal[key];
      }
    }
    return moving;
  }

  _cancelTween() {
    if (!this._tween) return;
    this._tween = null;
    this._goal = { ...this._cam };
  }

  _zoomBy(factor) {
    const [lo, hi] = this._radiusLimits || [1, 40];
    const before = this._goal.radius;
    this._goal.radius = clamp(this._goal.radius * factor, lo, hi);
    return Math.abs(this._goal.radius - before) > 1e-6;
  }

  _pan(dx, dy) {
    const B = this.model?.bounds;
    if (!B) return;
    const c = this._goal;
    const scale = (c.radius * Math.tan((FOV_DEG * Math.PI) / 360) * 2) / Math.max(1, this._size.h);
    const rx = Math.cos(c.theta);
    const rz = -Math.sin(c.theta);
    c.tx = clamp(c.tx - dx * scale * rx, B.minX, B.maxX);
    c.tz = clamp(c.tz - dx * scale * rz, B.minZ, B.maxZ);
    c.ty = clamp(c.ty + dy * scale * Math.sin(c.phi), B.minY, B.maxY);
  }

  _handlePointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      this.canvas?.setPointerCapture?.(e.pointerId);
    } catch {
      // Capture can fail for synthetic events; dragging still works within the canvas.
    }
    this._dragMode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
    if (this._pointers.size === 2) {
      const [a, b] = [...this._pointers.values()];
      this._pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
    this._cancelTween();
    this._userMoved = true;
  }

  _handlePointerMove(e) {
    const prev = this._pointers.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this._pointers.size >= 2) {
      const [a, b] = [...this._pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this._pinchDist > 0 && d > 0) this._zoomBy(this._pinchDist / d);
      this._pinchDist = d;
    } else if (this._dragMode === 'pan') {
      this._pan(dx, dy);
    } else {
      this._goal.theta -= dx * 0.0065;
      this._goal.phi = clamp(this._goal.phi - dy * 0.0055, PHI_MIN, PHI_MAX);
    }
    this._requestRender();
  }

  _handlePointerUp(e) {
    this._pointers.delete(e.pointerId);
    if (this._pointers.size < 2) this._pinchDist = 0;
    try {
      this.canvas?.releasePointerCapture?.(e.pointerId);
    } catch {
      // Pointer was not captured.
    }
  }

  _handleWheel(e) {
    if (!this.model) return;
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this._cancelTween();
    if (this._zoomBy(Math.exp(delta * 0.0012))) {
      e.preventDefault();
      this._userMoved = true;
      this._requestRender();
    }
  }

  _handleKey(e) {
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft':
        this._goal.theta += 0.12;
        break;
      case 'ArrowRight':
        this._goal.theta -= 0.12;
        break;
      case 'ArrowUp':
        this._goal.phi = clamp(this._goal.phi - 0.08, PHI_MIN, PHI_MAX);
        break;
      case 'ArrowDown':
        this._goal.phi = clamp(this._goal.phi + 0.08, PHI_MIN, PHI_MAX);
        break;
      case '+':
      case '=':
        this._zoomBy(0.88);
        break;
      case '-':
      case '_':
        this._zoomBy(1.14);
        break;
      case 'Home':
      case '0':
        this.setCameraPreset('reset');
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      this._cancelTween();
      this._userMoved = true;
      this._requestRender();
    }
  }

  // ----- scenario animation ---------------------------------------------------------

  _stepScenario(dt) {
    const k = this._reduced ? 1 : 1 - Math.exp(-dt * 4.5);
    let changed = false;
    for (const key of Object.keys(this._visGoal)) {
      const d = this._visGoal[key] - this._vis[key];
      if (Math.abs(d) > 1e-3) {
        this._vis[key] += d * k;
        changed = true;
      } else if (d !== 0) {
        this._vis[key] = this._visGoal[key];
        changed = true;
      }
    }
    if (changed && this.mode === 'webgl') this._applyWaterState();
    return changed;
  }

  // ----- callouts ---------------------------------------------------------------------

  _anchorPoints() {
    const M = this.model;
    if (!M) return null;
    const mid = M.pipeMid;
    return {
      intakeElev: [M.xW, M.crestY + 0.03 + Math.max(0, this._vis.headRise), M.zc(M.xW)],
      netHead: [M.xD, (M.crestY + M.tailY) / 2, M.zD],
      penstockLen: [mid.x, mid.y + M.pipeR + 0.02, mid.z],
      powerhouse: [M.PH.x, M.PH.padY + 0.9, M.PH.z - 0.1],
      ecoFlow: [M.xMid, M.thalweg(M.xMid) + M.ecoDepth, M.zc(M.xMid)],
    };
  }

  _emitCallouts() {
    if (!this._calloutsVisible || !this._onCallouts || this._disposed) return;
    const anchors = this._anchorPoints();
    if (!anchors) return;
    const w = this._size.w;
    const h = this._size.h;
    const proj = this._makeProjector(this._cam, w, h);
    const list = CALLOUT_IDS.map((id) => {
      const p = anchors[id];
      const s = proj.project(p[0], p[1], p[2]);
      if (!s) return { id, x: 0, y: 0, visible: false };
      const visible = s.x >= 0 && s.x <= w && s.y >= 0 && s.y <= h;
      return { id, x: Math.round(s.x * 10) / 10, y: Math.round(s.y * 10) / 10, visible };
    });
    const prev = this._lastCallouts;
    let changed = this._forceCallouts || !prev;
    if (!changed) {
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        const b = prev[i];
        if (a.visible !== b.visible || Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    this._forceCallouts = false;
    this._lastCallouts = list;
    try {
      this._onCallouts(list.map((c) => ({ ...c })));
    } catch (err) {
      console.warn('Cutaway callout handler failed.', err);
    }
  }

  // ----- WebGL scene ----------------------------------------------------------------

  _renderWebGL() {
    const G = this._gl;
    const c = this._cam;
    const eye = this._eyeFrom(c);
    G.camera.position.set(eye[0], eye[1], eye[2]);
    G.camera.lookAt(c.tx, c.ty, c.tz);
    G.uTime.value = this._time;
    const r = G.refs;
    if (r.runner) {
      if (r.runnerAxis === 'z') r.runner.rotation.z = this._runnerAngle;
      else r.runner.rotation.y = this._runnerAngle;
    }
    if (G.spray) G.spray.material.uniforms.uScale.value = this._size.h * G.renderer.getPixelRatio() * 0.5;
    G.renderer.render(G.scene, G.camera);
    if (G.retired.length) this._flushRetired();
  }

  _buildEnvironment() {
    const G = this._gl;
    if (G.env) return G.env;
    const THREE = G.THREE;
    const pmrem = new THREE.PMREMGenerator(G.renderer);
    const envScene = new THREE.Scene();
    const sphere = new THREE.SphereGeometry(20, 32, 16);
    const pos = sphere.getAttribute('position');
    const colors = new Float32Array(pos.count * 3);
    const zen = new THREE.Color(0xc9d8e4).convertSRGBToLinear();
    const hor = new THREE.Color(0xf4f1ea).convertSRGBToLinear();
    const gnd = new THREE.Color(0x8f8676).convertSRGBToLinear();
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 20;
      if (y >= 0) tmp.copy(hor).lerp(zen, Math.pow(y, 0.6));
      else tmp.copy(hor).lerp(gnd, Math.min(1, Math.pow(-y, 0.5) * 1.2));
      colors[i * 3] = tmp.r * 1.1;
      colors[i * 3 + 1] = tmp.g * 1.1;
      colors[i * 3 + 2] = tmp.b * 1.1;
    }
    sphere.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const skyMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
    envScene.add(new THREE.Mesh(sphere, skyMat));
    const boxGeo = new THREE.PlaneGeometry(1, 1);
    const addPanel = (pos3, size, intensity, tint) => {
      const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).convertSRGBToLinear().multiplyScalar(intensity), side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(boxGeo, m);
      mesh.scale.set(size[0], size[1], 1);
      mesh.position.set(pos3[0], pos3[1], pos3[2]);
      mesh.lookAt(0, 0, 0);
      envScene.add(mesh);
      return m;
    };
    const panelMats = [
      addPanel([-7, 11, 8], [9, 5], 3.2, 0xfff3e2),
      addPanel([12, 5, -3], [3, 10], 1.8, 0xe6eef6),
      addPanel([0, 3, 14], [14, 2.5], 1.1, 0xffffff),
    ];
    const rt = pmrem.fromScene(envScene, 0.035);
    pmrem.dispose();
    sphere.dispose();
    boxGeo.dispose();
    skyMat.dispose();
    panelMats.forEach((m) => m.dispose());
    G.env = rt;
    return rt;
  }

  _buildScene() {
    const G = this._gl;
    const THREE = G.THREE;
    const M = this.model;
    const scene = new THREE.Scene();
    G.scene = scene;
    G.res = { materials: [] };
    G.refs = {};
    G.uTime = { value: 0 };
    const env = this._buildEnvironment();
    scene.environment = env.texture;

    const lin = (hex) => new THREE.Color(hex).convertSRGBToLinear();
    const maxAniso = Math.min(4, G.renderer.capabilities.getMaxAnisotropy?.() || 1);
    const tex = (canvas, { srgb = true, repeat = null } = {}) => {
      const slot = srgb ? 'srgb' : 'linear';
      if (!G.texCache.has(canvas)) G.texCache.set(canvas, {});
      const pair = G.texCache.get(canvas);
      if (!pair[slot]) {
        const tx = new THREE.CanvasTexture(canvas);
        tx.wrapS = THREE.RepeatWrapping;
        tx.wrapT = THREE.RepeatWrapping;
        if (srgb) tx.encoding = THREE.sRGBEncoding;
        tx.anisotropy = maxAniso;
        pair[slot] = tx;
      }
      const tx = pair[slot];
      if (repeat) tx.repeat.set(repeat[0], repeat[1]);
      else tx.repeat.set(1, 1);
      return tx;
    };
    const track = (m) => {
      G.res.materials.push(m);
      return m;
    };

    const groundC = cachedCanvas('ground', paintGround);
    const strataC = cachedCanvas('strata', paintStrata);
    const concreteC = cachedCanvas('concrete', paintConcrete);
    const steelC = cachedCanvas('steel', paintSteel);
    const cobbleC = cachedCanvas('cobble', paintCobbles);
    const spriteC = cachedCanvas('sprite', paintSprite);
    const gaugeC = cachedCanvas('gauge', paintGauge);
    const coilC = cachedCanvas('coil', paintCoil);
    const contactC = cachedCanvas('contact', paintContactShadow);

    const stops = VIGNETTE[this.variant].map((hex) => lin(parseInt(hex.slice(1), 16)));
    const bgMat = track(
      new THREE.ShaderMaterial({
        uniforms: {
          uCenter: { value: stops[0] },
          uMid: { value: stops[1] },
          uEdge: { value: stops[2] },
          uAspect: { value: this._size.w / Math.max(1, this._size.h) },
        },
        vertexShader: BG_VERT,
        fragmentShader: BG_FRAG,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      })
    );
    const bgQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat);
    bgQuad.frustumCulled = false;
    bgQuad.renderOrder = -1000;
    scene.add(bgQuad);
    G.bgMat = bgMat;

    const mats = {
      ground: track(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          map: tex(groundC.albedo),
          normalMap: tex(groundC.normal, { srgb: false }),
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughness: 0.95,
          metalness: 0,
          envMapIntensity: 0.45,
        })
      ),
      cobble: track(
        new THREE.MeshStandardMaterial({
          color: lin(PAL.cobble),
          map: tex(cobbleC.albedo, { repeat: [2.6, 2.6] }),
          normalMap: tex(cobbleC.normal, { srgb: false, repeat: [2.6, 2.6] }),
          normalScale: new THREE.Vector2(0.9, 0.9),
          roughness: 0.42,
          metalness: 0,
          envMapIntensity: 0.8,
        })
      ),
      strata: track(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          map: tex(strataC.albedo),
          normalMap: tex(strataC.normal, { srgb: false }),
          normalScale: new THREE.Vector2(0.6, 0.6),
          roughness: 0.9,
          metalness: 0,
          envMapIntensity: 0.4,
        })
      ),
      concrete: track(
        new THREE.MeshStandardMaterial({
          color: lin(PAL.concrete),
          map: tex(concreteC.albedo),
          normalMap: tex(concreteC.normal, { srgb: false }),
          normalScale: new THREE.Vector2(0.45, 0.45),
          roughness: 0.86,
          metalness: 0,
          envMapIntensity: 0.5,
        })
      ),
      steel: track(
        new THREE.MeshStandardMaterial({
          color: lin(PAL.steelDark),
          roughness: 0.42,
          metalness: 0.75,
          envMapIntensity: 1.0,
        })
      ),
      runner: track(
        new THREE.MeshStandardMaterial({
          color: lin(PAL.runner),
          roughness: 0.3,
          metalness: 0.9,
          envMapIntensity: 1.05,
          side: THREE.DoubleSide,
        })
      ),
      casing: track(
        new THREE.MeshStandardMaterial({
          color: lin(PAL.steel),
          roughness: 0.48,
          metalness: 0.7,
          envMapIntensity: 0.9,
          side: THREE.DoubleSide,
        })
      ),
      copper: track(
        new THREE.MeshStandardMaterial({
          color: lin(PAL.copperWire),
          map: tex(coilC, { repeat: [10, 1] }),
          roughness: 0.34,
          metalness: 0.85,
          envMapIntensity: 1.1,
        })
      ),
      gravel: track(
        new THREE.MeshStandardMaterial({
          color: lin(PAL.gravelBar),
          map: tex(cobbleC.albedo, { repeat: [2.6, 2.6] }),
          normalMap: tex(cobbleC.normal, { srgb: false, repeat: [2.6, 2.6] }),
          normalScale: new THREE.Vector2(0.7, 0.7),
          roughness: 0.88,
          metalness: 0,
          envMapIntensity: 0.6,
        })
      ),
      crane: track(new THREE.MeshStandardMaterial({ color: lin(PAL.crane), roughness: 0.58, metalness: 0.25 })),
      plinth: track(new THREE.MeshStandardMaterial({ color: lin(PAL.plinth), roughness: 0.62, metalness: 0.05, envMapIntensity: 0.6 })),
      glass: track(
        new THREE.MeshPhysicalMaterial({
          color: lin(PAL.glass),
          roughness: 0.06,
          metalness: 0,
          transparent: true,
          opacity: 0.2,
          envMapIntensity: 1.4,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      ),
      gauge: track(new THREE.MeshStandardMaterial({ map: tex(gaugeC), roughness: 0.5, metalness: 0 })),
      datum: track(new THREE.MeshBasicMaterial({ color: lin(PAL.copper), toneMapped: false })),
      waterSection: track(
        new THREE.MeshStandardMaterial({
          color: lin(PAL.waterSection),
          roughness: 0.15,
          metalness: 0,
          transparent: true,
          opacity: 0.86,
          envMapIntensity: 0.6,
          side: THREE.DoubleSide,
        })
      ),
    };
    const penstockAlbedo = tex(steelC.albedo);
    const penstockRough = tex(steelC.rough, { srgb: false });
    mats.penstock = track(
      new THREE.MeshStandardMaterial({
        color: lin(PAL.steel),
        map: penstockAlbedo,
        roughnessMap: penstockRough,
        roughness: 1,
        metalness: 0.82,
        envMapIntensity: 1.1,
      })
    );
    G.mats = mats;

    // Remove the terrain skin inside the powerhouse footprint so the runner pit stays open.
    // With clipIntersection only fragments inside all five half-spaces (a box) are discarded.
    const PHc = M.PH;
    mats.ground.clippingPlanes = [
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), PHc.x - (PHc.bhx - 0.015)),
      new THREE.Plane(new THREE.Vector3(1, 0, 0), -(PHc.x + (PHc.bhx - 0.015))),
      new THREE.Plane(new THREE.Vector3(0, 0, -1), PHc.z - (PHc.bhz - 0.015)),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), -(PHc.z + PHc.bhz - 0.005)),
      new THREE.Plane(new THREE.Vector3(0, 1, 0), -(PHc.padY + 0.05)),
    ];
    mats.ground.clipIntersection = true;
    mats.ground.clipShadows = true;
    G.renderer.localClippingEnabled = true;

    const waterMat = (opts = {}) => {
      const m = new THREE.ShaderMaterial({
        uniforms: {
          uTime: G.uTime,
          uSpeed: { value: opts.speed ?? 0.4 },
          uOpacity: { value: opts.opacity ?? 1 },
          uFoamBoost: { value: opts.foam ?? 0 },
          uRipple: { value: opts.ripple ?? 0.9 },
          uStreak: { value: new THREE.Vector2(opts.streak?.[0] ?? 1, opts.streak?.[1] ?? 1) },
          uShallow: { value: lin(PAL.waterShallow) },
          uDeep: { value: lin(PAL.waterDeep) },
          uZenith: { value: lin(PAL.skyZenith) },
          uHorizon: { value: lin(PAL.skyHorizon) },
          uSunDir: { value: new THREE.Vector3(...SUN_DIR) },
          uSunColor: { value: lin(PAL.sun) },
          uFoamColor: { value: lin(PAL.foam) },
        },
        vertexShader: WATER_VERT,
        fragmentShader: WATER_FRAG,
        defines: opts.shore ? { SHORE: '' } : {},
        transparent: true,
        depthWrite: true,
        side: THREE.DoubleSide,
      });
      return track(m);
    };
    G.waterMat = waterMat;

    const root = new THREE.Group();
    scene.add(root);
    const bins = new PartBin(THREE);

    this._buildTerrain(root, M, mats);
    this._buildCivilWorks(root, bins, M, mats);
    this._buildPowerhouse(root, bins, M, mats);
    this._buildOverlays(root, bins, M, mats);
    const binned = bins.build(root, mats, { noShadow: ['glass', 'datum', 'gauge'] });
    if (binned.glass) binned.glass.renderOrder = 5;
    this._buildWater(root, M, mats, tex(spriteC), tex(cachedCanvas('hatch', paintHatch), { srgb: false }));
    this._buildStage(root, M, mats, tex(contactC));
    this._buildLights(scene, M);

    G.renderer.shadowMap.needsUpdate = true;
    this._applyWaterState();
  }

  _buildLights(scene, M) {
    const THREE = this._gl.THREE;
    const B = M.bounds;
    const center = new THREE.Vector3(0, (B.minY + B.maxY) / 2, (B.minZ + B.maxZ) / 2);
    const hemi = new THREE.HemisphereLight(0xdde7ef, 0x9a8f7e, 1.15);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff0dc, 3.1);
    sun.position.set(center.x + SUN_DIR[0] * 24, center.y + SUN_DIR[1] * 24, center.z + SUN_DIR[2] * 24);
    sun.target.position.copy(center);
    sun.castShadow = true;
    const ms = this.variant === 'theater' ? 2048 : 1024;
    sun.shadow.mapSize.set(ms, ms);
    const ext = 9.5;
    Object.assign(sun.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext, near: 4, far: 50 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.035;
    scene.add(sun);
    scene.add(sun.target);
    const rim = new THREE.DirectionalLight(0xe2ebf5, 1.1);
    rim.position.set(center.x + 9, center.y + 7, center.z - 13);
    rim.target.position.copy(center);
    scene.add(rim);
    scene.add(rim.target);
  }

  _buildStage(root, M, mats, contactTex) {
    const THREE = this._gl.THREE;
    const D = M.zCut - M.zFar;
    const cz = (M.zCut + M.zFar) / 2;
    const plinthH = 0.2;
    const plinth = new THREE.Mesh(boxGeo(THREE, M.W + 0.24, plinthH, D + 0.24, 1), mats.plinth);
    plinth.position.set(0, M.baseY - plinthH / 2, cz);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    root.add(plinth);
    const floorY = M.baseY - plinthH - 0.002;
    const contactMat = new THREE.MeshBasicMaterial({ map: contactTex, transparent: true, opacity: 0.42, depthWrite: false, toneMapped: false });
    this._gl.res.materials.push(contactMat);
    const contact = new THREE.Mesh(new THREE.PlaneGeometry(M.W + 2.6, D + 2.6), contactMat);
    contact.rotation.x = -Math.PI / 2;
    contact.position.set(0.15, floorY, cz + 0.1);
    contact.renderOrder = -1;
    root.add(contact);
    const shadowMat = new THREE.ShadowMaterial({ color: 0x2a241d, opacity: 0.16, depthWrite: false });
    this._gl.res.materials.push(shadowMat);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), shadowMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, floorY + 0.001, cz);
    ground.receiveShadow = true;
    root.add(ground);
  }

  _buildTerrain(root, M, mats) {
    const THREE = this._gl.THREE;
    const NX = 64;
    const NZ = M.rows.length - 1;
    const cols = NX + 1;
    const rowsN = NZ + 1;
    const count = cols * rowsN;
    const pos = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const col = new Float32Array(count * 3);
    const at = (i, k) => i * rowsN + k;
    for (let i = 0; i <= NX; i++) {
      const x = M.xMin + (M.W * i) / NX;
      let arc = 0;
      let pz = 0;
      let py = 0;
      for (let k = 0; k <= NZ; k++) {
        const z = M.rowZ(x, k);
        const y = M.height(x, z);
        if (k > 0) arc += Math.hypot(z - pz, y - py);
        pz = z;
        py = y;
        const o = at(i, k);
        pos[o * 3] = x;
        pos[o * 3 + 1] = y;
        pos[o * 3 + 2] = z;
        uv[o * 2] = x * 0.42;
        uv[o * 2 + 1] = arc * 0.42;
      }
    }
    const ground = [];
    const channel = [];
    for (let i = 0; i < NX; i++) {
      for (let k = 0; k < NZ; k++) {
        const a = at(i, k);
        const b = at(i + 1, k);
        const c = at(i, k + 1);
        const d = at(i + 1, k + 1);
        const target = M.rowChannel[k] && M.rowChannel[k + 1] ? channel : ground;
        target.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex([...ground, ...channel]);
    geo.addGroup(0, ground.length, 0);
    geo.addGroup(ground.length, channel.length, 1);
    geo.computeVertexNormals();
    const nrm = geo.getAttribute('normal');
    const tmp = new THREE.Color();
    for (let o = 0; o < count; o++) {
      const rgb = groundColor(M, pos[o * 3], pos[o * 3 + 1], pos[o * 3 + 2], nrm.getY(o));
      tmp.setRGB((rgb[0] / 255) * 1.18, (rgb[1] / 255) * 1.18, (rgb[2] / 255) * 1.18).convertSRGBToLinear();
      col[o * 3] = tmp.r;
      col[o * 3 + 1] = tmp.g;
      col[o * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeBoundingSphere();
    const terrain = new THREE.Mesh(geo, [mats.ground, mats.cobble]);
    terrain.castShadow = true;
    terrain.receiveShadow = true;
    root.add(terrain);

    // Section walls around the block (near cut face, ends, back) with a soil horizon.
    const wpos = [];
    const wnor = [];
    const wuv = [];
    const wcol = [];
    const widx = [];
    const soil = new THREE.Color(GROUND.soil[0] / 255, GROUND.soil[1] / 255, GROUND.soil[2] / 255).convertSRGBToLinear();
    const ku = 0.16;
    const kv = 1 / 7.2;
    let perim = 0;
    const addFace = (pts, normal) => {
      const base = wpos.length / 3;
      for (let j = 0; j < pts.length; j++) {
        const p = pts[j];
        if (j > 0) perim += Math.hypot(p[0] - pts[j - 1][0], p[2] - pts[j - 1][2]);
        const rowsY = [p[1], p[1] - 0.12, M.baseY];
        rowsY.forEach((y, r) => {
          wpos.push(p[0], y, p[2]);
          wnor.push(normal[0], normal[1], normal[2]);
          wuv.push(perim * ku, (y - M.baseY) * kv);
          if (r === 0) wcol.push(soil.r * 1.6, soil.g * 1.6, soil.b * 1.6);
          else wcol.push(1, 1, 1);
        });
      }
      for (let j = 0; j < pts.length - 1; j++) {
        for (let r = 0; r < 2; r++) {
          const a = base + j * 3 + r;
          const b = base + (j + 1) * 3 + r;
          const pa = [wpos[a * 3], wpos[a * 3 + 1], wpos[a * 3 + 2]];
          const pb = [wpos[b * 3], wpos[b * 3 + 1], wpos[b * 3 + 2]];
          const pc = [wpos[(a + 1) * 3], wpos[(a + 1) * 3 + 1], wpos[(a + 1) * 3 + 2]];
          const e1 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
          const e2 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
          const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          const dot = cr[0] * normal[0] + cr[1] * normal[1] + cr[2] * normal[2];
          if (dot >= 0) widx.push(a, b, a + 1, b, b + 1, a + 1);
          else widx.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
    };
    const near = [];
    const far = [];
    const right = [];
    const left = [];
    for (let i = 0; i <= NX; i++) {
      const o1 = at(i, NZ);
      near.push([pos[o1 * 3], pos[o1 * 3 + 1], pos[o1 * 3 + 2]]);
      const o0 = at(NX - i, 0);
      far.push([pos[o0 * 3], pos[o0 * 3 + 1], pos[o0 * 3 + 2]]);
    }
    for (let k = 0; k <= NZ; k++) {
      const oR = at(NX, NZ - k);
      right.push([pos[oR * 3], pos[oR * 3 + 1], pos[oR * 3 + 2]]);
      const oL = at(0, k);
      left.push([pos[oL * 3], pos[oL * 3 + 1], pos[oL * 3 + 2]]);
    }
    addFace(near, [0, 0, 1]);
    addFace(right, [1, 0, 0]);
    addFace(far, [0, 0, -1]);
    addFace(left, [-1, 0, 0]);
    const wgeo = new THREE.BufferGeometry();
    wgeo.setAttribute('position', new THREE.Float32BufferAttribute(wpos, 3));
    wgeo.setAttribute('normal', new THREE.Float32BufferAttribute(wnor, 3));
    wgeo.setAttribute('uv', new THREE.Float32BufferAttribute(wuv, 2));
    wgeo.setAttribute('color', new THREE.Float32BufferAttribute(wcol, 3));
    wgeo.setIndex(widx);
    wgeo.computeBoundingSphere();
    const walls = new THREE.Mesh(wgeo, mats.strata);
    walls.receiveShadow = true;
    walls.castShadow = true;
    root.add(walls);
  }

  _buildCivilWorks(root, bins, M, mats) {
    const THREE = this._gl.THREE;
    const xW = M.xW;
    const zcW = M.zc(xW);

    // Diversion weir: vertical upstream face, ogee crest and downstream apron.
    const yF = M.bedI - 0.18;
    const shape = new THREE.Shape();
    const xu = -0.09;
    const { xc, xo, xa } = M.weir;
    shape.moveTo(xu, yF);
    shape.lineTo(xu, M.crestY - 0.025);
    shape.quadraticCurveTo(xu, M.crestY, xu + 0.04, M.crestY);
    shape.lineTo(xc, M.crestY);
    for (let i = 1; i <= 12; i++) {
      const s = i / 12;
      shape.lineTo(xc + (xo - xc) * s, M.crestY - (M.crestY - M.bedI) * Math.pow(s, 1.7));
    }
    shape.lineTo(xa, M.bedI + 0.012);
    shape.lineTo(xa + 0.03, yF);
    shape.closePath();
    const weirGeo = new THREE.ExtrudeGeometry(shape, { depth: M.zB - M.zA, bevelEnabled: false, curveSegments: 6 });
    const uvA = weirGeo.getAttribute('uv');
    for (let i = 0; i < uvA.count; i++) uvA.setXY(i, uvA.getX(i) * 2, uvA.getY(i) * 2);
    bins.add('concrete', weirGeo, composeMatrix(THREE, [xW, 0, M.zA]));

    // Side intake with trash rack and gate hoist on the far bank, just upstream of the weir.
    const ix0 = xW - 0.72;
    const ix1 = xW - 0.1;
    const izFace = zcW - (M.cw + 0.02);
    const izBack = zcW - (M.cw + 0.62);
    const iy0 = M.bedI - 0.12;
    const iy1 = M.crestY + 0.14;
    const ih = iy1 - iy0;
    const iw = ix1 - ix0;
    const idp = izFace - izBack;
    bins.add('concrete', boxGeo(THREE, iw, 0.08, idp, 2), composeMatrix(THREE, [(ix0 + ix1) / 2, iy1 - 0.04, (izFace + izBack) / 2]));
    bins.add('concrete', boxGeo(THREE, 0.08, ih, idp, 2), composeMatrix(THREE, [ix0 + 0.04, (iy0 + iy1) / 2, (izFace + izBack) / 2]));
    bins.add('concrete', boxGeo(THREE, 0.08, ih, idp, 2), composeMatrix(THREE, [ix1 - 0.04, (iy0 + iy1) / 2, (izFace + izBack) / 2]));
    bins.add('concrete', boxGeo(THREE, iw, ih, 0.08, 2), composeMatrix(THREE, [(ix0 + ix1) / 2, (iy0 + iy1) / 2, izBack + 0.04]));
    const bars = Math.round((iw - 0.16) / 0.034);
    for (let b = 0; b <= bars; b++) {
      const bx = ix0 + 0.08 + ((iw - 0.16) * b) / Math.max(1, bars);
      bins.add('steel', new THREE.BoxGeometry(0.011, ih - 0.1, 0.018), composeMatrix(THREE, [bx, (iy0 + iy1) / 2 - 0.04, izFace + 0.012], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.12)));
    }
    bins.add('steel', new THREE.BoxGeometry(iw - 0.1, 0.03, 0.03), composeMatrix(THREE, [(ix0 + ix1) / 2, iy1 - 0.1, izFace + 0.02]));
    for (const px of [ix0 + 0.12, ix1 - 0.12]) {
      bins.add('steel', new THREE.BoxGeometry(0.03, 0.34, 0.03), composeMatrix(THREE, [px, iy1 + 0.17, izFace - 0.12]));
    }
    bins.add('steel', new THREE.BoxGeometry(iw - 0.18, 0.04, 0.05), composeMatrix(THREE, [(ix0 + ix1) / 2, iy1 + 0.35, izFace - 0.12]));
    bins.add('crane', new THREE.BoxGeometry(0.12, 0.07, 0.08), composeMatrix(THREE, [(ix0 + ix1) / 2, iy1 + 0.3, izFace - 0.12]));

    // Penstock pipe, expansion flanges, saddle piers and anchor blocks.
    const pts = M.pipePts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    const length = curve.getLength();
    const tube = new THREE.TubeGeometry(curve, 200, M.pipeR, 16, false);
    const pen = new THREE.Mesh(tube, mats.penstock);
    mats.penstock.map.repeat.set(Math.max(1, Math.round(length / 0.55)), 1);
    mats.penstock.roughnessMap.repeat.set(Math.max(1, Math.round(length / 0.55)), 1);
    pen.castShadow = true;
    pen.receiveShadow = true;
    root.add(pen);

    const yAxis = new THREE.Vector3(0, 1, 0);
    const flangeGeo = new THREE.CylinderGeometry(M.pipeR * 1.24, M.pipeR * 1.24, 0.035, 20);
    const steps = Math.max(6, Math.floor(length / 0.42));
    const kneeT = clamp(this._closestCurveT(curve, M.kneeX), 0.05, 0.95);
    for (let s = 1; s < steps; s++) {
      const u = s / steps;
      const p = curve.getPointAt(u);
      const tng = curve.getTangentAt(u);
      if (p.x > M.inletW.x - 0.35) continue;
      const q = quatFromTo(THREE, yAxis, tng);
      if (s % 2 === 0) {
        const off = tng.clone().multiplyScalar(0.03);
        bins.add('steel', flangeGeo.clone(), composeMatrix(THREE, [p.x + off.x, p.y + off.y, p.z + off.z], q));
        bins.add('steel', flangeGeo.clone(), composeMatrix(THREE, [p.x - off.x, p.y - off.y, p.z - off.z], q));
      }
      const groundY = M.height(p.x, p.z);
      const bottom = p.y - M.pipeR * 0.7;
      if (Math.abs(u - kneeT) < 0.03) continue;
      if (bottom - groundY > 0.015) {
        const h = bottom - groundY + 0.06;
        const yaw = Math.atan2(tng.x, tng.z);
        bins.add(
          'concrete',
          boxGeo(THREE, M.pipeR * 2.4, h, 0.12, 2),
          composeMatrix(THREE, [p.x, groundY - 0.03 + h / 2, p.z], new THREE.Quaternion().setFromAxisAngle(yAxis, yaw))
        );
      }
    }
    flangeGeo.dispose();
    const anchorAt = (u, size) => {
      const p = curve.getPointAt(u);
      const tng = curve.getTangentAt(u);
      const yaw = Math.atan2(tng.x, tng.z);
      const groundY = M.height(p.x, p.z);
      const top = p.y + M.pipeR + 0.06;
      const h = top - groundY + 0.08;
      bins.add(
        'concrete',
        boxGeo(THREE, size, h, size * 1.15, 2),
        composeMatrix(THREE, [p.x, groundY - 0.08 + h / 2, p.z], new THREE.Quaternion().setFromAxisAngle(yAxis, yaw))
      );
    };
    anchorAt(kneeT, M.pipeR * 3.4 + 0.08);
    anchorAt(clamp(this._closestCurveT(curve, M.inletW.x - 0.62), 0.1, 0.99), M.pipeR * 3.2 + 0.08);
    anchorAt(0.03, M.pipeR * 3 + 0.06);

    // Surge chamber at the head of the steep drop on high-head schemes.
    if (M.site.net > 120) {
      const p = curve.getPointAt(kneeT);
      const r = M.pipeR * 2.3;
      const hgt = 0.55 + 0.08 * M.dropH;
      bins.add('casing', new THREE.CylinderGeometry(r, r, hgt, 28, 1, false), composeMatrix(THREE, [p.x, p.y + hgt / 2, p.z]));
      bins.add('steel', new THREE.ConeGeometry(r * 1.05, 0.12, 28), composeMatrix(THREE, [p.x, p.y + hgt + 0.06, p.z]));
      bins.add('steel', new THREE.TorusGeometry(r * 1.02, 0.012, 6, 28), composeMatrix(THREE, [p.x, p.y + hgt * 0.55, p.z], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)));
    }
    this._gl.refs.curve = curve;
  }

  _closestCurveT(curve, x) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i <= 100; i++) {
      const u = i / 100;
      const d = Math.abs(curve.getPointAt(u).x - x);
      if (d < bestD) {
        bestD = d;
        best = u;
      }
    }
    return best;
  }

  _buildPowerhouse(root, bins, M, mats) {
    const THREE = this._gl.THREE;
    const L = M.layout;
    const PH = M.PH;
    const ox = PH.x;
    const oy = PH.padY;
    const oz = PH.z;
    const P = (x, y, z) => [ox + x, oy + y, oz + z];
    const addBox = (key, x0, x1, y0, y1, z0, z1) => {
      bins.add(key, boxGeo(THREE, x1 - x0, y1 - y0, z1 - z0, 2), composeMatrix(THREE, P((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)));
    };
    const hx = PH.bhx;
    const hz = PH.bhz;
    const floorD = -L.pitD - 0.06;
    // Substructure around the open-fronted turbine pit.
    addBox('concrete', -hx, hx, floorD, 0, -hz, L.pitZ0);
    addBox('concrete', -hx, -L.pitHX, floorD, 0, L.pitZ0, hz);
    addBox('concrete', L.pitHX, hx, floorD, 0, L.pitZ0, hz);
    addBox('concrete', -L.pitHX, L.pitHX, floorD, -L.pitD, L.pitZ0, hz);
    // Tailrace wing walls down to the bay floor.
    const bayLen = Math.max(0.1, M.BAY.zMid + M.BAY.hz - (oz + hz));
    for (const sx of [-1, 1]) {
      addBox('concrete', sx * (L.pitHX + 0.02) - 0.03, sx * (L.pitHX + 0.02) + 0.03, M.BAY.floor - oy - 0.05, 0.05, hz, hz + bayLen);
    }
    // Superstructure: back and side walls, glass front, partial roof with exposed beams.
    const wallH = 0.82;
    addBox('concrete', -hx, hx, 0, wallH, -hz, -hz + 0.06);
    addBox('concrete', -hx, -hx + 0.06, 0, wallH, -hz, hz);
    addBox('concrete', hx - 0.06, hx, 0, wallH, -hz, hz);
    addBox('concrete', -hx - 0.02, hx + 0.02, wallH, wallH + 0.06, -hz - 0.02, 0.0);
    for (const bx of [-0.58, -0.2, 0.2, 0.58]) addBox('casing', bx - 0.014, bx + 0.014, wallH, wallH + 0.045, 0.0, hz);
    addBox('casing', -hx, hx, wallH, wallH + 0.045, hz - 0.035, hz);
    // Inspection glazing: slender brushed mullions, sill and head rails.
    bins.add('glass', new THREE.PlaneGeometry(2 * hx - 0.12, wallH - 0.04), composeMatrix(THREE, P(0, wallH / 2 + 0.01, hz - 0.02)));
    for (let m = 0; m <= 4; m++) {
      const mx = -hx + 0.06 + ((2 * hx - 0.12) * m) / 4;
      addBox('casing', mx - 0.007, mx + 0.007, 0.03, wallH, hz - 0.03, hz - 0.01);
    }
    addBox('casing', -hx + 0.06, hx - 0.06, 0, 0.03, hz - 0.035, hz - 0.005);
    // Crane rails on corbels and a bridge crane.
    for (const rz of [-hz + 0.14, hz - 0.14]) {
      addBox('casing', -hx + 0.06, hx - 0.06, 0.645, 0.675, rz - 0.015, rz + 0.015);
      for (const cx of [-0.6, 0, 0.6]) addBox('concrete', cx - 0.03, cx + 0.03, 0.6, 0.64, rz - (rz < 0 ? 0.08 : -0.08) - 0.03, rz + 0.03);
    }
    addBox('crane', 0.32, 0.4, 0.68, 0.74, -hz + 0.12, hz - 0.12);
    addBox('crane', 0.48, 0.56, 0.68, 0.74, -hz + 0.12, hz - 0.12);
    addBox('steel', 0.36, 0.52, 0.6, 0.68, -0.08, 0.06);
    bins.add('steel', new THREE.CylinderGeometry(0.006, 0.006, 0.22, 6), composeMatrix(THREE, P(0.44, 0.49, -0.01)));

    this._buildUnit(root, bins, M, mats);
  }

  _buildUnit(root, bins, M, mats) {
    const THREE = this._gl.THREE;
    const L = M.layout;
    const U = M.unitW;
    const turbine = M.site.turbine;
    const unit = new THREE.Group();
    unit.position.set(U.x, U.y, U.z);
    root.add(unit);
    const runner = new THREE.Group();
    unit.add(runner);
    const add = (parent, geo, mat, cast = false) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    const runnerItems = [];
    const pushRunner = (geo, matrix = null) => runnerItems.push({ geo, matrix });
    const casingItems = [];
    const pushCasing = (geo, matrix = null) => casingItems.push({ geo, matrix });
    const steelItems = [];
    const pushSteel = (geo, matrix = null) => steelItems.push({ geo, matrix });
    const rotX = (a) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), a);
    const rotY = (a) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
    const basis = (xa, ya, za, p) => new THREE.Matrix4().makeBasis(xa, ya, za).setPosition(p);
    const inletLocal = new THREE.Vector3(L.inlet[0], L.inlet[1] - L.axisY, L.inlet[2] - L.uz);
    let jet = null;

    if (turbine === 'Pelton' || turbine === 'Turgo') {
      const R = 0.24;
      pushRunner(new THREE.CylinderGeometry(R * 0.72, R * 0.72, 0.045, 40), composeMatrix(THREE, [0, 0, 0], rotX(Math.PI / 2)));
      pushRunner(new THREE.CylinderGeometry(0.06, 0.06, 0.14, 24), composeMatrix(THREE, [0, 0, 0], rotX(Math.PI / 2)));
      const nB = turbine === 'Pelton' ? 20 : 18;
      const cup = new THREE.SphereGeometry(0.05, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2);
      for (let b = 0; b < nB; b++) {
        const a = (b / nB) * Math.PI * 2;
        const radial = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
        const tangent = new THREE.Vector3(-Math.sin(a), Math.cos(a), 0);
        const axial = new THREE.Vector3(0, 0, 1);
        if (turbine === 'Pelton') {
          const m = basis(radial, tangent, axial, radial.clone().multiplyScalar(R + 0.02));
          for (const side of [-1, 1]) {
            const local = composeMatrix(THREE, [0, 0, side * 0.037], null, [1.15, 0.75, 0.78]);
            pushRunner(cup.clone(), m.clone().multiply(local));
          }
          pushRunner(new THREE.BoxGeometry(0.1, 0.034, 0.007), m.clone().multiply(composeMatrix(THREE, [0, 0.017, 0])));
          pushRunner(new THREE.BoxGeometry(0.06, 0.04, 0.05), m.clone().multiply(composeMatrix(THREE, [-0.07, 0.01, 0])));
        } else {
          const tilt = 0.5;
          const ya = tangent.clone().multiplyScalar(Math.cos(tilt)).add(axial.clone().multiplyScalar(-Math.sin(tilt)));
          const za = new THREE.Vector3().crossVectors(radial, ya).normalize();
          const m = basis(radial, ya, za, radial.clone().multiplyScalar(R + 0.005).add(new THREE.Vector3(0, 0, 0.03)));
          pushRunner(cup.clone(), m.clone().multiply(composeMatrix(THREE, [0, 0, 0], null, [1.2, 0.7, 0.95])));
          pushRunner(new THREE.BoxGeometry(0.05, 0.03, 0.04), m.clone().multiply(composeMatrix(THREE, [-0.06, 0.0, -0.01])));
        }
      }
      cup.dispose();
      if (turbine === 'Turgo') {
        // Turgo wheels carry an outer shroud ring on the discharge side that ties the cup tips.
        pushRunner(new THREE.TorusGeometry(R + 0.05, 0.013, 8, 56), composeMatrix(THREE, [0, 0, 0.068]));
        pushRunner(new THREE.TorusGeometry(R * 0.74, 0.01, 8, 48), composeMatrix(THREE, [0, 0, 0.012]));
      }
      // Shaft to the generator behind the wheel, bearing pedestal and casing hood.
      pushSteel(new THREE.CylinderGeometry(0.03, 0.03, 0.42, 16), composeMatrix(THREE, [0, 0, -0.2], rotX(Math.PI / 2)));
      pushCasing(
        new THREE.CylinderGeometry(R + 0.1, R + 0.1, 0.22, 36, 1, true, Math.PI / 2, Math.PI),
        composeMatrix(THREE, [0, 0, -0.02], rotX(Math.PI / 2))
      );
      pushCasing(new THREE.RingGeometry(R * 0.25, R + 0.1, 36, 1, 0, Math.PI), composeMatrix(THREE, [0, 0, -0.13]));
      pushSteel(new THREE.BoxGeometry(0.12, L.axisY + 0.02, 0.1), composeMatrix(THREE, [0, -(L.axisY + 0.02) / 2, -0.18]));
      // Nozzle with spear valve fed by the penstock inlet; the jet is a separate animated water mesh.
      let jetStart;
      let jetDir;
      if (turbine === 'Pelton') {
        jetDir = new THREE.Vector3(1, 0, 0);
        jetStart = new THREE.Vector3(-0.3, -R, 0);
      } else {
        jetDir = new THREE.Vector3(1, 0.0, -0.42).normalize();
        jetStart = new THREE.Vector3(-0.02, -R * 0.8, 0.03).sub(jetDir.clone().multiplyScalar(0.3));
      }
      const xAxis = new THREE.Vector3(0, 1, 0);
      const qn = quatFromTo(THREE, xAxis, jetDir);
      const nozzleBody = jetStart.clone().sub(jetDir.clone().multiplyScalar(0.09));
      pushCasing(new THREE.CylinderGeometry(0.03, 0.05, 0.16, 20), composeMatrix(THREE, nozzleBody.toArray(), qn));
      pushSteel(new THREE.ConeGeometry(0.018, 0.05, 14), composeMatrix(THREE, jetStart.clone().add(jetDir.clone().multiplyScalar(0.005)).toArray(), qn));
      const feedStart = nozzleBody.clone().sub(jetDir.clone().multiplyScalar(0.08));
      const feed = new THREE.CatmullRomCurve3([
        inletLocal.clone(),
        new THREE.Vector3(lerp(inletLocal.x, feedStart.x, 0.5), inletLocal.y, lerp(inletLocal.z, feedStart.z, 0.6)),
        feedStart.clone().sub(jetDir.clone().multiplyScalar(0.06)),
        feedStart,
      ]);
      pushCasing(new THREE.TubeGeometry(feed, 24, Math.min(0.05, M.pipeR * 0.75), 12, false));
      const valveP = feed.getPointAt(0.25);
      pushSteel(new THREE.CylinderGeometry(0.075, 0.075, 0.06, 20), composeMatrix(THREE, valveP.toArray(), quatFromTo(THREE, xAxis, feed.getTangentAt(0.25))));
      jet = { start: jetStart, dir: jetDir, len: turbine === 'Pelton' ? 0.29 : 0.31 };
      // Horizontal generator behind the wheel.
      const gen = this._buildGenerator(mats);
      gen.position.set(0, 0, -0.36);
      gen.quaternion.copy(rotX(-Math.PI / 2));
      unit.add(gen);
      runner.userData.axis = 'z';
    } else {
      const isKaplan = turbine === 'Kaplan';
      // Wicket gates (guide vanes) between stay rings.
      const gr = isKaplan ? 0.27 : 0.235;
      const gy = isKaplan ? 0.13 : 0.0;
      for (let v = 0; v < 16; v++) {
        const a = (v / 16) * Math.PI * 2;
        const m = composeMatrix(THREE, [Math.cos(a) * gr, gy, Math.sin(a) * gr], rotY(-a + 0.55));
        pushCasing(new THREE.BoxGeometry(0.008, 0.075, 0.06), m);
      }
      pushCasing(new THREE.RingGeometry(gr - 0.05, gr + 0.06, 40), composeMatrix(THREE, [0, gy - 0.04, 0], rotX(-Math.PI / 2)));
      pushCasing(new THREE.RingGeometry(gr - 0.05, gr + 0.06, 40, 1, 0, Math.PI), composeMatrix(THREE, [0, gy + 0.04, 0], rotX(-Math.PI / 2)));
      if (!isKaplan) {
        // Francis runner: hub crown (kept small so the blades read from above), band and
        // curved mixed-flow blades.
        const crown = new THREE.LatheGeometry(
          [new THREE.Vector2(0.001, 0.075), new THREE.Vector2(0.05, 0.072), new THREE.Vector2(0.095, 0.052), new THREE.Vector2(0.115, 0.03)],
          40
        );
        pushRunner(crown);
        const band = new THREE.LatheGeometry(
          [new THREE.Vector2(0.19, -0.01), new THREE.Vector2(0.175, -0.05), new THREE.Vector2(0.14, -0.085), new THREE.Vector2(0.125, -0.095)],
          40
        );
        pushRunner(band);
        for (let b = 0; b < 13; b++) {
          const th0 = (b / 13) * Math.PI * 2;
          pushRunner(
            surfaceGeo(THREE, 8, 4, (a, bb, out) => {
              const r = lerp(0.185, lerp(0.09, 0.13, bb), a);
              const y = lerp(lerp(0.03, -0.012, bb), lerp(0.01, -0.09, bb), a);
              const th = th0 + a * 0.85 + bb * 0.15 * a;
              out.set(Math.cos(th) * r, y, Math.sin(th) * r);
            })
          );
        }
        // Spiral casing, cut open along its upper half so the runner shows.
        const span = Math.PI * 1.8;
        const th0 = -Math.PI / 2;
        pushCasing(
          sweptTubeGeo(
            THREE,
            56,
            14,
            (s, out) => {
              const th = th0 + s * span;
              const rc = 0.36 - 0.1 * s;
              out.set(rc * Math.cos(th), 0, rc * Math.sin(th));
            },
            (s) => 0.12 * (1 - 0.62 * s),
            Math.PI,
            Math.PI
          )
        );
        const inletEnd = new THREE.Vector3(0, 0, -0.36);
        const feed = new THREE.CatmullRomCurve3([inletLocal.clone(), new THREE.Vector3(lerp(inletLocal.x, 0, 0.5), 0, -0.36), inletEnd]);
        pushCasing(new THREE.TubeGeometry(feed, 16, Math.min(0.12, M.pipeR * 1.05), 16, false));
        // Draft tube cone, rear half shown.
        pushCasing(new THREE.CylinderGeometry(0.125, 0.18, 0.34, 32, 1, true, Math.PI / 2, Math.PI), composeMatrix(THREE, [0, -0.27, 0]));
      } else {
        // Kaplan: conical hub with pitched axial blades in a cut-open discharge ring.
        pushRunner(new THREE.CylinderGeometry(0.066, 0.076, 0.1, 28), composeMatrix(THREE, [0, 0.02, 0]));
        pushRunner(new THREE.ConeGeometry(0.076, 0.11, 28), composeMatrix(THREE, [0, -0.085, 0], rotX(Math.PI)));
        const nBl = M.site.gross > 25 ? 6 : M.site.gross > 10 ? 5 : 4;
        for (let b = 0; b < nBl; b++) {
          const th0 = (b / nBl) * Math.PI * 2;
          pushRunner(
            surfaceGeo(THREE, 6, 5, (s, c, out) => {
              const r = lerp(0.074, 0.198, s);
              const chord = lerp(0.1, 0.15, s);
              const beta = lerp(0.78, 0.42, s);
              const arc = (c - 0.5) * chord;
              const th = th0 + (arc * Math.cos(beta)) / r;
              out.set(Math.cos(th) * r, 0.015 - arc * Math.sin(beta) + 0.012 * s, Math.sin(th) * r);
            })
          );
        }
        pushCasing(new THREE.CylinderGeometry(0.205, 0.205, 0.16, 40, 1, true, Math.PI / 2, Math.PI), composeMatrix(THREE, [0, 0, 0]));
        pushCasing(new THREE.CylinderGeometry(0.205, 0.3, 0.52, 40, 1, true, Math.PI / 2, Math.PI), composeMatrix(THREE, [0, -0.34, 0]));
        const feed = new THREE.CatmullRomCurve3([
          inletLocal.clone(),
          new THREE.Vector3(lerp(inletLocal.x, -0.2, 0.6), gy, inletLocal.z),
          new THREE.Vector3(-0.12, gy, -0.3),
        ]);
        pushCasing(new THREE.TubeGeometry(feed, 16, Math.min(0.12, M.pipeR * 1.05), 16, false));
      }
      const genY = 0.3 - L.axisY;
      pushSteel(new THREE.CylinderGeometry(0.03, 0.03, genY, 16), composeMatrix(THREE, [0, genY / 2 + 0.02, 0]));
      // Generator support barrel, sectioned: only the rear half is kept so the shaft stays visible.
      const barrelY0 = gy + 0.045;
      const barrelH = Math.max(0.08, genY - 0.085 - barrelY0);
      const ring = new THREE.Shape();
      ring.absarc(0, 0, 0.315, 0, Math.PI, false);
      ring.lineTo(-0.255, 0);
      ring.absarc(0, 0, 0.255, Math.PI, 0, true);
      ring.closePath();
      const barrel = new THREE.ExtrudeGeometry(ring, { depth: barrelH, bevelEnabled: false, curveSegments: 20 });
      const bUv = barrel.getAttribute('uv');
      for (let i = 0; i < bUv.count; i++) bUv.setXY(i, bUv.getX(i) * 2, bUv.getY(i) * 2);
      bins.add('concrete', barrel, composeMatrix(THREE, [U.x, U.y + barrelY0, U.z], rotX(-Math.PI / 2)));
      const gen = this._buildGenerator(mats);
      gen.position.set(0, genY, 0);
      unit.add(gen);
      runner.userData.axis = 'y';
    }

    if (runnerItems.length) {
      const mesh = add(runner, mergeGeometries(THREE, runnerItems), mats.runner);
      mesh.castShadow = false;
    }
    if (casingItems.length) add(unit, mergeGeometries(THREE, casingItems), mats.casing);
    if (steelItems.length) add(unit, mergeGeometries(THREE, steelItems), mats.steel);
    this._gl.refs.runner = runner;
    this._gl.refs.runnerAxis = runner.userData.axis;

    if (jet) {
      const curve = new THREE.LineCurve3(jet.start.clone(), jet.start.clone().add(jet.dir.clone().multiplyScalar(jet.len)));
      const geo = new THREE.TubeGeometry(curve, 6, 0.017, 10, false);
      const foam = new Float32Array(geo.getAttribute('position').count).fill(0.7);
      geo.setAttribute('aFoam', new THREE.BufferAttribute(foam, 1));
      const mat = this._gl.waterMat({ speed: 2.6, ripple: 0.5, foam: 0.6, opacity: 0.95 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 1;
      unit.add(mesh);
      this._gl.refs.jet = mesh;
    }
    this._gl.refs.unit = unit;
  }

  _buildGenerator(mats) {
    const THREE = this._gl.THREE;
    const g = new THREE.Group();
    const add = (geo, mat, pos = [0, 0, 0], quat = null) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(pos[0], pos[1], pos[2]);
      if (quat) m.quaternion.copy(quat);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
      return m;
    };
    const items = [];
    items.push({ geo: new THREE.CylinderGeometry(0.275, 0.275, 0.17, 40, 1, true, 0.22 * Math.PI, 1.56 * Math.PI) });
    items.push({ geo: new THREE.TorusGeometry(0.275, 0.014, 6, 40), matrix: composeMatrix(THREE, [0, 0.085, 0], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)) });
    items.push({ geo: new THREE.TorusGeometry(0.275, 0.014, 6, 40), matrix: composeMatrix(THREE, [0, -0.085, 0], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)) });
    items.push({ geo: new THREE.BoxGeometry(0.66, 0.03, 0.05), matrix: composeMatrix(THREE, [0, 0.1, 0]) });
    items.push({ geo: new THREE.BoxGeometry(0.05, 0.03, 0.66), matrix: composeMatrix(THREE, [0, 0.1, 0]) });
    items.push({ geo: new THREE.CylinderGeometry(0.07, 0.07, 0.08, 24), matrix: composeMatrix(THREE, [0, 0.155, 0]) });
    items.push({ geo: new THREE.CylinderGeometry(0.19, 0.19, 0.15, 32) });
    add(mergeGeometries(THREE, items), mats.casing);
    add(new THREE.CylinderGeometry(0.258, 0.258, 0.15, 40, 1, true), mats.copper);
    return g;
  }

  _buildOverlays(root, bins, M, mats) {
    const THREE = this._gl.THREE;
    // Drafting marks are drawn thicker on the compact stage so they survive the small scale.
    const ov = this.variant === 'compact' ? 2 : 1;
    // Head dimension: a copper rod standing in free air over the tailwater just downstream of the
    // powerhouse, from the tailwater datum up to the headwater (weir crest) datum.
    const y0 = M.tailY;
    const y1 = M.crestY;
    const h = y1 - y0;
    const xD = M.xD;
    const zD = M.zD;
    const r = 0.011 * ov;
    const cone = [0.03 * ov, 0.07 * ov];
    bins.add('datum', new THREE.CylinderGeometry(r, r, Math.max(0.05, h - cone[1] * 1.6), 8), composeMatrix(THREE, [xD, (y0 + y1) / 2, zD]));
    bins.add('datum', new THREE.ConeGeometry(cone[0], cone[1], 12), composeMatrix(THREE, [xD, y1 - cone[1] / 2, zD]));
    bins.add(
      'datum',
      new THREE.ConeGeometry(cone[0], cone[1], 12),
      composeMatrix(THREE, [xD, y0 + cone[1] / 2, zD], new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI))
    );
    // Datum ticks run across the flow so they read against the river in every preset.
    const tick = 0.28 * Math.min(ov, 1.5);
    bins.add('datum', new THREE.BoxGeometry(0.012 * ov, 0.012 * ov, tick), composeMatrix(THREE, [xD, y1, zD]));
    bins.add('datum', new THREE.BoxGeometry(0.012 * ov, 0.012 * ov, tick), composeMatrix(THREE, [xD, y0, zD]));
    // Dashed datum lines: headwater level carried from the weir crest, tailwater from the tailrace.
    const dashed = (pts) => {
      const geo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
      const mat = new THREE.LineDashedMaterial({
        color: new THREE.Color(PAL.copper).convertSRGBToLinear(),
        dashSize: 0.09 * ov,
        gapSize: 0.06 * ov,
        toneMapped: false,
      });
      this._gl.res.materials.push(mat);
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      root.add(line);
    };
    dashed([
      [M.xW + M.weir.xc, y1, M.zc(M.xW)],
      [xD, y1, zD],
    ]);
    dashed([
      [M.PH.x, y0, M.zc(M.xP) - M.cw * 0.25],
      [xD, y0, zD],
    ]);

    // Staff gauge on the near bank of the bypass reach.
    const gx = M.xMid + 0.35;
    const gz = M.zc(gx) + M.cw * 0.45;
    const bedY = M.height(gx, gz);
    const gs = this.variant === 'compact' ? 1.7 : 1;
    const gh = 0.4 * gs;
    const gauge = new THREE.Mesh(new THREE.BoxGeometry(0.05 * gs, gh, 0.008), mats.gauge);
    gauge.position.set(gx, bedY + gh / 2 - 0.03, gz);
    gauge.castShadow = true;
    root.add(gauge);
    bins.add('steel', new THREE.CylinderGeometry(0.008 * gs, 0.008 * gs, gh + 0.05, 8), composeMatrix(THREE, [gx, bedY + gh / 2 - 0.02, gz - 0.012]));
    bins.add('concrete', boxGeo(THREE, 0.1 * gs, 0.07, 0.07 * gs, 2), composeMatrix(THREE, [gx, bedY - 0.005, gz - 0.01]));
    // Minimum-flow mark on the staff: a copper band at the eco-flow stage.
    const ecoY = M.thalweg(gx) + M.ecoDepth;
    bins.add('datum', new THREE.BoxGeometry(0.075 * gs, 0.012 * ov, 0.016), composeMatrix(THREE, [gx, ecoY, gz]));

    // Gravel bars on alternate sides of the bypass bed: submerged at mean flow, exposed as the
    // reach drops towards the low-water thread.
    const rnd = mulberry32(M.seed ^ 0x6a7b3);
    const bx0 = M.xW + M.weir.xa + 0.45;
    const bx1 = M.xP - 0.5;
    const nBars = Math.max(2, Math.floor((bx1 - bx0) / 0.8));
    const dome = new THREE.SphereGeometry(1, 18, 6, 0, Math.PI * 2, 0, Math.PI / 2);
    const yAxis = new THREE.Vector3(0, 1, 0);
    for (let b = 0; b < nBars; b++) {
      const x = lerp(bx0, bx1, (b + 0.5) / nBars) + (rnd() - 0.5) * 0.2;
      const side = b % 2 ? 1 : -1;
      const zr = side * M.cw * (0.36 + rnd() * 0.08);
      const base = M.thalweg(x) - 0.012;
      const top = M.thalweg(x) + M.depthN * (0.5 + rnd() * 0.12);
      const len = 0.24 + rnd() * 0.14;
      const yaw = Math.atan2(-(M.zc(x + 0.05) - M.zc(x - 0.05)), 0.1);
      const bar = dome.clone().applyMatrix4(
        composeMatrix(THREE, [x, base, M.zc(x) + zr], new THREE.Quaternion().setFromAxisAngle(yAxis, yaw), [len, top - base, M.cw * 0.34])
      );
      // World-space UVs keep the pebbles at the same scale as the channel bed.
      const bp = bar.getAttribute('position');
      const buv = bar.getAttribute('uv');
      for (let k = 0; k < bp.count; k++) buv.setXY(k, bp.getX(k) * 0.42, bp.getZ(k) * 0.42);
      bar.computeVertexNormals();
      bins.add('gravel', bar);
    }
    dome.dispose();
  }

  _buildWater(root, M, mats, spriteTex, hatchTex) {
    const THREE = this._gl.THREE;
    const G = this._gl;
    const refs = G.refs;
    const wp = M.weir;
    const make = (geo, mat, order = 1) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = order;
      root.add(mesh);
      return mesh;
    };
    // Headpond: a grid over the whole valley width upstream of the weir. Each vertex carries
    // the terrain height below it, so the shader can clip the pool to the flooded contour.
    const pondGeo = createRibbon(THREE, HEADPOND_NX, HEADPOND_NZ);
    const pondTerrain = new Float32Array((HEADPOND_NX + 1) * (HEADPOND_NZ + 1));
    const px1 = M.xW - 0.085;
    const pz0 = M.zFar + 0.004;
    const pz1 = M.zCut - 0.006;
    for (let i = 0; i <= HEADPOND_NX; i++) {
      for (let j = 0; j <= HEADPOND_NZ; j++) {
        const x = lerp(M.xMin + 0.002, px1, i / HEADPOND_NX);
        pondTerrain[i * (HEADPOND_NZ + 1) + j] = M.height(x, lerp(pz0, pz1, j / HEADPOND_NZ));
      }
    }
    pondGeo.setAttribute('aShore', new THREE.BufferAttribute(new Float32Array(pondTerrain.length), 1));
    pondGeo.userData.terrain = pondTerrain;
    pondGeo.userData.extent = [M.xMin + 0.002, px1, pz0, pz1];
    refs.headpond = make(pondGeo, G.waterMat({ speed: 0.12, ripple: 0.6, shore: true }));
    refs.bypass = make(createRibbon(THREE, 64, 6), G.waterMat({ speed: 0.55, ripple: 1.0 }));
    refs.downstream = make(createRibbon(THREE, 18, 6), G.waterMat({ speed: 0.45, ripple: 0.9 }));
    refs.tailrace = make(createRibbon(THREE, 8, 4), G.waterMat({ speed: 0.5, ripple: 1.0 }));
    refs.spill = make(createRibbon(THREE, 22, 10), G.waterMat({ speed: 1.6, ripple: 1.3, foam: 0.5, streak: [3.2, 2.6] }), 2);
    refs.sectionUp = make(new THREE.BufferGeometry(), mats.waterSection, 1);
    refs.sectionDown = make(new THREE.BufferGeometry(), mats.waterSection, 1);
    refs.sectionNear = make(new THREE.BufferGeometry(), mats.waterSection, 1);

    // Minimum-flow datum plane over the bypass reach (shown under eco-flow stress). It is a
    // hatched drafting surface so the water beneath keeps its own colour.
    const planeMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(PAL.copper).convertSRGBToLinear(),
      map: hatchTex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    G.res.materials.push(planeMat);
    const planeGeo = createRibbon(THREE, 40, 1);
    const x0 = M.xW + wp.xa + 0.12;
    const x1 = M.xP - 0.15;
    const half = M.cw * Math.sqrt(M.ecoDepth / M.cd) + 0.035;
    fillRibbon(planeGeo, (i, j, o) => {
      const x = lerp(x0, x1, i / 40);
      o.x = x;
      o.y = M.thalweg(x) + M.ecoDepth;
      o.z = M.zc(x) + (j ? half : -half);
      o.u = x * 1.6;
      o.v = j * half * 3.2;
    });
    refs.minPlane = make(planeGeo, planeMat, 3);
    const edgeMat = new THREE.LineBasicMaterial({ color: new THREE.Color(PAL.copper).convertSRGBToLinear(), transparent: true, opacity: 0, toneMapped: false });
    G.res.materials.push(edgeMat);
    for (const side of [-1, 1]) {
      const pts = [];
      for (let i = 0; i <= 40; i++) {
        const x = lerp(x0, x1, i / 40);
        pts.push(new THREE.Vector3(x, M.thalweg(x) + M.ecoDepth + 0.002, M.zc(x) + side * half));
      }
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), edgeMat);
      line.renderOrder = 3;
      root.add(line);
    }
    refs.minPlaneMat = planeMat;
    refs.minEdgeMat = edgeMat;

    // Spray particles at the weir toe (wet scenario).
    const nP = 260;
    const seeds = new Float32Array(nP * 3);
    const rnd = mulberry32(M.seed ^ 0x51ab);
    for (let i = 0; i < seeds.length; i++) seeds[i] = rnd();
    const pgeo = new THREE.BufferGeometry();
    pgeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nP * 3), 3));
    pgeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
    const zcW = M.zc(M.xW);
    const spanZ = Math.min(M.zB, zcW + M.f) - Math.max(M.zA, zcW - M.f);
    const smat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: G.uTime,
        uIntensity: { value: 0 },
        uSize: { value: 0.13 },
        uScale: { value: this._size.h * G.renderer.getPixelRatio() * 0.5 },
        uSpan: { value: spanZ * 0.85 },
        // Emitter sits on the tailwater just past the spill sheet so particles are not hidden by it.
        uOrigin: { value: new THREE.Vector3(M.xW + wp.xo + 0.12, M.bedI + M.depthN * 0.9, zcW) },
        uMap: { value: spriteTex },
        uColor: { value: new THREE.Color(PAL.foam).convertSRGBToLinear() },
      },
      vertexShader: SPRAY_VERT,
      fragmentShader: SPRAY_FRAG,
      transparent: true,
      depthWrite: false,
    });
    G.res.materials.push(smat);
    const spray = new THREE.Points(pgeo, smat);
    spray.frustumCulled = false;
    spray.renderOrder = 4;
    root.add(spray);
    G.spray = spray;
  }

  /** Rewrites water geometry and material uniforms from the animated visual state. */
  _applyWaterState() {
    const G = this._gl;
    const M = this.model;
    if (!G?.refs?.bypass || !M) return;
    const V = this._vis;
    const refs = G.refs;
    const wp = M.weir;
    const zcW = M.zc(M.xW);

    // Headpond: flat pool upstream of the weir, clipped to where the terrain lies below it.
    const hpY = M.crestY + V.headRise;
    const pond = refs.headpond.geometry;
    const [px0, px1, pz0, pz1] = pond.userData.extent;
    const pondTerrain = pond.userData.terrain;
    const shore = pond.getAttribute('aShore');
    fillRibbon(pond, (i, j, o) => {
      const x = lerp(px0, px1, i / HEADPOND_NX);
      const z = lerp(pz0, pz1, j / HEADPOND_NZ);
      o.x = x;
      o.y = hpY;
      o.z = z;
      o.u = x * 0.6;
      o.v = z * 0.3;
      shore.setX(i * (HEADPOND_NZ + 1) + j, hpY - pondTerrain[i * (HEADPOND_NZ + 1) + j]);
    });
    shore.needsUpdate = true;

    // Bypass reach: depth follows the scenario level; width follows the parabolic channel.
    const st = M.stage(V.level);
    const depth = st.depth;
    const half = st.half + 0.012;
    const bx0 = M.xW + wp.xa;
    const bx1 = M.xP + 0.02;
    // White water grows with the flow: a low-water thread runs dark and smooth.
    // Fine foam streaks alias into speckle on the compact stage, so they are damped there.
    const rough = clamp(0.15 + 0.85 * V.level, 0.15, 1) * (this.variant === 'compact' ? 0.55 : 1);
    fillRibbon(refs.bypass.geometry, (i, j, o) => {
      const x = lerp(bx0, bx1, i / 64);
      o.x = x;
      o.y = M.thalweg(x) + depth;
      o.z = M.zc(x) + lerp(-half, half, j / 6);
      o.u = (x - bx0) * 1.1;
      o.v = j / 6;
      const toe = 1 - clamp((x - bx0) / (0.9 + 0.5 * V.spill), 0, 1);
      o.foam = clamp((M.thalwegSlope(x) - 0.16) * 3.2, 0, 1) * rough + toe * (0.1 + V.spill * 0.6);
    });
    refs.bypass.material.uniforms.uSpeed.value = 0.25 + 0.4 * V.level;

    // Downstream reach below the tailrace confluence.
    const dst = M.stage(V.downstream);
    const dDepth = dst.depth;
    const dHalf = dst.half + 0.012;
    const dx0 = M.xP - 0.02;
    fillRibbon(refs.downstream.geometry, (i, j, o) => {
      const x = lerp(dx0, M.xMax, i / 18);
      o.x = x;
      o.y = M.thalweg(x) + dDepth;
      o.z = M.zc(x) + lerp(-dHalf, dHalf, j / 6);
      o.u = (x - dx0) * 1.1;
      o.v = j / 6;
      o.foam = 0.35 * (1 - clamp((x - dx0) / 0.8, 0, 1));
    });

    // Tailrace pool from the turbine pit to the river.
    const tY = M.tailY + (V.downstream - 1) * 0.04;
    const pitZ0 = M.PH.z + M.layout.pitZ0 + 0.02;
    const tz1 = M.zc(M.xP) - M.cw * 0.25;
    const thx = M.layout.pitHX - 0.005;
    fillRibbon(refs.tailrace.geometry, (i, j, o) => {
      const z = lerp(pitZ0, tz1, i / 8);
      o.x = M.PH.x + lerp(-thx, thx, j / 4);
      o.y = tY;
      o.z = z;
      o.u = (z - pitZ0) * 1.2;
      o.v = j / 4;
      o.foam = 0.12 + 0.4 * Math.pow(1 - i / 8, 2) * V.speed;
    });
    refs.tailrace.material.uniforms.uSpeed.value = 0.2 + 0.6 * V.speed;
    if (refs.jet) refs.jet.visible = V.speed > 0.05;

    // Spillway sheet hugging the ogee face, plus spray at the toe.
    const sp = V.spill;
    refs.spill.visible = sp > 0.01;
    if (refs.spill.visible) {
      const zLo = Math.max(M.zA + 0.05, zcW - M.f * 0.95);
      const zHi = Math.min(M.zB - 0.05, zcW + M.f * 0.95);
      const thick = 0.012 + 0.06 * sp;
      // Nappe follows the ogee face, then runs out across the apron into the bypass reach.
      fillRibbon(refs.spill.geometry, (i, j, o) => {
        const s = i / 22;
        const xl = lerp(wp.xc - 0.04, wp.xa + 0.04, s);
        const k = clamp((xl - wp.xc) / (wp.xo - wp.xc), 0, 1);
        const onFace = xl <= wp.xo;
        const yFace = onFace ? M.crestY - (M.crestY - M.bedI) * Math.pow(k, 1.7) : M.bedI + 0.012;
        o.x = M.xW + xl;
        o.y = yFace + thick * (onFace ? 1 - 0.35 * k : 0.7) + V.headRise * (1 - k) * 0.7;
        // Across the apron the sheet converges onto the bypass channel width.
        const a = smooth01((xl - wp.xo) / (wp.xa + 0.04 - wp.xo));
        const mid = lerp((zLo + zHi) / 2, M.zc(o.x), a);
        const half = lerp((zHi - zLo) / 2, M.cw * 1.05, a);
        o.z = mid + lerp(-half, half, j / 10);
        o.u = s * 1.6;
        o.v = j / 10;
        o.foam = (onFace ? 0.25 + k * 0.6 : 0.95) * clamp(0.5 + sp * 0.6, 0.5, 1.2);
      });
      refs.spill.material.uniforms.uOpacity.value = clamp(0.45 + sp * 0.6, 0, 0.97);
      refs.spill.material.uniforms.uFoamBoost.value = 0.2 + 0.5 * sp;
    }
    if (G.spray) G.spray.material.uniforms.uIntensity.value = clamp((sp - 0.2) * 1.4, 0, 1);

    // Minimum-flow datum plane and edges (they read only where the water has dropped below them).
    refs.minPlaneMat.opacity = (this.variant === 'compact' ? 0.8 : 0.55) * V.stress;
    refs.minEdgeMat.opacity = 0.95 * V.stress;
    refs.minPlane.visible = V.stress > 0.01;

    // Water sections on the upstream and downstream cut faces.
    this._fillWaterSection(refs.sectionUp.geometry, M.xMin, hpY, -1);
    this._fillWaterSection(refs.sectionDown.geometry, M.xMax, M.thalweg(M.xMax) + dDepth, 1);
    // Where the headpond reaches the near cut face, show its section there too.
    this._fillWaterSection(refs.sectionNear.geometry, M.zCut, hpY, 1, 'z', M.xMin + 0.004, M.xW - 0.085);
  }

  /**
   * Water cross-section on a cut face: a strip from the terrain (clamped to the level) up to the
   * water level. axis 'x' = end face at x = `at` (varying z); axis 'z' = near face at z = `at`.
   */
  _fillWaterSection(geo, at, level, side, axis = 'x', t0 = null, t1 = null) {
    const THREE = this._gl.THREE;
    const M = this.model;
    const n = 96;
    if (!geo.getAttribute('position')) {
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((n + 1) * 6), 3));
      const nrm = new Float32Array((n + 1) * 6);
      for (let k = 0; k < nrm.length; k += 3) nrm[k + (axis === 'x' ? 0 : 2)] = side;
      geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
      const idx = [];
      for (let j = 0; j < n; j++) {
        const a = j * 2;
        if (side > 0) idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        else idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      geo.setIndex(idx);
    }
    const pos = geo.getAttribute('position');
    const off = at + side * 0.002;
    const lo = t0 ?? M.zFar + 0.004;
    const hi = t1 ?? M.zCut - 0.004;
    for (let j = 0; j <= n; j++) {
      const t = lerp(lo, hi, j / n);
      const x = axis === 'x' ? off : t;
      const z = axis === 'x' ? t : off;
      const bed = Math.min(M.height(axis === 'x' ? at : t, axis === 'x' ? t : at), level);
      pos.setXYZ(j * 2, x, bed, z);
      pos.setXYZ(j * 2 + 1, x, level, z);
    }
    pos.needsUpdate = true;
    geo.computeBoundingSphere();
  }

  // ----- Canvas2D fallback ------------------------------------------------------------

  _render2D() {
    const c2 = this._c2d;
    const M = this.model;
    if (!c2 || !M) return;
    const { ctx, dpr, w, h } = c2;
    const V = this._vis;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const stops = VIGNETTE[this.variant];
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, Math.min(w, h) * 0.05, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
    bg.addColorStop(0, stops[0]);
    bg.addColorStop(0.6, stops[1]);
    bg.addColorStop(1, stops[2]);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const proj = this._makeProjector(this._cam, w, h);
    const P = proj.project;
    const eye = proj.eye;
    const items = [];
    const rgb = (c, k = 1, a = 1) => `rgba(${Math.round(clamp(c[0] * k, 0, 255))},${Math.round(clamp(c[1] * k, 0, 255))},${Math.round(clamp(c[2] * k, 0, 255))},${a})`;
    const facing = (pts3, normal) => {
      const p = pts3[0];
      return (eye[0] - p[0]) * normal[0] + (eye[1] - p[1]) * normal[1] + (eye[2] - p[2]) * normal[2] > 0;
    };
    const pushPoly = (pts3, fill, stroke = null, bias = 0) => {
      const pts = [];
      let d = 0;
      for (const p of pts3) {
        const s = P(p[0], p[1], p[2]);
        if (!s) return;
        pts.push(s);
        d += s.d;
      }
      items.push({ kind: 'poly', pts, fill, stroke, d: d / pts.length + bias });
    };
    const pushLine = (a3, b3, width, color, bias = 0) => {
      const a = P(a3[0], a3[1], a3[2]);
      const b = P(b3[0], b3[1], b3[2]);
      if (!a || !b) return;
      items.push({ kind: 'line', a, b, width: Math.max(0.6, (width * proj.focal) / ((a.d + b.d) / 2)), color, d: (a.d + b.d) / 2 + bias });
    };
    const shade = (n) => 0.55 + 0.5 * Math.max(0, n[0] * SUN_DIR[0] + n[1] * SUN_DIR[1] + n[2] * SUN_DIR[2]);
    const triNormal = (a, b, c) => {
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      return normalize3([e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]);
    };

    // Terrain (coarse river-aligned grid, flat-shaded).
    const NX = 30;
    const rowIdx = [];
    for (let k = 0; k < M.rows.length; k += 2) rowIdx.push(k);
    if (rowIdx[rowIdx.length - 1] !== M.rows.length - 1) rowIdx.push(M.rows.length - 1);
    const grid = [];
    for (let i = 0; i <= NX; i++) {
      const x = M.xMin + (M.W * i) / NX;
      grid.push(rowIdx.map((k) => {
        const z = M.rowZ(x, k);
        return [x, M.height(x, z), z];
      }));
    }
    for (let i = 0; i < NX; i++) {
      for (let r = 0; r < rowIdx.length - 1; r++) {
        const a = grid[i][r];
        const b = grid[i + 1][r];
        const c = grid[i + 1][r + 1];
        const d = grid[i][r + 1];
        const n = triNormal(a, d, b);
        if (n[1] < 0) {
          n[0] = -n[0];
          n[1] = -n[1];
          n[2] = -n[2];
        }
        if (!facing([a], n)) continue;
        const cx = (a[0] + c[0]) / 2;
        const cz = (a[2] + c[2]) / 2;
        const col = M.rowChannel[rowIdx[r]] && M.rowChannel[rowIdx[r + 1]] ? GROUND.wetBank : groundColor(M, cx, (a[1] + c[1]) / 2, cz, n[1]);
        pushPoly([a, b, c, d], rgb(col, shade(n)), rgb(col, shade(n) * 0.92));
      }
    }

    // Section faces with strata bands.
    const bandH = 0.42;
    const faceStrips = [
      { pts: grid.map((colm) => colm[colm.length - 1]), normal: [0, 0, 1] },
      { pts: grid[NX].slice().reverse(), normal: [1, 0, 0] },
      { pts: grid[0], normal: [-1, 0, 0] },
      { pts: grid.map((colm) => colm[0]).reverse(), normal: [0, 0, -1] },
    ];
    for (const face of faceStrips) {
      if (!facing(face.pts, face.normal)) continue;
      const k = shade(face.normal);
      for (let j = 0; j < face.pts.length - 1; j++) {
        const p0 = face.pts[j];
        const p1 = face.pts[j + 1];
        const top = Math.max(p0[1], p1[1]);
        for (let b = 0; M.baseY + b * bandH < top; b++) {
          const ya = M.baseY + b * bandH;
          const yb = ya + bandH;
          const t0 = Math.min(yb, p0[1]);
          const t1 = Math.min(yb, p1[1]);
          if (t0 <= ya && t1 <= ya) continue;
          const hex = STRATA_2D[b % STRATA_2D.length];
          const col = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
          pushPoly(
            [
              [p0[0], ya, p0[2]],
              [p1[0], ya, p1[2]],
              [p1[0], Math.max(ya, t1), p1[2]],
              [p0[0], Math.max(ya, t0), p0[2]],
            ],
            rgb(col, k),
            null,
            -0.02
          );
        }
      }
    }

    // Water ribbons.
    const water = (x0, x1, n, yFn, halfFn, alpha) => {
      for (let i = 0; i < n; i++) {
        const xa = lerp(x0, x1, i / n);
        const xb = lerp(x0, x1, (i + 1) / n);
        const ha = halfFn(xa);
        const hb = halfFn(xb);
        pushPoly(
          [
            [xa, yFn(xa), M.zc(xa) - ha],
            [xb, yFn(xb), M.zc(xb) - hb],
            [xb, yFn(xb), M.zc(xb) + hb],
            [xa, yFn(xa), M.zc(xa) + ha],
          ],
          `rgba(34, 98, 128, ${alpha})`,
          null,
          -0.05
        );
      }
    };
    // Headpond cells only where the valley floor lies below the pool level.
    const hpY = M.crestY + V.headRise;
    const pnx = 8;
    const pnz = 24;
    for (let i = 0; i < pnx; i++) {
      const xa = lerp(M.xMin, M.xW - 0.09, i / pnx);
      const xb = lerp(M.xMin, M.xW - 0.09, (i + 1) / pnx);
      for (let j = 0; j < pnz; j++) {
        const za = lerp(M.zFar, M.zCut, j / pnz);
        const zb = lerp(M.zFar, M.zCut, (j + 1) / pnz);
        if (M.height((xa + xb) / 2, (za + zb) / 2) >= hpY) continue;
        pushPoly([[xa, hpY, za], [xb, hpY, za], [xb, hpY, zb], [xa, hpY, zb]], 'rgba(34, 98, 128, 0.85)', null, -0.05);
      }
    }
    const st = M.stage(V.level);
    water(M.xW + 0.64, M.xP, 24, (x) => M.thalweg(x) + st.depth, () => st.half, 0.82);
    const dst = M.stage(V.downstream);
    water(M.xP, M.xMax, 6, (x) => M.thalweg(x) + dst.depth, () => dst.half, 0.85);

    if (V.stress > 0.01) {
      const hm = M.cw * Math.sqrt(M.ecoDepth / M.cd) + 0.035;
      for (let i = 0; i < 16; i++) {
        const xa = lerp(M.xW + 0.76, M.xP - 0.15, i / 16);
        const xb = lerp(M.xW + 0.76, M.xP - 0.15, (i + 1) / 16);
        pushPoly(
          [
            [xa, M.thalweg(xa) + M.ecoDepth, M.zc(xa) - hm],
            [xb, M.thalweg(xb) + M.ecoDepth, M.zc(xb) - hm],
            [xb, M.thalweg(xb) + M.ecoDepth, M.zc(xb) + hm],
            [xa, M.thalweg(xa) + M.ecoDepth, M.zc(xa) + hm],
          ],
          `rgba(200, 75, 49, ${0.28 * V.stress})`,
          `rgba(200, 75, 49, ${0.85 * V.stress})`,
          -0.08
        );
      }
    }

    // Weir as a block (crest, downstream face, upstream face).
    const zA = M.zA;
    const zB = M.zB;
    const xW = M.xW;
    const concrete = [205, 200, 191];
    pushPoly([[xW - 0.09, M.crestY, zA], [xW + 0.04, M.crestY, zA], [xW + 0.04, M.crestY, zB], [xW - 0.09, M.crestY, zB]], rgb(concrete, 1.05), rgb(concrete, 0.7), -0.06);
    pushPoly([[xW + 0.04, M.crestY, zA], [xW + 0.36, M.bedI, zA], [xW + 0.36, M.bedI, zB], [xW + 0.04, M.crestY, zB]], rgb(concrete, 0.92), rgb(concrete, 0.7), -0.06);
    if (V.spill > 0.01) {
      for (let s = 0; s < 5; s++) {
        const z = lerp(Math.max(zA, M.zc(xW) - M.f), Math.min(zB, M.zc(xW) + M.f), (s + 0.5) / 5);
        pushLine([xW + 0.05, M.crestY + 0.04, z], [xW + 0.42, M.bedI + 0.04, z], 0.03, 'rgba(214, 233, 240, 0.9)', -0.1);
      }
    }

    // Penstock as thick shaded segments.
    const pp = M.pipePts;
    for (let i = 0; i < pp.length - 1; i++) {
      const a = [pp[i].x, pp[i].y, pp[i].z];
      const b = [pp[i + 1].x, pp[i + 1].y, pp[i + 1].z];
      pushLine(a, b, M.pipeR * 2, '#3e464e', -0.02);
      pushLine([a[0], a[1] + M.pipeR * 0.45, a[2]], [b[0], b[1] + M.pipeR * 0.45, b[2]], M.pipeR * 0.5, 'rgba(176, 186, 194, 0.55)', -0.03);
    }

    // Powerhouse box.
    const PH = M.PH;
    const bx = [PH.x - 0.8, PH.x + 0.8];
    const by = [PH.padY, PH.padY + 0.82];
    const bz = [PH.z - 0.55, PH.z + 0.55];
    const faces = [
      { n: [0, 0, 1], pts: [[bx[0], by[0], bz[1]], [bx[1], by[0], bz[1]], [bx[1], by[1], bz[1]], [bx[0], by[1], bz[1]]], fill: 'rgba(15, 92, 138, 0.1)' },
      { n: [1, 0, 0], pts: [[bx[1], by[0], bz[1]], [bx[1], by[0], bz[0]], [bx[1], by[1], bz[0]], [bx[1], by[1], bz[1]]], fill: rgb(concrete, 0.9) },
      { n: [-1, 0, 0], pts: [[bx[0], by[0], bz[0]], [bx[0], by[0], bz[1]], [bx[0], by[1], bz[1]], [bx[0], by[1], bz[0]]], fill: rgb(concrete, 0.9) },
      { n: [0, 1, 0], pts: [[bx[0], by[1], bz[0]], [bx[1], by[1], bz[0]], [bx[1], by[1], PH.z], [bx[0], by[1], PH.z]], fill: rgb(concrete, 1.05) },
      { n: [0, 0, -1], pts: [[bx[1], by[0], bz[0]], [bx[0], by[0], bz[0]], [bx[0], by[1], bz[0]], [bx[1], by[1], bz[0]]], fill: rgb(concrete, 0.8) },
    ];
    for (const f of faces) if (facing(f.pts, f.n)) pushPoly(f.pts, f.fill, 'rgba(40, 46, 52, 0.55)', -0.04);

    // Head dimension over the tailwater, with the headwater level carried from the weir crest.
    pushLine([M.xD, M.tailY, M.zD], [M.xD, M.crestY, M.zD], 0.016, '#c84b31', -0.3);
    pushLine([M.xD, M.crestY, M.zD - 0.14], [M.xD, M.crestY, M.zD + 0.14], 0.016, '#c84b31', -0.3);
    pushLine([M.xD, M.tailY, M.zD - 0.14], [M.xD, M.tailY, M.zD + 0.14], 0.016, '#c84b31', -0.3);
    pushLine([M.xW + M.weir.xc, M.crestY, M.zc(M.xW)], [M.xD, M.crestY, M.zD], 0.006, 'rgba(200, 75, 49, 0.7)', -0.3);

    items.sort((a, b) => b.d - a.d);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const it of items) {
      if (it.kind === 'poly') {
        ctx.beginPath();
        ctx.moveTo(it.pts[0].x, it.pts[0].y);
        for (let k = 1; k < it.pts.length; k++) ctx.lineTo(it.pts[k].x, it.pts[k].y);
        ctx.closePath();
        ctx.fillStyle = it.fill;
        ctx.fill();
        if (it.stroke) {
          ctx.strokeStyle = it.stroke;
          ctx.lineWidth = 0.6;
          ctx.stroke();
        }
      } else {
        ctx.beginPath();
        ctx.moveTo(it.a.x, it.a.y);
        ctx.lineTo(it.b.x, it.b.y);
        ctx.strokeStyle = it.color;
        ctx.lineWidth = it.width;
        ctx.stroke();
      }
    }

    // Runner glyph seen through the glass wall.
    const u = P(M.unitW.x, Math.max(M.unitW.y, PH.padY + 0.2), PH.z + 0.55);
    if (u) {
      const r = Math.max(4, (0.24 * proj.focal) / u.d);
      const blades = { Pelton: 18, Turgo: 16, Francis: 13, Kaplan: 5 }[M.site.turbine] || 9;
      ctx.save();
      ctx.translate(u.x, u.y);
      ctx.rotate(this._runnerAngle);
      ctx.strokeStyle = '#4a545d';
      ctx.lineWidth = Math.max(1, r * 0.12);
      for (let b = 0; b < blades; b++) {
        const a = (b / blades) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r * 0.25, Math.sin(a) * r * 0.25);
        ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        ctx.stroke();
      }
      ctx.fillStyle = '#c0c4c7';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.font = '500 11px "IBM Plex Sans", system-ui, sans-serif';
    ctx.fillStyle = '#55606a';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(t('cutaway.fallback_2d'), 10, h - 10);
  }
}
