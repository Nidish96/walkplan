import { Grid } from './grid.js?v=__V__';
import { extractPlan, emptyPlan } from './extract.js?v=__V__';
import { Guide } from './guide.js?v=__V__';
import { buildGridImage, drawMinimap, PlanEditor, exportPNG, exportSVG } from './render.js?v=__V__';
import { SimSource } from './sources/sim.js?v=__V__';
import { XRSource, xrSupport } from './sources/xr.js?v=__V__';
import { PDRSource } from './sources/pdr.js?v=__V__';
import { Tracer } from './trace.js?v=__V__';
import { FrameQuality } from './vision.js?v=__V__';
import * as store from './store.js?v=__V__';

const $ = (id) => document.getElementById(id);
// replaced with the commit id by the deploy workflow
const VERSION = '__V__';
const VERSION_LABEL = VERSION === '__' + 'V__' ? 'dev' : VERSION;
// replaced with the deploy time (UTC, ISO 8601) by the deploy workflow
const BUILT = '__BUILT__';

function buildLabel() {
  const t = new Date(BUILT);
  if (BUILT === '__' + 'BUILT__' || isNaN(t)) return 'Local development copy (not a deployed build)';
  const when = t.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const mins = Math.round((Date.now() - t) / 60000);
  const ago = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
  return `Last updated ${when} (${ago}) · ${VERSION_LABEL}`;
}
const S = {
  mode: null, source: null, grid: null, guide: null, plan: emptyPlan(), gridImg: null,
  path: [], pose: null, tracking: 'ok', paused: false, prevPose: null, speed: 0, turnRate: 0,
  last: { extract: 0, guide: 0, hud: 0, img: 0 }, guideOut: null, running: false,
  tracer: null, quality: null, planId: null,
};
window.walkplan = S; // handy for debugging

// ---------------- home ----------------

async function initHome() {
  $('setStep').value = store.setting('stepLength', 0.7);
  $('setArm').value = store.setting('armOffset', 0.35);
  $('setStep').onchange = () => store.setSetting('stepLength', +$('setStep').value);
  $('setArm').onchange = () => store.setSetting('armOffset', +$('setArm').value);
  renderSaved();
  $('buildInfo').textContent = buildLabel();
  const sup = await xrSupport();
  $('btnAR').disabled = !sup.ok;
  $('arNote').textContent = sup.ok
    ? 'Best results. Uses the camera + AR tracking to find walls automatically.'
    : `Not available here: ${sup.why}`;
  if (!sup.ok) { $('btnAR').classList.remove('primary'); $('btnTrace').classList.add('primary'); }
}

function renderSaved() {
  const ul = $('savedList');
  const all = store.list();
  ul.innerHTML = '';
  if (!all.length) { ul.innerHTML = '<li class="empty">Nothing saved yet.</li>'; return; }
  for (const p of all) {
    const li = document.createElement('li');
    const area = p.plan.rooms.reduce((s, r) => s + r.area, 0);
    li.innerHTML = `<div class="name"></div><button>Open</button><button class="danger">✕</button>`;
    li.querySelector('.name').innerHTML = `<span></span><small>${new Date(p.date).toLocaleString()} · ${p.plan.walls.length} walls · ${area.toFixed(1)} m²</small>`;
    li.querySelector('.name span').textContent = p.name;
    const [open, del] = li.querySelectorAll('button');
    open.onclick = () => openPlan(p.plan, p.underlay ? await_img(p.underlay) : null, p.name, p.id);
    del.onclick = () => { if (confirm(`Delete "${p.name}"?`)) { store.remove(p.id); renderSaved(); } };
    ul.appendChild(li);
  }
}

function await_img(u) {
  // returns an underlay object whose canvas fills in once the image has loaded
  const cv = document.createElement('canvas');
  const ul = { canvas: cv, x0: u.x0, z0: u.z0, res: u.res, w: u.w, h: u.h };
  const img = new Image();
  img.onload = () => { cv.width = u.w; cv.height = u.h; cv.getContext('2d').drawImage(img, 0, 0); editor && editor.draw(); };
  img.src = u.src;
  return ul;
}

$('btnDemo').onclick = () => startScan('sim');
$('btnAR').onclick = () => startScan('xr');
$('btnTrace').onclick = () => startScan('trace');

// ---------------- scanning ----------------

