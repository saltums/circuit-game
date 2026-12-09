import { describe, expect, it } from 'vitest';
import {
  RULES, analyzePlan, crowdOf, goTo, buildWorld, choose, createSim, cycleMark, naivePlan, newDay, runToEnd, scoreSim, smartPlan, step,
  watchFraction, type Plan,
} from '../src/core';
import { CALM, act, ctxOf } from './helpers';

const plan = (marks: Plan['marks'], extra: Partial<Plan> = {}): Plan => ({ marks, rests: [], stationLocker: false, ...extra });

// v1→v2 の移動は 8分（3×1.5×1.1=4.95→5, B1 +1, B2 +2）。v1→v5 は 8分（4×1.65=6.6→7, +1）
describe('planner：移動ブロックと衝突', () => {
  const A = act('A', 'v1', 780, 810); // 13:00-13:30、5曲 → ラスト1曲は 13:24〜
  it('間に合う', () => {
    const ctx = ctxOf([A, act('B', 'v2', 830, 860)], 1, CALM);
    const leg = analyzePlan(ctx, plan({ A: 'want', B: 'want' })).legs[1];
    expect(leg).toMatchObject({ travel: 8, deadline: 825, leaveBy: 817, status: 'ok' });
  });
  it('ラスト1曲を削れば間に合う', () => {
    const ctx = ctxOf([A, act('B', 'v2', 820, 850)], 1, CALM);
    const leg = analyzePlan(ctx, plan({ A: 'want', B: 'want' })).legs[1];
    expect(leg).toMatchObject({ leaveBy: 807, status: 'earlyLeave', lostMinutes: 3 });
  });
  it('間に合わない', () => {
    const ctx = ctxOf([A, act('B', 'v2', 810, 840)], 1, CALM);
    expect(analyzePlan(ctx, plan({ A: 'want', B: 'want' })).legs[1].status).toBe('conflict');
  });
  it('同じ会場は居座り（移動0・入場1回）', () => {
    const ctx = ctxOf([A, act('A2', 'v1', 825, 855), act('A3', 'v1', 870, 900)], 1, CALM);
    const an = analyzePlan(ctx, plan({ A: 'want', A3: 'want' }));
    expect(an.legs[1]).toMatchObject({ stay: true, status: 'ok' });
    expect(an.estimatedEntries).toBe(1);
  });
  it('Lv2 の組は、前の組が始まると混んで入れなくなる（その直前が締め切り）', () => {
    // v5(cap80) 15:00 人気1.0 → 充足率4.0。前の組 P が始まると P の客＋X の早い客で満員に近づく
    const ctx = ctxOf([act('P', 'v5', 850, 880), act('X', 'v5', 900, 930, 1.0)], 1, CALM);
    const leg = analyzePlan(ctx, plan({ X: 'must' })).legs[0];
    expect(leg).toMatchObject({ level: 2, deadline: 849 });
  });
  it('★は3つまで。タップで なし→★→◎→△→なし、★が埋まっていれば◎から', () => {
    const ctx = ctxOf([A], 1, CALM);
    let p = plan({ a: 'must', b: 'must', c: 'must', d: 'must' });
    expect(analyzePlan(ctx, p).errors.length).toBe(1);
    p = plan({});
    const seq = [p];
    for (let i = 0; i < 4; i++) seq.push(cycleMark(seq[seq.length - 1], 'A', RULES));
    expect(seq.map((x) => x.marks.A)).toEqual([undefined, 'must', 'want', 'planB', undefined]);
    expect(cycleMark(plan({ a: 'must', b: 'must', c: 'must' }), 'A', RULES).marks.A).toBe('want');
  });
  it('休憩は12:00〜13:30だと+15分、予定の組とぶつかると知らせる', () => {
    const ctx = ctxOf([A], 1, CALM);
    const an = analyzePlan(ctx, plan({ A: 'want' }, { rests: [750, 900] }));
    expect(an.rests[0]).toMatchObject({ start: 750, end: 795, conflictsWith: ['A'] });
    expect(an.rests[1]).toMatchObject({ start: 900, end: 930, conflictsWith: [] });
  });
});

