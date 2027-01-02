(function () {
'use strict';

// ===== shaderManager.js =====
/**
 * WebGL shader programs and texture helpers for Arknights dynamic illustration layers & particles.
 * Implements the Torappu effect shaders documented in arkpedia-l2d-assets (plain, particle family, noise family,
 * custom vertex streams, flow distortion, dissolve, double edge, ramp, vertex disturb).
 */

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile error:\n${log}\n---\n${source}`);
  }
  return shader;
}

function createProgram(gl, vsSource, fsSource) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`Program link error:\n${log}`);
  }
  return prog;
}

// ---------------------------------------------------------------------------
// 1. Plain layer shader (image-space UVs, straight-alpha texture)
// ---------------------------------------------------------------------------

const PLAIN_VS = `
precision highp float;
attribute vec2 a_pos;
attribute vec2 a_uv;
attribute vec4 a_color;

uniform mat4 u_mvp;
uniform vec4 u_uvMap;    // (su, ou, sv, ov) on image-space UVs
uniform vec2 u_scroll;   // image-space UV scroll offset (t * scroll)

varying vec2 v_uv;
varying vec4 v_color;

void main() {
  gl_Position = u_mvp * vec4(a_pos, 0.0, 1.0);
  v_uv = vec2(a_uv.x * u_uvMap.x + u_uvMap.y, a_uv.y * u_uvMap.z + u_uvMap.w) + u_scroll;
  v_color = a_color;
}
`;

const PLAIN_FS = `
precision highp float;
uniform sampler2D u_tex;
uniform vec4 u_color;

varying vec2 v_uv;
varying vec4 v_color;

void main() {
  vec4 tex = texture2D(u_tex, v_uv);
  vec4 col = tex * u_color * v_color;
  col.a = clamp(col.a, 0.0, 1.0);
  gl_FragColor = col;
}
`;

// ---------------------------------------------------------------------------
// 1b. 3D Orthographic SkinnedMesh shader (Unity v-up UVs, up to 8 rigid bones)
// ---------------------------------------------------------------------------

const SKINNED3D_VS = `
precision highp float;
attribute vec3 a_pos;
attribute vec2 a_uv;
attribute float a_bone;

uniform mat4 u_mvp;
uniform mat4 u_bones[8];
uniform vec4 u_st;

varying vec2 v_uv;

void main() {
  mat4 skin = u_bones[0];
  for (int i = 1; i < 8; i++) {
    if (abs(a_bone - float(i)) < 0.5) {
      skin = u_bones[i];
    }
  }
  vec4 worldPos = skin * vec4(a_pos, 1.0);
  gl_Position = u_mvp * worldPos;
  vec2 stUv = a_uv * u_st.xy + u_st.zw;
  v_uv = vec2(stUv.x, 1.0 - stUv.y);
}
`;

const SKINNED3D_FS = `
precision highp float;
uniform sampler2D u_tex;
uniform vec4 u_color;

varying vec2 v_uv;

void main() {
  vec4 tex = texture2D(u_tex, v_uv);
  vec4 col = tex * u_color;
  col.a = clamp(col.a, 0.0, 1.0);
  gl_FragColor = col;
}
`;

// ---------------------------------------------------------------------------
// 2. Torappu Particle / Effect Shader (family: 'particle')
//    Supports both effect/tilted layers and particle systems (with optional custom vertex streams).
// ---------------------------------------------------------------------------

const EFFECT_VS = `
precision highp float;
attribute vec2 a_pos;
attribute vec2 a_uv;
attribute vec4 a_color;
attribute vec4 a_c0; // custom inputs 0..3: mainUV(0,1), dissolveUV(2,3)
attribute vec4 a_c1; // custom inputs 4..7: amount(4), distortIntensity/border(5), noiseUV(6,7)

uniform mat4 u_mvp;

varying vec2 v_uv;
varying vec4 v_color;
varying vec4 v_c0;
varying vec4 v_c1;

void main() {
  gl_Position = u_mvp * vec4(a_pos, 0.0, 1.0);
  v_uv = a_uv;
  v_color = a_color;
  v_c0 = a_c0;
  v_c1 = a_c1;
}
`;

const EFFECT_FS = `
precision highp float;

uniform sampler2D u_mainTex;
uniform sampler2D u_distortTex0;
uniform sampler2D u_distortTex1;
uniform sampler2D u_weightTex;
uniform sampler2D u_dissolveTex0;
uniform sampler2D u_dissolveTex1;
uniform sampler2D u_rampTex;

uniform vec4 u_color;
uniform int u_pmaOut;          // 1 for premultiplied / add-premultiplied particle switch
uniform int u_customMode;      // 0: none, 1: Disturb/Ram(CustomData), 2: Dissolve(CustomData)

// Main texture params
uniform vec4 u_mainST;         // sx, sy, ox, oy
uniform vec2 u_mainOff;        // fract(t*speed) + t*scroll
uniform int u_mainFract;       // 1 = fract(uv) before sampling
uniform vec4 u_mainImgMap;     // (su, ou, sv, ov) animated image-space UV remap

// Distort params
uniform int u_distortCount;    // 0, 1, or 2
uniform int u_distortSpace;    // 0: main, 1: raw
uniform float u_distortMain;
uniform float u_distortDissolve;
uniform vec2 u_distortConst;
uniform int u_hasWeight;
uniform vec4 u_weightST;
uniform vec2 u_weightOff;

uniform int u_distortTex0Bound;
uniform vec4 u_distort0ST;
uniform vec2 u_distort0Off;
uniform vec2 u_distort0Anchor;
uniform vec2 u_distort0Int;

uniform int u_distortTex1Bound;
uniform vec4 u_distort1ST;
uniform vec2 u_distort1Off;
uniform vec2 u_distort1Anchor;
uniform vec2 u_distort1Int;

// Dissolve params (up to 2)
uniform int u_dissolveCount;
uniform vec4 u_diss0ST;
uniform vec2 u_diss0Off;
uniform float u_diss0Amount;
uniform float u_diss0Border;
uniform int u_diss0Fract;
uniform int u_diss0VertexAlpha; // 1 = by: "vertexAlpha"
uniform float u_diss0Rot;       // optional static UV rotation in radians (0 = no-op)

uniform vec4 u_diss1ST;
uniform vec2 u_diss1Off;
uniform float u_diss1Amount;
uniform float u_diss1Border;
uniform int u_diss1Fract;

// Edge params (Double edge)
uniform int u_hasEdge;
uniform vec4 u_edgeColor;
uniform float u_edgePow;
uniform int u_edgeEpsilon;

// Ramp params
uniform int u_hasRamp;
uniform vec4 u_rampST;
uniform vec2 u_rampOff;

varying vec2 v_uv;
varying vec4 v_color;
varying vec4 v_c0;
varying vec4 v_c1;

vec4 sampleUnity(sampler2D tex, vec2 uv) {
  return texture2D(tex, vec2(uv.x, 1.0 - uv.y));
}

float roundEvenCompat(float x) {
  float f = floor(x);
  float frac = x - f;
  if (frac > 0.5) return f + 1.0;
  if (frac < 0.5) return f;
  return mod(f, 2.0) == 0.0 ? f : f + 1.0;
}

float computeDissolve(float r, float amount, float border) {
  float b = max(border, 1e-6);
  float k = 1.0 - roundEvenCompat(amount + 0.5);
  return clamp((r - amount + b * k) / b, 0.0, 1.0);
}

void main() {
  vec2 rawUV = v_uv;
  vec2 cMain = (u_customMode > 0) ? v_c0.xy : vec2(0.0);
  vec2 cDiss = (u_customMode > 0) ? v_c0.zw : vec2(0.0);
  float cAmount = (u_customMode > 0) ? v_c1.x : 0.0;
  float cExtra5 = (u_customMode > 0) ? v_c1.y : 0.0;
  vec2 cNoise = (u_customMode == 1) ? v_c1.zw : vec2(0.0);

  // 1. Flow distortion
  vec2 flow = vec2(0.0);
  if (u_distortCount > 0) {
    vec2 sum = vec2(0.0);
    // Map 0
    float r0 = 0.0;
    if (u_distortTex0Bound == 1) {
      vec2 duv0 = rawUV * u_distort0ST.xy + u_distort0ST.zw + u_distort0Off + cNoise;
      r0 = sampleUnity(u_distortTex0, duv0).r;
    }
    vec2 int0 = u_distort0Int + ((u_customMode == 1) ? vec2(cExtra5) : vec2(0.0));
    sum += (vec2(r0) - u_distort0Anchor) * int0;

    // Map 1
    if (u_distortCount > 1) {
      float r1 = 0.0;
      if (u_distortTex1Bound == 1) {
        vec2 duv1 = rawUV * u_distort1ST.xy + u_distort1ST.zw + u_distort1Off;
        r1 = sampleUnity(u_distortTex1, duv1).r;
      }
      sum += (vec2(r1) - u_distort1Anchor) * u_distort1Int;
    }

    if (u_hasWeight == 1) {
      vec2 wuv = rawUV * u_weightST.xy + u_weightST.zw + u_weightOff;
      vec2 w = sampleUnity(u_weightTex, wuv).rg;
      sum *= w;
    }
    flow = sum + u_distortConst;
  }

  vec2 baseUV = (u_distortSpace == 1) ? (rawUV + flow) : rawUV;

  // 2. Main texture
  vec2 mainUV = baseUV * u_mainST.xy + u_mainST.zw + u_mainOff + cMain;
  if (u_distortSpace == 0 && u_distortCount > 0) {
    mainUV += flow * u_distortMain;
  }
  if (u_mainFract == 1) {
    mainUV = fract(mainUV);
  }
  // Apply optional animated image-space UV remap
  vec2 mainImgUV = vec2(mainUV.x, 1.0 - mainUV.y);
  mainImgUV = vec2(mainImgUV.x * u_mainImgMap.x + u_mainImgMap.y, mainImgUV.y * u_mainImgMap.z + u_mainImgMap.w);
  vec4 tex = texture2D(u_mainTex, mainImgUV);

  // 3. Ramp
  if (u_hasRamp == 1) {
    vec2 ruv = baseUV * u_rampST.xy + u_rampST.zw + u_rampOff;
    tex *= sampleUnity(u_rampTex, ruv);
  }

  // 4. Base colour
  vec4 vcol = (u_diss0VertexAlpha == 1) ? vec4(v_color.rgb, 1.0) : v_color;
  vec4 col = tex * u_color * vcol;

  // 5. Dissolves
  float dissFactor = 1.0;
  if (u_dissolveCount > 0) {
    vec2 d0uv = baseUV * u_diss0ST.xy + u_diss0ST.zw + u_diss0Off + cDiss;
    if (u_distortSpace == 0 && u_distortCount > 0) {
      d0uv += flow * u_distortDissolve;
    }
    if (u_diss0Rot != 0.0) {
      vec2 dc = d0uv - 0.5;
      float cs = cos(u_diss0Rot);
      float sn = sin(u_diss0Rot);
      d0uv = vec2(dc.x * cs - dc.y * sn, dc.x * sn + dc.y * cs) + 0.5;
    }
    if (u_diss0Fract == 1) {
      d0uv = fract(d0uv);
    }
    float dr0 = sampleUnity(u_dissolveTex0, d0uv).r;
    if (u_diss0VertexAlpha == 1) {
      float va = v_color.a;
      float b = max(u_diss0Border, 1e-6);
      dissFactor *= clamp((dr0 - (1.0 - va) + va * b) / b, 0.0, 1.0);
    } else {
      float amt0 = u_diss0Amount + cAmount;
      float brd0 = u_diss0Border + ((u_customMode == 2) ? cExtra5 : 0.0);
      dissFactor *= computeDissolve(dr0, amt0, brd0);
    }
  }
  if (u_dissolveCount > 1) {
    vec2 d1uv = baseUV * u_diss1ST.xy + u_diss1ST.zw + u_diss1Off;
    if (u_diss1Fract == 1) {
      d1uv = fract(d1uv);
    }
    float dr1 = sampleUnity(u_dissolveTex1, d1uv).r;
    dissFactor *= computeDissolve(dr1, u_diss1Amount, u_diss1Border);
  }

  // 6. Double edge
  if (u_hasEdge == 1) {
    float ea = max(u_edgeColor.a, 1e-6);
    float ratio;
    if (u_edgeEpsilon == 1) {
      ratio = (dissFactor + 0.001) / (ea + 0.001);
    } else {
      ratio = dissFactor / ea;
    }
    float s = smoothstep(0.0, 1.0, ratio);
    float e = pow(max(1.0 - s, 0.0), u_edgePow);
    if (u_edgeEpsilon == 1) {
      e = max(e, 0.001);
    }
    col.rgb = mix(col.rgb, u_edgeColor.rgb, e);
    float baseAlpha = clamp(col.a * dissFactor, 0.0, 1.0);
    col.a = mix(baseAlpha, clamp(u_edgeColor.a * baseAlpha, 0.0, 1.0), e);
  } else {
    col.a = clamp(col.a * dissFactor, 0.0, 1.0);
  }

  if (u_pmaOut == 1) {
    col.rgb = col.rgb * col.a * 2.0;
  }

  gl_FragColor = col;
}
`;

// ---------------------------------------------------------------------------
// 3. Noise Family Shader (Disturb2: family: 'noise')
// ---------------------------------------------------------------------------

const NOISE_FS = `
precision highp float;

uniform sampler2D u_mainTex;
uniform sampler2D u_noiseTex;
uniform int u_hasNoise;
uniform vec4 u_color;
uniform vec4 u_mainST;
uniform vec2 u_mainOff;
uniform vec4 u_mainImgMap;
uniform vec4 u_noise1;      // scale, speed, x, y
uniform vec4 u_noise2;      // scale, speed, x, y
uniform vec2 u_noiseOff;    // integrated (or t/20*speed) scroll per channel
uniform int u_mode;         // 0: default, 1: add, 2: glow
uniform vec4 u_glow;

varying vec2 v_uv;
varying vec4 v_color;

vec4 sampleUnity(sampler2D tex, vec2 uv) {
  return texture2D(tex, vec2(uv.x, 1.0 - uv.y));
}

void main() {
  vec2 mainUV = v_uv * u_mainST.xy + u_mainST.zw + u_mainOff;
  if (u_hasNoise == 1) {
    vec2 n1uv = mainUV * u_noise1.x + vec2(fract(u_noiseOff.x));
    vec2 n2uv = mainUV * u_noise2.x + vec2(fract(u_noiseOff.y));
    float nr = sampleUnity(u_noiseTex, n1uv).r;
    float ng = sampleUnity(u_noiseTex, n2uv).g;
    mainUV += 0.1 * (nr * u_noise1.zw + ng * u_noise2.zw);
  }
  vec2 imgUV = vec2(mainUV.x, 1.0 - mainUV.y);
  imgUV = vec2(imgUV.x * u_mainImgMap.x + u_mainImgMap.y, imgUV.y * u_mainImgMap.z + u_mainImgMap.w);
  vec4 tex = texture2D(u_mainTex, imgUV);

  vec4 col;
  if (u_mode == 2) {
    // glow: texture.r * colour + texture.g * glow
    col = tex.r * u_color + tex.g * u_glow;
    col.a = clamp(col.a * v_color.a, 0.0, 1.0);
  } else if (u_mode == 1) {
    // add: rgb * texture alpha
    col.rgb = tex.rgb * u_color.rgb * v_color.rgb * tex.a;
    col.a = clamp(tex.a * u_color.a * v_color.a, 0.0, 1.0);
  } else {
    // default: texture * colour with vertex alpha
    col = tex * u_color;
    col.a = clamp(col.a * v_color.a, 0.0, 1.0);
  }
  gl_FragColor = col;
}
`;
function wrapToGL(gl, mode) {
  if (mode === 'clamp') return gl.CLAMP_TO_EDGE;
  if (mode === 'mirror') return gl.MIRRORED_REPEAT;
  return gl.REPEAT;
}
function isPowerOf2(v) {
  return (v & (v - 1)) === 0;
}

/**
 * Create a WebGLTexture from an ImageBitmap or HTMLImageElement with NPOT-safe wrap handling.
 */
function createLayerTexture(gl, image, wrap = ['repeat', 'repeat']) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);

  const w = image.width;
  const h = image.height;
  const pot = isPowerOf2(w) && isPowerOf2(h);

  // WebGL 1 requires CLAMP_TO_EDGE for NPOT textures unless using WebGL 2
  const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
  const canWrap = isWebGL2 || pot;

  const wrapS = canWrap ? wrapToGL(gl, wrap[0]) : gl.CLAMP_TO_EDGE;
  const wrapT = canWrap ? wrapToGL(gl, wrap[1]) : gl.CLAMP_TO_EDGE;

  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

// ---------------------------------------------------------------------------
// 3b. RGB Split Glitch Shader (Torappu/Particles/RGBsplit: family: 'rgbSplit')
// ---------------------------------------------------------------------------

const RGB_SPLIT_FS = `
precision highp float;

uniform sampler2D u_mainTex;
uniform vec4 u_color;
uniform float u_time;
uniform float u_amount;
uniform float u_splitBase;
uniform float u_splitFreq;
uniform float u_splitIntensity;
uniform float u_splitRandom;
uniform vec2 u_offsetR;
uniform vec2 u_offsetG;
uniform vec2 u_offsetB;
uniform int u_flipY;

varying vec2 v_uv;
varying vec4 v_color;

float hash11(float n) {
  return fract(sin(n * 127.1) * 43758.5453123);
}

vec4 sampleScreen(vec2 uv) {
  vec2 s = u_flipY == 1 ? vec2(uv.x, 1.0 - uv.y) : uv;
  return texture2D(u_mainTex, s);
}

void main() {
  vec2 uv = v_uv;
  float freq = max(u_splitFreq, 0.01);
  // Periodic horizontal slice jitter matching Torappu RGBsplit feel
  float tick = floor(u_time * freq * 3.0);
  float burst = step(1.0 - clamp(u_splitRandom * 0.45, 0.0, 0.9), hash11(tick * 1.37));
  float band = floor(uv.y * 16.0);
  float bandRand = hash11(band * 13.7 + tick * 7.13) * 2.0 - 1.0;
  float slice = burst * bandRand * u_splitIntensity * u_splitBase * 0.08;
  float ca = u_amount * (0.15 + 0.85 * burst) * 0.25;

  vec2 uvR = clamp(vec2(uv.x + slice + u_offsetR.x * ca, uv.y + u_offsetR.y * ca), 0.0, 1.0);
  vec2 uvG = clamp(vec2(uv.x + slice + u_offsetG.x * ca, uv.y + u_offsetG.y * ca), 0.0, 1.0);
  vec2 uvB = clamp(vec2(uv.x + slice + u_offsetB.x * ca, uv.y + u_offsetB.y * ca), 0.0, 1.0);

  vec4 cR = sampleScreen(uvR);
  vec4 cG = sampleScreen(uvG);
  vec4 cB = sampleScreen(uvB);

  vec4 col = vec4(cR.r, cG.g, cB.b, max(cG.a, max(cR.a, cB.a)));
  gl_FragColor = col * u_color * v_color;
}
`;
function createSolidTexture(gl, r, g, b, a) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([r, g, b, a]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}
function applyBlendMode(gl, blend) {
  gl.enable(gl.BLEND);
  if (blend === 'add') {
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ZERO, gl.ONE);
  } else if (blend === 'premultiplied') {
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  } else if (blend === 'add-premultiplied') {
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
  } else {
    // alpha (straight)
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
}
function applyCullMode(gl, cull, mirrored = false) {
  if (!cull) {
    gl.disable(gl.CULL_FACE);
    return;
  }
  gl.enable(gl.CULL_FACE);
  // Unity front faces wind clockwise on screen
  gl.frontFace(gl.CW);
  let effective = cull; // 1 = front, 2 = back
  if (mirrored) {
    effective = cull === 1 ? 2 : 1;
  }
  gl.cullFace(effective === 1 ? gl.FRONT : gl.BACK);
}
function fract(x) {
  return x - Math.floor(x);
}
class ShaderManager {
  constructor(gl) {
    this.gl = gl;
    this.whiteTex = createSolidTexture(gl, 255, 255, 255, 255);
    this.blackTex = createSolidTexture(gl, 0, 0, 0, 255);

    this.plain = this._initPlain();
    this.skinned3d = this._initSkinned3D();
    this.effect = this._initEffect();
    this.noise = this._initNoise();
    this.rgbSplit = this._initRGBSplit();
  }

  _initRGBSplit() {
    const gl = this.gl;
    const prog = createProgram(gl, PLAIN_VS, RGB_SPLIT_FS);
    const u = (name) => gl.getUniformLocation(prog, name);
    return {
      prog,
      a_pos: gl.getAttribLocation(prog, 'a_pos'),
      a_uv: gl.getAttribLocation(prog, 'a_uv'),
      a_color: gl.getAttribLocation(prog, 'a_color'),
      u_mvp: u('u_mvp'),
      u_uvMap: u('u_uvMap'),
      u_scroll: u('u_scroll'),
      u_mainTex: u('u_mainTex'),
      u_color: u('u_color'),
      u_time: u('u_time'),
      u_amount: u('u_amount'),
      u_splitBase: u('u_splitBase'),
      u_splitFreq: u('u_splitFreq'),
      u_splitIntensity: u('u_splitIntensity'),
      u_splitRandom: u('u_splitRandom'),
      u_offsetR: u('u_offsetR'),
      u_offsetG: u('u_offsetG'),
      u_offsetB: u('u_offsetB'),
      u_flipY: u('u_flipY'),
    };
  }

  _initSkinned3D() {
    const gl = this.gl;
    const prog = createProgram(gl, SKINNED3D_VS, SKINNED3D_FS);
    return {
      prog,
      a_pos: gl.getAttribLocation(prog, 'a_pos'),
      a_uv: gl.getAttribLocation(prog, 'a_uv'),
      a_bone: gl.getAttribLocation(prog, 'a_bone'),
      u_mvp: gl.getUniformLocation(prog, 'u_mvp'),
      u_bones: gl.getUniformLocation(prog, 'u_bones'),
      u_st: gl.getUniformLocation(prog, 'u_st'),
      u_tex: gl.getUniformLocation(prog, 'u_tex'),
      u_color: gl.getUniformLocation(prog, 'u_color'),
    };
  }

  _initPlain() {
    const gl = this.gl;
    const prog = createProgram(gl, PLAIN_VS, PLAIN_FS);
    return {
      prog,
      a_pos: gl.getAttribLocation(prog, 'a_pos'),
      a_uv: gl.getAttribLocation(prog, 'a_uv'),
      a_color: gl.getAttribLocation(prog, 'a_color'),
      u_mvp: gl.getUniformLocation(prog, 'u_mvp'),
      u_uvMap: gl.getUniformLocation(prog, 'u_uvMap'),
      u_scroll: gl.getUniformLocation(prog, 'u_scroll'),
      u_tex: gl.getUniformLocation(prog, 'u_tex'),
      u_color: gl.getUniformLocation(prog, 'u_color'),
    };
  }

  _initEffect() {
    const gl = this.gl;
    const prog = createProgram(gl, EFFECT_VS, EFFECT_FS);
    const u = (name) => gl.getUniformLocation(prog, name);
    return {
      prog,
      a_pos: gl.getAttribLocation(prog, 'a_pos'),
      a_uv: gl.getAttribLocation(prog, 'a_uv'),
      a_color: gl.getAttribLocation(prog, 'a_color'),
      a_c0: gl.getAttribLocation(prog, 'a_c0'),
      a_c1: gl.getAttribLocation(prog, 'a_c1'),
      u_mvp: u('u_mvp'),
      u_mainTex: u('u_mainTex'),
      u_distortTex0: u('u_distortTex0'),
      u_distortTex1: u('u_distortTex1'),
      u_weightTex: u('u_weightTex'),
      u_dissolveTex0: u('u_dissolveTex0'),
      u_dissolveTex1: u('u_dissolveTex1'),
      u_rampTex: u('u_rampTex'),
      u_color: u('u_color'),
      u_pmaOut: u('u_pmaOut'),
      u_customMode: u('u_customMode'),
      u_mainST: u('u_mainST'),
      u_mainOff: u('u_mainOff'),
      u_mainFract: u('u_mainFract'),
      u_mainImgMap: u('u_mainImgMap'),
      u_distortCount: u('u_distortCount'),
      u_distortSpace: u('u_distortSpace'),
      u_distortMain: u('u_distortMain'),
      u_distortDissolve: u('u_distortDissolve'),
      u_distortConst: u('u_distortConst'),
      u_hasWeight: u('u_hasWeight'),
      u_weightST: u('u_weightST'),
      u_weightOff: u('u_weightOff'),
      u_distortTex0Bound: u('u_distortTex0Bound'),
      u_distort0ST: u('u_distort0ST'),
      u_distort0Off: u('u_distort0Off'),
      u_distort0Anchor: u('u_distort0Anchor'),
      u_distort0Int: u('u_distort0Int'),
      u_distortTex1Bound: u('u_distortTex1Bound'),
      u_distort1ST: u('u_distort1ST'),
      u_distort1Off: u('u_distort1Off'),
      u_distort1Anchor: u('u_distort1Anchor'),
      u_distort1Int: u('u_distort1Int'),
      u_dissolveCount: u('u_dissolveCount'),
      u_diss0ST: u('u_diss0ST'),
      u_diss0Off: u('u_diss0Off'),
      u_diss0Amount: u('u_diss0Amount'),
      u_diss0Border: u('u_diss0Border'),
      u_diss0Fract: u('u_diss0Fract'),
      u_diss0VertexAlpha: u('u_diss0VertexAlpha'),
      u_diss0Rot: u('u_diss0Rot'),
      u_diss1ST: u('u_diss1ST'),
      u_diss1Off: u('u_diss1Off'),
      u_diss1Amount: u('u_diss1Amount'),
      u_diss1Border: u('u_diss1Border'),
      u_diss1Fract: u('u_diss1Fract'),
      u_hasEdge: u('u_hasEdge'),
      u_edgeColor: u('u_edgeColor'),
      u_edgePow: u('u_edgePow'),
      u_edgeEpsilon: u('u_edgeEpsilon'),
      u_hasRamp: u('u_hasRamp'),
      u_rampST: u('u_rampST'),
      u_rampOff: u('u_rampOff'),
    };
  }

  _initNoise() {
    const gl = this.gl;
    const prog = createProgram(gl, EFFECT_VS, NOISE_FS);
    const u = (name) => gl.getUniformLocation(prog, name);
    return {
      prog,
      a_pos: gl.getAttribLocation(prog, 'a_pos'),
      a_uv: gl.getAttribLocation(prog, 'a_uv'),
      a_color: gl.getAttribLocation(prog, 'a_color'),
      u_mvp: u('u_mvp'),
      u_mainTex: u('u_mainTex'),
      u_noiseTex: u('u_noiseTex'),
      u_hasNoise: u('u_hasNoise'),
      u_color: u('u_color'),
      u_mainST: u('u_mainST'),
      u_mainOff: u('u_mainOff'),
      u_mainImgMap: u('u_mainImgMap'),
      u_noise1: u('u_noise1'),
      u_noise2: u('u_noise2'),
      u_noiseOff: u('u_noiseOff'),
      u_mode: u('u_mode'),
      u_glow: u('u_glow'),
    };
  }

  /**
   * Bind all uniforms and textures for a Torappu 'particle' or 'noise' effect shader.
   */
  bindEffectShader(shader, mainTexIndex, color, textures, mvp, t, overrides = null, imgMap = null, blend = 'alpha', customMode = 0) {
    const gl = this.gl;
    const getTex = (idx) => (idx != null && textures[idx] ? textures[idx] : this.whiteTex);
    const ov = overrides || {};

    if (shader.family === 'rgbSplit') {
      const p = this.rgbSplit;
      gl.useProgram(p.prog);
      gl.uniformMatrix4fv(p.u_mvp, false, mvp);
      if (imgMap) gl.uniform4f(p.u_uvMap, imgMap[0], imgMap[1], imgMap[2], imgMap[3]);
      else gl.uniform4f(p.u_uvMap, 1, 0, 1, 0);
      gl.uniform2f(p.u_scroll, 0, 0);
      gl.uniform4f(p.u_color, color[0], color[1], color[2], color[3]);
      gl.uniform1f(p.u_time, t);
      gl.uniform1f(p.u_amount, shader.amount ?? 0.039);
      gl.uniform1f(p.u_splitBase, shader.splitBase ?? 0.24);
      gl.uniform1f(p.u_splitFreq, shader.splitFreq ?? 1.0);
      gl.uniform1f(p.u_splitIntensity, shader.splitIntensity ?? 0.34);
      gl.uniform1f(p.u_splitRandom, shader.splitRandom ?? 0.64);
      const oR = shader.offsetR || [1, 0];
      const oG = shader.offsetG || [0, 0];
      const oB = shader.offsetB || [-1, 0];
      gl.uniform2f(p.u_offsetR, oR[0], oR[1]);
      gl.uniform2f(p.u_offsetG, oG[0], oG[1]);
      gl.uniform2f(p.u_offsetB, oB[0], oB[1]);
      gl.uniform1i(p.u_flipY, shader.flipY === false ? 0 : 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, getTex(mainTexIndex));
      gl.uniform1i(p.u_mainTex, 0);
      return p;
    }

    if (shader.family === 'noise') {
      const p = this.noise;
      gl.useProgram(p.prog);
      gl.uniformMatrix4fv(p.u_mvp, false, mvp);
      gl.uniform4f(p.u_color, color[0], color[1], color[2], color[3]);

      const main = shader.main || { st: [1, 1, 0, 0], speed: [0, 0], scroll: [0, 0] };
      const st = ov['main.st'] || main.st || [1, 1, 0, 0];
      gl.uniform4f(p.u_mainST, st[0], st[1], st[2], st[3]);
      const mOff = computeMapOffset(main, t, ov['main.offset']);
      gl.uniform2f(p.u_mainOff, mOff[0], mOff[1]);

      if (imgMap) gl.uniform4f(p.u_mainImgMap, imgMap[0], imgMap[1], imgMap[2], imgMap[3]);
      else gl.uniform4f(p.u_mainImgMap, 1, 0, 1, 0);

      const n1 = ov['noise1'] || shader.noise1 || [1, 1, 1, 1];
      const n2 = ov['noise2'] || shader.noise2 || [1, 1, 1, 1];
      gl.uniform4f(p.u_noise1, n1[0], n1[1], n1[2], n1[3]);
      gl.uniform4f(p.u_noise2, n2[0], n2[1], n2[2], n2[3]);

      const nOff = ov['noise.offset'] ? [ov['noise.offset'][0], ov['noise.offset'][1]] : [(t / 20) * n1[1], (t / 20) * n2[1]];
      gl.uniform2f(p.u_noiseOff, nOff[0], nOff[1]);

      const mode = shader.mode === 'glow' ? 2 : shader.mode === 'add' ? 1 : 0;
      gl.uniform1i(p.u_mode, mode);
      const glow = ov['glow'] || shader.glow || [0, 0, 0, 0];
      gl.uniform4f(p.u_glow, glow[0], glow[1], glow[2], glow[3]);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, getTex(mainTexIndex));
      gl.uniform1i(p.u_mainTex, 0);

      const hasNoise = shader.noise && shader.noise.texture != null ? 1 : 0;
      gl.uniform1i(p.u_hasNoise, hasNoise);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, hasNoise ? getTex(shader.noise.texture) : this.blackTex);
      gl.uniform1i(p.u_noiseTex, 1);

      return p;
    }

    // family: 'particle'
    const p = this.effect;
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.u_mvp, false, mvp);
    gl.uniform4f(p.u_color, color[0], color[1], color[2], color[3]);
    gl.uniform1i(p.u_pmaOut, blend === 'premultiplied' || blend === 'add-premultiplied' ? 1 : 0);
    gl.uniform1i(p.u_customMode, customMode);

    // Main map
    const main = shader.main || { st: [1, 1, 0, 0], speed: [0, 0], scroll: [0, 0], fract: false };
    const mst = ov['main.st'] || main.st || [1, 1, 0, 0];
    gl.uniform4f(p.u_mainST, mst[0], mst[1], mst[2], mst[3]);
    const mOff = computeMapOffset(main, t, ov['main.offset']);
    gl.uniform2f(p.u_mainOff, mOff[0], mOff[1]);
    gl.uniform1i(p.u_mainFract, main.fract ? 1 : 0);
    if (imgMap) gl.uniform4f(p.u_mainImgMap, imgMap[0], imgMap[1], imgMap[2], imgMap[3]);
    else gl.uniform4f(p.u_mainImgMap, 1, 0, 1, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, getTex(mainTexIndex));
    gl.uniform1i(p.u_mainTex, 0);

    // Distort
    const dist = shader.distort;
    if (dist && dist.maps && dist.maps.length > 0) {
      gl.uniform1i(p.u_distortCount, Math.min(2, dist.maps.length));
      gl.uniform1i(p.u_distortSpace, dist.space === 'raw' ? 1 : 0);
      gl.uniform1f(p.u_distortMain, ov['distort.main'] ?? dist.main ?? 1.0);
      gl.uniform1f(p.u_distortDissolve, ov['distort.dissolve'] ?? dist.dissolve ?? 0.0);
      const dc = dist.constant || [0, 0];
      gl.uniform2f(p.u_distortConst, dc[0], dc[1]);

      const d0 = dist.maps[0];
      const d0Bound = d0.texture != null ? 1 : 0;
      gl.uniform1i(p.u_distortTex0Bound, d0Bound);
      const d0st = ov['distort.maps.0.st'] || d0.st || [1, 1, 0, 0];
      gl.uniform4f(p.u_distort0ST, d0st[0], d0st[1], d0st[2], d0st[3]);
      const d0off = computeMapOffset(d0, t, ov['distort.maps.0.offset']);
      gl.uniform2f(p.u_distort0Off, d0off[0], d0off[1]);
      const d0a = d0.anchor || [0, 0];
      gl.uniform2f(p.u_distort0Anchor, d0a[0], d0a[1]);
      const d0i = ov['distort.maps.0.intensity'] || d0.intensity || [0, 0];
      gl.uniform2f(p.u_distort0Int, d0i[0], d0i[1]);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, d0Bound ? getTex(d0.texture) : this.blackTex);
      gl.uniform1i(p.u_distortTex0, 1);

      if (dist.maps.length > 1) {
        const d1 = dist.maps[1];
        const d1Bound = d1.texture != null ? 1 : 0;
        gl.uniform1i(p.u_distortTex1Bound, d1Bound);
        const d1st = ov['distort.maps.1.st'] || d1.st || [1, 1, 0, 0];
        gl.uniform4f(p.u_distort1ST, d1st[0], d1st[1], d1st[2], d1st[3]);
        const d1off = computeMapOffset(d1, t, ov['distort.maps.1.offset']);
        gl.uniform2f(p.u_distort1Off, d1off[0], d1off[1]);
        const d1a = d1.anchor || [0, 0];
        gl.uniform2f(p.u_distort1Anchor, d1a[0], d1a[1]);
        const d1i = ov['distort.maps.1.intensity'] || d1.intensity || [0, 0];
        gl.uniform2f(p.u_distort1Int, d1i[0], d1i[1]);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, d1Bound ? getTex(d1.texture) : this.blackTex);
        gl.uniform1i(p.u_distortTex1, 2);
      } else {
        gl.uniform1i(p.u_distortTex1Bound, 0);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.blackTex);
        gl.uniform1i(p.u_distortTex1, 2);
      }

      if (dist.weight && dist.weight.texture != null) {
        gl.uniform1i(p.u_hasWeight, 1);
        const wst = ov['distort.weight.st'] || dist.weight.st || [1, 1, 0, 0];
        gl.uniform4f(p.u_weightST, wst[0], wst[1], wst[2], wst[3]);
        const woff = computeMapOffset(dist.weight, t, null);
        gl.uniform2f(p.u_weightOff, woff[0], woff[1]);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, getTex(dist.weight.texture));
        gl.uniform1i(p.u_weightTex, 3);
      } else {
        gl.uniform1i(p.u_hasWeight, 0);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.whiteTex);
        gl.uniform1i(p.u_weightTex, 3);
      }
    } else {
      gl.uniform1i(p.u_distortCount, 0);
      gl.uniform1i(p.u_hasWeight, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.blackTex);
      gl.uniform1i(p.u_distortTex0, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.blackTex);
      gl.uniform1i(p.u_distortTex1, 2);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.whiteTex);
      gl.uniform1i(p.u_weightTex, 3);
    }

    // Dissolve
    const diss = shader.dissolve || [];
    gl.uniform1i(p.u_dissolveCount, Math.min(2, diss.length));
    if (diss.length > 0) {
      const m0 = diss[0];
      const st0 = ov['dissolve.0.st'] || m0.st || [1, 1, 0, 0];
      gl.uniform4f(p.u_diss0ST, st0[0], st0[1], st0[2], st0[3]);
      const off0 = computeMapOffset(m0, t, ov['dissolve.0.offset']);
      gl.uniform2f(p.u_diss0Off, off0[0], off0[1]);
      gl.uniform1f(p.u_diss0Amount, ov['dissolve.0.amount'] ?? m0.amount ?? 0.0);
      gl.uniform1f(p.u_diss0Border, ov['dissolve.0.border'] ?? m0.border ?? 0.1);
      gl.uniform1i(p.u_diss0Fract, m0.fract ? 1 : 0);
      gl.uniform1i(p.u_diss0VertexAlpha, m0.by === 'vertexAlpha' ? 1 : 0);
      gl.uniform1f(p.u_diss0Rot, m0.rot || 0.0);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, getTex(m0.texture));
      gl.uniform1i(p.u_dissolveTex0, 4);
    } else {
      gl.uniform1i(p.u_diss0VertexAlpha, 0);
      gl.uniform1f(p.u_diss0Rot, 0.0);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.whiteTex);
      gl.uniform1i(p.u_dissolveTex0, 4);
    }

    if (diss.length > 1) {
      const m1 = diss[1];
      const st1 = ov['dissolve.1.st'] || m1.st || [1, 1, 0, 0];
      gl.uniform4f(p.u_diss1ST, st1[0], st1[1], st1[2], st1[3]);
      const off1 = computeMapOffset(m1, t, ov['dissolve.1.offset']);
      gl.uniform2f(p.u_diss1Off, off1[0], off1[1]);
      gl.uniform1f(p.u_diss1Amount, ov['dissolve.1.amount'] ?? m1.amount ?? 0.0);
      gl.uniform1f(p.u_diss1Border, ov['dissolve.1.border'] ?? m1.border ?? 0.1);
      gl.uniform1i(p.u_diss1Fract, m1.fract ? 1 : 0);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, getTex(m1.texture));
      gl.uniform1i(p.u_dissolveTex1, 5);
    } else {
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, this.whiteTex);
      gl.uniform1i(p.u_dissolveTex1, 5);
    }

    // Edge
    if (shader.edge) {
      gl.uniform1i(p.u_hasEdge, 1);
      const ec = ov['edge.color'] || shader.edge.color || [1, 1, 1, 1];
      gl.uniform4f(p.u_edgeColor, ec[0], ec[1], ec[2], ec[3]);
      gl.uniform1f(p.u_edgePow, shader.edge.pow ?? 1.0);
      gl.uniform1i(p.u_edgeEpsilon, shader.edge.epsilon ? 1 : 0);
    } else {
      gl.uniform1i(p.u_hasEdge, 0);
    }

    // Ramp
    if (shader.ramp && shader.ramp.texture != null) {
      gl.uniform1i(p.u_hasRamp, 1);
      const rst = ov['ramp.st'] || shader.ramp.st || [1, 1, 0, 0];
      gl.uniform4f(p.u_rampST, rst[0], rst[1], rst[2], rst[3]);
      const roff = computeMapOffset(shader.ramp, t, null);
      gl.uniform2f(p.u_rampOff, roff[0], roff[1]);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, getTex(shader.ramp.texture));
      gl.uniform1i(p.u_rampTex, 6);
    } else {
      gl.uniform1i(p.u_hasRamp, 0);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, this.whiteTex);
      gl.uniform1i(p.u_rampTex, 6);
    }

    return p;
  }

  dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.plain.prog);
    gl.deleteProgram(this.skinned3d.prog);
    gl.deleteProgram(this.effect.prog);
    gl.deleteProgram(this.noise.prog);
    gl.deleteTexture(this.whiteTex);
    gl.deleteTexture(this.blackTex);
  }
}

function computeMapOffset(map, t, animatedOffset) {
  let u = 0;
  let v = 0;
  if (animatedOffset) {
    u += fract(animatedOffset[0]);
    v += fract(animatedOffset[1]);
  } else if (map.speed) {
    u += fract(t * map.speed[0]);
    v += fract(t * map.speed[1]);
  }
  if (map.scroll) {
    u += t * map.scroll[0];
    v += t * map.scroll[1];
  }
  return [u, v];
}


// ===== layerRenderer.js =====
/**
 * Mesh layer renderer for layers.json (plain layers, effect layers, tilted layers).
 * Handles BoneFollower placement, Mecanim timelines + animation states, integrated UV offsets,
 * and shader overrides.
 */

const ANIM_PARAM_WIDTHS = {
  amount: 1,
  border: 1,
  st: 4,
  intensity: 2,
  color: 4,
  offset: 4,
  main: 1,
  dissolve: 1,
  noise1: 4,
  noise2: 4,
  glow: 4,
};

function paramWidth(path) {
  if (path === 'vertex.intensity') return 3;
  const tail = path.slice(path.lastIndexOf('.') + 1);
  return ANIM_PARAM_WIDTHS[tail] || 1;
}

/**
 * Evaluate a BoneFollower's 2D affine matrix in skeleton units:
 * [a, b, c, d, tx, ty, mirrored]
 * matching spine-unity's BoneFollower as documented in arkpedia-l2d-assets.
 */
function evalBoneFollower2D(follow, skeleton) {
  const bone = skeleton ? skeleton.findBone(follow.bone) : null;
  let tx = follow.position ? follow.position[0] : 0;
  let ty = follow.position ? follow.position[1] : 0;
  let rotDeg = follow.angle || 0;
  let sx = 1;
  let sy = 1;

  if (bone) {
    if (follow.xy) {
      tx = bone.worldX;
      ty = bone.worldY;
    }
    if (follow.rotation) {
      rotDeg = bone.getWorldRotationX();
      if (follow.mirrored) rotDeg = -rotDeg;
      if (follow.localScale && bone.scaleX < 0) rotDeg += 180;
    }
    if (follow.localScale) {
      sx = bone.scaleX;
      sy = bone.scaleY;
    }
  }

  const rad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  // R(rot) * diag(sx, sy)
  const r00 = cos * sx;
  const r01 = -sin * sy;
  const r10 = sin * sx;
  const r11 = cos * sy;

  // parent * R * S
  const p = follow.parent || [1, 0, 0, 1];
  const a = p[0] * r00 + p[1] * r10;
  const b = p[0] * r01 + p[1] * r11;
  const c = p[2] * r00 + p[3] * r10;
  const d = p[2] * r01 + p[3] * r11;
  const det = a * d - b * c;
  return { a, b, c, d, tx, ty, rotRad: rad, sx, sy, mirrored: det < 0 };
}

/**
 * Evaluate a layer animation timeline at clock time t (after delay).
 */
function sampleLayerTimeline(animation, stateName, t, animatedPaths, isTilted) {
  const line = stateName && animation.states && animation.states[stateName] ? animation.states[stateName] : animation;
  const frames = line.frames;
  if (!frames || frames.length === 0) return null;

  const length = line.length || 0;
  const loopFrom = line.loopFrom || 0;
  const loop = Boolean(line.loop);

  let sampleT = t;
  let extraLoops = 0;
  let pastEnd = 0;

  if (sampleT < 0) sampleT = 0;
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
  const fA = frames[i];
  const fB = i + 1 < frames.length ? frames[i + 1] : fA;
  const dt = fB[0] - fA[0];
  const w = dt > 0 ? (sampleT - fA[0]) / dt : 0;

  const lerp = (idx) => fA[idx] + (fB[idx] - fA[idx]) * w;

  const a = lerp(1);
  const b = lerp(2);
  const c = lerp(3);
  const d = lerp(4);
  const tx = lerp(5);
  const ty = lerp(6);
  const r = lerp(7);
  const g = lerp(8);
  const bl = lerp(9);
  const alpha = lerp(10);
  const active = fA[11] >= 0.5;
  const su = lerp(12);
  const ou = lerp(13);
  const sv = lerp(14);
  const ov = lerp(15);

  let e = 0;
  let f = 0;
  let cursor = 16;
  if (isTilted) {
    e = lerp(16);
    f = lerp(17);
    cursor = 18;
  }

  let overrides = null;
  if (animatedPaths && animatedPaths.length > 0) {
    overrides = {};
    let loopStartFrame = null;
    const lastFrame = frames[frames.length - 1];
    if (extraLoops > 0) {
      // Find frame at loopFrom for offset accumulation
      let li = 0;
      while (li + 1 < frames.length && frames[li + 1][0] <= loopFrom) li++;
      loopStartFrame = frames[li];
    }

    for (const path of animatedPaths) {
      const width = paramWidth(path);
      if (width === 1) {
        overrides[path] = lerp(cursor);
      } else {
        const arr = new Array(width);
        for (let k = 0; k < width; k++) arr[k] = lerp(cursor + k);
        if (path.endsWith('.offset') && width === 4) {
          if (extraLoops > 0 && loopStartFrame) {
            const du = lastFrame[cursor] - loopStartFrame[cursor];
            const dv = lastFrame[cursor + 1] - loopStartFrame[cursor + 1];
            arr[0] += extraLoops * du;
            arr[1] += extraLoops * dv;
          } else if (pastEnd > 0) {
            arr[0] += pastEnd * lastFrame[cursor + 2];
            arr[1] += pastEnd * lastFrame[cursor + 3];
          }
        }
        overrides[path] = arr;
      }
      cursor += width;
    }
  }

  return {
    a, b, c, d, e, f, tx, ty,
    color: [r, g, bl, alpha],
    active,
    imgMap: [su, ou, sv, ov],
    overrides,
  };
}
class LayerRenderer {
  constructor(gl, shaderManager) {
    this.gl = gl;
    this.shaders = shaderManager;
    this.cachedEntries = new Map();
  }

  _staticBuffer(target, data) {
    const gl = this.gl;
    const buffer = gl.createBuffer();
    gl.bindBuffer(target, buffer);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return buffer;
  }

  _prepareEntry(layer, isTilted) {
    let entry = this.cachedEntries.get(layer);
    if (entry) return entry;

    const verts = layer.vertices;
    const stride = isTilted ? 3 : 2;
    const vCount = Math.floor(verts.length / stride);

    // Use exact shader UVs when plain layer has `exact`
    const useExact = Boolean(layer.exact && layer.exact.shader);
    const uvs = new Float32Array(useExact ? layer.exact.uvs : layer.uvs);

    let colors;
    if (layer.colors && layer.colors.length === vCount * 4) {
      colors = new Float32Array(layer.colors);
    } else {
      colors = new Float32Array(vCount * 4);
      colors.fill(1.0);
    }

    const indices = new Uint16Array(layer.triangles);
    const gl = this.gl;
    const dynamic = isTilted || layer.animation || layer.follow;
    const rawVerts = new Float32Array(verts);

    entry = {
      vCount,
      stride,
      rawVerts,
      posBuffer: dynamic ? gl.createBuffer() : this._staticBuffer(gl.ARRAY_BUFFER, rawVerts),
      uvBuffer: this._staticBuffer(gl.ARRAY_BUFFER, uvs),
      colorBuffer: this._staticBuffer(gl.ARRAY_BUFFER, colors),
      indexBuffer: this._staticBuffer(gl.ELEMENT_ARRAY_BUFFER, indices),
      indexCount: indices.length,
      scratchPos: dynamic ? new Float32Array(vCount * 2) : null,
      useExact,
      shader: useExact ? layer.exact.shader : layer.shader || null,
    };
    this.cachedEntries.set(layer, entry);
    return entry;
  }

  draw(kind, layer, ctx) {
    const { skeleton, textures, mvp, currentAnim, globalTime, animTime, showEffects } = ctx;

    // 1. Check `only` filter
    if (layer.only && layer.only !== currentAnim) return;

    // 2. Compute layer clock
    const baseClock = layer.only ? animTime : globalTime;
    const delay = layer.delay || 0;
    const layerTime = baseClock - delay;
    if (layerTime < 0) return;

    const isTilted = kind === 'tilted';
    const entry = this._prepareEntry(layer, isTilted);
    const isEffect = kind === 'effect' || isTilted || (entry.useExact && showEffects) || Boolean(entry.shader && showEffects);

    // If effect shaders are toggled off and this is an effect/tilted layer (not plain), optionally skip
    if (!showEffects && (kind === 'effect' || isTilted)) return;

    // 3. Evaluate animation timeline (if any)
    let animSample = null;
    if (layer.animation) {
      const hasState = layer.animation.states && layer.animation.states[currentAnim];
      const stateName = hasState ? currentAnim : null;
      const tAnim = hasState ? animTime - delay : layerTime;
      if (tAnim < 0) return;
      const animatedPaths = isEffect && entry.shader ? entry.shader.animated : null;
      animSample = sampleLayerTimeline(layer.animation, stateName, tAnim, animatedPaths, isTilted);
      if (!animSample || !animSample.active) return;
    }

    // 4. Compute vertex positions in skeleton space
    let mA = 1, mB = 0, mC = 0, mD = 1, mE = 0, mF = 0, mTX = 0, mTY = 0;
    if (animSample) {
      mA = animSample.a;
      mB = animSample.b;
      mC = animSample.c;
      mD = animSample.d;
      mE = animSample.e;
      mF = animSample.f;
      mTX = animSample.tx;
      mTY = animSample.ty;
    }

    let followerMirrored = false;
    if (layer.follow) {
      const fl = evalBoneFollower2D(layer.follow, skeleton);
      followerMirrored = fl.mirrored;
      if (animSample) {
        // Compose: follower * anim
        const na = fl.a * mA + fl.b * mC;
        const nb = fl.a * mB + fl.b * mD;
        const nc = fl.c * mA + fl.d * mC;
        const nd = fl.c * mB + fl.d * mD;
        const ne = fl.a * mE + fl.b * mF;
        const nf = fl.c * mE + fl.d * mF;
        const ntx = fl.a * mTX + fl.b * mTY + fl.tx;
        const nty = fl.c * mTX + fl.d * mTY + fl.ty;
        mA = na; mB = nb; mC = nc; mD = nd; mE = ne; mF = nf; mTX = ntx; mTY = nty;
      } else {
        mA = fl.a; mB = fl.b; mC = fl.c; mD = fl.d; mTX = fl.tx; mTY = fl.ty;
      }
    }

    const pos = entry.scratchPos;
    const raw = entry.rawVerts;
    const vCount = entry.vCount;
    if (isTilted) {
      for (let i = 0; i < vCount; i++) {
        const vx = raw[i * 3];
        const vy = raw[i * 3 + 1];
        const vz = raw[i * 3 + 2];
        pos[i * 2] = mA * vx + mB * vy + mE * vz + mTX;
        pos[i * 2 + 1] = mC * vx + mD * vy + mF * vz + mTY;
      }
    } else if (animSample || layer.follow) {
      for (let i = 0; i < vCount; i++) {
        const vx = raw[i * 2];
        const vy = raw[i * 2 + 1];
        pos[i * 2] = mA * vx + mB * vy + mTX;
        pos[i * 2 + 1] = mC * vx + mD * vy + mTY;
      }
    }

    const color = animSample ? animSample.color : layer.color || [1, 1, 1, 1];
    const imgMap = animSample ? animSample.imgMap : [1, 0, 1, 0];

    const gl = this.gl;
    applyBlendMode(gl, layer.blend || 'alpha');
    applyCullMode(gl, layer.cull || 0, followerMirrored);

    if (pos) {
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.posBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, entry.indexBuffer);

    if (isEffect && entry.shader) {
      const prog = this.shaders.bindEffectShader(
        entry.shader,
        layer.texture,
        color,
        textures,
        mvp,
        layerTime,
        animSample ? animSample.overrides : null,
        imgMap,
        layer.blend || 'alpha',
        0
      );

      this._bindAttribs(prog, entry);
      gl.drawElements(gl.TRIANGLES, entry.indexCount, gl.UNSIGNED_SHORT, 0);
      this._unbindAttribs(prog);
    } else {
      const prog = this.shaders.plain;
      gl.useProgram(prog.prog);
      gl.uniformMatrix4fv(prog.u_mvp, false, mvp);
      gl.uniform4f(prog.u_uvMap, imgMap[0], imgMap[1], imgMap[2], imgMap[3]);
      const sc = layer.scroll || [0, 0];
      gl.uniform2f(prog.u_scroll, sc[0] * layerTime, sc[1] * layerTime);
      gl.uniform4f(prog.u_color, color[0], color[1], color[2], color[3]);

      gl.activeTexture(gl.TEXTURE0);
      const tex = layer.texture != null && textures[layer.texture] ? textures[layer.texture] : this.shaders.whiteTex;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(prog.u_tex, 0);

      this._bindAttribs(prog, entry);
      gl.drawElements(gl.TRIANGLES, entry.indexCount, gl.UNSIGNED_SHORT, 0);
      this._unbindAttribs(prog);
    }

    gl.disable(gl.CULL_FACE);
  }

  _bindAttribs(prog, entry) {
    const gl = this.gl;
    if (prog.a_pos >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.posBuffer);
      gl.enableVertexAttribArray(prog.a_pos);
      gl.vertexAttribPointer(prog.a_pos, 2, gl.FLOAT, false, 0, 0);
    }
    if (prog.a_uv >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.uvBuffer);
      gl.enableVertexAttribArray(prog.a_uv);
      gl.vertexAttribPointer(prog.a_uv, 2, gl.FLOAT, false, 0, 0);
    }
    if (prog.a_color >= 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.colorBuffer);
      gl.enableVertexAttribArray(prog.a_color);
      gl.vertexAttribPointer(prog.a_color, 4, gl.FLOAT, false, 0, 0);
    }
    if (prog.a_c0 != null && prog.a_c0 >= 0) {
      gl.disableVertexAttribArray(prog.a_c0);
      gl.vertexAttrib4f(prog.a_c0, 0, 0, 0, 0);
    }
    if (prog.a_c1 != null && prog.a_c1 >= 0) {
      gl.disableVertexAttribArray(prog.a_c1);
      gl.vertexAttrib4f(prog.a_c1, 0, 0, 0, 0);
    }
  }

  _unbindAttribs(prog) {
    const gl = this.gl;
    if (prog.a_pos >= 0) gl.disableVertexAttribArray(prog.a_pos);
    if (prog.a_uv >= 0) gl.disableVertexAttribArray(prog.a_uv);
    if (prog.a_color >= 0) gl.disableVertexAttribArray(prog.a_color);
  }

  clearCache() {
    for (const entry of this.cachedEntries.values()) {
      for (const buffer of [entry.posBuffer, entry.uvBuffer, entry.colorBuffer, entry.indexBuffer]) {
        this.gl.deleteBuffer(buffer);
      }
    }
    this.cachedEntries.clear();
  }

  dispose() {
    this.clearCache();
  }
}


// ===== skinnedRenderer.js =====
/**
 * 3D Orthographic SkinnedMesh renderer for unpacked Unity SkinnedMeshRenderers
 * (e.g., char_2025_shu_nlc_1's animated waterwheel behind Shu).
 *
 * Uses GPU single-bone skinning (up to 8 bones) + depth buffer self-occlusion
 * + Unity CW front-face culling, matching Unity's orthographic L2D camera.
 */

function mulMat4(a, b, out) {
  for (let c = 0; c < 4; c++) {
    const c4 = c * 4;
    const b0 = b[c4], b1 = b[c4 + 1], b2 = b[c4 + 2], b3 = b[c4 + 3];
    out[c4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    out[c4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    out[c4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function mulQuat(a, b) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3];
  const bx = b[0], by = b[1], bz = b[2], bw = b[3];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

// Unity Euler ZXY intrinsic rotation order
function quatFromUnityEulerDeg(rx, ry, rz) {
  const d2r = Math.PI / 360;
  const cx = Math.cos(rx * d2r), sx = Math.sin(rx * d2r);
  const cy = Math.cos(ry * d2r), sy = Math.sin(ry * d2r);
  const cz = Math.cos(rz * d2r), sz = Math.sin(rz * d2r);
  // q = qY * qX * qZ
  const qy = [0, sy, 0, cy];
  const qx = [sx, 0, 0, cx];
  const qz = [0, 0, sz, cz];
  return mulQuat(mulQuat(qy, qx), qz);
}

function mat4FromTRS(pos, rot, scale, out) {
  const x = rot[0], y = rot[1], z = rot[2], w = rot[3];
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  const sx = scale[0], sy = scale[1], sz = scale[2];

  out[0] = (1 - 2 * (yy + zz)) * sx;
  out[1] = 2 * (xy + wz) * sx;
  out[2] = 2 * (xz - wy) * sx;
  out[3] = 0;

  out[4] = 2 * (xy - wz) * sy;
  out[5] = (1 - 2 * (xx + zz)) * sy;
  out[6] = 2 * (yz + wx) * sy;
  out[7] = 0;

  out[8] = 2 * (xz + wy) * sz;
  out[9] = 2 * (yz - wx) * sz;
  out[10] = (1 - 2 * (xx + yy)) * sz;
  out[11] = 0;

  out[12] = pos[0];
  out[13] = pos[1];
  out[14] = pos[2];
  out[15] = 1;
  return out;
}
class SkinnedMeshRenderer {
  constructor(gl, shaderManager) {
    this.gl = gl;
    this.shaders = shaderManager;
    this.cachedMeshes = new Map();
    this._mvp3d = new Float32Array(16);
    this._rigScaled = new Float32Array(16);
    this._boneLocal = new Float32Array(16);
  }

  _staticBuffer(target, data) {
    const gl = this.gl;
    const buf = gl.createBuffer();
    gl.bindBuffer(target, buf);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return buf;
  }

  _prepareMesh(mesh) {
    let entry = this.cachedMeshes.get(mesh);
    if (entry) return entry;

    const gl = this.gl;
    const pos = new Float32Array(mesh.vertices);
    const uv = new Float32Array(mesh.uvs);
    const bone = new Float32Array(mesh.bones);
    const indices = new Uint16Array(mesh.triangles);
    const bindPoses = (mesh.bindPoses || []).map((bp) => new Float32Array(bp));

    entry = {
      posBuffer: this._staticBuffer(gl.ARRAY_BUFFER, pos),
      uvBuffer: this._staticBuffer(gl.ARRAY_BUFFER, uv),
      boneBuffer: this._staticBuffer(gl.ARRAY_BUFFER, bone),
      indexBuffer: this._staticBuffer(gl.ELEMENT_ARRAY_BUFFER, indices),
      indexCount: indices.length,
      bindPoses,
      skinMats: new Float32Array(Math.max(1, bindPoses.length) * 16),
    };
    this.cachedMeshes.set(mesh, entry);
    return entry;
  }

  drawRun(meshIndices, skinnedDoc, textures, ctx) {
    if (!skinnedDoc || !meshIndices || meshIndices.length === 0) return;

    const gl = this.gl;
    const { mvp, globalTime } = ctx;
    const unitScale = skinnedDoc.unitScale || 100.0;
    const [zNear, zFar] = skinnedDoc.zRange || [-100.0, 2000.0];

    // Build 3D ortho MVP preserving X/Y framing while mapping Unity +Z into WebGL NDC [-1, +1]
    const mvp3d = this._mvp3d;
    mvp3d.set(mvp);
    const zSpan = zFar - zNear;
    mvp3d[10] = 2.0 / zSpan;
    mvp3d[14] = -(zFar + zNear) / zSpan;

    // Evaluate rig root (scaled into skeleton units) and bone world matrices
    const rigBase = skinnedDoc.rigMatrix;
    const rigScaled = this._rigScaled;
    for (let c = 0; c < 4; c++) {
      const c4 = c * 4;
      rigScaled[c4] = rigBase[c4] * unitScale;
      rigScaled[c4 + 1] = rigBase[c4 + 1] * unitScale;
      rigScaled[c4 + 2] = rigBase[c4 + 2] * unitScale;
      rigScaled[c4 + 3] = rigBase[c4 + 3];
    }

    const bones = skinnedDoc.bones || [];
    const boneWorlds = new Array(bones.length);
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i];
      let rot = b.rot;
      const dps = b.eulerDegPerSec;
      if (dps && (dps[0] !== 0 || dps[1] !== 0 || dps[2] !== 0)) {
        const qAnim = quatFromUnityEulerDeg(dps[0] * globalTime, dps[1] * globalTime, dps[2] * globalTime);
        rot = mulQuat(rot, qAnim);
      }
      mat4FromTRS(b.pos, rot, b.scale, this._boneLocal);
      const parentMat = b.parent >= 0 ? boneWorlds[b.parent] : rigScaled;
      boneWorlds[i] = mulMat4(parentMat, this._boneLocal, new Float32Array(16));
    }

    // Clear depth buffer for this 3D object run so meshes self-occlude cleanly without affecting 2D layers
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.clearDepth(1.0);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);

    const p = this.shaders.skinned3d;
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.u_mvp, false, mvp3d);

    for (let k = 0; k < meshIndices.length; k++) {
      const mesh = skinnedDoc.meshes[meshIndices[k]];
      if (!mesh) continue;
      const entry = this._prepareMesh(mesh);

      // Compute final skinning matrices = boneWorld[i] * bindPose[i]
      const boneCount = Math.min(entry.bindPoses.length, boneWorlds.length, 8);
      for (let bi = 0; bi < boneCount; bi++) {
        const dst = entry.skinMats.subarray(bi * 16, (bi + 1) * 16);
        mulMat4(boneWorlds[bi], entry.bindPoses[bi], dst);
      }
      gl.uniformMatrix4fv(p.u_bones, false, entry.skinMats);

      // Depth & culling state (Unity left-handed front faces are CW in screen space)
      gl.depthMask(mesh.zWrite !== false);
      if (mesh.zTest === false) {
        gl.disable(gl.DEPTH_TEST);
      } else {
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
      }

      if (mesh.cull === 2) {
        gl.enable(gl.CULL_FACE);
        gl.frontFace(gl.CW);
        gl.cullFace(gl.BACK);
      } else if (mesh.cull === 1) {
        gl.enable(gl.CULL_FACE);
        gl.frontFace(gl.CW);
        gl.cullFace(gl.FRONT);
      } else {
        gl.disable(gl.CULL_FACE);
      }

      applyBlendMode(gl, mesh.blend || 'alpha');

      const tex = textures[mesh.texture] || this.shaders.whiteTex;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(p.u_tex, 0);

      const st = mesh.st || [1, 1, 0, 0];
      const sc = mesh.uvScroll || [0, 0];
      gl.uniform4f(p.u_st, st[0], st[1], st[2] + sc[0] * globalTime, st[3] + sc[1] * globalTime);

      const col = mesh.color || [1, 1, 1, 1];
      gl.uniform4f(p.u_color, col[0], col[1], col[2], col[3]);

      gl.bindBuffer(gl.ARRAY_BUFFER, entry.posBuffer);
      gl.enableVertexAttribArray(p.a_pos);
      gl.vertexAttribPointer(p.a_pos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, entry.uvBuffer);
      gl.enableVertexAttribArray(p.a_uv);
      gl.vertexAttribPointer(p.a_uv, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, entry.boneBuffer);
      gl.enableVertexAttribArray(p.a_bone);
      gl.vertexAttribPointer(p.a_bone, 1, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, entry.indexBuffer);
      gl.drawElements(gl.TRIANGLES, entry.indexCount, gl.UNSIGNED_SHORT, 0);
    }

    // Restore 2D WebGL state cleanly for Spine, layers, and particles
    gl.disableVertexAttribArray(p.a_pos);
    gl.disableVertexAttribArray(p.a_uv);
    gl.disableVertexAttribArray(p.a_bone);
    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.frontFace(gl.CCW);
  }

  clearCache() {
    const gl = this.gl;
    for (const entry of this.cachedMeshes.values()) {
      gl.deleteBuffer(entry.posBuffer);
      gl.deleteBuffer(entry.uvBuffer);
      gl.deleteBuffer(entry.boneBuffer);
      gl.deleteBuffer(entry.indexBuffer);
    }
    this.cachedMeshes.clear();
  }

  dispose() {
    this.clearCache();
  }
}


// ===== particleSim.js =====
/**
 * Unity Shuriken ParticleSystem simulator for arkpedia-l2d-assets layerParticles.json (v1).
 * Implements deterministic hashed per-particle RNG, cubic Hermite curves, gradients, shapes,
 * velocity/orbital/force/limit/noise/inherit/size/rotation/color/sheet/custom modules,
 * emitter timelines, BoneFollower placement, prewarm, and sub-emitters.
 */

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
function qMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
function qAxisAngle(ax, ay, az, rad) {
  const s = Math.sin(rad * 0.5);
  return [ax * s, ay * s, az * s, Math.cos(rad * 0.5)];
}
function qEulerRad(rx, ry, rz) {
  const qx = qAxisAngle(1, 0, 0, rx);
  const qy = qAxisAngle(0, 1, 0, ry);
  const qz = qAxisAngle(0, 0, 1, rz);
  return qMul(qMul(qy, qx), qz);
}
function qEulerDeg(dx, dy, dz) {
  const k = Math.PI / 180;
  return qEulerRad(dx * k, dy * k, dz * k);
}
function qRotate(q, v) {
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
function qConj(q) {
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
class ParticleSystemSim {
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
class ParticleWorld {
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


// ===== particleRenderer.js =====
/**
 * WebGL particle renderer for layerParticles.json systems.
 * Supports Billboard (view & local), Stretched Billboard, and Mesh render modes,
 * plus custom vertex stream packing (_HGCUSTOMVERTEXSTREAM_ON) and Torappu particle shaders.
 */


function evalCustomSource(src, u, v, c1, c2) {
  if (src === 0 || src === null || src === undefined) return 0;
  if (src === 'uv.x' || src === 'uv2.x') return u;
  if (src === 'uv.y' || src === 'uv2.y') return v;
  if (src === 'c1.x') return c1[0];
  if (src === 'c1.y') return c1[1];
  if (src === 'c1.z') return c1[2];
  if (src === 'c1.w') return c1[3];
  if (src === 'c2.x') return c2[0];
  if (src === 'c2.y') return c2[1];
  if (src === 'c2.z') return c2[2];
  if (src === 'c2.w') return c2[3];
  return 0;
}

function detectCustomMode(material) {
  if (!material.custom || !material.custom.inputs) return 0;
  // Disturb(CustomData) & Ram/Disturb(CustomData) have distort or ramp, or use inputs 6/7 for noise UV.
  // Dissolve(CustomData) has no distort/ramp and uses input 5 for border width.
  const sh = material.shader || {};
  if (sh.distort || sh.ramp || sh.vertex) return 1;
  const inp = material.custom.inputs;
  if (inp[6] !== 0 || inp[7] !== 0) return 1;
  return 2;
}
class ParticleRenderer {
  constructor(gl, shaderManager) {
    this.gl = gl;
    this.shaders = shaderManager;
    this.vbo = gl.createBuffer();
    this.ibo = gl.createBuffer();
    // Interleaved stride: 16 floats = pos(2) + uv(2) + color(4) + c0(4) + c1(4)
    this.vScratch = new Float32Array(16 * 1024);
    this.iScratch = new Uint16Array(16 * 1024);
  }

  _ensureScratch(vFloats, iCount) {
    if (vFloats > this.vScratch.length) {
      let cap = this.vScratch.length;
      while (cap < vFloats) cap *= 2;
      this.vScratch = new Float32Array(cap);
    }
    if (iCount > this.iScratch.length) {
      let cap = this.iScratch.length;
      while (cap < iCount) cap *= 2;
      this.iScratch = new Uint16Array(cap);
    }
  }

  drawRun(systemIndices, world, ctx) {
    for (let i = 0; i < systemIndices.length; i++) {
      const sys = world.systems[systemIndices[i]];
      if (!sys || !sys.active || sys.particles.length === 0) continue;
      if (sys.def.render && sys.def.material != null) {
        this._drawSystem(sys, world, ctx);
      }
      if (sys.trailMod && sys.trailMod.material != null) {
        this._drawTrails(sys, world, ctx);
      }
    }
  }

  _drawTrails(sys, world, ctx) {
    const { textures, mvp, globalTime } = ctx;
    const tm = sys.trailMod;
    const mat = world.doc.materials[tm.material];
    if (!mat) return;

    const ribbons = sys.evalTrails();
    if (!ribbons || ribbons.length === 0) return;

    const blend = mat.blend || 'alpha';
    const invUnit = world.invUnit;
    const texMode = tm.textureMode || 'stretch';

    let totalVerts = 0;
    let totalIdx = 0;
    for (let r = 0; r < ribbons.length; r++) {
      const n = ribbons[r].length;
      if (n < 2) continue;
      totalVerts += n * 2;
      totalIdx += (n - 1) * 6;
    }
    if (totalIdx === 0) return;

    this._ensureScratch(totalVerts * 16, totalIdx);
    const vData = this.vScratch;
    const iData = this.iScratch;
    let vCursor = 0;
    let iCursor = 0;
    let vBase = 0;

    const pushVertex = (x, y, u, v, col) => {
      vData[vCursor++] = x;
      vData[vCursor++] = y;
      vData[vCursor++] = u;
      vData[vCursor++] = v;
      vData[vCursor++] = col[0];
      vData[vCursor++] = col[1];
      vData[vCursor++] = col[2];
      vData[vCursor++] = col[3];
      vData[vCursor++] = 0;
      vData[vCursor++] = 0;
      vData[vCursor++] = 0;
      vData[vCursor++] = 0;
      vData[vCursor++] = 0;
      vData[vCursor++] = 0;
      vData[vCursor++] = 0;
      vData[vCursor++] = 0;
    };

    for (let r = 0; r < ribbons.length; r++) {
      const pts = ribbons[r];
      const n = pts.length;
      if (n < 2 || vBase + n * 2 > 65530) continue;

      let cumLen = 0;
      let lastNx = 0;
      let lastNy = 1;
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const prev = i > 0 ? pts[i - 1] : p;
        const next = i < n - 1 ? pts[i + 1] : p;
        const tx = next.pos[0] - prev.pos[0];
        const ty = next.pos[1] - prev.pos[1];
        const tLen = Math.hypot(tx, ty);
        let nx = lastNx;
        let ny = lastNy;
        if (tLen > 1e-6) {
          nx = -ty / tLen;
          ny = tx / tLen;
          lastNx = nx;
          lastNy = ny;
        }
        if (i > 0) {
          cumLen += Math.hypot(p.pos[0] - prev.pos[0], p.pos[1] - prev.pos[1]);
        }
        const u = texMode === 'tile'
          ? cumLen
          : texMode === 'repeatPerSegment'
            ? i
            : texMode === 'distributePerSegment'
              ? i / (n - 1)
              : p.u;
        const hw = p.width * 0.5;
        const x0 = (p.pos[0] + nx * hw) * invUnit;
        const y0 = (p.pos[1] + ny * hw) * invUnit;
        const x1 = (p.pos[0] - nx * hw) * invUnit;
        const y1 = (p.pos[1] - ny * hw) * invUnit;
        pushVertex(x0, y0, u, 1, p.color);
        pushVertex(x1, y1, u, 0, p.color);
      }
      for (let i = 0; i < n - 1; i++) {
        const a = vBase + i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        iData[iCursor++] = a;
        iData[iCursor++] = b;
        iData[iCursor++] = c;
        iData[iCursor++] = c;
        iData[iCursor++] = b;
        iData[iCursor++] = d;
      }
      vBase += n * 2;
    }

    if (iCursor === 0) return;

    const gl = this.gl;
    applyBlendMode(gl, blend);
    applyCullMode(gl, mat.cull || 0, false);

    const color = sys.trailColor || mat.color || [1, 1, 1, 1];
    const prog = this.shaders.bindEffectShader(
      mat.shader,
      mat.texture,
      color,
      textures,
      mvp,
      globalTime,
      sys.materialOverrides,
      null,
      blend,
      0
    );

    const strideBytes = 16 * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.vScratch.subarray(0, vCursor), gl.DYNAMIC_DRAW);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.iScratch.subarray(0, iCursor), gl.DYNAMIC_DRAW);

    if (prog.a_pos >= 0) {
      gl.enableVertexAttribArray(prog.a_pos);
      gl.vertexAttribPointer(prog.a_pos, 2, gl.FLOAT, false, strideBytes, 0);
    }
    if (prog.a_uv >= 0) {
      gl.enableVertexAttribArray(prog.a_uv);
      gl.vertexAttribPointer(prog.a_uv, 2, gl.FLOAT, false, strideBytes, 2 * 4);
    }
    if (prog.a_color >= 0) {
      gl.enableVertexAttribArray(prog.a_color);
      gl.vertexAttribPointer(prog.a_color, 4, gl.FLOAT, false, strideBytes, 4 * 4);
    }
    if (prog.a_c0 != null && prog.a_c0 >= 0) {
      gl.enableVertexAttribArray(prog.a_c0);
      gl.vertexAttribPointer(prog.a_c0, 4, gl.FLOAT, false, strideBytes, 8 * 4);
    }
    if (prog.a_c1 != null && prog.a_c1 >= 0) {
      gl.enableVertexAttribArray(prog.a_c1);
      gl.vertexAttribPointer(prog.a_c1, 4, gl.FLOAT, false, strideBytes, 12 * 4);
    }

    gl.drawElements(gl.TRIANGLES, iCursor, gl.UNSIGNED_SHORT, 0);

    if (prog.a_pos >= 0) gl.disableVertexAttribArray(prog.a_pos);
    if (prog.a_uv >= 0) gl.disableVertexAttribArray(prog.a_uv);
    if (prog.a_color >= 0) gl.disableVertexAttribArray(prog.a_color);
    if (prog.a_c0 != null && prog.a_c0 >= 0) gl.disableVertexAttribArray(prog.a_c0);
    if (prog.a_c1 != null && prog.a_c1 >= 0) gl.disableVertexAttribArray(prog.a_c1);
    gl.disable(gl.CULL_FACE);
  }

  _drawSystem(sys, world, ctx) {
    const { textures, mvp, globalTime } = ctx;
    const render = sys.def.render;
    const mat = world.doc.materials[sys.def.material];
    if (!mat) return;

    const blend = mat.blend || 'alpha';
    const customInputs = mat.custom ? mat.custom.inputs : null;
    const customMode = detectCustomMode(mat);
    const invUnit = world.invUnit;
    const camH = world.cameraHeightUnity;

    const mode = render.mode || 'billboard';
    const align = render.align || 'view';
    const pivot = render.pivot || [0, 0, 0];
    const minSize = (render.minSize ?? 0) * camH;
    const maxSize = (render.maxSize ?? 0.5) * camH;

    // Collect rendered particles
    const records = sys.particles.map((p) => sys.evalParticleRender(p));

    // Optional sorting
    const sort = render.sort || 'none';
    if (sort === 'oldestInFront') {
      // oldest last (drawn on top)
      records.reverse();
    } else if (sort === 'distance' || sort === 'depth') {
      records.sort((a, b) => b.pos[2] - a.pos[2]);
    }

    let vCursor = 0;
    let iCursor = 0;
    let vBase = 0;

    const pushVertex = (x, y, u, v, col, c1, c2) => {
      this._ensureScratch(vCursor + 16, iCursor);
      const buf = this.vScratch;
      buf[vCursor++] = x;
      buf[vCursor++] = y;
      buf[vCursor++] = u;
      buf[vCursor++] = v;
      buf[vCursor++] = col[0];
      buf[vCursor++] = col[1];
      buf[vCursor++] = col[2];
      buf[vCursor++] = col[3];
      if (customInputs) {
        buf[vCursor++] = evalCustomSource(customInputs[0], u, v, c1, c2);
        buf[vCursor++] = evalCustomSource(customInputs[1], u, v, c1, c2);
        buf[vCursor++] = evalCustomSource(customInputs[2], u, v, c1, c2);
        buf[vCursor++] = evalCustomSource(customInputs[3], u, v, c1, c2);
        buf[vCursor++] = evalCustomSource(customInputs[4], u, v, c1, c2);
        buf[vCursor++] = evalCustomSource(customInputs[5], u, v, c1, c2);
        buf[vCursor++] = evalCustomSource(customInputs[6], u, v, c1, c2);
        buf[vCursor++] = evalCustomSource(customInputs[7], u, v, c1, c2);
      } else {
        buf[vCursor++] = 0; buf[vCursor++] = 0; buf[vCursor++] = 0; buf[vCursor++] = 0;
        buf[vCursor++] = 0; buf[vCursor++] = 0; buf[vCursor++] = 0; buf[vCursor++] = 0;
      }
    };

    const pushTri = (a, b, c) => {
      this._ensureScratch(vCursor, iCursor + 3);
      this.iScratch[iCursor++] = a;
      this.iScratch[iCursor++] = b;
      this.iScratch[iCursor++] = c;
    };

    const quadCorners = [
      [-0.5, -0.5],
      [0.5, -0.5],
      [-0.5, 0.5],
      [0.5, 0.5],
    ];

    for (let r = 0; r < records.length; r++) {
      const rec = records[r];
      const [u0, v0, u1, v1] = rec.uv;

      if (mode === 'mesh') {
        const meshIdx = render.meshes && render.meshes.length > 0 ? render.meshes[rec.meshChoice % render.meshes.length] : null;
        const mesh = meshIdx != null ? world.doc.meshes[meshIdx] : null;
        if (!mesh) continue;

        let mVerts, mUvs, mCols, mTris;
        if (mesh.builtin === 'quad') {
          mVerts = [-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0];
          mUvs = [0, 0, 1, 0, 0, 1, 1, 1];
          mCols = null;
          mTris = [0, 2, 1, 1, 2, 3];
        } else {
          mVerts = mesh.vertices;
          mUvs = mesh.uvs;
          mCols = mesh.colors;
          mTris = mesh.triangles;
        }

        const nV = mVerts.length / 3;
        if (vBase + nV > 65530) break;

        // Particle local rotation quaternion (Unity ZXY Euler, rad)
        const qPart = qEulerRad(rec.rot[0], rec.rot[1], rec.rot[2]);
        const useLocalAlign = align === 'local';
        const qPose = sys.pose.rotation;
        const [sx, sy, sz] = rec.size;
        const [px, py, pz] = pivot;
        const [cx, cy, cz] = rec.pos;

        for (let vi = 0; vi < nV; vi++) {
          const lx = (mVerts[vi * 3] + px) * sx;
          const ly = (mVerts[vi * 3 + 1] + py) * sy;
          const lz = (mVerts[vi * 3 + 2] + pz) * sz;
          let rv = qRotate(qPart, [lx, ly, lz]);
          if (useLocalAlign) {
            rv = qRotate(qPose, rv);
          }
          const wx = (cx + rv[0]) * invUnit;
          const wy = (cy + rv[1]) * invUnit;

          const mu = mUvs ? mUvs[vi * 2] : 0;
          const mv = mUvs ? mUvs[vi * 2 + 1] : 0;
          const uu = u0 + (u1 - u0) * mu;
          const vv = v0 + (v1 - v0) * mv;

          let col = rec.color;
          if (mCols) {
            col = [
              col[0] * mCols[vi * 4],
              col[1] * mCols[vi * 4 + 1],
              col[2] * mCols[vi * 4 + 2],
              col[3] * mCols[vi * 4 + 3],
            ];
          }
          pushVertex(wx, wy, uu, vv, col, rec.c1, rec.c2);
        }

        for (let ti = 0; ti < mTris.length; ti += 3) {
          pushTri(vBase + mTris[ti], vBase + mTris[ti + 1], vBase + mTris[ti + 2]);
        }
        vBase += nV;
      } else if (mode === 'stretched') {
        if (vBase + 4 > 65530) break;
        const vx = rec.vel[0], vy = rec.vel[1];
        const flat = Math.hypot(vx, vy);
        const dx = flat > 1e-6 ? vx / flat : 0;
        const dy = flat > 1e-6 ? vy / flat : 1;
        const vMag = Math.hypot(vx, vy, rec.vel[2]);
        const length = rec.size[1] * (render.lengthScale ?? 2) + vMag * (render.velocityScale ?? 0);
        const width = rec.size[0];
        const ex = -dx, ey = -dy;
        const nx = -ey, ny = ex;
        const uvs = [
          [u0, v0],
          [u1, v0],
          [u0, v1],
          [u1, v1],
        ];
        for (let c = 0; c < 4; c++) {
          const along = (quadCorners[c][0] + pivot[1]) * length;
          const across = (quadCorners[c][1] + pivot[0]) * width;
          const wx = (rec.pos[0] + ex * along + nx * across) * invUnit;
          const wy = (rec.pos[1] + ey * along + ny * across) * invUnit;
          pushVertex(wx, wy, uvs[c][0], uvs[c][1], rec.color, rec.c1, rec.c2);
        }
        pushTri(vBase, vBase + 2, vBase + 1);
        pushTri(vBase + 1, vBase + 2, vBase + 3);
        vBase += 4;
      } else {
        // Billboard
        if (vBase + 4 > 65530) break;
        let sx = rec.size[0];
        let sy = rec.size[1];
        // Clamp billboard size against minSize / maxSize fraction of viewport height
        const refSize = Math.max(Math.abs(sx), Math.abs(sy));
        if (refSize > 1e-6) {
          let clamped = refSize;
          if (minSize > 0 && clamped < minSize) clamped = minSize;
          if (maxSize > 0 && clamped > maxSize) clamped = maxSize;
          if (clamped !== refSize) {
            const ratio = clamped / refSize;
            sx *= ratio;
            sy *= ratio;
          }
        }

        const uvs = [
          [u0, v0],
          [u1, v0],
          [u0, v1],
          [u1, v1],
        ];

        if (align === 'local') {
          const qPart = qEulerRad(rec.rot[0], rec.rot[1], rec.rot[2]);
          const qPose = sys.pose.rotation;
          for (let c = 0; c < 4; c++) {
            const lx = (quadCorners[c][0] + pivot[0]) * sx;
            const ly = (quadCorners[c][1] + pivot[1]) * sy;
            const rv = qRotate(qPose, qRotate(qPart, [lx, ly, 0]));
            const wx = (rec.pos[0] + rv[0]) * invUnit;
            const wy = (rec.pos[1] + rv[1]) * invUnit;
            pushVertex(wx, wy, uvs[c][0], uvs[c][1], rec.color, rec.c1, rec.c2);
          }
        } else {
          // View-aligned: positive rotation turns clockwise on screen
          const cos = Math.cos(-rec.rot[2]);
          const sin = Math.sin(-rec.rot[2]);
          for (let c = 0; c < 4; c++) {
            const lx = (quadCorners[c][0] + pivot[0]) * sx;
            const ly = (quadCorners[c][1] + pivot[1]) * sy;
            const wx = (rec.pos[0] + lx * cos - ly * sin) * invUnit;
            const wy = (rec.pos[1] + lx * sin + ly * cos) * invUnit;
            pushVertex(wx, wy, uvs[c][0], uvs[c][1], rec.color, rec.c1, rec.c2);
          }
        }
        pushTri(vBase, vBase + 2, vBase + 1);
        pushTri(vBase + 1, vBase + 2, vBase + 3);
        vBase += 4;
      }
    }

    if (iCursor === 0) return;

    const gl = this.gl;
    applyBlendMode(gl, blend);
    applyCullMode(gl, mat.cull || 0, false);

    const color = sys.materialTint || mat.color || [1, 1, 1, 1];
    const prog = this.shaders.bindEffectShader(
      mat.shader,
      mat.texture,
      color,
      textures,
      mvp,
      globalTime,
      sys.materialOverrides,
      null,
      blend,
      customMode
    );

    const strideBytes = 16 * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.vScratch.subarray(0, vCursor), gl.DYNAMIC_DRAW);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.iScratch.subarray(0, iCursor), gl.DYNAMIC_DRAW);

    if (prog.a_pos >= 0) {
      gl.enableVertexAttribArray(prog.a_pos);
      gl.vertexAttribPointer(prog.a_pos, 2, gl.FLOAT, false, strideBytes, 0);
    }
    if (prog.a_uv >= 0) {
      gl.enableVertexAttribArray(prog.a_uv);
      gl.vertexAttribPointer(prog.a_uv, 2, gl.FLOAT, false, strideBytes, 2 * 4);
    }
    if (prog.a_color >= 0) {
      gl.enableVertexAttribArray(prog.a_color);
      gl.vertexAttribPointer(prog.a_color, 4, gl.FLOAT, false, strideBytes, 4 * 4);
    }
    if (prog.a_c0 != null && prog.a_c0 >= 0) {
      gl.enableVertexAttribArray(prog.a_c0);
      gl.vertexAttribPointer(prog.a_c0, 4, gl.FLOAT, false, strideBytes, 8 * 4);
    }
    if (prog.a_c1 != null && prog.a_c1 >= 0) {
      gl.enableVertexAttribArray(prog.a_c1);
      gl.vertexAttribPointer(prog.a_c1, 4, gl.FLOAT, false, strideBytes, 12 * 4);
    }

    gl.drawElements(gl.TRIANGLES, iCursor, gl.UNSIGNED_SHORT, 0);

    if (prog.a_pos >= 0) gl.disableVertexAttribArray(prog.a_pos);
    if (prog.a_uv >= 0) gl.disableVertexAttribArray(prog.a_uv);
    if (prog.a_color >= 0) gl.disableVertexAttribArray(prog.a_color);
    if (prog.a_c0 != null && prog.a_c0 >= 0) gl.disableVertexAttribArray(prog.a_c0);
    if (prog.a_c1 != null && prog.a_c1 >= 0) gl.disableVertexAttribArray(prog.a_c1);
    gl.disable(gl.CULL_FACE);
  }

  dispose() {
    this.gl.deleteBuffer(this.vbo);
    this.gl.deleteBuffer(this.ibo);
  }
}


// ===== voiceManager.js =====
/**
 * Arknights Operator Voice & In-Game Lobby Subtitle Manager.
 *
 * Features:
 *   - Talk lines (CN_002..CN_009) via no-repeat shuffle bag on desktop click
 *   - Idle line (CN_010) on an independent random timer with staggered initial phase
 *   - Entrance audio (entrance.mp3 + voiceAt) for costumes with an entrance scene
 *   - Special-date lines: New Year (CN_038), Birthday (CN_043) & Anniversary (CN_044) matched by MM-DD
 *   - Bottom-left Arknights PRTS lobby-style subtitle overlay with typewriter & progress bar
 */

function normalizeMMDD(token) {
  const s = String(token || '').trim();
  if (!s) return null;
  // Accept MM-DD, M-D, M/D, MM/DD, YYYY-MM-DD, YYYY/M/D, or Chinese M月D日
  let m = s.match(/^(?:\d{4}[-/])?(\d{1,2})[-/.](\d{1,2})$/);
  if (!m) m = s.match(/^(\d{1,2})月(\d{1,2})日?$/);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getTodayMMDD() {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

function matchesDateList(todayMMDD, rawStr) {
  if (!rawStr || typeof rawStr !== 'string') return false;
  const parts = rawStr.split(/[,，;\s]+/).filter(Boolean);
  for (const part of parts) {
    if (normalizeMMDD(part) === todayMMDD) return true;
  }
  return false;
}

const SUBTITLE_STYLE_ID = 'ak-lobby-subtitle-style';

function ensureSubtitleStyles() {
  if (typeof document === 'undefined' || document.getElementById(SUBTITLE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = SUBTITLE_STYLE_ID;
  style.textContent = `
.ak-sub-root {
  position: fixed;
  left: clamp(24px, 3.2vw, 56px);
  bottom: clamp(24px, 4.4vh, 56px);
  width: clamp(340px, 34vw, 540px);
  max-width: calc(100vw - 48px);
  pointer-events: none;
  z-index: 30;
  opacity: 0;
  transition: opacity 420ms cubic-bezier(0.4, 0, 0.2, 1);
  font-family: "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif;
  -webkit-font-smoothing: antialiased;
}
.ak-sub-root.is-visible {
  opacity: 1;
}
.ak-sub-wrap {
  position: relative;
  padding-top: 12px;
}
.ak-sub-tab {
  position: absolute;
  top: 0;
  left: -8px;
  z-index: 2;
  min-width: 112px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 3px 12px 3px 10px;
  background: #a4a6aa;
  color: #111317;
  font-size: clamp(12px, 0.86vw, 14px);
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 1.3;
  box-shadow: 0 3px 8px rgba(0, 0, 0, 0.48);
}
.ak-sub-root.is-special .ak-sub-tab {
  background: #ecc454;
  color: #171308;
}
.ak-sub-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 10px;
  width: 10px;
  flex-shrink: 0;
}
.ak-sub-bars span {
  display: block;
  width: 2px;
  background: currentColor;
  height: 3px;
}
.ak-sub-root.is-playing .ak-sub-bars span:nth-child(1) {
  animation: akSubBar 0.72s ease-in-out infinite;
}
.ak-sub-root.is-playing .ak-sub-bars span:nth-child(2) {
  animation: akSubBar 0.54s ease-in-out 0.16s infinite;
}
.ak-sub-root.is-playing .ak-sub-bars span:nth-child(3) {
  animation: akSubBar 0.66s ease-in-out 0.30s infinite;
}
@keyframes akSubBar {
  0%, 100% { height: 3px; }
  50% { height: 10px; }
}
.ak-sub-box {
  position: relative;
  background: rgba(0, 0, 0, 0.68);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  padding: 20px 22px 18px 18px;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.5);
}
.ak-sub-text {
  color: #f6f7f9;
  font-size: clamp(14px, 1.05vw, 17px);
  font-weight: 400;
  line-height: 1.68;
  letter-spacing: 0.02em;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.65);
  word-break: break-word;
}
.ak-sub-caret {
  position: absolute;
  right: 9px;
  bottom: 7px;
  width: 0;
  height: 0;
  border-style: solid;
  border-width: 7px 5px 0 5px;
  border-color: rgba(255, 255, 255, 0.92) transparent transparent transparent;
}
.ak-sub-root.is-special .ak-sub-caret {
  border-color: #ecc454 transparent transparent transparent;
}
.ak-sub-root.is-playing .ak-sub-caret {
  animation: akSubCaret 1.2s ease-in-out infinite;
}
@keyframes akSubCaret {
  0%, 100% { opacity: 0.95; transform: translateY(0); }
  50% { opacity: 0.35; transform: translateY(2px); }
}
.ak-audio-hint {
  position: fixed;
  left: clamp(24px, 3.2vw, 56px);
  top: clamp(20px, 3.2vh, 40px);
  z-index: 35;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px;
  background: rgba(0, 0, 0, 0.72);
  border-left: 3px solid #ecc454;
  color: #f6f7f9;
  font-family: "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif;
  font-size: 13px;
  letter-spacing: 0.04em;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
  pointer-events: none;
  opacity: 0;
  transition: opacity 260ms ease;
}
.ak-audio-hint.is-visible {
  opacity: 1;
}
`;
  document.head.appendChild(style);
}
class VoiceManager {
  constructor(voicesDoc, opts = {}) {
    this.doc = voicesDoc || null;
    this.baseUrl = opts.baseUrl || '';

    this.settings = {
      lang: (voicesDoc && voicesDoc.defaultLang) || 'cn',
      volume: 0.8,
      showSubtitle: true,
      idleEnabled: true,
      idleInterval: 120,
      idleJitter: 30,
      birthday: '',
      anniversary: '05-01',
      newyear: '01-01',
    };

    this.paused = false;
    this.audio = null;
    this.sfxAudio = null;
    this.currentLine = null;
    this.currentCategory = null;
    this.isPlaying = false;
    this.onPlaybackStart = null;
    this.onPlaybackEnd = null;
    this._envelopes = null;
    this._envelopeFps = 30;
    this._audioCtx = null;
    this._analyser = null;
    this._analyserBuf = null;
    this._mediaSource = null;

    // Shuffle bag for talk lines (CN_002..CN_009)
    this._talkBag = [];
    this._lastTalkId = null;

    // Independent idle voice timer (staggered initial phase away from Special animation)
    this.idleElapsed = 0;
    this.nextIdleDelay = this._rollInitialIdleDelay(opts.specialDelay || 60);

    // Entrance, greeting & special-date state
    this._entranceSfxTriggered = false;
    this._entranceTriggered = false;
    this._blockedSfx = null;
    this._blockedEntranceVoice = null;
    this._hintEl = null;
    this._specialDateGreeted = {}; // { 'YYYY-MM-DD:birthday': true }
    this._pendingSpecialDate = null;
    this._startupGreetTimer = 1.2; // seconds after entering Idle to try greeting / special-date greeting
    this._startupGreetChecked = false;
    this._startupGreetingDone = Boolean(voicesDoc && voicesDoc.entrance);
    this._pendingGreeting = false;
    this._pendingGreetingBlocked = false;
    this._pausedAt = 0;

    // Subtitle hide timer & monotonic playback token
    this._hideTimer = null;
    this._playToken = 0;
    this._subtitleEl = null;

    if (this.doc && typeof document !== 'undefined') {
      this._mountSubtitleDOM();
    }
  }

  _mountSubtitleDOM() {
    ensureSubtitleStyles();
    const root = document.createElement('div');
    root.className = 'ak-sub-root';
    root.innerHTML = `
      <div class="ak-sub-wrap">
        <div class="ak-sub-tab">
          <span class="ak-sub-bars"><span></span><span></span><span></span></span>
          <span class="ak-sub-title"></span>
        </div>
        <div class="ak-sub-box">
          <div class="ak-sub-text"></div>
          <span class="ak-sub-caret"></span>
        </div>
      </div>
    `;
    document.body.appendChild(root);
    this._subtitleEl = {
      root,
      title: root.querySelector('.ak-sub-title'),
      text: root.querySelector('.ak-sub-text'),
    };
    const hint = document.createElement('div');
    hint.className = 'ak-audio-hint';
    hint.textContent = '浏览器限制了自动播放音频 — 点击画面任意位置开启入场音效与语音';
    document.body.appendChild(hint);
    this._hintEl = hint;
  }

  _setAudioHint(visible) {
    if (this._hintEl) {
      this._hintEl.classList.toggle('is-visible', Boolean(visible));
    }
  }

  _rollIdleDelay() {
    const jitter = (Math.random() * 2 - 1) * this.settings.idleJitter;
    return Math.max(12, this.settings.idleInterval + jitter);
  }

  _rollInitialIdleDelay(specialDelay) {
    const base = this._rollIdleDelay();
    // Stagger initial phase (25%..80% of normal interval) so idle voice and Special feel organic and uncoupled
    let phase = Math.max(10, base * (0.25 + Math.random() * 0.55));
    if (specialDelay && Math.abs(phase - specialDelay) < 14) {
      phase = phase < specialDelay ? Math.max(8, specialDelay - 18) : specialDelay + 18;
    }
    return phase;
  }

  updateSettings(patch) {
    if (!this.doc) return;
    const prevLang = this.settings.lang;
    const prevBirthday = this.settings.birthday;
    const prevAnniversary = this.settings.anniversary;
    const prevNewyear = this.settings.newyear;

    if (patch.lang !== undefined) this.settings.lang = String(patch.lang || 'off');
    if (patch.volume !== undefined) {
      this.settings.volume = Math.max(0, Math.min(1, Number(patch.volume)));
      if (this.audio) this.audio.volume = this.settings.volume;
      if (this.sfxAudio) this.sfxAudio.volume = this.settings.volume * 0.72;
    }
    if (patch.showSubtitle !== undefined) {
      this.settings.showSubtitle = Boolean(patch.showSubtitle);
      if (!this.settings.showSubtitle) {
        this._hideSubtitleImmediate();
      } else if (this.isPlaying && this.currentLine) {
        this._showSubtitle(this.currentLine, this.currentCategory);
      }
    }
    if (patch.idleEnabled !== undefined) this.settings.idleEnabled = Boolean(patch.idleEnabled);
    if (patch.idleInterval !== undefined) {
      this.settings.idleInterval = Math.max(10, Number(patch.idleInterval) || 120);
      this.nextIdleDelay = this._rollInitialIdleDelay(null);
      this.idleElapsed = 0;
    }
    if (patch.idleJitter !== undefined) {
      this.settings.idleJitter = Math.max(0, Number(patch.idleJitter) || 0);
      this.nextIdleDelay = this._rollInitialIdleDelay(null);
      this.idleElapsed = 0;
    }
    if (patch.birthday !== undefined) this.settings.birthday = String(patch.birthday || '').trim();
    if (patch.anniversary !== undefined) this.settings.anniversary = String(patch.anniversary || '').trim();
    if (patch.newyear !== undefined) this.settings.newyear = String(patch.newyear || '').trim();

    if (this.settings.lang !== prevLang) {
      this.stop();
      if (this.settings.lang === 'off') {
        this._stopSfx();
        this._pendingSpecialDate = null;
        this._pendingGreeting = false;
        this._pendingGreetingBlocked = false;
      }
      this._talkBag = [];
    }

    // If user changed birthday/anniversary/newyear to match today while wallpaper is running, greet right away
    if (
      (this.settings.birthday !== prevBirthday ||
        this.settings.anniversary !== prevAnniversary ||
        this.settings.newyear !== prevNewyear) &&
      (this._startupGreetChecked || this.idleElapsed > 0)
    ) {
      const specialCat = this.getActiveSpecialDateCategory();
      if (specialCat) {
        const key = `${this._todayKey()}:${specialCat}`;
        if (!this._specialDateGreeted[key]) {
          this._trySpecialDateGreeting(specialCat, true);
        }
      }
    }
  }

  _todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${getTodayMMDD()}`;
  }

  getActiveSpecialDateCategory() {
    if (!this.doc) return null;
    const today = getTodayMMDD();
    if (matchesDateList(today, this.settings.birthday) && this._getLines('birthday').length) {
      return 'birthday';
    }
    if (matchesDateList(today, this.settings.anniversary) && this._getLines('anniversary').length) {
      return 'anniversary';
    }
    if (matchesDateList(today, this.settings.newyear) && this._getLines('newyear').length) {
      return 'newyear';
    }
    return null;
  }

  _getLines(category) {
    if (!this.doc || !this.doc.lines) return [];
    const langMap = this.doc.lines[this.settings.lang];
    if (!langMap) return [];
    return langMap[category] || [];
  }

  _nextTalkLine() {
    const lines = this._getLines('talk');
    if (!lines.length) return null;
    if (this._talkBag.length === 0) {
      const indices = lines.map((_, i) => i);
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
      }
      // Avoid immediate back-to-back repeat across bag boundary
      if (indices.length > 1 && lines[indices[0]].id === this._lastTalkId) {
        const swap = indices[0];
        indices[0] = indices[indices.length - 1];
        indices[indices.length - 1] = swap;
      }
      this._talkBag = indices;
    }
    const line = lines[this._talkBag.shift()];
    this._lastTalkId = line.id;
    return line;
  }

  _trySpecialDateGreeting(cat, fromLiveEdit = false) {
    if (this.settings.lang === 'off' || this.paused) return false;
    const lines = this._getLines(cat);
    if (!lines.length) return false;
    const key = `${this._todayKey()}:${cat}`;
    this._specialDateGreeted[key] = true;
    this.playLine(lines[0], cat, (blocked) => {
      if (blocked && !fromLiveEdit) {
        // Autoplay blocked before user gesture: replay automatically on first click
        delete this._specialDateGreeted[key];
        this._pendingSpecialDate = cat;
      } else if (!blocked) {
        this._pendingSpecialDate = null;
      }
    });
    return true;
  }

  onClickInteract() {
    if (!this.doc || this.paused || this.settings.lang === 'off') return null;

    // 1. If a special-date greeting or load/resume greeting was deferred by autoplay policy, play it on first click
    if (this._pendingSpecialDate) {
      const cat = this._pendingSpecialDate;
      this._pendingSpecialDate = null;
      this._pendingGreeting = false;
      const lines = this._getLines(cat);
      if (lines.length) {
        this._specialDateGreeted[`${this._todayKey()}:${cat}`] = true;
        this.playLine(lines[0], cat);
        this.idleElapsed = 0;
        return lines[0];
      }
    }
    if (this._pendingGreeting) {
      this._pendingGreeting = false;
      this._pendingGreetingBlocked = false;
      const greetLines = this._getLines('greeting');
      if (greetLines.length) {
        this.playLine(greetLines[0], 'greeting');
        this.idleElapsed = 0;
        return greetLines[0];
      }
    }

    // 2. On birthday/anniversary, occasionally (25%) play the special-date voice on click too
    const specialCat = this.getActiveSpecialDateCategory();
    if (specialCat) {
      const key = `${this._todayKey()}:${specialCat}`;
      if (!this._specialDateGreeted[key] || Math.random() < 0.25) {
        const lines = this._getLines(specialCat);
        if (lines.length) {
          this._specialDateGreeted[key] = true;
          this.playLine(lines[0], specialCat);
          this.idleElapsed = 0;
          return lines[0];
        }
      }
    }

    // 3. Otherwise play next talk line from shuffle bag
    const line = this._nextTalkLine();
    if (!line) return null;
    this.playLine(line, 'talk');
    this.idleElapsed = 0;
    return line;
  }

  tickEntrance(entranceTime) {
    if (!this.doc || !this.doc.entrance) return;
    if (this.paused || this.settings.lang === 'off') return;
    const ent = this.doc.entrance;

    // 1. Start ambient entrance soundtrack (entrance.mp3) immediately at t = 0
    const sfxFile = ent.sfx || ent.file;
    if (sfxFile && !this._entranceSfxTriggered) {
      this._entranceSfxTriggered = true;
      this._playSfx(sfxFile);
    }

    // 2. Start operator's entrance voice line (CN_011 干员报到) + subtitle at voiceAt offset
    if (!this._entranceTriggered && entranceTime >= (ent.voiceAt || 0)) {
      this._entranceTriggered = true;
      const entLines = this._getLines('entrance');
      if (entLines.length) {
        const line = entLines[0];
        this.playLine(line, 'entrance', (blocked) => {
          if (blocked) {
            this._blockedEntranceVoice = { line, startedAt: performance.now() };
            this._setAudioHint(true);
            // Keep subtitle visible during browser preview even if autoplay was blocked
            if (this.settings.showSubtitle && line.text) {
              this._showSubtitle(line, 'entrance');
              if (this._subtitleEl) this._subtitleEl.root.classList.remove('is-playing');
            }
          }
        });
      }
    }
  }

  unlockBlockedAudio() {
    const hasBlocked = Boolean(this._blockedSfx || this._blockedEntranceVoice);
    if (!hasBlocked || this.paused || this.settings.lang === 'off') return false;
    this._setAudioHint(false);

    if (this._blockedSfx) {
      const { file, startedAt } = this._blockedSfx;
      this._blockedSfx = null;
      const elapsed = Math.max(0, (performance.now() - startedAt) / 1000);
      const maxDur = (this.doc?.entrance?.duration || 20) - 0.5;
      if (elapsed < maxDur) {
        this._playSfx(file, elapsed);
      }
    }

    if (this._blockedEntranceVoice) {
      const { line } = this._blockedEntranceVoice;
      this._blockedEntranceVoice = null;
      this.playLine(line, 'entrance');
    }
    return true;
  }

  _playSfx(file, seekSeconds = 0) {
    this._stopSfx();
    const src = this.baseUrl ? `${this.baseUrl}/${file}` : file;
    const sfx = new Audio(src);
    sfx.volume = this.settings.volume * 0.72;
    sfx.preload = 'auto';
    if (seekSeconds > 0.15) {
      const applySeek = () => {
        try {
          if (!Number.isFinite(sfx.duration) || seekSeconds < sfx.duration - 0.2) {
            sfx.currentTime = seekSeconds;
          }
        } catch (_) {}
      };
      if (sfx.readyState >= 1) applySeek();
      else sfx.addEventListener('loadedmetadata', applySeek, { once: true });
    }
    this.sfxAudio = sfx;
    sfx.addEventListener('ended', () => {
      if (this.sfxAudio === sfx) this.sfxAudio = null;
    });
    sfx.addEventListener('error', () => {
      if (this.sfxAudio === sfx) this.sfxAudio = null;
    });
    const p = sfx.play();
    if (p && typeof p.then === 'function') {
      p.then(
        () => {
          this._blockedSfx = null;
        },
        () => {
          if (this.sfxAudio === sfx) this.sfxAudio = null;
          if (seekSeconds === 0) {
            this._blockedSfx = { file, startedAt: performance.now() };
            this._setAudioHint(true);
          }
        }
      );
    }
  }

  _stopSfx() {
    if (this.sfxAudio) {
      try {
        this.sfxAudio.pause();
        this.sfxAudio.src = '';
      } catch (_) {}
      this.sfxAudio = null;
    }
  }

  tickIdle(dt, isIdleState) {
    if (!this.doc || this.paused || this.settings.lang === 'off') return;
    if (isIdleState && (this._blockedSfx || this._blockedEntranceVoice)) {
      this._blockedSfx = null;
      this._blockedEntranceVoice = null;
      this._setAudioHint(false);
    }

    // Wait brief startup grace period, then automatically greet once on Birthday / Anniversary (including across midnight)
    if (isIdleState) {
      if (!this._startupGreetChecked) {
        this._startupGreetTimer -= dt;
        if (this._startupGreetTimer <= 0) {
          this._startupGreetChecked = true;
        }
      }
      if (this._startupGreetChecked && !this.isPlaying) {
        const specialCat = this.getActiveSpecialDateCategory();
        if (this._pendingSpecialDate && this._pendingSpecialDate !== specialCat) {
          this._pendingSpecialDate = null;
        }
        if (
          specialCat &&
          this._pendingSpecialDate !== specialCat &&
          !this._specialDateGreeted[`${this._todayKey()}:${specialCat}`]
        ) {
          this._startupGreetingDone = true;
          this._pendingGreeting = false;
          this._trySpecialDateGreeting(specialCat, false);
          return;
        }
        // Trigger greeting (CN_042) once on initial load (skipped when model has a dedicated entrance scene)
        if (!this._startupGreetingDone) {
          this._startupGreetingDone = true;
          this._tryGreeting();
          return;
        }
        // Trigger greeting when resuming from paused (e.g. returning from fullscreen window)
        if (this._pendingGreeting && !this._pendingGreetingBlocked) {
          this._pendingGreeting = false;
          this._tryGreeting();
          return;
        }
      }
    }

    if (!this.settings.idleEnabled || !isIdleState) return;
    // Pause idle countdown while any voice is currently playing
    if (this.isPlaying) return;

    this.idleElapsed += dt;
    if (this.idleElapsed >= this.nextIdleDelay) {
      this.idleElapsed = 0;
      this.nextIdleDelay = this._rollIdleDelay();
      const idleLines = this._getLines('idle');
      if (idleLines.length) {
        const line = idleLines[Math.floor(Math.random() * idleLines.length)];
        this.playLine(line, 'idle');
      }
    }
  }

  _attachAnalyser(audio) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this._audioCtx) this._audioCtx = new AC();
      if (this._audioCtx.state === 'suspended') {
        this._audioCtx.resume().catch(() => {});
      }
      if (!this._analyser) {
        this._analyser = this._audioCtx.createAnalyser();
        this._analyser.fftSize = 256;
        this._analyserBuf = new Float32Array(this._analyser.fftSize);
        this._analyser.connect(this._audioCtx.destination);
      }
      const src = this._audioCtx.createMediaElementSource(audio);
      src.connect(this._analyser);
      this._mediaSource = src;
    } catch (_) {
      this._mediaSource = null;
    }
  }

  setLipSyncEnvelopes(envelopes, fps = 30) {
    if (!envelopes || typeof envelopes !== 'object') {
      this._envelopes = null;
      return;
    }
    this._envelopeFps = Math.max(1, Number(fps) || 30);
    const decoded = {};
    for (const [lang, map] of Object.entries(envelopes)) {
      decoded[lang] = {};
      for (const [id, b64] of Object.entries(map || {})) {
        try {
          const bin = atob(b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          decoded[lang][id] = arr;
        } catch (_) {}
      }
    }
    this._envelopes = decoded;
  }

  getAudioLevel() {
    if (!this.isPlaying || !this.audio) return -1;
    // 1. Prefer offline precomputed 30Hz RMS envelope (works 100% on file://, Edge & Wallpaper Engine)
    const env = this._envelopes?.[this.settings.lang]?.[this.currentLine?.id];
    if (env && env.length) {
      const idx = Math.floor((this.audio.currentTime || 0) * this._envelopeFps);
      if (idx >= 0 && idx < env.length) return env[idx] / 255.0;
      return 0;
    }
    // 2. Fallback to live Web Audio analyser
    if (!this._analyser || !this._analyserBuf || !this._mediaSource) return -1;
    try {
      this._analyser.getFloatTimeDomainData(this._analyserBuf);
      let sum = 0;
      for (let i = 0; i < this._analyserBuf.length; i++) {
        const v = this._analyserBuf[i];
        sum += v * v;
      }
      return Math.sqrt(sum / this._analyserBuf.length);
    } catch (_) {
      return -1;
    }
  }

  playLine(line, category, onResult = null) {
    if (!line || !line.file || this.settings.lang === 'off') return;
    this.stop();
    const token = ++this._playToken;

    const src = this.baseUrl ? `${this.baseUrl}/${line.file}` : line.file;
    const audio = new Audio(src);
    audio.volume = this.settings.volume;
    audio.preload = 'auto';
    const hasOfflineEnv = Boolean(this._envelopes?.[this.settings.lang]?.[line.id]);
    if (!hasOfflineEnv && !src.startsWith('file://')) {
      this._attachAnalyser(audio);
    }

    this.audio = audio;
    this.currentLine = line;
    this.currentCategory = category;
    this.isPlaying = true;
    if (this.onPlaybackStart) this.onPlaybackStart(category, line);

    audio.addEventListener('ended', () => {
      if (this._playToken !== token) return;
      this.isPlaying = false;
      this._mediaSource = null;
      this._onPlaybackFinished(token);
      if (this.onPlaybackEnd) this.onPlaybackEnd(category, line);
    });
    audio.addEventListener('error', () => {
      if (this._playToken !== token) return;
      this.isPlaying = false;
      this._mediaSource = null;
      this._hideSubtitleImmediate();
      if (this.onPlaybackEnd) this.onPlaybackEnd(category, line);
    });

    if (this.settings.showSubtitle && line.text) {
      this._showSubtitle(line, category);
    }

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.then(
        () => {
          if (onResult) onResult(false);
        },
        () => {
          if (this._playToken === token) {
            this.isPlaying = false;
            this._hideSubtitleImmediate();
          }
          if (onResult) onResult(true);
        }
      );
    } else if (onResult) {
      onResult(false);
    }
  }

  _showSubtitle(line, category) {
    if (!this._subtitleEl) return;
    if (this._hideTimer) {
      clearTimeout(this._hideTimer);
      this._hideTimer = null;
    }

    const el = this._subtitleEl;
    const isSpecial = category === 'birthday' || category === 'anniversary' || category === 'newyear';
    el.root.classList.toggle('is-special', isSpecial);
    el.root.classList.add('is-visible', 'is-playing');
    el.title.textContent = line.title || '';
    el.text.textContent = line.text || '';
  }

  _onPlaybackFinished(token) {
    if (!this._subtitleEl) return;
    this._subtitleEl.root.classList.remove('is-playing');
    this._hideTimer = setTimeout(() => {
      if (this._playToken !== token) return;
      if (this._subtitleEl) this._subtitleEl.root.classList.remove('is-visible');
      this._hideTimer = null;
    }, 3500);
  }

  _hideSubtitleImmediate() {
    if (this._hideTimer) {
      clearTimeout(this._hideTimer);
      this._hideTimer = null;
    }
    if (this._subtitleEl) {
      this._subtitleEl.root.classList.remove('is-visible', 'is-playing');
    }
  }

  _tryGreeting() {
    if (this.settings.lang === 'off' || this.paused) return false;
    const lines = this._getLines('greeting');
    if (!lines.length) return false;
    this.idleElapsed = 0;
    this.playLine(lines[0], 'greeting', (blocked) => {
      if (blocked) {
        this._pendingGreeting = true;
        this._pendingGreetingBlocked = true;
      } else {
        this._pendingGreeting = false;
        this._pendingGreetingBlocked = false;
      }
    });
    return true;
  }

  setPaused(isPaused) {
    const nextPaused = Boolean(isPaused);
    const wasPaused = this.paused;
    this.paused = nextPaused;

    if (nextPaused && !wasPaused) {
      this._pausedAt = performance.now();
    }

    if (this.sfxAudio) {
      if (this.paused) this.sfxAudio.pause();
      else this.sfxAudio.play().catch(() => {});
    }

    if (!wasPaused && nextPaused) {
      if (!this.audio) return;
      this.audio.pause();
      if (this._subtitleEl) this._subtitleEl.root.classList.remove('is-playing');
      return;
    }

    if (wasPaused && !nextPaused) {
      const pauseDurationMs = this._pausedAt ? performance.now() - this._pausedAt : 0;
      this._pausedAt = 0;
      const canGreet =
        this.settings.lang !== 'off' &&
        this._getLines('greeting').length > 0 &&
        pauseDurationMs >= 300 &&
        (!this.doc?.entrance || this._entranceTriggered);

      if (canGreet) {
        // Stop any stale line paused before going fullscreen and play greeting (CN_042)
        this.stop();
        this._pendingGreeting = true;
        this._pendingGreetingBlocked = false;
        this._startupGreetingDone = true;
        this._startupGreetChecked = true;
        return;
      }

      if (!this.audio) return;
      if (this.isPlaying) {
        this.audio.play().catch(() => {});
        if (this._subtitleEl && this.settings.showSubtitle) {
          this._subtitleEl.root.classList.add('is-playing');
        }
      }
    }
  }

  stop() {
    this._playToken++;
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.src = '';
      } catch (_) {}
      this.audio = null;
    }
    this.currentLine = null;
    this.currentCategory = null;
    this.isPlaying = false;
    this._hideSubtitleImmediate();
  }
}


