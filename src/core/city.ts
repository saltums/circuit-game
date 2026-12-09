// 都市マスタの参照ヘルパ。
import type { Act, City, LocId, Timetable, Venue } from './types';

export function venueById(city: City, id: LocId): Venue | undefined {
  return city.venues.find((v) => v.id === id);
}

/** 基礎徒歩分（無向グラフ）。同じ場所なら 0 */
export function walkMinutes(city: City, a: LocId, b: LocId): number {
  if (a === b) return 0;
  const e = city.edges.find((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
  if (!e) throw new Error(`edge not found: ${a}-${b}`);
  return e.walk;
}

/** 時刻表を引きやすくした索引 */
export type TimetableIndex = {
  byId: Map<string, Act>;
  byVenue: Map<string, Act[]>; // 開始時刻順
  /** 同じ会場の1つ前の組 */
  prev: Map<string, Act | undefined>;
  /** 同じ会場の次の組 */
  next: Map<string, Act | undefined>;
};

export function indexTimetable(tt: Timetable): TimetableIndex {
  const byId = new Map<string, Act>();
  const byVenue = new Map<string, Act[]>();
  for (const a of tt.acts) {
    byId.set(a.id, a);
    if (!byVenue.has(a.venueId)) byVenue.set(a.venueId, []);
    byVenue.get(a.venueId)!.push(a);
  }
  const prev = new Map<string, Act | undefined>();
  const next = new Map<string, Act | undefined>();
  for (const list of byVenue.values()) {
    list.sort((x, y) => x.start - y.start);
    list.forEach((a, i) => {
      prev.set(a.id, list[i - 1]);
      next.set(a.id, list[i + 1]);
    });
  }
  return { byId, byVenue, prev, next };
}

export function fmtTime(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}
