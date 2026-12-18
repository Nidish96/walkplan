// Decides what the user should do next. It looks for:
//  - unseen:   edges of mapped floor that border space nobody has looked at
//  - gap:      holes in a wall where it can't tell if there is a door
//  - patchy:   walls it only caught part of
//  - conflict: cells that keep flipping between solid and free (glass, mirrors, clutter)
// It keeps one target at a time, holds it until resolved, and then moves on.

import { FREE, OCC, UNKNOWN } from './grid.js?v=__V__';

const PRIORITY = { gap: 1.3, unseen: 1.0, patchy: 0.8, conflict: 0.6 };
const TARGET_TIMEOUT = 45000;

export class Guide {
  constructor(grid) {
    this.grid = grid;
    this.current = null;
    this.ignored = [];
    this.flash = null; // {text, until}
    this.targets = [];
    this.started = performance.now();
  }

  skip() {
    if (this.current) this.ignored.push({ x: this.current.x, z: this.current.z });
    this.current = null;
  }

  /** @returns {{msg, sub, level, target}} */
  update({ pose, plan, tracking, speed, turnRate, now }) {
    const g = this.grid;
    if (tracking === 'lost') return { msg: 'Tracking lost', sub: 'Point the camera at a textured, well-lit surface and move slowly.', level: 'warn', target: this.current };
    if (speed > 1.3) return { msg: 'Slow down a little', sub: 'Walk slowly so I can keep up.', level: 'warn', target: this.current };
    if (turnRate > 2.2) return { msg: 'Turn more slowly', sub: 'Fast turns blur the camera.', level: 'warn', target: this.current };
    if (tracking === 'limited') return { msg: 'Tracking is weak', sub: 'Keep the camera pointed at walls and floor, with good light.', level: 'warn', target: this.current };

    const elapsed = now - this.started;
    const seenCells = this.countSeen();
    if (seenCells < 1500 || elapsed < 4000) {
      return { msg: 'Look around slowly', sub: 'Sweep the camera across the floor and walls of the room you are in.', level: 'info', target: null };
    }

    this.targets = this.findTargets(plan, pose);

    // resolve / keep the current target
    if (this.current) {
      const match = this.targets.find(t => t.type === this.current.type && Math.hypot(t.x - this.current.x, t.z - this.current.z) < 0.8);
      if (!match) {
        this.flash = { text: 'Got it ✓', until: now + 1800 };
        this.current = null;
      } else if (now - this.current.since > TARGET_TIMEOUT) {
        this.flash = { text: "Couldn't resolve that spot — moving on", until: now + 2500 };
        this.skip();
      } else {
        Object.assign(this.current, { x: match.x, z: match.z, info: match.info, size: match.size });
      }
    }
    if (!this.current && this.targets.length) {
      const t = this.targets[0];
      this.current = { ...t, since: now };
    }

    if (this.flash && now < this.flash.until && !this.current) {
      return { msg: this.flash.text, sub: 'Looking for the next spot…', level: 'ok', target: null };
    }
    if (!this.current) {
      return {
        msg: plan.walls.length >= 3 ? 'This area looks complete' : 'Keep exploring',
        sub: plan.walls.length >= 3 ? 'Walk into the next room to keep going, or tap Finish to see the plan.' : 'Walk along the walls so I can see them.',
        level: 'ok', target: null
      };
    }
    const t = this.current;
    const d = Math.hypot(t.x - pose.x, t.z - pose.z);
    const flash = this.flash && now < this.flash.until ? this.flash.text + ' · ' : '';
    const text = this.blocked(pose, t)
      ? { msg: 'Walk around to the highlighted spot', sub: "It's on the other side of a wall — go through a doorway to see it." }
      : describe(t, d);
    return { ...text, sub: flash + text.sub, level: 'focus', target: t, dist: d };
  }

  /** Is there a mapped wall between the user and the target? */
  blocked(pose, t) {
    const g = this.grid;
    const d = Math.hypot(t.x - pose.x, t.z - pose.z);
    const n = Math.floor((d - 0.35) / (g.res / 2));
    for (let s = 2; s < n; s++) {
      const f = s * (g.res / 2) / d;
      const k = g.indexAt(pose.x + (t.x - pose.x) * f, pose.z + (t.z - pose.z) * f);
      if (k >= 0 && g.isWall(k)) return true;
    }
    return false;
  }

  countSeen() {
    const g = this.grid;
    if (!g.hasBounds()) return 0;
    if (this._seenVer === g.version) return this._seen;
    let n = 0;
    for (let j = g.minJ; j <= g.maxJ; j += 2) { const row = j * g.size; for (let i = g.minI; i <= g.maxI; i += 2) if (g.obs[row + i]) n++; }
    this._seenVer = g.version; this._seen = n * 4;
    return this._seen;
  }

  findTargets(plan, pose) {
    const g = this.grid, S = g.size;
    const out = [];
    const i0 = g.minI + 1, i1 = g.maxI - 1, j0 = g.minJ + 1, j1 = g.maxJ - 1;
    if (i1 <= i0 || j1 <= j0) return out;
    const W = i1 - i0 + 1, Hh = j1 - j0 + 1;

    const nearOcc = (i, j) => {
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const k = g.index(i + di, j + dj); if (k >= 0 && g.state(k) === OCC) return true;
      }
      return false;
    };

