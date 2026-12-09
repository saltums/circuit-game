// 当日フェーズ（§2.2）。純関数：step(ctx, state, dt) → { state, events }。
// 1分刻みで進め、割り込み（decision）が出たらそこで止まる。choose() で答えると再開できる。
//
// 当日の出来事（人気度の揺らぎ・押し巻き・エレベーター待ち・トラブル）はすべて hashRand(seed, キー) で決めるので、
// プレイヤーの選択に関係なく、同じシードなら同じ当日展開になる。
import { venueById } from './city';
import { generateTroubles, troubleDef, type TroubleEffect, type TroubleInstance, type TroubleOption } from './trouble';
import { crowdAt, fillRate, type CrowdAct } from './regulation';
import { crowdDeadline, lastSongStart, planLevel, restDuration, startTimeOf, type Ctx } from './planner';
import { hashRand } from './rng';
import { planTravelTime, stairFloors, travelTime } from './travel';
import type { Act, LocId, Plan } from './types';

export type Priority = 'must' | 'want' | 'planB' | 'none';
const PRIO: Record<Priority, number> = { must: 3, want: 2, planB: 1, none: 0 };

export type TargetStatus =
  | 'pending' // 観に行く予定
  | 'backup' // △プランB（規制で弾かれたときだけ使う）
  | 'done' // 少しでも観た
  | 'rejected' // 規制で弾かれた
  | 'skipped' // 優先度の高い組を選んだので見送り
  | 'missed' // 間に合わなかった
  | 'noMoney' // ドリンク代が足りず入れなかった
  | 'cancelled'; // 出演キャンセル

export type Target = { actId: string; mark: Priority; status: TargetStatus };

export type Activity =
  | { kind: 'outside'; at: LocId }
  | { kind: 'moving'; from: LocId; to: LocId; departAt: number; arriveAt: number }
  | { kind: 'inside'; venueId: string }
  | { kind: 'resting'; at: LocId; until: number; gainFrom: number; forced: boolean }
  /** トラブル対応で足止め（絆創膏を買う・充電する等）。体力は増えも減りもしない */
  | { kind: 'busy'; at: LocId; until: number; reason: string };

export type EarlyLeaveChoice = 'leaveLastSong' | 'stayToEnd';
export type RegulatedChoice = 'planB' | 'wait' | 'rest';
export type CancelChoice = 'planB' | 'accept';
/** トラブルの選択肢は troubles.json の option.id */
export type Choice = EarlyLeaveChoice | RegulatedChoice | CancelChoice | (string & {});

export type Decision =
  | { kind: 'earlyLeave'; actId: string; nextActId: string; options: EarlyLeaveChoice[] }
  | { kind: 'regulated'; venueId: string; actId: string; planBActId?: string; options: RegulatedChoice[] }
  | { kind: 'cancelled'; actId: string; planBActId?: string; options: CancelChoice[] }
  | { kind: 'trouble'; index: number; defId: string; options: string[] };

/** トラブルで今効いているもの */
export type ActiveEffect =
  | { type: 'staminaMul'; on: 'moving' | 'standing'; mul: number; from: number; until: number; defId: string }
  | { type: 'travelAdd'; add: number; pair?: [LocId, LocId]; from: number; until: number; defId: string };

export type SimEvent = { t: number } & (
  | { type: 'shift'; venueId: string; fromActId: string; delta: number; cause: Shift['cause'] }
  | { type: 'trouble'; index: number; defId: string }
  | { type: 'cancel'; actId: string }
  | { type: 'autoChoice'; defId: string; choice: string }
  | { type: 'depart'; from: LocId; to: LocId; arriveAt: number }
  | { type: 'arrive'; at: LocId }
  | { type: 'enter'; venueId: string; cost: number }
  | { type: 'leave'; venueId: string; early: boolean }
  | { type: 'waitOutside'; venueId: string; actId: string }
  | { type: 'regulated'; venueId: string; actId: string }
  | { type: 'noMoney'; venueId: string; actId: string }
  | { type: 'skip'; actId: string; forActId: string }
  | { type: 'restStart'; forced: boolean; until: number }
  | { type: 'restEnd' }
  | { type: 'decision'; decision: Decision }
  | { type: 'choice'; choice: Choice }
  | { type: 'goTo'; venueId: string; stay: boolean }
  | { type: 'end' }
);

/** schedule＝進行の押し巻き（事前に告知）、gear＝機材トラブル（開演時刻になって分かる） */
export type Shift = { venueId: string; fromActId: string; delta: number; announceAt: number; cause: 'schedule' | 'gear' };

/** 当日の実際（プレイヤーには見えない部分を含む） */
export type World = {
  times: Record<string, { start: number; end: number }>; // 押し・巻き後
  popularity: Record<string, number>; // 揺らぎ後
  shifts: Shift[];
  /** 会場ごとの混雑（day.start からの1分ごと。1.0 以上は満員で入れない） */
  crowd: Record<string, number[]>;
  troubles: TroubleInstance[];
  /** 出演キャンセル：actId → 告知時刻 */
  cancelled: Record<string, number>;
  dayEnd: number; // 最後の組が終わる時刻
};

