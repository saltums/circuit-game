// コアロジックで共有する型。DOM には依存しない。
import type rulesJson from '../data/rules.json';

export type Rules = typeof rulesJson;

/** 会場ID（v1〜v5）または駅ID（st） */
export type LocId = string;

export type Venue = {
  id: string;
  name: string;
  capacity: number;
  floor: number; // 地下は負、地上1Fは 1
  locker: number;
  icon: string;
  x?: number;
  y?: number;
};

export type Edge = { from: LocId; to: LocId; walk: number };

export type City = {
  cityId: string;
  name: string;
  venues: Venue[];
  edges: Edge[];
  station: { id: LocId; name: string; lockerSlots: number; x?: number; y?: number };
};

export type Act = {
  id: string;
  venueId: string;
  name: string;
  start: number; // 分（720 = 12:00）
  end: number;
  songs: number; // 5〜6
  /** 曲名（songs 曲ぶん）。最後が代表曲 */
  songTitles?: string[];
  popularity: number; // 0〜1
  icon: { shape: string; color: string };
};

export type Timetable = {
  seed: number;
  cityId: string;
  acts: Act[]; // 会場順・開始時刻順
};

export type Mark = 'must' | 'want' | 'planB';

export type Plan = {
  marks: Record<string, Mark>; // actId → 印
  rests: number[]; // 休憩開始時刻
  stationLocker: boolean;
};

export type Names = {
  adjectives: string[];
  nouns: string[];
  shapes: string[];
  colors: string[];
  /** 実在バンドを1〜2文字もじった名前（rules.names.parody が true のときだけ使う） */
  parody?: string[];
  /** 曲名の材料：a（形容）＋ b（名詞） */
  songWords?: { a: string[]; b: string[] };
};
