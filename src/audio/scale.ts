/**
 * 月の森の音階。素材は A マイナー（白鍵）に揃えてあり、触って鳴らす音は
 * その中でもどの和音とも当たらない 5 音（A C D E G）だけを使う。
 */
export const PENTA = [0, 3, 5, 7, 10];
const BASE_MIDI = 33; // A1

export const midiToFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/** 5 音音階の通し番号 → MIDI ノート。0 = A1, 5 = A2, 10 = A3 … */
export function pentaMidi(index: number): number {
  const oct = Math.floor(index / 5);
  const deg = ((index % 5) + 5) % 5;
  return BASE_MIDI + 12 * oct + PENTA[deg];
}

/** 和音の色。指揮役が数小節ごとに切り替え、鳴らす音をこの音に寄せる（5 音音階の度数）。 */
export const COLORS: readonly (readonly number[])[] = [
  [0, 1, 3], // A C E  — Am
  [1, 3, 4], // C E G  — C
  [0, 2, 3], // A D E  — Asus4
  [2, 4, 0], // D G A  — Dsus4
  [3, 4, 1], // E G C  — C/E
];
