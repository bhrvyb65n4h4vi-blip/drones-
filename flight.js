// Фізика польоту дрона: два режими — Angle (стабілізований) та Acro (ручний)
import * as THREE from 'three';
import { DRONES, G, MAP } from './config.js';
import { heightAt } from './heightmap.js';
import { clamp, damp, lerp, DEG, makeNoise, wrapAngle } from './util.js';

const turbNoise = makeNoise(4242);
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _f = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
const contacts = [];

export class Flight {
  constructor(droneId = 'zhaivoronok') {
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.angVel = new THREE.Vector3();   // локальні кутові швидкості (для acro та візуалізації)
    this.yaw = 0; this.pitch = 0; this.roll = 0;   // Angle: фактичні кути
    this.input = { x: 0, z: 0, y: 0, yaw: 0, boost: false, brake: false, pitchStick: 0, rollStick: 0 };
    this.mode = 'angle';
    this.hp = 100; this.alive = true; this.deadTimer = 0;
    this.stun = 0;
    this.boostE = 1;
    this.throttle = 0.4; // для звуку/анімації 0..1
    this.landed = true;
    this.agl = 0;
    this.groundH = 0;
    this.speed = 0; this.hspeed = 0; this.vspeed = 0;
    this.accel = new THREE.Vector3();
    this.shake = 0;
    this.impact = 0;           // остання сила удару (для звуку/HUD)
    this.impactFlag = false;
    this.lastHit = { nx: 0, ny: 1, nz: 0, x: 0, y: 0, z: 0, v: 0, kind: '' };
    this.crashFlag = false;
    this.onWater = false;
    this.setDrone(droneId);
    this.nTime = Math.random() * 100;
  }

  setDrone(id) {
    this.def = DRONES[id] || DRONES.zhaivoronok;
    const d = this.def;
    this.hover = 1 / d.twr;
    // коефіцієнт квадратичного опору: g*tan(maxTilt) = c2*vmax²
    this.c2 = Math.max(0.0005, (G * Math.tan(d.maxTilt * DEG) - d.c1 * d.vmax) / (d.vmax * d.vmax));
    this.hp = d.hp; this.maxHp = d.hp;
  }

  reset(x, y, z, yaw = 0) {
    this.pos.set(x, y, z);
    this.vel.set(0, 0, 0);
    this.yaw = yaw; this.pitch = 0; this.roll = 0;
    this.angVel.set(0, 0, 0);
    this.quat.setFromEuler(_e.set(0, yaw, 0, 'YXZ'));
    this.hp = this.def.hp; this.maxHp = this.def.hp;
    this.alive = true; this.deadTimer = 0; this.stun = 0; this.boostE = 1;
    this.landed = true; this.crashFlag = false;
  }

  setMode(m) {
    if (m === this.mode) return;
    this.mode = m;
    if (m === 'acro') {
      // збережемо поточну орієнтацію
      this.quat.setFromEuler(_e.set(this.pitch, this.yaw, this.roll, 'YXZ'));
    } else {
      _e.setFromQuaternion(this.quat, 'YXZ');
      this.yaw = _e.y; this.pitch = _e.x; this.roll = _e.z;
    }
  }

