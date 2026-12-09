#!/usr/bin/env python3
"""성악 발성 연습 — 휴대폰 첫 터치 소리 잠금 해설 검수 (Playwright)

휴대폰·인앱 브라우저는 '누른 그 순간'에 오디오 노드를 한 번 울려야 AudioContext
잠금이 풀린다. 이 검사는 그 조건을 흉내 낸 잠금 컨텍스트로 다음을 확인한다.

  A. 잠금 컨텍스트(아이폰·웹뷰 흉내): 표지의 ‘연습 시작하기’를 누른 그 순간
     - 클릭 처리 안에서(동기적으로) 1샘플 무음 start()가 일어나고
     - 곧바로 ctx.state=running, currentTime>0 으로 깨어나며
     - 이어서 ▶ 발성 반주 시작을 누르면 소리(RMS)·예비 화음이 난다
  B. 실제 크로미움 + 휴대폰(touch) 흉내: 첫 탭에 소리가 나고 재생이 진행된다
  C. 멈춤 → 다시 시작이 반복해도 소리가 난다 (잠금 재발 없음)
  D. 화면 아무 곳이나 처음 만져도 오디오가 미리 깨어난다
     (앱을 열 때 AudioContext는 미리 만들어만 두고, 소리는 제스처 전에 나지 않아야 한다)
  E. 끝내 잠금이 안 풀리는 브라우저에서는 '한 번 더 눌러 주세요' 안내로 멈춘다
"""
import os, sys, json
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8811/index.html")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "shots")
os.makedirs(OUT, exist_ok=True)
CHROME = os.environ.get("CHROME", "/workspace/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell")

# ── 아이폰·안드로이드 웹뷰의 오디오 잠금 흉내 ───────────────────
# 생성 직후엔 suspended + currentTime 0 으로 고정되고,
# resume() 만으로는 풀리지 않는다. createBufferSource().start() 가
# 한 번 불려야 그때부터 running·시계가 흐른다 (1샘플 무음 트릭의 근거).
LOCK_SHIM = r"""
(() => {
  const OAC = window.AudioContext || window.webkitAudioContext;
  if (!OAC) return;
  const st = { unlocked: false, resumeCalls: 0, silentStarts: 0, nodeStarts: 0 };
  window.__lock = st;
  let pending = [];
  function Locked() {
    const inner = new OAC();
    st.inner = inner;
    const proxy = new Proxy(inner, {
      get(t, prop) {
        if (prop === 'state') return st.unlocked ? t.state : 'suspended';
        if (prop === 'currentTime') return st.unlocked ? t.currentTime : 0;
        if (prop === 'resume') return () => { st.resumeCalls++; return new Promise(r => pending.push(r)); };
        if (prop === 'createBufferSource') return () => {
          const src = t.createBufferSource();
          const s0 = src.start.bind(src);
          src.start = (w) => {
            st.nodeStarts++;
            if (src.buffer && src.buffer.length <= 8) {
              st.silentStarts++;
              if (!st.unlocked) {
                st.unlocked = true;
                const ps = pending; pending = [];
                ps.forEach(f => f());
              }
            }
            return s0(w);
          };
          return src;
        };
        const v = t[prop];
        return typeof v === 'function' ? v.bind(t) : v;
      },
      set(t, prop, val) { try { t[prop] = val; } catch (e) {} return true; }
    });
    st.ctx = proxy;
    return proxy;
  }
  window.AudioContext = Locked;
  window.webkitAudioContext = Locked;
})();
"""

# 아무리 기다려도 잠금이 풀리지 않는 브라우저 흉내 (E 검사)
STUCK_SHIM = r"""
(() => {
  const OAC = window.AudioContext || window.webkitAudioContext;
  if (!OAC) return;
  let pending = [];
  function Stuck() {
    const inner = new OAC();
    window.__stuckInner = inner;
    return new Proxy(inner, {
      get(t, prop) {
        if (prop === 'state') return 'suspended';
        if (prop === 'currentTime') return 0;
        if (prop === 'resume') return () => new Promise(r => pending.push(r));
        const v = t[prop];
        return typeof v === 'function' ? v.bind(t) : v;
      },
      set(t, prop, val) { try { t[prop] = val; } catch (e) {} return true; }
    });
  }
  window.AudioContext = Stuck;
  window.webkitAudioContext = Stuck;
})();
"""

