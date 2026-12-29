/** 指やマウスの動きを、世界への働きかけ（ふれる・なぞる・はじく・長押し）に読み替える。 */
export interface InputHandlers {
  hit(x: number, y: number): string | null;
  isAwake(id: string): boolean;
  tapObject(id: string, x: number, y: number): void;
  tapSpace(x: number, y: number): void;
  swipeObject(id: string, vx: number, vy: number): void;
  holdProgress(id: string, p: number): void;
  holdComplete(id: string): void;
  /** なぞっている最中。target は、光の上から始めた場合その光 */
  trail(x: number, y: number, speed: number, target: string | null): void;
  flick(x: number, y: number, vx: number, vy: number): void;
  /** マウスが（押さずに）重なっている光。タッチでは呼ばれない */
  hover?(id: string | null): void;
}

interface Pointer {
  x0: number;
  y0: number;
  t0: number;
  x: number;
  y: number;
  t: number;
  vx: number;
  vy: number;
  target: string | null;
  moved: boolean;
  held: boolean;
  holdable: boolean;
}

const MOVE_THRESHOLD = 12;
const HOLD_DELAY = 240;
const HOLD_TIME = 620;

export function attachInput(el: HTMLElement, h: InputHandlers): void {
  const pointers = new Map<number, Pointer>();
  let raf = 0;

  const watchHolds = () => {
    raf = 0;
    const now = performance.now();
    let pending = false;
    for (const p of pointers.values()) {
      if (!p.holdable || p.moved || p.held || !p.target) continue;
      const k = (now - p.t0 - HOLD_DELAY) / HOLD_TIME;
      if (k >= 1) {
        p.held = true;
        h.holdProgress(p.target, 0);
        h.holdComplete(p.target);
      } else {
        h.holdProgress(p.target, Math.max(0, k));
        pending = true;
      }
    }
    if (pending) raf = requestAnimationFrame(watchHolds);
  };

  el.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* 捕捉できなくても操作は続けられる */
    }
    const target = h.hit(e.clientX, e.clientY);
    const now = performance.now();
    pointers.set(e.pointerId, {
      x0: e.clientX,
      y0: e.clientY,
      t0: now,
      x: e.clientX,
      y: e.clientY,
      t: now,
      vx: 0,
      vy: 0,
      target,
      moved: false,
      held: false,
      holdable: !!target && h.isAwake(target),
    });
    if (!raf) raf = requestAnimationFrame(watchHolds);
  });

  el.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) {
      if (e.pointerType === "mouse") h.hover?.(h.hit(e.clientX, e.clientY));
      return;
    }
    const now = performance.now();
    const dt = Math.max(1, now - p.t);
    // 速度はならして持つ（px / 秒）
    const vx = ((e.clientX - p.x) / dt) * 1000;
    const vy = ((e.clientY - p.y) / dt) * 1000;
    p.vx += (vx - p.vx) * 0.5;
    p.vy += (vy - p.vy) * 0.5;
    p.x = e.clientX;
    p.y = e.clientY;
    p.t = now;
    if (!p.moved && Math.hypot(p.x - p.x0, p.y - p.y0) > MOVE_THRESHOLD) {
      p.moved = true;
      if (p.target && p.holdable && !p.held) h.holdProgress(p.target, 0);
    }
    if (p.moved && !p.held) h.trail(p.x, p.y, Math.hypot(p.vx, p.vy), p.target);
  });

  const finish = (e: PointerEvent, cancelled: boolean) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    pointers.delete(e.pointerId);
    if (p.target && p.holdable && !p.held) h.holdProgress(p.target, 0);
    if (cancelled || p.held) return;
    const dist = Math.hypot(p.x - p.x0, p.y - p.y0);
    if (!p.moved) {
      if (p.target) h.tapObject(p.target, p.x, p.y);
      else h.tapSpace(p.x, p.y);
      return;
    }
    // 指を離す直前に止まっていたら「はじいた」ことにしない
    const stale = performance.now() - p.t > 90;
    const speed = stale ? 0 : Math.hypot(p.vx, p.vy);
    if (p.target) {
      if (!h.isAwake(p.target)) h.tapObject(p.target, p.x0, p.y0);
      else if (dist > 34) h.swipeObject(p.target, p.vx, p.vy);
      else h.tapObject(p.target, p.x, p.y);
    } else if (speed > 650 && dist > 46) {
      h.flick(p.x, p.y, p.vx, p.vy);
    }
  };

  el.addEventListener("pointerup", (e) => finish(e, false));
  el.addEventListener("pointercancel", (e) => finish(e, true));
  el.addEventListener("pointerleave", () => h.hover?.(null));
  el.addEventListener("contextmenu", (e) => e.preventDefault());
}
