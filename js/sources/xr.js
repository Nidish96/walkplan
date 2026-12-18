// AR source (Android Chrome + ARCore via WebXR). Uses:
//  - 6-DoF camera pose from the AR session
//  - a fan of hit-test rays (planes + feature points) → walls / floor / furniture
//  - the depth API when the phone has it → dense wall points
// and draws the detected walls and a "look here" beacon into the camera view.

export async function xrSupport() {
  if (!window.isSecureContext) return { ok: false, why: 'AR needs HTTPS.' };
  if (!navigator.xr) return { ok: false, why: 'This browser has no WebXR (on iPhone use Trace mode).' };
  try {
    const ok = await navigator.xr.isSessionSupported('immersive-ar');
    return ok ? { ok: true } : { ok: false, why: 'AR is not supported on this device/browser. Try Chrome on Android.' };
  } catch (e) { return { ok: false, why: 'AR check failed: ' + e.message }; }
}

const DEG = Math.PI / 180;

export class XRSource {
  constructor({ overlay, onFrame, onEnd }) {
    this.overlay = overlay; this.onFrame = onFrame; this.onEnd = onEnd;
    this.floor = null; this.floorSamples = [];
    this.target = null; this.walls = [];
    this.pts = new Float32Array(3 * 4000); this.nPts = 0; this.ptHead = 0;
    this.lastSample = 0;
    this.info = { depth: false, floorSpace: false, domOverlay: false };
  }

  /** Session configurations, richest first. Some phones/Chrome versions reject
   *  the whole session over one optional feature (often depth sensing), so we
   *  fall back step by step and remember what worked on this device. */
  configs() {
    const overlay = { root: this.overlay };
    return [
      { name: 'full', init: {
        requiredFeatures: ['hit-test'], optionalFeatures: ['dom-overlay', 'local-floor', 'depth-sensing'], domOverlay: overlay,
        depthSensing: { usagePreference: ['cpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32'] } } },
      { name: 'no-depth', init: { requiredFeatures: ['hit-test'], optionalFeatures: ['dom-overlay', 'local-floor'], domOverlay: overlay } },
      { name: 'basic', init: { requiredFeatures: ['hit-test'], optionalFeatures: ['dom-overlay'], domOverlay: overlay } },
      { name: 'minimal', init: { optionalFeatures: ['hit-test', 'dom-overlay'], domOverlay: overlay } },
      // no features at all: if even this fails, AR itself is unavailable on the phone
      { name: 'bare', init: {} },
    ];
  }

  async start() {
    const KEY = 'walkplan.xrConfig';
    const list = this.configs();
    let first = Math.max(0, list.findIndex(c => c.name === localStorage.getItem(KEY)));
    let session = null;
    const errors = [];
    let i = first;
    for (; i < list.length && !session; i++) {
      try {
        session = await navigator.xr.requestSession('immersive-ar', list[i].init);
        localStorage.setItem(KEY, list[i].name);
        this.info.config = list[i].name;
      } catch (e) {
        errors.push(`${list[i].name}: ${e.name} ${e.message}`);
        console.warn('AR config rejected', list[i].name, e);
        // next tap starts from the next configuration, in case the browser
        // needs a fresh tap for each attempt
        if (list[i + 1]) localStorage.setItem(KEY, list[i + 1].name);
        if (e.name === 'SecurityError' || e.name === 'InvalidStateError') { i = -1; break; }
      }
    }
    if (!session) {
      if (i !== -1) localStorage.removeItem(KEY); // every option was refused: start over next time
      const err = new Error('AR session could not start.\n' + errors.join('\n') + '\n\nTap AR scan once more to retry; if it still fails, use Trace mode.');
      throw err;
    }
    this.session = session;
    this.info.domOverlay = !!session.domOverlayState;
    try { this.info.depth = session.depthUsage === 'cpu-optimized'; } catch { this.info.depth = false; }

    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', { xrCompatible: true, alpha: true, antialias: false });
    this.gl = gl;
    await session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
    try { this.ref = await session.requestReferenceSpace('local-floor'); this.info.floorSpace = true; this.floor = 0; }
    catch { this.ref = await session.requestReferenceSpace('local'); }
    this.viewer = await session.requestReferenceSpace('viewer');

    // a fan of hit-test rays across the camera's view
    this.sources = [];
    for (const pitch of [12, 0, -15, -32]) for (const yaw of [-24, -12, 0, 12, 24]) {
      const p = pitch * DEG, y = yaw * DEG;
      const ray = new XRRay(new DOMPointReadOnly(0, 0, 0, 1), { x: Math.sin(y) * Math.cos(p), y: Math.sin(p), z: -Math.cos(y) * Math.cos(p), w: 0 });
      let src = null;
      try { src = await session.requestHitTestSource({ space: this.viewer, offsetRay: ray, entityTypes: ['plane', 'point'] }); }
      catch { try { src = await session.requestHitTestSource({ space: this.viewer, offsetRay: ray }); } catch (e) { console.warn('hit-test unavailable', e); } }
      if (src) this.sources.push(src);
    }
    if (!this.sources.length && !this.info.depth) {
      session.end();
      localStorage.removeItem('walkplan.xrConfig');
      throw new Error('AR started, but this phone offers neither hit-testing nor depth, so walls can\'t be detected. Please use Trace mode.');
    }
    this._initGL();
    session.addEventListener('end', () => { this.session = null; this.onEnd && this.onEnd(); });
    session.requestAnimationFrame((t, f) => this._frame(t, f));
  }

