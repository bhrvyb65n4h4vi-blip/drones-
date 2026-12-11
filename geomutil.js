// Допоміжні функції для геометрії: злиття з вершинними кольорами
import * as THREE from 'three';

const _m = new THREE.Matrix4();
const _n = new THREE.Matrix3();
const _v = new THREE.Vector3();

/**
 * Зливає список частин у одну BufferGeometry з вершинними кольорами.
 * parts: [{geo, color:0xRRGGBB|[r,g,b]|THREE.Color, matrix?:THREE.Matrix4}]
 */
export function mergeColored(parts) {
  let vCount = 0, iCount = 0;
  const prepared = parts.map((p) => {
    const g = p.geo.index ? p.geo : p.geo;
    vCount += g.attributes.position.count;
    iCount += g.index ? g.index.count : g.attributes.position.count;
    return p;
  });
  const pos = new Float32Array(vCount * 3);
  const nor = new Float32Array(vCount * 3);
  const col = new Float32Array(vCount * 3);
  const idx = new Uint32Array(iCount);
  let vo = 0, io = 0;
  const c = new THREE.Color();
  for (const p of prepared) {
    const g = p.geo;
    const pa = g.attributes.position, na = g.attributes.normal;
    const m = p.matrix || _m.identity();
    _n.getNormalMatrix(m);
    if (Array.isArray(p.color)) c.setRGB(p.color[0], p.color[1], p.color[2]);
    else c.set(p.color === undefined ? 0xffffff : p.color);
    for (let i = 0; i < pa.count; i++) {
      _v.fromBufferAttribute(pa, i).applyMatrix4(m);
      pos[(vo + i) * 3] = _v.x; pos[(vo + i) * 3 + 1] = _v.y; pos[(vo + i) * 3 + 2] = _v.z;
      if (na) {
        _v.fromBufferAttribute(na, i).applyMatrix3(_n).normalize();
        nor[(vo + i) * 3] = _v.x; nor[(vo + i) * 3 + 1] = _v.y; nor[(vo + i) * 3 + 2] = _v.z;
      }
      col[(vo + i) * 3] = c.r; col[(vo + i) * 3 + 1] = c.g; col[(vo + i) * 3 + 2] = c.b;
    }
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) idx[io + i] = g.index.getX(i) + vo;
      io += g.index.count;
    } else {
      for (let i = 0; i < pa.count; i++) idx[io + i] = vo + i;
      io += pa.count;
    }
    vo += pa.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  out.computeBoundingBox();
  return out;
}

export function T(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
  return m;
}

export function disposeObject(obj) {
  obj.traverse((o) => {
    if (o.geometry && !o.geometry.userData?.shared) o.geometry.dispose();
    if (o.material && !o.material.userData?.shared) {
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      ms.forEach((m) => { for (const k in m) { if (m[k] && m[k].isTexture && !m[k].userData?.shared) m[k].dispose(); } m.dispose(); });
    }
  });
}
