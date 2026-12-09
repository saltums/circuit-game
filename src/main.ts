// 画面の入口と状態。タイトル → 駅ロッカーの1択 → 計画フェーズ（M2） → 当日フェーズ（M3） → リザルト。
import './style.css';
import {
  RULES, analyzePlan, choose, createSim, crowdOf, goTo, planTravelTime, cycleMark, fmtTime, newDay, randomSeed, scoreSim, startTimeOf, step,
  type Choice, type Ctx, type Plan, type PlanAnalysis, type ScoreResult, type SimCtx, type SimEvent, type SimState,
} from './core';
import { activityText, decisionSheet, toastText } from './ui/day';
import { isMuted, setMuted, setTicking, sfxAlert, sfxCan, sfxFanfare, sfxPop, startPad, stopAll, unlockAudio } from './audio';
import { renderMap } from './ui/map';
import { buildTimeline, makeShareImage, shareResult, timelineSvg, type ShareData } from './ui/result';
import { MARK_ICON, VENUE_ICON, flames, floorLabel, h } from './ui/svg';
import { renderTimetable, ttGeom, type TTGeom } from './ui/timetable';
import { planLevel, songIndexAt, songTitle } from './core';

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
  result: { score: ScoreResult; share: ShareData | null; shareMsg: string } | null;
  day: Day | null;
  /** 会場パネルで開いている会場 */
  venue: string | null;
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
  return { cityId, seed, ctx, plan, analysis: analyzePlan(ctx, plan), screen: 'title', mine: false, dragRest: null, result: null, day: null, venue: null };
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
  if (app.venue && (app.screen === 'plan' || app.screen === 'day') && !app.day?.state.decision) root.append(venueSheet(app.venue));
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
  const el = h('div', { class: 'map' });
  el.addEventListener('click', (e) => {
    const v = (e.target as Element).closest('[data-venue]')?.getAttribute('data-venue');
    if (v && (app.screen === 'plan' || app.screen === 'day')) openVenue(v);
  });
  return el;
}

function openVenue(v: string | null) {
  app.venue = app.venue === v ? null : v;
  render();
}

function drawMap(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const d = app.screen === 'day' || app.screen === 'result' ? app.day : null;
  if (!d) return void el.replaceChildren(renderMap({ ctx: app.ctx, analysis: app.analysis, selected: app.venue }, r.width, r.height));
  const a = d.state.activity;
  const here = a.kind === 'moving' ? undefined : a.kind === 'inside' ? a.venueId : a.at;
  const piece = a.kind === 'moving' ? { from: a.from, to: a.to, p: (d.state.t + d.acc - a.departAt) / Math.max(1, a.arriveAt - a.departAt) } : undefined;
  el.replaceChildren(renderMap({ ctx: app.ctx, analysis: app.analysis, selected: app.venue, here, piece, crowd: crowdMap(d) }, r.width, r.height));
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
  el.replaceChildren(renderTimetable({ ctx: app.ctx, plan: app.plan, analysis: app.analysis, mine: app.mine || !!d, dragRest: app.dragRest, day, selectedVenue: app.venue }, geom));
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
  return h('div', { class: 'controls' }, [seg, h('span', { class: 'doing' }, [activityText(d.sctx, d.state)]), muteButton()]);
}

function muteButton(): HTMLButtonElement {
  const b = h('button', { class: 'mute', 'aria-label': isMuted() ? '音を出す' : '音を消す' }, [isMuted() ? '🔇' : '🔊']);
  b.addEventListener('click', () => {
    unlockAudio();
    setMuted(!isMuted());
    render();
  });
  return b;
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
    const target = (e.target as Element).closest('[data-act],[data-rest],[data-venue]');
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
    const venue = target?.getAttribute('data-venue');
    if (venue && (app.screen === 'plan' || app.screen === 'day')) return openVenue(venue);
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
    h('span', { class: 'songs' }, [`♪ ${(a.songTitles ?? []).join(' / ')}`]), h('br'),
    h('span', { class: lv ? `lv${lv}` : '' }, [lvText]),
  ]);
  const r = el.getBoundingClientRect();
  const x = Math.min(Math.max(8, cx - r.left - 115), r.width - 238);
  const y = cy - r.top > r.height / 2 ? cy - r.top - 130 : cy - r.top + 24;
  tip.style.left = `${Math.max(4, x)}px`;
  tip.style.top = `${Math.max(4, y)}px`;
  el.append(tip);
}