export type SimCtx = Ctx & { plan: Plan; world: World };

export type SimState = {
  t: number;
  stamina: number;
  money: number;
  luggage: boolean;
  activity: Activity;
  targets: Target[];
  /** actId → 観た分（開演からのオフセット） */
  watched: Record<string, number[]>;
  entries: number;
  rejections: number;
  interrupts: number;
  restsPending: number[];
  shiftsAnnounced: boolean[];
  /** 早抜けを選んだときの退出時刻 */
  leaveAt: number | null;
  /** 最後まで観ると決めた組 */
  stayCommitted: string | null;
  earlyAsked: string[];
  waitingFor: string | null;
  /** 規制で一度弾かれた（もう割り込みで聞かない）組 */
  regAsked: string[];
  /** プレイヤーが当日に選んだ行き先（着いたら入る） */
  manualTo: string | null;
  /** トラブルの効果（時間つき） */
  effects: ActiveEffect[];
  /** スマホなし：押し巻き・キャンセルの告知が届かない（現地で気づくまで） */
  noNews: boolean;
  troublesFired: boolean[];
  /** 知っているキャンセル */
  cancelKnown: string[];
  decision: Decision | null;
  finished: boolean;
  log: SimEvent[];
};

// ---------- 準備 ----------

export function buildWorld(ctx: Ctx, seed: number, troublesOverride?: TroubleInstance[]): World {
  const { rules, idx, city } = ctx;
  const popularity: Record<string, number> = {};
  for (const a of ctx.tt.acts) {
    const j = (2 * hashRand(seed, 'pop', a.id) - 1) * rules.popularity.jitter;
    popularity[a.id] = Math.min(1, Math.max(0, a.popularity + j));
  }

  // 押し・巻き：会場を重複なく選び、ある組以降をまとめてずらす
  const shifts: Shift[] = [];
  const n = Math.floor(hashRand(seed, 'shift', 'n') * (rules.shifts.countMax + 1));
  const venues = city.venues.map((v) => v.id);
  for (let k = 0; k < n; k++) {
    const vid = venues[Math.floor(hashRand(seed, 'shift', k, 'venue') * venues.length)];
    if (shifts.some((s) => s.venueId === vid)) continue;
    const list = idx.byVenue.get(vid) ?? [];
    if (list.length < 2) continue;
    const from = list[1 + Math.floor(hashRand(seed, 'shift', k, 'from') * (list.length - 1))];
    const deltas = rules.shifts.deltas;
    const delta = deltas[Math.floor(hashRand(seed, 'shift', k, 'delta') * deltas.length)];
    shifts.push({ venueId: vid, fromActId: from.id, delta, announceAt: from.start - rules.shifts.announceBefore, cause: 'schedule' });
  }

  // トラブル。機材トラブルは告知なしの押し、出演キャンセルはその組が丸ごと無くなる
  const troubles = troublesOverride ?? generateTroubles(ctx, seed);
  const cancelled: Record<string, number> = {};
  for (const tr of troubles) {
    const def = troubleDef(tr.defId);
    if (def.trigger === 'gear' && tr.actId) {
      const a = idx.byId.get(tr.actId)!;
      shifts.push({ venueId: a.venueId, fromActId: a.id, delta: tr.delay ?? 0, announceAt: a.start, cause: 'gear' });
    }
    if (def.trigger === 'cancel' && tr.actId) cancelled[tr.actId] = tr.at;
  }

  const times: World['times'] = {};
  for (const a of ctx.tt.acts) times[a.id] = shiftedTimes(ctx, a, shifts);

  const crowd: Record<string, number[]> = {};
  for (const [vid, list] of idx.byVenue) {
    const v = venueById(city, vid)!;
    const cas: CrowdAct[] = list
      .filter((a) => !(a.id in cancelled)) // キャンセルの組には客が集まらない
      .map((a) => ({ ...times[a.id], songs: a.songs, fill: fillRate({ ...a, ...times[a.id] }, v, popularity[a.id], rules) }));
    const arr: number[] = [];
    for (let t = rules.day.start; t <= rules.day.end + 30; t++) {
      // 5分ごとに少し揺れる（読み切れない）
      const noise = (2 * hashRand(seed, 'crowd', vid, Math.floor(t / 5)) - 1) * rules.regulation.crowdNoise;
      const c = crowdAt(cas, t, rules);
      arr.push(c > 0 ? Math.max(0, c + noise) : 0);
    }
    crowd[vid] = arr;
  }
  const dayEnd = Math.min(rules.day.end, Math.max(...Object.values(times).map((x) => x.end)));
  return { times, popularity, shifts, crowd, troubles, cancelled, dayEnd };
}

function shiftedTimes(ctx: Ctx, a: Act, shifts: Shift[]): { start: number; end: number } {
  let d = 0;
  for (const s of shifts) {
    const from = ctx.idx.byId.get(s.fromActId)!;
    if (s.venueId === a.venueId && a.start >= from.start) d += s.delta;
  }
  return { start: a.start + d, end: a.end + d };
}

export type SimOptions = {
  /** テスト用：トラブルを指定する（[] でトラブルなし） */
  troubles?: TroubleInstance[];
};

