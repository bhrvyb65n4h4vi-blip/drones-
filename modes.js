// Ігрові режими: Free Flight, Drone Racing, Team Battle, Training, Multiplayer Sandbox
import * as THREE from 'three';
import { TEAMS, DRONES } from './config.js';
import { LM, heightAt, riverCx, BRIDGES, BRIDGE_LEVEL } from './heightmap.js';
import { clamp, wrapAngle, fmtTime, DEG } from './util.js';
import { makeLabelTexture } from './textures.js';
import { makeBots } from './bots.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

// ═══════════ Кільця (брами) ═══════════
export class RingSet {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.rings = [];
    this.geo = new THREE.TorusGeometry(1, 0.045, 8, 40);
    this.discGeo = new THREE.CircleGeometry(0.97, 32);
    this.time = 0;
  }
  clear() {
    for (const r of this.rings) { this.group.remove(r.obj); r.mat.dispose(); r.discMat.dispose(); }
    this.rings.length = 0;
  }
  add(pos, normal, radius, label) {
    const mat = new THREE.MeshBasicMaterial({ color: 0x2f81f7, transparent: true, opacity: 0.8, fog: true });
    const discMat = new THREE.MeshBasicMaterial({ color: 0x2f81f7, transparent: true, opacity: 0.0, side: THREE.DoubleSide, depthWrite: false, fog: true });
    const obj = new THREE.Group();
    const ring = new THREE.Mesh(this.geo, mat); ring.scale.setScalar(radius);
    const disc = new THREE.Mesh(this.discGeo, discMat); disc.scale.setScalar(radius);
    obj.add(ring, disc);
    obj.position.copy(pos);
    obj.lookAt(pos.x + normal.x, pos.y + normal.y, pos.z + normal.z);
    this.group.add(obj);
    const r = { obj, mat, discMat, pos: pos.clone(), normal: normal.clone().normalize(), radius, state: 'later', label };
    this.rings.push(r);
    return r;
  }
  setState(r, st) {
    r.state = st;
    const col = { next: 0xffd500, after: 0x2f81f7, later: 0x2a4a80, done: 0x3fb950, hidden: 0x000000 }[st];
    r.mat.color.setHex(col); r.discMat.color.setHex(col);
    r.mat.opacity = { next: 1, after: 0.85, later: 0.45, done: 0.25, hidden: 0 }[st];
    r.obj.visible = st !== 'hidden';
  }
  update(dt) {
    this.time += dt;
    for (const r of this.rings) {
      if (r.state === 'next') {
        const k = 0.5 + 0.5 * Math.sin(this.time * 5);
        r.discMat.opacity = 0.1 + k * 0.12;
        r.obj.children[0].scale.setScalar(r.radius * (1 + 0.02 * k));
      } else r.discMat.opacity = 0;
    }
  }
  dispose() { this.clear(); this.scene.remove(this.group); }
}

class BaseMode {
  constructor(g, opts = {}) { this.g = g; this.opts = opts; this.id = 'base'; this.name = ''; this.time = 0; }
  start() {}
  update() {}
  end() {}
  onEvent() {}
  onEvSpy() {}
  onPulse() { return null; }
  onRoster() {}
  onCrash() {}
  markers() { return []; }
  waypoints() { return []; }
  actions() { return []; }
  respawnPoint() { return this.g.spawnPoint(); }
  get allowPulseTag() { return false; }
}

// ═══════════ Вільний політ / Пісочниця ═══════════
function buildPOIs(g) {
  const L = g.structures ? g.structures.landmarks : [];
  const list = [];
  const add = (id, name, x, z, y) => list.push({ id, name, x, z, y: y !== undefined ? y : heightAt(x, z) + 30 });
  add('base', 'Стартовий майданчик', LM.base.x, LM.base.z);
  for (const l of L) add(l.id, l.name, l.x, l.z, l.y - 22);
  add('vA', LM.villageA.name, LM.villageA.x, LM.villageA.z);
  add('vB', LM.villageB.name, LM.villageB.x, LM.villageB.z);
  add('vC', LM.villageC.name, LM.villageC.x, LM.villageC.z);
  add('industry', LM.industry.name, LM.industry.x, LM.industry.z);
  add('airfield', LM.airfield.name, LM.airfield.x, LM.airfield.z);
  add('lake', LM.lake.name, LM.lake.x, LM.lake.z, 20);
  add('river', 'Річка Дніпрова', riverCx(0), 0, 25);
  // гірський пік — шукаємо найвищу точку
  let bx = LM.mountain.x, bz = LM.mountain.z, bh = -1;
  for (let a = 0; a < 6.283; a += 0.5) for (let r = 0; r < 600; r += 60) { const x = LM.mountain.x + Math.cos(a) * r, z = LM.mountain.z + Math.sin(a) * r, h = heightAt(x, z); if (h > bh) { bh = h; bx = x; bz = z; } }
  add('peak', 'Гірський пік', bx, bz, bh + 25);
  add('forest', 'Північні ліси', -400, -1500);
  add('steppe', 'Степ', 1500, 1400, heightAt(1500, 1400) + 30);
  // унікальні за id
  const seen = new Set();
  return list.filter((p) => !seen.has(p.id) && seen.add(p.id));
}