// ---------- 会場パネル：その会場の出演者を名前つきで並べ、タップで印 ----------

function venueSheet(venueId: string): HTMLElement {
  const ve = app.ctx.city.venues.find((v) => v.id === venueId)!;
  const d = app.screen === 'day' ? app.day : null;
  const now = d ? d.state.t : -1;
  const acts = app.ctx.idx.byVenue.get(venueId) ?? [];
  const rows = acts.map((a) => {
    const tm = d ? d.sctx.world.times[a.id] : a;
    const mark = app.plan.marks[a.id];
    const lv = planLevel(app.ctx, a);
    const playing = d && tm.start <= now && now < tm.end;
    const past = d && tm.end <= now;
    const cancelled = d?.state.cancelKnown.includes(a.id);
    const watched = !!d?.state.watched[a.id]?.length;
    const songNow = playing ? songIndexAt(tm.start, tm.end, a.songs, now - tm.start) : -1;
    const row = h('button', { class: `vrow${playing ? ' now' : ''}${past ? ' past' : ''}`, 'data-act': a.id }, [
      h('span', { class: 'vt' }, [fmtTime(tm.start)]),
      h('span', { class: 'vm', style: mark ? `color:var(--${mark})` : false }, [mark ? MARK_ICON[mark] : '・']),
      h('span', { class: 'vn' }, [
        h('b', { style: `border-left:4px solid ${a.icon.color}` }, [a.name]),
        h('small', {}, [
          cancelled ? '中止' : playing ? `♪ いま「${songTitle(a, songNow)}」（${songNow + 1}/${a.songs}曲）` : `ラスト「${songTitle(a, a.songs - 1)}」・${a.songs}曲`,
        ]),
      ]),
      h('span', { class: 'vf' }, [`${'🔥'.repeat(flames(a.popularity))}${lv === 2 ? '⛔' : lv === 1 ? '⚠' : ''}${watched ? '✅' : ''}`]),
    ]);
    if (app.screen === 'plan') row.addEventListener('click', () => setPlan(cycleMark(app.plan, a.id, RULES)));
    return row;
  });
  const action = d ? goAction(d, ve.id) : '';
  const close = h('button', { class: 'vclose', 'aria-label': '閉じる' }, ['✕']);
  close.addEventListener('click', () => openVenue(null));
  const list = h('div', { class: 'vlist' }, rows);
  const sheet = h('div', { class: 'vpanel' }, [
    h('div', { class: 'bt' }, [
      h('b', {}, [`${VENUE_ICON[ve.icon]} ${ve.name.replace('（仮）', '')}`]),
      h('span', {}, [`${floorLabel(ve.floor)}・キャパ${ve.capacity}`]),
      close,
    ]),
    h('p', {}, [app.screen === 'plan' ? 'タップで印（★→◎→△→外す）' : '一時停止中。閉じると再開']),
    action,
    list,
  ]);
  // 今やっている組（計画中は最初の印）が見えるようにスクロール
  requestAnimationFrame(() => list.querySelector('.now, .vrow')?.scrollIntoView({ block: 'center' }));
  return sheet;
}

