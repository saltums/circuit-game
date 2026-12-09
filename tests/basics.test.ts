import { describe, expect, it } from 'vitest';
import {
  CITIES, NAMES, RULES, Rng, activeClosure, closureOf, entryCutoff, arrivalDeadline, fillRate, generateTimetable,
  hashRand, mulberry32, songIndexAt, newDay, planTravelTime, regLevel, stairFloors, timeFactor, travelTime, venueById,
} from '../src/core';
import { act, city } from './helpers';

describe('rng', () => {
  it('同じシードなら同じ列', () => {
    const a = mulberry32(42), b = mulberry32(42);
    for (let i = 0; i < 10; i++) expect(a()).toBe(b());
  });
  it('Rng.int は範囲内', () => {
    const r = new Rng(7);
    for (let i = 0; i < 500; i++) {
      const x = r.int(5, 15);
      expect(x).toBeGreaterThanOrEqual(5);
      expect(x).toBeLessThanOrEqual(15);
    }
  });
  it('hashRand はキーごとに安定し、キーが違えば値も違う', () => {
    expect(hashRand(1, 'pop', 'v1-01')).toBe(hashRand(1, 'pop', 'v1-01'));
    expect(hashRand(1, 'pop', 'v1-01')).not.toBe(hashRand(1, 'pop', 'v1-02'));
    expect(hashRand(1, 'pop', 'v1-01')).not.toBe(hashRand(2, 'pop', 'v1-01'));
  });
});

describe('都市データ', () => {
  it('会場5つ＋駅の全15ペアに徒歩2〜6分の辺がある', () => {
    const ids = [city.station.id, ...city.venues.map((v) => v.id)];
    expect(city.edges).toHaveLength(15);
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const e = city.edges.filter((e) => (e.from === ids[i] && e.to === ids[j]) || (e.from === ids[j] && e.to === ids[i]));
        expect(e, `${ids[i]}-${ids[j]}`).toHaveLength(1);
        expect(e[0].walk).toBeGreaterThanOrEqual(2);
        expect(e[0].walk).toBeLessThanOrEqual(6);
      }
  });
});

describe('generate', () => {
  const tt = generateTimetable(city, 123456, RULES, NAMES);
  it('同じシードなら同じタイテ', () => {
    expect(generateTimetable(city, 123456, RULES, NAMES)).toEqual(tt);
    expect(generateTimetable(city, 654321, RULES, NAMES)).not.toEqual(tt);
  });
  it('会場ごとに8〜9枠、持ち時間25〜30分、転換15分以上で21:00近くまで埋める、開始は5〜15分ずれ', () => {
    for (const v of city.venues) {
      const list = tt.acts.filter((a) => a.venueId === v.id);
      expect(list.length).toBeGreaterThanOrEqual(8);
      expect(list.length).toBeLessThanOrEqual(9);
      expect(list[0].start - 720).toBeGreaterThanOrEqual(5);
      expect(list[0].start - 720).toBeLessThanOrEqual(15);
      list.forEach((a, i) => {
        expect(a.end - a.start).toBeGreaterThanOrEqual(25);
        expect(a.end - a.start).toBeLessThanOrEqual(30);
        expect(a.songs).toBeGreaterThanOrEqual(5);
        expect(a.songs).toBeLessThanOrEqual(6);
        expect(a.end).toBeLessThanOrEqual(1260);
        if (i > 0) expect(a.start - list[i - 1].end).toBeGreaterThanOrEqual(15);
      });
      expect(list[list.length - 1].end).toBeGreaterThanOrEqual(1200);
    }
  });
  it('出番のある各時間帯に人気0.9以上が1組以上いる', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const t = generateTimetable(city, seed, RULES, NAMES);
      for (let h = 720; h < 1260; h += 60) {
        const inHour = t.acts.filter((a) => a.start >= h && a.start < h + 60);
        if (inHour.length) expect(inHour.some((a) => a.popularity >= 0.9), `seed ${seed} ${h}`).toBe(true);
      }
    }
  });
  it('バンド名は重複しない', () => {
    expect(new Set(tt.acts.map((a) => a.name)).size).toBe(tt.acts.length);
  });
  it('もじり名は人気上位に約35%。設定で切れる', () => {
    const parody = new Set(NAMES.parody);
    const used = tt.acts.filter((a) => parody.has(a.name));
    expect(used.length).toBe(Math.round(tt.acts.length * RULES.names.parodyRatio));
    expect(Math.min(...used.map((a) => a.popularity))).toBeGreaterThanOrEqual(
      Math.max(...tt.acts.filter((a) => !parody.has(a.name)).map((a) => a.popularity)),
    );
    const off = generateTimetable(city, 123456, { ...RULES, names: { ...RULES.names, parody: false } }, NAMES);
    expect(off.acts.some((a) => parody.has(a.name))).toBe(false);
  });
});