// ===== engine.js =====
/**
 * Core WebGL Live2D (Spine 3.8 + Unity Mesh/Effect Layers + Unity Particle Systems) Engine
 * for arkpedia-l2d-assets exported models.
 */





const WALLPAPER_REFERENCE_ASPECT = 16 / 10;

/**
 * Decode an image URL with premultiplyAlpha: 'none' so premultiplied Spine atlas pages
 * and straight-alpha layer textures retain exact channel values.
 */
async function loadImageExact(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch image ${url}: ${res.status}`);
  const blob = await res.blob();
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
    } catch {
      // fallback to HTMLImageElement
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      resolve(img);
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(objUrl);
      reject(e);
    };
    img.src = objUrl;
  });
}

function createOrthoMatrix(left, right, bottom, top) {
  const m = new Float32Array(16);
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  m[0] = -2 * lr;
  m[5] = -2 * bt;
  m[10] = -1;
  m[12] = (left + right) * lr;
  m[13] = (top + bottom) * bt;
  m[15] = 1;
  return m;
}
class L2DEngine {
  constructor(canvas, { wallpaper = false, antialias = true } = {}) {
    this.canvas = canvas;
    this.wallpaper = wallpaper;
    const opts = { alpha: true, premultipliedAlpha: true, antialias, preserveDrawingBuffer: !wallpaper, depth: true };
    const gl = canvas.getContext('webgl2', opts) || canvas.getContext('webgl', opts);
    if (!gl) throw new Error('WebGL is not supported in this browser.');
    this.gl = gl;

    // Spine 3.8 WebGL setup
    const spine = window.spine;
    if (!spine || !spine.webgl) {
      throw new Error('Spine 3.8 WebGL runtime (vendor/spine-3.8/spine-webgl.js) is not loaded.');
    }
    spine.webgl.GLTexture.DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = true;

    this.spineCtx = new spine.webgl.ManagedWebGLRenderingContext(gl);
    this.spineShader = spine.webgl.Shader.newTwoColoredTextured(this.spineCtx);
    this.spineBatcher = new spine.webgl.PolygonBatcher(this.spineCtx, true);
    this.skeletonRenderer = new spine.webgl.SkeletonRenderer(this.spineCtx, true);
    this.skeletonRenderer.premultipliedAlpha = true;

    this.shaderManager = new ShaderManager(gl);
    this.layerRenderer = new LayerRenderer(gl, this.shaderManager);
    this.skinnedRenderer = new SkinnedMeshRenderer(gl, this.shaderManager);
    this.particleRenderer = new ParticleRenderer(gl, this.shaderManager);

    // Loaded model state
    this.modelMeta = null;
    this.skeleton = null;
    this.animState = null;
    this.atlas = null;
    this.atlasTextures = [];
    this.layersData = null;
    this.layerTextures = [];
    this.skinnedData = null;
    this.skinnedTextures = [];
    this.particleWorld = null;

    // Playback & camera state
    this.currentAnim = 'Idle';
    this.globalTime = 0;
    this.animTime = 0;
    this.playing = true;
    this.speed = 1.0;

    // Visibility toggles
    this.showSkeleton = true;
    this.showLayers = true;
    this.showEffects = true;
    this.showParticles = true;

    // Camera (center x, y in skeleton units, zoom multiplier)
    this.bounds = { x: -500, y: 0, width: 1000, height: 1400 };
    this.camera = { x: 0, y: 700, zoom: 1.0, baseHeight: 1500 };
    this.bgColor = [0.055, 0.07, 0.105, 1.0];

    // Loop
    this._rafId = null;
    this._lastTs = 0;
    this._fpsFrames = 0;
    this._fpsAccum = 0;
    this.fps = 60;
    this.onStats = null;
    this.onAnimComplete = null;
  }

  async loadModel(basePath, onProgress = null) {
    this._unloadModel();
    const report = (msg, pct) => {
      if (onProgress) onProgress(msg, pct);
    };

    report('Loading model.json...', 5);
    const model = await (await fetch(`${basePath}/model.json`)).json();
    this.modelMeta = model;

    // 1. Load Spine atlas & page textures
    report('Loading Spine atlas & textures...', 15);
    const atlasText = await (await fetch(`${basePath}/${model.atlas.file}`)).text();
    const pageBitmaps = new Map();
    await Promise.all(
      (model.textures || []).map(async (tex) => {
        const img = await loadImageExact(`${basePath}/${tex.file}`);
        pageBitmaps.set(tex.file, img);
      })
    );

    const spine = window.spine;
    const gl = this.gl;
    this.atlasTextures = [];
    this.atlas = new spine.TextureAtlas(atlasText, (pageName) => {
      const img = pageBitmaps.get(pageName);
      if (!img) throw new Error(`Missing atlas page texture: ${pageName}`);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      const glTex = new spine.webgl.GLTexture(this.spineCtx, img, false);
      glTex.setFilters(spine.TextureFilter.Linear, spine.TextureFilter.Linear);
      glTex.setWraps(spine.TextureWrap.ClampToEdge, spine.TextureWrap.ClampToEdge);
      this.atlasTextures.push(glTex);
      return glTex;
    });

    // 2. Load Spine skeleton (.skel or .json)
    report('Parsing Spine 3.8 skeleton...', 35);
    const attachmentLoader = new spine.AtlasAttachmentLoader(this.atlas);
    let skeletonData;
    if (model.skeleton.format === 'binary') {
      const buf = await (await fetch(`${basePath}/${model.skeleton.file}`)).arrayBuffer();
      const binary = new spine.SkeletonBinary(attachmentLoader);
      skeletonData = binary.readSkeletonData(new Uint8Array(buf));
    } else {
      const jsonText = await (await fetch(`${basePath}/${model.skeleton.file}`)).text();
      const jsonLoader = new spine.SkeletonJson(attachmentLoader);
      skeletonData = jsonLoader.readSkeletonData(jsonText);
    }

    this.skeleton = new spine.Skeleton(skeletonData);
    this.skeleton.setToSetupPose();

    const stateData = new spine.AnimationStateData(skeletonData);
    stateData.defaultMix = 0.25;
    for (const mix of model.mixes || []) {
      if (skeletonData.findAnimation(mix.from) && skeletonData.findAnimation(mix.to)) {
        stateData.setMix(mix.from, mix.to, mix.duration);
      }
    }
    this.animState = new spine.AnimationState(stateData);
    this.animState.addListener({
      complete: (entry) => {
        if (entry.trackIndex === 0 && !entry.loop && !this._lipSyncSeq) {
          // Return smoothly to Idle after Interact / Special / Start finishes
          this.setAnimation('Idle', true);
          if (this.onAnimComplete) this.onAnimComplete(entry.animation.name);
        }
      },
    });

    this.skeletonRenderer.premultipliedAlpha = model.premultipliedAlpha !== false;

    // Extra playback tracks if defined
    if (model.playback && Array.isArray(model.playback.extraTracks)) {
      for (const et of model.playback.extraTracks) {
        if (skeletonData.findAnimation(et.name)) {
          this.animState.setAnimation(et.track, et.name, true);
        }
      }
    }

    // 3. Load layers.json, skinnedMeshes.json & layerParticles.json + all layer textures
    this.layersData = null;
    this.skinnedData = null;
    this.skinnedTextures = [];
    this.particleWorld = null;
    this.layerTextures = [];

    if (model.layers?.file) {
      report('Loading mesh & effect layers...', 50);
      const layers = await (await fetch(`${basePath}/${model.layers.file}`)).json();
      this.layersData = layers;

      let skinnedDoc = null;
      if (layers.skinnedMeshes?.file) {
        report('Loading 3D skinned meshes...', 55);
        skinnedDoc = await (await fetch(`${basePath}/${layers.skinnedMeshes.file}`)).json();
        this.skinnedData = skinnedDoc;
      }

      let particlesDoc = null;
      if (layers.particles?.file) {
        report('Loading particle systems...', 60);
        particlesDoc = await (await fetch(`${basePath}/${layers.particles.file}`)).json();
      }

      const allTexDefs = [
        ...(layers.textures || []),
        ...(layers.effectTextures || []),
        ...(particlesDoc?.textures || []),
      ];

      report(`Loading ${allTexDefs.length} effect & particle textures...`, 70);
      let loaded = 0;
      const texArray = new Array(allTexDefs.length);
      await Promise.all(
        allTexDefs.map(async (td, idx) => {
          const img = await loadImageExact(`${basePath}/${td.file}`);
          texArray[idx] = createLayerTexture(gl, img, td.wrap || ['repeat', 'repeat']);
          if (typeof img.close === 'function') img.close();
          loaded++;
          if (loaded % 6 === 0 || loaded === allTexDefs.length) {
            report(`Loaded textures (${loaded}/${allTexDefs.length})...`, 70 + Math.round((loaded / allTexDefs.length) * 25));
          }
        })
      );
      this.layerTextures = texArray;

      if (skinnedDoc?.textures?.length) {
        const skinnedTexArray = new Array(skinnedDoc.textures.length);
        await Promise.all(
          skinnedDoc.textures.map(async (td, idx) => {
            const img = await loadImageExact(`${basePath}/${td.file}`);
            skinnedTexArray[idx] = createLayerTexture(gl, img, td.wrap || ['repeat', 'repeat']);
            if (typeof img.close === 'function') img.close();
          })
        );
        this.skinnedTextures = skinnedTexArray;
      }

      if (particlesDoc) {
        this.particleWorld = new ParticleWorld(particlesDoc, 249);
      }
    }

    // Clean up atlas ImageBitmaps
    for (const img of pageBitmaps.values()) {
      if (typeof img.close === 'function') img.close();
    }

    // 4. Frame camera from bounds (prefer effectBounds / layers.bounds / model.bounds)
    const b = this.layersData?.effectBounds || this.layersData?.bounds || model.bounds || { x: -500, y: 0, width: 1000, height: 1400 };
    this.bounds = b;
    this.resetCamera();

    // 5. Start Idle animation & step 0 to pose skeleton + prewarm particles
    this.globalTime = 0;
    this.animTime = 0;
    this.setAnimation('Idle', true, true);
    this.animState.update(0);
    this.animState.apply(this.skeleton);
    this.skeleton.updateWorldTransform();
    if (this.particleWorld) {
      this.particleWorld.update(0, this._frameCtx(null));
    }

    report('Ready', 100);
    return {
      skinId: model.skinId,
      dynIllustId: model.dynIllustId,
      spineVersion: model.spineVersion,
      animations: Object.entries(model.animations || {}).map(([name, duration]) => ({ name, duration })),
      layerCount: this.layersData ? this.layersData.draw.length : 0,
      particleSystemCount: this.particleWorld ? this.particleWorld.systems.length : 0,
    };
  }

  _unloadModel() {
    this.layerRenderer.clearCache();
    this.skinnedRenderer.clearCache();
    const gl = this.gl;
    for (const t of this.atlasTextures) {
      if (t && typeof t.dispose === 'function') t.dispose();
    }
    this.atlasTextures = [];
    for (const t of this.layerTextures) {
      if (t) gl.deleteTexture(t);
    }
    this.layerTextures = [];
    for (const t of this.skinnedTextures) {
      if (t) gl.deleteTexture(t);
    }
    this.skinnedTextures = [];
    this.skeleton = null;
    this.animState = null;
    this.atlas = null;
    this.layersData = null;
    this.skinnedData = null;
    this.particleWorld = null;
  }

  resetCamera() {
    const b = this.bounds;
    // Frame slightly tighter around the character + key effects so Muelsyse fills the viewport nicely
    const charB = this.modelMeta?.bounds || b;
    const cx = charB.x + charB.width * 0.5;
    const cy = charB.y + charB.height * 0.5;
    const h = Math.max(charB.height * 1.28, b.height * 0.92);
    this.camera.x = cx;
    this.camera.y = cy;
    this.camera.baseHeight = h;
    this.camera.zoom = 1.0;
  }

  setAnimation(name, loop = null, instant = false) {
    if (!this.animState || !this.skeleton) return;
    if (!this.skeleton.data.findAnimation(name)) return;
    this.stopLipSyncSequence(false);
    const shouldLoop = loop !== null ? loop : name === 'Idle';
    this.currentAnim = name;
    this.animTime = 0;
    const entry = this.animState.setAnimation(0, name, shouldLoop);
    if (instant) {
      entry.mixDuration = 0;
    }
  }

  startLipSyncSequence(actionName, sequence, opts = {}) {
    if (!this.animState || !this.skeleton || !sequence) return false;
    const anims = (sequence.animations || []).filter((a) => this.skeleton.data.findAnimation(a.name));
    if (!anims.length) return false;
    const events = (sequence.events || []).filter((e) => this.skeleton.data.findAnimation(e.name));
    const last = anims[anims.length - 1];
    const lastAnimObj = this.skeleton.data.findAnimation(last.name);
    const endTime = last.time + (lastAnimObj ? lastAnimObj.duration : 0);
    this._lipSyncSeq = {
      actionName,
      elapsed: 0,
      animIdx: 0,
      eventIdx: 0,
      endTime,
      anims,
      events,
      animsFinished: false,
      isVoiceActive: opts.isVoiceActive || null,
      blendCfg: opts.blendAnimation || null,
      getAudioLevel: opts.getAudioLevel || null,
      smoothScaleX: 1,
      smoothScaleY: 1,
      mouthAlpha: 0,
      lastRms: -1,
    };
    this._stepLipSync(0);
    return true;
  }

  endLipSyncVoice() {
    const seq = this._lipSyncSeq;
    if (!seq) return;
    if (seq.animsFinished) {
      const finishedName = seq.actionName;
      this.stopLipSyncSequence(false);
      if (this.onAnimComplete) this.onAnimComplete(finishedName);
    } else if (this.animState) {
      // Voice finished before body animations: stop mouth movement immediately while body finishes.
      this._resetMouthScale(seq.blendCfg);
      seq.events = [];
      seq.blendCfg = null;
      this.animState.clearTrack(1);
    }
  }

  _resetMouthScale(cfg) {
    if (!cfg || !this.skeleton) return;
    const bone = this.skeleton.findBone(cfg.scaleBoneName || 'Mouth_Scale');
    if (bone) {
      bone.scaleX = bone.data.scaleX;
      bone.scaleY = bone.data.scaleY;
    }
  }

  stopLipSyncSequence(returnToIdle = true) {
    if (!this._lipSyncSeq) return;
    this._resetMouthScale(this._lipSyncSeq.blendCfg);
    this._lipSyncSeq = null;
    if (this.animState) {
      this.animState.clearTrack(1);
    }
    if (returnToIdle && this.skeleton?.data?.findAnimation('Idle')) {
      this.currentAnim = 'Idle';
      this.animTime = 0;
      this.animState.setAnimation(0, 'Idle', true);
    }
  }

  _stepLipSync(dt) {
    const seq = this._lipSyncSeq;
    if (!seq || !this.animState || !this.skeleton) return;
    seq.elapsed += dt;
    while (seq.animIdx < seq.anims.length && seq.elapsed + 1e-4 >= seq.anims[seq.animIdx].time) {
      const segIdx = seq.animIdx++;
      const seg = seq.anims[segIdx];
      this.currentAnim = seg.name;
      this.animTime = 0;
      const entry = this.animState.setAnimation(0, seg.name, false);
      // For the opening clip (segIdx === 0), blendIn=0 in _lipSyncDatas means "start of timeline",
      // NOT "hard cut from Idle". Preserve Spine's configured mixes (e.g. Idle -> Interact/Special = 0.2s).
      if (typeof seg.blendIn === 'number' && seg.blendIn >= 0 && (segIdx > 0 || seg.blendIn > 0)) {
        entry.mixDuration = seg.blendIn;
      }
    }
    while (seq.eventIdx < seq.events.length && seq.elapsed + 1e-4 >= seq.events[seq.eventIdx].time) {
      const ev = seq.events[seq.eventIdx++];
      const voiceOn = typeof seq.isVoiceActive === 'function' ? seq.isVoiceActive() : true;
      if (seq.actionName === 'line_sp' && !voiceOn) continue; // Keep Special's authored mouth expressions when silent
      const entry = this.animState.setAnimation(1, ev.name, true);
      entry.mixDuration = seq.eventIdx === 1 ? 0.05 : 0.08;
    }
    if (!seq.animsFinished && seq.elapsed >= seq.endTime) {
      seq.animsFinished = true;
      const voiceStillOn = typeof seq.isVoiceActive === 'function' ? seq.isVoiceActive() : false;
      if (voiceStillOn) {
        // Keep Track 1 mouth animation running on top of Idle until dialogue finishes.
        if (this.skeleton?.data?.findAnimation('Idle')) {
          this.currentAnim = 'Idle';
          this.animTime = 0;
          const entry = this.animState.setAnimation(0, 'Idle', true);
          entry.mixDuration = seq.blendCfg?.defaultMixDuration ?? 0.2;
        }
      } else {
        const finishedName = seq.actionName;
        this.stopLipSyncSequence(true);
        if (this.onAnimComplete) this.onAnimComplete(finishedName);
      }
    }
  }

  startStandaloneMouth(blendCfg, getAudioLevel, talkAnim = 'Talk_1') {
    if (!this.animState || !this.skeleton || !blendCfg || !getAudioLevel) return false;
    if (this._lipSyncSeq) return false; // Full sequence already controls Track 1
    if (!this.skeleton.data.findAnimation(talkAnim)) return false;
    this._standaloneMouth = {
      blendCfg,
      getAudioLevel,
      smoothScaleX: 1,
      smoothScaleY: 1,
      mouthAlpha: 0,
      lastRms: -1,
    };
    const entry = this.animState.setAnimation(1, talkAnim, true);
    entry.alpha = 0;
    return true;
  }

  stopStandaloneMouth() {
    if (!this._standaloneMouth) return;
    this._resetMouthScale(this._standaloneMouth.blendCfg);
    this._standaloneMouth = null;
    if (!this._lipSyncSeq && this.animState) {
      this.animState.clearTrack(1);
    }
  }

  _updateMouthGate(dt) {
    const seq = this._lipSyncSeq || this._standaloneMouth;
    if (!seq || !seq.blendCfg || !seq.getAudioLevel || !this.animState) return;
    const cfg = seq.blendCfg;
    const rms = seq.getAudioLevel();
    seq.lastRms = rms;
    if (rms < 0) return; // Analyser unavailable (e.g. file://) -> keep natural Talk_* loop

    const detectThreshold = cfg.minDetectVolume ?? 0.05;
    const alphaThreshold = cfg.mouthAlphaThreshold ?? 0.1;
    const targetAlpha = rms >= detectThreshold ? 1 : 0;
    const k = Math.min(1, dt / Math.max(0.005, cfg.smoothness ?? 0.05));
    seq.mouthAlpha += (targetAlpha - seq.mouthAlpha) * k;
    const appliedAlpha = seq.mouthAlpha < alphaThreshold ? 0 : seq.mouthAlpha;
    const t1 = this.animState.getCurrent(1);
    if (t1) t1.alpha = appliedAlpha;
  }

  _applyMouthScale(dt) {
    const seq = this._lipSyncSeq || this._standaloneMouth;
    if (!seq || !seq.blendCfg || !seq.getAudioLevel || !this.skeleton) return;
    const cfg = seq.blendCfg;
    const bone = this.skeleton.findBone(cfg.scaleBoneName || 'Mouth_Scale');
    if (!bone) return;
    const rms = seq.lastRms;
    if (rms < 0) return;

    const detectThreshold = cfg.minDetectVolume ?? 0.05;
    let norm = 0;
    if (rms >= detectThreshold) {
      const logV = Math.log10(Math.max(rms * (cfg.volumeMultiplier ?? 5.0), 1e-4));
      const minV = cfg.minVolume ?? -2.5;
      const maxV = cfg.maxVolume ?? -1.5;
      norm = Math.max(0, Math.min(cfg.maxLimitedVolume ?? 1.2, (logV - minV) / Math.max(0.01, maxV - minV)));
    }
    const targetX = (cfg.lowerLimitX ?? 0.9) + ((cfg.higherLimitX ?? 1.1) - (cfg.lowerLimitX ?? 0.9)) * Math.min(1, norm);
    const targetY = (cfg.lowerLimitY ?? 0.8) + ((cfg.higherLimitY ?? 1.2) - (cfg.lowerLimitY ?? 0.8)) * Math.min(1, norm);
    const k = Math.min(1, dt / Math.max(0.005, cfg.smoothness ?? 0.05));
    seq.smoothScaleX += (targetX - seq.smoothScaleX) * k;
    seq.smoothScaleY += (targetY - seq.smoothScaleY) * k;
    bone.scaleX = bone.data.scaleX * seq.smoothScaleX;
    bone.scaleY = bone.data.scaleY * seq.smoothScaleY;
  }

  setBackground(rgba) {
    this.bgColor = rgba;
  }

  start() {
    if (this._rafId != null) return;
    this._lastTs = performance.now();
    const tick = (ts) => {
      this._rafId = requestAnimationFrame(tick);
      const rawDt = Math.min((ts - this._lastTs) / 1000, 0.1);
      this._lastTs = ts;

      this._fpsFrames++;
      this._fpsAccum += rawDt;
      if (this._fpsAccum >= 0.5) {
        this.fps = Math.round(this._fpsFrames / this._fpsAccum);
        this._fpsFrames = 0;
        this._fpsAccum = 0;
        if (this.onStats) {
          this.onStats({
            fps: this.fps,
            particles: this.particleWorld ? this.particleWorld.getTotalAlive() : 0,
            anim: this.currentAnim,
            animTime: this.animTime,
          });
        }
      }

      const dt = this.playing ? rawDt * this.speed : 0;
      this.step(dt);
      this.render();
    };
    this._rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (this._rafId != null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  step(dt) {
    if (!this.skeleton || !this.animState) return;
    if (dt > 0) {
      this.globalTime += dt;
      this.animTime += dt;
      this._stepLipSync(dt);
      this.animState.update(dt);
      this._updateMouthGate(dt);
      this.animState.apply(this.skeleton);
      this._applyMouthScale(dt);
      this.skeleton.updateWorldTransform();
      if (this.particleWorld) {
        this.particleWorld.update(dt, this._frameCtx(null));
      }
    }
  }

  _resizeCanvas() {
    const { clientWidth, clientHeight } = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const scale = this.renderScale ? dpr * this.renderScale : Math.min(dpr, 2);
    const w = Math.max(1, Math.floor(clientWidth * scale));
    const h = Math.max(1, Math.floor(clientHeight * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return { w, h };
  }

  _computeMVP(w, h) {
    const aspect = w / Math.max(h, 1);
    const frameAspect = this.wallpaper ? Math.min(aspect, WALLPAPER_REFERENCE_ASPECT) : aspect;
    const visW = (this.camera.baseHeight / this.camera.zoom) * frameAspect;
    const visH = visW / aspect;
    const left = this.camera.x - visW * 0.5;
    const right = this.camera.x + visW * 0.5;
    const bottom = this.camera.y - visH * 0.5;
    const top = this.camera.y + visH * 0.5;
    return createOrthoMatrix(left, right, bottom, top);
  }

  _frameCtx(mvp) {
    return {
      skeleton: this.skeleton,
      textures: this.layerTextures,
      mvp,
      currentAnim: this.currentAnim,
      globalTime: this.globalTime,
      animTime: this.animTime,
      showEffects: this.showEffects,
    };
  }

  _computeSeparatorRanges() {
    const seps = this.layersData?.separators || [];
    if (seps.length === 0 || !this.skeleton) {
      return [[-1, -1]];
    }
    const sepSet = new Set(seps);
    const order = this.skeleton.drawOrder;
    const cutIndices = [];
    for (let i = 0; i < order.length; i++) {
      if (sepSet.has(order[i].data.name)) {
        cutIndices.push(i);
      }
    }
    const ranges = [];
    let start = 0;
    for (const cut of cutIndices) {
      ranges.push([start, cut - 1]);
      start = cut;
    }
    ranges.push([start, order.length - 1]);
    return ranges;
  }

  _drawSkeletonPart(partIndex, ranges, mvp) {
    if (!this.showSkeleton || !this.skeleton) return;
    const range = ranges[partIndex];
    if (!range) return;
    const [startSlot, endSlot] = range;
    if (startSlot >= 0 && endSlot < startSlot) return;

    const gl = this.gl;
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);

    this.spineShader.bind();
    this.spineShader.setUniformi(window.spine.webgl.Shader.SAMPLER, 0);
    this.spineShader.setUniform4x4f(window.spine.webgl.Shader.MVP_MATRIX, mvp);

    this.spineBatcher.begin(this.spineShader);
    this.skeletonRenderer.draw(this.spineBatcher, this.skeleton, startSlot, endSlot);
    this.spineBatcher.end();
    this.spineShader.unbind();
  }

  render() {
    const gl = this.gl;
    const { w, h } = this._resizeCanvas();
    gl.viewport(0, 0, w, h);
    gl.clearColor(this.bgColor[0], this.bgColor[1], this.bgColor[2], this.bgColor[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (!this.skeleton) return;

    const mvp = this._computeMVP(w, h);
    const ctx = this._frameCtx(mvp);

    if (!this.layersData || !this.layersData.draw) {
      this._drawSkeletonPart(0, [[-1, -1]], mvp);
      return;
    }

    const ranges = this._computeSeparatorRanges();
    const drawList = this.layersData.draw;

    for (let i = 0; i < drawList.length; i++) {
      const entry = drawList[i];
      if (entry.part !== undefined) {
        this._drawSkeletonPart(entry.part, ranges, mvp);
      } else if (entry.layer !== undefined) {
        if (this.showLayers) {
          this.layerRenderer.draw('layer', entry.layer, ctx);
        }
      } else if (entry.effect !== undefined) {
        if (this.showLayers && this.showEffects) {
          this.layerRenderer.draw('effect', entry.effect, ctx);
        }
      } else if (entry.tilted !== undefined) {
        if (this.showLayers && this.showEffects) {
          this.layerRenderer.draw('tilted', entry.tilted, ctx);
        }
      } else if (entry.skinned !== undefined) {
        if (this.showLayers && this.skinnedData) {
          this.skinnedRenderer.drawRun(entry.skinned, this.skinnedData, this.skinnedTextures, ctx);
        }
      } else if (entry.particles !== undefined) {
        if (this.showParticles && this.particleWorld) {
          this.particleRenderer.drawRun(entry.particles, this.particleWorld, ctx);
        }
      }
    }
  }

  async loadFromPack(pack, onProgress = () => {}) {
    this._unloadModel();
    const model = pack.model;
    this.modelMeta = model;

    const base64ToUint8Array = (b64) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    };

    const decodeWebP = async (b64) => {
      const bytes = base64ToUint8Array(b64);
      const blob = new Blob([bytes], { type: 'image/webp' });
      if (typeof createImageBitmap === 'function') {
        try {
          return await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        } catch {
          // fallback to HTMLImageElement
        }
      }
      return new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(blob);
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
        img.src = url;
      });
    };

    onProgress('Decoding embedded textures...', 25);
    const pageBitmaps = new Map();
    await Promise.all(
      (model.textures || []).map(async (tex) => {
        const b64 = pack.textures[tex.file];
        if (!b64) throw new Error(`Missing embedded page texture: ${tex.file}`);
        pageBitmaps.set(tex.file, await decodeWebP(b64));
      })
    );

    const spine = window.spine;
    const gl = this.gl;
    this.atlasTextures = [];
    this.atlas = new spine.TextureAtlas(pack.atlasText, (pageName) => {
      const img = pageBitmaps.get(pageName);
      if (!img) throw new Error(`Missing atlas page: ${pageName}`);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      const glTex = new spine.webgl.GLTexture(this.spineCtx, img, false);
      glTex.setFilters(spine.TextureFilter.Linear, spine.TextureFilter.Linear);
      glTex.setWraps(spine.TextureWrap.ClampToEdge, spine.TextureWrap.ClampToEdge);
      this.atlasTextures.push(glTex);
      return glTex;
    });

    onProgress('Parsing Spine 3.8 skeleton...', 55);
    const attachmentLoader = new spine.AtlasAttachmentLoader(this.atlas);
    let skeletonData;
    if (model.skeleton.format === 'binary') {
      const binary = new spine.SkeletonBinary(attachmentLoader);
      skeletonData = binary.readSkeletonData(base64ToUint8Array(pack.skeletonBase64));
    } else {
      const jsonLoader = new spine.SkeletonJson(attachmentLoader);
      skeletonData = jsonLoader.readSkeletonData(pack.skeletonJsonText);
    }

    this.skeleton = new spine.Skeleton(skeletonData);
    this.skeleton.setToSetupPose();

    const stateData = new spine.AnimationStateData(skeletonData);
    stateData.defaultMix = 0.25;
    for (const mix of model.mixes || []) {
      if (skeletonData.findAnimation(mix.from) && skeletonData.findAnimation(mix.to)) {
        stateData.setMix(mix.from, mix.to, mix.duration);
      }
    }
    this.animState = new spine.AnimationState(stateData);
    this.animState.addListener({
      complete: (entry) => {
        if (entry.trackIndex === 0 && !entry.loop && !this._lipSyncSeq) {
          this.setAnimation('Idle', true);
          if (this.onAnimComplete) this.onAnimComplete(entry.animation.name);
        }
      },
    });
    this.skeletonRenderer.premultipliedAlpha = model.premultipliedAlpha !== false;

    if (model.playback && Array.isArray(model.playback.extraTracks)) {
      for (const et of model.playback.extraTracks) {
        if (skeletonData.findAnimation(et.name)) {
          this.animState.setAnimation(et.track, et.name, true);
        }
      }
    }

    onProgress('Loading layers & particles...', 75);
    this.layersData = pack.layers || null;
    this.skinnedData = pack.skinnedMeshes || null;
    this.skinnedTextures = [];
    this.particleWorld = null;
    this.layerTextures = [];

    if (this.layersData) {
      const particlesDoc = pack.particles || null;
      const allTexDefs = [
        ...(this.layersData.textures || []),
        ...(this.layersData.effectTextures || []),
        ...(particlesDoc ? particlesDoc.textures || [] : []),
      ];
      const texArray = new Array(allTexDefs.length);
      await Promise.all(
        allTexDefs.map(async (td, idx) => {
          const b64 = pack.textures[td.file];
          if (!b64) return;
          const img = await decodeWebP(b64);
          texArray[idx] = createLayerTexture(gl, img, td.wrap || ['repeat', 'repeat']);
          if (typeof img.close === 'function') img.close();
        })
      );
      this.layerTextures = texArray;

      if (this.skinnedData && this.skinnedData.textures && this.skinnedData.textures.length) {
        const skinnedTexArray = new Array(this.skinnedData.textures.length);
        await Promise.all(
          this.skinnedData.textures.map(async (td, idx) => {
            const b64 = pack.textures[td.file];
            if (!b64) return;
            const img = await decodeWebP(b64);
            skinnedTexArray[idx] = createLayerTexture(gl, img, td.wrap || ['repeat', 'repeat']);
            if (typeof img.close === 'function') img.close();
          })
        );
        this.skinnedTextures = skinnedTexArray;
      }

      if (particlesDoc) {
        this.particleWorld = new ParticleWorld(particlesDoc, 249);
      }
    }

    for (const img of pageBitmaps.values()) {
      if (typeof img.close === 'function') img.close();
    }

    const b =
      (this.layersData && (this.layersData.bounds || this.layersData.effectBounds)) ||
      model.bounds || { x: -500, y: 0, width: 1000, height: 1400 };
    this.bounds = b;
    this.resetCamera();
    if (pack.camera) {
      if (pack.camera.x != null) this.camera.x = pack.camera.x;
      if (pack.camera.y != null) this.camera.y = pack.camera.y;
      if (pack.camera.baseHeight != null) this.camera.baseHeight = pack.camera.baseHeight;
      this.camera.zoom = pack.camera.zoom ?? 1.0;
    }

    this.globalTime = 0;
    this.animTime = 0;
    this.setAnimation('Idle', true, true);
    this.animState.update(0);
    this.animState.apply(this.skeleton);
    this.skeleton.updateWorldTransform();
    if (this.particleWorld) {
      this.particleWorld.update(0, this._frameCtx(null));
    }

    onProgress('Ready', 100);
    return {
      skinId: model.skinId,
      dynIllustId: model.dynIllustId,
      spineVersion: model.spineVersion,
      animations: Object.entries(model.animations || {}).map(([name, duration]) => ({ name, duration })),
      layerCount: this.layersData ? (this.layersData.draw || []).length : 0,
      particleSystemCount: this.particleWorld ? this.particleWorld.systems.length : 0,
    };
  }

  panByPixels(dx, dy) {
    const visH = this.camera.baseHeight / this.camera.zoom;
    const scale = visH / Math.max(this.canvas.clientHeight, 1);
    this.camera.x -= dx * scale;
    this.camera.y += dy * scale;
  }

  zoomAtFactor(factor) {
    this.camera.zoom = Math.min(Math.max(this.camera.zoom * factor, 0.25), 5.0);
  }

  dispose() {
    this.stop();
    this._unloadModel();
    this.layerRenderer.dispose();
    this.skinnedRenderer.dispose();
    this.particleRenderer.dispose();
    this.shaderManager.dispose();
  }
}


// ===== Embedded Pack Loader & Wallpaper Engine Controller =====

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function decodeEmbeddedWebP(b64) {
  const bytes = base64ToUint8Array(b64);
  const blob = new Blob([bytes], { type: 'image/webp' });
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
    } catch (_) {}
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

L2DEngine.prototype.loadFromPack = async function (pack, opening = false) {
  this._unloadModel();
  const model = pack.model;
  this.modelMeta = model;

  // 1. Decode Spine atlas pages from embedded base64 WebP
  const pageBitmaps = new Map();
  await Promise.all(
    (model.textures || []).map(async (tex) => {
      const b64 = pack.textures[tex.file];
      if (!b64) throw new Error('Missing embedded page texture: ' + tex.file);
      pageBitmaps.set(tex.file, await decodeEmbeddedWebP(b64));
    })
  );

  const spine = window.spine;
  const gl = this.gl;
  this.atlasTextures = [];
  this.atlas = new spine.TextureAtlas(pack.atlasText, (pageName) => {
    const img = pageBitmaps.get(pageName);
    if (!img) throw new Error('Missing atlas page: ' + pageName);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const glTex = new spine.webgl.GLTexture(this.spineCtx, img, false);
    glTex.setFilters(spine.TextureFilter.Linear, spine.TextureFilter.Linear);
    glTex.setWraps(spine.TextureWrap.ClampToEdge, spine.TextureWrap.ClampToEdge);
    this.atlasTextures.push(glTex);
    return glTex;
  });

  // 2. Parse Spine 3.8 skeleton
  const attachmentLoader = new spine.AtlasAttachmentLoader(this.atlas);
  let skeletonData;
  if (model.skeleton.format === 'binary') {
    const bytes = base64ToUint8Array(pack.skeletonBase64);
    const binary = new spine.SkeletonBinary(attachmentLoader);
    skeletonData = binary.readSkeletonData(bytes);
  } else {
    const jsonLoader = new spine.SkeletonJson(attachmentLoader);
    skeletonData = jsonLoader.readSkeletonData(pack.skeletonJsonText);
  }

  this.skeleton = new spine.Skeleton(skeletonData);
  this.skeleton.setToSetupPose();

  const stateData = new spine.AnimationStateData(skeletonData);
  stateData.defaultMix = 0.25;
  for (const mix of model.mixes || []) {
    if (skeletonData.findAnimation(mix.from) && skeletonData.findAnimation(mix.to)) {
      stateData.setMix(mix.from, mix.to, mix.duration);
    }
  }
  this.animState = new spine.AnimationState(stateData);
  this.animState.addListener({
    complete: (entry) => {
      if (entry.trackIndex === 0 && !entry.loop && !this._lipSyncSeq) {
        const finishedName = entry.animation.name;
        this.setAnimation('Idle', true);
        if (this.onAnimComplete) this.onAnimComplete(finishedName);
      }
    },
  });

  this.skeletonRenderer.premultipliedAlpha = model.premultipliedAlpha !== false;

  if (model.playback && Array.isArray(model.playback.extraTracks)) {
    for (const et of model.playback.extraTracks) {
      if (skeletonData.findAnimation(et.name)) {
        this.animState.setAnimation(et.track, et.name, true);
      }
    }
  }

  // 3. Layers, 3D Skinned Meshes & Particles
  this.layersData = pack.layers || null;
  this.skinnedData = pack.skinnedMeshes || null;
  this.skinnedTextures = [];
  this.particleWorld = null;
  this.layerTextures = [];

  if (this.layersData) {
    const particlesDoc = pack.particles || null;
    const allTexDefs = [
      ...(this.layersData.textures || []),
      ...(this.layersData.effectTextures || []),
      ...(particlesDoc ? particlesDoc.textures || [] : []),
    ];

    const texArray = new Array(allTexDefs.length);
    await Promise.all(
      allTexDefs.map(async (td, idx) => {
        const b64 = pack.textures[td.file];
        if (!b64) return;
        const img = await decodeEmbeddedWebP(b64);
        texArray[idx] = createLayerTexture(gl, img, td.wrap || ['repeat', 'repeat']);
        if (typeof img.close === 'function') img.close();
      })
    );
    this.layerTextures = texArray;

    if (this.skinnedData && this.skinnedData.textures && this.skinnedData.textures.length) {
      const skinnedTexArray = new Array(this.skinnedData.textures.length);
      await Promise.all(
        this.skinnedData.textures.map(async (td, idx) => {
          const b64 = pack.textures[td.file];
          if (!b64) return;
          const img = await decodeEmbeddedWebP(b64);
          skinnedTexArray[idx] = createLayerTexture(gl, img, td.wrap || ['repeat', 'repeat']);
          if (typeof img.close === 'function') img.close();
        })
      );
      this.skinnedTextures = skinnedTexArray;
    }

    if (particlesDoc) {
      this.particleWorld = new ParticleWorld(particlesDoc, 249);
    }
  }

  for (const img of pageBitmaps.values()) {
    if (typeof img.close === 'function') img.close();
  }

  const b = (this.layersData && (this.layersData.bounds || this.layersData.effectBounds)) || model.bounds || { x: -500, y: 0, width: 1000, height: 1400 };
  this.bounds = b;
  this.resetCamera();

  this.globalTime = 0;
  this.animTime = 0;
  this.setAnimation(opening ? 'Start' : 'Idle', !opening, true);
  this.animState.update(0);
  this.animState.apply(this.skeleton);
  this.skeleton.updateWorldTransform();
  if (this.particleWorld) {
    this.particleWorld.update(0, this._frameCtx(null));
  }
};

(function initWallpaper() {
  let canvas = document.getElementById('wallpaper-canvas');
  const pack = window.__ARKNIGHTS_MODEL_PACK__;
  if (!canvas || !pack) return;

  let engine = new L2DEngine(canvas, { wallpaper: true });

  // User-configurable settings (synced via Wallpaper Engine project.json properties)
  const settings = {
    baseCamera: pack.camera || null,
    bgColor: pack.bg || [0.04, 0.06, 0.10, 1.0],
    zoom: 1.0,
    offsetX: 0,
    offsetY: 0,
    speed: 1.0,
    clickInteract: true,
    specialEnabled: true,
    specialInterval: 60, // seconds
    specialJitter: 15,   // +/- seconds random jitter
    showEffects: true,
    showParticles: true,
    fpsLimit: 0,         // Wallpaper Engine global limit
    antialias: true,
    renderScale: 1,
    paused: false,
  };

  // Entrance and Start run once before ordinary idle playback.
  //   - 'Idle': loops Idle, counts idleElapsed, accepts desktop clicks -> 'Interact'
  //   - 'Interact' / 'Special': locks out ALL clicks until animation AND non-idle voice complete -> returns to 'Idle'
  let ready = false;
  let entrance = null;
  let state = pack.entrance ? 'Entrance' : pack.model.animations.Start ? 'Start' : 'Idle';
  let idleElapsed = 0;
  let nextSpecialDelay = rollSpecialDelay();
  const voiceMgr = pack.voices ? new VoiceManager(pack.voices, { specialDelay: nextSpecialDelay }) : null;
  if (voiceMgr) {
    if (pack.lipSync && pack.lipSync.envelopes) {
      voiceMgr.setLipSyncEnvelopes(pack.lipSync.envelopes, pack.lipSync.envelopeFps || 30);
    }
    voiceMgr.onPlaybackStart = (category) => {
      if (category !== 'entrance' && pack.lipSync && pack.lipSync.blendAnimation && !engine._lipSyncSeq && engine.startStandaloneMouth) {
        engine.startStandaloneMouth(pack.lipSync.blendAnimation, () => voiceMgr.getAudioLevel(), 'Talk_1');
      }
    };
    voiceMgr.onPlaybackEnd = (category) => {
      if (category !== 'idle' && engine.endLipSyncVoice) engine.endLipSyncVoice();
      if (engine.stopStandaloneMouth) engine.stopStandaloneMouth();
    };
  }

  function rollSpecialDelay() {
    if (!pack.actions.Special.length) return null;
    const jitter = (Math.random() * 2 - 1) * settings.specialJitter;
    return Math.max(5, settings.specialInterval + jitter);
  }

  function applyCamera() {
    const frames = entrance?.modelMeta.camera?.frames;
    if (frames?.length > 1) {
      const t = entrance.animTime;
      let i = 1;
      while (i < frames.length - 1 && frames[i][0] < t) i++;
      const a = frames[i - 1], b = frames[i];
      const u = Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0])));
      const sample = k => a[k] + (b[k] - a[k]) * u;
      Object.assign(entrance.camera, {
        x: sample(1), y: sample(2), baseHeight: sample(3), zoom: 1,
      });
    }
    if (settings.baseCamera) {
      engine.camera.x = settings.baseCamera.x + settings.offsetX;
      engine.camera.y = settings.baseCamera.y + settings.offsetY;
      engine.camera.baseHeight = settings.baseCamera.baseHeight;
      engine.camera.zoom = (settings.baseCamera.zoom || 1.0) * settings.zoom;
    } else {
      const aspect = Math.max(canvas.clientWidth, 1) / Math.max(canvas.clientHeight, 1);
      const lb = (engine.layersData && engine.layersData.bounds) || engine.bounds;
      engine.camera.x = lb.x + lb.width * 0.5 + settings.offsetX;
      engine.camera.y = lb.y + lb.height * 0.5 + settings.offsetY;
      engine.camera.baseHeight = Math.min(lb.height, lb.width / Math.min(aspect, WALLPAPER_REFERENCE_ASPECT));
      engine.camera.zoom = settings.zoom;
    }
  }

  function applyAllSettings() {
    canvas.style.backgroundColor = 'rgb(' + settings.bgColor.slice(0, 3).map(v => Math.round(v * 255)).join(',') + ')';
    for (const scene of entrance ? [engine, entrance] : [engine]) {
      scene.setBackground([0, 0, 0, 0]);
      scene.renderScale = settings.renderScale;
      scene.showEffects = settings.showEffects;
      scene.showParticles = settings.showParticles;
    }
    applyCamera();
  }

  function parseWEColor(str) {
    if (!str || typeof str !== 'string') return null;
    const nums = str.trim().split(/\s+/).map(Number);
    if (nums.length >= 3 && nums.every(Number.isFinite)) {
      return [nums[0], nums[1], nums[2], 1.0];
    }
    return null;
  }

  // WebGL fixes MSAA at context creation. Keep the old canvas visible while loading.
  let activeAA = true;
  let switching = false;
  async function syncAntialias() {
    if (state === 'Entrance' || state === 'Start') return;
    if (!ready || switching || activeAA === settings.antialias) return;
    switching = true;
    const requested = settings.antialias;
    const nextCanvas = canvas.cloneNode(false);
    let next;
    try {
      next = new L2DEngine(nextCanvas, { wallpaper: true, antialias: requested });
      await next.loadFromPack(pack);
      if (settings.antialias !== requested) return;
      const previous = engine;
      next.onAnimComplete = previous.onAnimComplete;
      canvas.replaceWith(nextCanvas);
      canvas = nextCanvas;
      engine = next;
      activeAA = requested;
      state = 'Idle';
      idleElapsed = 0;
      nextSpecialDelay = rollSpecialDelay();
      applyAllSettings();
      engine.render();
      previous.dispose();
      previous.gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch (error) {
      console.error('Antialias switch failed', error);
    } finally {
      if (next && next !== engine) next.dispose();
      switching = false;
    }
  }

  // Wallpaper Engine property & pause listener
  window.wallpaperPropertyListener = {
    applyUserProperties(props) {
      if (props.bgcolor) {
        const c = parseWEColor(props.bgcolor.value);
        if (c) settings.bgColor = c;
      }
      if (props.antialias) settings.antialias = Boolean(props.antialias.value);
      if (props.renderscale) settings.renderScale = Math.max(0.5, Math.min(1, Number(props.renderscale.value) / 100 || 1));
      if (props.zoom) settings.zoom = Number(props.zoom.value) || 1.0;
      if (props.offsetx) settings.offsetX = Number(props.offsetx.value) || 0;
      if (props.offsety) settings.offsetY = Number(props.offsety.value) || 0;
      if (props.speed) settings.speed = Number(props.speed.value) || 1.0;
      if (props.clickinteract) settings.clickInteract = Boolean(props.clickinteract.value);
      if (props.specialenabled) settings.specialEnabled = Boolean(props.specialenabled.value);
      if (props.specialinterval) {
        settings.specialInterval = Math.max(5, Number(props.specialinterval.value) || 60);
        nextSpecialDelay = rollSpecialDelay();
      }
      if (props.specialjitter) {
        settings.specialJitter = Math.max(0, Number(props.specialjitter.value) || 0);
        nextSpecialDelay = rollSpecialDelay();
      }
      if (props.showeffects) settings.showEffects = Boolean(props.showeffects.value);
      if (props.showparticles) settings.showParticles = Boolean(props.showparticles.value);
      if (voiceMgr) {
        const vp = {};
        if (props.voicelang) vp.lang = props.voicelang.value;
        if (props.voicevolume) vp.volume = Number(props.voicevolume.value) / 100;
        if (props.showsubtitle) vp.showSubtitle = Boolean(props.showsubtitle.value);
        if (props.idlevoiceenabled) vp.idleEnabled = Boolean(props.idlevoiceenabled.value);
        if (props.idlevoiceinterval) vp.idleInterval = Number(props.idlevoiceinterval.value);
        if (props.idlevoicejitter) vp.idleJitter = Number(props.idlevoicejitter.value);
        if (props.birthday !== undefined) vp.birthday = props.birthday.value;
        if (props.anniversary !== undefined) vp.anniversary = props.anniversary.value;
        if (props.newyear !== undefined) vp.newyear = props.newyear.value;
        if (Object.keys(vp).length) voiceMgr.updateSettings(vp);
      }
      applyAllSettings();
      syncAntialias();
    },
    applyGeneralProperties(props) {
      if (props.fps != null) {
        settings.fpsLimit = Math.max(0, Number(props.fps) || 0);
      }
    },
    setPaused(isPaused) {
      settings.paused = Boolean(isPaused);
      if (voiceMgr) voiceMgr.setPaused(settings.paused);
    },
  };

  engine.onAnimComplete = function () {
    const finishedStart = state === 'Start';
    state = 'Idle';
    idleElapsed = 0;
    nextSpecialDelay = rollSpecialDelay();
    if (finishedStart) syncAntialias();
  };

  // Keep the interaction lock independent of each costume's clip names.
  const actionIndex = { Interact: 0, Special: 0 };
  const lipSync = pack.lipSync || null;
  const lipSyncIds = lipSync && lipSync.voiceToActionIds ? Object.values(lipSync.voiceToActionIds) : [];
  let lipSyncFallbackIdx = 0;

  function triggerLipSyncAction(actionId, kind = 'Interact') {
    if (!lipSync || !lipSync.actions || !actionId) return false;
    const seq = lipSync.actions[actionId];
    if (!seq || !engine.startLipSyncSequence) return false;
    const started = engine.startLipSyncSequence(actionId, seq, {
      blendAnimation: lipSync.blendAnimation || null,
      isVoiceActive: () => Boolean(voiceMgr && voiceMgr.isPlaying && voiceMgr.currentCategory !== 'idle'),
      getAudioLevel: () => (voiceMgr && voiceMgr.getAudioLevel ? voiceMgr.getAudioLevel() : -1),
    });
    if (started) {
      state = kind;
      idleElapsed = 0;
    }
    return started;
  }

  function triggerAction(kind) {
    if (!ready || settings.paused || state !== 'Idle') return;
    if (kind === 'Special' && lipSync && lipSync.actions && lipSync.actions.line_sp) {
      if (triggerLipSyncAction('line_sp', 'Special')) return;
    }
    const clips = pack.actions[kind];
    if (!clips.length) return;
    const clip = clips[actionIndex[kind]];
    if (!engine.skeleton || !engine.skeleton.data.findAnimation(clip)) return;
    actionIndex[kind] = (actionIndex[kind] + 1) % clips.length;
    state = kind;
    idleElapsed = 0;
    engine.setAnimation(clip, false);
  }

  if (pack.actions.Interact.length || lipSyncIds.length || voiceMgr) {
    window.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !ready || settings.paused) return;
      if (voiceMgr && voiceMgr.unlockBlockedAudio()) return;
      const voiceBusy = Boolean(voiceMgr && voiceMgr.isPlaying && voiceMgr.currentCategory !== 'idle');
      if (pack.actions.Interact.length || lipSyncIds.length) {
        if (state !== 'Idle' || voiceBusy) return;
        if (settings.clickInteract) {
          if (lipSync && lipSync.voiceToActionIds) {
            const line = voiceMgr ? voiceMgr.onClickInteract() : null;
            const mapped = line && line.id ? lipSync.voiceToActionIds[line.id] : null;
            if (mapped && triggerLipSyncAction(mapped, 'Interact')) return;
            if (!line && lipSyncIds.length) {
              const fallbackId = lipSyncIds[lipSyncFallbackIdx % lipSyncIds.length];
              lipSyncFallbackIdx = (lipSyncFallbackIdx + 1) % lipSyncIds.length;
              if (triggerLipSyncAction(fallbackId, 'Interact')) return;
            }
            triggerAction('Interact');
          } else {
            triggerAction('Interact');
            if (voiceMgr) voiceMgr.onClickInteract();
          }
        } else if (voiceMgr) {
          voiceMgr.onClickInteract();
        }
      } else if (voiceMgr && state !== 'Entrance' && !voiceBusy) {
        voiceMgr.onClickInteract();
      }
    });
    if (voiceMgr) {
      window.addEventListener('keydown', () => {
        if (ready && !settings.paused) voiceMgr.unlockBlockedAudio();
      });
    }
  }

  window.addEventListener('resize', () => {
    applyCamera();
  });

  // Load pack and run custom frame loop with idle->Special timer & FPS limiter
  async function loadScenes() {
    await engine.loadFromPack(pack, Boolean(pack.model.animations.Start));
    if (pack.entrance) {
      // Preload both skeletons on the same WebGL context for a gapless cut.
      entrance = new L2DEngine(canvas, { wallpaper: true });
      await entrance.loadFromPack(pack.entrance, true);
      delete pack.entrance;
    }
  }

  loadScenes().then(() => {
    applyAllSettings();
    // Pre-warm particles smoothly across 1 Idle cycle so wallpaper starts lush immediately
    const idleDur = (pack.model.animations && pack.model.animations.Idle) || 4;
    const warmSec = Math.min(Math.max(idleDur, 4), 10);
    const warmSteps = Math.round(warmSec * 30);
    if (state === 'Idle') {
      for (let i = 0; i < warmSteps; i++) engine.step(1 / 30);
    }
    (entrance || engine).render();

    ready = true;
    syncAntialias();
    let lastTs = performance.now();
    let deadline = lastTs;
    let previousFps = 0;

    function tick(ts) {
      requestAnimationFrame(tick);
      if (settings.paused || document.hidden) {
        deadline = lastTs = ts;
        return;
      }

      const fps = settings.fpsLimit || 30;
      const interval = 1000 / fps;
      if (fps !== previousFps) {
        deadline = lastTs + interval;
        previousFps = fps;
      }
      if (ts + 0.5 < deadline) return;
      // Carry fractional frame time across refreshes without replaying missed frames.
      deadline += interval;
      if (deadline <= ts + 0.5) deadline = ts + interval;
      const elapsed = Math.max(0, (ts - lastTs) / 1000);
      lastTs = ts;
      advanceFrame(Math.min(elapsed, Math.max(0.1, 1 / fps)));
    }

    function advanceFrame(dt) {
      let step = dt * settings.speed;
      if (entrance) {
        // Cut at the authored white transition, before the entrance clip's tail.
        const cut = entrance.modelMeta.end ?? entrance.modelMeta.animations.Start;
        const remaining = cut - entrance.animTime;
        if (step < remaining) {
          entrance.step(step);
          if (voiceMgr) voiceMgr.tickEntrance(entrance.animTime);
          applyCamera();
          entrance.render();
          return;
        }
        step -= remaining;
        entrance.dispose();
        entrance.spineBatcher.dispose();
        entrance.spineShader.dispose();
        entrance = null;
        state = pack.model.animations.Start ? 'Start' : 'Idle';
        if (state === 'Idle') syncAntialias();
      }
      if (state === 'Idle' && pack.actions.Special.length && settings.specialEnabled) {
        idleElapsed += dt;
        if (idleElapsed >= nextSpecialDelay) {
          triggerAction('Special');
        }
      }
      if (voiceMgr) {
        voiceMgr.tickIdle(dt, state === 'Idle');
      }
      engine.step(step);
      engine.render();
    }

    requestAnimationFrame(tick);
  }).catch((err) => {
    console.error('Failed to load Wallpaper Engine L2D pack:', err);
  });
})();

})();
