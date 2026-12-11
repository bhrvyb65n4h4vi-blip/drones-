// Прості ШІ-пілоти для командного режиму в одиночній грі
import * as THREE from 'three';
import { Flight } from './flight.js';
import { RemotePlayer } from './remote.js';
import { heightAt, LM, inCircle } from './heightmap.js';
import { clamp, wrapAngle, mulberry32 } from './util.js';
import { DRONES } from './config.js';

const BOT_NAMES = ['Ґава', 'Лелека', 'Яструб', 'Шершень', 'Бойко', 'Тополя', 'Грім', 'Сокіл'];
const SKINS = [
  { primary: '#1f6feb', accent: '#ffd500', camo: false }, { primary: '#ffd500', accent: '#1f6feb', camo: false },
  { primary: '#22252b', accent: '#00d1ff', camo: false }, { primary: '#5b6b3a', accent: '#c9b87a', camo: false },
];

export function safeAlt(x, z) {
  // мінімальна абсолютна висота польоту над об'єктами карти
  let m = Math.max(heightAt(x, z), 0) + 22;
  if (inCircle(LM.city, x, z, 1.15)) m = Math.max(m, heightAt(x, z) + 150);
  if (inCircle(LM.industry, x, z, 1.15)) m = Math.max(m, heightAt(x, z) + 105);
  if (inCircle(LM.windfarm, x, z, 1.2)) m = Math.max(m, heightAt(x, z) + 95);
  if (inCircle(LM.airfield, x, z, 1.5)) m = Math.max(m, heightAt(x, z) + 35);
  for (const v of [LM.villageA, LM.villageB, LM.villageC]) if (inCircle(v, x, z, 1.1)) m = Math.max(m, heightAt(x, z) + 40);
  return m;
}

export class Bot {
  constructor(g, idx, team, droneId) {
    this.g = g;
    this.id = 'bot' + idx;
    this.team = team;
    this.rnd = mulberry32(idx * 977 + 13);
    this.name = BOT_NAMES[idx % BOT_NAMES.length];
    this.flight = new Flight(droneId);
    this.info = { id: this.id, name: this.name, drone: droneId, skin: SKINS[team * 2 + (idx % 2)], team, score: 0, rtt: 0 };
    this.rp = new RemotePlayer(g.scene, this.info, g.settings);
    this.rp.direct = true;
    this.wp = new THREE.Vector3();
    this.wpT = 0;
    this.pulseCd = 2 + this.rnd() * 3;
    this.respawnT = 0;
    this.climb = 0;
    this.score = 0;
    this.spawn();
  }

  spawn() {
    const g = this.g;
    const home = this.team === 0 ? { x: LM.base.x - 18, z: LM.base.z + 14 } : { x: LM.villageA.x + 30, z: LM.villageA.z + 60 };
    const a = this.rnd() * 6.283, r = 6 + this.rnd() * 14;
    const x = home.x + Math.cos(a) * r, z = home.z + Math.sin(a) * r;
    this.flight.reset(x, Math.max(heightAt(x, z), 0) + 0.4, z, this.team === 0 ? 0.8 : -2.4);
    this.flight.pos.y = safeAlt(x, z) * 0.0 + Math.max(heightAt(x, z), 0) + 12;
    this.respawnT = 0;
    void g;
  }

  stun(t) { this.flight.stun = Math.max(this.flight.stun, t); }

  pickTarget() {
    const m = this.g.mode;
    const f = this.flight;
    let best = null, bd = 1e9;
    if (m.zones) {
      for (const z of m.zones) {
        // віддаємо перевагу ворожим/нейтральним зонам
        const mine = z.owner === this.team;
        const d = Math.hypot(z.x - f.pos.x, z.z - f.pos.z) + (mine ? 700 : 0) + this.rnd() * 200;
        if (d < bd) { bd = d; best = z; }
      }
    }
    if (best) {
      const a = this.rnd() * 6.283, r = Math.sqrt(this.rnd()) * best.r * 0.7;
      this.wp.set(best.x + Math.cos(a) * r, 0, best.z + Math.sin(a) * r);
      this.wp.y = best.y + (this.rnd() - 0.5) * 30;
    } else this.wp.set(f.pos.x, f.pos.y, f.pos.z);
    this.wpT = 3 + this.rnd() * 4;
  }

  update(dt, env) {
    const f = this.flight, g = this.g;
    if (!f.alive) {
      f.step(dt, env);
      this.respawnT += dt;
      if (f.crashFlag) { f.crashFlag = false; g.particles.crash(f.pos.x, f.pos.y, f.pos.z, 0.8); }
      if (this.respawnT > 3.5) this.spawn();
      this._sync();
      return;
    }
    this.wpT -= dt;
    if (this.wpT <= 0) this.pickTarget();
    const dx = this.wp.x - f.pos.x, dz = this.wp.z - f.pos.z;
    const dist = Math.hypot(dx, dz);
    const want = Math.atan2(dx, dz);
    const err = wrapAngle(want - f.yaw);
    const inp = f.input;
    inp.yaw = clamp(-err * 2.2, -1, 1);
    inp.z = clamp((1 - Math.abs(err) * 0.9) * (dist < 40 ? 0.35 : 0.85), 0.05, 0.9);
    inp.x = 0; inp.boost = false; inp.brake = false;
    // безпечна висота з урахуванням траєкторії попереду
    const fx = Math.sin(f.yaw), fz = Math.cos(f.yaw);
    const look = Math.max(40, f.hspeed * 3.2);
    let need = Math.max(safeAlt(f.pos.x, f.pos.z), safeAlt(f.pos.x + fx * look * 0.5, f.pos.z + fz * look * 0.5), safeAlt(f.pos.x + fx * look, f.pos.z + fz * look));
    if (f.impactFlag) this.climb = 2.0;
    if (this.climb > 0) { this.climb -= dt; need += 40; }
    const tgtY = Math.max(need, Math.min(this.wp.y, need + 30));
    inp.y = clamp((tgtY - f.pos.y) * 0.2, -0.7, 1);
    f.step(dt, env);
    // тактика: імпульс по гравцю
    this.pulseCd -= dt;
    if (this.pulseCd <= 0 && g.player.alive) {
      const p = g.flight.pos, d = p.distanceTo(f.pos);
      if (g.localTeam !== this.team && d < 55) {
        const ang = Math.abs(wrapAngle(Math.atan2(p.x - f.pos.x, p.z - f.pos.z) - f.yaw));
        if (ang < 0.6 && Math.random() < 0.5) { this.pulseCd = 3.2 + this.rnd() * 3; g.mode.onBotPulse && g.mode.onBotPulse(this); }
      }
    }
    this._sync();
  }

  _sync() {
    const f = this.flight, rp = this.rp;
    rp.pos.copy(f.pos); rp.vel.copy(f.vel); f.getQuat(rp.quat);
    rp.throttle = f.throttle; rp.hp = f.hp; rp.alive = f.alive; rp.stunned = f.stun > 0; rp.hasState = true; rp.lastRecv = performance.now() / 1000;
  }

  dispose() { this.rp.dispose(); }
}

export function makeBots(g, perTeam = 3) {
  const bots = [];
  const ids = Object.keys(DRONES);
  let k = 0;
  for (let team = 0; team < 2; team++) {
    const n = team === g.localTeam ? perTeam - 1 : perTeam;
    for (let i = 0; i < n; i++) bots.push(new Bot(g, k, team, ids[(k * 3 + 1) % ids.length])), k++;
  }
  return bots;
}