export class FreeMode extends BaseMode {
  constructor(g, opts = {}) {
    super(g, opts);
    this.id = opts.shared ? 'sandbox' : 'free';
    this.name = opts.shared ? 'Multiplayer Sandbox' : 'Вільний політ';
    this.found = new Set();
  }
  start() {
    const g = this.g;
    this.pois = buildPOIs(g);
    try { const raw = JSON.parse(localStorage.getItem('udw_found') || '[]'); raw.forEach((id) => this.found.add(id)); } catch (e) { /* ignore */ }
    g.hud.banner(this.name, this.opts.shared ? 'Досліджуйте світ разом. F — маяк-мітка для всіх' : 'Вільне дослідження карти. Відкривайте локації!', 3500);
    this._refresh();
  }
  _refresh() {
    const g = this.g;
    const rows = [{ k: 'Відкрито', v: `${this.found.size}/${this.pois.length}` }];
    if (this.opts.shared) rows.push({ k: 'Гравців', v: String(1 + g.remote.list().length) });
    g.hud.setObjective(this.name.toUpperCase(), rows, null);
  }
  update(dt) {
    const g = this.g, p = g.flight.pos;
    this.time += dt;
    for (const poi of this.pois) {
      if (this.found.has(poi.id)) continue;
      if (Math.hypot(poi.x - p.x, poi.z - p.z) < 150 && Math.abs(poi.y - p.y) < 220) {
        this.found.add(poi.id);
        try { localStorage.setItem('udw_found', JSON.stringify([...this.found])); } catch (e) { /* ignore */ }
        g.audio.checkpoint();
        g.toast('Відкрито: ' + poi.name, 'ok');
        this._refresh();
      }
    }
    this._t = (this._t || 0) + dt;
    if (this._t > 1) { this._t = 0; this._refresh(); }
  }
  onPulse() {
    const g = this.g;
    if (this.opts.shared) {
      const pos = g.flight.pos;
      const gp = V(pos.x, Math.max(heightAt(pos.x, pos.z), 0) + 1, pos.z);
      g.fx.beam(gp, TEAMS[g.localTeam].hex, 30);
      g.net.sendEvent('beam', { x: pos.x, y: gp.y, z: pos.z, team: g.localTeam });
    }
    g.fx.pulse(g.flight.pos, TEAMS[g.localTeam].hex, null);
    return true;
  }
  onEvent(ev) {
    if (ev.k === 'beam') this.g.fx.beam(V(ev.x, ev.y, ev.z), (TEAMS[ev.team] || TEAMS[0]).hex, 30);
  }
  markers() {
    return this.pois.filter((p) => !this.found.has(p.id)).map((p) => ({ x: p.x, z: p.z, color: '#8b949e', label: '?', r: 3 }))
      .concat(this.pois.filter((p) => this.found.has(p.id)).map((p) => ({ x: p.x, z: p.z, color: '#58a6ff', label: '', r: 2 })));
  }
}

// ═══════════ Drone Racing ═══════════
function buildCourse() {
  const b1 = BRIDGES[0], b2 = BRIDGES[1];
  // [x, z, висота над землею/водою (agl), абсолютний y — необов'язково]
  const pts = [
    [160, 50, 10], [330, -90, 20], [480, -260, 28], [b1.x, b1.z, 0, BRIDGE_LEVEL + 9], [-40, -520, 24], [-250, -380, 34],
    [-330, -160, 48], [-210, 60, 26], [-60, 260, 20], [200, 360, 24], [b2.x, b2.z, 0, BRIDGE_LEVEL + 9], [700, 560, 28], [640, 300, 38], [420, 170, 20],
  ];
  const gates = pts.map((p) => ({ x: p[0], z: p[1], y: p[3] !== undefined ? p[3] : Math.max(heightAt(p[0], p[1]), 0) + p[2] }));
  const n = gates.length;
  gates.forEach((gt, i) => {
    const nx = gates[(i + 1) % n], pv = gates[(i + n - 1) % n];
    let tx = nx.x - pv.x, tz = nx.z - pv.z; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    gt.n = V(tx, 0, tz);
    if (gt.y < Math.max(heightAt(gt.x, gt.z), 0) + 9) gt.y = Math.max(heightAt(gt.x, gt.z), 0) + 9;
  });
  return gates;
}

