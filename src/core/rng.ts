// シード乱数（§3.9）。
// - Rng: 生成時に順番に引く乱数（mulberry32）
// - hashRand: 当日の出来事用。プレイヤーの選択で引く順番が変わっても、
//   同じシード＋同じキーなら必ず同じ値になる（同じシード＝同じ当日展開）。

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Rng {
  private next: () => number;
  constructor(seed: number) {
    this.next = mulberry32(seed);
  }
  /** [0, 1) */
  float(): number {
    return this.next();
  }
  /** min 以上 max 以下の整数 */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
  shuffle<T>(arr: readonly T[]): T[] {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
}

/** 文字列を 32bit に畳む（FNV-1a） */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** seed とキーの組から決まる [0, 1) */
export function hashRand(seed: number, ...keys: (string | number)[]): number {
  return mulberry32(hash32(`${seed >>> 0}|${keys.join('|')}`))();
}

/** 0〜999999 のシード */
export function randomSeed(): number {
  return Math.floor(Math.random() * 1_000_000);
}
