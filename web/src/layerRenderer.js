/**
 * Mesh layer renderer for layers.json (plain layers, effect layers, tilted layers).
 * Handles BoneFollower placement, Mecanim timelines + animation states, integrated UV offsets,
 * and shader overrides.
 */

import { applyBlendMode, applyCullMode } from './shaderManager.js';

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
export function evalBoneFollower2D(follow, skeleton) {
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

export class LayerRenderer {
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
