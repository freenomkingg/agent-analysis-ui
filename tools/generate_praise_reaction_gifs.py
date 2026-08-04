#!/usr/bin/env python3
"""Turn abstract loops into exaggerated Chinese praise reaction GIFs."""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "generated" / "abstract-gifs"
OUTPUT = ROOT / "generated" / "praise-reaction-gifs"
FONT_PATH = Path("/System/Library/Fonts/STHeiti Medium.ttc")
SIZE = 420
FRAMES = 36
TAU = math.tau


@dataclass(frozen=True)
class Reaction:
    filename: str
    background: str
    kicker: str
    main: str
    mode: str
    accent: tuple[int, int, int]


REACTIONS = (
    Reaction("01-最强.gif", "01-chrome-bloom.gif", "我 愿 称 你 为", "最 强", "slam", (255, 224, 72)),
    Reaction("02-有点东西.gif", "02-neon-topology.gif", "这 操 作", "有点东西", "wobble", (95, 255, 238)),
    Reaction("03-神中神.gif", "04-glass-fractal.gif", "今 日 评 价", "神 中 神", "trinity", (255, 99, 221)),
    Reaction("04-收下膝盖.gif", "03-particle-storm.gif", "大 佬", "请收下我的膝盖", "kneel", (255, 171, 76)),
    Reaction("05-两把刷子.gif", "02-neon-topology.gif", "你 小 子", "真有两把刷子", "brush", (255, 104, 93)),
    Reaction("06-这叫专业.gif", "01-chrome-bloom.gif", "懂 了", "这 就 叫 专 业", "stamp", (116, 255, 133)),
)


def load_backgrounds(path: Path) -> list[Image.Image]:
    source = Image.open(path)
    result: list[Image.Image] = []
    for i in range(FRAMES):
        source.seek(round(i * source.n_frames / FRAMES) % source.n_frames)
        frame = source.convert("RGB").resize((SIZE, SIZE), Image.Resampling.LANCZOS)
        frame = ImageEnhance.Color(frame).enhance(1.18)
        frame = ImageEnhance.Contrast(frame).enhance(1.12)
        veil = Image.new("RGBA", frame.size, (0, 0, 0, 68))
        result.append(Image.alpha_composite(frame.convert("RGBA"), veil))
    return result


