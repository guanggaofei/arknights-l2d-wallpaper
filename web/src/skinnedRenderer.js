/**
 * 3D Orthographic SkinnedMesh renderer for unpacked Unity SkinnedMeshRenderers
 * (e.g., char_2025_shu_nlc_1's animated waterwheel behind Shu).
 *
 * Uses GPU single-bone skinning (up to 8 bones) + depth buffer self-occlusion
 * + Unity CW front-face culling, matching Unity's orthographic L2D camera.
 */

import { applyBlendMode } from './shaderManager.js';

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

export class SkinnedMeshRenderer {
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
