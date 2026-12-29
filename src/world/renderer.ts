import type { ObjDef, WorldDef } from "./types";
import { approach, clamp, lerp, rgba, smooth, type RGB } from "../util";

interface Visual {
  def: ObjDef;
  img: HTMLImageElement | null;
  awake: boolean;
  /** 0 = 眠っている、1 = 起きている（なめらかに追従） */
  a: number;
  level: number;
  bump: number;
  revealed: boolean;
  reveal: number;
  hold: number;
  /** 新しい音を生成してもらっている最中 */
  dreaming: boolean;
  /** マウスが重なっている度合い（0〜1） */
  hover: number;
  label: { text: string; take: number; count: number; t0: number } | null;
  phase: number;
  x: number;
  y: number;
  size: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: RGB;
  lift: number;
}

interface Ripple {
  x: number;
  y: number;
  t0: number;
  dur: number;
  r: number;
  color: RGB;
}

interface TrailDot {
  x: number;
  y: number;
  t0: number;
  color: RGB;
}

interface Comet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  t0: number;
  life: number;
}

const WHITE: RGB = [255, 255, 255];
const INK_TEXT: RGB = [241, 243, 255];
const MOONLIGHT: RGB = [255, 232, 186];
const DEEP_WATER: RGB = [4, 8, 24];
/** オーロラの光のすじ。[上端, 中ほど, 下の縁] の色 */
const AURORA: [RGB, RGB, RGB][] = [
  [
    [150, 130, 255],
    [110, 190, 255],
    [90, 255, 196],
  ],
  [
    [170, 130, 255],
    [120, 176, 255],
    [110, 255, 214],
  ],
  [
    [190, 136, 255],
    [130, 170, 255],
    [120, 240, 230],
  ],
];
// 小さく描いて引き伸ばす（引き伸ばしのぼけが、そのまま光のやわらかさになる）
const AURORA_W = 160;
const AURORA_H = 72;
const AURORA_COLS = 80;
/** 星座のかたち（竪琴）。大きさに対する相対位置。 */
const CONSTELLATION: [number, number][] = [
  [-0.3, 0.26],
  [-0.36, -0.04],
  [-0.14, -0.3],
  [0.12, -0.22],
  [0.34, -0.34],
  [0.3, 0.02],
  [0.06, 0.3],
];
/** 泉のきらめきの位置（楕円の中の相対位置） */
const SPARKLES: [number, number][] = [
  [-0.52, -0.1],
  [0.34, -0.3],
  [0.58, 0.16],
  [-0.2, 0.34],
  [0.1, -0.5],
  [-0.66, 0.24],
];

const mix = (a: RGB, b: RGB, k: number): RGB => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];

