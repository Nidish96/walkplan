// Trace mode: the user walks along the walls of each room and taps at corners.
// Step counting drifts, so each room is checked when it is closed:
//  - wall directions are snapped to 90° steps from the most reliable wall
//  - lengths are adjusted (weighted least squares) so the loop closes
//  - if the loop was badly off, the least reliable wall is flagged and the
//    user is asked to walk just that wall again.

import { newId } from './extract.js?v=__V__';

const SNAP = 25 * Math.PI / 180;

export class Tracer {
  constructor({ armOffset = 0.35 } = {}) {
    this.rooms = [];
    this.current = null;
    this.review = null;   // result of a room that didn't close cleanly
    this.rewalk = null;   // {seg, start}
    this.armOffset = armOffset;
    this.theta = null;
  }

  startRoom(pos) {
    this.current = { corners: [{ ...pos }], doors: [], raw: null };
    this.review = null;
  }

  corner(pos) {
    if (!this.current) return;
    const last = this.current.corners.at(-1);
    if (Math.hypot(pos.x - last.x, pos.z - last.z) < 0.3) return 'too-short';
    this.current.corners.push({ ...pos });
  }

  undo() {
    if (!this.current) return;
    if (this.current.doors.length && this.current.doors.at(-1).seg === this.current.corners.length - 1) this.current.doors.pop();
    else if (this.current.corners.length > 1) this.current.corners.pop();
  }

  door(pos) {
    if (!this.current) return;
    this.current.doors.push({ seg: this.current.corners.length - 1, pos: { ...pos } });
  }

  /** Close the room at the current position (which should be back at the first corner). */
  finishRoom(pos) {
    const c = this.current;
    if (!c) return null;
    const pts = [...c.corners, { ...pos }];
    if (pts.length < 4) return { error: 'Walk at least three walls (tap Corner at each corner) before closing the room.' };
    c.raw = [];
    for (let i = 0; i < pts.length - 1; i++) c.raw.push({ x: pts[i + 1].x - pts[i].x, z: pts[i + 1].z - pts[i].z });
    return this._solve();
  }

  startRewalk(seg, pos) { this.rewalk = { seg, start: { ...pos } }; }
  endRewalk(pos) {
    const r = this.rewalk; this.rewalk = null;
    if (!r || !this.current) return null;
    const v = { x: pos.x - r.start.x, z: pos.z - r.start.z };
    const old = this.current.raw[r.seg];
    // keep the original direction if the new walk wobbled; trust the new length
    const L = Math.hypot(v.x, v.z), Lo = Math.hypot(old.x, old.z) || 1;
    const dot = (v.x * old.x + v.z * old.z) / (L * Lo || 1);
    this.current.raw[r.seg] = dot > 0.7 ? v : { x: old.x / Lo * L, z: old.z / Lo * L };
    return this._solve();
  }

  _solve() {
    const c = this.current, raw = c.raw, n = raw.length;
    const len = raw.map(v => Math.hypot(v.x, v.z));
    const ang = raw.map(v => Math.atan2(v.z, v.x));
    let ref = this.theta;
    if (ref === null) { let bi = 0; len.forEach((l, i) => { if (l > len[bi]) bi = i; }); ref = ang[bi]; }
    const snapped = ang.map(a => {
      const k = Math.round((a - ref) / (Math.PI / 2));
      const s = ref + k * Math.PI / 2;
      const d = Math.atan2(Math.sin(a - s), Math.cos(a - s));
      return Math.abs(d) < SNAP ? { a: s, ok: true } : { a, ok: false };
    });
    const u = snapped.map(s => ({ x: Math.cos(s.a), z: Math.sin(s.a) }));
    const ex = len.reduce((s, l, i) => s + l * u[i].x, 0), ez = len.reduce((s, l, i) => s + l * u[i].z, 0);
    const sig2 = len.map(l => (0.05 + 0.1 * l) ** 2);
    // l' = l - W Uᵀ (U W Uᵀ)⁻¹ e
    let a = 0, b = 0, d = 0;
    for (let i = 0; i < n; i++) { a += sig2[i] * u[i].x * u[i].x; b += sig2[i] * u[i].x * u[i].z; d += sig2[i] * u[i].z * u[i].z; }
    const det = a * d - b * b;
    let adj = len.slice(), solvable = Math.abs(det) > 1e-9;
    if (solvable) {
      const lx = (d * ex - b * ez) / det, lz = (-b * ex + a * ez) / det;
      adj = len.map((l, i) => l - sig2[i] * (u[i].x * lx + u[i].z * lz));
    }
    const perim = len.reduce((s, l) => s + l, 0);
    const err = Math.hypot(ex, ez);
    const change = adj.map((l, i) => Math.abs(l - len[i]) / Math.max(0.5, len[i]));
    let worst = -1, wv = 0;
    snapped.forEach((s, i) => { if (!s.ok && worst < 0) worst = i; });
    if (worst < 0) change.forEach((v, i) => { if (v > wv) { wv = v; worst = i; } });
    const bad = !solvable || adj.some(l => l < 0.15) || snapped.some(s => !s.ok) || err / perim > 0.1;

    // polygon of the walking path, then pushed out to where the walls are
    const start = c.corners[0];
    const path = [{ ...start }];
    for (let i = 0; i < n - 1; i++) { const p = path.at(-1); path.push({ x: p.x + u[i].x * adj[i], z: p.z + u[i].z * adj[i] }); }
    const poly = offsetPolygon(path, this.armOffset);

    const doors = c.doors.map(dr => {
      const i = Math.min(dr.seg, n - 1);
      const s = c.corners[i] || start;
      const t = Math.max(0, Math.min(1, ((dr.pos.x - s.x) * raw[i].x + (dr.pos.z - s.z) * raw[i].z) / (len[i] * len[i] || 1)));
      return { seg: i, t };
    });

    this.review = {
      ok: !bad, err, perim, worst, poly, doors, theta: ref,
      unsnapped: snapped.map((s, i) => s.ok ? -1 : i).filter(i => i >= 0),
      message: bad
        ? (snapped.some(s => !s.ok)
          ? `Wall ${worst + 1} isn't at a right angle to the others. Walk along it again, holding the phone steady.`
          : `The room didn't close — the loop was off by ${err.toFixed(1)} m. Wall ${worst + 1} looks least reliable; please walk it again.`)
        : `Room closed (loop error ${err.toFixed(2)} m). Looks good!`,
    };
    return this.review;
  }

