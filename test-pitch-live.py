#!/usr/bin/env python3
"""음정 확인 탭의 전체 흐름 검증 — getUserMedia 를 440Hz 오실레이터 스트림으로 바꿔
정확/낮음/높음 안내, 정확 피드백(hit·별), 자동 연습 체크를 실제 화면에서 확인한다."""
import os, sys
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8811/index.html"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "shots")
CHROME = "/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell"

INIT = """
(() => {
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const makeTone = async (freq) => {
    const ctx = new AudioContext();
    await ctx.resume();
    const osc = ctx.createOscillator();
    osc.type = 'sine'; osc.frequency.value = freq;
    const g = ctx.createGain(); g.gain.value = 0.35;
    const dest = ctx.createMediaStreamDestination();
    osc.connect(g); g.connect(dest); osc.start();
    window.__toneCtx = ctx; window.__toneOsc = osc;
    return dest.stream;
  };
  window.__setTone = async (f) => { if (window.__toneOsc) window.__toneOsc.frequency.value = f; };
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (c && c.audio) return makeTone(window.__toneFreq || 440);
    return orig(c);
  };
})();
"""

errors = []
ok = []

def say(name, cond, detail=""):
    ok.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (" | " + str(detail) if detail else ""))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--autoplay-policy=no-user-gesture-required"])
    ctx = b.new_context(viewport={"width": 360, "height": 780}, device_scale_factor=2, locale="ko-KR")
    ctx.add_init_script(INIT)
    pg = ctx.new_page()
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    pg.goto(BASE, wait_until="networkidle")

    # 표지 → 연습 시작하기로 본문 진입 (앱을 여는 실제 순서)
    pg.click("#coverStart")
    pg.wait_for_timeout(650)
    say("표지 닫힘", pg.evaluate("() => document.querySelector('#coverScreen').hidden"))

    pg.click("#tab-pitch")
    # 목표음 A4 (C4 + 9)
    for _ in range(9):
        pg.click("#targetPlus")
    say("목표음 A4", pg.text_content("#targetName").strip() == "A4", pg.text_content("#targetName"))

    pg.click("#micBtn")
    hit = False
    for _ in range(30):
        pg.wait_for_timeout(120)
        hit = hit or pg.evaluate("() => document.querySelector('#pitchCard').classList.contains('hit')")
        if hit:
            break
    pg.wait_for_timeout(200)
    note = pg.text_content("#pitchNote").strip()
    hz = pg.text_content("#pitchHz").strip()
    cents = pg.text_content("#pitchCentsTxt").strip()
    msg = pg.text_content("#pitchMsg").strip()
    say("음이름 표시", note == "라 · A4", note)
    say("주파수 표시", hz.startswith("44"), hz)
    say("정확 안내", msg.startswith("정확"), msg)
    say("센트 표시", "0센트" in cents or "±0" in cents or "-0센트" in cents or "+0센트" in cents, cents)
    say("정확 피드백(hit 클래스)", hit)
    stars = pg.evaluate("() => document.querySelectorAll('#burst span').length")
    say("별 피드백", stars > 0, f"{stars}개")
    say("연습 자동 체크", pg.evaluate("() => document.querySelector('#practiceList input[data-item=pitch]').checked"))
    pg.screenshot(path=f"{OUT}/360-pitch-hit.png")

    # 조금 높은 경우: 목표를 A4 - 2 반음(G4, 392Hz) → 440Hz 는 +200센트 높음
    pg.click("#targetMinus"); pg.click("#targetMinus")
    pg.wait_for_timeout(900)
    msg = pg.text_content("#pitchMsg").strip()
    say("높음 안내", "높" in msg, msg)
    pg.screenshot(path=f"{OUT}/360-pitch-high.png")

    # 조금 낮은 경우: 목표를 B4(493.9Hz) → 440Hz 는 -200센트 낮음
    for _ in range(3):
        pg.click("#targetPlus")
    pg.wait_for_timeout(900)
    msg = pg.text_content("#pitchMsg").strip()
    say("낮음 안내", "낮" in msg, msg)
    pg.screenshot(path=f"{OUT}/360-pitch-low.png")

    # 반주 따라가기: 발성 반주 탭에서 재생하면 목표음이 바뀐다
    pg.click("label.switch-row.compact")
    pg.click("#tab-sing")
    pg.click("#openSetup"); pg.wait_for_timeout(200)
    pg.click('.seg-btn[data-mode="once"]')
    pg.click("#openPracticeBottom"); pg.wait_for_timeout(200)
    pg.click("#playBtn")
    pg.wait_for_timeout(1200)
    pg.click("#tab-pitch")
    pg.wait_for_timeout(600)
    tgt = pg.text_content("#targetName").strip()
    say("반주 따라가기로 목표음 변경", tgt != "A4", tgt)
    pg.click("#tab-sing"); pg.click("#playBtn")

    # 탭을 옮기면 마이크가 꺼진다
    pg.click("#tab-pitch"); pg.wait_for_timeout(400)
    say("탭 이동 시 마이크 자동 끄기", pg.text_content("#micLabel").strip() == "마이크 켜기", pg.text_content("#micStatus"))
    pg.click("#micBtn"); pg.wait_for_timeout(1500)
    say("다시 켜기", pg.text_content("#micLabel").strip() == "마이크 끄기")
    pg.click("#micBtn"); pg.wait_for_timeout(400)
    say("마이크 끄기 초기화", pg.text_content("#pitchNote").strip() == "—", pg.text_content("#pitchNote"))

    b.close()

print("JS 오류:", errors)
bad = [n for n, c in ok if not c]
print("실패:", bad)
sys.exit(0 if not bad and not errors else 1)
