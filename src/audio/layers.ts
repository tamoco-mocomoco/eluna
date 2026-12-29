import type { AudioEngine } from "./engine";
import { COLORS, pentaMidi } from "./scale";
import { Channel, playVoice, type VoiceType } from "./voices";
import { Rng, clamp } from "../util";

/** 光ひとつが受け持つ音の層。 */
export interface Layer {
  readonly id: string;
  readonly channel: Channel;
  readonly baseGain: number;
  readonly takeCount: number;
  active: boolean;
  take: number;
  start(take?: number): void;
  stop(): void;
  /** 別の表情へ切り替え、新しいテイク番号を返す。to を渡すとそのテイクへ。 */
  vary(to?: number): number;
  /** 0.5 秒ごとに呼ばれる。ループのつなぎを予約する。 */
  tick(now: number): void;
  /** 16 分音符ごとに呼ばれる（音型の層だけ）。 */
  step?(step: number, time: number, color: number): void;
}

export interface LayerOpts {
  pan: number;
  gain: number;
  reverb: number;
  delay?: number;
  /** この周波数より下を削る。持続音を何層も重ねると低域がにごるので、土台以外は削っておく */
  lowCut?: number;
}

const CURVE_N = 64;
const CURVE_IN = new Float32Array(CURVE_N);
const CURVE_OUT = new Float32Array(CURVE_N);
for (let i = 0; i < CURVE_N; i++) {
  // 音量が一定に聞こえる（等パワーの）クロスフェード
  const x = i / (CURVE_N - 1);
  CURVE_IN[i] = Math.sin((x * Math.PI) / 2);
  CURVE_OUT[i] = Math.cos((x * Math.PI) / 2);
}

interface Segment {
  src: AudioBufferSourceNode;
  kill: GainNode;
  end: number;
}

/**
 * AI が生成した音素材をループ再生する層。
 * - 素材の途中のランダムな位置から始める（同じ組み合わせでも重なり方が毎回変わる）
 * - ループの継ぎ目は数秒かけてクロスフェードする
 * - テイクの切り替えもクロスフェード
 */
export class StemLayer implements Layer {
  readonly channel: Channel;
  readonly baseGain: number;
  active = false;
  take = 0;
  private readonly fade: GainNode;
  private readonly filter: BiquadFilterNode;
  private segs: Segment[] = [];
  private current: AudioBuffer | null = null;
  private nextStart = 0;
  private gen = 0;
  private started = false;
  private readonly ready = new Set<number>();
  private readonly bytes = new Map<number, Promise<ArrayBuffer>>();
  private readonly decoded = new Map<number, Promise<AudioBuffer>>();

  constructor(
    private readonly engine: AudioEngine,
    readonly id: string,
    private readonly urls: string[],
    opts: LayerOpts,
    private readonly rng: Rng,
  ) {
    const ctx = engine.ctx;
    this.baseGain = opts.gain;
    this.channel = new Channel(engine, engine.stemBus, { pan: opts.pan, gain: 0, reverb: opts.reverb });
    this.fade = ctx.createGain();
    this.fade.gain.value = 0;
    this.filter = ctx.createBiquadFilter();
    this.filter.type = "lowpass";
    this.filter.frequency.value = 260;
    this.filter.Q.value = 0.5;
    if (opts.lowCut) {
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = opts.lowCut;
      hp.Q.value = 0.6;
      this.fade.connect(this.filter).connect(hp).connect(this.channel.input);
    } else {
      this.fade.connect(this.filter).connect(this.channel.input);
    }
  }

  get takeCount(): number {
    return this.urls.length;
  }

  /** 圧縮されたままの素材を取ってくる（1 本 1MB ほど）。 */
  fetchTake(take: number): Promise<ArrayBuffer> {
    let p = this.bytes.get(take);
    if (!p) {
      p = this.engine.fetchBytes(this.urls[take]);
      p.then(
        () => this.ready.add(take),
        () => this.bytes.delete(take),
      );
      this.bytes.set(take, p);
    }
    return p;
  }

  /**
   * 素材を再生できる形に展開する。展開後は 1 本 20MB を超えるので、
   * 鳴らしているものと直前のものだけを持ち、古いものは手放す。
   */
  load(take: number): Promise<AudioBuffer> {
    let p = this.decoded.get(take);
    if (p) {
      this.decoded.delete(take);
      this.decoded.set(take, p);
      return p;
    }
    p = this.fetchTake(take).then((b) => this.engine.decodeBytes(b));
    p.catch(() => this.decoded.delete(take));
    this.decoded.set(take, p);
    for (const key of this.decoded.keys()) {
      if (this.decoded.size <= 2) break;
      if (key !== take && key !== this.take) this.decoded.delete(key);
    }
    return p;
  }

