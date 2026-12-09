// 固定シードで 生成 → 計画 → 当日シミュ → スコア を通して表示する（M1 の確認用）。
//   npm run sim -- --seed 123456 --bot smart
//   npm run sim -- --seed 123456 --bot naive --locker
//   npm run sim -- --batch 200        （多数シードでの平均。バランス調整用）
import {
  analyzePlan, createSim, runActive, fmtTime, naivePlan, newDay, runToEnd, scoreSim, smartPlan, venueById,
  troubleDef, type Ctx, type Plan, type SimEvent,
} from '../src/core';

const args = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (k: string) => args.includes(`--${k}`);

const city = opt('city', 'shimokita')!;
const bot = opt('bot', 'smart')!;
const locker = flag('locker');

function makePlan(ctx: Ctx): Plan {
  return bot === 'naive' ? { ...naivePlan(ctx), stationLocker: locker } : smartPlan(ctx, { stationLocker: locker });
}

function play(seed: number) {
  const ctx = newDay(city, seed);
  const plan = makePlan(ctx);
  const sim = createSim(ctx, plan);
  const end = bot === 'active' ? runActive(sim.ctx, sim.state) : runToEnd(sim.ctx, sim.state);
  return { ctx, plan, sim, end, score: scoreSim(sim.ctx, end) };
}

if (opt('batch')) {
  const n = Number(opt('batch'));
  const start = Number(opt('seed', '1'));
  let seen = 0, rej = 0, score = 0, inter = 0, rejAtLeast1 = 0, tro = 0, over4 = 0;
  const seenHist: Record<number, number> = {};
  for (let i = 0; i < n; i++) {
    const { end, score: sc } = play(start + i);
    seen += sc.seenCount;
    rej += sc.rejections;
    score += sc.total;
    inter += end.interrupts;
    tro += end.log.filter((e) => e.type === 'trouble').length;
    if (end.interrupts > 4) over4++;
    if (sc.rejections > 0) rejAtLeast1++;
    seenHist[sc.seenCount] = (seenHist[sc.seenCount] ?? 0) + 1;
  }
  console.log(`bot=${bot} locker=${locker} seeds=${start}..${start + n - 1}`);
  console.log(`観た組(平均) ${(seen / n).toFixed(2)}  スコア(平均) ${(score / n).toFixed(1)}  規制(平均) ${(rej / n).toFixed(2)}  規制1回以上 ${((rejAtLeast1 / n) * 100).toFixed(0)}%  割り込み(平均) ${(inter / n).toFixed(2)}  割り込み5回以上 ${((over4 / n) * 100).toFixed(0)}%  トラブル(平均) ${(tro / n).toFixed(2)}`);
  console.log('観た組の分布', seenHist);
  process.exit(0);
}

const seed = Number(opt('seed', '123456'));
const { ctx, plan, sim, end, score } = play(seed);
const name = (id: string) => ctx.idx.byId.get(id)?.name ?? id;
const vname = (id: string) => (id === ctx.city.station.id ? '駅' : venueById(ctx.city, id)?.name ?? id);
const markIcon: Record<string, string> = { must: '★', want: '◎', planB: '△' };

console.log(`=== ${ctx.city.name}  seed=${seed}  bot=${bot}  ロッカー=${locker ? 'あり' : 'なし'} ===\n`);
console.log('■ タイテ');
for (const v of ctx.city.venues) {
  const list = ctx.idx.byVenue.get(v.id) ?? [];
  console.log(`  ${v.id} ${v.name} cap${v.capacity} ${v.floor < 0 ? 'B' + -v.floor : v.floor + 'F'}`);
  for (const a of list) {
    const m = plan.marks[a.id] ? markIcon[plan.marks[a.id]] : '　';
    console.log(`    ${m} ${fmtTime(a.start)}-${fmtTime(a.end)} ${a.name}（人気${a.popularity.toFixed(2)} ${a.songs}曲）`);
  }
}

const an = analyzePlan(ctx, plan);
console.log('\n■ 計画のチェック');
for (const l of an.legs) {
  const st = { ok: 'OK', earlyLeave: 'ラスト1曲を削れば間に合う', conflict: `間に合わない（${l.lostMinutes}分足りない）` }[l.status];
  const how = l.stay ? '居座り' : `${vname(l.fromLoc)}→${vname(l.toLoc)} 移動${l.travel}分 着${fmtTime(l.deadline)}まで 出発${fmtTime(l.leaveBy)}`;
  console.log(`  ${l.fromActId ? name(l.fromActId) : '開場'} → ${name(l.toActId)}：${how}  規制Lv${l.level}  ${st}`);
}
an.errors.forEach((e) => console.log(`  ✗ ${e}`));
an.warnings.forEach((w) => console.log(`  ! ${w}`));

