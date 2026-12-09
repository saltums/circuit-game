// SVG を組み立てる小さなヘルパ
const NS = 'http://www.w3.org/2000/svg';

type Attrs = Record<string, string | number | undefined | null | false>;

export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs = {}, children: (Node | string | null | false)[] = []): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== false) e.setAttribute(k, String(v));
  for (const c of children) if (c !== null && c !== false) e.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return e;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, children: (Node | string | null | false)[] = []): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== false) e.setAttribute(k, String(v));
  for (const c of children) if (c !== null && c !== false) e.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return e;
}

/** バンドのアイコン（形×色） */
export function bandShape(shape: string, cx: number, cy: number, r: number, attrs: Attrs = {}): SVGElement {
  const pts = (n: number, rot: number, rr: (i: number) => number) =>
    Array.from({ length: n }, (_, i) => {
      const a = rot + (i * 2 * Math.PI) / n;
      return `${(cx + rr(i) * Math.cos(a)).toFixed(1)},${(cy + rr(i) * Math.sin(a)).toFixed(1)}`;
    }).join(' ');
  switch (shape) {
    case 'square':
      return s('rect', { x: cx - r * 0.85, y: cy - r * 0.85, width: r * 1.7, height: r * 1.7, rx: 1.5, ...attrs });
    case 'triangle':
      return s('polygon', { points: pts(3, -Math.PI / 2, () => r * 1.1), ...attrs });
    case 'diamond':
      return s('polygon', { points: pts(4, -Math.PI / 2, () => r), ...attrs });
    case 'star':
      return s('polygon', { points: pts(10, -Math.PI / 2, (i) => (i % 2 ? r * 0.48 : r * 1.1)), ...attrs });
    case 'hex':
      return s('polygon', { points: pts(6, 0, () => r), ...attrs });
    default:
      return s('circle', { cx, cy, r, ...attrs });
  }
}

export const VENUE_ICON: Record<string, string> = {
  basement: '🕳️',
  deep: '🌊',
  tower: '🗼',
  rooftop: '🌇',
  tiny: '🏠',
  station: '🚉',
};

export const MARK_ICON: Record<string, string> = { must: '★', want: '◎', planB: '△' };

export function floorLabel(floor: number): string {
  return floor < 0 ? `B${-floor}` : `${floor}F`;
}

/** 人気度 → 炎の数（0〜3） */
export function flames(pop: number): number {
  return pop >= 0.9 ? 3 : pop >= 0.6 ? 2 : pop >= 0.35 ? 1 : 0;
}
