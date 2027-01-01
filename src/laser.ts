// Laser mode: finds bright, saturated, moving laser dots/beams in the low-res camera frame
// and keeps smoothed tracks that drive glowing trails and slow blooms.
// Detection runs on the CPU at 160x120, a few times a second at most cost-wise trivial (~19k pixels).

export const LW = 160, LH = 120;
export type LaserSensitivity = 'low' | 'medium' | 'high';
const THRESH: Record<LaserSensitivity, { bright: number; sat: number; motion: number }> = {
  low: { bright: 0.78, sat: 0.45, motion: 0.10 },
  medium: { bright: 0.66, sat: 0.35, motion: 0.06 },
  high: { bright: 0.55, sat: 0.25, motion: 0.035 },
};

export interface LaserBlob { x: number; y: number; r: number; g: number; b: number; score: number; size: number; }

export interface LaserTrack {
  x: number; y: number;          // smoothed position, 0..1 (x right, y down)
  r: number; g: number; b: number; // smoothed colour
  presence: number;             // smoothed 0..1, slow attack so strobing lasers never flash
  seen: boolean;
  trail: { x: number; y: number; t: number }[];
  bloom: number;                // bloom envelope 0..1
  bloomPhase: 'in' | 'hold' | 'out' | 'off';
  bloomT: number;
}

const MAX_TRACKS = 6;
const TRAIL_LIFE = 2.6;

export class LaserDetector {
  private prev: Float32Array = new Float32Array(LW * LH);
  private mask = new Uint8Array(LW * LH);
  private label = new Int32Array(LW * LH);
  private stack = new Int32Array(LW * LH);
  blobs: LaserBlob[] = [];
  tracks: LaserTrack[] = [];
  activity = 0;        // smoothed overall laser activity 0..1
  frames = 0;
  lastDetectCount = 0;

  // rgba: 160x120 frame. Returns detected blobs.
  detect(rgba: Uint8ClampedArray, sens: LaserSensitivity): LaserBlob[] {
    const th = THRESH[sens];
    const n = LW * LH;
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = rgba[i * 4] / 255, g = rgba[i * 4 + 1] / 255, b = rgba[i * 4 + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx > 0.001 ? (mx - mn) / mx : 0;
      lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      const motion = this.frames === 0 ? 0 : Math.abs(lum[i] - this.prev[i]);
      // bright + saturated, and moving (or recently moving via the track smoothing later)
      this.mask[i] = mx >= th.bright && sat >= th.sat && motion >= th.motion ? 1 : 0;
    }
    this.prev.set(lum);
    this.frames++;

    // connected components (4-neighbour)
    this.label.fill(0);
    const blobs: LaserBlob[] = [];
    let id = 0;
    for (let i = 0; i < n; i++) {
      if (!this.mask[i] || this.label[i]) continue;
      id++;
      let sp = 0;
      this.stack[sp++] = i;
      this.label[i] = id;
      let sx = 0, sy = 0, cnt = 0, sr = 0, sg = 0, sb = 0;
      while (sp > 0) {
        const p = this.stack[--sp];
        const px = p % LW, py = (p / LW) | 0;
        sx += px; sy += py; cnt++;
        sr += rgba[p * 4]; sg += rgba[p * 4 + 1]; sb += rgba[p * 4 + 2];
        const nb = [px > 0 ? p - 1 : -1, px < LW - 1 ? p + 1 : -1, py > 0 ? p - LW : -1, py < LH - 1 ? p + LW : -1];
        for (const q of nb) if (q >= 0 && this.mask[q] && !this.label[q]) { this.label[q] = id; this.stack[sp++] = q; }
      }
      if (cnt < 1) continue;
      blobs.push({ x: (sx / cnt + 0.5) / LW, y: (sy / cnt + 0.5) / LH, r: sr / cnt / 255, g: sg / cnt / 255, b: sb / cnt / 255, score: cnt, size: cnt });
    }
    blobs.sort((a, b) => b.score - a.score);
    // merge fragments of the same dot/beam (a moving dot can split into pieces between frames)
    const merged: LaserBlob[] = [];
    for (const b of blobs) {
      const near = merged.find((m) => Math.hypot(m.x - b.x, m.y - b.y) < 0.07);
      if (near) {
        const w = near.size + b.size;
        near.x = (near.x * near.size + b.x * b.size) / w; near.y = (near.y * near.size + b.y * b.size) / w;
        near.r = (near.r * near.size + b.r * b.size) / w; near.g = (near.g * near.size + b.g * b.size) / w; near.b = (near.b * near.size + b.b * b.size) / w;
        near.size = w; near.score = w;
      } else merged.push({ ...b });
    }
    this.blobs = merged.slice(0, MAX_TRACKS);
    this.lastDetectCount = this.blobs.length;
    return this.blobs;
  }