export function createSim(ctx: Ctx, plan: Plan, opts: SimOptions = {}): { ctx: SimCtx; state: SimState } {
  const world = buildWorld(ctx, ctx.tt.seed, opts.troubles);
  const sctx: SimCtx = { ...ctx, plan, world };
  const targets: Target[] = Object.entries(plan.marks)
    .filter(([id]) => ctx.idx.byId.has(id))
    .map(([actId, mark]) => ({ actId, mark, status: mark === 'planB' ? 'backup' : 'pending' }));
  const state: SimState = {
    t: startTimeOf(plan, ctx.rules),
    stamina: ctx.rules.stamina.initial,
    money: ctx.rules.money.initial,
    luggage: !plan.stationLocker,
    activity: { kind: 'outside', at: ctx.city.station.id },
    targets,
    watched: {},
    entries: 0,
    rejections: 0,
    interrupts: 0,
    restsPending: plan.rests.slice().sort((a, b) => a - b),
    shiftsAnnounced: world.shifts.map(() => false),
    leaveAt: null,
    stayCommitted: null,
    earlyAsked: [],
    waitingFor: null,
    regAsked: [],
    manualTo: null,
    effects: [],
    noNews: false,
    troublesFired: world.troubles.map(() => false),
    cancelKnown: [],
    decision: null,
    finished: false,
    log: [],
  };
  return { ctx: sctx, state };
}

// ---------- プレイヤーが知っている情報 ----------

/** プレイヤーが知っている時刻（告知済みの押し・巻きだけ反映） */
export function knownTimes(ctx: SimCtx, s: SimState, actId: string): { start: number; end: number } {
  const a = ctx.idx.byId.get(actId)!;
  const announced = ctx.world.shifts.filter((_, i) => s.shiftsAnnounced[i]);
  return shiftedTimes(ctx, a, announced);
}

function knownDeadline(ctx: SimCtx, s: SimState, act: Act): number {
  return crowdDeadline(ctx, act, (x) => knownTimes(ctx, s, x.id), s.cancelKnown);
}

/** 時刻 t の会場の混雑（1.0 以上は満員） */
export function crowdOf(ctx: SimCtx, vid: string, t: number): number {
  const arr = ctx.world.crowd[vid];
  if (!arr) return 0;
  const i = Math.round(t) - ctx.rules.day.start;
  return arr[Math.max(0, Math.min(arr.length - 1, i))];
}

export function isFull(ctx: SimCtx, vid: string, t: number): boolean {
  return crowdOf(ctx, vid, t) >= ctx.rules.regulation.fullAt;
}

function playingAt(ctx: SimCtx, venueId: string, t: number): Act | undefined {
  return (ctx.idx.byVenue.get(venueId) ?? []).find((a) => {
    if (a.id in ctx.world.cancelled) return false;
    const tm = ctx.world.times[a.id];
    return tm.start <= t && t < tm.end;
  });
}

function target(s: SimState, actId: string): Target | undefined {
  return s.targets.find((x) => x.actId === actId);
}

/** 次に向かう組：予定中のうち、まだ終わっていないものを開演順（同時なら優先度順） */
function nextTarget(ctx: SimCtx, s: SimState, excludeId?: string): { tg: Target; act: Act } | null {
  let best: { tg: Target; act: Act; start: number } | null = null;
  for (const tg of s.targets) {
    if (tg.status !== 'pending' || tg.actId === excludeId) continue;
    const kt = knownTimes(ctx, s, tg.actId);
    if (kt.end <= s.t) continue;
    if (!best || kt.start < best.start || (kt.start === best.start && PRIO[tg.mark] > PRIO[best.tg.mark])) {
      best = { tg, act: ctx.idx.byId.get(tg.actId)!, start: kt.start };
    }
  }
  return best && { tg: best.tg, act: best.act };
}

// ---------- 1分の処理 ----------

type Emit = (e: SimEvent) => void;

/** トラブルで今かかっている移動の追加分（雨・人混み・通行止め） */
function travelExtra(s: SimState, from: LocId, to: LocId): number {
  if (from === to) return 0;
  let add = 0;
  for (const e of s.effects) {
    if (e.type !== 'travelAdd' || s.t < e.from || s.t >= e.until) continue;
    if (e.pair && !((e.pair[0] === from && e.pair[1] === to) || (e.pair[0] === to && e.pair[1] === from))) continue;
    add += e.add;
  }
  return add;
}

/** プレイヤーの見積もり（エレベーター待ちは期待値）＋知っているトラブル */
function knownTravel(ctx: SimCtx, s: SimState, from: LocId, to: LocId): number {
  return planTravelTime(ctx.city, from, to, s.luggage, ctx.rules) + travelExtra(s, from, to);
}

function simTravel(ctx: SimCtx, s: SimState, from: LocId, to: LocId): number {
  const max = ctx.rules.travel.elevatorWaitMax;
  return (
    travelTime(
      ctx.city, from, to,
      { luggage: s.luggage, elevatorWait: (id) => Math.floor(hashRand(ctx.tt.seed, 'elev', id, s.t) * (max + 1)) },
      ctx.rules,
    ) + travelExtra(s, from, to)
  );
}

