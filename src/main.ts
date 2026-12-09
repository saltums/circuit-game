// 画面の入口と状態。タイトル → 駅ロッカーの1択 → 計画フェーズ（M2） → 当日フェーズ（M3） → リザルト。
import './style.css';
import {
  RULES, analyzePlan, choose, createSim, cycleMark, fmtTime, newDay, randomSeed, scoreSim, startTimeOf, step,
  type Choice, type Ctx, type Plan, type PlanAnalysis, type ScoreResult, type SimCtx, type SimEvent, type SimState,
} from './core';
import { activityText, crowdNow, decisionSheet, toastText } from './ui/day';
import { renderMap } from './ui/map';
import { MARK_ICON, VENUE_ICON, flames, floorLabel, h } from './ui/svg';
import { renderTimetable, ttGeom, type TTGeom } from './ui/timetable';
import { planLevel } from './core';

type Screen = 'title' | 'locker' | 'plan' | 'day' | 'result';

/** 9時間（540分）を実時間約2分で進める（§2.2） */
const MIN_PER_SEC = 540 / 120;

type Day = {
  sctx: SimCtx;
  state: SimState;
  speed: 0 | 1 | 2;
  acc: number;
  last: number;
  toasts: { text: string; tone: string; until: number }[];
};

type App = {
  cityId: string;
  seed: number;
  ctx: Ctx;
  plan: Plan;
  analysis: PlanAnalysis;
  screen: Screen;
  mine: boolean;
  dragRest: number | null;
  result: { score: ScoreResult } | null;
  day: Day | null;
};

const params = new URLSearchParams(location.search);
const cityId = params.get('city') ?? 'shimokita';
const initialSeed = params.has('seed') ? Number(params.get('seed')) : randomSeed();

const app: App = newGame(initialSeed);
const root = document.querySelector<HTMLDivElement>('#app')!;
let geom: TTGeom | null = null;

function newGame(seed: number): App {
  const ctx = newDay(cityId, seed);
  const plan: Plan = { marks: {}, rests: [], stationLocker: false };
  const url = new URL(location.href);
  url.searchParams.set('city', cityId);
  url.searchParams.set('seed', String(seed));
  history.replaceState(null, '', url);
  return { cityId, seed, ctx, plan, analysis: analyzePlan(ctx, plan), screen: 'title', mine: false, dragRest: null, result: null, day: null };
}

function setPlan(plan: Plan) {
  app.plan = plan;
  app.analysis = analyzePlan(app.ctx, plan);
  render();
}

// ---------- 描画 ----------

function render() {
  const map = mapPane();
  const tt = ttPane();
  root.replaceChildren(statusBar(), map, tt, controls());
  // 枠の大きさは CSS で決まっているので、差し替えた直後に測って描く（1フレーム待つとその間のタップを取りこぼす）
  drawMap(map);
  drawTT(tt);
  if (app.screen === 'title') root.append(titleSheet());
  if (app.screen === 'locker') root.append(lockerSheet());
  if (app.screen === 'day' && app.day) {
    const d = app.day;
    const now = performance.now();
    d.toasts = d.toasts.filter((x) => x.until > now).slice(-2);
    tt.append(h('div', { class: 'toasts' }, d.toasts.map((x) => h('div', { class: `toast ${x.tone}` }, [x.text]))));
    if (d.state.decision) root.append(decisionSheet(d.sctx, d.state, d.state.decision, answer));
  }
  if (app.screen === 'result') root.append(resultSheet());
}

function statusBar(): HTMLElement {
  if (app.day && app.screen !== 'plan') return dayStatusBar(app.day.state);
  const a = app.analysis;
  const maxEntries = Math.floor(RULES.money.initial / RULES.money.drink);
  const stamina = h('span', { class: 'stamina', title: '体力' }, Array.from({ length: 5 }, () => h('i')));
  return h('div', { class: 'status' }, [
    h('span', { class: 'clock' }, [fmtTime(startTimeOf(app.plan, RULES))]),
    stamina,
    h('span', {}, [`¥${RULES.money.initial.toLocaleString()}`]),
    h('span', { class: a.mustCount > RULES.plan.maxMust ? 'bad' : '' }, [`★${a.mustCount}/${RULES.plan.maxMust}`]),
    h('span', { class: a.estimatedEntries > maxEntries ? 'bad' : '', title: '入場の見込み（ドリンク代）' }, [`🍺${a.estimatedEntries}/${maxEntries}`]),
  ]);
}

