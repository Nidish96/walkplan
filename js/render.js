// Drawing: live minimap during the scan, the editable plan view, and exports.

import { OCC, FREE, UNSURE } from './grid.js?v=__V__';
import { newId } from './extract.js?v=__V__';

// ---------- scan raster ----------

/** Renders the grid's evidence into a canvas at one pixel per cell. */
export function buildGridImage(grid, style = 'dark') {
  if (!grid.hasBounds()) return null;
  const { minI, maxI, minJ, maxJ, size } = grid;
  const w = maxI - minI + 1, h = maxJ - minJ + 1;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const pal = style === 'dark'
    ? { free: [40, 70, 120, 200], occ: [235, 245, 255, 255], unsure: [255, 159, 67, 200], furn: [80, 110, 150, 200] }
    : { free: [228, 236, 246, 255], occ: [120, 130, 145, 255], unsure: [255, 205, 150, 255], furn: [205, 215, 228, 255] };
  for (let j = 0; j < h; j++) {
    const row = (j + minJ) * size;
    for (let i = 0; i < w; i++) {
      const k = row + i + minI;
      if (!grid.obs[k]) continue;
      const st = grid.state(k);
      const c = (grid.flags[k] & 1) && st !== OCC ? pal.furn : st === OCC ? pal.occ : st === FREE ? pal.free : pal.unsure;
      const p = (j * w + i) * 4;
      d[p] = c[0]; d[p + 1] = c[1]; d[p + 2] = c[2]; d[p + 3] = c[3];
    }
  }
  ctx.putImageData(img, 0, 0);
  const [x0, z0] = grid.centerOf(minI, minJ);
  return { canvas: cv, x0: x0 - grid.res / 2, z0: z0 - grid.res / 2, res: grid.res, w, h };
}

// ---------- minimap ----------

export function drawMinimap(canvas, { gridImg, plan, path, pose, target, ppm = 28, trace }) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (canvas.width !== W * dpr || canvas.height !== H * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(8,12,24,0.78)';
  ctx.fillRect(0, 0, W, H);
  if (!pose) return;
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.scale(ppm, ppm);
  ctx.translate(-pose.x, -pose.z);

  if (gridImg) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(gridImg.canvas, gridImg.x0, gridImg.z0, gridImg.w * gridImg.res, gridImg.h * gridImg.res);
  }
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#4dd0e1';
  ctx.lineWidth = 0.1;
  for (const w of plan.walls) { ctx.beginPath(); ctx.moveTo(w.a.x, w.a.z); ctx.lineTo(w.b.x, w.b.z); ctx.stroke(); }
  for (const o of plan.openings) {
    ctx.strokeStyle = o.type === 'unknown' ? '#ff5c8a' : '#9ccc65';
    ctx.setLineDash([0.1, 0.08]); ctx.lineWidth = 0.06;
    ctx.beginPath(); ctx.moveTo(o.a.x, o.a.z); ctx.lineTo(o.b.x, o.b.z); ctx.stroke();
  }
  ctx.setLineDash([]);

  if (trace) drawTraceOverlay(ctx, trace);

  if (path.length > 1) {
    ctx.strokeStyle = 'rgba(255,214,0,0.7)'; ctx.lineWidth = 0.04; ctx.setLineDash([0.08, 0.08]);
    ctx.beginPath(); ctx.moveTo(path[0].x, path[0].z);
    for (const p of path) ctx.lineTo(p.x, p.z);
    ctx.stroke(); ctx.setLineDash([]);
  }

  if (target) {
    const pulse = 0.35 + 0.12 * Math.sin(performance.now() / 180);
    ctx.strokeStyle = '#ff3df2'; ctx.lineWidth = 0.07;
    ctx.beginPath(); ctx.arc(target.x, target.z, pulse, 0, Math.PI * 2); ctx.stroke();
    if (target.info && target.info.a) {
      ctx.lineWidth = 0.14; ctx.strokeStyle = 'rgba(255,61,242,0.6)';
      ctx.beginPath(); ctx.moveTo(target.info.a.x, target.info.a.z); ctx.lineTo(target.info.b.x, target.info.b.z); ctx.stroke();
    }
  }

  // the user
  ctx.translate(pose.x, pose.z);
  ctx.rotate(pose.yaw);
  ctx.fillStyle = '#ffd600';
  ctx.beginPath(); ctx.moveTo(0.32, 0); ctx.lineTo(-0.18, 0.17); ctx.lineTo(-0.1, 0); ctx.lineTo(-0.18, -0.17); ctx.closePath(); ctx.fill();
  ctx.restore();

  // scale bar
  ctx.fillStyle = '#cfd8dc'; ctx.font = '10px system-ui';
  ctx.fillRect(8, H - 10, ppm, 2); ctx.fillText('1 m', 8 + ppm + 4, H - 6);
}

