/**
 * WebGL particle renderer for layerParticles.json systems.
 * Supports Billboard (view & local), Stretched Billboard, and Mesh render modes,
 * plus custom vertex stream packing (_HGCUSTOMVERTEXSTREAM_ON) and Torappu particle shaders.
 */

import { applyBlendMode, applyCullMode } from './shaderManager.js';
import { qEulerRad, qRotate } from './particleSim.js';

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

export class ParticleRenderer {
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
