import { AudioEngine } from "./audio/engine";
import { Conductor } from "./audio/conductor";
import { PatternLayer, StemLayer, snapToColor, type Layer } from "./audio/layers";
import { pentaMidi } from "./audio/scale";
import { Channel, playVoice } from "./audio/voices";
import { DreamClient } from "./dream";
import { attachInput } from "./world/input";
import { Renderer } from "./world/renderer";
import type { ObjDef, WorldDef } from "./world/types";
import { Rng, clamp, type RGB } from "./util";

interface Manifest {
  roles: Record<string, { takes: { file: string }[] }>;
}

/** 人がもうやったことのある操作。やっていないものだけを案内する */
interface Did {
  vary: boolean;
  sleep: boolean;
  trail: boolean;
}

interface Saved {
  awake: Record<string, number>;
  did?: Partial<Did>;
  /** 見つけた響きあい */
  found?: string[];
  /** 操作の案内を、これまでに何回出したか（来るたびにではなく、通算で数える） */
  tips?: Record<string, number>;
}

/** 手が止まったときに出す、操作の案内 */
const TIPS: Record<string, string> = {
  more: "ほかの光も、起こしてみて",
  vary: "起きた光に指をおいて、すべらせてみて",
  hold: "長押しで、眠りに戻せます",
  space: "何もない場所も、なぞってみて",
  less: "眠らせると、ちがう夜になります",
  pairs: "ほかにも、響きあう光があります",
  keep: "この森は、リンクにすれば残せます",
};

const SPACE_COLOR: RGB = [214, 226, 255];
/** 1 つの光が持てるテイクの上限（その場で生成したものを含む） */
const MAX_TAKES = 9;

/** 世界ひとつぶんの進行役。音・絵・操作をつなぐ。 */
export class ElunaApp {
  readonly engine = new AudioEngine();
  readonly renderer: Renderer;
  readonly layers = new Map<string, Layer>();
  conductor!: Conductor;
  onHint: (text: string, seconds?: number) => void = () => {};
  onAutoChange: (on: boolean) => void = () => {};
  private readonly rng = new Rng((Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0);
  private readonly defs = new Map<string, ObjDef>();
  private readonly touch = new Map<string, Channel>();
  private space!: Channel;
  private entered = false;
  private lastString = -1;
  private lastTrailNote = 0;
  private readonly told = new Set<string>();
  private autoOn = false;
  private autoTimer: number | undefined;
  private autoPhase = 0;
  private idleTimer: number | undefined;
  private stems: StemLayer[] = [];
  private readonly dreamer = new DreamClient();
  /** この時刻までは案内の言葉を出さない（再開やリセットで光がまとめて動くあいだ） */
  private silentUntil = 0;
  private lastTouch = 0;
  private beckonTick = 0;
  private hoverId: string | null = null;
  /** いま出ている言葉が消える時刻 */
  private hintUntil = 0;
  /** 物語の言葉（現れた・満ちた・響きあい・おかえりなさい）の順番待ち。互いに上書きしない */
  private stories: { text: string; seconds: number; ok?: () => boolean; shown?: () => void }[] = [];
  private storyUntil = 0;
  private storyTimer: number | undefined;
  /** 最後に操作の案内を出した時刻。手を止めた 1 回につき、案内は 1 つ */
  private tipAt = 0;
  /** あそびかたを開いているあいだ true。読んでいる裏では案内を出さない */
  private reading = false;
  /** これまでに同時に起きた光の数の最大 */
  private maxAwake = 0;
  /** この時刻までは操作の案内を出さない（あそびかたを読み終えた直後など） */
  private tipQuietUntil = 0;
  /** おまかせを入れた時点で、まだ姿を見せていなかった光 */
  private autoHidden: string[] = [];
  private tipTimer: number | undefined;
  private readonly tips = new Map<string, { count: number; at: number }>();
  private did: Did = { vary: false, sleep: false, trail: false };
  private readonly found = new Set<string>();
  private lastAwakenAt = 0;
  /** 人が直前に起こした光（響きあいの判定に使う） */
  private lastHuman: { id: string; at: number } | null = null;
  private lastTap: { id: string; at: number } | null = null;
  /** 何もない場所からなぞって、いま横切っている光 */
  private crossing: string | null = null;
  private crossingAt = 0;
  private fullAt = 0;
  private sleptSinceFull = false;
  /** おまかせを入れる前の森。切ったらここへ戻す */
  private autoSnapshot: Record<string, number> | null = null;
  private restoring: Record<string, number> | null = null;
  private autoTouched = false;
  private autoWarmup = 0;
  /** 届いた森にいるあいだは、自分で光を動かすまで保存しない */
  private guest = false;
  /** 自分の森がある人が届いた森にいる。何をしても、自分の森は書き換えない */
  private keepOwn = false;
  private keepTold = false;
  /** 届いた森（自分の森は別にある）で、光を動かした回数 */
  private guestMoves = 0;
  /** 再開で光が順に起きているあいだの、戻す先の森。途中の欠けた森を保存しないために使う */
  private entering: Record<string, number> | null = null;
  /** 入口の一言（ふれてみて）が出ているあいだ true。最初の光が起きたら、すぐ引っこめる */
  private inviting = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly world: WorldDef,
  ) {
    this.renderer = new Renderer(canvas, world, (id) => this.layers.get(id)?.channel.meter.read() ?? 0);
  }

