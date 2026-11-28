#!/usr/bin/env python3
"""Generate Windows multi-res assets/icon.ico, optional macOS assets/icon.icns,
and 6 Mifan 192x192 notification status icons under assets/pic/notify-*.png."""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
LOGO_PATH = ASSETS / "logo.png"
ICO_PATH = ASSETS / "icon.ico"
ICNS_PATH = ASSETS / "icon.icns"
TRAY_1X_PATH = ASSETS / "trayTemplate.png"
TRAY_2X_PATH = ASSETS / "trayTemplate@2x.png"
PIC_DIR = ASSETS / "pic"

NOTIFY_BADGES = [
    ("notify-done.png", (46, 160, 67, 255), "check"),
    ("notify-error.png", (218, 54, 51, 255), "bang"),
    ("notify-approval.png", (217, 119, 6, 255), "clock"),
    ("notify-question.png", (37, 99, 235, 255), "question"),
    ("notify-truncated.png", (234, 88, 12, 255), "dots"),
    ("notify-test.png", (107, 114, 128, 255), "star"),
]


def build_ico() -> None:
    logo = Image.open(LOGO_PATH).convert("RGBA")
    sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    logo.save(ICO_PATH, format="ICO", sizes=sizes)
    print(f"OK icon.ico -> {ICO_PATH} ({ICO_PATH.stat().st_size} bytes)")


def build_icns() -> None:
    if sys.platform != "darwin" or not shutil.which("iconutil"):
        return
    hi = 1024
    logo = Image.open(LOGO_PATH).convert("RGBA").resize((840, 840), Image.Resampling.LANCZOS)
    shadow_alpha = logo.getchannel("A").point(lambda v: int(v * 0.28))
    shadow = Image.new("RGBA", logo.size, (20, 15, 10, 0))
    shadow.putalpha(shadow_alpha)
    bg = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    offset = (hi - 840) // 2
    bg.paste(shadow, (offset, offset + 14), shadow)
    bg = bg.filter(ImageFilter.GaussianBlur(radius=18))
    master = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    master = Image.alpha_composite(master, bg)
    master.paste(logo, (offset, offset - 4), logo)

    iconset = ROOT / "scratch_MifanPet.iconset"
    if iconset.exists():
        shutil.rmtree(iconset)
    iconset.mkdir(parents=True)
    try:
        entries = [
            ("icon_16x16.png", 16),
            ("icon_16x16@2x.png", 32),
            ("icon_32x32.png", 32),
            ("icon_32x32@2x.png", 64),
            ("icon_128x128.png", 128),
            ("icon_128x128@2x.png", 256),
            ("icon_256x256.png", 256),
            ("icon_256x256@2x.png", 512),
            ("icon_512x512.png", 512),
            ("icon_512x512@2x.png", 1024),
        ]
        for fname, sz in entries:
            master.resize((sz, sz), Image.Resampling.LANCZOS).save(iconset / fname, optimize=True)
        subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(ICNS_PATH)], check=True)
        print(f"OK icon.icns -> {ICNS_PATH} ({ICNS_PATH.stat().st_size} bytes)")
    finally:
        if iconset.exists():
            shutil.rmtree(iconset)


