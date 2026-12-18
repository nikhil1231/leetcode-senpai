// Shapes of the Fasanara study content. Everything here is static and checked against the submission
// (~/takehome/fasanara/java-eng-takehome-nikhil) and its notes repo; the submission is the source of truth.

export interface Fact { k: string; v: string }
export interface Decision { what: string; why: string; rejected?: string }
export interface QA { q: string; a: string }
export interface Section { heading: string; items: string[] }

/** What the drawer shows for one component of the architecture. */
export interface Detail {
  id: string;
  kicker: string;
  title: string;
  summary: string;
  facts?: Fact[];
  sections?: Section[];
  decisions?: Decision[];
  gotchas?: string[];
  ask?: QA[];
  code?: string[];
  /** Another view with more on this, e.g. "data" or "kafka". */
  more?: { view: string; label: string };
}

export interface DiagramNode {
  id: string; x: number; y: number; w: number; h: number; label: string; sub?: string;
  kind?: "group" | "node" | "ghost" | "store" | "topic" | "venue";
}
export interface DiagramEdge { id: string; from: string; to: string; label?: string; dashed?: boolean; fromSide?: "r" | "l" | "b" | "t"; toSide?: "r" | "l" | "b" | "t"; bend?: number }