  // ---------- 準備 ----------

  async load(onProgress: (done: number, total: number) => void): Promise<void> {
    const base = `${import.meta.env.BASE_URL}audio/${this.world.id}/`;
    let manifest: Manifest = { roles: {} };
    try {
      const res = await fetch(base + "manifest.json");
      if (res.ok) manifest = (await res.json()) as Manifest;
    } catch {
      /* 音素材がまだない場合は合成の層だけで動かす */
    }

    const stems: StemLayer[] = [];
    for (const def of this.world.objects) {
      const opts = { pan: (def.land.x - 0.5) * 1.3, gain: def.gain, reverb: def.reverb, delay: def.delay, lowCut: def.lowCut };
      let layer: Layer;
      if (def.kind === "stem") {
        const takes = manifest.roles[def.id]?.takes ?? [];
        if (!takes.length) {
          console.warn(`[eluna] ${def.id}: 音素材がありません。この光は置きません`);
          this.renderer.visuals.delete(def.id);
          continue;
        }
        const stem = new StemLayer(
          this.engine,
          def.id,
          takes.map((t) => base + t.file),
          opts,
          this.rng,
        );
        stems.push(stem);
        layer = stem;
      } else {
        layer = new PatternLayer(this.engine, def.id, def.pattern!, def.voice, opts, this.rng);
      }
      this.defs.set(def.id, def);
      this.layers.set(def.id, layer);
      this.touch.set(
        def.id,
        new Channel(this.engine, this.engine.synthBus, { pan: opts.pan, gain: 0.9, reverb: 0.65, delay: 0.25 }),
      );
    }
    this.space = new Channel(this.engine, this.engine.synthBus, { gain: 0.9, reverb: 0.75, delay: 0.4 });
    this.conductor = new Conductor(this.engine, [...this.layers.values()], this.rng);

    const total = this.renderer.imageCount + stems.length;
    let done = 0;
    const tick = () => onProgress(++done, total);
    await Promise.all([
      this.renderer.loadImages(tick),
      // 最初は各光のテイクを 1 つずつ。残りは入ったあとで裏で読む
      ...stems.map((s) =>
        s
          .load(this.rng.int(0, s.takeCount - 1))
          .catch((err) => console.warn(`[eluna] ${s.id}`, err))
          .then(tick),
      ),
    ]);
    this.renderer.start();
    this.stems = stems;
  }

  hasSaved(): boolean {
    return Object.keys(this.readSaved().awake).length > 0;
  }

  /** 保存してある自分の森。 */
  savedForest(): Record<string, number> {
    return this.readSaved().awake;
  }

  /** 見つけた響きあいの言葉。まだの組は null（あそびかたに並べる）。 */
  resonances(): (string | null)[] {
    return (this.world.resonances ?? []).map((r) => (this.found.has([...r.ids].sort().join("+")) ? r.text : null));
  }

  /**
   * あそびかたを開いているあいだは、操作の案内を止める。
   * 閉じたあともしばらくは出さない（いま読んだばかりのことを、すぐ繰り返さない）。
   */
  setReading(on: boolean): void {
    this.reading = on;
    if (on) return;
    this.lastTouch = performance.now();
    this.tipQuietUntil = this.lastTouch + 20000;
  }

