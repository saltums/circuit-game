// 自動で計画を組むプレイヤー。CLI・テスト・バランス調整（M5 の受け入れ基準の確認）に使う。
import { legBetween, planDeadline, planLevel, type Ctx } from './planner';
import { choose, crowdOf, defaultPolicy, goTo, step, type SimCtx, type SimState } from './simulate';
import { planTravelTime } from './travel';
import type { Act, Plan } from './types';

/** 何も考えないプレイ：人気の高い順に★3つ・◎5つ。移動や時間の重なりは見ない */
export function naivePlan(ctx: Ctx): Plan {
  const byPop = ctx.tt.acts.slice().sort((a, b) => b.popularity - a.popularity || a.start - b.start);
  const marks: Plan['marks'] = {};
  byPop.slice(0, 3).forEach((a) => (marks[a.id] = 'must'));
  byPop.slice(3, 8).forEach((a) => (marks[a.id] = 'want'));
  return { marks, rests: [], stationLocker: false };
}

export type SmartOptions = { stationLocker?: boolean; allowEarlyLeave?: boolean };

/**
 * 上手いプレイ：間に合う組み合わせだけをつないだ中で「人気の合計」が最大の並びを選ぶ（DP）。
 * 入場のたびに少し減点してドリンク代の上限を意識させる。
 * 人気上位3組を★、残りを◎。規制のかかりそうな組には、近い時間の別会場を△に置く。
 */
export function smartPlan(ctx: Ctx, opts: SmartOptions = {}): Plan {
  const stationLocker = opts.stationLocker ?? false;
  const luggage = !stationLocker;
  const start = ctx.rules.day.start + (stationLocker ? ctx.rules.locker.startDelay : 0);
  const st = ctx.city.station.id;
  const acts = ctx.tt.acts.slice().sort((a, b) => a.start - b.start);
  const maxEntries = Math.floor(ctx.rules.money.initial / ctx.rules.money.drink);
  const okLeg = (prev: Act | null, a: Act) => {
    const leg = legBetween(ctx, prev, a, st, start, luggage);
    return { ok: leg.status === 'ok' || (opts.allowEarlyLeave !== false && leg.status === 'earlyLeave'), leg };
  };
  const value = (a: Act) => 1 + a.popularity;

  // best[i][e] = i で終わる並びで入場 e 回のときの最大価値
  const NEG = -Infinity;
  const best: number[][] = acts.map(() => new Array(maxEntries + 1).fill(NEG));
  const from: ([number, number] | null)[][] = acts.map(() => new Array(maxEntries + 1).fill(null));
  acts.forEach((a, i) => {
    const first = okLeg(null, a);
    if (first.ok) best[i][1] = value(a) - (first.leg.status === 'earlyLeave' ? 0.3 : 0);
    for (let j = 0; j < i; j++) {
      const b = acts[j];
      if (b.start >= a.start) continue;
      const { ok, leg } = okLeg(b, a);
      if (!ok) continue;
      const de = leg.stay ? 0 : 1;
      const cost = leg.status === 'earlyLeave' ? 0.3 : 0;
      for (let e = 1; e + de <= maxEntries; e++) {
        if (best[j][e] === NEG) continue;
        const v = best[j][e] + value(a) - cost - de * 0.05;
        if (v > best[i][e + de]) {
          best[i][e + de] = v;
          from[i][e + de] = [j, e];
        }
      }
    }
  });

  let bi = -1;
  let be = -1;
  acts.forEach((_, i) =>
    best[i].forEach((v, e) => {
      if (v > NEG && (bi < 0 || v > best[bi][be])) {
        bi = i;
        be = e;
      }
    }),
  );
  const chain: Act[] = [];
  let cur: [number, number] | null = bi >= 0 ? [bi, be] : null;
  while (cur) {
    chain.unshift(acts[cur[0]]);
    cur = from[cur[0]][cur[1]];
  }

  const marks: Plan['marks'] = {};
  const top = chain.slice().sort((a, b) => b.popularity - a.popularity);
  top.forEach((a, i) => (marks[a.id] = i < ctx.rules.plan.maxMust ? 'must' : 'want'));

  // 規制が怪しい組に△を1つずつ
  for (const a of chain) {
    if (planLevel(ctx, a) === 0) continue;
    const alt = acts
      .filter((b) => b.venueId !== a.venueId && !marks[b.id] && Math.abs(b.start - a.start) <= 20)
      .sort((x, y) => y.popularity - x.popularity)[0];
    if (alt) marks[alt.id] = 'planB';
  }
  return { marks, rests: [], stationLocker };
}

/**
 * 当日も自分で動くプレイヤー（R5 の効き目を測る）。
 * 計画は smartPlan のまま。予定まで25分以上あいて外で待っているときは、近くで今やっている
 * 空いている組のうち一番人気の会場へ行く。規制で弾かれたら△、無ければ入れ替えを待つ。
 */
export function runActive(ctx: SimCtx, state: SimState): SimState {
  let s = state;
  for (let guard = 0; guard < 20000 && !s.finished; guard++) {
    if (s.decision) {
      const d = s.decision;
      const c = d.kind === 'regulated' ? (d.options.includes('planB') ? 'planB' : 'wait') : defaultPolicy(d);
      s = choose(ctx, s, c).state;
      continue;
    }
    const a = s.activity;
    if (a.kind === 'outside' && !s.waitingFor && !s.manualTo) {
      const next = s.targets
        .filter((tg) => tg.status === 'pending')
        .map((tg) => ctx.idx.byId.get(tg.actId)!)
        .sort((x, y) => x.start - y.start)[0];
      const free = next ? planDeadline(ctx, next) - s.t - 10 : 999;
      if (free >= 25) {
        let best: { vid: string; pop: number } | null = null;
        for (const v of ctx.city.venues) {
          if (v.id === a.at) continue;
          const p = (ctx.idx.byVenue.get(v.id) ?? []).find((x) => {
            const tm = ctx.world.times[x.id];
            return tm.start <= s.t + 3 && tm.end - s.t >= 15 && !(x.id in ctx.world.cancelled);
          });
          if (!p || crowdOf(ctx, v.id, s.t) >= 0.85) continue;
          if (planTravelTime(ctx.city, a.at, v.id, s.luggage, ctx.rules) > Math.min(8, free - 15)) continue;
          if (!best || p.popularity > best.pop) best = { vid: v.id, pop: p.popularity };
        }
        if (best) {
          s = goTo(ctx, s, best.vid).state;
          continue;
        }
      }
    }
    s = step(ctx, s, 3).state;
  }
  return s;
}
