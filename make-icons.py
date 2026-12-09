import os
from playwright.sync_api import sync_playwright
from PIL import Image

CHROME = "/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell"
base = os.path.dirname(os.path.abspath(__file__))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 512, "height": 512}, device_scale_factor=1)
    pg = ctx.new_page()
    pg.goto("file://" + os.path.join(base, "icon-src.html"))
    pg.wait_for_timeout(200)
    big = os.path.join(base, "icon-512.png")
    pg.locator("#icon").screenshot(path=big)
    ctx.close()
    b.close()

im = Image.open(big).convert("RGB")
for size in (512, 192, 180):
    out = os.path.join(base, "icon-%d.png" % size)
    im.resize((size, size), Image.LANCZOS).save(out)
    print(out, im.resize((size, size)).size, os.path.getsize(out))
