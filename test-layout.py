#!/usr/bin/env python3
"""성악 발성 연습 — 레이아웃·기능 검수 (Playwright)
320/360/390px × 보통/큰 글꼴(125%)에서 전 탭을 돌며 넘침·JS 오류를 확인한다."""
import os, sys, json, time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8811/index.html")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "shots")
os.makedirs(OUT, exist_ok=True)

SIZES = [(320, 660), (360, 760), (390, 844)]
if os.environ.get("ONLY"):
    SIZES = [tuple(int(x) for x in os.environ["ONLY"].split("x"))]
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

FIRST_JS = r"""
() => {
  const vh = window.innerHeight, vw = document.documentElement.clientWidth;
  const sels = ['#setupSummary', '.key-now-box', '#playBtn', '#piano', '#bpmQuick'];
  const items = [];
  for (const s of sels) {
    const el = document.querySelector(s);
    if (!el) { items.push({s, missing: true}); continue; }
    const r = el.getBoundingClientRect();
    items.push({s, top: Math.round(r.top), bottom: Math.round(r.bottom), right: Math.round(r.right),
                visible: r.width > 0 && r.height > 0});
  }
  return {scrollY: window.scrollY, vh, vw, items};
}
"""

COVER_JS = r"""
() => {
  const sels = ['#coverScreen .cover-eyebrow', '#coverScreen .cover-art', '#coverScreen .cover-title',
                '#coverScreen .cover-sub', '#coverStart', '#coverScreen .cover-links', '#coverScreen .cover-foot'];
  const vh = window.innerHeight, vw = document.documentElement.clientWidth;
  return { vh, vw, items: sels.map(s => {
    const el = document.querySelector(s);
    if (!el) return { s, missing: true };
    const r = el.getBoundingClientRect();
    return { s, top: Math.round(r.top), bottom: Math.round(r.bottom), right: Math.round(r.right), visible: r.width > 0 };
  }) };
}
"""

SEQ_JS = r"""
() => {
  const ev = window.__vp.play.events || [];
  const pre = ev.filter(e => e.pre);
  const notes = ev.filter(e => !e.pre);
  const byKey = {};
  pre.forEach(e => { (byKey[e.keyIdx] = byKey[e.keyIdx] || []).push(e); });
  const groups = Object.keys(byKey).map(k => {
    const g = byKey[k];
    const t = Math.min(...g.map(e => e.t));
    const fn = notes.find(f => f.keyIdx === +k);
    return {keyIdx: +k, key: g[0].key, midis: g.map(e => e.midi),
            t: +t.toFixed(4), dur: +g[0].dur.toFixed(4),
            until: +g[0].until.toFixed(4), firstNoteT: fn ? +fn.t.toFixed(4) : null};
  });
  return {step: 60 / window.__vp.state.bpm, preCount: pre.length, groups,
          noteCount: notes.length, keys: window.__vp.play.keys.slice(),
          firstT: notes.length ? +Math.min(...notes.map(e => e.t)).toFixed(4) : null,
          total: ev.length, prelude: !!window.__vp.state.prelude};
}
"""