  // Основний крок. env: {wind:Vector3, turb:number, thrust:number, terrain, structures}
  step(dt, env) {
    const d = this.def;
    if (!this.alive) { this._deadStep(dt, env); return; }
    const inp = this.input;
    // оглушення: керування спотворюється
    let ix = inp.x, iz = inp.z, iy = inp.y, iyaw = inp.yaw;
    if (this.stun > 0) {
      this.stun -= dt;
      const k = Math.min(1, this.stun / 0.6);
      this.nTime += dt;
      ix = lerp(ix, Math.sin(this.nTime * 11) * 0.9, 0.7 * k);
      iz = lerp(iz, Math.sin(this.nTime * 9 + 2) * 0.9, 0.7 * k);
      iyaw = lerp(iyaw, Math.sin(this.nTime * 7) * 1, 0.8 * k);
      iy *= 1 - 0.5 * k;
    }
    const boost = inp.boost && this.boostE > 0.02;
    if (boost) this.boostE = Math.max(0, this.boostE - dt / 3.2);
    else this.boostE = Math.min(1, this.boostE + dt / (inp.boost ? 20 : 6));
    const bmul = boost ? d.boost : 1;
    const thrustMul = env.thrust || 1;

    // вітер, відносна швидкість повітря
    _w.copy(env.wind).multiplyScalar(d.wind);
    // турбулентність (низькочастотний шум)
    this.nTime += dt;
    const tt = this.nTime;
    const hFactor = clamp(1.4 - this.agl / 400, 0.6, 1.4);
    const tur = env.turb * hFactor * d.wind;
    const tx = turbNoise(tt * 0.9, 1.3) + 0.5 * turbNoise(tt * 2.7, 8.1);
    const ty = turbNoise(tt * 0.8, 4.4) + 0.5 * turbNoise(tt * 2.9, 5.2);
    const tz = turbNoise(tt * 1.0, 9.7) + 0.5 * turbNoise(tt * 2.5, 2.2);
    const gust = 1 + 0.5 * Math.sin(tt * 0.35) * Math.sin(tt * 0.113 + 1.3);
    _w.x *= gust; _w.z *= gust;

    this.accel.set(0, 0, 0);
    if (this.mode === 'angle') this._stepAngle(dt, ix, iz, iy, iyaw, bmul, thrustMul, _w, tur, tx, ty, tz, env);
    else this._stepAcro(dt, ix, iz, iy, iyaw, bmul, thrustMul, _w, tur, tx, ty, tz, env);

    // інтегрування
    this.pos.addScaledVector(this.vel, dt);
    this._collide(dt, env);

    this.hspeed = Math.hypot(this.vel.x, this.vel.z);
    this.vspeed = this.vel.y;
    this.speed = this.vel.length();
    // для звуку/анімації
    const upAccel = this.accel.y + G;
    this.throttle = clamp(0.2 + (upAccel / (G * d.twr)) * 0.6 + this.hspeed / (d.vmax * 2.2) * 0.35 + (boost ? 0.2 : 0), 0.05, 1);
    if (this.landed && iy <= 0.05 && Math.abs(ix) + Math.abs(iz) < 0.05) this.throttle = 0.12;
    // тряска камери
    const tarShake = 0.12 + this.throttle * 0.25 + this.hspeed / d.vmax * 0.35 + tur * 0.45 + (boost ? 0.3 : 0);
    this.shake = damp(this.shake, tarShake, 6, dt);
    if (this.landed) this.shake *= 0.4;
  }

  _drag(dt, rel, k1) {
    const sp = rel.length();
    const c = this.c2 * sp + k1;
    return Math.exp(-c * dt);
  }

