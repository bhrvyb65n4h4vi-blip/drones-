// Детермінована карта висот і біомів. Без залежності від THREE — однакова у всіх гравців.
import { MAP } from './config.js';
import { makeNoise, fbm, ridge, smoothstep, clamp, lerp, hash2, mulberry32 } from './util.js';

let nA, nB, nC, nD;
const H = MAP.half;

// ── Орієнтири карти ──
export const LM = {
  base:     { x: 60,    z: 120,  r: 55,  name: 'Стартовий майданчик' },
  city:     { x: -300,  z: -700, r: 310, name: 'Місто Калинів' },
  villageA: { x: 640,   z: -330, r: 170, name: 'Село Грушівка' },
  villageB: { x: -1050, z: 260,  r: 150, name: 'Село Вербове' },
  villageC: { x: 1250,  z: -950, r: 130, name: 'Село Озерне' },
  industry: { x: 1000,  z: 800,  r: 270, name: 'Промзона «Південна»' },
  airfield: { x: -1050, z: -980, r: 160, name: 'Занедбаний аеродром', ang: 0.35, len: 920, wid: 64 },
  lake:     { x: 920,   z: -1180, r: 250, name: 'Озеро Світязь-2' },
  mountain: { x: -1320, z: 1250, r: 900, name: 'Гірський масив' },
  windfarm: { x: 1350,  z: 150,  r: 200, name: 'Вітропарк' },
};

export const BRIDGE_LEVEL = 10.5;
export function riverCx(z) {
  return 250 + 380 * Math.sin(z / 700 + 0.6) + 120 * Math.sin(z / 230 + 2.0);
}
export function riverWidth(z) {
  return 62 + 18 * Math.sin(z / 410 + 1.3);
}
export const BRIDGES = [
  { z: -450, len: 300 },
  { z: 470,  len: 300 },
];
for (const b of BRIDGES) { b.x = 0; }

// Дороги (набір ломаних)
export let ROADS = [];
let roadSegs = [];   // {ax,az,bx,bz}
let roadGrid = new Map();
const RG = 120;

function catmull(points, step = 18) {
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)];
    const d = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const n = Math.max(2, Math.ceil(d / step));
    for (let k = 0; k < n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d2) => 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d2) * t2 + (-a + 3 * b - 3 * c + d2) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(points[points.length - 1].slice());
  return out;
}

function buildRoads() {
  for (const b of BRIDGES) b.x = riverCx(b.z);
  const b1 = BRIDGES[0], b2 = BRIDGES[1];
  const c = LM.city, a = LM.villageA, ind = LM.industry, base = LM.base, vb = LM.villageB, vc = LM.villageC, af = LM.airfield;
  const raw = [
    // місто → міст 1 → Грушівка → Озерне
    [[c.x + 60, c.z + 40], [-90, -520], [b1.x - b1.len / 2 + 10, b1.z], [b1.x + b1.len / 2 - 10, b1.z], [a.x - 80, a.z - 60], [a.x, a.z], [980, -620], [vc.x, vc.z]],
    // база → місто
    [[base.x, base.z], [-40, -140], [-170, -420], [c.x + 40, c.z + 80]],
    // база → міст 2 → промзона
    [[base.x, base.z], [130, 300], [b2.x - b2.len / 2 + 10, b2.z], [b2.x + b2.len / 2 - 10, b2.z], [750, 650], [ind.x, ind.z]],
    // база → Вербове
    [[base.x, base.z], [-300, 150], [-640, 210], [vb.x, vb.z]],
    // місто → аеродром
    [[c.x - 60, c.z - 30], [-600, -800], [-860, -900], [af.x + 140, af.z + 40]],
    // вітропарк відгалуження від Грушівки
    [[a.x, a.z], [980, -100], [LM.windfarm.x, LM.windfarm.z]],
  ];
  ROADS = raw.map((r) => catmull(r));
  roadSegs = [];
  roadGrid = new Map();
  for (const pl of ROADS) {
    for (let i = 0; i < pl.length - 1; i++) {
      const s = { ax: pl[i][0], az: pl[i][1], bx: pl[i + 1][0], bz: pl[i + 1][1] };
      const idx = roadSegs.push(s) - 1;
      const x0 = Math.floor(Math.min(s.ax, s.bx) / RG), x1 = Math.floor(Math.max(s.ax, s.bx) / RG);
      const z0 = Math.floor(Math.min(s.az, s.bz) / RG), z1 = Math.floor(Math.max(s.az, s.bz) / RG);
      for (let gx = x0 - 1; gx <= x1 + 1; gx++) for (let gz = z0 - 1; gz <= z1 + 1; gz++) {
        const k = gx + ',' + gz;
        let arr = roadGrid.get(k);
        if (!arr) roadGrid.set(k, (arr = []));
        arr.push(idx);
      }
    }
  }
}

