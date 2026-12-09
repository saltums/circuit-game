// 抽象マップ（路線図風）。外部の地図は使わない（§0, §8）。
// 会場＝丸ノード＋アイコン、階数は横に小さく。計画したルートだけ太線。
import type { Ctx, LocId, PlanAnalysis } from '../core';
import { VENUE_ICON, floorLabel, s } from './svg';

export type MapView = {
  ctx: Ctx;
  analysis: PlanAnalysis | null;
  /** 当日：プレイヤーのいる場所（M3） */
  here?: LocId;
  /** 当日：会場ごとの混雑（充足率。1以上で規制） */
  crowd?: Record<string, number>;
  /** 会場パネルで開いている会場 */
  selected?: string | null;
  /** 当日：移動中のコマ（from→to の割合 p） */
  piece?: { from: LocId; to: LocId; p: number };
};

export function renderMap(v: MapView, w: number, h: number): SVGSVGElement {
  const { city } = v.ctx;
  const pad = 26;
  const nodes = [
    { id: city.station.id, name: city.station.name, icon: 'station', floor: 1, x: city.station.x ?? 10, y: city.station.y ?? 50 },
    ...city.venues.map((ve) => ({ id: ve.id, name: ve.name.replace('（仮）', ''), icon: ve.icon, floor: ve.floor, x: ve.x ?? 50, y: ve.y ?? 50 })),
  ];
  const pos = new Map(nodes.map((n) => [n.id, { x: pad + ((w - 2 * pad) * n.x) / 100, y: pad * 0.6 + ((h - pad * 1.6) * n.y) / 100 }]));
  const root = s('svg', { viewBox: `0 0 ${w} ${h}`, width: w, height: h });

  // 近い会場どうしの道（徒歩3分以下）
  for (const e of city.edges) {
    if (e.walk > 3) continue;
    const a = pos.get(e.from)!;
    const b = pos.get(e.to)!;
    root.append(s('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: '#2f3442', 'stroke-width': 3, 'stroke-linecap': 'round' }));
  }

  // 計画したルート
  const color = { ok: '#3dd6c6', earlyLeave: '#ff9f1c', conflict: '#ff4d5e' } as const;
  for (const leg of v.analysis?.legs ?? []) {
    if (leg.stay) continue;
    const a = pos.get(leg.fromLoc)!;
    const b = pos.get(leg.toLoc)!;
    root.append(s('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: color[leg.status], 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-opacity': 0.85 }));
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    root.append(s('rect', { x: mx - 13, y: my - 8, width: 26, height: 15, rx: 7, fill: '#14161c', stroke: color[leg.status] }));
    root.append(s('text', { x: mx, y: my + 3.5, 'text-anchor': 'middle', 'font-size': 10, fill: '#eef0f5' }, [`${leg.travel}分`]));
  }

  const used = new Set((v.analysis?.legs ?? []).flatMap((l) => [l.fromLoc, l.toLoc]));
  for (const n of nodes) {
    const p = pos.get(n.id)!;
    const r = 15;
    const active = used.has(n.id) || n.id === v.here;
    root.append(s('circle', { cx: p.x, cy: p.y, r, fill: n.id === v.selected ? '#2d3240' : '#1d2029', stroke: n.id === v.selected ? '#ffc53d' : active ? '#eef0f5' : '#4a5063', 'stroke-width': active || n.id === v.selected ? 2.4 : 1.5 }));
    // 混雑ゲージ（M3）
    const c = v.crowd?.[n.id];
    if (c !== undefined) {
      const ang = Math.min(0.999, c) * 2 * Math.PI;
      const x2 = p.x + (r + 4) * Math.sin(ang);
      const y2 = p.y - (r + 4) * Math.cos(ang);
      root.append(s('path', { d: `M${p.x} ${p.y - r - 4} A${r + 4} ${r + 4} 0 ${ang > Math.PI ? 1 : 0} 1 ${x2} ${y2}`, fill: 'none', stroke: c >= 1 ? '#ff4d5e' : c >= 0.8 ? '#ff9f1c' : '#4ade80', 'stroke-width': 3 }));
    }
    root.append(s('text', { x: p.x, y: p.y + 5, 'text-anchor': 'middle', 'font-size': 15 }, [VENUE_ICON[n.icon] ?? '●']));
    if (n.icon !== 'station') root.append(s('text', { x: p.x + r + 2, y: p.y - r + 6, 'font-size': 9, fill: '#8a90a2' }, [floorLabel(n.floor)]));
    root.append(s('text', { x: p.x, y: p.y + r + 11, 'text-anchor': 'middle', 'font-size': 9, fill: '#8a90a2' }, [n.name]));
    if (c !== undefined && c > 0) root.append(s('text', { x: p.x - r - 2, y: p.y - r + 6, 'text-anchor': 'end', 'font-size': 9, fill: c >= 1 ? '#ff4d5e' : '#8a90a2' }, [`${Math.round(Math.min(c, 1) * 100)}%`]));
    if (n.id === v.here && !v.piece) root.append(s('circle', { cx: p.x, cy: p.y - r - 8, r: 6, fill: '#e94560', stroke: '#fff', 'stroke-width': 2 }));
  }
  // 会場のタップ判定（44px 以上）
  for (const n of nodes) {
    if (n.icon === 'station') continue;
    const p = pos.get(n.id)!;
    root.append(s('circle', { cx: p.x, cy: p.y + 4, r: 24, fill: 'transparent', 'data-venue': n.id, style: 'cursor:pointer' }));
  }
  if (v.piece) {
    const a = pos.get(v.piece.from)!;
    const b = pos.get(v.piece.to)!;
    const k = Math.max(0, Math.min(1, v.piece.p));
    root.append(s('circle', { cx: a.x + (b.x - a.x) * k, cy: a.y + (b.y - a.y) * k, r: 7, fill: '#e94560', stroke: '#fff', 'stroke-width': 2 }));
  }
  return root;
}