async function startScan(mode) {
  S.mode = mode;
  S.grid = new Grid();
  S.guide = new Guide(S.grid);
  S.plan = emptyPlan();
  S.path = []; S.pose = null; S.prevPose = null; S.paused = false; S.gridImg = null;
  S.tracer = null; S.quality = null;
  $('btnPause').textContent = 'Pause';
  $('home').hidden = true;
  $('stage').hidden = false;
  $('simView').hidden = mode !== 'sim';
  $('camVideo').hidden = mode !== 'trace';
  $('simControls').hidden = mode !== 'sim';
  $('traceControls').hidden = mode !== 'trace';
  $('btnSkip').hidden = mode === 'trace';
  $('arrowWrap').hidden = true;
  setGuide({ msg: 'Starting…', sub: '', level: 'info' });

  try {
    if (mode === 'sim') {
      S.source = new SimSource({ view: $('simView') });
      S.source.grid = S.grid;
      S.source.autopilot = $('autopilot').checked;
      S.source.onStuck = () => { S.guide.skip(); toast('Autopilot: skipping a spot it can\'t reach'); };
      runLoop();
    } else if (mode === 'trace') {
      S.tracer = new Tracer({ armOffset: store.setting('armOffset', 0.35) });
      S.source = new PDRSource({ video: $('camVideo'), stepLength: store.setting('stepLength', 0.7), onStep: onTraceStep });
      await S.source.start();
      S.quality = new FrameQuality($('camVideo'));
      S.source.cameraReady.then(() => { if (S.source && S.source.cameraError) toast('Camera unavailable — tracing still works without it.'); });
      updateTraceUI();
      runLoop();
    } else if (mode === 'xr') {
      $('stage').style.background = 'transparent';
      S.source = new XRSource({ overlay: $('scanUI'), onFrame: step, onEnd: () => { if (S.running) finishScan(); } });
      await S.source.start();
      S.running = true;
      const i = S.source.info;
      toast(`AR started (${i.config})${i.depth ? ' · depth sensor on' : ''}${i.domOverlay ? '' : ' · (no overlay support!)'}`);
    }
  } catch (e) {
    console.error(e);
    quitScan();
    const msg = e.message || String(e);
    if (mode === 'xr') {
      const d = $('arDiag');
      d.hidden = false;
      const bareFailed = /bare: NotSupported/.test(msg);
      const env = await arEnvironment();
      d.textContent = `AR could not start\n${buildLabel()}\n\n${msg}\n\n${env}\n\n` +
        (bareFailed ? 'Even a request with no extra features was refused, so Chrome cannot run AR on this phone right now. ' +
          'This is not caused by the app\'s settings.\n\n' : '') +
        'Things to check:\n' +
        '• Chrome site settings for this page (lock icon → Permissions): allow Camera and "Augmented reality"\n' +
        '• Play Store: "Google Play Services for AR" is installed and up to date. If the Play Store says your device isn\'t compatible, this phone has no ARCore and only Trace mode will work.\n' +
        '• Chrome is up to date\n\nMeanwhile, Trace mode works without AR.';
      d.scrollIntoView({ behavior: 'smooth' });
    } else alert('Could not start: ' + msg);
  }
}

/** Device + permission facts that explain most AR start failures. */
async function arEnvironment() {
  const lines = [];
  try {
    const h = navigator.userAgentData && await navigator.userAgentData.getHighEntropyValues(['model', 'platformVersion', 'fullVersionList']);
    if (h) {
      const chrome = (h.fullVersionList || []).find(b => /Chrome/.test(b.brand));
      lines.push(`Phone: ${h.model || '?'} · Android ${h.platformVersion || '?'} · Chrome ${chrome ? chrome.version : '?'}`);
    }
  } catch { /* not available */ }
  if (!lines.length) lines.push(`Browser: ${navigator.userAgent}`);
  for (const name of ['camera', 'ar']) {
    try { const st = await navigator.permissions.query({ name }); lines.push(`Permission ${name}: ${st.state}`); }
    catch { /* this browser can't report it */ }
  }
  try { lines.push(`immersive-ar reported as supported: ${await navigator.xr.isSessionSupported('immersive-ar')}`); } catch { }
  return lines.join('\n');
}

