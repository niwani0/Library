import { getDailyPlan, gradeCard, isStrong, mergeProgress, toDay } from "./schedule.js";

const STORE_KEY = "hsk1-progress";
const PINYIN_KEY = "hsk1-pinyin";
const DEFAULT_EXAM = "2027-04-10";
const PASS = 120;
const TABS = { today: "Today", listen: "Listen", read: "Read", write: "Write", speak: "Speak", exam: "Exam" };
const GRID = `<svg class="grid" viewBox="0 0 100 100" aria-hidden="true"><path d="M0 50H100M50 0V100M0 0L100 100M100 0L0 100" stroke="#efb8b1" stroke-width=".6" stroke-dasharray="2.5 2" fill="none"/></svg>`;
// Pairs that share a meaning or are too close to be fair as wrong answers.
const LOOKALIKES = ["哪儿 哪里", "这儿 这里 这边", "那儿 那里 那边", "日 号", "块 元 钱", "汉语 中文 汉字 字", "星期日 星期天 星期", "看见 见 看", "会 能 可以", "睡 睡觉", "有点儿 一点儿 一些 有些 有的 些 少", "说 说话 读", "开 开车", "二 两", "早 早上 上午", "晚 晚上", "外 外边", "店 商店 超市", "电话 打电话 手机", "你 您", "半 一半", "分 分钟", "学 学习 读书 看 读", "雨 下雨", "病 生病 看病", "吗 呢 吧 了 的", "听 听见", "做 做饭", "喂 你 好", "不 没有 不要", "认识 知道", "想 要 觉得", "天 日 白天", "上课 上学 课", "下课 下班", "里 在", "们 些", "多少 几", "岁 年", "饭 米饭", "孩子 小朋友", "小学生 学生", "大学生 学生 中学生", "这 那", "回 去 来 到", "怎么 怎么样", "很 非常 太 真", "他们 她们 它们", "先生 男", "女士 女", "个 本 件 口"].map((s) => s.split(" "));

const el = (id) => document.getElementById(id);
const main = el("main");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const shuffle = (list) => list.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const isMark = (token) => "，？！".includes(token);
const zh = (s) => `<span class="zh" lang="zh-CN">${s}</span>`;

function readLocal(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function writeLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

const [data, strokes] = await Promise.all(["data.json", "strokes.json"].map(async (f) => {
  const r = await fetch(f);
  if (!r.ok) throw new Error(`${f}: ${r.status}`);
  return r.json();
})).catch((e) => {
  main.innerHTML = `<div class="in"><section><h1>The word list didn't load</h1><p>Check your connection and reload the page.</p></section></div>`;
  throw e;
});
const words = data.words.map(([h, p, en, isHuman], i) => ({ h, p, en, isHuman, clip: `w${i}` }));
const byHanzi = new Map(words.map((w) => [w.h, w]));
const order = words.map((w) => w.h);

let progress = mergeProgress({ cards: {}, days: {}, tests: [], exam: { d: DEFAULT_EXAM, t: 0 } }, readLocal(STORE_KEY, {}));
let showPinyin = readLocal(PINYIN_KEY, true);
let remote = null;
let isRemoteReady = false;
let lastRemote = "";
let saveTimer;
let stopView = () => {};
let onKey = null;

const today = () => toDay(new Date());
const examDay = () => { const [y, m, d] = progress.exam.d.split("-").map(Number); return toDay(new Date(y, m - 1, d)); };
const isKnown = (h) => Boolean(progress.cards[h]);
const canRead = (tokens) => tokens.every((t) => isMark(t) || isKnown(t));

function save() {
  const isLocal = writeLocal(STORE_KEY, progress);
  if (!remote) el("saved").textContent = isLocal ? "Progress is saved in this browser only." : "Progress can't be saved here.";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveRemote, 1200);
}
async function saveRemote() {
  const json = JSON.stringify(progress);
  if (!remote || !isRemoteReady || json === lastRemote) return;
  try {
    await remote.set({ json });
    lastRemote = json;
    el("saved").textContent = "Progress is saved to your account.";
  } catch {
    el("saved").textContent = "Couldn't save to your account just now. This browser has a copy.";
  }
}
async function connect() {
  const [db, user] = await Promise.all([window.claude?.use("db"), window.claude?.use("user")]);
  const id = db && user ? await user.id() : null;
  if (!id) return;
  remote = db.doc(`data/users/${id}/progress`);
  remote.onSnapshot((snap) => {
    if (snap.exists) {
      lastRemote = snap.data().json;
      progress = mergeProgress(progress, JSON.parse(lastRemote));
      writeLocal(STORE_KEY, progress);
    }
    if (snap.metadata?.fromCache) return;
    const isFirst = !isRemoteReady;
    isRemoteReady = true;
    el("saved").textContent = "Progress is saved to your account.";
    if (isFirst && view() === "today" && !onKey) render();
    saveRemote();
  }, () => { el("saved").textContent = "Couldn't reach your account. Progress is saved in this browser only."; });
}

