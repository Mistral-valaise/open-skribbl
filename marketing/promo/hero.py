"""Rasterize the local hero layout at its native 16:9 size."""

from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1920, "height": 1080})
    page.goto(Path("hero.html").resolve().as_uri())
    page.evaluate("document.fonts.ready")
    assert page.evaluate("Array.from(document.images).every(i => i.naturalWidth > 0)")
    page.screenshot(path="out/hero.png")
    browser.close()


dest = Path("../../docs/assets/readme/kritzel-hero.webp")
dest.parent.mkdir(exist_ok=True, parents=True)
with Image.open("out/hero.png") as poster:
    poster.save(dest, quality=91, method=6)
