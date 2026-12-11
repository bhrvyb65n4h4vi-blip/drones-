// Процедурні текстури (без зовнішніх файлів)
import * as THREE from 'three';
import { makeNoise, fbm, mulberry32, hash2 } from './util.js';

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function mark(tex) { tex.userData = { shared: true }; return tex; }

// Періодичний градієнтний шум (безшовний тайлинг)
function tileNoise(x, y, P, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const g = (ix, iy) => { const a = hash2(((ix % P) + P) % P, ((iy % P) + P) % P, seed) * 6.2832; return [Math.cos(a), Math.sin(a)]; };
  const dot = (ix, iy, dx, dy) => { const v = g(ix, iy); return v[0] * dx + v[1] * dy; };
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const u = fade(xf), v = fade(yf);
  const n00 = dot(xi, yi, xf, yf), n10 = dot(xi + 1, yi, xf - 1, yf), n01 = dot(xi, yi + 1, xf, yf - 1), n11 = dot(xi + 1, yi + 1, xf - 1, yf - 1);
  return (n00 + (n10 - n00) * u + (n01 - n00) * v + (n00 - n10 - n01 + n11) * u * v) * 1.4;
}

// Детальна текстура ґрунту/трави (середнє ≈ 0.8, множник на колір вершин). Безшовна.
export function makeDetailTexture(renderer) {
  const S = 256;
  const data = new Uint8Array(S * S * 4);
  const rnd = mulberry32(8);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    let f = 0, amp = 1, norm = 0, P = 4;
    for (let o = 0; o < 5; o++) { f += tileNoise(u * P, v * P, P, 11 + o) * amp; norm += amp; amp *= 0.55; P *= 2; }
    f /= norm;
    const grain = (rnd() - 0.5) * 0.07;
    const val = Math.max(0.35, Math.min(1, 0.82 + f * 0.4 + grain));
    const k = (y * S + x) * 4;
    data[k] = data[k + 1] = data[k + 2] = Math.round(val * 255);
    data[k + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;
  tex.needsUpdate = true;
  return mark(tex);
}

// Нормаль-мапа води
export function makeWaterNormal() {
  const S = 256;
  const h = new Float32Array(S * S);
  const rnd = mulberry32(99);
  const waves = [];
  for (let i = 0; i < 14; i++) waves.push({ kx: Math.floor(rnd() * 9) + 1, ky: Math.floor(rnd() * 9) + 1, ph: rnd() * 6.28, a: 0.35 + rnd() * 0.65, sx: rnd() < 0.5 ? -1 : 1 });
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let v = 0;
    for (const w of waves) v += Math.sin((x / S * w.kx + y / S * w.ky * w.sx) * 6.2832 + w.ph) * w.a / (w.kx + w.ky) * 4;
    h[y * S + x] = v;
  }
  const data = new Uint8Array(S * S * 4);
  const at = (x, y) => h[((y + S) % S) * S + ((x + S) % S)];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * 5, dy = (at(x, y + 1) - at(x, y - 1)) * 5;
    const l = Math.hypot(dx, dy, 1);
    const k = (y * S + x) * 4;
    data[k] = Math.round((-dx / l * 0.5 + 0.5) * 255);
    data[k + 1] = Math.round((-dy / l * 0.5 + 0.5) * 255);
    data[k + 2] = Math.round((1 / l * 0.5 + 0.5) * 255);
    data[k + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return mark(tex);
}

// Хмара (м'який спрайт)
export function makeCloudTexture() {
  const S = 128;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  g.clearRect(0, 0, S, S);
  const rnd = mulberry32(7);
  for (let i = 0; i < 28; i++) {
    const x = S * (0.25 + rnd() * 0.5), y = S * (0.35 + rnd() * 0.3), r = S * (0.12 + rnd() * 0.2);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,0.35)');
    gr.addColorStop(0.55, 'rgba(255,255,255,0.14)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return mark(tex);
}

// Карбонове плетіння
export function makeCarbonTexture() {
  const S = 64;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  g.fillStyle = '#16181b'; g.fillRect(0, 0, S, S);
  const cell = S / 8;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const horiz = (x + y) % 2 === 0;
    const gr = horiz ? g.createLinearGradient(0, y * cell, 0, (y + 1) * cell) : g.createLinearGradient(x * cell, 0, (x + 1) * cell, 0);
    gr.addColorStop(0, '#2a2d33'); gr.addColorStop(0.5, '#0f1012'); gr.addColorStop(1, '#2a2d33');
    g.fillStyle = gr;
    g.fillRect(x * cell + 0.5, y * cell + 0.5, cell - 1, cell - 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return mark(tex);
}

// Піксельний камуфляж
export function makeCamoTexture(primary = '#56653a') {
  const S = 128;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  const base = new THREE.Color(primary);
  const cols = [base.clone().multiplyScalar(0.75), base.clone(), base.clone().lerp(new THREE.Color('#c9b87a'), 0.45), base.clone().multiplyScalar(0.4)];
  const rnd = mulberry32(31);
  const cell = 8;
  g.fillStyle = '#' + cols[1].getHexString(); g.fillRect(0, 0, S, S);
  for (let y = 0; y < S / cell; y++) for (let x = 0; x < S / cell; x++) {
    const r = rnd();
    g.fillStyle = '#' + cols[r < 0.3 ? 0 : r < 0.6 ? 1 : r < 0.82 ? 2 : 3].getHexString();
    g.fillRect(x * cell, y * cell, cell, cell);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  return tex;
}

// Прапор України (на корпус)
export function makeFlagTexture() {
  const c = canvas(96, 64);
  const g = c.getContext('2d');
  g.fillStyle = '#0057b7'; g.fillRect(0, 0, 96, 32);
  g.fillStyle = '#ffd700'; g.fillRect(0, 32, 96, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return mark(tex);
}

// Тризуб (спрощений символ) для корпусу дрона
export function makeEmblemTexture() {
  const S = 128;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  g.clearRect(0, 0, S, S);
  g.strokeStyle = '#ffd700'; g.fillStyle = '#ffd700';
  g.lineWidth = 7; g.lineCap = 'round'; g.lineJoin = 'round';
  // центральний зубець
  g.beginPath(); g.moveTo(64, 14); g.lineTo(64, 108); g.stroke();
  g.beginPath(); g.moveTo(64, 10); g.lineTo(54, 30); g.lineTo(64, 26); g.lineTo(74, 30); g.closePath(); g.fill();
  // бічні зубці
  for (const s of [-1, 1]) {
    g.beginPath(); g.moveTo(64 + s * 34, 22);
    g.lineTo(64 + s * 34, 70);
    g.quadraticCurveTo(64 + s * 34, 92, 64, 94);
    g.stroke();
    g.beginPath(); g.moveTo(64 + s * 34, 16); g.lineTo(64 + s * 27, 34); g.lineTo(64 + s * 41, 34); g.closePath(); g.fill();
  }
  g.beginPath(); g.moveTo(40, 102); g.lineTo(88, 102); g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return mark(tex);
}

export function makeGlowTexture() {
  const S = 64;
  const c = canvas(S, S);
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.25, 'rgba(255,255,255,0.45)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return mark(tex);
}

export function makeLabelTexture(text, color = '#ffffff', sub = '') {
  const c = canvas(256, 64);
  const g = c.getContext('2d');
  g.clearRect(0, 0, 256, 64);
  g.font = '600 28px "Segoe UI", Roboto, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,0.65)';
  g.strokeText(text, 128, sub ? 22 : 32);
  g.fillStyle = color; g.fillText(text, 128, sub ? 22 : 32);
  if (sub) {
    g.font = '500 20px "Segoe UI", Roboto, sans-serif';
    g.strokeText(sub, 128, 46); g.fillStyle = 'rgba(255,255,255,0.8)'; g.fillText(sub, 128, 46);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