function drawTraceOverlay(ctx, trace) {
  ctx.lineWidth = 0.1; ctx.lineCap = 'round';
  for (const r of trace.rooms) {
    ctx.strokeStyle = '#4dd0e1';
    ctx.beginPath();
    r.poly.forEach((p, i) => i ? ctx.lineTo(p.x, p.z) : ctx.moveTo(p.x, p.z));
    ctx.closePath(); ctx.stroke();
  }
  if (trace.current) {
    const c = trace.current.corners;
    ctx.strokeStyle = '#80deea';
    ctx.beginPath();
    c.forEach((p, i) => i ? ctx.lineTo(p.x, p.z) : ctx.moveTo(p.x, p.z));
    if (trace.pos) ctx.lineTo(trace.pos.x, trace.pos.z);
    ctx.stroke();
    ctx.fillStyle = '#80deea';
    for (const p of c) { ctx.beginPath(); ctx.arc(p.x, p.z, 0.08, 0, 7); ctx.fill(); }
    if (trace.highlight != null && c[trace.highlight + 1]) {
      ctx.strokeStyle = '#ff3df2'; ctx.lineWidth = 0.18;
      ctx.beginPath(); ctx.moveTo(c[trace.highlight].x, c[trace.highlight].z); ctx.lineTo(c[trace.highlight + 1].x, c[trace.highlight + 1].z); ctx.stroke();
    }
  }
}

// ---------- plan view / editor ----------

const len = (w) => Math.hypot(w.b.x - w.a.x, w.b.z - w.a.z);

export class PlanEditor {
  constructor(canvas, { onSelect, onChange } = {}) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.plan = null;
    this.underlay = null;
    this.showUnderlay = true;
    this.showDims = true;
    this.tool = 'select';
    this.sel = null;
    this.pending = null; // first point of a wall being added
    this.hover = null;
    this.onSelect = onSelect || (() => {});
    this.onChange = onChange || (() => {});
    this.view = { s: 60, ox: 0, oy: 0 };
    this.pointers = new Map();
    this._bind();
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  load(plan, underlay) {
    this.plan = plan; this.underlay = underlay; this.sel = null; this.pending = null;
    this.fit();
  }

  bounds() {
    const xs = [], zs = [];
    for (const w of this.plan.walls) { xs.push(w.a.x, w.b.x); zs.push(w.a.z, w.b.z); }
    for (const r of this.plan.rooms) { xs.push(r.x); zs.push(r.z); }
    if (!xs.length) return { x0: -3, x1: 3, z0: -3, z1: 3 };
    return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
  }

  fit() {
    const r = this.cv.getBoundingClientRect();
    const b = this.bounds();
    const s = Math.min(r.width / (b.x1 - b.x0 + 2), r.height / (b.z1 - b.z0 + 2));
    this.view.s = Math.max(10, Math.min(300, s));
    this.view.ox = r.width / 2 - ((b.x0 + b.x1) / 2) * this.view.s;
    this.view.oy = r.height / 2 - ((b.z0 + b.z1) / 2) * this.view.s;
    this.draw();
  }

  toWorld(px, py) { return { x: (px - this.view.ox) / this.view.s, z: (py - this.view.oy) / this.view.s }; }
  toScreen(p) { return { x: p.x * this.view.s + this.view.ox, y: p.z * this.view.s + this.view.oy }; }

