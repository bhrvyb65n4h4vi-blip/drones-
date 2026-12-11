// UKRAINIAN DRONE WARS — головний модуль: ініціалізація, ігровий цикл, зв'язок усіх систем
import * as THREE from 'three';
import { DEFAULT_SETTINGS, QUALITY, WEATHER, TIME_PRESETS, DRONES, TEAMS, MAP, SPAWN, VERSION } from './config.js';
import { initHeightmap, heightAt, LM } from './heightmap.js';
import { makeDetailTexture, makeGlowTexture } from './textures.js';
import { Terrain } from './terrain.js';
import { Sky } from './sky.js';
import { Structures } from './structures.js';
import { Particles } from './particles.js';
import { createDroneModel, animateDrone } from './drones.js';
import { Flight } from './flight.js';
import { Input } from './input.js';
import { CameraRig, CAM_MODES } from './camera.js';
import { AudioSys } from './audio.js';
import { Hud, buildMapImage } from './hud.js';
import { Net } from './network.js';
import { RemoteManager, EventFx, packState } from './remote.js';
import { createMode, MODE_INFO } from './modes.js';
import { UI } from './ui.js';
import { clamp, nextFrame, sanitizeName, isTouchDevice, mulberry32, DEG } from './util.js';

const $ = (s) => document.querySelector(s);
const SETTINGS_KEY = 'udw_settings_v1';

function loadSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch (e) { s = {}; }
  const merged = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  const deep = (t, src) => { for (const k in src) { if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k]) && t[k] && typeof t[k] === 'object') deep(t[k], src[k]); else t[k] = src[k]; } };
  deep(merged, s);
  if (!merged.name) merged.name = 'Пілот' + Math.floor(100 + Math.random() * 900);
  return merged;
}

class Game {
  constructor() {
    this.settings = loadSettings();
    this.state = 'boot';        // boot | menu | playing
    this.paused = false;
    this.time = 0;
    this.mode = null; this.modeId = null;
    this.inputLocked = false;
    this.localId = 'local'; this.localTeam = 0;
    this.touch = isTouchDevice();
    this.qName = 'medium';
    this.lastT = 0; this.capAcc = 0;
    this._noPause = 0;
    this.env = { wind: new THREE.Vector3(), turb: 0.1, thrust: 1, terrain: null, structures: null };
    this.stBuf = { weather: null, listenerPos: new THREE.Vector3(), listenerFwd: new THREE.Vector3(), listenerUp: new THREE.Vector3(), listenerVel: new THREE.Vector3(), remotes: [] };
    this._lastPos = new THREE.Vector3();
    this.perf = { acc: 0, n: 0, low: 0 };
    this.saveTimer = null;
    this.markers = []; this._mkT = 0;
    this.showPlayers = false;
  }

