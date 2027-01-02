/**
 * Unity Shuriken ParticleSystem simulator for arkpedia-l2d-assets layerParticles.json (v1).
 * Implements deterministic hashed per-particle RNG, cubic Hermite curves, gradients, shapes,
 * velocity/orbital/force/limit/noise/inherit/size/rotation/color/sheet/custom modules,
 * emitter timelines, BoneFollower placement, prewarm, and sub-emitters.
 */

import { evalBoneFollower2D } from './layerRenderer.js';

// ---------------------------------------------------------------------------
// Deterministic RNG (Wellons lowbias32 + Marsaglia XorShift128)
// ---------------------------------------------------------------------------

function mix32(x) {
  x >>>= 0;
  x = (x ^ (x >>> 16)) >>> 0;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x >>> 0;
}

function playSeed(modelSeed, systemIndex, playCount) {
  return mix32((mix32((mix32(modelSeed >>> 0) ^ (systemIndex >>> 0)) >>> 0) ^ (playCount >>> 0)) >>> 0);
}

function particleWord(seed, key) {
  return mix32(((seed >>> 0) ^ mix32((key + 1) >>> 0)) >>> 0);
}

function particleRandom(seed, key) {
  return (particleWord(seed, key) >>> 9) / 8388607.0;
}

class XorShift128 {
  constructor(seed) {
    this.x = seed >>> 0;
    this.y = (Math.imul(this.x, 1812433253) + 1) >>> 0;
    this.z = (Math.imul(this.y, 1812433253) + 1) >>> 0;
    this.w = (Math.imul(this.z, 1812433253) + 1) >>> 0;
  }

  nextU32() {
    const t = (this.x ^ ((this.x << 11) >>> 0)) >>> 0;
    this.x = this.y;
    this.y = this.z;
    this.z = this.w;
    this.w = (this.w ^ (this.w >>> 19) ^ t ^ (t >>> 8)) >>> 0;
    return this.w;
  }

  value() {
    return (this.nextU32() & 0x7fffff) / 8388607.0;
  }

  range(a, b) {
    return a + (b - a) * this.value();
  }

  unitVector() {
    const z = this.range(-1, 1);
    const a = this.range(0, Math.PI * 2);
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    return [r * Math.cos(a), r * Math.sin(a), z];
  }
}

class KeyedStream {
  constructor(seed, first, count) {
    this.seed = seed >>> 0;
    this.first = first;
    this.count = count;
    this.n = 0;
  }

  value() {
    if (this.n >= this.count) return 0.5;
    return particleRandom(this.seed, this.first + this.n++);
  }

  range(a, b) {
    return a + (b - a) * this.value();
  }

  unitVector() {
    const z = this.range(-1, 1);
    const a = this.range(0, Math.PI * 2);
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    return [r * Math.cos(a), r * Math.sin(a), z];
  }
}

const RAND_KEYS = [
  'size', 'sizeY', 'sizeZ', 'rotX', 'rotY', 'rotZ', 'color', 'velX', 'velY', 'velZ', 'orbX', 'orbY', 'orbZ',
  'offX', 'offY', 'offZ', 'radial', 'speedMod', 'limit', 'limitX', 'limitY', 'limitZ', 'forceX', 'forceY',
  'forceZ', 'gravity', 'noise', 'noiseY', 'noiseZ', 'noisePos', 'frame', 'startFrame', 'row', 'custom0_0',
  'custom0_1', 'custom0_2', 'custom0_3', 'custom1_0', 'custom1_1', 'custom1_2', 'custom1_3', 'customColor0',
  'customColor1', 'inherit', 'noiseOffset', 'trail',
];
const START_KEYS = [
  'startSpeed', 'startLifetime', 'startSizeX', 'startSizeY', 'startSizeZ',
  'startRotationX', 'startRotationY', 'startRotationZ', 'flip', 'startColor',
];
const SHAPE_DRAWS = 16;
const MAX_SUB_LINKS = 8;

const RANDOM_KEY = {};
{
  let idx = 0;
  for (const k of RAND_KEYS) RANDOM_KEY[k] = idx++;
  for (const k of START_KEYS) RANDOM_KEY[k] = idx++;
  for (let i = 0; i < SHAPE_DRAWS; i++) RANDOM_KEY[`shape${i}`] = idx++;
  for (let i = 0; i < MAX_SUB_LINKS; i++) RANDOM_KEY[`sub${i}`] = idx++;
  for (let i = 0; i < MAX_SUB_LINKS; i++) RANDOM_KEY[`subSeed${i}`] = idx++;
}

// ---------------------------------------------------------------------------
// Curves & Gradients
// ---------------------------------------------------------------------------

function repeatVal(t, len) {
  if (len <= 0) return 0;
  return Math.min(Math.max(t - Math.floor(t / len) * len, 0), len);
}

function pingPongVal(t, len) {
  const r = repeatVal(t, len * 2);
  return len - Math.abs(r - len);
}

function evalKeys(keys, t, pre, post) {
  const n = keys.length >> 2;
  if (n === 0) return 0;
  if (n === 1) return keys[1];
  const beg = keys[0];
  const end = keys[(n - 1) * 4];
  if (t < beg) {
    if (pre === 0) t = beg + pingPongVal(t - beg, end - beg);
    else if (pre === 1) t = beg + repeatVal(t - beg, end - beg);
    else t = beg;
  } else if (t > end) {
    if (post === 0) t = beg + pingPongVal(t - beg, end - beg);
    else if (post === 1) t = beg + repeatVal(t - beg, end - beg);
    else t = end;
  }
  let i = 0;
  while (i + 1 < n - 1 && keys[(i + 1) * 4] <= t) i++;
  const i0 = i * 4;
  const i1 = (i + 1) * 4;
  const t0 = keys[i0];
  const v0 = keys[i0 + 1];
  const outSlope = keys[i0 + 3];
  const t1 = keys[i1];
  const v1 = keys[i1 + 1];
  const inSlope = keys[i1 + 2];
  if (outSlope === null || inSlope === null || !Number.isFinite(outSlope) || !Number.isFinite(inSlope)) {
    return v0;
  }
  const dx = t1 - t0;
  if (dx === 0) return v0;
  const s = (t - t0) / dx;
  const s2 = s * s;
  const s3 = s2 * s;
  const m0 = outSlope * dx;
  const m1 = inSlope * dx;
  return (2 * s3 - 3 * s2 + 1) * v0 + (s3 - 2 * s2 + s) * m0 + (s3 - s2) * m1 + (-2 * s3 + 3 * s2) * v1;
}

const WRAP_MAP = { pingPong: 0, repeat: 1, clamp: 2 };

function parseCurve(val) {
  if (typeof val === 'number') {
    return { mode: 0, scalar: val, minScalar: val, maxKeys: null, minKeys: null, preMax: 2, postMax: 2, preMin: 2, postMin: 2 };
  }
  const tag = val[0];
  if (tag === 'r') {
    return { mode: 3, scalar: val[2], minScalar: val[1], maxKeys: null, minKeys: null, preMax: 2, postMax: 2, preMin: 2, postMin: 2 };
  }
  if (tag === 'c') {
    const w = val[3];
    const pre = w ? WRAP_MAP[w[1]] : 2;
    const post = w ? WRAP_MAP[w[2]] : 2;
    return { mode: 1, scalar: val[1], minScalar: val[1], maxKeys: val[2], minKeys: null, preMax: pre, postMax: post, preMin: 2, postMin: 2 };
  }
  if (tag === 'cc') {
    const w = val[4];
    const preMin = w ? WRAP_MAP[w[1]] : 2;
    const postMin = w ? WRAP_MAP[w[2]] : 2;
    const preMax = w ? WRAP_MAP[w[3]] : 2;
    const postMax = w ? WRAP_MAP[w[4]] : 2;
    return { mode: 2, scalar: val[1], minScalar: val[1], maxKeys: val[3], minKeys: val[2], preMax, postMax, preMin, postMin };
  }
  return { mode: 0, scalar: 0, minScalar: 0, maxKeys: null, minKeys: null, preMax: 2, postMax: 2, preMin: 2, postMin: 2 };
}

function cloneCurve(c) {
  return { ...c };
}

function evalCurve(c, t, lerp = 1.0) {
  if (c.mode === 0) return c.scalar;
  if (c.mode === 3) return c.minScalar + (c.scalar - c.minScalar) * lerp;
  if (c.mode === 1) return evalKeys(c.maxKeys, t, c.preMax, c.postMax) * c.scalar;
  const lo = evalKeys(c.minKeys, t, c.preMin, c.postMin);
  const hi = evalKeys(c.maxKeys, t, c.preMax, c.postMax);
  return (lo + (hi - lo) * lerp) * c.scalar;
}

function isCurveRandom(c) {
  return c.mode === 2 || c.mode === 3;
}

function evalGradient(g, t) {
  const ct = Math.min(Math.max(t, 0), 1);
  const c = g.c;
  const a = g.a;
  const fixed = Boolean(g.fixed);
  let r = 1, gr = 1, b = 1, al = 1;

  // Color keys: [t, r, g, b, ...]
  const nc = c.length >> 2;
  if (nc === 1) {
    r = c[1]; gr = c[2]; b = c[3];
  } else if (fixed) {
    let idx = (nc - 1) * 4;
    for (let i = 0; i < nc; i++) {
      if (c[i * 4] > ct) { idx = i * 4; break; }
    }
    r = c[idx + 1]; gr = c[idx + 2]; b = c[idx + 3];
  } else if (ct <= c[0]) {
    r = c[1]; gr = c[2]; b = c[3];
  } else if (ct >= c[(nc - 1) * 4]) {
    const idx = (nc - 1) * 4;
    r = c[idx + 1]; gr = c[idx + 2]; b = c[idx + 3];
  } else {
    for (let i = 0; i < nc - 1; i++) {
      const t0 = c[i * 4];
      const t1 = c[(i + 1) * 4];
      if (ct >= t0 && ct <= t1) {
        const f = t1 === t0 ? 0 : (ct - t0) / (t1 - t0);
        r = c[i * 4 + 1] + (c[(i + 1) * 4 + 1] - c[i * 4 + 1]) * f;
        gr = c[i * 4 + 2] + (c[(i + 1) * 4 + 2] - c[i * 4 + 2]) * f;
        b = c[i * 4 + 3] + (c[(i + 1) * 4 + 3] - c[i * 4 + 3]) * f;
        break;
      }
    }
  }

  // Alpha keys: [t, a, ...]
  const na = a.length >> 1;
  if (na === 1) {
    al = a[1];
  } else if (fixed) {
    let idx = (na - 1) * 2;
    for (let i = 0; i < na; i++) {
      if (a[i * 2] > ct) { idx = i * 2; break; }
    }
    al = a[idx + 1];
  } else if (ct <= a[0]) {
    al = a[1];
  } else if (ct >= a[(na - 1) * 2]) {
    al = a[(na - 1) * 2 + 1];
  } else {
    for (let i = 0; i < na - 1; i++) {
      const t0 = a[i * 2];
      const t1 = a[(i + 1) * 2];
      if (ct >= t0 && ct <= t1) {
        const f = t1 === t0 ? 0 : (ct - t0) / (t1 - t0);
        al = a[i * 2 + 1] + (a[(i + 1) * 2 + 1] - a[i * 2 + 1]) * f;
        break;
      }
    }
  }

  return [r, gr, b, al];
}