  _stepAngle(dt, ix, iz, iy, iyaw, bmul, thrustMul, wind, tur, tx, ty, tz, env) {
    const d = this.def;
    // орієнтація
    this.yaw = wrapAngle(this.yaw - iyaw * d.yawRate * DEG * dt * (this.landed ? 0.7 : 1));
    const maxT = d.maxTilt * DEG * (bmul > 1 ? 1.12 : 1);
    const tgtPitch = -iz * maxT;      // вперед → нахил носа вниз (pitch>0 у Three = ніс вгору)
    const tgtRoll = -ix * maxT;       // вправо → крен вправо (roll<0 по Z)
    const k = 1 - Math.exp(-dt / Math.max(0.03, d.resp));
    // повітряні збурення нахиляють корпус
    const wob = tur * 0.05;
    this.pitch += (tgtPitch + tz * wob - this.pitch) * k;
    this.roll += (tgtRoll + tx * wob - this.roll) * k;
    this.quat.setFromEuler(_e.set(this.pitch, this.yaw, this.roll, 'YXZ'));

    // горизонтальна тяга за нахилом
    const fwdX = Math.sin(this.yaw), fwdZ = Math.cos(this.yaw);
    const rgtX = Math.cos(this.yaw), rgtZ = -Math.sin(this.yaw);
    const tanP = Math.tan(-this.pitch), tanR = Math.tan(-this.roll);
    const aF = G * tanP * bmul * (env.thrust || 1), aR = G * tanR * bmul * (env.thrust || 1);
    let ax = fwdX * aF + rgtX * aR, az = fwdZ * aF + rgtZ * aR;

    // відносна швидкість повітря
    const rvx = this.vel.x - wind.x, rvz = this.vel.z - wind.z, rvy = this.vel.y - wind.y * 0;
    const rs = Math.hypot(rvx, rvz);
    const k1 = d.c1;
    ax += -(this.c2 * rs + k1) * rvx;
    az += -(this.c2 * rs + k1) * rvz;
    // турбулентні поштовхи
    const tAcc = tur * 3.2;
    ax += tx * tAcc; az += tz * tAcc;
    // гальмо/авто-утримання при нульовому вводі (активний демпфер)
    const noInput = Math.abs(ix) + Math.abs(iz) < 0.02;
    if (this.input.brake || (noInput && this.agl > 0.3)) {
      const kb = this.input.brake ? 3.2 : 0.55;
      ax += -(this.vel.x - wind.x) * kb; az += -(this.vel.z - wind.z) * kb;
    }
    // вертикаль
    const up = iy;
    let vTgt = up > 0 ? up * d.climb * (bmul > 1 ? 1.2 : 1) : up * d.descend;
    // асистент м'якої посадки: біля землі обмежуємо швидкість зниження
    if (vTgt < 0) vTgt = Math.max(vTgt, -(1.3 + Math.max(0, this.agl - 0.3) * 0.95));
    let ay;
    const maxUp = G * (d.twr * thrustMul - 1), maxDown = G * 0.9;
    const vk = 3.2 / (0.4 + d.mass * 0.05);
    ay = (vTgt - this.vel.y) * vk;
    ay += ty * tur * 5;
    // демпфування вертикалі
    ay = clamp(ay, -maxDown, maxUp);
    if (this.landed && up <= 0.02 && this.vel.y <= 0.01) ay = 0;
    this.vel.x += ax * dt; this.vel.z += az * dt; this.vel.y += ay * dt;
    this.accel.set(ax, ay, az);
  }

  _stepAcro(dt, ix, iz, iy, iyaw, bmul, thrustMul, wind, tur, tx, ty, tz, env) {
    const d = this.def;
    const rate = d.acro * DEG * (this.landed ? 0.35 : 1);
    // кутові швидкості (локальні осі корпусу): X — pitch, Y — yaw, Z — roll
    const resp = 1 - Math.exp(-dt / Math.max(0.03, d.resp * 0.6));
    const tgtP = -iz * rate, tgtR = -ix * rate, tgtY = -iyaw * d.yawRate * 1.5 * DEG;
    this.angVel.x += (tgtP + tz * tur * 0.4 - this.angVel.x) * resp;
    this.angVel.z += (tgtR + tx * tur * 0.4 - this.angVel.z) * resp;
    this.angVel.y += (tgtY - this.angVel.y) * resp;
    _q.setFromEuler(_e.set(this.angVel.x * dt, this.angVel.y * dt, this.angVel.z * dt, 'XYZ'));
    this.quat.multiply(_q).normalize();
    // тягу задає "газ": нейтраль=зависання
    const hov = this.hover;
    const thr = iy >= 0 ? hov + iy * (1 - hov) : hov + iy * hov;
    const tAcc = thr * d.twr * G * thrustMul * (bmul > 1 ? 1.2 : 1);
    _u.set(0, 1, 0).applyQuaternion(this.quat);
    let ax = _u.x * tAcc, ay = _u.y * tAcc - G, az = _u.z * tAcc;
    const rvx = this.vel.x - wind.x, rvz = this.vel.z - wind.z, rvy = this.vel.y;
    const rs = Math.hypot(rvx, rvy, rvz);
    const cc = this.c2 * rs + d.c1 * 0.5;
    ax -= cc * rvx; ay -= cc * rvy * 0.8; az -= cc * rvz;
    ax += tx * tur * 3.2; az += tz * tur * 3.2; ay += ty * tur * 2.2;
    if (this.input.brake) { ax -= (this.vel.x - wind.x) * 1.2; az -= (this.vel.z - wind.z) * 1.2; ay -= this.vel.y * 1.2; }
    if (this.landed && iy <= 0.02) { ax *= 0.3; az *= 0.3; if (ay < 0) ay = 0; }
    this.vel.x += ax * dt; this.vel.y += ay * dt; this.vel.z += az * dt;
    this.accel.set(ax, ay, az);
    // вирівняти для логіки
    _e.setFromQuaternion(this.quat, 'YXZ');
    this.yaw = _e.y; this.pitch = _e.x; this.roll = _e.z;
  }

