// 当日フェーズの部品：割り込みのボトムシート、通知（トースト）の文言、今やっていることの一行、混雑ゲージ。
import { fillRate, fmtTime, knownTimes, troubleDef, venueById, type Choice, type Decision, type SimCtx, type SimEvent, type SimState, songIndexAt, songTitle } from '../core';
import { h } from './svg';

const OPTION_ICON: Record<string, string> = {
  leaveLastSong: '🏃', stayToEnd: '🎸', planB: '△', wait: '⏳', rest: '🍙', accept: '😢',
  plaster: '🩹', endure: '😣', charge: '🔌', noPhone: '📵', water: '💧', skipWater: '😣', umbrella: '☂️', wet: '🌧️',
};

function vname(ctx: SimCtx, id: string): string {
  return id === ctx.city.station.id ? '駅' : (venueById(ctx.city, id)?.name ?? id).replace('（仮）', '');
}

function actLabel(ctx: SimCtx, s: SimState, actId: string): string {
  const a = ctx.idx.byId.get(actId)!;
  return `${a.name}（${vname(ctx, a.venueId)} ${fmtTime(knownTimes(ctx, s, actId).start)}）`;
}

type Opt = { choice: Choice; icon: string; label: string; sub?: string };

function describe(ctx: SimCtx, s: SimState, d: Decision): { title: string; text: string; opts: Opt[] } {
  if (d.kind === 'earlyLeave') {
    const a = ctx.idx.byId.get(d.actId)!;
    return {
      title: '🎵 ラスト1曲',
      text: `${a.name} がラスト1曲「${songTitle(a, a.songs - 1)}」に入った。次の ${actLabel(ctx, s, d.nextActId)} に間に合わせるなら今。`,
      opts: [
        { choice: 'leaveLastSong', icon: OPTION_ICON.leaveLastSong, label: 'ラスト1曲で抜ける', sub: '次に間に合う' },
        { choice: 'stayToEnd', icon: OPTION_ICON.stayToEnd, label: '最後まで観る', sub: '規制にかかるかも' },
      ],
    };
  }
  if (d.kind === 'regulated') {
    const a = ctx.idx.byId.get(d.actId)!;
    const opts: Opt[] = d.options.map((o) =>
      o === 'planB' ? { choice: o, icon: OPTION_ICON.planB, label: 'プランBへ', sub: d.planBActId && actLabel(ctx, s, d.planBActId) }
      : o === 'wait' ? { choice: o, icon: OPTION_ICON.wait, label: 'その場で待つ', sub: d.waitActId && `次は ${actLabel(ctx, s, d.waitActId)}` }
      : { choice: o, icon: OPTION_ICON.rest, label: '休む', sub: '30分・体力+40' },
    );
    return { title: '⛔ 入場規制', text: `${vname(ctx, d.venueId)}は満員。${a.name} に入れない。`, opts };
  }
  if (d.kind === 'cancelled') {
    const a = ctx.idx.byId.get(d.actId)!;
    const opts: Opt[] = d.options.map((o) =>
      o === 'planB' ? { choice: o, icon: OPTION_ICON.planB, label: 'プランBへ', sub: d.planBActId && actLabel(ctx, s, d.planBActId) }
      : { choice: o, icon: OPTION_ICON.accept, label: '仕方ない', sub: '予定どおり次へ' },
    );
    return { title: '✖ 出演キャンセル', text: `${a.name} は体調不良のため出演を見合わせます。`, opts };
  }
  const def = troubleDef(d.defId);
  const opts: Opt[] = def.options!
    .filter((o) => d.options.includes(o.id))
    .map((o) => ({
      choice: o.id,
      icon: OPTION_ICON[o.id] ?? '•',
      label: o.label,
      sub: [o.cost && `¥${o.cost}`, o.busy && `${o.busy}分`].filter(Boolean).join('・') || 'お金も時間も使わない',
    }));
  return { title: `⚠ ${def.name}`, text: def.text, opts };
}

