// UKRAINIAN DRONE WARS — глобальна конфігурація
export const VERSION = '1.0.0';
export const PROTOCOL = 1;

export const MAP = {
  size: 4000,
  half: 2000,
  seed: 1991,
  waterLevel: 0,
  chunk: 500,          // розмір чанка, м
  ceiling: 900,        // максимальна висота польоту, м
  softBorder: 1850,    // після цього повертаємо гравця в зону польоту
  hardBorder: 2050,
};

export const G = 9.81;

// Найближчі "стартові майданчики" (відновлюють цілісність)
export const SPAWN = { x: 60, z: 120, radius: 45 };

// ─────────────────────────────────────────────────────────────
// Дрони (усі моделі вигадані, ігрові)
// vmax — приблизна гранична швидкість при максимальному нахилі, м/с
// twr — відношення тяги до ваги
// ─────────────────────────────────────────────────────────────
export const DRONES = {
  zhaivoronok: {
    id: 'zhaivoronok', name: 'Жайворонок', latin: 'ZHAIVORONOK', cls: 'Легкий розвідувальний',
    desc: 'Тихий і стабільний квадрокоптер зі стабілізованою камерою. Ідеальний для дослідження карти.',
    mass: 1.4, twr: 2.2, maxTilt: 30, vmax: 24, climb: 6, descend: 5, yawRate: 105, resp: 0.2,
    kp: 4.2, c1: 0.18, wind: 1.0, fragile: 0.8, radius: 0.55, acro: 240, hp: 100,
    boost: 1.25, pulseCd: 1.6, hover: 0.45,
    cam: { fov: 78, fpvTilt: 8, dist: 4.2, height: 1.3 },
    sound: { base: 150, wave: 'triangle', rotors: 4, whine: 0.5, gain: 0.9 },
    stats: { speed: 0.35, agility: 0.45, stability: 0.95, durability: 0.6, climb: 0.45 },
    rotors: 4,
  },
  strila: {
    id: 'strila', name: 'Стріла', latin: 'STRILA', cls: 'Швидкісний',
    desc: 'Гібрид з крилом і чотирма гвинтами. Розганяється значно швидше за інших, але вимагає плавних рухів.',
    mass: 2.2, twr: 2.6, maxTilt: 46, vmax: 46, climb: 8, descend: 8, yawRate: 135, resp: 0.14,
    kp: 4.6, c1: 0.10, wind: 0.8, fragile: 1.0, radius: 0.7, acro: 300, hp: 100,
    boost: 1.3, pulseCd: 1.5, hover: 0.4,
    cam: { fov: 88, fpvTilt: 18, dist: 5.5, height: 1.4 },
    sound: { base: 190, wave: 'sawtooth', rotors: 4, whine: 0.9, gain: 0.85 },
    stats: { speed: 0.85, agility: 0.7, stability: 0.55, durability: 0.5, climb: 0.7 },
    rotors: 4,
  },
  buhai: {
    id: 'buhai', name: 'Бугай', latin: 'BUHAI', cls: 'Важкий аркадний',
    desc: 'Потужний гексакоптер. Повільний на розворотах, але міцний і майже не відчуває вітру.',
    mass: 9, twr: 1.9, maxTilt: 27, vmax: 22, climb: 5, descend: 6, yawRate: 78, resp: 0.34,
    kp: 3.0, c1: 0.25, wind: 0.35, fragile: 0.4, radius: 1.0, acro: 180, hp: 160,
    boost: 1.2, pulseCd: 1.8, hover: 0.52,
    cam: { fov: 75, fpvTilt: 6, dist: 6.8, height: 1.8 },
    sound: { base: 95, wave: 'sawtooth', rotors: 6, whine: 0.25, gain: 1.15 },
    stats: { speed: 0.3, agility: 0.2, stability: 0.85, durability: 0.95, climb: 0.35 },
    rotors: 6,
  },
  blyskavka: {
    id: 'blyskavka', name: 'Блискавка', latin: 'BLYSKAVKA', cls: 'Спортивний FPV',
    desc: 'Легкий 5-дюймовий гоночний FPV з величезною тягою. Піддається вправним пілотам, дуже чутливий.',
    mass: 0.7, twr: 4.5, maxTilt: 62, vmax: 54, climb: 14, descend: 12, yawRate: 230, resp: 0.075,
    kp: 6.0, c1: 0.06, wind: 1.35, fragile: 1.4, radius: 0.35, acro: 420, hp: 80,
    boost: 1.18, pulseCd: 1.5, hover: 0.25,
    cam: { fov: 105, fpvTilt: 32, dist: 3.4, height: 1.0 },
    sound: { base: 280, wave: 'sawtooth', rotors: 4, whine: 1.0, gain: 0.8 },
    stats: { speed: 0.95, agility: 1.0, stability: 0.25, durability: 0.3, climb: 1.0 },
    rotors: 4,
  },
  kozak: {
    id: 'kozak', name: 'Козак', latin: 'KOZAK', cls: 'Командний',
    desc: 'Збалансований квадрокоптер з захисними кільцями та потужним прискорювачем для командних змагань.',
    mass: 3.0, twr: 2.4, maxTilt: 38, vmax: 36, climb: 8, descend: 7, yawRate: 130, resp: 0.16,
    kp: 4.4, c1: 0.14, wind: 0.7, fragile: 0.65, radius: 0.85, acro: 280, hp: 130,
    boost: 1.5, pulseCd: 0.9, hover: 0.42,
    cam: { fov: 84, fpvTilt: 14, dist: 5.0, height: 1.5 },
    sound: { base: 130, wave: 'square', rotors: 4, whine: 0.6, gain: 0.8 },
    stats: { speed: 0.6, agility: 0.6, stability: 0.7, durability: 0.75, climb: 0.65 },
    rotors: 4,
  },
};
export const DRONE_ORDER = ['zhaivoronok', 'strila', 'buhai', 'blyskavka', 'kozak'];