function countAnswer() {
  const d = today();
  progress.days[d] = (progress.days[d] ?? 0) + 1;
}
function grade(h, isRight) {
  if (!isKnown(h)) progress.started[today()] = (progress.started[today()] ?? 0) + 1;
  progress.cards[h] = gradeCard(progress.cards[h], isRight, today(), Date.now());
}
function markMissed(h) {
  if (isKnown(h)) progress.cards[h] = { ...progress.cards[h], d: today(), t: Date.now() };
}

const packs = {};
function loadPack(name) {
  packs[name] ??= fetch(`${name}.mp3`).then((r) => { if (!r.ok) throw new Error(`${name}.mp3: ${r.status}`); return r.blob(); });
  packs[name].catch(() => { delete packs[name]; });
  return packs[name];
}
async function getClip(clip) {
  const [name, start, end] = data.clips[clip];
  return (await loadPack(name)).slice(start, end, "audio/mpeg");
}

const player = new Audio();
let playerUrl = "";
let playToken = 0;
async function play(clips, rate = 1) {
  const token = ++playToken;
  for (const clip of [clips].flat()) {
    if (token !== playToken) return;
    let blob;
    try { blob = await getClip(clip); } catch {
      el("saved").textContent = "The sound didn't load. Check your connection and press Play again.";
      return;
    }
    if (token !== playToken) return;
    URL.revokeObjectURL(playerUrl);
    playerUrl = URL.createObjectURL(blob);
    player.src = playerUrl;
    player.playbackRate = rate;
    try { await player.play(); } catch { return; }
    await new Promise((done) => { player.onended = player.onpause = player.onerror = done; });
  }
}
const audioButtons = (clips) => `<div class="row" style="justify-content:center"><button type="button" data-play="${[clips].flat()}">Play</button><button type="button" data-play="${[clips].flat()}" data-rate=".7">Slower</button></div>`;
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-play]");
  if (b) play(b.dataset.play.split(","), Number(b.dataset.rate ?? 1));
});
document.addEventListener("keydown", (e) => {
  if (!e.target.closest("input,select,dialog") && !e.ctrlKey && !e.metaKey && !e.altKey) onKey?.(e);
});

function sentence(tokens, withPinyin = showPinyin, gap = -1) {
  return zh(tokens.map((t, i) => {
    if (i === gap) return " ＿＿ ";
    if (isMark(t) || !withPinyin) return t;
    return `<ruby>${t}<rt>${esc(byHanzi.get(t).p)}</rt></ruby>`;
  }).join(""));
}
const wordLine = (w) => `${zh(w.h)} <span class="py">${esc(w.p)}</span> ${esc(w.en)}`;