def fit_font(text: str, maximum: int, width: int) -> ImageFont.FreeTypeFont:
    size = maximum
    while size > 20:
        font = ImageFont.truetype(str(FONT_PATH), size=size)
        box = font.getbbox(text, stroke_width=max(2, size // 18))
        if box[2] - box[0] <= width:
            return font
        size -= 2
    return ImageFont.truetype(str(FONT_PATH), size=20)


def text_sprite(
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, int, int],
    stroke: int,
    padding: int = 18,
) -> Image.Image:
    box = font.getbbox(text, stroke_width=stroke)
    width = box[2] - box[0] + padding * 2
    height = box[3] - box[1] + padding * 2
    sprite = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(sprite)
    draw.text(
        (padding - box[0], padding - box[1]),
        text,
        font=font,
        fill=(*fill, 255),
        stroke_width=stroke,
        stroke_fill=(5, 5, 10, 255),
    )
    return sprite


def center_paste(canvas: Image.Image, sprite: Image.Image, center: tuple[float, float]) -> None:
    x = round(center[0] - sprite.width / 2)
    y = round(center[1] - sprite.height / 2)
    canvas.alpha_composite(sprite, (x, y))


def transform(sprite: Image.Image, scale: float = 1.0, angle: float = 0.0) -> Image.Image:
    width = max(1, round(sprite.width * scale))
    height = max(1, round(sprite.height * scale))
    sprite = sprite.resize((width, height), Image.Resampling.LANCZOS)
    if angle:
        sprite = sprite.rotate(angle, resample=Image.Resampling.BICUBIC, expand=True)
    return sprite


def draw_burst(canvas: Image.Image, phase: float, accent: tuple[int, int, int], intensity: float = 1.0) -> None:
    layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    cx, cy = SIZE / 2, SIZE / 2
    for j in range(24):
        angle = j * TAU / 24 + phase * 0.08
        inner = 135 + 5 * math.sin(phase * 2 + j)
        outer = 190 + 18 * math.sin(phase + j * 1.7)
        draw.line(
            (
                cx + math.cos(angle) * inner,
                cy + math.sin(angle) * inner,
                cx + math.cos(angle) * outer,
                cy + math.sin(angle) * outer,
            ),
            fill=(*accent, round(115 * intensity)),
            width=3 if j % 2 else 6,
        )
    canvas.alpha_composite(layer.filter(ImageFilter.GaussianBlur(0.6)))


def chromatic_text(
    canvas: Image.Image,
    sprite: Image.Image,
    center: tuple[float, float],
    offset: int,
) -> None:
    alpha = sprite.getchannel("A")
    cyan = Image.new("RGBA", sprite.size, (0, 255, 255, 0))
    cyan.putalpha(alpha.point(lambda value: round(value * 0.72)))
    magenta = Image.new("RGBA", sprite.size, (255, 0, 120, 0))
    magenta.putalpha(alpha.point(lambda value: round(value * 0.72)))
    center_paste(canvas, cyan, (center[0] - offset, center[1]))
    center_paste(canvas, magenta, (center[0] + offset, center[1]))
    center_paste(canvas, sprite, center)


def add_kicker(canvas: Image.Image, text: str, y: int, phase: float) -> None:
    font = fit_font(text, 34, SIZE - 70)
    sprite = text_sprite(text, font, (255, 255, 255), 4, 12)
    sprite = transform(sprite, 1.0 + 0.025 * math.sin(phase * 2))
    shadow = Image.new("RGBA", sprite.size, (0, 0, 0, 0))
    shadow.putalpha(sprite.getchannel("A").point(lambda value: round(value * 0.6)))
    center_paste(canvas, shadow.filter(ImageFilter.GaussianBlur(8)), (SIZE / 2, y + 5))
    center_paste(canvas, sprite, (SIZE / 2, y))


def add_main(canvas: Image.Image, reaction: Reaction, phase: float) -> None:
    text_width = SIZE - 86 if reaction.mode == "stamp" else SIZE - 28
    font = fit_font(reaction.main, 88, text_width)
    sprite = text_sprite(reaction.main, font, reaction.accent, max(5, font.size // 15), 16)
    center = (SIZE / 2, 242)

    if reaction.mode == "slam":
        pulse = (0.5 + 0.5 * math.cos(phase)) ** 7
        sprite = transform(sprite, 1.0 + 0.18 * pulse, math.sin(phase * 3) * 1.5)
        chromatic_text(canvas, sprite, center, 3 + round(5 * pulse))
    elif reaction.mode == "wobble":
        sprite = transform(sprite, 1.0 + 0.04 * math.sin(phase * 2), math.sin(phase * 3) * 4.5)
        chromatic_text(canvas, sprite, (center[0], center[1] + math.sin(phase * 4) * 5), 4)
    elif reaction.mode == "trinity":
        ghost_font = fit_font("神", 160, 180)
        ghost = text_sprite("神", ghost_font, reaction.accent, 5, 8)
        for j in range(3):
            a = phase + j * TAU / 3
            copy = transform(ghost, 0.46, math.degrees(-a) * 0.16)
            copy.putalpha(copy.getchannel("A").point(lambda value: round(value * 0.46)))
            center_paste(canvas, copy, (SIZE / 2 + math.cos(a) * 118, 235 + math.sin(a) * 80))
        sprite = transform(sprite, 1.0 + 0.07 * math.sin(phase * 3))
        chromatic_text(canvas, sprite, center, 5)
    elif reaction.mode == "kneel":
        bounce = 18 * (0.5 + 0.5 * math.cos(phase)) ** 3
        sprite = transform(sprite, 0.94 + 0.05 * math.cos(phase), math.sin(phase * 2) * 2)
        chromatic_text(canvas, sprite, (center[0], center[1] - bounce), 3)
        draw_kneeling_figure(canvas, phase, reaction.accent)
    elif reaction.mode == "brush":
        draw_brushes(canvas, phase, reaction.accent)
        sprite = transform(sprite, 0.96 + 0.05 * math.sin(phase * 2), math.sin(phase * 4) * 2.5)
        chromatic_text(canvas, sprite, center, 4)
    elif reaction.mode == "stamp":
        pulse = (0.5 + 0.5 * math.cos(phase)) ** 9
        sprite = transform(sprite, 0.98 + 0.13 * pulse, -4 + 2 * math.sin(phase))
        border = Image.new("RGBA", (sprite.width + 18, sprite.height + 12), (0, 0, 0, 0))
        ImageDraw.Draw(border).rounded_rectangle(
            (3, 3, border.width - 4, border.height - 4),
            radius=7,
            outline=(*reaction.accent, 245),
            width=6,
        )
        center_paste(canvas, border, center)
        chromatic_text(canvas, sprite, center, 3)


def draw_kneeling_figure(canvas: Image.Image, phase: float, accent: tuple[int, int, int]) -> None:
    layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    bob = math.sin(phase * 2) * 3
    draw.ellipse((183, 322 + bob, 207, 346 + bob), fill=(*accent, 245), outline=(5, 5, 10, 255), width=4)
    draw.line((194, 346 + bob, 184, 372, 211, 387), fill=(*accent, 255), width=12)
    draw.line((190, 358 + bob, 220, 363), fill=(*accent, 255), width=10)
    draw.line((211, 387, 242, 387), fill=(*accent, 255), width=11)
    canvas.alpha_composite(layer)


def draw_brushes(canvas: Image.Image, phase: float, accent: tuple[int, int, int]) -> None:
    for direction in (-1, 1):
        brush = Image.new("RGBA", (54, 250), (0, 0, 0, 0))
        draw = ImageDraw.Draw(brush)
        draw.rounded_rectangle((20, 65, 34, 238), radius=7, fill=(236, 205, 145, 235), outline=(5, 5, 8, 255), width=3)
        draw.polygon(((10, 70), (44, 70), (37, 10), (17, 10)), fill=(*accent, 245), outline=(5, 5, 8, 255))
        angle = direction * (35 + 7 * math.sin(phase * 2))
        brush = brush.rotate(angle, resample=Image.Resampling.BICUBIC, expand=True)
        center_paste(canvas, brush, (SIZE / 2 + direction * 100, 246))


def render_reaction(reaction: Reaction) -> list[Image.Image]:
    backgrounds = load_backgrounds(SOURCE / reaction.background)
    frames: list[Image.Image] = []
    for i, background in enumerate(backgrounds):
        phase = TAU * i / FRAMES
        canvas = background.copy()
        draw_burst(canvas, phase, reaction.accent, 0.75)
        add_kicker(canvas, reaction.kicker, 104, phase)
        add_main(canvas, reaction, phase)
        frames.append(canvas.convert("RGB"))
    return frames


def save_gif(frames: list[Image.Image], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    palette = frames[0].quantize(colors=256, method=Image.Quantize.MEDIANCUT)
    indexed = [frame.quantize(palette=palette, dither=Image.Dither.FLOYDSTEINBERG) for frame in frames]
    indexed[0].save(
        path,
        save_all=True,
        append_images=indexed[1:],
        duration=60,
        loop=0,
        disposal=2,
        optimize=False,
    )


def main() -> None:
    for reaction in REACTIONS:
        path = OUTPUT / reaction.filename
        print(f"Rendering {reaction.filename}...")
        save_gif(render_reaction(reaction), path)
        print(f"Saved {path}")


if __name__ == "__main__":
    main()
