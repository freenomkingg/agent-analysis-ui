#!/usr/bin/env python3
"""Generate goofy animal praise reaction GIFs with original cartoon artwork."""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "generated" / "animal-praise-gifs"
FONT_PATH = "/System/Library/Fonts/STHeiti Medium.ttc"
SIZE = 420
SCALE = 2
W = SIZE * SCALE
FRAMES = 32
TAU = math.tau


def s(value: float) -> int:
    return round(value * SCALE)


def pt(x: float, y: float) -> tuple[int, int]:
    return s(x), s(y)


@dataclass(frozen=True)
class Meme:
    filename: str
    animal: str
    kicker: str
    main: str
    bg: tuple[int, int, int]
    accent: tuple[int, int, int]


MEMES = (
    Meme("01-猫猫-牛啊老板.gif", "cat", "牛 啊 老 板", "这也太强了", (34, 28, 70), (255, 211, 65)),
    Meme("02-水豚-我服了.gif", "capybara", "情 绪 稳 定", "实力直接拉满", (39, 91, 82), (255, 180, 67)),
    Meme("03-海豹-鼓掌.gif", "seal", "海 豹 鼓 掌", "这波满分", (23, 78, 120), (103, 233, 255)),
    Meme("04-大鹅-高手.gif", "goose", "高 手", "你是真的高", (106, 43, 69), (255, 238, 87)),
    Meme("05-羊驼-受我一拜.gif", "alpaca", "大 佬", "受我一拜", (102, 61, 30), (255, 116, 95)),
    Meme("06-熊猫-天赋选手.gif", "panda", "懂 了", "天赋型选手", (30, 77, 52), (126, 255, 164)),
)


def ellipse(draw: ImageDraw.ImageDraw, box: tuple[float, float, float, float], **kwargs: object) -> None:
    draw.ellipse(tuple(s(v) for v in box), **kwargs)


def rounded(draw: ImageDraw.ImageDraw, box: tuple[float, float, float, float], radius: float, **kwargs: object) -> None:
    draw.rounded_rectangle(tuple(s(v) for v in box), radius=s(radius), **kwargs)


def line(draw: ImageDraw.ImageDraw, coords: tuple[float, ...], width: float, **kwargs: object) -> None:
    draw.line(tuple(s(v) for v in coords), width=s(width), **kwargs)


def polygon(draw: ImageDraw.ImageDraw, coords: tuple[tuple[float, float], ...], **kwargs: object) -> None:
    draw.polygon(tuple(pt(x, y) for x, y in coords), **kwargs)


def background(draw: ImageDraw.ImageDraw, meme: Meme, phase: float) -> None:
    draw.rectangle((0, 0, W, W), fill=meme.bg)
    cx, cy = 210, 215
    for j in range(28):
        angle = j * TAU / 28 + 0.04 * math.sin(phase)
        inner = 92 + 9 * math.sin(phase * 2 + j)
        outer = 330
        line(
            draw,
            (
                cx + math.cos(angle) * inner,
                cy + math.sin(angle) * inner,
                cx + math.cos(angle) * outer,
                cy + math.sin(angle) * outer,
            ),
            4 if j % 2 else 9,
            fill=(*meme.accent, 72),
        )
    for j in range(12):
        angle = j * TAU / 12 - phase * 0.12
        radius = 175 + 18 * math.sin(phase + j)
        x = cx + math.cos(angle) * radius
        y = cy + math.sin(angle) * radius
        ellipse(draw, (x - 4, y - 4, x + 4, y + 4), fill=(*meme.accent, 170))