  /** 次に鳴らすテイクを乱数で選ぶ。最初の 1 回は、すでに展開してあるものを使ってすぐ鳴らす。 */
  pickTake(): number {
    if (!this.started && this.decoded.size) return this.decoded.keys().next().value!;
    const ready = [...this.ready].filter((t) => t !== this.take || this.ready.size === 1);
    return ready.length ? this.rng.pick(ready) : 0;
  }

  /** あとから生成されたテイクを追加する。 */
  addTake(url: string): number {
    this.urls.push(url);
    return this.urls.length - 1;
  }

  start(take?: number): void {
    if (take !== undefined) this.take = clamp(take, 0, this.urls.length - 1);
    this.active = true;
    this.started = true;
    const now = this.engine.now;
    const g = this.fade.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(1, now, 0.8);
    // 目覚め: こもった音から少しずつ開いていく
    const f = this.filter.frequency;
    f.cancelScheduledValues(now);
    f.setValueAtTime(260, now);
    f.exponentialRampToValueAtTime(18000, now + 5);
    this.begin();
  }

  stop(): void {
    this.active = false;
    this.gen++;
    const now = this.engine.now;
    this.fade.gain.cancelScheduledValues(now);
    this.fade.gain.setTargetAtTime(0, now, 1.0);
    this.filter.frequency.cancelScheduledValues(now);
    this.filter.frequency.setTargetAtTime(240, now, 1.2);
    this.kill(1.1);
  }

  vary(to?: number): number {
    if (to !== undefined) {
      this.take = clamp(to, 0, this.urls.length - 1);
    } else if (this.urls.length > 1) {
      let next = this.take;
      while (next === this.take) next = this.rng.int(0, this.urls.length - 1);
      this.take = next;
    }
    if (this.active) {
      const now = this.engine.now;
      const f = this.filter.frequency;
      f.cancelScheduledValues(now);
      f.setTargetAtTime(600, now, 0.2);
      f.setTargetAtTime(18000, now + 0.9, 0.9);
      this.begin();
    }
    return this.take;
  }

  tick(now: number): void {
    this.segs = this.segs.filter((s) => s.end > now);
    if (!this.active || !this.current) return;
    if (now > this.nextStart - 4) {
      const xf = this.crossfade(this.current);
      this.schedule(this.current, Math.max(this.nextStart, now + 0.05), 0, xf);
    }
  }

  private begin(): void {
    const gen = ++this.gen;
    this.load(this.take)
      .then((buf) => {
        if (gen !== this.gen || !this.active) return;
        this.kill(0.9);
        const fadeIn = 2.5;
        const room = buf.duration - this.crossfade(buf) - fadeIn - 2;
        const offset = room > 0 ? this.rng.range(0, room) : 0;
        this.schedule(buf, this.engine.now + 0.05, offset, fadeIn);
      })
      .catch((err) => console.warn(`[eluna] ${this.id}: 音素材を読み込めませんでした`, err));
  }

  private crossfade(buf: AudioBuffer): number {
    return Math.min(6, buf.duration / 4);
  }

  private schedule(buf: AudioBuffer, t0: number, offset: number, fadeIn: number): void {
    const ctx = this.engine.ctx;
    const xf = this.crossfade(buf);
    const end = t0 + (buf.duration - offset);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const env = ctx.createGain();
    env.gain.value = 0;
    env.gain.setValueCurveAtTime(CURVE_IN, t0, fadeIn);
    env.gain.setValueCurveAtTime(CURVE_OUT, end - xf, xf);
    const kill = ctx.createGain();
    src.connect(env).connect(kill).connect(this.fade);
    src.start(t0, offset);
    src.stop(end + 0.05);
    this.segs.push({ src, kill, end });
    this.current = buf;
    this.nextStart = end - xf;
  }

  /** 鳴っている素材を tau 秒の時定数で消す。 */
  private kill(tau: number): void {
    const now = this.engine.now;
    for (const s of this.segs) {
      s.kill.gain.setTargetAtTime(0, now, tau);
      try {
        s.src.stop(now + tau * 6);
      } catch {
        /* すでに止まっている */
      }
    }
    this.segs = [];
    this.current = null;
  }
}