function staminaMul(s: SimState, on: 'moving' | 'standing'): number {
  let m = 1;
  for (const e of s.effects) if (e.type === 'staminaMul' && e.on === on && s.t >= e.from && s.t < e.until) m *= e.mul;
  return m;
}

/** 選択式トラブルを出す。払えない選択肢は外す（全部払えなければ一番安いもの＝無料の選択肢が残る） */
function raiseTrouble(ctx: SimCtx, s: SimState, emit: Emit, index: number) {
  const tr = ctx.world.troubles[index];
  const def = troubleDef(tr.defId);
  s.troublesFired[index] = true;
  emit({ t: s.t, type: 'trouble', index, defId: def.id });
  const options = (def.options ?? []).filter((o) => (o.cost ?? 0) <= s.money).map((o) => o.id);
  if (s.interrupts >= ctx.rules.troubles.interruptCap) {
    // 割り込みが多すぎる日は止めずに自動で対処（払えるなら払う）。通知だけ残る
    applyTroubleOption(ctx, s, emit, tr, def.id, def.options!.find((o) => o.id === options[0])!);
    emit({ t: s.t, type: 'autoChoice', defId: def.id, choice: options[0] });
    return;
  }
  raise(s, emit, { kind: 'trouble', index, defId: def.id, options });
}

/** 時間つきの効果を有効にする */
function applyEffects(s: SimState, effects: TroubleEffect[] | undefined, tr: TroubleInstance, defId: string) {
  for (const e of effects ?? []) {
    const until = e.type === 'staminaMul' || e.type === 'travelAdd' ? (e.duration === 'trouble' ? tr.until : s.t + e.duration) : 0;
    if (e.type === 'staminaMul') s.effects.push({ type: 'staminaMul', on: e.on, mul: e.mul, from: s.t, until, defId });
    else if (e.type === 'travelAdd') s.effects.push({ type: 'travelAdd', add: e.add, pair: e.pair ? tr.pair : undefined, from: s.t, until, defId });
    else if (e.type === 'staminaAdd') s.stamina = Math.min(100, s.stamina + e.value);
    else if (e.type === 'noNews') s.noNews = true;
  }
}

/** 発動待ちの選択式トラブルのうち、この trigger で今出せるもの */
function pendingTrouble(ctx: SimCtx, s: SimState, trigger: string): number {
  return ctx.world.troubles.findIndex((tr, i) => {
    if (s.troublesFired[i]) return false;
    const def = troubleDef(tr.defId);
    if (def.trigger !== trigger || s.t < tr.at) return false;
    return trigger !== 'depart' || s.t < tr.until; // 雨は降っている間だけ
  });
}

function stairs(ctx: SimCtx, s: SimState, venueId: string) {
  s.stamina -= stairFloors(venueById(ctx.city, venueId), ctx.rules) * ctx.rules.stamina.stairsPerFloor;
}

function exitVenue(ctx: SimCtx, s: SimState, emit: Emit, early: boolean) {
  if (s.activity.kind !== 'inside') return;
  const vid = s.activity.venueId;
  // 観ている途中の目当ての組は、ここで打ち切り（あとで戻ってこない）
  const playing = playingAt(ctx, vid, s.t);
  const tg = playing && target(s, playing.id);
  if (tg && tg.status === 'pending') tg.status = s.watched[tg.actId]?.length ? 'done' : 'skipped';
  stairs(ctx, s, vid);
  emit({ t: s.t, type: 'leave', venueId: vid, early });
  s.activity = { kind: 'outside', at: vid };
  s.leaveAt = null;
  s.stayCommitted = null;
}

function depart(ctx: SimCtx, s: SimState, emit: Emit, to: LocId) {
  const from = s.activity.kind === 'outside' ? s.activity.at : s.activity.kind === 'inside' ? s.activity.venueId : null;
  if (from === null) return;
  // 雨が降っていたら、出る前に「傘を買う／濡れて走る」
  const rain = pendingTrouble(ctx, s, 'depart');
  if (rain >= 0) {
    raiseTrouble(ctx, s, emit, rain);
    return;
  }
  if (s.activity.kind === 'inside') exitVenue(ctx, s, emit, !!playingAt(ctx, s.activity.venueId, s.t));
  const arriveAt = s.t + simTravel(ctx, s, from, to);
  s.activity = { kind: 'moving', from, to, departAt: s.t, arriveAt };
  s.waitingFor = null;
  emit({ t: s.t, type: 'depart', from, to, arriveAt });
}

function startRest(ctx: SimCtx, s: SimState, emit: Emit, forced: boolean) {
  const r = ctx.rules.stamina;
  if (s.activity.kind === 'inside') exitVenue(ctx, s, emit, false);
  const at = s.activity.kind === 'outside' ? s.activity.at : ctx.city.station.id;
  const dur = forced ? r.forcedRestMinutes : restDuration(s.t, ctx.rules);
  const until = s.t + dur;
  s.activity = { kind: 'resting', at, until, gainFrom: until - r.restMinutes, forced };
  s.waitingFor = null;
  emit({ t: s.t, type: 'restStart', forced, until });
}

