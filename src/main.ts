import { ElunaApp } from "./app";
import { LUNAR } from "./world/lunar";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const app = new ElunaApp($<HTMLCanvasElement>("world"), LUNAR);

// ---------- ヒント ----------
const hint = $("hint");
const hintText = $("hint-text");
let hintTimer: number | undefined;
app.onHint = (text, seconds = 6) => {
  window.clearTimeout(hintTimer);
  // 秒数 0 は「いま出ている言葉を引っこめる」
  if (seconds <= 0) {
    hint.classList.remove("show");
    return;
  }
  hintText.textContent = text;
  hint.classList.add("show");
  hintTimer = window.setTimeout(() => hint.classList.remove("show"), seconds * 1000);
};

// ---------- 読み込みと入口 ----------
const title = $("title");
// 紹介ページの「森をたずねる」から来た人には、名前と一文はもう見せたあと。
// ここは読み込みとボタンだけの「入口」にして、同じ看板を 2 度出さない
try {
  if (sessionStorage.getItem("eluna:from") === "teaser") title.classList.add("gate");
  sessionStorage.removeItem("eluna:from");
} catch {
  /* 使えなくても、ふつうのタイトルを出すだけ */
}
// 森のリンクで来た人が「eluna とは」で紹介ページへ行っても、届いた森を失わないよう、リンクを控える。
// 紹介ページのボタンが、それを持って戻ってくる（src/teaser.ts）
try {
  sessionStorage.removeItem("eluna:link");
} catch {
  /* 使えなくても、困らない */
}
document.querySelector<HTMLAnchorElement>("#title .about")?.addEventListener("click", () => {
  try {
    if (forestFromHash()) sessionStorage.setItem("eluna:link", location.hash);
  } catch {
    /* 使えなくても、ふつうの入口に戻るだけ */
  }
});
const startButtons = $("start-buttons");
const loading = $("loading");
type Forest = Record<string, number>;
let arrived: Forest | null = null;

/** 森のリンク（#f=moon1,tree0,…）から、光と表情の組を読む。 */
function forestFromHash(): Forest | null {
  const m = /^#f=([a-z0-9,]+)$/.exec(location.hash);
  if (!m) return null;
  const forest: Forest = {};
  for (const part of m[1].split(",")) {
    const item = /^([a-z]+)(\d)$/.exec(part);
    if (item && app.layers.has(item[1])) forest[item[1]] = Number(item[2]);
  }
  return Object.keys(forest).length ? forest : null;
}

function sameForest(a: Forest, b: Forest): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((id) => a[id] === b[id]);
}

app
  .load((done, total) => {
    $("loading-bar").style.width = `${Math.round((done / total) * 100)}%`;
  })
  .then(() => {
    loading.classList.add("hidden");
    startButtons.classList.remove("hidden");
    const resume = $("btn-resume");
    const start = $("btn-start");
    arrived = forestFromHash();
    // 自分でコピーしたリンクを開き直したときなど、自分の森と同じ内容なら、届いた森として扱わない
    if (arrived && sameForest(arrived, app.savedForest())) arrived = null;
    if (arrived) {
      // 森のリンクから来たときは、届いた森を主にする。もう 1 つは、自分の森があればそのつづき、なければ眠った森
      const guest = $("btn-arrived");
      guest.classList.remove("hidden");
      startButtons.prepend(guest);
      if (app.hasSaved()) {
        resume.classList.remove("hidden");
        start.classList.add("hidden");
      } else {
        start.classList.add("ghost");
      }
    } else if (app.hasSaved()) {
      // 前回の森があるときは「つづきから」を主にする。「はじめから」で入ると前回の森は上書きされるため
      resume.classList.remove("hidden", "ghost");
      start.classList.add("ghost");
      start.textContent = "はじめから";
      startButtons.prepend(resume);
    }
  })
  .catch((err) => {
    console.error(err);
    $("loading-text").textContent = "読み込めませんでした。開き直してください。";
  });

async function enter(from: "new" | "saved" | Forest): Promise<void> {
  await app.enter(from);
  title.classList.add("hidden");
  $("hud").classList.remove("hidden");
  // 森に入ったら、アドレス欄から森のリンクを外す（開き直したとき、また「届いた森」にならないように）
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
}
// 開いたままのタブで森のリンクを開いたときは、読み込み直して、その森を入口に出す
window.addEventListener("hashchange", () => {
  if (forestFromHash()) location.reload();
});
$("btn-start").addEventListener("click", () => void enter("new"));
$("btn-resume").addEventListener("click", () => void enter("saved"));
$("btn-arrived").addEventListener("click", () => void enter(arrived ?? "new"));

// ---------- 操作ボタン ----------
const btnAuto = $("btn-auto");
btnAuto.addEventListener("click", () => app.setAuto(!app.auto));
app.onAutoChange = (on) => btnAuto.classList.toggle("on", on);

