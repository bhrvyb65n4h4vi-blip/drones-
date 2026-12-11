// Камери: FPV, від третьої особи, вільна, кінематографічна
import * as THREE from 'three';
import { heightAt, LM } from './heightmap.js';
import { clamp, damp, lerp, DEG, wrapAngle, makeNoise } from './util.js';
import { MAP } from './config.js';

export const CAM_MODES = ['chase', 'fpv', 'free', 'cine'];
export const CAM_LABELS = { fpv: 'FPV (від першої особи)', chase: 'Від третьої особи', free: 'Вільна камера', cine: 'Кінематографічна' };

const shakeNoise = makeNoise(777);
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _fwd = new THREE.Vector3(), _tgt = new THREE.Vector3();

export class CameraRig {
  constructor(camera, settings) {
    this.cam = camera;
    this.s = settings;
    this.mode = 'chase';
    this.chasePos = new THREE.Vector3();
    this.chaseYaw = 0;
    this.lookPitch = 0;       // нахил підвісу/огляду (від миші)
    this.lookYaw = 0;
    this.free = { pos: new THREE.Vector3(), yaw: 0, pitch: 0, vel: new THREE.Vector3() };
    this.cine = { t: 0, shot: 0, cut: 6, ang: 0, dist: 14, h: 4, seed: 1, pos: new THREE.Vector3(), targ: new THREE.Vector3() };
    this.smoothPos = new THREE.Vector3();
    this.fovCur = 75;
    this.time = 0;
    this.initialised = false;
    this.blend = 1;           // для плавного переходу між режимами
    this.prevPos = new THREE.Vector3(); this.prevQuat = new THREE.Quaternion();
    this.menuAngle = 0;
    this.speedFov = 0;
  }

  setMode(m, drone) {
    if (m === this.mode) return;
    // збережемо поточну позицію для плавного переходу
    this.prevPos.copy(this.cam.position); this.prevQuat.copy(this.cam.quaternion);
    this.blend = 0;
    this.mode = m;
    if (m === 'free') {
      this.free.pos.copy(this.cam.position);
      _e.setFromQuaternion(this.cam.quaternion, 'YXZ');
      this.free.yaw = _e.y; this.free.pitch = _e.x; this.free.vel.set(0, 0, 0);
    }
    if (m === 'chase' && drone) { this.chaseYaw = drone.yaw; this.lookPitch = 0; this.lookYaw = 0; }
    if (m === 'cine') { this.cine.t = 0; this.cine.shot = 0; this.cine.cut = 0.01; }
    if (m === 'fpv') { this.lookPitch = 0; this.lookYaw = 0; }
  }
  next(drone) {
    const i = CAM_MODES.indexOf(this.mode);
    this.setMode(CAM_MODES[(i + 1) % CAM_MODES.length], drone);
    return this.mode;
  }

  fovFor(def) { return this.s.fov > 0 ? this.s.fov : def.cam.fov; }

