#!/usr/bin/env python3
"""Build a square letter icon as SVG paths from Alas Black.

The font file is not committed. Point ALAS_FONT at a local copy, or place
Alas-Black.woff2 in the gitignored fonts/ directory (`just fonts-pull`).
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
PAPER = "#f2f0ec"
INK = "#111111"


def font_path() -> Path:
    candidates = [
        os.environ.get("ALAS_FONT"),
        str(ROOT / "fonts" / "Alas-Black.woff2"),
        "/tmp/alas-render/Alas-Black.woff2",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return Path(candidate)
    raise SystemExit(
        "Alas-Black.woff2 not found. Run `just fonts-pull` or set ALAS_FONT. "
        "Do not commit the font file."
    )


def glyph_path(letter: str, size: int, inset: float) -> str:
    font = TTFont(font_path())
    glyph_set = font.getGlyphSet()
    cmap = font.getBestCmap()
    name = cmap.get(ord(letter))
    if name is None:
        raise SystemExit(f"Alas Black has no glyph for {letter!r}")
    glyph = glyph_set[name]
    bounds_pen = BoundsPen(glyph_set)
    glyph.draw(bounds_pen)
    if bounds_pen.bounds is None:
        raise SystemExit(f"empty glyph for {letter!r}")
    x_min, y_min, x_max, y_max = bounds_pen.bounds
    width = x_max - x_min
    height = y_max - y_min
    box = size * (1 - 2 * inset)
    scale = min(box / width, box / height)
    tx = (size - width * scale) / 2 - x_min * scale
    ty = (size + height * scale) / 2 + y_min * scale
    svg_pen = SVGPathPen(glyph_set)
    transform_pen = TransformPen(svg_pen, (scale, 0, 0, -scale, tx, ty))
    glyph.draw(transform_pen)
    return svg_pen.getCommands()


def icon_svg(letter: str, inset: float) -> str:
    path = glyph_path(letter, 512, inset)
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">\n'
        f'  <rect width="512" height="512" fill="{PAPER}"/>\n'
        f'  <path fill="{INK}" d="{path}"/>\n'
        "</svg>\n"
    )


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: letter-icon.py LETTER INSET")
    sys.stdout.write(icon_svg(sys.argv[1], float(sys.argv[2])))


if __name__ == "__main__":
    main()