    // --- frontier: free cells next to never-observed cells
    const front = new Uint8Array(W * Hh);
    const outX = new Float32Array(W * Hh), outZ = new Float32Array(W * Hh);
    const confl = new Uint8Array(W * Hh);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * S + i, li = (j - j0) * W + (i - i0);
      const st = g.state(k);
      if (st === FREE) {
        let ox = 0, oz = 0, cnt = 0;
        if (!g.obs[k - 1]) { ox--; cnt++; } if (!g.obs[k + 1]) { ox++; cnt++; }
        if (!g.obs[k - S]) { oz--; cnt++; } if (!g.obs[k + S]) { oz++; cnt++; }
        if (cnt && !nearOcc(i, j)) { front[li] = 1; outX[li] = ox; outZ[li] = oz; }
      } else if (g.obs[k] >= 10 && g.hits[k] >= 2 && Math.abs(g.L[k]) < 0.5 && !(g.flags[k] & 1)) {
        confl[li] = 1;
      }
    }
    for (const c of clusters(front, W, Hh, 2)) {
      if (c.cells.length < 10) continue;
      let cx = 0, cz = 0, ox = 0, oz = 0;
      for (const li of c.cells) { cx += li % W; cz += Math.floor(li / W); ox += outX[li]; oz += outZ[li]; }
      cx /= c.cells.length; cz /= c.cells.length;
      const on = Math.hypot(ox, oz) || 1;
      const [wx, wz] = g.centerOf(cx + i0, cz + j0);
      const size = c.cells.length * g.res;
      out.push({ type: 'unseen', x: wx + ox / on * 0.6, z: wz + oz / on * 0.6, size, info: { len: size } });
    }
    for (const c of clusters(confl, W, Hh, 1)) {
      if (c.cells.length < 6) continue;
      let cx = 0, cz = 0;
      for (const li of c.cells) { cx += li % W; cz += Math.floor(li / W); }
      const [wx, wz] = g.centerOf(cx / c.cells.length + i0, cz / c.cells.length + j0);
      out.push({ type: 'conflict', x: wx, z: wz, size: c.cells.length * g.res, info: {} });
    }

    // --- walls the extractor is unsure about
    for (const w of plan.walls) {
      const len = Math.hypot(w.b.x - w.a.x, w.b.z - w.a.z);
      if (len >= 0.6 && w.conf < 0.55)
        out.push({ type: 'patchy', x: (w.a.x + w.b.x) / 2, z: (w.a.z + w.b.z) / 2, size: len, info: { conf: w.conf, a: w.a, b: w.b } });
    }
    for (const o of plan.openings) {
      if (o.type !== 'unknown') continue;
      const len = Math.hypot(o.b.x - o.a.x, o.b.z - o.a.z);
      out.push({ type: 'gap', x: (o.a.x + o.b.x) / 2, z: (o.a.z + o.b.z) / 2, size: Math.max(1, len), info: { a: o.a, b: o.b } });
    }

    const filtered = out.filter(t => !this.ignored.some(ig => Math.hypot(ig.x - t.x, ig.z - t.z) < 0.9));
    for (const t of filtered) {
      const d = Math.hypot(t.x - pose.x, t.z - pose.z);
      t.score = PRIORITY[t.type] * Math.min(t.size, 3) / (1 + 0.4 * d);
    }
    filtered.sort((a, b) => b.score - a.score);
    return filtered;
  }
}

function describe(t, d) {
  const far = d > 3.5;
  switch (t.type) {
    case 'unseen': return far
      ? { msg: 'Walk toward the highlighted area', sub: "I haven't mapped that part yet." }
      : { msg: 'Point your camera here', sub: 'Slowly sweep from the floor up to the wall — I haven\'t seen this spot.' };
    case 'gap': return { msg: 'Is there a doorway here?', sub: 'Point at the gap in the wall so I can tell whether it is open.' };
    case 'patchy': return { msg: 'Focus on this wall', sub: `I only caught ${Math.round(t.info.conf * 100)}% of it — sweep slowly along its length.` };
    case 'conflict': return { msg: 'Something here confuses me', sub: 'Glass, a mirror or clutter? Look at it from a different angle.' };
  }
  return { msg: 'Look here', sub: '' };
}

/** Connected components (8-connected, with a reach in cells) of a mask. */
function clusters(mask, W, H, reach) {
  const seen = new Uint8Array(mask.length);
  const res = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    const cells = [], stack = [s]; seen[s] = 1;
    while (stack.length) {
      const c = stack.pop(); cells.push(c);
      const ci = c % W, cj = (c - ci) / W;
      for (let dj = -reach; dj <= reach; dj++) for (let di = -reach; di <= reach; di++) {
        const ni = ci + di, nj = cj + dj;
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nb = nj * W + ni;
        if (mask[nb] && !seen[nb]) { seen[nb] = 1; stack.push(nb); }
      }
    }
    res.push({ cells });
  }
  return res;
}