  // Основне оновлення. flight — фізика локального дрона; model — його 3D-модель
  update(dt, flight, model, look, freeMove, wind) {
    this.time += dt;
    const def = flight.def;
    const cam = this.cam;
    const sens = this.s.sens;
    const inv = this.s.invertY ? -1 : 1;
    const shakeAmt = this.s.camShake;

    // огляд від миші/сенсора
    const lk = 0.0022 * sens;
    if (this.mode === 'free') {
      this.free.yaw -= look.dx * lk;
      this.free.pitch = clamp(this.free.pitch - look.dy * lk * inv, -1.5, 1.5);
    } else if (this.mode === 'fpv') {
      this.lookYaw = clamp(this.lookYaw - look.dx * lk * 0.3, -1.2, 1.2);
      this.lookPitch = clamp(this.lookPitch - look.dy * lk * inv, -1.0, 1.0);
      if (Math.abs(look.dx) + Math.abs(look.dy) < 0.5) { this.lookYaw = damp(this.lookYaw, 0, 1.2, dt); this.lookPitch = damp(this.lookPitch, 0, 1.0, dt); }
    } else if (this.mode === 'chase') {
      this.lookPitch = clamp(this.lookPitch - look.dy * lk * inv * 0.8, -0.7, 1.0);
      this.lookYaw = clamp(this.lookYaw - look.dx * lk * 0.0, -1.2, 1.2);
      if (Math.abs(look.dy) < 0.5) this.lookPitch = damp(this.lookPitch, 0, 0.6, dt);
    }

    const fovBase = this.fovFor(def);
    let fovTarget = fovBase;
    const dpos = flight.pos;

    if (this.mode === 'fpv') {
      // камера в носі дрона, піднята під кутом FPV
      const cp = model.userData.camPos;
      flight.getQuat(_q);
      const tilt = def.cam.fpvTilt * DEG;
      if (flight.mode === 'angle') {
        // у стабілізованому режимі компенсуємо частину тангажу та крену для читабельності
        _e.set(flight.pitch * 0.55 + tilt * 0.5 + this.lookPitch, flight.yaw + this.lookYaw, flight.roll * 0.65, 'YXZ');
        _q2.setFromEuler(_e);
      } else {
        _q2.copy(_q);
        _q.setFromEuler(_e.set(tilt + this.lookPitch, this.lookYaw, 0, 'YXZ'));
        _q2.multiply(_q);
      }
      _v.copy(cp).applyQuaternion(_q2.copy(_q2)).add(dpos);
      // позиція — по корпусу дрона
      flight.getQuat(_q);
      _v.copy(cp).applyQuaternion(_q).add(dpos);
      cam.position.copy(_v);
      // орієнтацію береться з _q2 (обчислена вище)
      if (flight.mode === 'angle') { _e.set(flight.pitch * 0.55 + tilt * 0.5 + this.lookPitch, flight.yaw + this.lookYaw, flight.roll * 0.65, 'YXZ'); cam.quaternion.setFromEuler(_e); }
      else { flight.getQuat(_q); _q2.setFromEuler(_e.set(tilt + this.lookPitch, this.lookYaw, 0, 'YXZ')); cam.quaternion.copy(_q).multiply(_q2); }
      // ефект швидкості: розширення FOV
      this.speedFov = damp(this.speedFov, clamp(flight.hspeed / def.vmax, 0, 1.3) * 10 + (flight.input.boost ? 5 : 0), 3, dt);
      fovTarget = fovBase + this.speedFov;
      model.visible = false;
    } else if (this.mode === 'chase') {
      model.visible = true;
      const dist = def.cam.dist * this.s.camDist;
      // курс камери повільно наздоганяє курс дрона
      const dyaw = wrapAngle(flight.yaw - this.chaseYaw);
      this.chaseYaw += dyaw * (1 - Math.exp(-dt * (3.2 + Math.abs(dyaw) * 1.5)));
      const vy = clamp(flight.vel.y / 25, -0.6, 0.6);
      const back = dist * (1 + clamp(flight.hspeed / def.vmax, 0, 1.2) * 0.35);
      const elev = 0.2 + this.lookPitch * 0.9 - vy * 0.15;
      _tgt.set(
        dpos.x - Math.sin(this.chaseYaw) * back * Math.cos(elev),
        dpos.y + def.cam.height + Math.sin(elev) * back,
        dpos.z - Math.cos(this.chaseYaw) * back * Math.cos(elev),
      );
      if (!this.initialised) this.chasePos.copy(_tgt);
      this.chasePos.x = damp(this.chasePos.x, _tgt.x, 9, dt);
      this.chasePos.y = damp(this.chasePos.y, _tgt.y, 7, dt);
      this.chasePos.z = damp(this.chasePos.z, _tgt.z, 9, dt);
      cam.position.copy(this.chasePos);
      _v.set(dpos.x, dpos.y + 0.15, dpos.z).addScaledVector(flight.vel, 0.08);
      cam.lookAt(_v);
      fovTarget = fovBase + clamp(flight.hspeed / def.vmax, 0, 1.2) * 7;
    } else if (this.mode === 'free') {
      model.visible = true;
      const f = this.free;
      _e.set(f.pitch, f.yaw, 0, 'YXZ');
      cam.quaternion.setFromEuler(_e);
      // рух камери (WASD/space/ctrl), Shift = швидше
      const sp = (freeMove.boost ? 90 : 22) * (0.5 + this.s.camDist * 0.5);
      _fwd.set(0, 0, -1).applyQuaternion(cam.quaternion);
      _v.set(1, 0, 0).applyQuaternion(cam.quaternion);
      _tgt.set(0, 0, 0).addScaledVector(_fwd, freeMove.z * sp).addScaledVector(_v, freeMove.x * sp);
      _tgt.y += freeMove.y * sp * 0.7;
      f.vel.x = damp(f.vel.x, _tgt.x, 6, dt); f.vel.y = damp(f.vel.y, _tgt.y, 6, dt); f.vel.z = damp(f.vel.z, _tgt.z, 6, dt);
      f.pos.addScaledVector(f.vel, dt);
      const lim = MAP.half - 20;
      f.pos.x = clamp(f.pos.x, -lim, lim); f.pos.z = clamp(f.pos.z, -lim, lim);
      f.pos.y = clamp(f.pos.y, Math.max(heightAt(f.pos.x, f.pos.z), 0) + 1.0, MAP.ceiling + 200);
      cam.position.copy(f.pos);
    } else if (this.mode === 'cine') {
      model.visible = true;
      this._cine(dt, flight, def);
    }

    // вібрація камери (не в free)
    if (this.mode !== 'free' && this.mode !== 'cine') {
      const sh = flight.shake * shakeAmt * (this.mode === 'fpv' ? 1 : 0.35);
      const t = this.time;
      const sx = shakeNoise(t * 24, 1.7) * 0.0035 * sh, sy = shakeNoise(t * 27, 8.3) * 0.0035 * sh, sz = shakeNoise(t * 20, 4.2) * 0.002 * sh;
      _q.setFromEuler(_e.set(sy, sx, sz, 'YXZ'));
      cam.quaternion.multiply(_q);
      if (this.mode === 'fpv') { cam.position.x += shakeNoise(t * 31, 2.2) * 0.002 * sh; cam.position.y += shakeNoise(t * 29, 5.5) * 0.002 * sh; }
    }

    // не заходимо під землю
    if (this.mode !== 'fpv') {
      const gh = Math.max(heightAt(cam.position.x, cam.position.z), 0);
      if (cam.position.y < gh + 0.8) cam.position.y = gh + 0.8;
      if (this.mode === 'chase') { this.chasePos.y = Math.max(this.chasePos.y, gh + 0.8); }
    } else {
      const gh = Math.max(heightAt(cam.position.x, cam.position.z), 0);
      if (cam.position.y < gh + 0.1) cam.position.y = gh + 0.1;
    }

    // плавний перехід між режимами
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt * 3.2);
      const k = this.blend * this.blend * (3 - 2 * this.blend);
      cam.position.lerpVectors(this.prevPos, cam.position, k);
      cam.quaternion.slerpQuaternions(this.prevQuat, cam.quaternion, k);
    }
    this.fovCur = damp(this.fovCur, fovTarget, 6, dt);
    if (Math.abs(cam.fov - this.fovCur) > 0.01) { cam.fov = this.fovCur; cam.updateProjectionMatrix(); }
    this.initialised = true;
    void wind; void lerp;
  }

  _cine(dt, flight, def) {
    const c = this.cine;
    c.t += dt; c.cut -= dt;
    const d = flight.pos;
    if (c.cut <= 0) {
      c.shot = (c.shot + 1) % 5;
      c.cut = 5 + Math.random() * 3;
      c.ang = Math.random() * 6.283;
      c.dist = (def.cam.dist * 2.4) * (0.8 + Math.random() * 0.8);
      c.h = 1 + Math.random() * 5;
      c.dir = Math.random() < 0.5 ? 1 : -1;
      c.t = 0;
      c.start = d.clone();
    }
    const vx = flight.vel.x, vz = flight.vel.z;
    const sp = Math.hypot(vx, vz);
    switch (c.shot) {
      case 0: { // орбіта
        const a = c.ang + c.t * 0.35 * c.dir;
        _tgt.set(d.x + Math.cos(a) * c.dist, d.y + c.h, d.z + Math.sin(a) * c.dist);
        break;
      }
      case 1: { // збоку, рухається разом
        const ang = flight.yaw + Math.PI / 2 * c.dir;
        _tgt.set(d.x + Math.sin(ang) * c.dist * 0.9, d.y + 0.6 + c.h * 0.2, d.z + Math.cos(ang) * c.dist * 0.9);
        break;
      }
      case 2: { // низько знизу
        const a = c.ang + c.t * 0.2;
        _tgt.set(d.x + Math.cos(a) * c.dist * 1.2, Math.max(heightAt(d.x, d.z), 0) + 1.8, d.z + Math.sin(a) * c.dist * 1.2);
        break;
      }
      case 3: { // зверху-ззаду
        _tgt.set(d.x - Math.sin(flight.yaw) * c.dist * 0.8, d.y + c.dist * 0.7, d.z - Math.cos(flight.yaw) * c.dist * 0.8);
        break;
      }
      default: { // спереду
        _tgt.set(d.x + Math.sin(flight.yaw) * c.dist + vx * 0.4, d.y + 1.5 + c.h * 0.2, d.z + Math.cos(flight.yaw) * c.dist + vz * 0.4);
      }
    }
    if (!this.initialised || c.snap) { c.pos.copy(_tgt); c.snap = false; }
    const lam = c.t < 0.15 ? 40 : (c.shot === 1 || c.shot === 3 ? 4 : 2.2);
    c.pos.x = damp(c.pos.x, _tgt.x, lam, dt); c.pos.y = damp(c.pos.y, _tgt.y, lam, dt); c.pos.z = damp(c.pos.z, _tgt.z, lam, dt);
    this.cam.position.copy(c.pos);
    c.targ.x = damp(c.targ.x, d.x + flight.vel.x * 0.15, 8, dt); c.targ.y = damp(c.targ.y, d.y, 8, dt); c.targ.z = damp(c.targ.z, d.z + flight.vel.z * 0.15, 8, dt);
    this.cam.lookAt(c.targ);
    void sp;
  }

  // Камера для меню: повільний політ навколо орієнтирів
  menuUpdate(dt, structures) {
    this.menuAngle += dt * 0.06;
    const cam = this.cam;
    const lms = structures && structures.landmarks.length ? structures.landmarks : [{ x: LM.base.x, z: LM.base.z, y: 40 }];
    const idx = Math.floor(this.menuAngle / 1.4) % lms.length;
    const lm = lms[idx];
    const a = this.menuAngle * 2.2;
    const R = 110 + (idx % 3) * 35;
    const ty = (lm.y || 40) - 8;
    _tgt.set(lm.x + Math.cos(a) * R, Math.max(ty + 20, heightAt(lm.x, lm.z) + 35), lm.z + Math.sin(a) * R);
    if (!this._mp) this._mp = new THREE.Vector3(), this._mt = new THREE.Vector3(), this._mi = -1;
    if (this._mi !== idx) { this._mi = idx; this._mp.copy(_tgt); this._mt.set(lm.x, ty, lm.z); this.blend = 0; this.prevPos.copy(cam.position); this.prevQuat.copy(cam.quaternion); }
    this._mp.x = damp(this._mp.x, _tgt.x, 1.5, dt); this._mp.y = damp(this._mp.y, _tgt.y, 1.5, dt); this._mp.z = damp(this._mp.z, _tgt.z, 1.5, dt);
    this._mt.x = damp(this._mt.x, lm.x, 2, dt); this._mt.y = damp(this._mt.y, ty, 2, dt); this._mt.z = damp(this._mt.z, lm.z, 2, dt);
    cam.position.copy(this._mp);
    cam.lookAt(this._mt);
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt * 0.5);
      const k = this.blend * this.blend * (3 - 2 * this.blend);
      cam.position.lerpVectors(this.prevPos, cam.position, k);
      cam.quaternion.slerpQuaternions(this.prevQuat, cam.quaternion, k);
    }
    const gh = Math.max(heightAt(cam.position.x, cam.position.z), 0);
    if (cam.position.y < gh + 3) cam.position.y = gh + 3;
    if (Math.abs(cam.fov - 60) > 0.01) { cam.fov = damp(cam.fov, 60, 4, dt); cam.updateProjectionMatrix(); }
  }
}
