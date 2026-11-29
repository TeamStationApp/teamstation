"""The two kinds of picture a labeler is shown.

A role overlay is one frame at 1280 px wide with every pre-labeled box drawn
and numbered, so the label can be "box 3 is the pitcher". A moment composite
is a grid with a column per angle and a row each for one second before, the
moment, and one second after, each column headed with the angle's letter and
camera, so "the ball went to right field" can be seen and answered with an
angle that is really there.
"""

from __future__ import annotations

from typing import Sequence

from PIL import Image, ImageDraw, ImageFont

from .prelabel import Box

OVERLAY_WIDTH = 1280
COMPOSITE_LONGEST = 1568
COLOURS = {
    "person": (255, 214, 0),
    "sports ball": (255, 64, 64),
    "baseball bat": (64, 200, 255),
    "baseball glove": (160, 255, 120),
}
ROW_NAMES = ("t−1s", "t", "t+1s")


def _font(size: int) -> ImageFont.ImageFont | ImageFont.FreeTypeFont:
    try:
        return ImageFont.truetype("DejaVuSans-Bold.ttf", size)
    except OSError:
        return ImageFont.load_default()


def overlay(image: Image.Image, boxes: Sequence[Box], width: int = OVERLAY_WIDTH) -> Image.Image:
    """The frame scaled to ``width``, each box outlined and numbered from 1."""
    scale = width / image.width
    out = image.convert("RGB").resize((width, round(image.height * scale)))
    draw = ImageDraw.Draw(out)
    font = _font(18)
    for number, box in enumerate(boxes, start=1):
        colour = COLOURS[box.cls]
        x1, y1, x2, y2 = (round(v * scale) for v in (box.x1, box.y1, box.x2, box.y2))
        draw.rectangle((x1, y1, x2, y2), outline=colour, width=2)
        label = str(number)
        left, top, right, bottom = draw.textbbox((0, 0), label, font=font)
        tag_y = max(0, y1 - (bottom - top) - 4)
        draw.rectangle((x1, tag_y, x1 + right - left + 6, tag_y + bottom - top + 4), fill=colour)
        draw.text((x1 + 3, tag_y + 2 - top), label, fill=(0, 0, 0), font=font)
    return out


def composite(
    rows: Sequence[Sequence[Image.Image]],
    headers: Sequence[str],
    longest: int = COMPOSITE_LONGEST,
) -> Image.Image:
    """``rows[r][c]`` is row r (before, at, after) of angle c."""
    columns = len(headers)
    if columns == 0 or any(len(row) != columns for row in rows):
        raise ValueError("every row needs one picture per angle")
    header_h, label_w = 28, 54
    tile_w = (longest - label_w) // columns
    aspect = rows[0][0].height / rows[0][0].width
    tile_h = round(tile_w * aspect)
    out = Image.new("RGB", (label_w + tile_w * columns, header_h + tile_h * len(rows)), (16, 16, 16))
    draw = ImageDraw.Draw(out)
    font = _font(16)
    for c, header in enumerate(headers):
        draw.text((label_w + c * tile_w + 8, 5), header, fill=(255, 255, 255), font=font)
    for r, row in enumerate(rows):
        y = header_h + r * tile_h
        draw.text((6, y + tile_h // 2 - 9), ROW_NAMES[r] if r < len(ROW_NAMES) else str(r), fill=(200, 200, 200), font=font)
        for c, picture in enumerate(row):
            out.paste(picture.convert("RGB").resize((tile_w - 2, tile_h - 2)), (label_w + c * tile_w + 1, y + 1))
    return out


def angle_headers(slots: Sequence[str]) -> list[str]:
    """``A · first``, ``B · third``, … — the letters a moment label answers with."""
    return [f"{chr(ord('A') + i)} · {slot}" for i, slot in enumerate(slots)]