function isTooClose(a, b) {
  return a.h === b.h || a.p.replace(/\s/g, "") === b.p.replace(/\s/g, "") || LOOKALIKES.some((g) => g.includes(a.h) && g.includes(b.h));
}
function getDistractors(w, count = 3) {
  const at = order.indexOf(w.h);
  const near = words.filter((x, i) => Math.abs(i - at) < 45 && !isTooClose(w, x));
  return shuffle(near).slice(0, count);
}
function createWordQuestion(w, mode) {
  const choices = shuffle([w, ...getDistractors(w)]);
  const shared = { word: w.h, answer: wordLine(w), clips: w.clip, short: true };
  if (mode === "pick") return { ...shared, skill: "read", ask: "Which word means this?", prompt: `<span class="mid">${esc(w.en)}</span>`, options: choices.map((x) => ({ html: zh(x.h), ok: x === w })) };
  const options = choices.map((x) => ({ html: esc(x.en), ok: x === w }));
  if (mode === "listen") return { ...shared, skill: "listen", ask: "What did you hear?", prompt: audioButtons(w.clip), autoplay: w.clip, options };
  return { ...shared, skill: "read", ask: "What does this mean?", prompt: `<span class="big">${zh(w.h)}</span>`, options };
}
function createSentenceQuestion(i, mode, count = 2) {
  const s = data.sentences[i];
  const others = shuffle(data.sentences.filter((x) => x !== s)).slice(0, count);
  const shared = { answer: `${sentence(s.t, true)}<br>${esc(s.en)}`, clips: `s${i}` };
  if (mode === "match") return { ...shared, skill: "listen", ask: "Which sentence did you hear?", prompt: audioButtons(`s${i}`), autoplay: `s${i}`, options: shuffle([s, ...others]).map((x) => ({ html: sentence(x.t), ok: x === s })) };
  const options = shuffle([s, ...others]).map((x) => ({ html: esc(x.en), ok: x === s }));
  if (mode === "listen") return { ...shared, skill: "listen", ask: "What did you hear?", prompt: audioButtons(`s${i}`), autoplay: `s${i}`, options };
  return { ...shared, skill: "read", ask: "What does this say?", prompt: `<span class="mid">${sentence(s.t)}</span>`, options };
}
function createReplyQuestion(i, mode) {
  const d = data.dialogues[i];
  const others = shuffle(data.dialogues.filter((x) => x.k !== d.k)).filter((x, n, all) => all.findIndex((y) => y.k === x.k) === n).slice(0, 2);
  const isListening = mode === "listen";
  return {
    skill: isListening ? "listen" : "read", ask: "Choose the best reply",
    prompt: isListening ? audioButtons(`q${i}`) : `<span class="mid">${sentence(d.q)}</span>`, autoplay: isListening ? `q${i}` : null,
    options: shuffle([d, ...others]).map((x) => ({ html: sentence(x.a), ok: x === d })),
    answer: `${sentence(d.q, true)}<br>${esc(d.qen)}<br>${sentence(d.a, true)}<br>${esc(d.aen)}`, clips: [`q${i}`, `a${i}`],
  };
}
function createBlankQuestion(i) {
  const b = data.blanks[i];
  const right = b.t[b.i];
  return {
    skill: "read", ask: "Fill the gap", short: true, prompt: `<span class="mid">${sentence(b.t, showPinyin, b.i)}</span>`,
    options: shuffle([right, ...b.wrong]).map((t) => ({ html: sentence([t]), ok: t === right })),
    answer: `${sentence(b.t, true)}<br>${esc(b.en)}`, clips: b.t.filter((t) => !isMark(t)).map((t) => byHanzi.get(t).clip),
  };
}
function createToneQuestion() {
  const base = pick(data.tones);
  const tone = 1 + Math.floor(Math.random() * 4);
  const clip = `t-${base}${tone}`;
  const names = ["1 ˉ high and level", "2 ˊ rising", "3 ˇ low, then rising", "4 ˋ falling"];
  return {
    skill: "listen", ask: `You will hear “${base}”. Which tone is it?`, prompt: audioButtons(clip), autoplay: clip, short: true,
    options: names.map((n, i) => ({ html: n, ok: i + 1 === tone })), answer: `Tone ${names[tone - 1]}`, clips: clip,
  };
}

function showQuestion(box, q, { onAnswer, onNext, isExam = false, nextLabel = "Next" }) {
  box.innerHTML = `<p class="soft">${q.ask}</p><div class="prompt">${q.prompt}</div>
    <div class="opts ${q.short ? "short" : "one"}">${q.options.map((o, i) => `<button type="button" data-i="${i}">${o.html}</button>`).join("")}</div>
    <div class="after" role="status"></div>`;
  const buttons = [...box.querySelectorAll(".opts button")];
  let isDone = false;
  const next = () => { onKey = null; onNext(); };
  const answer = (i) => {
    if (isDone || !buttons[i]) return;
    isDone = true;
    const isRight = q.options[i].ok;
    onAnswer(isRight, i);
    if (isExam) return next();
    buttons.forEach((b, n) => { b.disabled = true; if (q.options[n].ok) b.classList.add("right"); else if (n === i) b.classList.add("wrong"); });
    box.querySelector(".after").innerHTML = `<p><b>${isRight ? "Correct." : "Not quite."}</b></p><p>${q.answer}</p>${audioButtons(q.clips)}<button type="button" class="main">${nextLabel}</button>`;
    const go = box.querySelector(".after .main");
    go.onclick = next;
    go.focus({ preventScroll: true });
    go.scrollIntoView({ block: "nearest" });
    play(q.clips);
  };
  buttons.forEach((b, i) => { b.onclick = () => answer(i); });
  onKey = (e) => { if (/^[1-4]$/.test(e.key)) answer(Number(e.key) - 1); };
  if (q.autoplay) play(q.autoplay);
}

function mountWriter(node, char, options = {}) {
  return HanziWriter.create(node, char, {
    width: node.clientWidth, height: node.clientHeight, padding: node.clientWidth * .06, strokeColor: "#1b1413", outlineColor: "#e6c9c5",
    drawingColor: "#1b4b8f", highlightColor: "#c22a1c", drawingWidth: 26, charDataLoader: (c, done) => done(strokes[c]), ...options,
  });
}