describe('simulate：当日の進行', () => {
  it('計画どおりなら両方とも最後まで観て、ドリンク代は2回分', () => {
    const ctx = ctxOf([act('A', 'v1', 780, 810), act('B', 'v2', 830, 860)], 1, CALM);
    const sim = createSim(ctx, plan({ A: 'must', B: 'want' }));
    const end = runToEnd(sim.ctx, sim.state);
    const sc = scoreSim(sim.ctx, end);
    expect(sc.acts.map((a) => [a.actId, a.kind])).toEqual([['A', 'full'], ['B', 'full']]);
    expect(end.money).toBe(5000 - 1200);
    expect(sc.total).toBe(45);
    expect(end.interrupts).toBe(0);
  });

  it('step は渡した state を書き換えない', () => {
    const ctx = ctxOf([act('A', 'v1', 780, 810)], 1, CALM);
    const sim = createSim(ctx, plan({ A: 'want' }));
    const before = JSON.stringify(sim.state);
    step(sim.ctx, sim.state, 120);
    expect(JSON.stringify(sim.state)).toBe(before);
  });

  // 早抜け判断と入場規制の連鎖：
  //   A v1 14:12-14:42（ラスト1曲 14:36〜）→ X v5 15:00-15:30 人気0.3（充足率1.2）
  //   計画上の締め切り 14:45、出発 14:37 → ラスト1曲を削れば間に合う。
  //   実際の混雑は 14:50 に満員になる（開演60分前から集まる）。最後まで観ると 14:50 着で弾かれる
  const chain = () =>
    ctxOf([
      act('A', 'v1', 852, 882),
      act('X', 'v5', 900, 930, 0.3),
      act('Y', 'v5', 990, 1020, 0.1),
      act('B', 'v2', 905, 935, 0.1),
    ], 1, CALM);
  const chainPlan = plan({ A: 'want', X: 'want', B: 'planB' });

  it('ラスト1曲が始まった時点で「抜ける／最後まで観る」を聞かれる', () => {
    const sim = createSim(chain(), chainPlan);
    const { state } = step(sim.ctx, sim.state, 600);
    expect(state.t).toBe(876);
    expect(state.decision).toMatchObject({ kind: 'earlyLeave', actId: 'A', nextActId: 'X' });
  });

  it('ラスト1曲で抜ける → 次の組に間に合う', () => {
    const sim = createSim(chain(), chainPlan);
    const end = runToEnd(sim.ctx, sim.state, () => 'leaveLastSong');
    const sc = scoreSim(sim.ctx, end);
    expect(sc.acts.find((a) => a.actId === 'A')).toMatchObject({ kind: 'partial', songsSeen: 4 });
    expect(sc.acts.find((a) => a.actId === 'X')!.kind).toBe('full');
    expect(end.rejections).toBe(0);
  });

  it('最後まで観る → 規制で弾かれ、プランB／入れ替えを待つ／休む を選べる', () => {
    const sim = createSim(chain(), chainPlan);
    let s = step(sim.ctx, sim.state, 600).state;
    s = choose(sim.ctx, s, 'stayToEnd').state;
    s = step(sim.ctx, s, 600).state;
    expect(s.decision).toMatchObject({ kind: 'regulated', actId: 'X', planBActId: 'B', options: ['planB', 'wait', 'rest'] });
    expect(s.rejections).toBe(1);

    const viaB = runToEnd(sim.ctx, choose(sim.ctx, s, 'planB').state);
    const scB = scoreSim(sim.ctx, viaB);
    expect(scB.acts.find((a) => a.actId === 'A')!.kind).toBe('full');
    expect(scB.acts.find((a) => a.actId === 'X')!.kind).toBe('rejected');
    expect(scB.acts.find((a) => a.actId === 'B')!.fraction).toBeGreaterThan(0.8);

    // 入れ替えを待つ：ラスト1曲で抜ける人が出て、最後の1曲だけ滑り込める
    const viaWait = runToEnd(sim.ctx, choose(sim.ctx, s, 'wait').state);
    expect(scoreSim(sim.ctx, viaWait).acts.find((a) => a.actId === 'X')).toMatchObject({ kind: 'partial', songsSeen: 1 });
    expect(viaWait.rejections).toBe(1);

    const viaRest = runToEnd(sim.ctx, choose(sim.ctx, s, 'rest').state);
    expect(viaRest.log.some((e) => e.type === 'restStart' && !e.forced)).toBe(true);
  });

  it('前の組から居座っていれば、Lv2 の規制に影響されない', () => {
    const ctx = ctxOf([act('P', 'v5', 850, 880, 0.1), act('X', 'v5', 900, 930, 1.0)], 1, CALM);
    const sim = createSim(ctx, plan({ X: 'must' }));
    const end = runToEnd(sim.ctx, sim.state);
    const sc = scoreSim(sim.ctx, end);
    expect(end.rejections).toBe(0);
    // P の開演直前に入り、P の途中から X まで居座る
    expect(sc.acts.map((a) => [a.actId, a.kind])).toEqual([['P', 'partial'], ['X', 'full']]);
  });

  it('遅れて着くと Lv2 は弾かれる。★を1曲も観られないと −20', () => {
    const ctx = ctxOf([act('A', 'v1', 830, 860), act('P', 'v5', 850, 880, 0.1), act('X', 'v5', 900, 930, 1.0)], 1, CALM);
    const sim = createSim(ctx, plan({ A: 'want', X: 'must' }));
    // ★の締め切り（P の開演直前）に間に合う時刻まで A を観て、★に移る
    const end = runToEnd(sim.ctx, sim.state);
    const sc = scoreSim(sim.ctx, end);
    expect(sc.acts.find((a) => a.actId === 'A')).toMatchObject({ kind: 'partial', to: 845 });
    expect(sc.acts.find((a) => a.actId === 'X')!.kind).toBe('full');

    // 移動中に締め切りを過ぎるほど近いなら、◎は見送る
    const tight = ctxOf([act('A', 'v1', 845, 875), act('P', 'v5', 850, 880, 0.1), act('X', 'v5', 900, 930, 1.0)], 1, CALM);
    const s1 = createSim(tight, plan({ A: 'want', X: 'must' }));
    const e1 = runToEnd(s1.ctx, s1.state);
    expect(e1.targets.find((t) => t.actId === 'A')!.status).toBe('skipped');
    expect(scoreSim(s1.ctx, e1).acts.find((a) => a.actId === 'X')!.kind).toBe('full');

    // 居座りの前提が崩れる（駅ロッカーで出発が遅れ、さらに開演に間に合わない）ケース
    const late = ctxOf([act('P', 'v5', 730, 760, 0.1), act('X', 'v5', 780, 810, 1.0)], 1, CALM);
    const s2 = createSim(late, plan({ X: 'must' }, { stationLocker: true }));
    const e2 = runToEnd(s2.ctx, s2.state);
    const sc2 = scoreSim(s2.ctx, e2);
    expect(e2.rejections).toBe(1);
    expect(sc2.penalty).toBe(20);
  });

  it('所持金がなくなると入れない（入場は最大8回）', () => {
    // v1 と v2 を交互に10組
    const acts = Array.from({ length: 10 }, (_, i) => act(`a${i}`, i % 2 ? 'v2' : 'v1', 740 + i * 45, 765 + i * 45, 0.1));
    const tough = { ...CALM, stamina: { ...CALM.stamina, standingPerMin: 0, movingPerMin: 0 } }; // 体力切れを起こさない
    const ctx = ctxOf(acts, 1, tough);
    const sim = createSim(ctx, plan(Object.fromEntries(acts.map((a) => [a.id, 'want' as const]))));
    expect(analyzePlan(ctx, sim.ctx.plan).warnings.length).toBe(1);
    const end = runToEnd(sim.ctx, sim.state);
    expect(end.entries).toBe(8);
    expect(end.money).toBe(200);
    expect(end.log.filter((e) => e.type === 'noMoney')).toHaveLength(2);
  });

  it('体力が尽きると強制休憩', () => {
    const weak = { ...CALM, stamina: { ...CALM.stamina, initial: 10 } };
    const ctx = ctxOf([act('A', 'v1', 740, 770), act('A2', 'v1', 785, 815)], 1, weak);
    const sim = createSim(ctx, plan({ A: 'want', A2: 'want' }));
    const end = runToEnd(sim.ctx, sim.state);
    expect(end.log.some((e) => e.type === 'restStart' && e.forced)).toBe(true);
  });

  it('計画した休憩で体力が戻る（12時台は混雑で+15分）', () => {
    const ctx = ctxOf([act('A', 'v1', 900, 930)], 1, CALM);
    const sim = createSim(ctx, plan({ A: 'want' }, { rests: [750] }));
    const end = runToEnd(sim.ctx, sim.state);
    const rest = end.log.find((e) => e.type === 'restStart');
    expect(rest).toMatchObject({ t: 750, until: 795 });
  });
});