export function roadDist(x, z) {
  const arr = roadGrid.get(Math.floor(x / RG) + ',' + Math.floor(z / RG));
  if (!arr) return 1e9;
  let best = 1e9;
  for (let i = 0; i < arr.length; i++) {
    const s = roadSegs[arr[i]];
    const dx = s.bx - s.ax, dz = s.bz - s.az;
    const l2 = dx * dx + dz * dz || 1;
    const t = clamp(((x - s.ax) * dx + (z - s.az) * dz) / l2, 0, 1);
    const px = s.ax + dx * t - x, pz = s.az + dz * t - z;
    const d = px * px + pz * pz;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

// ── Поверхня ──
const flats = []; // {x,z,r,blend,level,strength}
function addFlat(x, z, r, blend, level, strength = 1) { flats.push({ x, z, r, blend, level, strength }); }

function rawHeight(x, z) {
  // базові степові пагорби
  const wx = x + fbm(nB, x / 700, z / 700, 2) * 160;
  const wz = z + fbm(nB, x / 700 + 9.1, z / 700 + 4.3, 2) * 160;
  let h = 22 + 13 * fbm(nA, wx / 1000, wz / 1000, 4) + 4.2 * fbm(nC, wx / 190, wz / 190, 3);
  // північні лісисті пагорби
  h += 16 * smoothstep(-300, -1500, z) * (0.5 + 0.5 * fbm(nD, x / 520, z / 520, 3));
  // гори
  const m = LM.mountain;
  const dm = Math.hypot(x - m.x, (z - m.z) * 0.85) / m.r;
  const mMask = 1 - smoothstep(0.35, 1.08, dm + fbm(nB, x / 500, z / 500, 2) * 0.18);
  if (mMask > 0) {
    const rg = ridge(nD, x / 480, z / 480, 5);
    const rolling = 0.5 + 0.5 * fbm(nA, x / 260, z / 260, 3);
    h += mMask * mMask * (60 + 520 * rg * (0.55 + 0.45 * rolling)) + mMask * 80;
  }
  return h;
}

function applyRiver(x, z, h) {
  const cx = riverCx(z), w = riverWidth(z);
  const d = Math.abs(x - cx);
  // заплава
  const f = 1 - smoothstep(w * 1.3, w * 4.5, d);
  if (f > 0) h = lerp(h, Math.min(h, 6.5 + 2.5 * nA(x / 90, z / 90)), f * 0.75);
  // русло
  const k = 1 - smoothstep(w * 0.55, w * 1.35, d);
  if (k > 0) {
    const bed = -8.5 + 2.2 * (d / w);
    h = lerp(h, Math.min(h, bed), k);
  }
  return h;
}

function applyLake(x, z, h) {
  const l = LM.lake;
  const d = Math.hypot(x - l.x, (z - l.z) * 1.2) / l.r;
  const n = nC(x / 130, z / 130) * 0.1;
  const k = 1 - smoothstep(0.65, 1.1, d + n);
  if (k > 0) h = lerp(h, -7 + 5 * d, k);
  return h;
}

function runwayLocal(x, z) {
  const a = LM.airfield;
  const ca = Math.cos(a.ang), sa = Math.sin(a.ang);
  const dx = x - a.x, dz = z - a.z;
  return { u: dx * ca + dz * sa, v: -dx * sa + dz * ca };
}

export function initHeightmap(seed = MAP.seed) {
  nA = makeNoise(seed); nB = makeNoise(seed + 17); nC = makeNoise(seed + 71); nD = makeNoise(seed + 313);
  flats.length = 0;
  buildRoads();
  // для візуально плоских ділянок вирівнюємо до висоти навколо центру
  const base = (o) => clamp(applyLake(o.x, o.z, applyRiver(o.x, o.z, rawHeight(o.x, o.z))), 9, 60);
  addFlat(LM.base.x, LM.base.z, LM.base.r, 70, base(LM.base));
  addFlat(LM.city.x, LM.city.z, LM.city.r, 180, base(LM.city), 0.96);
  addFlat(LM.villageA.x, LM.villageA.z, LM.villageA.r, 110, base(LM.villageA), 0.85);
  addFlat(LM.villageB.x, LM.villageB.z, LM.villageB.r, 110, base(LM.villageB), 0.85);
  addFlat(LM.villageC.x, LM.villageC.z, LM.villageC.r, 90, base(LM.villageC), 0.85);
  addFlat(LM.industry.x, LM.industry.z, LM.industry.r, 150, base(LM.industry), 0.97);
  addFlat(LM.windfarm.x, LM.windfarm.z, 60, 120, base(LM.windfarm), 0.4);
  const af = LM.airfield;
  const afLevel = base(af);
  af.level = afLevel;
  // мости — вирівнюємо підходи
  for (const b of BRIDGES) {
    const w = riverWidth(b.z);
    addFlat(b.x - w - 95, b.z, 60, 85, BRIDGE_LEVEL - 0.2, 1);
    addFlat(b.x + w + 95, b.z, 60, 85, BRIDGE_LEVEL - 0.2, 1);
  }
}

export const AIRFIELD_LEVEL = () => LM.airfield.level || 12;

export function heightAt(x, z) {
  let h = rawHeight(x, z);
  h = applyRiver(x, z, h);
  h = applyLake(x, z, h);
  for (let i = 0; i < flats.length; i++) {
    const f = flats[i];
    const d = Math.hypot(x - f.x, z - f.z);
    if (d < f.r + f.blend) {
      const t = (1 - smoothstep(f.r, f.r + f.blend, d)) * f.strength;
      h = lerp(h, f.level, t);
    }
  }
  // аеродром (прямокутник з плавним переходом)
  const a = LM.airfield;
  if (a.level !== undefined) {
    const { u, v } = runwayLocal(x, z);
    const du = Math.max(0, Math.abs(u) - a.len / 2), dv = Math.max(0, Math.abs(v) - 130);
    const d = Math.hypot(du, dv);
    if (d < 160) h = lerp(h, a.level, 1 - smoothstep(0, 160, d));
  }
  // краї світу — спуск у море
  const e = Math.max(Math.abs(x), Math.abs(z));
  if (e > H - 380) h -= smoothstep(H - 380, H + 120, e) * 70;
  return h;
}

export function slopeAt(x, z) {
  const e = 4;
  const dx = heightAt(x + e, z) - heightAt(x - e, z);
  const dz = heightAt(x, z + e) - heightAt(x, z - e);
  return Math.hypot(dx, dz) / (2 * e);
}

export function normalAt(x, z, out) {
  const e = 3;
  const dx = heightAt(x + e, z) - heightAt(x - e, z);
  const dz = heightAt(x, z + e) - heightAt(x, z - e);
  const l = Math.hypot(dx, 2 * e, dz);
  out[0] = -dx / l; out[1] = 2 * e / l; out[2] = -dz / l;
  return out;
}

// ── Зонування ──
export function urbanMask(x, z) {
  // 1 в місті, до 0 за межами
  const c = LM.city;
  return 1 - smoothstep(c.r * 0.9, c.r * 1.05, Math.hypot(x - c.x, z - c.z));
}
export function inCircle(o, x, z, k = 1) { return Math.hypot(x - o.x, z - o.z) < o.r * k; }

export function forestMask(x, z) {
  let f = fbm(nD, x / 430 + 3.3, z / 430 - 1.7, 4);
  // більше лісу на півночі та у передгір'ях
  f += 0.25 * smoothstep(-300, -1500, z);
  const m = LM.mountain;
  const dm = Math.hypot(x - m.x, z - m.z) / m.r;
  f += 0.28 * (1 - smoothstep(0.3, 1.0, dm));
  return f;
}

export function fieldCell(x, z) {
  // повертає {id, stripe, rnd}
  const ang = 0.45 + 0.35 * Math.sin(x / 1900) + 0.25 * Math.cos(z / 1500);
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const u = x * ca + z * sa, v = -x * sa + z * ca;
  const cs = 115 + 45 * Math.sin(Math.floor(v / 400) * 1.7);
  const iu = Math.floor(u / cs), iv = Math.floor(v / (cs * 0.8));
  const r = hash2(iu, iv, 5);
  return { r, stripe: Math.sin(u * 0.55) * 0.5 + 0.5, edge: Math.min(((u / cs) % 1 + 1) % 1, ((v / (cs * 0.8)) % 1 + 1) % 1) };
}

export function nearestWindfarm(x, z) { return Math.hypot(x - LM.windfarm.x, z - LM.windfarm.z); }

// кольори поверхні [r,g,b] 0..1
const FIELD_COLORS = [
  [0.83, 0.70, 0.26],  // пшениця
  [0.36, 0.56, 0.20],  // зелені посіви
  [0.92, 0.74, 0.08],  // соняшники
  [0.42, 0.31, 0.20],  // рілля
  [0.52, 0.62, 0.26],  // лука
  [0.70, 0.62, 0.30],  // стерня
  [0.28, 0.48, 0.18],  // кукурудза
];

export function surfaceColor(x, z, h, slope, out) {
  const n1 = nC(x / 45, z / 45), n2 = nA(x / 12, z / 12);
  const noiseMul = 1 + n1 * 0.08 + n2 * 0.05;
  let r, g, b;
  const forest = forestMask(x, z);
  const urban = urbanMask(x, z);
  if (h < -0.5) { r = 0.30; g = 0.27; b = 0.20; }
  else if (h < 1.6) { r = 0.70; g = 0.64; b = 0.46; }
  else if (h > 520 || (h > 430 && slope > 0.55)) { r = 0.82; g = 0.84; b = 0.88; }
  else if (h > 300 && slope > 0.42 || slope > 0.8) { r = 0.45; g = 0.43; b = 0.40; }
  else if (h > 330) { r = 0.42; g = 0.47; b = 0.30; }
  else if (forest > 0.1 && slope < 0.75) { r = 0.16; g = 0.31; b = 0.13; if (forest < 0.2) { r += 0.12; g += 0.1; } }
  else if (slope > 0.45) { r = 0.46; g = 0.43; b = 0.32; }
  else {
    const ag = 1 - smoothstep(110, 160, h);
    if (ag > 0.5 && slope < 0.2) {
      const fc = fieldCell(x, z);
      const col = FIELD_COLORS[Math.floor(fc.r * FIELD_COLORS.length) % FIELD_COLORS.length];
      const sm = 0.9 + fc.stripe * 0.12;
      r = col[0] * sm; g = col[1] * sm; b = col[2] * sm;
      if (fc.edge < 0.04) { r = 0.35; g = 0.42; b = 0.2; } // лісосмуги
    } else { r = 0.52; g = 0.58; b = 0.27; }
  }
  // населені пункти
  const d = (o) => Math.hypot(x - o.x, z - o.z);
  const city = d(LM.city);
  if (city < LM.city.r + 40) {
    const k = 1 - smoothstep(LM.city.r * 0.85, LM.city.r + 40, city);
    r = lerp(r, 0.47, k); g = lerp(g, 0.47, k); b = lerp(b, 0.46, k);
  }
  for (const v of [LM.villageA, LM.villageB, LM.villageC]) {
    const dv = d(v);
    if (dv < v.r) { const k = 1 - smoothstep(v.r * 0.5, v.r, dv); r = lerp(r, 0.40, k * 0.6); g = lerp(g, 0.52, k * 0.6); b = lerp(b, 0.24, k * 0.6); }
  }
  const di = d(LM.industry);
  if (di < LM.industry.r + 30) {
    const k = 1 - smoothstep(LM.industry.r * 0.7, LM.industry.r + 30, di);
    r = lerp(r, 0.42, k); g = lerp(g, 0.41, k); b = lerp(b, 0.39, k);
  }
  const bd = d(LM.base);
  if (bd < LM.base.r + 8) {
    const k = 1 - smoothstep(LM.base.r * 0.6, LM.base.r + 8, bd);
    r = lerp(r, 0.36, k); g = lerp(g, 0.37, k); b = lerp(b, 0.36, k);
    // посадкова площадка + позначки
    if (bd < 14) { r = 0.26; g = 0.27; b = 0.29; }
    if (Math.abs(bd - 11) < 0.5 || (bd < 5 && Math.abs(bd - 3.5) < 0.4)) { r = 0.95; g = 0.82; b = 0.1; }
  }
  // аеродром
  const af = LM.airfield;
  if (af.level !== undefined) {
    const { u, v } = runwayLocal(x, z);
    const inBox = Math.abs(u) < af.len / 2 + 60 && Math.abs(v) < 135;
    if (inBox) {
      const edge = 1 - smoothstep(af.len / 2 + 20, af.len / 2 + 60, Math.abs(u));
      const edgeV = 1 - smoothstep(110, 135, Math.abs(v));
      const kk = Math.min(edge, edgeV);
      r = lerp(r, 0.40, kk * 0.9); g = lerp(g, 0.42, kk * 0.9); b = lerp(b, 0.30, kk * 0.9);
      if (Math.abs(u) < af.len / 2 && Math.abs(v) < af.wid / 2) {
        const crack = nC(x / 5, z / 5) > 0.55 ? 0.05 : 0;
        r = 0.17 + crack; g = 0.17 + crack; b = 0.18 + crack;
        if (Math.abs(v) < 0.8 && ((u % 36) + 36) % 36 < 18 && Math.abs(u) < af.len / 2 - 30) { r = 0.8; g = 0.8; b = 0.78; }
        if (Math.abs(Math.abs(v) - af.wid / 2 + 1.1) < 0.35) { r = 0.75; g = 0.75; b = 0.72; }
        if (Math.abs(Math.abs(u) - af.len / 2 + 10) < 1.2 && Math.abs(v) < af.wid / 2 - 2) { r = 0.75; g = 0.75; b = 0.72; }
      } else if (Math.abs(v) > 60 && Math.abs(v) < 100 && Math.abs(u) < 300) {
        r = 0.30; g = 0.30; b = 0.30;
      }
    }
  }
  // дороги
  const rd = roadDist(x, z);
  if (rd < 9) {
    const core = 1 - smoothstep(4.2, 6.0, rd);
    const shoulder = 1 - smoothstep(5.5, 9, rd);
    r = lerp(r, 0.4, shoulder * 0.4); g = lerp(g, 0.37, shoulder * 0.4); b = lerp(b, 0.28, shoulder * 0.4);
    r = lerp(r, 0.19, core); g = lerp(g, 0.19, core); b = lerp(b, 0.20, core);
  }
  void urban;
  out[0] = clamp(r * noiseMul, 0, 1); out[1] = clamp(g * noiseMul, 0, 1); out[2] = clamp(b * noiseMul, 0, 1);
  return out;
}

// щільність дерев 0..1 у точці (з урахуванням забудови)
export function treeDensity(x, z, h, slope) {
  if (h < 2.2 || h > 440 || slope > 0.9) return 0;
  const f = forestMask(x, z);
  let d = smoothstep(0.1, 0.34, f);
  if (d <= 0 && h > 110) return 0;
  // не ростуть у забудові
  if (inCircle(LM.city, x, z, 1.08) || inCircle(LM.industry, x, z, 1.0) || inCircle(LM.base, x, z, 1.5)) return 0;
  const af = LM.airfield;
  const { u, v } = runwayLocal(x, z);
  if (Math.abs(u) < af.len / 2 + 80 && Math.abs(v) < 150) return 0;
  if (roadDist(x, z) < 11) return 0;
  const rc = Math.abs(x - riverCx(z));
  if (rc < riverWidth(z) * 1.35) return 0;
  if (Math.hypot(x - LM.lake.x, (z - LM.lake.z) * 1.2) < LM.lake.r * 0.95) return 0;
  if (inCircle(LM.windfarm, x, z, 0.9)) return 0;
  // сади навколо сіл
  for (const v2 of [LM.villageA, LM.villageB, LM.villageC]) {
    if (inCircle(v2, x, z, 1.1)) d = Math.max(d, 0.28);
  }
  // лісосмуги вздовж полів
  if (d < 0.1 && h < 120 && slope < 0.2) {
    const fc = fieldCell(x, z);
    if (fc.edge < 0.035) d = 0.55;
  }
  return d;
}

export function groundCoverIsWater(x, z) { return heightAt(x, z) < MAP.waterLevel; }

export function randomSpawn(rng, minR = 6, maxR = 22) {
  const a = rng() * Math.PI * 2, r = minR + rng() * (maxR - minR);
  return { x: LM.base.x + Math.cos(a) * r, z: LM.base.z + Math.sin(a) * r };
}

export { mulberry32 };