function renderToday() {
  const plan = getDailyPlan(order, progress.cards, today(), examDay(), progress.started[today()]);
  const daysLeft = examDay() - today();
  const known = order.filter(isKnown).length;
  const size = plan.fresh.length + plan.reviews.length;
  const lead = byHanzi.get(plan.fresh[0] ?? plan.reviews[0] ?? pick(order));
  let streak = 0;
  for (let d = today() - (progress.days[today()] ? 0 : 1); progress.days[d]; d--) streak++;
  const summary = size
    ? `${plan.fresh.length} new words and ${plan.reviews.length} to review.${plan.due > 25 ? " No new words until the backlog shrinks." : ""}`
    : "Nothing else is due. If you have a spare minute, practise listening. More new words today would only mean more reviews later.";
  main.innerHTML = `<div class="hero"><div class="in"><div><h1>${size ? "Today's session" : "You're done for today"}</h1><p>${summary}</p>
    ${size ? `<button type="button" id="start">Start session</button>` : `<button type="button" id="more">Practise listening</button>`}</div>
    <div><div class="mi">${GRID}<div id="lead" role="img" aria-label="${lead.h}, ${esc(lead.p)}, ${esc(lead.en)}"></div></div></div></div></div>
    <div class="in"><div class="facts"><div><b>${known}</b>of ${order.length} words started</div><div><b>${order.filter((h) => isStrong(progress.cards[h])).length}</b>words strong</div><div><b>${Math.max(0, daysLeft)}</b>days to the test</div><div><b>${streak}</b>day streak</div></div>
    <section><div class="row"><label for="exam-date">Test date</label><input id="exam-date" type="date" value="${esc(progress.exam.d)}"><span class="small soft">${plan.pace > 10 ? "There isn't enough time left to cover every word. Consider a later date." : "Sets how many new words you get each day. Confirm the date with your test centre."}</span></div></section>
    <section><h2>Every word you need</h2><p class="soft">Words darken when you start them and turn red when they are strong. Tap one to hear it.</p>
    <p style="margin-top:12px"><input id="find" type="search" placeholder="Search English, pinyin or 汉字" aria-label="Search words" style="width:min(100%,340px)"></p><div class="wall zh" id="wall" lang="zh-CN"></div></section></div>`;
  const writer = mountWriter(el("lead"), lead.h[0]);
  if (matchMedia("(prefers-reduced-motion:no-preference)").matches) writer.animateCharacter();
  if (size) el("start").onclick = () => runSession(plan);
  else el("more").onclick = () => { location.hash = "listen"; };
  el("exam-date").onchange = (e) => {
    if (!e.target.value) return;
    progress.exam = { d: e.target.value, t: Date.now() };
    save();
    renderToday();
  };
  const flat = (s) => s.normalize("NFD").replace(/[\u0300-\u036f\s']/g, "").toLowerCase();
  const drawWall = (term) => {
    const found = words.filter((w) => !term || w.h.includes(term) || flat(w.p).includes(flat(term)) || w.en.toLowerCase().includes(term.toLowerCase()));
    el("wall").innerHTML = found.map((w) => `<button type="button" data-w="${w.h}" class="${isStrong(progress.cards[w.h]) ? "s" : isKnown(w.h) ? "k" : ""}">${w.h}</button>`).join("");
  };
  drawWall("");
  el("find").oninput = (e) => drawWall(e.target.value.trim());
  el("wall").onclick = (e) => { const b = e.target.closest("[data-w]"); if (b) showWord(byHanzi.get(b.dataset.w)); };
}
function showWord(w) {
  const box = el("word");
  box.innerHTML = `<p class="big">${zh(w.h)}</p><p class="py">${esc(w.p)}</p><p style="margin-block:6px 16px">${esc(w.en)}${w.isHuman ? "" : `<br><span class="small soft">Computer voice</span>`}</p>${audioButtons(w.clip)}<p style="margin-top:14px"><button type="button" id="close-word">Close</button></p>`;
  el("close-word").onclick = () => box.close();
  box.showModal();
  play(w.clip);
}

function runSession(plan) {
  const queue = [];
  const reviewModes = ["listen", "read", "pick"];
  plan.reviews.forEach((h) => queue.push({ h, mode: reviewModes[progress.cards[h].b % 3] }));
  for (let i = 0; i < plan.fresh.length; i += 2) {
    const pair = plan.fresh.slice(i, i + 2);
    pair.forEach((h) => queue.push({ h, mode: "learn" }));
    pair.forEach((h) => queue.push({ h, mode: "listen" }));
  }
  shuffle(plan.fresh).forEach((h) => queue.push({ h, mode: "read" }));
  const graded = new Set();
  let done = 0;
  let right = 0;
  let asked = 0;
  let hasSentences = false;

  const finish = () => {
    onKey = null;
    main.innerHTML = `<div class="in"><section class="card"><h1>Session done</h1><p style="margin-block:14px">${right} of ${asked} answers correct. Missed words come back tomorrow.</p><div class="row" style="justify-content:center"><button type="button" class="main" id="home">Back to today</button><button type="button" id="again">Say today's words</button></div></section></div>`;
    el("home").onclick = render;
    el("again").onclick = () => { location.hash = "speak"; };
  };
  const step = () => {
    if (!queue.length && !hasSentences) {
      hasSentences = true;
      const ready = data.sentences.map((s, i) => i).filter((i) => canRead(data.sentences[i].t));
      shuffle(ready).slice(0, 2).forEach((i) => queue.push({ sentence: i }));
    }
    const item = queue.shift();
    if (!item) return finish();
    main.innerHTML = `<div class="in"><div class="bar" role="progressbar" aria-label="Session progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(100 * done / (done + queue.length + 1))}"><i style="width:${100 * done / (done + queue.length + 1)}%"></i></div><div class="card" id="box"></div></div>`;
    done++;
    if (item.mode === "learn") return showLesson(el("box"), byHanzi.get(item.h), step);
    const q = item.h ? createWordQuestion(byHanzi.get(item.h), item.mode) : createSentenceQuestion(item.sentence, "listen");
    showQuestion(el("box"), q, {
      onNext: step,
      onAnswer: (isRight) => {
        asked++;
        if (isRight) right++;
        countAnswer();
        if (item.h && (!isRight || !graded.has(item.h))) grade(item.h, isRight);
        if (item.h) graded.add(item.h);
        if (item.h && !isRight) queue.splice(Math.min(3, queue.length), 0, item);
        save();
      },
    });
  };
  step();
}
function showLesson(box, w, onNext) {
  box.innerHTML = `<p class="soft">New word</p><div class="prompt"><span class="big">${zh(w.h)}</span><span class="py">${esc(w.p)}</span><span class="mid">${esc(w.en)}</span></div>
    ${audioButtons(w.clip)}<p class="soft" style="margin-block:14px">Say it out loud twice, copying the tone.</p><button type="button" class="main">I've said it</button>`;
  const go = box.querySelector(".main");
  go.onclick = () => { onKey = null; onNext(); };
  go.focus({ preventScroll: true });
  play(w.clip);
}

function getWordPool() {
  const known = words.filter((w) => isKnown(w.h));
  return known.length >= 8 ? known : words.slice(0, 20);
}
function getSentencePool(list, tokensOf) {
  const all = list.map((x, i) => i);
  const ready = all.filter((i) => canRead(tokensOf(list[i])));
  return ready.length >= 5 ? ready : all.slice(0, 12);
}
function renderDrill(title, note, modes) {
  let mode = Object.keys(modes)[0];
  let right = 0;
  let total = 0;
  let last = "";
  main.innerHTML = `<div class="in"><section><h1>${title}</h1><p class="soft" style="margin-top:8px">${note}</p><div class="seg" id="seg"></div><p id="score" class="small soft" style="text-align:center"></p><div class="card" id="box"></div></section></div>`;
  const ask = () => {
    let q = modes[mode].create();
    for (let n = 0; n < 5 && q.answer === last; n++) q = modes[mode].create();
    last = q.answer;
    showQuestion(el("box"), q, {
      onNext: ask,
      onAnswer: (isRight) => {
        total++;
        if (isRight) right++; else if (q.word) markMissed(q.word);
        countAnswer();
        save();
        el("score").textContent = `${right} of ${total} correct`;
      },
    });
  };
  const drawModes = () => {
    el("seg").innerHTML = Object.entries(modes).map(([k, m]) => `<button type="button" data-m="${k}" aria-pressed="${k === mode}">${m.label}</button>`).join("") + pinyinToggle();
  };
  el("seg").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.m) mode = b.dataset.m; else togglePinyin();
    drawModes();
    ask();
  };
  drawModes();
  ask();
}
const pinyinToggle = () => `<button type="button" data-pinyin>${showPinyin ? "Hide" : "Show"} pinyin</button>`;
function togglePinyin() {
  showPinyin = !showPinyin;
  writeLocal(PINYIN_KEY, showPinyin);
}
function renderListen() {
  renderDrill("Listen", "Half of the HSK 1 score. Start with tones until you get 9 out of 10.", {
    tones: { label: "Tones", create: createToneQuestion },
    words: { label: "Words", create: () => createWordQuestion(pick(getWordPool()), "listen") },
    sentences: { label: "Sentences", create: () => createSentenceQuestion(pick(getSentencePool(data.sentences, (s) => s.t)), "listen") },
    replies: { label: "Replies", create: () => createReplyQuestion(pick(getSentencePool(data.dialogues, (d) => [...d.q, ...d.a])), "listen") },
  });
}
function renderRead() {
  renderDrill("Read", "The other half of the score. Hide the pinyin now and then, so you read the characters and not the letters.", {
    words: { label: "Words", create: () => createWordQuestion(pick(getWordPool()), pick(["read", "pick"])) },
    sentences: { label: "Sentences", create: () => createSentenceQuestion(pick(getSentencePool(data.sentences, (s) => s.t)), "read") },
    gaps: { label: "Fill the gap", create: () => createBlankQuestion(pick(getSentencePool(data.blanks, (b) => b.t))) },
    replies: { label: "Replies", create: () => createReplyQuestion(pick(getSentencePool(data.dialogues, (d) => [...d.q, ...d.a])), "read") },
  });
}

