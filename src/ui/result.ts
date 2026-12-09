// リザルト：1日を1本のタイムラインで見せる（§2.3）＋シェア画像（§7）。
import { RULES, fmtTime, type ScoreResult, type SimCtx, type SimState } from '../core';
import { MARK_ICON, s } from './svg';

export type Seg =
  | { kind: 'watch'; from: number; to: number; actId: string; color: string }
  | { kind: 'move'; from: number; to: number }
  | { kind: 'rest'; from: number; to: number }
  | { kind: 'wait'; from: number; to: number };

export type Pin = { t: number; kind: 'regulated' | 'cancel' | 'trouble' };

/** ログと観た記録から、1日の区間とできごとの印を作る */
export function buildTimeline(ctx: SimCtx, st: SimState, score: ScoreResult): { segs: Seg[]; pins: Pin[] } {
  const segs: Seg[] = [];
  for (const r of score.acts) {
    if (r.from === undefined || r.to === undefined || r.to <= r.from) continue;
    const a = ctx.idx.byId.get(r.actId)!;
    segs.push({ kind: 'watch', from: r.from, to: r.to, actId: r.actId, color: a.icon.color });
  }
  const pins: Pin[] = [];
  for (const e of st.log) {
    if (e.type === 'depart') segs.push({ kind: 'move', from: e.t, to: e.arriveAt });
    else if (e.type === 'restStart') segs.push({ kind: 'rest', from: e.t, to: e.until });
    else if (e.type === 'regulated') pins.push({ t: e.t, kind: 'regulated' });
    else if (e.type === 'cancel') pins.push({ t: e.t, kind: 'cancel' });
    else if (e.type === 'trouble') pins.push({ t: e.t, kind: 'trouble' });
  }
  return { segs, pins };
}

const SEG_FILL: Record<string, string> = { move: '#4a5063', rest: '#7c6cf0', wait: '#2d3240' };
const PIN_ICON: Record<Pin['kind'], string> = { regulated: '⛔', cancel: '🚫', trouble: '⚡' };

/** 横1本のタイムライン（SVG） */
export function timelineSvg(tl: { segs: Seg[]; pins: Pin[] }, w: number): SVGSVGElement {
  const H = 58;
  const pad = 8;
  const t0 = RULES.day.start;
  const t1 = RULES.day.end;
  const x = (t: number) => pad + ((Math.max(t0, Math.min(t1, t)) - t0) / (t1 - t0)) * (w - 2 * pad);
  const root = s('svg', { width: w, height: H, viewBox: `0 0 ${w} ${H}` }) as SVGSVGElement;
  const y = 18;
  const bh = 20;
  root.append(s('rect', { x: pad, y, width: w - 2 * pad, height: bh, rx: 4, fill: '#1d2029', stroke: '#3a3f4e' }));
  for (const sg of tl.segs) {
    const fill = sg.kind === 'watch' ? sg.color : SEG_FILL[sg.kind];
    root.append(s('rect', { x: x(sg.from), y: sg.kind === 'watch' ? y : y + 6, width: Math.max(1.5, x(sg.to) - x(sg.from)), height: sg.kind === 'watch' ? bh : bh - 12, fill, 'fill-opacity': sg.kind === 'watch' ? 0.95 : 0.8 }));
  }
  for (const p of tl.pins) root.append(s('text', { x: x(p.t), y: 13, 'font-size': 11, 'text-anchor': 'middle' }, [PIN_ICON[p.kind]]));
  for (let h = 12; h <= 21; h += 3) {
    root.append(s('text', { x: x(h * 60), y: H - 6, 'font-size': 10, fill: '#8a90a2', 'text-anchor': 'middle' }, [`${h}`]));
  }
  return root;
}

// ---------- シェア画像（1080×1350） ----------

export type ShareData = { blob: Blob; text: string; url: string };

const KIND_JA: Record<string, string> = { full: '完走', partial: '途中まで', rejected: '規制', missed: '観られず', skipped: '見送り', noMoney: '金欠', cancelled: '中止' };