describe('同じシード＝同じ当日展開', () => {
  it('当日の出来事（揺らぎ・押し巻き）は計画に関係なく同じ', () => {
    const ctx = newDay('shimokita', 777);
    expect(buildWorld(ctx, 777)).toEqual(buildWorld(newDay('shimokita', 777), 777));
    const a = createSim(ctx, smartPlan(ctx));
    const b = createSim(ctx, naivePlan(ctx));
    expect(a.ctx.world).toEqual(b.ctx.world);
  });
  it('同じシード・同じ計画・同じ選択なら結果は完全に一致', () => {
    for (const seed of [1, 42, 123456]) {
      const run = () => {
        const ctx = newDay('shimokita', seed);
        const sim = createSim(ctx, smartPlan(ctx));
        const end = runToEnd(sim.ctx, sim.state);
        return { log: end.log, score: scoreSim(sim.ctx, end) };
      };
      expect(run()).toEqual(run());
    }
  });
  it('押し・巻きはどこかのシードで起きる', () => {
    const counts = Array.from({ length: 40 }, (_, i) => buildWorld(newDay('shimokita', i), i).shifts.filter((s) => s.cause === 'schedule').length);
    expect(counts.some((c) => c > 0)).toBe(true);
    expect(Math.max(...counts)).toBeLessThanOrEqual(RULES.shifts.countMax);
  });
});