export type PatternKind = "kalimba" | "handpan" | "stars";

const STEPS = 32; // 2 小節

/**
 * その場で音型を作って鳴らす層。拍に乗るのでどの層とも揃う。
 * 音型は乱数で生まれ、数小節ごとに少しずつ変わっていく。
 */
export class PatternLayer implements Layer {
  readonly channel: Channel;
  readonly baseGain: number;
  readonly takeCount = 3;
  active = false;
  take = 0;
  private notes: (number | null)[] = [];

  constructor(
    private readonly engine: AudioEngine,
    readonly id: string,
    private readonly kind: PatternKind,
    private readonly voice: VoiceType,
    opts: LayerOpts,
    private readonly rng: Rng,
  ) {
    this.baseGain = opts.gain;
    this.channel = new Channel(engine, engine.synthBus, {
      pan: opts.pan,
      gain: 0,
      reverb: opts.reverb,
      delay: opts.delay,
    });
    this.generate();
  }

  start(take?: number): void {
    if (take !== undefined) this.take = take % this.takeCount;
    this.active = true;
    this.generate();
  }

  stop(): void {
    this.active = false;
  }

  vary(to?: number): number {
    this.take = to !== undefined ? clamp(Math.round(to), 0, this.takeCount - 1) : (this.take + 1) % this.takeCount;
    this.generate();
    return this.take;
  }

  tick(): void {}

  step(step: number, time: number, color: number): void {
    if (!this.active) return;
    const i = step % STEPS;
    if (i === 0 && step > 0) this.mutate();
    let idx = this.notes[i];
    if (idx === null || idx === undefined) return;
    const rng = this.rng;
    if (this.kind === "handpan" && i === 0) {
      idx = 5 + COLORS[color][0]; // 和音の色に合わせた低い音を頭に置く
    } else if (rng.chance(0.55)) {
      idx = snapToColor(idx, color);
    }
    const beat = i % 4 === 0;
    const vel = (beat ? 0.78 : 0.55) * rng.range(0.8, 1.05);
    const human = rng.range(0, 0.012);
    playVoice(this.engine, this.channel.input, this.voice, pentaMidi(idx), time + human, vel);
  }

  private generate(): void {
    const rng = this.rng;
    const n: (number | null)[] = new Array(STEPS).fill(null);
    if (this.kind === "kalimba") {
      // テイクごとに密度と音域を変える
      const density = [0.8, 1.15, 0.55][this.take];
      let idx = rng.int(10, 14);
      for (let i = 0; i < STEPS; i++) {
        const p = (i % 4 === 0 ? 0.7 : i % 2 === 0 ? 0.42 : 0.1) * density;
        if (rng.chance(p)) {
          idx = clamp(idx + rng.pick([-2, -1, -1, 0, 1, 1, 2]), 9, 17);
          n[i] = idx;
        }
      }
      n[0] ??= idx;
    } else if (this.kind === "handpan") {
      n[0] = 5;
      const spots = [[6, 12, 16, 22, 28], [8, 14, 16, 24, 30], [10, 16, 26]][this.take];
      for (const s of spots) if (rng.chance(0.8)) n[s] = rng.int(7, 12);
    } else {
      const density = [1, 1.6, 0.6][this.take];
      for (let i = 0; i < STEPS; i += 2) {
        const p = (i % 4 === 0 ? 0.26 : 0.09) * density;
        if (rng.chance(p)) n[i] = rng.int(15, 22);
      }
    }
    this.notes = n;
  }

  /** 音型を少しだけ変える。繰り返しに聞こえないように。 */
  private mutate(): void {
    const rng = this.rng;
    const fresh = this.notes.slice();
    const saved = this.notes;
    this.generate();
    const next = this.notes;
    this.notes = saved;
    const count = this.kind === "stars" ? 6 : 3;
    for (let k = 0; k < count; k++) {
      const i = rng.int(1, STEPS - 1);
      fresh[i] = next[i];
    }
    this.notes = fresh;
  }
}

/** 音を、今の和音の色に含まれるいちばん近い音へ寄せる。 */
export function snapToColor(idx: number, color: number): number {
  const set = COLORS[color];
  for (const d of [0, 1, -1, 2, -2]) {
    const deg = (((idx + d) % 5) + 5) % 5;
    if (set.includes(deg)) return idx + d;
  }
  return idx;
}