function raise(s: SimState, emit: Emit, d: Decision) {
  s.decision = d;
  s.interrupts++;
  emit({ t: s.t, type: 'decision', decision: d });
}

/** 時刻 t での行動判断。状態を変えたら true（同じ分の中でもう一度判断する） */
function decide(ctx: SimCtx, s: SimState, emit: Emit): boolean {
  const a = s.activity;
  const { rules } = ctx;

  if (a.kind === 'moving') {
    if (s.t < a.arriveAt) return false;
    s.activity = { kind: 'outside', at: a.to };
    emit({ t: s.t, type: 'arrive', at: a.to });
    const blister = pendingTrouble(ctx, s, 'arrive');
    if (blister >= 0) raiseTrouble(ctx, s, emit, blister);
    return true;
  }
  if (a.kind === 'resting') {
    if (s.t < a.until) return false;
    s.activity = { kind: 'outside', at: a.at };
    emit({ t: s.t, type: 'restEnd' });
    return true;
  }
  if (a.kind === 'busy') {
    if (s.t < a.until) return false;
    s.activity = { kind: 'outside', at: a.at };
    return true;
  }

  // 体力切れ → 強制休憩
  if (s.stamina <= 0) {
    startRest(ctx, s, emit, true);
    return true;
  }

  // 計画した休憩（★◎の組を観ている最中なら終わるまで待つ）
  if (s.restsPending.length > 0 && s.restsPending[0] <= s.t) {
    const playing = a.kind === 'inside' ? playingAt(ctx, a.venueId, s.t) : undefined;
    const watchingTarget = playing && target(s, playing.id)?.status === 'pending';
    if (!watchingTarget) {
      s.restsPending.shift();
      startRest(ctx, s, emit, false);
      return true;
    }
  }

  if (s.manualTo) return decideManual(ctx, s, emit, s.manualTo);
  if (a.kind === 'inside') return decideInside(ctx, s, emit, a.venueId);
  const outTrouble = pendingTrouble(ctx, s, 'outside');
  if (outTrouble >= 0) {
    raiseTrouble(ctx, s, emit, outTrouble);
    return true;
  }
  return decideOutside(ctx, s, emit, a.at);

  function decideInside(ctx: SimCtx, s: SimState, emit: Emit, vid: string): boolean {
    // 「この組を最後まで観る」と決めたら、その組が終わるまでは動かない
    if (s.stayCommitted) {
      if (s.t < knownTimes(ctx, s, s.stayCommitted).end) return false;
      s.stayCommitted = null;
    }
    const playing = playingAt(ctx, vid, s.t);
    const nx = nextTarget(ctx, s, playing?.id);
    if (!nx || nx.act.venueId === vid) return false; // 居座り

    if (s.leaveAt !== null) {
      if (s.t < s.leaveAt) return false;
      depart(ctx, s, emit, nx.act.venueId);
      return true;
    }

    const leaveBy = knownDeadline(ctx, s, nx.act) - knownTravel(ctx, s, vid, nx.act.venueId);
    const cur = playing ? target(s, playing.id) : undefined;
    if (playing && cur && cur.status === 'pending') {
      if (s.stayCommitted === playing.id) return false;
      const kt = knownTimes(ctx, s, playing.id);
      if (leaveBy < kt.end) {
        // 今観ている組の方が大事なら、次の組を見送る
        if (PRIO[cur.mark] > PRIO[nx.tg.mark]) {
          nx.tg.status = 'skipped';
          emit({ t: s.t, type: 'skip', actId: nx.act.id, forActId: playing.id });
          return true;
        }
        const lss = lastSongStart(kt.start, kt.end, playing.songs);
        if (leaveBy >= lss) {
          // ラスト1曲を削れば間に合う → ラスト1曲が始まった瞬間に聞く
          if (s.t >= lss && !s.earlyAsked.includes(playing.id)) {
            s.earlyAsked.push(playing.id);
            raise(s, emit, { kind: 'earlyLeave', actId: playing.id, nextActId: nx.act.id, options: ['leaveLastSong', 'stayToEnd'] });
            return true;
          }
          return false;
        }
        // 2曲以上削る必要がある：次の組が同格以上なので計画どおり出る。
        // ただし出発時刻をもう過ぎている（＝締め切りに間に合わない）なら、今の組を捨ててまでは行かない
        if (s.t > leaveBy) return false;
      }
    }
    if (s.t >= leaveBy) {
      depart(ctx, s, emit, nx.act.venueId);
      return true;
    }
    return false;
  }

  function decideOutside(ctx: SimCtx, s: SimState, emit: Emit, at: LocId): boolean {
    const nx = nextTarget(ctx, s);
    if (!nx) return false;
    // もう間に合わない組は諦める（規制ありは開演までに着けないなら、規制なしは終演までに着けないなら）
    const kt = knownTimes(ctx, s, nx.act.id);
    const arrive = s.t + knownTravel(ctx, s, at, nx.act.venueId);
    // 規制の恐れがある組は開演までに着けないなら諦める。ただし会場の前にもう居るなら、空くのを終演まで待てる
    const latest = planLevel(ctx, nx.act) === 0 || nx.act.venueId === at ? kt.end - 1 : kt.start;
    if (arrive > latest) {
      nx.tg.status = 'missed';
      return true;
    }
    // その組に行くと、もっと大事な次の組を1分も観られなくなるなら、その組は見送る
    const after = nextTarget(ctx, s, nx.act.id);
    if (after && after.act.venueId !== nx.act.venueId && PRIO[after.tg.mark] > PRIO[nx.tg.mark]) {
      const leaveBy = knownDeadline(ctx, s, after.act) - knownTravel(ctx, s, nx.act.venueId, after.act.venueId);
      if (leaveBy <= Math.max(arrive, kt.start)) {
        nx.tg.status = 'skipped';
        emit({ t: s.t, type: 'skip', actId: nx.act.id, forActId: after.act.id });
        return true;
      }
    }
    if (nx.act.venueId !== at) {
      const departAt = knownDeadline(ctx, s, nx.act) - knownTravel(ctx, s, at, nx.act.venueId);
      if (s.t < departAt) return false;
      depart(ctx, s, emit, nx.act.venueId);
      return true;
    }
    return tryEnter(ctx, s, emit, at, nx);
  }
}