def build_notify_badges() -> None:
    PIC_DIR.mkdir(parents=True, exist_ok=True)
    base = Image.open(LOGO_PATH).convert("RGBA").resize((172, 172), Image.Resampling.LANCZOS)
    for fname, color, kind in NOTIFY_BADGES:
        # Render supersampled 384x384 -> 192x192 for crisp vectors
        hi = 384
        canvas = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
        cat = base.resize((340, 340), Image.Resampling.LANCZOS)
        canvas.paste(cat, (12, 18), cat)

        d = ImageDraw.Draw(canvas)
        cx, cy, r = 304, 304, 62
        d.ellipse((cx - r - 6, cy - r - 6, cx + r + 6, cy + r + 6), fill=(255, 255, 255, 255))
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=color)
        w = (255, 255, 255, 255)
        if kind == "check":
            d.line([(cx - 28, cy + 2), (cx - 8, cy + 24), (cx + 30, cy - 22)], fill=w, width=12, joint="curve")
        elif kind == "bang":
            d.line([(cx, cy - 28), (cx, cy + 10)], fill=w, width=12)
            d.ellipse((cx - 7, cy + 20, cx + 7, cy + 34), fill=w)
        elif kind == "clock":
            d.ellipse((cx - 28, cy - 28, cx + 28, cy + 28), outline=w, width=8)
            d.line([(cx, cy - 16), (cx, cy + 2), (cx + 16, cy + 10)], fill=w, width=8, joint="curve")
        elif kind == "question":
            d.arc((cx - 18, cy - 28, cx + 18, cy + 4), start=190, end=20, fill=w, width=10)
            d.line([(cx, cy + 2), (cx, cy + 12)], fill=w, width=10)
            d.ellipse((cx - 6, cy + 20, cx + 6, cy + 32), fill=w)
        elif kind == "dots":
            for dx in (-22, 0, 22):
                d.ellipse((cx + dx - 6, cy - 6, cx + dx + 6, cy + 6), fill=w)
        elif kind == "star":
            d.line([(cx - 24, cy), (cx + 24, cy)], fill=w, width=10)
            d.line([(cx, cy - 24), (cx, cy + 24)], fill=w, width=10)

        out = canvas.resize((192, 192), Image.Resampling.LANCZOS)
        dst = PIC_DIR / fname
        out.save(dst, optimize=True)
    print(f"OK generated {len(NOTIFY_BADGES)} Mifan notify badges in {PIC_DIR}")


def build_tray_template() -> None:
    """Generate 18x18 & 36x36 monochrome black+alpha cat-head silhouette for macOS menu bar."""
    hi = 288
    mask = Image.new("L", (hi, hi), 0)
    d = ImageDraw.Draw(mask)

    # Plump cat head silhouette
    d.ellipse((32, 86, 256, 258), fill=255)
    # Rounded cat ears flowing smoothly from cheeks
    d.polygon([(38, 168), (54, 42), (126, 98)], fill=255)
    d.polygon([(250, 168), (234, 42), (162, 98)], fill=255)
    d.ellipse((46, 36, 68, 58), fill=255)
    d.ellipse((220, 36, 242, 58), fill=255)

    # Carve out bold negative-space features so it stays unmistakable even at 18x18
    # Eyes (large round-oval)
    d.ellipse((78, 134, 118, 178), fill=0)
    d.ellipse((170, 134, 210, 178), fill=0)
    # Cute cat nose / mouth accent
    d.polygon([(130, 186), (158, 186), (144, 204)], fill=0)
    # Minimal crisp whisker notches cut cleanly on left/right cheeks
    d.line([(24, 176), (62, 182)], fill=0, width=13)
    d.line([(26, 206), (64, 200)], fill=0, width=13)
    d.line([(264, 176), (226, 182)], fill=0, width=13)
    d.line([(262, 206), (224, 200)], fill=0, width=13)

    black_rgb = Image.new("RGB", (hi, hi), (0, 0, 0))
    rgba_hi = Image.merge("RGBA", (*black_rgb.split(), mask))
    rgba_2x = rgba_hi.resize((36, 36), Image.Resampling.LANCZOS)
    rgba_1x = rgba_hi.resize((18, 18), Image.Resampling.LANCZOS)
    rgba_2x.save(TRAY_2X_PATH, optimize=True)
    rgba_1x.save(TRAY_1X_PATH, optimize=True)
    print(f"OK tray templates -> {TRAY_1X_PATH} (18x18), {TRAY_2X_PATH} (36x36)")


def main() -> int:
    if not LOGO_PATH.exists():
        raise FileNotFoundError(f"Missing {LOGO_PATH}")
    build_ico()
    if "--icns" in sys.argv:
        build_icns()
    build_tray_template()
    build_notify_badges()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
