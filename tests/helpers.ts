// テスト用：手書きの小さなタイテを作る
import { makeCtx, RULES, CITIES, type Act, type Rules } from '../src/core';

export const city = CITIES.shimokita;

export function act(id: string, venueId: string, start: number, end: number, popularity = 0.2, songs = 5): Act {
  return { id, venueId, name: id, start, end, songs, popularity, icon: { shape: 'circle', color: '#000' } };
}

export function ctxOf(acts: Act[], seed = 1, rules: Rules = RULES) {
  return makeCtx(city, { seed, cityId: city.cityId, acts }, rules);
}

/** 押し巻き・揺らぎなしのルール（決まった結果を確かめたいテスト用） */
export const CALM: Rules = {
  ...RULES,
  popularity: { ...RULES.popularity, jitter: 0 },
  shifts: { ...RULES.shifts, countMax: 0 },
  troubles: { ...RULES.troubles, countWeights: [1, 0, 0] },
  travel: { ...RULES.travel, elevatorWaitMax: 0, elevatorPlanWait: 0 },
  regulation: { ...RULES.regulation, crowdNoise: 0 },
};
