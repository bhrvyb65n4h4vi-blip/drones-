// Небо, час доби, світло, туман, хмари, дощ
import * as THREE from 'three';
import { WEATHER, QUALITY, DAY_LENGTH_SEC } from './config.js';
import { clamp, lerp, smoothstep, mulberry32 } from './util.js';
import { makeCloudTexture } from './textures.js';

export const SKY_UNIFORMS = { uNight: { value: 0 }, uSkyTint: { value: new THREE.Color(0x8fb4e0) } };

const KEYS = [-0.3, -0.12, 0.0, 0.12, 0.35, 1.0];
const C = (arr) => arr.map((h) => new THREE.Color(h));
const PAL = {
  zenith:  C([0x02030a, 0x080f2a, 0x22366a, 0x2c5ca8, 0x2a6fd1, 0x2468c8]),
  horizon: C([0x070d1a, 0x1a2240, 0xe0794a, 0xf0b27a, 0xa8cdf0, 0xb9dcff]),
  fog:     C([0x060a12, 0x121828, 0xa8695a, 0xc9b0a0, 0xa9c4da, 0xb7d0e4]),
  sun:     C([0xff6a2a, 0xff7a3a, 0xff8a45, 0xffc58a, 0xfff0d8, 0xfff6e8]),
  hemiSky: C([0x0a1020, 0x151c34, 0x6a6f9a, 0x9bb4d8, 0xb4d2f4, 0xc2dcff]),
  hemiGnd: C([0x07090c, 0x0c0e12, 0x3a3030, 0x4a4438, 0x56502e, 0x5a5a38]),
};
const SUNI = [0, 0, 0.7, 2.2, 3.1, 3.5];
const HEMI = [0.16, 0.2, 0.38, 0.62, 0.85, 0.95];

function sampleKeys(list, e, out) {
  if (e <= KEYS[0]) return out.copy(list[0]);
  for (let i = 0; i < KEYS.length - 1; i++) {
    if (e <= KEYS[i + 1]) {
      const t = (e - KEYS[i]) / (KEYS[i + 1] - KEYS[i]);
      return out.copy(list[i]).lerp(list[i + 1], t);
    }
  }
  return out.copy(list[list.length - 1]);
}
function sampleNum(arr, e) {
  if (e <= KEYS[0]) return arr[0];
  for (let i = 0; i < KEYS.length - 1; i++) {
    if (e <= KEYS[i + 1]) return lerp(arr[i], arr[i + 1], (e - KEYS[i]) / (KEYS[i + 1] - KEYS[i]));
  }
  return arr[arr.length - 1];
}

const SKY_VS = `
varying vec3 vDir;
void main(){
  vDir = normalize(position);
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww * vec4(1.0,1.0,1.0,1.0);
  gl_Position.z = p.w * 0.99995;
}`;
const SKY_FS = `
varying vec3 vDir;
uniform vec3 uZenith, uHorizon, uFog, uSunDir, uSunColor, uMoonDir;
uniform float uNight, uSunVis, uCloudDark;
void main(){
  vec3 d = normalize(vDir);
  float h = d.y;
  float t = pow(clamp(h, 0.0, 1.0), 0.5);
  vec3 col = mix(uHorizon, uZenith, t);
  col = mix(col, uFog, exp(-abs(h) * 7.0) * 0.55);
  if (h < 0.0) col = mix(col, uFog, smoothstep(0.0, -0.25, h));
  float sd = max(dot(d, uSunDir), 0.0);
  vec3 glow = uSunColor * (pow(sd, 1400.0) * 14.0 + pow(sd, 90.0) * 0.55 + pow(sd, 7.0) * 0.22);
  col += glow * uSunVis * (1.0 - uCloudDark * 0.8);
  float md = max(dot(d, uMoonDir), 0.0);
  col += vec3(0.8, 0.86, 1.0) * (smoothstep(0.99935, 0.99965, md) * 1.2 + pow(md, 120.0) * 0.12) * uNight * (1.0 - uCloudDark);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const RAIN_VS = `
