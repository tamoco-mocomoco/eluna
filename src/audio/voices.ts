import type { AudioEngine } from "./engine";
import { LevelMeter } from "./engine";
import { midiToFreq } from "./scale";

/** 触れた瞬間に鳴る音色。すべてブラウザ内で合成する。 */
export type VoiceType =
  | "bell"
  | "glass"
  | "kalimba"
  | "handpan"
  | "harp"
  | "piano"
  | "drop"
  | "gong"
  | "choir"
  | "flute";

/** 1 つの光ぶんの音の通り道。定位・残響・こだまへの送り・音量計を持つ。 */
export class Channel {
  readonly input: GainNode;
  readonly out: GainNode;
  readonly meter: LevelMeter;

  constructor(
    engine: AudioEngine,
    bus: AudioNode,
    opts: { pan?: number; gain?: number; reverb?: number; delay?: number } = {},
  ) {
    const ctx = engine.ctx;
    this.input = ctx.createGain();
    this.out = ctx.createGain();
    this.out.gain.value = opts.gain ?? 1;
    const pan = ctx.createStereoPanner();
    pan.pan.value = opts.pan ?? 0;
    this.input.connect(pan).connect(this.out).connect(bus);
    if (opts.reverb) {
      const s = ctx.createGain();
      s.gain.value = opts.reverb;
      this.out.connect(s).connect(engine.reverbIn);
    }
    if (opts.delay) {
      const s = ctx.createGain();
      s.gain.value = opts.delay;
      this.out.connect(s).connect(engine.delayIn);
    }
    this.meter = new LevelMeter(ctx, this.out);
  }
}

interface Partial {
  ratio: number;
  gain: number;
  tau: number;
  type?: OscillatorType;
}

/** 減衰する倍音を足し合わせる打弦・打鍵系の音。 */
function struck(
  ctx: BaseAudioContext,
  dest: AudioNode,
  f: number,
  t: number,
  peak: number,
  attack: number,
  partials: Partial[],
): void {
  for (const p of partials) {
    const freq = f * p.ratio;
    if (freq > 15000) continue;
    const o = ctx.createOscillator();
    o.type = p.type ?? "sine";
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak * p.gain, t + attack);
    g.gain.setTargetAtTime(0, t + attack, p.tau);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + attack + p.tau * 7);
  }
}

/**
 * 音をひとつ鳴らす。
 * @param dest  つなぎ先（Channel.input など）
 * @param when  鳴らす時刻（AudioContext の時刻）
 * @param vel   強さ 0〜1
 * @param pan   指定すると、この音だけ左右に振る
 */
