// Ландшафт: чанки з LOD, вода, дерева (InstancedMesh)
import * as THREE from 'three';
import { MAP, QUALITY } from './config.js';
import { heightAt, surfaceColor, treeDensity } from './heightmap.js';
import { hash2, clamp, smoothstep } from './util.js';
import { mergeColored, T } from './geomutil.js';
import { makeWaterNormal } from './textures.js';

const CH = MAP.chunk;
const NCH = MAP.size / CH;
const FAR_SEG = 14;

// ── Геометрія дерев ──
function buildTreeGeometries() {
  const g = {};
  const trunkC = 0x4a3524;
  // сосна/ялина
  {
    const parts = [];
    parts.push({ geo: new THREE.CylinderGeometry(0.22, 0.38, 3.2, 5), color: trunkC, matrix: T(0, 1.6, 0) });
    const layers = [[2.7, 3.3, 2.4], [2.2, 3.1, 4.6], [1.65, 2.9, 6.7], [1.1, 2.6, 8.6]];
    layers.forEach(([r, h, y], i) => parts.push({ geo: new THREE.ConeGeometry(r, h, 7), color: [0.07 + i * 0.01, 0.24 + i * 0.015, 0.11], matrix: T(0, y + h / 2 - 0.3, 0) }));
    g.pine0 = mergeColored(parts);
    g.pine1 = mergeColored([
      { geo: new THREE.CylinderGeometry(0.25, 0.35, 2.0, 4), color: trunkC, matrix: T(0, 1, 0) },
      { geo: new THREE.ConeGeometry(2.4, 10.5, 6), color: [0.08, 0.26, 0.12], matrix: T(0, 6.4, 0) },
    ]);
  }
  // листяне (дуб/береза)
  {
    const parts = [];
    parts.push({ geo: new THREE.CylinderGeometry(0.2, 0.4, 4.2, 5), color: 0x6a5a48, matrix: T(0, 2.1, 0) });
    const blobs = [[0, 6.2, 0, 3.0], [1.6, 5.4, 0.7, 2.1], [-1.5, 5.6, -0.8, 2.2], [0.3, 7.7, 0.4, 2.0]];
    blobs.forEach(([x, y, z, r], i) => parts.push({ geo: new THREE.IcosahedronGeometry(r, 0), color: [0.22 + i * 0.015, 0.42 + i * 0.01, 0.14], matrix: T(x, y, z, 0, i, 0, 1, 0.9, 1) }));
    g.oak0 = mergeColored(parts);
    g.oak1 = mergeColored([
      { geo: new THREE.CylinderGeometry(0.25, 0.35, 3.8, 4), color: 0x6a5a48, matrix: T(0, 1.9, 0) },
      { geo: new THREE.IcosahedronGeometry(3.3, 0), color: [0.25, 0.44, 0.15], matrix: T(0, 6.3, 0, 0, 0, 0, 1, 0.95, 1) },
    ]);
  }
  for (const k in g) g[k].userData = { shared: true };
  return g;
}

const TREE_DIMS = { pine: { H: 11.5, R: 2.7 }, oak: { H: 9.6, R: 3.3 } };