attribute float aEnd;
attribute float aRand;
uniform float uTime, uFall, uInt;
uniform vec3 uCam, uBox;
uniform vec2 uWind;
varying float vA;
void main(){
  vec3 p = position * uBox;
  p.y -= uTime * uFall * (0.85 + aRand * 0.3);
  p.xz += uWind * uTime;
  p = mod(p - uCam + uBox * 0.5, uBox) + uCam - uBox * 0.5;
  vec3 dir = normalize(vec3(uWind.x, -uFall, uWind.y));
  p -= dir * aEnd * (0.9 + aRand * 0.8);
  vA = (1.0 - aEnd * 0.8) * 0.55;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  if (aRand > uInt) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const RAIN_FS = `
uniform vec3 uColor;
varying float vA;
void main(){ gl_FragColor = vec4(uColor, vA); }`;

export class Sky {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.hour = 9;
    this.speed = 1;      // множник швидкості (1 = DAY_LENGTH_SEC на добу)
    this.weatherName = 'clear';
    this.w = { ...WEATHER.clear };
    this.wTarget = { ...WEATHER.clear };
    this.q = QUALITY.medium;
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.moonDir = new THREE.Vector3(0, -1, 0);
    this.elev = 1;
    this.night = 0;
    this.time = 0;
    this.windDir = 0.8;
    this.wind = new THREE.Vector3();
    this._tmp = new THREE.Color();
    this._envTimer = 0;
    this._lastEnvHour = -99;

    // небесний купол
    this.uniforms = {
      uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uFog: { value: new THREE.Color() },
      uSunDir: { value: this.sunDir }, uSunColor: { value: new THREE.Color() }, uMoonDir: { value: this.moonDir },
      uNight: { value: 0 }, uSunVis: { value: 1 }, uCloudDark: { value: 0 },
    };
    this.skyMat = new THREE.ShaderMaterial({ vertexShader: SKY_VS, fragmentShader: SKY_FS, uniforms: this.uniforms, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false });
    this.skyGeo = new THREE.SphereGeometry(1, 32, 20);
    this.dome = new THREE.Mesh(this.skyGeo, this.skyMat);
    this.dome.scale.setScalar(6000);
    this.dome.renderOrder = -1000;
    this.dome.frustumCulled = false;
    scene.add(this.dome);

    // зорі
    {
      const n = 1400, pos = new Float32Array(n * 3), rnd = mulberry32(12);
      for (let i = 0; i < n; i++) {
        const u = rnd() * 2 - 1, a = rnd() * 6.2832, r = Math.sqrt(1 - u * u);
        pos[i * 3] = Math.cos(a) * r * 5500; pos[i * 3 + 1] = Math.abs(u) * 5500 * 0.98 + 40; pos[i * 3 + 2] = Math.sin(a) * r * 5500;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      this.starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false });
      this.stars = new THREE.Points(g, this.starMat);
      this.stars.renderOrder = -999;
      this.stars.frustumCulled = false;
      scene.add(this.stars);
    }

    // світло
    this.hemi = new THREE.HemisphereLight(0xb4d2f4, 0x56502e, 0.9);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff0d8, 3);
    this.sun.castShadow = false;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.5;
    scene.add(this.sun); scene.add(this.sun.target);
    this.moon = new THREE.DirectionalLight(0x8fa8ff, 0.0);
    scene.add(this.moon); scene.add(this.moon.target);
    scene.fog = new THREE.FogExp2(0xb7d0e4, 0.0003);
    this.focus = new THREE.Vector3();

    // хмари
    this.cloudTex = makeCloudTexture();
    this.cloudMat = new THREE.SpriteMaterial({ map: this.cloudTex, color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false, fog: false });
    this.cloudGroup = new THREE.Group();
    scene.add(this.cloudGroup);
    this.clouds = [];
    const rnd = mulberry32(55);
    for (let i = 0; i < 56; i++) {
      const s = new THREE.Sprite(this.cloudMat);
      const sz = 420 + rnd() * 900;
      s.scale.set(sz, sz * (0.45 + rnd() * 0.2), 1);
      s.userData = { ox: (rnd() * 2 - 1) * 3800, oz: (rnd() * 2 - 1) * 3800, y: 520 + rnd() * 800, rank: rnd() };
      this.cloudGroup.add(s);
      this.clouds.push(s);
    }
    this.cloudOffset = new THREE.Vector2();

    // дощ
    this._buildRain(3500);

    // середовище для відбиттів (PMREM)
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envScene = new THREE.Scene();
    this.envMesh = new THREE.Mesh(this.skyGeo, this.skyMat);
    this.envMesh.scale.setScalar(50);
    this.envScene.add(this.envMesh);
    this.envRT = null;

    this.setTime(this.hour, true);
  }

  _buildRain(n) {
    if (this.rain) { this.scene.remove(this.rain); this.rain.geometry.dispose(); }
    const pos = new Float32Array(n * 2 * 3), end = new Float32Array(n * 2), rnd = new Float32Array(n * 2);
    const r = mulberry32(8);
    for (let i = 0; i < n; i++) {
      const x = r(), y = r(), z = r(), rr = r();
      for (let k = 0; k < 2; k++) {
        const j = i * 2 + k;
        pos[j * 3] = x; pos[j * 3 + 1] = y; pos[j * 3 + 2] = z;
        end[j] = k; rnd[j] = rr;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
    g.setAttribute('aRand', new THREE.BufferAttribute(rnd, 1));
    this.rainUniforms = {
      uTime: { value: 0 }, uFall: { value: 26 }, uInt: { value: 0 }, uCam: { value: new THREE.Vector3() },
      uBox: { value: new THREE.Vector3(70, 45, 70) }, uWind: { value: new THREE.Vector2(3, 1) }, uColor: { value: new THREE.Color(0xbfd4e8) },
    };
    const m = new THREE.ShaderMaterial({ vertexShader: RAIN_VS, fragmentShader: RAIN_FS, uniforms: this.rainUniforms, transparent: true, depthWrite: false, fog: false });
    this.rain = new THREE.LineSegments(g, m);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.scene.add(this.rain);
  }

  setQuality(qName) {
    this.q = QUALITY[qName] || QUALITY.medium;
    const sz = this.q.shadows;
    this.sun.castShadow = sz > 0;
    if (sz > 0) {
      if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
      this.sun.shadow.mapSize.set(sz, sz);
      const ext = sz >= 4096 ? 160 : sz >= 2048 ? 130 : 100;
      const c = this.sun.shadow.camera;
      c.left = -ext; c.right = ext; c.top = ext; c.bottom = -ext; c.near = 10; c.far = 900;
      c.updateProjectionMatrix();
      this.shadowExt = ext;
    }
    this.cloudCount = this.q.clouds;
  }

  setTime(h, instant) {
    this.hour = ((h % 24) + 24) % 24;
    this._applyTime(instant);
  }
  setWeather(name, instant = false) {
    if (!WEATHER[name]) name = 'clear';
    this.weatherName = name;
    this.wTarget = { ...WEATHER[name] };
    if (instant) this.w = { ...WEATHER[name] };
  }

  _applyTime() {
    const e = ((this.hour - 6) / 24) * Math.PI * 2;
    this.sunDir.set(Math.cos(e), Math.sin(e), -0.3 * Math.sin(e) + 0.15).normalize();
    this.moonDir.copy(this.sunDir).multiplyScalar(-1);
    this.elev = this.sunDir.y;
    this.night = 1 - smoothstep(-0.2, 0.04, this.elev);
    this._colors();
  }

  _colors() {
    const e = this.elev, w = this.w;
    const dark = w.dark;
    const grey = new THREE.Color(0.38, 0.4, 0.43);
    const u = this.uniforms;
    sampleKeys(PAL.zenith, e, u.uZenith.value);
    sampleKeys(PAL.horizon, e, u.uHorizon.value);
    sampleKeys(PAL.fog, e, u.uFog.value);
    const lum = clamp(0.25 + smoothstep(-0.15, 0.3, e), 0, 1);
    for (const c of [u.uZenith.value, u.uHorizon.value, u.uFog.value]) c.lerp(grey.clone().multiplyScalar(lum), dark * 0.75);
    sampleKeys(PAL.sun, e, u.uSunColor.value);
    u.uNight.value = this.night;
    u.uSunVis.value = smoothstep(-0.08, 0.02, e);
    u.uCloudDark.value = dark * 0.9;
    SKY_UNIFORMS.uNight.value = this.night;
    SKY_UNIFORMS.uSkyTint.value.copy(u.uHorizon.value);

    this.scene.fog.color.copy(u.uFog.value);
    this.scene.fog.density = Math.max(w.fog * (1 + (1 - smoothstep(-0.1, 0.25, e)) * 0.35), this.minFog || 0);
    this.starMat.opacity = this.night * (1 - dark) * 0.95;

    const sunI = sampleNum(SUNI, e) * (1 - dark * 0.85);
    this.sun.intensity = sunI;
    this.sun.color.copy(u.uSunColor.value);
    this.hemi.intensity = sampleNum(HEMI, e) * (1 - dark * 0.3);
    sampleKeys(PAL.hemiSky, e, this.hemi.color);
    sampleKeys(PAL.hemiGnd, e, this.hemi.groundColor);
    this.moon.intensity = this.night * 0.5 * (1 - dark * 0.6);
    this.cloudMat.color.copy(u.uFog.value).lerp(new THREE.Color(1, 1, 1), 0.45 * (1 - dark)).multiplyScalar(0.55 + 0.6 * smoothstep(-0.2, 0.3, e));
    this.cloudMat.color.lerp(u.uSunColor.value, 0.2 * (1 - smoothstep(0.1, 0.4, e)) * smoothstep(-0.2, 0.0, e));
    if (this.rain) { this.rainUniforms.uColor.value.copy(u.uFog.value).lerp(new THREE.Color(0.8, 0.85, 0.92), 0.5); }
  }

  get timeString() {
    const h = Math.floor(this.hour), m = Math.floor((this.hour - h) * 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  // Поточний вітер (вектор, м/с)
  getWind(out) {
    out.set(Math.cos(this.windDir), 0, Math.sin(this.windDir)).multiplyScalar(this.w.wind);
    return out;
  }

  update(dt, cam, focusPos) {
    this.time += dt;
    // час
    if (this.speed > 0) {
      this.hour = (this.hour + dt * this.speed * (24 / DAY_LENGTH_SEC)) % 24;
    }
    // плавна зміна погоди
    let changed = this.speed > 0;
    for (const k of ['fog', 'wind', 'turb', 'rain', 'cloud', 'dark', 'thrust']) {
      const d = this.wTarget[k] - this.w[k];
      if (Math.abs(d) > 1e-6) { this.w[k] += d * Math.min(1, dt * 0.35); changed = true; }
    }
    this.windDir += Math.sin(this.time * 0.01) * dt * 0.02;
    if (changed) this._applyTime();

    // купол/зорі/хмари слідують за камерою
    const cp = cam.position;
    this.dome.position.copy(cp);
    this.stars.position.copy(cp);
    this.moonDir.copy(this.sunDir).multiplyScalar(-1);

    // світло слідкує за гравцем (шадоу-мапа прив'язана до сітки)
    const f = focusPos || cp;
    this.focus.copy(f);
    let fx = f.x, fy = f.y, fz = f.z;
    if (this.sun.castShadow) {
      const texel = (this.shadowExt * 2) / this.q.shadows;
      fx = Math.round(fx / texel) * texel; fz = Math.round(fz / texel) * texel; fy = Math.round(fy / texel) * texel;
    }
    const sunUp = Math.max(this.sunDir.y, 0.0);
    this.sun.position.set(fx + this.sunDir.x * 450, fy + this.sunDir.y * 450, fz + this.sunDir.z * 450);
    this.sun.target.position.set(fx, fy, fz);
    this.sun.visible = this.elev > -0.06;
    this.moon.position.set(f.x + this.moonDir.x * 300, f.y + Math.max(this.moonDir.y, 0.2) * 300, f.z + this.moonDir.z * 300);
    this.moon.target.position.copy(f);
    this.moon.visible = this.night > 0.05;
    void sunUp;

    // хмари
    const wind = this.w.wind;
    this.cloudOffset.x += Math.cos(this.windDir) * wind * dt * 3;
    this.cloudOffset.y += Math.sin(this.windDir) * wind * dt * 3;
    const R = 3800;
    const cover = clamp(this.w.cloud, 0, 1);
    const cnt = Math.min(this.clouds.length, Math.round(this.q.clouds * (0.35 + cover * 0.65)));
    for (let i = 0; i < this.clouds.length; i++) {
      const c = this.clouds[i];
      const ud = c.userData;
      const show = i < cnt && ud.rank < 0.25 + cover * 0.85;
      c.visible = show;
      if (!show) continue;
      let x = ((ud.ox + this.cloudOffset.x) % (R * 2));
      let z = ((ud.oz + this.cloudOffset.y) % (R * 2));
      if (x > R) x -= R * 2; if (x < -R) x += R * 2;
      if (z > R) z -= R * 2; if (z < -R) z += R * 2;
      c.position.set(cp.x + x, ud.y, cp.z + z);
    }
    this.cloudMat.opacity = 0.55 + cover * 0.35;

    // дощ
    const r = this.w.rain;
    this.rain.visible = r > 0.02;
    if (this.rain.visible) {
      const u = this.rainUniforms;
      u.uTime.value = this.time;
      u.uCam.value.copy(cp);
      u.uInt.value = clamp(r * 0.55 * this.q.particles, 0, 1);
      u.uWind.value.set(Math.cos(this.windDir) * wind * 0.5, Math.sin(this.windDir) * wind * 0.5);
    }

    // оновлення відбиттів
    this._envTimer -= dt;
    if (this._envTimer <= 0 && Math.abs(this.hour - this._lastEnvHour) > 0.15) this.updateEnvironment();
    else if (this._envTimer <= 0) this._envTimer = 3;
  }

  updateEnvironment() {
    this._envTimer = 8;
    this._lastEnvHour = this.hour;
    try {
      this.envMesh.position.set(0, 0, 0);
      const rt = this.pmrem.fromScene(this.envScene, 0.02, 0.1, 100);
      if (this.envRT) this.envRT.dispose();
      this.envRT = rt;
      this.scene.environment = rt.texture;
      this.scene.environmentIntensity = 0.55 + 0.45 * smoothstep(-0.2, 0.3, this.elev);
    } catch (e) {
      console.warn('PMREM environment update failed', e);
    }
  }
}