// Забарвлення
export const SKINS = [
  { id: 'blue',   name: 'Блакить',   primary: '#1f6feb', accent: '#ffd500', camo: false },
  { id: 'khaki',  name: 'Хакі',      primary: '#5b6b3a', accent: '#c9b87a', camo: false },
  { id: 'carbon', name: 'Карбон',    primary: '#22252b', accent: '#00d1ff', camo: false },
  { id: 'grey',   name: 'Сірий',     primary: '#69727d', accent: '#ff9f1c', camo: false },
  { id: 'snow',   name: 'Сніг',      primary: '#e8edf2', accent: '#1f6feb', camo: false },
  { id: 'poppy',  name: 'Мак',       primary: '#b3202a', accent: '#f4f4f4', camo: false },
  { id: 'sun',    name: 'Соняшник',  primary: '#ffd500', accent: '#1f6feb', camo: false },
  { id: 'pixel',  name: 'Піксель',   primary: '#56653a', accent: '#d0b86a', camo: true },
];

export const TEAMS = [
  { id: 0, name: 'Блакитні', color: '#2f81f7', hex: 0x2f81f7 },
  { id: 1, name: 'Жовті', color: '#ffd500', hex: 0xffd500 },
];

// Графічні пресети
export const QUALITY = {
  low:    { label: 'Low',    pixelRatio: 0.7,  shadows: 0,    draw: 1300, trees: 0.22, particles: 0.35, clouds: 12, seg: 20, bloom: false, aa: false, maxTreeChunks: 10 },
  medium: { label: 'Medium', pixelRatio: 1.0,  shadows: 1024, draw: 1900, trees: 0.5,  particles: 0.65, clouds: 22, seg: 32, bloom: false, aa: false, maxTreeChunks: 16 },
  high:   { label: 'High',   pixelRatio: 1.5,  shadows: 2048, draw: 2700, trees: 0.85, particles: 1.0,  clouds: 34, seg: 48, bloom: false, aa: true,  maxTreeChunks: 24 },
  ultra:  { label: 'Ultra',  pixelRatio: 2.0,  shadows: 4096, draw: 3800, trees: 1.0,  particles: 1.6,  clouds: 48, seg: 64, bloom: true,  aa: true,  maxTreeChunks: 36 },
};