  /**
   * 世界に入る。ここで初めて音が出る（ユーザーの操作のなかで呼ぶこと）。
   * from: "new" = 眠った森から / "saved" = 前回のつづき / 光と表情の組 = 届いた森
   */
  async enter(from: "new" | "saved" | Record<string, number> = "new"): Promise<void> {
    if (this.entered) return;
    this.entered = true;
    await this.engine.resume();
    this.engine.fadeTo(0.95, 3);
    this.conductor.start();
    this.renderer.unveil();

    const saved = this.readSaved();
    this.did = { ...this.did, ...saved.did };
    for (const key of saved.found ?? []) this.found.add(key);
    for (const [key, count] of Object.entries(saved.tips ?? {})) this.tips.set(key, { count, at: -Infinity });

    const touched = () => {
      this.lastTouch = performance.now();
    };
    attachInput(this.canvas, {
      hit: (x, y) => this.renderer.hit(x, y),
      isAwake: (id) => this.isAwake(id),
      tapObject: (id) => (touched(), this.tapObject(id)),
      tapSpace: (x, y) => (touched(), this.tapSpace(x, y)),
      swipeObject: (id, vx, vy) => (touched(), this.swipeObject(id, vx, vy)),
      holdProgress: (id, p) => this.renderer.setHold(id, p),
      holdComplete: (id) => (touched(), this.holdObject(id)),
      trail: (x, y, speed, target) => (touched(), this.trail(x, y, speed, target)),
      flick: (x, y, vx, vy) => (touched(), this.flick(x, y, vx, vy)),
      hover: (id) => this.hover(id),
    });
    touched();

    const state = from === "new" ? {} : from === "saved" ? saved.awake : from;
    const list = Object.entries(state).filter(([id]) => this.layers.has(id));
    if (list.length) {
      this.guest = from !== "saved";
      this.keepOwn = this.guest && Object.keys(saved.awake).length > 0;
      if (from === "saved") this.entering = saved.awake;
      this.maxAwake = Object.keys(saved.awake).length;
      // 光が順に起きるあいだ、操作の説明は出さない
      const done = 900 + list.length * 700 + 400;
      this.silentUntil = performance.now() + done;
      list.forEach(([id, take], i) =>
        window.setTimeout(
          () => this.awaken(id, clamp(take, 0, this.layers.get(id)!.takeCount - 1), true),
          900 + i * 700,
        ),
      );
      window.setTimeout(() => {
        this.story(this.guest ? "届いた森です。ここから、どうぞ" : "おかえりなさい。森は、あの夜のまま", 6);
        if (this.awakeIds().length === this.layers.size) {
          this.told.add("full");
          this.fullAt = performance.now();
        }
        if (this.entering) {
          this.entering = null;
          this.save();
        }
      }, done);
    } else {
      window.setTimeout(() => {
        if (this.awakeIds().length === 0) {
          this.hint("眠っている光に、ふれてみて", 9);
          this.inviting = true;
        }
      }, 3200);
    }
    this.idleTimer = window.setInterval(() => this.beckon(), 6500);
    this.tipTimer = window.setInterval(() => this.tipTick(), 1000);
    // 生成サーバーは任意。モデルの読み込みに時間がかかるので、見つかるまでときどき探す
    const waits = [15000, 30000, 60000, 120000];
    const probe = () => {
      void this.dreamer.probe().then((ok) => {
        const wait = waits.shift();
        if (!ok && wait) window.setTimeout(probe, wait);
      });
    };
    // 探すのは開発時か、?dream を付けて明示したときだけ。公開した場所から、訪れた人の端末を探しに行かない
    if (import.meta.env.DEV || new URLSearchParams(location.search).has("dream")) probe();

    // 残りのテイクを 1 つずつ読み込む
    const queue: [StemLayer, number][] = [];
    for (const s of this.stems) for (let t = 0; t < s.takeCount; t++) queue.push([s, t]);
    const next = () => {
      const job = queue.shift();
      if (!job) return;
      job[0]
        .fetchTake(job[1])
        .catch(() => {})
        .then(() => window.setTimeout(next, 150));
    };
    window.setTimeout(next, 2500);
  }

  // ---------- 状態 ----------

  isAwake(id: string): boolean {
    return this.layers.get(id)?.active ?? false;
  }

  awakeIds(): string[] {
    return [...this.layers.values()].filter((l) => l.active).map((l) => l.id);
  }

  /** 光を目覚めさせ、その音を重ねる。 */
  awaken(id: string, take?: number, quiet = false): void {
    const layer = this.layers.get(id);
    if (!layer || layer.active) return;
    if (!this.renderer.isRevealed(id)) this.renderer.reveal(id);
    layer.start(take ?? (layer instanceof StemLayer ? layer.pickTake() : this.rng.int(0, layer.takeCount - 1)));
    this.renderer.setAwake(id, true);
    this.renderer.bloom(id);
    this.renderer.label(id);
    this.sing(id, quiet ? 0.45 : 0.85);
    this.changed();
  }

  /** 光を眠りに戻す。 */
  sleep(id: string): void {
    const layer = this.layers.get(id);
    if (!layer || !layer.active) return;
    layer.stop();
    this.renderer.setAwake(id, false);
    this.renderer.fall(id);
    const def = this.defs.get(id)!;
    const t = this.engine.now;
    const top = clamp(def.register[0] + 6, 8, 20);
    playVoice(this.engine, this.touch.get(id)!.input, "glass", pentaMidi(top), t, 0.4);
    playVoice(this.engine, this.touch.get(id)!.input, "glass", pentaMidi(top - 2), t + 0.22, 0.32);
    this.changed();
  }

  /** いま起きている光と、その表情。 */
  forest(): Record<string, number> {
    const awake: Record<string, number> = {};
    for (const l of this.layers.values()) if (l.active) awake[l.id] = l.take;
    return awake;
  }

  /** 言葉をひとつ出す。 */
  hint(text: string, seconds = 6): void {
    this.hintUntil = performance.now() + seconds * 1000;
    this.onHint(text, seconds);
  }

  /**
   * 物語の言葉をひとつ出す。先に出ている物語の言葉があれば、それが読まれるのを待ってから出す。
   * ok が false を返すようになった言葉（もう当てはまらない言葉）は、出さずに飛ばす。
   */
  private story(text: string, seconds = 6, ok?: () => boolean, shown?: () => void): void {
    this.stories.push({ text, seconds, ok, shown });
    if (performance.now() >= this.storyUntil) this.nextStory();
  }