# 첫 번째 AudioContext(prewarm)만 끝까지 잠긴 브라우저 흉내 (F 검사)
FIRST_STUCK_SHIM = r"""
(() => {
  const OAC = window.AudioContext || window.webkitAudioContext;
  if (!OAC) return;
  let made = 0;
  window.__made = () => made;
  function Stuck() {
    const inner = new OAC();
    return new Proxy(inner, {
      get(t, prop) {
        if (prop === 'state') return 'suspended';
        if (prop === 'currentTime') return 0;
        if (prop === 'resume') return () => new Promise(() => {});
        const v = t[prop];
        return typeof v === 'function' ? v.bind(t) : v;
      },
      set(t, prop, val) { try { t[prop] = val; } catch (e) {} return true; }
    });
  }
  function Ctx() { made++; return made === 1 ? Stuck() : new OAC(); }
  window.AudioContext = Ctx;
  window.webkitAudioContext = Ctx;
})();
"""

RMS_JS = r"""
() => {
  if (!window.__an) return -2;
  const b = new Float32Array(window.__an.fftSize);
  window.__an.getFloatTimeDomainData(b);
  let s = 0; for (let i = 0; i < b.length; i++) s += b[i] * b[i];
  return Math.sqrt(s / b.length);
}
"""

AN_JS = r"""
() => {
  const a = window.__vp.audio;
  if (!a.ctx || !a.master) return false;
  const an = a.ctx.createAnalyser(); an.fftSize = 2048;
  a.master.connect(an); window.__an = an;
  return true;
}
"""

STATE_JS = r"""
() => ({
  ctx: window.__vp.audio.ctx ? window.__vp.audio.ctx.state : null,
  t: window.__vp.audio.ctx ? window.__vp.audio.ctx.currentTime : null,
  active: window.__vp.play.active,
  pending: window.__vp.play.pending,
  startAt: window.__vp.play.startAt,
  events: (window.__vp.play.events || []).length,
  voices: window.__vp.audio.voices.length,
  pressed: document.querySelector('#playBtn').getAttribute('aria-pressed'),
  status: document.querySelector('#singStatus').textContent,
  key: document.querySelector('#keyNow').textContent,
  pre: document.querySelector('.key-now-box').classList.contains('is-pre')
})
"""

fails, notes = [], []


def ok(cond, msg):
    if not cond:
        fails.append(msg)
        print("  !! " + msg)
    return cond


def open_cover(page):
    """표지의 ‘연습 시작하기’를 눌러 본문으로 (실제 사용자가 하는 그대로)."""
    page.wait_for_timeout(250)
    page.tap("#coverStart")
    page.wait_for_timeout(520)


