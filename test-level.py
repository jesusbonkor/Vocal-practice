#!/usr/bin/env python3
"""성악 발성 연습 — 출력 음량 검수 (Playwright)

휴대폰 스피커에서 소리가 작다는 지적을 받아 음량을 올린 뒤, 실제 출력의
RMS(평균 크기)와 피크(가장 큰 순간)를 재어 기준 안에 있는지 확인한다.

  A. 발성 반주(한 번)   RMS 0.07~0.145 · 피크 0.60~0.95
  B. 발성 반주(반음씩)  화음·여음이 가장 많이 겹치는 경우 — 피크 0.95 이하
  C. 표지 차임          피크 0.25 이상 (앱이 켜졌다는 소리가 들리는지)
  D. 목표음 듣기        RMS 0.05 이상 (음정 확인 때 기준음이 들리는지)
  그리고 모든 경우에 0.95를 넘는 표본이 하나도 없어야 한다(찌그러짐 없음).
"""
import os, sys, math
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8811/index.html")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "shots")
os.makedirs(OUT, exist_ok=True)
CHROME = os.environ.get("CHROME", "/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell")

# 최종 출력 노드(audio.out)에 ScriptProcessor를 붙여 실시간 표본을 모두 훑는다.
TAP_JS = r"""
() => {
  const a = window.__vp.audio;
  const node = a.out || a.comp;
  if (!a.ctx || !node) return false;
  const ctx = a.ctx;
  if (window.__sp) { try { window.__sp.disconnect(); } catch (e) {} }
  const sp = ctx.createScriptProcessor(4096, 1, 1);
  window.__m = { sum: 0, n: 0, peak: 0, blocks: 0, over: 0 };
  sp.onaudioprocess = (e) => {
    const b = e.inputBuffer.getChannelData(0);
    let s = 0, p = 0;
    for (let i = 0; i < b.length; i++) {
      const v = b[i]; s += v * v;
      const av = v < 0 ? -v : v; if (av > p) p = av;
    }
    const m = window.__m;
    m.sum += s; m.n += b.length; m.blocks++;
    if (p > m.peak) m.peak = p;
    if (p > 0.95) m.over++;
  };
  sp.connect(ctx.destination);
  node.connect(sp);
  window.__sp = sp;
  return true;
}
"""

TAIL_JS = r"""
() => {
  const m = window.__m;
  return { rms: Math.sqrt(m.sum / Math.max(1, m.n)), peak: m.peak,
           over: m.over, blocks: m.blocks, seconds: m.n / window.__vp.audio.ctx.sampleRate };
}
"""

RESET_JS = "() => { const m = window.__m; if (m) { m.sum = 0; m.n = 0; m.peak = 0; m.blocks = 0; m.over = 0; } return true; }"

fails = []


def ok(cond, msg):
    if not cond:
        fails.append(msg)
        print("  !! " + msg)
    return bool(cond)


def db(x):
    return 20 * math.log10(max(1e-9, x))


def show(tag, r):
    print(f"[{tag}] rms={r['rms']:.4f} ({db(r['rms']):5.1f} dB)  peak={r['peak']:.3f} "
          f"0.95초과 블록={r['over']}/{r['blocks']}  {r['seconds']:.1f}s")


def run():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME,
                                    args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
        ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                  has_touch=True, is_mobile=True, locale="ko-KR")
        page = ctx.new_page()
        page.on("pageerror", lambda e: fails.append(f"pageerror: {e}"))
        page.goto(BASE, wait_until="networkidle")
        page.wait_for_timeout(400)

        ok(page.evaluate(TAP_JS), "출력에 측정기를 붙이지 못함")

        print("== C. 표지 차임 ==")
        page.tap("#coverStart")
        page.wait_for_timeout(1100)
        c = page.evaluate(TAIL_JS)
        show("차임", c)
        ok(c["peak"] >= 0.25, f"C 표지 차임이 너무 작음 (peak={c['peak']:.3f})")
        ok(c["over"] == 0, "C 차임이 천장을 넘음")

        print("== A. 발성 반주 · 한 번 ==")
        page.evaluate("() => { const s = window.__vp.state; s.mode = 'once'; s.start = 60; s.top = 81; s.bpm = 80; }")
        page.evaluate(RESET_JS)
        page.tap("#playBtn")
        page.wait_for_timeout(7000)
        a = page.evaluate(TAIL_JS)
        show("반주·한 번", a)
        ok(0.07 <= a["rms"] <= 0.145, f"A 반주 RMS가 기준 밖 (rms={a['rms']:.4f})")
        ok(0.60 <= a["peak"] <= 0.95, f"A 반주 피크가 기준 밖 (peak={a['peak']:.3f})")
        ok(a["over"] == 0, f"A 0.95를 넘는 표본이 있음 ({a['over']}블록)")
        page.tap("#playBtn")
        page.wait_for_timeout(400)

        print("== B. 발성 반주 · 반음씩(가장 겹치는 경우) ==")
        page.evaluate("() => { const s = window.__vp.state; s.mode = 'climb'; s.start = 60; s.top = 66; s.bpm = 100; }")
        page.evaluate(RESET_JS)
        page.tap("#playBtn")
        page.wait_for_timeout(14000)
        b = page.evaluate(TAIL_JS)
        show("반주·climb", b)
        ok(b["peak"] <= 0.95, f"B 화음이 겹칠 때 피크가 0.95를 넘음 (peak={b['peak']:.3f})")
        ok(b["over"] == 0, f"B 0.95를 넘는 표본이 있음 ({b['over']}블록)")
        ok(b["rms"] >= 0.07, f"B 겹칠 때 오히려 작아짐 (rms={b['rms']:.4f})")
        page.tap("#playBtn")
        page.wait_for_timeout(400)

        print("== D. 목표음 듣기 ==")
        page.tap(".tab[data-tab='pitch']")
        page.wait_for_timeout(300)
        page.evaluate(RESET_JS)
        page.tap("#targetPlay")
        page.wait_for_timeout(1600)
        d = page.evaluate(TAIL_JS)
        show("목표음", d)
        ok(d["rms"] >= 0.05, f"D 목표음이 너무 작음 (rms={d['rms']:.4f})")
        ok(d["peak"] <= 0.95, f"D 목표음 피크가 천장을 넘음 (peak={d['peak']:.3f})")

        page.screenshot(path=f"{OUT}/level-summary.png")
        ctx.close()
        browser.close()

    print("\n===== 결과 =====")
    print("실패:", len(fails))
    for f in fails:
        print("  -", f)
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(run())
