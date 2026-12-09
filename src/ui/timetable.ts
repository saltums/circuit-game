// ガント型タイテ（§5）：会場列 × 12:00〜21:00 をスクロールなしで1画面に。
// ブロック＝バンドアイコン＋人気の炎。印・移動ブロック（斜線）・警告（赤点滅）・休憩🍙を重ねる。
import { planLevel, restDuration, type Ctx, type PlanAnalysis } from '../core';
import type { Plan } from '../core';
import { MARK_ICON, VENUE_ICON, bandShape, flames, floorLabel, s } from './svg';

export type TTGeom = {
  w: number;
  h: number;
  axisW: number;
  headH: number;
  colW: number;
  t0: number;
  t1: number;
  ppm: number;
  y: (t: number) => number;
  /** y 座標 → 時刻（分） */
  t: (y: number) => number;
  x: (col: number) => number;
};

export function ttGeom(ctx: Ctx, w: number, h: number): TTGeom {
  const axisW = 28;
  const headH = 24;
  const t0 = ctx.rules.day.start;
  const t1 = ctx.rules.day.end;
  const ppm = (h - headH - 6) / (t1 - t0);
  const colW = (w - axisW - 2) / ctx.city.venues.length;
  return {
    w, h, axisW, headH, colW, t0, t1, ppm,
    y: (t) => headH + (t - t0) * ppm,
    t: (y) => t0 + (y - headH) / ppm,
    x: (c) => axisW + c * colW,
  };
}

export type TTView = {
  ctx: Ctx;
  plan: Plan;
  analysis: PlanAnalysis;
  mine: boolean;
  /** 休憩をドラッグ中の時刻 */
  dragRest: number | null;
  /** 当日フェーズの重ね描き（M3） */
  day?: TTDay;
  /** 会場パネルで開いている会場（列を明るくする） */
  selectedVenue?: string | null;
};

export type TTDay = {
  t: number;
  /** actId → 観た分（実際の開演からのオフセット） */
  watched: Record<string, number[]>;
  /** 実際の時刻（押し巻き後） */
  times: Record<string, { start: number; end: number }>;
  rejected: string[];
  cancelled: string[];
};

const MARK_COLOR: Record<string, string> = { must: 'var(--must)', want: 'var(--want)', planB: 'var(--planB)' };
const LEG_COLOR = { ok: 'var(--ok)', earlyLeave: 'var(--warn)', conflict: 'var(--bad)' } as const;