  // ═════════════ ЗАВАНТАЖЕННЯ ═════════════
  async boot() {
    const loadEl = $('#loading'), bar = $('#loadBar'), txt = $('#loadText');
    const step = async (p, t) => { bar.style.width = Math.round(p * 100) + '%'; txt.textContent = t; await nextFrame(); };
    await step(0.02, 'Ініціалізація графіки…');
    this.canvas = $('#gl');
    const q0 = this.settings.quality === 'auto' ? this.detectQuality() : this.settings.quality;
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: q0 !== 'low', powerPreference: 'high-performance', alpha: false, stencil: false });
    } catch (e) {
      throw new Error('Не вдалося створити WebGL-контекст. Увімкніть апаратне прискорення в браузері або оновіть драйвери.');
    }
    const r = this.renderer;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping; r.toneMappingExposure = 0.92;
    r.shadowMap.type = THREE.PCFShadowMap;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.1, 8000);
    this.scene.add(this.camera);

    await step(0.08, 'Генерація рельєфу України…');
    initHeightmap();
    this.sky = new Sky(this.scene, r);
    this.detailTex = makeDetailTexture(r);
    this.terrain = new Terrain(this.scene, r, this.detailTex);
    this.particles = new Particles(this.scene);
    this.fx = new EventFx(this.scene);
    this.env.terrain = this.terrain;

    // поверхня землі: чанки
    const gen = this.terrain.initialBuild(LM.base.x, LM.base.z);
    let res = gen.next();
    while (!res.done) { await step(0.1 + res.value * 0.35, 'Будуємо ландшафт: степи, ліси, річки, гори…'); res = gen.next(); }

    await step(0.46, 'Споруди: міста, села, промзона…');
    this.structures = new Structures(this.scene);
    this.env.structures = this.structures;
    const sg = this.structures.build();
    let sr = sg.next();
    while (!sr.done) { await step(0.46 + sr.value.p * 0.2, sr.value.t); sr = sg.next(); }

    await step(0.68, 'Малюємо мапу…');
    this.mapImg = buildMapImage(384);
    this.bigMapImg = this.mapImg;

    await step(0.76, 'Дрони, звук, інтерфейс…');
    this.flight = new Flight(this.settings.drone);
    this.player = this.flight;
    this.modelHolder = new THREE.Group(); this.scene.add(this.modelHolder);
    this.setLocalDrone(this.settings.drone, this.settings.skin);
    this.shadowBlob = this._makeBlob();
    this.rig = new CameraRig(this.camera, this.settings);
    this.input = new Input(this.settings, this.canvas);
    this.audio = new AudioSys(this.settings);
    this.net = new Net(this.settings);
    this.remote = new RemoteManager(this.scene, this.settings);
    this.hud = new Hud($('#hud'), this.settings);
    this.hud.setMapImage(this.mapImg);
    this.hud.onResultsShown = () => this.releasePointer();
    this.ui = new UI(this, $('#ui'));
    this.input.buildTouch($('#touchHost'));
    this.bindInput();
    this.bindNet();
    this.bindWindow();

    this.applyQuality(q0, true);
    this.applySettings(true);
    this.sky.setTime(9.5, true); this.sky.setWeather('clear', true); this.sky.speed = 1; this.sky.updateEnvironment();

    await step(0.92, 'Компіляція шейдерів…');
    this.rig.menuUpdate(0.016, this.structures);
    try { this.renderer.compile(this.scene, this.camera); } catch (e) { /* ignore */ }
    this.resize();
    await step(1, 'Готово!');
    await new Promise((res2) => setTimeout(res2, 250));
    loadEl.classList.add('done');
    setTimeout(() => { loadEl.style.display = 'none'; }, 700);
    this.state = 'menu';
    this.ui.show('main');
    // автоматичне приєднання за посиланням ?room=
    const q = new URLSearchParams(location.search);
    if (q.get('room')) this.ui.openJoin(q.get('room'));
    this.lastT = performance.now();
    requestAnimationFrame((t) => this.frame(t));
    window.__udw = this;     // для налагодження в консолі
  }

  detectQuality() {
    const mem = navigator.deviceMemory || 8, cores = navigator.hardwareConcurrency || 4;
    if (this.touch || mem <= 2 || cores <= 2) return 'low';
    if (mem <= 4 || cores <= 4) return 'medium';
    return 'high';
  }

  _makeBlob() {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(32, 32, 2, 32, 32, 32); gr.addColorStop(0, 'rgba(0,0,0,0.6)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, fog: false }));
    m.renderOrder = 2; m.visible = false; this.scene.add(m);
    return m;
  }

  // ═════════════ ДРОН ГРАВЦЯ ═════════════
  setLocalDrone(id, skin) {
    if (this.model) { this.modelHolder.remove(this.model); }
    this.model = createDroneModel(id, skin);
    this.model.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    this.modelHolder.add(this.model);
    this.flight.setDrone(id);
    this.settings.drone = id; this.settings.skin = skin;
    if (this.audio) this.audio.setDrone(this.flight.def);
    if (this.rig) this.rig.lookPitch = 0;
    this.model.position.copy(this.flight.pos);
    this.saveSettings();
  }

  changeDrone(id, skin) {
    const wasAlive = this.flight.alive;
    const pos = this.flight.pos.clone(), yaw = this.flight.yaw, vel = this.flight.vel.clone();
    this.setLocalDrone(id, skin);
    this.flight.reset(pos.x, pos.y, pos.z, yaw);
    this.flight.vel.copy(vel);
    this.flight.setMode(this.settings.flightMode);
    void wasAlive;
    if (this.net.online) this.net.sendProfile(id, skin);
  }

  spawnPoint() {
    const rnd = mulberry32((Date.now() & 0xffff) + 7);
    let home = { x: LM.base.x, z: LM.base.z, yaw: 0 };
    if (this.modeId === 'team' && this.localTeam === 1) home = { x: LM.villageA.x + 30, z: LM.villageA.z + 60, yaw: -2.4 };
    else if (this.modeId === 'team') home.yaw = 0.8;
    const a = rnd() * 6.283, r = 5 + rnd() * 16;
    const x = home.x + Math.cos(a) * r, z = home.z + Math.sin(a) * r;
    return { x, y: Math.max(heightAt(x, z), 0) + 0.4, z, yaw: home.yaw };
  }

  respawnAt(x, y, z, yaw = 0) {
    const f = this.flight;
    f.reset(x, y, z, yaw);
    f.setMode(this.settings.flightMode); f.mode = this.settings.flightMode;
    if (f.mode === 'acro') f.quat.setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ'));
    this.model.visible = this.rig.mode !== 'fpv';
    this.rig.chaseYaw = yaw; this.rig.initialised = false;
    this.rig.chasePos.set(x - Math.sin(yaw) * 5, y + 2, z - Math.cos(yaw) * 5);
    this.rig.lookPitch = 0; this.rig.lookYaw = 0;
    this._lastPos.copy(f.pos);
    this.terrain.update(x, y, z, true);
  }

  respawn(manual = false) {
    if (this.state !== 'playing') return;
    const p = this.mode.respawnPoint();
    const y = p.keepAlt ? p.y : p.y;
    this.respawnAt(p.x, y, p.z, p.yaw);
    if (p.keepAlt) this.flight.landed = false;
    this.audio.respawn();
    if (manual) this.toast('Повернення на старт', 'info');
  }

  stunPlayer(t, by) {
    if (!this.flight.alive) return;
    this.flight.stun = Math.max(this.flight.stun, t);
    this.audio.stunned(); this.hud.flashDamage(0.5);
    this.toast(`Вас оглушив(ла) ${by}`, 'warn');
  }

  // ═════════════ РЕЖИМИ ═════════════
  startMode(id, opts = {}) {
    if (this.mode) { try { this.mode.end(); } catch (e) { console.error(e); } }
    this.ui.hideAll();
    this.hud.clearObjective(); this.hud.hideResults();
    this.modeId = id;
    this.inputLocked = false;
    this.paused = false;
    const online = this.net.online;
    if (!online) { this.localId = 'local'; this.localTeam = 0; this.remote.clear(); this.remote.setSelf('local'); }
    else { this.localId = this.net.selfId; this.localTeam = this.net.me.team | 0; this.remote.setSelf(this.localId); this.remote.syncRoster(this.net.rosterList()); }
    if (id === 'sandbox' && !online) id = 'free', this.modeId = 'free';
    this.mode = createMode(id, this, opts);
    this.state = 'playing';
    const p = this.mode.respawnPoint ? this.spawnPoint() : this.spawnPoint();
    this.respawnAt(p.x, p.y, p.z, p.yaw);
    // кілька проходів для підвантаження ландшафту навколо старту
    for (let i = 0; i < 4; i++) this.terrain.update(p.x, p.y, p.z, true);
    this.rig.setMode('chase', this.flight); this.rig.initialised = false;
    this.camera.near = 0.35; this.camera.updateProjectionMatrix();
    this.mode.start();
    this.hud.show(true); this.hud.applySettings();
    this.input.setEnabled(true);
    this.audio.init(); this.audio.setDrone(this.flight.def); this.audio.setVolumes();
    if (!this.touch) setTimeout(() => this.input.requestLock(), 0);
    this.hud.updatePlayers([], '', false);
    this.hud.hint_(this.touch ? 'Лівий джойстик — рух · правий — курс і висота' : 'WASD — рух · Q/E або миша — курс · Пробіл/Ctrl — висота · C — камера · Esc — меню', 7000);
    if (online) this.refreshRoster();
    this.ui.onModeStarted && this.ui.onModeStarted();
  }

  exitToMenu(msg) {
    if (this.mode) { try { this.mode.end(); } catch (e) { console.error(e); } this.mode = null; }
    if (this.net.online) this.net.leave(true);
    this.remote.clear(); this.fx.clear();
    this.modeId = null; this.state = 'menu'; this.paused = false; this.inputLocked = false;
    this.hud.show(false); this.hud.clearObjective(); this.hud.hideResults();
    this.input.setEnabled(false);
    this.model.visible = false; this.shadowBlob.visible = false;
    this.flight.reset(LM.base.x, 60, LM.base.z, 0);
    this.net.stateProvider = null;
    this.sky.speed = 1;
    this.ui.show('main');
    if (msg) this.ui.notice(msg, 'warn');
  }

  // Допоміжне
  toast(t, k = 'info') { this.hud.toast(t, k); }
  saveSettings() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings)); } catch (e) { /* ignore */ } }, 250);
  }
  releasePointer() { this._noPause = performance.now() + 400; this.input.releaseLock(); }

  // ═════════════ НАЛАШТУВАННЯ ═════════════
  applyQuality(name, force = false) {
    const q = QUALITY[name]; if (!q) return;
    if (!force && this.qName === name) return;
    const shadowChanged = !this.qName || (QUALITY[this.qName].shadows > 0) !== (q.shadows > 0);
    this.qName = name;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    this.renderer.shadowMap.enabled = q.shadows > 0;
    this.sky.setQuality(name); this.terrain.setQuality(name); this.particles.setQuality(name);
    if (shadowChanged) this.scene.traverse((o) => { if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach((m) => { m.needsUpdate = true; }); } });
    this.sky.minFog = 1.5 / q.draw;
    this.resize();
    if (this.hud) this.hud.toast && this.state === 'playing' && this.toast('Графіка: ' + q.label, 'info', 2000);
  }
  applySettings(initial = false) {
    const s = this.settings;
    if (this.input) { this.input.rebuildKeymap(); this.input.applyTouchLayout(); }
    if (this.audio) this.audio.setVolumes();
    if (this.hud) this.hud.applySettings();
    if (!initial) {
      const want = s.quality === 'auto' ? (this.autoQ || this.detectQuality()) : s.quality;
      this.applyQuality(want);
      this.flight.setMode && this.state === 'playing' && this.flight.mode !== s.flightMode && this.flight.setMode(s.flightMode);
    }
    this.saveSettings();
  }
  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (this.hud) { this.hud.resize(); }
    this.particles.setViewport(h * this.renderer.getPixelRatio(), this.camera.fov);
  }

  // ═════════════ ОКРУЖЕННЯ (час/погода) ═════════════
  setEnvironment(hour, weather, speed, broadcast = true) {
    if (this.net.online && !this.net.isHost && broadcast) { this.toast('Час і погоду змінює хост кімнати', 'warn'); return false; }
    if (hour !== null && hour !== undefined) this.sky.setTime(hour);
    if (weather) this.sky.setWeather(weather);
    if (speed !== undefined && speed !== null) this.sky.speed = speed;
    if (broadcast && this.net.online && this.net.isHost) this.net.sendEvent('env', { hour: this.sky.hour, weather: this.sky.weatherName, speed: this.sky.speed });
    return true;
  }
  envSnapshot() { return { hour: this.sky.hour, weather: this.sky.weatherName, speed: this.sky.speed }; }

  // ═════════════ ВВІД ═════════════
  bindInput() {
    const I = this.input;
    I.on('camera', () => {
      if (this.state !== 'playing') return;
      if (this.rig.mode === 'chase' || this.rig.mode === 'cine' || this.rig.mode === 'fpv') { /* ok */ }
      const m = this.rig.next(this.flight);
      if (m === 'free' && this.flight.mode === 'acro') { this.flight.setMode('angle'); this.toast('Вільна камера: дрон стабілізовано', 'info'); }
      this.model.visible = m !== 'fpv';
      this.camera.near = m === 'fpv' ? 0.06 : 0.35; this.camera.updateProjectionMatrix();
      this.hud.toast('Камера: ' + { fpv: 'FPV', chase: 'Третя особа', free: 'Вільна', cine: 'Кіно' }[m], 'info', 1500);
      this.audio.click();
      this.mode && this.mode.onCameraChange && this.mode.onCameraChange(m);
    });
    I.on('flightMode', () => {
      if (this.state !== 'playing') return;
      const nm = this.flight.mode === 'angle' ? 'acro' : 'angle';
      this.flight.setMode(nm); this.settings.flightMode = nm; this.saveSettings();
      this.toast('Режим польоту: ' + (nm === 'acro' ? 'ACRO — ручне керування кутами' : 'ANGLE — стабілізація'), 'info');
      this.audio.click();
      this.mode && this.mode.onFlightModeChange && this.mode.onFlightModeChange(nm);
    });
    I.on('respawn', () => { if (this.state === 'playing' && !this.inputLocked) this.respawn(true); });
    I.on('pulse', () => this.doPulse());
    I.on('modeAction', () => { if (this.state === 'playing' && this.mode) { const a = this.mode.actions(); if (a.length) a[0].fn(); } });
    I.on('players', () => { this.showPlayers = !this.showPlayers; });
    I.on('hud', () => this.hud.toggleHidden());
    I.on('map', () => this.ui.toggleBigMap());
    I.on('menu', () => this.onEscape());
    I.on('chat', () => this.openChat());
    I.on('wheelUp', () => { this.settings.camDist = clamp(this.settings.camDist - 0.08, 0.5, 2.5); });
    I.on('wheelDown', () => { this.settings.camDist = clamp(this.settings.camDist + 0.08, 0.5, 2.5); });
    I.on('lockchange', () => {
      if (this.state === 'playing' && !I.locked && !I.touchMode && performance.now() > this._noPause && !this.ui.isOpen()) this.ui.openPause();
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        if (this.hud.chatOpen) { this.closeChat(false); e.preventDefault(); return; }
        if (this.state === 'playing' && !this.ui.isOpen()) { this.ui.openPause(); e.preventDefault(); }
      }
    });
    this.hud.chatForm.addEventListener('submit', (e) => { e.preventDefault(); this.closeChat(true); });
  }

  onEscape() {
    if (this.state !== 'playing') return;
    if (this.ui.isOpen()) this.ui.closePause(); else this.ui.openPause();
  }

  openChat() {
    if (this.state !== 'playing' || this.hud.chatOpen) return;
    if (!this.net.online) { this.toast('Чат доступний у мультиплеєрі', 'info'); return; }
    this.releasePointer();
    this.input.typing = true; this.hud.openChat(true);
  }
  closeChat(send) {
    const txt = this.hud.chatInput.value;
    this.hud.openChat(false); this.input.typing = false;
    if (send && txt.trim()) { if (!this.net.sendChat(txt)) this.toast('Не так швидко…', 'warn'); }
    if (this.state === 'playing' && !this.ui.isOpen() && !this.touch) setTimeout(() => this.input.requestLock(), 0);
  }

  doPulse() {
    if (this.state !== 'playing' || !this.flight.alive || this.inputLocked) return;
    const now = performance.now();
    const r = this.mode.onPulse ? this.mode.onPulse() : null;
    if (r === false) return;
    if (r === null || r === undefined) {
      if (now < (this._pulseCd || 0)) return;
      this._pulseCd = now + 800;
      const f = this.flight, dir = new THREE.Vector3(Math.sin(f.yaw), 0, Math.cos(f.yaw));
      this.fx.pulse(f.pos, TEAMS[this.localTeam].hex, dir);
      this.net.sendEvent('pulse', { x: f.pos.x, y: f.pos.y, z: f.pos.z, dx: dir.x, dy: 0, dz: dir.z, team: this.localTeam });
    }
    this.audio.pulse();
  }

  // ═════════════ МЕРЕЖА ═════════════
  bindNet() {
    const N = this.net;
    N.on('status', (st, info) => {
      this.hud.setNet(st, N.isHost ? N.worstPing() : N.pingMs, N.online ? (N.players.size + ' гр.') : '');
      this.ui.onNetStatus && this.ui.onNetStatus(st, info);
      if (st === 'reconnecting') this.toast(info || 'Перепідключення…', 'warn');
    });
    N.on('roster', () => this.refreshRoster());
    N.on('join', (pl, rejoin) => { this.audio.join(); this.hud.addChat('', `${pl.name} ${rejoin ? 'повернувся(лась) до' : 'приєднався(лась) до'} кімнати`, '', true); this.toast(`${pl.name} ${rejoin ? 'повернувся' : 'приєднався'}`, 'ok'); });
    N.on('leave', (pl, why) => { this.audio.leave(); this.hud.addChat('', `${pl.name} вийшов(ла)${why === 'timeout' ? ' (втрата зв\'язку)' : ''}`, '', true); this.toast(`${pl.name} вийшов`, 'warn'); this.remote.remove(pl.id); });
    N.on('leaveNotice', () => { this.audio.leave(); });
    N.on('state', (id, d) => this.remote.onState(id, d));
    N.on('chat', (m) => {
      const team = TEAMS[m.team] || TEAMS[0];
      this.hud.addChat(m.name, m.text, team.color);
      if (m.f !== this.localId) this.audio.message();
    });
    N.on('ev', (ev) => this.onNetEvent(ev));
    N.on('evSpy', (ev) => this.mode && this.mode.onEvSpy && this.mode.onEvSpy(ev));
    N.on('lost', () => { this.toast('Втрачено зв\'язок із хостом — перепідключення…', 'err'); });
    N.on('retry', (n, d) => { this.hud.banner('ПЕРЕПІДКЛЮЧЕННЯ', `Спроба ${n}…`, Math.min(d + 600, 4000)); });
    N.on('reconnected', () => { this.toast('З\'єднання відновлено', 'ok'); this.audio.join(); });
    N.on('closed', (msg) => { if (this.state === 'playing' || msg) this.exitToMenu(msg || 'З\'єднання закрито'); });
    N.stateProvider = () => (this.state === 'playing' ? packState(this.flight, this._qTmp || (this._qTmp = new THREE.Quaternion()).copy(this.flight.getQuat(new THREE.Quaternion()))) : null);
    // Власний стан: кватерніон оновлюється щокадру у update()
    N.stateProvider = () => (this.state === 'playing' ? packState(this.flight, this.flight.getQuat(this._q1 || (this._q1 = new THREE.Quaternion()))) : null);
  }

  refreshRoster() {
    if (!this.net.online) return;
    const list = this.net.rosterList();
    this.remote.syncRoster(list);
    const me = this.net.players.get(this.net.selfId); if (me) this.localTeam = me.team | 0;
    this.ui.onRoster && this.ui.onRoster(list);
    this.mode && this.mode.onRoster && this.mode.onRoster(list);
  }

  onNetEvent(ev) {
    switch (ev.k) {
      case 'env': this.setEnvironment(ev.hour, ev.weather, ev.speed, false); return;
      case 'crash': this.particles.crash(ev.x, ev.y, ev.z, 0.9); return;
      default:
    }
    if (this.mode) this.mode.onEvent(ev);
  }

  async hostRoom(modeId, opts = {}) {
    const me = { name: sanitizeName(this.settings.name), drone: this.settings.drone, skin: this.settings.skin, team: 0 };
    const code = await this.net.createRoom(me, { mode: { id: modeId, laps: opts.laps || 2 }, env: this.envSnapshot() });
    this.startMode(modeId, Object.assign({ shared: true }, opts));
    this.toast('Кімнату створено: ' + code, 'ok');
    this.hud.addChat('', `Код кімнати: ${code}. Поділіться ним із друзями.`, '', true);
    this._envT = 0;
    return code;
  }

  async joinRoom(code) {
    const me = { name: sanitizeName(this.settings.name), drone: this.settings.drone, skin: this.settings.skin, team: 0 };
    const w = await this.net.joinRoom(code, me);
    void w;
    const d = this.net.mode || { id: 'sandbox' };
    if (this.net.env) this.setEnvironment(this.net.env.hour, this.net.env.weather, this.net.env.speed, false);
    this.startMode(d.id || 'sandbox', { shared: true, laps: d.laps });
    this.toast('Ви в кімнаті ' + this.net.room, 'ok');
  }

  // ═════════════ ЦИКЛ ═════════════
  frame(now) {
    requestAnimationFrame((t) => this.frame(t));
    const cap = this.settings.fpsCap;
    const elapsed = now - this.lastT;
    if (cap > 0 && elapsed < 1000 / cap - 1.5) return;
    this.lastT = now;
    const dt = Math.min(0.05, Math.max(0.0005, elapsed / 1000));
    try { this.update(dt); this.renderer.render(this.scene, this.camera); if (this.ui.preview) this.ui.renderPreview(this.renderer, dt); }
    catch (e) { this.reportError(e); }
    // авто-якість
    this._autoQuality(dt);
  }

  reportError(e) {
    this._errN = (this._errN || 0) + 1;
    console.error('Frame error:', e);
    if (this._errN === 1 || this._errN % 200 === 0) { try { this.toast('Внутрішня помилка: ' + (e && e.message ? e.message : e), 'err'); } catch (x) { /* ignore */ } }
  }

  _autoQuality(dt) {
    if (this.settings.quality !== 'auto' || this.state === 'boot') return;
    const p = this.perf; p.acc += dt; p.n++;
    if (p.acc < 3) return;
    const fps = p.n / p.acc; p.acc = 0; p.n = 0;
    if (document.hidden) return;
    const order = ['low', 'medium', 'high', 'ultra'];
    const i = order.indexOf(this.qName);
    if (fps < 27 && i > 0) { p.low++; if (p.low >= 2) { p.low = 0; this.autoQ = order[i - 1]; this.applyQuality(this.autoQ); } } else p.low = 0;
  }

  update(dt) {
    this.time += dt;
    const sky = this.sky, cam = this.camera;
    const playing = this.state === 'playing';
    const simulate = playing && !(this.paused && !this.net.online);
    const f = this.flight;

    // середовище
    sky.getWind(this.env.wind); this.env.turb = sky.w.turb; this.env.thrust = sky.w.thrust;

    if (playing) {
      const look = this.input.consumeLook();
      let inp = this.input.poll(dt);
      const free = this.rig.mode === 'free';
      if (simulate) {
        const fi = f.input;
        if (this.inputLocked || free || this.paused) { fi.x = fi.z = fi.y = fi.yaw = 0; fi.boost = false; fi.brake = free; }
        else { fi.x = inp.x; fi.z = inp.z; fi.y = inp.y; fi.yaw = inp.yaw; fi.boost = inp.boost; fi.brake = inp.brake; }
        const n = Math.max(1, Math.ceil(dt / (1 / 100)));
        const h = dt / n;
        for (let i = 0; i < n; i++) f.step(h, this.env);
        this._postPhysics(dt);
      }
      // модель
      this.model.position.copy(f.pos);
      f.getQuat(this.model.quaternion);
      if (this.model.userData.gimbal) this.model.userData.gimbal.rotation.x = -f.pitch * 0.9;
      animateDrone(this.model, dt, f.throttle, this.time, f.alive, sky.night, cam.position.distanceTo(f.pos));
      // камера
      const mv = free ? { x: inp.x, y: inp.y, z: inp.z, boost: inp.boost } : { x: 0, y: 0, z: 0, boost: false };
      this.rig.update(dt, f, this.model, look, mv, this.env.wind);
      this._shadowBlob();
      this.terrain.update(cam.position.x, cam.position.y, cam.position.z);
      if (simulate) this.mode.update(dt);
      this.remote.update(dt, cam.position, sky.night);
      this._hudUpdate(dt);
      if (this.net.online && this.net.isHost) { this._envT = (this._envT || 0) + dt; if (this._envT > 20) { this._envT = 0; this.net.sendEvent('env', this.envSnapshot()); } }
    } else {
      // меню: кінематографічний політ над картою
      this.rig.menuUpdate(dt, this.structures);
      this.terrain.update(cam.position.x, cam.position.y, cam.position.z);
      this.model.visible = false;
    }

    sky.update(dt, cam, playing ? f.pos : cam.position);
    this.structures.update(dt, cam.position, this.env.wind, sky.night);
    this.terrain.animate(this.time);
    this.fx.update(dt, cam);
    this.particles.wx = this.env.wind.x; this.particles.wz = this.env.wind.z;
    this.particles.update(dt);
    this._lights(dt);
    this._audio(dt, playing);
    if (this.net.online) this.hud.setNet(this.net.status, this.net.isHost ? this.net.worstPing() : this.net.pingMs, this.net.players.size + ' гр.');
  }

  _lights() { /* нічні ліхтарі бази — можна розширити */ }

  _postPhysics(dt) {
    const f = this.flight, au = this.audio, hud = this.hud;
    if (f.impactFlag) {
      f.impactFlag = false;
      const h = f.lastHit;
      au.impact(h.v, h.kind);
      this.particles.sparksAt(h.x, h.y, h.z, h.nx, h.ny, h.nz, Math.min(18, 4 + h.v), 5 + h.v * 0.4);
      if (h.kind === 'ground' || h.kind === 'structure') for (let i = 0; i < 3; i++) this.particles.puff(h.x, h.y + 0.1, h.z, (Math.random() - 0.5) * 3, Math.random() * 2, (Math.random() - 0.5) * 3, 1.2, 0.8, 3, 0x8d8068, 0.35, 1, -0.2);
      if (h.v > 6) hud.flashDamage(Math.min(1, h.v / 18));
    }
    if (f.crashFlag) {
      f.crashFlag = false;
      au.crash(); this.particles.crash(f.pos.x, f.pos.y, f.pos.z, 1);
      hud.flashDamage(1);
      this.net.sendEvent('crash', { x: f.pos.x, y: f.pos.y, z: f.pos.z });
      this.toast('Дрон розбито! Відновлення…', 'err');
      this.mode && this.mode.onCrash && this.mode.onCrash();
    }
    if (!f.alive && f.deadTimer > 2.8) this.respawn();
    // ремонт на базі
    if (f.alive && f.landed && Math.hypot(f.pos.x - LM.base.x, f.pos.z - LM.base.z) < SPAWN.radius && f.hp < f.maxHp) { f.repair(18, dt); if (Math.random() < 0.05) au.repair(); }
    // пошкоджений дрон диміть
    if (f.alive && f.hp < f.maxHp * 0.45) {
      this._smokeT = (this._smokeT || 0) - dt;
      if (this._smokeT <= 0) { this._smokeT = 0.05 + f.hp / f.maxHp * 0.25; this.particles.puff(f.pos.x, f.pos.y + 0.1, f.pos.z, -f.vel.x * 0.2, 0.8, -f.vel.z * 0.2, 1.6, 0.35, 1.9, f.hp < f.maxHp * 0.2 ? 0x111111 : 0x444444, 0.55, 0.8, -0.5); }
    }
    // пил/бризки від гвинтів
    if (f.alive && f.agl < 5 && f.throttle > 0.3 && f.groundH > -0.2) {
      this._dustT = (this._dustT || 0) - dt;
      if (this._dustT <= 0) {
        this._dustT = 0.06;
        const gx = f.pos.x + (Math.random() - 0.5) * 2, gz = f.pos.z + (Math.random() - 0.5) * 2;
        const a = Math.random() * 6.283, s = 3 + f.throttle * 3;
        this.particles.puff(gx, Math.max(f.groundH, 0) + 0.2, gz, Math.cos(a) * s, 0.5, Math.sin(a) * s, 1.0, 0.5, 2.8, f.onWater ? 0xcfe4f0 : 0x8d8068, 0.3, 1.5, -0.1);
      }
    } else if (f.alive && f.onWater && f.agl < 5) { /* бризки обробляються вище */ }
    // вихід за межі
    if (f.alive && (Math.abs(f.pos.x) > MAP.half - 60 || Math.abs(f.pos.z) > MAP.half - 60)) { if (!this._borderWarn || performance.now() - this._borderWarn > 6000) { this._borderWarn = performance.now(); this.toast('Межа карти! Поверніться в зону польоту', 'warn'); } }
  }

  _shadowBlob() {
    const f = this.flight, b = this.shadowBlob;
    if (!f.alive || this.rig.mode === 'fpv') { b.visible = false; return; }
    const gh = Math.max(f.groundH, 0);
    const h = f.pos.y - gh;
    if (h > 120) { b.visible = false; return; }
    b.visible = true;
    b.position.set(f.pos.x, gh + 0.08, f.pos.z);
    const s = f.def.radius * 3.2 * (1 + h * 0.02);
    b.scale.set(s, 1, s);
    b.material.opacity = clamp(1 - h / 120, 0, 1) * (0.9 - this.sky.night * 0.4) * (this.renderer.shadowMap.enabled ? 0.35 : 1);
  }

  _hudUpdate(dt) {
    const f = this.flight, cam = this.camera;
    cam.updateMatrixWorld();
    this._mkT -= dt;
    if (this._mkT <= 0) {
      this._mkT = 0.2;
      this.markers = this.mode.markers ? this.mode.markers() : [];
      this.waypointsCache = this.mode.waypoints ? this.mode.waypoints() : [];
      const others = this.remote.list().filter((r) => r.alive).map((r) => ({ pos: r.pos, team: r.team }));
      if (this.mode.bots) for (const b of this.mode.bots) if (b.flight.alive) others.push({ pos: b.flight.pos, team: b.team });
      this.othersCache = others;
    }
    const heading = ((180 - f.yaw / DEG) % 360 + 360) % 360;
    // Орієнтація камери для компаса: курс = напрям дрона
    const st = this._hudSt || (this._hudSt = {});
    st.speed = f.speed; st.agl = f.agl; st.alt = f.pos.y; st.vspeed = f.vspeed; st.heading = heading; st.yaw = f.yaw;
    st.pitch = f.pitch; st.roll = f.roll; st.flightMode = f.mode; st.boost = f.input.boost && f.boostE > 0.02;
    st.hpFrac = f.hp / f.maxHp; st.boostE = f.boostE; st.alive = f.alive; st.stun = f.stun;
    st.camMode = this.rig.mode; st.droneName = f.def.name; st.pos = f.pos;
    st.markers = this.markers; st.others = this.othersCache; st.waypoints = this.waypointsCache; st.camera = cam;
    this.hud.update(dt, st);
    this.ui.updateBigMap && this.ui.updateBigMap(st);
    this.hud.updatePlayers(this.playerRows(), this.localId, this.showPlayers);
    if (this.hud.chatOpen !== this.input.typing) this.input.typing = this.hud.chatOpen;
  }

  playerRows() {
    if (this.net.online) {
      return this.net.rosterList().map((p) => ({ ...p, score: this.mode && this.mode.personal ? (this.mode.personal.get(p.id) || 0) : p.score }));
    }
    const rows = [{ id: this.localId, name: this.settings.name, drone: this.settings.drone, team: this.localTeam, score: this.mode && this.mode.personal ? (this.mode.personal.get(this.localId) || 0) : 0 }];
    if (this.mode && this.mode.bots) for (const b of this.mode.bots) rows.push({ id: b.id, name: b.name, drone: b.info.drone, team: b.team, score: this.mode.personal.get(b.id) || 0, bot: true });
    return rows;
  }

  _audio(dt, playing) {
    const au = this.audio;
    if (!au.ready) return;
    const f = this.flight, cam = this.camera, s = this.stBuf;
    s.weather = this.sky.w;
    s.night = this.sky.night;
    s.cameraMode = playing ? this.rig.mode : 'menu';
    s.throttle = playing ? f.throttle : 0.1;
    s.hspeed = playing ? f.hspeed : 0; s.vspeed = playing ? f.vspeed : 0; s.agl = playing ? f.agl : 200; s.groundH = f.groundH;
    s.alive = playing && f.alive;
    s.engineMuted = !playing;
    s.camDist = cam.position.distanceTo(f.pos);
    s.listenerPos.copy(cam.position);
    cam.getWorldDirection(s.listenerFwd);
    s.listenerUp.set(0, 1, 0).applyQuaternion(cam.quaternion);
    s.listenerVel.copy(f.vel);
    s.remotes = this.remote.list();
    if (this.mode && this.mode.bots) s.remotes = s.remotes.concat(this.mode.bots.map((b) => b.rp));
    au.update(dt, s);
  }

  bindWindow() {
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 250));
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.toast('Графічний контекст втрачено, відновлення…', 'err'); });
    this.canvas.addEventListener('webglcontextrestored', () => { location.reload(); });
    window.addEventListener('beforeunload', () => { try { this.net.leave(true); } catch (e) { /* ignore */ } });
    // Звук вмикається після першої взаємодії
    const unlock = () => { this.audio.init(); if (this.audio.ready && this.flight) this.audio.setDrone(this.flight.def); };
    window.addEventListener('pointerdown', unlock, { once: false, capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
    // при поверненні на вкладку скидаємо таймер кадрів
    document.addEventListener('visibilitychange', () => { this.lastT = performance.now(); });
    window.addEventListener('error', (e) => { console.error('window error', e.message); });
    window.addEventListener('unhandledrejection', (e) => { console.warn('unhandled rejection', e.reason); });
  }
}

// ═════════════ СТАРТ ═════════════
function showFatal(e) {
  console.error(e);
  const box = $('#fatal');
  if (!box) return;
  box.style.display = 'flex';
  box.querySelector('.msg').textContent = (e && e.message) ? e.message : String(e);
  const ld = $('#loading'); if (ld) ld.style.display = 'none';
}

const game = new Game();
game.boot().catch(showFatal);
export { game, MODE_INFO, QUALITY, WEATHER, TIME_PRESETS, DRONES, VERSION };