function runLoop() {
  S.running = true;
  const tick = (now) => {
    if (!S.running) return;
    const frame = S.source.tick(now);
    step(frame);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Common per-frame pipeline for every source. */
function step(frame) {
  const now = frame.t ?? performance.now();
  S.tracking = frame.tracking;
  const pose = frame.pose;
  if (pose) {
    if (S.prevPose) {
      const dt = Math.max(1e-3, (now - S.prevPose.t) / 1000);
      const v = Math.hypot(pose.x - S.prevPose.x, pose.z - S.prevPose.z) / dt;
      let dy = pose.yaw - S.prevPose.yaw; dy = Math.abs(Math.atan2(Math.sin(dy), Math.cos(dy))) / dt;
      S.speed = 0.85 * S.speed + 0.15 * v;
      S.turnRate = 0.85 * S.turnRate + 0.15 * dy;
    }
    S.prevPose = { ...pose, t: now };
    S.pose = pose;
    const lp = S.path.at(-1);
    if (!lp || Math.hypot(lp.x - pose.x, lp.z - pose.z) > 0.15) S.path.push({ x: pose.x, z: pose.z });
  }

  if (!S.paused && pose && S.mode !== 'trace') {
    S.grid.markFreeDisk(pose.x, pose.z, 0.2);
    for (const o of frame.obs) {
      const type = o.kind === 'wall' ? 1 : o.kind === 'floor' ? 0 : 2;
      S.grid.ray(pose.x, pose.z, o.x, o.z, type, o.w ?? 1, o.h ?? 1.5);
    }
    if (now - S.last.extract > 1000) {
      S.last.extract = now;
      S.plan = extractPlan(S.grid);
      if (S.source.setWalls) S.source.setWalls(S.plan.walls);
    }
    if (now - S.last.guide > 400) {
      S.last.guide = now;
      S.guideOut = S.guide.update({ pose, plan: S.plan, tracking: S.tracking, speed: S.speed, turnRate: S.turnRate, now });
      const t = S.guideOut.target || null;
      if (S.source.setTarget) S.source.setTarget(t);
      S.source.target = t;
      setGuide(S.guideOut);
    }
    if (now - S.last.img > 500) { S.last.img = now; S.gridImg = buildGridImage(S.grid); }
  } else if (!pose && S.mode === 'xr') {
    setGuide({ msg: 'Tracking lost', sub: 'Point the camera at a textured, well-lit surface and move slowly.', level: 'warn' });
  }

  if (S.mode === 'trace' && now - S.last.guide > 300) { S.last.guide = now; traceGuidance(now); }

  if (now - S.last.hud > 60) {
    S.last.hud = now;
    updateArrow();
    const traceView = S.tracer && { rooms: S.tracer.rooms.map(r => ({ poly: r.poly })), current: S.tracer.current, pos: S.pose, highlight: S.tracer.review && !S.tracer.review.ok ? S.tracer.review.worst : null };
    if (S.tracer && S.tracer.review) traceView.rooms.push({ poly: S.tracer.review.poly });
    drawMinimap($('minimap'), { gridImg: S.gridImg, plan: S.plan, path: S.path, pose: S.pose, target: S.guideOut && S.guideOut.target, trace: traceView });
    const chip = $('statusChip');
    chip.textContent = S.paused ? 'Paused' : S.tracking === 'ok' ? (S.mode === 'sim' ? 'Demo · tracking' : 'Tracking') : S.tracking === 'limited' ? 'Weak tracking' : 'Lost';
    chip.className = 'chip ' + (S.paused || S.tracking !== 'ok' ? 'warn' : 'ok');
    if (S.mode === 'trace') {
      const area = S.tracer.rooms.reduce((s, r) => s + r.area, 0);
      $('statsChip').textContent = `${S.tracer.rooms.length} rooms · ${area.toFixed(1)} m² · ${S.source.steps} steps`;
    } else {
      $('statsChip').textContent = `${S.plan.walls.length} walls · ${S.grid.freeArea().toFixed(1)} m² seen`;
    }
  }
}

function setGuide(g) {
  $('guideMsg').textContent = g.msg;
  $('guideSub').textContent = g.sub || '';
  $('guideCard').className = 'card ' + (g.level || 'info');
}

function updateArrow() {
  const t = S.guideOut && S.guideOut.target;
  const wrap = $('arrowWrap');
  if (!t || !S.pose || S.mode === 'trace') { wrap.hidden = true; return; }
  const b = Math.atan2(t.z - S.pose.z, t.x - S.pose.x);
  let rel = b - S.pose.yaw; rel = Math.atan2(Math.sin(rel), Math.cos(rel));
  const d = Math.hypot(t.z - S.pose.z, t.x - S.pose.x);
  wrap.hidden = false;
  $('arrow').style.transform = `rotate(${rel * 180 / Math.PI}deg)`;
  const deg = Math.abs(rel * 180 / Math.PI);
  const dir = deg < 20 ? 'ahead' : deg > 150 ? 'behind you' : rel > 0 ? 'to your right' : 'to your left';
  $('arrowDist').textContent = `${d.toFixed(1)} m ${dir}`;
}

// --- buttons on the scan screen

$('btnSkip').onclick = () => { S.guide && S.guide.skip(); toast('Skipped — I\'ll look elsewhere.'); };
$('btnPause').onclick = () => {
  S.paused = !S.paused;
  $('btnPause').textContent = S.paused ? 'Resume' : 'Pause';
  if (S.paused) setGuide({ msg: 'Paused', sub: 'Nothing is recorded while paused. You can reposition yourself.', level: 'warn' });
};
$('btnFinish').onclick = () => finishScan();
$('btnQuit').onclick = () => { if (confirm('Discard this scan?')) quitScan(); };
$('minimap').onclick = () => $('minimap').classList.toggle('big');
$('autopilot').onchange = (e) => { if (S.source) S.source.autopilot = e.target.checked; };
for (const b of document.querySelectorAll('.pad button')) {
  const f = +b.dataset.f, t = +b.dataset.t;
  const on = (e) => { e.preventDefault(); if (S.source && S.source.touch) { S.source.touch.fwd = f; S.source.touch.turn = t; } };
  const off = () => { if (S.source && S.source.touch) { S.source.touch.fwd = 0; S.source.touch.turn = 0; } };
  b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off); b.addEventListener('pointerleave', off); b.addEventListener('pointercancel', off);
}

function stopSource() {
  S.running = false;
  if (S.source) { try { S.source.stop && S.source.stop(); } catch (e) { console.warn(e); } }
  $('stage').style.background = '';
}

function quitScan() {
  stopSource();
  $('stage').hidden = true;
  $('home').hidden = false;
}

function finishScan() {
  if (!S.running && S.mode !== 'xr') return;
  let plan, underlay = null;
  if (S.mode === 'trace') {
    if (S.tracer.review) S.tracer.acceptRoom();
    plan = S.tracer.toPlan();
    if (!plan.walls.length) { toast('Trace at least one room first.'); return; }
  } else {
    plan = extractPlan(S.grid);
    underlay = buildGridImage(S.grid, 'light');
  }
  stopSource();
  $('stage').hidden = true;
  openPlan(plan, underlay, `Scan ${new Date().toLocaleDateString()}`, null);
}

let toastTimer;
function toast(msg, ms = 2500) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidden = true, ms);
}

