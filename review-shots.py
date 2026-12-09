import os
from playwright.sync_api import sync_playwright
BASE="http://127.0.0.1:8811/index.html"; OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),"shots")
CH="/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell"
INIT="""(()=>{const o=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia=async(c)=>{if(c&&c.audio){const ac=new AudioContext();await ac.resume();
const osc=ac.createOscillator();osc.frequency.value=440;const g=ac.createGain();g.gain.value=.35;
const d=ac.createMediaStreamDestination();osc.connect(g);g.connect(d);osc.start();window.__ac=ac;return d.stream;}return o(c);};})();"""
with sync_playwright() as p:
    b=p.chromium.launch(executable_path=CH,args=["--no-sandbox","--autoplay-policy=no-user-gesture-required"])
    for w,h in ((360,780),(320,680)):
        ctx=b.new_context(viewport={"width":w,"height":h},device_scale_factor=2,locale="ko-KR")
        ctx.add_init_script(INIT)
        pg=ctx.new_page(); pg.goto(BASE,wait_until="networkidle"); pg.wait_for_timeout(300)
        t=f"{w}"
        pg.screenshot(path=f"{OUT}/rev-{t}-sing-top.png")
        pg.eval_on_selector(".piano-card","e=>e.scrollIntoView({block:'center'})"); pg.wait_for_timeout(250)
        pg.screenshot(path=f"{OUT}/rev-{t}-piano.png")
        # pitch with tone
        pg.click("#tab-pitch")
        for _ in range(9): pg.click("#targetPlus")
        pg.click("#micBtn")
        for _ in range(20):
            pg.wait_for_timeout(150)
            if pg.evaluate("()=>document.querySelector('#pitchCard').classList.contains('hit')"): break
        pg.eval_on_selector("#pitchCard","e=>e.scrollIntoView({block:'center'})"); pg.wait_for_timeout(200)
        pg.screenshot(path=f"{OUT}/rev-{t}-pitch-hit.png")
        pg.wait_for_timeout(1000)
        pg.screenshot(path=f"{OUT}/rev-{t}-pitch-steady.png")
        # breath
        pg.click("#tab-breath")
        pg.evaluate("window.scrollTo(0,0)"); pg.wait_for_timeout(200)
        pg.click("#breathBtn"); pg.wait_for_timeout(3300)
        pg.eval_on_selector(".breath-card","e=>e.scrollIntoView({block:'start'})"); pg.wait_for_timeout(300)
        pg.screenshot(path=f"{OUT}/rev-{t}-breath-in.png")
        pg.wait_for_timeout(2600)
        pg.screenshot(path=f"{OUT}/rev-{t}-breath-out.png")
        pg.click("#breathBtn")
        # guide
        pg.click("#tab-guide")
        for sid in ("g-vocal","g-breath","g-reso","g-posture","g-warm","g-routine"):
            pg.eval_on_selector("#"+sid,"e=>e.scrollIntoView({block:'start'})"); pg.wait_for_timeout(250)
            pg.screenshot(path=f"{OUT}/rev-{t}-{sid}.png")
        ctx.close()
    b.close()
print("ok")
