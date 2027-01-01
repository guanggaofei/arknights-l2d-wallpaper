#!/usr/bin/env python3
"""
Extract selected Arknights operator voice lines & subtitles for a dynamic L2D model.

Included voice categories:
  - talk:        CN_002 .. CN_009 (all 8 talk lines, triggered on screen click)
  - idle:        CN_010 (idle line, triggered on an independent random timer)
  - greeting:    CN_042 (triggered on initial load if no special entrance, and on resume from paused)
  - newyear:     CN_038 (triggered on configured New Year MM-DD, default 01-01)
  - birthday:    CN_043 (triggered on configured birthday MM-DD)
  - anniversary: CN_044 (triggered on configured anniversary MM-DD)
  - entrance:    linked automatically if model.json has entrance.audio (e.g. char_1001_amiya2_sale_16)

Sources:
  - Subtitles & metadata: Kengxxiao/ArknightsGameData zh_CN charword_table.json & character_table.json
  - Base audio (CN_002..CN_010): Official CN CDN audio/sound_beta_2/voice*/*.ab (UnityPy + LZ4AK -> MP3)
  - Extra festival audio (CN_043, CN_044) & fallback: torappu.prts.wiki MP3 mirror

Usage:
  .venv/bin/python scripts/extract-voices.py char_2025_shu_nlc_1
"""

import argparse
import gc
import io
import json
import os
import re
import subprocess
import tempfile
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

gc.disable()

import imageio_ffmpeg
import lz4.block
import UnityPy
from UnityPy.enums import CompressionFlags
from UnityPy.helpers import CompressionHelper

ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = ROOT / "assets"
CACHE_DIR = Path("/tmp/arknights_voice_cache")

VERSION_URL = "https://ak-conf.hypergryph.com/config/prod/official/Android/version"
CDN_BASE = "https://ak.hycdn.cn/assetbundle/official/Android/assets"
CHARWORD_URL = "https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel/charword_table.json"
CHARTABLE_URL = "https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel/character_table.json"
PRTS_AUDIO_BASE = "https://torappu.prts.wiki/assets/audio"
USER_AGENT = "UnityPlayer/2021.3"

VOICE_CATEGORIES = {
    "talk": ["CN_002", "CN_003", "CN_004", "CN_005", "CN_006", "CN_007", "CN_008", "CN_009"],
    "idle": ["CN_010"],
    "greeting": ["CN_042"],
    "newyear": ["CN_038"],
    "birthday": ["CN_043"],
    "anniversary": ["CN_044"],
}
ALL_VOICE_IDS = [vid for vids in VOICE_CATEGORIES.values() for vid in vids]

LANG_CONFIG = [
    ("cn", "CN_MANDARIN", "中文（普通话）", "voice_cn"),
    ("jp", "JP", "日语", "voice"),
    ("en", "EN", "英语", "voice_en"),
    ("kr", "KR", "韩语", "voice_kr"),
    ("topolect", "CN_TOPOLECT", "中文（方言）", "voice_custom"),
    ("ita", "ITA", "意大利语", "voice_custom"),
    ("spa", "SPA", "西班牙语", "voice_custom"),
    ("ger", "GER", "德语", "voice_custom"),
    ("fre", "FRE", "法语", "voice_custom"),
    ("rus", "RUS", "俄语", "voice_custom"),
    ("linkage", "LINKAGE", "联动语音", "voice_custom"),
]


def decompress_lz4ak(data: bytes, uncompressed_size: int) -> bytes:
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


def fetch_cached(url: str, cache_path: Path, ua: str = USER_AGENT) -> bytes:
    if cache_path.exists() and cache_path.stat().st_size > 0:
        return cache_path.read_bytes()
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": ua})
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = resp.read()
            cache_path.write_bytes(data)
            return data
        except Exception as e:
            if attempt == 2:
                res = subprocess.run(
                    ["curl", "-fsSL", "--retry", "3", "--max-time", "180", "-A", ua, "-o", str(cache_path), url],
                    capture_output=True,
                )
                if res.returncode == 0 and cache_path.exists() and cache_path.stat().st_size > 0:
                    return cache_path.read_bytes()
                if cache_path.exists() and cache_path.stat().st_size == 0:
                    cache_path.unlink()
                raise e
    raise RuntimeError(f"Failed to fetch {url}")