// ---------------- trace mode ----------------

function onTraceStep(pos) {
  S.lastStepAt = performance.now();
}

function traceGuidance(now) {
  const tr = S.tracer, src = S.source;
  const q = S.quality && S.quality.check(now);
  let g;
  if (!src.decided && now - src.startedAt > 2500) {
    src.decideFallbacks();
    if (src.manualTurns || src.manualLength) toast(fallbackNote(src), 7000);
  }
  if (!src.decided) g = { msg: 'Checking motion sensors…', sub: 'Allow motion & orientation access if asked.', level: 'info' };
  else if (tr.rewalk) g = { msg: `Re-walking wall ${tr.rewalk.seg + 1}`, sub: 'Walk along that wall to its far corner, then tap the button.', level: 'focus' };
  else if (tr.review && !tr.review.ok) g = { msg: 'This room needs another look', sub: tr.review.message, level: 'focus' };
  else if (!tr.current) g = tr.rooms.length
    ? { msg: 'Go to the next room', sub: 'Stand in a corner with the wall on your right, then tap Start room. Or tap Finish.', level: 'ok' }
    : { msg: 'Stand in a corner of a room', sub: 'Keep the wall on your right, point the phone where you walk, then tap Start room.', level: 'info' };
  else {
    const n = tr.current.corners.length;
    const how = src.manualTurns
      ? 'At each corner tap which way you turned (with the wall on your right, inside corners are Left).'
      : 'Tap Corner at each corner.';
    g = { msg: n === 1 ? 'Walk along the wall' : `Wall ${n}: keep walking`, sub: `${how} Tap Door when you pass a door. Back at the first corner, tap Close room.`, level: 'info' };
    if (src.manualLength) g.sub = `Walk to the next corner, then ${src.manualTurns ? 'tap which way you turn' : 'tap Corner'} and enter the wall's length (count your paces). Back at the start, tap Close room.`;
    if (!src.manualLength && S.lastStepAt && now - S.lastStepAt > 8000) g = { msg: 'No steps detected', sub: 'Hold the phone in front of you and walk normally.', level: 'warn' };
    // steady heading check over the last second
    const h = src.headingHist;
    if (h.length > 5) {
      let mx = 0; for (const e of h) { let d = e.h - h[0].h; d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); if (d > mx) mx = d; }
      if (!src.manualTurns && mx > 0.8 && S.lastStepAt && now - S.lastStepAt < 1000) g = { msg: 'Hold the phone steady', sub: 'Point it in the direction you walk; turn at corners only.', level: 'warn' };
    }
  }
  if (q && q.dark) g = { msg: 'It\'s too dark', sub: 'Turn on the lights so the camera can see.', level: 'warn' };
  S.guideOut = { ...g, target: null };
  setGuide(g);
  updateTraceUI();
}

