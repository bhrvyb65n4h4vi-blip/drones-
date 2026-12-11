// Ігровий HUD: швидкість, висота, компас, мінікарта, чат, список гравців, повідомлення
import * as THREE from 'three';
import { MAP, TEAMS, DRONES } from './config.js';
import { heightAt, surfaceColor, slopeAt, LM } from './heightmap.js';
import { el, clamp, DEG, fmtTime, wrapAngle, smoothstep } from './util.js';
import { CAM_LABELS } from './camera.js';

const DIRS = [['Пн', 0], ['Сх', 90], ['Пд', 180], ['Зх', 270]];

// Карта-оверв'ю: колір поверхні + рельєфне затінення
export function buildMapImage(size = 384, onProgress) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(size, size);
  const step = MAP.size / size;
  const rgb = [0, 0, 0];
  const hs = new Float32Array((size + 2) * (size + 2));
  for (let j = -1; j <= size; j++) for (let i = -1; i <= size; i++) hs[(j + 1) * (size + 2) + i + 1] = heightAt(-MAP.half + (i + 0.5) * step, -MAP.half + (j + 0.5) * step);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = -MAP.half + (i + 0.5) * step, z = -MAP.half + (j + 0.5) * step;
      const h = hs[(j + 1) * (size + 2) + i + 1];
      const dx = hs[(j + 1) * (size + 2) + i + 2] - hs[(j + 1) * (size + 2) + i];
      const dz = hs[(j + 2) * (size + 2) + i + 1] - hs[j * (size + 2) + i + 1];
      const slope = Math.hypot(dx, dz) / (2 * step);
      let r, g, b;
      if (h < 0) { const t = clamp(-h / 14, 0, 1); r = 0.16 - 0.08 * t; g = 0.38 - 0.12 * t; b = 0.56 - 0.12 * t; }
      else { surfaceColor(x, z, h, slope, rgb); r = rgb[0]; g = rgb[1]; b = rgb[2]; }
      // освітлення з північного заходу
      const sh = clamp(1 + (-dx * 0.7 - dz * 0.7) / (2 * step) * 0.9, 0.55, 1.4);
      const k = (j * size + i) * 4;
      img.data[k] = clamp(r * sh * 255, 0, 255); img.data[k + 1] = clamp(g * sh * 255, 0, 255); img.data[k + 2] = clamp(b * sh * 255, 0, 255); img.data[k + 3] = 255;
    }
    if (onProgress && j % 32 === 0) onProgress(j / size);
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

export class Hud {
  constructor(root, settings) {
    this.root = root; this.s = settings;
    this.visible = false; this.hidden = false;
    this.mapImg = null;
    this.mapZoom = 450;
    this.fpsAvg = 60; this._fpsT = 0; this._fpsN = 0; this.fps = 60;
    this.toasts = [];
    this.waypoints = [];
    this.build();
    this._t = 0;
    this.chatOpen = false;
    this.bannerTimer = null;
    this.damage = 0;
    this._v = new THREE.Vector3();
  }