describe('travel', () => {
  const R = { ...RULES, travel: { ...RULES.travel } };
  const noWait = { luggage: false, elevatorWait: () => 0 };
  it('同じ場所は0分', () => {
    expect(travelTime(city, 'v1', 'v1', noWait, R)).toBe(0);
  });
  it('ceil(徒歩×1.5) ＋ 階数ペナルティ（B1→B2：3分×1.5=4.5→5, +1, +2 = 8）', () => {
    expect(travelTime(city, 'v1', 'v2', noWait, R)).toBe(8);
    expect(travelTime(city, 'v2', 'v1', noWait, R)).toBe(8);
  });
  it('駅・1Fはペナルティ0（駅→v5：6×1.5=9）', () => {
    expect(travelTime(city, 'st', 'v5', noWait, R)).toBe(9);
  });
  it('4F以上はエレベーター待ちが足される', () => {
    const base = travelTime(city, 'v3', 'v4', noWait, R); // 3×1.5=4.5→5, +4, +5 = 14
    expect(base).toBe(14);
    expect(travelTime(city, 'v3', 'v4', { luggage: false, elevatorWait: () => 3 }, R)).toBe(20);
    expect(travelTime(city, 'v1', 'v2', { luggage: false, elevatorWait: () => 3 }, R)).toBe(8); // 地下は待ちなし
  });
  it('荷物ありは徒歩分が1.1倍', () => {
    // v1→v4：2×1.5×1.1=3.3→4, +1, +5, +待ち2 = 12
    expect(planTravelTime(city, 'v1', 'v4', true, R)).toBe(12);
    expect(planTravelTime(city, 'v1', 'v4', false, R)).toBe(11);
  });
  it('階段の体力消費はエレベーターの会場では0', () => {
    expect(stairFloors(venueById(city, 'v2'), R)).toBe(2);
    expect(stairFloors(venueById(city, 'v4'), R)).toBe(0);
    expect(stairFloors(venueById(city, 'v5'), R)).toBe(0);
  });
});

describe('regulation', () => {
  it('時間帯係数は12時0.6 → 18時以降1.0', () => {
    expect(timeFactor(720, RULES)).toBeCloseTo(0.6);
    expect(timeFactor(900, RULES)).toBeCloseTo(0.8);
    expect(timeFactor(1080, RULES)).toBeCloseTo(1.0);
    expect(timeFactor(1200, RULES)).toBeCloseTo(1.0);
  });
  it('充足率と3段階', () => {
    const v5 = venueById(city, 'v5')!; // cap 80
    const a = act('x', 'v5', 1080, 1110);
    expect(fillRate(a, v5, 0.15, RULES)).toBeCloseTo(0.75);
    expect(regLevel(0.99, RULES)).toBe(0);
    expect(regLevel(1.0, RULES)).toBe(1);
    expect(regLevel(1.49, RULES)).toBe(1);
    expect(regLevel(1.5, RULES)).toBe(2);
  });
  it('締め切り：規制なし=終演まで入れる（計画上は5分前着）、Lv1=15分前、Lv2=前の組の開演', () => {
    expect(entryCutoff(800, 830, 0, 755, RULES)).toBe(830);
    expect(arrivalDeadline(800, 830, 0, 755, RULES)).toBe(795);
    expect(entryCutoff(800, 830, 1, 755, RULES)).toBe(785);
    expect(entryCutoff(800, 830, 2, 755, RULES)).toBe(755);
    expect(entryCutoff(800, 830, 2, undefined, RULES)).toBe(770);
  });
  it('締め出し区間は (締め切り, 終演) の間', () => {
    const c = closureOf('x', 800, 830, 2, 755, RULES)!;
    expect(activeClosure(755, [c])).toBeNull(); // ちょうど締め切りならまだ入れる
    expect(activeClosure(756, [c])).toBe(c);
    expect(activeClosure(829, [c])).toBe(c);
    expect(activeClosure(830, [c])).toBeNull();
    expect(closureOf('x', 800, 830, 0, 755, RULES)).toBeNull();
  });
});

describe('newDay', () => {
  it('都市IDとシードから文脈が作れる', () => {
    const ctx = newDay('shimokita', 1);
    expect(ctx.tt.acts.length).toBeGreaterThan(38);
    expect(ctx.idx.byVenue.get('v1')!.length).toBeGreaterThanOrEqual(8);
    expect(() => newDay('osaka', 1)).toThrow();
    expect(CITIES.shimokita.venues).toHaveLength(5);
  });
});

describe('曲名', () => {
  it('どの組にも曲数ぶんの曲名があり、同じシードなら同じ', () => {
    const a = newDay('shimokita', 4242);
    const b = newDay('shimokita', 4242);
    for (const act of a.tt.acts) {
      expect(act.songTitles?.length).toBe(act.songs);
      expect(new Set(act.songTitles).size).toBe(act.songs);
    }
    expect(a.tt.acts.map((x) => x.songTitles)).toEqual(b.tt.acts.map((x) => x.songTitles));
  });
  it('演奏中の曲番号は 0〜songs-1 に収まる', () => {
    expect(songIndexAt(0, 30, 6, -5)).toBe(0);
    expect(songIndexAt(0, 30, 6, 0)).toBe(0);
    expect(songIndexAt(0, 30, 6, 29)).toBe(5);
    expect(songIndexAt(0, 30, 6, 99)).toBe(5);
  });
});
