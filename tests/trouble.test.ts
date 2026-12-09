import { describe, expect, it } from 'vitest';
import {
  RULES, TROUBLE_DEFS, choose, createSim, generateTroubles, newDay, runToEnd, scoreSim, step, troubleDef,
  type Plan, type TroubleInstance,
} from '../src/core';
import { CALM, act, ctxOf } from './helpers';

const plan = (marks: Plan['marks'], extra: Partial<Plan> = {}): Plan => ({ marks, rests: [], stationLocker: false, ...extra });
// A v1 13:00-13:30 → B v2 13:50-14:20（移動8分、13:37 に出れば間に合う）
const two = () => ctxOf([act('A', 'v1', 780, 810), act('B', 'v2', 830, 860)], 1, CALM);
const sim = (troubles: TroubleInstance[], ctx = two(), p = plan({ A: 'want', B: 'want' })) => createSim(ctx, p, { troubles });
const untilDecision = (c: ReturnType<typeof sim>) => step(c.ctx, c.state, 1000).state;

describe('トラブルの発生', () => {
  it('同じシードなら同じトラブル。1日0〜2件、同じ種類（自分・環境・事故）は1件まで', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const ctx = newDay('shimokita', seed);
      const a = generateTroubles(ctx, seed);
      expect(generateTroubles(newDay('shimokita', seed), seed)).toEqual(a);
      expect(a.length).toBeLessThanOrEqual(2);
      const cats = a.map((t) => troubleDef(t.defId).category);
      expect(new Set(cats).size).toBe(cats.length);
    }
  });
  it('全種類がどこかのシードで起きる', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 300; seed++) generateTroubles(newDay('shimokita', seed), seed).forEach((t) => seen.add(t.defId));
    expect([...seen].sort()).toEqual(TROUBLE_DEFS.map((d) => d.id).sort());
  });
});

describe('自分のトラブル', () => {
  it('靴ずれ：着いたときに聞かれる。絆創膏は ¥300 と5分', () => {
    const c = sim([{ defId: 'blister', at: 700, until: 700 }]);
    const s = untilDecision(c);
    expect(s.decision).toMatchObject({ kind: 'trouble', defId: 'blister', options: ['plaster', 'endure'] });
    const after = choose(c.ctx, s, 'plaster').state;
    expect(after.money).toBe(5000 - 300);
    expect(after.activity).toMatchObject({ kind: 'busy', until: after.t + 5 });
    // 5分遅れても A には入れる
    expect(scoreSim(c.ctx, runToEnd(c.ctx, after)).acts.find((a) => a.actId === 'A')!.fraction).toBeGreaterThan(0.9);
  });
  it('靴ずれをがまんすると、移動の体力消費が2倍', () => {
    const base = runToEnd(sim([]).ctx, sim([]).state);
    const c = sim([{ defId: 'blister', at: 700, until: 700 }]);
    const s = choose(c.ctx, untilDecision(c), 'endure').state;
    expect(s.effects[0]).toMatchObject({ type: 'staminaMul', on: 'moving', mul: 2 });
    const end = runToEnd(c.ctx, s);
    expect(end.stamina).toBeLessThan(base.stamina);
  });
  it('払えない選択肢は出ない', () => {
    const c = sim([{ defId: 'blister', at: 700, until: 700 }]);
    const s0 = { ...c.state, money: 100 };
    const s = step(c.ctx, s0, 1000).state;
    expect(s.decision).toMatchObject({ options: ['endure'] });
  });
  it('スマホなし：押し巻きの告知が届かず、元の開演時刻まで知らない', () => {
    // B が10分押し（機材トラブルではなく進行の押し）。普段は20分前に告知される
    const c = sim([{ defId: 'battery', at: 700, until: 700 }]);
    c.ctx.world.shifts.push({ venueId: 'v2', fromActId: 'B', delta: 10, announceAt: 810, cause: 'schedule' });
    c.ctx.world.times.B = { start: 840, end: 870 };
    const s = untilDecision(c);
    expect(s.decision).toMatchObject({ defId: 'battery' });
    const end = runToEnd(c.ctx, choose(c.ctx, s, 'noPhone').state);
    expect(end.noNews).toBe(true);
    expect(end.log.find((e) => e.type === 'shift')!.t).toBe(830);
  });
});

