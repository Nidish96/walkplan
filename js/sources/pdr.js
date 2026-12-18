// Trace-mode source for phones without AR (e.g. iPhone Safari):
// step counting from the accelerometer + heading from the gyro-based device
// orientation. The camera feed is shown as a backdrop and checked for
// darkness/blur. Position drifts over time, so the Tracer asks the user to
// tap corners and re-walk walls that don't add up.

export class PDRSource {
  constructor({ video, stepLength = 0.7, onStep }) {
    this.video = video;
    this.stepLength = stepLength;
    this.onStep = onStep || (() => {});
    this.pos = { x: 0, z: 0 };
    this.heading = 0;      // map yaw (radians), relative to an arbitrary start
    this.hasOrientation = false;
    this.steps = 0;
    this.lp = 9.81; this.armed = true; this.lastStep = 0;
    this.headingHist = [];
  }

  /** Ask for sensor access. Must run inside a tap: both requests are made at
   *  once so the second one doesn't lose the tap's permission to prompt. */
  async requestAccess() {
    const asks = [window.DeviceMotionEvent, window.DeviceOrientationEvent]
      .filter(E => E && typeof E.requestPermission === 'function')
      .map(E => E.requestPermission().catch(() => 'error'));
    const res = await Promise.all(asks);
    // a "denied" answer doesn't matter if readings are arriving anyway
    this.permissionDenied = res.some(r => r !== 'granted') && !this.hasOrientation;
    return !this.permissionDenied;
  }

  async start() {
    this.startedAt = performance.now();
    this._om = (e) => this._motion(e);
    this._oo = (e) => this._orient(e);
    addEventListener('devicemotion', this._om);
    addEventListener('deviceorientation', this._oo);
    await this.requestAccess();
    // the camera is only a backdrop + light check: never let it block tracing
    this.cameraReady = (async () => {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
        if (this.stopped) { this.stream.getTracks().forEach(t => t.stop()); return; }
        this.video.srcObject = this.stream;
        await this.video.play();
      } catch (e) { this.cameraError = e.message || String(e); }
    })();
  }

  stop() {
    this.stopped = true;
    removeEventListener('devicemotion', this._om);
    removeEventListener('deviceorientation', this._oo);
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
  }

  _orient(e) {
    if (e.alpha == null) return;
    const r = Math.PI / 180;
    const cA = Math.cos(e.alpha * r), sA = Math.sin(e.alpha * r), cB = Math.cos(e.beta * r), sB = Math.sin(e.beta * r), cG = Math.cos(e.gamma * r), sG = Math.sin(e.gamma * r);
    // direction of the back camera (device -Z) in the earth frame (E, N, Up)
    let E = -(cA * sG + cG * sA * sB), N = -(sA * sG - cA * cG * sB);
    const U = -cB * cG;
    if (Math.hypot(E, N) < 0.4 || U < -0.85) { E = -cB * sA; N = cA * cB; } // phone held flat: use its top edge
    const compass = Math.atan2(E, N);          // clockwise from "north"
    this.heading = Math.atan2(-Math.cos(compass), Math.sin(compass)); // map yaw: x right, z down
    this.hasOrientation = true;
    this.permissionDenied = false;
  }

  _motion(e) {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    const m = Math.hypot(a.x, a.y, a.z);
    this.lp = 0.75 * this.lp + 0.25 * m;
    const now = performance.now();
    if (this.lp < 9.5) this.armed = true;
    if (this.armed && this.lp > 10.7 && now - this.lastStep > 320) {
      this.armed = false; this.lastStep = now; this.steps++;
      this.pos.x += Math.cos(this.heading) * this.stepLength;
      this.pos.z += Math.sin(this.heading) * this.stepLength;
      this.onStep({ ...this.pos }, this.heading);
    }
  }

  tick(now) {
    this.headingHist.push({ t: now, h: this.heading });
    while (this.headingHist.length && now - this.headingHist[0].t > 1000) this.headingHist.shift();
    return { t: now, tracking: this.hasOrientation ? 'ok' : 'limited', pose: { x: this.pos.x, y: 1.4, z: this.pos.z, yaw: this.heading }, obs: [] };
  }
}