function renderWrite() {
  const chars = [...new Set(getWordPool().flatMap((w) => [...w.h]))];
  let at = 0;
  let isTracing = true;
  let writer;
  main.innerHTML = `<div class="in"><section><h1>Write</h1><p class="soft" style="margin-top:8px">HSK 1 has no writing section, so keep this to a minute or two. It helps you tell similar characters apart.</p>
    <div class="two"><div class="mi" style="touch-action:none">${GRID}<div id="pad"></div></div><div><div id="info"></div><p id="msg" role="status" style="min-height:3em;margin-block:14px"></p>
    <div class="row"><button type="button" id="mode"></button><button type="button" id="demo">Show stroke order</button><button type="button" id="retry">Start again</button><button type="button" class="main" id="next">Next character</button></div></div></div></section></div>`;
  const startQuiz = () => {
    const c = chars[at];
    const w = getWordPool().find((x) => x.h.includes(c));
    el("info").innerHTML = `<p class="mid">${esc(w.en)}</p><p class="py">${esc(w.p)}</p>${isTracing ? `<p>${zh(w.h)}</p>` : ""}${w.h.length > 1 ? `<p class="soft">Character ${w.h.indexOf(c) + 1} of ${w.h.length} in this word</p>` : ""}`;
    el("mode").textContent = isTracing ? "Hide the outline" : "Show the outline";
    el("msg").textContent = isTracing ? "Trace each stroke in order." : "Write it from memory. A hint appears after three misses.";
    el("pad").replaceChildren();
    writer = mountWriter(el("pad"), c, { showCharacter: false, showOutline: isTracing });
    writer.quiz({
      showHintAfterMisses: isTracing ? 2 : 3,
      onComplete: ({ totalMistakes }) => {
        el("msg").textContent = totalMistakes ? `Done, with ${totalMistakes} missed ${totalMistakes === 1 ? "stroke" : "strokes"}.` : "Done with no mistakes.";
        countAnswer();
        save();
        play(w.clip);
      },
    });
  };
  el("mode").onclick = () => { isTracing = !isTracing; startQuiz(); };
  el("retry").onclick = startQuiz;
  el("demo").onclick = () => { writer.cancelQuiz(); writer.animateCharacter({ onComplete: () => { if (view() === "write") startQuiz(); } }); };
  el("next").onclick = () => { at = (at + 1) % chars.length; startQuiz(); };
  startQuiz();
}