/** プレイヤーが選んだ行き先へ向かい、着いたら今やっている（次の）組に入る */
function decideManual(ctx: SimCtx, s: SimState, emit: Emit, vid: string): boolean {
  const a = s.activity;
  if (a.kind === 'inside' && a.venueId === vid) {
    s.manualTo = null;
    return true;
  }
  if (a.kind === 'inside' || (a.kind === 'outside' && a.at !== vid)) {
    depart(ctx, s, emit, vid);
    return true;
  }
  if (a.kind !== 'outside') return false;
  s.manualTo = null;
  const act = actToJoin(ctx, s, vid);
  if (!act) return true;
  let tg = target(s, act.id);
  if (!tg) {
    tg = { actId: act.id, mark: 'none', status: 'pending' };
    s.targets.push(tg);
  } else if (tg.status !== 'pending') tg.status = 'pending';
  return tryEnter(ctx, s, emit, vid, { tg, act });
}

/** その会場で今やっている組、なければ次に始まる組（知っている時刻で） */
function actToJoin(ctx: SimCtx, s: SimState, vid: string): Act | undefined {
  return (ctx.idx.byVenue.get(vid) ?? []).find((x) => !s.cancelKnown.includes(x.id) && knownTimes(ctx, s, x.id).end > s.t);
}

function tryEnter(ctx: SimCtx, s: SimState, emit: Emit, vid: string, nx: { tg: Target; act: Act }): boolean {
  const { rules } = ctx;
  if (isFull(ctx, vid, s.t)) {
    const tm = ctx.world.times[nx.act.id];
    const other = playingAt(ctx, vid, s.t);
    // 別の組の演奏中で満員なだけなら、その組の終演（客の入れ替え）まで外で待つ
    // 目当ての組より前の組の客で混んでいるだけなら、その組の終演（入れ替え）まで外で待つ
    const firstUp = (ctx.idx.byVenue.get(vid) ?? []).find((x) => !s.cancelKnown.includes(x.id) && ctx.world.times[x.id].end > s.t);
    const quiet = (other && other.id !== nx.act.id && s.t < tm.start) || (firstUp && firstUp.id !== nx.act.id) || s.regAsked.includes(nx.act.id);
    if (quiet) {
      if (s.waitingFor !== nx.act.id) {
        s.waitingFor = nx.act.id;
        emit({ t: s.t, type: 'waitOutside', venueId: vid, actId: nx.act.id });
      }
      return false;
    }
    // 弾かれた：プランB／入れ替えを待つ／休む
    s.regAsked.push(nx.act.id);
    nx.tg.status = 'rejected';
    s.rejections++;
    s.waitingFor = null;
    emit({ t: s.t, type: 'regulated', venueId: vid, actId: nx.act.id });
    const planB = findPlanB(ctx, s, vid);
    const options: RegulatedChoice[] = [];
    if (planB) options.push('planB');
    options.push('wait', 'rest');
    raise(s, emit, { kind: 'regulated', venueId: vid, actId: nx.act.id, planBActId: planB?.id, options });
    return true;
  }
  if (s.money < rules.money.drink) {
    nx.tg.status = 'noMoney';
    emit({ t: s.t, type: 'noMoney', venueId: vid, actId: nx.act.id });
    return true;
  }
  s.money -= rules.money.drink;
  s.entries++;
  stairs(ctx, s, vid);
  s.activity = { kind: 'inside', venueId: vid };
  s.waitingFor = null;
  emit({ t: s.t, type: 'enter', venueId: vid, cost: rules.money.drink });
  return true;
}

/** △プランB：今から向かって間に合うもののうち一番早い組 */
function findPlanB(ctx: SimCtx, s: SimState, from: LocId): Act | undefined {
  let best: { act: Act; start: number } | undefined;
  for (const tg of s.targets) {
    if (tg.status !== 'backup') continue;
    const act = ctx.idx.byId.get(tg.actId)!;
    const kt = knownTimes(ctx, s, act.id);
    const arrive = s.t + knownTravel(ctx, s, from, act.venueId);
    if (arrive > knownDeadline(ctx, s, act)) continue;
    if (!best || kt.start < best.start) best = { act, start: kt.start };
  }
  return best?.act;
}

