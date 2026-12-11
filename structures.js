// Споруди: місто, села, промзона, аеродром, мости, вітропарк, база + колізії
import * as THREE from 'three';
import { MAP } from './config.js';
import { LM, BRIDGES, BRIDGE_LEVEL, riverWidth, heightAt, roadDist, inCircle } from './heightmap.js';
import { mulberry32, hash2, clamp, smoothstep } from './util.js';
import { mergeColored, T } from './geomutil.js';
import { SKY_UNIFORMS } from './sky.js';
import { makeFlagTexture } from './textures.js';

const CELL = 64;

// ── Матеріал зі "світними" вікнами ──
function windowMaterial({ cellW = 3.6, cellH = 3.3, windows = true, roughness = 0.82 } = {}) {
  const mat = new THREE.MeshStandardMaterial({ roughness, metalness: 0.05, color: 0xffffff });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = SKY_UNIFORMS.uNight;
    shader.uniforms.uSkyTint = SKY_UNIFORMS.uSkyTint;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPosS;\nvarying vec3 vWNrmS;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          mat4 im = mat4(1.0);
          #ifdef USE_INSTANCING
            im = instanceMatrix;
          #endif
          vWPosS = (modelMatrix * im * vec4(transformed, 1.0)).xyz;
          vWNrmS = normalize(mat3(modelMatrix) * mat3(im) * objectNormal);
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPosS;\nvarying vec3 vWNrmS;\nuniform float uNight;\nuniform vec3 uSkyTint;\nfloat gWin = 0.0; float gLit = 0.0;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${windows ? `
        {
          vec3 wn = normalize(vWNrmS);
          if (abs(wn.y) < 0.5) {
            float u = dot(vWPosS.xz, vec2(-wn.z, wn.x));
            vec2 cell = vec2(floor(u / ${cellW.toFixed(2)}), floor(vWPosS.y / ${cellH.toFixed(2)}));
            vec2 f = vec2(fract(u / ${cellW.toFixed(2)}), fract(vWPosS.y / ${cellH.toFixed(2)}));
            float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.25, f.y) * step(f.y, 0.78) * step(1.0, cell.y);
            float rnd = fract(sin(dot(cell + floor(vWPosS.xz * 0.05), vec2(12.9898, 78.233))) * 43758.5453);
            gWin = win; gLit = step(0.6, rnd);
            vec3 glass = vec3(0.06, 0.09, 0.13) + uSkyTint * 0.14;
            diffuseColor.rgb = mix(diffuseColor.rgb, glass, win * 0.92);
          }
        }` : ''}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.16, gWin);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += gWin * gLit * uNight * vec3(1.0, 0.76, 0.42) * 1.5;');
  };
  mat.customProgramCacheKey = () => `win${windows}${cellW}${cellH}`;
  return mat;
}

const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
unitBox.userData = { shared: true };