  _bind() {
    const cv = this.cv;
    let start = null, pinch = null;
    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (this.pointers.size === 1) {
        start = { x: e.offsetX, y: e.offsetY, ox: this.view.ox, oy: this.view.oy, moved: false };
        const s0 = this.sel;
        if (this.tool === 'select' && s0 && s0.kind === 'room' && s0.item.group) {
          const h = this.hitTest(this.toWorld(e.offsetX, e.offsetY));
          if (h && h.item === s0.item) start.drag = { group: s0.item.group, last: this.toWorld(e.offsetX, e.offsetY) };
        }
      }
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: this.view.s, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, ox: this.view.ox, oy: this.view.oy };
        start = null;
      }
    });
    cv.addEventListener('pointermove', (e) => {
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      if (pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const k = Math.hypot(a.x - b.x, a.y - b.y) / pinch.d;
        const s = Math.max(10, Math.min(400, pinch.s * k));
        const wx = (pinch.cx - pinch.ox) / pinch.s, wz = (pinch.cy - pinch.oy) / pinch.s;
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        this.view.s = s; this.view.ox = cx - wx * s; this.view.oy = cy - wz * s;
        this.draw();
      } else if (start) {
        const dx = e.offsetX - start.x, dy = e.offsetY - start.y;
        if (Math.hypot(dx, dy) > 6) start.moved = true;
        if (start.moved && start.drag) {
          const w = this.toWorld(e.offsetX, e.offsetY);
          this.moveGroup(start.drag.group, w.x - start.drag.last.x, w.z - start.drag.last.z);
          start.drag.last = w; this.draw();
        } else if (start.moved) { this.view.ox = start.ox + dx; this.view.oy = start.oy + dy; this.draw(); }
      } else {
        this.hover = this.toWorld(e.offsetX, e.offsetY);
        if (this.pending) this.draw();
      }
    });
    const end = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) pinch = null;
      if (start && !start.moved && this.pointers.size === 0) this._tap(e.offsetX, e.offsetY);
      if (this.pointers.size === 0) start = null;
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const k = Math.exp(-e.deltaY * 0.0015);
      const w = this.toWorld(e.offsetX, e.offsetY);
      this.view.s = Math.max(10, Math.min(400, this.view.s * k));
      this.view.ox = e.offsetX - w.x * this.view.s; this.view.oy = e.offsetY - w.z * this.view.s;
      this.draw();
    }, { passive: false });
  }

  _snapPoint(p) {
    const tol = 14 / this.view.s;
    let best = null, bd = tol;
    for (const w of this.plan.walls) for (const q of [w.a, w.b]) {
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d < bd) { bd = d; best = q; }
    }
    return best ? { x: best.x, z: best.z } : p;
  }

  _snapAngle(a, b) {
    const th = this.plan.theta || 0;
    const ang = Math.atan2(b.z - a.z, b.x - a.x) - th;
    const q = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(ang - q) > 0.18) return b;
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    return { x: a.x + Math.cos(q + th) * L, z: a.z + Math.sin(q + th) * L };
  }

  hitTest(p) {
    const tol = 12 / this.view.s;
    for (const r of this.plan.rooms) if (Math.abs(r.x - p.x) < 0.8 && Math.abs(r.z - p.z) < 0.3) return { kind: 'room', item: r };
    let best = null, bd = tol;
    for (const [kind, list] of [['opening', this.plan.openings], ['wall', this.plan.walls]]) for (const w of list) {
      const d = distToSeg(p, w.a, w.b);
      if (d < bd) { bd = d; best = { kind, item: w }; }
    }
    return best;
  }

  _tap(px, py) {
    const p = this.toWorld(px, py);
    if (this.tool === 'select') {
      this.sel = this.hitTest(p);
      this.onSelect(this.sel);
    } else if (this.tool === 'wall') {
      const q = this._snapPoint(p);
      if (!this.pending) this.pending = q;
      else {
        const b = this._snapPoint(this._snapAngle(this.pending, q));
        if (Math.hypot(b.x - this.pending.x, b.z - this.pending.z) > 0.1) {
          this.plan.walls.push({ id: newId(), a: this.pending, b, conf: 1 });
          this.onChange();
        }
        this.pending = null;
      }
    } else if (this.tool === 'door') {
      const h = this.hitTest(p);
      if (h && h.kind === 'wall') { this.insertDoor(h.item, p); this.onChange(); }
    }
    this.draw();
  }

  insertDoor(w, p, width = 0.85) {
    const L = len(w);
    if (L < width + 0.1) { w.isDoor = true; this.plan.walls = this.plan.walls.filter(x => x !== w); this.plan.openings.push({ id: newId(), a: w.a, b: w.b, type: 'door' }); return; }
    const ux = (w.b.x - w.a.x) / L, uz = (w.b.z - w.a.z) / L;
    let t = (p.x - w.a.x) * ux + (p.z - w.a.z) * uz;
    t = Math.max(width / 2, Math.min(L - width / 2, t));
    const d0 = { x: w.a.x + ux * (t - width / 2), z: w.a.z + uz * (t - width / 2) };
    const d1 = { x: w.a.x + ux * (t + width / 2), z: w.a.z + uz * (t + width / 2) };
    this.plan.walls = this.plan.walls.filter(x => x !== w);
    const g = w.group ? { group: w.group } : {};
    if (t - width / 2 > 0.05) this.plan.walls.push({ id: newId(), a: w.a, b: d0, conf: w.conf, ...g });
    if (L - t - width / 2 > 0.05) this.plan.walls.push({ id: newId(), a: d1, b: w.b, conf: w.conf, ...g });
    this.plan.openings.push({ id: newId(), a: d0, b: d1, type: 'door', ...g });
  }

  groupItems(group) {
    return [...this.plan.walls, ...this.plan.openings].filter(w => w.group === group);
  }

  /** Each endpoint object once (pieces of a split wall share their points). */
  groupPoints(group) {
    const pts = new Set();
    for (const w of this.groupItems(group)) { pts.add(w.a); pts.add(w.b); }
    return [...pts];
  }

  moveGroup(group, dx, dz) {
    for (const p of this.groupPoints(group)) { p.x += dx; p.z += dz; }
    for (const r of this.plan.rooms) if (r.group === group) { r.x += dx; r.z += dz; }
  }

  rotateRoom(room) {
    if (!room || !room.group) return;
    const cx = room.x, cz = room.z;
    for (const p of this.groupPoints(room.group)) {
      const x = p.x - cx, z = p.z - cz;
      p.x = cx - z; p.z = cz + x;
    }
    this.draw(); this.onChange();
  }

  deleteSelected() {
    if (!this.sel) return;
    const it = this.sel.item;
    this.plan.walls = this.plan.walls.filter(w => w !== it);
    this.plan.openings = this.plan.openings.filter(w => w !== it);
    this.plan.rooms = this.plan.rooms.filter(w => w !== it);
    this.sel = null; this.onSelect(null); this.onChange(); this.draw();
  }

  convertSelected(type) {
    if (!this.sel) return;
    const it = this.sel.item;
    if (this.sel.kind === 'opening') {
      if (type === 'wall') {
        this.plan.openings = this.plan.openings.filter(o => o !== it);
        this.plan.walls.push({ id: newId(), a: it.a, b: it.b, conf: 1, ...(it.group ? { group: it.group } : {}) });
      } else it.type = type;
    } else if (this.sel.kind === 'wall' && type === 'door') {
      const mid = { x: (it.a.x + it.b.x) / 2, z: (it.a.z + it.b.z) / 2 };
      this.insertDoor(it, mid);
    }
    this.sel = null; this.onSelect(null); this.onChange(); this.draw();
  }

  draw() {
    const cv = this.cv, dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#fbfcfe'; ctx.fillRect(0, 0, W, H);
    if (!this.plan) return;
    ctx.save();
    ctx.translate(this.view.ox, this.view.oy);
    ctx.scale(this.view.s, this.view.s);
    // 1 m grid
    const tl = this.toWorld(0, 0), br = this.toWorld(W, H);
    ctx.strokeStyle = '#e8edf3'; ctx.lineWidth = 1 / this.view.s;
    ctx.beginPath();
    for (let x = Math.floor(tl.x); x <= br.x; x++) { ctx.moveTo(x, tl.z); ctx.lineTo(x, br.z); }
    for (let z = Math.floor(tl.z); z <= br.z; z++) { ctx.moveTo(tl.x, z); ctx.lineTo(br.x, z); }
    ctx.stroke();
    if (this.showUnderlay && this.underlay) {
      ctx.globalAlpha = 0.55; ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.underlay.canvas, this.underlay.x0, this.underlay.z0, this.underlay.w * this.underlay.res, this.underlay.h * this.underlay.res);
      ctx.globalAlpha = 1;
    }
    drawPlanVector(ctx, this.plan, { px: 1 / this.view.s, dims: this.showDims, sel: this.sel && this.sel.item });
    if (this.pending) {
      ctx.fillStyle = '#ff3df2';
      ctx.beginPath(); ctx.arc(this.pending.x, this.pending.z, 6 / this.view.s, 0, 7); ctx.fill();
      if (this.hover) {
        const b = this._snapAngle(this.pending, this.hover);
        ctx.strokeStyle = '#ff3df2'; ctx.lineWidth = 3 / this.view.s; ctx.setLineDash([6 / this.view.s, 4 / this.view.s]);
        ctx.beginPath(); ctx.moveTo(this.pending.x, this.pending.z); ctx.lineTo(b.x, b.z); ctx.stroke(); ctx.setLineDash([]);
      }
    }
    ctx.restore();
    // scale bar
    ctx.fillStyle = '#37474f'; ctx.font = '12px system-ui';
    ctx.fillRect(16, H - 22, this.view.s, 3); ctx.fillText('1 m', 20 + this.view.s, H - 16);
  }
}