function account(ctx: SimCtx, s: SimState) {
  const r = ctx.rules.stamina;
  const a = s.activity;
  if (a.kind === 'inside') {
    s.stamina -= r.standingPerMin * staminaMul(s, 'standing');
    const p = playingAt(ctx, a.venueId, s.t);
    if (p) {
      const off = s.t - ctx.world.times[p.id].start;
      (s.watched[p.id] ??= []).push(off);
    }
  } else if (a.kind === 'moving') {
    s.stamina -= r.movingPerMin * staminaMul(s, 'moving');
  } else if (a.kind === 'resting' && s.t >= a.gainFrom) {
    s.stamina += r.restGain / r.restMinutes;
  }
  s.stamina = Math.min(r.initial, Math.max(0, s.stamina));
}

function finalizeTargets(ctx: SimCtx, s: SimState, all: boolean) {
  for (const tg of s.targets) {
    if (tg.status !== 'pending' && tg.status !== 'backup') continue;
    if (!all && ctx.world.times[tg.actId].end > s.t) continue;
    if (tg.actId in ctx.world.cancelled) tg.status = 'cancelled';
    else if (tg.status === 'pending') tg.status = s.watched[tg.actId]?.length ? 'done' : s.regAsked.includes(tg.actId) ? 'rejected' : 'missed';
  }
}

/** 今いる（向かっている）場所 */
function hereOf(ctx: SimCtx, s: SimState): LocId {
  const a = s.activity;
  return a.kind === 'moving' ? a.to : a.kind === 'inside' ? a.venueId : a.at;
}

/** 告知・環境トラブルなど、時刻が来たら起きること。割り込みを出したら true */
function announcements(ctx: SimCtx, s: SimState, emit: Emit): boolean {
  // 押し・巻き（スマホなしだと、元の開演時刻に現地で気づくまで分からない）
  ctx.world.shifts.forEach((sh, i) => {
    if (s.shiftsAnnounced[i]) return;
    const when = s.noNews ? Math.max(sh.announceAt, ctx.idx.byId.get(sh.fromActId)!.start) : sh.announceAt;
    if (s.t >= when) {
      s.shiftsAnnounced[i] = true;
      emit({ t: s.t, type: 'shift', venueId: sh.venueId, fromActId: sh.fromActId, delta: sh.delta, cause: sh.cause });
    }
  });
  for (let i = 0; i < ctx.world.troubles.length; i++) {
    if (s.troublesFired[i]) continue;
    const tr = ctx.world.troubles[i];
    const def = troubleDef(tr.defId);
    if (def.trigger === 'time' && s.t >= tr.at) {
      // 人混み・通行止め：通知だけ。見積もりにも自動で入る
      s.troublesFired[i] = true;
      emit({ t: s.t, type: 'trouble', index: i, defId: def.id });
      applyEffects(s, def.effects, tr, def.id);
    }
    if (def.trigger === 'gear' && s.t >= tr.at) {
      s.troublesFired[i] = true;
      emit({ t: s.t, type: 'trouble', index: i, defId: def.id });
    }
    if (def.trigger === 'cancel' && tr.actId) {
      const when = s.noNews ? Math.max(tr.at, ctx.world.times[tr.actId].start) : tr.at;
      if (s.t < when) continue;
      s.troublesFired[i] = true;
      s.cancelKnown.push(tr.actId);
      emit({ t: s.t, type: 'trouble', index: i, defId: def.id });
      emit({ t: s.t, type: 'cancel', actId: tr.actId });
      const tg = target(s, tr.actId);
      if (tg && (tg.status === 'pending' || tg.status === 'backup')) {
        const wasPending = tg.status === 'pending';
        tg.status = 'cancelled';
        // 観に行く予定だった組なら、△へ切り替えるか聞く
        if (wasPending && tg.mark !== 'none') {
          const planB = findPlanB(ctx, s, hereOf(ctx, s));
          raise(s, emit, { kind: 'cancelled', actId: tr.actId, planBActId: planB?.id, options: planB ? ['planB', 'accept'] : ['accept'] });
          return true;
        }
      }
    }
  }
  return false;
}

function tick(ctx: SimCtx, s: SimState, emit: Emit) {
  if (announcements(ctx, s, emit)) return;
  finalizeTargets(ctx, s, false);
  for (let guard = 0; guard < 10; guard++) {
    if (!decide(ctx, s, emit)) break;
    if (s.decision) return; // 割り込み：この分はまだ消費しない
  }
  account(ctx, s);
  s.t += 1;
  if (s.t >= ctx.world.dayEnd) {
    finalizeTargets(ctx, s, true);
    s.finished = true;
    emit({ t: s.t, type: 'end' });
  }
}

// ---------- 公開API ----------