def cat(draw: ImageDraw.ImageDraw, phase: float) -> None:
    bob = 5 * math.sin(phase * 2)
    polygon(draw, ((90, 188 + bob), (118, 92 + bob), (174, 152 + bob)), fill=(236, 151, 67), outline=(17, 13, 20), width=s(7))
    polygon(draw, ((246, 152 + bob), (302, 92 + bob), (330, 188 + bob)), fill=(236, 151, 67), outline=(17, 13, 20), width=s(7))
    polygon(draw, ((117, 150 + bob), (126, 112 + bob), (157, 153 + bob)), fill=(255, 111, 121))
    polygon(draw, ((263, 153 + bob), (294, 112 + bob), (303, 150 + bob)), fill=(255, 111, 121))
    ellipse(draw, (86, 128 + bob, 334, 348 + bob), fill=(241, 165, 75), outline=(17, 13, 20), width=s(8))
    ellipse(draw, (116, 176 + bob, 186, 242 + bob), fill=(251, 244, 217), outline=(17, 13, 20), width=s(6))
    ellipse(draw, (234, 176 + bob, 304, 242 + bob), fill=(251, 244, 217), outline=(17, 13, 20), width=s(6))
    pupil = 6 * math.sin(phase * 3)
    ellipse(draw, (143 + pupil, 194 + bob, 160 + pupil, 225 + bob), fill=(12, 10, 16))
    ellipse(draw, (260 + pupil, 194 + bob, 277 + pupil, 225 + bob), fill=(12, 10, 16))
    polygon(draw, ((198, 240 + bob), (222, 240 + bob), (210, 254 + bob)), fill=(242, 91, 103), outline=(17, 13, 20))
    line(draw, (210, 254 + bob, 210, 266 + bob), 5, fill=(17, 13, 20))
    line(draw, (210, 266 + bob, 189, 278 + bob), 5, fill=(17, 13, 20))
    line(draw, (210, 266 + bob, 231, 278 + bob), 5, fill=(17, 13, 20))
    for side in (-1, 1):
        line(draw, (210 + side * 26, 254 + bob, 210 + side * 92, 244 + bob), 4, fill=(17, 13, 20))
        line(draw, (210 + side * 25, 264 + bob, 210 + side * 90, 270 + bob), 4, fill=(17, 13, 20))


def capybara(draw: ImageDraw.ImageDraw, phase: float) -> None:
    bob = 3 * math.sin(phase * 2)
    ellipse(draw, (104, 124 + bob, 160, 176 + bob), fill=(111, 73, 47), outline=(20, 17, 16), width=s(7))
    ellipse(draw, (260, 124 + bob, 316, 176 + bob), fill=(111, 73, 47), outline=(20, 17, 16), width=s(7))
    rounded(draw, (91, 138 + bob, 329, 347 + bob), 86, fill=(147, 96, 58), outline=(20, 17, 16), width=s(8))
    # The iconic orange-on-head makes the deadpan capybara read instantly.
    ellipse(draw, (171, 82 + bob, 249, 143 + bob), fill=(255, 140, 34), outline=(20, 17, 16), width=s(6))
    line(draw, (210, 86 + bob, 218, 69 + bob), 5, fill=(46, 102, 48))
    ellipse(draw, (140, 190 + bob, 175, 222 + bob), fill=(244, 231, 195), outline=(20, 17, 16), width=s(6))
    ellipse(draw, (245, 190 + bob, 280, 222 + bob), fill=(244, 231, 195), outline=(20, 17, 16), width=s(6))
    blink = abs(math.sin(phase)) ** 18
    eye_h = max(2, 10 * (1 - blink))
    ellipse(draw, (153, 202 - eye_h / 2 + bob, 163, 202 + eye_h / 2 + bob), fill=(14, 12, 12))
    ellipse(draw, (257, 202 - eye_h / 2 + bob, 267, 202 + eye_h / 2 + bob), fill=(14, 12, 12))
    rounded(draw, (150, 236 + bob, 270, 309 + bob), 32, fill=(181, 128, 84), outline=(20, 17, 16), width=s(6))
    ellipse(draw, (177, 250 + bob, 197, 267 + bob), fill=(30, 22, 18))
    ellipse(draw, (223, 250 + bob, 243, 267 + bob), fill=(30, 22, 18))
    line(draw, (180, 290 + bob, 240, 290 + bob), 5, fill=(30, 22, 18))