function fallbackNote(src) {
  const parts = [];
  if (src.manualTurns) parts.push('no direction sensor (gyroscope/compass), so tap ↰ or ↱ at each corner');
  if (src.manualLength) parts.push('no step counter, so you\'ll type each wall\'s length');
  return `This phone has ${parts.join(' and ')}.` + (src.permissionDenied ? ' (If you blocked motion sensors, allowing them in site settings gives better results.)' : '');
}

function sensorStatus(src) {
  if (!src.decided) return 'Checking sensors…';
  const s = src.sensors;
  return `Steps ${s.accel ? '✓' : '✗ (typed)'} · Direction ${s.orient === 'relative' ? '✓ gyro' : s.orient === 'compass' ? '✓ compass' : '✗ (turn buttons)'}`;
}

/** Ask for a length in metres; null if cancelled. */
function askLength(what) {
  for (;;) {
    const v = prompt(`${what} (metres). Tip: paces × ${S.source.stepLength} m.`);
    if (v === null) return null;
    const n = parseFloat(v.replace(',', '.'));
    if (n > 0 && n < 100) return n;
    alert('Please enter a number of metres, e.g. 3.2');
  }
}

function sensorHelp() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && 'ontouchend' in document))
    return 'Tap "Allow motion sensors" below and choose Allow. If no question appears, close Safari completely (swipe it away in the app switcher), reopen this page and try again.';
  if (/Android/.test(ua))
    return 'Tap "Allow motion sensors" below. If that doesn\'t work: tap the icon left of the web address → Permissions → Motion sensors → Allow. ' +
      'Not listed there? Chrome ⋮ menu → Settings → Site settings → Motion sensors → turn it on, and remove this site from "Blocked". Then reload.';
  return 'This device doesn\'t seem to have motion sensors. Trace mode needs a phone.';
}

function updateTraceUI() {
  const tr = S.tracer; if (!tr) return;
  const src = S.source;
  $('tPerm').hidden = !(src.decided && src.manualTurns && src.permissionDenied);
  const inRoom = !!tr.current && !tr.review;
  const reviewing = !!tr.review && !tr.review.ok && !tr.rewalk;
  $('tStart').hidden = !!tr.current;
  for (const id of ['tCorner', 'tLeft', 'tRight', 'tDoor', 'tUndo', 'tClose']) $(id).hidden = !inRoom || !!tr.rewalk;
  if (src.manualTurns) $('tCorner').hidden = true; else { $('tLeft').hidden = true; $('tRight').hidden = true; }
  $('tReview').hidden = !reviewing;
  $('tRewalking').hidden = !tr.rewalk;
  if (reviewing) $('tRewalk').textContent = `Re-walk wall ${tr.review.worst + 1}`;
  const c = tr.current;
  const p = S.source.pos;
  if (c) {
    const last = c.corners.at(-1);
    $('traceInfo').textContent = `Corners ${c.corners.length} · this wall ${Math.hypot(p.x - last.x, p.z - last.z).toFixed(1)} m · doors ${c.doors.length}`;
  } else $('traceInfo').textContent = `${sensorStatus(src)} · step ${src.stepLength} m`;
}