def section_a(p, browser):
    print("== A. 잠금 흉내(아이폰·웹뷰): 표지 첫 터치에 잠금 해제 ==")
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                              has_touch=True, is_mobile=True, locale="ko-KR")
    ctx.add_init_script(LOCK_SHIM)
    page = ctx.new_page()
    page.on("pageerror", lambda e: fails.append(f"A pageerror: {e}"))
    page.goto(BASE, wait_until="networkidle")
    page.wait_for_timeout(250)
    ok(page.evaluate("() => !!window.__lock"), "A 잠금 흉내가 설치되지 않음")

    # 표지의 ‘연습 시작하기’ — 클릭 처리 안에서 동기 잠금 해제
    page.tap("#coverStart")
    sync = page.evaluate("() => ({silent: window.__lock.silentStarts, unlocked: window.__lock.unlocked})")
    print(f"   표지 탭 직후: 무음 start()={sync['silent']} unlocked={sync['unlocked']}")
    ok(sync["silent"] >= 1, "A 표지 클릭 처리 안에서 1샘플 무음 start()가 없음(동기 잠금 해제 실패)")
    ok(sync["unlocked"], "A 표지 탭 직후에도 잠금이 안 풀림")
    ok(page.evaluate("() => window.__vp.audio.ctx.state") == "running", "A 표지 탭 직후 ctx.state가 running이 아님")
    ok(page.evaluate("() => window.__vp.audio.ctx.currentTime") > 0, "A 표지 탭 직후 currentTime이 0에 멈춰 있음")
    page.wait_for_timeout(500)
    ok(page.evaluate("() => document.querySelector('#coverScreen').hidden"), "A 표지가 닫히지 않음")

    # 이어서 반주 시작 — 첫 터치에 소리
    page.tap("#playBtn")
    sync = page.evaluate("() => ({silent: window.__lock.silentStarts, unlocked: window.__lock.unlocked, rms: -2})")
    print(f"   탭 직후: 무음 start()={sync['silent']} unlocked={sync['unlocked']}")
    ok(sync["silent"] >= 1, "A 클릭 처리 안에서 1샘플 무음 start()가 없음(동기 잠금 해제 실패)")
    ok(sync["unlocked"], "A 탭 직후에도 잠금이 안 풀림")
    ok(page.evaluate("() => window.__vp.audio.ctx.state") == "running", "A 탭 직후 ctx.state가 running이 아님")

    page.wait_for_timeout(120)
    st = page.evaluate(STATE_JS)
    print(f"   120ms 뒤: {st}")
    ok(st["t"] and st["t"] > 0, "A currentTime이 0에 멈춰 있음")
    ok(st["events"] > 0 and st["active"], "A 첫 터치에 반주가 시작되지 않음")
    ok(st["startAt"] > 0, f"A startAt이 0 기준으로 잡힘 ({st['startAt']})")

    ok(page.evaluate(AN_JS), "A 분석기를 붙이지 못함")
    page.wait_for_timeout(300)
    rms = page.evaluate(RMS_JS)
    st = page.evaluate(STATE_JS)
    print(f"   소리: rms={rms:.4f} voices={st['voices']} key={st['key']} pre={st['pre']} pressed={st['pressed']}")
    ok(rms > 0.002, f"A 첫 터치에 소리가 나지 않음 (rms={rms:.4f})")
    ok(st["voices"] >= 3, f"A 예비 화음 음이 걸리지 않음 (voices={st['voices']})")
    ok(st["pressed"] == "true" and st["pre"], "A 재생 표시(예비 화음 안내)가 없음")
    page.screenshot(path=f"{OUT}/lock-A-first-tap.png")

    # C. 멈춤 → 다시 시작 반복
    print("== C. 멈춤 → 다시 시작 ==")
    for i in range(2):
        page.tap("#playBtn")
        page.wait_for_timeout(250)
        ok(page.evaluate("() => document.querySelector('#playBtn').getAttribute('aria-pressed')") == "false",
           f"C {i+1}번째 멈춤 실패")
        page.tap("#playBtn")
        page.wait_for_timeout(600)
        rms = page.evaluate(RMS_JS)
        st = page.evaluate(STATE_JS)
        print(f"   {i+1}번째 다시 시작: rms={rms:.4f} ctx={st['ctx']} t={st['t']:.2f} active={st['active']}")
        ok(st["ctx"] == "running" and st["t"] > 0, f"C {i+1}번째 다시 시작에서 시계가 멈춤")
        ok(rms > 0.002, f"C {i+1}번째 다시 시작에 소리가 나지 않음 (rms={rms:.4f})")
    page.tap("#playBtn")
    ctx.close()


def section_b(browser):
    print("== B. 실제 크로미움 + 휴대폰 터치 ==")
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                              has_touch=True, is_mobile=True, locale="ko-KR")
    page = ctx.new_page()
    page.on("pageerror", lambda e: fails.append(f"B pageerror: {e}"))
    page.on("console", lambda m: fails.append(f"B console.error: {m.text}") if m.type == "error" else None)
    page.goto(BASE, wait_until="networkidle")
    page.wait_for_timeout(250)
    open_cover(page)
    page.tap("#playBtn")
    page.wait_for_timeout(120)
    st = page.evaluate(STATE_JS)
    print(f"   탭 120ms 뒤: ctx={st['ctx']} t={st['t']} events={st['events']} pending={st['pending']}")
    ok(st["ctx"] == "running", "B 첫 탭에 ctx가 running이 아님")
    ok(st["t"] and st["t"] > 0, "B 첫 탭에 시계가 흐르지 않음")
    ok(page.evaluate(AN_JS), "B 분석기를 붙이지 못함")
    page.wait_for_timeout(500)
    rms = page.evaluate(RMS_JS)
    st = page.evaluate(STATE_JS)
    print(f"   소리: rms={rms:.4f} voices={st['voices']} key={st['key']} status={st['status']!r}")
    ok(rms > 0.002, f"B 첫 탭에 소리가 나지 않음 (rms={rms:.4f})")
    ok(st["active"] and st["pressed"] == "true", "B 재생 상태가 아님")
    page.screenshot(path=f"{OUT}/lock-B-first-tap.png")

    # D. 새 화면에서 '화면 아무 곳' 먼저 만져 두면 오디오가 미리 깨어난다
    #    (AudioContext·리버브는 앱을 열 때 prewarm — 다만 소리는 제스처 전에 나지 않아야 함)
    page2 = ctx.new_page()
    page2.goto(BASE, wait_until="networkidle")
    page2.wait_for_timeout(600)
    pre = page2.evaluate("() => window.__vp.audio.ctx ? {state: window.__vp.audio.ctx.state, voices: window.__vp.audio.voices.length} : null")
    print(f"   만지기 전 미리 준비: {pre}")
    ok(pre is not None, "D 앱을 열 때 AudioContext를 미리 만들어 두지 않음(prewarm)")
    if pre is not None:
        ok(pre["voices"] == 0, "D 제스처 전에 음이 울림")
        if pre["state"] == "running":
            ok(page2.evaluate(AN_JS), "D 분석기를 붙이지 못함")
            page2.wait_for_timeout(200)
            rms_pre = page2.evaluate(RMS_JS)
            ok(rms_pre < 0.001, f"D 제스처 전에 소리가 남 (rms={rms_pre:.4f})")
    page2.tap("#coverScreen .cover-foot")
    page2.wait_for_timeout(150)
    d = page2.evaluate("() => window.__vp.audio.ctx ? window.__vp.audio.ctx.state : null")
    print(f"   화면 먼저 만진 뒤 ctx.state={d}")
    ok(d == "running", f"D 화면을 먼저 만져도 오디오가 깨어나지 않음 ({d})")
    page2.close()
    ctx.close()


