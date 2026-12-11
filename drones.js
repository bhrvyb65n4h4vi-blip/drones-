// Процедурні 3D-моделі дронів (вигадані, ігрові)
import * as THREE from 'three';
import { DRONES } from './config.js';
import { mergeColored, T } from './geomutil.js';
import { makeCarbonTexture, makeCamoTexture, makeEmblemTexture, makeFlagTexture, makeGlowTexture } from './textures.js';

let carbonTex, emblemTex, flagTex, glowTex;
function ensureTex() {
  if (carbonTex) return;
  carbonTex = makeCarbonTexture(); emblemTex = makeEmblemTexture(); flagTex = makeFlagTexture(); glowTex = makeGlowTexture();
}

const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (rt, rb, h, s = 10) => new THREE.CylinderGeometry(rt, rb, h, s);
const COL = { black: 0x15171a, dark: 0x24272c, metal: 0x8a9099, rubber: 0x0e0f10, led: 0xffffff };

function propGeometry(radius, blades = 2, color = 0x101214) {
  const parts = [];
  for (let i = 0; i < blades; i++) {
    const a = (i * Math.PI * 2) / blades;
    const g = new THREE.BoxGeometry(radius, 0.008, radius * 0.16);
    g.translate(radius / 2, 0, 0);
    parts.push({ geo: g, color, matrix: T(0, 0, 0, 0, a, 0.12) });
  }
  parts.push({ geo: cyl(radius * 0.08, radius * 0.1, 0.04, 8), color: 0x888c92 });
  return mergeColored(parts);
}

function discGeometry(r) {
  // напівпрозорий диск, що імітує розмиття під час обертання
  const g = new THREE.CircleGeometry(r, 24).rotateX(-Math.PI / 2);
  return g;
}

const matCache = {};
function bodyMats(skin) {
  ensureTex();
  const key = skin.primary + '|' + skin.accent + '|' + (skin.camo ? 1 : 0);
  if (matCache[key]) return matCache[key];
  const prim = new THREE.Color(skin.primary), acc = new THREE.Color(skin.accent);
  const camoTex = skin.camo ? makeCamoTexture(skin.primary) : null;
  const m = {
    shell: new THREE.MeshStandardMaterial({ color: skin.camo ? 0xffffff : prim, map: camoTex, roughness: 0.38, metalness: 0.25 }),
    accent: new THREE.MeshStandardMaterial({ color: acc, roughness: 0.4, metalness: 0.2 }),
    carbon: new THREE.MeshStandardMaterial({ map: carbonTex, color: 0xffffff, roughness: 0.35, metalness: 0.5 }),
    dark: new THREE.MeshStandardMaterial({ color: COL.dark, roughness: 0.55, metalness: 0.5 }),
    black: new THREE.MeshStandardMaterial({ color: COL.black, roughness: 0.7, metalness: 0.2 }),
    metal: new THREE.MeshStandardMaterial({ color: COL.metal, roughness: 0.3, metalness: 0.95 }),
    lens: new THREE.MeshStandardMaterial({ color: 0x0a1a2a, roughness: 0.05, metalness: 0.9, emissive: 0x0b2a4a, emissiveIntensity: 0.4 }),
    prop: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.1, side: THREE.DoubleSide }),
    emblem: new THREE.MeshBasicMaterial({ map: emblemTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
    flag: new THREE.MeshBasicMaterial({ map: flagTex, polygonOffset: true, polygonOffsetFactor: -2 }),
    disc: new THREE.MeshBasicMaterial({ color: 0xc8d2dc, transparent: true, opacity: 0.0, side: THREE.DoubleSide, depthWrite: false }),
  };
  matCache[key] = m;
  return m;
}
const ledMatCache = {};
function ledMat(hex) {
  return ledMatCache[hex] || (ledMatCache[hex] = new THREE.MeshBasicMaterial({ color: hex }));
}

function addPart(group, geo, mat, x = 0, y = 0, z = 0, opt = {}) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  if (opt.rot) m.rotation.set(opt.rot[0], opt.rot[1], opt.rot[2]);
  if (opt.scale) m.scale.set(opt.scale[0], opt.scale[1], opt.scale[2]);
  m.castShadow = opt.shadow !== false; m.receiveShadow = opt.recv !== false;
  group.add(m);
  return m;
}

