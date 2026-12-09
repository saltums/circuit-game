// core の入口。UI からはここだけを import する。
import cityShimokita from '../data/city_shimokita.json';
import names from '../data/names.json';
import rules from '../data/rules.json';
import { generateTimetable } from './generate';
import { makeCtx, type Ctx } from './planner';
import type { City, Names, Rules } from './types';

export const RULES: Rules = rules;
export const NAMES: Names = names;
export const CITIES: Record<string, City> = { shimokita: cityShimokita as City };

/** 都市とシードから1日分の文脈（タイテ＋索引）を作る */
export function newDay(cityId: string, seed: number, r: Rules = RULES): Ctx {
  const city = CITIES[cityId];
  if (!city) throw new Error(`unknown city: ${cityId}`);
  return makeCtx(city, generateTimetable(city, seed, r, NAMES), r);
}

export * from './types';
export * from './rng';
export * from './city';
export * from './travel';
export * from './regulation';
export * from './generate';
export * from './planner';
export * from './simulate';
export * from './score';
export * from './bots';
export * from './trouble';