  _collide(dt, env) {
    const d = this.def;
    const p = this.pos, v = this.vel;
    const r = d.radius * 0.6;
    this.impactFlag = false;
    // межі світу
    const lim = MAP.half - 25;
    if (Math.abs(p.x) > lim) { p.x = clamp(p.x, -lim, lim); v.x *= -0.2; }
    if (Math.abs(p.z) > lim) { p.z = clamp(p.z, -lim, lim); v.z *= -0.2; }
    if (p.y > MAP.ceiling) { p.y = MAP.ceiling; if (v.y > 0) v.y = 0; }

    // ландшафт (опорна висота = центр масс; висота шасі ~ r)
    const gh = Math.max(heightAt(p.x, p.z), MAP.waterLevel + 0.15);
    this.groundH = heightAt(p.x, p.z);
    this.onWater = this.groundH < MAP.waterLevel + 0.05;
    const floorY = gh + r;
    this.landed = false;
    if (p.y <= floorY + 0.02) {
      const nrm = this._groundNormal(p.x, p.z);
      const vn = v.x * nrm.x + v.y * nrm.y + v.z * nrm.z;
      if (vn < -0.5) this._hit(-vn, nrm.x, nrm.y, nrm.z, p.x, floorY, p.z, this.onWater ? 'water' : 'ground', env);
      if (p.y < floorY) p.y = floorY;
      if (vn < 0) { v.x -= nrm.x * vn * 1.0; v.y -= nrm.y * vn * 1.0; v.z -= nrm.z * vn * 1.0; }
      // тертя
      const fr = Math.exp(-(this.onWater ? 2.5 : 5.5) * dt);
      v.x *= fr; v.z *= fr;
      if (v.y > 0.6) { /* відскок */ } else this.landed = true;
      if (this.onWater) { v.y = Math.max(v.y, 0); }
    }
    this.agl = Math.max(0, p.y - Math.max(this.groundH, 0));

    // споруди
    if (env.structures && p.y < 330) {
      const n = env.structures.collide(p, r, contacts);
      for (let i = 0; i < n; i++) {
        const c = contacts[i];
        p.x += c.nx * c.depth; p.y += c.ny * c.depth; p.z += c.nz * c.depth;
        const vn = v.x * c.nx + v.y * c.ny + v.z * c.nz;
        if (vn < 0) {
          if (vn < -0.8) this._hit(-vn, c.nx, c.ny, c.nz, p.x - c.nx * r, p.y - c.ny * r, p.z - c.nz * r, 'structure', env);
          const e = 1.0 + 0.15;
          v.x -= c.nx * vn * e; v.y -= c.ny * vn * e; v.z -= c.nz * vn * e;
        }
      }
    }
    // дерева
    if (env.terrain && this.agl < 40) {
      env.terrain.forTreesNear(p.x, p.z, r + 4, (tx, tz, base, H, R, type) => {
        const dx = p.x - tx, dz = p.z - tz;
        const dh = Math.hypot(dx, dz);
        const top = base + H;
        if (p.y > top + r || p.y < base - 1) return;
        // крона: конус/куля; зменшуємо радіус з висотою
        const hRel = clamp((p.y - base) / H, 0, 1);
        const rad = (type === 0 ? R * (1 - hRel * 0.85) : R * (hRel > 0.35 ? 1 - Math.pow((hRel - 0.62) * 1.8, 2) * 0.5 : 0.18)) + r;
        const trunk = 0.5 + r;
        const eff = Math.max(rad, trunk);
        if (dh < eff) {
          const nx = dh > 1e-4 ? dx / dh : 1, nz = dh > 1e-4 ? dz / dh : 0;
          const pen = eff - dh;
          p.x += nx * pen; p.z += nz * pen;
          const vn = v.x * nx + v.z * nz;
          if (vn < 0) {
            if (vn < -1.2) this._hit(-vn * 0.55, nx, 0, nz, p.x, p.y, p.z, 'tree', env);
            v.x -= nx * vn * 1.15; v.z -= nz * vn * 1.15;
            v.x *= 0.92; v.z *= 0.92;
          }
        }
      });
    }
  }