console.log('\n■ 当日');
const sh = sim.ctx.world.shifts.filter((s) => s.cause === 'schedule');
if (sh.length) sh.forEach((s) => console.log(`  （裏設定）${vname(s.venueId)} ${name(s.fromActId)}から${s.delta > 0 ? s.delta + '分押し' : -s.delta + '分巻き'}`));
sim.ctx.world.troubles.forEach((t) => console.log(`  （裏設定）${fmtTime(t.at)} ${troubleDef(t.defId).name}${t.actId ? '：' + name(t.actId) : ''}${t.pair ? '：' + t.pair.map(vname).join('〜') : ''}`));
const fmtEv = (e: SimEvent): string | null => {
  switch (e.type) {
    case 'shift': return `📢 ${vname(e.venueId)}が${e.delta > 0 ? e.delta + '分押し' : -e.delta + '分巻き'}（${name(e.fromActId)}から${e.cause === 'gear' ? '・機材トラブル' : ''}）`;
    case 'trouble': { const d = troubleDef(e.defId); return `⚠ トラブル：${d.name}（${d.text}）`; }
    case 'cancel': return `✖ ${name(e.actId)}が出演キャンセル`;
    case 'depart': return `🚶 ${vname(e.from)} → ${vname(e.to)}（${fmtTime(e.arriveAt)}着予定）`;
    case 'enter': return `🍺 ${vname(e.venueId)}に入場（¥${e.cost}）`;
    case 'leave': return `🚪 ${vname(e.venueId)}を出る${e.early ? '（途中で抜ける）' : ''}`;
    case 'waitOutside': return `⏳ ${vname(e.venueId)}は規制中。${name(e.actId)}まで外で待つ`;
    case 'regulated': return `⛔ ${vname(e.venueId)}は入場規制！ ${name(e.actId)}に入れない`;
    case 'noMoney': return `💸 ドリンク代が足りない（${name(e.actId)}）`;
    case 'skip': return `↷ ${name(e.actId)}を見送り、${name(e.forActId)}を優先`;
    case 'restStart': return `🍙 ${e.forced ? '体力切れで強制' : ''}休憩（${fmtTime(e.until)}まで）`;
    case 'restEnd': return `🍙 休憩おわり`;
    case 'decision': {
      const d = e.decision;
      if (d.kind === 'earlyLeave') return `❓ 割り込み：${name(d.actId)}のラスト1曲で抜ける？`;
      if (d.kind === 'trouble') return `❓ 割り込み：${troubleDef(d.defId).options!.filter((o) => d.options.includes(o.id)).map((o) => o.label + (o.cost ? `(¥${o.cost})` : '')).join(' / ')}`;
      if (d.kind === 'cancelled') return `❓ 割り込み：キャンセル。選択肢 ${d.options.join(' / ')}`;
      return `❓ 割り込み：規制。選択肢 ${d.options.join(' / ')}`;
    }
    case 'choice': return `   → ${e.choice}`;
    case 'end': return '🏁 終演';
    default: return null;
  }
};
for (const e of end.log) {
  const s = fmtEv(e);
  if (s) console.log(`  ${fmtTime(e.t)} ${s}`);
}

console.log('\n■ リザルト');
const kindJa = { full: '完走', partial: '途中まで', rejected: '規制で弾かれた', missed: '観られず', skipped: '見送り', noMoney: '金欠', cancelled: 'キャンセル' };
for (const r of score.acts) {
  const m = r.mark ? markIcon[r.mark] : '　';
  const span = r.from !== undefined ? `${fmtTime(r.from)}-${fmtTime(r.to!)}` : '　　-　　';
  console.log(`  ${m} ${span} ${name(r.actId).padEnd(12, '　')} ${kindJa[r.kind]} ${(r.fraction * 100).toFixed(0)}% ${r.songsSeen}曲 ${r.points.toFixed(1)}点`);
}
console.log(`\n  スコア ${score.total}（基本${score.base.toFixed(1)} + 発見${score.discovery} − ペナルティ${score.penalty}）`);
console.log(`  観た組 ${score.seenCount} / 入場 ${score.entries}回 / 規制 ${score.rejections}回 / 割り込み ${end.interrupts}回`);
console.log(`  体力 ${end.stamina.toFixed(0)} / 所持金 ¥${end.money}`);
console.log(`  称号：${score.titles.join('、')}`);