export class RaceMode extends BaseMode {
  constructor(g, opts = {}) {
    super(g, opts);
    this.id = 'race'; this.name = 'Drone Racing';
    this.laps = opts.laps || 2;
    this.state = 'idle';   // idle | countdown | running | finished
    this.gates = buildCourse();
    this.prog = new Map(); // id → {lap,gate,finish}
    this.results = [];
    this.lap = 0; this.next = 0; this.prevS = 0;
    this.raceTime = 0; this.lapStart = 0; this.bestLap = Infinity; this.lapTimes = [];
    this.cd = 0; this.cdShown = 4;
    this.finishedAt = null;
  }
  start() {
    const g = this.g;
    this.rings = new RingSet(g.scene);
    this.gates.forEach((gt, i) => this.rings.add(V(gt.x, gt.y, gt.z), gt.n, 11.5, String(i + 1)));
    this.resetLocal();
    try { this.best = +localStorage.getItem('udw_race_best') || 0; } catch (e) { this.best = 0; }
    if (!g.online) { g.hud.banner('DRONE RACING', `${this.laps} кола · ${this.gates.length} воріт`, 2500); setTimeout(() => this.beginCountdown(true), 2800); this.state = 'idle'; }
    else g.hud.banner('DRONE RACING', g.net.isHost ? 'Хост: натисніть «Старт» щоб розпочати' : 'Очікуємо старт від хоста', 3500);
    this._refresh();
  }
  resetLocal() {
    this.lap = 0; this.next = 0; this.raceTime = 0; this.lapStart = 0; this.lapTimes = []; this.bestLap = Infinity; this.prevS = null;
    this.prog.clear(); this.results = []; this.finishedAt = null; this.hasFinished = false;
    this.updateRingStates();
  }
  updateRingStates() {
    const n = this.gates.length;
    this.rings.rings.forEach((r, i) => {
      if (this.state === 'idle' || this.hasFinished) { this.rings.setState(r, i === 0 ? 'next' : 'later'); return; }
      const idx = (i - this.next + n) % n;
      this.rings.setState(r, idx === 0 ? 'next' : idx === 1 ? 'after' : (this.lap === 0 && i < this.next) ? 'done' : 'later');
    });
  }
  actions() {
    const g = this.g;
    if (g.online && !g.net.isHost) return [];
    return [{ id: 'start', label: this.state === 'running' || this.state === 'countdown' ? 'Перезапустити перегони' : 'Старт перегонів', fn: () => this.hostStart() }];
  }
  hostStart() {
    const g = this.g;
    if (g.online && !g.net.isHost) return;
    if (g.online) g.net.sendEvent('race', { cmd: 'start', laps: this.laps });
    this.laps = this.laps || 2;
    this.beginCountdown(true);
  }
  setLaps(n) { this.laps = clamp(n | 0, 1, 6); this._refresh(); }
  gridSlot() {
    const g = this.g;
    const ids = g.online ? [...g.net.players.keys()].sort() : [g.localId];
    const i = Math.max(0, ids.indexOf(g.localId));
    const gt = this.gates[0], d = gt.n;
    const row = Math.floor(i / 2), side = i % 2 ? 1 : -1;
    const back = 16 + row * 9;
    const x = gt.x - d.x * back + (-d.z) * side * 7, z = gt.z - d.z * back + d.x * side * 7;
    return { x, z, yaw: Math.atan2(d.x, d.z) };
  }
  beginCountdown() {
    const g = this.g;
    this.resetLocal();
    this.state = 'countdown';
    const s = this.gridSlot();
    g.respawnAt(s.x, Math.max(heightAt(s.x, s.z), 0) + 0.4, s.z, s.yaw);
    g.inputLocked = true;
    this.cd = 4.0; this.cdShown = 4;
    g.hud.hideResults();
    this.updateRingStates();
  }
  go() {
    const g = this.g;
    this.state = 'running'; g.inputLocked = false;
    this.raceTime = 0; this.lapStart = 0;
    g.hud.banner('СТАРТ!', '', 900);
    g.audio.countdown(true);
    this.updateRingStates();
  }
  onEvent(ev) {
    const g = this.g;
    if (ev.k === 'race') {
      if (ev.cmd === 'start') { this.laps = ev.laps || this.laps; this.beginCountdown(); }
    } else if (ev.k === 'rprog') {
      this.prog.set(ev.f, { lap: ev.lap, gate: ev.gate, finish: this.prog.get(ev.f) ? this.prog.get(ev.f).finish : null });
    } else if (ev.k === 'rfinish') {
      const pl = g.net.players.get(ev.f);
      this.results.push({ id: ev.f, name: pl ? pl.name : ev.name || '—', time: ev.time, best: ev.best });
      const pr = this.prog.get(ev.f) || {}; pr.finish = ev.time; this.prog.set(ev.f, pr);
      if (this.finishedAt === null) this.finishedAt = performance.now();
      g.toast(`${pl ? pl.name : 'Гравець'} фінішував: ${fmtTime(ev.time)}`, 'info');
      this.checkEnd();
    }
  }
  playerCount() { return this.g.online ? this.g.net.players.size : 1; }
  checkEnd(force) {
    if (this.endShown) return;
    if (force || this.results.length >= this.playerCount()) { this.showResults(); }
  }
  showResults() {
    const g = this.g;
    this.endShown = true;
    this.results.sort((a, b) => a.time - b.time);
    const rows = this.results.map((r, i) => ({ cells: [String(i + 1), r.name, fmtTime(r.time), r.best ? fmtTime(r.best) : '—'], hl: r.id === g.localId }));
    g.hud.showResults('РЕЗУЛЬТАТИ ПЕРЕГОНІВ', ['#', 'Пілот', 'Час', 'Найкраще коло'], rows, this.actions().map((a) => ({ label: a.label.includes('Перезап') ? 'Ще раз' : a.label, fn: a.fn })));
    g.audio.win();
  }
  position() {
    const g = this.g, n = this.gates.length;
    const me = this.lap * n + this.next;
    let pos = 1, total = 1;
    const myNext = this.gates[this.next], mine = Math.hypot(myNext.x - g.flight.pos.x, myNext.z - g.flight.pos.z);
    for (const r of g.remote.list()) {
      total++;
      const pr = this.prog.get(r.id);
      if (!pr) continue;
      if (pr.finish) { pos++; continue; }
      const score = pr.lap * n + (pr.gate % n);
      const nxt = this.gates[(pr.gate) % n];
      const dr = Math.hypot(nxt.x - r.pos.x, nxt.z - r.pos.z);
      if (score > me || (score === me && dr < mine)) pos++;
    }
    return { pos, total };
  }
  _refresh() {
    const g = this.g, n = this.gates.length;
    const rows = [];
    if (this.state === 'running' || this.state === 'finished') {
      rows.push({ k: 'Коло', v: `${Math.min(this.lap + 1, this.laps)}/${this.laps}` });
      rows.push({ k: 'Ворота', v: `${this.next + 1}/${n}` });
      rows.push({ k: 'Час', v: fmtTime(this.raceTime) });
      if (this.bestLap < Infinity) rows.push({ k: 'Найкраще коло', v: fmtTime(this.bestLap) });
      const p = this.position(); if (p.total > 1) rows.push({ k: 'Позиція', v: `${p.pos}/${p.total}` });
    } else {
      rows.push({ k: 'Кола', v: String(this.laps) }); rows.push({ k: 'Ворота', v: String(n) });
      if (this.best) rows.push({ k: 'Рекорд', v: fmtTime(this.best) });
      rows.push({ k: 'Стан', v: this.state === 'countdown' ? 'Старт…' : 'Очікування' });
    }
    g.hud.setObjective('DRONE RACING', rows, this.actions());
  }
  update(dt) {
    const g = this.g;
    this.time += dt;
    this.rings.update(dt);
    if (this.state === 'countdown') {
      this.cd -= dt;
      const sh = Math.ceil(this.cd);
      if (sh !== this.cdShown && sh >= 1 && sh <= 3) { this.cdShown = sh; g.hud.banner(String(sh), '', 800); g.audio.countdown(false); }
      if (this.cd <= 0) this.go();
    } else if (this.state === 'running') {
      this.raceTime += dt;
      const gt = this.gates[this.next], p = g.flight.pos;
      const dx = p.x - gt.x, dy = p.y - gt.y, dz = p.z - gt.z;
      const s = dx * gt.n.x + dz * gt.n.z;
      const lat = Math.hypot(dx - gt.n.x * s, dy, dz - gt.n.z * s);
      if (this.prevS !== null && this.prevS !== undefined && Math.sign(this.prevS) !== Math.sign(s) && lat < 12.5 && Math.abs(s) < 40 && g.flight.alive) this.passGate();
      else if (Math.abs(s) < 3 && lat < 11 && g.flight.alive) this.passGate();
      this.prevS = s;
      if (this.finishedAt !== null && !this.endShown && performance.now() - this.finishedAt > 45000) this.checkEnd(true);
    }
    this._t = (this._t || 0) + dt;
    if (this._t > 0.2) { this._t = 0; this._refresh(); }
  }
  passGate() {
    const g = this.g, n = this.gates.length;
    g.audio.checkpoint();
    this.next++; this.prevS = null;
    if (this.next >= n) {
      this.next = 0; this.lap++;
      const lt = this.raceTime - this.lapStart; this.lapStart = this.raceTime; this.lapTimes.push(lt);
      this.bestLap = Math.min(this.bestLap, lt);
      if (this.lap >= this.laps) { this.finish(); return; }
      g.audio.lap(); g.toast(`Коло ${this.lap}: ${fmtTime(lt)}`, 'ok');
    }
    this.lastGate = { next: this.next, lap: this.lap };
    g.net.sendEvent('rprog', { lap: this.lap, gate: this.next });
    this.prog.set(g.localId, { lap: this.lap, gate: this.next });
    this.updateRingStates();
  }
  finish() {
    const g = this.g;
    this.state = 'running'; this.hasFinished = true;
    const total = this.raceTime;
    this.results.push({ id: g.localId, name: g.settings.name || 'Ви', time: total, best: this.bestLap });
    this.prog.set(g.localId, { lap: this.laps, gate: 0, finish: total });
    g.net.sendEvent('rfinish', { time: total, best: this.bestLap, name: g.settings.name });
    if (!this.best || total < this.best) { this.best = total; try { localStorage.setItem('udw_race_best', String(total)); } catch (e) { /* ignore */ } g.toast('Новий рекорд траси!', 'ok'); }
    if (this.finishedAt === null) this.finishedAt = performance.now();
    g.hud.banner('ФІНІШ!', fmtTime(total), 2500);
    this.updateRingStates();
    this.checkEnd();
  }
  respawnPoint() {
    const g = this.g;
    if (this.state === 'running' && !this.hasFinished) {
      const n = this.gates.length, prev = this.gates[(this.next + n - 1) % n], nx = this.gates[this.next];
      return { x: prev.x - prev.n.x * 6, y: Math.max(prev.y, Math.max(heightAt(prev.x, prev.z), 0) + 6), z: prev.z - prev.n.z * 6, yaw: Math.atan2(nx.x - prev.x, nx.z - prev.z), keepAlt: true };
    }
    return g.spawnPoint();
  }
  waypoints() {
    if (this.hasFinished) return [];
    const gt = this.gates[this.next]; if (!gt) return [];
    const n2 = this.gates[(this.next + 1) % this.gates.length];
    return [{ pos: V(gt.x, gt.y, gt.z), label: `Ворота ${this.next + 1}`, color: '#ffd500' }, { pos: V(n2.x, n2.y, n2.z), label: '', color: '#58a6ff', small: true }];
  }
  markers() {
    return this.gates.map((gt, i) => ({ x: gt.x, z: gt.z, color: i === this.next ? '#ffd500' : '#58a6ff', label: i === this.next ? String(i + 1) : '', r: i === this.next ? 4 : 2.2 }));
  }
  end() { this.rings.dispose(); this.g.inputLocked = false; this.g.hud.hideResults(); }
}

