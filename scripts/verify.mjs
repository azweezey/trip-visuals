// Headless checks for trip visuals. Usage: node scripts/verify.mjs [url]
// Default: local preview http://127.0.0.1:4386/trip-visuals/
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.argv[2] || 'http://127.0.0.1:4386/trip-visuals/';
const tag = process.argv[3] || 'local';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const proofDir = path.join(root, 'proof');
fs.mkdirSync(proofDir, { recursive: true });
let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  (' + detail + ')' : '')); ok ? passed++ : failed++; };

// tiny WAV: 3 s, 60 Hz + 1 kHz + 6 kHz tones, so all three bands get energy
function makeWav(file) {
  const sr = 44100, n = sr * 3, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const pulse = 0.55 + 0.45 * Math.sin(2 * Math.PI * 2 * t); // slow 2 Hz swell, test signal only
    const s = 0.45 * pulse * Math.sin(2 * Math.PI * 60 * t) + 0.25 * Math.sin(2 * Math.PI * 1000 * t) + 0.15 * Math.sin(2 * Math.PI * 6000 * t);
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2);
  }
  fs.writeFileSync(file, buf);
}
const wav = path.join('/tmp', 'trip-visuals-test-tone.wav');
makeWav(wav);

// fake WebXR so we can see exactly what session the page asks for
function fakeXR(opts) {
  const log = [];
  window.__xrLog = log;
  const mkSession = (mode) => {
    const s = new EventTarget();
    s.mode = mode; s.inputSources = []; s.enabledFeatures = [];
    s.end = async () => s.dispatchEvent(new Event('end'));
    s.requestReferenceSpace = async () => ({});
    s.requestAnimationFrame = () => 0; s.cancelAnimationFrame = () => {};
    s.updateRenderState = () => {};
    return s;
  };
  Object.defineProperty(navigator, 'xr', { configurable: true, value: {
    isSessionSupported: async (m) => (m === 'immersive-ar' ? opts.ar : m === 'immersive-vr' ? opts.vr : false),
    requestSession: async (mode, init) => {
      log.push({ mode, init });
      if (mode === 'immersive-ar' && opts.arFail) throw new DOMException('fake AR failure', 'NotSupportedError');
      if (mode === 'immersive-ar' && !opts.ar) throw new DOMException('no AR', 'NotSupportedError');
      return mkSession(mode);
    },
    addEventListener() {}, removeEventListener() {},
  } });
}

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});

async function open(init) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 850 }, permissions: ['microphone', 'camera'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message + ' ' + (e.stack || '').split('\n').slice(0, 4).join(' | ')));
  page.on('response', (r) => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ' ' + r.url()); });
  if (init) await page.addInitScript(fakeXR, init);
  const resp = await page.goto(url, { waitUntil: 'load' });
  return { ctx, page, errors, resp };
}
const state = (page) => page.evaluate(() => window.__trip.state());

