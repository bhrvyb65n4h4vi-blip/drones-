// Пул частинок: дим/пил (alpha) та іскри/вогонь (additive)
import * as THREE from 'three';
import { QUALITY } from './config.js';

const VS = `
attribute vec4 aColor;
attribute float aSize;
uniform float uScale;
varying vec4 vColor;
#include <fog_pars_vertex>
void main(){
  vColor = aColor;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = clamp(aSize * uScale / max(0.1, -mvPosition.z), 0.0, 220.0);
  #include <fog_vertex>
}`;
const FS = `
varying vec4 vColor;
#include <fog_pars_fragment>
void main(){
  vec2 p = gl_PointCoord - 0.5;
  float d = length(p) * 2.0;
  float a = smoothstep(1.0, 0.15, d) * vColor.a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor.rgb, a);
  #include <fog_fragment>
}`;

class Pool {
  constructor(scene, max, additive) {
    this.max = max; this.n = 0;
    this.px = new Float32Array(max); this.py = new Float32Array(max); this.pz = new Float32Array(max);
    this.vx = new Float32Array(max); this.vy = new Float32Array(max); this.vz = new Float32Array(max);
    this.life = new Float32Array(max); this.maxLife = new Float32Array(max);
    this.s0 = new Float32Array(max); this.s1 = new Float32Array(max);
    this.cr = new Float32Array(max); this.cg = new Float32Array(max); this.cb = new Float32Array(max); this.ca = new Float32Array(max);
    this.drag = new Float32Array(max); this.grav = new Float32Array(max);
    this.pos = new Float32Array(max * 3); this.col = new Float32Array(max * 4); this.size = new Float32Array(max);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setDrawRange(0, 0);
    this.uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uScale: { value: 600 } }]);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, uniforms: this.uniforms, transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, fog: !additive,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 6 : 5;
    scene.add(this.points);
  }
  emit(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a, drag, grav) {
    let i;
    if (this.n < this.max) i = this.n++;
    else i = (Math.random() * this.max) | 0; // перезапис випадкової
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.life[i] = life; this.maxLife[i] = life;
    this.s0[i] = s0; this.s1[i] = s1;
    this.cr[i] = r; this.cg[i] = g; this.cb[i] = b; this.ca[i] = a;
    this.drag[i] = drag; this.grav[i] = grav;
  }
  update(dt, wx, wz) {
    let i = 0;
    while (i < this.n) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        const l = --this.n;
        if (i !== l) this._copy(l, i);
        continue;
      }
      const dr = Math.exp(-this.drag[i] * dt);
      this.vx[i] = this.vx[i] * dr + wx * dt * 0.4;
      this.vz[i] = this.vz[i] * dr + wz * dt * 0.4;
      this.vy[i] = this.vy[i] * dr - this.grav[i] * dt;
      this.px[i] += this.vx[i] * dt; this.py[i] += this.vy[i] * dt; this.pz[i] += this.vz[i] * dt;
      const t = 1 - this.life[i] / this.maxLife[i];
      const o3 = i * 3, o4 = i * 4;
      this.pos[o3] = this.px[i]; this.pos[o3 + 1] = this.py[i]; this.pos[o3 + 2] = this.pz[i];
      // яскравість: швидке з'явлення та плавне згасання
      const fade = Math.min(1, t * 8) * (1 - t * t);
      this.col[o4] = this.cr[i]; this.col[o4 + 1] = this.cg[i]; this.col[o4 + 2] = this.cb[i]; this.col[o4 + 3] = this.ca[i] * fade;
      this.size[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      i++;
    }
    this.geo.setDrawRange(0, this.n);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
  }
  _copy(a, b) {
    for (const k of ['px', 'py', 'pz', 'vx', 'vy', 'vz', 'life', 'maxLife', 's0', 's1', 'cr', 'cg', 'cb', 'ca', 'drag', 'grav']) this[k][b] = this[k][a];
  }
}

export class Particles {
  constructor(scene) {
    this.scene = scene;
    this.q = QUALITY.medium;
    this.smoke = new Pool(scene, 2600, false);
    this.fire = new Pool(scene, 1400, true);
    this.budget = 1;
    this._c = new THREE.Color();
    this.wx = 0; this.wz = 0;
  }
  setQuality(name) {
    this.q = QUALITY[name] || QUALITY.medium;
    this.budget = this.q.particles;
  }
  setViewport(heightPx, fovDeg) {
    const s = heightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
    this.smoke.uniforms.uScale.value = s;
    this.fire.uniforms.uScale.value = s;
  }
  // дим / пил / пара
  puff(x, y, z, vx, vy, vz, life, s0, s1, hex, alpha = 0.5, drag = 0.8, grav = -0.5) {
    if (Math.random() > this.budget) return;
    const c = this._c.set(hex);
    this.smoke.emit(x, y, z, vx, vy, vz, life, s0, s1, c.r, c.g, c.b, alpha, drag, grav);
  }
  spark(x, y, z, vx, vy, vz, life, size, hex, alpha = 1, drag = 0.4, grav = 9) {
    if (Math.random() > Math.min(1, this.budget + 0.2)) return;
    const c = this._c.set(hex);
    this.fire.emit(x, y, z, vx, vy, vz, life, size, size * 0.3, c.r, c.g, c.b, alpha, drag, grav);
  }
  // Вибух/аварія (ігровий ефект падіння)
  crash(x, y, z, scale = 1) {
    const n = Math.round(26 * Math.max(0.4, this.budget) * scale);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, e = Math.random() * 1.2, sp = (2 + Math.random() * 8) * scale;
      this.spark(x, y, z, Math.cos(a) * Math.cos(e) * sp, Math.sin(e) * sp + 2, Math.sin(a) * Math.cos(e) * sp, 0.5 + Math.random() * 0.8, 0.7 * scale, Math.random() < 0.5 ? 0xffa030 : 0xffe080, 1, 0.8, 9);
    }
    for (let i = 0; i < 14 * scale; i++) {
      const a = Math.random() * 6.283, sp = 1 + Math.random() * 4;
      this.puff(x + (Math.random() - 0.5), y + Math.random(), z + (Math.random() - 0.5), Math.cos(a) * sp, 2 + Math.random() * 3, Math.sin(a) * sp, 1.6 + Math.random() * 1.6, 1.2 * scale, 6 * scale, 0x2a2a2c, 0.65, 0.9, -0.4);
    }
  }
  sparksAt(x, y, z, nx, ny, nz, n = 8, speed = 6) {
    for (let i = 0; i < n; i++) {
      this.spark(x, y, z, nx * speed * Math.random() + (Math.random() - 0.5) * speed, ny * speed * Math.random() + Math.random() * speed * 0.6, nz * speed * Math.random() + (Math.random() - 0.5) * speed, 0.25 + Math.random() * 0.35, 0.18, 0xffd070, 1, 0.6, 12);
    }
  }
  update(dt) {
    this.smoke.update(dt, this.wx, this.wz);
    this.fire.update(dt, 0, 0);
  }
}