LIVE_JS = r"""
() => ({
  isPre: document.querySelector('.key-now-box').classList.contains('is-pre'),
  badge: (() => { const b = document.querySelector('.pre-badge'); return b ? getComputedStyle(b).display !== 'none' : false; })(),
  lit: document.querySelectorAll('.wkey.on,.bkey.on').length,
  voices: window.__vp.audio.voices.length,
  key: document.querySelector('#keyNow').textContent,
  prog: document.querySelector('#keyProg').textContent,
  ctx: window.__vp.audio.ctx.state
})
"""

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

                # 0. 표지 화면 — 첫 화면에 모두 보이고 스크롤이 없어야 함
                cv = page.evaluate(COVER_JS)
                for it in cv["items"]:
                    if it.get("missing") or not it["visible"]:
                        fails.append(f"{tag} cover missing {it['s']}")
                    elif it["bottom"] > cv["vh"] + 1 or it["right"] > cv["vw"] + 1 or it["top"] < -1:
                        fails.append(f"{tag} cover below fold {it['s']} ({it['bottom']}>{cv['vh']})")
                if not page.evaluate("() => document.body.classList.contains('cover-open')"):
                    fails.append(f"{tag} cover not open")
                if not check(page, f"{tag} cover", results): fails.append(f"{tag} cover")
                page.screenshot(path=f"{OUT}/{tag}-0-cover.png")

                # ‘연습 시작하기’ → 표지 닫히고 본 연습 화면
                page.click("#coverStart")
                page.wait_for_timeout(650)
                if not page.evaluate("() => document.querySelector('#coverScreen').hidden"):
                    fails.append(f"{tag} cover did not close")
                if page.evaluate("() => document.body.classList.contains('cover-open')"):
                    fails.append(f"{tag} cover-open not cleared")

                # 1. 발성 반주 — 첫 화면(연습 화면) 검수
                if not check(page, f"{tag} sing", results): fails.append(f"{tag} sing")
                first = page.evaluate(FIRST_JS)
                print("   첫 화면: scrollY=" + str(first["scrollY"]) + " " + ", ".join(
                    f"{i['s']}→{i.get('bottom')}" for i in first["items"]))
                for it in first["items"]:
                    if it.get("missing") or not it.get("visible"):
                        fails.append(f"{tag} practice item missing {it['s']}")
                    elif it["bottom"] > first["vh"] + 1 or it["right"] > first["vw"] + 1:
                        fails.append(f"{tag} practice item below fold {it['s']} ({it['bottom']}>{first['vh']})")
                if first["scrollY"] != 0:
                    fails.append(f"{tag} practice first screen scrolled")
                page.screenshot(path=f"{OUT}/{tag}-1-practice.png")

                # 1-1. 첫 화면 빠르기 버튼 — 시범 버튼은 없어지고 그 자리에 들어왔는지
                if page.query_selector("#demoFemale") or page.query_selector("#demoMale") or page.query_selector(".demo-btn"):
                    fails.append(f"{tag} demo buttons still present")
                bpm0 = page.evaluate("""() => {
                  const box = document.querySelector('#bpmQuick');
                  const r = box ? box.getBoundingClientRect() : null;
                  return { exists: !!box, bottom: r ? Math.round(r.bottom) : -1, vh: window.innerHeight,
                    labels: [...document.querySelectorAll('#bpmQuick .bpm-btn')].map(b => b.getAttribute('aria-label')),
                    on: [...document.querySelectorAll('#bpmQuick .bpm-btn.is-on')].map(b => b.dataset.bpm) };
                }""")
                print(f"   빠르기 버튼: {bpm0}")
                if not bpm0["exists"]:
                    fails.append(f"{tag} bpm quick missing")
                else:
                    if bpm0["bottom"] > bpm0["vh"] + 1:
                        fails.append(f"{tag} bpm quick below fold ({bpm0['bottom']}>{bpm0['vh']})")
                    if bpm0["labels"] != ["느리게 60 BPM", "보통 80 BPM", "빠르게 100 BPM"]:
                        fails.append(f"{tag} bpm labels {bpm0['labels']}")
                    if bpm0["on"] != ["80"]:
                        fails.append(f"{tag} bpm default on={bpm0['on']}")
                page.click('#bpmQuick .bpm-btn[data-bpm="60"]')
                page.wait_for_timeout(160)
                b60 = page.evaluate("""() => ({ bpm: window.__vp.state.bpm,
                  sum: document.querySelector('#sumSub').textContent,
                  quick: [...document.querySelectorAll('#bpmQuick .bpm-btn.is-on')].map(b => b.dataset.bpm),
                  setup: [...document.querySelectorAll('#singSetup .seg-btn[data-bpm].is-on')].map(b => b.dataset.bpm),
                  saved: (JSON.parse(localStorage.getItem('vocalPractice.v1') || '{}').bpm) })""")
                print(f"   빠르기 60 선택: {b60}")
                if b60["bpm"] != 60 or "60 BPM" not in b60["sum"] or b60["quick"] != ["60"] or b60["setup"] != ["60"] or b60["saved"] != 60:
                    fails.append(f"{tag} bpm quick 60 not synced")
                page.click('#bpmQuick .bpm-btn[data-bpm="80"]')
                page.wait_for_timeout(140)
                if page.evaluate("() => window.__vp.state.bpm") != 80:
                    fails.append(f"{tag} bpm quick 80 not restored")

                # ⚙️ 설정 화면 열기
                page.click("#openSetup")
                page.wait_for_timeout(250)
                if page.evaluate("() => document.querySelector('#singSetup').hidden"):
                    fails.append(f"{tag} setup did not open")
                if not check(page, f"{tag} setup", results): fails.append(f"{tag} setup")
                page.screenshot(path=f"{OUT}/{tag}-2-setup.png")

                # 성부·패턴·옵션 전환
                for v in ["alto", "tenor", "bass", "soprano"]:
                    page.click(f'.voice[data-voice="{v}"]')
                    page.wait_for_timeout(80)
                for pat in ["arp", "leap", "hum", "scale"]:
                    page.click(f'.pattern[data-pattern="{pat}"]')
                    page.wait_for_timeout(60)
                page.click('.seg-btn[data-mode="climb"]')
                page.click('#singSetup .seg-btn[data-bpm="100"]')
                page.click("#startPlus"); page.click("#topMinus")
                sum_txt = (page.text_content("#setupSummary") or "").replace("\n", " ")
                print(f"   설정 요약: {sum_txt!r}")
                if "반음씩" not in sum_txt or "100 BPM" not in sum_txt:
                    fails.append(f"{tag} setup summary")
                q100 = page.evaluate("() => [...document.querySelectorAll('#bpmQuick .bpm-btn.is-on')].map(b => b.dataset.bpm)")
                if q100 != ["100"]:
                    fails.append(f"{tag} setup bpm not shown on first screen ({q100})")
                page.screenshot(path=f"{OUT}/{tag}-2b-setup-options.png")

                # 🎹 바로 연습하기 → 연습 화면 복귀
                page.click("#openPracticeBottom")
                page.wait_for_timeout(250)
                if page.evaluate("() => document.querySelector('#singPractice').hidden"):
                    fails.append(f"{tag} practice did not return")
                page.screenshot(path=f"{OUT}/{tag}-2c-practice-ready.png")

                # 재생 (반음씩 오르내리기 · 100 BPM) — 예비 화음 이벤트·타이밍
                page.click("#playBtn")
                page.evaluate("""() => {
                  const a = window.__vp.audio;
                  if (!a.ctx) return;
                  const an = a.ctx.createAnalyser(); an.fftSize = 2048;
                  a.master.connect(an); window.__an = an;
                }""")
                page.wait_for_timeout(520)
                ctx_state = page.evaluate("() => window.__vp.audio.ctx.state")
                t0 = page.evaluate("() => window.__vp.audio.ctx.currentTime")
                live0 = page.evaluate(LIVE_JS)
                rms = page.evaluate("""() => {
                  const an = window.__an; if (!an) return -1;
                  const b = new Float32Array(an.fftSize); an.getFloatTimeDomainData(b);
                  let s = 0; for (let i = 0; i < b.length; i++) s += b[i] * b[i];
                  return Math.sqrt(s / b.length);
                }""")
                seq = page.evaluate(SEQ_JS)
                step = seq["step"]
                print(f"   예비 화음 이벤트: keys={len(seq['keys'])} groups={len(seq['groups'])} pre={seq['preCount']} step={step:.2f}s")
                print(f"   첫 예비 화음 상태: {live0} rms={rms:.4f}")
                if rms < 0.002:
                    fails.append(f"{tag} prelude silent (rms={rms:.4f})")
                if ctx_state != "running" or live0["ctx"] != "running":
                    fails.append(f"{tag} audio not running")
                if not seq["prelude"] or seq["preCount"] != 3 * len(seq["keys"]):
                    fails.append(f"{tag} prelude events per key ({seq['preCount']}/{3*len(seq['keys'])})")
                if len(seq["groups"]) != len(seq["keys"]):
                    fails.append(f"{tag} prelude groups != keys")
                for g in seq["groups"]:
                    if g["midis"] != [g["key"], g["key"] + 4, g["key"] + 7]:
                        fails.append(f"{tag} prelude chord not major triad key={g['key']} {g['midis']}")
                    if abs(g["dur"] - step * 1.8) > 0.02:
                        fails.append(f"{tag} prelude dur {g['dur']} != {step*1.8:.3f}")
                    if g["firstNoteT"] is None or abs((g["firstNoteT"] - g["t"]) - step * 2.5) > 0.02:
                        fails.append(f"{tag} prelude->first note gap key={g['key']}")
                print(f"   첫 키 화음 {seq['groups'][0]}")
                if not live0["isPre"] or not live0["badge"]:
                    fails.append(f"{tag} prelude badge not shown")
                if live0["lit"] != 3:
                    fails.append(f"{tag} prelude chord keys lit={live0['lit']} (expect 3)")
                if live0["voices"] < 3:
                    fails.append(f"{tag} prelude audio voices={live0['voices']}")
                page.screenshot(path=f"{OUT}/{tag}-3-prelude-chord.png")

                key1 = page.text_content("#keyNow")
                keys_seen, pre_keys = [key1], set()
                lit_max = 0
                for _ in range(70):
                    page.wait_for_timeout(140)
                    st = page.evaluate(LIVE_JS)
                    if st["isPre"]:
                        pre_keys.add(st["key"])
                        lit_max = max(lit_max, st["lit"])
                    if st["key"] not in keys_seen:
                        keys_seen.append(st["key"])
                    if len(keys_seen) >= 2 and len(pre_keys) >= 2:
                        break
                t1 = page.evaluate("() => window.__vp.audio.ctx.currentTime")
                prog = page.text_content("#keyProg")
                playing = page.get_attribute("#playBtn", "aria-pressed")
                print(f"   재생: time {t0:.2f}->{t1:.2f}, keys={keys_seen}, prelude keys={sorted(pre_keys)}, lit={lit_max}, prog={prog}, playing={playing}")
                if t1 <= t0:
                    fails.append(f"{tag} audio clock not running")
                if len(keys_seen) < 2:
                    fails.append(f"{tag} playback key did not advance")
                if len(pre_keys) < 2:
                    fails.append(f"{tag} no prelude on key change")
                if lit_max != 3:
                    fails.append(f"{tag} prelude chord lit={lit_max} on key change")
                if "/" not in (prog or ""):
                    fails.append(f"{tag} key progress label")
                if playing != "true":
                    fails.append(f"{tag} playback state")
                page.screenshot(path=f"{OUT}/{tag}-3-sing-playing.png")
                page.click("#playBtn")  # 멈춤
                page.wait_for_timeout(300)
                if page.get_attribute("#playBtn", "aria-pressed") != "false":
                    fails.append(f"{tag} stop playback")
                if page.evaluate("() => document.querySelector('.key-now-box').classList.contains('is-pre')"):
                    fails.append(f"{tag} prelude badge stuck after stop")

                # 예비 화음 스위치를 끈 경우: 화음 없이 바로 시작 (360px 한 곳만 자세히)
                if tag == "360px-normal":
                    page.click("#openSetup"); page.wait_for_timeout(150)
                    page.evaluate("() => { const t = document.querySelector('#preludeToggle'); t.checked = false; t.dispatchEvent(new Event('change')); }")
                    page.wait_for_timeout(100)
                    page.click('.seg-btn[data-mode="once"]')
                    page.click("#openPracticeBottom"); page.wait_for_timeout(200)
                    page.click("#playBtn"); page.wait_for_timeout(500)
                    seq2 = page.evaluate(SEQ_JS)
                    print(f"   예비 화음 끔: pre={seq2['preCount']} firstT={seq2.get('firstT')} notes={seq2['noteCount']}")
                    if seq2["preCount"] != 0:
                        fails.append("360px-normal prelude off still has pre events")
                    if seq2["noteCount"] < 5 or abs(seq2["firstT"] or 0) > 0.001:
                        fails.append("360px-normal prelude off start offset")
                    page.screenshot(path=f"{OUT}/{tag}-3b-prelude-off.png")
                    page.click("#playBtn"); page.wait_for_timeout(250)
                    page.click("#openSetup"); page.wait_for_timeout(120)
                    page.evaluate("() => { const t = document.querySelector('#preludeToggle'); t.checked = true; t.dispatchEvent(new Event('change')); }")
                    page.click('.seg-btn[data-mode="climb"]')
                    page.click("#openPracticeBottom"); page.wait_for_timeout(200)

                # 1-2. 반주 재생음·연습실 울림, 그리고 재생 중 빠르기 변경
                page.click("#playBtn")
                page.wait_for_timeout(700)
                rv0 = page.evaluate("() => ({active: window.__vp.play.active, voices: window.__vp.audio.voices.length, wet: window.__vp.audio.wet.gain.value, bpm: window.__vp.state.bpm})")
                print(f"   반주 재생: {rv0}")
                if not rv0["active"] or rv0["voices"] < 1:
                    fails.append(f"{tag} playback for reverb")
                wet_on = rv0["wet"]
                page.evaluate("() => { const t = document.querySelector('#reverbToggle'); t.checked = false; t.dispatchEvent(new Event('change')); }")
                page.wait_for_timeout(450)
                wet_off = page.evaluate("() => window.__vp.audio.wet.gain.value")
                page.evaluate("() => { const t = document.querySelector('#reverbToggle'); t.checked = true; t.dispatchEvent(new Event('change')); }")
                page.wait_for_timeout(450)
                wet_back = page.evaluate("() => window.__vp.audio.wet.gain.value")
                print(f"   잔향 wet: {wet_on:.3f} -> off {wet_off:.3f} -> on {wet_back:.3f}")
                if not (wet_on > 0.2 and wet_off < 0.001 and wet_back > 0.2):
                    fails.append(f"{tag} reverb toggle")
                page.screenshot(path=f"{OUT}/{tag}-3c-play-with-reverb.png")

                # 재생 도중 첫 화면 빠르기 버튼 → 반주 정지 + 안내, 설정·요약도 같이 바뀜
                page.click('#bpmQuick .bpm-btn[data-bpm="60"]')
                page.wait_for_timeout(320)
                mid = page.evaluate("""() => ({play: window.__vp.play.active, bpm: window.__vp.state.bpm,
                  msg: document.querySelector('#singStatus').textContent,
                  quick: [...document.querySelectorAll('#bpmQuick .bpm-btn.is-on')].map(b => b.dataset.bpm),
                  setup: [...document.querySelectorAll('#singSetup .seg-btn[data-bpm].is-on')].map(b => b.dataset.bpm),
                  pressed: document.querySelector('#playBtn').getAttribute('aria-pressed'),
                  sum: document.querySelector('#sumSub').textContent})""")
                print(f"   재생 중 빠르기 60: {mid}")
                if mid["play"] or mid["pressed"] != "false" or mid["bpm"] != 60:
                    fails.append(f"{tag} bpm change during playback did not stop")
                if mid["quick"] != ["60"] or mid["setup"] != ["60"] or "60 BPM" not in mid["sum"]:
                    fails.append(f"{tag} bpm sync while playing")
                if "멈췄" not in mid["msg"]:
                    fails.append(f"{tag} bpm change status message")
                page.screenshot(path=f"{OUT}/{tag}-3d-bpm-quick.png")
                page.click('#bpmQuick .bpm-btn[data-bpm="80"]')
                page.wait_for_timeout(140)
                if page.evaluate("() => window.__vp.state.bpm") != 80:
                    fails.append(f"{tag} bpm back to 80")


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

                # 🏠 표지로 돌아가기 (본문에서 누르면 표지가 다시 열린다)
                page.click("#homeBtn")
                page.wait_for_timeout(500)
                if page.evaluate("() => document.querySelector('#coverScreen').hidden"):
                    fails.append(f"{tag} home did not show cover")
                if not page.evaluate("() => document.body.classList.contains('cover-open')"):
                    fails.append(f"{tag} home did not lock scroll")
                page.screenshot(path=f"{OUT}/{tag}-13-cover-again.png")

                # 상태 저장 확인
                page.reload(wait_until="networkidle")
                page.wait_for_timeout(300)
                saved = page.evaluate("() => ({voice: document.querySelector('.voice.is-on').dataset.voice, mode: document.querySelector('.seg-btn[data-mode].is-on').dataset.mode, bpm: window.__vp.state.bpm, quick: [...document.querySelectorAll('#bpmQuick .bpm-btn.is-on')].map(b => b.dataset.bpm)})")
                print(f"   저장 상태: {saved}")
                if saved.get("voice") != "soprano" or saved.get("mode") != "climb":
                    fails.append(f"{tag} persist")
                if saved.get("bpm") != 80 or saved.get("quick") != ["80"]:
                    fails.append(f"{tag} bpm persist {saved}")

                ctx.close()

        # 큰 화면(데스크톱) 확인
        ctx = browser.new_context(viewport={"width": 1100, "height": 900}, device_scale_factor=1)
        page = ctx.new_page(); attach(page, "1100px")
        page.goto(BASE, wait_until="networkidle")
        page.wait_for_timeout(200)
        check(page, "1100px cover", results)
        page.screenshot(path=f"{OUT}/desktop-cover.png")
        page.click("#coverStart")
        page.wait_for_timeout(600)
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