/** 割り込み：画面下1/3に大きなアイコンボタン2〜3個 */
export function decisionSheet(ctx: SimCtx, s: SimState, d: Decision, onChoose: (c: Choice) => void): HTMLElement {
  const { title, text, opts } = describe(ctx, s, d);
  const buttons = opts.map((o) => {
    const b = h('button', { class: 'opt' }, [h('span', { class: 'ico' }, [o.icon]), h('b', {}, [o.label]), o.sub ? h('small', {}, [o.sub]) : null]);
    b.addEventListener('click', () => onChoose(o.choice));
    return b;
  });
  return h('div', { class: 'bottom' }, [h('div', { class: 'bt' }, [h('b', {}, [title]), h('span', {}, [fmtTime(s.t)])]), h('p', {}, [text]), h('div', { class: 'opts' }, buttons)]);
}

/** 通知にする出来事（割り込みにならないもの） */
export function toastText(ctx: SimCtx, e: SimEvent): { text: string; tone: 'info' | 'warn' | 'bad' | 'good' } | null {
  const name = (id: string) => ctx.idx.byId.get(id)?.name ?? id;
  switch (e.type) {
    case 'shift':
      return { text: `📢 ${vname(ctx, e.venueId)} ${e.delta > 0 ? `${e.delta}分押し` : `${-e.delta}分巻き`}${e.cause === 'gear' ? '（機材トラブル）' : ''}`, tone: 'warn' };
    case 'trouble': {
      const def = troubleDef(e.defId);
      return def.trigger === 'time' ? { text: `⚠ ${def.name}：${def.text}`, tone: 'warn' } : null;
    }
    case 'autoChoice': {
      const def = troubleDef(e.defId);
      const o = def.options?.find((x) => x.id === e.choice);
      return { text: `⚠ ${def.name} → ${o?.label ?? e.choice}`, tone: 'warn' };
    }
    case 'cancel':
      return { text: `✖ ${name(e.actId)} 出演キャンセル`, tone: 'bad' };
    case 'waitOutside':
      return { text: `⏳ ${vname(ctx, e.venueId)} 規制中。外で待つ`, tone: 'warn' };
    case 'noMoney':
      return { text: `💸 ドリンク代が足りない`, tone: 'bad' };
    case 'skip':
      return { text: `↷ ${name(e.actId)} は見送り`, tone: 'info' };
    case 'restStart':
      return e.forced ? { text: `🥵 体力切れ。強制休憩（〜${fmtTime(e.until)}）`, tone: 'bad' } : null;
    case 'enter':
      return { text: `🍺 ${vname(ctx, e.venueId)} に入場 −¥${e.cost}`, tone: 'good' };
    default:
      return null;
  }
}

/** いまやっていること（操作バーの一行） */
export function activityText(ctx: SimCtx, s: SimState): string {
  const a = s.activity;
  if (a.kind === 'moving') return `🚶 ${vname(ctx, a.to)}へ（${fmtTime(a.arriveAt)}着）`;
  if (a.kind === 'resting') return `🍙 休憩中（〜${fmtTime(a.until)}）`;
  if (a.kind === 'busy') return `⏱ 対応中（〜${fmtTime(a.until)}）`;
  if (a.kind === 'inside') {
    const p = (ctx.idx.byVenue.get(a.venueId) ?? []).find((x) => {
      const tm = ctx.world.times[x.id];
      return tm.start <= s.t && s.t < tm.end && !(x.id in ctx.world.cancelled);
    });
    if (p) {
      const tm = ctx.world.times[p.id];
      return `🎸 ${p.name} ♪${songTitle(p, songIndexAt(tm.start, tm.end, p.songs, s.t - tm.start))}`;
    }
    return `🍺 ${vname(ctx, a.venueId)}で転換待ち`;
  }
  return s.waitingFor ? `⏳ ${vname(ctx, a.at)}の前で待機` : `🚏 ${vname(ctx, a.at)}`;
}

/** 会場ごとの混雑（今やっている組か、15分以内に始まる組の充足率） */
export function crowdNow(ctx: SimCtx, t: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of ctx.city.venues) {
    const a = (ctx.idx.byVenue.get(v.id) ?? []).find((x) => {
      const tm = ctx.world.times[x.id];
      return tm.start - 15 <= t && t < tm.end && !(x.id in ctx.world.cancelled);
    });
    out[v.id] = a ? fillRate({ ...a, ...ctx.world.times[a.id] }, v, ctx.world.popularity[a.id], ctx.rules) : 0;
  }
  return out;
}
