"""Render a single punch marker locally on cached OpenStreetMap tiles."""
import asyncio
import io
import math
import os
import tempfile
import hashlib
import time
from pathlib import Path

import httpx
from PIL import Image, ImageDraw

ZOOM = 16
WIDTH, HEIGHT = 480, 220
TILES = os.getenv("PUNCH_TILE_BASE_URL", "https://tile.openstreetmap.org").rstrip("/")


CACHE = Path(tempfile.gettempdir()) / "clockinn-map-tiles" / hashlib.sha256(TILES.encode()).hexdigest()[:16]
_last_cleanup = 0.0


def clean_cache():
    global _last_cleanup
    now = time.time()
    if now - _last_cleanup < 86400:
        return
    _last_cleanup = now
    for path in CACHE.glob("*.png"):
        try:
            if now - path.stat().st_mtime > 7 * 86400:
                path.unlink(missing_ok=True)
        except OSError:
            continue


async def _tile(client, x, y):
    path = CACHE / f"{ZOOM}-{x}-{y}.png"
    if path.exists() and time.time() - path.stat().st_mtime < 7 * 86400:
        data = path.read_bytes()
    else:
        response = await client.get(f"{TILES}/{ZOOM}/{x}/{y}.png")
        response.raise_for_status()
        data = response.content
    with Image.open(io.BytesIO(data)) as tile:
        if tile.size != (256, 256):
            raise ValueError("Invalid map tile dimensions")
        rgb = tile.convert("RGB")
    if not path.exists() or time.time() - path.stat().st_mtime >= 7 * 86400:
        path.write_bytes(data)
    return rgb


async def render_map(lat: float, lon: float) -> bytes:
    count = 2 ** ZOOM
    if abs(lat) > 85.05112878:
        raise ValueError("Outside map coverage")
    left = round((lon + 180) / 360 * count * 256) - WIDTH // 2
    top = round((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) * count * 128) - HEIGHT // 2
    canvas = Image.new("RGB", (WIDTH, HEIGHT), "#edf2f7")
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    await asyncio.to_thread(clean_cache)
    positions = [(x, y) for x in range(left // 256, (left + WIDTH - 1) // 256 + 1)
                 for y in range(top // 256, (top + HEIGHT - 1) // 256 + 1) if 0 <= y < count]
    async with httpx.AsyncClient(headers={"User-Agent": "ClockInnPro/1.0 (punch email map)"}) as client:
        tiles = await asyncio.gather(*(_tile(client, x % count, y) for x, y in positions))
    for (x, y), tile in zip(positions, tiles):
        canvas.paste(tile, (x * 256 - left, y * 256 - top))

    # The tip marks the punch, not the center of the pin's head.
    pin = Image.new("RGBA", (120, 160))
    draw = ImageDraw.Draw(pin)
    draw.polygon([(9, 81), (60, 159), (111, 81)], fill="white")
    draw.ellipse((1, 1, 119, 119), fill="white")
    draw.polygon([(16, 78), (60, 148), (104, 78)], fill="#c51e38")
    draw.ellipse((9, 9, 111, 111), fill="#c51e38")
    draw.ellipse((40, 40, 80, 80), fill="white")
    pin = pin.resize((30, 40), Image.Resampling.LANCZOS)
    canvas.paste(pin, (WIDTH // 2 - 15, HEIGHT // 2 - 40), pin)
    output = io.BytesIO()
    canvas.save(output, format="PNG")
    return output.getvalue()