function getPitch(samples, rate) {
  const size = Math.round(rate * .04);
  const hop = Math.round(rate * .01);
  const minLag = Math.floor(rate / 420);
  const maxLag = Math.ceil(rate / 75);
  const frames = [];
  let peak = 0;
  for (let at = 0; at + size + maxLag < samples.length; at += hop) {
    let energy = 0;
    for (let i = 0; i < size; i++) energy += samples[at + i] ** 2;
    peak = Math.max(peak, energy);
    const scores = [];
    let best = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      let other = 0;
      for (let i = 0; i < size; i++) { sum += samples[at + i] * samples[at + i + lag]; other += samples[at + i + lag] ** 2; }
      scores.push(sum / Math.sqrt(energy * other || 1));
      best = Math.max(best, scores.at(-1));
    }
    // The shortest lag close to the best score avoids reading the pitch an octave too low.
    let i = scores.findIndex((s) => s > best * .92);
    while (scores[i + 1] > scores[i]) i++;
    frames.push({ energy, hz: best > .7 ? rate / (minLag + i) : 0 });
  }
  const voiced = frames.map((f) => (f.energy > peak * .02 ? f.hz : 0));
  const first = voiced.findIndex(Boolean);
  if (first < 0) return [];
  const last = voiced.findLastIndex(Boolean);
  const sorted = voiced.filter(Boolean).sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  return voiced.slice(first, last + 1).map((hz) => (hz ? 12 * Math.log2(hz / median) : null));
}
async function decodePitch(buffer) {
  const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(buffer);
  return getPitch(audio.getChannelData(0), audio.sampleRate);
}
function drawPitch(canvas, curves) {
  const scale = devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * scale;
  canvas.height = canvas.clientHeight * scale;
  const g = canvas.getContext("2d");
  curves.forEach(({ points, node }) => {
    g.strokeStyle = getComputedStyle(node).color;
    g.lineWidth = 4 * scale;
    g.lineCap = "round";
    g.beginPath();
    let isDown = false;
    points.forEach((p, i) => {
      if (p === null) { isDown = false; return; }
      const x = canvas.width * (.04 + .92 * i / Math.max(1, points.length - 1));
      const y = canvas.height * (.5 - Math.max(-11, Math.min(11, p)) / 24);
      if (isDown) g.lineTo(x, y); else g.moveTo(x, y);
      isDown = true;
    });
    g.stroke();
  });
}
function renderSpeak() {
  let kind = "words";
  let item;
  let model = [];
  let mine = [];
  let myUrl = "";
  let recorder = null;
  let stream = null;
  const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  main.innerHTML = `<div class="in"><section><h1>Speak</h1><p class="soft" style="margin-top:8px">Listen, copy, then compare. Tones change the meaning, so match the shape of the line, not its exact height.</p><div class="seg" id="seg"></div>
    <div class="card"><div class="prompt" id="say"></div><div class="row" style="justify-content:center"><button type="button" id="hear">Hear it</button><button type="button" id="slow">Slower</button><button type="button" class="main" id="record">Record yourself</button><button type="button" id="mine" hidden>Play mine</button><button type="button" id="next">Next</button></div>
    <p id="msg" role="status" style="min-height:3em;margin-top:14px"></p><canvas id="pitch" role="img" aria-label="Pitch of the recording and of your voice"></canvas>
    <p class="small"><span id="c-model" style="color:var(--blue)">Blue: the recording</span> &nbsp; <span id="c-mine" style="color:var(--accent)">Red: you</span></p></div></section></div>`;
  const draw = () => { if (el("pitch")) drawPitch(el("pitch"), [{ points: model, node: el("c-model") }, { points: mine, node: el("c-mine") }]); };
  const clearMine = () => { mine = []; URL.revokeObjectURL(myUrl); myUrl = ""; el("mine").hidden = true; };
  const stopRecording = () => { if (recorder?.state === "recording") recorder.stop(); };
  const load = async (canPlay = true) => {
    stopRecording();
    clearMine();
    if (kind === "words") {
      const w = pick(getWordPool());
      item = { clip: w.clip };
      el("say").innerHTML = `<span class="big">${zh(w.h)}</span><span class="py">${esc(w.p)}</span><span>${esc(w.en)}</span>`;
    } else {
      const i = pick(getSentencePool(data.sentences, (s) => s.t));
      item = { clip: `s${i}` };
      el("say").innerHTML = `<span class="mid">${sentence(data.sentences[i].t, true)}</span><span>${esc(data.sentences[i].en)}</span>`;
    }
    el("msg").textContent = canRecord ? "" : "Recording isn't available here. Copy the voice out loud instead.";
    model = [];
    const current = item;
    if (canPlay) play(item.clip);
    const points = await getClip(item.clip).then((b) => b.arrayBuffer()).then(decodePitch).catch(() => []);
    if (current === item && el("pitch")) { model = points; draw(); }
  };
  const record = async () => {
    if (recorder?.state === "recording") return stopRecording();
    player.pause();
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch {
      if (el("msg")) el("msg").textContent = "The microphone isn't available here. Open this page in a desktop browser to record, or copy the voice out loud.";
      return;
    }
    if (view() !== "speak") return stream.getTracks().forEach((t) => t.stop());
    const current = item;
    const chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      if (!el("record") || current !== item) return;
      el("record").textContent = "Record again";
      const blob = new Blob(chunks, { type: recorder.mimeType });
      clearMine();
      myUrl = URL.createObjectURL(blob);
      el("mine").hidden = false;
      mine = await blob.arrayBuffer().then(decodePitch).catch(() => []);
      if (!el("msg") || current !== item) return;
      el("msg").textContent = mine.length ? "Compare the two lines. Do yours rise and fall in the same places?" : "I couldn't pick out your voice. Move closer and try again.";
      countAnswer();
      save();
      draw();
    };
    recorder.start();
    el("record").textContent = "Stop";
    el("msg").textContent = "Recording… it stops by itself after 6 seconds.";
    const started = recorder;
    setTimeout(() => { if (started.state === "recording") started.stop(); }, 6000);
  };
  const drawModes = () => { el("seg").innerHTML = ["words", "sentences"].map((k) => `<button type="button" data-m="${k}" aria-pressed="${k === kind}">${k === "words" ? "Words" : "Sentences"}</button>`).join(""); };
  el("seg").onclick = (e) => { const b = e.target.closest("button"); if (b) { kind = b.dataset.m; drawModes(); load(); } };
  el("hear").onclick = () => play(item.clip);
  el("slow").onclick = () => play(item.clip, .7);
  el("mine").onclick = () => { playToken++; player.src = myUrl; player.playbackRate = 1; player.play().catch(() => {}); };
  el("next").onclick = () => { el("record").textContent = "Record yourself"; load(); };
  el("record").onclick = record;
  el("record").hidden = !canRecord;
  drawModes();
  load(false);
  addEventListener("resize", draw);
  stopView = () => { removeEventListener("resize", draw); stopRecording(); stream?.getTracks().forEach((t) => t.stop()); URL.revokeObjectURL(myUrl); };
}

