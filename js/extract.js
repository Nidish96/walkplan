// Turns the occupancy grid into a vector floor plan:
//  1. find the dominant wall orientation (most homes are "Manhattan": walls at 90°)
//  2. fit straight wall lines along / across that orientation
//  3. split lines into segments, classify gaps as doors, openings or unknown
//  4. snap segment ends into corners
//  5. flood-fill free space between walls into rooms

import { OCC, FREE, UNKNOWN, UNSURE } from './grid.js?v=__V__';

let nextId = 1;
export const newId = () => `w${nextId++}`;

export function emptyPlan() {
  return { version: 1, theta: 0, walls: [], openings: [], rooms: [] };
}

export function extractPlan(grid) {
  const plan = emptyPlan();
  if (!grid.hasBounds()) return plan;
  const { res } = grid;

  // 1. occupied cell centres
  const px = [], pz = [];
  for (let j = grid.minJ; j <= grid.maxJ; j++) for (let i = grid.minI; i <= grid.maxI; i++) {
    const k = j * grid.size + i;
    if (grid.isWall(k)) {
      const [x, z] = grid.centerOf(i, j);
      px.push(x); pz.push(z);
    }
  }
  const n = px.length;
  if (n < 12) return plan;

  // 2. local orientation by PCA over neighbours
  const R = 0.25, cs = R;
  const hash = new Map();
  const key = (a, b) => a * 73856093 ^ b * 19349663;
  for (let p = 0; p < n; p++) {
    const k = key(Math.floor(px[p] / cs), Math.floor(pz[p] / cs));
    let l = hash.get(k); if (!l) hash.set(k, l = []); l.push(p);
  }
  const ang = new Float32Array(n), lin = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const ci = Math.floor(px[p] / cs), cj = Math.floor(pz[p] / cs);
    let c = 0, mx = 0, mz = 0, sxx = 0, sxz = 0, szz = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const l = hash.get(key(ci + di, cj + dj)); if (!l) continue;
      for (const q of l) {
        const dx = px[q] - px[p], dz = pz[q] - pz[p];
        if (dx * dx + dz * dz > R * R) continue;
        c++; mx += dx; mz += dz; sxx += dx * dx; sxz += dx * dz; szz += dz * dz;
      }
    }
    if (c < 4) { lin[p] = 0; continue; }
    mx /= c; mz /= c;
    sxx = sxx / c - mx * mx; sxz = sxz / c - mx * mz; szz = szz / c - mz * mz;
    const tr = sxx + szz, dd = Math.sqrt(((sxx - szz) / 2) ** 2 + sxz * sxz);
    const l1 = tr / 2 + dd, l2 = tr / 2 - dd;
    ang[p] = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    lin[p] = (l1 - l2) / (l1 + l2 + 1e-9);
  }

  // dominant orientation (mod 90°)
  const H = 90, hist = new Float32Array(H);
  const Q = Math.PI / 2;
  const mod = (a, m) => ((a % m) + m) % m;
  for (let p = 0; p < n; p++) if (lin[p] > 0.6) hist[Math.floor(mod(ang[p], Q) / Q * H) % H] += lin[p];
  let best = 0, bestV = -1;
  for (let b = 0; b < H; b++) {
    let v = 0; for (let o = -3; o <= 3; o++) v += hist[(b + o + H) % H] * (4 - Math.abs(o));
    if (v > bestV) { bestV = v; best = b; }
  }
  let theta = (best + 0.5) / H * Q;
  { // refine using the 4-fold circular mean of nearby orientations
    let s = 0, c = 0;
    for (let p = 0; p < n; p++) {
      if (lin[p] < 0.6) continue;
      let d = mod(ang[p] - theta + Q / 2, Q) - Q / 2;
      if (Math.abs(d) > 0.14) continue;
      s += Math.sin(4 * ang[p]) * lin[p]; c += Math.cos(4 * ang[p]) * lin[p];
    }
    if (c || s) theta = mod(Math.atan2(s, c) / 4, Q);
  }
  plan.theta = theta;

  // 3. rotate into the wall-aligned frame and split into along-u / along-v points
  const ct = Math.cos(theta), st = Math.sin(theta);
  const hu = [], hv = [], vu = [], vv = [];
  for (let p = 0; p < n; p++) {
    if (lin[p] < 0.45) continue;
    const u = px[p] * ct + pz[p] * st, v = -px[p] * st + pz[p] * ct;
    const d = mod(ang[p] - theta, Math.PI);
    if (d < 0.4 || d > Math.PI - 0.4) { hu.push(u); hv.push(v); }
    else if (Math.abs(d - Math.PI / 2) < 0.4) { vu.push(u); vv.push(v); }
  }
  const toWorld = (u, v) => ({ x: ct * u - st * v, z: st * u + ct * v });

  const segs = [];
  const gaps = [];
  findLines(hu, hv, res, 'H', segs, gaps);
  findLines(vv, vu, res, 'V', segs, gaps);

  // 4. snap ends into corners
  const SNAP = 0.4;
  const Hs = segs.filter(s => s.kind === 'H'), Vs = segs.filter(s => s.kind === 'V');
  for (const h of Hs) for (const v of Vs) {
    // h: perp = v-coordinate, along = u. v: perp = u-coordinate, along = v.
    if (h.perp < v.a - SNAP || h.perp > v.b + SNAP) continue;
    if (v.perp < h.a - SNAP || v.perp > h.b + SNAP) continue;
    if (Math.abs(h.a - v.perp) < SNAP) h.a = v.perp;
    else if (Math.abs(h.b - v.perp) < SNAP) h.b = v.perp;
    if (Math.abs(v.a - h.perp) < SNAP) v.a = h.perp;
    else if (Math.abs(v.b - h.perp) < SNAP) v.b = h.perp;
  }

  for (const s of segs) {
    const [a, b] = s.kind === 'H'
      ? [toWorld(s.a, s.perp), toWorld(s.b, s.perp)]
      : [toWorld(s.perp, s.a), toWorld(s.perp, s.b)];
    plan.walls.push({ id: newId(), a, b, conf: +s.coverage.toFixed(2) });
  }

  // classify gaps using what the grid saw inside them
  for (const g of gaps) {
    const [a, b] = g.kind === 'H'
      ? [toWorld(g.a, g.perp), toWorld(g.b, g.perp)]
      : [toWorld(g.perp, g.a), toWorld(g.perp, g.b)];
    let free = 0, unk = 0, tot = 0;
    const len = g.b - g.a, steps = Math.max(2, Math.round(len / res));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const k = grid.indexAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
      if (k < 0) continue;
      tot++;
      const st2 = grid.state(k);
      if (st2 === FREE) free++; else if (st2 === UNKNOWN || st2 === UNSURE) unk++;
    }
    if (!tot) continue;
    let type = null;
    if (free / tot > 0.5) type = len <= 1.3 ? 'door' : 'opening';
    else if (unk / tot > 0.4) type = 'unknown';
    if (type) plan.openings.push({ id: newId(), a, b, type });
  }

  plan.rooms = detectRooms(grid, plan);
  return plan;
}