  stop() { if (this.session) this.session.end(); }
  setTarget(t) { this.target = t; }
  setWalls(walls) { this.walls = walls; }

  _frame(t, frame) {
    const session = frame.session;
    session.requestAnimationFrame((t2, f2) => this._frame(t2, f2));
    const gl = this.gl, layer = session.renderState.baseLayer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const vp = frame.getViewerPose(this.ref);
    if (!vp) { this.onFrame({ t, tracking: 'lost', pose: null, obs: [] }); return; }
    const m = vp.transform.matrix;
    const cam = { x: m[12], y: m[13], z: m[14] };
    const fx = -m[8], fz = -m[10];
    const pose = { x: cam.x, y: cam.y, z: cam.z, yaw: Math.atan2(fz, fx), pitch: Math.asin(Math.max(-1, Math.min(1, -m[9]))) };
    if (this.floor === null) this.floor = cam.y - 1.4;
    const obs = [];

    if (t - this.lastSample > 66) {
      this.lastSample = t;
      for (const src of this.sources) {
        const r = frame.getHitTestResults(src);
        if (!r.length) continue;
        const hp = r[0].getPose(this.ref);
        if (!hp) continue;
        const p = hp.transform.position, q = hp.transform.orientation;
        const ny = 1 - 2 * (q.x * q.x + q.z * q.z); // hit pose's +Y axis is the surface normal
        this._classify(cam, p.x, p.y, p.z, ny, obs);
      }
      if (this.info.depth) this._depth(frame, vp, cam, obs);
    }

    for (const view of vp.views) {
      const v = layer.getViewport(view);
      gl.viewport(v.x, v.y, v.width, v.height);
      this._draw(view);
    }
    this.onFrame({ t, tracking: vp.emulatedPosition ? 'limited' : 'ok', pose, obs, floor: this.floor });
  }

  _classify(cam, x, y, z, ny, obs) {
    const h = y - this.floor;
    const d2 = Math.hypot(x - cam.x, z - cam.z);
    if (d2 < 0.15) return;
    if (ny > 0.85) {
      if (h < 0.15) {
        obs.push({ kind: 'floor', x, z });
        if (y < cam.y - 0.9) { // refine the floor height
          this.floorSamples.push(y); if (this.floorSamples.length > 60) this.floorSamples.shift();
          const s = [...this.floorSamples].sort((a, b) => a - b);
          this.floor = s[Math.floor(s.length / 2)];
        }
      } else if (h < 1.3) obs.push({ kind: 'furniture', x, z });
    } else if (ny > -0.6) {
      // vertical surface (or a feature point with a sloppy normal)
      const vertical = Math.abs(ny) < 0.35;
      if (h > 0.2 && h < 2.3) { obs.push({ kind: 'wall', x, z, w: vertical ? 1 : 0.5, h }); this._addPt(x, y, z); }
      else if (h <= 0.2 && !vertical) obs.push({ kind: 'floor', x, z });
    }
  }