export function renderTimetable(v: TTView, g: TTGeom): SVGSVGElement {
  const { ctx, plan, analysis } = v;
  const col = new Map(ctx.city.venues.map((ve, i) => [ve.id, i]));
  const root = s('svg', { viewBox: `0 0 ${g.w} ${g.h}`, width: g.w, height: g.h });

  // 斜線パターン
  const defs = s('defs');
  for (const [k, c] of Object.entries({ ok: '#7c8396', earlyLeave: '#ff9f1c', conflict: '#ff4d5e' })) {
    defs.append(
      s('pattern', { id: `hatch-${k}`, width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, [
        s('rect', { width: 5, height: 5, fill: c, 'fill-opacity': 0.12 }),
        s('line', { x1: 0, y1: 0, x2: 0, y2: 5, stroke: c, 'stroke-width': 2 }),
      ]),
    );
  }
  root.append(defs);

  // 時刻の目盛り
  for (let t = g.t0; t <= g.t1; t += 60) {
    const y = g.y(t);
    root.append(s('line', { x1: g.axisW - 3, x2: g.w, y1: y, y2: y, stroke: '#262a35', 'stroke-width': 1 }));
    if (t < g.t1) root.append(s('text', { x: g.axisW - 5, y: y + 4, 'text-anchor': 'end', 'font-size': 10, fill: 'var(--dim)' }, [`${t / 60}`]));
  }
  // 会場の見出し（アイコンのみ＋階数）。タップで会場パネル
  ctx.city.venues.forEach((ve, i) => {
    const cx = g.x(i) + g.colW / 2;
    if (v.selectedVenue === ve.id) root.append(s('rect', { x: g.x(i), y: 0, width: g.colW, height: g.h, fill: '#ffffff', 'fill-opacity': 0.06 }));
    if (i > 0) root.append(s('line', { x1: g.x(i), x2: g.x(i), y1: g.headH, y2: g.h, stroke: '#20232c' }));
    root.append(s('text', { x: cx - 6, y: 17, 'text-anchor': 'middle', 'font-size': 14 }, [VENUE_ICON[ve.icon] ?? '●']));
    root.append(s('text', { x: cx + 10, y: 16, 'text-anchor': 'middle', 'font-size': 9, fill: 'var(--dim)' }, [floorLabel(ve.floor)]));
  });

  // 休憩（会場に関係なく横帯）
  const restBand = (start: number, idx: number | null, bad: boolean) => {
    const end = start + restDuration(start, ctx.rules);
    const y1 = g.y(start);
    const y2 = g.y(end);
    return s('g', idx === null ? { opacity: 0.7 } : { 'data-rest': idx }, [
      s('rect', { x: g.axisW, y: y1, width: g.w - g.axisW, height: y2 - y1, fill: 'var(--rest)', 'fill-opacity': 0.13, stroke: bad ? 'var(--bad)' : 'var(--rest)', 'stroke-dasharray': '3 3', class: bad ? 'blink' : undefined }),
      s('text', { x: g.axisW + 2, y: (y1 + y2) / 2 + 5, 'font-size': 13 }, ['🍙']),
    ]);
  };
  analysis.rests.forEach((r) => root.append(restBand(r.start, plan.rests.indexOf(r.start), r.conflictsWith.length > 0)));

  // バンドのブロック
  for (const a of ctx.tt.acts) {
    const ci = col.get(a.venueId)!;
    const mark = plan.marks[a.id];
    const x = g.x(ci) + 2;
    const w = g.colW - 4;
    const y1 = g.y(a.start);
    const y2 = g.y(a.end);
    const bh = y2 - y1;
    const dim = v.mine && !mark;
    const grp = s('g', { opacity: dim ? 0.22 : 1 });
    grp.append(s('rect', {
      x, y: y1, width: w, height: bh, rx: 3,
      fill: a.icon.color, 'fill-opacity': mark ? 0.42 : 0.2,
      stroke: mark ? MARK_COLOR[mark] : '#3a3f4e', 'stroke-width': mark === 'must' ? 2.2 : mark ? 1.6 : 1,
      'stroke-dasharray': mark === 'planB' ? '3 2' : undefined,
    }));
    // 左端にバンドの色と形、続けて印とバンド名（幅に収まるよう省略）
    const r = Math.max(2.5, Math.min(4, bh / 2 - 3));
    grp.append(bandShape(a.icon.shape, x + 3 + r, y1 + bh / 2, r, { fill: a.icon.color, stroke: '#0008', 'stroke-width': 0.6 }));
    let tx = x + 5 + 2 * r;
    if (mark) {
      grp.append(s('text', { x: tx, y: y1 + bh / 2 + 3.5, 'font-size': 10, 'font-weight': 700, fill: MARK_COLOR[mark] }, [MARK_ICON[mark]]));
      tx += 10;
    }
    const fs = bh >= 18 ? 9.5 : 8.5;
    const room = x + w - 4 - tx;
    const tAttr = { x: tx, fill: '#eef0f5', 'font-weight': mark ? 700 : 400 };
    const one = fitText(a.name, room, fs);
    if (one === a.name || bh < 19) {
      grp.append(s('text', { ...tAttr, y: y1 + bh / 2 + fs * 0.36, 'font-size': fs }, [one]));
    } else {
      // 入りきらない名前は小さめの2行に
      const fs2 = 8;
      const first = fitText(a.name, room, fs2).replace(/…$/, '');
      const head = first.length < a.name.length ? [...a.name].slice(0, Math.max(1, [...first].length)).join('') : a.name;
      const rest = [...a.name].slice([...head].length).join('');
      grp.append(s('text', { ...tAttr, y: y1 + bh / 2 - 1.5, 'font-size': fs2 }, [head]));
      grp.append(s('text', { ...tAttr, y: y1 + bh / 2 + fs2 - 0.5, 'font-size': fs2 }, [fitText(rest, room, fs2)]));
    }
    // 人気の炎：下端の小さな点（1〜3）
    const f = flames(a.popularity);
    for (let i = 0; i < f; i++) grp.append(s('circle', { cx: x + w - 3 - i * 4, cy: y2 - 2.5, r: 1.5, fill: '#ff7a2f' }));
    // 規制の恐れ（右上の角）
    const lv = planLevel(ctx, a);
    if (lv > 0) grp.append(s('path', { d: `M${x + w - 7} ${y1} h7 v7 z`, fill: lv === 2 ? 'var(--bad)' : 'var(--warn)' }));
    root.append(grp);
  }

  // 移動ブロックと居座り線
  for (const leg of analysis.legs) {
    const to = ctx.idx.byId.get(leg.toActId)!;
    const ct = col.get(to.venueId)!;
    if (leg.stay) {
      const from = ctx.idx.byId.get(leg.fromActId!)!;
      const cx = g.x(ct) + g.colW - 6;
      root.append(s('line', { x1: cx, x2: cx, y1: g.y(from.end), y2: g.y(to.start), stroke: 'var(--want)', 'stroke-width': 2, 'stroke-dasharray': '1 3', 'stroke-linecap': 'round' }));
      continue;
    }
    const color = LEG_COLOR[leg.status];
    const cls = leg.status === 'conflict' ? 'blink' : undefined;
    // 斜線＝歩いている時間（出発すべき時刻 〜 着くべき時刻）
    const yA = g.y(leg.leaveBy);
    const yB = g.y(leg.deadline);
    const bx = g.x(ct) + 3;
    root.append(s('rect', { x: bx, y: Math.min(yA, yB), width: g.colW * 0.42, height: Math.max(2, Math.abs(yB - yA)), fill: `url(#hatch-${leg.status})`, stroke: color, 'stroke-width': 1, rx: 2, class: cls }));
    if (leg.fromActId) {
      const cf = col.get(leg.fromLoc)!;
      const fromX = g.x(cf) + g.colW / 2;
      root.append(s('line', { x1: fromX, y1: g.y(leg.leaveBy), x2: bx + g.colW * 0.21, y2: yB, stroke: color, 'stroke-width': leg.status === 'ok' ? 1.2 : 2, 'stroke-dasharray': leg.status === 'ok' ? '4 3' : undefined, class: cls }));
      // 出発しないといけない時刻に、前の組の上に横線
      if (leg.status !== 'ok') {
        root.append(s('line', { x1: g.x(cf) + 2, x2: g.x(cf) + g.colW - 2, y1: g.y(leg.leaveBy), y2: g.y(leg.leaveBy), stroke: color, 'stroke-width': 2, class: cls }));
      }
    }
  }

  if (v.dragRest !== null) root.append(restBand(v.dragRest, null, false));

  // 当日：観た分（緑）・弾かれた（✕）・中止（取り消し線）・現在時刻ライン
  if (v.day) {
    const d = v.day;
    for (const a of ctx.tt.acts) {
      const ci = col.get(a.venueId)!;
      const x = g.x(ci) + 2;
      const w = g.colW - 4;
      const offs = d.watched[a.id];
      if (offs?.length) {
        const start = d.times[a.id].start;
        // 続いている分をまとめて1本に
        let runStart = offs[0];
        let prev = offs[0];
        const flush = (from: number, to: number) =>
          root.append(s('rect', { x, y: g.y(start + from), width: w, height: Math.max(1.5, g.y(start + to + 1) - g.y(start + from)), fill: '#4ade80', 'fill-opacity': 0.42, rx: 2 }));
        for (const o of offs.slice(1)) {
          if (o !== prev + 1) {
            flush(runStart, prev);
            runStart = o;
          }
          prev = o;
        }
        flush(runStart, prev);
      }
      const yc = (g.y(a.start) + g.y(a.end)) / 2;
      if (d.cancelled.includes(a.id)) {
        root.append(s('line', { x1: x, x2: x + w, y1: yc, y2: yc, stroke: '#eef0f5', 'stroke-width': 1.5 }));
        root.append(s('text', { x: x + w / 2, y: yc + 4, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: '#eef0f5', stroke: '#14161c', 'stroke-width': 3, 'paint-order': 'stroke' }, ['中止']));
      } else if (d.rejected.includes(a.id)) {
        root.append(s('text', { x: x + w / 2, y: yc + 5, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 800, fill: 'var(--bad)', stroke: '#14161c', 'stroke-width': 3, 'paint-order': 'stroke' }, ['✕']));
      }
    }
    const yn = g.y(d.t);
    root.append(s('rect', { x: g.axisW, y: g.headH, width: g.w - g.axisW, height: Math.max(0, yn - g.headH), fill: '#000', 'fill-opacity': 0.25 }));
    root.append(s('line', { x1: 0, x2: g.w, y1: yn, y2: yn, stroke: '#e94560', 'stroke-width': 2 }));
    root.append(s('circle', { cx: g.axisW - 2, cy: yn, r: 3.5, fill: '#e94560' }));
  }

  // タップ判定（見た目より大きく：次の組の開演まで＝44px 前後を確保）
  for (const a of ctx.tt.acts) {
    const ci = col.get(a.venueId)!;
    const next = ctx.idx.next.get(a.id);
    const y1 = g.y(a.start);
    const y2 = g.y(next ? next.start : Math.min(g.t1, a.end + 15));
    root.append(s('rect', { x: g.x(ci), y: y1, width: g.colW, height: y2 - y1, fill: 'transparent', 'data-act': a.id }));
  }
  // 休憩帯はブロックより上でタップできるよう、左端の🍙部分にだけ判定
  analysis.rests.forEach((r) => {
    root.append(s('rect', { x: g.axisW, y: g.y(r.start), width: 24, height: g.y(r.end) - g.y(r.start), fill: 'transparent', 'data-rest': plan.rests.indexOf(r.start) }));
  });
  ctx.city.venues.forEach((ve, i) => {
    root.append(s('rect', { x: g.x(i), y: 0, width: g.colW, height: g.headH, fill: 'transparent', 'data-venue': ve.id }));
  });
  return root;
}

/** 幅に収まるよう末尾を「…」で省略（全角=1em、半角=0.58em で見積もる） */
export function fitText(text: string, width: number, fontSize: number): string {
  const wOf = (c: string) => (c.charCodeAt(0) < 0x2e80 ? 0.58 : 1) * fontSize;
  let w = 0;
  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    w += wOf(chars[i]);
    if (w > width) return chars.slice(0, Math.max(1, i - 1)).join('') + '…';
  }
  return text;
}