/** 世界を描く。音の状態は外から渡され、ここは見た目だけを受け持つ。 */
export class Renderer {
  readonly visuals = new Map<string, Visual>();
  /** 0〜1。起きている光の割合。世界全体の明るさを決める */
  energyTarget = 0;
  private energy = 0;
  private readonly ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private unit = 0;
  private bg: HTMLImageElement | null = null;
  private vignette: HTMLCanvasElement | null = null;
  private aurora: HTMLCanvasElement | null = null;
  private readonly auroraStrips: HTMLCanvasElement[] = [];
  private hoverId: string | null = null;
  private readonly glows = new Map<string, HTMLCanvasElement>();
  private particles: Particle[] = [];
  private ripples: Ripple[] = [];
  private trail: TrailDot[] = [];
  private comets: Comet[] = [];
  private readonly stars: { x: number; y: number; r: number; rank: number; phase: number; speed: number }[] = [];
  private readonly flies: { a: number; b: number; sa: number; sb: number; blink: number; r: number }[] = [];
  private last = 0;
  private time = 0;
  private veil = 1;
  private veilTarget = 1;
  private running = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly world: WorldDef,
    private readonly levelOf: (id: string) => number,
  ) {
    this.ctx = canvas.getContext("2d", { alpha: false })!;
    for (const def of world.objects) {
      this.visuals.set(def.id, {
        def,
        img: null,
        awake: false,
        a: 0,
        level: 0,
        bump: 0,
        revealed: !def.revealAt,
        reveal: def.revealAt ? 0 : 1,
        hold: 0,
        dreaming: false,
        hover: 0,
        label: null,
        phase: Math.random() * Math.PI * 2,
        x: 0,
        y: 0,
        size: 0,
      });
    }
    for (let i = 0; i < 280; i++) {
      this.stars.push({
        x: Math.random(),
        y: Math.pow(Math.random(), 1.6) * 0.5,
        r: 0.4 + Math.pow(Math.random(), 3) * 1.3,
        rank: Math.random(),
        phase: Math.random() * 6.28,
        speed: 0.4 + Math.random() * 1.6,
      });
    }
    for (let i = 0; i < 18; i++) {
      this.flies.push({
        a: Math.random() * 6.28,
        b: Math.random() * 6.28,
        sa: 0.15 + Math.random() * 0.35,
        sb: 0.2 + Math.random() * 0.4,
        blink: 0.6 + Math.random() * 1.8,
        r: 0.25 + Math.random() * 0.75,
      });
    }
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  /** 背景と光の絵を読み込む。絵がなくても光の玉として描ける。 */
  async loadImages(onProgress: () => void): Promise<void> {
    const load = (url: string) =>
      new Promise<HTMLImageElement | null>((resolve) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = url;
      }).then((im) => {
        onProgress();
        return im;
      });
    const jobs: Promise<void>[] = [
      load(this.world.background).then((im) => {
        this.bg = im;
      }),
    ];
    for (const v of this.visuals.values()) {
      if (v.def.sprite) {
        jobs.push(
          load(v.def.sprite).then((im) => {
            v.img = im;
          }),
        );
      }
    }
    await Promise.all(jobs);
  }

  get imageCount(): number {
    return 1 + this.world.objects.filter((o) => o.sprite).length;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (t: number) => {
      const dt = Math.min(0.1, (t - this.last) / 1000);
      this.last = t;
      this.time += dt;
      this.update(dt);
      this.draw();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /** 暗幕を上げる（世界に入る）。 */
  unveil(): void {
    this.veilTarget = 0;
  }

  // ---------- 外から呼ぶ操作 ----------

  setAwake(id: string, awake: boolean): void {
    const v = this.visuals.get(id);
    if (v) v.awake = awake;
  }

  reveal(id: string): void {
    const v = this.visuals.get(id);
    if (!v || v.revealed) return;
    v.revealed = true;
    this.burst(v.x, v.y, v.def.color, 46, v.size * 0.5);
    this.ripple(v.x, v.y, v.def.color, v.size * 0.8, 2.4);
  }

  conceal(id: string): void {
    const v = this.visuals.get(id);
    if (v && v.def.revealAt) v.revealed = false;
  }

  isRevealed(id: string): boolean {
    return this.visuals.get(id)?.revealed ?? false;
  }

  /** 触れたときの反応。 */
  pulse(id: string, strength = 1): void {
    const v = this.visuals.get(id);
    if (!v) return;
    v.bump = Math.max(v.bump, strength);
    this.ripple(v.x, v.y, v.def.color, v.size * (0.42 + 0.2 * strength), 1.3);
    this.burst(v.x, v.y, v.def.color, Math.round(6 + 8 * strength), v.size * 0.2);
  }

  /** 目覚めの演出。 */
  bloom(id: string): void {
    const v = this.visuals.get(id);
    if (!v) return;
    v.bump = 1.2;
    this.ripple(v.x, v.y, v.def.color, v.size * 0.75, 2.2);
    this.ripple(v.x, v.y, WHITE, v.size * 0.45, 1.4);
    this.burst(v.x, v.y, v.def.color, 34, v.size * 0.3);
  }

  /** 眠りに戻る演出。 */
  fall(id: string): void {
    const v = this.visuals.get(id);
    if (!v) return;
    for (let i = 0; i < 18; i++) {
      const ang = Math.random() * Math.PI * 2;
      const d = v.size * (0.15 + Math.random() * 0.3);
      this.particles.push({
        x: v.x + Math.cos(ang) * d,
        y: v.y + Math.sin(ang) * d,
        vx: -Math.cos(ang) * d * 0.5,
        vy: -Math.sin(ang) * d * 0.5 + 12,
        life: 0,
        max: 1.2 + Math.random() * 0.8,
        size: 5 + Math.random() * 7,
        color: v.def.color,
        lift: -14,
      });
    }
  }

  /** 表情が変わる演出（渦を巻く光）。 */
  swirl(id: string): void {
    const v = this.visuals.get(id);
    if (!v) return;
    v.bump = 0.9;
    for (let i = 0; i < 26; i++) {
      const ang = (i / 26) * Math.PI * 2;
      const d = v.size * 0.26;
      const sp = v.size * 0.55;
      this.particles.push({
        x: v.x + Math.cos(ang) * d,
        y: v.y + Math.sin(ang) * d,
        vx: -Math.sin(ang) * sp + Math.cos(ang) * sp * 0.25,
        vy: Math.cos(ang) * sp + Math.sin(ang) * sp * 0.25,
        life: 0,
        max: 1.1 + Math.random() * 0.7,
        size: 5 + Math.random() * 8,
        color: i % 3 === 0 ? WHITE : v.def.color,
        lift: 6,
      });
    }
    this.ripple(v.x, v.y, v.def.color, v.size * 0.6, 1.6);
  }

  /** 名前を出す。count を渡すと「いくつかある表情のうち、いまどれか」を点で添える。 */
  label(id: string, take = 0, count = 0): void {
    const v = this.visuals.get(id);
    if (!v) return;
    v.label = { text: v.def.name, take, count, t0: this.time };
  }

  /** マウスが重なっている光（タッチでは呼ばれない）。 */
  setHover(id: string | null): void {
    if (id === this.hoverId) return;
    this.hoverId = id;
    const v = id ? this.visuals.get(id) : undefined;
    if (v) this.ripple(v.x, v.y, v.def.color, Math.min(v.size * 0.3, this.unit * 0.13), 1.2);
  }

  setDreaming(id: string, on: boolean): void {
    const v = this.visuals.get(id);
    if (v) v.dreaming = on;
  }

  setHold(id: string, p: number): void {
    const v = this.visuals.get(id);
    if (v) v.hold = p;
  }

  ripple(x: number, y: number, color: RGB, r: number, dur = 1.4): void {
    this.ripples.push({ x, y, t0: this.time, dur, r, color });
  }

  trailDot(x: number, y: number, color: RGB): void {
    this.trail.push({ x, y, t0: this.time, color });
    if (Math.random() < 0.35) {
      this.particles.push({
        x,
        y,
        vx: (Math.random() - 0.5) * 30,
        vy: (Math.random() - 0.5) * 30,
        life: 0,
        max: 0.8 + Math.random() * 0.8,
        size: 3 + Math.random() * 5,
        color,
        lift: 10,
      });
    }
  }

  comet(x: number, y: number, vx: number, vy: number): void {
    this.comets.push({ x, y, vx, vy, t0: this.time, life: 1.5 });
  }

  /** 流れ星を空のどこかに流す。 */
  shootingStar(): void {
    const x = this.w * (0.15 + Math.random() * 0.7);
    const y = this.h * (0.04 + Math.random() * 0.2);
    const dir = Math.random() < 0.5 ? 1 : -1;
    this.comet(x, y, dir * this.unit * (0.5 + Math.random() * 0.4), this.unit * (0.16 + Math.random() * 0.14));
  }

  /** その場所にある光を返す。小さいものを優先する（大樹の前の花に触れられるように）。 */
  hit(x: number, y: number): string | null {
    let best: Visual | null = null;
    for (const v of this.visuals.values()) {
      if (!v.revealed) continue;
      if (!this.inside(v, x, y)) continue;
      if (!best || v.size < best.size) best = v;
    }
    return best ? best.def.id : null;
  }

  private inside(v: Visual, x: number, y: number): boolean {
    const dx = x - v.x;
    const dy = y - v.y;
    const parts = v.def.hitParts;
    if (!parts) return Math.hypot(dx, dy) <= Math.max(v.size * v.def.hit, 30);
    return parts.some((p) => {
      const rx = Math.max(p.rx * v.size, 30);
      const ry = Math.max(p.ry * v.size, 30);
      return ((dx - p.x * v.size) / rx) ** 2 + ((dy - p.y * v.size) / ry) ** 2 <= 1;
    });
  }

  position(id: string): { x: number; y: number; size: number } {
    const v = this.visuals.get(id)!;
    return { x: v.x, y: v.y, size: v.size };
  }

  get width(): number {
    return this.w;
  }

  get height(): number {
    return this.h;
  }

  // ---------- 更新 ----------

  private resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.unit = Math.min(this.w, this.h);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.vignette = null;
    this.layout();
  }

  private layout(): void {
    // 縦長と横長のあいだはなめらかに混ぜる
    const k = smooth(clamp((this.w / this.h - 0.8) / 0.45));
    // 縦長の並びは高さに沿って置くので、幅の広い縦長（タブレット）で光が大きくなりすぎないようにする
    const portUnit = Math.min(this.w, this.h * 0.5);
    for (const v of this.visuals.values()) {
      const { land, port } = v.def;
      const sway = Math.sin(this.time * 0.35 + v.phase) * this.unit * 0.006;
      v.size = lerp(port.s * portUnit, land.s * this.unit, k);
      v.x = lerp(port.x, land.x, k) * this.w;
      // 背の低い画面でも、空のものが上のボタンの行に入りこまないようにする
      v.y = Math.max(lerp(port.y, land.y, k) * this.h, 58 + v.size * 0.3) + sway;
    }
  }

  private update(dt: number): void {
    this.energy = approach(this.energy, this.energyTarget, dt, 1.6);
    this.veil = approach(this.veil, this.veilTarget, dt, 1.3);
    this.layout();

    for (const v of this.visuals.values()) {
      v.a = approach(v.a, v.awake ? 1 : 0, dt, v.awake ? 0.5 : 0.9);
      v.reveal = approach(v.reveal, v.revealed ? 1 : 0, dt, 1.1);
      v.bump = approach(v.bump, 0, dt, 0.35);
      v.hover = approach(v.hover, v.def.id === this.hoverId ? 1 : 0, dt, 0.18);
      v.level = v.awake ? this.levelOf(v.def.id) : approach(v.level, 0, dt, 0.4);
      // 起きている光からは光の粒が立ちのぼる
      if (v.a > 0.3 && Math.random() < dt * (1.2 + 5 * v.level) * v.a) {
        const ang = Math.random() * Math.PI * 2;
        const d = v.size * 0.32 * Math.sqrt(Math.random());
        this.particles.push({
          x: v.x + Math.cos(ang) * d,
          y: v.y + Math.sin(ang) * d * 0.8,
          vx: (Math.random() - 0.5) * 10,
          vy: -6 - Math.random() * 14,
          life: 0,
          max: 2.4 + Math.random() * 2.6,
          size: 3 + Math.random() * 6,
          color: v.def.color,
          lift: 5,
        });
      }
    }

    // 月明かりに浮かぶ塵
    if (Math.random() < dt * (2 + 9 * this.energy)) {
      this.particles.push({
        x: Math.random() * this.w,
        y: this.h * (0.3 + Math.random() * 0.7),
        vx: (Math.random() - 0.5) * 8,
        vy: -3 - Math.random() * 8,
        life: 0,
        max: 4 + Math.random() * 5,
        size: 2 + Math.random() * 3.5,
        color: [200, 214, 255],
        lift: 2,
      });
    }
    if (this.energy > 0.72 && Math.random() < dt * 0.09) this.shootingStar();

    for (const p of this.particles) {
      p.life += dt;
      p.vy -= p.lift * dt;
      p.vx *= 1 - 0.9 * dt;
      p.vy *= 1 - 0.5 * dt;
      p.x += p.vx * dt + Math.sin(p.life * 2 + p.size) * 4 * dt;
      p.y += p.vy * dt;
    }
    this.particles = this.particles.filter((p) => p.life < p.max);
    if (this.particles.length > 700) this.particles.splice(0, this.particles.length - 700);
    this.ripples = this.ripples.filter((r) => this.time - r.t0 < r.dur);
    this.trail = this.trail.filter((d) => this.time - d.t0 < 1.0);
    for (const c of this.comets) {
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      if (Math.random() < dt * 40) {
        this.particles.push({
          x: c.x,
          y: c.y,
          vx: -c.vx * 0.05 + (Math.random() - 0.5) * 20,
          vy: -c.vy * 0.05 + (Math.random() - 0.5) * 20,
          life: 0,
          max: 0.6 + Math.random() * 0.8,
          size: 2 + Math.random() * 4,
          color: [236, 240, 255],
          lift: 0,
        });
      }
    }
    this.comets = this.comets.filter((c) => this.time - c.t0 < c.life);
  }

  private burst(x: number, y: number, color: RGB, n: number, radius: number): void {
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2;
      const sp = radius * (0.6 + Math.random() * 1.8);
      this.particles.push({
        x: x + Math.cos(ang) * radius * 0.2,
        y: y + Math.sin(ang) * radius * 0.2,
        vx: Math.cos(ang) * sp,
        vy: Math.sin(ang) * sp,
        life: 0,
        max: 1.0 + Math.random() * 1.6,
        size: 4 + Math.random() * 9,
        color: Math.random() < 0.25 ? WHITE : color,
        lift: 8,
      });
    }
  }

  // ---------- 描画 ----------

  private glow(color: RGB): HTMLCanvasElement {
    const key = color.join(",");
    let c = this.glows.get(key);
    if (!c) {
      c = document.createElement("canvas");
      c.width = c.height = 64;
      const g = c.getContext("2d")!;
      const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(0.18, rgba(color, 0.85));
      grad.addColorStop(0.5, rgba(color, 0.22));
      grad.addColorStop(1, rgba(color, 0));
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
      this.glows.set(key, c);
    }
    return c;
  }

  private dot(x: number, y: number, size: number, color: RGB, alpha: number): void {
    if (alpha <= 0.003) return;
    this.ctx.globalAlpha = Math.min(1, alpha);
    this.ctx.drawImage(this.glow(color), x - size, y - size, size * 2, size * 2);
  }

  private draw(): void {
    const { ctx, w, h } = this;
    const e = this.energy;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;

    this.drawBackground(e);
    this.drawSky(e);

    for (const v of this.visuals.values()) this.drawObject(v);

    // 光の粒
    ctx.globalCompositeOperation = "lighter";
    for (const p of this.particles) {
      const k = p.life / p.max;
      this.dot(p.x, p.y, p.size * (0.6 + 0.4 * Math.sin(k * Math.PI)), p.color, Math.sin(k * Math.PI) * 0.75);
    }
    for (const d of this.trail) {
      const k = 1 - (this.time - d.t0) / 1.0;
      this.dot(d.x, d.y, 8 + 16 * k, d.color, 0.55 * k * k);
    }
    for (const c of this.comets) {
      const k = 1 - (this.time - c.t0) / c.life;
      const sp = Math.hypot(c.vx, c.vy) || 1;
      const tail = Math.min(this.unit * 0.22, sp * 0.3);
      const tx = c.x - (c.vx / sp) * tail;
      const ty = c.y - (c.vy / sp) * tail;
      const grad = ctx.createLinearGradient(c.x, c.y, tx, ty);
      grad.addColorStop(0, `rgba(255,255,255,${0.9 * k})`);
      grad.addColorStop(1, "rgba(160,190,255,0)");
      ctx.globalAlpha = 1;
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      this.dot(c.x, c.y, 12, WHITE, 0.9 * k);
    }
    ctx.globalAlpha = 1;
    for (const r of this.ripples) {
      const k = (this.time - r.t0) / r.dur;
      const ease = 1 - Math.pow(1 - k, 3);
      ctx.strokeStyle = rgba(r.color, 0.5 * (1 - k) * (1 - k));
      ctx.lineWidth = 1.2 + 1.5 * (1 - k);
      ctx.beginPath();
      ctx.arc(r.x, r.y, Math.max(1, r.r * ease), 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.globalCompositeOperation = "source-over";
    this.drawLabels();

    // 画面の縁を落とす
    if (!this.vignette) this.vignette = this.makeVignette();
    ctx.globalAlpha = 1;
    ctx.drawImage(this.vignette, 0, 0, w, h);

    if (this.veil > 0.004) {
      ctx.fillStyle = `rgba(5,6,15,${this.veil})`;
      ctx.fillRect(0, 0, w, h);
    }
  }

  private drawBackground(e: number): void {
    const { ctx, w, h } = this;
    if (this.bg) {
      const zoom = 1.04 + 0.012 * Math.sin(this.time * 0.05);
      const s = Math.max(w / this.bg.width, h / this.bg.height) * zoom;
      const dw = this.bg.width * s;
      const dh = this.bg.height * s;
      // 光は地面に根ざしているので、背景はほとんど流さない（息をするような拡大だけ）
      const ox = Math.sin(this.time * 0.03) * Math.min((dw - w) * 0.3, w * 0.015);
      ctx.drawImage(this.bg, (w - dw) / 2 + ox, (h - dh) * 0.5, dw, dh);
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#0a0c26");
      g.addColorStop(0.55, "#131238");
      g.addColorStop(1, "#06121c");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    // 眠っている世界は暗い。音が重なるほど明るくなる
    ctx.fillStyle = `rgba(4,5,16,${0.42 * (1 - e) + 0.05})`;
    ctx.fillRect(0, 0, w, h);
    if (e > 0.01) {
      ctx.globalCompositeOperation = "screen";
      const r = Math.max(w, h) * 0.75;
      const g = ctx.createRadialGradient(w * 0.5, h * 0.62, 0, w * 0.5, h * 0.62, r);
      g.addColorStop(0, `rgba(120,104,236,${0.2 * e})`);
      g.addColorStop(0.5, `rgba(40,120,150,${0.1 * e})`);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "source-over";
    }
  }

  private drawSky(e: number): void {
    const { ctx, w, h } = this;
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = "#e6ecff";
    const shown = 0.3 + 0.7 * e;
    for (const s of this.stars) {
      if (s.rank > shown) continue;
      const tw = 0.55 + 0.45 * Math.sin(this.time * s.speed + s.phase);
      ctx.globalAlpha = (0.25 + 0.6 * e) * tw * (1 - s.y * 1.5);
      const r = s.r;
      ctx.fillRect(s.x * w - r / 2, s.y * h - r / 2, r, r);
    }

    // オーロラ: 音が重なると空に現れる
    const au = smooth(clamp((e - 0.3) / 0.5));
    if (au > 0.01) this.drawAurora(au);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  /**
   * オーロラ。細い縦のすじを並べたカーテンとして小さな画面に描き、引き伸ばして重ねる。
   * すじは 1 本ごとに上端と下の縁で必ず透明になるので、帯の切れ目が見えない。
   */
  private drawAurora(au: number): void {
    const { ctx, w, h } = this;
    if (!this.aurora) {
      this.aurora = document.createElement("canvas");
      this.aurora.width = AURORA_W;
      this.aurora.height = AURORA_H;
      for (const [top, mid, low] of AURORA) {
        const c = document.createElement("canvas");
        c.width = 1;
        c.height = 64;
        const sg = c.getContext("2d")!;
        const grad = sg.createLinearGradient(0, 0, 0, 64);
        grad.addColorStop(0, rgba(top, 0));
        grad.addColorStop(0.3, rgba(top, 0.16));
        grad.addColorStop(0.62, rgba(mid, 0.5));
        grad.addColorStop(0.86, rgba(low, 1));
        grad.addColorStop(1, rgba(low, 0));
        sg.fillStyle = grad;
        sg.fillRect(0, 0, 1, 64);
        this.auroraStrips.push(c);
      }
    }
    const g = this.aurora.getContext("2d")!;
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.clearRect(0, 0, AURORA_W, AURORA_H);
    g.globalCompositeOperation = "lighter";
    const t = this.time;
    const cw = AURORA_W / AURORA_COLS;
    this.auroraStrips.forEach((strip, b) => {
      const breath = 0.7 + 0.3 * Math.sin(t * 0.2 + b * 2.1);
      for (let i = 0; i < AURORA_COLS; i++) {
        const x = i / AURORA_COLS;
        // カーテンの下の縁と、すじの長さ
        const low =
          AURORA_H * (0.5 + 0.17 * b) +
          Math.sin(x * 4.6 + t * 0.09 + b * 1.7) * AURORA_H * 0.12 +
          Math.sin(x * 11.3 - t * 0.06 + b * 0.9) * AURORA_H * 0.05;
        const len = AURORA_H * (0.46 + 0.12 * Math.sin(x * 6.1 + t * 0.05 + b * 2.3));
        const streak = 0.66 + 0.24 * Math.sin(x * 19 + t * 0.3 + b * 1.3) + 0.1 * Math.sin(x * 8.3 - t * 0.17 + b);
        const side = smooth(clamp(x / 0.14)) * smooth(clamp((1 - x) / 0.14));
        g.globalAlpha = clamp(streak) * side * breath * (0.8 - 0.14 * b);
        g.drawImage(strip, i * cw, low - len, cw, len);
      }
    });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    // まず空の色味をオーロラの色へ寄せ（明るさは変えない）、その上に光を足す。
    // 光を足すだけだと、紫がかった空の上では白っぽいもやにしか見えない
    ctx.globalCompositeOperation = "color";
    ctx.globalAlpha = au * 0.7;
    ctx.drawImage(this.aurora, 0, 0, w, h * 0.38);
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = au * 0.5;
    ctx.drawImage(this.aurora, 0, 0, w, h * 0.38);
  }

  private drawObject(v: Visual): void {
    if (v.reveal < 0.004) return;
    const { ctx } = this;
    const { def } = v;
    const breathe = 0.5 + 0.5 * Math.sin(this.time * 0.8 + v.phase);
    const glow = v.reveal * (v.a * (0.5 + 0.8 * v.level) + v.bump * 0.5);
    const scale = 1 + 0.06 * v.bump + 0.02 * v.level * v.a - 0.03 * (1 - v.a);
    const size = v.size * scale;
    // 大きい光ほど面積で効くので、そのぶん光を割り引く（大樹が画面を支配しないように）
    const weight = clamp((0.3 * this.unit) / v.size, 0.45, 1);

    // 光だまり
    if (glow > 0.01) {
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 1;
      const r = v.size * (0.6 + 0.2 * v.level + 0.12 * v.bump);
      const g = ctx.createRadialGradient(v.x, v.y, 0, v.x, v.y, r);
      g.addColorStop(0, rgba(def.color, Math.min(0.34, 0.17 * glow) * weight));
      g.addColorStop(0.45, rgba(def.color, Math.min(0.14, 0.06 * glow) * weight));
      g.addColorStop(1, rgba(def.color, 0));
      ctx.fillStyle = g;
      ctx.fillRect(v.x - r, v.y - r, r * 2, r * 2);
    }

    const sleepAlpha = (def.sleepAlpha ?? 0.26) + 0.08 * breathe + 0.14 * v.hover;
    const alpha = v.reveal * lerp(sleepAlpha, 1, v.a);

    if (def.proc === "fireflies") {
      this.drawFireflies(v, alpha);
    } else if (def.proc === "pond") {
      this.drawPond(v, alpha);
    } else if (def.proc === "constellation") {
      this.drawConstellation(v, alpha);
    } else if (v.img) {
      const dh = size * (v.img.height / v.img.width);
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = alpha;
      ctx.drawImage(v.img, v.x - size / 2, v.y - dh / 2, size, dh);
      // 音に合わせて明滅する
      const extra = v.reveal * v.a * (0.03 + 0.24 * v.level * v.level) + v.bump * 0.28;
      if (extra > 0.02) {
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = Math.min(0.5 * weight, extra);
        ctx.drawImage(v.img, v.x - size / 2, v.y - dh / 2, size, dh);
      }
    } else {
      // 絵がないときは光の玉
      ctx.globalCompositeOperation = "lighter";
      this.dot(v.x, v.y, size * 0.34, def.color, alpha);
    }

    // 新しい音を夢見ているあいだ、小さな光がまわりを巡る
    if (v.dreaming) {
      ctx.globalCompositeOperation = "lighter";
      const r = Math.max(36, v.size * def.hit * 0.9);
      for (let i = 0; i < 3; i++) {
        const ang = this.time * 1.6 + (i * Math.PI * 2) / 3;
        this.dot(v.x + Math.cos(ang) * r, v.y + Math.sin(ang) * r * 0.9, 7 - i, i ? def.color : WHITE, 0.85 - i * 0.2);
      }
    }

    // 長押しの進み具合
    if (v.hold > 0.01) {
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 1;
      ctx.strokeStyle = rgba(def.color, 0.75);
      ctx.lineWidth = 1.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(v.x, v.y, Math.max(34, v.size * def.hit * 0.86), -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * v.hold);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  private drawFireflies(v: Visual, alpha: number): void {
    const { ctx } = this;
    ctx.globalCompositeOperation = "lighter";
    const t = this.time;
    const count = Math.round(lerp(9, this.flies.length, v.a));
    const spread = v.size * (0.34 + 0.08 * v.level);
    for (let i = 0; i < count; i++) {
      const f = this.flies[i];
      const speed = lerp(0.4, 1, v.a);
      const x = v.x + Math.cos(f.a + t * f.sa * speed) * spread * f.r + Math.sin(t * 0.7 + f.b) * spread * 0.18;
      const y = v.y + Math.sin(f.b + t * f.sb * speed) * spread * f.r * 0.75;
      const blink = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(t * f.blink + f.a * 3), 2);
      const s = v.size * (0.035 + 0.03 * v.a + 0.03 * v.level) * (0.7 + 0.5 * f.r);
      this.dot(x, y, s, v.def.color, alpha * blink);
    }
  }

  private drawConstellation(v: Visual, alpha: number): void {
    const { ctx } = this;
    const pts = CONSTELLATION.map(([px, py]) => [v.x + px * v.size, v.y + py * v.size] as const);
    ctx.globalCompositeOperation = "lighter";
    {
      // 眠っているあいだも、かたちがうっすら読める
      ctx.globalAlpha = v.reveal * (0.09 + 0.05 * v.hover + v.a * (0.13 + 0.3 * v.level));
      ctx.strokeStyle = rgba(v.def.color, 1);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.moveTo(pts[1][0], pts[1][1]);
      ctx.lineTo(pts[5][0], pts[5][1]);
      ctx.moveTo(pts[2][0], pts[2][1]);
      ctx.lineTo(pts[6][0], pts[6][1]);
      ctx.stroke();
    }
    pts.forEach(([x, y], i) => {
      const tw = 0.6 + 0.4 * Math.sin(this.time * (0.9 + i * 0.23) + i * 1.7);
      const s = v.size * (0.045 + 0.03 * v.a + 0.035 * v.level) * (i % 3 === 0 ? 1.3 : 1);
      this.dot(x, y, s, v.def.color, v.reveal * Math.max(0.55, Math.min(1, alpha * 1.6)) * (0.7 + 0.3 * tw));
    });
  }

  /**
   * 泉。地面に開いた暗い鏡のような水面に、月が映り、輪がゆっくり広がっていく。
   * 斜め上から見た楕円として描く。
   */
  private drawPond(v: Visual, alpha: number): void {
    const { ctx } = this;
    const c = v.def.color;
    const rx = v.size * 0.47;
    const squash = 0.34;
    const t = this.time;
    const rim = mix(c, WHITE, 0.3);
    ctx.save();
    ctx.translate(v.x, v.y);
    ctx.scale(1, squash);

    // 水面を先に暗く塗る。眠っていても「ここに水がある」と形が読める
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = v.reveal;
    const dark = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    dark.addColorStop(0, rgba(DEEP_WATER, 0.6));
    dark.addColorStop(0.7, rgba(DEEP_WATER, 0.5));
    dark.addColorStop(1, rgba(DEEP_WATER, 0));
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();

    // 空の色がうっすら映る
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = 1;
    const sheen = ctx.createRadialGradient(0, -rx * 0.2, 0, 0, 0, rx);
    sheen.addColorStop(0, rgba(c, 0.26 * alpha));
    sheen.addColorStop(0.6, rgba([52, 96, 190], 0.16 * alpha));
    sheen.addColorStop(0.94, rgba([52, 96, 190], 0.05 * alpha));
    sheen.addColorStop(1, rgba([52, 96, 190], 0));
    ctx.fillStyle = sheen;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalCompositeOperation = "lighter";
    // 岸の縁。奥の岸は明るく、手前は控えめに
    const edge = v.reveal * lerp(0.24, 0.5, v.a);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = rgba(rim, edge);
    ctx.beginPath();
    ctx.arc(0, 0, rx * 0.93, Math.PI, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = rgba(rim, edge * 0.5);
    ctx.beginPath();
    ctx.arc(0, 0, rx * 0.93, 0, Math.PI);
    ctx.stroke();

    // 月の映り込み: 縦にのびたアイボリーの光
    const mw = rx * 0.12;
    const mh = rx * 0.34;
    ctx.save();
    ctx.translate(0, -rx * 0.12);
    ctx.scale(1, mh / mw);
    const moon = ctx.createRadialGradient(0, 0, 0, 0, 0, mw);
    moon.addColorStop(0, rgba(MOONLIGHT, 0.8 * alpha));
    moon.addColorStop(0.45, rgba(MOONLIGHT, 0.32 * alpha));
    moon.addColorStop(1, rgba(MOONLIGHT, 0));
    ctx.fillStyle = moon;
    ctx.beginPath();
    ctx.arc(0, 0, mw, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 波紋: 岸の近くまで届く。起きると速く、音に合わせて濃くなる。眠っていても 2 本は見える
    const rings = 4;
    const speed = lerp(0.035, 0.085, v.a);
    const strength = Math.max(0.66 * v.reveal, alpha * (0.5 + 0.5 * v.a) * (0.65 + 0.7 * v.level + 0.5 * v.bump));
    for (let i = 0; i < rings; i++) {
      const k = (t * speed + i / rings + v.phase) % 1;
      const fade = Math.min(1, k * 7) * Math.pow(1 - k, 0.8);
      ctx.strokeStyle = rgba(mix(c, WHITE, 0.3 * (1 - k)), Math.min(0.85, 0.7 * fade * strength));
      ctx.lineWidth = 1.2 + 2 * (1 - k);
      ctx.beginPath();
      ctx.arc(0, 0, rx * (0.08 + 0.84 * k), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 水滴の落ちるところの小さな光と、水面のきらめき
    ctx.globalCompositeOperation = "lighter";
    this.dot(v.x, v.y, v.size * (0.035 + 0.02 * v.a + 0.025 * v.level), mix(c, WHITE, 0.3), alpha * 0.35);
    SPARKLES.forEach(([sx, sy], i) => {
      const tw = Math.pow(0.5 + 0.5 * Math.sin(t * (0.7 + i * 0.19) + i * 2.4), 3);
      this.dot(v.x + sx * rx, v.y + sy * rx * squash, v.size * 0.018 * (1 + v.a), mix(c, WHITE, 0.5), alpha * tw * 0.9);
    });
  }

  private drawLabels(): void {
    const { ctx } = this;
    const portrait = this.w / this.h < 0.8;
    // 縦長では、下端はヒントの文字のために空けておく
    const floor = this.h - (portrait ? 60 : 26);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = '400 15px "Hiragino Mincho ProN", "Yu Mincho", serif';
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "0.28em";
    for (const v of this.visuals.values()) {
      if (!v.label) continue;
      const age = this.time - v.label.t0;
      if (age > 3.2) {
        v.label = null;
        continue;
      }
      const a = Math.min(1, age / 0.5) * Math.min(1, (3.2 - age) / 0.9);
      const off = v.size * (v.def.labelAt ?? 0.36) + 14;
      const rise = 6 * (1 - Math.min(1, age / 0.6));
      const { text, take, count } = v.label;
      const dots = count > 1 ? count : 0;
      const gap = 10;
      const textW = ctx.measureText(text).width;
      const total = textW + (dots ? 7 + (dots - 1) * gap + 5 : -4);
      // ふだんは絵の下。画面の下端に近い光は絵の上に、指定があればその側に出す
      let side = v.def.labelSide ?? "below";
      // 右横に出すものは、画面からはみ出すぶんだけ左へ寄せる。絵に大きくかぶるなら下へ回す
      const rightX = Math.min(v.x + off, this.w - 14 - total);
      if (side === "right" && rightX < v.x + v.size * 0.15) side = "below";
      if (side === "below" && v.y + off > floor) side = "above";
      const cx = v.x + v.size * (v.def.labelDx ?? 0);
      let x0 = clamp(cx - total / 2, 14, Math.max(14, this.w - 14 - total));
      let y = v.y + off + rise;
      // 背の低い画面では光が縦に詰まるので、上に出す名前は絵に寄せて、上の光の名前に見えないようにする
      const offAbove = v.size * (v.def.labelAt ?? 0.36) * (this.h < 480 ? 0.55 : 1) + 14;
      if (side === "above") y = v.y - offAbove + rise;
      if (side === "right") {
        x0 = rightX;
        // 少し下げて、すぐ上にある別の光の名前と行が並ばないようにする
        y = v.y + v.size * 0.18 + rise;
      }
      // 光の上でも読めるよう、白に寄せた色と濃い影で描く
      ctx.fillStyle = rgba(mix(v.def.color, INK_TEXT, 0.65), 1);
      ctx.shadowColor = "rgba(5,6,15,0.95)";
      ctx.shadowBlur = 14;
      ctx.globalAlpha = a;
      ctx.fillText(text, x0, y);
      ctx.fillText(text, x0, y);
      // いくつかある表情のうち、いまどれか。灯っている点だけが光る
      for (let i = 0; i < dots; i++) {
        const on = i === take;
        ctx.globalAlpha = a * (on ? 1 : 0.3);
        ctx.shadowColor = on ? rgba(v.def.color, 0.9) : "rgba(5,6,15,0.95)";
        ctx.shadowBlur = on ? 6 : 14;
        ctx.beginPath();
        ctx.arc(x0 + textW + 7 + i * gap, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
  }

  private makeVignette(): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    const g = c.getContext("2d")!;
    const grad = g.createRadialGradient(128, 128, 60, 128, 128, 182);
    grad.addColorStop(0, "rgba(3,4,12,0)");
    grad.addColorStop(1, "rgba(3,4,12,0.72)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    return c;
  }
}
