// Audio analysis for trip visuals: Mesa Nights playlist, mic or a local file -> AnalyserNode -> smoothed bass / mid / high + beat energy.
// Playlist = Josh's own Mesa Nights songs, streamed on demand. Mic audio is never played back (no feedback).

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

export type AudioSourceKind = 'none' | 'playlist' | 'mic' | 'file';
export interface Track { title: string; file: string; }

export class AudioEngine {
  ctx: AudioContext | null = null;
  analyser: AnalyserNode | null = null;
  kind: AudioSourceKind = 'playlist';
  status = 'Mesa Nights playlist ready · tap play';
  tracks: Track[] = [];
  trackIndex = 0;
  playlistError = '';
  private listEl: HTMLAudioElement | null = null;
  private listNode: MediaElementAudioSourceNode | null = null;
  private listLoaded = -1;
  private listToken = 0;
  onChange: () => void = () => {};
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
    if (this.el) { this.el.pause(); }
    if (this.listEl) { this.listEl.pause(); }
    this.listToken++;
    this.playing = false;
  }

  async loadPlaylist() {
    try {
      const base = import.meta.env.BASE_URL;
      const resp = await fetch(base + 'audio/tracks.json');
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json() as Track[];
      if (!Array.isArray(data) || data.length === 0) throw new Error('empty playlist');
      this.tracks = data;
    } catch (e) {
      this.playlistError = 'could not load the Mesa Nights playlist: ' + ((e as Error)?.message || 'error');
      if (this.kind === 'playlist') this.status = this.playlistError;
    }
    this.onChange();
  }

  get currentTrack(): Track | undefined { return this.tracks[this.trackIndex]; }
  get playlistElement() { return this.listEl; }

  // Called from the tap that enters XR, so a later pinch in the headset can start sound.
  unlock() { try { this.ensureCtx(); } catch { /* playback reports errors */ } }

  selectPlaylist(): Promise<boolean> {
    if (this.kind === 'playlist' && this.playing) return Promise.resolve(true);
    return this.playPlaylist(this.trackIndex);
  }

  async playPlaylist(index = this.trackIndex): Promise<boolean> {
    if (this.tracks.length === 0) {
      this.status = this.playlistError || 'Mesa Nights playlist is still loading';
      this.onChange();
      return false;
    }
    try {
      const ctx = this.ensureCtx();
      index = (index + this.tracks.length) % this.tracks.length;
      if (!this.listEl) {
        this.listEl = new Audio();
        this.listEl.preload = 'none';
        this.listEl.loop = false;
        this.listEl.addEventListener('ended', () => {
          if (this.kind === 'playlist') void this.playPlaylist(this.trackIndex + 1);
        });
        this.listNode = ctx.createMediaElementSource(this.listEl);
        this.listNode.connect(ctx.destination);
      }
      const switching = this.kind !== 'playlist' || this.srcNode !== this.listNode;
      if (switching) {
        this.disconnectSource();
        this.listNode!.connect(this.analyser!);
        this.srcNode = this.listNode;
      }
      this.kind = 'playlist';
      ++this.listToken;
      if (this.listLoaded !== index) {
        this.listEl.pause();
        this.listEl.src = import.meta.env.BASE_URL + this.tracks[index].file;
        this.listLoaded = index;
      }
      this.trackIndex = index;
      this.playing = true;
      this.status = 'playing ' + this.tracks[index].title;
      this.onChange();
      await this.listEl.play();
      return true;
    } catch (e) {
      // A quick next/prev tap interrupts the previous play() call; ignore that.
      if ((e as Error)?.name === 'AbortError') return false;
      this.playing = false;
      this.status = 'could not play the song: ' + ((e as Error)?.message || 'error');
      this.onChange();
      return false;
    }
  }

  async togglePlaylist() {
    if (this.kind === 'playlist' && this.listEl && this.playing) {
      this.listToken++;
      this.listEl.pause();
      this.playing = false;
      this.status = 'paused · ' + (this.currentTrack?.title || 'Mesa Nights');
      this.onChange();
      return;
    }
    await this.playPlaylist(this.trackIndex);
    this.onChange();
  }

  async stepPlaylist(delta: number) {
    if (this.tracks.length === 0) return;
    // Changing tracks is a user tap, so it starts playing the chosen song.
    await this.playPlaylist(this.trackIndex + delta);
    this.onChange();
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