export class Structures {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'structures';
    scene.add(this.group);
    this.boxes = [];
    this.cyls = [];
    this.hash = new Map();
    this.emitters = [];
    this.turbines = [];
    this.flags = [];
    this.beaconList = [];
    this.windsock = null;
    this.landmarks = [];
    this.rnd = mulberry32(2024);
    this.matCity = windowMaterial({ cellW: 3.6, cellH: 3.3 });
    this.matHouse = windowMaterial({ cellW: 3.4, cellH: 2.9, windows: false, roughness: 0.9 });
    this.matMetal = windowMaterial({ windows: false, roughness: 0.6 });
    this.matMerged = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.15 });
    this.matRoof = new THREE.MeshStandardMaterial({ vertexColors: false, roughness: 0.85, metalness: 0.05, flatShading: true });
    this.flagTex = makeFlagTexture();
    this.windDir = 0.8;
    this.time = 0;
  }

  // ── колайдери ──
  _hashAdd(minx, minz, maxx, maxz, ref) {
    for (let x = Math.floor(minx / CELL); x <= Math.floor(maxx / CELL); x++) for (let z = Math.floor(minz / CELL); z <= Math.floor(maxz / CELL); z++) {
      const k = x * 4096 + z;
      let a = this.hash.get(k);
      if (!a) this.hash.set(k, (a = []));
      a.push(ref);
    }
  }
  addBox(x0, y0, z0, x1, y1, z1) {
    const b = { t: 0, x0, y0, z0, x1, y1, z1 };
    this.boxes.push(b);
    this._hashAdd(x0, z0, x1, z1, b);
  }
  addCyl(x, z, r, y0, y1) {
    const c = { t: 1, x, z, r, y0, y1 };
    this.cyls.push(c);
    this._hashAdd(x - r, z - r, x + r, z + r, c);
  }

  // Контакти кулі з об'єктами. out — масив для повторного використання
  collide(p, r, out) {
    let n = 0;
    const cx0 = Math.floor((p.x - r) / CELL), cx1 = Math.floor((p.x + r) / CELL);
    const cz0 = Math.floor((p.z - r) / CELL), cz1 = Math.floor((p.z + r) / CELL);
    for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
      const arr = this.hash.get(cx * 4096 + cz);
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const o = arr[i];
        let nx, ny, nz, depth;
        if (o.t === 0) {
          const qx = clamp(p.x, o.x0, o.x1), qy = clamp(p.y, o.y0, o.y1), qz = clamp(p.z, o.z0, o.z1);
          let dx = p.x - qx, dy = p.y - qy, dz = p.z - qz;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > r * r) continue;
          if (d2 > 1e-8) { const d = Math.sqrt(d2); nx = dx / d; ny = dy / d; nz = dz / d; depth = r - d; }
          else {
            // центр усередині: виштовхуємо по найменшій осі
            const dxs = [p.x - o.x0, o.x1 - p.x, p.y - o.y0, o.y1 - p.y, p.z - o.z0, o.z1 - p.z];
            let m = 0; for (let k = 1; k < 6; k++) if (dxs[k] < dxs[m]) m = k;
            nx = ny = nz = 0;
            if (m === 0) nx = -1; else if (m === 1) nx = 1; else if (m === 2) ny = -1; else if (m === 3) ny = 1; else if (m === 4) nz = -1; else nz = 1;
            depth = dxs[m] + r;
          }
        } else {
          if (p.y + r < o.y0 || p.y - r > o.y1) continue;
          const qy = clamp(p.y, o.y0, o.y1);
          let dx = p.x - o.x, dz = p.z - o.z;
          const dh = Math.hypot(dx, dz);
          const dy = p.y - qy;
          const dd = Math.hypot(Math.max(dh - o.r, 0), dy);
          if (dd > r) continue;
          if (dh > o.r) {
            const ex = dx / dh, ez = dz / dh;
            const ox = o.x + ex * o.r, oz = o.z + ez * o.r;
            const vx = p.x - ox, vy = dy, vz = p.z - oz;
            const l = Math.hypot(vx, vy, vz) || 1;
            nx = vx / l; ny = vy / l; nz = vz / l; depth = r - l;
          } else if (Math.abs(dy) > 1e-6) {
            nx = 0; ny = Math.sign(dy); nz = 0; depth = r - Math.abs(dy);
          } else {
            const l = dh || 1; nx = dx / l; ny = 0; nz = dz / l; depth = o.r - dh + r;
          }
        }
        if (depth <= 0) continue;
        let c = out[n];
        if (!c) c = out[n] = { nx: 0, ny: 1, nz: 0, depth: 0 };
        c.nx = nx; c.ny = ny; c.nz = nz; c.depth = depth;
        n++;
        if (n >= 6) return n;
      }
    }
    return n;
  }

  _footMin(x, z, w, d) {
    let m = 1e9;
    for (const [ox, oz] of [[0, 0], [-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]]) m = Math.min(m, heightAt(x + ox, z + oz));
    return m;
  }
  _footOk(x, z, w, d, avoidRoad = true) {
    for (const [ox, oz] of [[0, 0], [-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]]) {
      if (heightAt(x + ox, z + oz) < 3) return false;
      if (avoidRoad && roadDist(x + ox, z + oz) < 6) return false;
    }
    return true;
  }

  _instMesh(geo, mat, items, shadow = true) {
    // items: [{x,y,z,sx,sy,sz,ry,color}]
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    items.forEach((it, i) => {
      q.setFromAxisAngle(up, it.ry || 0);
      p.set(it.x, it.y, it.z); s.set(it.sx, it.sy, it.sz);
      m.compose(p, q, s);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, c.set(it.color === undefined ? 0xffffff : it.color));
    });
    mesh.count = items.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = shadow; mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    this.group.add(mesh);
    return mesh;
  }

  // ═══════════ МІСТО ═══════════
  buildCity() {
    const c = LM.city, rnd = mulberry32(77);
    const palette = [0xcfc8bb, 0xb9bcc0, 0xd9d2c0, 0xa9b0b8, 0xd6c8b0, 0xc9b8a6, 0xe0ddd5, 0xbfae9c];
    const glass = [0x7e93a8, 0x6f8190, 0x8aa0b4, 0x5f7284];
    const items = [], roofItems = [], towers = [];
    const pitch = 66;
    const n = Math.ceil(c.r / pitch);
    for (let gx = -n; gx <= n; gx++) for (let gz = -n; gz <= n; gz++) {
      const bx = c.x + gx * pitch, bz = c.z + gz * pitch;
      const dist = Math.hypot(bx - c.x, bz - c.z);
      if (dist > c.r * 0.97) continue;
      const centrality = 1 - dist / c.r;
      const r0 = hash2(gx, gz, 11);
      if (r0 < 0.1) continue; // парки / площі
      const layout = hash2(gx, gz, 12);
      const places = [];
      if (layout < 0.3) places.push([0, 0, 40, 40]);                                    // один великий
      else if (layout < 0.6) places.push([-15, -15, 24, 24], [15, 15, 24, 24]);        // два
      else if (layout < 0.82) places.push([0, -16, 52, 13], [0, 16, 52, 13]);          // дві "хрущовки"
      else places.push([-15, -15, 22, 22], [15, -15, 22, 22], [-15, 15, 22, 22], [15, 15, 22, 22]);
      places.forEach(([ox, oz, w0, d0], k) => {
        const x = bx + ox + (rnd() - 0.5) * 3, z = bz + oz + (rnd() - 0.5) * 3;
        const tall = rnd() < 0.08 + centrality * 0.22;
        let w = w0 * (0.8 + rnd() * 0.2), d = d0 * (0.8 + rnd() * 0.2);
        let h;
        if (tall) { w = Math.min(w, 26); d = Math.min(d, 26); h = 55 + centrality * 80 * rnd() + rnd() * 20; }
        else h = 12 + rnd() * 20 + centrality * 22 * rnd();
        if (w0 > 40 && d0 > 30 && !tall) h *= 0.8;
        if (!this._footOk(x, z, w, d)) return;
        const base = this._footMin(x, z, w, d) - 0.6;
        const col = tall ? glass[Math.floor(rnd() * glass.length)] : palette[Math.floor(rnd() * palette.length)];
        items.push({ x, y: base, z, sx: w, sy: h, sz: d, color: col });
        this.addBox(x - w / 2, base, z - d / 2, x + w / 2, base + h, z + d / 2);
        if (rnd() < 0.6) {
          const rw = w * (0.2 + rnd() * 0.25), rd = d * (0.2 + rnd() * 0.25);
          roofItems.push({ x: x + (rnd() - 0.5) * w * 0.4, y: base + h, z: z + (rnd() - 0.5) * d * 0.4, sx: rw, sy: 2.2 + rnd() * 2, sz: rd, color: 0x6a6d72 });
        }
        if (tall) towers.push({ x, z, top: base + h });
      });
    }
    this._instMesh(unitBox, this.matCity, items);
    this._instMesh(unitBox, this.matMetal, roofItems, false);
    // антени та сигнальні вогні на висотках
    towers.sort((a, b) => b.top - a.top);
    towers.slice(0, 10).forEach((t) => this.beaconList.push([t.x, t.top + 8, t.z]));
    const antennaParts = towers.slice(0, 10).map((t) => ({ geo: new THREE.CylinderGeometry(0.25, 0.4, 14, 5), color: 0x9a9aa0, matrix: T(t.x, t.top + 7, t.z) }));
    if (antennaParts.length) { const m = new THREE.Mesh(mergeColored(antennaParts), this.matMerged); m.castShadow = true; this.group.add(m); }
    if (towers.length) {
      this.landmarks.push({ id: 'cityTower', name: 'Висотка', x: towers[0].x, z: towers[0].z, y: towers[0].top + 25 });
      // прапор на найвищій будівлі
      this._flag(towers[0].x + 3, towers[0].top + 14, towers[0].z, 18);
    }
    this.landmarks.push({ id: 'city', name: 'Центр міста', x: c.x, z: c.z, y: heightAt(c.x, c.z) + 120 });
    // інфо
    this.cityBuildings = items.length;
  }

  // ═══════════ СЕЛА ═══════════
  buildVillages() {
    const walls = [], roofs = [], churches = [];
    const wallCols = [0xf2efe6, 0xf4ecd0, 0xdce6f0, 0xf0e4c6, 0xe9f0e0, 0xf6f6f2, 0xd8e4ee];
    const roofCols = [0xa8402c, 0x8a3a2a, 0x3f6a4a, 0x5a5a62, 0x2c5a8a, 0x7a4a2c];
    const rnd = mulberry32(404);
    for (const v of [LM.villageA, LM.villageB, LM.villageC]) {
      const pts = [];
      const target = Math.round(v.r / 4.2);
      let tries = 0;
      while (pts.length < target && tries++ < 4000) {
        const a = rnd() * 6.283, rr = Math.sqrt(rnd()) * v.r * 0.82;
        const x = v.x + Math.cos(a) * rr, z = v.z + Math.sin(a) * rr;
        let ok = true;
        for (const p of pts) if (Math.hypot(p[0] - x, p[1] - z) < 20) { ok = false; break; }
        if (!ok) continue;
        if (Math.hypot(x - v.x, z - v.z) < 24) continue; // місце під церкву/площу
        const w = 7 + rnd() * 4, d = 5 + rnd() * 3;
        const swap = rnd() < 0.5;
        const W = swap ? d : w, D = swap ? w : d;
        if (!this._footOk(x, z, W + 2, D + 2)) continue;
        pts.push([x, z]);
        const base = this._footMin(x, z, W, D) - 0.3;
        const wh = 2.7 + rnd() * 0.4;
        walls.push({ x, y: base, z, sx: W, sy: wh, sz: D, color: wallCols[Math.floor(rnd() * wallCols.length)] });
        roofs.push({ x, y: base + wh, z, sx: W * 1.18, sy: 2.0 + rnd() * 0.7, sz: D * 1.18, ry: Math.PI / 4, color: roofCols[Math.floor(rnd() * roofCols.length)] });
        this.addBox(x - W / 2, base, z - D / 2, x + W / 2, base + wh + 2.2, z + D / 2);
      }
      churches.push(v);
    }
    this._instMesh(unitBox, this.matHouse, walls);
    // дахи — чотирисхилі (піраміда)
    const roofGeo = new THREE.ConeGeometry(0.7071, 1, 4).translate(0, 0.5, 0);
    roofGeo.userData = { shared: true };
    // конус має радіус 0.7071 → після повороту на 45° займає квадрат 1×1
    this._instMesh(roofGeo, this.matRoof, roofs);
    // церкви
    for (const v of churches) {
      const parts = [];
      parts.push({ geo: new THREE.BoxGeometry(9, 8, 14), color: 0xf4f2ea, matrix: T(0, 4, 0) });
      parts.push({ geo: new THREE.BoxGeometry(6, 6, 6), color: 0xf4f2ea, matrix: T(0, 11, 0) });
      parts.push({ geo: new THREE.CylinderGeometry(2.6, 2.6, 3, 10), color: 0xf4f2ea, matrix: T(0, 15.5, 0) });
      parts.push({ geo: new THREE.SphereGeometry(2.9, 12, 8, 0, 6.283, 0, 1.7), color: 0xe9b923, matrix: T(0, 17, 0) });
      parts.push({ geo: new THREE.CylinderGeometry(0.12, 0.12, 2.6, 5), color: 0xe9b923, matrix: T(0, 21.4, 0) });
      parts.push({ geo: new THREE.SphereGeometry(1.4, 8, 6, 0, 6.283, 0, 1.7), color: 0x2f7fd0, matrix: T(0, 12, 8.2) });
      parts.push({ geo: new THREE.BoxGeometry(3, 12, 3), color: 0xf4f2ea, matrix: T(0, 6, 8.3) });
      parts.push({ geo: new THREE.SphereGeometry(2.0, 10, 7, 0, 6.283, 0, 1.7), color: 0xe9b923, matrix: T(0, 12.4, 8.3) });
      const m = new THREE.Mesh(mergeColored(parts), this.matMerged);
      const gy = this._footMin(v.x, v.z, 10, 16) - 0.3;
      m.position.set(v.x, gy, v.z);
      m.castShadow = true; m.receiveShadow = true;
      this.group.add(m);
      this.addBox(v.x - 4.6, gy, v.z - 7.2, v.x + 4.6, gy + 10, v.z + 7.2);
      this.addCyl(v.x, v.z, 2.8, gy + 10, gy + 22);
      this.landmarks.push({ id: 'church_' + v.name, name: 'Церква, ' + v.name, x: v.x, z: v.z, y: gy + 32 });
    }
  }

  // ═══════════ ПРОМЗОНА ═══════════
  buildIndustry() {
    const I = LM.industry, rnd = mulberry32(909);
    const gy = (x, z) => heightAt(x, z);
    const sheds = [], containers = [];
    // великі ангари/цехи
    const shedDefs = [
      [-130, -90, 90, 22, 36], [-20, -120, 70, 18, 30], [90, -80, 60, 16, 44], [-120, 40, 50, 20, 70], [20, 60, 100, 15, 34], [140, 70, 40, 24, 40],
    ];
    for (const [ox, oz, w, h, d] of shedDefs) {
      const x = I.x + ox, z = I.z + oz;
      const base = this._footMin(x, z, w, d) - 0.3;
      sheds.push({ x, y: base, z, sx: w, sy: h, sz: d, color: [0x8c9199, 0x9aa09a, 0xb0a490, 0x7c8590][Math.floor(rnd() * 4)] });
      sheds.push({ x, y: base + h, z, sx: w + 1.2, sy: 1.6, sz: d + 1.2, color: 0x5e6268 });
      this.addBox(x - w / 2, base, z - d / 2, x + w / 2, base + h + 1.6, z + d / 2);
    }
    this._instMesh(unitBox, this.matMetal, sheds);
    // контейнери
    const ccols = [0xb5412e, 0x2f6aa8, 0x3d7a4a, 0xd0a030, 0x7a7f86, 0x8a3b6a];
    for (let s = 0; s < 6; s++) {
      const sx = I.x - 180 + s * 12 + (s > 2 ? 40 : 0), sz = I.z + 130 + (s % 2) * 3;
      const rows = 3 + Math.floor(rnd() * 3);
      for (let r = 0; r < rows; r++) for (let st = 0; st < 3; st++) {
        const x = sx, z = sz + r * 2.9, base = this._footMin(x, z, 12, 2.5);
        containers.push({ x, y: base + st * 2.6, z, sx: 12.2, sy: 2.6, sz: 2.5, color: ccols[Math.floor(rnd() * ccols.length)] });
      }
      const base = this._footMin(sx, sz, 12, rows * 2.9);
      this.addBox(sx - 6.1, base, sz - 1.3, sx + 6.1, base + 7.8, sz + rows * 2.9);
    }
    this._instMesh(unitBox, this.matMetal, containers);
    // резервуари
    const parts = [];
    const tanks = [[170, -20, 12, 16], [170, 20, 12, 16], [195, 0, 10, 13], [-40, 150, 9, 11], [-20, 170, 9, 11]];
    for (const [ox, oz, r, h] of tanks) {
      const x = I.x + ox, z = I.z + oz, base = gy(x, z);
      parts.push({ geo: new THREE.CylinderGeometry(r, r, h, 20), color: 0xb9bfc4, matrix: T(x, base + h / 2, z) });
      parts.push({ geo: new THREE.SphereGeometry(r, 16, 6, 0, 6.283, 0, 1.4), color: 0xa8aeb4, matrix: T(x, base + h, z, 0, 0, 0, 1, 0.35, 1) });
      parts.push({ geo: new THREE.TorusGeometry(r + 0.05, 0.25, 4, 20), color: 0x80868c, matrix: T(x, base + h * 0.6, z, Math.PI / 2, 0, 0) });
      this.addCyl(x, z, r, base, base + h + 3);
    }
    // труби між резервуарами
    parts.push({ geo: new THREE.CylinderGeometry(0.5, 0.5, 60, 6), color: 0x8a5a3a, matrix: T(I.x + 182, gy(I.x + 182, I.z) + 5, I.z, Math.PI / 2, 0, 0) });
    // димарі
    const chim = [[-60, -20, 90, 4.5], [-40, -30, 70, 3.6]];
    for (const [ox, oz, h, r] of chim) {
      const x = I.x + ox, z = I.z + oz, base = gy(x, z);
      const seg = 6;
      for (let i = 0; i < seg; i++) {
        parts.push({ geo: new THREE.CylinderGeometry(r * (1 - (i + 1) / seg * 0.4), r * (1 - i / seg * 0.4), h / seg, 14), color: i % 2 ? 0xd8d8d8 : 0xc03030, matrix: T(x, base + (i + 0.5) * h / seg, z) });
      }
      this.addCyl(x, z, r, base, base + h);
      this.emitters.push({ x, y: base + h + 1, z, kind: 'smoke', rate: 7, size: r * 1.2 });
      this.beaconList.push([x, base + h + 2, z]);
    }
    this.landmarks.push({ id: 'chimney', name: 'Димар', x: I.x - 60, z: I.z - 20, y: gy(I.x - 60, I.z - 20) + 110 });
    // градирня
    {
      const x = I.x - 150, z = I.z + 130, base = gy(x, z), pts = [];
      for (let i = 0; i <= 12; i++) { const t = i / 12; pts.push(new THREE.Vector2(16 - 5.5 * Math.sin(t * Math.PI * 0.82) + 3 * t * t, t * 62)); }
      const lathe = new THREE.LatheGeometry(pts, 24);
      parts.push({ geo: lathe, color: 0xcfcdc6, matrix: T(x, base, z) });
      this.addCyl(x, z, 14, base, base + 62);
      this.emitters.push({ x, y: base + 63, z, kind: 'steam', rate: 10, size: 9 });
    }
    // кран-естакада
    {
      const x = I.x + 60, z = I.z + 150, base = gy(x, z);
      for (const ox of [-18, 18]) for (const oz of [-4, 4]) parts.push({ geo: new THREE.BoxGeometry(1.2, 22, 1.2), color: 0xd9a21b, matrix: T(x + ox, base + 11, z + oz) });
      parts.push({ geo: new THREE.BoxGeometry(42, 1.4, 11), color: 0xd9a21b, matrix: T(x, base + 22, z) });
      parts.push({ geo: new THREE.BoxGeometry(6, 3, 5), color: 0x4a4e55, matrix: T(x + 4, base + 20, z) });
      this.addBox(x - 19, base + 20, z - 6, x + 19, base + 23.5, z + 6);
      for (const ox of [-18, 18]) this.addBox(x + ox - 1, base, z - 5, x + ox + 1, base + 21, z + 5);
    }
    const m = new THREE.Mesh(mergeColored(parts), this.matMerged);
    m.castShadow = true; m.receiveShadow = true;
    this.group.add(m);
  }

  // ═══════════ АЕРОДРОМ ═══════════
  buildAirfield() {
    const a = LM.airfield, rnd = mulberry32(31);
    const ca = Math.cos(a.ang), sa = Math.sin(a.ang);
    const W = (u, v) => [a.x + u * ca - v * sa, a.z + u * sa + v * ca];
    const level = a.level;
    const parts = [];
    const hangars = [[-240, -95], [-170, -95], [-100, -95], [40, -95], [150, -100]];
    hangars.forEach(([u, v], i) => {
      const [x, z] = W(u, v);
      const broken = i === 3;
      const len = 38, wid = 30, hgt = 12;
      const g = new THREE.Group();
      // арка
      const arch = new THREE.CylinderGeometry(wid / 2, wid / 2, len, 18, 1, true, 0, Math.PI).rotateZ(Math.PI / 2).rotateY(Math.PI / 2);
      // Cylinder: вісь Y → повертаємо щоб арка йшла вздовж локальної Z
      arch.rotateX(0);
      const archMat = new THREE.MeshStandardMaterial({ color: broken ? 0x6a5a4a : 0x8b9099, roughness: 0.7, metalness: 0.45, side: THREE.DoubleSide, flatShading: true });
      const archMesh = new THREE.Mesh(new THREE.CylinderGeometry(wid / 2, wid / 2, len, 16, 1, true, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2), archMat);
      archMesh.scale.set(1, 1, hgt / (wid / 2));
      // Cylinder після rotateX(π/2): вісь вздовж Z; півколо у верхній півплощині XY
      archMesh.position.y = 0;
      g.add(archMesh);
      const back = new THREE.Mesh(new THREE.CircleGeometry(wid / 2, 16, 0, Math.PI).scale(1, hgt / (wid / 2), 1), new THREE.MeshStandardMaterial({ color: 0x70767e, roughness: 0.8, metalness: 0.2, side: THREE.DoubleSide }));
      back.position.z = -len / 2;
      g.add(back);
      g.rotation.y = -a.ang + Math.PI / 2 * 0;
      g.position.set(x, level, z);
      g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      if (broken) { archMesh.rotation.z = 0.06; }
      this.group.add(g);
      // колізія: два прямокутники (повернутий ангар апроксимуємо AABB)
      const hw = Math.abs(len * ca) / 2 + Math.abs(wid * sa) / 2, hd = Math.abs(len * sa) / 2 + Math.abs(wid * ca) / 2;
      // ангар орієнтований: довга вісь Z локальна → після rotation.y=-ang: напрямок (sin(-ang)...) ; використовуємо консервативний AABB
      const rx = Math.abs(len / 2 * sa) + Math.abs(wid / 2 * ca), rz = Math.abs(len / 2 * ca) + Math.abs(wid / 2 * sa);
      void hw; void hd;
      this.addBox(x - rx, level, z - rz, x + rx, level + hgt * 0.55, z + rz);
      this.addBox(x - rx * 0.6, level, z - rz * 0.6, x + rx * 0.6, level + hgt, z + rz * 0.6);
      if (i === 0) this.landmarks.push({ id: 'hangar', name: 'Ангар', x, z, y: level + hgt + 25 });
    });
    // башта КДП
    {
      const [x, z] = W(-10, 85);
      parts.push({ geo: new THREE.BoxGeometry(9, 16, 9), color: 0xb8b4a8, matrix: T(x, level + 8, z) });
      parts.push({ geo: new THREE.BoxGeometry(12, 4.4, 12), color: 0x4f6e7a, matrix: T(x, level + 18.2, z) });
      parts.push({ geo: new THREE.BoxGeometry(13.5, 0.8, 13.5), color: 0x7b7d82, matrix: T(x, level + 20.8, z) });
      parts.push({ geo: new THREE.CylinderGeometry(0.15, 0.15, 8, 5), color: 0xb0b0b0, matrix: T(x, level + 25, z) });
      this.addBox(x - 4.6, level, z - 4.6, x + 4.6, level + 16, z + 4.6);
      this.addBox(x - 6.5, level + 16, z - 6.5, x + 6.5, level + 21.2, z + 6.5);
      this.landmarks.push({ id: 'atc', name: 'Диспетчерська вежа', x, z, y: level + 34 });
      this.beaconList.push([x, level + 29.5, z]);
    }
    // бочки, контейнери, транспорт
    const junk = [];
    for (let i = 0; i < 38; i++) {
      const [x, z] = W((rnd() - 0.5) * 760, 70 + rnd() * 60);
      const w = 2 + rnd() * 9, d = 2 + rnd() * 3, h = 1.6 + rnd() * 2.2;
      if (!this._footOk(x, z, w, d, false)) continue;
      const base = this._footMin(x, z, w, d);
      junk.push({ x, y: base, z, sx: w, sy: h, sz: d, ry: rnd() * 6.28 * 0 + (rnd() < 0.5 ? 0 : Math.PI / 2), color: [0x6b4a3a, 0x4a5a3a, 0x5a5f66, 0x7a3f2f, 0x3a4a5a][Math.floor(rnd() * 5)] });
      const sw = junk[junk.length - 1].ry ? d : w, sd = junk[junk.length - 1].ry ? w : d;
      this.addBox(x - sw / 2, base, z - sd / 2, x + sw / 2, base + h, z + sd / 2);
    }
    this._instMesh(unitBox, this.matMetal, junk);
    // паливні резервуари
    for (let i = 0; i < 3; i++) {
      const [x, z] = W(-300 + i * 16, 150);
      const base = this._footMin(x, z, 10, 10);
      parts.push({ geo: new THREE.CylinderGeometry(5, 5, 9, 14), color: 0x7a6a5a, matrix: T(x, base + 4.5, z) });
      this.addCyl(x, z, 5, base, base + 9);
    }
    // вогні смуги (позначки)
    const lights = [];
    for (let u = -a.len / 2; u <= a.len / 2; u += 60) for (const v of [-a.wid / 2 - 1.5, a.wid / 2 + 1.5]) {
      const [x, z] = W(u, v);
      lights.push({ x, y: level + 0.25, z, sx: 0.5, sy: 0.5, sz: 0.5, color: 0xffd36a });
    }
    // вітровказівник
    {
      const [x, z] = W(180, 60);
      const base = heightAt(x, z);
      parts.push({ geo: new THREE.CylinderGeometry(0.12, 0.14, 7, 5), color: 0xcccccc, matrix: T(x, base + 3.5, z) });
      const sock = new THREE.Mesh(new THREE.ConeGeometry(0.7, 3.4, 8, 1, true).rotateZ(-Math.PI / 2).translate(1.7, 0, 0), new THREE.MeshStandardMaterial({ color: 0xff6a1a, roughness: 0.9, side: THREE.DoubleSide }));
      sock.position.set(x, base + 6.8, z);
      this.group.add(sock);
      this.windsock = sock;
    }
    const m = new THREE.Mesh(mergeColored(parts), this.matMerged);
    m.castShadow = true; m.receiveShadow = true;
    this.group.add(m);
    this.runwayLights = lights;
    this.landmarks.push({ id: 'runway', name: 'Злітна смуга', x: a.x, z: a.z, y: a.level + 40 });
  }

  // ═══════════ МОСТИ ═══════════
  buildBridges() {
    BRIDGES.forEach((b, bi) => {
      const parts = [];
      const len = b.len, w = 15;
      const y = BRIDGE_LEVEL;
      parts.push({ geo: new THREE.BoxGeometry(len, 1.1, w), color: 0x8f949a, matrix: T(b.x, y - 0.55, b.z) });
      parts.push({ geo: new THREE.BoxGeometry(len, 0.12, w - 1.6), color: 0x232427, matrix: T(b.x, y + 0.04, b.z) });
      for (const s of [-1, 1]) parts.push({ geo: new THREE.BoxGeometry(len, 1.0, 0.5), color: 0xb9bdc2, matrix: T(b.x, y + 0.6, b.z + s * (w / 2 - 0.25)) });
      // опори
      const piers = Math.floor(len / 52);
      for (let i = 1; i < piers; i++) {
        const x = b.x - len / 2 + (len / piers) * i;
        parts.push({ geo: new THREE.BoxGeometry(5, 22, w - 5), color: 0x9a9ea3, matrix: T(x, y - 12, b.z) });
        this.addBox(x - 2.5, -9, b.z - (w - 5) / 2, x + 2.5, y - 1, b.z + (w - 5) / 2);
      }
      this.addBox(b.x - len / 2, y - 1.2, b.z - w / 2, b.x + len / 2, y + 0.1, b.z + w / 2);
      this.addBox(b.x - len / 2, y + 0.1, b.z - w / 2, b.x + len / 2, y + 1.1, b.z - w / 2 + 0.6);
      this.addBox(b.x - len / 2, y + 0.1, b.z + w / 2 - 0.6, b.x + len / 2, y + 1.1, b.z + w / 2);
      if (bi === 0) {
        // арочна ферма (міст-лендмарк)
        const span = 150, rise = 36, segs = 22;
        for (const s of [-1, 1]) {
          const zz = b.z + s * (w / 2 - 0.4);
          let px = null;
          for (let i = 0; i <= segs; i++) {
            const t = i / segs, x = b.x - span / 2 + span * t, yy = y + rise * (1 - (2 * t - 1) ** 2);
            if (px) {
              const dx = x - px[0], dy = yy - px[1], l = Math.hypot(dx, dy);
              parts.push({ geo: new THREE.BoxGeometry(l + 0.3, 1.4, 1.0), color: 0x2f6fb5, matrix: T((x + px[0]) / 2, (yy + px[1]) / 2, zz, 0, 0, Math.atan2(dy, dx)) });
              this.addBox(Math.min(x, px[0]) - 0.6, Math.min(yy, px[1]) - 0.7, zz - 0.6, Math.max(x, px[0]) + 0.6, Math.max(yy, px[1]) + 0.7, zz + 0.6);
            }
            if (i > 0 && i < segs) parts.push({ geo: new THREE.BoxGeometry(0.35, yy - y, 0.35), color: 0xd8b21c, matrix: T(x, y + (yy - y) / 2, zz) });
            px = [x, yy];
          }
        }
        // розкоси
        for (let i = 0; i < 4; i++) parts.push({ geo: new THREE.BoxGeometry(0.8, 0.8, w), color: 0x2f6fb5, matrix: T(b.x - span / 2 + span * (0.2 + i * 0.2), y + rise * (1 - (2 * (0.2 + i * 0.2) - 1) ** 2) - 0.6, b.z) });
        this.landmarks.push({ id: 'bridge', name: 'Арковий міст', x: b.x, z: b.z, y: y + rise + 18 });
      }
      const m = new THREE.Mesh(mergeColored(parts), this.matMerged);
      m.castShadow = true; m.receiveShadow = true;
      this.group.add(m);
    });
  }

  // ═══════════ ВІТРОПАРК ═══════════
  buildWindfarm() {
    const wf = LM.windfarm, rnd = mulberry32(606);
    const towerParts = [], pos = [];
    const grid = [[-120, -80], [0, -100], [120, -70], [-90, 40], [30, 20], [150, 60], [-30, 130], [100, 150]];
    for (const [ox, oz] of grid) {
      const x = wf.x + ox + (rnd() - 0.5) * 20, z = wf.z + oz + (rnd() - 0.5) * 20;
      const base = heightAt(x, z);
      if (base < 3) continue;
      const H = 68;
      towerParts.push({ geo: new THREE.CylinderGeometry(1.7, 2.6, H, 12), color: 0xe9ecee, matrix: T(x, base + H / 2, z) });
      towerParts.push({ geo: new THREE.BoxGeometry(4.5, 3.4, 9), color: 0xdfe3e6, matrix: T(x, base + H + 1, z + 1.5) });
      this.addCyl(x, z, 2.4, base, base + H);
      pos.push([x, base + H + 1, z]);
      this.beaconList.push([x, base + H + 3.6, z]);
    }
    const tm = new THREE.Mesh(mergeColored(towerParts), this.matMerged);
    tm.castShadow = true; tm.receiveShadow = true;
    this.group.add(tm);
    // ротори
    const bladeGeo = mergeColored([
      { geo: new THREE.CylinderGeometry(0.2, 0.9, 6, 6), color: 0xdfe3e6, matrix: T(0, 3, 0) },
    ]);
    const blades = [];
    for (let k = 0; k < 3; k++) {
      const bp = [{ geo: new THREE.BoxGeometry(2.2, 34, 0.45), color: 0xf2f4f5, matrix: T(0, 20, 0) }];
      blades.push(mergeColored(bp));
    }
    void bladeGeo;
    for (const p of pos) {
      const rotor = new THREE.Group();
      const hub = new THREE.Mesh(new THREE.SphereGeometry(1.9, 10, 8), this.matMerged);
      hub.geometry = mergeColored([{ geo: new THREE.SphereGeometry(1.9, 10, 8), color: 0xdfe3e6 }]);
      rotor.add(hub);
      for (let k = 0; k < 3; k++) {
        const bl = new THREE.Mesh(blades[k], this.matMerged);
        bl.rotation.z = (k * Math.PI * 2) / 3;
        bl.castShadow = true;
        rotor.add(bl);
      }
      rotor.position.set(p[0], p[1] + 0.2, p[2] + 7);
      rotor.userData.phase = rnd() * 6;
      this.group.add(rotor);
      this.turbines.push(rotor);
    }
    this.landmarks.push({ id: 'windfarm', name: 'Вітропарк', x: wf.x, z: wf.z, y: heightAt(wf.x, wf.z) + 105 });
  }

  // ═══════════ БАЗА ═══════════
  buildBase() {
    const b = LM.base, parts = [];
    const g0 = heightAt(b.x, b.z);
    // контейнери-модулі
    const mods = [[-22, -14, 0], [-22, -2, 0], [-22, 10, 0], [24, -18, Math.PI / 2], [24, 14, Math.PI / 2]];
    const cols = [0x2f6aa8, 0xd9b81c, 0x2f6aa8, 0x6a7a4a, 0x3a3f46];
    mods.forEach(([ox, oz, ry], i) => {
      const x = b.x + ox, z = b.z + oz, base = this._footMin(x, z, 12, 2.5);
      parts.push({ geo: new THREE.BoxGeometry(12, 2.8, 2.6), color: cols[i], matrix: T(x, base + 1.4, z, 0, ry, 0) });
      const w = ry ? 2.6 : 12, d = ry ? 12 : 2.6;
      this.addBox(x - w / 2, base, z - d / 2, x + w / 2, base + 2.8, z + d / 2);
    });
    // антена зв'язку
    parts.push({ geo: new THREE.CylinderGeometry(0.2, 0.35, 16, 6), color: 0xbdbdbd, matrix: T(b.x - 30, g0 + 8, b.z + 20) });
    this.addCyl(b.x - 30, b.z + 20, 0.4, g0, g0 + 16);
    this.beaconList.push([b.x - 30, g0 + 16.4, b.z + 20]);
    // тенти
    parts.push({ geo: new THREE.BoxGeometry(8, 2.4, 5), color: 0x5b6b3a, matrix: T(b.x + 30, g0 + 1.2, b.z - 2) });
    parts.push({ geo: new THREE.ConeGeometry(4.6, 1.8, 4).rotateY(Math.PI / 4), color: 0x4e5d33, matrix: T(b.x + 30, g0 + 3.3, b.z - 2, 0, 0, 0, 1.1, 1, 0.75) });
    this.addBox(b.x + 26, g0, b.z - 4.5, b.x + 34, g0 + 3.5, b.z + 0.5);
    // ліхтарі
    for (const a of [0, 1.2, 2.4, 3.6, 4.8, 6.0]) {
      const x = b.x + Math.cos(a) * 17, z = b.z + Math.sin(a) * 17, base = heightAt(x, z);
      parts.push({ geo: new THREE.CylinderGeometry(0.08, 0.1, 5, 5), color: 0x4a4a4a, matrix: T(x, base + 2.5, z) });
      this.lampPoints = this.lampPoints || [];
      this.lampPoints.push([x, base + 5.1, z]);
    }
    const m = new THREE.Mesh(mergeColored(parts), this.matMerged);
    m.castShadow = true; m.receiveShadow = true;
    this.group.add(m);
    // прапор
    this._flag(b.x - 12, g0, b.z - 12, 11);
    this.landmarks.push({ id: 'base', name: 'Стартовий майданчик', x: b.x, z: b.z, y: g0 + 20 });
  }

  _flag(x, y, z, poleH) {
    const pole = new THREE.Mesh(mergeColored([{ geo: new THREE.CylinderGeometry(0.1, 0.14, poleH, 6), color: 0xd0d0d0, matrix: T(0, poleH / 2, 0) }, { geo: new THREE.SphereGeometry(0.25, 6, 5), color: 0xe9b923, matrix: T(0, poleH + 0.1, 0) }]), this.matMerged);
    pole.position.set(x, y, z);
    pole.castShadow = true;
    this.group.add(pole);
    const geo = new THREE.PlaneGeometry(4.2, 2.8, 14, 6);
    geo.translate(2.1, -1.4, 0);
    const cloth = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: this.flagTex, side: THREE.DoubleSide, roughness: 0.85 }));
    cloth.position.set(x, y + poleH - 0.2, z);
    cloth.castShadow = true;
    cloth.userData.base = geo.attributes.position.array.slice();
    this.group.add(cloth);
    this.flags.push(cloth);
    this.addCyl(x, z, 0.2, y, y + poleH);
  }

  // ═══════════ ЗАГАЛЬНЕ ═══════════
  *build() {
    yield { t: 'Місто і висотки…', p: 0.1 }; this.buildCity();
    yield { t: 'Села та церкви…', p: 0.3 }; this.buildVillages();
    yield { t: 'Промислова зона…', p: 0.5 }; this.buildIndustry();
    yield { t: 'Занедбаний аеродром…', p: 0.65 }; this.buildAirfield();
    yield { t: 'Мости через річку…', p: 0.8 }; this.buildBridges();
    yield { t: 'Вітропарк та база…', p: 0.9 }; this.buildWindfarm(); this.buildBase();
    // сигнальні вогні та вогні смуги
    this._buildBeacons();
    yield { t: 'Готово', p: 1 };
  }

  _buildBeacons() {
    const geo = new THREE.SphereGeometry(0.9, 6, 5);
    this.beaconMat = new THREE.MeshBasicMaterial({ color: 0xff2a1a, fog: false });
    this.beacons = new THREE.InstancedMesh(geo, this.beaconMat, Math.max(1, this.beaconList.length));
    const m = new THREE.Matrix4();
    this.beaconList.forEach((p, i) => { m.makeTranslation(p[0], p[1], p[2]); this.beacons.setMatrixAt(i, m); });
    this.beacons.count = this.beaconList.length;
    this.beacons.frustumCulled = false;
    this.group.add(this.beacons);
    if (this.runwayLights && this.runwayLights.length) {
      this.rwMat = new THREE.MeshBasicMaterial({ color: 0xffd36a, fog: true });
      this.rw = new THREE.InstancedMesh(new THREE.SphereGeometry(0.5, 5, 4), this.rwMat, this.runwayLights.length);
      this.runwayLights.forEach((l, i) => { m.makeTranslation(l.x, l.y, l.z); this.rw.setMatrixAt(i, m); });
      this.rw.frustumCulled = false;
      this.group.add(this.rw);
    }
  }

  update(dt, camPos, wind, night) {
    this.time += dt;
    // вітряки
    const yaw = Math.atan2(wind.x, wind.z);
    const spd = 0.25 + Math.hypot(wind.x, wind.z) * 0.12;
    for (const r of this.turbines) {
      r.rotation.y = 0;
      r.children.forEach((c, i) => { if (i > 0) c.rotation.z += dt * spd * (i ? 1 : 0); });
      // обертання роторів навколо осі Z
    }
    void yaw;
    // прапори (тільки поруч з камерою)
    for (const f of this.flags) {
      if (Math.abs(f.position.x - camPos.x) + Math.abs(f.position.z - camPos.z) > 700) continue;
      const pa = f.geometry.attributes.position, base = f.userData.base;
      const amp = 0.15 + Math.hypot(wind.x, wind.z) * 0.03;
      for (let i = 0; i < pa.count; i++) {
        const x = base[i * 3], y = base[i * 3 + 1];
        pa.array[i * 3 + 2] = Math.sin(x * 2.2 - this.time * 5 + y * 0.8) * amp * (x / 4.2);
      }
      pa.needsUpdate = true;
      f.geometry.computeVertexNormals();
      f.rotation.y = -Math.atan2(wind.z, wind.x) + Math.PI / 2 * 0 + 0;
    }
    if (this.windsock) this.windsock.rotation.y = -Math.atan2(wind.z, wind.x) + Math.sin(this.time * 2) * 0.05;
    // сигнальні вогні блимають
    if (this.beaconMat) {
      const on = (Math.floor(this.time * 0.9) % 2) === 0;
      this.beacons.visible = on && (night > 0.2 || camPos.y > 0);
    }
    if (this.rw) this.rw.visible = night > 0.3;
  }
}
