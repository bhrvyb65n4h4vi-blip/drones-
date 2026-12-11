// Віддалені гравці: інтерполяція мережевих знімків, мітки, ефекти
import * as THREE from 'three';
import { DRONES, TEAMS } from './config.js';
import { createDroneModel, animateDrone } from './drones.js';
import { makeLabelTexture, makeGlowTexture } from './textures.js';
import { clamp, r2, r3 } from './util.js';

const INTERP_DELAY = 0.13;     // с
const MAX_EXTRAP = 0.3;
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();

// ── Формат стану: [seq, ts, x,y,z, qx,qy,qz,qw, vx,vy,vz, thr, hp, flags] ──
export function packState(f, q, extraFlags = 0) {
  const p = f.pos, v = f.vel;
  const flags = (f.alive ? 1 : 0) | (f.input.boost ? 2 : 0) | (f.stun > 0 ? 4 : 0) | (f.landed ? 8 : 0) | extraFlags;
  return [0, Math.round(performance.now()), r2(p.x), r2(p.y), r2(p.z), r3(q.x), r3(q.y), r3(q.z), r3(q.w), r2(v.x), r2(v.y), r2(v.z), r2(f.throttle), Math.round(f.hp), flags];
}

class Snap {
  constructor(d, local) {
    this.seq = d[0]; this.ts = d[1] / 1000; this.local = local;
    this.p = new THREE.Vector3(d[2], d[3], d[4]);
    this.q = new THREE.Quaternion(d[5], d[6], d[7], d[8]).normalize();
    this.v = new THREE.Vector3(d[9], d[10], d[11]);
    this.thr = d[12]; this.hp = d[13]; this.flags = d[14] | 0;
  }
}

export class RemotePlayer {
  constructor(scene, info, settings) {
    this.scene = scene; this.s = settings;
    this.id = info.id; this.info = info;
    this.def = DRONES[info.drone] || DRONES.zhaivoronok;
    this.team = info.team | 0;
    this.name = info.name;
    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3(); this.quat = new THREE.Quaternion();
    this.throttle = 0.3; this.hp = 100; this.alive = true; this.stunned = false; this.boost = false;
    this.buf = []; this.off = null; this.lastSeq = -1; this.hasState = false;
    this.lastRecv = 0; this.packets = 0; this.lost = 0;
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this._buildModel();
    this._buildLabel();
    this.time = Math.random() * 10;
    this.smokeT = 0;
    this.dist = 0;
    this.score = 0; this.rtt = 0;
  }

  _buildModel() {
    if (this.model) { this.group.remove(this.model); }
    this.model = createDroneModel(this.info.drone, this.info.skin || undefined);
    this.model.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
    this.group.add(this.model);
    this.def = DRONES[this.info.drone] || DRONES.zhaivoronok;
  }

  _buildLabel() {
    if (this.label) { this.group.remove(this.label); this.label.material.map.dispose(); this.label.material.dispose(); }
    const col = TEAMS[this.team] ? TEAMS[this.team].color : '#ffffff';
    const tex = makeLabelTexture(this.name, col);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false });
    this.label = new THREE.Sprite(mat);
    this.label.renderOrder = 20;
    this.label.scale.set(4, 1, 1);
    this.label.position.y = 1.2;
    this.group.add(this.label);
  }

  updateInfo(info) {
    const droneChanged = info.drone !== this.info.drone || JSON.stringify(info.skin) !== JSON.stringify(this.info.skin);
    const labelChanged = info.name !== this.name || (info.team | 0) !== this.team;
    this.info = info; this.name = info.name; this.team = info.team | 0; this.score = info.score || 0; this.rtt = info.rtt || 0;
    if (droneChanged) this._buildModel();
    if (labelChanged || droneChanged) this._buildLabel();
  }

  pushState(d) {
    if (!Array.isArray(d) || d.length < 15) return;
    const now = performance.now() / 1000;
    const seq = d[0];
    if (seq <= this.lastSeq && this.lastSeq - seq < 1000) return;     // застарілий/дубль (ненадійний канал)
    if (this.lastSeq >= 0 && seq > this.lastSeq + 1) this.lost += seq - this.lastSeq - 1;
    this.lastSeq = seq; this.packets++;
    const s = new Snap(d, now);
    if (!isFinite(s.p.x + s.p.y + s.p.z)) return;
    // оцінка зсуву годинників: мінімум (recv - sent) з повільним дрейфом
    const o = now - s.ts;
    if (this.off === null || o < this.off) this.off = o; else this.off += (o - this.off) * 0.01;
    this.buf.push(s);
    if (this.buf.length > 40) this.buf.shift();
    this.lastRecv = now;
    this.hasState = true;
  }

  update(dt, camPos, nightFactor) {
    this.time += dt;
    const now = performance.now() / 1000;
    if (!this.hasState) { this.group.visible = false; return; }
    if (this.direct) { this._present(dt, camPos, nightFactor, false); return; }
    const rt = now - (this.off || 0) - INTERP_DELAY;   // у шкалі відправника
    const b = this.buf;
    // знаходимо пару знімків
    let a = null, c = null;
    for (let i = b.length - 1; i >= 0; i--) { if (b[i].ts <= rt) { a = b[i]; c = b[i + 1] || null; break; } }
    let last = b[b.length - 1];
    if (!a) { a = b[0]; c = null; }
    if (c) {
      const k = clamp((rt - a.ts) / Math.max(0.001, c.ts - a.ts), 0, 1);
      this.pos.lerpVectors(a.p, c.p, k);
      // зовсім великий стрибок (респаун/телепорт) — не інтерполюємо
      if (a.p.distanceToSquared(c.p) > 120 * 120) this.pos.copy(c.p);
      _q.copy(a.q).slerp(c.q, k); this.quat.slerp(_q, 1 - Math.exp(-dt * 30));
      this.vel.lerpVectors(a.v, c.v, k);
      this.throttle = a.thr + (c.thr - a.thr) * k; this.hp = c.hp; this._flags(c.flags);
    } else {
      // немає свіжих даних: екстраполяція за швидкістю
      const dtE = clamp(rt - a.ts, 0, MAX_EXTRAP);
      this.pos.copy(a.p).addScaledVector(a.v, dtE);
      this.quat.slerp(a.q, 1 - Math.exp(-dt * 20));
      this.vel.copy(a.v).multiplyScalar(dtE >= MAX_EXTRAP ? 0 : 1);
      this.throttle = a.thr; this.hp = a.hp; this._flags(a.flags);
    }
    // прибрати старі знімки (залишаємо один до rt)
    while (b.length > 3 && b[1].ts < rt) b.shift();
    this._present(dt, camPos, nightFactor, now - this.lastRecv > 4);
  }

  _present(dt, camPos, nightFactor, stale) {
    this.group.position.copy(this.pos);
    this.model.quaternion.copy(this.quat);
    this.group.visible = this.alive && !stale;
    this.dist = camPos.distanceTo(this.pos);
    // мітка над дроном, розмір пропорційний відстані (постійний кутовий розмір)
    const sc = clamp(this.dist * 0.05, 1.6, 90);
    this.label.scale.set(sc * 4, sc, 1);
    this.label.position.set(0, 0.8 + sc * 0.7, 0);
    this.label.visible = this.s.hud.names && this.dist < 2500;
    animateDrone(this.model, dt, this.throttle, this.time, this.alive && !stale, nightFactor, this.dist);
  }

  _flags(f) {
    this.alive = !!(f & 1); this.boost = !!(f & 2); this.stunned = !!(f & 4);
  }

  dispose() {
    this.scene.remove(this.group);
    this.group.traverse((o) => { if (o.material && o.material.map && o.material === (this.label && this.label.material)) o.material.map.dispose(); });
  }
}