$('tPerm').onclick = async () => {
  const src = S.source;
  await src.requestAccess();
  // re-detect: if direction readings now arrive, leave turn-button mode
  Object.assign(src, { manualTurns: false, manualLength: false, decided: false, startedAt: performance.now() });
  setTimeout(() => toast(src.hasOrientation ? 'Motion sensors working ✓' : 'Still no direction readings — carrying on with the turn buttons.', 4000), 2800);
};
$('tStart').onclick = () => {
  const src = S.source, tr = S.tracer;
  if (src.manualTurns && tr.rooms.length) {
    // without a direction sensor the walk between rooms can't be followed:
    // put the new room beside the others; it can be dragged into place later
    let maxX = -Infinity, minZ = Infinity;
    for (const r of tr.rooms) for (const q of r.poly) { maxX = Math.max(maxX, q.x); minZ = Math.min(minZ, q.z); }
    src.pos.x = maxX + 1.5; src.pos.z = minZ + 0.35; src.heading = 0;
    toast('Room started. Without a direction sensor I can\'t tell where this room is — drag it into place on the plan afterwards.', 5000);
  } else toast('Room started — walk along the wall.');
  tr.startRoom(src.pos); updateTraceUI();
};
function corner(turnDir) {
  const src = S.source;
  if (src.manualLength) {
    const L = askLength(`Length of wall ${S.tracer.current.corners.length}`);
    if (L === null) return;
    src.advance(L);
  }
  if (S.tracer.corner(src.pos) === 'too-short') { toast('That wall is too short — walk a bit further.'); return; }
  if (turnDir) src.turn(turnDir);
  toast(`Corner ${S.tracer.current.corners.length - 1} ✓`, 1200);
  updateTraceUI();
}
$('tCorner').onclick = () => corner(0);
$('tLeft').onclick = () => corner(-1);
$('tRight').onclick = () => corner(1);
$('tDoor').onclick = () => {
  const src = S.source;
  let pos = src.pos;
  if (src.manualLength) {
    const d = askLength('How far from the last corner is the middle of the door');
    if (d === null) return;
    const c = S.tracer.current.corners.at(-1);
    pos = { x: c.x + Math.cos(src.heading) * d, z: c.z + Math.sin(src.heading) * d };
  }
  S.tracer.door(pos); toast('Door marked ✓', 1200); updateTraceUI();
};
$('tUndo').onclick = () => { S.tracer.undo(); updateTraceUI(); };
$('tClose').onclick = () => {
  const src = S.source;
  if (src.manualLength) {
    const L = askLength('Length of the last wall, back to where you started');
    if (L === null) return;
    src.advance(L);
  }
  const r = S.tracer.finishRoom(src.pos);
  if (r && r.error) { toast(r.error, 3500); return; }
  if (src.manualTurns) src.turn(-1); // back at the first corner, turned to face along the first wall
  if (r.ok) { S.tracer.acceptRoom(); toast(r.message, 3000); }
  updateTraceUI();
};
$('tAccept').onclick = () => { S.tracer.acceptRoom(); updateTraceUI(); };
$('tRedo').onclick = () => { S.tracer.current = null; S.tracer.review = null; updateTraceUI(); toast('Go back to a corner and tap Start room.'); };
$('tRewalk').onclick = () => {
  const k = S.tracer.review.worst;
  S.tracer.startRewalk(k, S.source.pos);
  if (S.source.manualLength) { $('tRewalkDone').onclick(); return; }
  toast(`Stand at the start of wall ${k + 1} (where it meets wall ${k || S.tracer.current.raw.length}). Then walk it.`, 4000);
  updateTraceUI();
};
$('tRewalkDone').onclick = () => {
  let pos = S.source.pos;
  const tr = S.tracer;
  if (S.source.manualLength) {
    const L = askLength(`Length of wall ${tr.rewalk.seg + 1}`);
    if (L === null) return;
    const v = tr.current.raw[tr.rewalk.seg], n = Math.hypot(v.x, v.z) || 1;
    pos = { x: tr.rewalk.start.x + v.x / n * L, z: tr.rewalk.start.z + v.z / n * L };
  }
  const r = tr.endRewalk(pos);
  if (r && r.ok) { S.tracer.acceptRoom(); toast(r.message, 3000); }
  else if (r) toast('Still not closing — try another wall or accept it.', 3000);
  updateTraceUI();
};