// Погода
export const WEATHER = {
  clear:  { label: 'Ясно',        fog: 0.00028, wind: 2.5, turb: 0.10, rain: 0, cloud: 0.25, dark: 0.0, thrust: 1.0 },
  cloudy: { label: 'Хмарно',      fog: 0.00038, wind: 5.5, turb: 0.28, rain: 0, cloud: 0.8,  dark: 0.18, thrust: 1.0 },
  fog:    { label: 'Туман',       fog: 0.0030,  wind: 1.5, turb: 0.08, rain: 0, cloud: 0.5,  dark: 0.12, thrust: 1.0 },
  rain:   { label: 'Дощ',         fog: 0.0011,  wind: 7.5, turb: 0.48, rain: 1, cloud: 1.0,  dark: 0.35, thrust: 0.97 },
  storm:  { label: 'Буря',        fog: 0.0015,  wind: 13,  turb: 0.95, rain: 1.6, cloud: 1.0, dark: 0.5,  thrust: 0.93 },
};

// Час доби (години) для швидкого вибору
export const TIME_PRESETS = [
  { id: 'cycle', label: 'Цикл дня', hour: 9.0, speed: 1 },
  { id: 'dawn',  label: 'Світанок', hour: 5.9, speed: 0 },
  { id: 'noon',  label: 'День',     hour: 12.5, speed: 0 },
  { id: 'dusk',  label: 'Захід',    hour: 18.2, speed: 0 },
  { id: 'night', label: 'Ніч',      hour: 23.5, speed: 0 },
];
export const DAY_LENGTH_SEC = 1500; // тривалість доби при "Циклі дня"

// Дії керування (ПК)
export const ACTIONS = {
  forward:   { label: 'Вперед',          def: ['KeyW', 'ArrowUp'] },
  back:      { label: 'Назад',           def: ['KeyS', 'ArrowDown'] },
  left:      { label: 'Вліво',           def: ['KeyA', 'ArrowLeft'] },
  right:     { label: 'Вправо',          def: ['KeyD', 'ArrowRight'] },
  up:        { label: 'Набір висоти',    def: ['Space'] },
  down:      { label: 'Зниження',        def: ['ControlLeft', 'KeyX'] },
  yawLeft:   { label: 'Поворот вліво',   def: ['KeyQ'] },
  yawRight:  { label: 'Поворот вправо',  def: ['KeyE'] },
  boost:     { label: 'Прискорення',     def: ['ShiftLeft', 'ShiftRight'] },
  camera:    { label: 'Змінити камеру',  def: ['KeyC'] },
  pulse:     { label: 'Імпульс-мітка',   def: ['KeyF'] },
  brake:     { label: 'Гальмо/завис',    def: ['KeyH'] },
  flightMode:{ label: 'Режим польоту',   def: ['KeyT'] },
  respawn:   { label: 'Повернутись на старт', def: ['KeyR'] },
  modeAction:{ label: 'Дія режиму (старт)', def: ['KeyG'] },
  chat:      { label: 'Чат',             def: ['Enter'] },
  players:   { label: 'Список гравців',  def: ['Tab'] },
  map:       { label: 'Велика мапа',     def: ['KeyM'] },
  hud:       { label: 'Сховати HUD',     def: ['KeyU'] },
};

export const DEFAULT_SETTINGS = {
  name: '',
  drone: 'zhaivoronok',
  skin: { primary: '#1f6feb', accent: '#ffd500', camo: false },
  quality: 'auto',
  fpsCap: 0,
  fov: 0,                 // 0 = за замовчуванням дрона
  sens: 1.0,
  camDist: 1.0,
  invertY: false,
  mouseMode: 'yaw',       // yaw | off
  flightMode: 'angle',    // angle | acro
  camShake: 1.0,
  vol: { master: 0.7, engine: 0.8, ambient: 0.6, ui: 0.7 },
  keys: {},
  hud: { minimap: true, fps: true, names: true, minimapRotate: true },
  touchLayout: {},
  touchScale: 1.0,
  ice: '',                // власні ICE/TURN сервери (JSON)
  lastRoom: '',
  tutorialDone: false,
};

export function randomCode(len = 5) {
  const al = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  const arr = new Uint32Array(len);
  (crypto || window.crypto).getRandomValues(arr);
  for (let i = 0; i < len; i++) s += al[arr[i] % al.length];
  return s;
}