function dayStatusBar(st: SimState): HTMLElement {
  const maxEntries = Math.floor(RULES.money.initial / RULES.money.drink);
  const lit = Math.ceil(st.stamina / 20);
  return h('div', { class: 'status' }, [
    h('span', { class: 'clock' }, [fmtTime(st.t)]),
    h('span', { class: 'stamina', title: `体力 ${Math.round(st.stamina)}` }, Array.from({ length: 5 }, (_, i) => h('i', { class: i < lit ? '' : 'off', style: st.stamina < 25 && i < lit ? 'background:#ff4d5e' : false }))),
    h('span', { class: st.money < RULES.money.drink ? 'bad' : '' }, [`¥${st.money.toLocaleString()}`]),
    h('span', {}, [`★${app.analysis.mustCount}/${RULES.plan.maxMust}`]),
    h('span', { title: '入場した回数' }, [`🍺${st.entries}/${maxEntries}`]),
  ]);
}

function mapPane(): HTMLElement {
  return h('div', { class: 'map' });
}

function drawMap(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const d = app.screen === 'day' || app.screen === 'result' ? app.day : null;
  if (!d) return void el.replaceChildren(renderMap({ ctx: app.ctx, analysis: app.analysis }, r.width, r.height));
  const a = d.state.activity;
  const here = a.kind === 'moving' ? undefined : a.kind === 'inside' ? a.venueId : a.at;
  const piece = a.kind === 'moving' ? { from: a.from, to: a.to, p: (d.state.t + d.acc - a.departAt) / Math.max(1, a.arriveAt - a.departAt) } : undefined;
  el.replaceChildren(renderMap({ ctx: app.ctx, analysis: app.analysis, here, piece, crowd: crowdNow(d.sctx, d.state.t) }, r.width, r.height));
}

function ttPane(): HTMLElement {
  const el = h('div', { class: 'tt' });
  attachTTInput(el);
  return el;
}

function drawTT(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  geom = ttGeom(app.ctx, r.width, r.height);
  const tip = el.querySelector('.tip');
  const d = app.screen === 'day' || app.screen === 'result' ? app.day : null;
  const day = d
    ? {
        t: d.state.t + d.acc,
        watched: d.state.watched,
        times: d.sctx.world.times,
        rejected: d.state.targets.filter((x) => x.status === 'rejected').map((x) => x.actId),
        cancelled: d.state.cancelKnown,
      }
    : undefined;
  el.replaceChildren(renderTimetable({ ctx: app.ctx, plan: app.plan, analysis: app.analysis, mine: app.mine || !!d, dragRest: app.dragRest, day }, geom));
  if (tip) el.append(tip);
}

function controls(): HTMLElement {
  if (app.screen === 'day' && app.day) return dayControls(app.day);
  const a = app.analysis;
  const conflicts = a.legs.filter((l) => l.status === 'conflict').length;
  const early = a.legs.filter((l) => l.status === 'earlyLeave').length;
  const restBad = a.rests.filter((r) => r.conflictsWith.length).length;
  let badge: HTMLElement;
  if (a.errors.length) badge = h('span', { class: 'badge bad' }, [a.errors[0]]);
  else if (conflicts) badge = h('span', { class: 'badge bad' }, [`間に合わない ${conflicts}`]);
  else if (a.itinerary.length === 0) badge = h('span', { class: 'badge' }, ['観たい組をタップ']);
  else if (early || restBad || a.warnings.length)
    badge = h('span', { class: 'badge warn' }, [[early && `ラスト1曲削り ${early}`, restBad && `休憩かぶり ${restBad}`, a.warnings.length && 'ドリンク代不足'].filter(Boolean).join(' / ')]);
  else badge = h('span', { class: 'badge' }, [`${a.itinerary.length}組 OK`]);

  const seg = h('div', { class: 'seg' }, [
    btn('全体', !app.mine, () => ((app.mine = false), render())),
    btn('マイ', app.mine, () => ((app.mine = true), render())),
  ]);
  const left = RULES.plan.maxRests - app.plan.rests.length;
  const oni = h('button', { class: 'onigiri', 'aria-label': '休憩をドラッグして置く', disabled: left <= 0 ? '' : false }, ['🍙', h('small', {}, [`×${left}`])]);
  attachRestDrag(oni);
  const go = h('button', { class: 'go', disabled: a.errors.length || a.itinerary.length === 0 ? '' : false }, ['▶ 出発']);
  go.addEventListener('click', depart);
  return h('div', { class: 'controls' }, [seg, oni, badge, go]);
}