function createExam() {
  const take = (list, n) => shuffle(list.map((x, i) => i)).slice(0, n);
  const w = take(words, 10);
  const s = take(data.sentences, 15);
  const d = take(data.dialogues, 10);
  return [
    ...w.slice(0, 5).map((i) => createWordQuestion(words[i], "listen")), ...s.slice(0, 5).map((i) => createSentenceQuestion(i, "listen")),
    ...s.slice(5, 10).map((i) => createSentenceQuestion(i, "match")), ...d.slice(0, 5).map((i) => createReplyQuestion(i, "listen")),
    ...w.slice(5).map((i) => createWordQuestion(words[i], "read")), ...s.slice(10).map((i) => createSentenceQuestion(i, "read")),
    ...take(data.blanks, 5).map(createBlankQuestion), ...d.slice(5).map((i) => createReplyQuestion(i, "read")),
  ];
}
function renderExam() {
  const known = order.filter(isKnown).length;
  main.innerHTML = `<div class="in"><section><h1>Practice exam</h1><p style="margin-block:12px;max-width:62ch">40 questions: 20 listening, then 20 reading. Each half is worth 100 points and ${PASS} of 200 is the reported pass mark. The question styles are my own, not official ones, so also do an official sample paper before the test.</p>
    ${known < 150 ? `<p style="margin-bottom:12px"><b>You have started ${known} of ${order.length} words.</b> The exam uses all of them, so a low score now tells you little. It gets useful after about 150.</p>` : ""}
    <button type="button" class="main" id="go">Start the exam</button></section>
    ${progress.tests.length ? `<section><h2>Your results</h2>${progress.tests.slice(-10).reverse().map((t) => `<p style="margin-top:14px"><b>${t.l + t.r} of 200</b> ${t.l + t.r >= PASS ? "pass" : "below the pass mark"} <span class="soft">on ${new Date(t.t).toLocaleDateString()}, listening ${t.l}, reading ${t.r}</span></p><div class="bar" style="margin:6px 0 0"><i style="width:${(t.l + t.r) / 2}%"></i></div>`).join("")}</section>` : ""}</div>`;
  el("go").onclick = runExam;
}
function runExam() {
  const questions = createExam();
  const marks = [];
  const started = Date.now();
  const clock = () => { const s = Math.floor((Date.now() - started) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const timer = setInterval(() => { if (el("clock")) el("clock").textContent = clock(); }, 1000);
  stopView = () => clearInterval(timer);
  const finish = () => {
    clearInterval(timer);
    const score = (skill) => 5 * questions.filter((q, i) => q.skill === skill && marks[i]).length;
    const result = { t: Date.now(), l: score("listen"), r: score("read") };
    questions.forEach((q, i) => { if (q.word && !marks[i]) markMissed(q.word); });
    progress.tests.push(result);
    save();
    const total = result.l + result.r;
    const missed = questions.filter((q, i) => !marks[i]);
    main.innerHTML = `<div class="in"><section><h1>${total} of 200</h1><p style="margin-block:12px">${total >= PASS ? "That clears the pass mark." : `That is ${PASS - total} points short of the pass mark.`} Listening ${result.l}, reading ${result.r}, in ${clock()}.</p><button type="button" class="main" id="back">Back</button></section>
      ${missed.length ? `<section><h2>What you missed</h2><ol class="miss">${missed.map((q) => `<li>${q.answer} <button type="button" data-play="${[q.clips].flat()}">Play</button></li>`).join("")}</ol></section>` : ""}</div>`;
    el("back").onclick = render;
    scrollTo(0, 0);
  };
  const step = () => {
    const i = marks.length;
    if (i === questions.length) return finish();
    main.innerHTML = `<div class="in"><div class="bar"><i style="width:${100 * i / questions.length}%"></i></div><p class="small soft" style="text-align:center;margin-top:10px">${questions[i].skill === "listen" ? "Listening" : "Reading"}, question ${i + 1} of ${questions.length}, <span id="clock">${clock()}</span></p><div class="card" id="box"></div></div>`;
    showQuestion(el("box"), questions[i], { isExam: true, onNext: step, onAnswer: (isRight) => { marks.push(isRight); countAnswer(); } });
  };
  step();
}

const views = { today: renderToday, listen: renderListen, read: renderRead, write: renderWrite, speak: renderSpeak, exam: renderExam };
function view() {
  const name = location.hash.slice(1);
  return views[name] ? name : "today";
}
function render() {
  stopView();
  stopView = () => {};
  onKey = null;
  playToken++;
  player.pause();
  el("nav").innerHTML = Object.entries(TABS).map(([k, label]) => `<a href="#${k}"${k === view() ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  views[view()]();
  scrollTo(0, 0);
}
el("nav").onclick = (e) => { const a = e.target.closest("a"); if (a?.hash === `#${view()}`) render(); };
addEventListener("hashchange", render);
render();
save();
loadPack("words").then(() => loadPack("sentences")).catch(() => {});
connect().catch(() => { el("saved").textContent = "Couldn't reach your account. Progress is saved in this browser only."; });
