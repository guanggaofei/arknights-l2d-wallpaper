#!/usr/bin/env python3
"""
Download and unpack the missing 3D SkinnedMeshRenderer waterwheel for
Arknights char_2025_shu_nlc_1 (char_2025_shu@nlc#1) from the official Hypergryph CN CDN.

Workflow:
  1. Query CN version endpoint -> resVersion
  2. Fetch hot_update_list.json from https://ak.hycdn.cn/assetbundle/official/Android/assets/{resVersion}/
  3. Download arts_dynchars_char_2025_shu_nlc__1.dat (ZIP) -> extract arts/dynchars/char_2025_shu_nlc#1.ab
  4. Patch UnityPy with Arknights LZ4AK custom block decompression (CompressionFlags.LZHAM slot)
  5. Unpack Waterwheel_01 / Waterwheel_02 / Waterwheel_03 SkinnedMeshRenderers, textures,
     bone hierarchy (S_Dummy_01 / S_Dummy_02), bind poses, and S_Waterwheel_01 AnimationClip
  6. Write assets/char_2025_shu_nlc_1/skinnedMeshes.json + waterwheel_01..03.webp
     and register {"skinned": [0, 1, 2]} in assets/char_2025_shu_nlc_1/layers.json.
"""

import argparse
import gc
import hashlib
import io
import json
import os
import struct
import urllib.request
import zipfile
import zlib
from pathlib import Path

# UnityPy 1.26 has a known C-extension refcount crash during GC/finalization on some bundles.
gc.disable()

import lz4.block
import UnityPy
from UnityPy.enums import CompressionFlags
from UnityPy.helpers import CompressionHelper

ROOT = Path(__file__).resolve().parent.parent
ASSET_DIR = ROOT / "assets" / "char_2025_shu_nlc_1"
VERSION_URL = "https://ak-conf.hypergryph.com/config/prod/official/Android/version"
CDN_BASE = "https://ak.hycdn.cn/assetbundle/official/Android/assets"
BUNDLE_NAME = "arts/dynchars/char_2025_shu_nlc#1.ab"
USER_AGENT = "UnityPlayer/2021.3"


def decompress_lz4ak(data: bytes, uncompressed_size: int) -> bytes:
    """Decompress Arknights v2.5.04+ custom LZ4AK block data."""
    buf = bytearray(data)
    ip = 0
    end = len(buf)
    while ip < end:
        token = buf[ip]
        lit_len = token & 0x0F
        match_len = (token >> 4) & 0x0F
        buf[ip] = (lit_len << 4) | match_len
        ip += 1
        if lit_len == 15:
            while ip < end:
                b = buf[ip]
                ip += 1
                lit_len += b
                if b != 255:
                    break
        ip += lit_len
        if ip >= end:
            break
        # Big-endian match offset -> standard LZ4 little-endian
        buf[ip], buf[ip + 1] = buf[ip + 1], buf[ip]
        ip += 2
        if match_len == 15:
            while ip < end:
                b = buf[ip]
                ip += 1
                match_len += b
                if b != 255:
                    break
    return lz4.block.decompress(bytes(buf), uncompressed_size=uncompressed_size)


CompressionHelper.DECOMPRESSION_MAP[CompressionFlags.LZHAM] = decompress_lz4ak


def http_get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def ab_to_dat_name(ab_name: str) -> str:
    base = os.path.splitext(ab_name)[0]
    return base.replace("/", "_").replace("#", "__") + ".dat"


