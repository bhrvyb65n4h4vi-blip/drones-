// Звук: усе синтезується в WebAudio (без зовнішніх файлів)
import { clamp, lerp, smoothstep } from './util.js';

const REMOTE_VOICES = 6;

export class AudioSys {
  constructor(settings) {
    this.s = settings;
    this.ctx = null;
    this.ready = false;
    this.def = null;
    this.birdT = 2; this.thunderT = 20; this.cricketPh = 0;
    this.lastImpact = 0;
  }

  // Викликається після першої взаємодії користувача
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); return true; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      const ctx = this.ctx = new AC({ latencyHint: 'interactive' });
      const v = this.s.vol;
      this.master = ctx.createGain(); this.master.gain.value = v.master;
      const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 6; comp.attack.value = 0.005; comp.release.value = 0.2;
      this.master.connect(comp); comp.connect(ctx.destination);
      this.busEngine = ctx.createGain(); this.busEngine.gain.value = v.engine; this.busEngine.connect(this.master);
      this.busAmb = ctx.createGain(); this.busAmb.gain.value = v.ambient; this.busAmb.connect(this.master);
      this.busUi = ctx.createGain(); this.busUi.gain.value = v.ui; this.busUi.connect(this.master);
      // шум
      const n = ctx.sampleRate * 3;
      this.noiseBuf = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2; }
      this._buildAmbient();
      this._buildRemote();
      this.ready = true;
      document.addEventListener('visibilitychange', () => {
        if (!this.ctx) return;
        if (document.hidden) this.ctx.suspend().catch(() => {}); else this.ctx.resume().catch(() => {});
      });
      return true;
    } catch (e) {
      console.warn('Audio init failed', e);
      this.ctx = null; this.ready = false;
      return false;
    }
  }

  setVolumes() {
    if (!this.ready) return;
    const v = this.s.vol, t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(v.master, t, 0.05);
    this.busEngine.gain.setTargetAtTime(v.engine, t, 0.05);
    this.busAmb.gain.setTargetAtTime(v.ambient, t, 0.05);
    this.busUi.gain.setTargetAtTime(v.ui, t, 0.05);
  }

  _noise(loop = true) {
    const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = loop;
    s.loopStart = Math.random() * 1.5; s.start(0, Math.random() * 2);
    return s;
  }

  // ── Двигун локального дрона ──
  setDrone(def) {
    this.def = def;
    if (!this.ready) return;
    this._destroyEngine();
    const ctx = this.ctx, so = def.sound;
    const e = this.eng = { nodes: [] };
    e.out = ctx.createGain(); e.out.gain.value = 0; e.out.connect(this.busEngine);
    e.lp = ctx.createBiquadFilter(); e.lp.type = 'lowpass'; e.lp.frequency.value = 2200; e.lp.Q.value = 0.7; e.lp.connect(e.out);
    e.o1 = ctx.createOscillator(); e.o1.type = so.wave; e.g1 = ctx.createGain(); e.g1.gain.value = 0.22;
    e.o2 = ctx.createOscillator(); e.o2.type = 'triangle'; e.g2 = ctx.createGain(); e.g2.gain.value = 0.2;
    e.o3 = ctx.createOscillator(); e.o3.type = 'sine'; e.g3 = ctx.createGain(); e.g3.gain.value = 0.0;
    e.o1.connect(e.g1).connect(e.lp); e.o2.connect(e.g2).connect(e.lp); e.o3.connect(e.g3).connect(e.out);
    // тремоло лопатей
    e.lfo = ctx.createOscillator(); e.lfo.frequency.value = 30; e.lfoG = ctx.createGain(); e.lfoG.gain.value = 0.06;
    e.lfo.connect(e.lfoG); e.lfoG.connect(e.out.gain);
    // повітряний шум гвинтів
    e.ns = this._noise(); e.nf = ctx.createBiquadFilter(); e.nf.type = 'bandpass'; e.nf.frequency.value = 900; e.nf.Q.value = 0.8; e.ng = ctx.createGain(); e.ng.gain.value = 0;
    e.ns.connect(e.nf).connect(e.ng).connect(e.out);
    [e.o1, e.o2, e.o3, e.lfo].forEach((o) => o.start());
    e.nodes = [e.o1, e.o2, e.o3, e.lfo, e.ns];
    e.f = so.base; e.v = 0;
  }
  _destroyEngine() {
    if (!this.eng) return;
    try { this.eng.nodes.forEach((n) => n.stop && n.stop()); this.eng.out.disconnect(); } catch (e) { /* ignore */ }
    this.eng = null;
  }

  _buildAmbient() {
    const ctx = this.ctx;
    const a = this.amb = {};
    // вітер: шум через смуговий фільтр, залежить від швидкості та погоди
    a.ws = this._noise(); a.wf = ctx.createBiquadFilter(); a.wf.type = 'bandpass'; a.wf.frequency.value = 500; a.wf.Q.value = 0.6;
    a.wg = ctx.createGain(); a.wg.gain.value = 0; a.ws.connect(a.wf).connect(a.wg).connect(this.busAmb);
    // фон (низький)
    a.bs = this._noise(); a.bf = ctx.createBiquadFilter(); a.bf.type = 'lowpass'; a.bf.frequency.value = 260;
    a.bg = ctx.createGain(); a.bg.gain.value = 0.18; a.bs.connect(a.bf).connect(a.bg).connect(this.busAmb);
    // дощ
    a.rs = this._noise(); a.rf = ctx.createBiquadFilter(); a.rf.type = 'highpass'; a.rf.frequency.value = 1800;
    a.rg = ctx.createGain(); a.rg.gain.value = 0; a.rs.connect(a.rf).connect(a.rg).connect(this.busAmb);
    // цвіркуни (вночі)
    a.co = ctx.createOscillator(); a.co.type = 'sine'; a.co.frequency.value = 4300; a.cg = ctx.createGain(); a.cg.gain.value = 0;
    a.cm = ctx.createGain(); a.cm.gain.value = 0;
    a.cl = ctx.createOscillator(); a.cl.type = 'square'; a.cl.frequency.value = 22; a.clg = ctx.createGain(); a.clg.gain.value = 0.5;
    a.co.connect(a.cm).connect(a.cg).connect(this.busAmb); a.cl.connect(a.clg).connect(a.cm.gain);
    a.co.start(); a.cl.start();
  }

  _chirp(t, base) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(base, t);
    o.frequency.exponentialRampToValueAtTime(base * (1.3 + Math.random() * 0.6), t + 0.06);
    o.frequency.exponentialRampToValueAtTime(base * 0.9, t + 0.12);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.05, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    o.connect(g).connect(this.busAmb);
    o.start(t); o.stop(t + 0.15);
  }
  _thunder() {
    const ctx = this.ctx, t = ctx.currentTime + 0.01;
    const s = ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(900, t); f.frequency.exponentialRampToValueAtTime(70, t + 3.5);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9, t + 0.15); g.gain.exponentialRampToValueAtTime(0.0001, t + 4);
    s.connect(f).connect(g).connect(this.busAmb); s.start(t, Math.random() * 2); s.stop(t + 4.2);
  }

  // Основне оновлення (щокадру)
  update(dt, st) {
    if (!this.ready || !this.ctx || this.ctx.state !== 'running') return;
    const ctx = this.ctx, t = ctx.currentTime;
    const e = this.eng;
    const w = st.weather;
    if (e && this.def) {
      const so = this.def.sound;
      const thr = st.alive ? st.throttle : 0;
      const pitch = st.cameraMode === 'fpv' ? 1.0 : 0.92;
      const f = so.base * (0.7 + 1.1 * thr + st.hspeed / this.def.vmax * 0.15) * pitch;
      e.f = lerp(e.f, f, 1 - Math.exp(-dt * 9));
      e.o1.frequency.setTargetAtTime(e.f, t, 0.03);
      e.o2.frequency.setTargetAtTime(e.f * 2.01, t, 0.03);
      e.o3.frequency.setTargetAtTime(e.f * 5.3 + so.rotors * 20, t, 0.05);
      e.g3.gain.setTargetAtTime(0.035 * so.whine * thr, t, 0.08);
      e.lfo.frequency.setTargetAtTime(so.rotors * (e.f / 20) * 0.5 + 8, t, 0.05);
      e.lp.frequency.setTargetAtTime(900 + thr * 2600 + (st.cameraMode === 'fpv' ? 800 : 0), t, 0.08);
      e.nf.frequency.setTargetAtTime(500 + thr * 1800 + st.hspeed * 12, t, 0.08);
      e.ng.gain.setTargetAtTime(0.35 * thr * thr * so.gain, t, 0.1);
      const dist = st.cameraMode === 'fpv' ? 1 : clamp(1 - st.camDist / 90, 0.35, 1);
      const alive = st.alive ? 1 : 0;
      e.out.gain.setTargetAtTime((0.1 + thr * 0.18) * so.gain * dist * alive * (st.engineMuted ? 0 : 1), t, 0.05);
    }
    // вітер
    const a = this.amb;
    const air = st.hspeed + Math.abs(st.vspeed) * 0.6;
    const windAmt = clamp(air / 35, 0, 1.4);
    a.wf.frequency.setTargetAtTime(280 + windAmt * 1500 + w.wind * 25, t, 0.12);
    a.wg.gain.setTargetAtTime(clamp(0.03 + windAmt * 0.5 * (st.cameraMode === 'fpv' ? 1.15 : 0.7) + w.wind / 18 * 0.25, 0, 0.9), t, 0.12);
    a.bg.gain.setTargetAtTime(0.1 + smoothstep(0, 400, st.agl) * 0.12, t, 0.5);
    a.rg.gain.setTargetAtTime(clamp(w.rain * 0.35, 0, 0.6), t, 0.8);
    const night = st.night;
    a.cg.gain.setTargetAtTime(night * (1 - clamp(st.agl / 40, 0, 1)) * 0.022 * (1 - clamp(w.rain, 0, 1)), t, 0.8);
    // пташки вдень, низько
    this.birdT -= dt;
    if (this.birdT <= 0) {
      this.birdT = 1.5 + Math.random() * 5;
      if (night < 0.4 && st.agl < 120 && w.rain < 0.3 && st.groundH > 1) {
        const n = 1 + Math.floor(Math.random() * 3), b = 2200 + Math.random() * 2200;
        for (let i = 0; i < n; i++) this._chirp(t + 0.05 + i * 0.16, b * (1 + i * 0.07));
      }
    }
    this.thunderT -= dt;
    if (this.thunderT <= 0) { this.thunderT = 14 + Math.random() * 24; if (w.rain > 1.2) this._thunder(); }

    // слухач
    const L = ctx.listener, c = st.listenerPos, fw = st.listenerFwd, up = st.listenerUp;
    if (L.positionX) {
      L.positionX.setTargetAtTime(c.x, t, 0.02); L.positionY.setTargetAtTime(c.y, t, 0.02); L.positionZ.setTargetAtTime(c.z, t, 0.02);
      L.forwardX.setTargetAtTime(fw.x, t, 0.02); L.forwardY.setTargetAtTime(fw.y, t, 0.02); L.forwardZ.setTargetAtTime(fw.z, t, 0.02);
      L.upX.setTargetAtTime(up.x, t, 0.02); L.upY.setTargetAtTime(up.y, t, 0.02); L.upZ.setTargetAtTime(up.z, t, 0.02);
    } else if (L.setPosition) { L.setPosition(c.x, c.y, c.z); L.setOrientation(fw.x, fw.y, fw.z, up.x, up.y, up.z); }
    this._updateRemote(dt, st);
  }

  // ── Віддалені гравці ──
  _buildRemote() {
    const ctx = this.ctx;
    this.rv = [];
    for (let i = 0; i < REMOTE_VOICES; i++) {
      const p = ctx.createPanner(); p.panningModel = 'equalpower'; p.distanceModel = 'inverse'; p.refDistance = 6; p.maxDistance = 600; p.rolloffFactor = 1.4;
      const g = ctx.createGain(); g.gain.value = 0;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2000;
      const o1 = ctx.createOscillator(), o2 = ctx.createOscillator(); o1.type = 'sawtooth'; o2.type = 'triangle';
      const g1 = ctx.createGain(), g2 = ctx.createGain(); g1.gain.value = 0.5; g2.gain.value = 0.5;
      o1.connect(g1).connect(lp); o2.connect(g2).connect(lp); lp.connect(g).connect(p).connect(this.busEngine);
      o1.start(); o2.start();
      this.rv.push({ p, g, o1, o2, lp, id: null, f: 150 });
    }
  }
  _updateRemote(dt, st) {
    const t = this.ctx.currentTime;
    const list = st.remotes || [];
    // обираємо найближчих
    const cand = list.filter((r) => r.alive).map((r) => ({ r, d: Math.hypot(r.pos.x - st.listenerPos.x, r.pos.y - st.listenerPos.y, r.pos.z - st.listenerPos.z) })).sort((a, b) => a.d - b.d).slice(0, REMOTE_VOICES);
    const used = new Set();
    for (const c of cand) {
      let v = this.rv.find((x) => x.id === c.r.id);
      if (!v) { v = this.rv.find((x) => x.id === null); if (!v) continue; v.id = c.r.id; }
      used.add(v);
      const def = c.r.def;
      const so = def.sound;
      const thr = c.r.throttle;
      // доплер
      const dx = c.r.pos.x - st.listenerPos.x, dy = c.r.pos.y - st.listenerPos.y, dz = c.r.pos.z - st.listenerPos.z;
      const dd = Math.max(1, c.d);
      const vr = ((c.r.vel.x - st.listenerVel.x) * dx + (c.r.vel.y - st.listenerVel.y) * dy + (c.r.vel.z - st.listenerVel.z) * dz) / dd;
      const dop = 343 / (343 + clamp(vr, -120, 120));
      const f = so.base * (0.7 + 1.1 * thr) * dop;
      v.o1.frequency.setTargetAtTime(f, t, 0.05); v.o2.frequency.setTargetAtTime(f * 2.01, t, 0.05);
      v.lp.frequency.setTargetAtTime(clamp(3200 - c.d * 6, 500, 3200), t, 0.1);
      v.g.gain.setTargetAtTime((0.05 + thr * 0.09) * so.gain, t, 0.08);
      if (v.p.positionX) { v.p.positionX.setTargetAtTime(c.r.pos.x, t, 0.04); v.p.positionY.setTargetAtTime(c.r.pos.y, t, 0.04); v.p.positionZ.setTargetAtTime(c.r.pos.z, t, 0.04); }
      else v.p.setPosition(c.r.pos.x, c.r.pos.y, c.r.pos.z);
    }
    for (const v of this.rv) if (!used.has(v)) { v.id = null; v.g.gain.setTargetAtTime(0, t, 0.1); }
  }

  // ── Одноразові ефекти ──
  _env(g, t, a, peak, d) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d); }
  tone(freq, dur = 0.12, type = 'sine', vol = 0.15, slide = 0, delay = 0, bus = null) {
    if (!this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * slide), t + dur);
    this._env(g, t, 0.008, vol, dur);
    o.connect(g).connect(bus || this.busUi);
    o.start(t); o.stop(t + dur + 0.05);
  }
  noiseBurst(dur = 0.3, freq = 800, q = 1, vol = 0.3, type = 'lowpass', sweep = 0.3, bus = null) {
    if (!this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.frequency.exponentialRampToValueAtTime(Math.max(40, freq * sweep), t + dur); f.Q.value = q;
    const g = ctx.createGain(); this._env(g, t, 0.004, vol, dur);
    s.connect(f).connect(g).connect(bus || this.busUi);
    s.start(t, Math.random() * 2); s.stop(t + dur + 0.05);
  }
  click() { this.tone(900, 0.05, 'triangle', 0.1, 0.7); }
  hover() { this.tone(1500, 0.03, 'sine', 0.035); }
  confirm() { this.tone(520, 0.08, 'triangle', 0.14); this.tone(780, 0.12, 'triangle', 0.14, 0, 0.07); }
  back() { this.tone(520, 0.07, 'triangle', 0.12, 0.75); }
  error() { this.tone(180, 0.2, 'sawtooth', 0.12, 0.7); this.tone(140, 0.25, 'sawtooth', 0.1, 0.7, 0.1); }
  message() { this.tone(1100, 0.07, 'sine', 0.1); this.tone(1480, 0.1, 'sine', 0.1, 0, 0.07); }
  join() { this.tone(440, 0.1, 'triangle', 0.14); this.tone(660, 0.14, 'triangle', 0.14, 0, 0.1); this.tone(880, 0.2, 'triangle', 0.12, 0, 0.2); }
  leave() { this.tone(660, 0.1, 'triangle', 0.12); this.tone(440, 0.18, 'triangle', 0.12, 0, 0.1); }
  checkpoint() { this.tone(988, 0.1, 'sine', 0.16); this.tone(1318, 0.18, 'sine', 0.16, 0, 0.08); }
  lap() { [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.16, 'triangle', 0.15, 0, i * 0.08)); }
  win() { [523, 659, 784, 1046, 1318].forEach((f, i) => this.tone(f, 0.22, 'triangle', 0.16, 0, i * 0.11)); }
  countdown(go = false) { this.tone(go ? 1200 : 700, go ? 0.5 : 0.18, 'square', 0.1); }
  pulse() { this.tone(300, 0.35, 'sine', 0.18, 3.2); this.noiseBurst(0.25, 3000, 2, 0.06, 'bandpass', 0.4); }
  tagHit() { this.tone(900, 0.12, 'square', 0.12, 0.4); this.tone(1400, 0.16, 'square', 0.1, 0.5, 0.06); }
  stunned() { this.tone(500, 0.5, 'sawtooth', 0.14, 0.2); this.noiseBurst(0.5, 2500, 1, 0.12, 'bandpass', 0.2); }
  zoneCapture() { this.tone(392, 0.15, 'triangle', 0.15); this.tone(587, 0.2, 'triangle', 0.15, 0, 0.12); }
  repair() { this.tone(660, 0.08, 'sine', 0.06); }
  respawn() { this.tone(300, 0.4, 'sine', 0.14, 3); }
  impact(v, kind = 'ground') {
    if (!this.ready) return;
    const now = this.ctx.currentTime;
    if (now - this.lastImpact < 0.07) return; this.lastImpact = now;
    const k = clamp(v / 14, 0.1, 1.3);
    const bus = this.busEngine;
    if (kind === 'water') { this.noiseBurst(0.5, 1800, 0.7, 0.35 * k, 'bandpass', 0.3, bus); return; }
    if (kind === 'tree') { this.noiseBurst(0.35, 2400, 0.6, 0.3 * k, 'bandpass', 0.35, bus); this.tone(190, 0.14, 'sine', 0.12 * k, 0.6, 0, bus); return; }
    this.noiseBurst(0.22 + 0.15 * k, 700 + 900 * k, 1.1, 0.5 * k, 'lowpass', 0.15, bus);
    this.tone(150 - 40 * k, 0.18, 'sine', 0.35 * k, 0.4, 0, bus);
    if (v > 7) this.tone(900, 0.25, 'sawtooth', 0.07 * k, 0.5, 0.02, bus); // дзенькіт пластику
  }
  crash() {
    if (!this.ready) return;
    this.noiseBurst(1.1, 1600, 0.7, 0.9, 'lowpass', 0.07, this.busEngine);
    this.tone(90, 0.7, 'sine', 0.55, 0.35, 0, this.busEngine);
    this.tone(1200, 0.4, 'sawtooth', 0.12, 0.2, 0.02, this.busEngine);
  }
}
