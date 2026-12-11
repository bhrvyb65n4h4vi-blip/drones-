// Меню, екрани налаштувань, вибір дрона, мультиплеєр, пауза
import * as THREE from 'three';
import { ACTIONS, DRONES, DRONE_ORDER, SKINS, QUALITY, WEATHER, TIME_PRESETS, TEAMS, DEFAULT_SETTINGS, VERSION } from './config.js';
import { MODE_INFO } from './modes.js';
import { createDroneModel, animateDrone } from './drones.js';
import { el, clamp, sanitizeName } from './util.js';
import { MAX_PLAYERS } from './network.js';

const KEY_NAMES = { Space: 'Пробіл', ShiftLeft: 'Shift ліва', ShiftRight: 'Shift права', ControlLeft: 'Ctrl ліва', ControlRight: 'Ctrl права', AltLeft: 'Alt ліва', AltRight: 'Alt права', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: 'Enter', Tab: 'Tab', Backquote: '`', Escape: 'Esc', Backspace: 'Backspace' };
export function keyLabel(code) {
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code;
}

const TRYZUB = `<svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true"><g fill="none" stroke="#ffd500" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="M32 6v46"/><path d="M14 10v20q0 14 18 16"/><path d="M50 10v20q0 14-18 16"/><path d="M22 56h20"/></g><g fill="#ffd500"><path d="M32 4l-5 10 5-2 5 2z"/><path d="M14 6l-5 11h10z"/><path d="M50 6l-5 11h10z"/></g></svg>`;

export class UI {
  constructor(game, root) {
    this.g = game; this.root = root;
    this.screens = {};
    this.current = null;
    this.stack = [];
    this.pauseOpen = false;
    this.bigMapOpen = false;
    this.preview = null;
    this.noticeT = null;
    this.build();
    this.bindSounds();
  }

