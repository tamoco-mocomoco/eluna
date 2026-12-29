/**
 * 音の出口。すべての層はここの bus につなぐ。
 *
 *   stemBus ─┐
 *   synthBus ─┼→ pre → コンプレッサー → 音量 → リミッター → 出力 / 録音
 *   reverb  ─┤
 *   delay   ─┘
 */
export class AudioEngine {
  readonly ctx: AudioContext;
  readonly stemBus: GainNode;
  readonly synthBus: GainNode;
  readonly reverbIn: GainNode;
  readonly delayIn: GainNode;
  readonly recDest: MediaStreamAudioDestinationNode;
  readonly noise: AudioBuffer;
  private readonly volume: GainNode;
  private readonly meter: AnalyserNode;
  private readonly meterBuf: Float32Array<ArrayBuffer>;

  constructor() {
    const Ctor: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctor({ latencyHint: "interactive" });
    this.ctx = ctx;

    const pre = ctx.createGain();
    pre.gain.value = 1.15;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.knee.value = 18;
    comp.ratio.value = 2.5;
    comp.attack.value = 0.03;
    comp.release.value = 0.5;
    this.volume = ctx.createGain();
    this.volume.gain.value = 0;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4;
    limiter.knee.value = 3;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    pre.connect(comp).connect(this.volume).connect(limiter);
    limiter.connect(ctx.destination);
    this.recDest = ctx.createMediaStreamDestination();
    limiter.connect(this.recDest);
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 1024;
    this.meterBuf = new Float32Array(this.meter.fftSize);
    limiter.connect(this.meter);

    this.stemBus = ctx.createGain();
    this.stemBus.connect(pre);
    this.synthBus = ctx.createGain();
    this.synthBus.gain.value = 0.9;
    this.synthBus.connect(pre);

    // 長い残響。音素材には元々残響があるので、主に合成音のための空間。
    const reverb = ctx.createConvolver();
    reverb.buffer = makeImpulse(ctx, 5.5);
    this.reverbIn = ctx.createGain();
    const wet = ctx.createGain();
    wet.gain.value = 0.85;
    this.reverbIn.connect(reverb).connect(wet).connect(pre);

    // 付点のこだま。こだまは残響にも流す。
    const delay = ctx.createDelay(2);
    delay.delayTime.value = 0.75;
    const fb = ctx.createGain();
    fb.gain.value = 0.46;
    const tone = ctx.createBiquadFilter();
    tone.type = "lowpass";
    tone.frequency.value = 2400;
    const delayOut = ctx.createGain();
    delayOut.gain.value = 0.7;
    this.delayIn = ctx.createGain();
    this.delayIn.connect(delay);
    delay.connect(tone).connect(fb).connect(delay);
    tone.connect(delayOut).connect(pre);
    const delayToReverb = ctx.createGain();
    delayToReverb.gain.value = 0.5;
    tone.connect(delayToReverb).connect(this.reverbIn);

    this.noise = makeNoise(ctx, 2);
  }

  get now(): number {
    return this.ctx.currentTime;
  }

  async resume(): Promise<void> {
    if (this.ctx.state !== "running") await this.ctx.resume();
  }

  /** 全体の音量をゆっくり変える。 */
  fadeTo(level: number, seconds: number): void {
    const g = this.volume.gain;
    g.cancelScheduledValues(this.now);
    g.setTargetAtTime(level, this.now, seconds / 3);
  }

  /** 出力の実効値（0〜1 程度）。演出と動作確認に使う。 */
  outputLevel(): number {
    this.meter.getFloatTimeDomainData(this.meterBuf);
    let sum = 0;
    for (let i = 0; i < this.meterBuf.length; i++) sum += this.meterBuf[i] * this.meterBuf[i];
    return Math.sqrt(sum / this.meterBuf.length);
  }

  async fetchBytes(url: string): Promise<ArrayBuffer> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return await res.arrayBuffer();
  }

  /** 圧縮された音声を展開する。元のデータは残す（展開後の波形は大きいので、必要な分だけ持つ）。 */
  decodeBytes(bytes: ArrayBuffer): Promise<AudioBuffer> {
    return this.ctx.decodeAudioData(bytes.slice(0));
  }
}

function makeImpulse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(2, len, sr);
  const pre = Math.floor(sr * 0.018);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / sr;
      // 時間とともに高域が先に消えていく
      const k = 0.06 + 0.9 * Math.exp(-t * 1.4);
      lp += k * (Math.random() * 2 - 1 - lp);
      d[i] = lp * Math.exp(-t * 1.05) * (1 - Math.exp(-t * 60));
    }
  }
  // 入力と同じくらいの音量で返るようにそろえる
  let e = 0;
  const l = buf.getChannelData(0);
  for (let i = 0; i < len; i++) e += l[i] * l[i];
  const norm = 1 / Math.sqrt(e + 1e-9);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] *= norm;
  }
  return buf;
}

function makeNoise(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/** 層ごとの音量計。光の明滅に使う。 */
export class LevelMeter {
  private readonly node: AnalyserNode;
  private readonly buf: Float32Array<ArrayBuffer>;
  private value = 0;

  constructor(ctx: BaseAudioContext, source: AudioNode) {
    this.node = ctx.createAnalyser();
    this.node.fftSize = 512;
    this.buf = new Float32Array(this.node.fftSize);
    source.connect(this.node);
  }

  /** 0（無音）〜1（十分に鳴っている）。-54dB〜-18dB を対応させる。 */
  read(): number {
    this.node.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    const db = 10 * Math.log10(sum / this.buf.length + 1e-10);
    const v = Math.min(1, Math.max(0, (db + 54) / 36));
    this.value += (v - this.value) * (v > this.value ? 0.5 : 0.12);
    return this.value;
  }
}
