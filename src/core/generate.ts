// 出演者・タイテ生成（§3.1, §4.2）。シードが同じなら必ず同じタイテになる。
import { Rng } from './rng';
import type { Act, City, Names, Rules, Timetable } from './types';

export function generateTimetable(city: City, seed: number, rules: Rules, names: Names): Timetable {
  const rng = new Rng(seed);
  const tr = rules.timetable;
  const acts: Act[] = [];

  // 1) 枠を切る：会場ごとに開始をずらし、持ち時間＋転換で並べる。
  //    転換は「最後の組が fillUntil（21:00）ごろに終わる」長さに伸ばし、±jitter 分ばらつかせる（最低 changeoverMin）
  for (const v of city.venues) {
    const first = rules.day.start + rng.int(tr.venueOffset[0], tr.venueOffset[1]);
    const slots = rng.int(tr.slotsPerVenue[0], tr.slotsPerVenue[1]);
    const lens = Array.from({ length: slots }, () => rng.int(tr.setLength[0], tr.setLength[1]));
    const room = tr.fillUntil - first - lens.reduce((s, x) => s + x, 0);
    const base = Math.max(tr.changeoverMin, Math.floor(room / Math.max(1, slots - 1)));
    const gaps = lens.slice(1).map(() => Math.max(tr.changeoverMin, base + rng.int(-tr.changeoverJitter, tr.changeoverJitter)));
    // ばらつきで fillUntil をはみ出した分は、長い転換から削る
    let over = first + lens.reduce((s, x) => s + x, 0) + gaps.reduce((s, x) => s + x, 0) - tr.fillUntil;
    while (over > 0) {
      const i = gaps.indexOf(Math.max(...gaps));
      if (gaps[i] <= tr.changeoverMin) break;
      gaps[i]--;
      over--;
    }
    let t = first;
    for (let i = 0; i < slots; i++) {
      const len = lens[i];
      if (t + len > rules.day.end) break;
      acts.push({
        id: `${v.id}-${String(i + 1).padStart(2, '0')}`,
        venueId: v.id,
        name: '',
        start: t,
        end: t + len,
        songs: rng.int(tr.songs[0], tr.songs[1]),
        popularity: 0,
        icon: { shape: '', color: '' },
      });
      t += len + (gaps[i] ?? 0);
    }
  }

  // 2) 人気度：低めに偏らせた基礎値
  const p = rules.popularity;
  for (const a of acts) {
    a.popularity = round2(p.baseMin + (p.baseMax - p.baseMin) * Math.pow(rng.float(), p.baseSkew));
  }

  // 3) 各時間帯に 0.9 以上を1組ずつ必ず置く。小箱ほど選ばれやすい（小箱×人気組の規制ドラマ）
  const cap = new Map(city.venues.map((v) => [v.id, v.capacity]));
  for (let b = rules.day.start; b < rules.day.end; b += p.hitBucketMinutes) {
    const cands = acts.filter((a) => a.start >= b && a.start < b + p.hitBucketMinutes);
    if (cands.length === 0) continue;
    const weights = cands.map((a) => 1 / cap.get(a.venueId)!);
    const hit = weightedPick(rng, cands, weights);
    hit.popularity = round2(p.hitMin + (p.hitMax - p.hitMin) * rng.float());
  }

  // 4) 架空バンド名（形容詞＋名詞、重複なし）とアイコン（形×色、なるべく重複なし）
  const combos: string[] = [];
  for (const adj of names.adjectives) for (const n of names.nouns) combos.push(adj + n);
  const nameList = rng.shuffle(combos);
  const icons: { shape: string; color: string }[] = [];
  for (const shape of names.shapes) for (const color of names.colors) icons.push({ shape, color });
  const iconList = rng.shuffle(icons);
  acts.forEach((a, i) => {
    a.name = nameList[i % nameList.length];
    a.icon = { ...iconList[i % iconList.length] };
  });

  // 5) もじりバンド名：人気の高い組から順に、ニヤっとする名前に差し替える（公開前に rules.names.parody で切れる）
  if (rules.names.parody && names.parody?.length) {
    const pool = rng.shuffle(names.parody);
    const count = Math.min(pool.length, Math.round(acts.length * rules.names.parodyRatio));
    acts
      .slice()
      .sort((a, b) => b.popularity - a.popularity || a.start - b.start)
      .slice(0, count)
      .forEach((a, i) => (a.name = pool[i]));
  }

  // 6) 曲名：別の乱数列で作る（既存のタイテの並びを変えないため）。最後の1曲が代表曲
  if (names.songWords) {
    const sr = new Rng((seed ^ 0x5eed5eed) >>> 0);
    const { a: A, b: B } = names.songWords;
    for (const act of acts) {
      const titles = new Set<string>();
      while (titles.size < act.songs) {
        const pat = sr.int(0, 5);
        const t = pat === 5 ? sr.pick(B) : pat === 4 ? `${sr.pick(B)}・${sr.pick(B)}` : sr.pick(A) + sr.pick(B);
        titles.add(t);
      }
      act.songTitles = [...titles];
    }
  }

  return { seed, cityId: city.cityId, acts };
}

function weightedPick<T>(rng: Rng, items: T[], weights: number[]): T {
  const total = weights.reduce((s, w) => s + w, 0);
  let r = rng.float() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r < 0) return items[i];
  }
  return items[items.length - 1];
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
