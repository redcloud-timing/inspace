"""Render the inspace wordmark app icons.

The application icon is the lowercase wordmark "inspace" set in Segoe UI Black
on a teal gradient rounded tile.  Running this script regenerates every icon
asset from one source:

  resources/app-icon-rounded.png        rounded tile, transparent corners
  resources/app-icon.png                square, full-bleed
  resources/app-icon-rounded.ico        multi-size Windows icon (rounded)
  resources/app-icon.ico                multi-size Windows icon (square)
  src/renderer/assets/app-icon.png      copy of the square artwork
  src/renderer/assets/app-icon-transparent.png
                                        wordmark only, transparent background,
                                        used in the light title bar

Requirements: Python 3 with Pillow (`pip install pillow`) and the Windows
Segoe UI Black font (%WINDIR%/Fonts/seguibl.ttf).  Usage:

  python scripts/build-app-icons.py
"""

from __future__ import annotations

import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ICON_SIZE = 512
SUPERSAMPLE = 4
ICO_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]

FONT_PATH = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts" / "seguibl.ttf"
FONT_FALLBACKS = [Path(r"C:\Windows\Fonts\seguibl.ttf"), Path(r"C:\Windows\Fonts\segoeuib.ttf")]

# Brand palette taken from the previous artwork: teal waveform bars, navy outline,
# near-white mint tile.
TEAL_TOP = (26, 170, 160)
TEAL_BOTTOM = (7, 118, 130)
WHITE = (255, 255, 255, 255)
TITLE_TEAL = (9, 150, 146, 255)
TITLE_NAVY = (16, 51, 71, 255)

WORDMARK = "inspace"
TRACKING_RATIO = -0.02
TILE_RADIUS_RATIO = 0.22
WORDMARK_WIDTH_RATIO = 0.80
WORDMARK_NUDGE_RATIO = 0.005
TRANSPARENT_WIDTH = 640


def resolve_font() -> Path:
    for candidate in [FONT_PATH, *FONT_FALLBACKS]:
        if candidate.exists():
            return candidate
    raise SystemExit(
        f"Segoe UI Black font not found. Expected {FONT_PATH} "
        "(Windows 10/11 ships it); set WINDIR if Windows is installed elsewhere."
    )


def text_width(font: ImageFont.FreeTypeFont, text: str, tracking: float) -> float:
    return sum(font.getlength(ch) + tracking for ch in text) - tracking


def draw_wordmark(draw: ImageDraw.ImageDraw, x: float, baseline: float, font_size: int,
                  font_path: Path, colors: list[tuple[int, int, int, int]], tracking: float) -> None:
    """Draw "in" + "space" glyph by glyph so the two tones share one advance."""
    font = ImageFont.truetype(str(font_path), font_size)
    cursor = x
    for segment, color in zip(("in", "space"), colors):
        for ch in segment:
            draw.text((cursor, baseline), ch, font=font, fill=color, anchor="ls")
            cursor += font.getlength(ch) + tracking


def fade_line(y: int, height: int) -> tuple[int, int, int, int]:
    t = y / (height - 1)
    return tuple(int(round(TEAL_TOP[i] + (TEAL_BOTTOM[i] - TEAL_TOP[i]) * t)) for i in range(3)) + (255,)


def render_tile(rounded: bool, size: int = ICON_SIZE) -> Image.Image:
    S = size * SUPERSAMPLE
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gradient = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(gradient)
    for y in range(S):
        gd.line([(0, y), (S, y)], fill=fade_line(y, S))

    if rounded:
        mask = Image.new("L", (S, S), 0)
        md = ImageDraw.Draw(mask)
        md.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * TILE_RADIUS_RATIO), fill=255)
        img.paste(gradient, (0, 0), mask)
    else:
        img.paste(gradient, (0, 0))

    font_path = resolve_font()
    probe = ImageFont.truetype(str(font_path), 200)
    target_w = S * WORDMARK_WIDTH_RATIO
    raw_w = text_width(probe, WORDMARK, 200 * TRACKING_RATIO)
    font_size = int(round(200 * target_w / raw_w))
    font = ImageFont.truetype(str(font_path), font_size)
    tracking = font_size * TRACKING_RATIO
    total_w = text_width(font, WORDMARK, tracking)
    x0 = (S - total_w) / 2

    scratch = ImageDraw.Draw(Image.new("RGBA", (8, 8)))
    bbox = scratch.textbbox((0, 0), WORDMARK, font=font, anchor="ls")
    ink_top, ink_bottom = bbox[1], bbox[3]
    baseline = (S - (ink_bottom - ink_top)) / 2 - ink_top - S * WORDMARK_NUDGE_RATIO

    draw_wordmark(ImageDraw.Draw(img), x0, baseline, font_size, font_path, [WHITE, WHITE], tracking)
    return img.resize((size, size), Image.LANCZOS)


def render_transparent_wordmark(width: int = TRANSPARENT_WIDTH) -> Image.Image:
    S = width * SUPERSAMPLE
    font_path = resolve_font()
    probe = ImageFont.truetype(str(font_path), 200)
    raw_w = text_width(probe, WORDMARK, 200 * TRACKING_RATIO)
    font_size = int(round(200 * (S * 0.94) / raw_w))
    font = ImageFont.truetype(str(font_path), font_size)
    tracking = font_size * TRACKING_RATIO
    total_w = text_width(font, WORDMARK, tracking)
    scratch = ImageDraw.Draw(Image.new("RGBA", (8, 8)))
    bbox = scratch.textbbox((0, 0), WORDMARK, font=font, anchor="ls")
    pad_x = int(total_w * 0.02)
    pad_y = int(font_size * 0.10)
    W = int(total_w + 2 * pad_x)
    H = int((bbox[3] - bbox[1]) + 2 * pad_y)
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw_wordmark(ImageDraw.Draw(img), pad_x, pad_y - bbox[1], font_size, font_path, [TITLE_TEAL, TITLE_NAVY], tracking)
    return img.resize((width, int(round(H * width / W))), Image.LANCZOS)


def main() -> None:
    rounded = render_tile(rounded=True)
    square = render_tile(rounded=False)
    transparent = render_transparent_wordmark()

    assets = ROOT / "resources"
    renderer_assets = ROOT / "src" / "renderer" / "assets"
    rounded.save(assets / "app-icon-rounded.png")
    square.save(assets / "app-icon.png")
    rounded.save(assets / "app-icon-rounded.ico", format="ICO", sizes=ICO_SIZES)
    square.save(assets / "app-icon.ico", format="ICO", sizes=ICO_SIZES)
    square.save(renderer_assets / "app-icon.png")
    transparent.save(renderer_assets / "app-icon-transparent.png")
    print("rounded icon  :", rounded.size, "alpha corners:", rounded.getpixel((0, 0))[3])
    print("square icon   :", square.size, "alpha corner:", square.getpixel((0, 0))[3])
    print("transparent   :", transparent.size)
    for name in ("app-icon-rounded.ico", "app-icon.ico"):
        with Image.open(assets / name) as ico:
            print(f"{name:22s}", sorted(ico.ico.sizes()))


if __name__ == "__main__":
    main()
