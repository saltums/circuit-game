// 音（§5.1）。Web Audio だけで鳴らし、外部の音源は使わない。
// 平常は低いパッド、規制が近い会場があるとチクタク、規制で短いアラート、入場で「カン」。

let ac: AudioContext | null = null;
let master: GainNode | null = null;
let pad: { stop: () => void } | null = null;
let tickTimer = 0;
let muted = loadMuted();

function loadMuted(): boolean {
  try {
    return localStorage.getItem('circuit.mute') === '1';
  } catch {
    return false;
  }
}

export function isMuted(): boolean {
  return muted;
}

export function setMuted(m: boolean) {
  muted = m;
  try {
    localStorage.setItem('circuit.mute', m ? '1' : '0');
  } catch {
    /* 保存できなくても鳴らし分けはできる */
  }
  if (master && ac) master.gain.setTargetAtTime(m ? 0 : 1, ac.currentTime, 0.05);
}

/** ユーザー操作の中で呼ぶ（iOS は操作なしで音を出せない） */
export function unlockAudio() {
  if (!ac) {
    const C = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!C) return;
    ac = new C();
    master = ac.createGain();
    master.gain.value = muted ? 0 : 1;
    master.connect(ac.destination);
  }
  if (ac.state === 'suspended') void ac.resume();
}

function blip(freq: number, dur: number, type: OscillatorType, vol: number, when = 0, slideTo?: number) {
  if (!ac || !master) return;
  const t = ac.currentTime + when;
  const o = ac.createOscillator();
  const g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
}

/** 環境音的な低いパッド（当日フェーズのあいだ） */
export function startPad() {
  if (!ac || !master || pad) return;
  const out = ac.createGain();
  out.gain.value = 0;
  out.gain.setTargetAtTime(0.05, ac.currentTime, 1.5);
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 420;
  lp.connect(out).connect(master);
  const oscs = [55, 82.4, 110.3, 164.8].map((f, i) => {
    const o = ac!.createOscillator();
    o.type = i % 2 ? 'triangle' : 'sawtooth';
    o.frequency.value = f;
    o.detune.value = (i - 1.5) * 6;
    o.connect(lp);
    o.start();
    return o;
  });
  // ゆっくり揺らす
  const lfo = ac.createOscillator();
  const lg = ac.createGain();
  lfo.frequency.value = 0.07;
  lg.gain.value = 160;
  lfo.connect(lg).connect(lp.frequency);
  lfo.start();
  pad = {
    stop() {
      if (!ac) return;
      out.gain.setTargetAtTime(0, ac.currentTime, 0.4);
      const end = ac.currentTime + 2;
      oscs.forEach((o) => o.stop(end));
      lfo.stop(end);
    },
  };
}

export function stopAll() {
  pad?.stop();
  pad = null;
  setTicking(false);
}

/** 規制が近いあいだチクタク（0.5秒ごと） */
export function setTicking(on: boolean) {
  if (on && !tickTimer) {
    let k = 0;
    tickTimer = window.setInterval(() => blip(k++ % 2 ? 1500 : 1900, 0.03, 'square', 0.035), 500);
  } else if (!on && tickTimer) {
    clearInterval(tickTimer);
    tickTimer = 0;
  }
}

/** 規制：短いアラート */
export function sfxAlert() {
  blip(880, 0.12, 'square', 0.08);
  blip(660, 0.18, 'square', 0.08, 0.13);
}

/** 入場：ドリンクの「カン」 */
export function sfxCan() {
  blip(2400, 0.25, 'sine', 0.09, 0, 1800);
  blip(3700, 0.12, 'sine', 0.04);
}

/** 割り込み・通知：やわらかいポン */
export function sfxPop() {
  blip(620, 0.12, 'triangle', 0.07, 0, 780);
}

/** 終演 */
export function sfxFanfare() {
  [523, 659, 784, 1047].forEach((f, i) => blip(f, 0.35, 'triangle', 0.07, i * 0.11));
}
