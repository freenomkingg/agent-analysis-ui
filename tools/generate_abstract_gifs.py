#!/usr/bin/env python3
"""Generate a small collection of seamless, procedural abstract GIFs."""

from __future__ import annotations

import argparse
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter


TAU = math.tau


def smoothstep(edge0: float, edge1: float, value: np.ndarray) -> np.ndarray:
    value = np.clip((value - edge0) / (edge1 - edge0), 0.0, 1.0)
    return value * value * (3.0 - 2.0 * value)


def normalize(value: np.ndarray) -> np.ndarray:
    low = float(value.min())
    high = float(value.max())
    return (value - low) / max(high - low, 1e-8)


def rgb_image(channels: tuple[np.ndarray, np.ndarray, np.ndarray]) -> Image.Image:
    array = np.stack(channels, axis=-1)
    array = np.clip(array * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(array, "RGB")


def add_grain(image: Image.Image, seed: int, amount: float = 0.035) -> Image.Image:
    rng = np.random.default_rng(seed)
    pixels = np.asarray(image).astype(np.float32) / 255.0
    noise = rng.normal(0.0, amount, pixels.shape[:2])[..., None]
    pixels = np.clip(pixels + noise, 0.0, 1.0)
    return Image.fromarray((pixels * 255).astype(np.uint8), "RGB")


def coordinate_grid(size: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    axis = np.linspace(-1.0, 1.0, size, dtype=np.float32)
    x, y = np.meshgrid(axis, axis)
    radius = np.sqrt(x * x + y * y)
    angle = np.arctan2(y, x)
    return x, y, radius, angle


def chrome_bloom(size: int, frame_count: int) -> list[Image.Image]:
    x, y, radius, angle = coordinate_grid(size)
    frames: list[Image.Image] = []
    for index in range(frame_count):
        t = TAU * index / frame_count
        field = np.zeros_like(x)
        for j in range(7):
            orbit = t * (1.0 if j % 2 == 0 else -1.0) + j * TAU / 7
            cx = 0.46 * math.cos(orbit) + 0.12 * math.cos(2 * t + j)
            cy = 0.46 * math.sin(orbit) + 0.12 * math.sin(3 * t - j)
            dx = x - cx
            dy = y - cy
            distance = dx * dx * (1.2 + 0.25 * math.sin(j)) + dy * dy
            field += np.exp(-distance * (8.0 + j * 0.55))

        membrane = np.tanh((field - 0.62) * 3.4)
        gy, gx = np.gradient(field)
        normal = normalize(gx * 0.72 - gy * 0.48 + 0.55 * np.sin(angle * 3 + t))
        rings = 0.5 + 0.5 * np.cos(18 * field - 2 * t + 4 * radius)
        highlight = smoothstep(0.76, 0.99, normal) * smoothstep(0.2, 0.8, field)
        edge = np.exp(-np.square(field - 0.62) * 42)
        body = smoothstep(-0.65, 0.75, membrane)

        red = 0.015 + body * (0.13 + 0.72 * normal) + 0.55 * edge + 0.25 * rings * body
        green = 0.02 + body * (0.18 + 0.55 * normal) + 0.22 * edge + 0.12 * rings
        blue = 0.035 + body * (0.31 + 0.78 * normal) + 0.75 * edge + 0.35 * rings
        red += 0.8 * highlight
        green += 0.72 * highlight
        blue += 0.95 * highlight
        vignette = np.clip(1.2 - radius * 0.46, 0.25, 1.0)
        image = rgb_image((red * vignette, green * vignette, blue * vignette))
        image = image.filter(ImageFilter.GaussianBlur(size / 360))
        frames.append(add_grain(image, 1100 + index, 0.024))
    return frames


def neon_topology(size: int, frame_count: int) -> list[Image.Image]:
    x, y, radius, _ = coordinate_grid(size)
    frames: list[Image.Image] = []
    for index in range(frame_count):
        t = TAU * index / frame_count
        wx = x + 0.16 * np.sin(3.0 * y + t) + 0.08 * np.cos(5.0 * y - 2 * t)
        wy = y + 0.14 * np.cos(3.5 * x - t) + 0.07 * np.sin(6.0 * x + 2 * t)
        field = (
            np.sin(5.2 * wx + 2.1 * np.cos(3.0 * wy - t))
            + np.cos(5.8 * wy - 1.8 * np.sin(2.5 * wx + t))
            + 0.8 * np.sin(4.0 * (wx + wy) + 2 * t)
        )
        contour = np.abs(np.sin(field * 5.3 + t))
        fine = np.power(np.clip(1.0 - contour, 0, 1), 9)
        glow = np.power(np.clip(1.0 - contour, 0, 1), 2.5)
        phase = 0.5 + 0.5 * np.sin(field * 1.7 - t)
        cyan = glow * (0.35 + 0.65 * phase)
        magenta = glow * (1.0 - phase)
        amber = fine * (0.25 + 0.75 * np.sin(t + field) ** 2)
        red = 0.012 + magenta * 0.94 + amber * 0.95 + fine * 0.35
        green = 0.018 + cyan * 0.82 + amber * 0.48 + fine * 0.42
        blue = 0.035 + cyan * 1.05 + magenta * 0.83 + fine * 0.55
        vignette = np.clip(1.15 - radius * 0.5, 0.15, 1.0)
        base = rgb_image((red * vignette, green * vignette, blue * vignette))
        bloom = base.filter(ImageFilter.GaussianBlur(size / 75))
        image = Image.blend(base, bloom, 0.24)
        image = ImageEnhance.Contrast(image).enhance(1.18)
        frames.append(add_grain(image, 2200 + index, 0.018))
    return frames


def particle_storm(size: int, frame_count: int) -> list[Image.Image]:
    rng = np.random.default_rng(81357)
    count = 1900
    base_angle = rng.uniform(0, TAU, count)
    orbit = np.power(rng.uniform(0.03, 1.0, count), 0.62)
    depth = rng.uniform(0.0, 1.0, count)
    # Integer turns make every particle return to its exact starting orbit.
    speed = rng.choice([-2.0, -1.0, 1.0, 2.0], count)
    twinkle = rng.uniform(0, TAU, count)
    frames: list[Image.Image] = []

    for index in range(frame_count):
        t = TAU * index / frame_count
        theta = base_angle + speed * t + 2.6 * orbit + 0.22 * np.sin(t * 2 + depth * TAU)
        pulse = 0.76 + 0.16 * np.sin(t + depth * TAU) + 0.08 * np.cos(2 * t - base_angle)
        r = orbit * pulse
        perspective = 0.72 + 0.28 * np.sin(theta * 0.5 + t + depth * 2)
        px = size * (0.5 + 0.46 * r * np.cos(theta))
        py = size * (0.5 + 0.46 * r * np.sin(theta) * perspective)
        brightness = np.clip(0.28 + 0.72 * np.sin(twinkle + 2 * t) ** 8, 0, 1)
        hot = np.clip(1.15 - orbit, 0, 1)

        glow_layer = Image.new("RGB", (size, size), (2, 3, 8))
        glow_draw = ImageDraw.Draw(glow_layer, "RGB")
        core_layer = Image.new("RGB", (size, size), (0, 0, 0))
        core_draw = ImageDraw.Draw(core_layer, "RGB")
        for j in range(count):
            if px[j] < -4 or py[j] < -4 or px[j] >= size + 4 or py[j] >= size + 4:
                continue
            b = float(brightness[j])
            h = float(hot[j])
            color = (
                int(35 + 220 * b),
                int(30 + 120 * b + 70 * h),
                int(65 + 185 * h),
            )
            rad = 0.45 + 1.5 * b + 0.7 * h
            box = (px[j] - rad, py[j] - rad, px[j] + rad, py[j] + rad)
            core_draw.ellipse(box, fill=color)
            if b > 0.78:
                glow_rad = rad * 3.4
                glow_draw.ellipse(
                    (px[j] - glow_rad, py[j] - glow_rad, px[j] + glow_rad, py[j] + glow_rad),
                    fill=(int(95 * b), int(45 * b), int(130 * b)),
                )

        glow_layer = glow_layer.filter(ImageFilter.GaussianBlur(size / 80))
        image = Image.blend(glow_layer, core_layer, 0.72)
        center = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        center_draw = ImageDraw.Draw(center, "RGBA")
        center_radius = size * (0.055 + 0.008 * math.sin(t * 2))
        center_draw.ellipse(
            (size / 2 - center_radius, size / 2 - center_radius, size / 2 + center_radius, size / 2 + center_radius),
            fill=(255, 182, 95, 135),
        )
        center = center.filter(ImageFilter.GaussianBlur(size / 28))
        image = Image.alpha_composite(image.convert("RGBA"), center).convert("RGB")
        frames.append(add_grain(image, 3300 + index, 0.026))
    return frames


def glass_fractal(size: int, frame_count: int) -> list[Image.Image]:
    x, y, radius, angle = coordinate_grid(size)
    frames: list[Image.Image] = []
    for index in range(frame_count):
        t = TAU * index / frame_count
        # A full animation advances exactly one kaleidoscope sector.
        folded = np.abs(np.mod(angle + t / 8 + math.pi / 8, math.pi / 4) - math.pi / 8)
        ridge = (
            np.sin(14 * radius - 8 * folded + 2 * t)
            + 0.7 * np.cos(22 * radius + 13 * folded - t)
            + 0.45 * np.sin(34 * radius - 3 * t)
        )
        prism = 0.5 + 0.5 * np.sin(ridge * 2.4 + 6 * folded)
        facets = np.power(np.abs(np.cos(8 * angle + ridge + t)), 11)
        caustic = np.power(np.clip(0.5 + 0.5 * np.cos(20 * radius - ridge * 2 + t), 0, 1), 7)
        shell = smoothstep(1.25, 0.05, radius)
        refraction = smoothstep(-1.1, 1.5, ridge)
        red = 0.015 + shell * (0.1 + 0.58 * prism + 0.75 * facets)
        green = 0.022 + shell * (0.15 + 0.7 * refraction + 0.5 * caustic)
        blue = 0.04 + shell * (0.34 + 0.72 * (1 - prism) + 0.65 * facets)
        red += caustic * 0.7
        green += facets * 0.45
        blue += caustic * 0.8
        vignette = np.clip(1.3 - radius * 0.62, 0.12, 1.0)
        base = rgb_image((red * vignette, green * vignette, blue * vignette))
        bloom = base.filter(ImageFilter.GaussianBlur(size / 110))
        image = Image.blend(base, bloom, 0.28)
        image = ImageEnhance.Color(image).enhance(1.25)
        frames.append(add_grain(image, 4400 + index, 0.02))
    return frames


def save_gif(frames: list[Image.Image], path: Path, frame_ms: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    palette_seed = frames[0].quantize(colors=256, method=Image.Quantize.MEDIANCUT)
    paletted = [
        frame.quantize(palette=palette_seed, dither=Image.Dither.FLOYDSTEINBERG)
        for frame in frames
    ]
    paletted[0].save(
        path,
        save_all=True,
        append_images=paletted[1:],
        duration=frame_ms,
        loop=0,
        disposal=2,
        optimize=False,
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=Path("generated/abstract-gifs"))
    parser.add_argument("--size", type=int, default=512)
    parser.add_argument("--frames", type=int, default=48)
    parser.add_argument("--frame-ms", type=int, default=55)
    args = parser.parse_args()

    generators = {
        "01-chrome-bloom.gif": chrome_bloom,
        "02-neon-topology.gif": neon_topology,
        "03-particle-storm.gif": particle_storm,
        "04-glass-fractal.gif": glass_fractal,
    }
    for filename, generator in generators.items():
        print(f"Rendering {filename}...")
        save_gif(generator(args.size, args.frames), args.output / filename, args.frame_ms)
        print(f"Saved {args.output / filename}")


if __name__ == "__main__":
    main()