  private nextStory(): void {
    window.clearTimeout(this.storyTimer);
    let s = this.stories.shift();
    while (s && s.ok && !s.ok()) s = this.stories.shift();
    if (!s) return;
    this.hint(s.text, s.seconds);
    s.shown?.();
    const wait = s.seconds * 1000 + 400;
    this.storyUntil = performance.now() + wait;
    this.storyTimer = window.setTimeout(() => this.nextStory(), wait);
  }

  /** 順番待ちの言葉を捨てる（すべて眠らせる・おまかせなど、場面が変わるとき）。 */
  private dropStories(): void {
    window.clearTimeout(this.storyTimer);
    this.stories = [];
    this.storyUntil = 0;
  }

  /**
   * 光の表情を変える（別のテイク・別の音型へ）。
   * dir を渡すと前（+1）か後ろ（-1）へ順に送る。渡さなければ、いまと違うどれかへ。
   */
  vary(id: string, dir?: number): void {
    const layer = this.layers.get(id);
    if (!layer || !layer.active) return;
    const to = dir && layer.takeCount > 1 ? (layer.take + dir + layer.takeCount) % layer.takeCount : undefined;
    const take = layer.vary(to);
    this.renderer.swirl(id);
    this.renderer.label(id, take, layer.takeCount);
    this.whoosh(this.defs.get(id)!);
    this.sing(id, 0.5);
    this.save();
    if (layer instanceof StemLayer) void this.dream(layer);
  }

  /**
   * 生成サーバーが動いていれば、この光の新しいテイクをその場で作ってもらう。
   * できあがったら表情がひとつ増える。選んだ表情を勝手に変えないよう、自動では切り替えない。
   */
  private async dream(layer: StemLayer): Promise<void> {
    const id = layer.id;
    if (!this.dreamer.available || this.dreamer.busy || layer.takeCount >= MAX_TAKES) return;
    this.renderer.setDreaming(id, true);
    const url = await this.dreamer.dream(this.world.id, id);
    this.renderer.setDreaming(id, false);
    if (!url) return;
    const take = layer.addTake(url);
    try {
      await layer.fetchTake(take);
    } catch {
      return;
    }
    if (!layer.active) return;
    // 名前の横の点がひとつ増えたことを見せる。増えた表情は列の最後にある
    this.renderer.label(id, layer.take, layer.takeCount);
    if (!this.autoOn) this.tell("dream", "新しい表情が、ひとつ増えました");
  }

  /** すべて眠らせる。 */
  reset(): void {
    this.setAuto(false, false);
    const awake = this.awakeIds();
    if (!awake.length) return;
    if (!this.keepOwn) this.guest = false;
    this.lastHuman = null;
    this.dropStories();
    this.silentUntil = performance.now() + awake.length * 160 + 400;
    awake.forEach((id, i) => window.setTimeout(() => this.sleep(id), i * 160));
    this.hint("すべての光が、眠りました", 5);
  }

  /** マウスが光に重なったら、触れられることを知らせる（タッチでは呼ばれない）。 */
  private hover(id: string | null): void {
    if (id === this.hoverId) return;
    this.hoverId = id;
    this.canvas.style.cursor = id ? "pointer" : "default";
    this.renderer.setHover(id);
  }

  // ---------- 操作への応答 ----------

  /**
   * 人が森に手を入れた。おまかせ中なら、切ったあともいまの森を残す。
   * 届いた森は、自分の森がまだない人には、ここで自分の森になる。
   * 自分の森がある人の森は書き換えず、そのことを一度だけ伝える。
   */
  private mine(): void {
    if (this.autoOn) this.autoTouched = true;
    if (!this.guest) return;
    if (!this.keepOwn) {
      this.guest = false;
      return;
    }
    this.guestMoves++;
    if (!this.keepTold) {
      this.keepTold = true;
      this.story("あなたの森は、そのまま残っています", 5);
    }
  }

  private tapObject(id: string): void {
    const now = performance.now();
    if (!this.isAwake(id)) {
      this.mine();
      if (this.inviting) {
        this.inviting = false;
        this.hintUntil = 0;
        this.onHint("", 0);
      }
      this.awaken(id);
      this.lastAwakenAt = now;
      this.resonate(id, now);
      this.lastHuman = { id, at: now };
      return;
    }
    // 起きている光に続けてふれるのは、消そうとしている合図として、すぐ眠らせ方を伝える
    if (this.lastTap?.id === id && now - this.lastTap.at < 2500 && !this.did.sleep && !this.autoOn) this.tip("hold");
    this.lastTap = { id, at: now };
    this.sing(id, 0.8);
    this.renderer.pulse(id, 0.7);
  }

  /** 起きている光の上から指をすべらせた。向きで表情を前後に送る。 */
  private swipeObject(id: string, vx: number, vy: number): void {
    this.mine();
    this.did.vary = true;
    const dir = Math.abs(vx) >= Math.abs(vy) ? (vx >= 0 ? 1 : -1) : vy < 0 ? 1 : -1;
    this.vary(id, dir);
  }