export class Terrain {
  constructor(scene, renderer, detailTex) {
    this.scene = scene;
    this.renderer = renderer;
    this.group = new THREE.Group();
    this.group.name = 'terrain';
    scene.add(this.group);
    this.chunks = [];
    this.q = QUALITY.medium;
    this.treeGeo = buildTreeGeometries();
    this.treeMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, flatShading: true });
    this.mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, map: detailTex });
    this.mat.color.setScalar(1.32);
    this.nearBuildQueue = [];
    this.treeQueue = [];
    this.camX = 0; this.camZ = 0;
    this.treeShadows = false;

    for (let iz = 0; iz < NCH; iz++) for (let ix = 0; ix < NCH; ix++) {
      const x0 = -MAP.half + ix * CH, z0 = -MAP.half + iz * CH;
      this.chunks.push({ ix, iz, x0, z0, cx: x0 + CH / 2, cz: z0 + CH / 2, far: null, near: null, nearSeg: 0, trees: null, treeMeshes: null, treeLod: -1, treesBuilt: false });
    }
    this._buildWater(detailTex);
  }

  _buildWater() {
    const normal = makeWaterNormal();
    normal.repeat.set(220, 220);
    this.waterNormal = normal;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x1b5d86, roughness: 0.1, metalness: 0.05, transparent: true, opacity: 0.86,
      normalMap: normal, normalScale: new THREE.Vector2(0.55, 0.55), envMapIntensity: 1.3,
    });
    this.waterMat = mat;
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(16000, 16000, 1, 1).rotateX(-Math.PI / 2), mat);
    this.water.position.y = MAP.waterLevel;
    this.water.receiveShadow = false;
    this.water.renderOrder = 1;
    this.scene.add(this.water);
  }

  setQuality(qName) {
    this.q = QUALITY[qName] || QUALITY.medium;
    this.treeShadows = this.q.shadows >= 2048;
    // перебудова дерев і ближніх чанків з новою деталізацією
    for (const c of this.chunks) {
      if (c.near && c.nearSeg !== this.q.seg) { this._disposeMesh(c.near); c.near = null; c.nearSeg = 0; }
      this._disposeTrees(c);
      c.treesBuilt = false; c.trees = null;
    }
  }

  _disposeMesh(m) {
    if (!m) return;
    this.group.remove(m);
    m.geometry.dispose();
  }
  _disposeTrees(c) {
    if (c.treeMeshes) {
      for (const m of c.treeMeshes) { this.group.remove(m); m.dispose && m.dispose(); }
      c.treeMeshes = null; c.treeLod = -1;
    }
  }

  // Побудова сітки чанка
  _buildGrid(c, N, skirt) {
    const step = CH / N;
    const S = N + 3; // з кільцем для нормалей
    const hs = new Float32Array(S * S);
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) hs[j * S + i] = heightAt(c.x0 + (i - 1) * step, c.z0 + (j - 1) * step);
    const V = (N + 1) * (N + 1);
    const skirtV = skirt ? (N + 1) * 4 : 0;
    const pos = new Float32Array((V + skirtV) * 3);
    const nor = new Float32Array((V + skirtV) * 3);
    const col = new Float32Array((V + skirtV) * 3);
    const uv = new Float32Array((V + skirtV) * 2);
    const rgb = [0, 0, 0];
    let k = 0;
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++, k++) {
      const x = c.x0 + i * step, z = c.z0 + j * step;
      const h = hs[(j + 1) * S + (i + 1)];
      const dx = hs[(j + 1) * S + (i + 2)] - hs[(j + 1) * S + i];
      const dz = hs[(j + 2) * S + (i + 1)] - hs[j * S + (i + 1)];
      const l = Math.hypot(dx, 2 * step, dz);
      pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
      nor[k * 3] = -dx / l; nor[k * 3 + 1] = 2 * step / l; nor[k * 3 + 2] = -dz / l;
      const slope = Math.hypot(dx, dz) / (2 * step);
      surfaceColor(x, z, h, slope, rgb);
      col[k * 3] = rgb[0]; col[k * 3 + 1] = rgb[1]; col[k * 3 + 2] = rgb[2];
      uv[k * 2] = x / 22; uv[k * 2 + 1] = z / 22;
    }
    const idxCount = N * N * 6 + (skirt ? N * 4 * 6 : 0);
    const idx = new Uint32Array(idxCount);
    let t = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i, b = a + 1, d = a + (N + 1), e = d + 1;
      idx[t++] = a; idx[t++] = d; idx[t++] = b;
      idx[t++] = b; idx[t++] = d; idx[t++] = e;
    }
    if (skirt) {
      const drop = 14 + step * 0.6;
      const edges = [
        (n) => n,                              // верх: j=0
        (n) => N * (N + 1) + n,                // низ: j=N
        (n) => n * (N + 1),                    // лівий
        (n) => n * (N + 1) + N,                // правий
      ];
      let sv = V;
      edges.forEach((fn, ei) => {
        const base = sv;
        for (let n = 0; n <= N; n++, sv++) {
          const s = fn(n);
          pos[sv * 3] = pos[s * 3]; pos[sv * 3 + 1] = pos[s * 3 + 1] - drop; pos[sv * 3 + 2] = pos[s * 3 + 2];
          nor[sv * 3] = nor[s * 3]; nor[sv * 3 + 1] = nor[s * 3 + 1]; nor[sv * 3 + 2] = nor[s * 3 + 2];
          col[sv * 3] = col[s * 3]; col[sv * 3 + 1] = col[s * 3 + 1]; col[sv * 3 + 2] = col[s * 3 + 2];
          uv[sv * 2] = uv[s * 2]; uv[sv * 2 + 1] = uv[s * 2 + 1];
        }
        for (let n = 0; n < N; n++) {
          const a = fn(n), b = fn(n + 1), a2 = base + n, b2 = base + n + 1;
          if (ei === 0 || ei === 3) { idx[t++] = a; idx[t++] = b; idx[t++] = a2; idx[t++] = b; idx[t++] = b2; idx[t++] = a2; }
          else { idx[t++] = a; idx[t++] = a2; idx[t++] = b; idx[t++] = b; idx[t++] = a2; idx[t++] = b2; }
        }
      });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    const mesh = new THREE.Mesh(geo, this.mat);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  buildFar(c) {
    if (c.far) return;
    c.far = this._buildGrid(c, FAR_SEG, true);
    this.group.add(c.far);
  }
  buildNear(c) {
    if (c.near) return;
    c.nearSeg = this.q.seg;
    c.near = this._buildGrid(c, this.q.seg, true);
    c.near.visible = false;
    this.group.add(c.near);
  }

  // Дерева
  buildTrees(c) {
    c.treesBuilt = true;
    const dens = this.q.trees;
    const cell = 12 / Math.sqrt(Math.max(0.05, dens));
    const list = [];
    const n = Math.ceil(CH / cell);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const seedI = c.ix * 1000 + i, seedJ = c.iz * 1000 + j;
      const x = c.x0 + (i + hash2(seedI, seedJ, 1)) * cell;
      const z = c.z0 + (j + hash2(seedI, seedJ, 2)) * cell;
      const h = heightAt(x, z);
      if (h < 2.2) continue;
      const dx = heightAt(x + 3, z) - heightAt(x - 3, z), dz = heightAt(x, z + 3) - heightAt(x, z - 3);
      const slope = Math.hypot(dx, dz) / 6;
      const d = treeDensity(x, z, h, slope);
      if (d <= 0) continue;
      if (hash2(seedI, seedJ, 3) > d) continue;
      const pineBias = clamp(0.35 + smoothstep(60, 220, h) * 0.6 + smoothstep(-300, -1500, z) * 0.35, 0, 1);
      const type = hash2(seedI, seedJ, 4) < pineBias ? 0 : 1;
      const s = 0.75 + hash2(seedI, seedJ, 5) * 0.85;
      list.push(x, z, h - 0.3, s, type, hash2(seedI, seedJ, 6) * 6.283);
    }
    c.trees = new Float32Array(list);
    c.treeCount = list.length / 6;
  }

  _instantiateTrees(c, lod) {
    this._disposeTrees(c);
    const cnt = c.treeCount;
    c.treeMeshes = [];
    c.treeLod = lod;
    if (!cnt) return;
    const pines = [], oaks = [];
    for (let i = 0; i < cnt; i++) (c.trees[i * 6 + 4] === 0 ? pines : oaks).push(i);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    for (const [arr, geoName] of [[pines, 'pine'], [oaks, 'oak']]) {
      if (!arr.length) continue;
      const mesh = new THREE.InstancedMesh(this.treeGeo[geoName + lod], this.treeMat, arr.length);
      for (let k = 0; k < arr.length; k++) {
        const i = arr[k];
        const s = c.trees[i * 6 + 3];
        p.set(c.trees[i * 6], c.trees[i * 6 + 2], c.trees[i * 6 + 1]);
        q.setFromAxisAngle(up, c.trees[i * 6 + 5]);
        sc.set(s, s * (0.9 + hash2(i, c.ix + c.iz * 9, 7) * 0.3), s);
        m4.compose(p, q, sc);
        mesh.setMatrixAt(k, m4);
        const v = 0.82 + hash2(i, c.ix * 31 + c.iz, 8) * 0.36;
        col.setRGB(v, v * (0.95 + hash2(i, 3, 9) * 0.1), v * 0.95);
        mesh.setColorAt(k, col);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.castShadow = this.treeShadows && lod === 0;
      mesh.receiveShadow = false;
      this.group.add(mesh);
      c.treeMeshes.push(mesh);
    }
  }

  // Колізії дерев: callback(tx,tz,baseY,H,R)
  forTreesNear(x, z, r, cb) {
    const ix0 = Math.floor((x - r + MAP.half) / CH), ix1 = Math.floor((x + r + MAP.half) / CH);
    const iz0 = Math.floor((z - r + MAP.half) / CH), iz1 = Math.floor((z + r + MAP.half) / CH);
    for (let iz = Math.max(0, iz0); iz <= Math.min(NCH - 1, iz1); iz++) for (let ix = Math.max(0, ix0); ix <= Math.min(NCH - 1, ix1); ix++) {
      const c = this.chunks[iz * NCH + ix];
      if (!c.trees) continue;
      const t = c.trees;
      for (let i = 0, n = c.treeCount; i < n; i++) {
        const tx = t[i * 6], tz = t[i * 6 + 1];
        const dx = tx - x, dz = tz - z;
        if (dx * dx + dz * dz > (r + 4) * (r + 4)) continue;
        const dim = t[i * 6 + 4] === 0 ? TREE_DIMS.pine : TREE_DIMS.oak;
        cb(tx, tz, t[i * 6 + 2], dim.H * t[i * 6 + 3], dim.R * t[i * 6 + 3] * 0.85, t[i * 6 + 4]);
      }
    }
  }

  // Початкове завантаження (повертає прогрес поетапно)
  *initialBuild(centerX, centerZ) {
    const total = this.chunks.length;
    let done = 0;
    for (const c of this.chunks) { this.buildFar(c); done++; if (done % 4 === 0) yield done / total * 0.6; }
    // найближчі чанки — одразу докладно
    const near = this.chunks
      .map((c) => ({ c, d: Math.hypot(c.cx - centerX, c.cz - centerZ) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 6);
    let k = 0;
    for (const { c } of near) { this.buildNear(c); this.buildTrees(c); this._instantiateTrees(c, 0); k++; yield 0.6 + 0.4 * k / near.length; }
    this.update(centerX, 120, centerZ, true);
  }

  update(camX, camY, camZ, force = false) {
    const q = this.q;
    const draw = q.draw;
    const nearD = Math.min(draw * 0.42, 1100);
    const treeD = Math.min(draw * 0.55, 1500);
    let nearBudget = force ? 6 : 1;
    let treeBudget = 1;
    let treesVisible = 0;
    for (const c of this.chunks) {
      const dx = Math.max(Math.abs(camX - c.cx) - CH / 2, 0), dz = Math.max(Math.abs(camZ - c.cz) - CH / 2, 0);
      const d = Math.hypot(dx, dz);
      const vis = d < draw;
      if (!vis) {
        if (c.far) c.far.visible = false;
        if (c.near) c.near.visible = false;
        if (c.treeMeshes) for (const m of c.treeMeshes) m.visible = false;
        continue;
      }
      const useNear = d < nearD;
      if (useNear) {
        if (!c.near && nearBudget > 0) { this.buildNear(c); nearBudget--; }
        if (c.near) { c.near.visible = true; c.far.visible = false; }
        else c.far.visible = true;
      } else {
        c.far.visible = true;
        if (c.near) c.near.visible = false;
      }
      // дерева
      if (d < treeD && treesVisible < q.maxTreeChunks) {
        treesVisible++;
        if (!c.treesBuilt && treeBudget > 0) { this.buildTrees(c); treeBudget--; }
        if (c.treesBuilt) {
          const lod = d < 420 ? 0 : 1;
          if (c.treeLod !== lod && treeBudget >= 0) { this._instantiateTrees(c, lod); treeBudget--; }
          if (c.treeMeshes) for (const m of c.treeMeshes) m.visible = true;
        }
      } else if (c.treeMeshes) {
        for (const m of c.treeMeshes) m.visible = false;
      }
    }
    // вода слідує за камерою (сітка великого розміру), нормалі прив'язані до світових координат
    this.water.position.x = camX; this.water.position.z = camZ;
    this.waterCamX = camX; this.waterCamZ = camZ;
    this._applyWaterOffset();
  }

  _applyWaterOffset() {
    const t = this.waterTime || 0;
    this.waterNormal.offset.set(((this.waterCamX || 0) / 16000 * 220 + t * 0.004) % 1, ((-(this.waterCamZ || 0)) / 16000 * 220 + t * 0.0025) % 1);
  }

  animate(t) {
    this.waterTime = t;
    this._applyWaterOffset();
  }
}