describe('環境のトラブル', () => {
  it('にわか雨：降っている間に出発しようとすると聞かれる。濡れると移動+1分', () => {
    const c = sim([{ defId: 'rain', at: 790, until: 900 }]);
    const s = untilDecision(c);
    expect(s.decision).toMatchObject({ defId: 'rain', options: ['umbrella', 'wet'] });
    const end = runToEnd(c.ctx, choose(c.ctx, s, 'wet').state);
    const dep = end.log.filter((e) => e.type === 'depart').at(-1)!;
    expect(dep.type === 'depart' && dep.arriveAt - dep.t).toBe(9);
  });
  it('人混み：通知だけで、移動に2分足される（出発も2分早める）', () => {
    const c = sim([{ defId: 'crowd', at: 790, until: 900 }]);
    const end = runToEnd(c.ctx, c.state);
    expect(end.interrupts).toBe(0);
    const dep = end.log.filter((e) => e.type === 'depart').at(-1)!;
    expect(dep).toMatchObject({ t: 815, arriveAt: 825 });
    expect(scoreSim(c.ctx, end).acts.map((a) => a.kind)).toEqual(['full', 'full']);
  });
});

describe('事故のトラブル', () => {
  it('通行止め：その区間だけ+4分', () => {
    const c = sim([{ defId: 'roadClosed', at: 790, until: 900, pair: ['v2', 'v1'] }]);
    const end = runToEnd(c.ctx, c.state);
    const dep = end.log.filter((e) => e.type === 'depart').at(-1)!;
    expect(dep.type === 'depart' && dep.arriveAt - dep.t).toBe(12);
  });
  it('出演キャンセル：△に切り替えられる。★がキャンセルでも −20 はない', () => {
    const ctx = ctxOf([act('A', 'v1', 780, 810), act('X', 'v5', 900, 930), act('B', 'v2', 905, 935)], 1, CALM);
    const c = sim([{ defId: 'cancel', at: 870, until: 930, actId: 'X' }], ctx, plan({ A: 'want', X: 'must', B: 'planB' }));
    const s = untilDecision(c);
    expect(s.t).toBe(870);
    expect(s.decision).toMatchObject({ kind: 'cancelled', actId: 'X', planBActId: 'B', options: ['planB', 'accept'] });
    const end = runToEnd(c.ctx, choose(c.ctx, s, 'planB').state);
    const sc = scoreSim(c.ctx, end);
    expect(sc.acts.find((a) => a.actId === 'X')!.kind).toBe('cancelled');
    expect(sc.acts.find((a) => a.actId === 'B')!.kind).toBe('full');
    expect(sc.penalty).toBe(0);
  });
  it('機材トラブル：開演時刻になってから押しが分かる', () => {
    const ctx = two();
    const c = sim([{ defId: 'gear', at: 830, until: 840, actId: 'B', delay: 10 }], ctx);
    expect(c.ctx.world.times.B).toEqual({ start: 840, end: 870 });
    const end = runToEnd(c.ctx, c.state);
    expect(end.log.find((e) => e.type === 'shift')).toMatchObject({ t: 830, cause: 'gear', delta: 10 });
    expect(scoreSim(c.ctx, end).acts.find((a) => a.actId === 'B')!.kind).toBe('full');
  });
});

describe('割り込みの上限', () => {
  it(`割り込みが${RULES.troubles.interruptCap}回を超える日は、トラブルを自動で対処して止めない`, () => {
    const c = sim([{ defId: 'blister', at: 700, until: 700 }]);
    const s0 = { ...c.state, interrupts: RULES.troubles.interruptCap };
    const s = step(c.ctx, s0, 1000).state;
    expect(s.decision).toBeNull();
    expect(s.log.find((e) => e.type === 'autoChoice')).toMatchObject({ defId: 'blister', choice: 'plaster' });
    expect(s.money).toBe(5000 - 300 - 1200);
  });
});
