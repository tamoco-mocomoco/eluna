import type { PatternKind } from "../audio/layers";
import type { VoiceType } from "../audio/voices";
import type { RGB } from "../util";

/** 画面上の置き場所。x, y は画面に対する割合、s は画面の短辺に対する大きさ。 */
export interface Place {
  x: number;
  y: number;
  s: number;
}

/** 世界に置かれた、触れると音になる光。 */
export interface ObjDef {
  id: string;
  name: string;
  /** stem = AI が生成した音素材 / pattern = その場で作る音型 */
  kind: "stem" | "pattern";
  pattern?: PatternKind;
  /** 触れたときに鳴る音色と音域（5 音音階の通し番号） */
  voice: VoiceType;
  register: readonly [number, number];
  color: RGB;
  /** 絵。黒地に光るものを描いた画像を加算で重ねる */
  sprite?: string;
  /** 絵の代わりにその場で描くもの */
  proc?: "fireflies" | "constellation" | "pond";
  land: Place;
  port: Place;
  /** 触れる範囲（大きさに対する半径の割合）。長押しの輪の大きさにも使う */
  hit: number;
  /** 丸では合わない形の触れる範囲。大きさに対する楕円の集まりで指定する */
  hitParts?: readonly { x: number; y: number; rx: number; ry: number }[];
  /** 名前を出す位置（中心からの距離、大きさに対する割合）。省略時は 0.36 */
  labelAt?: number;
  /** 名前を出す側。省略時は下（画面の下端に近ければ上）。right は入らなければ下へ回る */
  labelSide?: "below" | "above" | "right";
  /** 名前を横へずらす量（大きさに対する割合）。隣の光と紛れないようにする */
  labelDx?: number;
  /** 眠っているときの濃さ。背景に沈みやすいものだけ上げる。省略時は 0.26 */
  sleepAlpha?: number;
  gain: number;
  reverb: number;
  delay?: number;
  /** 低域を削る周波数（Hz）。土台になる層以外に指定する */
  lowCut?: number;
  /** ほかの光がこの数だけ起きると姿を現す */
  revealAt?: number;
}

export interface WorldDef {
  id: string;
  title: string;
  background: string;
  objects: ObjDef[];
  /** 響きあい: 続けて起こすと呼びあう、相性のよい 2 つの光と、初めて見つけたときの言葉 */
  resonances?: readonly { ids: readonly [string, string]; text: string }[];
}