  build() {
    const r = this.root; r.innerHTML = '';
    const mk = (cls, tag = 'div', props = {}) => el(tag, Object.assign({ class: cls }, props));
    // верх
    this.compassCv = mk('hud-compass', 'canvas', { width: 520, height: 56 });
    this.objective = mk('panel hud-objective'); this.objective.style.display = 'none';
    this.mapWrap = mk('panel hud-map');
    this.mapCv = mk('', 'canvas', { width: 360, height: 360 });
    this.mapInfo = mk('hud-mapinfo');
    this.mapWrap.append(this.mapCv, this.mapInfo);
    this.netBox = mk('panel hud-net');
    this.netDot = mk('dot'); this.netText = mk('', 'span');
    this.netBox.append(this.netDot, this.netText);
    this.fpsEl = mk('hud-fps');
    // телеметрія
    this.tele = mk('panel hud-tele');
    this.teleSpeed = mk('big'); this.teleAlt = mk('mid'); this.teleV = mk('small'); this.teleMode = mk('small mode');
    this.adi = mk('adi', 'canvas', { width: 120, height: 120 });
    this.tele.append(this.adi, el('div', { class: 'tele-col' },
      el('div', { class: 'row' }, this.teleSpeed, el('span', { class: 'unit', text: 'км/год' })),
      el('div', { class: 'row' }, this.teleAlt, el('span', { class: 'unit', text: 'м AGL' })),
      this.teleV, this.teleMode));
    // стан
    this.bars = mk('hud-bars');
    this.hpBar = mk('bar hp'); this.hpFill = mk('fill'); this.hpBar.append(this.hpFill, el('span', { class: 'lbl', text: 'ЦІЛІСНІСТЬ' }));
    this.boostBar = mk('bar boost'); this.boostFill = mk('fill'); this.boostBar.append(this.boostFill, el('span', { class: 'lbl', text: 'ПРИСКОРЕННЯ' }));
    this.bars.append(this.hpBar, this.boostBar);
    this.camLabel = mk('hud-cam');
    // повідомлення
    this.toastBox = mk('hud-toasts');
    this.bannerEl = mk('hud-banner'); this.bannerT = mk('t'); this.bannerS = mk('s'); this.bannerEl.append(this.bannerT, this.bannerS);
    this.overlay = mk('hud-overlay', 'canvas');
    this.fxOver = mk('hud-fx');
    // чат
    this.chat = mk('hud-chat');
    this.chatLog = mk('log');
    this.chatForm = el('form', { class: 'chat-form', autocomplete: 'off' });
    this.chatInput = el('input', { type: 'text', maxlength: 160, placeholder: 'Повідомлення… (Enter — надіслати, Esc — закрити)' });
    this.chatForm.append(this.chatInput);
    this.chat.append(this.chatLog, this.chatForm);
    // список гравців
    this.plist = mk('panel hud-plist');
    // результати
    this.results = mk('panel hud-results');
    this.results.style.display = 'none';
    // підказка керування (перші секунди)
    this.hint = mk('hud-hint');
    r.append(this.overlay, this.fxOver, this.compassCv, this.objective, this.mapWrap, this.netBox, this.fpsEl, this.tele, this.bars, this.camLabel,
      this.toastBox, this.bannerEl, this.chat, this.plist, this.results, this.hint);
    this.cctx = this.compassCv.getContext('2d'); this.mctx = this.mapCv.getContext('2d'); this.octx = this.overlay.getContext('2d'); this.actx = this.adi.getContext('2d');
    this.chatForm.style.display = 'none';
    this.chatMsgs = [];
  }