  private holdObject(id: string): void {
    this.mine();
    this.did.sleep = true;
    this.sleptSinceFull = true;
    this.sleep(id);
  }

  /**
   * 響きあい: 相性のよい 2 つを続けて起こすと（あいだに別の光を起こさなければ）、
   * 先に起きていた光が呼び、いま起こした光が応える。
   * 光と音は毎回。言葉を出すのは組ごとに初めてのときだけ。
   */
  private resonate(id: string, now: number): void {
    const prev = this.lastHuman;
    // 時間の制限は置かない。ひとつ起こして、しばらく聴いてから次を起こす人にも起きるように
    if (this.autoOn || !prev || prev.id === id || !this.isAwake(prev.id)) return;
    const pair = this.world.resonances?.find((r) => r.ids.includes(id) && r.ids.includes(prev.id));
    if (!pair) return;
    const first = prev.id;
    const key = [...pair.ids].sort().join("+");
    const alive = () => !this.autoOn && this.isAwake(first) && this.isAwake(id);
    const answer = (strength: number, vel: number) => {
      if (!alive()) return;
      this.renderer.pulse(first, strength);
      if (vel) this.sing(first, vel);
      this.thread(first, id, 420);
      window.setTimeout(() => {
        if (!alive()) return;
        this.renderer.pulse(id, strength);
        if (vel) this.sing(id, vel);
      }, 450);
    };
    // 光と音は、起こしてすぐ
    window.setTimeout(() => answer(1, 0.6), 1200);
    if (this.found.has(key)) return;
    // 言葉は初めてのときだけ。ほかの物語の言葉が出ていれば、それが読まれるのを待つ
    const at = now + 1200;
    window.setTimeout(() => {
      if (this.found.has(key)) return;
      this.story(pair.text, 6, () => alive() && !this.found.has(key), () => {
        this.found.add(key);
        this.save();
        // 待たされたときは、どの 2 つの話かが分かるよう、もう一度そっと光らせる
        if (performance.now() - at > 1500) answer(0.6, 0);
      });
    }, 1200);
  }

  /** 2 つの光のあいだに、光の粒を走らせる。誰と誰が呼びあったのかを、言葉なしで伝える。 */
  private thread(from: string, to: string, ms: number): void {
    const a = this.renderer.position(from);
    const b = this.renderer.position(to);
    const color = this.defs.get(from)?.color ?? SPACE_COLOR;
    const n = 14;
    // まっすぐではなく、少し上へふくらむ弧で
    const lift = Math.min(60, Math.hypot(b.x - a.x, b.y - a.y) * 0.12);
    for (let i = 1; i < n; i++) {
      const k = i / n;
      window.setTimeout(
        () =>
          this.renderer.trailDot(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k - Math.sin(k * Math.PI) * lift, color),
        k * ms,
      );
    }
  }

  /** その光の声で音を鳴らす。 */
  private sing(id: string, vel: number): void {
    const def = this.defs.get(id);
    const ch = this.touch.get(id);
    if (!def || !ch) return;
    const [lo, hi] = def.register;
    const t = this.engine.now;
    const idx = this.conductor.pickNote(lo, hi);
    if (def.proc === "fireflies") {
      // 蛍: 小さな音が 3 つ舞う
      for (let i = 0; i < 3; i++) {
        const n = clamp(idx + [0, 2, 1][i] * (this.rng.chance(0.5) ? 1 : -1), lo, hi);
        playVoice(this.engine, ch.input, def.voice, pentaMidi(n), t + i * 0.1, vel * (0.8 - i * 0.15));
      }
    } else if (def.voice === "drop") {
      playVoice(this.engine, ch.input, "drop", pentaMidi(idx), t, vel);
      playVoice(this.engine, ch.input, "drop", pentaMidi(clamp(idx - 2, lo, hi)), t + 0.19, vel * 0.55);
    } else {
      playVoice(this.engine, ch.input, def.voice, pentaMidi(idx), t, vel);
    }
  }

  private tapSpace(x: number, y: number): void {
    const { width: w, height: h } = this.renderer;
    const sky = y < h * 0.45;
    const idx = snapToColor(Math.round(10 + (1 - y / h) * 13), this.conductor.color);
    playVoice(this.engine, this.space.input, sky ? "bell" : "harp", pentaMidi(idx), this.engine.now, 0.6, (x / w - 0.5) * 1.4);
    this.renderer.ripple(x, y, SPACE_COLOR, Math.min(w, h) * 0.09, 1.2);
  }