function addMotor(model, mats, x, y, z, propR, dir, blades, opts = {}) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  addPart(g, cyl(0.032, 0.036, 0.05, 10), mats.dark, 0, 0, 0);
  addPart(g, cyl(0.024, 0.024, 0.02, 8), mats.metal, 0, 0.034, 0);
  const rotor = new THREE.Group();
  rotor.position.y = 0.06;
  const p = new THREE.Mesh(opts.propGeo || propGeometry(propR, blades), mats.prop);
  p.castShadow = true;
  rotor.add(p);
  const disc = new THREE.Mesh(discGeometry(propR), mats.disc.clone());
  disc.position.y = 0.002;
  rotor.add(disc);
  rotor.userData = { dir, disc, prop: p };
  g.add(rotor);
  model.add(g);
  model.userData.rotors.push(rotor);
  return g;
}

function addLEDs(model, led) {
  const defs = led || [];
  for (const d of defs) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(d.r || 0.014, 6, 5), ledMat(d.color));
    m.position.set(d.x, d.y, d.z);
    model.add(m);
    model.userData.leds.push({ mesh: m, kind: d.kind, color: d.color, ph: d.ph || 0 });
  }
}

function emblem(model, mats, x, y, z, w, ry, rx = -Math.PI / 2, kind = 'emblem') {
  const g = new THREE.PlaneGeometry(w, w);
  const m = new THREE.Mesh(g, kind === 'flag' ? mats.flag : mats.emblem);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, 0);
  model.add(m);
}

// ──────────────────────────────────────
// Жайворонок — легкий квадрокоптер
function buildZhaivoronok(model, mats, skin) {
  const body = [
    { geo: box(0.2, 0.05, 0.3), color: 0xffffff },
  ];
  void body;
  addPart(model, new THREE.CapsuleGeometry(0.075, 0.2, 6, 14).rotateX(Math.PI / 2), mats.shell, 0, 0.0, 0, { scale: [1.15, 0.7, 1] });
  addPart(model, box(0.14, 0.03, 0.18), mats.accent, 0, 0.055, -0.02);
  addPart(model, box(0.09, 0.03, 0.09), mats.black, 0, -0.065, 0.03);
  // стабілізований підвіс камери
  const gimbal = new THREE.Group(); gimbal.position.set(0, -0.06, 0.17); model.add(gimbal);
  addPart(gimbal, new THREE.SphereGeometry(0.044, 12, 10), mats.dark, 0, 0, 0);
  addPart(gimbal, cyl(0.02, 0.02, 0.03, 10), mats.lens, 0, 0, 0.04, { rot: [Math.PI / 2, 0, 0] });
  model.userData.gimbal = gimbal;
  // промені та мотори
  const arm = 0.33;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const len = Math.hypot(arm, arm);
    addPart(model, box(0.032, 0.022, len), mats.carbon, sx * arm / 2, 0.01, sz * arm / 2, { rot: [0, Math.atan2(sx * arm, sz * arm), 0] });
    addMotor(model, mats, sx * arm, 0.025, sz * arm, 0.17, (sx * sz) > 0 ? 1 : -1, 2);
    addPart(model, cyl(0.014, 0.014, 0.12, 6), mats.black, sx * arm * 0.55, -0.045, sz * arm * 0.55, { scale: [1, 1, 1] }); // ніжки
  }
  // опорні лижі
  for (const sx of [-1, 1]) addPart(model, box(0.012, 0.012, 0.3), mats.black, sx * 0.1, -0.1, 0.0);
  emblem(model, mats, 0, 0.0715, -0.02, 0.09, 0);
  // антени
  addPart(model, cyl(0.004, 0.004, 0.11, 4), mats.black, 0.06, 0.1, -0.12, { rot: [-0.3, 0, 0.1] });
  addPart(model, cyl(0.004, 0.004, 0.11, 4), mats.black, -0.06, 0.1, -0.12, { rot: [-0.3, 0, -0.1] });
  model.userData.camPos = new THREE.Vector3(0, -0.02, 0.2);
  addLEDs(model, [
    { x: 0.33, y: 0.05, z: 0.33, color: 0xff2a2a, kind: 'nav' }, { x: -0.33, y: 0.05, z: 0.33, color: 0x2aff5a, kind: 'nav' },
    { x: 0.33, y: 0.05, z: -0.33, color: 0xffffff, kind: 'strobe' }, { x: -0.33, y: 0.05, z: -0.33, color: 0xffffff, kind: 'strobe', ph: 0.5 },
  ]);
  void skin;
}