function dayControls(d: Day): HTMLElement {
  const set = (sp: 0 | 1 | 2) => () => {
    d.speed = sp;
    render();
  };
  const seg = h('div', { class: 'seg speed' }, [btn('⏸', d.speed === 0, set(0)), btn('▶', d.speed === 1, set(1)), btn('▶▶', d.speed === 2, set(2))]);
  return h('div', { class: 'controls' }, [seg, h('span', { class: 'doing' }, [activityText(d.sctx, d.state)])]);
}

function btn(label: string, on: boolean, onClick: () => void): HTMLButtonElement {
  const b = h('button', { class: on ? 'on' : '' }, [label]);
  b.addEventListener('click', onClick);
  return b;
}

// ---------- タイテの操作：タップで印、長押しで吹き出し ----------

function attachTTInput(el: HTMLElement) {
  let timer = 0;
  let start: { x: number; y: number; target: Element | null; long: boolean } | null = null;
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('pointerdown', (e) => {
    const target = (e.target as Element).closest('[data-act],[data-rest]');
    start = { x: e.clientX, y: e.clientY, target, long: false };
    const actId = target?.getAttribute('data-act');
    if (actId) {
      timer = window.setTimeout(() => {
        if (!start) return;
        start.long = true;
        showTip(el, actId, e.clientX, e.clientY);
      }, 420);
    }
  });
  el.addEventListener('pointermove', (e) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) clearTimeout(timer);
  });
  const end = (e: PointerEvent) => {
    clearTimeout(timer);
    el.querySelector('.tip')?.remove();
    if (!start || start.long || e.type === 'pointercancel') return (start = null);
    const target = start.target;
    start = null;
    if (!target || app.screen !== 'plan') return;
    const actId = target.getAttribute('data-act');
    const rest = target.getAttribute('data-rest');
    if (rest !== null) {
      setPlan({ ...app.plan, rests: app.plan.rests.filter((_, i) => i !== Number(rest)) });
    } else if (actId) {
      setPlan(cycleMark(app.plan, actId, RULES));
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

function showTip(el: HTMLElement, actId: string, cx: number, cy: number) {
  const a = app.ctx.idx.byId.get(actId)!;
  const ve = app.ctx.city.venues.find((v) => v.id === a.venueId)!;
  const lv = planLevel(app.ctx, a);
  const prev = app.ctx.idx.prev.get(a.id);
  const lvText =
    lv === 2 ? `規制の恐れ大：前の組（${prev ? fmtTime(prev.start) : '開場'}〜）から居座らないと入れない`
    : lv === 1 ? `規制の恐れ：${fmtTime(a.start - RULES.regulation.softMargin)} に締め切り`
    : '規制の心配なし';
  const mark = app.plan.marks[a.id];
  const tip = h('div', { class: 'tip' }, [
    h('b', {}, [`${mark ? MARK_ICON[mark] + ' ' : ''}${a.name}`]),
    `${fmtTime(a.start)}〜${fmtTime(a.end)}（${a.songs}曲）`, h('br'),
    `${VENUE_ICON[ve.icon]} ${ve.name.replace('（仮）', '')} ${floorLabel(ve.floor)}・キャパ${ve.capacity}`, h('br'),
    `人気 ${'🔥'.repeat(flames(a.popularity)) || '—'}`, h('br'),
    h('span', { class: lv ? `lv${lv}` : '' }, [lvText]),
  ]);
  const r = el.getBoundingClientRect();
  const x = Math.min(Math.max(8, cx - r.left - 115), r.width - 238);
  const y = cy - r.top > r.height / 2 ? cy - r.top - 130 : cy - r.top + 24;
  tip.style.left = `${Math.max(4, x)}px`;
  tip.style.top = `${Math.max(4, y)}px`;
  el.append(tip);
}

// ---------- 休憩🍙をドラッグで置く ----------

function attachRestDrag(b: HTMLElement) {
  b.addEventListener('pointerdown', (e) => {
    if (app.plan.rests.length >= RULES.plan.maxRests) return;
    b.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const tt = root.querySelector<HTMLElement>('.tt');
      if (!tt || !geom) return;
      const r = tt.getBoundingClientRect();
      const inside = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      // 指の少し上に置く（指で隠れないように）
      const t = Math.round(geom.t(ev.clientY - r.top - 20) / 5) * 5;
      const clamped = Math.max(RULES.day.start, Math.min(RULES.day.end - RULES.stamina.restMinutes, t));
      const next = inside ? clamped : null;
      if (next !== app.dragRest) {
        app.dragRest = next;
        drawTT(tt);
      }
    };
    const up = () => {
      b.removeEventListener('pointermove', move);
      b.removeEventListener('pointerup', up);
      b.removeEventListener('pointercancel', up);
      const t = app.dragRest;
      app.dragRest = null;
      if (t !== null) setPlan({ ...app.plan, rests: [...app.plan.rests, t] });
      else render();
    };
    b.addEventListener('pointermove', move);
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
  });
}

// ---------- 重ねる画面 ----------

function titleSheet(): HTMLElement {
  const start = h('button', { class: 'big' }, ['はじめる']);
  start.addEventListener('click', () => ((app.screen = 'locker'), render()));
  return h('div', { class: 'sheet' }, [
    h('h1', {}, ['サーキット、回れ。']),
    h('p', {}, [`${app.ctx.city.name}　seed ${app.seed}`]),
    h('div', { class: 'rules' }, [
      h('em', {}, ['★']), h('span', {}, ['タップで印。★絶対(3つまで) → ◎候補 → △プランB']),
      h('em', {}, ['▨']), h('span', {}, ['斜線は移動。赤く点滅したら間に合わない']),
      h('em', {}, ['◥']), h('span', {}, ['右上の赤い角は入場規制の恐れ。前の組から居座ると安全']),
      h('em', {}, ['🍙']), h('span', {}, ['休憩はドラッグで置く（2個まで）。長押しで詳細']),
      h('em', {}, ['🍺']), h('span', {}, ['入場のたびにドリンク代¥600。居座ればタダ']),
    ]),
    start,
    h('div', { class: 'note' }, ['このゲームはフィクションです。実在のイベント・施設・団体とは関係ありません']),
  ]);
}

function lockerSheet(): HTMLElement {
  const pick = (locker: boolean) => () => {
    app.screen = 'plan';
    setPlan({ ...app.plan, stationLocker: locker });
  };
  const c1 = h('button', { class: 'choice' }, [h('span', { class: 'ico' }, ['🔐']), h('b', {}, ['駅ロッカーに預ける']), h('span', {}, ['スタートが15分遅れる。移動は身軽'])]);
  const c2 = h('button', { class: 'choice' }, [h('span', { class: 'ico' }, ['🎒']), h('b', {}, ['荷物を持って回る']), h('span', {}, ['すぐスタート。移動が1割遅い'])]);
  c1.addEventListener('click', pick(true));
  c2.addEventListener('click', pick(false));
  return h('div', { class: 'sheet' }, [h('h2', {}, ['開場前、荷物はどうする？']), h('div', { class: 'choices' }, [c1, c2])]);
}

function depart() {
  const sim = createSim(app.ctx, app.plan);
  app.day = { sctx: sim.ctx, state: sim.state, speed: 1, acc: 0, last: performance.now(), toasts: [] };
  app.mine = true;
  app.screen = 'day';
  render();
  requestAnimationFrame(loop);
}

/** 当日の自動進行。割り込みが出たら止まり、答えると再開する */
function loop(now: number) {
  const d = app.day;
  if (!d || app.screen !== 'day') return;
  // 裏に回ったタブから戻ったときに一気に進まないよう、1フレーム最大1秒
  const dt = Math.min(1, (now - d.last) / 1000);
  d.last = now;
  let changed = false;
  if (!d.state.decision && !d.state.finished && d.speed > 0) {
    d.acc += dt * MIN_PER_SEC * d.speed;
    const n = Math.floor(d.acc);
    if (n > 0) {
      d.acc -= n;
      const r = step(d.sctx, d.state, n);
      d.state = r.state;
      onEvents(r.events);
      if (d.state.decision) d.acc = 0;
      changed = true;
    }
  }
  if (d.state.finished) return finishDay();
  if (changed) render();
  requestAnimationFrame(loop);
}

function onEvents(events: SimEvent[]) {
  const d = app.day!;
  const now = performance.now();
  for (const e of events) {
    const t = toastText(d.sctx, e);
    if (t) d.toasts.push({ ...t, until: now + 2600 });
  }
}

function answer(c: Choice) {
  const d = app.day!;
  const r = choose(d.sctx, d.state, c);
  d.state = r.state;
  onEvents(r.events);
  d.last = performance.now();
  render();
}

function finishDay() {
  const d = app.day!;
  app.result = { score: scoreSim(d.sctx, d.state) };
  saveBest(app.result.score.total);
  app.screen = 'result';
  render();
}

function saveBest(score: number) {
  try {
    const best = JSON.parse(localStorage.getItem('circuit.best') ?? 'null') as { score: number; seed: number } | null;
    if (!best || score > best.score) localStorage.setItem('circuit.best', JSON.stringify({ score, seed: app.seed }));
  } catch {
    /* 保存できなくても遊べる */
  }
}

function resultSheet(): HTMLElement {
  const sc = app.result!.score;
  const kindJa: Record<string, string> = { full: '完走', partial: '途中まで', rejected: '規制', missed: '観られず', skipped: '見送り', noMoney: '金欠', cancelled: 'キャンセル' };
  const list = h('div', { class: 'result-list' }, sc.acts.slice(0, 14).map((r) => {
    const a = app.ctx.idx.byId.get(r.actId)!;
    return h('div', {}, [
      h('span', {}, [fmtTime(a.start)]),
      h('span', {}, [r.mark ? MARK_ICON[r.mark] : '・']),
      h('span', {}, [a.name]),
      h('span', { class: 'k' }, [`${kindJa[r.kind]} ${Math.round(r.fraction * 100)}%`]),
    ]);
  }));
  const again = h('button', { class: 'big' }, ['同じシードでもう一回']);
  again.addEventListener('click', () => {
    app.screen = 'plan';
    app.day = null;
    app.mine = false;
    render();
  });
  const fresh = h('button', { class: 'sub' }, ['新しいタイテで']);
  fresh.addEventListener('click', () => {
    Object.assign(app, newGame(randomSeed()));
    render();
  });
  return h('div', { class: 'sheet' }, [
    h('div', { class: 'score' }, [`${sc.total}点`]),
    h('div', { class: 'title-badge' }, [sc.titles[0]]),
    h('p', {}, [`観た組 ${sc.seenCount}・入場 ${sc.entries}回・規制 ${sc.rejections}回`]),
    list,
    again,
    fresh,
  ]);
}

window.addEventListener('resize', () => render());
render();

// 開発時だけ：画面が裏にあってもテストできるよう、分を直接進めるフック
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__circuit = {
    app,
    answer,
    advance(min: number) {
      const d = app.day;
      if (!d || d.state.decision || d.state.finished) return;
      const r = step(d.sctx, d.state, min);
      d.state = r.state;
      onEvents(r.events);
      if (d.state.finished) finishDay();
      else render();
    },
  };
}