  // Match blobs to tracks and advance smoothing. dt in seconds, now in seconds.
  update(dt: number, now: number, blobs: LaserBlob[] | null) {
    for (const t of this.tracks) t.seen = false;
    if (blobs) {
      const used = new Set<LaserTrack>();
      for (const b of blobs) {
        let best: LaserTrack | null = null, bd = 0.12; // match radius in normalised units
        for (const t of this.tracks) {
          if (used.has(t)) continue;
          const d = Math.hypot(t.x - b.x, t.y - b.y);
          if (d < bd) { bd = d; best = t; }
        }
        if (!best && this.tracks.length < MAX_TRACKS) {
          best = { x: b.x, y: b.y, r: b.r, g: b.g, b: b.b, presence: 0, seen: false, trail: [], bloom: 0, bloomPhase: 'off', bloomT: 0 };
          this.tracks.push(best);
        }
        if (!best) continue;
        used.add(best);
        best.seen = true;
        // position follows quickly but not instantly; colour follows slowly
        const kp = 1 - Math.exp(-dt / 0.06);
        best.x += (b.x - best.x) * kp; best.y += (b.y - best.y) * kp;
        const kc = 1 - Math.exp(-dt / 0.5);
        best.r += (b.r - best.r) * kc; best.g += (b.g - best.g) * kc; best.b += (b.b - best.b) * kc;
      }
    }
    let act = 0;
    for (const t of this.tracks) {
      // presence: ~0.6 s attack, ~1.2 s release. A strobing laser averages out instead of flashing.
      const target = t.seen ? 1 : 0;
      const tau = target > t.presence ? 0.6 : 1.2;
      t.presence += (target - t.presence) * (1 - Math.exp(-dt / tau));
      if (t.seen) {
        const last = t.trail[0];
        if (!last || Math.hypot(last.x - t.x, last.y - t.y) > 0.004) t.trail.unshift({ x: t.x, y: t.y, t: now });
      }
      while (t.trail.length && now - t.trail[t.trail.length - 1].t > TRAIL_LIFE) t.trail.pop();
      if (t.trail.length > 90) t.trail.length = 90;

      // bloom: fade in over >= 1.2 s once the laser has been present a moment, hold, fade out over ~3 s
      if (t.bloomPhase === 'off' && t.presence > 0.35) { t.bloomPhase = 'in'; t.bloomT = 0; }
      t.bloomT += dt;
      if (t.bloomPhase === 'in') {
        t.bloom = Math.min(1, t.bloom + dt / 1.4);
        if (t.bloom >= 1) { t.bloomPhase = 'hold'; t.bloomT = 0; }
      } else if (t.bloomPhase === 'hold') {
        if (!t.seen && t.presence < 0.3) { t.bloomPhase = 'out'; t.bloomT = 0; }
      } else if (t.bloomPhase === 'out') {
        t.bloom = Math.max(0, t.bloom - dt / 3.0);
        if (t.seen && t.presence > 0.35) { t.bloomPhase = 'in'; }
        if (t.bloom <= 0) t.bloomPhase = 'off';
      }
      act = Math.max(act, t.presence);
    }
    this.tracks = this.tracks.filter((t) => t.presence > 0.01 || t.bloom > 0 || t.trail.length > 0);
    this.activity += (act - this.activity) * (1 - Math.exp(-dt / (act > this.activity ? 0.8 : 1.5)));
  }

  clear() { this.tracks = []; this.activity = 0; }
}