def seal(draw: ImageDraw.ImageDraw, phase: float) -> None:
    bob = 4 * math.sin(phase * 2)
    ellipse(draw, (103, 121 + bob, 317, 342 + bob), fill=(204, 220, 226), outline=(17, 28, 36), width=s(8))
    ellipse(draw, (143, 172 + bob, 186, 218 + bob), fill=(250, 252, 245), outline=(17, 28, 36), width=s(6))
    ellipse(draw, (234, 172 + bob, 277, 218 + bob), fill=(250, 252, 245), outline=(17, 28, 36), width=s(6))
    ellipse(draw, (157, 186 + bob, 173, 207 + bob), fill=(9, 14, 17))
    ellipse(draw, (247, 186 + bob, 263, 207 + bob), fill=(9, 14, 17))
    ellipse(draw, (193, 220 + bob, 227, 246 + bob), fill=(25, 30, 34), outline=(17, 28, 36), width=s(4))
    line(draw, (210, 244 + bob, 210, 258 + bob), 4, fill=(17, 28, 36))
    line(draw, (210, 258 + bob, 190, 267 + bob), 4, fill=(17, 28, 36))
    line(draw, (210, 258 + bob, 230, 267 + bob), 4, fill=(17, 28, 36))
    for side in (-1, 1):
        line(draw, (210 + side * 18, 242 + bob, 210 + side * 88, 232 + bob), 3, fill=(17, 28, 36))
        line(draw, (210 + side * 18, 250 + bob, 210 + side * 91, 256 + bob), 3, fill=(17, 28, 36))
    clap = abs(math.sin(phase * 2))
    left_x = 75 + 45 * clap
    right_x = 345 - 45 * clap
    ellipse(draw, (left_x - 44, 244, left_x + 28, 330), fill=(176, 199, 208), outline=(17, 28, 36), width=s(7))
    ellipse(draw, (right_x - 28, 244, right_x + 44, 330), fill=(176, 199, 208), outline=(17, 28, 36), width=s(7))
    if clap > 0.92:
        for angle in (-1.0, -0.5, 0, 0.5, 1.0):
            line(draw, (210 + math.sin(angle) * 15, 245, 210 + math.sin(angle) * 35, 220 - abs(angle) * 8), 4, fill=(255, 239, 91))


def goose(draw: ImageDraw.ImageDraw, phase: float) -> None:
    sway = 12 * math.sin(phase)
    rounded(draw, (161 + sway, 138, 259 + sway, 357), 45, fill=(248, 246, 226), outline=(18, 18, 20), width=s(8))
    ellipse(draw, (112 + sway, 103, 267 + sway, 230), fill=(250, 248, 231), outline=(18, 18, 20), width=s(8))
    eye_shift = 4 * math.sin(phase * 3)
    ellipse(draw, (169 + sway, 137, 199 + sway, 167), fill=(255, 255, 255), outline=(18, 18, 20), width=s(5))
    ellipse(draw, (181 + sway + eye_shift, 144, 192 + sway + eye_shift, 159), fill=(9, 9, 12))
    beak_open = 11 + 14 * (0.5 + 0.5 * math.sin(phase * 2))
    polygon(draw, ((126 + sway, 169), (55 + sway, 194), (130 + sway, 205)), fill=(255, 153, 33), outline=(18, 18, 20))
    polygon(draw, ((130 + sway, 205), (66 + sway, 207 + beak_open), (142 + sway, 218)), fill=(246, 112, 32), outline=(18, 18, 20))
    line(draw, (205 + sway, 188, 241 + sway, 183), 5, fill=(18, 18, 20))


def alpaca(draw: ImageDraw.ImageDraw, phase: float) -> None:
    lean = 7 * math.sin(phase)
    rounded(draw, (161 + lean, 192, 259 + lean, 365), 38, fill=(232, 207, 164), outline=(26, 20, 19), width=s(8))
    ellipse(draw, (100 + lean, 115, 320 + lean, 283), fill=(238, 218, 181), outline=(26, 20, 19), width=s(8))
    ellipse(draw, (113 + lean, 91, 170 + lean, 174), fill=(221, 190, 146), outline=(26, 20, 19), width=s(7))
    ellipse(draw, (250 + lean, 91, 307 + lean, 174), fill=(221, 190, 146), outline=(26, 20, 19), width=s(7))
    for j in range(7):
        x = 135 + j * 25 + lean
        ellipse(draw, (x - 20, 105 + 7 * (j % 2), x + 22, 153 + 7 * (j % 2)), fill=(250, 233, 197), outline=(26, 20, 19), width=s(4))
    ellipse(draw, (141 + lean, 172, 181 + lean, 214), fill=(255, 250, 225), outline=(26, 20, 19), width=s(6))
    ellipse(draw, (239 + lean, 172, 279 + lean, 214), fill=(255, 250, 225), outline=(26, 20, 19), width=s(6))
    crazy = 6 * math.sin(phase * 3)
    ellipse(draw, (155 + lean + crazy, 184, 168 + lean + crazy, 204), fill=(10, 9, 10))
    ellipse(draw, (253 + lean - crazy, 184, 266 + lean - crazy, 204), fill=(10, 9, 10))
    rounded(draw, (165 + lean, 215, 255 + lean, 272), 26, fill=(211, 170, 124), outline=(26, 20, 19), width=s(6))
    line(draw, (190 + lean, 238, 230 + lean, 238), 5, fill=(26, 20, 19))
    for x in (194, 207, 220):
        rounded(draw, (x + lean, 238, x + 10 + lean, 258), 2, fill=(255, 253, 223), outline=(26, 20, 19), width=s(2))