  _depth(frame, vp, cam, obs) {
    const view = vp.views[0];
    let di;
    try { di = frame.getDepthInformation(view); } catch { return; }
    if (!di) return;
    const inv = invert4(view.projectionMatrix), M = view.transform.matrix;
    for (const v of [0.3, 0.45, 0.6, 0.8]) for (let u = 0.08; u < 0.95; u += 0.07) {
      let d;
      try { d = di.getDepthInMeters(u, v); } catch { return; }
      if (!(d > 0.2 && d < 5)) continue;
      // unproject the pixel to a ray in view space (z = -1), then scale by depth
      const nx = 2 * u - 1, ny = 1 - 2 * v;
      const px = inv[0] * nx + inv[4] * ny - inv[8] + inv[12];
      const py = inv[1] * nx + inv[5] * ny - inv[9] + inv[13];
      const pz = inv[2] * nx + inv[6] * ny - inv[10] + inv[14];
      const pw = inv[3] * nx + inv[7] * ny - inv[11] + inv[15];
      const zx = px / pw, zy = py / pw, zz = pz / pw;
      const s = d / -zz;
      const lx = zx * s, ly = zy * s, lz = -d;
      const wx = M[0] * lx + M[4] * ly + M[8] * lz + M[12];
      const wy = M[1] * lx + M[5] * ly + M[9] * lz + M[13];
      const wz = M[2] * lx + M[6] * ly + M[10] * lz + M[14];
      const h = wy - this.floor;
      if (h < 0.1) obs.push({ kind: 'floor', x: wx, z: wz });
      else if (h > 1.0 && h < 2.1) { obs.push({ kind: 'wall', x: wx, z: wz, w: 0.6, h }); this._addPt(wx, wy, wz); }
      else if (h > 0.25 && h < 1.0) obs.push({ kind: 'furniture', x: wx, z: wz });
    }
  }

  _addPt(x, y, z) {
    const i = this.ptHead * 3;
    this.pts[i] = x; this.pts[i + 1] = y; this.pts[i + 2] = z;
    this.ptHead = (this.ptHead + 1) % (this.pts.length / 3);
    this.nPts = Math.min(this.nPts + 1, this.pts.length / 3);
  }

  // --- minimal GL: coloured points in world space ---
  _initGL() {
    const gl = this.gl;
    const vs = `attribute vec3 p; uniform mat4 P, V; uniform float s; void main(){ gl_Position = P*V*vec4(p,1.0); gl_PointSize = s / max(gl_Position.w, 0.3); }`;
    const fs = `precision mediump float; uniform vec4 c; void main(){ vec2 d = gl_PointCoord - 0.5; if(dot(d,d) > 0.25) discard; gl_FragColor = c; }`;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    this.prog = prog;
    this.loc = { p: gl.getAttribLocation(prog, 'p'), P: gl.getUniformLocation(prog, 'P'), V: gl.getUniformLocation(prog, 'V'), s: gl.getUniformLocation(prog, 's'), c: gl.getUniformLocation(prog, 'c') };
    this.buf = gl.createBuffer();
  }

  _points(arr, n, color, size) {
    if (!n) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, arr.subarray ? arr.subarray(0, n * 3) : new Float32Array(arr), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.loc.p);
    gl.vertexAttribPointer(this.loc.p, 3, gl.FLOAT, false, 0, 0);
    gl.uniform4fv(this.loc.c, color); gl.uniform1f(this.loc.s, size);
    gl.drawArrays(gl.POINTS, 0, n);
  }

  _draw(view) {
    const gl = this.gl;
    gl.useProgram(this.prog);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniformMatrix4fv(this.loc.P, false, view.projectionMatrix);
    gl.uniformMatrix4fv(this.loc.V, false, view.transform.inverse.matrix);
    // raw wall evidence
    this._points(this.pts, this.nPts, [0.3, 0.85, 0.95, 0.55], 18);
    // detected walls traced on the floor
    const f = (this.floor ?? 0) + 0.02, line = [];
    for (const w of this.walls) {
      const L = Math.hypot(w.b.x - w.a.x, w.b.z - w.a.z), n = Math.max(2, Math.ceil(L / 0.05));
      for (let i = 0; i <= n; i++) line.push(w.a.x + (w.b.x - w.a.x) * i / n, f, w.a.z + (w.b.z - w.a.z) * i / n);
    }
    this._points(line, line.length / 3, [1, 0.84, 0, 0.9], 40);
    // beacon at the guidance target
    if (this.target) {
      const b = [], ph = performance.now() / 400;
      for (let h = 0; h <= 2.2; h += 0.08) b.push(this.target.x, (this.floor ?? 0) + h, this.target.z);
      for (let a = 0; a < 24; a++) { const r = 0.35 + 0.05 * Math.sin(ph); b.push(this.target.x + Math.cos(a / 24 * 2 * Math.PI) * r, f, this.target.z + Math.sin(a / 24 * 2 * Math.PI) * r); }
      this._points(b, b.length / 3, [1, 0.24, 0.95, 0.85], 70);
    }
  }
}

function invert4(m) {
  const a = m, o = new Float32Array(16);
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3], a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11], a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return o;
  det = 1 / det;
  o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det; o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det; o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det; o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det; o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det; o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det; o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det; o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det; o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return o;
}