def section_e(browser):
    print("== E. 끝내 잠금이 안 풀리는 브라우저 ==")
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, locale="ko-KR")
    ctx.add_init_script(STUCK_SHIM)
    page = ctx.new_page()
    page.goto(BASE, wait_until="networkidle")
    page.wait_for_timeout(200)
    open_cover(page)
    page.tap("#playBtn")
    page.wait_for_timeout(2600)
    st = page.evaluate(STATE_JS)
    print(f"   2.6초 뒤: active={st['active']} pressed={st['pressed']} status={st['status']!r}")
    ok(not st["active"], "E 잠금이 안 풀렸는데 재생 중으로 남음")
    ok(st["pressed"] == "false", "E 잠금이 안 풀렸는데 버튼이 멈춤 상태로 남음")
    ok("한 번 더" in (st["status"] or ""), "E 잠금이 안 풀렸을 때 안내 문구가 없음")
    page.screenshot(path=f"{OUT}/lock-E-stuck.png")
    ctx.close()


def section_f(browser):
    print("== F. 첫 컨텍스트가 끝까지 잠긴 브라우저: 한 번 더 누르면 새로 만들어 소리 ==")
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, locale="ko-KR")
    ctx.add_init_script(FIRST_STUCK_SHIM)
    page = ctx.new_page()
    page.on("pageerror", lambda e: fails.append(f"F pageerror: {e}"))
    page.goto(BASE, wait_until="networkidle")
    page.wait_for_timeout(600)
    open_cover(page)
    page.tap("#playBtn")
    page.wait_for_timeout(2600)
    st = page.evaluate(STATE_JS)
    print(f"   1번째 탭: active={st['active']} status={st['status']!r} made={page.evaluate('() => window.__made()')}")
    ok(not st["active"] and "한 번 더" in (st["status"] or ""), "F 잠긴 컨텍스트에서 안내가 없음")
    ok(page.evaluate("() => !window.__vp.audio.ctx"), "F 잠긴 컨텍스트를 버리지 않음")

    page.tap("#playBtn")
    page.wait_for_timeout(700)
    ok(page.evaluate(AN_JS), "F 분석기를 붙이지 못함")
    page.wait_for_timeout(400)
    rms = page.evaluate(RMS_JS)
    st = page.evaluate(STATE_JS)
    made = page.evaluate("() => window.__made()")
    print(f"   2번째 탭: rms={rms:.4f} ctx={st['ctx']} active={st['active']} made={made} key={st['key']}")
    ok(made >= 2, f"F 새 컨텍스트를 만들지 않음 (made={made})")
    ok(st["ctx"] == "running" and st["active"], "F 두 번째 탭에 재생이 시작되지 않음")
    ok(rms > 0.002, f"F 두 번째 탭에 소리가 나지 않음 (rms={rms:.4f})")
    page.screenshot(path=f"{OUT}/lock-F-recovered.png")
    ctx.close()


def run():
    with sync_playwright() as p:
        browser = p.chromium.launch(
            executable_path=CHROME,
            args=["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        )
        section_a(p, browser)
        section_b(browser)
        section_e(browser)
        section_f(browser)
        browser.close()

    print("\n===== 결과 =====")
    print("실패:", len(fails))
    for f in fails:
        print("  -", f)
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(run())