  /** なぞる: 光の軌跡。何もない場所では見えない弦を弾くように鳴る。 */
  private trail(x: number, y: number, speed: number, target: string | null): void {
    const def = target ? this.defs.get(target) : undefined;
    this.renderer.trailDot(x, y, def ? def.color : SPACE_COLOR);
    if (target) return;
    const now = performance.now();
    if (!this.did.trail) {
      this.did.trail = true;
      this.save();
    }
    // 何もない場所からなぞって起きている光を横切ったら、その光が応える（表情は変えない）
    if (now - this.crossingAt > 300) this.crossing = null;
    this.crossingAt = now;
    const over = this.renderer.hit(x, y);
    if (over !== this.crossing) {
      this.crossing = over;
      if (over && this.isAwake(over)) {
        this.sing(over, 0.45);
        this.renderer.pulse(over, 0.4);
      }
    }
    const { width: w, height: h } = this.renderer;
    const string = Math.floor((1 - y / h) * 18) + Math.floor((x / w) * 3);
    if (string === this.lastString || now - this.lastTrailNote < 55) return;
    this.lastString = string;
    this.lastTrailNote = now;
    const vel = clamp(0.3 + speed / 2600, 0.3, 0.75);
    playVoice(this.engine, this.space.input, "harp", pentaMidi(8 + string), this.engine.now, vel, (x / w - 0.5) * 1.4);
  }

  /** はじく: 流れ星が音階を駆ける。 */
  private flick(x: number, y: number, vx: number, vy: number): void {
    const { width: w, height: h } = this.renderer;
    const sp = Math.hypot(vx, vy);
    const k = clamp(sp, 700, 1600) / sp;
    this.renderer.comet(x, y, vx * k, vy * k);
    const up = vy < 0 ? 1 : -1;
    const start = clamp(Math.round(12 + (1 - y / h) * 8), 10, 20);
    const t0 = this.engine.now;
    const gap = this.conductor.stepDur / 2;
    const n = clamp(Math.round(sp / 260), 4, 8);
    for (let i = 0; i < n; i++) {
      const idx = clamp(start + up * i, 8, 27);
      const pan = clamp((x + vx * 0.25 * (i / n)) / w - 0.5, -0.5, 0.5) * 1.6;
      playVoice(this.engine, this.space.input, "bell", pentaMidi(idx), t0 + i * gap, 0.55 - i * 0.04, pan);
    }
  }

  /** 表情が変わるときの、風が抜けるような音。 */
  private whoosh(def: ObjDef): void {
    const ctx = this.engine.ctx;
    const t = this.engine.now;
    const n = ctx.createBufferSource();
    n.buffer = this.engine.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(380, t);
    bp.frequency.exponentialRampToValueAtTime(3400, t + 0.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.07, t + 0.18);
    g.gain.setTargetAtTime(0, t + 0.3, 0.16);
    n.connect(bp).connect(g).connect(this.touch.get(def.id)!.input);
    n.start(t, Math.random());
    n.stop(t + 1.4);
  }

  // ---------- 世界の変化 ----------

  private changed(): void {
    const awake = this.awakeIds();
    const total = this.layers.size;
    const silent = performance.now() < this.silentUntil;
    this.renderer.energyTarget = awake.length / total;
    this.maxAwake = Math.max(this.maxAwake, awake.length);

    // 音が重なると、隠れていたものが姿を現す
    for (const def of this.defs.values()) {
      if (!def.revealAt || this.renderer.isRevealed(def.id)) continue;
      const others = awake.filter((id) => id !== def.id).length;
      if (others >= def.revealAt) {
        this.renderer.reveal(def.id);
        const t = this.engine.now + 0.5;
        [12, 14, 15, 17].forEach((idx, i) =>
          playVoice(this.engine, this.touch.get(def.id)!.input, "glass", pentaMidi(idx), t + i * 0.16, 0.45),
        );
        // おまかせは聴くための時間なので、「ふれてみて」とは言わない
        if (!silent && !this.autoOn) {
          this.story(`${def.name}が現れました。ふれてみて`, 6, () => !this.autoOn && !this.isAwake(def.id));
        }
      }
    }

    // 操作の案内はここでは出さない（手が止まったときに tipTick が出す）
    if (!this.autoOn && !silent && awake.length === total && !this.told.has("full")) {
      this.told.add("full");
      this.story("森が、満ちました", 7, () => !this.autoOn && this.awakeIds().length === this.layers.size);
      this.fullAt = performance.now();
      this.sleptSinceFull = false;
    }
    this.save();
  }

  private tell(key: string, text: string): void {
    if (this.told.has(key)) return;
    this.told.add(key);
    this.hint(text, 7);
  }

  /** 操作の案内をひとつ出す。同じ案内は通算 2 回まで、あいだを 45 秒以上あける。 */
  private tip(key: string, max = 2): boolean {
    const now = performance.now();
    const seen = this.tips.get(key);
    if (seen && (seen.count >= max || now - seen.at < 45000)) return false;
    this.tips.set(key, { count: (seen?.count ?? 0) + 1, at: now });
    this.tipAt = now;
    this.hint(TIPS[key], 7);
    this.save();
    return true;
  }

