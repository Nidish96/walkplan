// Demo source: a simulated apartment with a virtual phone. It produces the same
// kind of observations as the AR source (wall hits, floor hits, furniture tops),
// with noise and dropouts, so the whole map → plan → guidance loop can be tried
// on a desktop. "Autopilot" makes the virtual walker follow the guidance.

const CAM_H = 1.45, WALL_H = 2.6, RANGE = 5, FOV = Math.PI / 3;

function apartment() {
  const W = [];
  const line = (x1, z1, x2, z2) => W.push({ a: { x: x1, z: z1 }, b: { x: x2, z: z2 } });
  // walls are 10 cm thick: each one is a thin box
  const T = 0.05;
  const seg = (x1, z1, x2, z2) => {
    if (z1 === z2) { const a = Math.min(x1, x2) - (x1 === 0 || x2 === 0 ? 0 : 0), b = Math.max(x1, x2);
      line(a, z1 - T, b, z1 - T); line(b, z1 - T, b, z1 + T); line(b, z1 + T, a, z1 + T); line(a, z1 + T, a, z1 - T); }
    else { const a = Math.min(z1, z2), b = Math.max(z1, z2);
      line(x1 - T, a, x1 - T, b); line(x1 - T, b, x1 + T, b); line(x1 + T, b, x1 + T, a); line(x1 + T, a, x1 - T, a); }
  };
  // outer shell 9 x 7 m
  seg(0, 0, 9, 0); seg(9, 0, 9, 7); seg(9, 7, 0, 7); seg(0, 7, 0, 0);
  // living | kitchen, 1.4 m opening
  seg(5.5, 0, 5.5, 1.2); seg(5.5, 2.6, 5.5, 4);
  // corridor wall at z = 4 with three doors
  seg(0, 4, 1.5, 4); seg(2.4, 4, 4.9, 4); seg(5.7, 4, 7.2, 4); seg(8.0, 4, 9, 4);
  // bedroom | closet | bathroom
  seg(4.5, 4, 4.5, 7); seg(6.5, 4, 6.5, 7);
  const boxes = [
    { x0: 1.6, z0: 0.3, x1: 3.6, z1: 1.1, h: 0.8 },   // sofa
    { x0: 7.0, z0: 1.6, x1: 8.2, z1: 2.4, h: 0.9 },   // kitchen island
    { x0: 0.1, z0: 5.0, x1: 0.7, z1: 6.5, h: 2.0 },   // wardrobe
    { x0: 1.6, z0: 5.2, x1: 3.6, z1: 6.9, h: 0.55 },  // bed
  ];
  for (const b of boxes) b.segs = [
    { a: { x: b.x0, z: b.z0 }, b: { x: b.x1, z: b.z0 } }, { a: { x: b.x1, z: b.z0 }, b: { x: b.x1, z: b.z1 } },
    { a: { x: b.x1, z: b.z1 }, b: { x: b.x0, z: b.z1 } }, { a: { x: b.x0, z: b.z1 }, b: { x: b.x0, z: b.z0 } }];
  W.forEach((w, i) => w.shade = 0.75 + 0.25 * ((i * 37) % 7) / 7);
  return { walls: W, boxes };
}

function raySeg(ox, oz, dx, dz, s) {
  const ex = s.b.x - s.a.x, ez = s.b.z - s.a.z;
  const den = dx * ez - dz * ex;
  if (Math.abs(den) < 1e-9) return Infinity;
  const ax = s.a.x - ox, az = s.a.z - oz;
  const t = (ax * ez - az * ex) / den, u = (ax * dz - az * dx) / den;
  return t > 1e-4 && u >= 0 && u <= 1 ? t : Infinity;
}

const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 0.8;