// Стріла — швидкісний гібрид із крилом
function buildStrila(model, mats) {
  // фюзеляж
  const fus = new THREE.CapsuleGeometry(0.08, 0.62, 8, 16).rotateX(Math.PI / 2);
  addPart(model, fus, mats.shell, 0, 0, 0.0, { scale: [0.9, 0.78, 1] });
  addPart(model, new THREE.SphereGeometry(0.07, 12, 10, 0, 6.283, 0, 1.6).rotateX(Math.PI / 2).rotateY(Math.PI), mats.accent, 0, 0.0, 0.43, { scale: [0.9, 0.7, 1.6] });
  addPart(model, box(0.12, 0.03, 0.3), mats.carbon, 0, 0.068, -0.05);
  // крило (профіль із тонкої призми)
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0.0); wingShape.lineTo(0.72, -0.08); wingShape.lineTo(0.72, -0.28); wingShape.lineTo(0, -0.34); wingShape.closePath();
  const wing = new THREE.ExtrudeGeometry(wingShape, { depth: 0.018, bevelEnabled: false });
  wing.rotateX(Math.PI / 2);
  for (const s of [-1, 1]) {
    const w = addPart(model, wing, mats.shell, s * 0.04, 0.012, 0.18, { scale: [s, 1, 1] });
    w.geometry = wing;
    addPart(model, box(0.02, 0.07, 0.17), mats.accent, s * 0.72, 0.03, 0.02, { rot: [0, 0, s * 0.25] }); // віндлет
  }
  // хвіст V
  for (const s of [-1, 1]) addPart(model, box(0.012, 0.18, 0.12), mats.shell, s * 0.06, 0.07, -0.42, { rot: [0, 0, s * 0.45] });
  // дві балки + 4 мотори
  const px = 0.34;
  for (const s of [-1, 1]) {
    addPart(model, box(0.026, 0.026, 0.74), mats.carbon, s * px, 0.01, 0.0);
    for (const z of [0.31, -0.31]) {
      addMotor(model, mats, s * px, 0.03, z, 0.115, (s * z) > 0 ? 1 : -1, 2);
    }
    addPart(model, box(0.012, 0.012, 0.4), mats.black, s * px * 0.4, -0.045, 0.0);
  }
  addPart(model, box(0.68, 0.02, 0.03), mats.carbon, 0, 0.01, 0.0);
  // камера
  const gimbal = new THREE.Group(); gimbal.position.set(0, -0.065, 0.3); model.add(gimbal);
  addPart(gimbal, new THREE.SphereGeometry(0.036, 10, 8), mats.dark);
  addPart(gimbal, cyl(0.016, 0.016, 0.02, 8), mats.lens, 0, 0, 0.032, { rot: [Math.PI / 2, 0, 0] });
  model.userData.gimbal = gimbal;
  emblem(model, mats, 0, 0.0845, -0.05, 0.1, 0);
  addPart(model, new THREE.PlaneGeometry(0.2, 0.12), mats.flag, 0.37, 0.034, 0.3, { rot: [-Math.PI / 2, 0, 0], shadow: false }).scale.set(0.5, 0.5, 1);
  model.userData.camPos = new THREE.Vector3(0, 0.01, 0.38);
  addLEDs(model, [
    { x: 0.74, y: 0.05, z: 0.0, color: 0x2aff5a, kind: 'nav' }, { x: -0.74, y: 0.05, z: 0.0, color: 0xff2a2a, kind: 'nav' },
    { x: 0, y: 0.1, z: -0.5, color: 0xffffff, kind: 'strobe' },
  ]);
}