def ab_to_dat(ab_name: str) -> str:
    base = os.path.splitext(ab_name)[0]
    return base.replace("/", "_").replace("#", "__") + ".dat"


def get_audio_duration(ffmpeg_exe: str, audio_path: Path) -> float:
    res = subprocess.run([ffmpeg_exe, "-i", str(audio_path)], capture_output=True, text=True)
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+\.\d+)", res.stderr)
    if m:
        return round(int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)), 2)
    return 0.0


def wav_bytes_to_mp3(ffmpeg_exe: str, wav_bytes: bytes, out_mp3: Path):
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp.write(wav_bytes)
        tmp_path = tmp.name
    try:
        subprocess.run(
            [
                ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error",
                "-i", tmp_path,
                "-c:a", "libmp3lame", "-b:a", "96k", "-ac", "1", "-ar", "44100",
                str(out_mp3),
            ],
            check=True,
        )
    finally:
        os.unlink(tmp_path)


def download_and_unpack_voice_ab(res_ver: str, ab_name: str, wanted_ids: set[str]) -> dict[str, bytes]:
    dat_name = ab_to_dat(ab_name)
    url = f"{CDN_BASE}/{res_ver}/{dat_name}"
    ab_cache = CACHE_DIR / "ab" / ab_name
    if not ab_cache.exists():
        print(f"  Downloading CDN bundle {ab_name} ...")
        dat_bytes = fetch_cached(url, CACHE_DIR / "dat" / dat_name)
        ab_cache.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(io.BytesIO(dat_bytes)) as zf:
            zf.extractall(CACHE_DIR / "ab")
    env = UnityPy.load(str(ab_cache))
    result = {}
    for obj in env.objects:
        if obj.type.name == "AudioClip":
            clip = obj.read()
            name = clip.m_Name.upper()
            if name in wanted_ids:
                for _sname, sbytes in clip.samples.items():
                    result[name] = sbytes
                    break
    return result


def fetch_prts_mp3(audio_dir: str, word_key_lower: str, voice_id: str, out_mp3: Path) -> bool:
    prts_key = word_key_lower.replace("#", "__")
    url = f"{PRTS_AUDIO_BASE}/{audio_dir}/{prts_key}/{voice_id.lower()}.mp3"
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
            out_mp3.write_bytes(data)
            return True
        except urllib.error.HTTPError as e:
            if e.code == 404:
                print(f"  [warn] PRTS 404 for {url}")
                return False
            if attempt == 2:
                print(f"  [warn] PRTS fetch failed for {url}: {e}")
        except Exception as e:
            if attempt == 2:
                # Fallback to curl in case urllib hits TLS/HTTP2 EOF through a proxy
                res = subprocess.run(
                    ["curl", "-fsSL", "--max-time", "30", "-A", "Mozilla/5.0", "-o", str(out_mp3), url],
                    capture_output=True,
                )
                if res.returncode == 0 and out_mp3.exists() and out_mp3.stat().st_size > 0:
                    return True
                if out_mp3.exists() and out_mp3.stat().st_size == 0:
                    out_mp3.unlink()
                print(f"  [warn] PRTS fetch failed for {url}: {e}")
    return False