function findLines(along, perp, res, kind, segs, gaps) {
  const n = along.length;
  if (n < 5) return;
  let lo = Infinity, hi = -Infinity;
  for (const p of perp) { if (p < lo) lo = p; if (p > hi) hi = p; }
  const nb = Math.floor((hi - lo) / res) + 1;
  const hist = new Float32Array(nb + 4);
  for (const p of perp) hist[Math.floor((p - lo) / res) + 2]++;
  const sm = new Float32Array(hist.length);
  for (let b = 2; b < hist.length - 2; b++) sm[b] = hist[b - 2] + 2 * hist[b - 1] + 3 * hist[b] + 2 * hist[b + 1] + hist[b + 2];

  const peaks = [];
  for (let b = 2; b < sm.length - 2; b++)
    if (sm[b] >= 25 && sm[b] >= sm[b - 1] && sm[b] > sm[b + 1]) peaks.push(b);
  peaks.sort((a, b) => sm[b] - sm[a]);
  const lines = [];
  for (const b of peaks) {
    const c = lo + (b - 2 + 0.5) * res;
    if (lines.every(l => Math.abs(l - c) > 0.25)) lines.push(c);
  }

  const used = new Uint8Array(n);
  for (const c0 of lines) {
    const idx = [];
    let sum = 0;
    for (let p = 0; p < n; p++) if (!used[p] && Math.abs(perp[p] - c0) < 0.12) { idx.push(p); sum += perp[p]; }
    if (idx.length < 5) continue;
    for (const p of idx) used[p] = 1;
    const c = sum / idx.length;
    const xs = idx.map(p => along[p]).sort((a, b) => a - b);
    let start = 0;
    const runs = [];
    for (let q = 1; q <= xs.length; q++) {
      if (q === xs.length || xs[q] - xs[q - 1] > 0.3) {
        const a = xs[start] - res / 2, b = xs[q - 1] + res / 2;
        const bins = new Set();
        for (let r = start; r < q; r++) bins.add(Math.floor(xs[r] / res));
        const len = b - a;
        if (len >= 0.3 && q - start >= 4) runs.push({ kind, perp: c, a, b, coverage: Math.min(1, bins.size * res / len) });
        start = q;
      }
    }
    for (let r = 0; r < runs.length; r++) {
      segs.push(runs[r]);
      if (r > 0) {
        const g = runs[r].a - runs[r - 1].b;
        if (g > 0.3 && g < 3) gaps.push({ kind, perp: c, a: runs[r - 1].b, b: runs[r].a });
      }
    }
  }
}