/** dt 分進める。割り込みが出るか一日が終わったら途中で止まる */
export function step(ctx: SimCtx, state: SimState, dt: number): { state: SimState; events: SimEvent[] } {
  const s = structuredClone(state);
  const events: SimEvent[] = [];
  const emit: Emit = (e) => {
    events.push(e);
    s.log.push(e);
  };
  for (let i = 0; i < dt; i++) {
    if (s.decision || s.finished) break;
    tick(ctx, s, emit);
  }
  return { state: s, events };
}

/**
 * 当日の行き先を自分で変える（地図の会場から）。
 * 別の会場：今いる場所を出てそこへ向かい、着いたら今やっている（次の）組に入る。予定はそのあとで再開する。
 * 今いる会場：今の組を最後まで観る（予定のために途中で抜けない）。
 */
export function goTo(ctx: SimCtx, state: SimState, venueId: string): { state: SimState; events: SimEvent[] } {
  if (state.decision || state.finished) return { state, events: [] };
  const s = structuredClone(state);
  const events: SimEvent[] = [];
  const emit: Emit = (e) => {
    events.push(e);
    s.log.push(e);
  };
  const a = s.activity;
  if (a.kind === 'inside' && a.venueId === venueId) {
    const p = playingAt(ctx, venueId, s.t) ?? actToJoin(ctx, s, venueId);
    if (p) {
      let tg = target(s, p.id);
      if (!tg) s.targets.push((tg = { actId: p.id, mark: 'none', status: 'pending' }));
      s.stayCommitted = p.id;
      s.leaveAt = null;
    }
    emit({ t: s.t, type: 'goTo', venueId, stay: true });
    return { state: s, events };
  }
  s.manualTo = venueId;
  s.waitingFor = null;
  s.leaveAt = null;
  s.stayCommitted = null;
  emit({ t: s.t, type: 'goTo', venueId, stay: false });
  // 休憩中なら切り上げる（回復はそこまで）
  if (a.kind === 'resting') s.activity = { kind: 'outside', at: a.at };
  return { state: s, events };
}

/** 割り込みに答える */
export function choose(ctx: SimCtx, state: SimState, choice: Choice): { state: SimState; events: SimEvent[] } {
  const d = state.decision;
  if (!d) throw new Error('no pending decision');
  if (!(d.options as Choice[]).includes(choice)) throw new Error(`invalid choice: ${choice}`);
  const s = structuredClone(state);
  const events: SimEvent[] = [];
  const emit: Emit = (e) => {
    events.push(e);
    s.log.push(e);
  };
  s.decision = null;
  emit({ t: s.t, type: 'choice', choice });
  if (d.kind === 'trouble') {
    const tr = ctx.world.troubles[d.index];
    const opt = troubleDef(d.defId).options!.find((o) => o.id === choice)!;
    applyTroubleOption(ctx, s, emit, tr, d.defId, opt);
  } else if (d.kind === 'cancelled') {
    if (choice === 'planB' && d.planBActId) target(s, d.planBActId)!.status = 'pending';
  } else if (d.kind === 'earlyLeave') {
    if (choice === 'leaveLastSong') s.leaveAt = s.t;
    else s.stayCommitted = d.actId;
  } else if (choice === 'planB' && d.planBActId) {
    target(s, d.planBActId)!.status = 'pending';
  } else if (choice === 'wait' && d.kind === 'regulated') {
    // 入れ替えを待つ：その組が終わるまで外で粘る。空いたら入る
    target(s, d.actId)!.status = 'pending';
  } else if (choice === 'rest') {
    startRest(ctx, s, emit, false);
  }
  return { state: s, events };
}

function applyTroubleOption(ctx: SimCtx, s: SimState, emit: Emit, tr: TroubleInstance, defId: string, opt: TroubleOption) {
  s.money -= opt.cost ?? 0;
  applyEffects(s, opt.effects, tr, defId);
  if (opt.busy) {
    // 場内にいたら一度出る（再入場はまたドリンク代）
    if (s.activity.kind === 'inside') exitVenue(ctx, s, emit, !!playingAt(ctx, s.activity.venueId, s.t));
    const at = hereOf(ctx, s);
    s.activity = { kind: 'busy', at, until: s.t + opt.busy, reason: opt.id };
    s.waitingFor = null;
  }
}

/** 一日を最後まで回す（テスト・CLI・バランス調整用） */
export function runToEnd(
  ctx: SimCtx,
  state: SimState,
  policy: (d: Decision, s: SimState) => Choice = defaultPolicy,
): SimState {
  let s = state;
  for (let guard = 0; guard < 10000 && !s.finished; guard++) {
    if (s.decision) s = choose(ctx, s, policy(s.decision, s)).state;
    else s = step(ctx, s, 60).state;
  }
  return s;
}

export function defaultPolicy(d: Decision): Choice {
  if (d.kind === 'earlyLeave') return 'leaveLastSong';
  // トラブルはお金で解決できるなら払う（options は払えるものだけ。先頭が有料の対処）
  if (d.kind === 'trouble') return d.options[0];
  if (d.kind === 'cancelled') return d.options[0];
  return d.options.includes('planB') ? 'planB' : d.options.includes('wait') ? 'wait' : 'rest';
}
