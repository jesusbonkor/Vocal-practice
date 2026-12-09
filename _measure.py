import os
from playwright.sync_api import sync_playwright
BASE = "http://127.0.0.1:8811/index.html"
CHROME = "/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell"
JS = """
() => {
  const vh = window.innerHeight, vw = document.documentElement.clientWidth;
  const sels = ['#setupSummary','.key-now-box','#playBtn','#singStatus','#piano','#demoFemale','#demoMale','#pianoCaption','#demoHint'];
  const out = {scrollY: window.scrollY, vh, vw, docH: document.documentElement.scrollHeight, items: []};
  for (const s of sels) {
    const el = document.querySelector(s);
    if (!el) { out.items.push({s, missing: true}); continue; }
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    out.items.push({s, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), hidden: cs.display === 'none'});
  }
  return out;
}
"""
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
    cases = [(320, 660, 1.25), (360, 760, 1.0), (360, 760, 1.25), (390, 844, 1.25), (320, 660, 1.0)]
    for (w, h, scale) in cases:
        ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=2, locale="ko-KR")
        pg = ctx.new_page()
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(BASE, wait_until="networkidle")
        if scale != 1.0:
            pg.add_style_tag(content="html{font-size:125% !important}")
        pg.wait_for_timeout(300)
        pg.click("#coverStart")
        pg.wait_for_timeout(650)
        d = pg.evaluate(JS)
        ok = d["scrollY"] == 0 and all((not i.get("hidden")) and i["bottom"] <= d["vh"] + 1 for i in d["items"] if i["s"] in ('#setupSummary', '.key-now-box', '#playBtn', '#piano', '#demoFemale', '#demoMale'))
        print(f"--- {w}x{h} @{scale} ok={ok} docH={d['docH']}")
        for it in d["items"]:
            print("  ", it)
        if errs: print("   ERRORS", errs[:3])
        pg.screenshot(path=f"shots/first-{w}-{int(scale*100)}.png")
        ctx.close()
    b.close()