function goAction(d: Day, vid: string): HTMLElement {
  const st = d.state;
  const a = st.activity;
  const crowd = crowdOf(d.sctx, vid, st.t);
  const full = crowd >= RULES.regulation.fullAt;
  const crowdText = full ? '⛔ いま満員' : `混雑 ${Math.round(crowd * 100)}%`;
  const here = a.kind === 'inside' ? a.venueId : a.kind === 'outside' ? a.at : null;
  const heading = st.manualTo === vid || (a.kind === 'moving' && a.to === vid);
  let label: string;
  let sub: string;
  let disabled = false;
  if (a.kind === 'inside' && a.venueId === vid) {
    label = '🙌 この組を最後まで観る';
    sub = '予定のために途中で抜けない';
    disabled = st.stayCommitted !== null;
    if (disabled) sub = '最後まで観ると決めています';
  } else if (heading) {
    label = '🚶 向かっています';
    sub = crowdText;
    disabled = true;
  } else {
    const from = here ?? (a.kind === 'moving' ? a.to : d.sctx.city.station.id);
    const min = planTravelTime(d.sctx.city, from, vid, st.luggage, RULES) + (a.kind === 'moving' ? Math.max(0, a.arriveAt - st.t) : 0);
    label = '🚶 ここへ行く';
    sub = `徒歩${min}分・${fmtTime(st.t + min)}着 ／ ${crowdText}`;
  }
  const b = h('button', { class: `vgo${full && !disabled ? ' full' : ''}`, disabled: disabled ? '' : false }, [h('b', {}, [label]), h('small', {}, [sub])]);
  b.addEventListener('click', () => goHere(vid));
  return b;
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
  start.addEventListener('click', () => (unlockAudio(), (app.screen = 'locker'), render()));
  return h('div', { class: 'sheet' }, [
    h('h1', {}, ['サーキット、回れ。']),
    h('p', {}, [`${app.ctx.city.name}　seed ${app.seed}`]),
    h('div', { class: 'rules' }, [
      h('em', {}, ['★']), h('span', {}, ['タップで印。★絶対(3つまで) → ◎候補 → △プランB']),
      h('em', {}, ['▨']), h('span', {}, ['斜線は移動。赤く点滅したら間に合わない']),
      h('em', {}, ['◥']), h('span', {}, ['右上の赤い角は入場規制の恐れ。前の組から居座ると安全']),
      h('em', {}, ['🍙']), h('span', {}, ['休憩はドラッグで置く（2個まで）。長押しで詳細']),
      h('em', {}, ['🍺']), h('span', {}, ['入場のたびにドリンク代¥600。居座ればタダ']),
      h('em', {}, ['🗺']), h('span', {}, ['当日は地図の会場をタップして、いつでも行き先を変えられる。終演直後は空く']),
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
  unlockAudio();
  startPad();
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
  if (!d.state.decision && !d.state.finished && d.speed > 0 && !app.venue) {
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
  setTicking(d.speed > 0 && !d.state.decision && !app.venue && nearRegulation(d));
  if (changed) render();
  requestAnimationFrame(loop);
}

/** 次に向かう組の会場がもうすぐ満員か（チクタクを鳴らす） */
function nearRegulation(d: Day): boolean {
  const tg = d.state.targets.find((x) => x.status === 'pending');
  if (!tg) return false;
  const a = d.sctx.idx.byId.get(tg.actId)!;
  const tm = d.sctx.world.times[a.id];
  if (tm.start - d.state.t > 30 || d.state.activity.kind === 'inside') return false;
  return crowdOf(d.sctx, a.venueId, d.state.t) >= 0.85;
}

function crowdMap(d: Day): Record<string, number> {
  return Object.fromEntries(d.sctx.city.venues.map((v) => [v.id, crowdOf(d.sctx, v.id, d.state.t)]));
}

/** 会場パネルの「ここへ行く」 */
function goHere(venueId: string) {
  const d = app.day;
  if (!d) return;
  const r = goTo(d.sctx, d.state, venueId);
  d.state = r.state;
  onEvents(r.events);
  app.venue = null;
  d.last = performance.now();
  render();
}

function onEvents(events: SimEvent[]) {
  const d = app.day!;
  const now = performance.now();
  for (const e of events) {
    const t = toastText(d.sctx, e);
    if (t) d.toasts.push({ ...t, until: now + 2600 });
    if (e.type === 'enter') sfxCan();
    else if (e.type === 'regulated') sfxAlert();
    else if (e.type === 'decision' || e.type === 'cancel' || e.type === 'trouble') sfxPop();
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
  const score = scoreSim(d.sctx, d.state);
  const res: NonNullable<App['result']> = { score, share: null, shareMsg: '' };
  app.result = res;
  saveBest(score.total);
  stopAll();
  sfxFanfare();
  app.screen = 'result';
  render();
  // シェア画像は先に作っておく（§7）
  makeShareImage(d.sctx, score, buildTimeline(d.sctx, d.state, score), app.seed)
    .then((sh) => {
      res.share = sh;
      if (app.result === res) render();
    })
    .catch(() => {
      res.shareMsg = '画像を作れませんでした';
      if (app.result === res) render();
    });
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
  const res = app.result!;
  const sc = res.score;
  const d = app.day!;
  const kindJa: Record<string, string> = { full: '完走', partial: '途中まで', rejected: '規制', missed: '観られず', skipped: '見送り', noMoney: '金欠', cancelled: '中止' };
  const list = h('div', { class: 'result-list' }, sc.acts.map((r) => {
    const a = app.ctx.idx.byId.get(r.actId)!;
    return h('div', { class: `rk-${r.kind}` }, [
      h('span', { class: 't' }, [fmtTime(d.sctx.world.times[a.id].start)]),
      h('span', { class: 'm' }, [r.mark ? MARK_ICON[r.mark] : '・']),
      h('span', { class: 'n', style: `border-left:3px solid ${a.icon.color}` }, [a.name]),
      h('span', { class: 'k' }, [r.songsSeen ? `${kindJa[r.kind]} ${r.songsSeen}/${a.songs}曲` : kindJa[r.kind]]),
    ]);
  }));
  const tlBox = h('div', { class: 'timeline' });
  requestAnimationFrame(() => tlBox.replaceChildren(timelineSvg(buildTimeline(d.sctx, d.state, sc), tlBox.clientWidth || 320)));
  const share = h('button', { class: 'big', disabled: res.share ? false : '' }, [res.share ? '📤 結果をシェア' : '画像を準備中…']);
  share.addEventListener('click', async () => {
    if (!res.share) return;
    const r = await shareResult(res.share);
    res.shareMsg = r === 'fallback' ? '画像を保存して、Xの投稿画面を開きました' : '';
    render();
  });
  const again = h('button', { class: 'sub' }, ['もう一回']);
  again.addEventListener('click', () => {
    app.screen = 'plan';
    app.day = null;
    app.mine = false;
    render();
  });
  const fresh = h('button', { class: 'sub' }, ['新しいタイテ']);
  fresh.addEventListener('click', () => {
    Object.assign(app, newGame(randomSeed()));
    app.screen = 'locker';
    render();
  });
  return h('div', { class: 'sheet result' }, [
    h('div', { class: 'score' }, [`${sc.total}`, h('small', {}, ['点'])]),
    h('div', { class: 'title-badge' }, [`「${sc.titles[0]}」`]),
    h('p', {}, [`観た組 ${sc.seenCount}・入場 ${sc.entries}回・規制 ${sc.rejections}回`]),
    tlBox,
    h('div', { class: 'legend' }, [
      h('i', { style: 'background:#4ade80' }), '観た', h('i', { class: 'thin', style: 'background:#4a5063' }), '移動',
      h('i', { class: 'thin', style: 'background:#7c6cf0' }), '休憩', '⛔規制 🚫中止 ⚡トラブル',
    ]),
    list,
    share,
    res.shareMsg ? h('p', {}, [res.shareMsg]) : '',
    h('div', { class: 'row2' }, [again, fresh]),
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