// ═══════════ Team Battle ═══════════
export class TeamMode extends BaseMode {
  constructor(g, opts = {}) {
    super(g, opts);
    this.id = 'team'; this.name = 'Team Battle';
    this.state = 'idle';       // idle | running | over
    this.limit = 240; this.duration = 360;
    this.timeLeft = this.duration;
    this.scores = [0, 0];
    this.personal = new Map();
    this.bots = [];
    this.pulseCd = 0;
    this.sendT = 0;
    const S = [
      { x: 350, z: -110, name: 'A' }, { x: 140, z: -330, name: 'B' }, { x: 520, z: 330, name: 'C' },
    ];
    this.zones = S.map((s) => ({ x: s.x, z: s.z, name: s.name, r: 75, c: 0, owner: -1, y: Math.max(heightAt(s.x, s.z), 0) }));
  }
  start() {
    const g = this.g;
    this.group = new THREE.Group(); g.scene.add(this.group);
    this.zoneMeshes = this.zones.map((z) => this._zoneMesh(z));
    if (!g.online) {
      this.bots = makeBots(g, 3);
      this.bots.forEach((b) => this.personal.set(b.id, 0));
      g.hud.banner('TEAM BATTLE', 'Захоплюйте зони. F — імпульс: тимчасово виводить ворога з ладу', 3500);
      setTimeout(() => { if (this.state === 'idle') this.begin(); }, 3800);
    } else g.hud.banner('TEAM BATTLE', g.net.isHost ? 'Хост: натисніть «Старт» щоб розпочати матч' : 'Очікуємо старт від хоста', 3500);
    this._refresh();
  }
  _zoneMesh(z) {
    const h = 170;
    const geo = new THREE.CylinderGeometry(z.r, z.r, h, 40, 1, true).translate(0, h / 2, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false, fog: true });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(z.x, z.y, z.z);
    const ringGeo = new THREE.TorusGeometry(z.r, 0.8, 6, 64).rotateX(Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, fog: true }));
    ring.position.y = 1.0; m.add(ring);
    const ring2 = new THREE.Mesh(ringGeo, ring.material); ring2.position.y = h; m.add(ring2);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: makeLabelTexture('ЗОНА ' + z.name, '#ffffff'), transparent: true, depthTest: false, fog: false }));
    sp.scale.set(60, 15, 1); sp.position.y = h + 20; sp.renderOrder = 15; m.add(sp);
    this.group.add(m);
    return { m, mat, ring, ring2, sp };
  }
  actions() {
    const g = this.g;
    if (g.online && !g.net.isHost) return [];
    return [{ id: 'start', label: this.state === 'running' ? 'Перезапустити матч' : 'Старт матчу', fn: () => this.hostStart() }];
  }
  hostStart() {
    const g = this.g;
    if (g.online && !g.net.isHost) return;
    if (g.online) g.net.sendEvent('match', { cmd: 'start' });
    this.begin();
  }
  begin() {
    const g = this.g;
    this.state = 'running'; this.timeLeft = this.duration; this.scores = [0, 0];
    this.zones.forEach((z) => { z.c = 0; z.owner = -1; });
    this.personal.clear();
    this.bots.forEach((b) => { this.personal.set(b.id, 0); b.score = 0; b.spawn(); });
    g.hud.hideResults();
    const sp = g.spawnPoint(); g.respawnAt(sp.x, sp.y, sp.z, sp.yaw);
    g.hud.banner('МАТЧ РОЗПОЧАТО', `Ви в команді «${TEAMS[g.localTeam].name}»`, 2500); g.audio.countdown(true);
  }
  addScore(id, n) { this.personal.set(id, (this.personal.get(id) || 0) + n); }
  // Імпульс локального гравця
  onPulse() {
    const g = this.g;
    if (this.pulseCd > 0) return false;
    this.pulseCd = g.flight.def.pulseCd;
    const f = g.flight;
    const fx = Math.sin(f.yaw) * Math.cos(f.pitch * 0), fz = Math.cos(f.yaw);
    // напрямок імпульсу — куди дивиться камера (FPV) або курс
    const dir = g.rig.mode === 'fpv' ? new THREE.Vector3(0, 0, -1).applyQuaternion(g.camera.quaternion) : V(fx, 0, fz);
    g.fx.pulse(f.pos, TEAMS[g.localTeam].hex, dir);
    g.net.sendEvent('pulse', { x: f.pos.x, y: f.pos.y, z: f.pos.z, dx: dir.x, dy: dir.y, dz: dir.z, team: g.localTeam });
    // кандидати
    const cand = [];
    for (const r of g.remote.list()) if (r.alive && r.team !== g.localTeam) cand.push({ id: r.id, pos: r.pos, name: r.name, kind: 'remote' });
    for (const b of this.bots) if (b.flight.alive && b.team !== g.localTeam) cand.push({ id: b.id, pos: b.flight.pos, name: b.name, kind: 'bot', bot: b });
    let best = null, bd = 1e9;
    for (const c of cand) {
      const to = V(c.pos.x - f.pos.x, c.pos.y - f.pos.y, c.pos.z - f.pos.z); const d = to.length();
      if (d > 85 || d < 0.5) continue;
      const ang = Math.acos(clamp(to.normalize().dot(dir.clone().normalize()), -1, 1));
      if (ang < 38 * DEG && d < bd) { bd = d; best = c; }
    }
    if (best) {
      g.audio.tagHit(); this.addScore(g.localId, 10); g.toast(`Влучання: ${best.name}  +10`, 'ok');
      if (best.kind === 'bot') best.bot.stun(2.4);
      else g.net.sendEvent('tag', { name: g.settings.name }, best.id);
      if (g.net.isHost && best.kind === 'remote') { /* очки уже враховано локально */ }
    }
    return true;
  }
  onBotPulse(bot) {
    const g = this.g;
    g.fx.pulse(bot.flight.pos, TEAMS[bot.team].hex, V(Math.sin(bot.flight.yaw), 0, Math.cos(bot.flight.yaw)));
    this.addScore(bot.id, 10);
    g.stunPlayer(2.4, bot.name);
  }
  onEvent(ev) {
    const g = this.g;
    switch (ev.k) {
      case 'match': if (ev.cmd === 'start') this.begin(); break;
      case 'tag': g.stunPlayer(2.4, ev.name || 'Супротивник'); break;
      case 'pulse': {
        const p = V(ev.x, ev.y, ev.z); g.fx.pulse(p, (TEAMS[ev.team] || TEAMS[0]).hex, V(ev.dx, ev.dy, ev.dz)); break;
      }
      case 'zones': this._applyZones(ev); break;
      case 'over': this._over(ev); break;
      default:
    }
  }
  onEvSpy(ev) {
    // Хост бачить усі цілеспрямовані події: нараховує очки за влучання
    if (ev.k === 'tag' && this.g.net.isHost) this.addScore(ev.f, 10);
  }
  _applyZones(ev) {
    if (this.g.net.isHost) return;
    this.state = ev.st;
    ev.c.forEach((c, i) => { this.zones[i].c = c; this.zones[i].owner = ev.o[i]; });
    this.scores = ev.s; this.timeLeft = ev.t;
    for (const id in ev.ps) this.personal.set(id, ev.ps[id]);
  }
  _over(ev) {
    const g = this.g;
    this.state = 'over'; this.scores = ev.s;
    for (const id in ev.ps) this.personal.set(id, ev.ps[id]);
    this.showResults(ev.w);
  }
  showResults(win) {
    const g = this.g;
    const rows = [];
    const all = [];
    const mine = g.net.players.get(g.localId);
    all.push({ id: g.localId, name: g.settings.name || 'Ви', team: g.localTeam });
    for (const r of g.remote.list()) all.push({ id: r.id, name: r.name, team: r.team });
    for (const b of this.bots) all.push({ id: b.id, name: b.name + ' (бот)', team: b.team });
    all.sort((a, b) => (this.personal.get(b.id) || 0) - (this.personal.get(a.id) || 0));
    for (const a of all) rows.push({ cells: [a.name, TEAMS[a.team].name, String(this.personal.get(a.id) || 0)], hl: a.id === g.localId });
    void mine;
    const title = win === -1 ? 'НІЧИЯ' : (win === g.localTeam ? 'ПЕРЕМОГА!' : 'ПОРАЗКА');
    g.hud.showResults(`${title}  ${this.scores[0]} : ${this.scores[1]}`, ['Пілот', 'Команда', 'Очки'], rows, this.actions().map((a) => ({ label: 'Реванш', fn: a.fn })));
    if (win === g.localTeam) g.audio.win(); else g.audio.error();
  }
  count() {
    const g = this.g;
    const n = this.zones.map(() => [0, 0]);
    const consider = (x, y, z, team, ok) => {
      if (!ok) return;
      this.zones.forEach((zn, i) => {
        if (Math.hypot(x - zn.x, z - zn.z) < zn.r && y > zn.y - 5 && y < zn.y + 175) n[i][team]++;
      });
    };
    consider(g.flight.pos.x, g.flight.pos.y, g.flight.pos.z, g.localTeam, g.flight.alive && g.flight.stun <= 0);
    for (const r of g.remote.list()) consider(r.pos.x, r.pos.y, r.pos.z, r.team, r.alive && !r.stunned);
    for (const b of this.bots) consider(b.flight.pos.x, b.flight.pos.y, b.flight.pos.z, b.team, b.flight.alive && b.flight.stun <= 0);
    return n;
  }
  update(dt) {
    const g = this.g;
    this.time += dt;
    if (this.pulseCd > 0) this.pulseCd -= dt;
    const env = g.env;
    for (const b of this.bots) b.update(dt, env), b.rp.update(dt, g.camera.position, g.sky.night);
    const isAuth = !g.online || g.net.isHost;
    if (this.state === 'running' && isAuth) {
      this.timeLeft -= dt;
      const cnt = this.count();
      this.zones.forEach((z, i) => {
        const diff = cnt[i][0] - cnt[i][1];
        if (diff !== 0) {
          const prevOwner = z.owner;
          z.c = clamp(z.c + Math.sign(diff) * (8 + Math.min(Math.abs(diff), 3) * 5) * dt, -100, 100);
          if (z.c >= 100 && z.owner !== 0) { z.owner = 0; this._captured(z, 0); }
          else if (z.c <= -100 && z.owner !== 1) { z.owner = 1; this._captured(z, 1); }
          void prevOwner;
        } else if (Math.abs(z.c) < 100 && z.owner === -1) z.c -= Math.sign(z.c) * Math.min(Math.abs(z.c), 3 * dt);
        if (z.owner === 0 && z.c < 100 && cnt[i][1] > 0 && z.c < 0) z.owner = -1;
        if (z.owner === 1 && z.c > -100 && cnt[i][0] > 0 && z.c > 0) z.owner = -1;
        if (z.owner >= 0) this.scores[z.owner] += dt;
      });
      // особисті очки за присутність у зоні
      this._pt = (this._pt || 0) + dt;
      if (this._pt >= 1) {
        this._pt = 0;
        const add = (id, team, x, y, z) => this.zones.forEach((zn) => { if (Math.hypot(x - zn.x, z - zn.z) < zn.r && y < zn.y + 175 && zn.owner !== team) this.addScore(id, 1); });
        if (g.flight.alive) add(g.localId, g.localTeam, g.flight.pos.x, g.flight.pos.y, g.flight.pos.z);
        for (const r of g.remote.list()) if (r.alive) add(r.id, r.team, r.pos.x, r.pos.y, r.pos.z);
        for (const b of this.bots) if (b.flight.alive) add(b.id, b.team, b.flight.pos.x, b.flight.pos.y, b.flight.pos.z);
      }
      const end = this.scores[0] >= this.limit || this.scores[1] >= this.limit || this.timeLeft <= 0;
      if (end) {
        this.state = 'over';
        const win = Math.abs(this.scores[0] - this.scores[1]) < 1 ? -1 : (this.scores[0] > this.scores[1] ? 0 : 1);
        const ps = {}; this.personal.forEach((v, k) => { ps[k] = v; });
        g.net.sendEvent('over', { s: this.scores.map((v) => Math.round(v)), w: win, ps });
        this._over({ s: this.scores.map((v) => Math.round(v)), w: win, ps });
      }
      this.sendT -= dt;
      if (this.sendT <= 0 && g.online) {
        this.sendT = 0.25;
        const ps = {}; this.personal.forEach((v, k) => { ps[k] = v; });
        g.net.sendEvent('zones', { st: this.state, c: this.zones.map((z) => Math.round(z.c)), o: this.zones.map((z) => z.owner), s: this.scores.map((v) => Math.round(v)), t: Math.round(this.timeLeft), ps });
      }
    }
    // візуал зон
    this.zoneMeshes.forEach((zm, i) => {
      const z = this.zones[i];
      const col = z.owner >= 0 ? TEAMS[z.owner].hex : (Math.abs(z.c) > 5 ? TEAMS[z.c > 0 ? 0 : 1].hex : 0xcfd8e3);
      zm.mat.color.setHex(col); zm.ring.material.color.setHex(col);
      zm.mat.opacity = 0.07 + Math.abs(z.c) / 100 * 0.08 + 0.02 * Math.sin(this.time * 2 + i);
    });
    this._rt = (this._rt || 0) + dt;
    if (this._rt > 0.25) { this._rt = 0; this._refresh(); }
  }
  _captured(z, team) {
    const g = this.g;
    g.hud.toast(`Зону ${z.name} захопила команда «${TEAMS[team].name}»`, team === g.localTeam ? 'ok' : 'warn');
    if (team === g.localTeam) g.audio.zoneCapture(); else g.audio.error();
  }
  _refresh() {
    const g = this.g;
    const rows = [];
    const m = Math.floor(Math.max(0, this.timeLeft) / 60), s = Math.floor(Math.max(0, this.timeLeft) % 60);
    rows.push({ k: 'Рахунок', v: `${Math.round(this.scores[0])} : ${Math.round(this.scores[1])}  (до ${this.limit})`, html: `<span style="color:${TEAMS[0].color}">${Math.round(this.scores[0])}</span> : <span style="color:${TEAMS[1].color}">${Math.round(this.scores[1])}</span> <small>/ ${this.limit}</small>` });
    rows.push({ k: 'Час', v: this.state === 'idle' ? 'очікування' : `${m}:${String(s).padStart(2, '0')}` });
    rows.push({ k: 'Ваша команда', v: TEAMS[g.localTeam].name, html: `<span style="color:${TEAMS[g.localTeam].color}">${TEAMS[g.localTeam].name}</span>` });
    rows.push({ k: 'Ваші очки', v: String(this.personal.get(g.localId) || 0) });
    rows.push({ k: 'Зони', v: this.zones.map((z) => z.name + ':' + (z.owner >= 0 ? (z.owner === g.localTeam ? '✔' : '✖') : Math.round(Math.abs(z.c)) + '%')).join('  ') });
    if (g.flight.stun > 0) rows.push({ k: 'Стан', v: 'ОГЛУШЕНО', html: '<span style="color:#f85149">ОГЛУШЕНО</span>' });
    g.hud.setObjective('TEAM BATTLE', rows, this.actions());
  }
  respawnPoint() { return this.g.spawnPoint(); }
  waypoints() {
    return this.zones.map((z) => ({ pos: V(z.x, z.y + 70, z.z), label: 'Зона ' + z.name, color: z.owner >= 0 ? TEAMS[z.owner].color : '#cfd8e3', zone: true }));
  }
  markers() {
    const g = this.g;
    const out = this.zones.map((z) => ({ x: z.x, z: z.z, color: z.owner >= 0 ? TEAMS[z.owner].color : '#cfd8e3', label: z.name, r: 9, ring: true }));
    for (const b of this.bots) if (b.flight.alive) out.push({ x: b.flight.pos.x, z: b.flight.pos.z, color: TEAMS[b.team].color, label: '', r: 2.5 });
    void g;
    return out;
  }
  end() {
    for (const b of this.bots) b.dispose();
    this.bots = [];
    this.g.scene.remove(this.group);
    this.zoneMeshes.forEach((zm) => { zm.mat.dispose(); zm.m.geometry.dispose(); });
    this.g.hud.hideResults();
  }
}

