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

export function wrapToGL(gl, mode) {
  if (mode === 'clamp') return gl.CLAMP_TO_EDGE;
  if (mode === 'mirror') return gl.MIRRORED_REPEAT;
  return gl.REPEAT;
}

export function isPowerOf2(v) {
  return (v & (v - 1)) === 0;
}

/**
 * Create a WebGLTexture from an ImageBitmap or HTMLImageElement with NPOT-safe wrap handling.
 */
export function createLayerTexture(gl, image, wrap = ['repeat', 'repeat']) {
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

export function createSolidTexture(gl, r, g, b, a) {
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

export function applyBlendMode(gl, blend) {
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

export function applyCullMode(gl, cull, mirrored = false) {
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

export function fract(x) {
  return x - Math.floor(x);
}

export class ShaderManager {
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