  /**
   * 1 秒ごとに呼ばれる。手が止まっていて、言葉が出ていないときに、
   * まだやっていない操作をひとつだけ案内する。
   * 手が止まるのは、迷っているときだけではない（聴いているときも止まる）。
   * だから案内は、手を止めた 1 回につき 1 つだけ。次にふれて、また止まったときに次を出す。
   */
  private tipTick(): void {
    const now = performance.now();
    if (this.autoOn || this.reading || now < this.silentUntil || now < this.storyUntil || now < this.tipQuietUntil) return;
    if (now < this.hintUntil + 5000 || now - this.lastTouch < 3500 || this.tipAt > this.lastTouch) return;
    const n = this.awakeIds().length;
    if (n === this.layers.size && this.fullAt) {
      // 満ちた直後は、聴く時間。しばらく何も言わない
      if (now - this.fullAt < 25000) return;
      // 満ちたあとには「引く」遊びがあることを、一度だけ伝える
      if (!this.sleptSinceFull && this.tip("less", 1)) return;
    }
    // 届いた森で作ったものは、閉じると残らない。残し方を一度だけ伝える。
    // 聴きはじめたところでは早いので、いくつか動かして自分の形になってから
    if (this.guest && this.keepOwn && this.keepTold && this.guestMoves >= 3 && this.tip("keep", 1)) return;
    // 自分で 1 つまで減らした人には言わない（減らしたのは、選んだ結果）
    if (n === 1 && this.maxAwake < 2 && now - this.lastAwakenAt > 6000 && this.tip("more", 1)) return;
    if (n >= 3 && !this.did.vary && this.tip("vary")) return;
    if (n >= 4 && !this.did.sleep && this.tip("hold")) return;
    if (n >= 5 && !this.did.trail && this.tip("space")) return;
    // 響きあいをひとつ見つけた人に、ほかにもあることを一度だけ
    const pairs = this.world.resonances?.length ?? 0;
    if (n >= 2 && this.found.size >= 1 && this.found.size < pairs) this.tip("pairs", 1);
  }

  /**
   * 眠っている光が、ときどき誘うように瞬く。
   * まだ何も起きていなければ毎回、いくつか起きたあとは手が止まっているときだけ、間をあけて。
   */
  private beckon(): void {
    if (this.autoOn) return;
    this.beckonTick++;
    if (this.awakeIds().length > 0) {
      if (this.beckonTick % 2 || performance.now() - this.lastTouch < 12000) return;
    }
    let sleeping = [...this.layers.keys()].filter((id) => this.renderer.isRevealed(id) && !this.isAwake(id));
    if (!sleeping.length) return;
    // まだ何も起きていないうちは、土台になる音（月・大樹）へ先に目を向けてもらう
    if (this.awakeIds().length === 0 && this.beckonTick <= 2) {
      const base = sleeping.filter((id) => id === "moon" || id === "tree");
      if (base.length) sleeping = base;
    }
    const p = this.renderer.position(this.rng.pick(sleeping));
    this.renderer.ripple(p.x, p.y, SPACE_COLOR, p.size * 0.36, 2.2);
  }

  // ---------- おまかせ ----------

  get auto(): boolean {
    return this.autoOn;
  }

  /**
   * 世界が自分で奏でる。光がひとりでに目覚め、表情を変え、眠っていく。
   * おまかせは「聴くための時間」。切ると、入れる前の自分の森へ戻る
   * （おまかせ中に自分で光を動かしたときと、何もない森から始めたときは、いまの森がそのまま残る）。
   */
  setAuto(on: boolean, restore = true): void {
    if (on === this.autoOn) return;
    window.clearTimeout(this.autoTimer);
    if (on) {
      // 戻している途中で入れ直されたら、戻し先はそのまま引き継ぐ
      this.autoSnapshot = this.restoring ?? this.forest();
      this.restoring = null;
      this.autoTouched = false;
      this.autoHidden = [...this.defs.values()].filter((d) => d.revealAt && !this.renderer.isRevealed(d.id)).map((d) => d.id);
      this.autoWarmup = Math.max(0, 3 - this.awakeIds().length);
      this.autoOn = true;
      this.onAutoChange(true);
      this.dropStories();
      this.hint("森が、ひとりでに奏ではじめます", 6);
      this.silentUntil = 0;
      this.autoStep();
      return;
    }
    this.autoOn = false;
    this.onAutoChange(false);
    const snap = this.autoSnapshot ?? {};
    this.autoSnapshot = null;
    if (!restore) return;
    if (!Object.keys(snap).length || this.autoTouched) {
      this.save();
      this.hint("ここから、つづきをどうぞ", 5);
      return;
    }
    const steps: (() => void)[] = [];
    for (const layer of this.layers.values()) {
      const id = layer.id;
      const take = snap[id];
      if (take === undefined) {
        if (layer.active) steps.push(() => this.sleep(id));
      } else if (!layer.active) {
        steps.push(() => this.awaken(id, take, true));
      } else if (layer.take !== take) {
        steps.push(() => {
          layer.vary(take);
          this.renderer.swirl(id);
        });
      }
    }
    if (!steps.length) {
      this.concealAutoRevealed();
      this.hint("ここから、つづきをどうぞ", 5);
      return;
    }
    this.restoring = snap;
    this.silentUntil = performance.now() + steps.length * 160 + 400;
    steps.forEach((step, i) =>
      window.setTimeout(() => {
        if (this.restoring === snap) step();
      }, i * 160),
    );
    window.setTimeout(
      () => {
        if (this.restoring !== snap) return;
        this.restoring = null;
        this.concealAutoRevealed();
        this.save();
      },
      steps.length * 160 + 50,
    );
    this.hint("もとの森に、戻りました", 5);
  }