// ---------------- plan view ----------------

let editor;
function openPlan(plan, underlay, name, id) {
  $('home').hidden = true;
  $('planScreen').hidden = false;
  $('pName').value = name;
  S.planId = id;
  if (!editor) editor = new PlanEditor($('planCanvas'), { onSelect: showSel, onChange: updateSummary });
  S.editor = editor;
  requestAnimationFrame(() => { editor.load(plan, underlay); updateSummary(); });
  showSel(null);
}

function updateSummary() {
  const p = editor.plan;
  const area = p.rooms.reduce((s, r) => s + r.area, 0);
  const unk = p.openings.filter(o => o.type === 'unknown').length;
  $('pSummary').textContent = `${p.rooms.length} rooms · ${area.toFixed(1)} m² · ${p.walls.length} walls${unk ? ` · ${unk} unclear gaps (red ?)` : ''}`;
}

function showSel(sel) {
  const bar = $('pSelBar');
  if (!sel) { bar.hidden = true; return; }
  bar.hidden = false;
  const k = sel.kind, it = sel.item;
  $('pSelLabel').textContent = k === 'room' ? it.name + (it.group ? ' (drag to move)' : '') : k === 'wall' ? `Wall ${Math.hypot(it.b.x - it.a.x, it.b.z - it.a.z).toFixed(2)} m` : `${it.type} ${Math.hypot(it.b.x - it.a.x, it.b.z - it.a.z).toFixed(2)} m`;
  $('pDoor').hidden = !(k === 'wall' || (k === 'opening' && it.type !== 'door'));
  $('pOpening').hidden = !(k === 'opening' && it.type !== 'opening');
  $('pWall').hidden = k !== 'opening';
  $('pRename').hidden = k !== 'room';
  $('pRotate').hidden = !(k === 'room' && it.group);
}

$('pDelete').onclick = () => editor.deleteSelected();
$('pRotate').onclick = () => editor.rotateRoom(editor.sel.item);
$('pDoor').onclick = () => editor.convertSelected('door');
$('pOpening').onclick = () => editor.convertSelected('opening');
$('pWall').onclick = () => editor.convertSelected('wall');
$('pRename').onclick = () => {
  const r = editor.sel && editor.sel.item; if (!r) return;
  const n = prompt('Room name', r.name); if (n) { r.name = n; editor.draw(); showSel(editor.sel); }
};
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => {
  document.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('on', x === b));
  editor.tool = b.dataset.tool; editor.pending = null; editor.sel = null; showSel(null); editor.draw();
};
$('pFit').onclick = () => editor.fit();
$('pUnder').onclick = (e) => { editor.showUnderlay = !editor.showUnderlay; e.target.classList.toggle('on', editor.showUnderlay); editor.draw(); };
$('pDims').onclick = (e) => { editor.showDims = !editor.showDims; e.target.classList.toggle('on', editor.showDims); editor.draw(); };
$('pBack').onclick = () => { $('planScreen').hidden = true; $('home').hidden = false; renderSaved(); };
$('pSave').onclick = () => {
  const id = S.planId || 'p' + Date.now();
  S.planId = id;
  const u = editor.underlay;
  let underlay;
  if (u && u.canvas.width) underlay = { src: u.canvas.toDataURL('image/png'), x0: u.x0, z0: u.z0, res: u.res, w: u.w, h: u.h };
  store.save({ id, name: $('pName').value || 'Plan', date: Date.now(), plan: editor.plan, underlay });
  flashButton($('pSave'), 'Saved ✓');
};

const fname = (ext) => ($('pName').value || 'floorplan').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.' + ext;
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$('pPNG').onclick = async () => download(await exportPNG(editor.plan), fname('png'));
$('pSVG').onclick = () => download(new Blob([exportSVG(editor.plan)], { type: 'image/svg+xml' }), fname('svg'));
$('pJSON').onclick = () => download(new Blob([JSON.stringify(editor.plan, null, 2)], { type: 'application/json' }), fname('json'));

function flashButton(b, text) {
  const old = b.textContent; b.textContent = text;
  setTimeout(() => b.textContent = old, 1200);
}

initHome();
