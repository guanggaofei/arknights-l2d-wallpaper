#!/usr/bin/env python3
"""
Download and unpack the 12 omitted background TV screen layers (BG_Screen_1..12)
for Arknights char_2014_nian_cfa_1 (char_2014_nian@cfa#1) from the official
Hypergryph CN CDN.

These 12 nodes use Torappu/Particles/RGBsplit on a single static Unity Quad
(maxNumParticles=1, z=5.0, sortingOrder -133..-43) and are therefore omitted by
the upstream arkpedia exporter. Their textures live directly inside the same
dynchars bundle (arts/dynchars/char_2014_nian_cfa#1.ab).

This script extracts all 12 textures as lossless WebP files and mounts them as
plain alpha layers into assets/char_2014_nian_cfa_1/layers.json in sortingOrder.
Re-running is idempotent.
"""

import argparse
import gc
import hashlib
import io
import json
import os
import urllib.request
import zipfile
from pathlib import Path

gc.disable()

import lz4.block
import UnityPy
from UnityPy.enums import CompressionFlags
from UnityPy.helpers import CompressionHelper

ROOT = Path(__file__).resolve().parent.parent
ASSET_DIR = ROOT / "assets" / "char_2014_nian_cfa_1"
VERSION_URL = "https://ak-conf.hypergryph.com/config/prod/official/Android/version"
CDN_BASE = "https://ak.hycdn.cn/assetbundle/official/Android/assets"
BUNDLE_NAME = "arts/dynchars/char_2014_nian_cfa#1.ab"
USER_AGENT = "UnityPlayer/2021.3"
UNIT_SCALE = 100.0  # Unity units -> Spine skeleton units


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


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def download_bundle() -> bytes:
    ver = json.loads(fetch(VERSION_URL).decode("utf-8"))
    res_ver = ver["resVersion"]
    print(f"CN resVersion: {res_ver}")
    hul = json.loads(fetch(f"{CDN_BASE}/{res_ver}/hot_update_list.json").decode("utf-8"))
    if not any(x["name"] == BUNDLE_NAME for x in hul["abInfos"]):
        raise RuntimeError(f"Bundle not found in hot_update_list: {BUNDLE_NAME}")
    dat_name = BUNDLE_NAME[:-3].replace("/", "_").replace("#", "__") + ".dat"
    print(f"Downloading {dat_name} ...")
    dat_bytes = fetch(f"{CDN_BASE}/{res_ver}/{dat_name}")
    with zipfile.ZipFile(io.BytesIO(dat_bytes)) as zf:
        return zf.read(zf.namelist()[0])


def mat_mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def quat_to_mat(q):
    x, y, z, w = q.x, q.y, q.z, q.w
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0.0],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0.0],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]


