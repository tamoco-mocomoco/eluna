import type { AudioEngine } from "./engine";
import { snapToColor, type Layer } from "./layers";
import { COLORS } from "./scale";
import { Rng, clamp } from "../util";

/**
 * 指揮役。人がどんな順番で触っても音楽として成り立つように、裏で整える。
 * - 拍を刻み、音型の層を同じ拍に乗せる
 * - 数小節ごとに和音の色を変え、鳴らす音をその色へ寄せる
 * - 重なる数に応じて各層の音量を下げ、ゆっくり呼吸させる
 */
export class Conductor {
  readonly bpm = 64;
  readonly stepDur = 60 / this.bpm / 4;
  color = 0;
  private stepIndex = 0;
  private nextStep = 0;
  private lastSlow = 0;
  private timer: number | undefined;
  private lastIdx = 12;
  private readonly breath = new Map<string, { period: number; phase: number }>();

  constructor(
    private readonly engine: AudioEngine,
    private readonly layers: Layer[],
    private readonly rng: Rng,
  ) {
    for (const l of layers) {
      this.breath.set(l.id, { period: rng.range(22, 48), phase: rng.range(0, Math.PI * 2) });
    }
  }

  start(): void {
    this.nextStep = this.engine.now + 0.1;
    this.timer = window.setInterval(() => this.tick(), 40);
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  stop(): void {
    window.clearInterval(this.timer);
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  /** タブが隠れた瞬間に、先のぶんまで予約しておく */
  private readonly onVisibility = (): void => {
    if (document.hidden) this.tick();
  };

  get activeCount(): number {
    return this.layers.reduce((n, l) => n + (l.active ? 1 : 0), 0);
  }

  /**
   * 触れたときに鳴らす音を選ぶ（5 音音階の通し番号）。
   * 直前の音の近くで、今の和音の色に寄せる。同じ音は続けない。
   */
  pickNote(lo: number, hi: number): number {
    const rng = this.rng;
    let idx = clamp(this.lastIdx, lo, hi);
    for (let tries = 0; tries < 6; tries++) {
      let cand = idx + rng.pick([-2, -1, -1, 1, 1, 2, 3, -3]);
      if (rng.chance(0.65)) cand = snapToColor(cand, this.color);
      cand = clamp(cand, lo, hi);
      if (cand !== this.lastIdx) {
        idx = cand;
        break;
      }
    }
    this.lastIdx = idx;
    return idx;
  }

  /** 次の 16 分音符の時刻。拍に乗せたい音に使う。 */
  nextGrid(): number {
    return this.nextStep;
  }

  private tick(): void {
    const now = this.engine.now;
    if (this.nextStep < now - 0.3) this.nextStep = now + 0.05; // タブが眠っていた
    // 隠れたタブではタイマーが 1 秒に 1 回ほどに遅くなる。聴き流していても音型が途切れないよう、先まで予約する
    const ahead = document.hidden ? 1.5 : 0.2;
    while (this.nextStep < now + ahead) {
      if (this.stepIndex % 128 === 0 && this.stepIndex > 0) this.nextColor();
      for (const l of this.layers) l.step?.(this.stepIndex, this.nextStep, this.color);
      this.stepIndex++;
      this.nextStep += this.stepDur;
    }
    if (now - this.lastSlow > 0.5) {
      this.lastSlow = now;
      this.mix(now);
      for (const l of this.layers) l.tick(now);
    }
  }

  private nextColor(): void {
    let c = this.color;
    while (c === this.color) c = this.rng.int(0, COLORS.length - 1);
    this.color = c;
  }

  /** 層の音量を決める。重なるほど 1 つずつは小さく、それぞれが違う周期で呼吸する。 */
  private mix(now: number): void {
    const n = this.activeCount;
    const density = 1 / (1 + 0.085 * Math.max(0, n - 1));
    for (const l of this.layers) {
      const b = this.breath.get(l.id)!;
      const breathe = 1 + 0.2 * Math.sin((now / b.period) * Math.PI * 2 + b.phase);
      const target = l.active ? l.baseGain * density * breathe : 0;
      l.channel.out.gain.setTargetAtTime(target, now, l.active ? 1.2 : 0.9);
    }
  }
}
