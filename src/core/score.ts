// スコア計算（§3.4, §3.8）。
//   スコア = Σ(観た割合 × 重み) + 発見ボーナス − ペナルティ
//   観た割合：曲ごとに観た分の割合を足す。ラスト1曲は重み1.5倍
//   発見ボーナス：印なしのバンドを最後まで観た +5/組
//   ペナルティ：★を1曲も観られなかった −20/組
import type { Ctx } from './planner';
import type { SimCtx, SimState, TargetStatus } from './simulate';
import type { Act, Mark } from './types';

export type ActResultKind = 'full' | 'partial' | 'rejected' | 'missed' | 'skipped' | 'noMoney' | 'cancelled';

export type ActResult = {
  actId: string;
  mark: Mark | null;
  fraction: number; // 0〜1（曲の重み付き）
  songsSeen: number;
  points: number;
  kind: ActResultKind;
  /** 観た区間（実時刻、分） */
  from?: number;
  to?: number;
};

export type ScoreResult = {
  total: number;
  base: number;
  discovery: number;
  penalty: number;
  /** 半分以上観た組の数 */
  seenCount: number;
  rejections: number;
  entries: number;
  acts: ActResult[]; // 観た・弾かれた等、何かあった組だけ（開演順）
  titles: string[];
};

/** 曲ごとの観た割合を重み付きで合算 */
export function watchFraction(act: Act, watchedOffsets: number[] | undefined, ctx: Ctx): { fraction: number; songsSeen: number } {
  const len = act.end - act.start;
  const songLen = len / act.songs;
  const seen = new Set(watchedOffsets ?? []);
  let num = 0;
  let den = 0;
  let songsSeen = 0;
  for (let i = 0; i < act.songs; i++) {
    const w = i === act.songs - 1 ? ctx.rules.score.lastSongWeight : 1;
    const a = i * songLen;
    const b = (i + 1) * songLen;
    // 分 m は区間 [m, m+1) を表す。曲との重なりを数える
    let cover = 0;
    for (let m = Math.floor(a); m < Math.ceil(b); m++) {
      if (seen.has(m)) cover += Math.min(b, m + 1) - Math.max(a, m);
    }
    const r = cover / songLen;
    if (r >= ctx.rules.score.songSeenRatio) songsSeen++;
    num += r * w;
    den += w;
  }
  return { fraction: den ? num / den : 0, songsSeen };
}

export function scoreSim(ctx: SimCtx, s: SimState): ScoreResult {
  const sc = ctx.rules.score;
  const statusOf = new Map<string, TargetStatus>(s.targets.map((t) => [t.actId, t.status]));
  const acts: ActResult[] = [];
  let base = 0;
  let discovery = 0;
  let penalty = 0;
  let seenCount = 0;

  for (const act of ctx.tt.acts) {
    const mark = ctx.plan.marks[act.id] ?? null;
    const watched = s.watched[act.id];
    const { fraction, songsSeen } = watchFraction(act, watched, ctx);
    const weight = sc.weights[mark ?? 'none'];
    let points = fraction * weight;
    if (!mark && fraction >= 0.999) {
      discovery += sc.discoveryBonus;
      points += sc.discoveryBonus;
    }
    const cancelled = act.id in ctx.world.cancelled;
    if (mark === 'must' && songsSeen === 0 && !cancelled) {
      penalty += sc.missedMustPenalty;
      points -= sc.missedMustPenalty;
    }
    base += fraction * weight;
    if (fraction >= sc.seenThreshold) seenCount++;

    const st = statusOf.get(act.id);
    let kind: ActResultKind | null = null;
    if (fraction >= 0.999) kind = 'full';
    else if (fraction > 0) kind = 'partial';
    else if (cancelled && (mark || st)) kind = 'cancelled';
    else if (st === 'rejected') kind = 'rejected';
    else if (st === 'skipped') kind = 'skipped';
    else if (st === 'noMoney') kind = 'noMoney';
    else if (mark === 'must' || mark === 'want' || st === 'missed') kind = 'missed';
    if (!kind) continue;
    const start = ctx.world.times[act.id].start;
    acts.push({
      actId: act.id,
      mark,
      fraction,
      songsSeen,
      points,
      kind,
      from: watched?.length ? start + Math.min(...watched) : undefined,
      to: watched?.length ? start + Math.max(...watched) + 1 : undefined,
    });
  }
  acts.sort((a, b) => ctx.world.times[a.actId].start - ctx.world.times[b.actId].start);

  const total = Math.round(base + discovery - penalty);
  const result: ScoreResult = {
    total, base, discovery, penalty, seenCount,
    rejections: s.rejections, entries: s.entries, acts, titles: [],
  };
  result.titles = titlesFor(ctx, s, result);
  return result;
}

/** 称号（複数当てはまれば全部、先頭が代表） */
export function titlesFor(ctx: SimCtx, s: SimState, r: ScoreResult): string[] {
  const t: string[] = [];
  if (r.rejections >= 3) t.push(`規制に${r.rejections}回泣いた者`);
  // 同じ会場で続けて観た組の最大数
  let run = 0;
  let maxRun = 0;
  let lastVenue = '';
  for (const a of r.acts.filter((x) => x.kind === 'full' || x.kind === 'partial')) {
    const v = ctx.idx.byId.get(a.actId)!.venueId;
    run = v === lastVenue ? run + 1 : 1;
    lastVenue = v;
    maxRun = Math.max(maxRun, run);
  }
  if (maxRun >= 4) t.push('居座りの民');
  if (r.seenCount >= 8) t.push('サーキットの鬼');
  if (r.discovery >= 15) t.push('掘り師');
  const musts = Object.values(ctx.plan.marks).filter((m) => m === 'must').length;
  if (musts > 0 && r.penalty === 0 && r.acts.filter((a) => a.mark === 'must' && a.kind === 'full').length === musts) t.push('★完全制覇');
  if (s.log.some((e) => e.type === 'restStart' && e.forced)) t.push('燃え尽きた人');
  if (s.log.some((e) => e.type === 'choice' && e.choice === 'wet')) t.push('ずぶ濡れの勇者');
  if (s.noNews) t.push('アナログ巡礼者');
  const troubles = s.log.filter((e) => e.type === 'trouble').length;
  if (troubles >= 2 && r.seenCount >= 6) t.push('トラブルに負けない人');
  if (t.length === 0) t.push(r.seenCount >= 5 ? 'サーキットの常連' : 'サーキット見習い');
  return t;
}