def world_mat(tr_pid, tr_data):
    chain = []
    cur = tr_pid
    while cur and cur in tr_data:
        chain.append(tr_data[cur])
        cur = tr_data[cur].m_Father.path_id if tr_data[cur].m_Father else 0
    m = [[1.0 if i == j else 0.0 for j in range(4)] for i in range(4)]
    for d in reversed(chain):
        t = [[1.0 if i == j else 0.0 for j in range(4)] for i in range(4)]
        t[0][3], t[1][3], t[2][3] = d.m_LocalPosition.x, d.m_LocalPosition.y, d.m_LocalPosition.z
        r = quat_to_mat(d.m_LocalRotation)
        s = [
            [d.m_LocalScale.x, 0.0, 0.0, 0.0],
            [0.0, d.m_LocalScale.y, 0.0, 0.0],
            [0.0, 0.0, d.m_LocalScale.z, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ]
        m = mat_mul(m, mat_mul(t, mat_mul(r, s)))
    return m


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_rgb_split_shader(mat, flip_y: bool):
    sp = mat.m_SavedProperties
    flts = {k: float(v) for k, v in sp.m_Floats}
    cols = {k: v for k, v in sp.m_Colors}
    oR = cols.get("_OffsetR")
    oG = cols.get("_OffsetG")
    oB = cols.get("_OffsetB")
    return {
        "family": "rgbSplit",
        "amount": round(flts.get("_Amount", 0.039), 5),
        "splitBase": round(flts.get("_SplitBase", 0.24), 5),
        "splitFreq": round(flts.get("_SplitFrequency", 1.0), 5),
        "splitIntensity": round(flts.get("_SplitIntensity", 0.34), 5),
        "splitRandom": round(flts.get("_SplitRandom", 0.64), 5),
        "offsetR": [round(float(oR.r), 4), round(float(oR.g), 4)] if oR else [1.0, 0.0],
        "offsetG": [round(float(oG.r), 4), round(float(oG.g), 4)] if oG else [0.0, 0.0],
        "offsetB": [round(float(oB.r), 4), round(float(oB.g), 4)] if oB else [-1.0, 0.0],
        "flipY": flip_y,
    }


def main():
    parser = argparse.ArgumentParser(description="Extract BG_Screen_1..12 for char_2014_nian_cfa_1")
    parser.add_argument("--bundle", type=Path, help="Optional local .ab file to reuse")
    args = parser.parse_args()

    if not ASSET_DIR.exists():
        raise FileNotFoundError(f"Asset dir not found: {ASSET_DIR}")

    if args.bundle:
        print(f"Loading local bundle: {args.bundle}")
        env = UnityPy.load(str(args.bundle))
    else:
        env = UnityPy.load(download_bundle())

    go_name, tr_data, mats, texs, ps_map, psr_map = {}, {}, {}, {}, {}, {}
    for obj in env.objects:
        t = obj.type.name
        if t == "GameObject":
            go_name[obj.path_id] = obj.read().m_Name
        elif t == "Transform":
            tr_data[obj.path_id] = obj.read()
        elif t == "Material":
            mats[obj.path_id] = obj.read()
        elif t == "Texture2D":
            texs[obj.path_id] = obj.read()
        elif t == "ParticleSystem":
            ps_map[obj.path_id] = obj.read()
        elif t == "ParticleSystemRenderer":
            psr_map[obj.path_id] = obj.read()

    tr_to_go = {p: d.m_GameObject.path_id for p, d in tr_data.items()}
    go_to_tr = {v: k for k, v in tr_to_go.items()}
    go_to_ps = {d.m_GameObject.path_id: d for d in ps_map.values()}

    def full_path(tr_pid):
        parts = []
        cur = tr_pid
        while cur and cur in tr_data:
            parts.append(go_name.get(tr_to_go[cur], "?"))
            cur = tr_data[cur].m_Father.path_id if tr_data[cur].m_Father else 0
        return "/".join(reversed(parts))

    screens = []
    for psr in psr_map.values():
        g_pid = psr.m_GameObject.path_id
        tr_pid = go_to_tr.get(g_pid)
        if tr_pid is None:
            continue
        fp = full_path(tr_pid)
        if "BG_Screen_" not in fp or not fp.endswith("/02"):
            continue
        name = fp.split("/")[2]  # e.g. BG_Screen_4
        idx = int(name.split("_")[-1])
        wm = world_mat(tr_pid, tr_data)
        ps = go_to_ps[g_pid]
        im = ps.InitialModule
        mat = mats[psr.m_Materials[0].path_id]
        tex_ptr = next(v.m_Texture for k, v in mat.m_SavedProperties.m_TexEnvs if k == "_MainTex")
        td = texs[tex_ptr.path_id]

        # Compute exact quad corners in Spine skeleton units
        cx = wm[0][3] * UNIT_SCALE
        cy = wm[1][3] * UNIT_SCALE
        half_w = im.startSize.scalar * wm[0][0] * 0.5 * UNIT_SCALE
        half_h = im.startSize.scalar * wm[1][1] * 0.5 * UNIT_SCALE
        verts = [
            round(cx - half_w, 2), round(cy - half_h, 2),
            round(cx + half_w, 2), round(cy - half_h, 2),
            round(cx - half_w, 2), round(cy + half_h, 2),
            round(cx + half_w, 2), round(cy + half_h, 2),
        ]

        # Save lossless WebP texture
        out_name = f"bg_screen_{idx}.webp"
        out_path = ASSET_DIR / out_name
        td.image.convert("RGBA").save(out_path, "WEBP", lossless=True, method=6)
        raw = out_path.read_bytes()

        # Read material tint so background screens do not overpower foreground
        main_col = next(
            (v for k, v in mat.m_SavedProperties.m_Colors if k == "_MainColor"),
            None,
        )
        if main_col is not None:
            tint = [
                round(min(1.0, float(main_col.r) * 1.4), 4),
                round(min(1.0, float(main_col.g) * 1.4), 4),
                round(min(1.0, float(main_col.b) * 1.4), 4),
                round(min(1.0, float(main_col.a)), 4),
            ]
        else:
            tint = [0.74, 0.74, 0.74, 1.0]

        screens.append({
            "idx": idx,
            "name": name,
            "sortingOrder": psr.m_SortingOrder,
            "vertices": verts,
            "color": tint,
            "shader": read_rgb_split_shader(mat, flip_y=False),
            "file": out_name,
            "width": td.m_Width,
            "height": td.m_Height,
            "bytes": len(raw),
            "sha256": sha256_bytes(raw),
        })

    if len(screens) != 12:
        raise RuntimeError(f"Expected 12 BG_Screen layers, found {len(screens)}")

    # Sort back-to-front by Unity sortingOrder (tie-break by idx)
    screens.sort(key=lambda s: (s["sortingOrder"], s["idx"]))

    layers_path = ASSET_DIR / "layers.json"
    layers_data = json.loads(layers_path.read_text("utf-8"))

    # Idempotency: remove previously mounted BG_Screen textures and draw entries
    old_bg_indices = {
        i for i, t in enumerate(layers_data.get("textures", []))
        if t.get("file", "").startswith("bg_screen_")
    }
    if old_bg_indices:
        # Rebuild textures & remap layer texture indices for non-BG entries
        remap = {}
        new_texs = []
        for i, t in enumerate(layers_data["textures"]):
            if i in old_bg_indices:
                continue
            remap[i] = len(new_texs)
            new_texs.append(t)
        layers_data["textures"] = new_texs
        new_draw = []
        for item in layers_data.get("draw", []):
            if "layer" in item and item["layer"].get("name", "").startswith("BG_Screen_"):
                continue
            if "layer" in item and item["layer"].get("texture") in remap:
                item["layer"]["texture"] = remap[item["layer"]["texture"]]
            new_draw.append(item)
        layers_data["draw"] = new_draw

    # Append new textures & prepend layer draw entries behind existing particles/character
    new_entries = []
    for s in screens:
        tex_idx = len(layers_data["textures"])
        layers_data["textures"].append({
            "file": s["file"],
            "width": s["width"],
            "height": s["height"],
            "wrap": ["clamp", "clamp"],
            "opaque": [0.0, 0.0, 1.0, 1.0],
            "bytes": s["bytes"],
            "sha256": s["sha256"],
        })
        new_entries.append({
            "layer": {
                "name": s["name"],
                "blend": "alpha",
                "texture": tex_idx,
                "color": s["color"],
                "vertices": s["vertices"],
                "uvs": [0.0, 1.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.0],
                "colors": None,
                "triangles": [0, 3, 1, 3, 0, 2],
                "follow": None,
                "animation": None,
                "scroll": None,
                "only": None,
                "delay": 0.0,
                "approximated": None,
                "shader": s["shader"],
            }
        })
        print(f"  mounted {s['name']:12s} so={s['sortingOrder']:4d} tex={tex_idx:2d} {s['file']} ({s['width']}x{s['height']}, {s['bytes']} B) [rgbSplit]")

    layers_data["draw"] = new_entries + layers_data["draw"]

    # --- Also extract Special Only movie01..11 dynamic RGBsplit particles ---
    particles_path = ASSET_DIR / "layerParticles.json"
    p_data = json.loads(particles_path.read_text("utf-8"))

    # Idempotency: strip previously appended movie01..11 systems, materials, and draw refs
    old_movie_sys = {
        i for i, sys_item in enumerate(p_data.get("systems", []))
        if "/movie/movie" in sys_item.get("name", "")
    }
    if old_movie_sys:
        p_data["systems"] = [
            s for i, s in enumerate(p_data["systems"]) if i not in old_movie_sys
        ]
        p_data["materials"] = [
            m for m in p_data.get("materials", [])
            if not m.get("name", "").startswith("__nian_movie_")
        ]
        p_data["textures"] = [
            t for t in p_data.get("textures", [])
            if not t.get("file", "").startswith("bg_screen_")
        ]
        cleaned_draw = []
        for item in layers_data["draw"]:
            if "particles" in item:
                kept = [idx for idx in item["particles"] if idx not in old_movie_sys]
                if kept:
                    item["particles"] = kept
                    cleaned_draw.append(item)
            else:
                cleaned_draw.append(item)
        layers_data["draw"] = cleaned_draw

    # Map BG_Screen tex name -> particle texture index (reuse extracted bg_screen_*.webp)
    bg_tex_by_name = {}
    for s in screens:
        t_idx = len(p_data["textures"])
        p_data["textures"].append({
            "file": s["file"],
            "width": s["width"],
            "height": s["height"],
            "wrap": ["clamp", "clamp"],
            "bytes": s["bytes"],
            "sha256": s["sha256"],
        })
        bg_tex_by_name[s["name"]] = t_idx

    movie_sys_indices = []
    movie_psrs = []
    for psr in psr_map.values():
        g_pid = psr.m_GameObject.path_id
        tr_pid = go_to_tr.get(g_pid)
        if tr_pid is None:
            continue
        fp = full_path(tr_pid)
        if "/movie/movie" in fp:
            movie_psrs.append((fp.split("/")[-1], tr_pid, psr))
    movie_psrs.sort(key=lambda x: x[0])

    for m_name, tr_pid, psr in movie_psrs:
        g_pid = psr.m_GameObject.path_id
        ps = go_to_ps[g_pid]
        im = ps.InitialModule
        em = ps.EmissionModule
        wm = world_mat(tr_pid, tr_data)
        mat = mats[psr.m_Materials[0].path_id]
        tex_ptr = next(v.m_Texture for k, v in mat.m_SavedProperties.m_TexEnvs if k == "_MainTex")
        td = texs[tex_ptr.path_id]
        p_tex_idx = bg_tex_by_name.get(td.m_Name)
        if p_tex_idx is None:
            continue

        mat_idx = len(p_data["materials"])
        p_data["materials"].append({
            "name": f"__nian_movie_{m_name}",
            "texture": p_tex_idx,
            "blend": "alpha",
            "cull": 0,
            "color": [0.75, 0.75, 0.75, 1.0],
            "shader": read_rgb_split_shader(mat, flip_y=True),
        })

        sys_idx = len(p_data["systems"])
        p_data["systems"].append({
            "name": f"Special Only Effects/char_2014_nian_cfa#1_Special_01(Clone)/static_offset/fixed/movie/{m_name}",
            "requires": [],
            "only": "Special",
            "delay": 0.0,
            "active": True,
            "follow": None,
            "child": False,
            "clock": {
                "duration": round(float(ps.lengthInSec), 4),
                "loop": bool(ps.looping),
                "startDelay": round(float(ps.startDelay.scalar), 4),
                "maxAlive": int(im.maxNumParticles),
            },
            "emission": {
                "rate": round(float(em.rateOverTime.scalar), 4),
            },
            "start": {
                "lifetime": round(float(im.startLifetime.scalar), 4),
                "speed": round(float(im.startSpeed.scalar), 4),
                "size": round(float(im.startSize.scalar), 4),
            },
            "shape": {
                "type": "cone",
                "radius": 0.01,
                "arc": 360,
                "angle": 25,
                "rot": [0, 0, 0],
            },
            "render": {
                "mode": "billboard",
                "pivot": [0, 0, 0],
                "maxSize": 10,
            },
            "material": mat_idx,
            "emitter": {
                "matrix": [
                    round(float(wm[0][0]), 6), round(float(wm[0][1]), 6), round(float(wm[0][2]), 6), round(float(wm[0][3]), 6),
                    round(float(wm[1][0]), 6), round(float(wm[1][1]), 6), round(float(wm[1][2]), 6), round(float(wm[1][3]), 6),
                    round(float(wm[2][0]), 6), round(float(wm[2][1]), 6), round(float(wm[2][2]), 6), round(float(wm[2][3]), 6),
                ],
                "rotation": [0, 0, 0, 1],
                "scale": [1, 1, 1],
            },
        })
        movie_sys_indices.append(sys_idx)
        print(f"  mounted Special particle {m_name:8s} sys={sys_idx} mat={mat_idx} tex={td.m_Name} [rgbSplit]")

    if movie_sys_indices:
        layers_data["draw"].append({"particles": movie_sys_indices})

    p_bytes = (json.dumps(p_data, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    particles_path.write_bytes(p_bytes)
    layers_data["particles"]["bytes"] = len(p_bytes)
    layers_data["particles"]["sha256"] = sha256_bytes(p_bytes)
    layers_bytes = (json.dumps(layers_data, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    layers_path.write_bytes(layers_bytes)

    # Keep model.json layers metadata consistent
    model_path = ASSET_DIR / "model.json"
    model_data = json.loads(model_path.read_text("utf-8"))
    model_data["layers"]["bytes"] = len(layers_bytes)
    model_data["layers"]["sha256"] = sha256_bytes(layers_bytes)
    model_path.write_text(json.dumps(model_data, ensure_ascii=False, indent=2) + "\n", "utf-8")

    print(f"Updated {layers_path} and {model_path} with 12 BG_Screen layers.")
    os._exit(0)


if __name__ == "__main__":
    main()