export class SimSource {
  constructor({ view }) {
    this.world = apartment();
    this.nav = buildNav(this.world);
    this.view = view; // canvas for the pseudo-3D "camera"
    this.pose = { x: 2.2, z: 2.4, yaw: -Math.PI / 2 + 0.3 };
    this.keys = new Set();
    this.touch = { fwd: 0, turn: 0 };
    this.autopilot = false;
    this.target = null;
    this.grid = null;
    this.route = null; this.routeAt = 0;
    this.last = performance.now();
    this.lastObs = 0;
    this.sweep = 0;
    this._kd = (e) => this.keys.add(e.key.toLowerCase());
    this._ku = (e) => this.keys.delete(e.key.toLowerCase());
    addEventListener('keydown', this._kd); addEventListener('keyup', this._ku);
  }
  stop() { removeEventListener('keydown', this._kd); removeEventListener('keyup', this._ku); }

  cast(ox, oz, dx, dz) {
    let best = Infinity, shade = 1;
    for (const w of this.world.walls) { const t = raySeg(ox, oz, dx, dz, w); if (t < best) { best = t; shade = w.shade; } }
    return { t: best, shade };
  }
  castBoxes(ox, oz, dx, dz, maxT) {
    const hits = [];
    for (const b of this.world.boxes) {
      let tin = Infinity, tout = -Infinity;
      for (const s of b.segs) { const t = raySeg(ox, oz, dx, dz, s); if (t < Infinity) { tin = Math.min(tin, t); tout = Math.max(tout, t); } }
      const inside = ox > b.x0 && ox < b.x1 && oz > b.z0 && oz < b.z1;
      if (inside) { tout = tin; tin = 0; }
      if (tin < maxT) hits.push({ b, tin, tout: tout > tin ? tout : tin });
    }
    return hits.sort((a, c) => a.tin - c.tin);
  }

  blocked(x, z) {
    for (const w of this.world.walls) if (segDist(x, z, w) < 0.25) return true;
    for (const b of this.world.boxes) if (x > b.x0 - 0.2 && x < b.x1 + 0.2 && z > b.z0 - 0.2 && z < b.z1 + 0.2) return true;
    return false;
  }

  move(fwd, turn, dt) {
    const p = this.pose;
    p.yaw += turn * dt;
    const nx = p.x + Math.cos(p.yaw) * fwd * dt, nz = p.z + Math.sin(p.yaw) * fwd * dt;
    if (!this.blocked(nx, nz)) { p.x = nx; p.z = nz; }
    else if (!this.blocked(nx, p.z)) p.x = nx;
    else if (!this.blocked(p.x, nz)) p.z = nz;
  }

  pilot(dt, now) {
    const p = this.pose, t = this.target;
    if (!t) { this.move(0, 0.5, dt); return; }
    // a real user would tap "Skip spot" if they can't make progress
    if (!this.prog || this.prog.t !== t) this.prog = { t, at: now, x: p.x, z: p.z, d: Infinity };
    const dNow = Math.hypot(t.x - p.x, t.z - p.z);
    if (dNow < this.prog.d - 0.3 || Math.hypot(p.x - this.prog.x, p.z - this.prog.z) > 0.8) Object.assign(this.prog, { at: now, x: p.x, z: p.z, d: dNow });
    if (now - this.prog.at > 12000 && this.onStuck) { this.prog.at = now; this.onStuck(); }
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    const los = this.cast(p.x, p.z, (t.x - p.x) / d, (t.z - p.z) / d).t > d - 0.3;
    let aim = t;
    if (!(los && d < 3)) {
      if (!this.route || now - this.routeAt > 1500) { this.route = planRoute(this.nav, p, t); this.routeAt = now; }
      if (this.route && this.route.length) {
        while (this.route.length > 1 && Math.hypot(this.route[0].x - p.x, this.route[0].z - p.z) < 0.35) this.route.shift();
        aim = this.route[0];
      }
    }
    let da = Math.atan2(aim.z - p.z, aim.x - p.x) - p.yaw;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    this.sweep += dt;
    const close = los && d < 3;
    const turn = Math.max(-1.2, Math.min(1.2, da * 2.5)) + (close ? Math.sin(this.sweep * 1.3) * 0.5 : 0);
    const fwd = close ? (d > 1.6 ? 0.4 : 0) : (Math.abs(da) < 0.5 ? 0.8 : 0.1);
    this.move(fwd, turn, dt);
  }