  // ═════ Базові ═════
  bindSounds() {
    let lastHover = 0;
    this.root.addEventListener('pointerover', (e) => {
      const b = e.target.closest && e.target.closest('button,.card,.swatch,.row-btn');
      if (b && performance.now() - lastHover > 60) { lastHover = performance.now(); this.g.audio.hover(); }
    });
    this.root.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('button,.card,.swatch');
      if (b) this.g.audio.click();
    });
  }

  isOpen() { return this.current !== null || this.pauseOpen || this.bigMapOpen; }

  mk(id, cls = '') {
    const s = el('section', { class: 'screen ' + cls, id: 'scr-' + id });
    s.style.display = 'none';
    this.root.append(s);
    this.screens[id] = s;
    return s;
  }

  show(id, push = false) {
    if (push && this.current) this.stack.push(this.current);
    for (const k in this.screens) this.screens[k].style.display = 'none';
    this.leavePreview();
    this.current = id;
    const s = this.screens[id];
    s.style.display = 'flex';
    this.root.classList.toggle('in-game', this.g.state === 'playing');
    this.root.style.display = 'block';
    this.pauseOpen = id === 'pause';
    const fn = this['enter_' + id]; if (fn) fn.call(this);
    this.g.input.setEnabled(false);
    if (this.g.state === 'playing') this.g.releasePointer();
    const first = s.querySelector('button, input'); if (first && !this.g.touch) first.blur && first.blur();
  }
  back() {
    const prev = this.stack.pop();
    if (prev) this.show(prev);
    else if (this.g.state === 'playing') this.openPause();
    else this.show('main');
  }
  hideAll() {
    for (const k in this.screens) this.screens[k].style.display = 'none';
    this.leavePreview();
    this.current = null; this.stack = []; this.pauseOpen = false;
    this.root.style.display = 'none';
    this.closeBigMap();
  }
  notice(msg, kind = 'info', ms = 6000) {
    if (!this.noticeEl) { this.noticeEl = el('div', { class: 'notice' }); this.root.append(this.noticeEl); }
    this.noticeEl.className = 'notice show ' + kind; this.noticeEl.textContent = msg;
    clearTimeout(this.noticeT); this.noticeT = setTimeout(() => this.noticeEl.classList.remove('show'), ms);
  }

  header(title, sub, backFn) {
    return el('div', { class: 'scr-head' },
      el('button', { class: 'btn back', type: 'button', onclick: backFn || (() => this.back()) }, '‹ Назад'),
      el('div', {}, el('h2', { text: title }), sub ? el('p', { class: 'muted', text: sub }) : null));
  }

  // ═════ Побудова всіх екранів ═════
  build() {
    this.buildMain(); this.buildModes(); this.buildMP(); this.buildDrone(); this.buildSettings(); this.buildTutorial(); this.buildAbout(); this.buildPause(); this.buildBigMap();
  }

  buildMain() {
    const s = this.mk('main', 'main');
    const g = this.g;
    s.append(
      el('div', { class: 'brand' }, el('div', { class: 'tryzub', html: TRYZUB }),
        el('h1', {}, 'UKRAINIAN', el('span', { text: 'DRONE WARS' })),
        el('p', { class: 'sub', text: '3D-симулятор українських безпілотників · мультиплеєр · відкрита карта' })),
      el('nav', { class: 'menu' },
        el('button', { class: 'btn big primary', type: 'button', onclick: () => this.show('modes', true) }, el('b', { text: 'Почати гру' }), el('small', { text: 'Вільний політ · перегони · командний бій' })),
        el('button', { class: 'btn big', type: 'button', onclick: () => this.show('mp', true) }, el('b', { text: 'Мультиплеєр' }), el('small', { text: 'Створити кімнату або приєднатися за кодом' })),
        el('button', { class: 'btn big', type: 'button', onclick: () => this.show('drone', true) }, el('b', { text: 'Вибір дрона' }), el('small', { text: 'Моделі, характеристики, забарвлення' })),
        el('button', { class: 'btn big', type: 'button', onclick: () => this.show('settings', true) }, el('b', { text: 'Налаштування' }), el('small', { text: 'Графіка, керування, звук, мережа' })),
        el('button', { class: 'btn big', type: 'button', onclick: () => this.show('tutorial', true) }, el('b', { text: 'Навчання' }), el('small', { text: 'Керування та тренувальний політ' })),
        el('button', { class: 'btn big', type: 'button', onclick: () => this.show('about', true) }, el('b', { text: 'Про гру' }), el('small', { text: 'Інформація, технології, поради' }))),
      el('div', { class: 'menu-foot' },
        el('span', { class: 'muted', text: `v${VERSION} · Three.js · PeerJS` }),
        el('button', { class: 'btn small', type: 'button', onclick: () => this.fullscreen() }, '⛶ Повний екран')));
  }
  fullscreen() {
    try { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); } catch (e) { this.notice('Повноекранний режим недоступний', 'warn'); }
  }

  // ── Режими ──
  buildModes() {
    const s = this.mk('modes');
    this.modeLaps = 2;
    const list = el('div', { class: 'cards' });
    const solo = ['free', 'race', 'team', 'training'];
    for (const id of solo) {
      const m = MODE_INFO[id];
      const card = el('div', { class: 'card', tabindex: 0 },
        el('div', { class: 'card-ic mode-' + id }),
        el('h3', { text: m.name }), el('p', { text: m.desc }),
        id === 'race' ? el('label', { class: 'inline' }, 'Кіл: ', el('select', { onchange: (e) => { this.modeLaps = +e.target.value; }, onclick: (e) => e.stopPropagation() }, [1, 2, 3, 4, 5].map((n) => el('option', { value: n, selected: n === 2 }, String(n))))) : null,
        el('button', { class: 'btn primary', type: 'button', onclick: (e) => { e.stopPropagation(); this.g.startMode(id, { laps: this.modeLaps }); } }, 'Грати'));
      card.addEventListener('click', () => this.g.startMode(id, { laps: this.modeLaps }));
      list.append(card);
    }
    this.worldBox = el('div', { class: 'panel world-box' });
    s.append(this.header('Оберіть режим', 'Одиночна гра. Для гри з друзями оберіть «Мультиплеєр».'), list, this.worldBox);
  }
  enter_modes() { this.buildWorldBox(this.worldBox); }
  buildWorldBox(box) {
    const g = this.g;
    box.innerHTML = '';
    const canEdit = !g.net.online || g.net.isHost;
    box.append(el('h4', { text: 'Світ' + (canEdit ? '' : ' (керує хост)') }));
    const t = el('div', { class: 'chips' });
    for (const p of TIME_PRESETS) t.append(el('button', { class: 'chip' + (this.timeId === p.id ? ' on' : ''), type: 'button', disabled: !canEdit, onclick: () => { this.timeId = p.id; g.setEnvironment(p.hour, null, p.speed); this.buildWorldBox(box); } }, p.label));
    const w = el('div', { class: 'chips' });
    for (const k in WEATHER) w.append(el('button', { class: 'chip' + (g.sky.weatherName === k ? ' on' : ''), type: 'button', disabled: !canEdit, onclick: () => { g.setEnvironment(null, k); this.buildWorldBox(box); } }, WEATHER[k].label));
    box.append(el('div', { class: 'row' }, el('span', { text: 'Час доби' }), t), el('div', { class: 'row' }, el('span', { text: 'Погода' }), w));
  }

  // ── Мультиплеєр ──
  buildMP() {
    const s = this.mk('mp');
    const g = this.g;
    this.mpMode = 'sandbox'; this.mpLaps = 2;
    this.mpName = el('input', { type: 'text', maxlength: 16, value: g.settings.name, placeholder: 'Ім\'я пілота', oninput: (e) => { g.settings.name = sanitizeName(e.target.value, ''); g.saveSettings(); } });
    this.mpCode = el('input', { type: 'text', maxlength: 8, placeholder: 'КОД КІМНАТИ', class: 'code', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false', oninput: (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); } });
    this.mpStatus = el('div', { class: 'mp-status' });
    const modeSel = el('select', { onchange: (e) => { this.mpMode = e.target.value; this.lapRow.style.display = this.mpMode === 'race' ? 'flex' : 'none'; } },
      ['sandbox', 'race', 'team'].map((id) => el('option', { value: id }, MODE_INFO[id].name)));
    this.lapRow = el('label', { class: 'inline', style: { display: 'none' } }, 'Кіл: ', el('select', { onchange: (e) => { this.mpLaps = +e.target.value; } }, [1, 2, 3, 4, 5].map((n) => el('option', { value: n, selected: n === 2 }, String(n)))));
    this.btnCreate = el('button', { class: 'btn primary big-b', type: 'button', onclick: () => this.doCreate() }, 'Створити кімнату');
    this.btnJoin = el('button', { class: 'btn primary big-b', type: 'button', onclick: () => this.doJoin() }, 'Приєднатися');
    s.append(this.header('Мультиплеєр', `Онлайн через PeerJS (WebRTC). До ${MAX_PLAYERS} гравців. Без власного сервера гри.`),
      el('div', { class: 'two' },
        el('div', { class: 'panel' }, el('h3', { text: 'Ваш профіль' }), el('label', { class: 'field' }, el('span', { text: 'Ім\'я пілота' }), this.mpName),
          el('p', { class: 'muted', text: 'Дрон і забарвлення обираються в розділі «Вибір дрона».' }),
          el('button', { class: 'btn', type: 'button', onclick: () => this.show('drone', true) }, 'Обрати дрон')),
        el('div', { class: 'panel' }, el('h3', { text: 'Створити кімнату' }),
          el('p', { class: 'muted', text: 'Код кімнати генерується автоматично. Поділіться ним — і друзі приєднаються.' }),
          el('label', { class: 'field' }, el('span', { text: 'Режим' }), modeSel), this.lapRow, this.btnCreate),
        el('div', { class: 'panel' }, el('h3', { text: 'Приєднатися' }),
          el('p', { class: 'muted', text: 'Введіть код, який надіслав хост (5 символів).' }), this.mpCode, this.btnJoin)),
      this.mpStatus,
      el('div', { class: 'panel tips' }, el('h4', { text: 'Якщо не вдається підключитися' }),
        el('ul', {}, el('li', { text: 'PeerJS використовує публічний сигнальний сервер; пряме з\'єднання WebRTC залежить від NAT та доступності STUN/TURN.' }),
          el('li', { text: 'У деяких мобільних мережах і корпоративних файрволах потрібен TURN-сервер: додайте його у Налаштування → Мережа.' }),
          el('li', { text: 'Хост має залишатися на вкладці з грою (фонова вкладка працює повільніше).' }),
          el('li', { text: 'Щоб запросити друга посиланням, скористайтеся кнопкою «Скопіювати посилання» всередині кімнати.' }))));
  }
  enter_mp() { this.mpName.value = this.g.settings.name; this.setMpStatus(''); }
  openJoin(code) { this.show('mp'); this.mpCode.value = String(code).toUpperCase().replace(/[^A-Z0-9]/g, ''); this.setMpStatus('Код з посилання підставлено. Натисніть «Приєднатися».', 'info'); }
  setMpStatus(msg, kind = '') { this.mpStatus.className = 'mp-status ' + kind; this.mpStatus.textContent = msg; this.mpStatus.style.display = msg ? 'block' : 'none'; }
  busy(v) { [this.btnCreate, this.btnJoin].forEach((b) => { b.disabled = v; }); }
  async doCreate() {
    this.g.audio.init(); this.busy(true); this.setMpStatus('Створення кімнати… (підключення до сервера PeerJS)', 'info');
    try { await this.g.hostRoom(this.mpMode, { laps: this.mpLaps }); this.setMpStatus(''); }
    catch (e) { this.setMpStatus(e.message || String(e), 'err'); this.g.audio.error(); }
    this.busy(false);
  }
  async doJoin() {
    this.g.audio.init();
    const code = this.mpCode.value.trim();
    if (code.length < 4) { this.setMpStatus('Введіть код кімнати.', 'err'); this.g.audio.error(); return; }
    this.busy(true); this.setMpStatus('Підключення до кімнати ' + code + '… (до 18 секунд)', 'info');
    try { await this.g.joinRoom(code); this.setMpStatus(''); }
    catch (e) { this.setMpStatus(e.message || String(e), 'err'); this.g.audio.error(); }
    this.busy(false);
  }
  onNetStatus(st, info) { if (this.current === 'mp' && info && st === 'error') this.setMpStatus(info, 'err'); }

  // ── Вибір дрона ──
  buildDrone() {
    const s = this.mk('drone', 'drone');
    this.dsel = { id: this.g.settings.drone, skin: Object.assign({}, this.g.settings.skin) };
    this.droneList = el('div', { class: 'dlist' });
    this.previewBox = el('div', { class: 'preview' }, el('div', { class: 'preview-hint', text: '3D-перегляд' }));
    this.dinfo = el('div', { class: 'dinfo panel' });
    this.dskin = el('div', { class: 'panel dskin' });
    s.append(this.header('Вибір дрона', 'Усі моделі вигадані й призначені лише для гри.'),
      el('div', { class: 'dgrid' }, this.droneList, el('div', { class: 'dcenter' }, this.previewBox, this.dskin), this.dinfo));
  }
  enter_drone() {
    this.dsel = { id: this.g.settings.drone, skin: Object.assign({}, this.g.settings.skin) };
    this.refreshDrone(); this.enterPreview();
  }
  refreshDrone() {
    const g = this.g, d = DRONES[this.dsel.id];
    this.droneList.innerHTML = '';
    for (const id of DRONE_ORDER) {
      const dd = DRONES[id];
      this.droneList.append(el('button', { class: 'dbtn' + (id === this.dsel.id ? ' on' : ''), type: 'button', onclick: () => { this.dsel.id = id; this.refreshDrone(); this.rebuildPreviewModel(); } },
        el('b', { text: dd.name }), el('small', { text: dd.cls })));
    }
    const bar = (label, v) => el('div', { class: 'stat' }, el('span', { text: label }), el('div', { class: 'sb' }, el('i', { style: { width: Math.round(v * 100) + '%' } })));
    this.dinfo.innerHTML = '';
    this.dinfo.append(el('h3', { text: d.name }), el('p', { class: 'cls', text: d.cls }), el('p', { text: d.desc }),
      bar('Швидкість', d.stats.speed), bar('Маневреність', d.stats.agility), bar('Стабільність', d.stats.stability), bar('Міцність', d.stats.durability), bar('Набір висоти', d.stats.climb),
      el('p', { class: 'muted small', text: `Макс. ≈ ${Math.round(d.vmax * 3.6)} км/год · маса ${d.mass} кг · FOV ${d.cam.fov}°` }),
      el('button', { class: 'btn primary', type: 'button', onclick: () => this.applyDrone() }, g.settings.drone === this.dsel.id ? 'Застосувати забарвлення' : 'Обрати цей дрон'));
    // забарвлення
    this.dskin.innerHTML = '';
    const sw = el('div', { class: 'swatches' });
    for (const k of SKINS) {
      const on = this.dsel.skin.primary.toLowerCase() === k.primary && this.dsel.skin.accent.toLowerCase() === k.accent && !!this.dsel.skin.camo === !!k.camo;
      sw.append(el('button', { class: 'swatch' + (on ? ' on' : ''), type: 'button', title: k.name, style: { background: `linear-gradient(135deg, ${k.primary} 60%, ${k.accent} 60%)` }, onclick: () => { this.dsel.skin = { primary: k.primary, accent: k.accent, camo: k.camo }; this.refreshDrone(); this.rebuildPreviewModel(); } }));
    }
    const pc = el('input', { type: 'color', value: this.dsel.skin.primary, oninput: (e) => { this.dsel.skin.primary = e.target.value; this.dsel.skin.camo = false; this.rebuildPreviewModel(); } });
    const ac = el('input', { type: 'color', value: this.dsel.skin.accent, oninput: (e) => { this.dsel.skin.accent = e.target.value; this.rebuildPreviewModel(); } });
    const camo = el('input', { type: 'checkbox', checked: !!this.dsel.skin.camo, onchange: (e) => { this.dsel.skin.camo = e.target.checked; this.rebuildPreviewModel(); } });
    this.dskin.append(el('h4', { text: 'Забарвлення' }), sw, el('div', { class: 'row' }, el('label', { class: 'inline' }, 'Основний ', pc), el('label', { class: 'inline' }, 'Акцент ', ac), el('label', { class: 'inline' }, camo, ' Піксельний камуфляж')));
  }
  applyDrone() {
    const g = this.g;
    g.changeDrone(this.dsel.id, Object.assign({}, this.dsel.skin));
    g.settings.drone = this.dsel.id; g.settings.skin = Object.assign({}, this.dsel.skin);
    g.saveSettings();
    g.audio.confirm();
    this.notice(`Обрано: ${DRONES[this.dsel.id].name}`, 'ok', 2500);
    this.refreshDrone();
    if (g.state === 'playing') this.back();
  }

  // 3D-перегляд: рендеримо тим самим WebGL-рендерером у прямокутник (scissor)
  enterPreview() {
    const g = this.g;
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(38, 1, 0.05, 50);
    scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x2a2a30, 0.9));
    const key = new THREE.DirectionalLight(0xfff2dd, 2.6); key.position.set(2.5, 3, 2); scene.add(key);
    const rim = new THREE.DirectionalLight(0x6fa8ff, 1.4); rim.position.set(-3, 1, -2); scene.add(rim);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(1.4, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x0f2744, transparent: true, opacity: 0.55 }));
    floor.position.y = -0.25; scene.add(floor);
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.25, 1.3, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd500 }));
    ring.position.y = -0.249; scene.add(ring);
    this.preview = { scene, cam, model: null, t: 0, rot: 0.6, drag: false, auto: true };
    scene.environment = g.sky.envRT ? g.sky.envRT.texture : null;
    this.rebuildPreviewModel();
    const pb = this.previewBox;
    this._pd = (e) => { this.preview.drag = true; this.preview.lx = e.clientX; this.preview.auto = false; pb.setPointerCapture(e.pointerId); };
    this._pm = (e) => { if (!this.preview || !this.preview.drag) return; this.preview.rot += (e.clientX - this.preview.lx) * 0.012; this.preview.lx = e.clientX; };
    this._pu = () => { if (this.preview) { this.preview.drag = false; setTimeout(() => { if (this.preview) this.preview.auto = true; }, 1500); } };
    pb.addEventListener('pointerdown', this._pd); pb.addEventListener('pointermove', this._pm); pb.addEventListener('pointerup', this._pu); pb.addEventListener('pointercancel', this._pu);
  }
  rebuildPreviewModel() {
    const p = this.preview; if (!p) return;
    if (p.model) p.scene.remove(p.model);
    p.model = createDroneModel(this.dsel.id, this.dsel.skin, { glow: false });
    const d = DRONES[this.dsel.id];
    const r = d.radius * 1.35;
    p.model.scale.setScalar(0.62 / r);
    p.scene.add(p.model);
  }
  leavePreview() {
    if (!this.preview) return;
    const pb = this.previewBox;
    pb.removeEventListener('pointerdown', this._pd); pb.removeEventListener('pointermove', this._pm); pb.removeEventListener('pointerup', this._pu); pb.removeEventListener('pointercancel', this._pu);
    this.preview = null;
  }
  // викликається з головного циклу після основного рендера
  renderPreview(renderer, dt) {
    const p = this.preview;
    if (!p || this.current !== 'drone') return;
    const r = this.previewBox.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    p.t += dt; if (p.auto) p.rot += dt * 0.5;
    p.model.rotation.y = p.rot; p.model.position.y = Math.sin(p.t * 1.6) * 0.02;
    animateDrone(p.model, dt, 0.55, p.t, true, 0, 0);
    p.cam.aspect = r.width / r.height; p.cam.position.set(0, 0.55, 2.35); p.cam.lookAt(0, -0.02, 0); p.cam.updateProjectionMatrix();
    const H = window.innerHeight;
    renderer.setScissorTest(true);
    renderer.setViewport(r.left, H - r.bottom, r.width, r.height);
    renderer.setScissor(r.left, H - r.bottom, r.width, r.height);
    const oc = renderer.getClearColor(new THREE.Color()), oa = renderer.getClearAlpha();
    renderer.setClearColor(0x08111f, 0.0);
    renderer.autoClear = false; renderer.clear(true, true, false);
    renderer.render(p.scene, p.cam);
    renderer.setClearColor(oc, oa); renderer.autoClear = true;
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, window.innerWidth, H);
  }

  // ── Налаштування ──
  buildSettings() {
    const s = this.mk('settings', 'settings');
    this.setTab = 'gfx';
    this.setBody = el('div', { class: 'set-body panel' });
    this.setTabs = el('div', { class: 'tabs' });
    s.append(this.header('Налаштування', 'Зберігаються автоматично в браузері'), this.setTabs, this.setBody);
  }
  enter_settings() { this.renderSettings(); }
  renderSettings() {
    const g = this.g, S = g.settings;
    const tabs = [['gfx', 'Графіка'], ['ctl', 'Керування'], ['keys', 'Клавіші'], ['snd', 'Звук'], ['world', 'Світ'], ['hud', 'HUD'], ['net', 'Мережа']];
    this.setTabs.innerHTML = '';
    for (const [id, label] of tabs) this.setTabs.append(el('button', { class: 'tab' + (this.setTab === id ? ' on' : ''), type: 'button', onclick: () => { this.setTab = id; this.renderSettings(); } }, label));
    const b = this.setBody; b.innerHTML = '';
    const apply = () => g.applySettings();
    const slider = (label, get, set, min, max, step, fmt = (v) => v.toFixed(2)) => {
      const out = el('output', { text: fmt(get()) });
      const inp = el('input', { type: 'range', min, max, step, value: get(), oninput: (e) => { set(+e.target.value); out.textContent = fmt(+e.target.value); apply(); } });
      return el('div', { class: 'row' }, el('span', { text: label }), el('div', { class: 'ctl' }, inp, out));
    };
    const select = (label, opts, get, set) => el('div', { class: 'row' }, el('span', { text: label }), el('div', { class: 'ctl' }, el('select', { onchange: (e) => { set(e.target.value); apply(); } }, opts.map(([v, t]) => el('option', { value: v, selected: String(get()) === String(v) }, t)))));
    const toggle = (label, get, set, hint) => el('div', { class: 'row' }, el('span', { text: label }, hint ? el('small', { class: 'muted', text: ' ' + hint }) : null), el('label', { class: 'switch' }, el('input', { type: 'checkbox', checked: !!get(), onchange: (e) => { set(e.target.checked); apply(); } }), el('i')));
    if (this.setTab === 'gfx') {
      b.append(
        select('Якість графіки', [['auto', 'Авто (за FPS)'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']], () => S.quality, (v) => { S.quality = v; g.autoQ = null; }),
        el('p', { class: 'muted small', text: 'Low — без тіней, мінімум дерев і частинок. Ultra — тіні 4096, густий ліс, більше хмар. «Авто» знижує якість, якщо FPS низький.' }),
        select('Ліміт FPS', [[0, 'Без ліміту'], [30, '30'], [45, '45'], [60, '60']], () => S.fpsCap, (v) => { S.fpsCap = +v; }),
        slider('Кут огляду (FOV)', () => S.fov || 0, (v) => { S.fov = +v; }, 0, 120, 1, (v) => (v === 0 ? 'за дроном' : v + '°')),
        slider('Вібрація камери', () => S.camShake, (v) => { S.camShake = v; }, 0, 2, 0.05),
        el('div', { class: 'row' }, el('span', { text: 'Поточна якість' }), el('b', { text: QUALITY[g.qName].label })));
    } else if (this.setTab === 'ctl') {
      b.append(
        select('Режим польоту за замовч.', [['angle', 'Angle — стабілізація'], ['acro', 'Acro — ручний (складніше)']], () => S.flightMode, (v) => { S.flightMode = v; if (g.state === 'playing') g.flight.setMode(v); }),
        slider('Чутливість миші/огляду', () => S.sens, (v) => { S.sens = v; }, 0.2, 3, 0.05),
        slider('Відстань камери (3-тя особа)', () => S.camDist, (v) => { S.camDist = v; }, 0.5, 2.5, 0.05),
        toggle('Інвертувати вертикаль огляду', () => S.invertY, (v) => { S.invertY = v; }),
        select('Миша керує', [['yaw', 'Курсом (поворот)'], ['off', 'Лише оглядом камери']], () => S.mouseMode, (v) => { S.mouseMode = v; }),
        el('hr'), el('h4', { text: 'Сенсорне керування' }),
        slider('Розмір кнопок', () => S.touchScale, (v) => { S.touchScale = v; g.input.applyTouchLayout(); }, 0.7, 1.6, 0.05),
        el('div', { class: 'row' }, el('span', { text: 'Розташування кнопок' }), el('div', { class: 'ctl' },
          el('button', { class: 'btn small', type: 'button', onclick: () => this.editTouch() }, 'Налаштувати'),
          el('button', { class: 'btn small', type: 'button', onclick: () => { S.touchLayout = {}; g.input.applyTouchLayout(); g.saveSettings(); this.notice('Розкладку скинуто', 'ok', 2000); } }, 'Скинути'))),
        el('p', { class: 'muted small', text: 'Геймпад: лівий стік — рух, правий — курс/висота, LB/RB — вниз/вгору, RT — прискорення, Y — камера, X — імпульс, A — режим польоту.' }));
    } else if (this.setTab === 'keys') {
      b.append(el('p', { class: 'muted small', text: 'Клікніть на клавішу, потім натисніть нову. Esc — скасувати.' }));
      const grid = el('div', { class: 'keys' });
      for (const a in ACTIONS) {
        const btn = el('button', { class: 'keybtn', type: 'button' }, g.input.getBinding(a).map(keyLabel).join(' / '));
        btn.onclick = () => {
          btn.textContent = 'Натисніть клавішу…'; btn.classList.add('wait');
          g.input.rebinding = (code) => {
            btn.classList.remove('wait');
            if (code === 'Escape') { btn.textContent = g.input.getBinding(a).map(keyLabel).join(' / '); return; }
            // видаляємо конфлікт
            S.keys = S.keys || {};
            for (const o in ACTIONS) { const cur = g.input.getBinding(o); if (o !== a && cur.includes(code)) S.keys[o] = cur.filter((c) => c !== code); }
            S.keys[a] = [code]; g.applySettings(); this.renderSettings();
          };
        };
        grid.append(el('div', { class: 'krow' }, el('span', { text: ACTIONS[a].label }), btn));
      }
      b.append(grid, el('button', { class: 'btn small', type: 'button', onclick: () => { S.keys = {}; g.applySettings(); this.renderSettings(); } }, 'Скинути клавіші'));
    } else if (this.setTab === 'snd') {
      b.append(
        slider('Загальна гучність', () => S.vol.master, (v) => { S.vol.master = v; }, 0, 1, 0.01, (v) => Math.round(v * 100) + '%'),
        slider('Двигуни та зіткнення', () => S.vol.engine, (v) => { S.vol.engine = v; }, 0, 1, 0.01, (v) => Math.round(v * 100) + '%'),
        slider('Довкілля (вітер, дощ, природа)', () => S.vol.ambient, (v) => { S.vol.ambient = v; }, 0, 1, 0.01, (v) => Math.round(v * 100) + '%'),
        slider('Інтерфейс та події', () => S.vol.ui, (v) => { S.vol.ui = v; }, 0, 1, 0.01, (v) => Math.round(v * 100) + '%'),
        el('div', { class: 'row' }, el('span', { text: 'Перевірка звуку' }), el('div', { class: 'ctl' }, el('button', { class: 'btn small', type: 'button', onclick: () => { g.audio.init(); g.audio.checkpoint(); } }, 'Тест сигналу'), el('button', { class: 'btn small', type: 'button', onclick: () => { g.audio.init(); g.audio.impact(12, 'ground'); } }, 'Тест удару'))),
        el('p', { class: 'muted small', text: 'Звук двигуна змінюється зі швидкістю та відстанню до камери; інші гравці звучать просторово з ефектом Доплера.' }));
    } else if (this.setTab === 'world') {
      const canEdit = !g.net.online || g.net.isHost;
      const box = el('div', { class: 'world-box' }); this.buildWorldBox(box);
      b.append(box,
        el('div', { class: 'row' }, el('span', { text: 'Точний час доби' }), el('div', { class: 'ctl' }, el('input', { type: 'range', min: 0, max: 24, step: 0.1, value: g.sky.hour, disabled: !canEdit, oninput: (e) => { g.setEnvironment(+e.target.value, null, 0); } }), el('output', { text: g.sky.timeString }))),
        el('p', { class: 'muted small', text: canEdit ? 'Зміни застосовуються миттєво. У мультиплеєрі їх синхронізує хост.' : 'Час і погоду в цій кімнаті змінює хост.' }));
    } else if (this.setTab === 'hud') {
      b.append(
        toggle('Мінікарта', () => S.hud.minimap, (v) => { S.hud.minimap = v; }),
        toggle('Мінікарта обертається за курсом', () => S.hud.minimapRotate, (v) => { S.hud.minimapRotate = v; }),
        toggle('Лічильник FPS', () => S.hud.fps, (v) => { S.hud.fps = v; }),
        toggle('Імена гравців над дронами', () => S.hud.names, (v) => { S.hud.names = v; }));
    } else if (this.setTab === 'net') {
      const ta = el('textarea', { rows: 5, placeholder: '[{"urls":"turn:turn.example.com:3478","username":"user","credential":"pass"}]', oninput: (e) => { S.ice = e.target.value; g.saveSettings(); } }, S.ice || '');
      b.append(el('div', { class: 'row' }, el('span', { text: 'Ім\'я пілота' }), el('div', { class: 'ctl' }, el('input', { type: 'text', maxlength: 16, value: S.name, oninput: (e) => { S.name = sanitizeName(e.target.value, ''); g.saveSettings(); } }))),
        el('h4', { text: 'Додаткові ICE/TURN сервери (JSON)' }), ta,
        el('p', { class: 'muted small', text: 'За замовчуванням використовуються публічні STUN-сервери. Якщо гравці за суворим NAT не можуть з\'єднатися, додайте TURN-сервер (власний або від провайдера). Невірний JSON ігнорується.' }),
        el('p', { class: 'muted small', text: 'Власний PeerServer: додайте до адреси ?peerHost=хост&peerPort=443&peerPath=/&peerSecure=1' }),
        el('hr'), el('button', { class: 'btn danger', type: 'button', onclick: () => { if (confirm('Скинути ВСІ налаштування до стандартних?')) { const n = S.name; Object.keys(S).forEach((k) => delete S[k]); Object.assign(S, JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), { name: n }); g.applySettings(); this.renderSettings(); this.notice('Налаштування скинуто', 'ok', 2500); } } }, 'Скинути всі налаштування'));
    }
  }
  editTouch() {
    const g = this.g;
    if (!g.input._touchDOM) return;
    const wasPlaying = g.state === 'playing';
    for (const k in this.screens) this.screens[k].style.display = 'none';
    this.root.style.pointerEvents = 'none';
    g.input.touchMode = true;
    g.input.startTouchEdit(() => { this.root.style.pointerEvents = ''; g.saveSettings(); if (!wasPlaying) g.input._touchDOM.root.style.display = 'none'; g.input.touchMode = g.touch; this.show(this.current || 'settings'); });
  }

  // ── Навчання ──
  buildTutorial() {
    const s = this.mk('tutorial');
    const keys = [['W A S D', 'Рух вперед / вліво / назад / вправо'], ['Q E або миша', 'Поворот (курс)'], ['Пробіл / Ctrl', 'Набір висоти / зниження'], ['Shift', 'Прискорення (⚡ витрачає заряд)'], ['H', 'Гальмо та завис'], ['C', 'Змінити камеру: 3-тя особа → FPV → вільна → кіно'], ['T', 'Режим польоту Angle ⇄ Acro'], ['F', 'Імпульс-мітка (у Team Battle оглушує ворога)'], ['R', 'Повернутися на старт / до останніх воріт'], ['M', 'Велика карта'], ['Tab', 'Список гравців'], ['Enter', 'Чат (у мультиплеєрі)'], ['G', 'Дія режиму: старт перегонів / матчу (хост)'], ['Колесо миші', 'Відстань камери'], ['Esc', 'Меню / пауза']];
    s.append(this.header('Навчання', 'Керування та тренувальний політ'),
      el('div', { class: 'two' },
        el('div', { class: 'panel' }, el('h3', { text: 'Клавіатура та миша' }), el('table', { class: 'ktable' }, el('tbody', {}, keys.map(([k, d]) => el('tr', {}, el('td', {}, el('kbd', { text: k })), el('td', { text: d })))))),
        el('div', { class: 'panel' }, el('h3', { text: 'Смартфон / планшет' }),
          el('ul', {}, el('li', { text: 'Лівий джойстик — рух по горизонталі.' }), el('li', { text: 'Правий джойстик — поворот (←→) та висота (↑↓).' }), el('li', { text: 'Кнопки ▲ ▼ — висота, ⚡ — прискорення, ■ — гальмо.' }), el('li', { text: '🎥 — камера, ◎ — імпульс, A/M — режим польоту, ☰ — меню.' }), el('li', { text: 'Свайп по вільній частині екрана — огляд камерою.' }), el('li', { text: 'Положення та розмір кнопок: Налаштування → Керування.' })),
          el('h3', { text: 'Поради' }),
          el('ul', {}, el('li', { text: 'Angle — дрон сам вирівнюється. Acro — ви керуєте кутами, як у справжньому FPV.' }), el('li', { text: 'Вітер і дощ зносять легкі дрони; важкий «Бугай» майже не відчуває вітру.' }), el('li', { text: 'Безпечна посадка — до ~4.5 м/с. Біля бази корпус ремонтується.' })),
          el('button', { class: 'btn primary big-b', type: 'button', onclick: () => this.g.startMode('training') }, 'Розпочати тренувальний політ'))));
  }

  // ── Про гру ──
  buildAbout() {
    const s = this.mk('about');
    s.append(this.header('Про гру', `UKRAINIAN DRONE WARS v${VERSION}`),
      el('div', { class: 'panel prose' },
        el('p', { text: 'Аркадний 3D-симулятор безпілотників в українських ландшафтах: степи, ліси, села, місто, промзона, занедбаний аеродром, річка з мостами та гори. Усі дрони, споруди та ігрові цілі — вигадані; бойові системи не відтворюються. «Бій» — це змагання за зони та оглушення імпульсом без шкоди.' }),
        el('h4', { text: 'Технології' }), el('p', { text: 'Three.js (WebGL), PeerJS/WebRTC DataChannel, WebAudio, ES Modules. Працює без власного сервера гри, запускається з GitHub Pages.' }),
        el('h4', { text: 'Мультиплеєр' }), el('p', { text: 'Хост створює кімнату з кодом, гості приєднуються за кодом. Стан дронів передається ≈15 разів на секунду, інтерполюється; чат, події та рахунок — через надійний канал. Кожен клієнт має власний ігровий цикл: гра не ставиться на паузу під час мережевих операцій.' }),
        el('h4', { text: 'Режими' }), el('ul', {}, Object.keys(MODE_INFO).map((k) => el('li', {}, el('b', { text: MODE_INFO[k].name + ': ' }), MODE_INFO[k].desc))),
        el('h4', { text: 'Подяки' }), el('p', { class: 'muted', text: 'Three.js — MIT. PeerJS — MIT. Слава Україні! 🇺🇦' })));
  }

  // ── Пауза ──
  buildPause() {
    const s = this.mk('pause', 'pause');
    this.pauseBody = el('div', { class: 'panel pause-box' });
    s.append(this.pauseBody);
  }
  openPause() {
    const g = this.g;
    if (g.state !== 'playing') return;
    if (!g.net.online) g.paused = true;
    this.show('pause');
  }
  closePause() {
    const g = this.g;
    this.hideAll();
    g.paused = false;
    if (g.state === 'playing') { g.input.setEnabled(true); if (!g.touch) setTimeout(() => g.input.requestLock(), 0); }
  }
  enter_pause() { this.renderPause(); }
  renderPause() {
    const g = this.g, b = this.pauseBody, online = g.net.online;
    b.innerHTML = '';
    b.append(el('h2', { text: 'ПАУЗА' }), el('p', { class: 'muted small', text: online ? 'Мультиплеєр: гра триває, поки відкрите меню.' : 'Гру призупинено.' }));
    b.append(el('button', { class: 'btn primary big-b', type: 'button', onclick: () => this.closePause() }, 'Продовжити'));
    if (g.mode) for (const a of g.mode.actions()) b.append(el('button', { class: 'btn big-b', type: 'button', onclick: () => { this.closePause(); a.fn(); } }, a.label));
    if (online) b.append(this.roomPanel());
    b.append(el('div', { class: 'grid2' },
      el('button', { class: 'btn', type: 'button', onclick: () => this.show('drone', true) }, 'Вибір дрона'),
      el('button', { class: 'btn', type: 'button', onclick: () => this.show('settings', true) }, 'Налаштування'),
      el('button', { class: 'btn', type: 'button', onclick: () => { this.closePause(); g.input._fire('camera'); } }, 'Змінити камеру'),
      el('button', { class: 'btn', type: 'button', onclick: () => { this.closePause(); g.respawn(true); } }, 'Повернутись на старт'),
      el('button', { class: 'btn', type: 'button', onclick: () => this.show('tutorial', true) }, 'Керування'),
      el('button', { class: 'btn', type: 'button', onclick: () => { this.closePause(); this.toggleBigMap(); } }, 'Велика мапа')));
    const wb = el('div', { class: 'world-box' }); this.buildWorldBox(wb); b.append(wb);
    b.append(el('button', { class: 'btn danger big-b', type: 'button', onclick: () => { if (!online || confirm('Залишити кімнату?')) g.exitToMenu(); } }, online ? 'Залишити кімнату' : 'Вийти в головне меню'));
  }
  roomPanel() {
    const g = this.g, n = g.net;
    const link = `${location.origin}${location.pathname}?room=${n.room}`;
    const wrap = el('div', { class: 'roombox' });
    wrap.append(el('div', { class: 'roomcode' }, el('small', { text: n.isHost ? 'КОД КІМНАТИ (ВИ — ХОСТ)' : 'КОД КІМНАТИ' }), el('b', { text: n.room })),
      el('div', { class: 'grid2' },
        el('button', { class: 'btn small', type: 'button', onclick: () => this.copy(n.room, 'Код скопійовано') }, 'Скопіювати код'),
        el('button', { class: 'btn small', type: 'button', onclick: () => this.copy(link, 'Посилання скопійовано') }, 'Скопіювати посилання')));
    const t = el('table', { class: 'plist' }, el('thead', {}, el('tr', {}, ['', 'Гравець', 'Дрон', 'Пінг'].map((h) => el('th', { text: h })))));
    const tb = el('tbody');
    for (const p of n.rosterList()) {
      const team = TEAMS[p.team] || TEAMS[0];
      const teamBtn = (n.isHost && g.modeId === 'team') ? el('button', { class: 'chip', type: 'button', onclick: () => { n.setTeam(p.id, p.team ? 0 : 1); setTimeout(() => this.renderPause(), 120); } }, team.name) : null;
      tb.append(el('tr', { class: p.id === g.localId ? 'me' : '' }, el('td', {}, el('span', { class: 'tdot', style: { background: team.color } })), el('td', {}, p.name + (p.host ? ' ★' : ''), teamBtn), el('td', { text: (DRONES[p.drone] || {}).name || '—' }), el('td', { text: p.id === g.localId ? '—' : (p.rtt ? p.rtt + ' мс' : '…') })));
    }
    t.append(tb); wrap.append(t);
    return wrap;
  }
  onRoster() { if (this.pauseOpen) this.renderPause(); }
  async copy(text, msg) {
    try { await navigator.clipboard.writeText(text); this.notice(msg, 'ok', 2200); }
    catch (e) { const ta = el('textarea', { style: { position: 'fixed', opacity: 0 } }, text); document.body.append(ta); ta.select(); try { document.execCommand('copy'); this.notice(msg, 'ok', 2200); } catch (x) { this.notice('Скопіюйте вручну: ' + text, 'warn', 8000); } ta.remove(); }
  }
  onModeStarted() { /* порожньо: UI вже приховано */ }

  // ── Велика мапа ──
  buildBigMap() {
    this.bigMapEl = el('div', { class: 'bigmap', style: { display: 'none' } },
      el('div', { class: 'bm-box panel' }, el('div', { class: 'bm-head' }, el('h3', { text: 'КАРТА' }), el('button', { class: 'btn small', type: 'button', onclick: () => this.closeBigMap() }, '✕ Закрити')),
        this.bigMapCv = el('canvas', { width: 900, height: 900 })));
    this.root.append(this.bigMapEl);
  }
  toggleBigMap() { if (this.bigMapOpen) this.closeBigMap(); else this.openBigMap(); }
  openBigMap() {
    if (this.g.state !== 'playing') return;
    this.bigMapOpen = true; this.bigMapEl.style.display = 'flex'; this.root.style.display = 'block';
    this.g.releasePointer(); this.g.input.setEnabled(false);
  }
  closeBigMap() {
    if (!this.bigMapOpen) return;
    this.bigMapOpen = false; this.bigMapEl.style.display = 'none';
    if (!this.current) { this.root.style.display = 'none'; if (this.g.state === 'playing') { this.g.input.setEnabled(true); if (!this.g.touch) setTimeout(() => this.g.input.requestLock(), 0); } }
  }
  updateBigMap(st) { if (this.bigMapOpen) this.g.hud.drawBigMap(this.bigMapCv, st); }
}
void clamp;