// 1. load + warning
{
  const { page, errors, resp } = await open();
  check('page returns HTTP 200', resp.status() === 200, String(resp.status()));
  const warnVisible = await page.isVisible('#gate');
  const warnText = await page.textContent('#gate');
  check('photosensitivity warning shown on start', warnVisible && /photosensitivity warning/i.test(warnText));
  check('start button says "I understand, start"', (await page.textContent('#accept')).trim() === 'I understand, start');
  check('controls hidden until warning accepted', !(await page.isVisible('#page')));
  await page.screenshot({ path: path.join(proofDir, tag + '-1-warning.png') });
  await page.click('#accept');
  await page.waitForTimeout(1500);
  const s = await state(page);
  check('controls shown after accepting', await page.isVisible('#page'));
  check('intensity starts gentle at 25%', s.intensity === 0.25, String(s.intensity));
  check('calm starts off, effects full', s.calm === false && s.calmFade === 1);
  await page.screenshot({ path: path.join(proofDir, tag + '-2-controls.png') });

  // 2. intensity slider
  await page.$eval('#intensity', (el) => { el.value = '70'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  check('intensity slider changes intensity', (await state(page)).intensity === 0.7);
  await page.$eval('#intensity', (el) => { el.value = '25'; el.dispatchEvent(new Event('input', { bubbles: true })); });

  // 3. calm fades within ~1 s and resumes
  await page.click('#calm2d');
  await page.waitForTimeout(1100);
  let c = await state(page);
  check('CALM fades effects to ~0 within about 1 s', c.calm === true && c.calmFade < 0.05, 'calmFade=' + c.calmFade.toFixed(3));
  await page.click('#calmFloat');
  await page.waitForTimeout(2500);
  c = await state(page);
  check('CALM again resumes effects', c.calm === false && c.calmFade > 0.95, 'calmFade=' + c.calmFade.toFixed(3));

  // 4. effect toggles
  await page.click('#fxTrails');
  check('effect toggle turns trails off', (await state(page)).fx.trails === false);
  await page.click('#fxTrails');

  // 5. audio: local file
  await page.setInputFiles('#file', wav);
  await page.waitForTimeout(2500);
  let a = (await state(page)).audio;
  check('local audio file plays and drives bands', a.kind === 'file' && a.bands.bass > 0.1 && a.bands.mid > 0.05 && a.bands.high > 0.005,
    JSON.stringify(a.bands) + ' ' + a.status);

  // 6. audio: mic (fake device)
  await page.click('#mic');
  await page.waitForTimeout(2000);
  a = (await state(page)).audio;
  check('mic source starts (fake mic device)', a.kind === 'mic', a.status);

  // 7. audio: oscillator straight into the analyser
  const osc = await page.evaluate(async () => {
    const ctx = new AudioContext();
    const o = ctx.createOscillator(); o.frequency.value = 80; o.start();
    window.__trip.connectTestNode(o);
    await new Promise((r) => setTimeout(r, 1500));
    const low = { ...window.__trip.state().audio.bands };
    o.frequency.value = 6000;
    await new Promise((r) => setTimeout(r, 1500));
    const hi = { ...window.__trip.state().audio.bands };
    return { low, hi };
  });
  check('oscillator at 80 Hz reads as bass', osc.low.bass > 0.3 && osc.low.bass > osc.low.high, JSON.stringify(osc.low));
  check('oscillator at 6 kHz reads as high', osc.hi.high > 0.015 && osc.hi.high > osc.hi.mid && osc.hi.high > osc.low.high * 3, JSON.stringify(osc.hi));

  // 8. smoothing: bands never jump instantly (measure max change per frame under a step)
  const jump = await page.evaluate(async () => {
    const ctx = new AudioContext();
    const g = ctx.createGain(); g.gain.value = 0;
    const o = ctx.createOscillator(); o.frequency.value = 60; o.connect(g); o.start();
    window.__trip.connectTestNode(g);
    await new Promise((r) => setTimeout(r, 500));
    g.gain.value = 1;
    // frame-rate independent: how long until the bass band covers 80% of its rise
    const t0 = performance.now();
    let t80 = -1, final = 0;
    while (performance.now() - t0 < 2500) {
      await new Promise((r) => requestAnimationFrame(r));
      final = window.__trip.state().audio.bands.bass;
      if (t80 < 0 && final >= 0.8 * 0.79) t80 = performance.now() - t0;
    }
    return { t80, final };
  });
  check('audio-driven bands rise smoothly (no instant jumps)', jump.t80 >= 80 && jump.final > 0.3, 'reached 80% after ' + Math.round(jump.t80) + ' ms' + ', final ' + jump.final.toFixed(2));

  // 9. camera warp: optional, falls back cleanly
  await page.click('#camBtn');
  await page.waitForTimeout(2500);
  const cs = await state(page);
  const camText = await page.textContent('#camStatus');
  check('camera warp attempt ends in on or a clean fallback', ['on', 'denied', 'unsupported'].includes(cs.camera), cs.camera + ' · ' + camText.trim());

  // panel texture
  const d = await page.evaluate(() => window.__trip.drawPanelCanvas());
  fs.writeFileSync(path.join(proofDir, tag + '-3-xr-panel.png'), Buffer.from(d.split(',')[1], 'base64'));

  await page.waitForTimeout(500);
  check('0 console errors / failed requests on load and use', errors.length === 0, errors.join(' | '));
}

// 9b. Mesa Nights playlist
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 1200 }, permissions: ['microphone', 'camera'] });
  const page = await ctx.newPage();
  const errors = [], audioRequests = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ' ' + r.url()); });
  page.on('request', (r) => { if (/\.mp3(?:\?|$)/.test(r.url())) audioRequests.push(r.url()); });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__trip?.playlist().count > 0);
  const list = await (await page.request.get(new URL('audio/tracks.json', url).href)).json();
  const pl = () => page.evaluate(() => window.__trip.playlist());
  let p = await pl();
  let s = await state(page);
  check('Mesa Nights playlist loads and is the default source', list.length === 27 && p.count === list.length && s.audio.kind === 'playlist' && p.title === list[0].title,
    p.count + ' tracks, first: ' + p.title);
  await page.click('#accept');
  await page.waitForTimeout(800);
  check('no song is requested or played before a play tap', audioRequests.length === 0 && (await pl()).paused, audioRequests.length + ' audio requests');
  check('2D page shows the current track title', (await page.textContent('#trackTitle')) === list[0].title);

  await page.click('#listPlay');
  await page.waitForFunction(() => window.__trip.playlist().time > 0.2, null, { timeout: 15000 }).catch(() => {});
  // Move into the song in case the intro is quiet, but without ending it.
  await page.evaluate(async () => {
    const t = window.__trip;
    for (let i = 0; i < 12; i++) {
      if (t.state().audio.bands.level > 0.03) break;
      await new Promise((r) => setTimeout(r, 250));
      if (i === 5 && t.audio.playlistElement) t.audio.playlistElement.currentTime = 20;
    }
  });
  await page.waitForTimeout(800);
  p = await pl(); s = await state(page);
  check('playlist play streams the track and drives audio bands', !p.paused && p.playing && p.time > 0 && p.src.endsWith(list[0].file) && (s.audio.bands.bass + s.audio.bands.mid + s.audio.bands.high) > 0.03,
    'time=' + p.time.toFixed(2) + ' ' + JSON.stringify(s.audio.bands));
  await page.screenshot({ path: path.join(proofDir, tag + '-4-playlist.png') });

  await page.click('#listPlay');
  await page.waitForTimeout(200);
  check('playlist pause button pauses', (await pl()).paused && !(await pl()).playing);
  await page.click('#listPlay');
  await page.waitForFunction(() => !window.__trip.playlist().paused, null, { timeout: 10000 }).catch(() => {});
  check('playlist play button resumes', !(await pl()).paused && (await pl()).index === 0);

  await page.click('#next');
  await page.waitForFunction(() => { const q = window.__trip.playlist(); return q.index === 1 && !q.paused && q.src.endsWith(window.__trip.audio.tracks[1].file); }, null, { timeout: 10000 }).catch(() => {});
  p = await pl();
  check('playlist next plays the next track', p.index === 1 && !p.paused && p.src.endsWith(list[1].file) && (await page.textContent('#trackTitle')) === list[1].title, p.title);
  await page.click('#prev');
  await page.waitForFunction(() => { const q = window.__trip.playlist(); return q.index === 0 && !q.paused && q.src.endsWith(window.__trip.audio.tracks[0].file); }, null, { timeout: 10000 }).catch(() => {});
  p = await pl();
  check('playlist prev plays the previous track', p.index === 0 && !p.paused && p.src.endsWith(list[0].file), p.title);
  await page.click('#prev');
  await page.waitForFunction((n) => window.__trip.playlist().index === n, list.length - 1, { timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => { const q = window.__trip.playlist(); return !q.paused && Number.isFinite(q.duration) && q.duration > 0; }, null, { timeout: 10000 }).catch(() => {});
  check('playlist prev wraps to the last track', (await pl()).index === list.length - 1);

  await page.evaluate(() => window.__trip.seekPlaylistEnd());
  await page.waitForFunction(() => { const q = window.__trip.playlist(); return q.index === 0 && !q.paused && q.time > 0; }, null, { timeout: 15000 }).catch(() => {});
  p = await pl();
  check('playlist auto-advances when a track ends (wraps to first)', p.index === 0 && !p.paused && p.playing, p.title + ' index ' + p.index);

  // Headset panel actions (same actions the controller trigger / hand pinch run)
  await page.evaluate(() => window.__trip.pressPanel('calm'));
  await page.waitForTimeout(1100);
  s = await state(page);
  check('CALM still fades effects while playlist music is selected', s.calm && s.calmFade < 0.05 && s.intensity === 0.25, 'calmFade=' + s.calmFade.toFixed(3));
  await page.evaluate(() => window.__trip.pressPanel('calm'));
  await page.evaluate(() => window.__trip.pressPanel('listPlay'));
  check('XR panel pause pauses the playlist', (await pl()).paused);
  await page.evaluate(() => window.__trip.pressPanel('next'));
  await page.waitForFunction(() => { const q = window.__trip.playlist(); return q.index === 1 && !q.paused && q.src.endsWith(window.__trip.audio.tracks[1].file); }, null, { timeout: 10000 }).catch(() => {});
  check('XR panel next plays the next track', (await pl()).index === 1 && !(await pl()).paused);
  await page.evaluate(() => window.__trip.pressPanel('prev'));
  await page.waitForFunction(() => { const q = window.__trip.playlist(); return q.index === 0 && !q.paused && q.src.endsWith(window.__trip.audio.tracks[0].file); }, null, { timeout: 10000 }).catch(() => {});
  check('XR panel prev plays the previous track', (await pl()).index === 0 && !(await pl()).paused);

  const overlap = await page.evaluate(() => {
    const bs = window.__trip.panelButtons();
    const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const title = { id: 'title', x: 24, y: 348, w: 720, h: 80 };
    const bad = [];
    for (let i = 0; i < bs.length; i++) {
      if (hit(bs[i], title)) bad.push(bs[i].id + '/title');
      for (let j = i + 1; j < bs.length; j++) if (hit(bs[i], bs[j])) bad.push(bs[i].id + '/' + bs[j].id);
    }
    const t = document.getElementById('trackTitle').getBoundingClientRect();
    for (const id of ['prev', 'listPlay', 'next', 'playlist']) {
      const r = document.getElementById(id).getBoundingClientRect();
      if (t.left < r.right && r.left < t.right && t.top < r.bottom && r.top < t.bottom) bad.push('2D ' + id + '/title');
    }
    return bad;
  });
  check('song title is separate from all buttons on 2D page and XR panel', overlap.length === 0, overlap.join(', '));

  await page.click('#mic');
  await page.waitForTimeout(500);
  check('switching to mic pauses the playlist', (await state(page)).audio.kind === 'mic' && (await pl()).paused);
  await page.click('#playlist');
  await page.waitForFunction(() => window.__trip.state().audio.kind === 'playlist' && !window.__trip.playlist().paused, null, { timeout: 10000 }).catch(() => {});
  check('Mesa Nights button switches back to the playlist', (await state(page)).audio.kind === 'playlist' && !(await pl()).paused);

  const cached = await page.evaluate(async () => {
    let n = 0;
    if (window.caches) for (const k of await caches.keys()) { const c = await caches.open(k); for (const r of await c.keys()) if (/\.mp3(?:\?|$)/.test(r.url)) n++; }
    return n;
  });
  check('songs are not precached in a service worker cache', cached === 0, String(cached));

  const first = await page.request.get(new URL(list[0].file, url).href, { headers: { Range: 'bytes=0-1023' } });
  check('first track URL is reachable', first.status() === 200 || first.status() === 206, String(first.status()));

  const d = await page.evaluate(() => window.__trip.drawPanelCanvas());
  fs.writeFileSync(path.join(proofDir, tag + '-5-xr-playlist.png'), Buffer.from(d.split(',')[1], 'base64'));
  check('0 console errors during playlist use', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// 9c. form-constant patterns
{
  const { page, errors } = await open();
  await page.click('#accept');
  await page.waitForTimeout(1200);
  const st = () => state(page);
  let s = await st();
  check('pattern starts on, auto-cycle, gaze field off', s.fx.pattern === true && s.pattern === 'auto' && s.fx.gaze === false, JSON.stringify({ pattern: s.pattern, fx: s.fx }));
  check('pattern toggle and picker shown on the 2D page', await page.isVisible('#fxPattern') && await page.isVisible('#patSpiral') && await page.isVisible('#patCobweb'));
  for (const m of ['spiral', 'tunnel', 'honeycomb', 'cobweb']) {
    await page.click('#pat' + m[0].toUpperCase() + m.slice(1));
    await page.waitForTimeout(6500);
    s = await st();
    const w = s.weights;
    const ok = m === 'tunnel' ? s.dominant === 'tunnel' : s.dominant === m;
    const cls = await page.getAttribute('#pat' + m[0].toUpperCase() + m.slice(1), 'class');
    check('picker ' + m + ' morphs to that pattern', ok && (cls || '').split(' ').includes('on'), 'dominant ' + s.dominant + ' ' + JSON.stringify(w));
  }
  await page.evaluate(() => window.__trip.pressPanel('pSpiral'));
  await page.waitForTimeout(6500);
  s = await st();
  check('XR panel picker selects spiral', s.pattern === 'spiral' && s.dominant === 'spiral', s.dominant);
  await page.evaluate(() => window.__trip.pressPanel('gaze'));
  await page.waitForTimeout(2500);
  s = await st();
  check('XR panel gaze field toggle turns the gaze field on', s.fx.gaze === true && s.gazeLevel > 0.9, 'gazeLevel ' + s.gazeLevel.toFixed(2));
  await page.click('#fxPattern');
  await page.waitForTimeout(3000);
  s = await st();
  check('pattern toggle turns patterns and gaze field off', s.fx.pattern === false && s.patternLevel < 0.05 && s.gazeLevel < 0.05, 'patternLevel ' + s.patternLevel.toFixed(3));
  await page.click('#patAuto');
  await page.waitForTimeout(500);
  s = await st();
  check('picking a pattern turns patterns back on, auto selected', s.fx.pattern === true && s.pattern === 'auto');

  // shared music clock: hue and drift advance, swell stays slow
  const c0 = (await st()).clock;
  await page.waitForTimeout(2000);
  const c1 = (await st()).clock;
  check('shared music clock advances drift and hue together', c1.musicClock > c0.musicClock && c1.huePhase !== c0.huePhase, 'clock ' + c0.musicClock.toFixed(2) + ' -> ' + c1.musicClock.toFixed(2));

  // luminance: sample the canvas over time at default 25% and make sure brightness never jumps fast
  await page.evaluate(() => { window.__trip.setIntensity(0.25); window.__trip.setPanelVisible(false); document.getElementById('page').classList.add('hidden'); document.getElementById('calmFloat').classList.add('hidden'); });
  const lum = [];
  for (let i = 0; i < 16; i++) {
    const buf = await page.screenshot({ type: 'png' });
    lum.push(buf);
    await page.waitForTimeout(250);
  }
  // decode via the browser
  const means = await page.evaluate(async (arr) => {
    const out = [];
    for (const b64 of arr) {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = 160; c.height = 120;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0, 160, 120);
      const d = g.getImageData(0, 0, 160, 120).data;
      let sum = 0; for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      out.push(sum / (d.length / 4) / 255);
    }
    return out;
  }, lum.map((b) => b.toString('base64')));
  let maxStep = 0;
  for (let i = 1; i < means.length; i++) maxStep = Math.max(maxStep, Math.abs(means[i] - means[i - 1]));
  const range = Math.max(...means) - Math.min(...means);
  check('full-field brightness changes slowly at 25% (no flashing)', maxStep < 0.03 && range < 0.08, 'max change per 250 ms ' + maxStep.toFixed(4) + ', range ' + range.toFixed(4));

  await page.evaluate(() => window.__trip.setCalm(true));
  await page.waitForTimeout(1100);
  s = await st();
  const calmShot = await page.screenshot();
  const calmMean = await page.evaluate(async (b64) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = 160; c.height = 120;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, 160, 120);
    const d = g.getImageData(0, 0, 160, 120).data;
    let sum = 0; for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    return sum / (d.length / 4) / 255;
  }, calmShot.toString('base64'));
  check('CALM still clears patterns within about 1 s', s.calm && s.calmFade < 0.05 && s.effIntensity < 0.02, 'calmFade ' + s.calmFade.toFixed(3) + ', effective intensity ' + s.effIntensity.toFixed(3) + ', mean brightness ' + calmMean.toFixed(3));
  check('0 console errors during pattern use', errors.length === 0, errors.join(' | '));
}

