// 計画フェーズの判定（§2.1）：印を付けた組の間の「移動＋入場余裕」ブロックと衝突チェック。
//   会場を出る時刻 ＝ 次の組の開演 − 移動時間 − 入場の余裕
import { indexTimetable, venueById, type TimetableIndex } from './city';
import { crowdAt, fillRate, regLevel, type CrowdAct, type RegLevel } from './regulation';
import { planTravelTime } from './travel';
import type { Act, City, LocId, Plan, Rules, Timetable } from './types';

export type Ctx = { city: City; tt: Timetable; idx: TimetableIndex; rules: Rules };

export function makeCtx(city: City, tt: Timetable, rules: Rules): Ctx {
  return { city, tt, idx: indexTimetable(tt), rules };
}

/** 1曲の長さ（分）。持ち時間を曲数で等分する */
export function songLength(start: number, end: number, songs: number): number {
  return (end - start) / songs;
}

/** 開演から off 分目に演奏している曲の番号（0始まり） */
export function songIndexAt(start: number, end: number, songs: number, off: number): number {
  return Math.min(songs - 1, Math.max(0, Math.floor((off * songs) / (end - start))));
}

/** 曲名（無ければ「n曲目」） */
export function songTitle(act: { songs: number; songTitles?: string[] }, i: number): string {
  return act.songTitles?.[i] ?? `${i + 1}曲目`;
}

/** ラスト1曲が始まる時刻 */
export function lastSongStart(start: number, end: number, songs: number): number {
  return end - songLength(start, end, songs);
}

/** 計画時点の規制レベル（人気度は揺らぎ前の値） */
export function planLevel(ctx: Ctx, act: Act): RegLevel {
  const v = venueById(ctx.city, act.venueId)!;
  return regLevel(fillRate(act, v, act.popularity, ctx.rules), ctx.rules);
}

const deadlineCache = new WeakMap<Ctx, Map<string, number>>();

/** 計画時点の到着締め切り（タイテどおりの時刻・揺らぎ前の人気度で見積もる） */
export function planDeadline(ctx: Ctx, act: Act): number {
  let m = deadlineCache.get(ctx);
  if (!m) deadlineCache.set(ctx, (m = new Map()));
  let d = m.get(act.id);
  if (d === undefined) m.set(act.id, (d = crowdDeadline(ctx, act, (a) => a)));
  return d;
}

/**
 * 混雑の見積もりから出す到着の締め切り：開演までに会場に入っていられる最後の時刻。
 * 開演5分前に空いていればそれ。混むなら、見積もりの混雑が (満員 − 余裕) を下回る最後の時刻
 * （前の組の終演直後の入れ替えや、ラスト1曲で抜ける人の波も効く）。
 */
export function crowdDeadline(ctx: Ctx, act: Act, timesOf: (a: Act) => { start: number; end: number }, cancelled: string[] = []): number {
  const r = ctx.rules.regulation;
  const v = venueById(ctx.city, act.venueId)!;
  const cas: CrowdAct[] = (ctx.idx.byVenue.get(act.venueId) ?? [])
    .filter((a) => !cancelled.includes(a.id))
    .map((a) => {
      const tm = timesOf(a);
      return { start: tm.start, end: tm.end, songs: a.songs, fill: fillRate({ ...a, ...tm }, v, a.popularity, ctx.rules) };
    });
  const start = timesOf(act).start;
  const thr = r.fullAt - r.planMargin;
  for (let t = start - r.normalMargin; t >= start - 180; t--) if (crowdAt(cas, t, ctx.rules) < thr) return t;
  return start - 180;
}

export function startTimeOf(plan: Plan, rules: Rules): number {
  return rules.day.start + (plan.stationLocker ? rules.locker.startDelay : 0);
}

export function restDuration(start: number, rules: Rules): number {
  const s = rules.stamina;
  const rush = start >= s.lunchRushFrom && start < s.lunchRushTo;
  return s.restMinutes + (rush ? s.lunchRushExtra : 0);
}

export type LegStatus = 'ok' | 'earlyLeave' | 'conflict';

export type Leg = {
  fromActId: string | null; // null = スタート地点（駅）
  toActId: string;
  fromLoc: LocId;
  toLoc: LocId;
  /** 同じ会場に居座る（移動・再入場なし） */
  stay: boolean;
  travel: number;
  level: RegLevel;
  /** 次の組の会場に着いていないといけない時刻 */
  deadline: number;
  /** 出発しないといけない時刻 */
  leaveBy: number;
  /** 前の組が終わる時刻（スタート時は出発可能時刻） */
  available: number;
  status: LegStatus;
  /** 前の組を削る分数 */
  lostMinutes: number;
};