describe('score', () => {
  const ctx = ctxOf([act('A', 'v1', 780, 810)], 1, CALM); // 5曲×6分
  const A = ctx.idx.byId.get('A')!;
  it('全部観れば1、ラスト1曲を捨てると 4/5.5（ラスト1曲は重み1.5）', () => {
    const all = Array.from({ length: 30 }, (_, i) => i);
    expect(watchFraction(A, all, ctx)).toEqual({ fraction: 1, songsSeen: 5 });
    const f = watchFraction(A, all.slice(0, 24), ctx);
    expect(f.fraction).toBeCloseTo(4 / 5.5);
    expect(f.songsSeen).toBe(4);
    expect(watchFraction(A, [], ctx)).toEqual({ fraction: 0, songsSeen: 0 });
  });
});

describe('バランスの目安（受け入れ基準 §9）', () => {
  it('上手いプレイ 6〜8組、何も考えないプレイ 3〜4組前後（50シード平均）', () => {
    let smart = 0, naive = 0;
    const N = 50;
    for (let seed = 1; seed <= N; seed++) {
      const ctx = newDay('shimokita', seed);
      for (const [p, add] of [[smartPlan(ctx), (n: number) => (smart += n)], [naivePlan(ctx), (n: number) => (naive += n)]] as const) {
        const sim = createSim(ctx, p);
        add(scoreSim(sim.ctx, runToEnd(sim.ctx, sim.state)).seenCount);
      }
    }
    expect(smart / N).toBeGreaterThanOrEqual(6);
    expect(smart / N).toBeLessThanOrEqual(8);
    expect(naive / N).toBeGreaterThanOrEqual(3);
    expect(naive / N).toBeLessThanOrEqual(5);
  });
});

describe('当日の行き先変更（goTo）と入れ替えの波', () => {
  const plan = (marks: Record<string, 'must' | 'want' | 'planB'>) => ({ marks, rests: [], stationLocker: false });

  it('別の会場をタップ：今の会場を出て向かい、やっている組に入る。予定はそのあと再開', () => {
    const ctx = ctxOf([act('A', 'v1', 750, 780), act('Q', 'v3', 745, 775), act('B', 'v2', 800, 830)], 1, CALM);
    const sim = createSim(ctx, plan({ A: 'want', B: 'want' }));
    let s = step(sim.ctx, sim.state, 755 - sim.state.t).state;
    expect(s.activity).toMatchObject({ kind: 'inside', venueId: 'v1' });
    const r = goTo(sim.ctx, s, 'v3');
    expect(r.events[0]).toMatchObject({ type: 'goTo', venueId: 'v3', stay: false });
    const end = runToEnd(sim.ctx, r.state);
    const sc = scoreSim(sim.ctx, end);
    const kinds = Object.fromEntries(sc.acts.map((a) => [a.actId, a.kind]));
    expect(kinds.A).toBe('partial');
    expect(kinds.Q).toBe('partial');
    expect(kinds.B).toBe('full');
  });

  it('今いる会場をタップ：予定のために抜けず、今の組を最後まで観る', () => {
    const ctx = ctxOf([act('A', 'v1', 750, 790), act('B', 'v2', 795, 825)], 1, CALM);
    const sim = createSim(ctx, plan({ A: 'want', B: 'must' }));
    let s = step(sim.ctx, sim.state, 760 - sim.state.t).state;
    s = goTo(sim.ctx, s, 'v1').state;
    const end = runToEnd(sim.ctx, s);
    const sc = scoreSim(sim.ctx, end);
    expect(sc.acts.find((a) => a.actId === 'A')!.kind).toBe('full');
    expect(end.interrupts).toBe(0);
  });

  it('人気の組の終演直後は混雑が下がる（入れ替え）', () => {
    const ctx = ctxOf([act('P', 'v5', 800, 830, 0.5), act('N', 'v5', 845, 875, 0.05)], 1, CALM);
    const sim = createSim(ctx, plan({}));
    expect(crowdOf(sim.ctx, 'v5', 820)).toBeGreaterThanOrEqual(1);
    expect(crowdOf(sim.ctx, 'v5', 831)).toBeLessThan(0.5);
  });

  it('満員の組でも、ラスト1曲で抜ける人が出ると入れることがある', () => {
    const ctx = ctxOf([act('X', 'v5', 900, 930, 0.3)], 1, CALM);
    const sim = createSim(ctx, plan({}));
    expect(crowdOf(sim.ctx, 'v5', 910)).toBeGreaterThanOrEqual(1);
    expect(crowdOf(sim.ctx, 'v5', 926)).toBeLessThan(1);
  });
});