/** Draws walls, doors, dimensions and room labels; ctx is already in metres. */
export function drawPlanVector(ctx, plan, { px, dims = true, sel = null } = {}) {
  const T = 0.12; // drawn wall thickness in metres
  const selGroup = sel && sel.group && plan.rooms.includes(sel) ? sel.group : null;
  ctx.lineCap = 'square';
  for (const w of plan.walls) {
    ctx.strokeStyle = w === sel || (selGroup && w.group === selGroup) ? '#ff3df2' : w.conf < 0.55 ? '#546e7a' : '#1c2430';
    ctx.lineWidth = Math.max(T, 3 * px);
    ctx.beginPath(); ctx.moveTo(w.a.x, w.a.z); ctx.lineTo(w.b.x, w.b.z); ctx.stroke();
  }
  for (const o of plan.openings) {
    const L = len(o); if (L < 0.05) continue;
    const ux = (o.b.x - o.a.x) / L, uz = (o.b.z - o.a.z) / L, nx = -uz, nz = ux;
    ctx.strokeStyle = o === sel ? '#ff3df2' : o.type === 'unknown' ? '#e53935' : '#5d6b7a';
    ctx.lineWidth = Math.max(0.02, 1.2 * px);
    if (o.type === 'door') {
      const tip = { x: o.a.x + nx * L, z: o.a.z + nz * L };
      ctx.beginPath(); ctx.moveTo(o.a.x, o.a.z); ctx.lineTo(tip.x, tip.z); ctx.stroke();
      const a0 = Math.atan2(uz, ux), a1 = Math.atan2(nz, nx);
      ctx.beginPath(); ctx.arc(o.a.x, o.a.z, L, a0, a1, ((a1 - a0 + 2 * Math.PI) % (2 * Math.PI)) > Math.PI); ctx.stroke();
    } else {
      ctx.setLineDash([0.08, 0.06]);
      ctx.beginPath(); ctx.moveTo(o.a.x, o.a.z); ctx.lineTo(o.b.x, o.b.z); ctx.stroke();
      ctx.setLineDash([]);
      if (o.type === 'unknown') {
        ctx.fillStyle = '#e53935'; ctx.font = `bold ${Math.max(0.25, 14 * px)}px system-ui`; ctx.textAlign = 'center';
        ctx.fillText('?', (o.a.x + o.b.x) / 2 + nx * 0.25, (o.a.z + o.b.z) / 2 + nz * 0.25);
      }
    }
  }
  const fs = Math.max(0.16, 11 * px);
  if (dims) {
    ctx.fillStyle = '#0277bd'; ctx.font = `${fs}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const w of plan.walls) {
      const L = len(w); if (L < 0.5) continue;
      let a = Math.atan2(w.b.z - w.a.z, w.b.x - w.a.x);
      if (a > Math.PI / 2) a -= Math.PI; if (a < -Math.PI / 2) a += Math.PI;
      ctx.save();
      ctx.translate((w.a.x + w.b.x) / 2, (w.a.z + w.b.z) / 2);
      ctx.rotate(a);
      ctx.fillText(`${L.toFixed(2)} m`, 0, -0.1 - fs * 0.6);
      ctx.restore();
    }
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const r of plan.rooms) {
    ctx.fillStyle = r === sel ? '#ff3df2' : '#263238'; ctx.font = `600 ${fs * 1.25}px system-ui`;
    ctx.fillText(r.name, r.x, r.z - fs * 0.7);
    ctx.fillStyle = '#607d8b'; ctx.font = `${fs}px system-ui`;
    ctx.fillText(`${r.area} m²`, r.x, r.z + fs * 0.7);
  }
}

function distToSeg(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / L2));
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz));
}

// ---------- export ----------

function planBounds(plan) {
  const xs = [], zs = [];
  for (const w of [...plan.walls, ...plan.openings]) { xs.push(w.a.x, w.b.x); zs.push(w.a.z, w.b.z); }
  if (!xs.length) return { x0: 0, z0: 0, w: 1, h: 1 };
  const x0 = Math.min(...xs) - 1, z0 = Math.min(...zs) - 1;
  return { x0, z0, w: Math.max(...xs) + 1 - x0, h: Math.max(...zs) + 1 - z0 };
}

export function exportPNG(plan, pxPerM = 100) {
  const b = planBounds(plan);
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(b.w * pxPerM); cv.height = Math.ceil(b.h * pxPerM);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.scale(pxPerM, pxPerM); ctx.translate(-b.x0, -b.z0);
  drawPlanVector(ctx, plan, { px: 1 / pxPerM, dims: true });
  return new Promise(r => cv.toBlob(r, 'image/png'));
}

export function exportSVG(plan) {
  const b = planBounds(plan);
  const f = (v) => v.toFixed(3);
  const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(b.x0)} ${f(b.z0)} ${f(b.w)} ${f(b.h)}" width="${f(b.w * 100)}" height="${f(b.h * 100)}" font-family="system-ui,sans-serif">\n`;
  s += `<rect x="${f(b.x0)}" y="${f(b.z0)}" width="${f(b.w)}" height="${f(b.h)}" fill="#fff"/>\n<g stroke="#1c2430" stroke-width="0.12" stroke-linecap="square">\n`;
  for (const w of plan.walls) s += `<line x1="${f(w.a.x)}" y1="${f(w.a.z)}" x2="${f(w.b.x)}" y2="${f(w.b.z)}"/>\n`;
  s += `</g>\n<g stroke="#5d6b7a" stroke-width="0.02" fill="none">\n`;
  for (const o of plan.openings) {
    const L = len(o); if (L < 0.05) continue;
    const ux = (o.b.x - o.a.x) / L, uz = (o.b.z - o.a.z) / L, nx = -uz, nz = ux;
    if (o.type === 'door') {
      const tip = { x: o.a.x + nx * L, z: o.a.z + nz * L };
      s += `<line x1="${f(o.a.x)}" y1="${f(o.a.z)}" x2="${f(tip.x)}" y2="${f(tip.z)}"/><path d="M ${f(o.b.x)} ${f(o.b.z)} A ${f(L)} ${f(L)} 0 0 1 ${f(tip.x)} ${f(tip.z)}"/>\n`;
    } else s += `<line x1="${f(o.a.x)}" y1="${f(o.a.z)}" x2="${f(o.b.x)}" y2="${f(o.b.z)}" stroke-dasharray="0.08 0.06"${o.type === 'unknown' ? ' stroke="#e53935"' : ''}/>\n`;
  }
  s += `</g>\n<g font-size="0.16" fill="#0277bd" text-anchor="middle">\n`;
  for (const w of plan.walls) {
    const L = len(w); if (L < 0.5) continue;
    let a = Math.atan2(w.b.z - w.a.z, w.b.x - w.a.x) * 180 / Math.PI;
    if (a > 90) a -= 180; if (a < -90) a += 180;
    s += `<text transform="translate(${f((w.a.x + w.b.x) / 2)} ${f((w.a.z + w.b.z) / 2)}) rotate(${a.toFixed(1)})" y="-0.16">${L.toFixed(2)} m</text>\n`;
  }
  s += `</g>\n<g text-anchor="middle" fill="#263238">\n`;
  for (const r of plan.rooms) s += `<text x="${f(r.x)}" y="${f(r.z)}" font-size="0.22" font-weight="600">${esc(r.name)}</text><text x="${f(r.x)}" y="${f(r.z + 0.25)}" font-size="0.16" fill="#607d8b">${r.area} m²</text>\n`;
  s += `</g>\n</svg>\n`;
  return s;
}
