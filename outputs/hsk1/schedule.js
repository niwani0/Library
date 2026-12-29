const INTERVALS = [0, 1, 2, 4, 8, 16, 30];
const REVIEW_DAYS = 21;
const MAX_REVIEWS = 15;
const BACKLOG = 25;
const STRONG_BOX = 4;

export function toDay(date) {
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 864e5);
}

export function gradeCard(card, isRight, today, now) {
  const box = isRight ? Math.min((card?.b ?? 0) + 1, INTERVALS.length - 1) : 1;
  return { b: box, d: today + INTERVALS[box], t: now };
}

export function isStrong(card) {
  return card?.b >= STRONG_BOX;
}

export function getDailyPlan(words, cards, today, examDay, startedToday = 0) {
  const due = words.filter((w) => cards[w]?.d <= today).sort((a, b) => cards[a].d - cards[b].d);
  const unseen = words.filter((w) => !cards[w]);
  const teachingDays = Math.max(1, examDay - today - REVIEW_DAYS);
  const pace = Math.ceil((unseen.length + startedToday) / teachingDays);
  const perDay = Math.min(10, Math.max(3, pace));
  return { reviews: due.slice(0, MAX_REVIEWS), due: due.length, fresh: due.length > BACKLOG ? [] : unseen.slice(0, Math.max(0, perDay - startedToday)), pace };
}

export function mergeProgress(a, b) {
  const cards = { ...a.cards };
  for (const [w, card] of Object.entries(b.cards ?? {})) if (!cards[w] || card.t > cards[w].t) cards[w] = card;
  const days = mergeCounts(a.days, b.days);
  const started = mergeCounts(a.started, b.started);
  const tests = [...new Map([...(a.tests ?? []), ...(b.tests ?? [])].map((x) => [x.t, x])).values()].sort((x, y) => x.t - y.t);
  const exam = (b.exam?.t ?? 0) > (a.exam?.t ?? 0) ? b.exam : a.exam;
  return { cards, days, started, tests, exam };
}

function mergeCounts(a = {}, b = {}) {
  const counts = { ...a };
  for (const [d, n] of Object.entries(b)) counts[d] = Math.max(counts[d] ?? 0, n);
  return counts;
}