export function legBetween(ctx: Ctx, prev: Act | null, next: Act, startLoc: LocId, startTime: number, luggage: boolean): Leg {
  const level = planLevel(ctx, next);
  if (prev && prev.venueId === next.venueId && next.start >= prev.end) {
    return {
      fromActId: prev.id, toActId: next.id, fromLoc: prev.venueId, toLoc: next.venueId,
      stay: true, travel: 0, level, deadline: next.start, leaveBy: prev.end, available: prev.end,
      status: 'ok', lostMinutes: 0,
    };
  }
  const fromLoc = prev ? prev.venueId : startLoc;
  const available = prev ? prev.end : startTime;
  const travel = planTravelTime(ctx.city, fromLoc, next.venueId, luggage, ctx.rules);
  const deadline = planDeadline(ctx, next);
  const leaveBy = deadline - travel;
  let status: LegStatus = 'ok';
  let lostMinutes = 0;
  if (leaveBy < available) {
    lostMinutes = available - leaveBy;
    status = prev && leaveBy >= lastSongStart(prev.start, prev.end, prev.songs) ? 'earlyLeave' : 'conflict';
  }
  return {
    fromActId: prev ? prev.id : null, toActId: next.id, fromLoc, toLoc: next.venueId,
    stay: false, travel, level, deadline, leaveBy, available, status, lostMinutes,
  };
}

export type RestBlock = { start: number; end: number; conflictsWith: string[] };

export type PlanAnalysis = {
  startTime: number;
  luggage: boolean;
  /** ★と◎の組（開演順）。当日はこの順に回る */
  itinerary: string[];
  legs: Leg[];
  rests: RestBlock[];
  mustCount: number;
  /** 入場回数の見込み（居座りは数えない） */
  estimatedEntries: number;
  /** ルール違反（★が多すぎる等）。出発できない */
  errors: string[];
  /** 注意（ドリンク代が足りない等）。出発はできる */
  warnings: string[];
};

export function itineraryOf(ctx: Ctx, plan: Plan): Act[] {
  return Object.entries(plan.marks)
    .filter(([, m]) => m === 'must' || m === 'want')
    .map(([id]) => ctx.idx.byId.get(id))
    .filter((a): a is Act => !!a)
    .sort((a, b) => a.start - b.start || a.venueId.localeCompare(b.venueId));
}

export function analyzePlan(ctx: Ctx, plan: Plan): PlanAnalysis {
  const { rules } = ctx;
  const startTime = startTimeOf(plan, rules);
  const luggage = !plan.stationLocker;
  const acts = itineraryOf(ctx, plan);
  const legs: Leg[] = [];
  let prev: Act | null = null;
  for (const a of acts) {
    legs.push(legBetween(ctx, prev, a, ctx.city.station.id, startTime, luggage));
    prev = a;
  }

  const rests: RestBlock[] = plan.rests
    .slice()
    .sort((a, b) => a - b)
    .map((start) => {
      const end = start + restDuration(start, rules);
      const conflictsWith = acts.filter((a) => a.start < end && start < a.end).map((a) => a.id);
      return { start, end, conflictsWith };
    });

  const mustCount = Object.values(plan.marks).filter((m) => m === 'must').length;
  const estimatedEntries = legs.filter((l) => !l.stay).length;
  const errors: string[] = [];
  const warnings: string[] = [];
  if (mustCount > rules.plan.maxMust) errors.push(`★は${rules.plan.maxMust}組までです`);
  if (plan.rests.length > rules.plan.maxRests) errors.push(`休憩は${rules.plan.maxRests}個までです`);
  const maxEntries = Math.floor(rules.money.initial / rules.money.drink);
  if (estimatedEntries > maxEntries) warnings.push(`ドリンク代が足りません（入場${estimatedEntries}回 / 最大${maxEntries}回）`);

  return { startTime, luggage, itinerary: acts.map((a) => a.id), legs, rests, mustCount, estimatedEntries, errors, warnings };
}

/** タップで印を巡回させる：なし → ★ → ◎ → △ → なし（★が上限なら◎へ飛ばす） */
export function cycleMark(plan: Plan, actId: string, rules: Rules): Plan {
  const cur = plan.marks[actId];
  const mustCount = Object.values(plan.marks).filter((m) => m === 'must').length;
  let next: Plan['marks'][string] | undefined;
  if (!cur) next = mustCount >= rules.plan.maxMust ? 'want' : 'must';
  else if (cur === 'must') next = 'want';
  else if (cur === 'want') next = 'planB';
  else next = undefined;
  const marks = { ...plan.marks };
  if (next) marks[actId] = next;
  else delete marks[actId];
  return { ...plan, marks };
}
