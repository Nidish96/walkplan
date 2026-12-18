// 2D occupancy grid (top-down, x/z in metres) with log-odds evidence.
// Every ray from the camera to an observed point "carves" free space, and the
// end point adds wall evidence. The guide uses the per-cell observation counts
// to find places that haven't been seen properly.

export const UNKNOWN = 0, FREE = 1, OCC = 2, UNSURE = 3;

const L_MIN = -4, L_MAX = 6;
const L_OCC = 0.9, L_FREE = 0.35;
const MAX_RAY = 6.0; // metres; longer observations are unreliable

export class Grid {
  constructor({ res = 0.05, size = 1000 } = {}) {
    this.res = res;
    this.size = size;             // cells per side (50 m at 5 cm)
    this.half = (size * res) / 2;
    const n = size * size;
    this.L = new Float32Array(n);   // log-odds of occupancy
    this.obs = new Uint16Array(n);  // how many times the cell was observed
    this.hits = new Uint16Array(n); // how many times something solid was hit
    this.dir = new Uint8Array(n);   // bitmask of 8 viewing directions that hit it
    this.flags = new Uint8Array(n); // bit0: furniture top / low obstacle
    this.minI = size; this.maxI = -1; this.minJ = size; this.maxJ = -1;
    this.version = 0;
  }

  cellOf(x, z) {
    return [Math.floor((x + this.half) / this.res), Math.floor((z + this.half) / this.res)];
  }
  centerOf(i, j) {
    return [(i + 0.5) * this.res - this.half, (j + 0.5) * this.res - this.half];
  }
  index(i, j) {
    return (i < 0 || j < 0 || i >= this.size || j >= this.size) ? -1 : j * this.size + i;
  }
  indexAt(x, z) { const [i, j] = this.cellOf(x, z); return this.index(i, j); }

  _touch(i, j) {
    if (i < this.minI) this.minI = i; if (i > this.maxI) this.maxI = i;
    if (j < this.minJ) this.minJ = j; if (j > this.maxJ) this.maxJ = j;
  }
  _free(k, w) {
    // Cells that have repeatedly been hit resist being erased by grazing rays.
    const damp = this.hits[k] > 2 ? 0.3 : 1;
    this.L[k] = Math.max(L_MIN, this.L[k] - L_FREE * w * damp);
    if (this.obs[k] < 65535) this.obs[k]++;
  }
  _occ(k, w, sector, h) {
    this.L[k] = Math.min(L_MAX, this.L[k] + L_OCC * w);
    if (h > 1.1) this.flags[k] |= 2; // seen at head height: a real wall, not low furniture
    if (this.obs[k] < 65535) this.obs[k]++;
    if (this.hits[k] < 65535) this.hits[k]++;
    this.dir[k] |= 1 << sector;
  }

  /**
   * Integrate one observation.
   * type 0: end point is free (floor), 1: end point is solid (wall), 2: furniture top (seen, neutral)
   * h: height of the observed point above the floor (for walls)
   */
  ray(fx, fz, px, pz, type = 1, w = 1, h = 1.5) {
    let dx = px - fx, dz = pz - fz;
    const d = Math.hypot(dx, dz);
    if (d > MAX_RAY) {
      if (type === 1) return; // too far to trust as a wall
      const s = MAX_RAY / d; px = fx + dx * s; pz = fz + dz * s; dx *= s; dz *= s;
    }
    const [i0, j0] = this.cellOf(fx, fz);
    const [i1, j1] = this.cellOf(px, pz);
    const steps = Math.max(Math.abs(i1 - i0), Math.abs(j1 - j0));
    const stop = type === 0 ? steps + 1 : steps - 1; // keep a 1-cell margin in front of hits
    for (let s = 0; s < stop; s++) {
      const t = steps ? s / steps : 0;
      const i = Math.round(i0 + (i1 - i0) * t), j = Math.round(j0 + (j1 - j0) * t);
      const k = this.index(i, j);
      if (k < 0) return;
      this._free(k, w);
      this._touch(i, j);
    }
    const k = this.index(i1, j1);
    if (k < 0) return;
    this._touch(i1, j1);
    if (type === 1) {
      const a = Math.atan2(dz, dx);
      const sector = Math.floor(((a + Math.PI) / (2 * Math.PI)) * 8) & 7;
      this._occ(k, w, sector, h);
    } else if (type === 2) {
      if (this.obs[k] < 65535) this.obs[k]++;
      this.flags[k] |= 1;
    }
    this.version++;
  }

  /** Where the user physically stands is definitely free floor. */
  markFreeDisk(x, z, r) {
    const [ci, cj] = this.cellOf(x, z);
    const rc = Math.ceil(r / this.res);
    for (let j = cj - rc; j <= cj + rc; j++) for (let i = ci - rc; i <= ci + rc; i++) {
      if ((i - ci) ** 2 + (j - cj) ** 2 > rc * rc) continue;
      const k = this.index(i, j);
      if (k < 0) continue;
      this.L[k] = Math.max(L_MIN, this.L[k] - 0.5);
      if (this.obs[k] < 65535) this.obs[k]++;
      this._touch(i, j);
    }
  }

  /** Solid at head height and not a furniture top. */
  isWall(k) { return (this.flags[k] & 3) === 2 && (this.L[k] > 0.8 || (this.hits[k] >= 3 && this.L[k] > 0)); }

  state(k) {
    if (!this.obs[k]) return UNKNOWN;
    const l = this.L[k];
    if (l > 0.8) return OCC;
    if (l < -0.6) return FREE;
    return UNSURE;
  }

  hasBounds() { return this.maxI >= this.minI; }

  /** Rough explored floor area in m². */
  freeArea() {
    if (!this.hasBounds()) return 0;
    let n = 0;
    for (let j = this.minJ; j <= this.maxJ; j++) {
      const row = j * this.size;
      for (let i = this.minI; i <= this.maxI; i++) if (this.L[row + i] < -0.6 && this.obs[row + i]) n++;
    }
    return n * this.res * this.res;
  }
}
