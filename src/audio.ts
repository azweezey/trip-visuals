// Audio analysis for trip visuals: mic or a local file -> AnalyserNode -> smoothed bass / mid / high + beat energy.
// Nothing is bundled; the file comes from the user's own file picker. Mic audio is never played back (no feedback).

export interface Bands { bass: number; mid: number; high: number; beat: number; level: number; }

export const SILENT: Bands = { bass: 0, mid: 0, high: 0, beat: 0, level: 0 };

// Frame-rate independent exponential smoothing. tau = seconds to cover ~63% of the gap.
export function smooth(current: number, target: number, dt: number, tau: number): number {
  if (tau <= 0) return target;
  return current + (target - current) * (1 - Math.exp(-dt / tau));
}

// Pure band math, so it can be unit-tested without a browser.
export class BandTracker {
  private avgBass = 0;
  private beatEnv = 0;
  private out: Bands = { ...SILENT };
  private freq = new Float32Array(0);

  update(bins: Uint8Array, sampleRate: number, fftSize: number, dt: number): Bands {
    const hzPerBin = sampleRate / fftSize;
    const band = (lo: number, hi: number) => {
      const a = Math.max(1, Math.floor(lo / hzPerBin));
      const b = Math.min(bins.length - 1, Math.ceil(hi / hzPerBin));
      let sum = 0, n = 0;
      for (let i = a; i <= b; i++) { sum += bins[i]; n++; }
      return n ? sum / n / 255 : 0;
    };
    const bass = band(20, 160);
    const mid = band(160, 2000);
    const high = band(2000, 9000);
    const level = (bass + mid + high) / 3;

    // Beat: bass jumping above its slow running average. The envelope only decays slowly,
    // and the visual side smooths it again, so beats swell instead of flashing.
    this.avgBass = smooth(this.avgBass, bass, dt, 0.8);
    const hit = bass > 0.08 && bass > this.avgBass * 1.3 ? Math.min(1, (bass / Math.max(this.avgBass, 0.01) - 1.3) * 1.5 + 0.4) : 0;
    this.beatEnv = Math.max(hit, this.beatEnv * Math.exp(-dt / 0.45));

    // Fast-ish attack (still ~120 ms), slower release (~400 ms): no sudden jumps.
    const follow = (cur: number, tgt: number) => smooth(cur, tgt, dt, tgt > cur ? 0.12 : 0.4);
    this.out.bass = follow(this.out.bass, bass);
    this.out.mid = follow(this.out.mid, mid);
    this.out.high = follow(this.out.high, high);
    this.out.level = follow(this.out.level, level);
    this.out.beat = follow(this.out.beat, this.beatEnv);
    return { ...this.out };
  }

  reset() { this.avgBass = 0; this.beatEnv = 0; this.out = { ...SILENT }; }
  get scratch() { if (this.freq.length === 0) this.freq = new Float32Array(1); return this.freq; }
}

export type AudioSourceKind = 'none' | 'mic' | 'file';

export class AudioEngine {
  ctx: AudioContext | null = null;
  analyser: AnalyserNode | null = null;
  kind: AudioSourceKind = 'none';
  status = 'no audio yet';
  fileName = '';
  playing = false;
  private micStream: MediaStream | null = null;
  private srcNode: AudioNode | null = null;
  private el: HTMLAudioElement | null = null;
  private elNode: MediaElementAudioSourceNode | null = null;
  private bins = new Uint8Array(0);
  private tracker = new BandTracker();
  bands: Bands = { ...SILENT };

  private ensureCtx() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.6;
      this.bins = new Uint8Array(this.analyser.frequencyBinCount);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  private disconnectSource() {
    try { this.srcNode?.disconnect(); } catch { /* already gone */ }
    this.srcNode = null;
    if (this.micStream) { for (const t of this.micStream.getTracks()) t.stop(); this.micStream = null; }
    if (this.el) { this.el.pause(); this.playing = false; }
  }

  async useMic(): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const ctx = this.ensureCtx();
      this.disconnectSource();
      this.micStream = stream;
      const src = ctx.createMediaStreamSource(stream);
      src.connect(this.analyser!);
      this.srcNode = src;
      this.kind = 'mic';
      this.status = 'listening to the mic';
      return true;
    } catch (e) {
      this.status = 'mic not available: ' + ((e as Error)?.name || 'error');
      return false;
    }
  }

  async useFile(file: File): Promise<boolean> {
    try {
      const ctx = this.ensureCtx();
      if (!this.el) {
        this.el = new Audio();
        this.el.loop = true;
        this.el.crossOrigin = 'anonymous';
        this.elNode = ctx.createMediaElementSource(this.el);
        this.elNode.connect(ctx.destination);
      }
      this.disconnectSource();
      this.el.src = URL.createObjectURL(file);
      this.elNode!.connect(this.analyser!);
      this.srcNode = this.elNode;
      await this.el.play();
      this.playing = true;
      this.kind = 'file';
      this.fileName = file.name;
      this.status = 'playing ' + file.name;
      return true;
    } catch (e) {
      this.status = 'could not play that file: ' + ((e as Error)?.message || 'error');
      return false;
    }
  }

  // Test hook: drive the analyser from any node the caller builds (e.g. an oscillator).
  connectTestNode(node: AudioNode) {
    const ctx = node.context as AudioContext;
    if (this.ctx !== ctx) {
      // use the test node's own context
      this.disconnectSource();
      this.ctx = ctx;
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.6;
      this.bins = new Uint8Array(this.analyser.frequencyBinCount);
    }
    if (ctx.state === 'suspended') void ctx.resume();
    this.disconnectSource();
    node.connect(this.analyser!);
    this.srcNode = node;
    this.kind = 'file';
    this.status = 'test source';
  }

  togglePlay() {
    if (!this.el || this.kind !== 'file') return;
    if (this.el.paused) { void this.el.play(); this.playing = true; } else { this.el.pause(); this.playing = false; }
  }

  update(dt: number): Bands {
    if (!this.analyser || !this.ctx) { this.bands = { ...SILENT }; return this.bands; }
    this.analyser.getByteFrequencyData(this.bins);
    this.bands = this.tracker.update(this.bins, this.ctx.sampleRate, this.analyser.fftSize, dt);
    return this.bands;
  }
}