export function playVoice(
  engine: AudioEngine,
  dest: AudioNode,
  type: VoiceType,
  midi: number,
  when: number,
  vel = 0.7,
  pan?: number,
): void {
  const ctx = engine.ctx;
  const t = Math.max(when, ctx.currentTime + 0.003);
  const f = midiToFreq(midi);
  let out: AudioNode = dest;
  if (pan !== undefined) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(dest);
    out = p;
  }
  // 高い音ほど耳につくので少し抑える
  const v = vel * Math.min(1, Math.pow(440 / f, 0.35));

  switch (type) {
    case "bell":
      struck(ctx, out, f, t, 0.2 * v, 0.003, [
        { ratio: 1, gain: 1, tau: 0.9 },
        { ratio: 2.76, gain: 0.34, tau: 0.5 },
        { ratio: 5.4, gain: 0.12, tau: 0.22 },
        { ratio: 8.93, gain: 0.05, tau: 0.1 },
      ]);
      break;

    case "glass":
      struck(ctx, out, f, t, 0.19 * v, 0.012, [
        { ratio: 1, gain: 1, tau: 1.3 },
        { ratio: 2.005, gain: 0.3, tau: 0.8 },
        { ratio: 3.01, gain: 0.14, tau: 0.45 },
        { ratio: 4.23, gain: 0.07, tau: 0.25 },
      ]);
      break;

    case "kalimba":
      struck(ctx, out, f, t, 0.26 * v, 0.004, [
        { ratio: 1, gain: 1, tau: 0.32 },
        { ratio: 2, gain: 0.18, tau: 0.16 },
        { ratio: 5.42, gain: 0.14, tau: 0.03 },
      ]);
      break;

    case "handpan": {
      const g = ctx.createGain();
      g.connect(out);
      struck(ctx, g, f, t, 0.3 * v, 0.006, [
        { ratio: 1, gain: 1, tau: 0.75 },
        { ratio: 2, gain: 0.42, tau: 0.5 },
        { ratio: 2.99, gain: 0.2, tau: 0.3 },
      ]);
      // 叩いた瞬間のわずかな空気音
      const n = ctx.createBufferSource();
      n.buffer = engine.noise;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = f * 4;
      bp.Q.value = 1.2;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.05 * v, t);
      ng.gain.setTargetAtTime(0, t, 0.02);
      n.connect(bp).connect(ng).connect(g);
      n.start(t, Math.random());
      n.stop(t + 0.2);
      break;
    }

    case "harp": {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.Q.value = 0.6;
      lp.frequency.setValueAtTime(Math.min(f * 7, 12000), t);
      lp.frequency.setTargetAtTime(f * 1.4, t, 0.22);
      lp.connect(out);
      struck(ctx, lp, f, t, 0.24 * v, 0.004, [
        { ratio: 1, gain: 1, tau: 0.7, type: "triangle" },
        { ratio: 2, gain: 0.25, tau: 0.4 },
        { ratio: 3, gain: 0.08, tau: 0.25 },
      ]);
      break;
    }

    case "piano": {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 2600;
      lp.connect(out);
      struck(ctx, lp, f, t, 0.24 * v, 0.008, [
        { ratio: 1, gain: 1, tau: 0.9 },
        { ratio: 2.002, gain: 0.3, tau: 0.6 },
        { ratio: 3.004, gain: 0.1, tau: 0.35 },
        { ratio: 4.01, gain: 0.04, tau: 0.2 },
      ]);
      break;
    }

    case "drop": {
      // 水滴: 音程が跳ね上がる短い音と、その 1 オクターブ上の小さな返り
      for (const [dt, ratio, amp] of [
        [0, 1, 1],
        [0.085, 2, 0.4],
      ] as const) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        const t0 = t + dt;
        o.frequency.setValueAtTime(f * ratio * 0.55, t0);
        o.frequency.exponentialRampToValueAtTime(f * ratio, t0 + 0.06);
        g.gain.setValueAtTime(0, t0);
        g.gain.linearRampToValueAtTime(0.26 * v * amp, t0 + 0.006);
        g.gain.setTargetAtTime(0, t0 + 0.02, 0.09);
        o.connect(g).connect(out);
        o.start(t0);
        o.stop(t0 + 0.8);
      }
      break;
    }

    case "gong": {
      // 月の声: ゆっくり膨らむ低い響き。わずかにずらした 2 音がうねりを作る
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.2 * v, t + 0.7);
      g.gain.setTargetAtTime(0, t + 0.9, 1.6);
      g.connect(out);
      for (const [ratio, amp] of [
        [0.5, 1],
        [0.5015, 0.8],
        [1, 0.5],
        [1.498, 0.2],
        [2.003, 0.1],
      ] as const) {
        const o = ctx.createOscillator();
        o.frequency.value = f * ratio;
        const og = ctx.createGain();
        og.gain.value = amp;
        o.connect(og).connect(g);
        o.start(t);
        o.stop(t + 12);
      }
      break;
    }

    case "choir": {
      // 精霊の声: のこぎり波を「あ」の母音の山（フォルマント）に通す
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.5 * v, t + 0.55);
      g.gain.setTargetAtTime(0, t + 1.3, 0.7);
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 3200;
      g.connect(lp).connect(out);
      const formants: [number, number, number][] = [
        [720, 7, 1],
        [1150, 8, 0.55],
        [2750, 9, 0.2],
      ];
      const filters = formants.map(([freq, q, amp]) => {
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = freq;
        bp.Q.value = q;
        const fg = ctx.createGain();
        fg.gain.value = amp;
        bp.connect(fg).connect(g);
        return bp;
      });
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 4.7;
      const depth = ctx.createGain();
      depth.gain.setValueAtTime(0, t);
      depth.gain.linearRampToValueAtTime(f * 0.006, t + 0.9);
      lfo.connect(depth);
      lfo.start(t);
      lfo.stop(t + 7);
      for (const cents of [-7, 6, 0]) {
        const o = ctx.createOscillator();
        o.type = "sawtooth";
        o.frequency.value = f;
        o.detune.value = cents;
        depth.connect(o.frequency);
        const og = ctx.createGain();
        og.gain.value = 0.33;
        o.connect(og);
        for (const bp of filters) og.connect(bp);
        o.start(t);
        o.stop(t + 7);
      }
      break;
    }

    case "flute": {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.2 * v, t + 0.14);
      g.gain.setTargetAtTime(0.14 * v, t + 0.14, 0.3);
      g.gain.setTargetAtTime(0, t + 1.0, 0.35);
      g.connect(out);
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 4.4;
      const depth = ctx.createGain();
      depth.gain.setValueAtTime(0, t);
      depth.gain.linearRampToValueAtTime(f * 0.005, t + 0.6);
      lfo.connect(depth);
      lfo.start(t);
      lfo.stop(t + 4);
      for (const [ratio, amp] of [
        [1, 1],
        [2, 0.16],
        [3, 0.05],
      ] as const) {
        const o = ctx.createOscillator();
        o.frequency.value = f * ratio;
        depth.connect(o.frequency);
        const og = ctx.createGain();
        og.gain.value = amp;
        o.connect(og).connect(g);
        o.start(t);
        o.stop(t + 4);
      }
      // 息の音
      const n = ctx.createBufferSource();
      n.buffer = engine.noise;
      n.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = Math.min(f * 2.5, 6000);
      bp.Q.value = 1.5;
      const ng = ctx.createGain();
      ng.gain.value = 0.22;
      n.connect(bp).connect(ng).connect(g);
      n.start(t, Math.random());
      n.stop(t + 4);
      break;
    }
  }
}
