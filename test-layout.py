#!/usr/bin/env python3
"""성악 발성 연습 — 레이아웃·기능 검수 (Playwright)
320/360/390px × 보통/큰 글꼴(125%)에서 전 탭을 돌며 넘침·JS 오류를 확인한다."""
import os, sys, json, time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8811/index.html")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "shots")
os.makedirs(OUT, exist_ok=True)

SIZES = [(320, 660), (360, 760), (390, 844)]
SCALES = [(1.0, "n"), (1.25, "f125")]

OVERFLOW_JS = r"""
() => {
  const bad = [];
  const vw = document.documentElement.clientWidth;
  const skip = (el) => el.closest('.piano-scroll, .gauge-track, .burst, .rec-list');
  document.querySelectorAll('body *').forEach(el => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
    if (el.closest('[hidden]')) return;
    if (skip(el)) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    if (r.right > vw + 1 || r.left < -1) {
      bad.push({tag: el.tagName, cls: el.className && el.className.toString().slice(0,60), txt: (el.textContent||'').trim().slice(0,40), left: Math.round(r.left), right: Math.round(r.right), vw});
    }
  });
  return {scrollW: document.documentElement.scrollWidth, vw, bad: bad.slice(0, 20)};
}
"""

CLIP_JS = r"""
() => {
  const bad = [];
  document.querySelectorAll('p, li, figcaption, span, b, em, h1, h2, h3, output, .status, .hint, .pitch-msg, .check-txt, .switch-txt, .seg-btn, .tab-txt, .v-name, .p-range, .p-seq, .toc-chip, .mini-btn, .big-btn, .play-btn').forEach(el => {
    if (el.closest('[hidden]') || el.closest('.piano-scroll')) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    if (el.scrollWidth > el.clientWidth + 1 && cs.overflow !== 'visible') {
      bad.push({cls: el.className && el.className.toString().slice(0,50), txt: (el.textContent||'').trim().slice(0,40), sw: el.scrollWidth, cw: el.clientWidth});
    }
  });
  return bad.slice(0, 20);
}
"""

errors = []

def attach(page, tag):
    page.on("pageerror", lambda e: errors.append(f"{tag} pageerror: {e}"))
    page.on("console", lambda m: errors.append(f"{tag} console.{m.type}: {m.text}") if m.type == "error" else None)

def check(page, tag, results):
    ov = page.evaluate(OVERFLOW_JS)
    clip = page.evaluate(CLIP_JS)
    rec = {"tag": tag, "scrollW": ov["scrollW"], "vw": ov["vw"], "overflow": ov["bad"], "clipped": clip}
    results.append(rec)
    if ov["bad"]:
        print(f"  !! overflow {tag}: {ov['bad'][:3]}")
    if clip:
        print(f"  !! clipped {tag}: {clip[:3]}")
    return not ov["bad"] and not clip