// すべて眠らせるのは取り消せないので、二度押しで実行する（録音と同じ作法）
const btnReset = $("btn-reset");
let resetArmed: number | undefined;
function disarmReset(): void {
  window.clearTimeout(resetArmed);
  resetArmed = undefined;
  btnReset.classList.remove("on");
}
btnReset.addEventListener("click", () => {
  if (resetArmed !== undefined) {
    disarmReset();
    app.reset();
    return;
  }
  if (!app.awakeIds().length) {
    app.reset();
    return;
  }
  btnReset.classList.add("on");
  app.hint("もう一度押すと、すべての光が眠ります", 4);
  resetArmed = window.setTimeout(disarmReset, 4000);
});
// ほかの場所にふれたら、確認待ちをやめる
window.addEventListener(
  "pointerdown",
  (e) => {
    if (resetArmed !== undefined && !btnReset.contains(e.target as Node)) disarmReset();
  },
  true,
);

const help = $("help");
const pairList = $("help-pairs");
function openHelp(): void {
  // 見つけた響きあいを並べる。まだの組は「・・・」。ひとつも見つけていないうちは、並べない
  const pairs = app.resonances();
  pairList.replaceChildren(
    ...(pairs.some(Boolean) ? pairs : []).map((text) => {
      const li = document.createElement("li");
      li.textContent = text ?? "・・・";
      if (!text) li.className = "yet";
      return li;
    }),
  );
  help.classList.remove("hidden");
  app.setReading(true);
}
function closeHelp(): void {
  if (help.classList.contains("hidden")) return;
  help.classList.add("hidden");
  app.setReading(false);
}
$("btn-help").addEventListener("click", openHelp);
$("btn-help-close").addEventListener("click", closeHelp);
help.addEventListener("click", (e) => {
  if (e.target === help) closeHelp();
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeHelp();
});

// ---------- 森のリンク ----------
// いまの光と表情の組み合わせを URL に入れて渡す。受け取った人は同じ森に入り、そこから自分で触れる
$("btn-link").addEventListener("click", async () => {
  const parts = Object.entries(app.forest()).map(([id, take]) => `${id}${take}`);
  closeHelp();
  if (!parts.length) {
    app.hint("光を起こすと、森のリンクを作れます", 5);
    return;
  }
  const url = `${location.origin}${location.pathname}#f=${parts.join(",")}`;
  try {
    if (typeof navigator.share === "function" && window.matchMedia("(pointer: coarse)").matches) {
      await navigator.share({ title: "eluna", url });
    } else {
      await navigator.clipboard.writeText(url);
      app.hint("森のリンクを、コピーしました", 5);
    }
  } catch (err) {
    if ((err as Error).name === "AbortError") return;
    // コピーも共有もできない環境では、アドレス欄にリンクを出して、そこから渡してもらう
    history.replaceState(null, "", url);
    app.hint("アドレス欄から、コピーしてください", 7);
  }
});

// ---------- 録音 ----------
const btnRec = $("btn-rec");
const recBadge = $("rec-badge");
const recTime = $("rec-time");
let recorder: MediaRecorder | null = null;
let recStart = 0;
let recTick: number | undefined;
let recTimedOut = false;
/** 止め忘れで大きなファイルにならないよう、この長さで自動的に止めて保存する（秒） */
const REC_LIMIT = 600;

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function startRecording(): void {
  if (typeof MediaRecorder === "undefined") {
    app.hint("このブラウザでは録音できません", 5);
    return;
  }
  const mime = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((m) => MediaRecorder.isTypeSupported(m));
  const chunks: Blob[] = [];
  recorder = new MediaRecorder(app.engine.recDest.stream, mime ? { mimeType: mime, audioBitsPerSecond: 192000 } : {});
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  recorder.onstop = () => {
    const type = recorder?.mimeType || mime || "audio/webm";
    const blob = new Blob(chunks, { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `eluna-${stamp()}.${type.includes("mp4") ? "m4a" : "webm"}`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    recorder = null;
    app.hint(recTimedOut ? "10 分たったので、録音を保存しました" : "録音を、ダウンロードに保存しました", 5);
  };
  recorder.start(1000);
  recStart = performance.now();
  recTimedOut = false;
  app.hint("録音中。もう一度押すと保存します", 6);
  btnRec.classList.add("on");
  recBadge.classList.remove("hidden");
  recTick = window.setInterval(() => {
    const s = Math.floor((performance.now() - recStart) / 1000);
    recTime.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    if (s >= REC_LIMIT) {
      recTimedOut = true;
      stopRecording();
    }
  }, 500);
}

function stopRecording(): void {
  recorder?.stop();
  window.clearInterval(recTick);
  btnRec.classList.remove("on");
  recBadge.classList.add("hidden");
  recTime.textContent = "0:00";
}

btnRec.addEventListener("click", () => (recorder ? stopRecording() : startRecording()));

if (import.meta.env.DEV) (window as unknown as { eluna: ElunaApp }).eluna = app;