  setMapImage(cv) { this.mapImg = cv; }
  show(v) { this.visible = v; this.root.style.display = v ? 'block' : 'none'; }
  toggleHidden() { this.hidden = !this.hidden; this.root.classList.toggle('minimal', this.hidden); }
  applySettings() {
    this.mapWrap.style.display = this.s.hud.minimap ? 'block' : 'none';
    this.fpsEl.style.display = this.s.hud.fps ? 'block' : 'none';
  }
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.overlay.width = Math.floor(window.innerWidth * dpr); this.overlay.height = Math.floor(window.innerHeight * dpr);
    this.overlay.style.width = '100%'; this.overlay.style.height = '100%';
    this.dpr = dpr;
  }

  // ── Повідомлення ──
  toast(text, kind = 'info', ms = 4200) {
    const t = el('div', { class: 'toast ' + kind, text });
    this.toastBox.prepend(t);
    while (this.toastBox.children.length > 5) this.toastBox.lastChild.remove();
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms);
  }
  banner(title, sub = '', ms = 2200) {
    this.bannerT.textContent = title; this.bannerS.textContent = sub;
    this.bannerEl.classList.remove('show'); void this.bannerEl.offsetWidth; this.bannerEl.classList.add('show');
    clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => this.bannerEl.classList.remove('show'), ms);
  }
  setObjective(title, rows, actions) {
    const o = this.objective;
    if (!title) { o.style.display = 'none'; return; }
    o.style.display = 'block';
    const key = title + JSON.stringify(rows) + (actions ? actions.map((a) => a.label).join('|') : '');
    if (key === this._objKey) return;
    this._objKey = key;
    o.innerHTML = '';
    o.append(el('div', { class: 'ot', text: title }));
    for (const r of rows || []) {
      const row = el('div', { class: 'or' + (r.wide ? ' wide' : '') });
      if (r.k) row.append(el('span', { class: 'k', text: r.k }));
      const v = el('span', { class: 'v' }); if (r.html) v.innerHTML = r.html; else v.textContent = r.v;
      row.append(v); o.append(row);
    }
    if (actions && actions.length) {
      const bar = el('div', { class: 'oa' });
      for (const a of actions) bar.append(el('button', { class: 'btn small', type: 'button', text: a.label, onclick: (e) => { e.preventDefault(); a.fn(); } }));
      o.append(bar);
    }
  }
  clearObjective() { this.objective.style.display = 'none'; this._objKey = ''; }
  showResults(title, head, rows, buttons = []) {
    const r = this.results; r.innerHTML = ''; r.style.display = 'block';
    r.append(el('h2', { text: title }));
    const t = el('table', {}, el('thead', {}, el('tr', {}, head.map((h) => el('th', { text: h })))));
    const tb = el('tbody');
    for (const row of rows) tb.append(el('tr', { class: row.hl ? 'me' : '' }, row.cells.map((c) => el('td', { text: c }))));
    t.append(tb); r.append(t);
    const bar = el('div', { class: 'ra' });
    for (const b of buttons) bar.append(el('button', { class: 'btn primary', type: 'button', text: b.label, onclick: () => { this.hideResults(); b.fn(); } }));
    bar.append(el('button', { class: 'btn', type: 'button', text: 'Закрити', onclick: () => this.hideResults() }));
    r.append(bar);
    if (this.onResultsShown) this.onResultsShown();
  }
  hideResults() { this.results.style.display = 'none'; }
  hint_(text, ms = 6000) { this.hint.textContent = text; this.hint.classList.add('show'); clearTimeout(this._hintT); this._hintT = setTimeout(() => this.hint.classList.remove('show'), ms); }
  flashDamage(a = 1) { this.damage = Math.min(1, this.damage + a); }

  // ── Чат ──
  addChat(name, text, color, sys = false) {
    const line = el('div', { class: 'cl' + (sys ? ' sys' : '') });
    if (!sys) line.append(el('b', { text: name + ': ', style: { color } }));
    line.append(el('span', { text }));
    this.chatLog.append(line);
    while (this.chatLog.children.length > 40) this.chatLog.firstChild.remove();
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
    this.chatMsgs.push({ el: line, t: performance.now() });
    this.chat.classList.add('active');
    clearTimeout(this._chatT);
    this._chatT = setTimeout(() => { if (!this.chatOpen) this.chat.classList.remove('active'); }, 9000);
  }
  openChat(v) {
    this.chatOpen = v;
    this.chat.classList.toggle('open', v);
    this.chatForm.style.display = v ? 'flex' : 'none';
    if (v) { this.chat.classList.add('active'); this.chatInput.value = ''; setTimeout(() => this.chatInput.focus(), 20); }
    else { this.chatInput.blur(); setTimeout(() => { if (!this.chatOpen) this.chat.classList.remove('active'); }, 6000); }
  }

  // ── Список гравців ──
  updatePlayers(list, selfId, visible) {
    this.plist.style.display = visible ? 'block' : 'none';
    if (!visible) return;
    const t = el('table', {}, el('thead', {}, el('tr', {}, ['', 'Пілот', 'Дрон', 'Очки', 'Пінг'].map((h) => el('th', { text: h })))));
    const tb = el('tbody');
    for (const p of list) {
      const team = TEAMS[p.team] || TEAMS[0];
      tb.append(el('tr', { class: p.id === selfId ? 'me' : '' },
        el('td', {}, el('span', { class: 'tdot', style: { background: team.color } })),
        el('td', { text: p.name + (p.host ? ' ★' : '') + (p.bot ? ' (бот)' : '') }),
        el('td', { text: (DRONES[p.drone] || {}).name || '—' }),
        el('td', { text: String(Math.round(p.score || 0)) }),
        el('td', { text: p.id === selfId ? '—' : (p.rtt ? p.rtt + ' мс' : '—') })));
    }
    t.append(tb);
    this.plist.innerHTML = ''; this.plist.append(el('h3', { text: 'ГРАВЦІ В КІМНАТІ (' + list.length + ')' }), t);
  }

  // ── Мережа ──
  setNet(status, ping, extra) {
    const map = { offline: ['', 'Офлайн'], signaling: ['warn', 'Підключення до сервера…'], connecting: ['warn', 'Підключення до хоста…'], connected: ['ok', 'Онлайн'], reconnecting: ['err', 'Перепідключення…'], error: ['err', 'Помилка мережі'] };
    const [cls, txt] = map[status] || map.offline;
    this.netDot.className = 'dot ' + cls;
    let label = txt;
    if (status === 'connected' && extra) label += ' · ' + extra;
    if (status === 'connected' && ping > 0) label += ' · ' + Math.round(ping) + ' мс';
    this.netText.textContent = label;
    this.netBox.style.display = status === 'offline' ? 'none' : 'flex';
    if (status === 'connected' && ping > 0) this.netDot.className = 'dot ' + (ping < 120 ? 'ok' : ping < 250 ? 'warn' : 'err');
  }

  // ── Щокадрове оновлення ──
  update(dt, st) {
    // FPS
    this._fpsT += dt; this._fpsN++;
    if (this._fpsT >= 0.5) { this.fps = this._fpsN / this._fpsT; this._fpsT = 0; this._fpsN = 0; if (this.s.hud.fps) this.fpsEl.textContent = Math.round(this.fps) + ' FPS'; }
    this.damage = Math.max(0, this.damage - dt * 1.4);
    this.fxOver.style.setProperty('--dmg', this.damage.toFixed(2));
    this.fxOver.classList.toggle('lowhp', st.hpFrac < 0.3 && st.alive);
    this.fxOver.classList.toggle('stun', st.stun > 0);
    this.fxOver.classList.toggle('dead', !st.alive);
    this._t += dt;
    if (this._t < 0.05) { this._overlay(st); return; }   // ≈20 Гц для DOM/полотен
    this._t = 0;
    this.teleSpeed.textContent = Math.round(st.speed * 3.6);
    this.teleAlt.textContent = Math.round(st.agl);
    const vs = st.vspeed;
    this.teleV.textContent = `В ${vs >= 0 ? '▲' : '▼'} ${Math.abs(vs).toFixed(1)} м/с · MSL ${Math.round(st.alt)} м`;
    this.teleMode.textContent = (st.flightMode === 'acro' ? 'ACRO (ручний)' : 'ANGLE (стабілізація)') + (st.boost ? ' · ⚡' : '');
    this.hpFill.style.width = Math.round(st.hpFrac * 100) + '%';
    this.hpFill.style.background = st.hpFrac > 0.5 ? '' : st.hpFrac > 0.25 ? '#d29922' : '#f85149';
    this.boostFill.style.width = Math.round(st.boostE * 100) + '%';
    this.camLabel.textContent = '🎥 ' + (CAM_LABELS[st.camMode] || st.camMode) + '  ·  ' + st.droneName + (st.alive ? '' : '  ·  ПАДІННЯ');
    this._compass(st);
    this._adi(st);
    this._minimap(st);
    this._overlay(st);
  }

  _compass(st) {
    const c = this.cctx, W = this.compassCv.width, H = this.compassCv.height;
    c.clearRect(0, 0, W, H);
    const hd = st.heading; // градуси 0..360, 0=Пн
    const ppd = 5; // пікселів на градус
    c.font = '600 15px "Segoe UI", system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = 'rgba(8,14,26,0.55)'; c.fillRect(0, 14, W, 34);
    c.strokeStyle = 'rgba(88,166,255,0.35)'; c.strokeRect(0.5, 14.5, W - 1, 33);
    for (let d = -52; d <= 52; d++) {
      const a = Math.round(hd) + d;
      const x = W / 2 + (a - hd) * ppd;
      const ang = ((a % 360) + 360) % 360;
      if (ang % 10 === 0) {
        const card = DIRS.find((q) => q[1] === ang);
        c.strokeStyle = card ? '#ffd500' : 'rgba(220,230,245,0.8)';
        c.beginPath(); c.moveTo(x, 14); c.lineTo(x, card ? 30 : ang % 30 === 0 ? 27 : 23); c.stroke();
        if (card) { c.fillStyle = '#ffd500'; c.fillText(card[0], x, 39); }
        else if (ang % 30 === 0) { c.fillStyle = 'rgba(220,230,245,0.85)'; c.font = '600 11px "Segoe UI", system-ui'; c.fillText(String(ang / 10).padStart(2, '0'), x, 39); c.font = '600 15px "Segoe UI", system-ui'; }
      } else if (ang % 5 === 0) { c.strokeStyle = 'rgba(220,230,245,0.45)'; c.beginPath(); c.moveTo(x, 14); c.lineTo(x, 20); c.stroke(); }
    }
    c.fillStyle = '#58a6ff'; c.beginPath(); c.moveTo(W / 2 - 7, 3); c.lineTo(W / 2 + 7, 3); c.lineTo(W / 2, 14); c.closePath(); c.fill();
    c.fillStyle = '#fff'; c.font = '700 13px "Segoe UI", system-ui'; c.fillText(String(Math.round(hd) % 360).padStart(3, '0') + '°', W / 2, 55 - 2);
  }

  _adi(st) {
    const c = this.actx, W = 120, H = 120, R = 54;
    c.clearRect(0, 0, W, H);
    c.save(); c.translate(W / 2, H / 2);
    c.beginPath(); c.arc(0, 0, R, 0, 6.283); c.clip();
    c.rotate(-st.roll);
    const off = clamp(st.pitch / (Math.PI / 3), -1.2, 1.2) * R;
    c.fillStyle = '#2f6fb5'; c.fillRect(-R * 2, -R * 2 + off, R * 4, R * 2);
    c.fillStyle = '#7a5a34'; c.fillRect(-R * 2, off, R * 4, R * 2);
    c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.moveTo(-R, off); c.lineTo(R, off); c.stroke();
    c.lineWidth = 1; c.strokeStyle = 'rgba(255,255,255,0.6)';
    for (let i = -2; i <= 2; i++) { if (!i) continue; const y = off + i * R * 0.3; c.beginPath(); c.moveTo(-(i % 2 ? 9 : 16), y); c.lineTo(i % 2 ? 9 : 16, y); c.stroke(); }
    c.restore();
    c.save(); c.translate(W / 2, H / 2);
    c.strokeStyle = '#ffd500'; c.lineWidth = 2.5; c.beginPath(); c.moveTo(-20, 0); c.lineTo(-7, 0); c.moveTo(7, 0); c.lineTo(20, 0); c.moveTo(0, -3); c.lineTo(0, 3); c.stroke();
    c.strokeStyle = 'rgba(88,166,255,0.8)'; c.lineWidth = 2; c.beginPath(); c.arc(0, 0, R, 0, 6.283); c.stroke();
    c.restore();
  }

  _minimap(st) {
    const c = this.mctx, S = this.mapCv.width;
    c.clearRect(0, 0, S, S);
    c.save();
    c.beginPath(); c.arc(S / 2, S / 2, S / 2 - 3, 0, 6.283); c.clip();
    const rot = this.s.hud.minimapRotate;
    const zoom = this.mapZoom;
    const scale = S / (zoom * 2);        // пікс/м
    c.translate(S / 2, S / 2);
    if (rot) c.rotate(st.yaw - Math.PI);
    if (this.mapImg) {
      const k = this.mapImg.width / MAP.size;      // пікселів зображення на метр
      const sw = zoom * 2 * k;
      c.imageSmoothingEnabled = true;
      c.drawImage(this.mapImg, (st.pos.x + MAP.half) * k - sw / 2, (st.pos.z + MAP.half) * k - sw / 2, sw, sw, -S / 2, -S / 2, S, S);
    } else { c.fillStyle = '#10202e'; c.fillRect(-S / 2, -S / 2, S, S); }
    const toMap = (x, z) => [(x - st.pos.x) * scale, (z - st.pos.z) * scale];
    // орієнтири режиму
    for (const m of st.markers || []) {
      const [mx, mz] = toMap(m.x, m.z);
      if (Math.abs(mx) > S && Math.abs(mz) > S) continue;
      c.fillStyle = m.color; c.strokeStyle = m.color;
      if (m.ring) { c.lineWidth = 2; c.beginPath(); c.arc(mx, mz, (m.rm ? m.rm * scale : m.r * 2.4), 0, 6.283); c.globalAlpha = 0.35; c.fill(); c.globalAlpha = 1; c.stroke(); }
      else { c.beginPath(); c.arc(mx, mz, m.r + 1, 0, 6.283); c.fill(); }
      if (m.label) { c.save(); c.translate(mx, mz); if (rot) c.rotate(Math.PI - st.yaw); c.fillStyle = '#fff'; c.strokeStyle = 'rgba(0,0,0,0.75)'; c.lineWidth = 4; c.font = '700 22px "Segoe UI", system-ui'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.strokeText(m.label, 0, 0); c.fillText(m.label, 0, 0); c.restore(); }
    }
    // інші гравці
    for (const p of st.others || []) {
      const [mx, mz] = toMap(p.pos.x, p.pos.z);
      const team = TEAMS[p.team] || TEAMS[0];
      c.fillStyle = team.color; c.strokeStyle = '#000'; c.lineWidth = 2;
      c.beginPath(); c.arc(mx, mz, 7, 0, 6.283); c.fill(); c.stroke();
    }
    c.restore();
    // власний значок
    c.save(); c.translate(S / 2, S / 2);
    if (!rot) c.rotate(-st.yaw);
    else c.rotate(Math.PI);
    c.fillStyle = '#ffd500'; c.strokeStyle = '#000'; c.lineWidth = 2.5;
    c.beginPath(); c.moveTo(0, 14); c.lineTo(-10, -10); c.lineTo(0, -5); c.lineTo(10, -10); c.closePath(); c.fill(); c.stroke();
    c.restore();
    // рамка, Пн
    c.strokeStyle = 'rgba(88,166,255,0.8)'; c.lineWidth = 4; c.beginPath(); c.arc(S / 2, S / 2, S / 2 - 3, 0, 6.283); c.stroke();
    const nax = rot ? -Math.sin(st.yaw) : 0, nay = rot ? Math.cos(st.yaw) : -1;
    const nx = S / 2 + nax * (S / 2 - 24), ny = S / 2 + nay * (S / 2 - 24);
    c.fillStyle = '#ff6b6b'; c.font = '700 22px "Segoe UI", system-ui'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('Пн', nx, ny);
    this.mapInfo.textContent = `X ${Math.round(st.pos.x)}  Z ${Math.round(st.pos.z)}`;
  }

  // 3D-вказівники: вейпоінти
  _overlay(st) {
    const c = this.octx, W = this.overlay.width, H = this.overlay.height;
    c.clearRect(0, 0, W, H);
    const d = this.dpr || 1;
    const cam = st.camera;
    // приціл у FPV
    if (st.camMode === 'fpv' && st.alive && !this.hidden) {
      c.strokeStyle = 'rgba(255,255,255,0.65)'; c.lineWidth = 1.6 * d;
      const cx = W / 2, cy = H / 2, r = 14 * d;
      c.beginPath(); c.moveTo(cx - r * 1.6, cy); c.lineTo(cx - r * 0.5, cy); c.moveTo(cx + r * 0.5, cy); c.lineTo(cx + r * 1.6, cy); c.moveTo(cx, cy - r * 1.6); c.lineTo(cx, cy - r * 0.5); c.moveTo(cx, cy + r * 0.5); c.lineTo(cx, cy + r * 1.6); c.stroke();
    }
    if (!cam) return;
    const wps = st.waypoints || [];
    c.font = `600 ${13 * d}px "Segoe UI", system-ui, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (const wp of wps) {
      const v = this._v.copy(wp.pos).project(cam);
      const dist = cam.position.distanceTo(wp.pos);
      let behind = v.z > 1;
      let sx = (v.x * 0.5 + 0.5) * W, sy = (-v.y * 0.5 + 0.5) * H;
      if (behind) { sx = W - sx; sy = H - sy; }
      const m = 46 * d;
      let off = behind || sx < m || sx > W - m || sy < m || sy > H - m;
      if (off) {
        const cx = W / 2, cy = H / 2;
        let dx = sx - cx, dy = sy - cy; if (behind) { dx = -dx; dy = -dy; }
        const k = Math.min((cx - m) / Math.abs(dx || 1e-3), (cy - m) / Math.abs(dy || 1e-3));
        sx = cx + dx * k; sy = cy + dy * k;
        const a = Math.atan2(dy, dx);
        c.save(); c.translate(sx, sy); c.rotate(a);
        c.fillStyle = wp.color; c.globalAlpha = 0.9; c.beginPath(); c.moveTo(14 * d, 0); c.lineTo(-8 * d, -9 * d); c.lineTo(-8 * d, 9 * d); c.closePath(); c.fill(); c.restore();
        c.globalAlpha = 1;
      } else {
        const s = (wp.small ? 7 : 11) * d;
        c.strokeStyle = wp.color; c.fillStyle = wp.color; c.lineWidth = 2.5 * d;
        c.beginPath(); c.moveTo(sx, sy - s); c.lineTo(sx + s, sy); c.lineTo(sx, sy + s); c.lineTo(sx - s, sy); c.closePath(); c.stroke();
      }
      if (!wp.small) {
        c.strokeStyle = 'rgba(0,0,0,0.7)'; c.lineWidth = 4 * d; c.fillStyle = '#fff';
        const lab = (wp.label ? wp.label + ' · ' : '') + (dist > 999 ? (dist / 1000).toFixed(1) + ' км' : Math.round(dist) + ' м');
        const ty = sy + (off ? 22 * d : 24 * d);
        c.strokeText(lab, sx, ty); c.fillText(lab, sx, ty);
      }
    }
  }

  // Велика карта
  drawBigMap(cv, st) {
    const ctx = cv.getContext('2d'), S = cv.width;
    ctx.clearRect(0, 0, S, S);
    if (this.mapImg) ctx.drawImage(this.mapImg, 0, 0, S, S);
    const k = S / MAP.size;
    const P = (x, z) => [(x + MAP.half) * k, (z + MAP.half) * k];
    ctx.font = `600 ${Math.round(S / 40)}px "Segoe UI", system-ui`; ctx.textAlign = 'center';
    const labels = [LM.base, LM.city, LM.villageA, LM.villageB, LM.villageC, LM.industry, LM.airfield, LM.lake, LM.mountain, LM.windfarm];
    for (const l of labels) {
      const [x, y] = P(l.x, l.z);
      ctx.fillStyle = '#fff'; ctx.strokeStyle = 'rgba(0,0,0,0.75)'; ctx.lineWidth = 4;
      ctx.strokeText(l.name, x, y); ctx.fillText(l.name, x, y);
    }
    for (const m of st.markers || []) { const [x, y] = P(m.x, m.z); ctx.fillStyle = m.color; ctx.beginPath(); ctx.arc(x, y, m.ring ? S / 60 : S / 150, 0, 6.283); ctx.fill(); }
    for (const p of st.others || []) { const [x, y] = P(p.pos.x, p.pos.z); ctx.fillStyle = (TEAMS[p.team] || TEAMS[0]).color; ctx.strokeStyle = '#000'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, S / 110, 0, 6.283); ctx.fill(); ctx.stroke(); }
    const [px, py] = P(st.pos.x, st.pos.z);
    ctx.save(); ctx.translate(px, py); ctx.rotate(-st.yaw + Math.PI); ctx.fillStyle = '#ffd500'; ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
    const q = S / 45; ctx.beginPath(); ctx.moveTo(0, q); ctx.lineTo(-q * 0.7, -q * 0.7); ctx.lineTo(0, -q * 0.3); ctx.lineTo(q * 0.7, -q * 0.7); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
  }
}
void fmtTime; void wrapAngle; void smoothstep; void slopeAt; void DEG;
