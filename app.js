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
    pattern: 'scale', mode: 'once', bpm: 80, prelude: true, target: 60, follow: false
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

  /* ── 오디오 엔진 ──────────────────────────── */
  var audio = { ctx: null, master: null, voices: [] };

  function makeImpulse(ctx, seconds, decay) {
    var rate = ctx.sampleRate, len = Math.floor(rate * seconds);
    var buf = ctx.createBuffer(2, len, rate);
    for (var ch = 0; ch < 2; ch++) {
      var d = buf.getChannelData(ch);
      for (var i = 0; i < len; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  function ensureAudio() {
    if (audio.ctx) return audio.ctx;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    var ctx = new Ctx();
    var master = ctx.createGain(); master.gain.value = 0.8;
    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 24; comp.ratio.value = 3.2;
    comp.attack.value = 0.005; comp.release.value = 0.3;
    master.connect(comp); comp.connect(ctx.destination);

    var conv = ctx.createConvolver();
    try { conv.buffer = makeImpulse(ctx, 1.5, 2.8); } catch (e) {}
    var wet = ctx.createGain(); wet.gain.value = 0.14;
    master.connect(conv); conv.connect(wet); wet.connect(comp);

    audio.ctx = ctx; audio.master = master;
    return ctx;
  }

  function playPiano(midi, when, dur, vel) {
    var ctx = ensureAudio();
    if (!ctx) return;
    var f = freqOf(midi);
    var t = Math.max(when, ctx.currentTime + 0.012);
    var v = (vel == null ? 0.95 : vel);

    var noteGain = ctx.createGain();
    noteGain.gain.setValueAtTime(0, t);
    noteGain.gain.linearRampToValueAtTime(0.5 * v, t + 0.008);
    var body = Math.max(0.55, dur * 1.35);
    noteGain.gain.exponentialRampToValueAtTime(0.0008, t + body + 0.45);

    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(7000, f * 9 + 900), t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(900, f * 2.2), t + body);
    lp.Q.value = 0.5;

    noteGain.connect(lp); lp.connect(audio.master);

    var partials = [
      [1, 1.0, 1.9], [2, 0.44, 1.7], [3, 0.2, 1.4],
      [4, 0.1, 1.15], [5, 0.055, 1.0], [6, 0.03, 0.9]
    ];
    var made = [];
    partials.forEach(function (p, idx) {
      var o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f * p[0];
      o.detune.value = (idx === 0 ? (Math.random() * 5 - 2.5) : (Math.random() * 8 - 4));
      var g = ctx.createGain();
      var peak = 0.22 * p[1] * v;
      var dec = Math.min(2.6, Math.max(0.3, body * p[2]));
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.006 + idx * 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dec + 0.3);
      o.connect(g); g.connect(noteGain);
      o.start(t); o.stop(t + dec + 0.45);
      made.push(o);
    });
    /* 살짝 부드러운 어택(해머) */
    try {
      var nlen = Math.floor(ctx.sampleRate * 0.05);
      var nb = ctx.createBuffer(1, nlen, ctx.sampleRate);
      var nd = nb.getChannelData(0);
      for (var i = 0; i < nlen; i++) nd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / nlen, 4);
      var ns = ctx.createBufferSource(); ns.buffer = nb;
      var nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = Math.min(5200, f * 6); nf.Q.value = 0.9;
      var ng = ctx.createGain(); ng.gain.value = 0.035 * v;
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

  /* ── 반주 재생 ────────────────────────────── */
  var play = { active: false, events: [], keys: [], startAt: 0, idx: 0, timer: null, raf: null, lastKey: null, lastMidiSet: '' };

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
    if (state.prelude) {
      [0, 4, 7].forEach(function (d, i) {
        events.push({ midi: state.start + d, t: t + i * 0.02, dur: step * 2.1, key: state.start, pre: true, keyIdx: -1 });
      });
      t += step * 2.3;
    }
    keys.forEach(function (key, ki) {
      var notes = pat.steps.map(function (d) { return key + MAJOR[d]; });
      notes.forEach(function (midi, ni) {
        var last = (ni === notes.length - 1);
        var dur = last ? step * 1.75 : step * 0.9;
        events.push({ midi: midi, t: t, dur: dur, key: key, pre: false, keyIdx: ki });
        t += dur;
      });
      if (state.mode === 'climb') t += step * 0.5;
    });
    return { events: events, keys: keys, total: t };
  }

  function fmtKey(m) { return midiName(m) + ' (' + midiKo(m) + ')'; }

  function startPlayback() {
    var ctx = ensureAudio();
    if (!ctx) { setStatus('이 브라우저에서는 소리를 낼 수 없어요. 다른 브라우저로 열어 주세요.', 'warn'); return; }
    if (ctx.state === 'suspended') ctx.resume();

    var seq = buildSequence();
    play.events = seq.events;
    play.keys = seq.keys;
    play.idx = 0;
    play.startAt = ctx.currentTime + 0.18;
    play.active = true;
    play.lastKey = null;
    play.lastMidiSet = '';

    $$('.play-btn')[0].classList.add('is-on');
    var pb = $('#playBtn');
    pb.setAttribute('aria-pressed', 'true');
    $('#playIco').textContent = '■';
    $('#playLabel').textContent = '멈춤';
    $('.key-now-box').classList.add('playing');

    var vname = VOICES[state.voice].name;
    var how = state.mode === 'once' ? '한 번' : ('반음씩 ' + seq.keys.length + '개 키');
    setStatus(vname + ' · ' + PATTERNS[state.pattern].name + ' · ' + state.bpm + ' BPM · ' + how);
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
    var ahead = now + 0.35;
    while (play.idx < play.events.length && (play.startAt + play.events[play.idx].t) < ahead) {
      var e = play.events[play.idx];
      if (play.startAt + e.t >= now - 0.2) playPiano(e.midi, play.startAt + e.t, e.dur, e.pre ? 0.7 : 0.95);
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
    for (var i = 0; i < play.events.length; i++) {
      var e = play.events[i];
      if (el >= e.t && el < e.t + e.dur) {
        act.push(e.midi);
        if (!e.pre) curKey = e;
      }
    }
    setPianoActive(act);
    if (curKey) {
      var label = midiName(curKey.key);
      if (play.lastKey !== curKey.key) {
        play.lastKey = curKey.key;
        $('#keyNow').textContent = label;
        if (state.mode === 'climb') $('#keyProg').textContent = (curKey.keyIdx + 1) + ' / ' + play.keys.length;
        if (state.follow) setTarget(curKey.key);
      }
    }
    play.raf = requestAnimationFrame(highlightTick);
  }

  function stopPlayback(silent) {
    play.active = false;
    if (play.timer) { clearInterval(play.timer); play.timer = null; }
    if (play.raf) { cancelAnimationFrame(play.raf); play.raf = null; }
    if (audio.ctx) silenceAll(0.05);
    var pb = $('#playBtn');
    if (pb) {
      pb.classList.remove('is-on');
      pb.setAttribute('aria-pressed', 'false');
      $('#playIco').textContent = '▶';
      $('#playLabel').textContent = '발성 반주 시작';
    }
    var kb = $('.key-now-box'); if (kb) kb.classList.remove('playing');
    setPianoActive([]);
    if (!silent) { /* 상태 문구는 호출한 쪽에서 */ }
  }

  function setStatus(msg, cls) {
    var s = $('#singStatus');
    if (!s) return;
    s.textContent = msg;
    s.className = 'status' + (cls ? ' ' + cls : '');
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
      var next = k + 1 < whites.length ? whites[k + 1] : null;
      if (next != null && next - whites[k] === 1) {
        var left = (k + 1) * wPct - bW / 2;
        html += '<div class="bkey" data-midi="' + next + '" style="left:' + left.toFixed(3) + '%;width:' + bW.toFixed(3) + '%"></div>';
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
  }

  function syncPatternUI() {
    $$('.pattern').forEach(function (b) {
      var on = b.getAttribute('data-pattern') === state.pattern;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('#patternHint').textContent = PATTERN_HINT[state.pattern];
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
    if (!play.active) {
      $('#keyNow').textContent = midiName(state.start);
      $('#keyProg').textContent = '';
    }
  }

  function syncTargetUI() {
    $('#targetName').textContent = midiName(state.target);
    $('#targetKo').textContent = midiKo(state.target) + ' · 목표음';
  }

  function setTarget(m) {
    state.target = Math.max(36, Math.min(88, m));
    syncTargetUI();
    saveState();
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
    state.prelude = this.checked; saveState();
  });
  $('#followToggle').addEventListener('change', function () {
    state.follow = this.checked; saveState();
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
    playPiano(state.target, audio.ctx ? audio.ctx.currentTime + 0.05 : 0, 1.3, 0.9);
    if (audio.ctx && audio.ctx.state === 'suspended') audio.ctx.resume();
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
      s.style.color = i % 3 === 0 ? '#3f7a52' : (i % 3 === 1 ? '#c08a34' : '#b4472e');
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
    setStatus('성부와 패턴을 고른 뒤 시작을 눌러 주세요.');
  }

  init();

  window.__vp = { get state() { return state; }, get play() { return play; }, get audio() { return audio; } };
})();