def download_bundle(cache_dir: Path) -> Path:
    cache_dir.mkdir(parents=True, exist_ok=True)
    ab_path = cache_dir / BUNDLE_NAME
    if ab_path.exists():
        print(f"Using cached bundle: {ab_path}")
        return ab_path

    ver_info = json.loads(http_get(VERSION_URL).decode("utf-8"))
    res_ver = ver_info["resVersion"]
    print(f"Official CN resVersion: {res_ver}")

    dat_name = ab_to_dat_name(BUNDLE_NAME)
    dat_url = f"{CDN_BASE}/{res_ver}/{dat_name}"
    print(f"Downloading {dat_url} ...")
    dat_bytes = http_get(dat_url)
    print(f"Downloaded {len(dat_bytes):,} bytes")

    with zipfile.ZipFile(io.BytesIO(dat_bytes)) as zf:
        zf.extractall(cache_dir)
    if not ab_path.exists():
        raise FileNotFoundError(f"Expected {ab_path} inside {dat_name}")
    return ab_path


def mat4_mul(a, b):
    return [
        [sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)]
        for i in range(4)
    ]


def mat4_from_trs(pos, rot, scale):
    x, y, z, w = rot["x"], rot["y"], rot["z"], rot["w"]
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    sx, sy, sz = scale["x"], scale["y"], scale["z"]
    return [
        [(1 - 2 * (yy + zz)) * sx, 2 * (xy - wz) * sy, 2 * (xz + wy) * sz, pos["x"]],
        [2 * (xy + wz) * sx, (1 - 2 * (xx + zz)) * sy, 2 * (yz - wx) * sz, pos["y"]],
        [2 * (xz - wy) * sx, 2 * (yz + wx) * sy, (1 - 2 * (xx + yy)) * sz, pos["z"]],
        [0.0, 0.0, 0.0, 1.0],
    ]


def mat4_to_col_major(m):
    return [round(m[r][c], 7) for c in range(4) for r in range(4)]


def bindpose_to_mat4(bp):
    return [
        [bp["e00"], bp["e01"], bp["e02"], bp["e03"]],
        [bp["e10"], bp["e11"], bp["e12"], bp["e13"]],
        [bp["e20"], bp["e21"], bp["e22"], bp["e23"]],
        [bp["e30"], bp["e31"], bp["e32"], bp["e33"]],
    ]


def crc32_u32(text: str) -> int:
    return zlib.crc32(text.encode("utf-8")) & 0xFFFFFFFF


def decode_streamed_clip(clip_tree):
    """Extract linear end values at t = stopTime for each StreamedClip curve."""
    mc = clip_tree["m_MuscleClip"]
    duration = float(mc["m_StopTime"])
    sc = mc["m_Clip"]["data"]["m_StreamedClip"]
    raw = sc["data"]
    bdata = struct.pack(f"<{len(raw)}I", *raw)
    pos = 0
    frames = []
    while pos < len(bdata):
        t_val, count = struct.unpack_from("<fI", bdata, pos)
        pos += 8
        keys = {}
        for _ in range(count):
            idx, c0, c1, c2, c3 = struct.unpack_from("<Iffff", bdata, pos)
            pos += 20
            keys[idx] = (c0, c1, c2, c3)
        frames.append((t_val, keys))
    # First finite frame >= 0 and last finite frame <= duration + 1e-3
    finite = [(t, k) for (t, k) in frames if -1e6 < t < 1e6]
    start_vals = {idx: k[3] for idx, k in finite[0][1].items()}
    end_vals = {idx: k[3] for idx, k in finite[-1][1].items()}
    return duration, start_vals, end_vals


