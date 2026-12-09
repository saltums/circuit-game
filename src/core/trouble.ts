// トラブル（自分・事故・環境）。どれが・いつ起きるかはシードで決まる（同じシード＝同じ当日展開）。
//   self     … 靴ずれ・電池切れ・のどの渇き。お金か時間を払うか、体力・情報を失うかを選ぶ
//   env      … にわか雨・夕方の人混み。移動が遅く・つらくなる
//   accident … 事故で通行止め・出演キャンセル・機材トラブル
// 中身は src/data/troubles.json。発生数は rules.troubles。
import troublesJson from '../data/troubles.json';
import type { Ctx } from './planner';
import { hashRand } from './rng';
import type { LocId } from './types';

export type TroubleEffect =
  | { type: 'staminaMul'; on: 'moving' | 'standing'; mul: number; duration: number | 'trouble' }
  | { type: 'travelAdd'; add: number; pair?: 'random'; duration: number | 'trouble' }
  | { type: 'staminaAdd'; value: number }
  | { type: 'noNews' };

export type TroubleOption = {
  id: string;
  label: string;
  icon: string;
  cost?: number;
  /** その場で取られる時間（分） */
  busy?: number;
  effects?: TroubleEffect[];
};

export type TroubleCategory = 'self' | 'env' | 'accident';

export type TroubleDef = {
  id: string;
  category: TroubleCategory;
  name: string;
  text: string;
  /**
   * arrive  … at 以降、会場や駅に着いたとき
   * outside … at 以降、外にいるとき
   * depart  … 雨が降っている間（at〜until）に出発しようとしたとき
   * time    … at になったら通知だけ（選択なし）
   * cancel  … 出演キャンセル（開演 noticeBefore 分前に告知）
   * gear    … 機材トラブル（開演時刻になってから delay 分押す）
   */
  trigger: 'arrive' | 'outside' | 'depart' | 'time' | 'cancel' | 'gear';
  window: number[];
  duration?: number[];
  weight: number;
  options?: TroubleOption[];
  effects?: TroubleEffect[];
  noticeBefore?: number;
  delay?: number[];
};

/** 1日の中で実際に起きるトラブル */
export type TroubleInstance = {
  defId: string;
  at: number;
  until: number;
  pair?: [LocId, LocId];
  actId?: string;
  delay?: number;
};

export const TROUBLE_DEFS: TroubleDef[] = troublesJson.defs as TroubleDef[];

export function troubleDef(id: string): TroubleDef {
  const d = TROUBLE_DEFS.find((x) => x.id === id);
  if (!d) throw new Error(`unknown trouble: ${id}`);
  return d;
}

const between = (seed: number, key: (string | number)[], lo: number, hi: number) =>
  lo + Math.floor(hashRand(seed, ...key) * (hi - lo + 1));

export function generateTroubles(ctx: Ctx, seed: number, defs: TroubleDef[] = TROUBLE_DEFS): TroubleInstance[] {
  const cfg = ctx.rules.troubles;
  // 件数
  let r = hashRand(seed, 'trouble', 'n');
  let n = 0;
  for (; n < cfg.countWeights.length - 1; n++) {
    r -= cfg.countWeights[n];
    if (r < 0) break;
  }
  // 重み付きで重複なく選ぶ（同じ種類は maxPerCategory まで）
  const pool = defs.slice();
  const picked: TroubleDef[] = [];
  for (let k = 0; k < n && pool.length; k++) {
    const usable = pool.filter((d) => picked.filter((p) => p.category === d.category).length < cfg.maxPerCategory);
    if (!usable.length) break;
    const total = usable.reduce((s, d) => s + d.weight, 0);
    let x = hashRand(seed, 'trouble', k, 'pick') * total;
    let d = usable[usable.length - 1];
    for (const u of usable) {
      x -= u.weight;
      if (x < 0) {
        d = u;
        break;
      }
    }
    picked.push(d);
    pool.splice(pool.indexOf(d), 1);
  }

  const out: TroubleInstance[] = [];
  picked.forEach((d, k) => {
    const key = (s: string) => ['trouble', k, d.id, s];
    if (d.trigger === 'cancel' || d.trigger === 'gear') {
      // 対象の組を選ぶ（機材トラブルは各会場の2組目以降）
      const cands = ctx.tt.acts.filter(
        (a) => a.start >= d.window[0] && a.start <= d.window[1] && (d.trigger === 'cancel' || ctx.idx.prev.get(a.id)),
      );
      if (!cands.length) return;
      const act = cands[Math.floor(hashRand(seed, ...key('act')) * cands.length)];
      if (d.trigger === 'cancel') {
        out.push({ defId: d.id, at: act.start - (d.noticeBefore ?? 30), until: act.end, actId: act.id });
      } else {
        const delay = between(seed, key('delay'), d.delay![0], d.delay![1]);
        out.push({ defId: d.id, at: act.start, until: act.start + delay, actId: act.id, delay });
      }
      return;
    }
    const at = between(seed, key('at'), d.window[0], d.window[1]);
    const dur = d.duration ? between(seed, key('dur'), d.duration[0], d.duration[1]) : 0;
    const inst: TroubleInstance = { defId: d.id, at, until: at + dur };
    if (d.effects?.some((e) => e.type === 'travelAdd' && e.pair === 'random')) {
      const edges = ctx.city.edges;
      const e = edges[Math.floor(hashRand(seed, ...key('pair')) * edges.length)];
      inst.pair = [e.from, e.to];
    }
    out.push(inst);
  });
  return out.sort((a, b) => a.at - b.at);
}
