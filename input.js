// Керування: клавіатура (перепризначення), миша (pointer lock), геймпад, сенсорні джойстики
import { ACTIONS } from './config.js';
import { clamp, isTouchDevice, el } from './util.js';

const TOUCH_DEFAULTS = {
  joyL: { x: 0.14, y: 0.76 },
  joyR: { x: 0.86, y: 0.76 },
  btnUp: { x: 0.70, y: 0.60 },
  btnDown: { x: 0.70, y: 0.80 },
  btnBoost: { x: 0.30, y: 0.60 },
  btnBrake: { x: 0.30, y: 0.80 },
  btnCam: { x: 0.88, y: 0.30 },
  btnPulse: { x: 0.88, y: 0.46 },
  btnMenu: { x: 0.95, y: 0.08 },
  btnMode: { x: 0.12, y: 0.30 },
};

export class Input {
  constructor(settings, canvas) {
    this.s = settings;
    this.canvas = canvas;
    this.down = new Set();
    this.codeToActions = new Map();
    this.handlers = new Map();   // action → [fn]
    this.out = { x: 0, z: 0, y: 0, yaw: 0, boost: false, brake: false };
    this.look = { dx: 0, dy: 0 };      // накопичений рух миші/сенсора для камери
    this.enabled = false;              // чи приймаємо керування (грі)
    this.locked = false;
    this.touchMode = isTouchDevice();
    this.touch = { lx: 0, ly: 0, rx: 0, ry: 0, up: false, down: false, boost: false, brake: false };
    this.pad = { connected: false };
    this.mouseYaw = 0;
    this.typing = false;
    this.rebinding = null;
    this.touchEdit = false;
    this._touchDOM = null;
    this.rebuildKeymap();
    this._bind();
  }

  rebuildKeymap() {
    this.codeToActions.clear();
    for (const a in ACTIONS) {
      const codes = (this.s.keys && this.s.keys[a]) || ACTIONS[a].def;
      for (const c of codes) {
        if (!this.codeToActions.has(c)) this.codeToActions.set(c, []);
        this.codeToActions.get(c).push(a);
      }
    }
  }
  getBinding(a) { return (this.s.keys && this.s.keys[a]) || ACTIONS[a].def; }

  on(action, fn) {
    if (!this.handlers.has(action)) this.handlers.set(action, []);
    this.handlers.get(action).push(fn);
  }
  _fire(action) { const h = this.handlers.get(action); if (h) for (const f of h) f(); }

  isDown(action) {
    const codes = this.getBinding(action);
    for (const c of codes) if (this.down.has(c)) return true;
    return false;
  }