def parse_mesh_geometry(mesh_tree):
    vdata = mesh_tree["m_VertexData"]
    vcount = vdata["m_VertexCount"]
    raw = bytes(vdata["m_DataSize"])
    channels = vdata["m_Channels"]
    fmt_size = {0: 4, 1: 2, 2: 1, 3: 1, 4: 2, 5: 2, 6: 1, 7: 1, 8: 2, 9: 2, 10: 4, 11: 4}
    streams = {}
    for ch in channels:
        dim = ch["dimension"] & 0xF
        if dim == 0:
            continue
        s = ch["stream"]
        streams[s] = max(streams.get(s, 0), ch["offset"] + dim * fmt_size[ch["format"]])
    offsets = {}
    off = 0
    for s in sorted(streams):
        offsets[s] = off
        off = (off + vcount * streams[s] + 15) & ~15

    pos_ch = channels[0]
    uv_ch = channels[4]
    bone_ch = channels[13]

    positions = []
    uvs = []
    bone_indices = []

    for vi in range(vcount):
        p_off = offsets[pos_ch["stream"]] + vi * streams[pos_ch["stream"]] + pos_ch["offset"]
        px, py, pz = struct.unpack_from("<fff", raw, p_off)
        positions.extend([round(px, 5), round(py, 5), round(pz, 5)])

        u_off = offsets[uv_ch["stream"]] + vi * streams[uv_ch["stream"]] + uv_ch["offset"]
        if uv_ch["format"] == 0:
            u, v = struct.unpack_from("<ff", raw, u_off)
        else:
            u, v = struct.unpack_from("<ee", raw, u_off)
        uvs.extend([round(float(u), 5), round(float(v), 5)])

        b_off = offsets[bone_ch["stream"]] + vi * streams[bone_ch["stream"]] + bone_ch["offset"]
        (bidx,) = struct.unpack_from("<I", raw, b_off)
        bone_indices.append(int(bidx))

    idx_bytes = bytes(mesh_tree["m_IndexBuffer"])
    triangles = list(struct.unpack(f"<{len(idx_bytes) // 2}H", idx_bytes))
    return positions, uvs, bone_indices, triangles