export class RemoteManager {
  constructor(scene, settings) {
    this.scene = scene; this.s = settings;
    this.map = new Map();
    this.selfId = '';
  }
  setSelf(id) { this.selfId = id; this.remove(id); }
  syncRoster(list) {
    const seen = new Set();
    for (const p of list) {
      if (p.id === this.selfId) continue;
      seen.add(p.id);
      let r = this.map.get(p.id);
      if (!r) { r = new RemotePlayer(this.scene, p, this.s); this.map.set(p.id, r); }
      else r.updateInfo(p);
    }
    for (const id of [...this.map.keys()]) if (!seen.has(id)) this.remove(id);
  }
  onState(id, d) { const r = this.map.get(id); if (r) r.pushState(d); }
  remove(id) { const r = this.map.get(id); if (r) { r.dispose(); this.map.delete(id); } }
  clear() { for (const id of [...this.map.keys()]) this.remove(id); }
  update(dt, camPos, night) { for (const r of this.map.values()) r.update(dt, camPos, night); }
  list() { return [...this.map.values()]; }
  get(id) { return this.map.get(id); }
}

// ── Візуальні ефекти подій: імпульс-кільця, маяки ──
export class EventFx {
  constructor(scene) {
    this.scene = scene;
    this.rings = [];
    this.beams = [];
    this.geoRing = new THREE.RingGeometry(0.85, 1, 40);
    this.geoBeam = new THREE.CylinderGeometry(0.6, 0.6, 1, 10, 1, true).translate(0, 0.5, 0);
    this.glow = makeGlowTexture();
  }
  pulse(pos, color, dir) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const m = new THREE.Mesh(this.geoRing, mat);
    m.position.copy(pos); m.renderOrder = 10;
    this.scene.add(m);
    this.rings.push({ m, t: 0, dur: 0.7, dir: dir ? dir.clone() : null });
    if (this.rings.length > 24) { const o = this.rings.shift(); this.scene.remove(o.m); o.m.material.dispose(); }
  }
  beam(pos, color, life = 25) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const m = new THREE.Mesh(this.geoBeam, mat);
    m.position.copy(pos); m.scale.set(1, 160, 1); m.renderOrder = 9;
    this.scene.add(m);
    this.beams.push({ m, t: 0, life });
    if (this.beams.length > 12) { const o = this.beams.shift(); this.scene.remove(o.m); o.m.material.dispose(); }
  }
  update(dt, cam) {
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i]; r.t += dt;
      const k = r.t / r.dur;
      if (k >= 1) { this.scene.remove(r.m); r.m.material.dispose(); this.rings.splice(i, 1); continue; }
      const s = 2 + k * 40;
      r.m.scale.setScalar(s);
      if (r.dir) { r.m.lookAt(r.m.position.x + r.dir.x, r.m.position.y + r.dir.y, r.m.position.z + r.dir.z); } else r.m.quaternion.copy(cam.quaternion);
      r.m.material.opacity = (1 - k) * 0.9;
    }
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const b = this.beams[i]; b.t += dt;
      if (b.t >= b.life) { this.scene.remove(b.m); b.m.material.dispose(); this.beams.splice(i, 1); continue; }
      b.m.material.opacity = 0.18 + 0.2 * (0.5 + 0.5 * Math.sin(b.t * 4)) * Math.min(1, (b.life - b.t) / 3);
      b.m.scale.x = b.m.scale.z = 1 + 0.15 * Math.sin(b.t * 6);
    }
  }
  clear() {
    for (const r of this.rings) { this.scene.remove(r.m); r.m.material.dispose(); }
    for (const b of this.beams) { this.scene.remove(b.m); b.m.material.dispose(); }
    this.rings.length = 0; this.beams.length = 0;
  }
}