def extract_voices(slug: str, langs_filter: list[str] | None = None, force: bool = False):
    asset_dir = ASSETS_DIR / slug
    model_path = asset_dir / "model.json"
    if not model_path.exists():
        raise FileNotFoundError(f"Missing {model_path}")
    model = json.loads(model_path.read_text("utf-8"))
    skin_id = model["skinId"]  # e.g. char_2025_shu@nlc#1
    char_id = skin_id.split("@")[0].split("#")[0]  # e.g. char_2025_shu
    skin_word_key = skin_id.split("^")[0].replace("@", "_")  # e.g. char_1001_amiya2_sale#16

    ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()

    # Load game tables
    print("Loading charword_table.json & character_table.json ...")
    charword = json.loads(fetch_cached(CHARWORD_URL, CACHE_DIR / "charword_table.json", "Mozilla/5.0").decode("utf-8"))
    chartable = json.loads(fetch_cached(CHARTABLE_URL, CACHE_DIR / "character_table.json", "Mozilla/5.0").decode("utf-8"))

    voice_lang_dict = charword.get("voiceLangDict", {})
    # Prefer skin-specific voiceLangDict entry if it exists (e.g. char_1001_amiya2_sale#16), else char_id
    lang_root_key = skin_word_key if skin_word_key in voice_lang_dict else char_id
    lang_root_obj = voice_lang_dict.get(lang_root_key, {})
    lang_entry = lang_root_obj.get("dict", {})
    char_words = charword.get("charWords", {})

    base_char_id = lang_root_obj.get("charId") or char_id
    char_info = chartable.get(char_id) or chartable.get(base_char_id) or {}
    char_name_cn = char_info.get("name", base_char_id)
    char_appellation = char_info.get("appellation", "").upper()

    has_entrance = bool(model.get("entrance"))
    categories = dict(VOICE_CATEGORIES)
    if has_entrance:
        # Skins with a dedicated entrance animation play CN_011 (干员报到) at entrance.voiceAt over entrance.mp3 SFX
        categories["entrance"] = ["CN_011"]
    wanted_voice_ids = {vid for vids in categories.values() for vid in vids}

    # Index charWords by (wordKey, voiceId)
    words_by_key = {}
    for w in char_words.values():
        if isinstance(w, dict) and w.get("wordKey"):
            words_by_key[(w["wordKey"], w["voiceId"])] = w

    # Fetch CDN hot_update_list for base voice bundles
    ver_info = json.loads(fetch_cached(VERSION_URL, CACHE_DIR / "version.json").decode("utf-8"))
    res_ver = ver_info["resVersion"]
    hot_list = json.loads(
        fetch_cached(f"{CDN_BASE}/{res_ver}/hot_update_list.json", CACHE_DIR / f"hot_update_list_{res_ver}.json").decode("utf-8")
    )
    ab_names = [x["name"] for x in hot_list.get("abInfos", [])]

    voices_dir = asset_dir / "voices"
    voices_dir.mkdir(parents=True, exist_ok=True)

    available_langs = []
    lines_out = {}
    written_mp3s: set[Path] = set()

    # Build ordered language plan: known languages first, then any future custom voiceLangType automatically
    known_types = {lt for _, lt, _, _ in LANG_CONFIG}
    lang_type_dict = charword.get("voiceLangTypeDict", {})
    lang_plan = list(LANG_CONFIG)
    for lang_type in lang_entry:
        if lang_type not in known_types:
            meta = lang_type_dict.get(lang_type, {})
            label = meta.get("name") or lang_type
            lang_plan.append((lang_type.lower(), lang_type, label, "voice_custom"))

    for lang_code, lang_type, lang_label, cdn_dir in lang_plan:
        if langs_filter and lang_code not in langs_filter:
            continue
        if lang_type not in lang_entry:
            continue
        info = lang_entry[lang_type]
        word_key = info["wordkey"]  # e.g. char_2025_shu or char_2025_shu_CN_TOPOLECT
        cv_name = " / ".join(info.get("cvName") or [])
        word_key_lower = word_key.lower()

        print(f"\nExtracting language [{lang_code}] {lang_label} (wordKey={word_key}, CV={cv_name}) ...")

        # Find matching CDN voice bundle (lazy download only if some base clip is missing or force=True)
        bundle_prefix = f"audio/sound_beta_2/{cdn_dir}/{word_key_lower}."
        ab_match = next((n for n in ab_names if n.startswith(bundle_prefix)), None)
        unpacked_wavs = {}
        ab_loaded = False

        lang_lines = {}
        for cat, vids in categories.items():
            cat_items = []
            for vid in vids:
                w = words_by_key.get((word_key, vid)) or words_by_key.get((char_id, vid))
                if not w:
                    continue
                rel_file = f"voices/{lang_code}/{vid}.mp3"
                out_mp3 = asset_dir / rel_file
                ok = False
                if not force and out_mp3.exists() and out_mp3.stat().st_size > 0:
                    ok = True
                else:
                    if not ab_loaded and ab_match:
                        ab_loaded = True
                        unpacked_wavs = download_and_unpack_voice_ab(res_ver, ab_match, wanted_voice_ids)
                        print(f"  Unpacked {len(unpacked_wavs)} base clips from official CDN ({ab_match})")
                    if vid in unpacked_wavs:
                        wav_bytes_to_mp3(ffmpeg_exe, unpacked_wavs[vid], out_mp3)
                        ok = True
                    else:
                        # Festival/extra voices (CN_038, CN_042, CN_043, CN_044) or fallback
                        ok = fetch_prts_mp3(cdn_dir, word_key_lower, vid, out_mp3)
                if not ok:
                    continue
                written_mp3s.add(out_mp3.resolve())
                dur = get_audio_duration(ffmpeg_exe, out_mp3)
                cat_items.append({
                    "id": vid,
                    "title": w["voiceTitle"],
                    "text": w["voiceText"].replace("{@nickname}", "博士"),
                    "file": rel_file,
                    "duration": dur,
                    "bytes": out_mp3.stat().st_size,
                })
                print(f"    {cat:11s} {vid} ({w['voiceTitle']}) -> {rel_file} ({dur:.2f}s, {out_mp3.stat().st_size:,} B)")
            lang_lines[cat] = cat_items

        available_langs.append({
            "code": lang_code,
            "type": lang_type,
            "label": lang_label,
            "cv": cv_name,
        })
        lines_out[lang_code] = lang_lines

    # Link entrance soundtrack (e.g. entrance.mp3) & voiceAt offset for models with a separate entrance scene
    entrance_info = None
    if has_entrance:
        ent_audio = model["entrance"].get("audio")
        entrance_info = {
            "sfx": ent_audio["file"] if ent_audio else None,
            "voiceAt": model["entrance"].get("voiceAt", 0.0) or 0.0,
            "duration": ent_audio.get("duration", 0.0) if ent_audio else 0.0,
        }

    doc = {
        "schemaVersion": 1,
        "charId": char_id,
        "skinId": skin_id,
        "speaker": char_name_cn,
        "appellation": char_appellation,
        "defaultLang": available_langs[0]["code"] if available_langs else "cn",
        "languages": available_langs,
        "lines": lines_out,
        "entrance": entrance_info,
    }

    # Prune stale MP3 files (e.g. removed languages or voice IDs) and empty subdirs
    removed_mp3s = 0
    for mp3 in list(voices_dir.rglob("*.mp3")):
        if mp3.resolve() not in written_mp3s:
            mp3.unlink()
            removed_mp3s += 1
    for sub in sorted((p for p in voices_dir.rglob("*") if p.is_dir()), reverse=True):
        try:
            sub.rmdir()
        except OSError:
            pass
    if removed_mp3s:
        print(f"  Cleaned {removed_mp3s} stale MP3 file(s) from {voices_dir}")

    out_json = voices_dir / "voices.json"
    out_json.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total_bytes = sum(p.stat().st_size for p in voices_dir.rglob("*.mp3"))
    print(f"\nWrote {out_json} ({len(available_langs)} languages, total MP3 size: {total_bytes / 1024 / 1024:.2f} MB)")


def main():
    parser = argparse.ArgumentParser(description="Extract Arknights operator voices & subtitles")
    parser.add_argument("slug", help="Model slug in assets/, e.g. char_2025_shu_nlc_1")
    parser.add_argument("--langs", nargs="+", default=None, help="Language codes to extract (default: auto-detect all available languages)")
    parser.add_argument("--force", action="store_true", help="Re-extract and overwrite existing MP3 files")
    args = parser.parse_args()
    extract_voices(args.slug, args.langs, force=args.force)
    os._exit(0)


if __name__ == "__main__":
    main()