  acceptRoom() {
    const r = this.review;
    if (!r) return;
    if (this.theta === null) this.theta = r.theta;
    const n = r.poly.length;
    let area = 0, cx = 0, cz = 0;
    for (let i = 0; i < n; i++) { const p = r.poly[i], q = r.poly[(i + 1) % n]; area += p.x * q.z - q.x * p.z; }
    for (const p of r.poly) { cx += p.x / n; cz += p.z / n; }
    this.rooms.push({ poly: r.poly, doors: r.doors, area: Math.abs(area / 2), x: cx, z: cz });
    this.current = null; this.review = null;
  }

  toPlan() {
    const plan = { version: 1, theta: this.theta || 0, walls: [], openings: [], rooms: [] };
    this.rooms.forEach((r, ri) => {
      const n = r.poly.length;
      const group = `room${ri + 1}`; // lets the editor move/rotate a whole traced room
      const w0 = plan.walls.length, o0 = plan.openings.length;
      for (let i = 0; i < n; i++) {
        const a = r.poly[i], b = r.poly[(i + 1) % n];
        const L = Math.hypot(b.x - a.x, b.z - a.z), ux = (b.x - a.x) / L, uz = (b.z - a.z) / L;
        const ds = r.doors.filter(d => d.seg === i).map(d => d.t * L).sort((x, y) => x - y);
        let s = 0;
        for (const c of ds) {
          const d0 = Math.max(s, c - 0.42), d1 = Math.min(L, c + 0.42);
          if (d0 - s > 0.05) plan.walls.push({ id: newId(), a: { x: a.x + ux * s, z: a.z + uz * s }, b: { x: a.x + ux * d0, z: a.z + uz * d0 }, conf: 1 });
          plan.openings.push({ id: newId(), type: 'door', a: { x: a.x + ux * d0, z: a.z + uz * d0 }, b: { x: a.x + ux * d1, z: a.z + uz * d1 } });
          s = d1;
        }
        if (L - s > 0.05) plan.walls.push({ id: newId(), a: { x: a.x + ux * s, z: a.z + uz * s }, b: { ...b }, conf: 1 });
      }
      for (const w of plan.walls.slice(w0)) w.group = group;
      for (const o of plan.openings.slice(o0)) o.group = group;
      plan.rooms.push({ id: newId(), name: `Room ${ri + 1}`, x: r.x, z: r.z, area: +r.area.toFixed(1), group });
    });
    return plan;
  }
}

/** Offset a closed polygon outward by d (works for any winding). */
function offsetPolygon(pts, d) {
  const n = pts.length;
  let area = 0;
  for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; area += p.x * q.z - q.x * p.z; }
  const sgn = area > 0 ? -1 : 1; // normal (−uz, ux) points inward for positive area in x-right/z-down
  const lines = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    const L = Math.hypot(q.x - p.x, q.z - p.z) || 1;
    const ux = (q.x - p.x) / L, uz = (q.z - p.z) / L, nx = -uz * sgn, nz = ux * sgn;
    lines.push({ p: { x: p.x + nx * d, z: p.z + nz * d }, u: { x: ux, z: uz } });
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const A = lines[(i - 1 + n) % n], B = lines[i];
    const den = A.u.x * B.u.z - A.u.z * B.u.x;
    if (Math.abs(den) < 1e-6) { out.push({ ...B.p }); continue; }
    const t = ((B.p.x - A.p.x) * B.u.z - (B.p.z - A.p.z) * B.u.x) / den;
    out.push({ x: A.p.x + A.u.x * t, z: A.p.z + A.u.z * t });
  }
  return out;
}
