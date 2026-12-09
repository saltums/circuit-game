// 入場規制（§3.3）。
//   需要   = 人気度 × 時間帯係数 × 基準動員
//   充足率 = 需要 / 会場キャパ
//   < 1.0      規制なし（計画上は開演5分前までに着けばOK）
//   1.0〜1.5   開演15分前に締め切り
//   ≥ 1.5      1組前の開演時刻で締め切り（＝前の組から居座るしかない）
// 既に場内にいる人は規制の影響を受けない。
import type { Act, Rules, Venue } from './types';

export type RegLevel = 0 | 1 | 2;

/** 時間帯係数：12:00 で 0.6 → 18:00 以降 1.0 へ線形 */
export function timeFactor(t: number, rules: Rules): number {
  const r = rules.regulation;
  if (t <= r.timeFactorFrom) return r.timeFactorStart;
  if (t >= r.timeFactorTo) return r.timeFactorEnd;
  const k = (t - r.timeFactorFrom) / (r.timeFactorTo - r.timeFactorFrom);
  return r.timeFactorStart + (r.timeFactorEnd - r.timeFactorStart) * k;
}

export function fillRate(act: Act, venue: Venue, popularity: number, rules: Rules): number {
  return (popularity * timeFactor(act.start, rules) * rules.regulation.baseCrowd) / venue.capacity;
}

export function regLevel(fill: number, rules: Rules): RegLevel {
  if (fill >= rules.regulation.hardFill) return 2;
  if (fill >= rules.regulation.softFill) return 1;
  return 0;
}

/**
 * その組を観るために「入場できる最後の時刻」。
 * 規制なしは終演まで入れる（途中入場可）。prevStart は同じ会場の1つ前の組の開演。
 */
export function entryCutoff(start: number, end: number, level: RegLevel, prevStart: number | undefined, rules: Rules): number {
  const r = rules.regulation;
  if (level === 0) return end;
  if (level === 1) return start - r.softMargin;
  return prevStart ?? start - r.firstActHardMargin;
}

/**
 * 計画上の「到着の締め切り」＝ 次の組の開演 − 入場の余裕。
 * 規制なしでも開演5分前には着いておく前提で計画する。
 */
export function arrivalDeadline(start: number, end: number, level: RegLevel, prevStart: number | undefined, rules: Rules): number {
  if (level === 0) return start - rules.regulation.normalMargin;
  return entryCutoff(start, end, level, prevStart, rules);
}

/** 会場の締め出し区間：[締め切り, 終演) の間は新規入場できない（規制ありの組のみ） */
export type Closure = { actId: string; from: number; until: number };

export function closureOf(actId: string, start: number, end: number, level: RegLevel, prevStart: number | undefined, rules: Rules): Closure | null {
  if (level === 0) return null;
  return { actId, from: entryCutoff(start, end, level, prevStart, rules), until: end };
}

/** 時刻 t に新規入場を止めている締め出し（複数あれば一番長く続くもの） */
export function activeClosure(t: number, closures: Closure[]): Closure | null {
  let best: Closure | null = null;
  for (const c of closures) {
    if (t > c.from && t < c.until && (!best || c.until > best.until)) best = c;
  }
  return best;
}

// ---------- 入れ替えの波（当日の実際の混雑） ----------
//   開演 rampMinutes 前から、その組の客が直線的に集まってくる（充足率 f まで）。
//   演奏中は f。ラスト1曲で次へ移る人が抜け、f×(1−lastSongDrain) に下がる。
//   演奏中に次の組の客が集まり始めた分は overlapShare だけ上乗せ（一部はもう中にいる）。
//   終演で客がどっと出るので、次の組の集まり具合まで一気に下がる → その直後は入りやすい。
//   混雑が fullAt 以上のあいだは新規入場できない（中にいる人は影響なし）。

export type CrowdAct = { start: number; end: number; songs: number; fill: number };

export function crowdAt(acts: CrowdAct[], t: number, rules: Rules): number {
  const r = rules.regulation;
  let playing = 0;
  let ramp = 0;
  for (const a of acts) {
    if (t >= a.start && t < a.end) {
      const lss = a.end - (a.end - a.start) / a.songs;
      playing = Math.max(playing, t >= lss ? a.fill * (1 - r.lastSongDrain) : a.fill);
    } else if (t < a.start && t >= a.start - r.rampMinutes) {
      ramp = Math.max(ramp, (a.fill * (t - (a.start - r.rampMinutes))) / r.rampMinutes);
    }
  }
  return playing > 0 ? playing + r.overlapShare * ramp : ramp;
}
