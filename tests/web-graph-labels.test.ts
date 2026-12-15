import { expect, test } from "bun:test";
import { labelBudget, labelCandidates, labelOpacity, placeLabels, type LabelPoint } from "../src/web/lib/graph-labels.ts";

const pt = (index: number, x: number, y: number, over: Partial<LabelPoint> = {}): LabelPoint => ({ index, x, y, radius: 5, width: 60, height: 20, ...over });
const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

test("a pill goes to the right of its node first", () => {
  const [p] = placeLabels([pt(0, 100, 100)], { width: 400, height: 300 });
  expect(p).toMatchObject({ index: 0, side: "right", x: 110, y: 90 });
});

test("pills never overlap each other, and a point with no free side is skipped", () => {
  // Five nodes on top of each other: four sides, then nothing.
  const points = Array.from({ length: 5 }, (_, i) => pt(i, 200, 150));
  const out = placeLabels(points, { width: 400, height: 300 });
  expect(out.map((p) => p.side)).toEqual(["right", "left", "above", "below"]);
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) expect(overlap(out[i]!, out[j]!)).toBe(false);
});

test("pills keep inside the canvas and off the obstacles", () => {
  // Near the right edge the right side does not fit; an obstacle covers the left side.
  const out = placeLabels([pt(0, 350, 150)], { width: 400, height: 300, obstacles: [[280, 141, 345, 159]] });
  expect(out[0]!.side).toBe("above");
  expect(out[0]!.x + out[0]!.width).toBeLessThanOrEqual(396);
});

test("a strong label keeps its node clear of later pills", () => {
  const out = placeLabels([pt(0, 200, 150, { strong: true }), pt(1, 200, 175, { width: 30 })], { width: 400, height: 300 });
  // Node 1's right pill [210..240, 165..185] is free; nothing may cover node 0's disc [191..209, 141..159].
  expect(out[0]!.strong).toBe(true);
  for (const p of out.slice(1)) expect(overlap(p, { x: 191, y: 141, width: 18, height: 18 })).toBe(false);
});

test("max stops placement", () => {
  const points = Array.from({ length: 10 }, (_, i) => pt(i, 40 + i * 70, 40));
  expect(placeLabels(points, { width: 800, height: 300, max: 3 })).toHaveLength(3);
});

const degree = [9, 4, 3, 1, 1, 6, 0];
const base = {
  degree,
  inView: () => true,
  radius: () => 6,
  fog: () => 0,
  selected: -1,
  hovered: -1,
  hops: null,
  highlight: null,
};

test("around a selection: the selection, then hop 1 by links, then hop 2", () => {
  const hops = [2, 1, 0, 1, 2, 3, 255];
  expect(labelCandidates({ ...base, selected: 2, hops })).toEqual([2, 1, 3, 0, 4]);
  // A hover is named by its tooltip, so its own pill is left out.
  expect(labelCandidates({ ...base, hovered: 2, hops })).toEqual([1, 3, 0, 4]);
});

test("with nothing focused, links times projected size wins and deep fog drops out", () => {
  const radius = (i: number) => (i === 4 ? 30 : 6);
  const fog = (i: number) => (i === 5 ? 0.9 : 0);
  // Node 4 has one link but is close to the camera; node 5 is a hub deep in the fog; node 6 is a small leaf.
  expect(labelCandidates({ ...base, radius, fog })).toEqual([4, 0, 1, 2]);
});

test("a highlight labels its best-connected members in view", () => {
  const highlight = [0, 1, 1, 0, 0, 1, 0];
  expect(labelCandidates({ ...base, highlight, inView: (i) => i !== 5 })).toEqual([1, 2]);
});

test("budget and opacity", () => {
  expect(labelBudget(100, 100)).toBe(8);
  expect(labelBudget(1300, 800)).toBe(40);
  expect(labelOpacity(true, 1, 3)).toBe(1);
  expect(labelOpacity(false, 0, 1)).toBe(1);
  expect(labelOpacity(false, 1, 1)).toBeCloseTo(0.65);
  expect(labelOpacity(false, 0, 2)).toBeCloseTo(0.78);
});
