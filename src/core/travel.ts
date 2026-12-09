// 移動時間（§3.2, §3.7）。
//   移動時間 = ceil(基礎徒歩分 × 1.5 × 荷物係数) + 階数ペナルティ(出発) + 階数ペナルティ(到着)
//   階数ペナルティ = |階数| × 1分（地上1F・駅は 0）
//   4F以上はエレベーター待ち 0〜3分を追加
import { venueById, walkMinutes } from './city';
import type { City, LocId, Rules, Venue } from './types';

/** 階数ペナルティの対象になる階の数（1F = 0, B1 = 1, 4F = 4） */
export function floorsAway(v: Venue | undefined): number {
  if (!v || v.floor === 1) return 0;
  return Math.abs(v.floor); // 要件どおり |階数|（B2 = 2, 5F = 5）
}

export function hasElevator(v: Venue | undefined, rules: Rules): boolean {
  return !!v && v.floor >= rules.travel.elevatorFloor;
}

/** 階段で上り下りする階の数（体力 −1/階）。エレベーターの会場は 0 */
export function stairFloors(v: Venue | undefined, rules: Rules): number {
  if (!v || hasElevator(v, rules)) return 0;
  return floorsAway(v);
}

export type TravelOptions = {
  luggage: boolean;
  /** エレベーター待ち（分）。計画では期待値、当日はシード乱数 */
  elevatorWait: (venueId: string) => number;
};

export function travelTime(city: City, from: LocId, to: LocId, opts: TravelOptions, rules: Rules): number {
  if (from === to) return 0;
  const r = rules.travel;
  const walk = walkMinutes(city, from, to);
  const base = Math.ceil(walk * r.walkFactor * (opts.luggage ? r.luggageFactor : 1) - 1e-9);
  let t = base;
  for (const id of [from, to]) {
    const v = venueById(city, id);
    t += floorsAway(v) * r.floorPenaltyPerFloor;
    if (hasElevator(v, rules)) t += opts.elevatorWait(id);
  }
  return t;
}

/** 計画フェーズ用：エレベーター待ちは期待値で見積もる */
export function planTravelTime(city: City, from: LocId, to: LocId, luggage: boolean, rules: Rules): number {
  return travelTime(city, from, to, { luggage, elevatorWait: () => rules.travel.elevatorPlanWait }, rules);
}