/** Flood-fill seen free space, with walls and openings as barriers, into rooms. */
export function detectRooms(grid, plan) {
  if (!grid.hasBounds()) return [];
  const cell = 0.1, f = Math.round(cell / grid.res);
  const i0 = grid.minI, j0 = grid.minJ;
  const W = Math.ceil((grid.maxI - i0 + 1) / f) + 2, Hh = Math.ceil((grid.maxJ - j0 + 1) / f) + 2;
  if (W * Hh > 4e6) return [];
  const ox = grid.centerOf(i0, j0)[0] - grid.res / 2 - cell, oz = grid.centerOf(i0, j0)[1] - grid.res / 2 - cell;
  const free = new Uint8Array(W * Hh), block = new Uint8Array(W * Hh);
  for (let j = grid.minJ; j <= grid.maxJ; j++) for (let i = grid.minI; i <= grid.maxI; i++) {
    const k = j * grid.size + i;
    if (grid.state(k) === FREE) free[(Math.floor((j - j0) / f) + 1) * W + Math.floor((i - i0) / f) + 1] = 1;
  }
  const raster = (a, b) => {
    const len = Math.hypot(b.x - a.x, b.z - a.z), steps = Math.max(1, Math.ceil(len / (cell / 2)));
    for (let s = 0; s <= steps; s++) {
      const x = a.x + (b.x - a.x) * s / steps, z = a.z + (b.z - a.z) * s / steps;
      // an 8-connected line of blocked cells stops a 4-connected flood fill
      const ci = Math.floor((x - ox) / cell), cj = Math.floor((z - oz) / cell);
      if (ci >= 0 && cj >= 0 && ci < W && cj < Hh) block[cj * W + ci] = 1;
    }
  };
  for (const w of plan.walls) raster(w.a, w.b);
  for (const o of plan.openings) raster(o.a, o.b);

  const label = new Int32Array(W * Hh).fill(-1);
  const rooms = [];
  const stack = [];
  for (let s = 0; s < W * Hh; s++) {
    if (!free[s] || block[s] || label[s] >= 0) continue;
    const id = rooms.length;
    let cnt = 0, sx = 0, sz = 0;
    stack.push(s); label[s] = id;
    while (stack.length) {
      const c = stack.pop();
      cnt++; sx += c % W; sz += Math.floor(c / W);
      const ci = c % W;
      for (const nb of [c - 1, c + 1, c - W, c + W]) {
        if (nb < 0 || nb >= W * Hh) continue;
        if ((nb === c - 1 && ci === 0) || (nb === c + 1 && ci === W - 1)) continue;
        if (free[nb] && !block[nb] && label[nb] < 0) { label[nb] = id; stack.push(nb); }
      }
    }
    rooms.push({ cnt, sx, sz });
  }
  const out = [];
  let num = 1;
  for (const r of rooms) {
    const area = r.cnt * cell * cell;
    if (area < 1.5) continue;
    out.push({ id: newId(), name: `Room ${num++}`, x: ox + (r.sx / r.cnt + 0.5) * cell, z: oz + (r.sz / r.cnt + 0.5) * cell, area: +area.toFixed(1) });
  }
  return out;
}