/** リザルトを出した時点で先に作っておく（押してから作ると共有の権限が切れるため） */
export async function makeShareImage(ctx: SimCtx, score: ScoreResult, tl: { segs: Seg[]; pins: Pin[] }, seed: number): Promise<ShareData> {
  const W = 1080;
  const H = 1350;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  const font = (px: number, weight = 400) => `${weight} ${px}px "Hiragino Sans","Noto Sans JP","Yu Gothic",sans-serif`;

  g.fillStyle = '#0b0c10';
  g.fillRect(0, 0, W, H);
  const grad = g.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, '#e94560');
  grad.addColorStop(1, '#ffc53d');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, 14);

  g.fillStyle = '#eef0f5';
  g.font = font(58, 800);
  g.fillText('サーキット、回れ。', 70, 120);
  g.fillStyle = '#8a90a2';
  g.font = font(30);
  g.fillText(`${ctx.city.name}　seed ${seed}`, 72, 172);

  g.fillStyle = '#eef0f5';
  g.font = font(170, 800);
  g.fillText(`${score.total}`, 66, 360);
  const sw = g.measureText(`${score.total}`).width;
  g.font = font(56, 700);
  g.fillText('点', 80 + sw, 360);
  g.fillStyle = '#ffc53d';
  g.font = font(46, 700);
  g.fillText(`「${score.titles[0]}」`, 56, 440);
  g.fillStyle = '#cfd3dd';
  g.font = font(32);
  g.fillText(`観た組 ${score.seenCount}・入場 ${score.entries}回・規制 ${score.rejections}回`, 72, 500);

  // タイムライン
  const tx = (t: number) => 72 + ((Math.max(RULES.day.start, Math.min(RULES.day.end, t)) - RULES.day.start) / (RULES.day.end - RULES.day.start)) * (W - 144);
  const ty = 560;
  g.fillStyle = '#1d2029';
  g.fillRect(72, ty, W - 144, 64);
  for (const sg of tl.segs) {
    g.fillStyle = sg.kind === 'watch' ? sg.color : SEG_FILL[sg.kind];
    const a = sg.kind === 'watch' ? [ty, 64] : [ty + 22, 20];
    g.fillRect(tx(sg.from), a[0], Math.max(3, tx(sg.to) - tx(sg.from)), a[1]);
  }
  g.font = font(30);
  g.textAlign = 'center';
  for (const p of tl.pins) g.fillText(PIN_ICON[p.kind], tx(p.t), ty - 10);
  g.fillStyle = '#8a90a2';
  g.font = font(26);
  for (let h = 12; h <= 21; h += 3) g.fillText(`${h}:00`, tx(h * 60), ty + 100);
  g.textAlign = 'left';

  // 観た組
  let yy = 750;
  const rows = score.acts.filter((r) => r.kind !== 'missed' && r.kind !== 'skipped').slice(0, 10);
  for (const r of rows) {
    const a = ctx.idx.byId.get(r.actId)!;
    const tm = ctx.world.times[a.id];
    g.fillStyle = a.icon.color;
    g.fillRect(72, yy - 30, 10, 38);
    g.fillStyle = '#8a90a2';
    g.font = font(28);
    g.fillText(fmtTime(tm.start), 98, yy);
    g.fillStyle = r.mark === 'must' ? '#ffc53d' : '#cfd3dd';
    g.fillText(r.mark ? MARK_ICON[r.mark] : '・', 190, yy);
    g.fillStyle = '#eef0f5';
    g.font = font(34, 700);
    let name = a.name;
    while (g.measureText(name).width > 560 && name.length > 2) name = name.slice(0, -2) + '…';
    g.fillText(name, 232, yy);
    g.fillStyle = r.kind === 'full' ? '#4ade80' : r.kind === 'partial' ? '#ffc53d' : '#ff4d5e';
    g.font = font(28);
    g.textAlign = 'right';
    g.fillText(r.songsSeen ? `${KIND_JA[r.kind]} ${r.songsSeen}/${a.songs}曲` : KIND_JA[r.kind], W - 72, yy);
    g.textAlign = 'left';
    yy += 52;
  }

  g.fillStyle = '#8a90a2';
  g.font = font(28);
  g.fillText(`同じタイテで挑戦 → seed ${seed}`, 72, H - 110);
  g.fillStyle = '#5d6375';
  g.font = font(24);
  g.fillText('このゲームはフィクションです。実在のイベント・施設・団体とは関係ありません', 72, H - 40);

  const url = retryUrl(ctx.city.cityId, seed);
  const text = `サーキット、回れ。${score.total}点「${score.titles[0]}」観た組${score.seenCount} #サーキット回れ`;
  const blob = await new Promise<Blob>((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), 'image/png'));
  return { blob, text, url };
}

/** 再挑戦URL（短いクエリだけ。§7） */
export function retryUrl(cityId: string, seed: number): string {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  u.searchParams.set('city', cityId);
  u.searchParams.set('seed', String(seed));
  return u.toString();
}

/** 画像付きでOS共有。できなければ画像を保存して X の投稿画面を開く */
export async function shareResult(d: ShareData): Promise<'shared' | 'fallback' | 'cancelled'> {
  const file = new File([d.blob], 'circuit-result.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text: `${d.text}\n${d.url}` });
      return 'shared';
    } catch {
      return 'cancelled';
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(d.blob);
  a.download = 'circuit-result.png';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(d.text)}&url=${encodeURIComponent(d.url)}`, '_blank', 'noopener');
  return 'fallback';
}
