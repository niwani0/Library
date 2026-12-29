import assert from "node:assert/strict";
import { test } from "node:test";

import { getDailyPlan, gradeCard, mergeProgress, toDay } from "./schedule.js";

const words = Array.from({ length: 294 }, (_, i) => `w${i}`);
const dueCards = (n) => Object.fromEntries(words.slice(0, n).map((w) => [w, { b: 1, d: 100, t: 1 }]));

test("a right answer doubles the wait once a word is familiar", () => {
  assert.deepEqual(gradeCard({ b: 3, d: 100, t: 1 }, true, 100, 5), { b: 4, d: 108, t: 5 });
});
test("a wrong answer brings the word back tomorrow", () => {
  assert.deepEqual(gradeCard({ b: 5, d: 100, t: 1 }, false, 100, 5), { b: 1, d: 101, t: 5 });
});
test("new words are spread so the last three weeks are review", () => {
  assert.equal(getDailyPlan(words, {}, 100, 100 + 102).fresh.length, 4);
});
test("finishing today's new words offers no more until tomorrow", () => {
  assert.equal(getDailyPlan(words, dueCards(4), 99, 100 + 102, 4).fresh.length, 0);
});
test("a large backlog pauses new words", () => {
  assert.equal(getDailyPlan(words, dueCards(26), 100, 200).fresh.length, 0);
});
test("reviews are capped to keep a session short", () => {
  assert.equal(getDailyPlan(words, dueCards(26), 100, 200).reviews.length, 15);
});
test("a test date in the past still gives a workable day", () => {
  assert.equal(getDailyPlan(words, {}, 100, 50).fresh.length, 10);
});
test("merging two devices keeps the latest answer for each word", () => {
  const merged = mergeProgress({ cards: { a: { b: 2, d: 5, t: 9 } } }, { cards: { a: { b: 1, d: 3, t: 4 }, b: { b: 1, d: 3, t: 4 } } });
  assert.deepEqual(merged.cards, { a: { b: 2, d: 5, t: 9 }, b: { b: 1, d: 3, t: 4 } });
});
test("a day changes at local midnight", () => {
  assert.equal(toDay(new Date(2027, 2, 15, 0, 1)) - toDay(new Date(2027, 2, 14, 23, 59)), 1);
});