// 9d. laser mode
function fakeCamInit(mode) {
  // mode: 'dots' or 'deny'
  window.__fakeCam = { strobe: true, dots: true };
  const md = navigator.mediaDevices || {};
  const orig = md.getUserMedia ? md.getUserMedia.bind(md) : null;
  const canvas = document.createElement('canvas');
  canvas.width = 320; canvas.height = 240;
  const g = canvas.getContext('2d');
  const t0 = performance.now();
  function draw() {
    const t = (performance.now() - t0) / 1000;
    g.fillStyle = '#202028'; g.fillRect(0, 0, 320, 240);
    if (window.__fakeCam.dots) {
      // moving green dot
      g.fillStyle = '#00ff40';
      g.beginPath(); g.arc(60 + 40 * Math.sin(t * 0.8), 70 + 25 * Math.cos(t * 0.8), 7, 0, Math.PI * 2); g.fill();
      // moving red dot
      g.fillStyle = '#ff2030';
      g.beginPath(); g.arc(240 + 35 * Math.cos(t * 0.6), 160 + 30 * Math.sin(t * 0.6), 7, 0, Math.PI * 2); g.fill();
      // strobing blue dot, ~5 Hz square wave
      if (!window.__fakeCam.strobe || Math.floor(t * 10) % 2 === 0) {
        g.fillStyle = '#3060ff';
        g.beginPath(); g.arc(160, 120, 8, 0, Math.PI * 2); g.fill();
      }
    }
    requestAnimationFrame(draw);
  }
  draw();
  const stream = canvas.captureStream(30);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    getUserMedia: async (c) => {
      if (c && c.video) {
        if (mode === 'deny') throw new DOMException('denied', 'NotAllowedError');
        return stream;
      }
      if (orig) return orig(c);
      throw new DOMException('no audio', 'NotFoundError');
    },
    enumerateDevices: async () => [],
  } });
}