// Бугай — важкий гексакоптер
function buildBuhai(model, mats) {
  // центральний корпус
  addPart(model, new THREE.CylinderGeometry(0.2, 0.26, 0.13, 6), mats.shell, 0, 0, 0);
  addPart(model, new THREE.CylinderGeometry(0.17, 0.2, 0.05, 6), mats.accent, 0, 0.09, 0);
  addPart(model, new THREE.CylinderGeometry(0.15, 0.18, 0.06, 6), mats.carbon, 0, -0.095, 0);
  // верхній модуль
  addPart(model, new THREE.SphereGeometry(0.08, 12, 8, 0, 6.283, 0, 1.6), mats.dark, 0, 0.115, 0);
  // батарейний відсік
  addPart(model, box(0.2, 0.08, 0.34), mats.black, 0, -0.14, -0.02);
  // промені
  const R = 0.62;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const x = Math.sin(a) * R, z = Math.cos(a) * R;
    addPart(model, box(0.05, 0.035, R), mats.carbon, x / 2, 0.0, z / 2, { rot: [0, a, 0] });
    addPart(model, cyl(0.045, 0.05, 0.03, 10), mats.metal, x, 0.0, z); // кріплення
    addMotor(model, mats, x, 0.03, z, 0.26, i % 2 ? 1 : -1, 2);
    // опорна ніжка
    if (i % 2 === 0) addPart(model, cyl(0.014, 0.014, 0.2, 6), mats.black, x * 0.55, -0.1, z * 0.55);
  }
  // кільце-опора
  addPart(model, new THREE.TorusGeometry(0.34, 0.012, 6, 28).rotateX(Math.PI / 2), mats.black, 0, -0.2, 0);
  for (let i = 0; i < 3; i++) { const a = i * Math.PI * 2 / 3; addPart(model, cyl(0.012, 0.012, 0.14, 5), mats.black, Math.sin(a) * 0.34, -0.14, Math.cos(a) * 0.34); }
  // підвіс з камерою
  const gimbal = new THREE.Group(); gimbal.position.set(0, -0.04, 0.26); model.add(gimbal);
  addPart(gimbal, new THREE.SphereGeometry(0.06, 12, 10), mats.dark);
  addPart(gimbal, cyl(0.03, 0.03, 0.05, 10), mats.lens, 0, 0, 0.055, { rot: [Math.PI / 2, 0, 0] });
  addPart(gimbal, box(0.04, 0.03, 0.02), mats.black, 0.06, 0, 0.0);
  model.userData.gimbal = gimbal;
  emblem(model, mats, 0, 0.1165, -0.1, 0.12, 0);
  // жовті елементи на промінях
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    addPart(model, box(0.052, 0.012, 0.12), mats.accent, Math.sin(a) * R * 0.5, 0.025, Math.cos(a) * R * 0.5, { rot: [0, a, 0] });
  }
  model.userData.camPos = new THREE.Vector3(0, -0.03, 0.33);
  addLEDs(model, [
    { x: 0.0, y: 0.13, z: 0.2, color: 0x2aff5a, kind: 'nav' }, { x: 0.0, y: 0.13, z: -0.2, color: 0xff2a2a, kind: 'nav' },
    { x: 0.62, y: 0.05, z: 0.0, color: 0xffffff, kind: 'strobe' }, { x: -0.62, y: 0.05, z: 0.0, color: 0xffffff, kind: 'strobe', ph: 0.5 },
  ]);
}

