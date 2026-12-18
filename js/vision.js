// Cheap camera-frame checks for trace mode: is it too dark, or too blurry?

export class FrameQuality {
  constructor(video) {
    this.video = video;
    this.cv = document.createElement('canvas');
    this.cv.width = 80; this.cv.height = 60;
    this.ctx = this.cv.getContext('2d', { willReadFrequently: true });
    this.last = 0;
    this.result = { ok: true, brightness: 128, sharpness: 100 };
  }
  check(now) {
    if (now - this.last < 400 || !this.video || this.video.readyState < 2) return this.result;
    this.last = now;
    const { ctx, cv } = this;
    ctx.drawImage(this.video, 0, 0, cv.width, cv.height);
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    const W = cv.width, H = cv.height, g = new Float32Array(W * H);
    let sum = 0;
    for (let i = 0; i < W * H; i++) { g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; sum += g[i]; }
    let m = 0, m2 = 0, n = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x, lap = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - W] - g[i + W];
      m += lap; m2 += lap * lap; n++;
    }
    const brightness = sum / (W * H), sharpness = m2 / n - (m / n) ** 2;
    this.result = { brightness, sharpness, dark: brightness < 40, blurry: sharpness < 25, ok: brightness >= 40 && sharpness >= 25 };
    return this.result;
  }
}