function parseColor(val) {
  if (typeof val[0] !== 'string') {
    return { mode: 0, maxColor: [val[0], val[1], val[2], val[3]], minColor: [val[0], val[1], val[2], val[3]], minGrad: null, maxGrad: null };
  }
  const tag = val[0];
  if (tag === 'r') return { mode: 2, minColor: [...val[1]], maxColor: [...val[2]], minGrad: null, maxGrad: null };
  if (tag === 'g') return { mode: 1, minColor: null, maxColor: null, minGrad: val[1], maxGrad: val[1] };
  if (tag === 'gg') return { mode: 3, minColor: null, maxColor: null, minGrad: val[1], maxGrad: val[2] };
  if (tag === 'rg') return { mode: 4, minColor: null, maxColor: null, minGrad: val[1], maxGrad: val[1] };
  return { mode: 0, maxColor: [1, 1, 1, 1], minColor: [1, 1, 1, 1], minGrad: null, maxGrad: null };
}

function evalColor(cg, t, lerp = 1.0) {
  if (cg.mode === 0) return cg.maxColor;
  if (cg.mode === 1) return evalGradient(cg.maxGrad, t);
  if (cg.mode === 2) {
    return [
      cg.minColor[0] + (cg.maxColor[0] - cg.minColor[0]) * lerp,
      cg.minColor[1] + (cg.maxColor[1] - cg.minColor[1]) * lerp,
      cg.minColor[2] + (cg.maxColor[2] - cg.minColor[2]) * lerp,
      cg.minColor[3] + (cg.maxColor[3] - cg.minColor[3]) * lerp,
    ];
  }
  if (cg.mode === 3) {
    const a = evalGradient(cg.minGrad, t);
    const b = evalGradient(cg.maxGrad, t);
    return [
      a[0] + (b[0] - a[0]) * lerp,
      a[1] + (b[1] - a[1]) * lerp,
      a[2] + (b[2] - a[2]) * lerp,
      a[3] + (b[3] - a[3]) * lerp,
    ];
  }
  return evalGradient(cg.maxGrad, lerp);
}

function quantizeColor32(c) {
  return [
    Math.min(255, Math.max(0, Math.round(c[0] * 255))) / 255,
    Math.min(255, Math.max(0, Math.round(c[1] * 255))) / 255,
    Math.min(255, Math.max(0, Math.round(c[2] * 255))) / 255,
    Math.min(255, Math.max(0, Math.round(c[3] * 255))) / 255,
  ];
}

// ---------------------------------------------------------------------------
// 3D Vector / Quaternion / Pose helpers
// ---------------------------------------------------------------------------

export function qMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export function qAxisAngle(ax, ay, az, rad) {
  const s = Math.sin(rad * 0.5);
  return [ax * s, ay * s, az * s, Math.cos(rad * 0.5)];
}

export function qEulerRad(rx, ry, rz) {
  const qx = qAxisAngle(1, 0, 0, rx);
  const qy = qAxisAngle(0, 1, 0, ry);
  const qz = qAxisAngle(0, 0, 1, rz);
  return qMul(qMul(qy, qx), qz);
}

export function qEulerDeg(dx, dy, dz) {
  const k = Math.PI / 180;
  return qEulerRad(dx * k, dy * k, dz * k);
}

export function qRotate(q, v) {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

export function qConj(q) {
  return [-q[0], -q[1], -q[2], q[3]];
}

function vNorm(v, fb = [0, 0, 1]) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l < 1e-12 ? fb : [v[0] / l, v[1] / l, v[2] / l];
}

function mat3Vec(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function solve3(m, v) {
  const det =
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6]);
  if (Math.abs(det) < 1e-24) return [0, 0, 0];
  const inv = 1 / det;
  const x =
    (v[0] * (m[4] * m[8] - m[5] * m[7]) -
      m[1] * (v[1] * m[8] - m[5] * v[2]) +
      m[2] * (v[1] * m[7] - m[4] * v[2])) * inv;
  const y =
    (m[0] * (v[1] * m[8] - m[5] * v[2]) -
      v[0] * (m[3] * m[8] - m[5] * m[6]) +
      m[2] * (m[3] * v[2] - v[1] * m[6])) * inv;
  const z =
    (m[0] * (m[4] * v[2] - v[1] * m[7]) -
      m[1] * (m[3] * v[2] - v[1] * m[6]) +
      v[0] * (m[3] * m[7] - m[4] * m[6])) * inv;
  return [x, y, z];
}

function orbitVelocity(omega, rel, h) {
  const w = Math.hypot(omega[0], omega[1], omega[2]);
  if (h === 0 || w === 0) {
    return [
      omega[1] * rel[2] - omega[2] * rel[1],
      omega[2] * rel[0] - omega[0] * rel[2],
      omega[0] * rel[1] - omega[1] * rel[0],
    ];
  }
  const kx = omega[0] / w, ky = omega[1] / w, kz = omega[2] / w;
  const angle = w * h;
  const c = Math.cos(angle), s = Math.sin(angle);
  const [rx, ry, rz] = rel;
  const kd = kx * rx + ky * ry + kz * rz;
  const tx = rx * c + (ky * rz - kz * ry) * s + kx * kd * (1 - c);
  const ty = ry * c + (kz * rx - kx * rz) * s + ky * kd * (1 - c);
  const tz = rz * c + (kx * ry - ky * rx) * s + kz * kd * (1 - c);
  return [(tx - rx) / h, (ty - ry) / h, (tz - rz) / h];
}

class Pose {
  constructor(position = [0, 0, 0], rotation = [0, 0, 0, 1], linear = [1, 0, 0, 0, 1, 0, 0, 0, 1]) {
    this.position = position;
    this.rotation = rotation;
    this.linear = linear;
  }

  point(p) {
    const r = mat3Vec(this.linear, p);
    return [r[0] + this.position[0], r[1] + this.position[1], r[2] + this.position[2]];
  }

  vector(v) {
    return mat3Vec(this.linear, v);
  }

  inverseVector(v) {
    return solve3(this.linear, v);
  }

  inversePoint(p) {
    return solve3(this.linear, [p[0] - this.position[0], p[1] - this.position[1], p[2] - this.position[2]]);
  }
}

// ---------------------------------------------------------------------------
// Curl noise (smooth divergence-free noise matching particle_oracle)
// ---------------------------------------------------------------------------

function hash3(ix, iy, iz) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647)) >>> 0;
  h = Math.imul((h ^ (h >>> 13)) >>> 0, 1274126177) >>> 0;
  return (((h ^ (h >>> 16)) & 0xffff) / 65535.0) * 2.0 - 1.0;
}

function valueNoise(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const sz = fz * fz * (3 - 2 * fz);
  let out = 0;
  for (let dx = 0; dx <= 1; dx++) {
    const wx = dx ? sx : 1 - sx;
    for (let dy = 0; dy <= 1; dy++) {
      const wxy = wx * (dy ? sy : 1 - sy);
      for (let dz = 0; dz <= 1; dz++) {
        out += wxy * (dz ? sz : 1 - sz) * hash3(ix + dx, iy + dy, iz + dz);
      }
    }
  }
  return out;
}

function curlNoise(px, py, pz, octaves, octMult, octScale) {
  const e = 1e-3;
  const inv2e = 0.5 / e;
  let ox = 0, oy = 0, oz = 0;
  let amp = 1.0, freq = 1.0;
  const nOct = Math.max(1, octaves);
  for (let o = 0; o < nOct; o++) {
    const qx = px * freq, qy = py * freq, qz = pz * freq;
    const f0 = (x, y, z) => valueNoise(x, y, z);
    const f1 = (x, y, z) => valueNoise(x + 31.7, y + 17.3, z + 11.1);
    const f2 = (x, y, z) => valueNoise(x + 63.4, y + 34.6, z + 22.2);

    const dfz_dy = (f2(qx, qy + e, qz) - f2(qx, qy - e, qz)) * inv2e;
    const dfy_dz = (f1(qx, qy, qz + e) - f1(qx, qy, qz - e)) * inv2e;
    const dfx_dz = (f0(qx, qy, qz + e) - f0(qx, qy, qz - e)) * inv2e;
    const dfz_dx = (f2(qx + e, qy, qz) - f2(qx - e, qy, qz)) * inv2e;
    const dfy_dx = (f1(qx + e, qy, qz) - f1(qx - e, qy, qz)) * inv2e;
    const dfx_dy = (f0(qx, qy + e, qz) - f0(qx, qy - e, qz)) * inv2e;

    const k = amp * 0.25;
    ox += (dfz_dy - dfy_dz) * k;
    oy += (dfx_dz - dfz_dx) * k;
    oz += (dfy_dx - dfx_dy) * k;
    amp *= octMult;
    freq *= octScale;
  }
  return [ox, oy, oz];
}

// ---------------------------------------------------------------------------
// Emitter timelines
// ---------------------------------------------------------------------------

const TL_COL_WIDTHS = {
  t: 1, matrix: 12, rotation: 4, scale: 3, active: 1, tint: 4, speed: 1,
  'emission.rate': 1, 'emission.enabled': 1, 'emission.distance': 1,
  'main.startColor': 4, 'main.startSize': 1, 'main.gravity': 1,
  'noise.strength': 1, 'velocity.speedModifier': 1, 'shape.radius': 1,
  'size.multiplier': 1, 'trail.color': 4,
};
const TL_TAIL_WIDTHS = { amount: 1, border: 1, main: 1, dissolve: 1, st: 4, offset: 4, intensity: 2, color: 4 };
const TL_STEPPED = new Set(['active', 'emission.enabled']);

function colWidth(col) {
  if (TL_COL_WIDTHS[col]) return TL_COL_WIDTHS[col];
  const tail = col.slice(col.lastIndexOf('.') + 1);
  return TL_TAIL_WIDTHS[tail] || 1;
}