  _bind() {
    window.addEventListener('keydown', (e) => {
      if (this.rebinding) {
        e.preventDefault();
        const cb = this.rebinding; this.rebinding = null; cb(e.code);
        return;
      }
      const tag = (e.target && e.target.tagName) || '';
      const isField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (isField) return;
      if (e.code === 'Tab') e.preventDefault();
      if (!this.enabled) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.down.add(e.code);
      const acts = this.codeToActions.get(e.code);
      if (acts) for (const a of acts) this._fire(a);
    });
    window.addEventListener('keyup', (e) => { this.down.delete(e.code); });
    window.addEventListener('blur', () => { this.down.clear(); this._resetTouch(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.down.clear(); });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) this.mouseYaw = 0;
      this._fire('lockchange');
    });
    document.addEventListener('pointerlockerror', () => { this.locked = false; });
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled || !this.locked) return;
      this.look.dx += e.movementX; this.look.dy += e.movementY;
    });
    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.enabled || this.touchMode) return;
      if (!this.locked && e.button === 0) this.requestLock();
    });
    this.canvas.addEventListener('wheel', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      this._fire(e.deltaY > 0 ? 'wheelDown' : 'wheelUp');
    }, { passive: false });
    window.addEventListener('contextmenu', (e) => { if (this.enabled && e.target === this.canvas) e.preventDefault(); });
    window.addEventListener('gamepadconnected', () => { this.pad.connected = true; });
    window.addEventListener('gamepaddisconnected', () => { this.pad.connected = false; });
  }

  requestLock() {
    if (this.touchMode) return;
    try {
      const p = this.canvas.requestPointerLock && this.canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => {});
    } catch (e) { /* ignore */ }
  }
  releaseLock() { try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) { /* ignore */ } }

  setEnabled(v) {
    this.enabled = v;
    if (!v) { this.down.clear(); this._resetTouch(); this.releaseLock(); this.look.dx = this.look.dy = 0; }
    if (this._touchDOM) this._touchDOM.root.style.display = v && this.touchMode ? 'block' : 'none';
  }

  // Формує вхідні дані кадру. camMode — для free-камери повертаємо рух камери замість дрона
  poll(dt, opts = {}) {
    const o = this.out;
    let x = 0, z = 0, y = 0, yaw = 0;
    if (this.enabled && !this.typing) {
      if (this.isDown('forward')) z += 1;
      if (this.isDown('back')) z -= 1;
      if (this.isDown('right')) x += 1;
      if (this.isDown('left')) x -= 1;
      if (this.isDown('up')) y += 1;
      if (this.isDown('down')) y -= 1;
      if (this.isDown('yawRight')) yaw += 1;
      if (this.isDown('yawLeft')) yaw -= 1;
      o.boost = this.isDown('boost');
      o.brake = this.isDown('brake');
      // миша → курс
      if (this.locked && this.s.mouseMode === 'yaw') {
        const target = clamp(this.look.dx / Math.max(dt, 0.004) * 0.0016 * this.s.sens, -1.2, 1.2);
        this.mouseYaw += (target - this.mouseYaw) * Math.min(1, dt * 18);
        yaw += this.mouseYaw;
      } else this.mouseYaw = 0;
      // геймпад
      this._pollPad(o, (v) => { x += v.x; z += v.z; y += v.y; yaw += v.yaw; });
      // сенсор
      const t = this.touch;
      x += t.lx; z += -t.ly; yaw += t.rx; y += -t.ry;
      if (t.up) y += 1; if (t.down) y -= 1;
      if (t.boost) o.boost = true;
      if (t.brake) o.brake = true;
    } else { o.boost = false; o.brake = false; this.mouseYaw = 0; }
    o.x = clamp(x, -1, 1); o.z = clamp(z, -1, 1); o.y = clamp(y, -1, 1); o.yaw = clamp(yaw, -1.2, 1.2);
    if (opts.invertY) this.look.dy *= -1;
    return o;
  }

  consumeLook() {
    const r = { dx: this.look.dx, dy: this.look.dy };
    this.look.dx = 0; this.look.dy = 0;
    return r;
  }

  // ── Геймпад ──
  _pollPad(o, add) {
    if (!navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    let p = null;
    for (const g of pads) if (g && g.connected) { p = g; break; }
    if (!p) return;
    this.pad.connected = true;
    const dz = (v) => (Math.abs(v) < 0.12 ? 0 : (v - Math.sign(v) * 0.12) / 0.88);
    const ax = p.axes;
    add({ x: dz(ax[0] || 0), z: -dz(ax[1] || 0), yaw: dz(ax[2] || 0), y: -dz(ax[3] || 0) });
    const b = (i) => p.buttons[i] && p.buttons[i].pressed;
    let yy = 0; if (b(5)) yy += 1; if (b(4)) yy -= 1; if (yy) add({ x: 0, z: 0, yaw: 0, y: yy });
    if (b(7) || b(6)) o.boost = true;
    if (b(1)) o.brake = true;
    const edge = (i, act) => { const k = 'p' + i; const cur = !!b(i); if (cur && !this.pad[k]) this._fire(act); this.pad[k] = cur; };
    edge(3, 'camera'); edge(2, 'pulse'); edge(0, 'flightMode'); edge(9, 'menu'); edge(8, 'players'); edge(12, 'map');
  }

  // ═════ Сенсорний інтерфейс ═════
  buildTouch(container) {
    if (this._touchDOM) { this._touchDOM.root.remove(); }
    const root = el('div', { id: 'touchRoot', class: 'touch-root' });
    container.append(root);
    const dom = { root, joys: {}, btns: {} };
    this._touchDOM = dom;
    const layout = () => Object.assign({}, TOUCH_DEFAULTS, this.s.touchLayout || {});
    const L = layout();
    const sc = this.s.touchScale || 1;
    const mkJoy = (id, label) => {
      const base = el('div', { class: 'joy', 'data-id': id });
      const knob = el('div', { class: 'joy-knob' });
      const lab = el('div', { class: 'joy-label', text: label });
      base.append(knob, lab);
      root.append(base);
      dom.joys[id] = { base, knob, pid: null, cx: 0, cy: 0 };
      this._attachJoy(id, dom.joys[id]);
      return base;
    };
    mkJoy('joyL', 'РУХ'); mkJoy('joyR', 'КУРС/ВИСОТА');
    const mkBtn = (id, text, title, onDown, onUp, cls = '') => {
      const b = el('button', { class: 'tbtn ' + cls, 'data-id': id, title, type: 'button' }, text);
      root.append(b);
      dom.btns[id] = b;
      const down = (e) => { if (this.touchEdit) return; e.preventDefault(); b.classList.add('on'); onDown && onDown(); };
      const up = (e) => { if (this.touchEdit) return; e.preventDefault(); b.classList.remove('on'); onUp && onUp(); };
      b.addEventListener('pointerdown', down);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('pointerleave', up);
      b.addEventListener('contextmenu', (e) => e.preventDefault());
      return b;
    };
    mkBtn('btnUp', '▲', 'Вгору', () => { this.touch.up = true; }, () => { this.touch.up = false; }, 'big');
    mkBtn('btnDown', '▼', 'Вниз', () => { this.touch.down = true; }, () => { this.touch.down = false; }, 'big');
    mkBtn('btnBoost', '⚡', 'Прискорення', () => { this.touch.boost = true; }, () => { this.touch.boost = false; });
    mkBtn('btnBrake', '■', 'Гальмо', () => { this.touch.brake = true; }, () => { this.touch.brake = false; });
    mkBtn('btnCam', '🎥', 'Камера', () => this._fire('camera'), null);
    mkBtn('btnPulse', '◎', 'Імпульс', () => this._fire('pulse'), null);
    mkBtn('btnMode', 'A/M', 'Режим польоту', () => this._fire('flightMode'), null, 'small');
    mkBtn('btnMenu', '☰', 'Меню', () => this._fire('menu'), null, 'small');
    this.applyTouchLayout();
    // свайп по вільній ділянці — огляд камерою (у free-режимі та для нахилу підвісу)
    const lookArea = el('div', { class: 'touch-look' });
    root.prepend(lookArea);
    let lp = null, lx = 0, ly = 0;
    lookArea.addEventListener('pointerdown', (e) => { if (this.touchEdit) return; lp = e.pointerId; lx = e.clientX; ly = e.clientY; lookArea.setPointerCapture(e.pointerId); });
    lookArea.addEventListener('pointermove', (e) => { if (e.pointerId !== lp) return; this.look.dx += (e.clientX - lx) * 0.9; this.look.dy += (e.clientY - ly) * 0.9; lx = e.clientX; ly = e.clientY; });
    const end = (e) => { if (e.pointerId === lp) lp = null; };
    lookArea.addEventListener('pointerup', end); lookArea.addEventListener('pointercancel', end);
    root.style.display = 'none';
    dom.scaleVar = sc;
  }

  applyTouchLayout() {
    const dom = this._touchDOM; if (!dom) return;
    const L = Object.assign({}, TOUCH_DEFAULTS, this.s.touchLayout || {});
    const sc = this.s.touchScale || 1;
    dom.root.style.setProperty('--tscale', sc);
    for (const id in dom.joys) { const p = L[id]; const e = dom.joys[id].base; e.style.left = p.x * 100 + '%'; e.style.top = p.y * 100 + '%'; }
    for (const id in dom.btns) { const p = L[id]; if (!p) continue; const e = dom.btns[id]; e.style.left = p.x * 100 + '%'; e.style.top = p.y * 100 + '%'; }
  }

  _attachJoy(id, j) {
    const R = () => j.base.getBoundingClientRect().width / 2;
    const move = (e) => {
      if (e.pointerId !== j.pid) return;
      const r = j.base.getBoundingClientRect();
      const rad = r.width / 2;
      let dx = e.clientX - (r.left + rad), dy = e.clientY - (r.top + rad);
      const l = Math.hypot(dx, dy), m = rad * 0.9;
      if (l > m) { dx = dx / l * m; dy = dy / l * m; }
      j.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      const nx = dx / m, ny = dy / m;
      const sh = (v) => Math.sign(v) * Math.pow(Math.abs(v), 1.3);
      if (id === 'joyL') { this.touch.lx = sh(nx); this.touch.ly = sh(ny); }
      else { this.touch.rx = sh(nx); this.touch.ry = sh(ny); }
    };
    const end = (e) => {
      if (e.pointerId !== j.pid) return;
      j.pid = null;
      j.knob.style.transform = 'translate(0,0)';
      if (id === 'joyL') { this.touch.lx = 0; this.touch.ly = 0; } else { this.touch.rx = 0; this.touch.ry = 0; }
    };
    j.base.addEventListener('pointerdown', (e) => {
      if (this.touchEdit) return;
      e.preventDefault();
      j.pid = e.pointerId; j.base.setPointerCapture(e.pointerId); move(e);
    });
    j.base.addEventListener('pointermove', move);
    j.base.addEventListener('pointerup', end);
    j.base.addEventListener('pointercancel', end);
    void R;
  }

  _resetTouch() {
    this.touch.lx = this.touch.ly = this.touch.rx = this.touch.ry = 0;
    this.touch.up = this.touch.down = this.touch.boost = this.touch.brake = false;
    if (this._touchDOM) {
      for (const id in this._touchDOM.joys) this._touchDOM.joys[id].knob.style.transform = 'translate(0,0)';
      for (const id in this._touchDOM.btns) this._touchDOM.btns[id].classList.remove('on');
    }
  }

  // Режим редагування розташування кнопок
  startTouchEdit(onDone) {
    const dom = this._touchDOM; if (!dom) return;
    this.touchEdit = true;
    dom.root.style.display = 'block';
    dom.root.classList.add('editing');
    const bar = el('div', { class: 'touch-edit-bar' },
      el('span', { text: 'Перетягуйте кнопки та джойстики. ' }),
      el('button', { class: 'btn small', type: 'button', text: 'Скинути', onclick: () => { this.s.touchLayout = {}; this.applyTouchLayout(); } }),
      el('button', { class: 'btn small primary', type: 'button', text: 'Готово', onclick: () => finish() }));
    dom.root.append(bar);
    const items = [...Object.entries(dom.joys).map(([id, v]) => [id, v.base]), ...Object.entries(dom.btns)];
    const cleanups = [];
    for (const [id, node] of items) {
      let drag = null;
      const down = (e) => { drag = e.pointerId; node.setPointerCapture(e.pointerId); e.preventDefault(); node.classList.add('drag'); };
      const mv = (e) => {
        if (e.pointerId !== drag) return;
        const rr = dom.root.getBoundingClientRect();
        const fx = clamp((e.clientX - rr.left) / rr.width, 0.03, 0.97), fy = clamp((e.clientY - rr.top) / rr.height, 0.05, 0.95);
        this.s.touchLayout = this.s.touchLayout || {};
        this.s.touchLayout[id] = { x: +fx.toFixed(3), y: +fy.toFixed(3) };
        node.style.left = fx * 100 + '%'; node.style.top = fy * 100 + '%';
      };
      const up = (e) => { if (e.pointerId === drag) { drag = null; node.classList.remove('drag'); } };
      node.addEventListener('pointerdown', down); node.addEventListener('pointermove', mv); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
      cleanups.push(() => { node.removeEventListener('pointerdown', down); node.removeEventListener('pointermove', mv); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up); });
    }
    const finish = () => {
      this.touchEdit = false;
      dom.root.classList.remove('editing');
      bar.remove();
      cleanups.forEach((f) => f());
      dom.root.style.display = this.enabled ? 'block' : 'none';
      onDone && onDone();
    };
  }
}