def extract(ab_path: Path, out_dir: Path):
    env = UnityPy.load(str(ab_path))
    by_id = {o.path_id: o for o in env.objects}

    # Find root prefab transform (dyn_illust_char_2025_shu_nlc#1)
    root_tr_id = None
    animator_tr_id = None
    for o in env.objects:
        if o.type.name == "GameObject":
            t = o.read_typetree()
            if t["m_Name"] == "dyn_illust_char_2025_shu_nlc#1":
                for c in t["m_Component"]:
                    co = by_id.get(c["component"]["m_PathID"])
                    if co and co.type.name == "Transform":
                        root_tr_id = co.path_id
        elif o.type.name == "Animator":
            t = o.read_typetree()
            go_t = by_id[t["m_GameObject"]["m_PathID"]].read_typetree()
            if go_t["m_Name"] == "S_Waterwheel_01":
                for c in go_t["m_Component"]:
                    co = by_id.get(c["component"]["m_PathID"])
                    if co and co.type.name == "Transform":
                        animator_tr_id = co.path_id

    if root_tr_id is None or animator_tr_id is None:
        raise RuntimeError("Could not locate root prefab or S_Waterwheel_01 Animator in bundle.")

    # Compute world matrix of S_Waterwheel_01 relative to Spine root (in Unity units; * 100 for skeleton units)
    chain = []
    cur = animator_tr_id
    while cur and cur != root_tr_id:
        t = by_id[cur].read_typetree()
        chain.append(mat4_from_trs(t["m_LocalPosition"], t["m_LocalRotation"], t["m_LocalScale"]))
        cur = t["m_Father"]["m_PathID"]
    rig_mat = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    for m in reversed(chain):
        rig_mat = mat4_mul(rig_mat, m)

    # Extract S_Waterwheel_01 AnimationClip
    clip_obj = next(
        o for o in env.objects
        if o.type.name == "AnimationClip" and o.read_typetree().get("m_Name") == "S_Waterwheel_01"
    )
    clip_tree = clip_obj.read_typetree()
    duration, start_vals, end_vals = decode_streamed_clip(clip_tree)
    bindings = clip_tree["m_ClipBindingConstant"]["genericBindings"]

    # Map animated curves:
    # curve 0..2: S_Dummy_01/S_Dummy_02 EulerAngles (attribute 4, typeID 4)
    # curve 3: S_Waterwheel_01/Waterwheel_02 _MainTex_ST.z
    # curve 4: S_Waterwheel_01/Waterwheel_03 _MainTex_ST.z
    st_z_attr = (2 << 28) | (crc32_u32("_MainTex_ST") & 0x0FFFFFFF)
    bone_rot_deg_per_sec = [0.0, 0.0, 0.0]
    mesh_uv_scroll = {}
    curve_cursor = 0
    for b in bindings:
        if b["typeID"] == 4 and b["attribute"] == 4:
            # 3 Euler curves
            for axis in range(3):
                delta = end_vals.get(curve_cursor + axis, 0.0) - start_vals.get(curve_cursor + axis, 0.0)
                bone_rot_deg_per_sec[axis] = delta / duration
            curve_cursor += 3
        elif b["typeID"] == 137 and b["attribute"] == st_z_attr:
            delta = end_vals.get(curve_cursor, 0.0) - start_vals.get(curve_cursor, 0.0)
            mesh_uv_scroll[b["path"]] = [delta / duration, 0.0]
            curve_cursor += 1

    # Gather bone transforms under S_Waterwheel_01: S_Dummy_01 (parent=-1) and S_Dummy_02 (parent=0)
    anim_tr = by_id[animator_tr_id].read_typetree()
    dummy1_id = next(
        ch["m_PathID"] for ch in anim_tr["m_Children"]
        if by_id[by_id[ch["m_PathID"]].read_typetree()["m_GameObject"]["m_PathID"]].read_typetree()["m_Name"] == "S_Dummy_01"
    )
    dummy1_tr = by_id[dummy1_id].read_typetree()
    dummy2_id = next(
        ch["m_PathID"] for ch in dummy1_tr["m_Children"]
        if by_id[by_id[ch["m_PathID"]].read_typetree()["m_GameObject"]["m_PathID"]].read_typetree()["m_Name"] == "S_Dummy_02"
    )
    dummy2_tr = by_id[dummy2_id].read_typetree()

    bone_id_to_rig_idx = {dummy1_id: 0, dummy2_id: 1}
    rig_bones = [
        {
            "name": "S_Dummy_01",
            "parent": -1,
            "pos": [dummy1_tr["m_LocalPosition"]["x"], dummy1_tr["m_LocalPosition"]["y"], dummy1_tr["m_LocalPosition"]["z"]],
            "rot": [dummy1_tr["m_LocalRotation"]["x"], dummy1_tr["m_LocalRotation"]["y"], dummy1_tr["m_LocalRotation"]["z"], dummy1_tr["m_LocalRotation"]["w"]],
            "scale": [dummy1_tr["m_LocalScale"]["x"], dummy1_tr["m_LocalScale"]["y"], dummy1_tr["m_LocalScale"]["z"]],
            "eulerDegPerSec": [0.0, 0.0, 0.0],
        },
        {
            "name": "S_Dummy_02",
            "parent": 0,
            "pos": [dummy2_tr["m_LocalPosition"]["x"], dummy2_tr["m_LocalPosition"]["y"], dummy2_tr["m_LocalPosition"]["z"]],
            "rot": [dummy2_tr["m_LocalRotation"]["x"], dummy2_tr["m_LocalRotation"]["y"], dummy2_tr["m_LocalRotation"]["z"], dummy2_tr["m_LocalRotation"]["w"]],
            "scale": [dummy2_tr["m_LocalScale"]["x"], dummy2_tr["m_LocalScale"]["y"], dummy2_tr["m_LocalScale"]["z"]],
            "eulerDegPerSec": [round(v, 6) for v in bone_rot_deg_per_sec],
        },
    ]

    # Collect SkinnedMeshRenderers sorted by (renderQueue, name)
    smrs = []
    for o in env.objects:
        if o.type.name == "SkinnedMeshRenderer":
            t = o.read_typetree()
            go_name = by_id[t["m_GameObject"]["m_PathID"]].read_typetree()["m_Name"]
            mat_t = by_id[t["m_Materials"][0]["m_PathID"]].read_typetree()
            rq = mat_t.get("m_CustomRenderQueue", -1)
            eff_rq = rq if rq >= 0 else 3000
            smrs.append((eff_rq, go_name, t, mat_t))
    smrs.sort(key=lambda x: (x[0], x[1]))

    textures_out = []
    meshes_out = []

    for idx, (eff_rq, go_name, smr_t, mat_t) in enumerate(smrs):
        sp = mat_t["m_SavedProperties"]
        tex_envs = dict(sp.get("m_TexEnvs", []))
        floats = dict(sp.get("m_Floats", []))
        colors = dict(sp.get("m_Colors", []))

        main_env = tex_envs["_MainTex"]
        tex_pid = main_env["m_Texture"]["m_PathID"]
        tex_obj = by_id[tex_pid]
        tex_t = tex_obj.read_typetree()
        tex_img = tex_obj.read().image

        webp_name = f"{go_name.lower()}.webp"
        webp_path = out_dir / webp_name
        tex_img.save(webp_path, format="WEBP", lossless=True, quality=100, method=6)
        webp_bytes = webp_path.read_bytes()
        wrap_map = {0: "repeat", 1: "clamp", 2: "mirror"}
        ts = tex_t.get("m_TextureSettings", {})
        textures_out.append({
            "file": webp_name,
            "sourceName": tex_t["m_Name"],
            "width": tex_img.width,
            "height": tex_img.height,
            "wrap": [wrap_map.get(ts.get("m_WrapU", 0), "repeat"), wrap_map.get(ts.get("m_WrapV", 0), "repeat")],
            "bytes": len(webp_bytes),
            "sha256": hashlib.sha256(webp_bytes).hexdigest(),
        })

        # Shader properties:
        # Waterwheel_01 / 02 use Torappu/Particles-L2D/Unlit-Outline (_Outline_Width == 0, Cull Back, ZWrite On, ZTest LEqual)
        # Waterwheel_03 uses Torappu/Particles-L2D/AlphaBlend (Cull Off, ZWrite Off, ZTest LEqual)
        is_alpha_blend_overlay = eff_rq >= 3100
        tint = colors.get("_TintColor", {"r": 0.5, "g": 0.5, "b": 0.5, "a": 0.5})
        alpha_mul = floats.get("_Alpha", 1.0) if not is_alpha_blend_overlay else 1.0
        color_rgba = [
            round(tint["r"] * 2.0, 5),
            round(tint["g"] * 2.0, 5),
            round(tint["b"] * 2.0, 5),
            round(tint["a"] * 2.0 * alpha_mul, 5),
        ]
        st = [
            main_env["m_Scale"]["x"],
            main_env["m_Scale"]["y"],
            main_env["m_Offset"]["x"],
            main_env["m_Offset"]["y"],
        ]
        anim_path_hash = crc32_u32(f"S_Waterwheel_01/{go_name}")
        uv_scroll = mesh_uv_scroll.get(anim_path_hash, [0.0, 0.0])

        mesh_t = by_id[smr_t["m_Mesh"]["m_PathID"]].read_typetree()
        positions, uvs, raw_bone_indices, triangles = parse_mesh_geometry(mesh_t)

        # Remap each mesh's local bone array to our shared rig_bones indices + attach per-mesh bindPoses
        local_to_rig = [bone_id_to_rig_idx[b["m_PathID"]] for b in smr_t["m_Bones"]]
        remapped_bones = [local_to_rig[bi] for bi in raw_bone_indices]
        bind_poses = [None, None]
        for local_i, rig_i in enumerate(local_to_rig):
            bind_poses[rig_i] = mat4_to_col_major(bindpose_to_mat4(mesh_t["m_BindPose"][local_i]))

        meshes_out.append({
            "name": go_name,
            "texture": idx,
            "renderQueue": eff_rq,
            "blend": "alpha",
            "cull": 0 if is_alpha_blend_overlay else 2,
            "zWrite": False if is_alpha_blend_overlay else True,
            "zTest": True,
            "color": color_rgba,
            "st": st,
            "uvScroll": [round(uv_scroll[0], 7), round(uv_scroll[1], 7)],
            "bindPoses": bind_poses,
            "vertices": positions,
            "uvs": uvs,
            "bones": remapped_bones,
            "triangles": triangles,
        })
        print(f"Exported {go_name}: {len(positions)//3} verts, {len(triangles)//3} tris, tex={webp_name} ({len(webp_bytes):,} B), uvScroll={uv_scroll}")

    doc = {
        "schemaVersion": 1,
        "source": {
            "bundle": BUNDLE_NAME,
            "rig": "General Effects/char_2025_shu_Idle_wheel_nlc#1(Clone)/static_offset/fixed/S_Waterwheel_01",
            "clip": "S_Waterwheel_01",
            "duration": round(duration, 4),
        },
        "unitScale": 100.0,
        "zRange": [-100.0, 2000.0],
        "rigMatrix": mat4_to_col_major(rig_mat),
        "bones": rig_bones,
        "textures": textures_out,
        "meshes": meshes_out,
    }

    skinned_path = out_dir / "skinnedMeshes.json"
    skinned_bytes = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    skinned_path.write_bytes(skinned_bytes)
    skinned_sha = hashlib.sha256(skinned_bytes).hexdigest()
    print(f"Wrote {skinned_path} ({len(skinned_bytes):,} bytes)")

    # Patch assets/char_2025_shu_nlc_1/layers.json cleanly (idempotent)
    layers_path = out_dir / "layers.json"
    layers_doc = json.loads(layers_path.read_text("utf-8"))
    layers_doc["skinnedMeshes"] = {
        "file": "skinnedMeshes.json",
        "bytes": len(skinned_bytes),
        "sha256": skinned_sha,
        "version": 1,
    }

    # Insert {"skinned": [0, 1, 2]} right after particle 3 (order=-2) and before particles 4,5,6 (order=0, z<=10.84) & part 0 (z=6.0)
    has_skinned_draw = any("skinned" in item for item in layers_doc["draw"])
    if not has_skinned_draw:
        new_draw = []
        inserted = False
        for item in layers_doc["draw"]:
            if not inserted and item.get("particles") == [3, 4, 5, 6]:
                new_draw.append({"particles": [3]})
                new_draw.append({"skinned": [0, 1, 2]})
                new_draw.append({"particles": [4, 5, 6]})
                inserted = True
            else:
                new_draw.append(item)
        if not inserted:
            # Fallback: insert right before {"part": 0}
            new_draw = []
            for item in layers_doc["draw"]:
                if not inserted and item.get("part") == 0:
                    new_draw.append({"skinned": [0, 1, 2]})
                    inserted = True
                new_draw.append(item)
        layers_doc["draw"] = new_draw

    if "omitted" in layers_doc and isinstance(layers_doc["omitted"], dict):
        layers_doc["omitted"]["skinned"] = 0

    layers_path.write_text(json.dumps(layers_doc, separators=(",", ":")), encoding="utf-8")
    print(f"Updated {layers_path}")


def main():
    parser = argparse.ArgumentParser(description="Extract char_2025_shu_nlc_1 3D waterwheel from Arknights CDN")
    parser.add_argument("--bundle", type=Path, default=None, help="Path to local char_2025_shu_nlc#1.ab (skip download)")
    parser.add_argument("--cache", type=Path, default=Path("/tmp/arknights_cdn_cache"), help="Cache dir for downloaded bundles")
    parser.add_argument("--out", type=Path, default=ASSET_DIR, help="Target asset directory")
    args = parser.parse_args()

    ab_path = args.bundle if args.bundle else download_bundle(args.cache)
    extract(ab_path, args.out)
    os._exit(0)


if __name__ == "__main__":
    main()