// Блискавка — FPV-гонщик
function buildBlyskavka(model, mats) {
  // рама з карбону (дві пластини)
  addPart(model, box(0.095, 0.006, 0.24), mats.carbon, 0, -0.022, 0);
  addPart(model, box(0.095, 0.006, 0.22), mats.carbon, 0, 0.026, -0.01);
  // стек + батарея
  addPart(model, box(0.062, 0.032, 0.062), mats.dark, 0, 0.0, 0.0);
  addPart(model, box(0.062, 0.04, 0.115), mats.accent, 0, 0.056, -0.04);
  addPart(model, box(0.075, 0.008, 0.03), mats.black, 0, 0.078, -0.04);
  // захисна дуга камери + камера
  addPart(model, box(0.045, 0.036, 0.04), mats.black, 0, 0.012, 0.12, { rot: [-0.55, 0, 0] });
  addPart(model, cyl(0.014, 0.014, 0.02, 8), mats.lens, 0, 0.012, 0.145, { rot: [Math.PI / 2 - 0.55, 0, 0] });
  // антена
  addPart(model, cyl(0.003, 0.003, 0.14, 4), mats.black, 0, 0.1, -0.15, { rot: [-0.9, 0, 0] });
  // промені та мотори, пропелери 5"
  const arm = 0.115;
  const pg = propGeometry(0.063, 3, 0x1a1c20);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const len = Math.hypot(arm, arm) * 1.0;
    addPart(model, box(0.014, 0.006, len), mats.carbon, sx * arm / 2, 0.0, sz * arm / 2, { rot: [0, Math.atan2(sx * arm, sz * arm), 0] });
    addMotor(model, mats, sx * arm, 0.012, sz * arm, 0.063, (sx * sz) > 0 ? 1 : -1, 3, { propGeo: pg });
    // захисний ободок
    addPart(model, new THREE.TorusGeometry(0.067, 0.002, 4, 18).rotateX(Math.PI / 2), mats.black, sx * arm, 0.04, sz * arm, { shadow: false });
  }
  emblem(model, mats, 0, 0.0826, -0.04, 0.045, 0);
  model.userData.camPos = new THREE.Vector3(0, 0.025, 0.17);
  model.userData.camTilt = true;
  addLEDs(model, [
    { x: 0.115, y: 0.02, z: -0.115, color: 0xff2a2a, kind: 'nav', r: 0.008 }, { x: -0.115, y: 0.02, z: -0.115, color: 0xff2a2a, kind: 'nav', r: 0.008 },
    { x: 0.115, y: 0.02, z: 0.115, color: 0x2aff5a, kind: 'nav', r: 0.008 }, { x: -0.115, y: 0.02, z: 0.115, color: 0x2aff5a, kind: 'nav', r: 0.008 },
    { x: 0, y: 0.045, z: -0.115, color: 0x00d1ff, kind: 'strobe', r: 0.01 },
  ]);
}

// Козак — командний квадрокоптер із захисними кільцями
function buildKozak(model, mats) {
  addPart(model, new THREE.CapsuleGeometry(0.1, 0.12, 6, 14).rotateX(Math.PI / 2), mats.shell, 0, 0, 0, { scale: [1.35, 0.72, 1] });
  addPart(model, box(0.2, 0.034, 0.2), mats.accent, 0, 0.07, -0.02);
  addPart(model, box(0.16, 0.05, 0.2), mats.carbon, 0, -0.07, 0.0);
  const gimbal = new THREE.Group(); gimbal.position.set(0, -0.045, 0.2); model.add(gimbal);
  addPart(gimbal, new THREE.SphereGeometry(0.048, 12, 10), mats.dark);
  addPart(gimbal, cyl(0.022, 0.022, 0.03, 10), mats.lens, 0, 0, 0.042, { rot: [Math.PI / 2, 0, 0] });
  model.userData.gimbal = gimbal;
  const arm = 0.4;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const len = Math.hypot(arm, arm);
    addPart(model, box(0.045, 0.028, len), mats.shell, sx * arm / 2, 0.0, sz * arm / 2, { rot: [0, Math.atan2(sx * arm, sz * arm), 0] });
    addMotor(model, mats, sx * arm, 0.03, sz * arm, 0.19, (sx * sz) > 0 ? 1 : -1, 2);
    // захисне кільце
    const ring = addPart(model, new THREE.TorusGeometry(0.215, 0.014, 6, 30).rotateX(Math.PI / 2), mats.accent, sx * arm, 0.04, sz * arm);
    ring.castShadow = false;
    for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + Math.PI / 4; addPart(model, box(0.01, 0.008, 0.2), mats.black, sx * arm + Math.sin(a) * 0.105, 0.036, sz * arm + Math.cos(a) * 0.105, { rot: [0, a, 0], shadow: false }); }
  }
  // командні "вуса" та антени
  addPart(model, cyl(0.005, 0.005, 0.2, 4), mats.black, 0.08, 0.17, -0.1, { rot: [-0.2, 0, 0.2] });
  addPart(model, cyl(0.005, 0.005, 0.2, 4), mats.black, -0.08, 0.17, -0.1, { rot: [-0.2, 0, -0.2] });
  emblem(model, mats, 0, 0.0875, -0.02, 0.13, 0);
  emblem(model, mats, 0, 0.0875, 0.12, 0.08, 0, -Math.PI / 2, 'flag');
  model.userData.camPos = new THREE.Vector3(0, -0.01, 0.25);
  addLEDs(model, [
    { x: 0.4, y: 0.09, z: 0.4, color: 0xff2a2a, kind: 'nav' }, { x: -0.4, y: 0.09, z: 0.4, color: 0x2aff5a, kind: 'nav' },
    { x: 0.4, y: 0.09, z: -0.4, color: 0xffffff, kind: 'strobe' }, { x: -0.4, y: 0.09, z: -0.4, color: 0xffffff, kind: 'strobe', ph: 0.5 },
  ]);
}