  _groundNormal(x, z) {
    const e = 1.2;
    const dx = heightAt(x + e, z) - heightAt(x - e, z), dz = heightAt(x, z + e) - heightAt(x, z - e);
    const l = Math.hypot(dx, 2 * e, dz);
    this._gn = this._gn || { x: 0, y: 1, z: 0 };
    this._gn.x = -dx / l; this._gn.y = 2 * e / l; this._gn.z = -dz / l;
    return this._gn;
  }

  _hit(speed, nx, ny, nz, x, y, z, kind, env) {
    const d = this.def;
    const soft = kind === 'water' ? 0.35 : kind === 'tree' ? 0.45 : 1;
    // допустима швидкість приземлення
    const safe = 4.5 / Math.sqrt(d.fragile) + (kind === 'ground' && this.input.y < -0.5 ? 0 : 0);
    const over = speed - safe;
    this.impact = speed;
    this.impactFlag = true;
    this.lastHit.nx = nx; this.lastHit.ny = ny; this.lastHit.nz = nz;
    this.lastHit.x = x; this.lastHit.y = y; this.lastHit.z = z; this.lastHit.v = speed; this.lastHit.kind = kind;
    if (over > 0) {
      const dmg = over * over * 0.9 * d.fragile * soft + over * 2;
      this.hp -= dmg;
      if (this.hp <= 0) { this.hp = 0; this._die(); }
    }
    this.shake = Math.min(2.5, this.shake + speed * 0.12);
  }

  _die() {
    this.alive = false;
    this.deadTimer = 0;
    this.crashFlag = true;
    this.throttle = 0;
  }

  damage(n) {
    if (!this.alive) return;
    this.hp -= n;
    if (this.hp <= 0) { this.hp = 0; this._die(); }
  }

  repair(rate, dt) {
    if (this.alive) this.hp = Math.min(this.maxHp, this.hp + rate * dt);
  }

  _deadStep(dt, env) {
    // падіння після аварії
    this.deadTimer += dt;
    this.vel.y -= G * dt;
    this.vel.multiplyScalar(Math.exp(-0.4 * dt));
    this.pos.addScaledVector(this.vel, dt);
    const gh = Math.max(heightAt(this.pos.x, this.pos.z), MAP.waterLevel);
    if (this.pos.y < gh + 0.2) { this.pos.y = gh + 0.2; this.vel.set(0, 0, 0); }
    this.agl = Math.max(0, this.pos.y - gh);
    this.hspeed = Math.hypot(this.vel.x, this.vel.z); this.vspeed = this.vel.y; this.speed = this.vel.length();
    this.throttle = 0;
    this.shake = damp(this.shake, 0, 5, dt);
    void env;
  }

  // Орієнтація як кватерніон (для рендера)
  getQuat(out) {
    if (this.mode === 'angle') return out.setFromEuler(_e.set(this.pitch, this.yaw, this.roll, 'YXZ'));
    return out.copy(this.quat);
  }
}