function sampleEmitterTimeline(timeline, t, stateName) {
  const line = stateName && timeline.states && timeline.states[stateName] ? timeline.states[stateName] : timeline;
  const frames = line.frames;
  if (!frames || frames.length === 0) return null;

  const length = line.length || 0;
  const loopFrom = line.loopFrom || 0;
  const loop = Boolean(line.loop);

  let sampleT = t < 0 ? 0 : t;
  let extraLoops = 0;
  let pastEnd = 0;
  if (sampleT > length) {
    if (loop && length > loopFrom) {
      const span = length - loopFrom;
      extraLoops = Math.floor((sampleT - loopFrom) / span);
      sampleT = loopFrom + ((sampleT - loopFrom) % span);
    } else {
      pastEnd = sampleT - length;
      sampleT = length;
    }
  }

  let i = 0;
  while (i + 1 < frames.length && frames[i + 1][0] <= sampleT) i++;
  const a = frames[i];
  const b = i + 1 < frames.length ? frames[i + 1] : a;
  const span = b[0] - a[0];
  const w = span > 0 ? (sampleT - a[0]) / span : 0;

  let loopStartFrame = null;
  const lastFrame = frames[frames.length - 1];
  if (extraLoops > 0) {
    let li = 0;
    while (li + 1 < frames.length && frames[li + 1][0] <= loopFrom) li++;
    loopStartFrame = frames[li];
  }

  const out = {};
  let at = 0;
  for (const col of timeline.columns) {
    const n = colWidth(col);
    if (TL_STEPPED.has(col)) {
      out[col] = a[at];
    } else if (n === 1) {
      out[col] = a[at] + (b[at] - a[at]) * w;
    } else {
      const arr = new Array(n);
      for (let k = 0; k < n; k++) arr[k] = a[at + k] + (b[at + k] - a[at + k]) * w;
      if (col.endsWith('.offset') && n === 4) {
        if (extraLoops > 0 && loopStartFrame) {
          arr[0] += extraLoops * (lastFrame[at] - loopStartFrame[at]);
          arr[1] += extraLoops * (lastFrame[at + 1] - loopStartFrame[at + 1]);
        } else if (pastEnd > 0) {
          arr[0] += pastEnd * lastFrame[at + 2];
          arr[1] += pastEnd * lastFrame[at + 3];
        }
      }
      out[col] = arr;
    }
    at += n;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shape Sampling
// ---------------------------------------------------------------------------

function arcFraction(rng, multi, state, key, burstIdx, burstSize) {
  const mode = multi ? multi.mode || 'random' : 'random';
  const spread = multi ? multi.spread || 0 : 0;
  let f;
  if (mode === 'random') f = rng.value();
  else if (mode === 'burstSpread') f = burstSize ? burstIdx / burstSize : rng.value();
  else if (mode === 'loop') f = ((state[key] || 0) % 1 + 1) % 1;
  else f = pingPongVal(state[key] || 0, 1.0);
  if (spread > 0) f = Math.floor(f / spread) * spread;
  return Math.min(Math.max(f, 0), 1);
}

function sampleMeshShape(shape, mesh, rng, state, burstIdx, burstSize) {
  const placement = shape.placement || 'vertex';
  const spawn = shape.spawn || { mode: 'random', spread: 0, speed: 1 };
  const randomSpawn = (spawn.mode || 'random') === 'random';
  const verts = mesh.vertices;
  const norms = mesh.normals;
  const tris = mesh.triangles;
  const cols = mesh.colors;
  const vCount = verts.length / 3;
  const offset = shape.normalOffset || 0;

  if (placement === 'vertex') {
    const i = randomSpawn
      ? Math.min(Math.floor(rng.value() * vCount), vCount - 1)
      : Math.min(Math.floor(arcFraction(rng, spawn, state, 'mesh', burstIdx, burstSize) * vCount), vCount - 1);
    const n = norms ? vNorm([norms[i * 3], norms[i * 3 + 1], norms[i * 3 + 2]]) : [0, 0, 1];
    const p = [verts[i * 3] + n[0] * offset, verts[i * 3 + 1] + n[1] * offset, verts[i * 3 + 2] + n[2] * offset];
    const c = cols ? [cols[i * 4], cols[i * 4 + 1], cols[i * 4 + 2], cols[i * 4 + 3]] : null;
    return { pos: p, dir: n, color: c };
  }

  const triCount = tris.length / 3;
  let t;
  if (randomSpawn && mesh.areaCdf) {
    const u = rng.value();
    let lo = 0, hi = triCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (mesh.areaCdf[mid] < u) lo = mid + 1;
      else hi = mid;
    }
    t = lo;
  } else if (randomSpawn) {
    t = Math.min(Math.floor(rng.value() * triCount), triCount - 1);
  } else {
    t = Math.min(Math.floor(arcFraction(rng, spawn, state, 'mesh', burstIdx, burstSize) * triCount), triCount - 1);
  }

  const ia = tris[t * 3], ib = tris[t * 3 + 1], ic = tris[t * 3 + 2];
  let wa = 0, wb = 0, wc = 0;
  if (placement === 'edge') {
    const edge = Math.min(Math.floor(rng.value() * 3), 2);
    const f = rng.value();
    if (edge === 0) { wa = 1 - f; wb = f; }
    else if (edge === 1) { wb = 1 - f; wc = f; }
    else { wc = 1 - f; wa = f; }
  } else {
    const r1 = Math.sqrt(rng.value());
    const r2 = rng.value();
    wa = 1 - r1;
    wb = r1 * (1 - r2);
    wc = r1 * r2;
  }

  const px = verts[ia * 3] * wa + verts[ib * 3] * wb + verts[ic * 3] * wc;
  const py = verts[ia * 3 + 1] * wa + verts[ib * 3 + 1] * wb + verts[ic * 3 + 1] * wc;
  const pz = verts[ia * 3 + 2] * wa + verts[ib * 3 + 2] * wb + verts[ic * 3 + 2] * wc;
  let n = [0, 0, 1];
  if (norms) {
    n = vNorm([
      norms[ia * 3] * wa + norms[ib * 3] * wb + norms[ic * 3] * wc,
      norms[ia * 3 + 1] * wa + norms[ib * 3 + 1] * wb + norms[ic * 3 + 1] * wc,
      norms[ia * 3 + 2] * wa + norms[ib * 3 + 2] * wb + norms[ic * 3 + 2] * wc,
    ]);
  }
  const col = cols
    ? [
        cols[ia * 4] * wa + cols[ib * 4] * wb + cols[ic * 4] * wc,
        cols[ia * 4 + 1] * wa + cols[ib * 4 + 1] * wb + cols[ic * 4 + 1] * wc,
        cols[ia * 4 + 2] * wa + cols[ib * 4 + 2] * wb + cols[ic * 4 + 2] * wc,
        cols[ia * 4 + 3] * wa + cols[ib * 4 + 3] * wb + cols[ic * 4 + 3] * wc,
      ]
    : null;
  return { pos: [px + n[0] * offset, py + n[1] * offset, pz + n[2] * offset], dir: n, color: col };
}

function sampleShape(shape, radiusOverride, rng, state, burstIdx, burstSize, meshes) {
  if (!shape) return { pos: [0, 0, 0], dir: [0, 0, 1], color: null };
  const kind = shape.type;
  const radius = radiusOverride != null ? radiusOverride : shape.radius ?? 1;
  const thickness = shape.thickness ?? 1;
  const arc = ((shape.arc ?? 360) * Math.PI) / 180;

  let pos = [0, 0, 0];
  let dir = [0, 0, 1];
  let meshColor = null;

  const radial = (power) => {
    const inner = Math.pow(1 - thickness, power);
    return Math.pow(inner + (1 - inner) * rng.value(), 1 / power);
  };

  if (kind === 'sphere' || kind === 'sphereShell' || kind === 'hemisphere' || kind === 'hemisphereShell') {
    let u = rng.unitVector();
    if (kind === 'hemisphere' || kind === 'hemisphereShell') u = [u[0], u[1], Math.abs(u[2])];
    const r = kind === 'sphereShell' || kind === 'hemisphereShell' ? radius : radius * radial(3);
    pos = [u[0] * r, u[1] * r, u[2] * r];
    dir = u;
  } else if (kind === 'circle' || kind === 'circleEdge') {
    const a = arc * arcFraction(rng, shape.arcMode, state, 'arc', burstIdx, burstSize);
    const u = [Math.cos(a), Math.sin(a), 0];
    const r = kind === 'circleEdge' ? radius : radius * radial(2);
    pos = [u[0] * r, u[1] * r, 0];
    dir = u;
  } else if (kind === 'cone' || kind === 'coneShell' || kind === 'coneVolume' || kind === 'coneVolumeShell') {
    const a = arc * arcFraction(rng, shape.arcMode, state, 'arc', burstIdx, burstSize);
    const u = [Math.cos(a), Math.sin(a), 0];
    const isShell = kind === 'coneShell' || kind === 'coneVolumeShell';
    const rn = isShell ? 1 : radial(2);
    const ang = Math.min(Math.max(shape.angle ?? 25, 0), 90);
    const tan = Math.tan((ang * Math.PI) / 180);
    const bx = u[0] * rn * radius;
    const by = u[1] * rn * radius;
    dir = vNorm([u[0] * rn * tan, u[1] * rn * tan, 1]);
    pos = [bx, by, 0];
    if (kind === 'coneVolume' || kind === 'coneVolumeShell') {
      const along = rng.value() * (shape.length ?? 5);
      const scale = along / Math.max(dir[2], 1e-6);
      pos = [bx + dir[0] * scale, by + dir[1] * scale, dir[2] * scale];
    }
  } else if (kind === 'box' || kind === 'boxShell' || kind === 'boxEdge') {
    const p = [rng.range(-0.5, 0.5), rng.range(-0.5, 0.5), rng.range(-0.5, 0.5)];
    if (kind !== 'box') {
      const th = shape.boxThickness || [0, 0, 0];
      if (kind === 'boxShell') {
        const axis = Math.floor(rng.value() * 2.999);
        const side = rng.value() >= 0.5 ? 0.5 : -0.5;
        p[axis] = side - Math.sign(side) * rng.value() * th[axis] * 0.5;
      } else {
        const free = Math.floor(rng.value() * 2.999);
        for (let axis = 0; axis < 3; axis++) {
          if (axis !== free) {
            const side = rng.value() >= 0.5 ? 0.5 : -0.5;
            p[axis] = side - Math.sign(side) * rng.value() * th[axis] * 0.5;
          }
        }
      }
    }
    pos = p;
    dir = [0, 0, 1];
  } else if (kind === 'rectangle') {
    pos = [rng.range(-0.5, 0.5), rng.range(-0.5, 0.5), 0];
    dir = [0, 0, 1];
  } else if (kind === 'edge') {
    const f = arcFraction(rng, shape.radiusMode, state, 'radius', burstIdx, burstSize);
    pos = [(f * 2 - 1) * radius, 0, 0];
    dir = [0, 1, 0];
  } else if (kind === 'donut') {
    const a = arc * arcFraction(rng, shape.arcMode, state, 'arc', burstIdx, burstSize);
    const ca = Math.cos(a), sa = Math.sin(a);
    const tube = rng.range(0, Math.PI * 2);
    const rr = (shape.donutRadius ?? 0.2) * radial(2);
    const ox = ca * Math.cos(tube) * rr;
    const oy = sa * Math.cos(tube) * rr;
    const oz = Math.sin(tube) * rr;
    pos = [ca * radius + ox, sa * radius + oy, oz];
    dir = vNorm([ox, oy, oz], [ca, sa, 0]);
  } else if (kind === 'mesh' && shape.mesh != null && meshes[shape.mesh]) {
    const res = sampleMeshShape(shape, meshes[shape.mesh], rng, state, burstIdx, burstSize);
    pos = res.pos;
    dir = res.dir;
    if (res.color && (shape.useColors ?? true)) meshColor = res.color;
  }

  const rd = shape.randomDir || 0;
  if (rd > 0) {
    const rv = rng.unitVector();
    dir = vNorm([dir[0] + (rv[0] - dir[0]) * rd, dir[1] + (rv[1] - dir[1]) * rd, dir[2] + (rv[2] - dir[2]) * rd]);
  }
  const sd = shape.spherical || 0;
  if (sd > 0) {
    const sp = vNorm(pos, dir);
    dir = vNorm([dir[0] + (sp[0] - dir[0]) * sd, dir[1] + (sp[1] - dir[1]) * sd, dir[2] + (sp[2] - dir[2]) * sd]);
  }
  const rp = shape.randomPos || 0;
  if (rp > 0) {
    const rv = rng.unitVector();
    const len = rp * rng.value();
    pos = [pos[0] + rv[0] * len, pos[1] + rv[1] * len, pos[2] + rv[2] * len];
  }

  const rot = shape.rot || [0, 0, 0];
  const sc = shape.scale || [1, 1, 1];
  const sp = shape.pos || [0, 0, 0];
  const q = qEulerDeg(rot[0], rot[1], rot[2]);
  const rPos = qRotate(q, [pos[0] * sc[0], pos[1] * sc[1], pos[2] * sc[2]]);
  pos = [rPos[0] + sp[0], rPos[1] + sp[1], rPos[2] + sp[2]];

  const isBoxOrRect = kind === 'box' || kind === 'boxShell' || kind === 'boxEdge' || kind === 'rectangle';
  const dScaled = isBoxOrRect ? dir : [dir[0] * sc[0], dir[1] * sc[1], dir[2] * sc[2]];
  dir = vNorm(qRotate(q, dScaled), dir);

  return { pos, dir, color: meshColor };
}

// ---------------------------------------------------------------------------
// Single ParticleSystem Simulator
// ---------------------------------------------------------------------------

export class ParticleSystemSim {
  constructor(sysDef, doc, systemIndex, modelSeed = 1) {
    this.def = sysDef;
    this.doc = doc;
    this.index = systemIndex;
    this.modelSeed = modelSeed >>> 0;
    this.playCount = 0;
    this.isChild = Boolean(sysDef.child);
    this.links = []; // [{ child, kind, prob }]

    const clock = sysDef.clock || {};
    this.duration = clock.duration ?? 5;
    this.loop = clock.loop ?? true;
    this.prewarm = Boolean(clock.prewarm);
    this.prewarmWindow = clock.prewarmWindow ?? null;
    this.startDelayCurve = parseCurve(clock.startDelay ?? 0);
    this.baseSpeed = clock.speed ?? 1;
    this.speed = this.baseSpeed;
    this.maxParticles = clock.maxParticles ?? 1000;
    this.fixedSeed = clock.seed != null ? (clock.seed >>> 0) : null;
    this.space = clock.space || 'local';
    this.scaling = clock.scaling || 'local';

    const em = sysDef.emission || {};
    this.baseEmissionEnabled = em.enabled ?? true;
    this.emissionEnabled = this.baseEmissionEnabled;
    this.baseRate = parseCurve(em.rate ?? 10);
    this.rate = cloneCurve(this.baseRate);
    this.baseDistance = parseCurve(em.distance ?? 0);
    this.distance = cloneCurve(this.baseDistance);
    this.bursts = (em.bursts || []).map((b) => ({
      time: b[0],
      count: parseCurve(b[1]),
      cycles: b[2],
      interval: b[3],
      prob: b[4],
    }));

    const st = sysDef.start || {};
    this.startLifetime = parseCurve(st.lifetime ?? 5);
    this.startSpeed = parseCurve(st.speed ?? 5);
    this.size3d = Boolean(st.sizeXYZ);
    this.baseStartSize = st.sizeXYZ ? st.sizeXYZ.map(parseCurve) : [parseCurve(st.size ?? 1), parseCurve(st.size ?? 1), parseCurve(st.size ?? 1)];
    this.startSize = this.baseStartSize.map(cloneCurve);
    this.rot3d = Boolean(st.rotationXYZ);
    this.startRot = st.rotationXYZ
      ? st.rotationXYZ.map(parseCurve)
      : [parseCurve(0), parseCurve(0), parseCurve(st.rotation ?? 0)];
    this.baseStartColor = parseColor(st.color || [1, 1, 1, 1]);
    this.startColor = { ...this.baseStartColor, maxColor: this.baseStartColor.maxColor ? [...this.baseStartColor.maxColor] : null };
    this.baseGravity = parseCurve(st.gravity ?? 0);
    this.gravity = cloneCurve(this.baseGravity);
    this.flip = st.flip ?? 0;

    this.shape = sysDef.shape || null;
    this.shapeRadius = this.shape ? this.shape.radius ?? 1 : 1;
    this.shapeArcSpeed = this.shape?.arcMode ? parseCurve(this.shape.arcMode.speed ?? 1) : null;
    this.shapeRadSpeed = this.shape?.radiusMode ? parseCurve(this.shape.radiusMode.speed ?? 1) : null;
    this.shapeMeshSpeed = this.shape?.spawn ? parseCurve(this.shape.spawn.speed ?? 1) : null;

    // Optional modules
    if (sysDef.size) {
      this.sizeMod = {
        sep: Boolean(sysDef.size.xyz),
        curves: sysDef.size.xyz ? sysDef.size.xyz.map(parseCurve) : [parseCurve(sysDef.size.curve)],
        baseScalarX: sysDef.size.xyz ? parseCurve(sysDef.size.xyz[0]).scalar : parseCurve(sysDef.size.curve).scalar,
      };
    }
    if (sysDef.rotation) {
      this.rotMod = {
        sep: Boolean(sysDef.rotation.xyz),
        curves: sysDef.rotation.xyz ? sysDef.rotation.xyz.map(parseCurve) : [parseCurve(0), parseCurve(0), parseCurve(sysDef.rotation.curve)],
      };
    }
    if (sysDef.color) {
      this.colorMod = parseColor(sysDef.color.gradient);
    }
    if (sysDef.velocity) {
      const v = sysDef.velocity;
      const lin = v.linear || [0, 0, 0];
      const orb = v.orbital || [0, 0, 0];
      const off = v.offset || [0, 0, 0];
      const sm = parseCurve(v.speedModifier ?? 1);
      this.velMod = {
        linear: lin.map(parseCurve),
        orbital: orb.map(parseCurve),
        offset: off.map(parseCurve),
        radial: parseCurve(v.radial ?? 0),
        speedMod: sm,
        baseSpeedModScalar: sm.scalar,
        world: Boolean(v.world),
      };
    }
    if (sysDef.limit) {
      const l = sysDef.limit;
      this.limitMod = {
        sep: Boolean(l.xyz),
        xyz: l.xyz ? l.xyz.map(parseCurve) : null,
        mag: l.magnitude != null ? parseCurve(l.magnitude) : parseCurve(0),
        dampen: l.dampen ?? 0,
        world: Boolean(l.world),
      };
    }
    if (sysDef.force) {
      this.forceMod = {
        xyz: sysDef.force.xyz.map(parseCurve),
        world: Boolean(sysDef.force.world),
      };
    }
    if (sysDef.noise) {
      const n = sysDef.noise;
      const str = n.strengthXYZ ? n.strengthXYZ.map(parseCurve) : [parseCurve(n.strength), parseCurve(n.strength), parseCurve(n.strength)];
      this.noiseMod = {
        sep: Boolean(n.strengthXYZ),
        strength: str,
        baseStrengthScalar: str[0].scalar,
        freq: n.frequency ?? 0.5,
        damping: n.damping ?? true,
        octaves: n.octaves ?? 1,
        octMult: n.octaveMultiplier ?? 0.5,
        octScale: n.octaveScale ?? 2,
        scroll: parseCurve(n.scroll ?? 0),
        posAmount: parseCurve(n.position ?? 1),
      };
    }
    if (sysDef.inherit) {
      this.inheritMod = {
        mode: sysDef.inherit.mode || 'initial',
        curve: parseCurve(sysDef.inherit.curve),
      };
    }
    if (sysDef.sheet) {
      const sh = sysDef.sheet;
      this.sheetMod = {
        tx: Math.max(1, sh.tiles[0]),
        ty: Math.max(1, sh.tiles[1]),
        singleRow: sh.animation === 'singleRow',
        randomRow: sh.row === undefined || sh.row === 'random',
        rowIndex: typeof sh.row === 'number' ? sh.row : 0,
        cycles: sh.cycles ?? 1,
        frameOverTime: parseCurve(sh.frameOverTime),
        startFrame: parseCurve(sh.startFrame ?? 0),
      };
    }
    if (sysDef.custom) {
      this.customMod = sysDef.custom.map((slot) => {
        if (!slot) return { mode: 0 };
        if (slot.vector) {
          const vec = slot.vector.map(parseCurve);
          while (vec.length < 4) vec.push(parseCurve(0));
          return { mode: 1, curves: vec, count: slot.vector.length };
        }
        return { mode: 2, grad: parseColor(slot.color || [1, 1, 1, 1]) };
      });
    }
    if (sysDef.trail) {
      const tr = sysDef.trail;
      this.trailMod = {
        mode: tr.mode || 'perParticle',
        ratio: tr.ratio ?? 1,
        lifetime: parseCurve(tr.lifetime ?? 1),
        minVertexDistance: tr.minVertexDistance ?? 0.2,
        textureMode: tr.textureMode || 'stretch',
        ribbonCount: Math.max(1, tr.ribbonCount ?? 1),
        worldSpace: Boolean(tr.worldSpace),
        dieWithParticles: tr.dieWithParticles ?? true,
        sizeAffectsWidth: tr.sizeAffectsWidth ?? true,
        sizeAffectsLifetime: Boolean(tr.sizeAffectsLifetime),
        inheritParticleColor: tr.inheritParticleColor ?? true,
        colorOverLifetime: parseColor(tr.colorOverLifetime || [1, 1, 1, 1]),
        widthOverTrail: parseCurve(tr.widthOverTrail ?? 1),
        colorOverTrail: parseColor(tr.colorOverTrail || [1, 1, 1, 1]),
        attachRibbonsToTransform: Boolean(tr.attachRibbonsToTransform),
        splitSubEmitterRibbons: Boolean(tr.splitSubEmitterRibbons),
        material: tr.material ?? sysDef.material ?? null,
      };
    }

    // Runtime state
    this.active = false;
    this.wasActive = false;
    this.pose = new Pose();
    this.prevPose = new Pose();
    this.emitterScale = [1, 1, 1];
    this.emitterVelocity = [0, 0, 0];
    this.materialOverrides = null;
    this.materialTint = null;
    this.trailColor = null;
    this._trailColorBlend = null;
    this._tintBlend = null;
    this.timelineClock = 0;
    this.lastTimelineState = null;

    this.particles = [];
    this.time = 0;
    this.emitting = true;
    this.accTime = 0;
    this.accDistance = 0;
    this.shapeState = {};
    this.emittedTotal = 0;
    this.delay = 0;
    this.rng = new XorShift128(1);
  }

  _restoreDefaults() {
    this.speed = this.baseSpeed;
    this.emissionEnabled = this.baseEmissionEnabled;
    this.rate.scalar = this.baseRate.scalar;
    this.distance.scalar = this.baseDistance.scalar;
    this.startSize[0].scalar = this.baseStartSize[0].scalar;
    this.gravity.scalar = this.baseGravity.scalar;
    if (this.baseStartColor.maxColor && this.startColor.maxColor) {
      this.startColor.maxColor = [...this.baseStartColor.maxColor];
    }
    if (this.shape) this.shapeRadius = this.shape.radius ?? 1;
    if (this.noiseMod) this.noiseMod.strength[0].scalar = this.noiseMod.baseStrengthScalar;
    if (this.velMod) this.velMod.speedMod.scalar = this.velMod.baseSpeedModScalar;
    if (this.sizeMod) this.sizeMod.curves[0].scalar = this.sizeMod.baseScalarX;
  }

  _applyTimelineFields(vals) {
    this._restoreDefaults();
    if (!vals) return;
    if (vals.speed !== undefined) this.speed = vals.speed;
    if (vals['emission.rate'] !== undefined) this.rate.scalar = vals['emission.rate'];
    if (vals['emission.enabled'] !== undefined) this.emissionEnabled = vals['emission.enabled'] >= 0.5;
    if (vals['emission.distance'] !== undefined) this.distance.scalar = vals['emission.distance'];
    if (vals['main.startColor'] !== undefined && (this.startColor.mode === 0 || this.startColor.mode === 2)) {
      this.startColor.maxColor = vals['main.startColor'];
    }
    if (vals['main.startSize'] !== undefined) this.startSize[0].scalar = vals['main.startSize'];
    if (vals['main.gravity'] !== undefined) this.gravity.scalar = vals['main.gravity'];
    if (vals['noise.strength'] !== undefined && this.noiseMod) this.noiseMod.strength[0].scalar = vals['noise.strength'];
    if (vals['velocity.speedModifier'] !== undefined && this.velMod) this.velMod.speedMod.scalar = vals['velocity.speedModifier'];
    if (vals['shape.radius'] !== undefined && this.shape) this.shapeRadius = vals['shape.radius'];
    if (vals['size.multiplier'] !== undefined && this.sizeMod) this.sizeMod.curves[0].scalar = vals['size.multiplier'];
  }

  _resetInternal() {
    const seed = this.fixedSeed != null ? this.fixedSeed : playSeed(this.modelSeed, this.index, this.playCount++);
    this.rng = new XorShift128(seed);
    this.particles = [];
    this.time = 0;
    this.emitting = true;
    this.accTime = 0;
    this.accDistance = 0;
    this.shapeState = {};
    this.emittedTotal = 0;
    this.delay = (this.prewarm && this.loop) || this.isChild ? 0 : evalCurve(this.startDelayCurve, 0, this.rng.value());
  }

  play(pose) {
    this._resetInternal();
    if (pose) {
      this.pose = pose;
      this.prevPose = pose;
    }
    for (const lnk of this.links) {
      lnk.child._resetInternal();
    }
    if (this.prewarm && this.loop && !this.isChild) {
      const dur = Math.max(this.duration, 0);
      const win = this.prewarmWindow != null ? Math.min(this.prewarmWindow, dur) : dur;
      if (win > 0) {
        this.time = dur - win;
        const stepSize = 1 / 60;
        const n = Math.max(1, Math.ceil(win / stepSize - 1e-6));
        const h = win / n;
        for (let i = 0; i < n; i++) {
          this._advance(h, h / Math.max(this.speed, 1e-6));
        }
        this.time = 0;
      }
    }
  }

  clear() {
    this.particles = [];
    this.active = false;
    this.wasActive = false;
    this.draining = false;
    this.materialOverrides = null;
    this.materialTint = null;
    this.trailColor = null;
    this._trailColorBlend = null;
    this._tintBlend = null;
    this.lastTimelineState = null;
    for (const lnk of this.links) lnk.child.clear();
  }

  computePose(tlVals, skeleton) {
    const em = this.def.emitter;
    let m, q, scale;
    if (tlVals) {
      m = tlVals.matrix;
      q = tlVals.rotation;
      const ql = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
      q = [q[0] / ql, q[1] / ql, q[2] / ql, q[3] / ql];
      scale = tlVals.scale;
    } else {
      m = em.matrix;
      q = em.rotation;
      scale = em.scale;
    }

    let effScale = [scale[0], scale[1], scale[2]];
    let pose;

    if (!this.def.follow) {
      pose = new Pose([m[3], m[7], m[11]], q, [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]]);
    } else {
      const unit = this.doc.unit || 0.01;
      const fl = evalBoneFollower2D(this.def.follow, skeleton);
      // Follower placement in root Unity units
      const fa = fl.a * unit, fb = fl.b * unit, fc = fl.c * unit, fd = fl.d * unit;
      const ftx = fl.tx * unit, fty = fl.ty * unit;
      const fq = qAxisAngle(0, 0, 1, fl.rotRad);

      const ox = fa * m[3] + fb * m[7] + ftx;
      const oy = fc * m[3] + fd * m[7] + fty;
      const oz = m[11];
      const turnedQ = qMul(fq, q);

      let lin;
      if (this.scaling === 'local') {
        const c0 = qRotate(fq, [m[0], m[4], m[8]]);
        const c1 = qRotate(fq, [m[1], m[5], m[9]]);
        const c2 = qRotate(fq, [m[2], m[6], m[10]]);
        lin = [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]];
      } else {
        // Hierarchy / Shape
        lin = [
          fa * m[0] + fb * m[4], fa * m[1] + fb * m[5], fa * m[2] + fb * m[6],
          fc * m[0] + fd * m[4], fc * m[1] + fd * m[5], fc * m[2] + fd * m[6],
          m[8], m[9], m[10],
        ];
        if (this.scaling === 'hierarchy' && this.def.follow.localScale) {
          effScale = [effScale[0] * fl.sx, effScale[1] * fl.sy, effScale[2]];
        }
      }
      pose = new Pose([ox, oy, oz], turnedQ, lin);
    }

    return { pose, scale: effScale };
  }

  update(dt, ctx) {
    if (this.isChild) return; // stepped by parent

    const { currentAnim, globalTime, animTime, skeleton } = ctx;
    const only = this.def.only;
    if (only && only !== currentAnim) {
      if (this.wasActive && this.particles.length > 0) {
        // Stop emitting new particles but let already-alive ones fade out naturally
        this.emitting = false;
        this.draining = true;
        this._advance(dt * this.speed, dt);
        if (this.particles.length === 0) {
          this.draining = false;
          this.clear();
        }
      } else if (this.wasActive) {
        this.draining = false;
        this.clear();
      }
      return;
    }

    const baseClock = only ? animTime : globalTime;
    const delay = this.def.delay || 0;
    const clockT = baseClock - delay;
    if (clockT < 0) {
      if (this.wasActive) this.clear();
      return;
    }

    let tlVals = null;
    let isActive = this.def.active ?? true;
    let nextOverrides = null;
    let nextTint = null;
    let nextTrailColor = null;
    let tlStateName = null;

    if (this.def.emitter && this.def.emitter.timeline) {
      const tl = this.def.emitter.timeline;
      const hasState = tl.states && tl.states[currentAnim];
      const stateName = hasState ? currentAnim : null;
      tlStateName = stateName;
      const tTL = hasState ? animTime - delay : clockT;
      if (tTL < 0) {
        if (this.wasActive) this.clear();
        return;
      }
      tlVals = sampleEmitterTimeline(tl, tTL, stateName);
      if (tlVals) {
        isActive = tlVals.active >= 0.5;
        if (isActive) {
          this._applyTimelineFields(tlVals);
          if (tlVals.tint) nextTint = tlVals.tint;
          if (tlVals['trail.color']) nextTrailColor = tlVals['trail.color'];
          // Collect shader parameter overrides
          for (const col of tl.columns) {
            if (
              col !== 't' && col !== 'matrix' && col !== 'rotation' && col !== 'scale' && col !== 'active' &&
              col !== 'tint' && col !== 'speed' && !col.startsWith('emission.') && !col.startsWith('main.start') &&
              col !== 'main.gravity' && col !== 'noise.strength' && col !== 'velocity.speedModifier' &&
              col !== 'shape.radius' && col !== 'size.multiplier' && col !== 'trail.color'
            ) {
              if (!nextOverrides) nextOverrides = {};
              nextOverrides[col] = tlVals[col];
            }
          }
        }
      }
    }

    if (!isActive) {
      if (this.wasActive && this.particles.length > 0) {
        // Preserve the last active materialTint, trailColor, materialOverrides, and speed while draining
        // so particles that faded out via tint.a=0 / trail.color.a=0 do not flash back to defaults.
        this.emitting = false;
        this.draining = true;
        this._advance(dt * this.speed, dt);
        if (this.particles.length === 0) {
          this.draining = false;
          this.clear();
        }
      } else if (this.wasActive) {
        this.draining = false;
        this.clear();
      }
      return;
    }

    this.materialOverrides = nextOverrides;
    const stateSwitched = tlStateName !== this.lastTimelineState && this.wasActive && !this.draining;
    if (stateSwitched && this.materialTint && nextTint) {
      const maxDiff = Math.max(
        Math.abs(this.materialTint[0] - nextTint[0]),
        Math.abs(this.materialTint[1] - nextTint[1]),
        Math.abs(this.materialTint[2] - nextTint[2]),
        Math.abs(this.materialTint[3] - nextTint[3])
      );
      this._tintBlend = maxDiff > 0.05 ? { from: [...this.materialTint], elapsed: 0, dur: 0.25 } : null;
    }
    if (stateSwitched && this.trailColor && nextTrailColor) {
      const maxDiff = Math.max(
        Math.abs(this.trailColor[0] - nextTrailColor[0]),
        Math.abs(this.trailColor[1] - nextTrailColor[1]),
        Math.abs(this.trailColor[2] - nextTrailColor[2]),
        Math.abs(this.trailColor[3] - nextTrailColor[3])
      );
      this._trailColorBlend = maxDiff > 0.05 ? { from: [...this.trailColor], elapsed: 0, dur: 0.25 } : null;
    }
    this.lastTimelineState = tlStateName;

    if (this._tintBlend && nextTint) {
      this._tintBlend.elapsed += dt;
      const t = Math.min(1, Math.max(0, this._tintBlend.elapsed / this._tintBlend.dur));
      const f = this._tintBlend.from;
      this.materialTint = [
        f[0] + (nextTint[0] - f[0]) * t,
        f[1] + (nextTint[1] - f[1]) * t,
        f[2] + (nextTint[2] - f[2]) * t,
        f[3] + (nextTint[3] - f[3]) * t,
      ];
      if (t >= 1) this._tintBlend = null;
    } else {
      this._tintBlend = null;
      this.materialTint = nextTint;
    }

    if (this._trailColorBlend && nextTrailColor) {
      this._trailColorBlend.elapsed += dt;
      const t = Math.min(1, Math.max(0, this._trailColorBlend.elapsed / this._trailColorBlend.dur));
      const f = this._trailColorBlend.from;
      this.trailColor = [
        f[0] + (nextTrailColor[0] - f[0]) * t,
        f[1] + (nextTrailColor[1] - f[1]) * t,
        f[2] + (nextTrailColor[2] - f[2]) * t,
        f[3] + (nextTrailColor[3] - f[3]) * t,
      ];
      if (t >= 1) this._trailColorBlend = null;
    } else {
      this._trailColorBlend = null;
      this.trailColor = nextTrailColor;
    }

    const { pose, scale } = this.computePose(tlVals, skeleton);
    this.emitterScale = scale;

    if (!this.wasActive) {
      this.draining = false;
      this.active = true;
      this.wasActive = true;
      this.emitting = true;
      this.play(pose);
      return;
    }
    if (this.draining) {
      // Resume emitting seamlessly without clearing/re-prewarming already-alive particles
      this.draining = false;
      this.emitting = true;
    }

    this.prevPose = this.pose;
    this.pose = pose;
    if (dt > 0) {
      this.emitterVelocity = [
        (pose.position[0] - this.prevPose.position[0]) / dt,
        (pose.position[1] - this.prevPose.position[1]) / dt,
        (pose.position[2] - this.prevPose.position[2]) / dt,
      ];
    }

    // Also update child poses
    for (const lnk of this.links) {
      // Some child emitters store their transform exclusively in the timeline.
      const childDef = lnk.child.def;
      const timeline = childDef.emitter.timeline;
      const childClock = timeline?.states?.[currentAnim] || childDef.only ? animTime : globalTime;
      const values = timeline
        ? sampleEmitterTimeline(timeline, childClock - (childDef.delay || 0), currentAnim)
        : null;
      const cPose = lnk.child.computePose(values, skeleton);
      lnk.child.prevPose = lnk.child.pose;
      lnk.child.pose = cPose.pose;
      lnk.child.emitterScale = cPose.scale;
      lnk.child.active = true;
    }

    this._advance(dt * this.speed, dt);
  }

  _emissionTime(t = this.time) {
    return t - this.delay;
  }

  _sysT01(te) {
    const d = this.duration;
    if (d <= 0) return 0;
    const lt = this.loop ? ((te % d) + d) % d : Math.min(te, d);
    return lt / d;
  }

  _advance(dt, gameDt) {
    if (dt <= 0) {
      for (const lnk of this.links) lnk.child._advanceDriven(gameDt * lnk.child.speed, []);
      return;
    }
    const t0 = this.time;
    const t1 = t0 + dt;
    this.time = t1;

    // 1. Age & kill
    const alive = [];
    const deaths = [];
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const prevAge = p.age;
      p.age += dt;
      if (p.age < p.startLifetime) {
        alive.push(p);
      } else if (this.links.length > 0) {
        deaths.push({ p, frac: Math.min(Math.max((p.startLifetime - prevAge) / dt, 0), 1) });
      }
    }
    this.particles = alive;

    // 2. Integrate survivors
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.prevPos = [p.pos[0], p.pos[1], p.pos[2]];
      this._integrate(p, dt);
      if (p.trailPoints) this._updateParticleTrail(p, dt);
    }

    // 3. Emit
    const events = this._emissionEvents(t0, t1, dt);
    const newborn = this.links.length > 0 ? new Map() : null;
    for (let i = 0; i < events.length; i++) {
      if (this.particles.length >= this.maxParticles) continue;
      const ev = events[i];
      const frac = dt > 0 ? (ev.t - t0) / dt : 1;
      const p = this._spawn(ev.t, ev.bi, ev.bs, frac, null, null, null, null);
      p.serial = this.emittedTotal++;
      p.prevPos = [p.pos[0], p.pos[1], p.pos[2]];
      const rem = t1 - ev.t;
      if (rem > 0) {
        p.age += rem;
        this._integrate(p, rem);
      }
      if (p.age < p.startLifetime) {
        this.particles.push(p);
        if (newborn) newborn.set(p, frac);
      }
    }

    // 4. Advance shape loop/pingPong state
    if (this.shape) {
      const s01 = this._sysT01(this._emissionTime(t1));
      if (this.shapeArcSpeed && (this.shape.arcMode?.mode === 'loop' || this.shape.arcMode?.mode === 'pingPong')) {
        this.shapeState.arc = (this.shapeState.arc || 0) + evalCurve(this.shapeArcSpeed, s01) * dt;
      }
      if (this.shapeRadSpeed && (this.shape.radiusMode?.mode === 'loop' || this.shape.radiusMode?.mode === 'pingPong')) {
        this.shapeState.radius = (this.shapeState.radius || 0) + evalCurve(this.shapeRadSpeed, s01) * dt;
      }
      if (this.shapeMeshSpeed && (this.shape.spawn?.mode === 'loop' || this.shape.spawn?.mode === 'pingPong')) {
        this.shapeState.mesh = (this.shapeState.mesh || 0) + evalCurve(this.shapeMeshSpeed, s01) * dt;
      }
    }

    // 5. Sub-emitters
    for (let k = 0; k < this.links.length; k++) {
      const lnk = this.links[k];
      const subEvs = this._subEvents(k, lnk.child, lnk.kind, lnk.prob, dt, deaths, newborn);
      lnk.child._advanceDriven(gameDt * lnk.child.speed, subEvs);
    }
  }

  _rootPosVel(pos, vel) {
    if (this.space === 'world') return { pos, vel };
    return { pos: this.pose.point(pos), vel: this.pose.vector(vel) };
  }

  _subEvents(k, child, kind, prob, dt, deaths, newborn) {
    const evs = [];
    if (kind === 'birth') {
      for (const p of this.particles) {
        const st = p.subs ? p.subs[k] : null;
        if (!st) continue;
        const born = newborn.get(p);
        const a1 = p.age;
        const a0 = born !== undefined ? 0 : a1 - dt;
        const f0 = born !== undefined ? born : 0;
        const moved = Math.hypot(p.pos[0] - p.prevPos[0], p.pos[1] - p.prevPos[1], p.pos[2] - p.prevPos[2]);
        const sched = this._childSchedule(child, a0, a1, st, moved);
        for (let n = 0; n < sched.length; n++) {
          const item = sched[n];
          const w = a1 > a0 ? (item.age - a0) / (a1 - a0) : 1;
          const where = [
            p.prevPos[0] + (p.pos[0] - p.prevPos[0]) * w,
            p.prevPos[1] + (p.pos[1] - p.prevPos[1]) * w,
            p.prevPos[2] + (p.pos[2] - p.prevPos[2]) * w,
          ];
          const totVel = [p.vel[0] + p.animVel[0], p.vel[1] + p.animVel[1], p.vel[2] + p.animVel[2]];
          const rv = this._rootPosVel(where, totVel);
          evs.push({
            frac: f0 + (item.age - a0) / dt,
            serial: p.serial,
            n,
            origin: rv.pos,
            vel: rv.vel,
            s01: item.s01,
            seed: st.rng.nextU32(),
            bi: item.bi,
            bs: item.bs,
          });
        }
      }
    } else {
      for (const { p, frac } of deaths) {
        if (!(prob >= 1 || particleRandom(p.seed, RANDOM_KEY[`sub${k}`]) < prob)) continue;
        const rng = new XorShift128(particleWord(p.seed, RANDOM_KEY[`subSeed${k}`]));
        const totVel = [p.vel[0] + p.animVel[0], p.vel[1] + p.animVel[1], p.vel[2] + p.animVel[2]];
        const rv = this._rootPosVel(p.pos, totVel);
        let n = 0;
        for (const b of child.bursts) {
          if (!(b.prob >= 1 || rng.value() < b.prob)) continue;
          const raw = evalCurve(b.count, child.duration > 0 ? b.time / child.duration : 0, isCurveRandom(b.count) ? rng.value() : 1);
          const cnt = Math.max(0, Math.floor(raw + 0.5));
          for (let i = 0; i < cnt; i++) {
            evs.push({ frac, serial: p.serial, n: n++, origin: rv.pos, vel: rv.vel, s01: 0, seed: rng.nextU32(), bi: i, bs: cnt });
          }
        }
      }
    }
    evs.sort((a, b) => a.frac - b.frac || a.serial - b.serial || a.n - b.n);
    return evs;
  }

  _childSchedule(child, a0, a1, st, moved) {
    const d = child.duration;
    if (!child.emissionEnabled || d <= 0 || a1 <= a0) return [];
    const end = child.loop ? a1 : Math.min(a1, d);
    if (end <= a0) return [];
    const t01 = (a) => (child.loop ? ((a % d) + d) % d : Math.min(a, d)) / d;
    const out = [];
    const rate = evalCurve(child.rate, t01(a0), isCurveRandom(child.rate) ? st.rng.value() : 1);
    if (rate > 0) {
      const acc0 = st.acc;
      const acc1 = acc0 + rate * (end - a0);
      const n = Math.floor(acc1);
      for (let k = 1; k <= n; k++) {
        const age = a0 + Math.max(k - acc0, 0) / rate;
        out.push({ age, s01: t01(age), bi: null, bs: 0 });
      }
      st.acc = acc1 - n;
    }
    const rod = evalCurve(child.distance, t01(a0));
    if (rod > 0 && moved > 0) {
      const acc = st.distAcc + moved * rod;
      const n = Math.floor(acc);
      for (let k = 0; k < n; k++) {
        const age = a0 + ((end - a0) * (k + 1)) / (n + 1);
        out.push({ age, s01: t01(age), bi: null, bs: 0 });
      }
      st.distAcc = acc - n;
    }
    const first = child.loop ? Math.floor(a0 / d) : 0;
    const last = child.loop ? Math.floor(end / d) : 0;
    for (let lp = first; lp <= last; lp++) {
      const base = lp * d;
      for (const b of child.bursts) {
        let k = 0;
        while (!(b.cycles && k >= b.cycles)) {
          const bt = b.time + k * b.interval;
          if (bt >= d || base + bt >= end) break;
          if (base + bt >= a0 && (b.prob >= 1 || st.rng.value() < b.prob)) {
            const raw = evalCurve(b.count, bt / d, isCurveRandom(b.count) ? st.rng.value() : 1);
            const cnt = Math.max(0, Math.floor(raw + 0.5));
            for (let i = 0; i < cnt; i++) out.push({ age: base + bt, s01: bt / d, bi: i, bs: cnt });
          }
          if (b.interval <= 0) break;
          k++;
        }
      }
    }
    out.sort((a, b) => a.age - b.age);
    return out;
  }

  _advanceDriven(dt, evs) {
    const alive = [];
    for (const p of this.particles) {
      p.age += dt;
      if (p.age < p.startLifetime) alive.push(p);
    }
    this.particles = alive;
    for (const p of this.particles) this._integrate(p, dt);
    for (const ev of evs) {
      if (this.particles.length >= this.maxParticles) continue;
      const p = this._spawn(0, ev.bi, ev.bs, ev.frac, ev.seed, ev.origin, ev.s01, ev.vel);
      const rem = (1 - ev.frac) * dt;
      if (rem > 0) {
        p.age += rem;
        this._integrate(p, rem);
      }
      if (p.age < p.startLifetime) this.particles.push(p);
      this.emittedTotal++;
    }
    this.time += dt;
  }

  _emissionEvents(t0, t1, dt) {
    if (!this.emissionEnabled || !this.emitting || this.duration <= 0 || this.isChild) return [];
    const te0 = Math.max(this._emissionTime(t0), 0);
    let te1 = this._emissionTime(t1);
    if (!this.loop) te1 = Math.min(te1, this.duration);
    if (te1 <= te0) {
      if (!this.loop && this._emissionTime(t1) >= this.duration) this.emitting = false;
      return [];
    }
    const events = [];
    const s01 = this._sysT01(te0);
    const rate = evalCurve(this.rate, s01, isCurveRandom(this.rate) ? this.rng.value() : 1);
    if (rate > 0) {
      const acc0 = this.accTime;
      const acc1 = acc0 + rate * (te1 - te0);
      const n = Math.floor(acc1);
      for (let k = 1; k <= n; k++) {
        events.push({ t: te0 + Math.max(k - acc0, 0) / rate + this.delay, bi: null, bs: 0 });
      }
      this.accTime = acc1 - n;
    }
    const rod = evalCurve(this.distance, s01);
    if (rod > 0) {
      const dist = Math.hypot(
        this.pose.position[0] - this.prevPose.position[0],
        this.pose.position[1] - this.prevPose.position[1],
        this.pose.position[2] - this.prevPose.position[2]
      );
      const acc1 = this.accDistance + dist * rod;
      const n = Math.floor(acc1);
      for (let k = 0; k < n; k++) {
        events.push({ t: t0 + (dt * (k + 1)) / (n + 1), bi: null, bs: 0 });
      }
      this.accDistance = acc1 - n;
    }

    const firstLoop = this.loop ? Math.floor(te0 / this.duration) : 0;
    const lastLoop = this.loop ? Math.floor(te1 / this.duration) : 0;
    for (let lp = firstLoop; lp <= lastLoop; lp++) {
      const base = lp * this.duration;
      for (const b of this.bursts) {
        let k = 0;
        while (!(b.cycles && k >= b.cycles)) {
          const bt = b.time + k * b.interval;
          if (bt >= this.duration || base + bt >= te1) break;
          if (base + bt >= te0 && (b.prob >= 1 || this.rng.value() < b.prob)) {
            const raw = evalCurve(b.count, bt / this.duration, isCurveRandom(b.count) ? this.rng.value() : 1);
            const cnt = Math.max(0, Math.floor(raw + 0.5));
            for (let i = 0; i < cnt; i++) {
              events.push({ t: base + bt + this.delay, bi: i, bs: cnt });
            }
          }
          if (b.interval <= 0) break;
          k++;
        }
      }
    }

    if (!this.loop && this._emissionTime(t1) >= this.duration) this.emitting = false;
    events.sort((a, b) => a.t - b.t);
    return events;
  }

  _spawn(tAbs, bi, bs, frameFrac, seedIn, origin, s01In, emVelIn) {
    const s01 = s01In != null ? s01In : this._sysT01(this._emissionTime(tAbs));
    const seed = seedIn != null ? seedIn >>> 0 : this.rng.nextU32();
    const draw = (k) => particleRandom(seed, RANDOM_KEY[k]);

    const shapeRng = new KeyedStream(seed, RANDOM_KEY.shape0, SHAPE_DRAWS);
    const shRes = sampleShape(this.shape, this.shapeRadius, shapeRng, this.shapeState, bi, bs, this.doc.meshes || []);
    let pos = shRes.pos;
    const speed = evalCurve(this.startSpeed, s01, draw('startSpeed'));
    let vel = [shRes.dir[0] * speed, shRes.dir[1] * speed, shRes.dir[2] * speed];

    const lifetime = Math.max(0, evalCurve(this.startLifetime, s01, draw('startLifetime')));
    const sx = evalCurve(this.startSize[0], s01, draw('startSizeX'));
    const size = this.size3d
      ? [sx, evalCurve(this.startSize[1], s01, draw('startSizeY')), evalCurve(this.startSize[2], s01, draw('startSizeZ'))]
      : [sx, sx, sx];

    let rot = this.rot3d
      ? [
          evalCurve(this.startRot[0], s01, draw('startRotationX')),
          evalCurve(this.startRot[1], s01, draw('startRotationY')),
          evalCurve(this.startRot[2], s01, draw('startRotationZ')),
        ]
      : [0, 0, evalCurve(this.startRot[2], s01, draw('startRotationZ'))];

    const flip = this.flip > 0 && draw('flip') < this.flip ? -1 : 1;
    rot = [rot[0] * flip, rot[1] * flip, rot[2] * flip];

    let col = evalColor(this.startColor, s01, draw('startColor'));
    if (shRes.color) {
      col = [col[0] * shRes.color[0], col[1] * shRes.color[1], col[2] * shRes.color[2], col[3] * shRes.color[3]];
    }
    col = quantizeColor32(col);

    if (origin) {
      if (this.space === 'world') {
        const dp = this.pose.vector(pos);
        pos = [origin[0] + dp[0], origin[1] + dp[1], origin[2] + dp[2]];
        vel = this.pose.vector(vel);
      } else {
        const lo = this.pose.inversePoint(origin);
        pos = [lo[0] + pos[0], lo[1] + pos[1], lo[2] + pos[2]];
      }
    } else if (this.space === 'world') {
      const interpPos = [
        this.prevPose.position[0] + (this.pose.position[0] - this.prevPose.position[0]) * frameFrac,
        this.prevPose.position[1] + (this.pose.position[1] - this.prevPose.position[1]) * frameFrac,
        this.prevPose.position[2] + (this.pose.position[2] - this.prevPose.position[2]) * frameFrac,
      ];
      const interpPose = new Pose(interpPos, this.pose.rotation, this.pose.linear);
      pos = interpPose.point(pos);
      vel = interpPose.vector(vel);
    }

    let row = 0;
    if (this.sheetMod && this.sheetMod.singleRow) {
      row = this.sheetMod.randomRow
        ? Math.floor(draw('row') * this.sheetMod.ty * 0.99999)
        : this.sheetMod.rowIndex;
    }

    let meshChoice = 0;
    if (this.def.render && this.def.render.meshes && this.def.render.meshes.length > 1) {
      meshChoice = Math.floor(particleRandom(seed, RANDOM_KEY.row) * this.def.render.meshes.length) % this.def.render.meshes.length;
    }

    let subs = null;
    if (this.links.length > 0) {
      subs = this.links.map((lnk, k) => {
        if (lnk.kind === 'birth' && (lnk.prob >= 1 || particleRandom(seed, RANDOM_KEY[`sub${k}`]) < lnk.prob)) {
          return { rng: new XorShift128(particleWord(seed, RANDOM_KEY[`subSeed${k}`])), acc: 0, distAcc: 0 };
        }
        return null;
      });
    }

    let trailPoints = null;
    let trailLife = 0;
    let trailRand = 0;
    if (this.trailMod && this.trailMod.mode === 'perParticle') {
      trailRand = draw('trail');
      if (this.trailMod.ratio >= 1 || trailRand < this.trailMod.ratio) {
        trailLife = Math.max(0.01, evalCurve(this.trailMod.lifetime, s01, trailRand));
        if (this.trailMod.sizeAffectsLifetime) trailLife *= Math.max(0.05, size[0]);
        trailPoints = [{ pos: this._trailPointPos(pos), age: 0 }];
      }
    }

    return {
      pos,
      prevPos: pos,
      vel,
      animVel: [0, 0, 0],
      startLifetime: lifetime,
      age: 0,
      startSize: size,
      startColor: col,
      rot,
      flip,
      seed,
      row,
      meshChoice,
      serial: 0,
      subs,
      emitterVel: emVelIn || this.emitterVelocity,
      trailPoints,
      trailLife,
      trailRand,
    };
  }

  _toSimSpace(v, inWorld) {
    if (this.space === 'world' && !inWorld) return qRotate(this.pose.rotation, v);
    if (this.space !== 'world' && inWorld) return qRotate(qConj(this.pose.rotation), v);
    return v;
  }

  _integrate(p, dt) {
    const a = p.startLifetime > 0 ? Math.min(Math.max(p.age / p.startLifetime, 0), 1) : 1;
    const draw = (k) => particleRandom(p.seed, RANDOM_KEY[k]);

    // Gravity (world -Y * 9.81 * modifier)
    const gMod = evalCurve(this.gravity, this._sysT01(this._emissionTime()), draw('gravity'));
    if (gMod) {
      let g = [0, -9.81 * gMod, 0];
      if (this.space !== 'world') g = this.pose.inverseVector(g);
      p.vel = [p.vel[0] + g[0] * dt, p.vel[1] + g[1] * dt, p.vel[2] + g[2] * dt];
    }

    if (this.forceMod) {
      const f = this._toSimSpace([
        evalCurve(this.forceMod.xyz[0], a, draw('forceX')),
        evalCurve(this.forceMod.xyz[1], a, draw('forceY')),
        evalCurve(this.forceMod.xyz[2], a, draw('forceZ')),
      ], this.forceMod.world);
      p.vel = [p.vel[0] + f[0] * dt, p.vel[1] + f[1] * dt, p.vel[2] + f[2] * dt];
    }

    let ax = 0, ay = 0, az = 0;
    let speedMod = 1;

    if (this.velMod) {
      const vm = this.velMod;
      const lin = this._toSimSpace([
        evalCurve(vm.linear[0], a, draw('velX')),
        evalCurve(vm.linear[1], a, draw('velY')),
        evalCurve(vm.linear[2], a, draw('velZ')),
      ], vm.world);
      ax += lin[0]; ay += lin[1]; az += lin[2];

      const orb = [
        evalCurve(vm.orbital[0], a, draw('orbX')),
        evalCurve(vm.orbital[1], a, draw('orbY')),
        evalCurve(vm.orbital[2], a, draw('orbZ')),
      ];
      const off = [
        evalCurve(vm.offset[0], a, draw('offX')),
        evalCurve(vm.offset[1], a, draw('offY')),
        evalCurve(vm.offset[2], a, draw('offZ')),
      ];
      const radial = evalCurve(vm.radial, a, draw('radial'));
      speedMod = evalCurve(vm.speedMod, a, draw('speedMod'));

      if (orb[0] || orb[1] || orb[2] || radial) {
        const centre = this.space === 'world' ? this.pose.point(off) : off;
        const rel = [p.pos[0] - centre[0], p.pos[1] - centre[1], p.pos[2] - centre[2]];
        if (orb[0] || orb[1] || orb[2]) {
          const ov = orbitVelocity(orb, rel, dt * speedMod);
          ax += ov[0]; ay += ov[1]; az += ov[2];
        }
        if (radial) {
          const rn = vNorm(rel, [0, 0, 0]);
          ax += rn[0] * radial; ay += rn[1] * radial; az += rn[2] * radial;
        }
      }
    }

    if (this.inheritMod && this.space === 'world') {
      const k = evalCurve(this.inheritMod.curve, a, draw('inherit'));
      const src = this.inheritMod.mode === 'initial' ? p.emitterVel : this.emitterVelocity;
      ax += src[0] * k; ay += src[1] * k; az += src[2] * k;
    }

    if (this.noiseMod) {
      const nm = this.noiseMod;
      let str = evalCurve(nm.strength[0], a, draw('noise'));
      if (nm.damping) str /= Math.max(nm.freq, 1e-6);
      const scroll = evalCurve(nm.scroll, a) * this.time;
      const n = curlNoise(
        p.pos[0] * nm.freq + scroll,
        p.pos[1] * nm.freq + scroll,
        p.pos[2] * nm.freq + scroll,
        nm.octaves,
        nm.octMult,
        nm.octScale
      );
      const amt = evalCurve(nm.posAmount, a, draw('noisePos'));
      ax += n[0] * str * amt;
      ay += n[1] * str * amt;
      az += n[2] * str * amt;
    }

    if (this.limitMod) {
      const lm = this.limitMod;
      const tx = p.vel[0] + ax, ty = p.vel[1] + ay, tz = p.vel[2] + az;
      const keep = Math.pow(1 - lm.dampen, dt * 60);
      const damp = (spd, lim) => (spd <= lim ? spd : lim + (spd - lim) * keep);
      if (lm.sep) {
        const lx = Math.abs(evalCurve(lm.xyz[0], a, draw('limitX')));
        const ly = Math.abs(evalCurve(lm.xyz[1], a, draw('limitY')));
        const lz = Math.abs(evalCurve(lm.xyz[2], a, draw('limitZ')));
        const nx = Math.sign(tx) * damp(Math.abs(tx), lx);
        const ny = Math.sign(ty) * damp(Math.abs(ty), ly);
        const nz = Math.sign(tz) * damp(Math.abs(tz), lz);
        p.vel = [nx - ax, ny - ay, nz - az];
      } else {
        const lim = Math.abs(evalCurve(lm.mag, a, draw('limit')));
        const spd = Math.hypot(tx, ty, tz);
        if (spd > lim && spd > 1e-12) {
          const ns = damp(spd, lim) / spd;
          p.vel = [tx * ns - ax, ty * ns - ay, tz * ns - az];
        }
      }
    }

    p.animVel = [ax, ay, az];
    const step = dt * speedMod;
    p.pos = [
      p.pos[0] + (p.vel[0] + ax) * step,
      p.pos[1] + (p.vel[1] + ay) * step,
      p.pos[2] + (p.vel[2] + az) * step,
    ];

    if (this.rotMod) {
      const rm = this.rotMod;
      const wz = evalCurve(rm.curves[2], a, draw('rotZ')) * p.flip;
      if (rm.sep) {
        const wx = evalCurve(rm.curves[0], a, draw('rotX')) * p.flip;
        const wy = evalCurve(rm.curves[1], a, draw('rotY')) * p.flip;
        p.rot = [p.rot[0] + wx * dt, p.rot[1] + wy * dt, p.rot[2] + wz * dt];
      } else {
        p.rot = [p.rot[0], p.rot[1], p.rot[2] + wz * dt];
      }
    }
  }

  evalParticleRender(p) {
    const a = p.startLifetime > 0 ? Math.min(Math.max(p.age / p.startLifetime, 0), 1) : 1;
    const draw = (k) => particleRandom(p.seed, RANDOM_KEY[k]);

    // Size
    let sx = p.startSize[0], sy = p.startSize[1], sz = p.startSize[2];
    if (this.sizeMod) {
      if (this.sizeMod.sep) {
        sx *= evalCurve(this.sizeMod.curves[0], a, draw('size'));
        sy *= evalCurve(this.sizeMod.curves[1], a, draw('sizeY'));
        sz *= evalCurve(this.sizeMod.curves[2], a, draw('sizeZ'));
      } else {
        const k = evalCurve(this.sizeMod.curves[0], a, draw('size'));
        sx *= k; sy *= k; sz *= k;
      }
    }
    sx *= this.emitterScale[0];
    sy *= this.emitterScale[1];
    sz *= this.emitterScale[2];

    // Color
    let col = p.startColor;
    if (this.colorMod) {
      const g = evalColor(this.colorMod, a, draw('color'));
      col = [col[0] * g[0], col[1] * g[1], col[2] * g[2], col[3] * g[3]];
    }

    // Sheet UV rect (Unity v-up)
    let uv = [0, 0, 1, 1];
    if (this.sheetMod) {
      const sh = this.sheetMod;
      const n = sh.singleRow ? sh.tx : sh.tx * sh.ty;
      const x = a < 1 ? (a * sh.cycles) % 1 : 1;
      const start = evalCurve(sh.startFrame, 0, draw('startFrame'));
      let f = evalCurve(sh.frameOverTime, x, draw('frame')) + start;
      if (f >= 1 || f < 0) f -= Math.floor(f);
      let idx = Math.min(Math.floor(f * n), n - 1);
      if (sh.singleRow) idx = p.row * sh.tx + idx;
      const c = idx % sh.tx;
      const r = Math.floor(idx / sh.tx);
      const u0 = c / sh.tx;
      const u1 = (c + 1) / sh.tx;
      const v1 = 1 - r / sh.ty;
      const v0 = v1 - 1 / sh.ty;
      uv = [u0, v0, u1, v1];
    }

    // Custom data
    let c1 = [0, 0, 0, 0];
    let c2 = [0, 0, 0, 0];
    if (this.customMod) {
      for (let s = 0; s < 2; s++) {
        const cm = this.customMod[s];
        if (!cm || cm.mode === 0) continue;
        let out;
        if (cm.mode === 1) {
          out = [
            cm.count > 0 ? evalCurve(cm.curves[0], a, draw(`custom${s}_0`)) : 0,
            cm.count > 1 ? evalCurve(cm.curves[1], a, draw(`custom${s}_1`)) : 0,
            cm.count > 2 ? evalCurve(cm.curves[2], a, draw(`custom${s}_2`)) : 0,
            cm.count > 3 ? evalCurve(cm.curves[3], a, draw(`custom${s}_3`)) : 0,
          ];
        } else {
          out = evalColor(cm.grad, a, draw(`customColor${s}`));
        }
        if (s === 0) c1 = out;
        else c2 = out;
      }
    }

    // Position & velocity in root Unity units
    let pos = p.pos;
    let vel = [p.vel[0] + p.animVel[0], p.vel[1] + p.animVel[1], p.vel[2] + p.animVel[2]];
    if (this.space !== 'world') {
      pos = this.pose.point(pos);
      vel = this.pose.vector(vel);
    }

    return { pos, vel, size: [sx, sy, sz], rot: p.rot, color: col, uv, c1, c2, meshChoice: p.meshChoice };
  }

  _trailWorldPos(simPos) {
    if (this.space === 'world') return [simPos[0], simPos[1], simPos[2]];
    return this.pose.point(simPos);
  }

  _trailPointPos(simPos) {
    if (this.trailMod && this.trailMod.worldSpace) {
      return this._trailWorldPos(simPos);
    }
    return [simPos[0], simPos[1], simPos[2]];
  }

  _updateParticleTrail(p, dt) {
    const pts = p.trailPoints;
    if (!pts || !this.trailMod) return;
    for (let i = 0; i < pts.length; i++) pts[i].age += dt;
    const life = p.trailLife || 1;
    // Drop oldest points beyond lifetime (keep at least 1 anchor if still alive)
    while (pts.length > 1 && pts[0].age > life) pts.shift();
    const cur = this._trailPointPos(p.pos);
    const minDist = Math.max(1e-4, this.trailMod.minVertexDistance || 0.2);
    const last = pts[pts.length - 1];
    const dist = Math.hypot(cur[0] - last.pos[0], cur[1] - last.pos[1], cur[2] - last.pos[2]);
    if (dist >= minDist) {
      pts.push({ pos: cur, age: 0 });
    }
  }

  evalTrails() {
    const tm = this.trailMod;
    if (!tm || this.particles.length === 0) return [];
    const ribbons = [];

    const mulColor = (a, b) => [a[0] * b[0], a[1] * b[1], a[2] * b[2], a[3] * b[3]];
    const getParticleBaseColor = (p) => {
      const a01 = p.startLifetime > 0 ? Math.min(Math.max(p.age / p.startLifetime, 0), 1) : 1;
      let c = p.startColor;
      if (this.colorMod) {
        c = mulColor(c, evalColor(this.colorMod, a01, particleRandom(p.seed, RANDOM_KEY.color)));
      }
      return c;
    };
    const getParticleWidth = (p) => {
      const a01 = p.startLifetime > 0 ? Math.min(Math.max(p.age / p.startLifetime, 0), 1) : 1;
      let sx = p.startSize[0];
      if (this.sizeMod) {
        sx *= evalCurve(this.sizeMod.curves[0], a01, particleRandom(p.seed, RANDOM_KEY.size));
      }
      return sx * this.emitterScale[0];
    };

    if (tm.mode === 'ribbon') {
      const groups = new Map();
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        const gKey = tm.ribbonCount > 1 ? p.serial % tm.ribbonCount : 0;
        let arr = groups.get(gKey);
        if (!arr) { arr = []; groups.set(gKey, arr); }
        arr.push(p);
      }
      for (const arr of groups.values()) {
        if (arr.length === 0) continue;
        arr.sort((a, b) => a.serial - b.serial);
        const raw = [];
        for (let i = 0; i < arr.length; i++) {
          const p = arr[i];
          const a01 = p.startLifetime > 0 ? Math.min(Math.max(p.age / p.startLifetime, 0), 1) : 1;
          const pos = this._trailWorldPos(p.pos);
          raw.push({
            pos,
            age01: a01,
            pColor: tm.inheritParticleColor ? getParticleBaseColor(p) : [1, 1, 1, 1],
            pWidth: tm.sizeAffectsWidth ? getParticleWidth(p) : this.emitterScale[0],
            rand: particleRandom(p.seed, RANDOM_KEY.trail),
          });
        }
        if (tm.attachRibbonsToTransform && raw.length > 0) {
          const last = raw[raw.length - 1];
          raw.push({
            pos: [this.pose.position[0], this.pose.position[1], this.pose.position[2]],
            age01: 0,
            pColor: last.pColor,
            pWidth: last.pWidth,
            rand: last.rand,
          });
        }
        if (raw.length < 2) continue;
        const pts = [];
        const denom = raw.length - 1;
        for (let i = 0; i < raw.length; i++) {
          const r = raw[i];
          const u = denom > 0 ? i / denom : 1; // 0 = tail (oldest), 1 = head (newest)
          const cLife = evalColor(tm.colorOverLifetime, r.age01, r.rand);
          const cTrail = evalColor(tm.colorOverTrail, u, r.rand);
          const col = mulColor(mulColor(r.pColor, cLife), cTrail);
          const w = evalCurve(tm.widthOverTrail, u, r.rand) * r.pWidth;
          pts.push({ pos: r.pos, width: Math.max(0, w), color: col, u });
        }
        ribbons.push(pts);
      }
    } else {
      // perParticle mode
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        const tp = p.trailPoints;
        if (!tp || tp.length === 0) continue;
        const curWorld = this._trailWorldPos(p.pos);
        const raw = [];
        for (let j = 0; j < tp.length; j++) {
          const wp = tm.worldSpace ? tp[j].pos : this._trailWorldPos(tp[j].pos);
          raw.push({ pos: wp, age: tp[j].age });
        }
        const lastRaw = raw[raw.length - 1];
        if (Math.hypot(curWorld[0] - lastRaw.pos[0], curWorld[1] - lastRaw.pos[1], curWorld[2] - lastRaw.pos[2]) > 1e-4) {
          raw.push({ pos: curWorld, age: 0 });
        }
        if (raw.length < 2) continue;
        const a01 = p.startLifetime > 0 ? Math.min(Math.max(p.age / p.startLifetime, 0), 1) : 1;
        const pColor = tm.inheritParticleColor ? getParticleBaseColor(p) : [1, 1, 1, 1];
        const pWidth = tm.sizeAffectsWidth ? getParticleWidth(p) : this.emitterScale[0];
        const cLife = evalColor(tm.colorOverLifetime, a01, p.trailRand);
        const baseCol = mulColor(pColor, cLife);
        const life = Math.max(0.01, p.trailLife || 1);
        const pts = [];
        for (let j = 0; j < raw.length; j++) {
          const u = Math.min(1, Math.max(0, 1 - raw[j].age / life)); // 0 = tail, 1 = head
          const cTrail = evalColor(tm.colorOverTrail, u, p.trailRand);
          const col = mulColor(baseCol, cTrail);
          const w = evalCurve(tm.widthOverTrail, u, p.trailRand) * pWidth;
          pts.push({ pos: raw[j].pos, width: Math.max(0, w), color: col, u });
        }
        ribbons.push(pts);
      }
    }

    return ribbons;
  }
}

export class ParticleWorld {
  constructor(doc, modelSeed = 249) {
    this.doc = doc;
    this.unit = doc.unit || 0.01;
    this.invUnit = 1 / this.unit;
    this.cameraHeightUnity = doc.camera ? doc.camera.size * 2 : 20;
    this.systems = (doc.systems || []).map((sys, idx) => new ParticleSystemSim(sys, doc, idx, modelSeed));

    // Wire up sub-emitter links
    for (let i = 0; i < this.systems.length; i++) {
      const def = doc.systems[i];
      if (def.sub && def.sub.length > 0) {
        for (const [childIdx, kind, prob] of def.sub) {
          if (this.systems[childIdx]) {
            this.systems[i].links.push({ child: this.systems[childIdx], kind, prob });
          }
        }
      }
    }
  }

  reset() {
    for (const sys of this.systems) {
      sys.clear();
    }
  }

  update(dt, ctx) {
    const clampedDt = Math.min(dt, 0.05);
    for (const sys of this.systems) {
      sys.update(clampedDt, ctx);
    }
  }

  getTotalAlive() {
    let total = 0;
    for (const sys of this.systems) total += sys.particles.length;
    return total;
  }
}