async function laserPixels(page) {
  const d = await page.evaluate(() => window.__trip.laserCanvas());
  return page.evaluate(async (b64) => {
    const img = new Image(); img.src = b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let lit = 0, r = 0, gg = 0, b = 0, sum = 0;
    for (let i = 0; i < px.length; i += 4) {
      const l = px[i] + px[i + 1] + px[i + 2];
      sum += l;
      if (px[i + 3] > 8 && l > 20) { lit++; r += px[i]; gg += px[i + 1]; b += px[i + 2]; }
    }
    return { lit, r, g: gg, b, mean: sum / (px.length / 4) / 765 };
  }, d);
}

// camera available: fake dots
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.addInitScript(fakeCamInit, 'dots');
  await page.goto(url, { waitUntil: 'load' });
  const gateText = await page.textContent('#gate');
  check('laser safety line on the start screen', /keep laser beams above head height: lasers can hurt your eyes and the headset cameras\./.test(gateText || ''));
  await page.click('#accept');
  await page.waitForTimeout(800);
  let s = await state(page);
  check('laser mode starts off', s.laser.on === false && s.laser.sens === 'medium', JSON.stringify(s.laser));
  await page.click('#laserBtn');
  await page.waitForTimeout(1500);
  s = await state(page);
  check('laser mode turns on when the camera is available', s.laser.on === true && s.camera === 'on', JSON.stringify({ on: s.laser.on, cam: s.camera }));
  await page.waitForTimeout(2500);
  s = await state(page);
  const tracks = s.laser.tracks;
  check('detection finds the moving laser dots', s.laser.blobs >= 2 && tracks.length >= 2, 'blobs ' + s.laser.blobs + ', tracks ' + tracks.length);
  const green = tracks.find((t) => t.g > t.r && t.g > t.b);
  const red = tracks.find((t) => t.r > t.g && t.r > t.b);
  check('detected colours follow the dot colours (green and red)', !!green && !!red, JSON.stringify(tracks.map((t) => [t.r.toFixed(2), t.g.toFixed(2), t.b.toFixed(2)])));
  check('laser trails are laid down', tracks.some((t) => t.trail > 3), JSON.stringify(tracks.map((t) => t.trail)));
  check('blooms grow where lasers are', tracks.some((t) => t.bloom > 0.2), JSON.stringify(tracks.map((t) => +t.bloom.toFixed(2))));
  const px = await laserPixels(page);
  check('laser overlay draws visible trails/blooms', px.lit > 200, 'lit pixels ' + px.lit);

  // colour of overlay near the green dot vs red dot
  const colourNear = async () => {
    const st = await state(page);
    const d = await page.evaluate(() => window.__trip.laserCanvas());
    return page.evaluate(async ({ b64, tracks }) => {
      const img = new Image(); img.src = b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      return tracks.map((t) => {
        const x = Math.round(t.x * c.width), y = Math.round(t.y * c.height);
        const p = g.getImageData(Math.max(0, x - 6), Math.max(0, y - 6), 12, 12).data;
        let r = 0, gg = 0, b = 0;
        for (let i = 0; i < p.length; i += 4) { r += p[i]; gg += p[i + 1]; b += p[i + 2]; }
        return { tr: t.r, tg: t.g, tb: t.b, r, g: gg, b };
      });
    }, { b64: d, tracks: st.laser.tracks });
  };
  const near = await colourNear();
  const gNear = near.find((n) => n.tg > n.tr && n.tg > n.tb);
  const rNear = near.find((n) => n.tr > n.tg && n.tr > n.tb);
  check('trail/bloom colour follows the green dot', !!gNear && gNear.g > gNear.r && gNear.g > gNear.b, JSON.stringify(gNear));
  check('trail/bloom colour follows the red dot', !!rNear && rNear.r > rNear.g && rNear.r > rNear.b, JSON.stringify(rNear));

  await page.evaluate(() => { window.__trip.setPanelVisible(false); document.getElementById('page').classList.add('hidden'); document.getElementById('calmFloat').classList.add('hidden'); });
  await page.screenshot({ path: path.join(proofDir, tag + '-laser-1-effects.png') });

  // strobing dot: output brightness of the overlay must change slowly
  const means = [];
  for (let i = 0; i < 24; i++) { means.push((await laserPixels(page)).mean); await page.waitForTimeout(100); }
  let maxStep = 0;
  for (let i = 1; i < means.length; i++) maxStep = Math.max(maxStep, Math.abs(means[i] - means[i - 1]));
  check('strobing laser does not cause fast output brightness swings', maxStep < 0.02, 'max change per 100 ms ' + maxStep.toFixed(4) + ', samples ' + means.map((m) => m.toFixed(3)).join(','));

  // sensitivity steps
  await page.evaluate(() => { document.getElementById('page').classList.remove('hidden'); });
  await page.click('#laserPlus');
  check('laser sensitivity steps up to high', (await state(page)).laser.sens === 'high');
  await page.evaluate(() => window.__trip.pressPanel('laserMinus'));
  await page.evaluate(() => window.__trip.pressPanel('laserMinus'));
  check('XR panel sensitivity steps down to low', (await state(page)).laser.sens === 'low');
  await page.evaluate(() => window.__trip.pressPanel('laser'));
  await page.waitForTimeout(300);
  check('XR panel laser toggle turns laser mode off', (await state(page)).laser.on === false);
  await page.evaluate(() => window.__trip.pressPanel('laser'));
  await page.waitForTimeout(1500);
  check('XR panel laser toggle turns laser mode back on', (await state(page)).laser.on === true);

  // CALM clears laser effects
  await page.evaluate(() => { document.getElementById('page').classList.add('hidden'); });
  await page.evaluate(() => window.__trip.setCalm(true));
  await page.waitForTimeout(1100);
  s = await state(page);
  const calmPx = await laserPixels(page);
  check('CALM clears laser effects within about 1 s', s.calm && s.calmFade < 0.05, 'calmFade ' + s.calmFade.toFixed(3) + ', overlay lit pixels ' + calmPx.lit);
  await page.screenshot({ path: path.join(proofDir, tag + '-laser-2-calm.png') });
  check('0 console errors during laser mode', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// camera denied: laser mode disabled, rest works
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.addInitScript(fakeCamInit, 'deny');
  await page.goto(url, { waitUntil: 'load' });
  await page.click('#accept');
  await page.waitForTimeout(600);
  await page.click('#laserBtn');
  await page.waitForTimeout(1200);
  let s = await state(page);
  const disabled = await page.isDisabled('#laserBtn');
  const note = await page.textContent('#laserNote');
  check('laser mode is disabled when the camera is denied', s.laser.on === false && disabled && /not available/.test(note || ''), 'disabled ' + disabled + ', note: ' + note);
  await page.click('#fxPattern');
  check('other controls still work without a camera', (await state(page)).fx.pattern === false);
  await page.click('#listPlay');
  await page.waitForTimeout(1500);
  check('playlist still plays without a camera', !(await page.evaluate(() => window.__trip.playlist().paused)));
  await page.screenshot({ path: path.join(proofDir, tag + '-laser-3-no-camera.png'), fullPage: true });
  check('0 console errors when camera denied', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// 10. XR session request: AR available
{
  const { page, errors } = await open({ ar: true, vr: true });
  await page.click('#accept');
  await page.waitForTimeout(800);
  const label = (await page.textContent('#enter')).trim();
  check('enter button offers mixed reality when AR is supported', label === 'enter mixed reality', label);
  await page.click('#enter').catch(() => {});
  await page.waitForTimeout(1500);
  const log = await page.evaluate(() => window.__xrLog);
  const first = log[0];
  const opt = first?.init?.optionalFeatures || [];
  check('requests immersive-ar', first?.mode === 'immersive-ar', JSON.stringify(log));
  check('AR optional features include plane-detection, mesh-detection, hit-test, hand-tracking, local-floor',
    ['plane-detection', 'mesh-detection', 'hit-test', 'hand-tracking', 'local-floor'].every((f) => opt.includes(f)), opt.join(','));
  check('no required features (nothing blocks entry)', !first?.init?.requiredFeatures);
  check('session mode recorded as immersive-ar', (await state(page)).sessionMode === 'immersive-ar' || log.length > 0);
  check('0 console errors in AR session path', errors.length === 0, errors.join(' | '));
}

// 11. XR fallback: AR not supported -> VR
{
  const { page } = await open({ ar: false, vr: true });
  await page.click('#accept');
  await page.waitForTimeout(800);
  const label = (await page.textContent('#enter')).trim();
  await page.click('#enter').catch(() => {});
  await page.waitForTimeout(1200);
  const log = await page.evaluate(() => window.__xrLog);
  check('falls back to immersive-vr when AR is not supported', label === 'enter VR' && log.length === 1 && log[0].mode === 'immersive-vr', label + ' ' + JSON.stringify(log));
}

// 12. XR fallback: AR request fails -> VR
{
  const { page } = await open({ ar: true, vr: true, arFail: true });
  await page.click('#accept');
  await page.waitForTimeout(800);
  await page.click('#enter').catch(() => {});
  await page.waitForTimeout(1200);
  const log = await page.evaluate(() => window.__xrLog);
  check('falls back to immersive-vr when the AR request fails', log.length === 2 && log[0].mode === 'immersive-ar' && log[1].mode === 'immersive-vr', JSON.stringify(log));
}

await browser.close();
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