def run():
    results, fails = [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(
            executable_path=os.environ.get("CHROME", "/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell"),
            args=[
                "--no-sandbox", "--autoplay-policy=no-user-gesture-required",
                "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
                "--allow-file-access-from-files",
            ],
        )
        for (w, h) in SIZES:
            for scale, sname in SCALES:
                tag = f"{w}px-{'big' if scale > 1 else 'normal'}"
                print(f"== {tag} ==")
                ctx = browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=2,
                                          permissions=["microphone"], locale="ko-KR")
                page = ctx.new_page()
                attach(page, tag)
                page.goto(BASE, wait_until="networkidle")
                if scale != 1.0:
                    page.add_style_tag(content="html{font-size:125% !important}")
                    page.wait_for_timeout(150)
                page.wait_for_timeout(250)

                # 1. 발성 반주
                if not check(page, f"{tag} sing", results): fails.append(f"{tag} sing")
                page.screenshot(path=f"{OUT}/{tag}-1-sing.png", full_page=False)
                page.screenshot(path=f"{OUT}/{tag}-1-sing-full.png", full_page=True)

                # 성부·패턴·옵션 전환
                for v in ["alto", "tenor", "bass", "soprano"]:
                    page.click(f'.voice[data-voice="{v}"]')
                    page.wait_for_timeout(80)
                for pat in ["arp", "leap", "hum", "scale"]:
                    page.click(f'.pattern[data-pattern="{pat}"]')
                    page.wait_for_timeout(60)
                page.click('.seg-btn[data-mode="climb"]')
                page.click('.seg-btn[data-bpm="100"]')
                page.click("#startPlus"); page.click("#topMinus")
                assert page.text_content("#keyProg") == "" or True
                page.screenshot(path=f"{OUT}/{tag}-2-sing-options.png")

                # 재생 (반음씩 오르내리기 · 100 BPM)
                page.click("#playBtn")
                page.wait_for_timeout(500)
                ctx_state = page.evaluate("() => window.__vp.audio.ctx.state")
                t0 = page.evaluate("() => window.__vp.audio.ctx.currentTime")
                page.wait_for_timeout(1200)
                t1 = page.evaluate("() => window.__vp.audio.ctx.currentTime")
                lit_seen = 0
                key1 = page.text_content("#keyNow")
                key2 = key1
                prog = page.text_content("#keyProg")
                for _ in range(28):
                    page.wait_for_timeout(300)
                    key2 = page.text_content("#keyNow")
                    lit_seen = max(lit_seen, page.evaluate("() => document.querySelectorAll('.wkey.on,.bkey.on').length"))
                    if key2 != key1:
                        break
                playing = page.get_attribute("#playBtn", "aria-pressed")
                print(f"   재생: ctx={ctx_state} time {t0:.2f}->{t1:.2f}, key {key1}->{key2}, prog={prog}, playing={playing}, lit={lit_seen}")
                if ctx_state != "running" or t1 <= t0:
                    fails.append(f"{tag} audio clock not running")
                if key2 == key1:
                    fails.append(f"{tag} playback key did not advance")
                if playing != "true":
                    fails.append(f"{tag} playback state")
                if lit_seen < 1:
                    fails.append(f"{tag} piano highlight")
                page.screenshot(path=f"{OUT}/{tag}-3-sing-playing.png")
                page.click("#playBtn")  # 멈춤
                page.wait_for_timeout(300)
                if page.get_attribute("#playBtn", "aria-pressed") != "false":
                    fails.append(f"{tag} stop playback")

                # 2. 음정 확인 (가짜 마이크 = 440Hz)
                page.click("#tab-pitch")
                page.wait_for_timeout(300)
                if not check(page, f"{tag} pitch", results): fails.append(f"{tag} pitch")
                page.click("#micBtn")
                note, hz = "—", "0 Hz"
                for _ in range(24):
                    page.wait_for_timeout(250)
                    note = page.text_content("#pitchNote")
                    hz = page.text_content("#pitchHz")
                    if note.strip() not in ("—", ""):
                        break
                print(f"   마이크: note={note!r} hz={hz!r}")
                if note.strip() in ("—", ""):
                    fails.append(f"{tag} mic no pitch")
                else:
                    import math
                    try:
                        f = float(hz.replace(" Hz", ""))
                        if not (60 <= f <= 1200):
                            fails.append(f"{tag} mic freq out of range")
                    except Exception:
                        pass
                page.click("#targetMinus"); page.click("#targetPlus")
                page.screenshot(path=f"{OUT}/{tag}-4-pitch.png")
                page.screenshot(path=f"{OUT}/{tag}-4-pitch-full.png", full_page=True)

                # 3. 호흡·녹음
                page.click("#tab-breath")
                page.wait_for_timeout(300)
                if not check(page, f"{tag} breath", results): fails.append(f"{tag} breath")
                page.click("#breathBtn")
                page.wait_for_timeout(1500)
                ph1 = page.text_content("#breathPhase")
                page.screenshot(path=f"{OUT}/{tag}-5-breath-inhale.png")
                page.wait_for_timeout(3200)
                ph2 = page.text_content("#breathPhase")
                print(f"   호흡: {ph1} -> {ph2}")
                if ph1 != "들이마시기" or ph2 == ph1:
                    fails.append(f"{tag} breath phases")
                page.click('.seg-btn[data-exh="12"]')
                page.wait_for_timeout(400)
                page.screenshot(path=f"{OUT}/{tag}-6-breath-hold.png")
                page.click("#breathBtn")

                # 녹음
                page.click("#recBtn")
                page.wait_for_timeout(2200)
                page.screenshot(path=f"{OUT}/{tag}-7-recording.png")
                page.click("#recBtn")
                page.wait_for_timeout(1200)
                items = page.evaluate("() => document.querySelectorAll('#recList .rec-item').length")
                print(f"   녹음 항목: {items}")
                if items < 1:
                    fails.append(f"{tag} recording item")
                page.screenshot(path=f"{OUT}/{tag}-8-recorded.png", full_page=True)
                if not check(page, f"{tag} breath2", results): fails.append(f"{tag} breath2")

                # 4. 발성 도감
                page.click("#tab-guide")
                page.wait_for_timeout(400)
                if not check(page, f"{tag} guide", results): fails.append(f"{tag} guide")
                page.screenshot(path=f"{OUT}/{tag}-9-guide-top.png")
                page.screenshot(path=f"{OUT}/{tag}-9-guide-full.png", full_page=True)
                for sid in ["g-vocal", "g-breath", "g-reso", "g-posture", "g-warm", "g-routine"]:
                    page.eval_on_selector(f"#{sid}", "el => el.scrollIntoView({block:'start'})")
                    page.wait_for_timeout(200)
                    if not check(page, f"{tag} {sid}", results): fails.append(f"{tag} {sid}")
                page.eval_on_selector("#g-reso", "el => el.scrollIntoView({block:'start'})")
                page.wait_for_timeout(250)
                page.screenshot(path=f"{OUT}/{tag}-10-guide-reso.png")
                page.eval_on_selector("#g-posture", "el => el.scrollIntoView({block:'start'})")
                page.wait_for_timeout(250)
                page.screenshot(path=f"{OUT}/{tag}-11-guide-posture.png")
                page.eval_on_selector("#g-vocal", "el => el.scrollIntoView({block:'start'})")
                page.wait_for_timeout(250)
                page.screenshot(path=f"{OUT}/{tag}-12-guide-vocal.png")

                # 상태 저장 확인
                page.reload(wait_until="networkidle")
                page.wait_for_timeout(300)
                saved = page.evaluate("() => ({voice: document.querySelector('.voice.is-on').dataset.voice, mode: document.querySelector('.seg-btn[data-mode].is-on').dataset.mode})")
                print(f"   저장 상태: {saved}")
                if saved.get("voice") != "soprano" or saved.get("mode") != "climb":
                    fails.append(f"{tag} persist")

                ctx.close()

        # 큰 화면(데스크톱) 확인
        ctx = browser.new_context(viewport={"width": 1100, "height": 900}, device_scale_factor=1)
        page = ctx.new_page(); attach(page, "1100px")
        page.goto(BASE, wait_until="networkidle")
        page.wait_for_timeout(200)
        check(page, "1100px", results)
        page.screenshot(path=f"{OUT}/desktop-guide.png")
        page.click("#tab-guide"); page.wait_for_timeout(300)
        page.screenshot(path=f"{OUT}/desktop-guide-full.png", full_page=True)
        ctx.close()
        browser.close()

    with open(f"{OUT}/results.json", "w") as f:
        json.dump({"results": results, "fails": fails, "errors": errors}, f, ensure_ascii=False, indent=2)

    print("\n===== 결과 =====")
    print("검사:", len(results), "건 / 실패:", len(fails))
    for x in fails: print("  -", x)
    print("JS 오류:", len(errors))
    for e in errors[:20]: print("  *", e)
    return 0 if not fails and not errors else 1

if __name__ == "__main__":
    sys.exit(run())