  tick(now) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const k = this.keys;
    let fwd = this.touch.fwd + ((k.has('w') || k.has('arrowup')) ? 1 : 0) - ((k.has('s') || k.has('arrowdown')) ? 1 : 0);
    let turn = this.touch.turn + ((k.has('d') || k.has('arrowright')) ? 1 : 0) - ((k.has('a') || k.has('arrowleft')) ? 1 : 0);
    if (fwd || turn) this.move(fwd * 0.9, turn * 1.4, dt);
    else if (this.autopilot) this.pilot(dt, now);

    this.render();
    const p = this.pose;
    const frame = { t: now, tracking: 'ok', pose: { x: p.x, y: CAM_H, z: p.z, yaw: p.yaw }, obs: [] };
    if (now - this.lastObs < 80) return frame;
    this.lastObs = now;

    // simulated hit-test fan: several pitches × yaws across the field of view
    for (const pitch of [0.12, 0, -0.25, -0.5, -0.8]) {
      for (let s = 0; s < 15; s++) {
        if (Math.random() < 0.35) continue; // dropout
        const a = p.yaw + (s / 14 - 0.5) * FOV + (Math.random() - 0.5) * 0.06;
        const dx = Math.cos(a), dz = Math.sin(a);
        const wall = this.cast(p.x, p.z, dx, dz).t;
        const slope = Math.tan(-pitch);
        const tFloor = slope > 0.01 ? CAM_H / slope : Infinity;
        const tCeil = slope < -0.01 ? (WALL_H - CAM_H) / -slope : Infinity;
        let t = Math.min(wall, tFloor, tCeil), kind = t === wall ? 'wall' : t === tFloor ? 'floor' : 'ceil';
        let h = CAM_H - t * slope;
        for (const bx of this.castBoxes(p.x, p.z, dx, dz, t)) {
          const hin = CAM_H - bx.tin * slope;
          if (hin <= bx.b.h && hin > 0) { t = bx.tin; kind = 'wall'; h = hin; break; }        // hits the side
          if (slope > 0) {
            const ttop = (CAM_H - bx.b.h) / slope;
            if (ttop >= bx.tin && ttop <= bx.tout) { t = ttop; kind = 'furniture'; break; } // lands on top
          }
        }
        if (t > RANGE || kind === 'ceil') continue;
        const tn = t + gauss() * 0.03 * (1 + t * 0.3);
        frame.obs.push({ kind, x: p.x + dx * tn, z: p.z + dz * tn, h });
      }
    }
    return frame;
  }

  render() {
    const cv = this.view; if (!cv) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const hz = H * 0.5;
    const f = (W / 2) / Math.tan(FOV / 2);
    let g = ctx.createLinearGradient(0, 0, 0, hz); g.addColorStop(0, '#d9d4c7'); g.addColorStop(1, '#bdb6a6');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, hz);
    g = ctx.createLinearGradient(0, hz, 0, H); g.addColorStop(0, '#7a6550'); g.addColorStop(1, '#a3876a');
    ctx.fillStyle = g; ctx.fillRect(0, hz, W, H - hz);
    const p = this.pose, step = 3;
    for (let x = 0; x < W; x += step) {
      const off = Math.atan((x - W / 2) / f);
      const a = p.yaw + off, dx = Math.cos(a), dz = Math.sin(a);
      const { t, shade } = this.cast(p.x, p.z, dx, dz);
      const d = t * Math.cos(off);
      const top = hz - (WALL_H - CAM_H) * f / d, bot = hz + CAM_H * f / d;
      const l = Math.max(0.25, Math.min(1, 1.6 / (1 + d * 0.25))) * shade;
      ctx.fillStyle = `rgb(${200 * l | 0},${214 * l | 0},${228 * l | 0})`;
      ctx.fillRect(x, top, step, bot - top);
      ctx.fillStyle = `rgba(60,40,20,${0.5 * l})`; ctx.fillRect(x, bot - 0.08 * f / d, step, 0.08 * f / d);
      const boxes = this.castBoxes(p.x, p.z, dx, dz, t);
      for (let i = boxes.length - 1; i >= 0; i--) {
        const b = boxes[i], dd = Math.max(0.2, b.tin * Math.cos(off));
        const bt = hz + (CAM_H - b.b.h) * f / dd, bb = hz + CAM_H * f / dd;
        const lb = Math.max(0.3, Math.min(1, 1.6 / (1 + dd * 0.25)));
        ctx.fillStyle = `rgb(${110 * lb | 0},${120 * lb | 0},${150 * lb | 0})`;
        ctx.fillRect(x, bt, step, bb - bt);
      }
    }
    // the guidance target, drawn into the "camera"
    if (this.target) {
      let da = Math.atan2(this.target.z - p.z, this.target.x - p.x) - p.yaw;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      if (Math.abs(da) < FOV / 2) {
        const d = Math.hypot(this.target.x - p.x, this.target.z - p.z) * Math.cos(da);
        const sx = W / 2 + Math.tan(da) * f, sy = hz + (CAM_H - 1.0) * f / Math.max(d, 0.3);
        const r = Math.min(90, Math.max(14, 0.35 * f / Math.max(d, 0.3))) * (1 + 0.1 * Math.sin(performance.now() / 160));
        ctx.strokeStyle = '#ff3df2'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(sx, sy, r, 0, 7); ctx.stroke();
        ctx.beginPath(); ctx.arc(sx, sy, r * 0.35, 0, 7); ctx.stroke();
      }
    }
  }
}

