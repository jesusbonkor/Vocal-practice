/* 성악 발성 연습 — app.js
   외부 라이브러리 없이 Web Audio / MediaRecorder / getUserMedia / localStorage 만 사용 */
(function () {
  'use strict';

  /* ── 기본 음악 도구 ───────────────────────── */
  var EN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var KO = ['도', '도♯', '레', '레♯', '미', '파', '파♯', '솔', '솔♯', '라', '라♯', '시'];
  var MAJOR = [0, 2, 4, 5, 7, 9, 11, 12];

  function pc(m) { return ((m % 12) + 12) % 12; }
  function midiName(m) { return EN[pc(m)] + (Math.floor(m / 12) - 1); }
  function midiKo(m) { return KO[pc(m)]; }
  function freqOf(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  var VOICES = {
    soprano: { name: '소프라노', lo: 60, hi: 81 },  /* C4–A5 */
    alto:    { name: '알토',    lo: 55, hi: 76 },  /* G3–E5 */
    tenor:   { name: '테너',    lo: 48, hi: 69 },  /* C3–A4 */
    bass:    { name: '베이스',  lo: 41, hi: 62 }   /* F2–D4 */
  };

  var PATTERNS = {
    scale: { name: '5음 음계', steps: [0, 1, 2, 3, 4, 3, 2, 1, 0] },
    arp:   { name: '아르페지오', steps: [0, 2, 4, 7, 4, 2, 0] },
    leap:  { name: '옥타브 도약', steps: [0, 7, 4, 2, 0] },
    hum:   { name: '허밍 · 립트릴', steps: [0, 1, 2, 1, 0] }
  };

  var PATTERN_HINT = {
    scale: '입을 편하게 벌려 ‘아’로, 다섯 음을 또박또박 이어 봅니다.',
    arp: '‘아’로 도–미–솔–도′를 끊지 말고 한 호흡에 이어 봅니다.',
    leap: '낮은 도에서 높은 도로 도약할 때 숨을 밀지 말고 공간을 열어 줍니다.',
    hum: '입술을 다물고 ‘음~’으로 부드럽게. 립트릴은 입술을 가볍게 떨며 합니다.'
  };

  /* ── 저장 ─────────────────────────────────── */
  var STORE = 'vocalPractice.v1';
  var LOG = 'vocalPractice.log.v1';
  var state = {
    voice: 'soprano', start: 60, top: 81,
    pattern: 'scale', mode: 'once', bpm: 80, prelude: true, target: 60, follow: false, reverb: true
  };

  function loadState() {
    try {
      var raw = localStorage.getItem(STORE);
      if (!raw) return;
      var o = JSON.parse(raw);
      if (o && typeof o === 'object') {
        if (VOICES[o.voice]) state.voice = o.voice;
        if (typeof o.start === 'number') state.start = o.start;
        if (typeof o.top === 'number') state.top = o.top;
        if (PATTERNS[o.pattern]) state.pattern = o.pattern;
        if (o.mode === 'once' || o.mode === 'climb') state.mode = o.mode;
        if ([60, 80, 100].indexOf(o.bpm) >= 0) state.bpm = o.bpm;
        if (typeof o.prelude === 'boolean') state.prelude = o.prelude;
        if (typeof o.target === 'number') state.target = o.target;
        if (typeof o.follow === 'boolean') state.follow = o.follow;
        if (typeof o.reverb === 'boolean') state.reverb = o.reverb;
      }
    } catch (e) { /* 저장 공간을 못 쓰면 기본값으로 */ }
  }

  function saveState() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) {}
  }

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /* ── 탭 ───────────────────────────────────── */
  var tabs = $$('.tab');
  var panels = { sing: $('#panel-sing'), pitch: $('#panel-pitch'), breath: $('#panel-breath'), guide: $('#panel-guide') };
  var currentTab = 'sing';

  function showTab(name, focus) {
    if (!panels[name]) return;
    currentTab = name;
    ['sing', 'pitch', 'breath', 'guide'].forEach(function (k) {
      document.body.classList.toggle('tab-' + k, k === name);
    });
    tabs.forEach(function (t) {
      var on = t.getAttribute('data-tab') === name;
      t.classList.toggle('is-on', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    Object.keys(panels).forEach(function (k) {
      panels[k].hidden = (k !== name);
    });
    if (name !== 'sing') stopPlayback(true);
    if (name !== 'sing') stopDemo();
    if (name === 'sing' && singView === 'setup') showSingView('practice');
    try { window.scrollTo(0, 0); } catch (e) {}
    if (name !== 'pitch' && mic.on) stopMic();
    if (name !== 'breath' && breath.active) stopBreath();
    if (name !== 'breath') stopRecIfNeeded();
    if (name === 'breath') refreshLog();
  }

  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { showTab(t.getAttribute('data-tab')); });
    t.addEventListener('keydown', function (ev) {
      var k = ev.key, next = -1;
      if (k === 'ArrowRight' || k === 'ArrowDown') next = (i + 1) % tabs.length;
      else if (k === 'ArrowLeft' || k === 'ArrowUp') next = (i - 1 + tabs.length) % tabs.length;
      else if (k === 'Home') next = 0;
      else if (k === 'End') next = tabs.length - 1;
      if (next >= 0) { ev.preventDefault(); showTab(tabs[next].getAttribute('data-tab'), true); }
    });
  });

  /* ── 표지 화면 ────────────────────────────── */
  var cover = { el: null, hiding: false };

  function coverNode() { if (!cover.el) cover.el = $('#coverScreen'); return cover.el; }

  function showCover() {
    var el = coverNode();
    if (!el) return;
    stopPlayback(true);
    stopDemo();
    if (mic.on) stopMic();
    if (breath.active) stopBreath();
    stopRecIfNeeded(true);
    el.hidden = false;
    void el.offsetWidth;
    el.classList.remove('is-hiding');
    cover.hiding = false;
    document.body.classList.add('cover-open');
    var wrap = $('.wrap');
    if (wrap) wrap.setAttribute('aria-hidden', 'true');
    var b = $('#coverStart');
    if (b) setTimeout(function () { try { b.focus({ preventScroll: true }); } catch (e) {} }, 80);
  }

  function hideCover() {
    var el = coverNode();
    if (!el || cover.hiding) return;
    cover.hiding = true;
    el.classList.add('is-hiding');
    document.body.classList.remove('cover-open');
    var wrap = $('.wrap');
    if (wrap) wrap.removeAttribute('aria-hidden');
    setTimeout(function () { el.hidden = true; cover.hiding = false; }, 430);
  }

  /* 표지를 닫을 때 짧게 울리는 세 음 — 앱이 ‘켜졌다’는 느낌만 줍니다 */
  function playChime() {
    var ctx = audio.ctx;
    if (!ctx || ctx.state !== 'running') return;
    var now = ctx.currentTime + 0.02;
    [[784, 0], [988, 0.08], [1319, 0.16]].forEach(function (n) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = n[0];
      var t = now + n[1];
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.1, t + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g); g.connect(audio.master || ctx.destination);
      o.start(t); o.stop(t + 0.34);
    });
  }

  function bindCover() {
    var start = $('#coverStart');
    if (start) {
      start.addEventListener('click', function () {
        /* 누른 그 순간 잠금 해제 — 표지에서 바로 반주로 들어가도 첫 소리가 납니다 */
        var ctx = ensureAudio();
        unlockAudio(ctx);
        if (ctx) waitAudioReady(ctx, function (ok) { if (ok) playChime(); });
        hideCover();
        showTab('sing');
        showSingView('practice');
      });
    }
    $$('#coverScreen [data-go]').forEach(function (b) {
      b.addEventListener('click', function () {
        var ctx = ensureAudio();
        unlockAudio(ctx);
        if (ctx) waitAudioReady(ctx, function (ok) { if (ok) playChime(); });
        hideCover();
        showTab(b.getAttribute('data-go'), true);
      });
    });
    var home = $('#homeBtn');
    if (home) home.addEventListener('click', function () { showCover(); });
  }

  /* ── 오디오 엔진 ──────────────────────────── */
  var audio = { ctx: null, master: null, voices: [], pre: null, conv: null, wet: null, dry: null };

  var REVERB_MIX = 0.5;   /* 젖은 소리(잔향) 비율 — 연습실처럼 잔잔하게 울리도록 */
  var REVERB_SECONDS = 2.9;

  /* 연습실 임펄스 응답: 이른 반사음 + 시간이 갈수록 어두워지는 잔향 꼬리 */
  function makeImpulse(ctx, seconds, decay) {
    var rate = ctx.sampleRate, len = Math.floor(rate * seconds);
    var buf = ctx.createBuffer(2, len, rate);
    var taps = [0.009, 0.017, 0.026, 0.037, 0.049, 0.066, 0.089];
    var tapGain = [0.62, 0.5, 0.42, 0.33, 0.26, 0.2, 0.14];
    for (var ch = 0; ch < 2; ch++) {
      var d = buf.getChannelData(ch);
      var lp = 0;
      for (var i = 0; i < len; i++) {
        var p = i / len;
        /* 꼬리로 갈수록 컷오프가 내려가 고음이 부드러워집니다 */
        var coef = 0.5 - 0.44 * p;
        lp += ((Math.random() * 2 - 1) - lp) * coef;
        d[i] = lp * Math.pow(1 - p, decay);
      }
      /* 짧은 초기 반사음(벽·천장)으로 방의 크기를 느끼게 */
      for (var k = 0; k < taps.length; k++) {
        var idx = Math.floor((taps[k] + (ch ? 0.0031 : 0)) * rate);
        if (idx < len) d[idx] += tapGain[k] * (ch ? -1 : 1) * (0.7 + Math.random() * 0.3);
      }
      /* 아주 짧은 페이드 인으로 딱딱한 시작을 없앰 */
      var fi = Math.floor(rate * 0.004);
      for (var j = 0; j < fi && j < len; j++) d[j] *= j / fi;
    }
    /* 잔향 에너지 정규화 — 리버브 양을 예측 가능하게 유지 */
    var sum = 0, cnt = 0;
    for (var c2 = 0; c2 < 2; c2++) {
      var dd = buf.getChannelData(c2);
      for (var q = 0; q < len; q++) { sum += dd[q] * dd[q]; cnt++; }
    }
    var irRms = Math.sqrt(sum / Math.max(1, cnt)) || 1;
    var norm = 1 / irRms;
    for (var c3 = 0; c3 < 2; c3++) {
      var de = buf.getChannelData(c3);
      for (var w = 0; w < len; w++) de[w] *= norm;
    }
    return buf;
  }

  function ensureAudio() {
    if (audio.ctx) return audio.ctx;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    var ctx = new Ctx();
    var master = ctx.createGain(); master.gain.value = 0.82;
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 24; comp.ratio.value = 3.2;
    comp.attack.value = 0.005; comp.release.value = 0.3;
    comp.connect(ctx.destination);

    /* 마른 소리(직접음) */
    var dry = ctx.createGain(); dry.gain.value = 0.9;
    master.connect(dry); dry.connect(comp);

    /* 잔향: 프리딜레이 → 콤볼버 → 저역·고역 정리 → 젖은 소리 */
    var pre = ctx.createDelay(0.2); pre.delayTime.value = 0.022;
    var conv = ctx.createConvolver();
    try { conv.buffer = makeImpulse(ctx, REVERB_SECONDS, 2.6); } catch (e) {}
    var wetHP = ctx.createBiquadFilter(); wetHP.type = 'highpass'; wetHP.frequency.value = 170;
    var wetLP = ctx.createBiquadFilter(); wetLP.type = 'lowpass'; wetLP.frequency.value = 6200; wetLP.Q.value = 0.4;
    var wet = ctx.createGain(); wet.gain.value = state.reverb ? REVERB_MIX : 0;
    master.connect(pre); pre.connect(conv);
    conv.connect(wetHP); wetHP.connect(wetLP); wetLP.connect(wet); wet.connect(comp);

    audio.ctx = ctx; audio.master = master; audio.dry = dry; audio.pre = pre; audio.conv = conv; audio.wet = wet; audio.comp = comp;
    return ctx;
  }

  function applyReverb(on) {
    state.reverb = !!on;
    saveState();
    if (!audio.ctx || !audio.wet) return;
    var now = audio.ctx.currentTime;
    try {
      audio.wet.gain.cancelScheduledValues(now);
      audio.wet.gain.setValueAtTime(audio.wet.gain.value, now);
      audio.wet.gain.linearRampToValueAtTime(on ? REVERB_MIX : 0, now + 0.25);
    } catch (e) {}
  }

  function playPiano(midi, when, dur, vel) {
    var ctx = ensureAudio();
    if (!ctx) return;
    var f = freqOf(midi);
    var t = Math.max(when, ctx.currentTime + 0.012);
    var v = (vel == null ? 0.95 : vel);

    /* ── 건반을 누른 시간(hold) + 긴 여음(body) ──
       여음을 길게 남겨 다음 음과 겹치면서 레가토로 이어집니다. */
    var hold = Math.max(0.32, dur * 0.95);
    var body = Math.max(1.45, dur * 2.2);

    var noteGain = ctx.createGain();
    var peak = 0.45 * v;
    var endAt = t + hold + body;
    noteGain.gain.setValueAtTime(0.0001, t);
    noteGain.gain.exponentialRampToValueAtTime(peak, t + 0.014);
    noteGain.gain.exponentialRampToValueAtTime(peak * 0.62, t + 0.2);
    noteGain.gain.exponentialRampToValueAtTime(0.0001, endAt);

    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(7600, f * 10 + 1100), t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(1500, f * 4.2 + 800), t + hold + body * 0.8);
    lp.Q.value = 0.45;

    var out = noteGain;
    if (ctx.createStereoPanner) {
      var pan = ctx.createStereoPanner();
      pan.pan.value = ((midi % 7) - 3) * 0.045;
      noteGain.connect(lp); lp.connect(pan); pan.connect(audio.master);
    } else {
      noteGain.connect(lp); lp.connect(audio.master);
    }

    var partials = [
      [1, 1.0, 1.9], [2, 0.44, 1.7], [3, 0.2, 1.45],
      [4, 0.1, 1.2], [5, 0.055, 1.05], [6, 0.03, 0.95]
    ];
    var made = [];
    partials.forEach(function (p, idx) {
      var o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f * p[0];
      o.detune.value = (idx === 0 ? (Math.random() * 5 - 2.5) : (Math.random() * 8 - 4));
      var g = ctx.createGain();
      var ppk = 0.22 * p[1] * v;
      /* 부분음은 처음 감쇠 뒤 서스테인을 거의 유지하고, 전체 여음은 noteGain이 만듭니다 */
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(ppk, t + 0.008 + idx * 0.002);
      g.gain.exponentialRampToValueAtTime(ppk * (0.78 - 0.08 * idx), t + 0.28);
      g.gain.exponentialRampToValueAtTime(ppk * (0.62 - 0.07 * idx), endAt);
      o.connect(g); g.connect(noteGain);
      o.start(t); o.stop(endAt + 0.06);
      made.push(o);
    });
    /* 살짝 부드러운 어택(해머) */
    try {
      var nlen = Math.floor(ctx.sampleRate * 0.05);
      var nb = ctx.createBuffer(1, nlen, ctx.sampleRate);
      var nd = nb.getChannelData(0);
      for (var i = 0; i < nlen; i++) nd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / nlen, 4);
      var ns = ctx.createBufferSource(); ns.buffer = nb;
      var nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = Math.min(5000, f * 6); nf.Q.value = 0.9;
      var ng = ctx.createGain(); ng.gain.value = 0.028 * v;
      ns.connect(nf); nf.connect(ng); ng.connect(noteGain);
      ns.start(t);
    } catch (e) {}

    audio.voices.push({ osc: made, gain: noteGain });
    if (audio.voices.length > 80) audio.voices.splice(0, audio.voices.length - 80);
  }

  function silenceAll(fade) {
    var ctx = audio.ctx;
    if (!ctx) return;
    var now = ctx.currentTime;
    audio.voices.forEach(function (v) {
      try {
        v.gain.gain.cancelScheduledValues(now);
        v.gain.gain.setValueAtTime(v.gain.gain.value || 0.0001, now);
        v.gain.gain.exponentialRampToValueAtTime(0.0001, now + fade);
      } catch (e) {}
      v.osc.forEach(function (o) { try { o.stop(now + fade + 0.02); } catch (e) {} });
    });
    audio.voices = [];
  }

  /* ── 오디오 미리 준비(prewarm) ─────────────────
     앱을 열 때 AudioContext와 리버브 임펄스를 미리 만들어 둡니다. ‘▶ 발성 반주 시작’을
     처음 누르는 그 순간에 생성하면, 그 생성 시간 + 스피커가 열리는 시간이 겹쳐
     첫 예비 화음이 묻히고 두 번째에 눌러야 소리가 납니다. */
  var wake = { fresh: false, at: 0 };   /* 마지막으로 잠금이 풀린 시점 */

  function nowMs() { return (window.performance && performance.now) ? performance.now() : Date.now(); }

  function prewarmAudio() {
    var ctx = ensureAudio();     /* 생성만 — 제스처 밖이라 소리는 나지 않습니다 */
    return ctx;
  }

  /* 잠금이 풀리지 않은 컨텍스트를 버립니다. 다음 ‘누른 순간’에 새로 만들어 깨웁니다. */
  function resetAudio() {
    var old = audio.ctx;
    try { silenceAll(0.01); } catch (e) {}
    audio.ctx = null; audio.master = null; audio.dry = null; audio.pre = null;
    audio.conv = null; audio.wet = null; audio.comp = null; audio.voices = [];
    wake.fresh = false;
    try { if (old && old.state !== 'closed') old.close(); } catch (e) {}
  }

  /* ── 오디오 잠금 풀기 ─────────────────────────
     휴대폰·인앱 브라우저(카카오톡·네이버 등)는 ‘누른 그 순간’(사용자 제스처 안)에
     오디오를 한 번 울려 주어야 AudioContext 잠금이 풀립니다. resume()만 걸어 두고
     나중에 소리를 예약하면 잠금이 그대로 남거나 시계(currentTime)가 0에서 멈춥니다.
     그래서 클릭·터치 처리 안에서 동기적으로 resume() + 1샘플 무음 재생을 합니다. */
  function unlockAudio(ctx) {
    if (!ctx) return null;
    var wasIdle = ctx.state !== 'running';
    /* 1) 제스처 안에서 resume() — 응답은 기다리지 않습니다(아래에서 시계를 확인) */
    try { if (wasIdle) ctx.resume(); } catch (e) {}
    /* 2) 1샘플 무음 버퍼를 지금 바로 start() — 이 한 번이 모바일 오디오 잠금을 풉니다 */
    try {
      var buf = ctx.createBuffer(1, 1, ctx.sampleRate || 22050);
      var src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);   /* master를 거치지 않아 소리는 나지 않습니다 */
      if (src.start) src.start(0); else if (src.noteOn) src.noteOn(0);
    } catch (e) {}
    /* 3) 무음에 가까운(0.0001) 50ms 워밍업을 master를 거쳐 흘려 콘볼버·컴프레서까지
          파이프라인을 미리 깨워 둡니다. 이 소리는 들리지 않습니다. */
    try {
      var t0 = ctx.currentTime || 0;
      var osc = ctx.createOscillator();
      var g = ctx.createGain();
      g.gain.value = 0.0001;
      osc.frequency.value = 220;
      osc.connect(g);
      g.connect(audio.master || ctx.destination);
      osc.start(t0); osc.stop(t0 + 0.05);
    } catch (e) {}
    if (wasIdle) { wake.fresh = true; wake.at = nowMs(); }
    return ctx;
  }

  /* 오디오 시계가 실제로 흐르는지 확인하며 기다립니다.
     휴대폰은 resume() 뒤에도 currentTime이 0에 멈춰 있는 경우가 있어,
     그 상태로 소리를 예약하면 첫 화음이 한꺼번에 몰려 나거나 아무 소리도 나지 않습니다. */
  function waitAudioReady(ctx, cb) {
    var tries = 0;
    var prev = -1;
    var tick = function () {
      if (!ctx) { cb(false); return; }
      var now = ctx.currentTime;
      var running = ctx.state === 'running';
      if (running && now > 0 && now > prev) { cb(true); return; }
      prev = now;
      if (++tries > 40) { cb(false); return; }   /* 약 2초까지 기다림 */
      try { if (!running) ctx.resume(); } catch (e) {}
      setTimeout(tick, 50);
    };
    setTimeout(tick, 0);
  }

  /* ── 반주 재생 ────────────────────────────── */
  var play = { active: false, pending: false, token: 0, events: [], keys: [], startAt: 0, idx: 0, timer: null, raf: null, lastKey: null, lastMidiSet: '' };

  /* 예비 화음: 장3화음(근음·3음·5음)을 2박자 울리고, 1박자 숨 고른 뒤 첫 음으로 들어갑니다. */
  var PRE_CHORD_BEATS = 1.8;    /* 화음이 울리는 길이(박) */
  var PRE_BREATH_BEATS = 0.7;   /* 첫 음 전에 숨 고르는 여백(박) */

  function buildSequence() {
    var pat = PATTERNS[state.pattern];
    var step = 60 / state.bpm;
    var keys = [];
    if (state.mode === 'once') {
      keys.push(state.start);
    } else {
      for (var m = state.start; m <= state.top; m++) keys.push(m);
      for (var n = state.top - 1; n >= state.start; n--) keys.push(n);
    }

    var events = [];
    var t = 0;
    var chordDur = step * PRE_CHORD_BEATS;
    var preSpan = step * (PRE_CHORD_BEATS + PRE_BREATH_BEATS);   /* 총 2.5박 */

    keys.forEach(function (key, ki) {
      /* 첫 키 앞, 그리고 반음씩 오르내릴 때는 키가 바뀔 때마다 그 키의 예비 화음 */
      if (state.prelude && (ki === 0 || state.mode === 'climb')) {
        var preAt = t;
        [0, 4, 7].forEach(function (d, i) {
          events.push({
            midi: key + d, t: preAt + i * 0.02, dur: chordDur,
            key: key, pre: true, keyIdx: ki, until: preAt + preSpan
          });
        });
        t = preAt + preSpan;
      }
      var notes = pat.steps.map(function (d) { return key + MAJOR[d]; });
      notes.forEach(function (midi, ni) {
        var last = (ni === notes.length - 1);
        var dur = last ? step * 1.75 : step * 0.9;
        events.push({ midi: midi, t: t, dur: dur, key: key, pre: false, keyIdx: ki });
        t += dur;
      });
      if (state.mode === 'climb') t += step * 0.5;
    });
    return { events: events, keys: keys, total: t, step: step, prelude: !!state.prelude };
  }

  function fmtKey(m) { return midiName(m) + ' (' + midiKo(m) + ')'; }

  /* 누른 즉시 화면이 반응하고, 휴대폰에서 AudioContext가 실제로 깨어난 다음에 소리를 겁니다. */
  function startPlayback() {
    var ctx = ensureAudio();
    if (!ctx) { setStatus('이 브라우저에서는 소리를 낼 수 없어요. 다른 브라우저로 열어 주세요.', 'warn'); return; }
    /* 눌린 그 순간 동기적으로 잠금 해제 — 이 줄이 모바일에서 소리가 나게 하는 핵심입니다 */
    unlockAudio(ctx);
    stopDemo();   /* 시범 음성과 겹치지 않게 */
    if (play.active) return;   /* 이미 재생 중이면 잠금 해제만 하고 끝 */

    play.active = true;
    play.pending = true;
    play.token = (play.token || 0) + 1;
    var token = play.token;

    /* 버튼·상태를 먼저 바꿔 ‘눌렸다’는 것을 바로 보여 줍니다 */
    var pb = $('#playBtn');
    if (pb) { pb.classList.add('is-on'); pb.setAttribute('aria-pressed', 'true'); }
    $('#playIco').textContent = '■';
    $('#playLabel').textContent = '멈춤';
    var kb = $('.key-now-box'); if (kb) kb.classList.add('playing');
    waveMode('pre');
    setStatus('소리를 준비하는 중…');

    var begin = function (ready) {
      if (!play.active || !play.pending || token !== play.token) return;
      play.pending = false;
      if (!ready) {
        /* 2초가 지나도 시계가 흐르지 않으면 잠금이 덜 풀린 것입니다.
           멈춘 채로 두지 않고, 한 번 더 눌러 달라고 분명히 알려 줍니다.
           이때 컨텍스트를 버려 두어, 다음에 누르는 순간 새로 만들어 깨우게 합니다. */
        stopPlayback(true);
        resetAudio();
        setStatus('휴대폰이 소리를 막고 있어요. 화면의 ‘발성 반주 시작’을 한 번 더 눌러 주세요.', 'warn');
        return;
      }
      beginPlayback(ctx);
    };

    /* 이미 깨어 있는 컨텍스트면 곧바로, 아니면 시계가 흐를 때까지 기다립니다 */
    waitAudioReady(ctx, begin);
  }

  function beginPlayback(ctx) {
    var seq = buildSequence();
    play.events = seq.events;
    play.keys = seq.keys;
    play.idx = 0;
    /* 시계가 0에 멈춰 있으면 예약이 몰리므로, 흐르는 시각(>0)일 때만 그 위에 얹습니다.
       방금 잠금이 풀렸다면 스피커가 완전히 열리는 시간(200~350ms)을 벌어 주어,
       첫 예비 화음이 묻히지 않고 또렷이 울리게 합니다. 이미 깨어 있던 상태면 짧게. */
    var now = ctx.currentTime;
    var justWoken = wake.fresh && (nowMs() - wake.at) < 8000;
    wake.fresh = false;
    var lead = justWoken ? 0.35 : 0.12;
    play.startAt = (isFinite(now) && now > 0 ? now : 0) + lead;
    play.lastKey = null;
    play.lastMidiSet = '';

    var vname = VOICES[state.voice].name;
    var how = state.mode === 'once' ? '한 번' : ('반음씩 ' + seq.keys.length + '개 키');
    setStatus(vname + ' · ' + PATTERNS[state.pattern].name + ' · ' + state.bpm + ' BPM · ' + how +
      (seq.prelude ? ' · 예비 화음 뒤 시작' : ''));
    $('#keyNow').textContent = midiName(state.start);
    $('#keyProg').textContent = state.mode === 'climb' ? ('1 / ' + seq.keys.length) : '';

    play.timer = setInterval(scheduleTick, 90);
    play.raf = requestAnimationFrame(highlightTick);
    scheduleTick();
  }

  function scheduleTick() {
    if (!play.active) return;
    var ctx = audio.ctx;
    var now = ctx.currentTime;
    var ahead = now + 0.6;   /* 첫 예비 화음까지 미리 예약되도록 여유 있게 */
    while (play.idx < play.events.length && (play.startAt + play.events[play.idx].t) < ahead) {
      var e = play.events[play.idx];
      if (play.startAt + e.t >= now - 0.2) playPiano(e.midi, play.startAt + e.t, e.dur, e.pre ? 0.90 : 0.95);
      play.idx++;
    }
    if (play.idx >= play.events.length && now > play.startAt + (play.events.length ? play.events[play.events.length - 1].t + 1.2 : 0)) {
      stopPlayback(false);
      setStatus('반주가 끝났습니다. 한 번 더 하려면 ‘발성 반주 시작’을 눌러 주세요.', 'ok');
      markPractice('sing');
    }
  }

  function highlightTick() {
    if (!play.active) return;
    var ctx = audio.ctx;
    var el = ctx.currentTime - play.startAt;
    var act = [];
    var curKey = null;
    var preEv = null;
    for (var i = 0; i < play.events.length; i++) {
      var e = play.events[i];
      if (el >= e.t && el < e.t + e.dur) {
        act.push(e.midi);          /* 예비 화음 3음도 건반에 함께 점등 */
        if (!e.pre && !curKey) curKey = e;
      }
      /* 화음이 울린 뒤 숨 고르는 1박자까지 ‘예비 화음 · 준비’를 이어서 보여 줍니다 */
      if (e.pre && el >= e.t - 0.08 && el < (e.until || e.t + e.dur)) preEv = e;
    }
    setPianoActive(act);
    var box = $('.key-now-box');
    if (box) box.classList.toggle('is-pre', !!preEv);
    waveMode(preEv ? 'pre' : 'play');

    var show = curKey || preEv;
    if (show && play.lastKey !== show.key) {
      play.lastKey = show.key;
      $('#keyNow').textContent = midiName(show.key);
      if (state.mode === 'climb') $('#keyProg').textContent = (show.keyIdx + 1) + ' / ' + play.keys.length;
      if (state.follow) setTarget(show.key);
    }
    play.raf = requestAnimationFrame(highlightTick);
  }

  function stopPlayback(silent) {
    play.active = false;
    play.pending = false;
    play.token = (play.token || 0) + 1;
    if (play.timer) { clearInterval(play.timer); play.timer = null; }
    if (play.raf) { cancelAnimationFrame(play.raf); play.raf = null; }
    if (audio.ctx) silenceAll(0.15);
    var pb = $('#playBtn');
    if (pb) {
      pb.classList.remove('is-on');
      pb.setAttribute('aria-pressed', 'false');
      $('#playIco').textContent = '▶';
      $('#playLabel').textContent = '발성 반주 시작';
    }
    var kb = $('.key-now-box'); if (kb) { kb.classList.remove('playing'); kb.classList.remove('is-pre'); }
    waveMode('idle');
    setPianoActive([]);
    if (!silent) { /* 상태 문구는 호출한 쪽에서 */ }
  }

  function setStatus(msg, cls) {
    var s = $('#singStatus');
    if (!s) return;
    s.textContent = msg;
    s.className = 'status' + (cls ? ' ' + cls : '');
  }

  /* ── 살아 움직이는 음파 · 표정 ────────────────
     ‘지금 키’ 카드 안에서 반주(예비 화음·재생)·시범에 맞춰 부드러운 파형이 흐르고,
     캐릭터 표정이 준비/노래/듣기로 바뀝니다. 소리가 없을 때는 조용한 물결 한 장만. */
  var wave = { raf: 0, t0: 0, mode: 'idle', canvas: null };
  var calmMotion = false;
  try { calmMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}

  function waveCanvas() { if (!wave.canvas) wave.canvas = $('#keyWave'); return wave.canvas; }

  function waveMode(m) {
    if (wave.mode === m) return;
    wave.mode = m;
    if (m === 'idle' || calmMotion) {
      if (wave.raf) { cancelAnimationFrame(wave.raf); wave.raf = 0; }
      drawWave(0);
    } else if (!wave.raf) {
      wave.t0 = nowMs();
      wave.raf = requestAnimationFrame(waveTick);
    }
  }

  function waveTick() {
    wave.raf = 0;
    if (wave.mode === 'idle') { drawWave(0); return; }
    if (!document.hidden) drawWave((nowMs() - wave.t0) / 1000);
    wave.raf = requestAnimationFrame(waveTick);
  }

  function drawWave(t) {
    var c = waveCanvas();
    if (!c) return;
    var rect = c.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var W = Math.round(rect.width * dpr), H = Math.round(rect.height * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    var g = c.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, W, H);

    var mode = wave.mode;
    var amp = mode === 'play' ? 0.36 : mode === 'demo' ? 0.28 : mode === 'pre' ? 0.2 : 0.1;
    var speed = mode === 'idle' ? 0.4 : 1.9;
    var baseY = H * 0.52;
    var layers = [
      ['#a98bff', 0.42, 2.4, 1.0],
      ['#ef5b83', 0.5, 1.9, 1.55],
      ['#f6b26a', 0.34, 1.6, 2.3]
    ];
    for (var i = 0; i < layers.length; i++) {
      var col = layers[i];
      g.beginPath();
      var stepX = Math.max(2, W / 120);
      for (var x = 0; x <= W; x += stepX) {
        var p = x / W;
        var env = Math.sin(Math.PI * p);
        var y = baseY +
          Math.sin(p * 6.3 * Math.PI + t * speed + i * 1.7) * H * amp * 0.5 * env +
          Math.sin(p * 17 * Math.PI + t * speed * 1.7 + i * 2.1) * H * amp * 0.16 * env;
        if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.strokeStyle = col[0];
      g.globalAlpha = col[1] * (mode === 'idle' ? 0.8 : 1);
      g.lineWidth = col[2] * dpr;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  /* 창 크기가 바뀌면 파형·그래프를 현재 크기로 다시 그립니다 */
  var resizeTimer = null;
  window.addEventListener('resize', function () {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      drawWave(wave.mode === 'idle' ? 0 : (nowMs() - wave.t0) / 1000);
      drawPitchTrace();
    }, 120);
  });

  /* ── 사람 목소리 시범(녹음/AI 음성) ───────────
     ※ 직접 녹음한 파일로 바꾸려면 DEMO_CLIPS 의 file 만 내 파일 경로로 바꾸면 됩니다. */
  var DEMO_CLIPS = {
    female: [
      { file: 'demos/soprano-scale.mp3', sub: '소프라노 · ‘아~’ 5음 음계',
        now: '‘아~’ 5음 음계 발성 — 듣고 같은 높이로 따라 해 보세요', patterns: ['scale', 'leap'] },
      { file: 'demos/soprano-arp.mp3', sub: '소프라노 · ‘아~’ 아르페지오',
        now: '‘아~’ 아르페지오 발성 — 듣고 같은 높이로 따라 해 보세요', patterns: ['arp'] }
    ],
    male: [
      { file: 'demos/tenor-scale.mp3', sub: '테너 · ‘아~’ 5음 음계',
        now: '‘아~’ 5음 음계 발성 — 듣고 같은 높이로 따라 해 보세요', patterns: ['scale', 'leap', 'arp'] },
      { file: 'demos/tenor-hum.mp3', sub: '테너 · ‘음~’ 허밍',
        now: '‘음~’ 허밍 공명 — 듣고 같은 느낌으로 따라 해 보세요', patterns: ['hum'] }
    ]
  };

  var demo = { el: null, gender: null, clip: null, raf: null, playing: false };

  function genderOfVoice(v) { return (v === 'soprano' || v === 'alto') ? 'female' : 'male'; }

  function pickClip(gender) {
    var list = DEMO_CLIPS[gender] || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].patterns.indexOf(state.pattern) >= 0) return list[i];
    }
    return list[0];
  }

  function fmtTime(s) {
    s = Math.max(0, Math.round(s || 0));
    var m = Math.floor(s / 60), r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  function demoEl() {
    if (!demo.el) {
      var a = new Audio();
      a.preload = 'auto';
      a.addEventListener('ended', function () { stopDemo(); });
      a.addEventListener('loadedmetadata', function () {
        var tot = $('#demoTotal');
        if (tot && isFinite(a.duration)) tot.textContent = fmtTime(a.duration);
      });
      a.addEventListener('error', function () {
        stopDemo();
        var h = $('#demoHint');
        if (h) { h.textContent = '시범 음성을 불러오지 못했어요. 연결을 확인한 뒤 다시 눌러 주세요.'; h.classList.add('warn'); }
      });
      demo.el = a;
    }
    return demo.el;
  }

  function syncDemoUI() {
    var f = $('#demoSubFemale'), m = $('#demoSubMale');
    var cf = pickClip('female'), cm = pickClip('male');
    if (f && cf) f.textContent = cf.sub;
    if (m && cm) m.textContent = cm.sub;
  }

  function demoButtons() { return $$('.demo-btn'); }

  function paintDemoButtons() {
    demoButtons().forEach(function (b) {
      var g = b.getAttribute('data-gender');
      var on = demo.playing && demo.gender === g;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var mark = $('.demo-mark', b);
      if (mark) mark.textContent = on ? '■' : '▶';
    });
  }

  function tickDemo() {
    if (!demo.playing) return;
    var a = demo.el;
    if (a) {
      var d = a.duration;
      if (isFinite(d) && d > 0) {
        var pct = Math.min(100, (a.currentTime / d) * 100);
        var fill = $('#demoFill'), bar = $('#demoBar'), tm = $('#demoTime'), tot = $('#demoTotal');
        if (fill) fill.style.width = pct.toFixed(1) + '%';
        if (bar) bar.setAttribute('aria-valuenow', String(Math.round(pct)));
        if (tm) tm.textContent = fmtTime(a.currentTime);
        if (tot) tot.textContent = fmtTime(d);
      }
    }
    demo.raf = requestAnimationFrame(tickDemo);
  }

  function playDemo(gender) {
    var clip = pickClip(gender);
    if (!clip) return;
    var a = demoEl();

    /* 같은 시범을 다시 누르면 멈춤 */
    if (demo.playing && demo.gender === gender) { stopDemo(); return; }

    /* 반주와 겹치지 않게: 반주·음정 안내를 먼저 멈춥니다 */
    if (play.active) stopPlayback(true);
    if (audio.ctx && audio.ctx.state === 'running' && audio.voices.length) silenceAll(0.08);

    demo.playing = true;
    demo.gender = gender;
    demo.clip = clip;

    var stage = $('#demoStage');
    if (stage) stage.hidden = false;
    var kb = $('.key-now-box'); if (kb) kb.classList.add('demoing');
    waveMode('demo');
    var now = $('#demoNow');
    if (now) now.textContent = clip.now;
    var fill = $('#demoFill'); if (fill) fill.style.width = '0%';
    var tm = $('#demoTime'); if (tm) tm.textContent = '0:00';
    var tot = $('#demoTotal'); if (tot) tot.textContent = '0:00';
    paintDemoButtons();

    try { a.pause(); } catch (e) {}
    a.src = clip.file;
    a.volume = 0.95;
    a.currentTime = 0;
    var p = a.play();
    if (p && p.catch) {
      p.catch(function () {
        stopDemo();
        var h = $('#demoHint');
        if (h) { h.textContent = '소리가 잠겨 있어요. 화면을 한 번 누른 뒤 다시 시도해 주세요.'; h.classList.add('warn'); }
      });
    }
    if (demo.raf) cancelAnimationFrame(demo.raf);
    demo.raf = requestAnimationFrame(tickDemo);
  }

  function stopDemo() {
    demo.playing = false;
    if (demo.raf) { cancelAnimationFrame(demo.raf); demo.raf = null; }
    if (demo.el) { try { demo.el.pause(); demo.el.currentTime = 0; } catch (e) {} }
    demo.gender = null;
    var stage = $('#demoStage');
    if (stage) stage.hidden = true;
    var kb = $('.key-now-box'); if (kb) kb.classList.remove('demoing');
    waveMode(play.active ? 'play' : 'idle');
    paintDemoButtons();
  }

  /* ── 피아노 건반 ──────────────────────────── */
  var pianoMidis = [];

  function renderPiano() {
    var host = $('#piano');
    if (!host) return;
    var v = VOICES[state.voice];
    var lo = Math.min(v.lo, state.start), hi = Math.max(v.hi, state.top);
    lo = Math.max(33, lo); hi = Math.min(88, hi);
    pianoMidis = [];
    var whites = [];
    for (var m = lo; m <= hi; m++) {
      pianoMidis.push(m);
      if ([0, 2, 4, 5, 7, 9, 11].indexOf(pc(m)) >= 0) whites.push(m);
    }
    if (whites.length < 5) { /* 너무 좁으면 한 옥타브 확보 */
      for (var m2 = hi + 1; whites.length < 5 && m2 <= 96; m2++) {
        pianoMidis.push(m2);
        if ([0, 2, 4, 5, 7, 9, 11].indexOf(pc(m2)) >= 0) whites.push(m2);
      }
    }
    var W = whites.length;
    var wPct = 100 / W;
    var bW = wPct * 0.62;
    var html = '';
    whites.forEach(function (wm, i) {
      var lab = (pc(wm) === 0) ? midiName(wm) : '';
      html += '<div class="wkey" data-midi="' + wm + '">' + (lab ? '<span class="klabel">' + lab + '</span>' : '') + '</div>';
    });
    for (var k = 0; k < whites.length; k++) {
      /* 흰건반 바로 오른쪽 반음이 검은건반이면(E·B 뒤) 그 경계에 그립니다 */
      var bm = whites[k] + 1;
      if ([1, 3, 6, 8, 10].indexOf(pc(bm)) >= 0 && pianoMidis.indexOf(bm) >= 0) {
        var left = (k + 1) * wPct - bW / 2;
        html += '<div class="bkey" data-midi="' + bm + '" style="left:' + left.toFixed(3) + '%;width:' + bW.toFixed(3) + '%"></div>';
      }
    }
    host.innerHTML = html;
  }

  var lastActive = '';
  function setPianoActive(midis) {
    var key = midis.slice().sort(function (a, b) { return a - b; }).join(',');
    if (key === lastActive) return;
    lastActive = key;
    $$('.wkey, .bkey', $('#piano')).forEach(function (el) {
      var m = parseInt(el.getAttribute('data-midi'), 10);
      el.classList.toggle('on', midis.indexOf(m) >= 0);
    });
  }

  /* ── 연습 화면 ↔ 연습 설정 ───────────────── */
  var singView = 'practice';

  function showSingView(name) {
    singView = (name === 'setup') ? 'setup' : 'practice';
    var prac = $('#singPractice'), setup = $('#singSetup');
    if (!prac || !setup) return;
    if (singView === 'setup' && play.active) stopPlayback(true);
    prac.hidden = singView === 'setup';
    setup.hidden = singView !== 'setup';
    var op = $('#openSetup');
    if (op) op.setAttribute('aria-expanded', singView === 'setup' ? 'true' : 'false');
    if (singView === 'setup') {
      syncSetupSummary();
      setStatus('성부·음역·패턴·빠르기를 고른 뒤 ‘🎹 바로 연습하기’를 누르세요.');
      var h = $('.setup-h');
      if (h) { try { h.focus({ preventScroll: true }); } catch (e) { h.focus(); } }
    }
    try { window.scrollTo(0, 0); } catch (e) {}
    if (singView === 'practice') {
      var pb = $('#playBtn');
      if (pb) { try { pb.focus({ preventScroll: true }); } catch (e) { pb.focus(); } }
    }
  }

  function syncSetupSummary() {
    var main = $('#sumMain'), sub = $('#sumSub');
    if (!main || !sub) return;
    var v = VOICES[state.voice];
    main.textContent = v.name + ' · ' + PATTERNS[state.pattern].name;
    sub.textContent = state.bpm + ' BPM · ' + midiName(state.start) + '~' + midiName(state.top) +
      ' · ' + (state.mode === 'once' ? '한 번' : '반음씩');
  }

  /* ── UI 동기화 ────────────────────────────── */
  function syncVoiceUI() {
    $$('.voice').forEach(function (b) {
      var on = b.getAttribute('data-voice') === state.voice;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('#startName').textContent = fmtKey(state.start);
    $('#topName').textContent = fmtKey(state.top);
    var v = VOICES[state.voice];
    $('#rangeText').textContent = v.name + ' 음역: ' + midiName(v.lo) + '(' + midiKo(v.lo) + ') ~ ' +
      midiName(v.hi) + '(' + midiKo(v.hi) + ') · 편한 음역으로 조절해도 됩니다.';
    if (typeof syncDemoUI === 'function') syncDemoUI();
    syncSetupSummary();
  }

  function syncPatternUI() {
    $$('.pattern').forEach(function (b) {
      var on = b.getAttribute('data-pattern') === state.pattern;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('#patternHint').textContent = PATTERN_HINT[state.pattern];
    if (typeof syncDemoUI === 'function') syncDemoUI();
    syncSetupSummary();
  }

  function syncOptionUI() {
    $$('.seg-btn[data-mode]').forEach(function (b) {
      var on = b.getAttribute('data-mode') === state.mode;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $$('.seg-btn[data-bpm]').forEach(function (b) {
      var on = parseInt(b.getAttribute('data-bpm'), 10) === state.bpm;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('#preludeToggle').checked = state.prelude;
    $('#followToggle').checked = state.follow;
    var rv = $('#reverbToggle');
    if (rv) rv.checked = state.reverb;
    if (!play.active) {
      $('#keyNow').textContent = midiName(state.start);
      $('#keyProg').textContent = '';
    }
    syncSetupSummary();
  }

  function syncTargetUI() {
    $('#targetName').textContent = midiName(state.target);
    $('#targetKo').textContent = midiKo(state.target) + ' · 목표음';
  }

  function setTarget(m) {
    state.target = Math.max(36, Math.min(88, m));
    syncTargetUI();
    saveState();
    clearPitchTrace();
  }

  function setRange(which, delta) {
    if (play.active) stopPlayback(true);
    if (which === 'start') {
      state.start = Math.max(33, Math.min(state.top - 2, state.start + delta));
    } else {
      state.top = Math.min(88, Math.max(state.start + 2, state.top + delta));
    }
    syncVoiceUI();
    renderPiano();
    saveState();
    if (!play.active) $('#keyNow').textContent = midiName(state.start);
  }

  /* 이벤트 연결 */
  $$('.voice').forEach(function (b) {
    b.addEventListener('click', function () {
      if (play.active) stopPlayback(true);
      state.voice = b.getAttribute('data-voice');
      var v = VOICES[state.voice];
      state.start = v.lo; state.top = v.hi;
      if (state.target < v.lo || state.target > v.hi) state.target = v.lo;
      syncVoiceUI(); syncTargetUI(); syncOptionUI(); renderPiano(); saveState();
      setStatus(v.name + ' 음역으로 바꿨습니다. 시작음을 눌러 반주를 들어 보세요.');
    });
  });

  $$('.pattern').forEach(function (b) {
    b.addEventListener('click', function () {
      if (play.active) stopPlayback(true);
      state.pattern = b.getAttribute('data-pattern');
      syncPatternUI(); saveState();
      if (!play.active) setStatus(PATTERNS[state.pattern].name + ' 패턴을 골랐습니다.');
    });
  });

  $$('.seg-btn[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (play.active) stopPlayback(true);
      state.mode = b.getAttribute('data-mode');
      syncOptionUI(); saveState();
      if (!play.active) {
        setStatus(state.mode === 'once'
          ? '현재 음역에서 한 번 재생합니다.'
          : '시작음부터 최고음까지 반음씩 올라갔다가 다시 내려옵니다.');
      }
    });
  });

  $$('.seg-btn[data-bpm]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (play.active) stopPlayback(true);
      state.bpm = parseInt(b.getAttribute('data-bpm'), 10);
      syncOptionUI(); saveState();
    });
  });

  $('#preludeToggle').addEventListener('change', function () {
    state.prelude = this.checked; saveState(); syncSetupSummary();
    setStatus(this.checked
      ? '예비 화음 켬 · 시작 전과 키가 바뀔 때마다 장3화음을 들려준 뒤 1박자 쉬고 시작합니다.'
      : '예비 화음 끔 · 바로 첫 음으로 시작합니다.');
  });
  $('#followToggle').addEventListener('change', function () {
    state.follow = this.checked; saveState();
  });
  var rvT = $('#reverbToggle');
  if (rvT) {
    rvT.addEventListener('change', function () {
      applyReverb(this.checked);
      syncSetupSummary();
      setStatus(this.checked ? '연습실 울림을 켰습니다. 소리가 부드럽게 이어집니다.' : '울림을 껐습니다. 마른 소리로 들립니다.');
    });
  }

  /* 사람 목소리 시범 버튼 */
  demoButtons().forEach(function (b) {
    b.addEventListener('click', function () {
      playDemo(b.getAttribute('data-gender'));
    });
  });

  $('#startMinus').addEventListener('click', function () { setRange('start', -1); });
  $('#startPlus').addEventListener('click', function () { setRange('start', 1); });
  $('#topMinus').addEventListener('click', function () { setRange('top', -1); });
  $('#topPlus').addEventListener('click', function () { setRange('top', 1); });
  $('#rangeReset').addEventListener('click', function () {
    var v = VOICES[state.voice];
    state.start = v.lo; state.top = v.hi;
    syncVoiceUI(); syncOptionUI(); renderPiano(); saveState();
    setStatus('성부 기본 음역으로 되돌렸습니다.');
  });

  $('#targetMinus').addEventListener('click', function () { setTarget(state.target - 1); });
  $('#targetPlus').addEventListener('click', function () { setTarget(state.target + 1); });
  $('#targetPlay').addEventListener('click', function () {
    unlockAudio(ensureAudio());   /* 누른 순간 잠금 해제 */
    playPiano(state.target, audio.ctx ? audio.ctx.currentTime + 0.05 : 0, 1.3, 0.9);
    markPractice('pitch');
  });

  $('#playBtn').addEventListener('click', function () {
    if (play.active) {
      stopPlayback(true);
      setStatus('멈췄습니다. 이어서 하려면 다시 시작을 눌러 주세요.');
    } else {
      startPlayback();
    }
  });

  /* 휴대폰·인앱 브라우저 대비: 손가락이 닿는 순간(click보다 먼저) 오디오 잠금을 풀어 둡니다.
     click이 합성되어 제스처로 인정되지 않는 브라우저에서도 소리가 나도록. */
  ['#playBtn', '#demoFemale', '#demoMale'].forEach(function (sel) {
    var el = $(sel);
    if (!el) return;
    ['pointerdown', 'touchstart'].forEach(function (type) {
      el.addEventListener(type, function () { unlockAudio(ensureAudio()); }, { passive: true });
    });
  });
  /* 앱을 열고 처음 화면을 만지는 순간에도 한 번 깨워 둡니다(반주 버튼까지 기다리지 않도록) */
  ['pointerdown', 'touchstart'].forEach(function (type) {
    document.addEventListener(type, function () { unlockAudio(ensureAudio()); }, { passive: true, once: true });
  });

  /* 연습 화면 ↔ 연습 설정 전환 */
  var opSetup = $('#openSetup');
  if (opSetup) opSetup.addEventListener('click', function () { showSingView('setup'); });
  ['#openPracticeTop', '#openPracticeBottom'].forEach(function (sel) {
    var b = $(sel);
    if (b) b.addEventListener('click', function () { showSingView('practice'); });
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && currentTab === 'sing' && singView === 'setup') {
      showSingView('practice');
    }
  });

  /* ── 음정 확인(마이크) ────────────────────── */
  var mic = { on: false, stream: null, ctx: null, analyser: null, buf: null, raf: null, hist: [], lastShow: 0, goodSince: 0, lastBurst: 0 };

  function showMicHelp(msg, kind) {
    var h = $('#micHelp');
    var body;
    if (kind === 'notfound') {
      body = '<ol><li>이어폰·헤드셋의 마이크가 꺼져 있지 않은지 확인해 주세요.</li>' +
        '<li>통화·녹음 앱이 마이크를 쓰고 있으면 닫고 다시 ‘마이크 켜기’를 눌러 주세요.</li>' +
        '<li>마이크가 없어도 1번 발성 반주와 3번 호흡·녹음은 그대로 쓸 수 있어요.</li></ol>';
    } else if (kind === 'busy') {
      body = '<ol><li>카메라·통화·녹음 앱을 모두 닫아 주세요.</li>' +
        '<li>페이지를 새로 고친 뒤 다시 ‘마이크 켜기’를 눌러 주세요.</li></ol>';
    } else {
      body = '<ol><li>주소창 왼쪽의 자물쇠(또는 ⓘ)를 눌러 <b>마이크</b>를 ‘허용’으로 바꿔 주세요.</li>' +
        '<li>페이지를 새로 고친 뒤 다시 ‘마이크 켜기’를 눌러 주세요.</li>' +
        '<li>아이폰은 <b>설정 → Safari → 마이크</b>에서 허용해야 합니다.</li>' +
        '<li>마이크가 없어도 1번 발성 반주와 3번 호흡·녹음은 그대로 쓸 수 있어요.</li></ol>';
    }
    h.innerHTML = '<b>' + msg + '</b>' + body;
    h.hidden = false;
  }

  function setMicUI(on, label, status) {
    mic.on = on;
    var b = $('#micBtn');
    b.classList.toggle('off', !on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    $('#micIco').textContent = on ? '🎙️' : '🎤';
    $('#micLabel').textContent = label;
    if (status) {
      var s = $('#micStatus');
      s.textContent = status;
      s.className = 'status';
    }
  }

  async function toggleMic() {
    if (mic.on) { stopMic(); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('#micHelp').hidden = false;
      $('#micHelp').innerHTML = '<b>이 브라우저는 마이크를 지원하지 않아요.</b> 크롬·사파리 최신 버전에서 열어 주세요. ' +
        '마이크 없이도 1번 발성 반주와 3번 호흡·녹음은 쓸 수 있습니다.';
      setMicUI(false, '마이크 켜기', '마이크를 쓸 수 없습니다.');
      return;
    }
    try {
      setMicUI(false, '켜는 중…', '마이크를 준비하고 있어요…');
      var stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
        video: false
      });
      mic.stream = stream;
      var Ctx = window.AudioContext || window.webkitAudioContext;
      mic.ctx = new Ctx();
      if (mic.ctx.state === 'suspended') await mic.ctx.resume();
      var src = mic.ctx.createMediaStreamSource(stream);
      var an = mic.ctx.createAnalyser();
      an.fftSize = 2048;
      an.smoothingTimeConstant = 0;
      src.connect(an);
      mic.analyser = an;
      mic.buf = new Float32Array(an.fftSize);
      mic.hist = [];
      $('#micHelp').hidden = true;
      setMicUI(true, '마이크 끄기', '마이크가 켜졌습니다. 목표음으로 소리 내 보세요.');
      setPitchMsg('소리를 내면 음이름과 음정이 나타납니다.', '');
      mic.raf = requestAnimationFrame(micLoop);
    } catch (err) {
      var name = (err && err.name) || '';
      var msg = '마이크를 켤 수 없어요.';
      if (name === 'NotAllowedError' || name === 'SecurityError') msg = '마이크 사용을 허용하지 않았어요.';
      else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') msg = '마이크를 찾지 못했어요.';
      else if (name === 'NotReadableError') msg = '다른 앱이 마이크를 쓰고 있어요. 그 앱을 닫고 다시 눌러 주세요.';
      showMicHelp(msg, name === 'NotFoundError' || name === 'DevicesNotFoundError' ? 'notfound' : (name === 'NotReadableError' ? 'busy' : 'denied'));
      setMicUI(false, '마이크 켜기', msg + ' 아래 안내를 따라 주세요.');
      var s = $('#micStatus'); s.className = 'status warn';
    }
  }

  function stopMic() {
    mic.on = false;
    if (mic.raf) { cancelAnimationFrame(mic.raf); mic.raf = null; }
    if (mic.stream) { mic.stream.getTracks().forEach(function (t) { t.stop(); }); mic.stream = null; }
    if (mic.ctx) { try { mic.ctx.close(); } catch (e) {} mic.ctx = null; }
    mic.analyser = null;
    setMicUI(false, '마이크 켜기', '마이크를 껐습니다. 다시 켜려면 위 버튼을 눌러 주세요.');
    setPitchMsg('마이크를 켜고 목표음으로 소리 내 보세요.', '');
    $('#pitchNote').textContent = '—';
    $('#pitchHz').textContent = '0 Hz';
    $('#gaugeMark').style.left = '50%';
    $('#gaugeFill').style.width = '0';
    $('#levelBar').style.width = '0%';
    $('#pitchCard').classList.remove('hit');
    clearPitchTrace();
  }

  function detectPitch(buf, sampleRate) {
    var N = buf.length, i, rms = 0, mean = 0;
    for (i = 0; i < N; i++) { rms += buf[i] * buf[i]; mean += buf[i]; }
    rms = Math.sqrt(rms / N); mean /= N;
    if (rms < 0.0022) return null;

    var ds = 2, M = Math.floor(N / ds);
    var y = new Float32Array(M);
    for (i = 0; i < M; i++) y[i] = ((buf[i * ds] - mean) + (buf[i * ds + 1] - mean)) / 2;

    var srr = sampleRate / ds;
    var minLag = Math.max(5, Math.floor(srr / 1100));
    var maxLag = Math.min(M - 3, Math.ceil(srr / 60));
    var d = new Float32Array(maxLag + 3);
    var tau, sum, diff;

    for (tau = minLag; tau <= maxLag + 1; tau++) {
      sum = 0;
      for (i = 0; i < M - tau; i++) { diff = y[i] - y[i + tau]; sum += diff * diff; }
      d[tau] = sum;
    }

    /* YIN 누적 평균 정규화 차이 함수 */
    var cm = new Float32Array(maxLag + 3), running = 0;
    for (tau = minLag; tau <= maxLag; tau++) {
      running += d[tau];
      cm[tau] = running <= 0 ? 1 : d[tau] * (tau - minLag + 1) / running;
    }

    var TH = 0.15, pick = -1;
    for (tau = minLag + 1; tau < maxLag; tau++) {
      if (cm[tau] < TH) {
        while (tau + 1 < maxLag && cm[tau + 1] < cm[tau]) tau++;
        pick = tau; break;
      }
    }
    if (pick < 0) {
      var bm = 1e9;
      for (tau = minLag + 1; tau < maxLag; tau++) { if (cm[tau] < bm) { bm = cm[tau]; pick = tau; } }
      if (pick < 0) return null;
    }

    var shift = 0;
    if (pick > minLag + 1 && pick < maxLag - 1) {
      var y1 = d[pick - 1], y2 = d[pick], y3 = d[pick + 1];
      var den = (y1 - 2 * y2 + y3);
      if (den !== 0) {
        shift = 0.5 * (y1 - y3) / den;
        if (shift > 0.5) shift = 0.5; if (shift < -0.5) shift = -0.5;
      }
    }
    var period = (pick + shift) / srr;
    return { freq: 1 / period, rms: rms, clarity: 1 - cm[pick] };
  }

  function median(arr) {
    var s = arr.slice().sort(function (a, b) { return a - b; });
    return s[Math.floor(s.length / 2)];
  }

  function micLoop(ts) {
    if (!mic.on || !mic.analyser) return;
    mic.raf = requestAnimationFrame(micLoop);
    if (ts - mic.lastShow < 45) return;
    mic.lastShow = ts;

    mic.analyser.getFloatTimeDomainData(mic.buf);
    var res = detectPitch(mic.buf, mic.ctx.sampleRate);
    var level = res ? Math.min(1, res.rms * 9) : 0;
    $('#levelBar').style.width = (level * 100).toFixed(0) + '%';

    if (!res || !res.freq || !isFinite(res.freq) || res.freq < 60 || res.freq > 1400) {
      if (!mic.hist.length) {
        setPitchMsg('소리를 조금 더 크고 길게 내 보세요.', '');
        $('#pitchNote').textContent = '—';
        $('#pitchHz').textContent = '0 Hz';
      }
      return;
    }

    mic.hist.push(res.freq);
    if (mic.hist.length > 6) mic.hist.shift();
    var f = median(mic.hist);

    var midi = Math.round(69 + 12 * Math.log2(f / 440));
    var cents = 1200 * Math.log2(f / freqOf(state.target));
    var oct = 0;
    while (cents > 600) { cents -= 1200; oct++; }
    while (cents < -600) { cents += 1200; oct--; }

    $('#pitchNote').textContent = midiKo(midi) + ' · ' + midiName(midi);
    $('#pitchHz').textContent = f.toFixed(1) + ' Hz';
    var shown = Math.round(cents) === 0 ? 0 : Math.round(cents);
    $('#pitchCentsTxt').textContent = '목표음과 ' + (shown > 0 ? '+' : '') + shown + '센트' +
      (oct > 0 ? ' · 한 옥타브 위' : oct < 0 ? ' · 한 옥타브 아래' : '');

    var clamped = Math.max(-50, Math.min(50, cents));
    var pct = 50 + clamped;
    $('#gaugeMark').style.left = pct + '%';
    $('#gaugeMark').style.background = Math.abs(cents) <= 12 ? '#3f7a52' : (Math.abs(cents) <= 30 ? '#b8862f' : '#b03a2e');
    $('#gaugeFill').style.width = Math.abs(clamped) + '%';
    $('#gaugeFill').style.left = (cents < 0 ? pct : 50) + '%';

    var abs = Math.abs(cents);
    if (abs <= 12) {
      setPitchMsg('정확해요!', 'good');
      if (!mic.goodSince) mic.goodSince = ts;
      if (ts - mic.goodSince > 420 && ts - mic.lastBurst > 1600) {
        mic.lastBurst = ts;
        celebrate();
        markPractice('pitch');
      }
    } else if (abs > 40) {
      mic.goodSince = 0;
      setPitchMsg(cents < 0 ? '많이 낮아요 — 숨을 조금 더 얹어 보세요.' : '많이 높아요 — 힘을 빼고 살짝 내려 보세요.', cents < 0 ? 'low' : 'high');
    } else if (cents < 0) {
      mic.goodSince = 0;
      setPitchMsg('조금 낮아요 — 조금만 올려 보세요.', 'low');
    } else {
      mic.goodSince = 0;
      setPitchMsg('조금 높아요 — 조금만 내려 보세요.', 'high');
    }
    if (abs <= 25) markPractice('pitch');

    trace.vals.push(Math.max(-50, Math.min(50, cents)));
    if (trace.vals.length > 220) trace.vals.shift();
    var tb = $('#pitchTraceBox');
    if (tb) tb.classList.add('has-data');
    drawPitchTrace();
  }

  /* ── 음정 흔들림 그래프 ───────────────────── */
  var trace = { vals: [] };

  function clearPitchTrace() {
    trace.vals.length = 0;
    var box = $('#pitchTraceBox');
    if (box) box.classList.remove('has-data');
    drawPitchTrace();
  }

  function drawPitchTrace() {
    var c = $('#pitchTrace');
    if (!c) return;
    var rect = c.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var W = Math.round(rect.width * dpr), H = Math.round(rect.height * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    var g = c.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, W, H);

    var mid = H / 2;
    var pad = 7 * dpr;
    /* 0센트 띠(±12센트) — 여기 안에 머물면 음정이 맞은 것 */
    g.fillStyle = 'rgba(47,150,104,.11)';
    g.fillRect(0, mid - H * 0.24, W, H * 0.48);
    g.strokeStyle = 'rgba(92,60,124,.18)';
    g.lineWidth = 1 * dpr;
    g.beginPath(); g.moveTo(0, mid); g.lineTo(W, mid); g.stroke();

    var vals = trace.vals;
    if (!vals.length) return;
    var n = 160;
    var arr = vals.slice(-n);
    var stepX = W / Math.max(1, n - 1);
    var x0 = W - (arr.length - 1) * stepX;
    var yOf = function (v) { return mid - (v / 50) * (H / 2 - pad * 0.7); };

    g.beginPath();
    g.moveTo(x0, mid);
    for (var i = 0; i < arr.length; i++) g.lineTo(x0 + i * stepX, yOf(arr[i]));
    g.lineTo(x0 + (arr.length - 1) * stepX, mid);
    g.closePath();
    var grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, 'rgba(160,116,238,.20)');
    grad.addColorStop(1, 'rgba(160,116,238,0)');
    g.fillStyle = grad;
    g.fill();

    g.beginPath();
    for (var k = 0; k < arr.length; k++) {
      var x = x0 + k * stepX, y = yOf(arr[k]);
      if (k === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.strokeStyle = '#8b64e8';
    g.lineWidth = 2 * dpr;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.stroke();

    var lastV = arr[arr.length - 1];
    var lx = Math.max(pad, Math.min(W - pad, x0 + (arr.length - 1) * stepX));
    var ly = yOf(lastV);
    var abs = Math.abs(lastV);
    var dot = abs <= 12 ? '#2f9668' : (abs <= 25 ? '#e2a021' : '#ef5b83');
    g.globalAlpha = 0.22;
    g.fillStyle = dot;
    g.beginPath(); g.arc(lx, ly, 9 * dpr, 0, Math.PI * 2); g.fill();
    g.globalAlpha = 1;
    g.fillStyle = dot;
    g.beginPath(); g.arc(lx, ly, 3.6 * dpr, 0, Math.PI * 2); g.fill();
  }

  function setPitchMsg(text, cls) {
    var el = $('#pitchMsg');
    el.textContent = text;
    el.className = 'pitch-msg' + (cls ? ' ' + cls : '');
  }

  function celebrate() {
    var card = $('#pitchCard');
    var burst = $('#burst');
    card.classList.remove('hit');
    void card.offsetWidth;
    card.classList.add('hit');
    setTimeout(function () { card.classList.remove('hit'); }, 900);

    var ring = $('#ringBurst');
    if (ring) {
      ring.classList.remove('go');
      void ring.offsetWidth;
      ring.classList.add('go');
      setTimeout(function () { ring.classList.remove('go'); }, 1150);
    }

    burst.innerHTML = '';
    var icons = ['✦', '★', '✧', '♪', '✷', '♬'];
    for (var i = 0; i < 9; i++) {
      var s = document.createElement('span');
      s.textContent = icons[i % icons.length];
      var ang = (Math.PI * 2 * i) / 9 + Math.random() * 0.4;
      var dist = 46 + Math.random() * 46;
      s.style.setProperty('--dx', Math.cos(ang) * dist + 'px');
      s.style.setProperty('--dy', (Math.sin(ang) * dist - 18) + 'px');
      s.style.setProperty('--rot', (Math.random() * 240 - 120) + 'deg');
      s.style.color = i % 3 === 0 ? '#2f9668' : (i % 3 === 1 ? '#f2a71b' : '#ef5b83');
      s.className = 'go';
      s.style.animationDelay = (i * 25) + 'ms';
      burst.appendChild(s);
    }
    setTimeout(function () { burst.innerHTML = ''; }, 1200);
  }

  $('#micBtn').addEventListener('click', toggleMic);

  /* ── 복식호흡 타이머 ──────────────────────── */
  var breath = { active: false, phase: '', start: 0, dur: 0, exhale: 8, cycles: 0, raf: null, ring: null, phases: [] };
  var RING_C = 2 * Math.PI * 52;

  var PHASE = {
    inhale: { label: '들이마시기', tip: '코로 4초, 배가 먼저 나오게', cls: 'phase-in', dur: 4 },
    hold:   { label: '멈춤', tip: '목에 힘 빼고 그대로 2초', cls: 'phase-hold', dur: 2 },
    exhale: { label: '내쉬기', tip: '‘스~’ 하고 가늘고 길게', cls: 'phase-out', dur: 8 },
    rest:   { label: '잠깐 쉼', tip: '어깨를 풀고 다음 숨을 준비', cls: '', dur: 2 }
  };

  function breathStart() {
    if (breath.active) { stopBreath(); return; }
    breath.active = true;
    breath.cycles = 0;
    $('#breathCycles').textContent = '0회';
    $('#breathBtn').textContent = '호흡 멈춤';
    $('#breathBtn').setAttribute('aria-pressed', 'true');
    $('#breathBtn').classList.add('off');
    startPhase('inhale');
    breath.raf = requestAnimationFrame(breathLoop);
    markPractice('breath');
  }

  function startPhase(name) {
    breath.phase = name;
    breath.start = performance.now();
    breath.dur = (name === 'exhale' ? breath.exhale : PHASE[name].dur) * 1000;
    var card = $('.breath-card');
    card.className = 'card breath-card ' + PHASE[name].cls;
    $('#breathPhase').textContent = PHASE[name].label;
    $('#breathTip').textContent = PHASE[name].tip;
    $('#breathUnit').textContent = '초';
  }

  function breathLoop(now) {
    if (!breath.active) return;
    var el = now - breath.start;
    var p = Math.min(1, el / breath.dur);
    var remain = Math.max(0, Math.ceil((breath.dur - el) / 1000));

    $('#breathCount').textContent = remain;
    var ring = $('#breathRing');
    ring.style.strokeDashoffset = (RING_C * p).toFixed(1);

    animateLungs(breath.phase, p);

    if (p >= 1) {
      if (breath.phase === 'inhale') startPhase('hold');
      else if (breath.phase === 'hold') startPhase('exhale');
      else if (breath.phase === 'exhale') {
        breath.cycles++;
        $('#breathCycles').textContent = breath.cycles + '회';
        startPhase('rest');
      } else {
        startPhase('inhale');
      }
    }
    breath.raf = requestAnimationFrame(breathLoop);
  }

  function animateLungs(phase, p) {
    var k;
    if (phase === 'inhale') k = p;
    else if (phase === 'hold') k = 1;
    else if (phase === 'exhale') k = 1 - p;
    else k = 0;
    var lungS = 0.84 + 0.3 * k;
    var diaY = 8 * k - 2;
    var bellyS = 0.9 + 0.34 * k;
    var l1 = $('#lungL'), l2 = $('#lungR');
    if (l1) l1.style.transform = 'scale(' + lungS.toFixed(3) + ')';
    if (l2) l2.style.transform = 'scale(' + lungS.toFixed(3) + ')';
    var dia = $('#diaphragm');
    if (dia) dia.style.transform = 'translateY(' + diaY.toFixed(1) + 'px)';
    var belly = $('#belly');
    if (belly) belly.style.transform = 'scale(' + bellyS.toFixed(3) + ', 1)';
    $('#airIn').setAttribute('opacity', phase === 'inhale' ? '1' : (phase === 'hold' ? '0.5' : '0'));
    var ba = $('#bellyArrows'); if (ba) ba.setAttribute('opacity', phase === 'inhale' ? String(0.9 * k) : '0');
    $('#airOut').setAttribute('opacity', phase === 'exhale' ? '1' : '0');
  }

  function stopBreath() {
    breath.active = false;
    if (breath.raf) { cancelAnimationFrame(breath.raf); breath.raf = null; }
    $('#breathBtn').textContent = '호흡 시작';
    $('#breathBtn').setAttribute('aria-pressed', 'false');
    $('#breathBtn').classList.remove('off');
    $('.breath-card').className = 'card breath-card';
    $('#breathPhase').textContent = '준비';
    $('#breathCount').textContent = '0';
    $('#breathTip').textContent = '시작 버튼을 누르면 바로 들이마시기가 시작됩니다.';
    $('#breathRing').style.strokeDashoffset = RING_C;
    animateLungs('rest', 0);
    $('#airIn').setAttribute('opacity', '0');
    $('#airOut').setAttribute('opacity', '0');
    var ba = $('#bellyArrows'); if (ba) ba.setAttribute('opacity', '0');
  }

  $('#breathBtn').addEventListener('click', breathStart);
  $$('.seg-btn[data-exh]').forEach(function (b) {
    b.addEventListener('click', function () {
      breath.exhale = parseInt(b.getAttribute('data-exh'), 10);
      $$('.seg-btn[data-exh]').forEach(function (o) {
        var on = o === b;
        o.classList.toggle('is-on', on);
        o.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      try { localStorage.setItem(STORE + '.exhale', String(breath.exhale)); } catch (e) {}
    });
  });

  /* ── 녹음 ─────────────────────────────────── */
  var rec = { stream: null, mr: null, chunks: [], t0: 0, timer: null, items: [], n: 0 };

  function pickMime() {
    if (!window.MediaRecorder) return '';
    var cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
    for (var i = 0; i < cands.length; i++) {
      try { if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(cands[i])) return cands[i]; } catch (e) {}
    }
    return '';
  }

  async function toggleRec() {
    if (rec.mr && rec.mr.state === 'recording') { stopRec(); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      setRecStatus('이 브라우저에서는 녹음을 쓸 수 없습니다. 크롬·사파리 최신 버전에서 열어 주세요.', true);
      return;
    }
    try {
      setRecStatus('마이크를 준비하고 있어요…');
      rec.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      var mime = pickMime();
      rec.mr = mime ? new MediaRecorder(rec.stream, { mimeType: mime }) : new MediaRecorder(rec.stream);
      rec.chunks = [];
      rec.mr.ondataavailable = function (e) { if (e.data && e.data.size) rec.chunks.push(e.data); };
      rec.mr.onstop = finishRec;
      rec.mr.start();
      rec.t0 = Date.now();
      $('#recBtn').classList.add('is-rec');
      $('#recBtn').setAttribute('aria-pressed', 'true');
      $('#recLabel').textContent = '녹음 정지';
      $('#recTimer').hidden = false;
      $('#recTimer').textContent = '0:00';
      setRecStatus('녹음 중입니다. 발성해 보세요.');
      rec.timer = setInterval(function () {
        var s = Math.floor((Date.now() - rec.t0) / 1000);
        $('#recTimer').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      }, 250);
    } catch (err) {
      var msg = '마이크를 켤 수 없어요. 브라우저에서 마이크 사용을 허용해 주세요.';
      if (err && err.name === 'NotFoundError') msg = '마이크를 찾지 못했어요.';
      if (err && err.name === 'NotReadableError') msg = '다른 앱이 마이크를 쓰고 있어요.';
      setRecStatus(msg, true);
      stopRecIfNeeded(true);
    }
  }

  function stopRec() {
    if (rec.mr && rec.mr.state === 'recording') {
      try { rec.mr.stop(); } catch (e) {}
    }
    if (rec.timer) { clearInterval(rec.timer); rec.timer = null; }
    $('#recBtn').classList.remove('is-rec');
    $('#recBtn').setAttribute('aria-pressed', 'false');
    $('#recLabel').textContent = '녹음 시작';
    $('#recTimer').hidden = true;
    if (rec.stream) { rec.stream.getTracks().forEach(function (t) { t.stop(); }); rec.stream = null; }
  }

  function stopRecIfNeeded(force) {
    if (rec.mr && rec.mr.state === 'recording' && (force || currentTab !== 'breath')) stopRec();
  }

  function finishRec() {
    if (!rec.chunks.length) { setRecStatus('녹음된 소리가 없습니다. 다시 해 보세요.', true); return; }
    var type = (rec.mr && rec.mr.mimeType) || 'audio/webm';
    var blob = new Blob(rec.chunks, { type: type });
    var url = URL.createObjectURL(blob);
    var dur = Math.max(1, Math.round((Date.now() - rec.t0) / 1000));
    rec.n++;
    var item = { url: url, dur: dur, name: '녹음 ' + rec.n, type: type };
    rec.items.unshift(item);
    renderRecs();
    setRecStatus('녹음했습니다. 아래에서 바로 들어 보세요. 마음에 들면 ‘저장’을 눌러 기기에 보관하세요.');
    markPractice('rec');
  }

  function renderRecs() {
    var list = $('#recList');
    if (!list) return;
    if (!rec.items.length) {
      list.innerHTML = '<li class="rec-empty">아직 녹음이 없습니다. 위 버튼을 눌러 첫 녹음을 해 보세요.</li>';
      return;
    }
    list.innerHTML = rec.items.map(function (it, i) {
      var ext = it.type.indexOf('mp4') >= 0 ? 'm4a' : (it.type.indexOf('ogg') >= 0 ? 'ogg' : 'webm');
      return '<li class="rec-item">' +
        '<span class="rec-name">' + it.name + ' · ' + Math.floor(it.dur / 60) + ':' + String(it.dur % 60).padStart(2, '0') + '</span>' +
        '<a class="mini-btn rec-play" href="' + it.url + '" download="발성녹음-' + it.name.replace(/\s/g, '') + '.' + ext + '">저장</a>' +
        '<button class="rec-del" data-i="' + i + '" aria-label="' + it.name + ' 삭제">✕</button>' +
        '<audio controls preload="metadata" src="' + it.url + '"></audio>' +
        '</li>';
    }).join('');
    $$('.rec-del', list).forEach(function (b) {
      b.addEventListener('click', function () {
        var i = parseInt(b.getAttribute('data-i'), 10);
        var it = rec.items[i];
        if (it) { try { URL.revokeObjectURL(it.url); } catch (e) {} }
        rec.items.splice(i, 1);
        renderRecs();
      });
    });
  }

  function setRecStatus(msg, warn) {
    var s = $('#recStatus');
    s.textContent = msg;
    s.className = 'status' + (warn ? ' warn' : '');
  }

  $('#recBtn').addEventListener('click', toggleRec);
  renderRecs();

  /* ── 오늘의 연습 기록 ─────────────────────── */
  function dayKey(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function readLog() {
    try { return JSON.parse(localStorage.getItem(LOG) || '{}') || {}; } catch (e) { return {}; }
  }
  function writeLog(o) {
    try {
      var keys = Object.keys(o).sort();
      if (keys.length > 60) { var cut = {}; keys.slice(-60).forEach(function (k) { cut[k] = o[k]; }); o = cut; }
      localStorage.setItem(LOG, JSON.stringify(o));
    } catch (e) {}
  }

  var ITEMS = ['sing', 'pitch', 'breath', 'rec'];

  function markPractice(item) {
    if (ITEMS.indexOf(item) < 0) return;
    var log = readLog(), k = dayKey();
    if (!log[k]) log[k] = {};
    if (log[k][item]) return;
    log[k][item] = true;
    writeLog(log);
    refreshLog();
  }

  function refreshLog() {
    var log = readLog(), k = dayKey();
    var today = log[k] || {};
    var count = ITEMS.filter(function (i) { return today[i]; }).length;

    $$('#practiceList input').forEach(function (inp) {
      inp.checked = !!today[inp.getAttribute('data-item')];
    });
    $('#practiceSummary').textContent = '오늘 ' + count + ' / 4' + (count === 4 ? ' · 모두 마쳤어요! 🎉' : '');

    var d = new Date();
    var wd = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
    $('#todayLabel').textContent = '오늘 · ' + d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + wd + ')';

    var row = $('#weekRow');
    var html = '';
    for (var i = 6; i >= 0; i--) {
      var dd = new Date(d.getFullYear(), d.getMonth(), d.getDate() - i);
      var key = dayKey(dd);
      var entry = log[key] || {};
      var n = ITEMS.filter(function (x) { return entry[x]; }).length;
      var cls = 'week-cell' + (n > 0 ? ' done' : '') + (i === 0 ? ' today' : '');
      html += '<i class="' + cls + '"><b>' + ['일', '월', '화', '수', '목', '금', '토'][dd.getDay()] + '</b>' + (n ? n + '/4' : '–') + '</i>';
    }
    row.innerHTML = html;
  }

  $$('#practiceList input').forEach(function (inp) {
    inp.addEventListener('change', function () {
      var log = readLog(), k = dayKey();
      if (!log[k]) log[k] = {};
      log[k][inp.getAttribute('data-item')] = inp.checked;
      writeLog(log);
      refreshLog();
    });
  });

  /* ── 시작 ─────────────────────────────────── */
  function init() {
    loadState();
    try {
      var ex = localStorage.getItem(STORE + '.exhale');
      if (ex) {
        breath.exhale = parseInt(ex, 10) || 8;
        $$('.seg-btn[data-exh]').forEach(function (b) {
          var on = parseInt(b.getAttribute('data-exh'), 10) === breath.exhale;
          b.classList.toggle('is-on', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      }
    } catch (e) {}

    if (state.top < state.start + 2) state.top = Math.min(88, state.start + 2);
    syncVoiceUI(); syncPatternUI(); syncOptionUI(); syncTargetUI();
    syncDemoUI();
    renderPiano();
    refreshLog();
    $('#breathRing').style.strokeDashoffset = RING_C;
    animateLungs('rest', 0);

    /* 도감 목차 부드럽게 이동 */
    $$('.toc-chip').forEach(function (a) {
      a.addEventListener('click', function (ev) {
        var id = a.getAttribute('href');
        var t = id ? document.querySelector(id) : null;
        if (t) { ev.preventDefault(); t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      });
    });

    /* 처음 안내 */
    syncSetupSummary();
    setStatus('⚙️ 설정에서 성부·패턴을 고르고 ▶ 시작을 누르세요.');

    /* 표지 화면 — 앱을 열면 먼저 보여 주고, ‘연습 시작하기’에서 본문으로 */
    bindCover();
    var wrapEl = $('.wrap');
    if (wrapEl) wrapEl.setAttribute('aria-hidden', 'true');
    drawWave(0);
    drawPitchTrace();

    /* 오디오 미리 준비 — 첫 화면을 그린 뒤 바로 AudioContext·리버브 임펄스를 만들어 둡니다. */
    setTimeout(prewarmAudio, 0);
  }

  init();

  window.__vp = {
    get state() { return state; },
    get play() { return play; },
    get audio() { return audio; },
    get demo() { return demo; },
    get wave() { return wave; },
    playDemo: playDemo,
    stopDemo: stopDemo,
    playPiano: playPiano,
    showCover: showCover,
    hideCover: hideCover
  };
})();