const BUILDERS = { zhaivoronok: buildZhaivoronok, strila: buildStrila, buhai: buildBuhai, blyskavka: buildBlyskavka, kozak: buildKozak };

/**
 * Створює модель дрона. Повертає THREE.Group з userData: {rotors, leds, gimbal, camPos, id}
 * Масштаб: 1 одиниця = 1 метр.
 */
export function createDroneModel(id, skin = { primary: '#1f6feb', accent: '#ffd500', camo: false }, opts = {}) {
  const def = DRONES[id] || DRONES.zhaivoronok;
  const model = new THREE.Group();
  model.userData = { rotors: [], leds: [], id: def.id, spin: 0, gimbal: null, camPos: new THREE.Vector3(0, 0, 0.2), time: 0 };
  const mats = bodyMats(skin);
  BUILDERS[def.id](model, mats, skin);
  if (opts.glow !== false) {
    // м'яке світіння навколо дрона (корисно вночі, на відстані)
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(skin.accent), transparent: true, opacity: 0.0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
    sp.scale.setScalar(def.radius * 3.2);
    model.add(sp);
    model.userData.glow = sp;
  }
  model.userData.def = def;
  model.userData.skin = skin;
  return model;
}

/**
 * Оновлення анімації пропелерів/діодів.
 * throttle 0..1, dt — крок, t — час, camDist — відстань до камери (для вимкнення розмиття)
 */
export function animateDrone(model, dt, throttle, t, alive = true, nightFactor = 0, camDist = 0) {
  const ud = model.userData;
  const rpm = alive ? (18 + throttle * 80) : 0; // рад/с (візуально)
  const blur = THREE.MathUtils.clamp((rpm - 55) / 40, 0, 0.55);
  for (const r of ud.rotors) {
    r.rotation.y += r.userData.dir * rpm * dt;
    const d = r.userData.disc;
    d.material.opacity = THREE.MathUtils.lerp(d.material.opacity, alive ? blur * 0.35 : 0, Math.min(1, dt * 10));
    r.userData.prop.visible = alive ? blur < 0.5 : true;
  }
  for (const l of ud.leds) {
    if (l.kind === 'nav') l.mesh.visible = true;
    else l.mesh.visible = ((t * 1.4 + l.ph) % 1) < 0.08 || ((t * 1.4 + l.ph) % 1 > 0.18 && (t * 1.4 + l.ph) % 1 < 0.26);
  }
  if (ud.glow) {
    const far = THREE.MathUtils.clamp((camDist - 30) / 250, 0, 1);
    ud.glow.material.opacity = (0.15 + nightFactor * 0.35) * far * (alive ? 1 : 0);
  }
}

export function setDroneSkin(model, skin) {
  // перебудовуємо матеріали за кешем — простіше перестворити модель, тому повертаємо нову групу
  const fresh = createDroneModel(model.userData.id, skin);
  return fresh;
}