def panda(draw: ImageDraw.ImageDraw, phase: float) -> None:
    bob = 4 * math.sin(phase * 2)
    ellipse(draw, (92, 100 + bob, 166, 178 + bob), fill=(20, 21, 23), outline=(5, 7, 8), width=s(7))
    ellipse(draw, (254, 100 + bob, 328, 178 + bob), fill=(20, 21, 23), outline=(5, 7, 8), width=s(7))
    ellipse(draw, (89, 121 + bob, 331, 348 + bob), fill=(246, 240, 221), outline=(10, 12, 13), width=s(8))
    ellipse(draw, (116, 169 + bob, 197, 245 + bob), fill=(22, 24, 25))
    ellipse(draw, (223, 169 + bob, 304, 245 + bob), fill=(22, 24, 25))
    orbit = phase * 2
    ellipse(draw, (147 + math.cos(orbit) * 7, 195 + bob + math.sin(orbit) * 7, 163 + math.cos(orbit) * 7, 215 + bob + math.sin(orbit) * 7), fill=(255, 255, 240))
    ellipse(draw, (257 + math.cos(orbit + 1) * 7, 195 + bob + math.sin(orbit + 1) * 7, 273 + math.cos(orbit + 1) * 7, 215 + bob + math.sin(orbit + 1) * 7), fill=(255, 255, 240))
    ellipse(draw, (192, 235 + bob, 228, 263 + bob), fill=(18, 19, 20))
    line(draw, (210, 261 + bob, 210, 274 + bob), 4, fill=(18, 19, 20))
    line(draw, (210, 274 + bob, 188, 282 + bob), 4, fill=(18, 19, 20))
    line(draw, (210, 274 + bob, 232, 282 + bob), 4, fill=(18, 19, 20))


ANIMALS = {"cat": cat, "capybara": capybara, "seal": seal, "goose": goose, "alpaca": alpaca, "panda": panda}


def fit_font(text: str, maximum: int, width: int) -> ImageFont.FreeTypeFont:
    size = maximum
    while size > 20:
        font = ImageFont.truetype(FONT_PATH, size=s(size))
        if font.getbbox(text, stroke_width=s(4))[2] <= s(width):
            return font
        size -= 2
    return ImageFont.truetype(FONT_PATH, size=s(20))


def centered_text(draw: ImageDraw.ImageDraw, text: str, y: float, font: ImageFont.FreeTypeFont, fill: tuple[int, int, int], stroke: int) -> None:
    draw.text(
        (W / 2, s(y)),
        text,
        font=font,
        fill=fill,
        stroke_width=s(stroke),
        stroke_fill=(8, 8, 12),
        anchor="ma",
    )


def render(meme: Meme) -> list[Image.Image]:
    frames: list[Image.Image] = []
    for i in range(FRAMES):
        phase = TAU * i / FRAMES
        image = Image.new("RGB", (W, W), meme.bg)
        draw = ImageDraw.Draw(image, "RGBA")
        background(draw, meme, phase)
        ANIMALS[meme.animal](draw, phase)
        kicker_font = fit_font(meme.kicker, 34, 370)
        main_font = fit_font(meme.main, 58, 386)
        centered_text(draw, meme.kicker, 27 + 2 * math.sin(phase * 2), kicker_font, (255, 255, 255), 4)
        centered_text(draw, meme.main, 352 + 3 * math.sin(phase * 3), main_font, meme.accent, 5)
        image = image.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
        frames.append(image)
    return frames


def save(frames: list[Image.Image], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    palette = frames[0].quantize(colors=256, method=Image.Quantize.MEDIANCUT)
    indexed = [frame.quantize(palette=palette, dither=Image.Dither.FLOYDSTEINBERG) for frame in frames]
    indexed[0].save(
        path,
        save_all=True,
        append_images=indexed[1:],
        duration=65,
        loop=0,
        disposal=2,
        optimize=False,
    )


def main() -> None:
    for meme in MEMES:
        print(f"Rendering {meme.filename}...")
        save(render(meme), OUTPUT / meme.filename)
        print(f"Saved {OUTPUT / meme.filename}")


if __name__ == "__main__":
    main()