function segDist(x, z, s) {
  const dx = s.b.x - s.a.x, dz = s.b.z - s.a.z, L2 = dx * dx + dz * dz;
  const t = Math.max(0, Math.min(1, ((x - s.a.x) * dx + (z - s.a.z) * dz) / L2));
  return Math.hypot(x - s.a.x - t * dx, z - s.a.z - t * dz);
}

/** The simulated "person" knows the real layout, like a human walking their own home. */
function buildNav(world) {
  const c = 0.1, W = 92, H = 72, ok = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x = (i + 0.5) * c - 0.1, z = (j + 0.5) * c - 0.1;
    let free = x > 0.3 && z > 0.3 && x < 8.7 && z < 6.7;
    for (const w of world.walls) if (free && segDist(x, z, w) < 0.32) free = false;
    for (const b of world.boxes) if (free && x > b.x0 - 0.3 && x < b.x1 + 0.3 && z > b.z0 - 0.3 && z < b.z1 + 0.3) free = false;
    ok[j * W + i] = free ? 1 : 0;
  }
  return { c, W, H, ok, toC: (p) => { const i = Math.floor((p.x + 0.1) / c), j = Math.floor((p.z + 0.1) / c); return i < 0 || j < 0 || i >= W || j >= H ? -1 : j * W + i; } };
}

function planRoute(nav, from, to) {
  const { W, H, ok, c } = nav;
  let s = nav.toC(from);
  if (s < 0) return null;
  const prev = new Int32Array(W * H).fill(-1); prev[s] = s;
  const q = [s]; let best = s, bestD = Infinity;
  for (let h = 0; h < q.length; h++) {
    const cur = q[h], ci = cur % W, cj = (cur - ci) / W;
    const d = Math.hypot((ci + 0.5) * c - 0.1 - to.x, (cj + 0.5) * c - 0.1 - to.z);
    if (d < bestD) { bestD = d; best = cur; }
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = ci + di, nj = cj + dj; if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
      const n = nj * W + ni;
      if (prev[n] < 0 && ok[n]) { prev[n] = cur; q.push(n); }
    }
  }
  const path = [];
  for (let cur = best; cur !== s; cur = prev[cur]) { const ci = cur % W, cj = (cur - ci) / W; path.push({ x: (ci + 0.5) * c - 0.1, z: (cj + 0.5) * c - 0.1 }); }
  path.reverse();
  return path.filter((_, i) => i % 3 === 2 || i === path.length - 1);
}