  /**
   * おまかせのあいだに姿を見せた光のうち、戻した森では条件に届かないものを、もう一度隠す。
   * その人が自分で光を重ねたときに、言葉つきで現れるように。
   */
  private concealAutoRevealed(): void {
    const awake = this.awakeIds();
    for (const id of this.autoHidden) {
      const def = this.defs.get(id);
      if (!def?.revealAt || !this.renderer.isRevealed(id) || this.isAwake(id)) continue;
      if (awake.filter((other) => other !== id).length < def.revealAt) this.renderer.conceal(id);
    }
    this.autoHidden = [];
  }

  private autoStep(): void {
    if (!this.autoOn) return;
    const rng = this.rng;
    const awake = this.awakeIds();
    const all = [...this.layers.keys()];
    const sleeping = all.filter((id) => !this.isAwake(id));
    // 重なる数は波のように満ち引きする
    this.autoPhase += rng.range(0.25, 0.5);
    const target = Math.round(clamp(5.5 + 3.2 * Math.sin(this.autoPhase), 2, all.length - 1));

    if (this.autoWarmup > 0 && sleeping.length) {
      // 始まりは速く: 土台・旋律・拍の順に 3 つそろえて、どんな音楽になるかを先に聴かせる
      const groups = [["moon", "tree"], ["flower", "wind", "crystal"], ["mushroom", "stone"]];
      const want = (groups[Math.min(awake.length, 2)] ?? []).filter((id) => sleeping.includes(id));
      this.awaken(rng.pick(want.length ? want : sleeping), undefined, true);
      this.autoWarmup--;
      this.autoTimer = window.setTimeout(() => this.autoStep(), rng.range(2500, 4000));
      return;
    }

    if (awake.length < target && sleeping.length) {
      // 土台になる音を先に起こす
      const base = sleeping.filter((id) => id === "moon" || id === "tree");
      this.awaken(base.length && awake.length < 2 ? rng.pick(base) : rng.pick(sleeping), undefined, true);
    } else if (awake.length > target || (awake.length > 3 && rng.chance(0.25))) {
      this.sleep(rng.pick(awake));
    } else if (awake.length) {
      this.vary(rng.pick(awake));
    }

    // ときどき光が自分で歌う
    const singers = this.awakeIds();
    if (singers.length && rng.chance(0.7)) {
      const id = rng.pick(singers);
      const count = rng.int(1, 3);
      for (let i = 0; i < count; i++) {
        window.setTimeout(
          () => {
            if (!this.autoOn || !this.isAwake(id)) return;
            this.sing(id, 0.5);
            this.renderer.pulse(id, 0.5);
          },
          rng.range(2000, 7000) + i * rng.range(400, 1200),
        );
      }
    }
    this.autoTimer = window.setTimeout(() => this.autoStep(), rng.range(7000, 15000));
  }

  // ---------- 保存 ----------

  private get key(): string {
    return `eluna:${this.world.id}`;
  }

  private save(): void {
    // 届いた森にいるあいだと、おまかせのあいだは、自分の森を書き換えない
    // 再開で光が順に起きているあいだも、途中の欠けた森ではなく、戻す先の森を保存する
    const awake = this.guest
      ? this.readSaved().awake
      : (this.autoOn && this.autoSnapshot) || this.restoring || this.entering || this.forest();
    const tips: Record<string, number> = {};
    for (const [key, seen] of this.tips) tips[key] = seen.count;
    const data: Saved = { awake, did: this.did, found: [...this.found], tips };
    try {
      localStorage.setItem(this.key, JSON.stringify(data));
    } catch {
      /* 保存できなくても遊べる */
    }
  }

  private readSaved(): Saved {
    try {
      const raw = localStorage.getItem(this.key);
      if (raw) {
        const data = JSON.parse(raw) as Saved;
        const awake: Record<string, number> = {};
        for (const [id, take] of Object.entries(data.awake ?? {})) {
          if (this.layers.has(id) && typeof take === "number") awake[id] = take;
        }
        const did: Partial<Did> = {};
        for (const k of ["vary", "sleep", "trail"] as const) if (data.did?.[k] === true) did[k] = true;
        const found = Array.isArray(data.found) ? data.found.filter((k) => typeof k === "string") : [];
        const tips: Record<string, number> = {};
        for (const [k, n] of Object.entries(data.tips ?? {})) if (k in TIPS && typeof n === "number") tips[k] = n;
        return { awake, did, found, tips };
      }
    } catch {
      /* 壊れた保存は無視する */
    }
    return { awake: {} };
  }

  dispose(): void {
    window.clearInterval(this.idleTimer);
    window.clearInterval(this.tipTimer);
    window.clearTimeout(this.autoTimer);
    window.clearTimeout(this.storyTimer);
    this.conductor.stop();
  }
}