// ═══════════ Training ═══════════
export class TrainingMode extends BaseMode {
  constructor(g, opts = {}) {
    super(g, opts);
    this.id = 'training'; this.name = 'Training';
    this.step = 0; this.hold = 0; this.done = false; this.flags = {};
  }
  start() {
    const g = this.g;
    this.rings = new RingSet(g.scene);
    const b = LM.base;
    const y0 = Math.max(heightAt(b.x, b.z), 0);
    const ring = (x, z, agl, nx, nz, r = 9) => this.rings.add(V(x, y0 + agl, z), V(nx, 0, nz), r);
    // кільця прямо перед стартовою площадкою
    this.fwd = [ring(b.x, b.z + 55, 14, 0, 1)];
    this.slalom = [ring(b.x + 25, b.z + 110, 18, 0.2, 1), ring(b.x - 20, b.z + 165, 24, -0.2, 1), ring(b.x + 15, b.z + 225, 30, 0.1, 1)];
    this.rings.rings.forEach((r) => this.rings.setState(r, 'hidden'));
    this.padR = 14;
    this.steps = [
      { t: 'Зліт', d: 'Піднімайтесь на 15 м (Пробіл / ▲)', ok: () => g.flight.agl > 15, hold: 0.6 },
      { t: 'Зависання', d: 'Відпустіть керування і втримуйте висоту 3 секунди', ok: () => g.flight.agl > 8 && g.flight.hspeed < 1.2 && Math.abs(g.flight.vspeed) < 1.2, hold: 3 },
      { t: 'Політ вперед', d: 'Пролетіть крізь жовте кільце попереду (W / лівий джойстик)', ring: this.fwd, ok: () => this.ringsPassed(this.fwd) },
      { t: 'Повороти', d: 'Пройдіть слалом: Q/E або миша — курс, A/D — крен убік', ring: this.slalom, ok: () => this.ringsPassed(this.slalom, true) },
      { t: 'Висота', d: 'Підніміться вище 60 м над землею', ok: () => g.flight.agl > 60, hold: 0.5 },
      { t: 'Камера', d: 'Змініть режим камери (C або кнопка 🎥) двічі', ok: () => this.flags.cam >= 2 },
      { t: 'Прискорення', d: 'Утримуйте Shift (⚡) і розженіться понад 70% макс. швидкості', ok: () => g.flight.input.boost && g.flight.hspeed > g.flight.def.vmax * 0.7, hold: 0.4 },
      { t: 'Режим польоту', d: 'Перемкніть режим польоту (T) — Angle/Acro — і поверніть назад', ok: () => this.flags.modeSwitch >= 2 },
      { t: 'Посадка', d: 'Плавно приземліться на синю площадку під вами (S/▼ — зниження)', pad: true, ok: () => g.flight.landed && g.flight.hspeed < 1.5 && Math.hypot(g.flight.pos.x - LM.base.x, g.flight.pos.z - LM.base.z) < this.padR, hold: 1.2 },
    ];
    this.flags = { cam: 0, modeSwitch: 0 };
    g.hud.banner('НАВЧАННЯ', 'Виконуйте завдання по черзі', 2500);
    this.enter(0);
  }
  ringsPassed(list) {
    const g = this.g, p = g.flight.pos;
    for (const r of list) {
      if (r.passed) continue;
      const dx = p.x - r.pos.x, dy = p.y - r.pos.y, dz = p.z - r.pos.z;
      const s = dx * r.normal.x + dz * r.normal.z;
      const lat = Math.hypot(dx - r.normal.x * s, dy, dz - r.normal.z * s);
      if (lat < r.radius * 1.15 && Math.abs(s) < 4) { r.passed = true; this.rings.setState(r, 'done'); g.audio.checkpoint(); const nx = list[list.indexOf(r) + 1]; if (nx) this.rings.setState(nx, 'next'); }
      break;
    }
    return list.every((r) => r.passed);
  }
  enter(i) {
    const g = this.g;
    this.step = i; this.hold = 0;
    this.rings.rings.forEach((r) => this.rings.setState(r, 'hidden'));
    const st = this.steps[i];
    if (!st) { this.finish(); return; }
    if (st.ring) { st.ring.forEach((r) => { r.passed = false; this.rings.setState(r, 'later'); }); this.rings.setState(st.ring[0], 'next'); }
    this._refresh();
    g.hud.toast(`Завдання ${i + 1}/${this.steps.length}: ${st.t}`, 'info');
  }
  finish() {
    const g = this.g;
    this.done = true;
    g.settings.tutorialDone = true; g.saveSettings();
    g.hud.setObjective('НАВЧАННЯ ЗАВЕРШЕНО', [{ k: 'Результат', v: 'Усі завдання виконано' }], [{ id: 'free', label: 'До вільного польоту', fn: () => g.startMode('free') }, { id: 'again', label: 'Пройти ще раз', fn: () => g.startMode('training') }]);
    g.hud.banner('НАВЧАННЯ ЗАВЕРШЕНО', 'Ви готові до польотів!', 3500);
    g.audio.win();
  }
  _refresh() {
    const g = this.g;
    if (this.done) return;
    const st = this.steps[this.step];
    const rows = [{ k: `Завдання ${this.step + 1}/${this.steps.length}`, v: st.t }, { k: '', v: st.d, wide: true }];
    g.hud.setObjective('НАВЧАННЯ', rows, [{ id: 'skip', label: 'Пропустити крок', fn: () => this.enter(this.step + 1) }]);
  }
  onCameraChange() { this.flags.cam++; }
  onFlightModeChange() { this.flags.modeSwitch++; }
  update(dt) {
    const g = this.g;
    this.rings.update(dt);
    if (this.done) return;
    const st = this.steps[this.step];
    if (st.pad) { this.padPulse = true; }
    if (st.ok()) {
      this.hold += dt;
      if (this.hold >= (st.hold || 0)) { g.audio.confirm(); g.toast('✔ ' + st.t, 'ok'); this.enter(this.step + 1); }
    } else if (!st.ring) this.hold = Math.max(0, this.hold - dt);
    this._t = (this._t || 0) + dt;
    if (this._t > 0.5 && !this.done) { this._t = 0; this._refresh(); }
  }
  respawnPoint() { return this.g.spawnPoint(); }
  waypoints() {
    const st = this.steps && this.steps[this.step];
    if (!st || this.done) return [];
    if (st.ring) { const r = st.ring.find((x) => !x.passed); if (r) return [{ pos: r.pos.clone(), label: 'Кільце', color: '#ffd500' }]; }
    if (st.pad) return [{ pos: V(LM.base.x, Math.max(heightAt(LM.base.x, LM.base.z), 0) + 6, LM.base.z), label: 'Посадка', color: '#58a6ff' }];
    return [];
  }
  markers() { return [{ x: LM.base.x, z: LM.base.z, color: '#58a6ff', label: 'P', r: 6, ring: true }]; }
  end() { this.rings.dispose(); }
}

export function createMode(id, g, opts) {
  switch (id) {
    case 'race': return new RaceMode(g, opts);
    case 'team': return new TeamMode(g, opts);
    case 'training': return new TrainingMode(g, opts);
    case 'sandbox': return new FreeMode(g, Object.assign({}, opts, { shared: true }));
    default: return new FreeMode(g, opts);
  }
}
export const MODE_INFO = {
  free:     { name: 'Вільний політ', desc: 'Дослідження великої карти, відкриття локацій, налаштування погоди та часу доби.', mp: false, solo: true },
  race:     { name: 'Drone Racing', desc: 'Перегони крізь брами через міст, річку та місто. Час, кола, позиції гравців.', mp: true, solo: true },
  team:     { name: 'Team Battle', desc: 'Командне змагання за зони. Імпульсом оглушайте суперників. Одиночно — проти ботів.', mp: true, solo: true },
  training: { name: 'Training', desc: 'Покрокове навчання: зліт, зависання, повороти, камери, режими польоту, посадка.', mp: false, solo: true },
  sandbox:  { name: 'Multiplayer Sandbox', desc: 'Спільне дослідження світу з друзями. Маяки, чат, синхронні час і погода.', mp: true, solo: false },
};
void DRONES;
