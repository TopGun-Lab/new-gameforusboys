// ===== Constants =====
const TOTAL_TIME = 45;
const MIN_CATEGORIES = 3;
const HELP_PER_TEAM = 3;
const FEUD_ROUNDS_COUNT = 5;
const LB_TURN_TIME = 30;

const QUESTION_TIME_BY_VALUE = { 200: 25, 400: 35, 600: 45 };

function questionTimeFor(points) {
  return QUESTION_TIME_BY_VALUE[points] || TOTAL_TIME;
}
// ===== Persistent Progress Storage =====
const STORAGE_KEYS = {
  feudUsed: "asbghm_feud_used_v1",
  lbUsedPrompts: "asbghm_lb_used_prompts_v1",
  triviaUsed: "asbghm_trivia_used_v1"
};

function loadSet(key) {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) || "[]"));
  } catch {
    return new Set();
  }
}

function saveSet(key, set) {
  try {
    localStorage.setItem(key, JSON.stringify([...set]));
  } catch {}
}

function clearProgressStorage() {
  Object.values(STORAGE_KEYS).forEach((k) => localStorage.removeItem(k));
}

// ===== Trivia board builder =====
// كل فئة قد تحتوي على عدد كبير من الأسئلة (20 مثلاً)، لكن اللوحة تعرض 6 فقط:
// سؤالان من كل مستوى نقاط (200 / 400 / 600). نفضّل الأسئلة التي لم تُلعب من قبل،
// وعندما تُستهلك أسئلة مستوى ما نعيد تدويرها تلقائياً، فتبقى الفئة متاحة دائماً.
const BOARD_PER_TIER = 2;

function triviaKey(cat, q) {
  return `${cat.id}::${q.q}`;
}

function buildBoardCategories(selectedCats) {
  const saved = loadSet(STORAGE_KEYS.triviaUsed);
  let changed = false;

  const boards = selectedCats.map((cat) => {
    const byTier = new Map();
    cat.questions.forEach((q) => {
      if (!byTier.has(q.value)) byTier.set(q.value, []);
      byTier.get(q.value).push(q);
    });

    const picked = [];
    [...byTier.keys()]
      .sort((a, b) => a - b)
      .forEach((value) => {
        const pool = byTier.get(value);
        const need = Math.min(BOARD_PER_TIER, pool.length);
        let fresh = pool.filter((q) => !saved.has(triviaKey(cat, q)));
        if (fresh.length < need) {
          pool.forEach((q) => saved.delete(triviaKey(cat, q)));
          changed = true;
          fresh = pool;
        }
        picked.push(...shuffleArray(fresh).slice(0, need));
      });

    return { ...cat, questions: picked };
  });

  if (changed) saveSet(STORAGE_KEYS.triviaUsed, saved);
  return boards;
}

// ===== Leaderboard topic helpers =====
const LB_RANDOM_VALUE = "__random";

function pickRandomLbPrompt() {
  const used = loadSet(STORAGE_KEYS.lbUsedPrompts);
  let pool = LEADERBOARD_PROMPTS.filter((p) => !used.has(p.id));
  if (pool.length === 0) {
    used.clear();
    saveSet(STORAGE_KEYS.lbUsedPrompts, used);
    pool = LEADERBOARD_PROMPTS;
  }
  return shuffleArray(pool)[0] || LEADERBOARD_PROMPTS[0];
}

function markLbPromptUsed(id) {
  const used = loadSet(STORAGE_KEYS.lbUsedPrompts);
  used.add(id);
  saveSet(STORAGE_KEYS.lbUsedPrompts, used);
}

function resolveLbPrompt(topicId) {
  if (topicId && topicId !== LB_RANDOM_VALUE) {
    const chosen = LEADERBOARD_PROMPTS.find((p) => p.id === topicId);
    if (chosen) return chosen;
  }
  return pickRandomLbPrompt();
}

// ===== Trivia State =====
const state = {
  teamA: { name: "الفريق أ", score: 0, help: [] },
  teamB: { name: "الفريق ب", score: 0, help: [] },
  current: "A",
  selectedCategoryIds: new Set(["history", "geography", "science", "saudi", "sports", "gaming"]),
  lobbyHelpA: [],
  lobbyHelpB: [],
  activeCategories: [],
  used: new Set(),
  active: null,
  blockedTeam: null,
  timerId: null,
  timeLeft: TOTAL_TIME,
  currentMultiplier: 1,
  currentPitActive: false,
  currentChoicesRendered: false
};

// ===== Family Feud State =====
const feudState = {
  teamA: { name: "الفريق أ", score: 0 },
  teamB: { name: "الفريق ب", score: 0 },
  current: "A",
  startingTeam: "A",
  rounds: [],
  roundIndex: 0,
  question: null,
  revealed: [],
  bank: 0,
  strikes: 0,
  stealMode: false,
  stealTeam: null,
  normalTeam: null,
  roundOver: false
};

// ===== Game 3: Leaderboard State =====
const lbState = {
  playerA: { name: "اللاعب الأول", score: 0, guessesLeft: 5 },
  playerB: { name: "اللاعب الثاني", score: 0, guessesLeft: 5 },
  current: "A",
  prompt: null,
  usedAnswerIndexes: new Set(),
  discovered: [],
  turnTimeLeft: LB_TURN_TIME,
  timerId: null,
  gameOver: false
};

// ===== Game 4: Impostor State =====
const impostorState = {
  players: [],
  pair: null,
  roleIndex: 0,
  roundsTotal: 3,
  currentRound: 1,
  questionInRound: 1,
  questionsPerRound: 4,
  askerIndex: 0,
  answererIndex: 1,
  promptIndex: 0,
  votes: {},
  votingIndex: 0,
  suspectIndex: null,
  guessCorrect: false
};

const IMP_AVATARS = ["🧑‍🌾", "🧑‍💻", "🧑‍🚀", "🧑‍🎨", "🕵️", "🧙", "🥷", "👩‍🔬"];

// ===== Helpers =====
function $(id) {
  return document.getElementById(id);
}

function setHidden(id, hidden) {
  const el = $(id);
  if (!el) return;
  el.classList.toggle("hidden", hidden);
}

function hideScreens(ids) {
  ids.forEach((id) => setHidden(id, true));
}

function on(id, evt, fn) {
  const el = $(id);
  if (el) el.addEventListener(evt, fn);
}

function getHelpMeta(id) {
  return HELP_CARDS.find((h) => h.id === id);
}

// خلط عادل (Fisher–Yates) — الطريقة القديمة sort(() => Math.random() - 0.5) غير منحازة إحصائياً بشكل صحيح
function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const ALL_SCREENS = [
  "hub-screen",
  "feud-screen",
  "leaderboard-screen",
  "impostor-screen",
  "step-names",
  "step-categories",
  "step-help",
  "game-screen"
];

// ===== Hub & Navigation =====
function goToHub() {
  clearTimer();
  clearLbTimer();
  setHidden("winner-modal", true);
  setHidden("question-modal", true);
  hideScreens(ALL_SCREENS);
  setHidden("hub-screen", false);
  setHidden("global-home-btn", true);
}

function openTriviaFlow() {
  clearTimer();
  clearLbTimer();
  setHidden("winner-modal", true);
  setHidden("question-modal", true);
  hideScreens(ALL_SCREENS);
  setHidden("step-names", false);
  setHidden("global-home-btn", false);
}

function openFeudFlow() {
  clearTimer();
  clearLbTimer();
  setHidden("winner-modal", true);
  setHidden("question-modal", true);
  hideScreens(ALL_SCREENS);
  setHidden("feud-screen", false);
  setHidden("feud-setup", false);
  setHidden("feud-game", true);
  setHidden("global-home-btn", false);
}

function openLeaderboardFlow() {
  clearTimer();
  clearLbTimer();
  setHidden("winner-modal", true);
  setHidden("question-modal", true);
  hideScreens(ALL_SCREENS);
  setHidden("leaderboard-screen", false);
  setHidden("lb-setup", false);
  setHidden("lb-game", true);
  setHidden("global-home-btn", false);
  populateLbTopics();
}

function openImpostorFlow() {
  clearTimer();
  clearLbTimer();
  setHidden("winner-modal", true);
  setHidden("question-modal", true);
  hideScreens(ALL_SCREENS);
  setHidden("impostor-screen", false);
  setHidden("imp-setup", false);
  setHidden("imp-roles", true);
  setHidden("imp-discussion", true);
  setHidden("imp-voting", true);
  setHidden("imp-guess", true);
  setHidden("imp-result", true);
  setHidden("global-home-btn", false);
}

// ===== Game 3: Leaderboard Logic =====
function populateLbTopics() {
  const select = $("lb-topic-select");
  if (!select) return;
  if (typeof LEADERBOARD_PROMPTS === "undefined") return;

  const previous = select.value;
  select.innerHTML = "";

  const randomOpt = document.createElement("option");
  randomOpt.value = LB_RANDOM_VALUE;
  randomOpt.textContent = "🎲 عشوائي (موضوع جديد)";
  select.appendChild(randomOpt);

  // كل المواضيع تبقى متاحة دائماً؛ نضع علامة ✓ على ما تم لعبه سابقاً فقط
  const usedPrompts = loadSet(STORAGE_KEYS.lbUsedPrompts);
  LEADERBOARD_PROMPTS.forEach((p) => {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = (usedPrompts.has(p.id) ? "✓ " : "") + p.title;
    select.appendChild(opt);
  });

  const stillThere = [...select.options].some((o) => o.value === previous);
  select.value = stillThere ? previous : LB_RANDOM_VALUE;
}

function startLeaderboardGame() {
  if (typeof LEADERBOARD_PROMPTS === "undefined") return;

  const nameA = $("lb-player-a-input").value.trim() || "اللاعب الأول";
  const nameB = $("lb-player-b-input").value.trim() || "اللاعب الثاني";
  const turns = parseInt($("lb-turns-select").value, 10) || 5;
  const topicId = $("lb-topic-select").value;

  // الموضوع المختار يُلعب دائماً (حتى لو لُعب سابقاً)، والعشوائي يفضّل غير الملعوب
  const prompt = resolveLbPrompt(topicId);
  markLbPromptUsed(prompt.id);

  lbState.playerA = { name: nameA, score: 0, guessesLeft: turns };
  lbState.playerB = { name: nameB, score: 0, guessesLeft: turns };
  lbState.current = "A";
  lbState.prompt = prompt;
  lbState.usedAnswerIndexes = new Set();
  lbState.discovered = [];
  lbState.gameOver = false;

  setHidden("lb-setup", true);
  setHidden("lb-game", false);

  $("lb-prompt-title").textContent = prompt.prompt;
  $("lb-topic-badge").textContent = prompt.title;
  $("lb-topic-hint").textContent = prompt.hint || "";
  setHidden("lb-feedback", true);
  setHidden("lb-next-round-btn", true);
  $("lb-last-points").textContent = "آخر نقاط: —";
  $("lb-guess-input").value = "";
  $("lb-guess-input").disabled = false;
  $("lb-guess-btn").disabled = false;
  $("lb-pass-btn").disabled = false;

  renderLbScores();
  renderLbDiscovered();
  startLbTurnTimer();
  $("lb-guess-input").focus();
}

function normalizeLbText(str) {
  return String(str || "")
    .toLowerCase()
    .trim()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ");
}

function renderLbScores() {
  $("lb-player-a-label").textContent = lbState.playerA.name;
  $("lb-player-b-label").textContent = lbState.playerB.name;
  $("lb-player-a-score").textContent = lbState.playerA.score;
  $("lb-player-b-score").textContent = lbState.playerB.score;

  const isA = lbState.current === "A";
  $("lb-player-a-card").classList.toggle("active", isA && !lbState.gameOver);
  $("lb-player-b-card").classList.toggle("active", !isA && !lbState.gameOver);

  const currentName = isA ? lbState.playerA.name : lbState.playerB.name;
  $("lb-turn-indicator").textContent = lbState.gameOver ? "انتهى التحدي" : `دور: ${currentName}`;

  $("lb-turns-left-badge").textContent =
    `متبقي ${lbState.playerA.name}: ${lbState.playerA.guessesLeft} | ${lbState.playerB.name}: ${lbState.playerB.guessesLeft}`;

  $("lb-found-count").textContent = `الإجابات المكتشفة: ${lbState.discovered.length}`;
}

function renderLbDiscovered() {
  const container = $("lb-discovered-list");
  container.innerHTML = "";

  const sorted = [...lbState.discovered].sort((a, b) => b.points - a.points);

  sorted.forEach((item) => {
    const el = document.createElement("div");
    el.className = "lb-discovered-item" + (item.points >= 300 ? " rare-high" : "");
    el.innerHTML = `
      <div class="lb-item-top">
        <span>${item.name}</span>
        <span class="lb-item-points">+${item.points}</span>
      </div>
      <div class="lb-item-meta">
        <span>${item.tier}</span>
        <span>بواسطة: ${item.by}</span>
      </div>
    `;
    container.appendChild(el);
  });
}

function submitLbGuess() {
  if (lbState.gameOver || !lbState.prompt) return;

  const input = $("lb-guess-input");
  const raw = input.value.trim();
  if (!raw) return;

  const norm = normalizeLbText(raw);
  input.value = "";

  const answers = lbState.prompt.answers;
  let foundIndex = -1;

  for (let i = 0; i < answers.length; i++) {
    const ans = answers[i];
    const targets = [ans.name, ...(ans.aliases || [])].map(normalizeLbText);
    if (targets.includes(norm)) {
      foundIndex = i;
      break;
    }
  }

  if (foundIndex === -1) {
    showLbFeedback(`❌ «${raw}» غير مدرجة أو غير صحيحة.`, "error");
    passLbTurn();
    return;
  }

  if (lbState.usedAnswerIndexes.has(foundIndex)) {
    const existing = answers[foundIndex];
    showLbFeedback(`⚠️ الإجابة «${existing.name}» تم ذكرها مسبقاً!`, "info");
    return;
  }

  const ans = answers[foundIndex];
  lbState.usedAnswerIndexes.add(foundIndex);

  const currentPlayer = lbState.current === "A" ? lbState.playerA : lbState.playerB;
  currentPlayer.score += ans.points;

  lbState.discovered.push({
    name: ans.name,
    points: ans.points,
    tier: ans.tier,
    by: currentPlayer.name
  });

  $("lb-last-points").textContent = `آخر نقاط: +${ans.points} (${ans.tier})`;
  showLbFeedback(`✅ إجابة صحيحة: ${ans.name} — ${ans.tier} (+${ans.points} نقطة)!`, "success");

  renderLbScores();
  renderLbDiscovered();
  advanceLbTurn();
}

function passLbTurn() {
  if (lbState.gameOver) return;
  advanceLbTurn();
}

function advanceLbTurn() {
  if (lbState.gameOver) return;

  clearLbTimer();

  const currentPlayer = lbState.current === "A" ? lbState.playerA : lbState.playerB;
  currentPlayer.guessesLeft = Math.max(0, currentPlayer.guessesLeft - 1);

  renderLbScores();

  if (lbState.playerA.guessesLeft <= 0 && lbState.playerB.guessesLeft <= 0) {
    finishLeaderboardGame();
    return;
  }

  lbState.current = lbState.current === "A" ? "B" : "A";

  const nextPlayer = lbState.current === "A" ? lbState.playerA : lbState.playerB;
  if (nextPlayer.guessesLeft <= 0) {
    const other = lbState.current === "A" ? lbState.playerB : lbState.playerA;
    if (other.guessesLeft > 0) {
      lbState.current = lbState.current === "A" ? "B" : "A";
    } else {
      finishLeaderboardGame();
      return;
    }
  }

  renderLbScores();
  startLbTurnTimer();
  $("lb-guess-input").focus();
}

function finishLeaderboardGame() {
  lbState.gameOver = true;
  clearLbTimer();

  $("lb-guess-input").disabled = true;
  $("lb-guess-btn").disabled = true;
  $("lb-pass-btn").disabled = true;
  setHidden("lb-next-round-btn", false);

  const a = lbState.playerA.score;
  const b = lbState.playerB.score;
  let resultText = "";

  if (a > b) resultText = `🏆 فاز ${lbState.playerA.name} بنتيجة ${a} مقابل ${b}!`;
  else if (b > a) resultText = `🏆 فاز ${lbState.playerB.name} بنتيجة ${b} مقابل ${a}!`;
  else resultText = `🤝 تعادل اللاعبان بنتيجة ${a} - ${b}!`;

  showLbFeedback(resultText, a === b ? "info" : "success");
  renderLbScores();
}

function showLbFeedback(text, type) {
  const el = $("lb-feedback");
  if (!el) return;
  el.textContent = text;
  el.className = "lb-feedback " + type;
  el.classList.remove("hidden");
}

function startLbTurnTimer() {
  clearLbTimer();
  if (lbState.gameOver) return;

  lbState.turnTimeLeft = LB_TURN_TIME;
  $("lb-timer").textContent = lbState.turnTimeLeft;

  lbState.timerId = setInterval(() => {
    lbState.turnTimeLeft--;
    $("lb-timer").textContent = Math.max(0, lbState.turnTimeLeft);

    if (lbState.turnTimeLeft <= 0) {
      clearLbTimer();
      showLbFeedback("⏰ انتهى الوقت! ينتقل الدور للاعب الآخر.", "info");
      passLbTurn();
    }
  }, 1000);
}

function clearLbTimer() {
  if (lbState.timerId) {
    clearInterval(lbState.timerId);
    lbState.timerId = null;
  }
}

// ===== Family Feud Logic =====
function startFeudGame() {
  const nameA = $("feud-team-a-input").value.trim() || "الفريق أ";
  const nameB = $("feud-team-b-input").value.trim() || "الفريق ب";

  feudState.teamA = { name: nameA, score: 0 };
  feudState.teamB = { name: nameB, score: 0 };
  feudState.startingTeam = "A";
  feudState.current = "A";
  feudState.roundIndex = 0;

  const usedFeud = loadSet(STORAGE_KEYS.feudUsed);
  let feudPool = FEUD_QUESTIONS.filter((q) => !usedFeud.has(q.id));
  if (feudPool.length < FEUD_ROUNDS_COUNT) {
    usedFeud.clear();
    saveSet(STORAGE_KEYS.feudUsed, usedFeud);
    feudPool = FEUD_QUESTIONS;
  }
  feudState.rounds = shuffleArray(feudPool).slice(0, FEUD_ROUNDS_COUNT);

  setHidden("feud-setup", true);
  setHidden("feud-game", false);

  startFeudRound();
}

function startFeudRound() {
  const q = feudState.rounds[feudState.roundIndex];

  feudState.question = q;
  feudState.revealed = q.answers.map(() => false);
  feudState.bank = 0;
  feudState.strikes = 0;
  feudState.stealMode = false;
  feudState.stealTeam = null;
  feudState.normalTeam = null;
  feudState.roundOver = false;
  feudState.current = feudState.startingTeam;

  const savedFeud = loadSet(STORAGE_KEYS.feudUsed);
  savedFeud.add(q.id);
  saveSet(STORAGE_KEYS.feudUsed, savedFeud);

  $("feud-question").textContent = q.question;
  setHidden("feud-steal-banner", true);
  $("feud-steal-banner").textContent = "";

  setHidden("feud-next-round-btn", true);
  setHidden("feud-controls", false);
  $("feud-guess-input").value = "";
  $("feud-guess-input").disabled = false;
  $("feud-guess-btn").disabled = false;
  $("feud-strike-btn").disabled = false;

  renderFeudBoard();
  renderFeudStrikes();
  renderFeudScores();
  updateFeudBankBadge();
}

function renderFeudBoard() {
  const container = $("feud-answers-board");
  container.innerHTML = "";
  if (!feudState.question) return;

  feudState.question.answers.forEach((ans, idx) => {
    const slot = document.createElement("div");
    const isRevealed = feudState.revealed[idx];

    slot.className = "feud-answer-slot" + (isRevealed ? " revealed" : "");
    slot.dataset.index = idx;

    if (isRevealed) {
      slot.innerHTML = `
        <span class="feud-answer-rank">${idx + 1}</span>
        <span class="feud-answer-text">${ans.text}</span>
        <span class="feud-answer-points">${ans.points}</span>
      `;
    } else {
      slot.innerHTML = `
        <span class="feud-answer-rank">${idx + 1}</span>
        <span class="feud-answer-text">— — — —</span>
        <span class="feud-answer-points">?</span>
      `;
      slot.addEventListener("click", () => {
        if (!feudState.roundOver) revealFeudAnswer(idx);
      });
    }

    container.appendChild(slot);
  });
}

function renderFeudStrikes() {
  const container = $("feud-strikes");
  container.innerHTML = "";
  for (let i = 0; i < 3; i++) {
    const mark = document.createElement("span");
    mark.className = "strike-mark" + (i < feudState.strikes ? " active" : "");
    mark.textContent = "✖";
    container.appendChild(mark);
  }
}

function renderFeudScores() {
  $("feud-team-a-label").textContent = feudState.teamA.name;
  $("feud-team-b-label").textContent = feudState.teamB.name;
  $("feud-team-a-score").textContent = feudState.teamA.score;
  $("feud-team-b-score").textContent = feudState.teamB.score;

  const activeTeam = feudState.stealMode ? feudState.stealTeam : feudState.current;
  $("feud-team-a-card").classList.toggle("active", activeTeam === "A");
  $("feud-team-b-card").classList.toggle("active", activeTeam === "B");

  const activeName = activeTeam === "A" ? feudState.teamA.name : feudState.teamB.name;
  $("feud-turn-indicator").textContent = (feudState.stealMode ? "سرقة: " : "دور: ") + activeName;

  $("feud-round-badge").textContent = `الجولة ${feudState.roundIndex + 1} من ${feudState.rounds.length}`;
}

function updateFeudBankBadge() {
  $("feud-bank-badge").textContent = `نقاط الجولة: ${feudState.bank}`;
}

function normalizeFeudText(str) {
  return String(str || "")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ");
}

function checkFeudGuess() {
  if (feudState.roundOver || !feudState.question) return;

  const input = $("feud-guess-input");
  const raw = input.value;
  if (!raw.trim()) return;

  const guessNorm = normalizeFeudText(raw);
  let foundIndex = -1;

  feudState.question.answers.forEach((ans, idx) => {
    if (feudState.revealed[idx]) return;
    const targets = [ans.text, ...(ans.accept || [])].map(normalizeFeudText);
    if (targets.includes(guessNorm)) foundIndex = idx;
  });

  input.value = "";

  if (foundIndex !== -1) revealFeudAnswer(foundIndex);
  else addFeudStrike();
}

function revealFeudAnswer(index) {
  if (feudState.roundOver) return;
  if (feudState.revealed[index]) return;

  feudState.revealed[index] = true;
  const ans = feudState.question.answers[index];
  feudState.bank += ans.points;

  renderFeudBoard();
  updateFeudBankBadge();

  if (feudState.stealMode) {
    finishFeudRound(feudState.stealTeam);
    return;
  }

  if (feudState.revealed.every(Boolean)) {
    finishFeudRound(feudState.current);
  }
}

function addFeudStrike() {
  if (feudState.roundOver) return;

  if (feudState.stealMode) {
    finishFeudRound(feudState.normalTeam);
    return;
  }

  feudState.strikes++;
  renderFeudStrikes();

  if (feudState.strikes >= 3) {
    feudState.stealMode = true;
    feudState.normalTeam = feudState.current;
    feudState.stealTeam = feudState.current === "A" ? "B" : "A";

    renderFeudScores();

    const banner = $("feud-steal-banner");
    banner.classList.remove("hidden");

    const stealName = feudState.stealTeam === "A" ? feudState.teamA.name : feudState.teamB.name;
    banner.textContent = `3 أخطاء! فرصة سرقة لـ ${stealName} — محاولة واحدة لسرقة ${feudState.bank} نقطة.`;
    $("feud-guess-input").focus();
  }
}

function finishFeudRound(winnerTeamKey) {
  if (feudState.roundOver) return;
  feudState.roundOver = true;

  const team = winnerTeamKey === "A" ? feudState.teamA : feudState.teamB;
  team.score += feudState.bank;

  renderFeudScores();

  const banner = $("feud-steal-banner");
  banner.classList.remove("hidden");
  banner.textContent = `انتهت الجولة: حصل ${team.name} على ${feudState.bank} نقطة.`;

  $("feud-guess-input").disabled = true;
  $("feud-guess-btn").disabled = true;
  $("feud-strike-btn").disabled = true;

  const nextBtn = $("feud-next-round-btn");
  nextBtn.classList.remove("hidden");
  nextBtn.textContent =
    feudState.roundIndex + 1 >= feudState.rounds.length
      ? "عرض النتيجة النهائية"
      : "الجولة التالية";
}

function nextFeudRound() {
  if (feudState.roundIndex + 1 >= feudState.rounds.length) {
    showFeudFinal();
    return;
  }

  feudState.roundIndex++;
  feudState.startingTeam = feudState.startingTeam === "A" ? "B" : "A";
  startFeudRound();
}

function showFeudFinal() {
  setHidden("feud-next-round-btn", true);
  setHidden("feud-controls", true);

  const a = feudState.teamA.score;
  const b = feudState.teamB.score;
  let text = "";

  if (a > b) text = `فاز ${feudState.teamA.name} بنتيجة ${a} مقابل ${b}`;
  else if (b > a) text = `فاز ${feudState.teamB.name} بنتيجة ${b} مقابل ${a}`;
  else text = `تعادل الفريقان بنتيجة ${a} - ${b}`;

  const banner = $("feud-steal-banner");
  banner.classList.remove("hidden");
  banner.textContent = `انتهت اللعبة — ${text}`;
}

// ===== Trivia Logic =====
function showStep(stepId) {
  hideScreens(ALL_SCREENS);
  setHidden(stepId, false);
}

function renderCategoryLibrary() {
  const container = $("category-library");
  container.innerHTML = "";

  QUESTIONS.forEach((cat) => {
    const isSelected = state.selectedCategoryIds.has(cat.id);
    const card = document.createElement("div");
    card.className = "library-card" + (isSelected ? " selected" : "");
    card.dataset.catId = cat.id;

    card.innerHTML = `
      <div class="check-badge">✓</div>
      <div class="poster" style="background: ${cat.gradient}">
        <span>${cat.icon}</span>
        <span class="poster-tag">${cat.tag}</span>
      </div>
      <div class="library-card-body">
        <h3>${cat.name}</h3>
        <div class="cat-meta">
          <span>${cat.questions.length} أسئلة</span>
          <span>200 - 600</span>
        </div>
      </div>
    `;

    card.addEventListener("click", () => toggleCategory(cat.id));
    container.appendChild(card);
  });

  $("selected-cat-count").textContent = `المختار: ${state.selectedCategoryIds.size}`;
}

function toggleCategory(catId) {
  if (state.selectedCategoryIds.has(catId)) state.selectedCategoryIds.delete(catId);
  else state.selectedCategoryIds.add(catId);
  renderCategoryLibrary();
}

function pickRandomCategories() {
  const copy = shuffleArray(QUESTIONS);
  const count = Math.min(6, copy.length);
  state.selectedCategoryIds = new Set(copy.slice(0, count).map((c) => c.id));
  renderCategoryLibrary();
}

function renderHelpLobby() {
  renderHelpColumn("A");
  renderHelpColumn("B");
}

function renderHelpColumn(teamKey) {
  const grid = $(teamKey === "A" ? "team-a-help-grid" : "team-b-help-grid");
  const counter = $(teamKey === "A" ? "team-a-help-count" : "team-b-help-count");
  const selectedList = teamKey === "A" ? state.lobbyHelpA : state.lobbyHelpB;
  grid.innerHTML = "";

  HELP_CARDS.forEach((card) => {
    const isSelected = selectedList.includes(card.id);
    const el = document.createElement("div");
    el.className = "help-choice-card" + (isSelected ? " selected" : "");
    el.innerHTML = `
      <div class="hc-top">
        <span class="hc-icon">${card.icon}</span>
        <span class="hc-limit">${card.limitText}</span>
      </div>
      <div class="hc-title">${card.title}</div>
      <div class="hc-desc">${card.desc}</div>
    `;
    el.addEventListener("click", () => toggleHelpChoice(teamKey, card.id));
    grid.appendChild(el);
  });

  counter.textContent = `${selectedList.length} / ${HELP_PER_TEAM}`;
}

function toggleHelpChoice(teamKey, helpId) {
  const list = teamKey === "A" ? state.lobbyHelpA : state.lobbyHelpB;
  const idx = list.indexOf(helpId);

  if (idx !== -1) list.splice(idx, 1);
  else {
    if (list.length >= HELP_PER_TEAM) {
      alert(`يمكن لكل فريق اختيار ${HELP_PER_TEAM} وسائل مساعدة فقط.`);
      return;
    }
    list.push(helpId);
  }
  renderHelpColumn(teamKey);
}

function dealRandomHelpCards() {
  const ids = HELP_CARDS.map((c) => c.id);
  state.lobbyHelpA = shuffleArray(ids).slice(0, HELP_PER_TEAM);
  state.lobbyHelpB = shuffleArray(ids).slice(0, HELP_PER_TEAM);
  renderHelpLobby();
}

function startGameFromLobby() {
  if (state.lobbyHelpA.length !== HELP_PER_TEAM || state.lobbyHelpB.length !== HELP_PER_TEAM) {
    alert(`تأكد من اختيار ${HELP_PER_TEAM} وسائل مساعدة لكل فريق.`);
    return;
  }

  state.teamA.score = 0;
  state.teamB.score = 0;
  state.current = "A";
  state.blockedTeam = null;
  state.teamA.help = state.lobbyHelpA.map((id) => ({ id, used: false }));
  state.teamB.help = state.lobbyHelpB.map((id) => ({ id, used: false }));
  // لوحة جديدة في كل لعبة: 6 أسئلة لكل فئة من بين الأسئلة المتاحة
  state.activeCategories = buildBoardCategories(
    QUESTIONS.filter((c) => state.selectedCategoryIds.has(c.id))
  );
  state.used.clear();

  showStep("game-screen");
  renderScores();
  renderBoard();
}

function restartSameSetup() {
  setHidden("winner-modal", true);
  startGameFromLobby();
}

function renderScores() {
  $("team-a-label").textContent = state.teamA.name;
  $("team-b-label").textContent = state.teamB.name;
  $("team-a-score").textContent = state.teamA.score;
  $("team-b-score").textContent = state.teamB.score;

  const isA = state.current === "A";
  $("team-a-card").classList.toggle("active", isA);
  $("team-b-card").classList.toggle("active", !isA);
  $("turn-indicator").textContent = "دور: " + (isA ? state.teamA.name : state.teamB.name);

  renderTeamHelpPills("A");
  renderTeamHelpPills("B");
}

function renderTeamHelpPills(teamKey) {
  const container = $(teamKey === "A" ? "team-a-help-pills" : "team-b-help-pills");
  const team = teamKey === "A" ? state.teamA : state.teamB;
  container.innerHTML = "";

  team.help.forEach((item) => {
    const meta = getHelpMeta(item.id);
    const pill = document.createElement("span");
    pill.className = "help-pill";
    if (item.used) pill.classList.add("used");
    if (state.blockedTeam === teamKey && !item.used) {
      pill.classList.add("blocked");
      pill.textContent = `🚫 ${meta ? meta.icon : item.id}`;
    } else {
      pill.textContent = meta ? `${meta.icon} ${item.id === "multi" ? "Multi" : meta.title}` : item.id;
    }
    container.appendChild(pill);
  });
}

function renderBoard() {
  const board = $("board");
  board.innerHTML = "";

  state.activeCategories.forEach((cat, catIndex) => {
    const card = document.createElement("article");
    card.className = "category-card";
    card.innerHTML = `
      <div class="category-head">
        <span class="cat-icon">${cat.icon}</span>
        <h3>${cat.name}</h3>
      </div>
      <div class="q-grid"></div>
    `;

    const grid = card.querySelector(".q-grid");
    cat.questions.forEach((question, qIndex) => {
      const key = `${catIndex}-${qIndex}`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "q-btn";
      btn.dataset.key = key;
      btn.textContent = question.value;

      if (state.used.has(key)) {
        btn.disabled = true;
        btn.textContent = "✓ " + question.value;
      }
      grid.appendChild(btn);
    });

    board.appendChild(card);
  });
}

function openQuestion(catIndex, qIndex) {
  const category = state.activeCategories[catIndex];
  const question = category.questions[qIndex];
  const key = `${catIndex}-${qIndex}`;

  state.active = { catIndex, qIndex, key, category, question, points: question.value };
  state.currentMultiplier = 1;
  state.currentPitActive = false;
  state.currentChoicesRendered = false;

  $("modal-category").textContent = `${category.icon} ${category.name}`;
  $("modal-value").textContent = `${question.value} نقطة`;
  $("question-text").textContent = question.q;
  $("answer-text").textContent = question.a;
  $("hint-text").textContent = question.hint || "لا يوجد تلميح.";

  setHidden("hint-box", true);
  setHidden("choices-box", true);
  $("choices-grid").innerHTML = "";
  setHidden("answer-box", true);
  $("active-help-badges").innerHTML = "";

  setHidden("reveal-btn", false);
  setHidden("correct-btn", true);
  setHidden("wrong-btn", true);
  setHidden("steal-btn", true);
  setHidden("close-btn", false);

  state.timeLeft = questionTimeFor(question.value);
  updateTimerDisplay();
  startQuestionTimer();

  function startQuestionTimer() {
  clearTimer();
  state.timerId = setInterval(() => {
    state.timeLeft--;
    updateTimerDisplay();
    if (state.timeLeft <= 0) {
      clearTimer();
      handleQuestionTimeout();
    }
  }, 1000);
}

function handleQuestionTimeout() {
  // لا نكشف الإجابة تلقائياً — نترك المضيف يضغط "إظهار الإجابة" يدوياً
  $("timer").textContent = "انتهى الوقت";
}

  renderModalHelpButtons();

  setHidden("question-modal", false);
  $("question-modal").setAttribute("aria-hidden", "false");
}

function renderModalHelpButtons() {
  const container = $("modal-help-buttons");
  container.innerHTML = "";
  const teamKey = state.current;
  const team = teamKey === "A" ? state.teamA : state.teamB;
  const isBlocked = state.blockedTeam === teamKey;

  if (isBlocked) {
    const note = document.createElement("span");
    note.style.color = "#b84a45";
    note.style.fontSize = "13px";
    note.style.fontWeight = "700";
    note.textContent = "🚫 تم حظرك من استخدام وسائل المساعدة في هذا الدور!";
    container.appendChild(note);
    state.blockedTeam = null;
    renderTeamHelpPills("A");
    renderTeamHelpPills("B");
    return;
  }

  team.help.forEach((item) => {
    const meta = getHelpMeta(item.id);
    if (!meta) return;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "help-action-btn";
    btn.disabled = item.used || (item.id === "multi" && state.currentChoicesRendered);

    const labelName = item.id === "multi" ? "اختيارات متعددة (Multi)" : meta.title;
    btn.textContent = `${meta.icon} ${labelName}${item.used ? " (مستخدمة)" : ""}`;

    btn.addEventListener("click", () => useHelpCard(teamKey, item));
    container.appendChild(btn);
  });
}

function useHelpCard(teamKey, item) {
  if (!state.active || item.used) return;
  if (!$("answer-box").classList.contains("hidden")) return;

  const question = state.active.question;
  item.used = true;

  if (item.id === "multi") {
    state.currentChoicesRendered = true;
    renderMultiChoices(question);
    addActiveBadge("🔤 اختيارات متعددة (Multi)");
  } else if (item.id === "double") {
    state.currentMultiplier = 2;
    addActiveBadge("2x مضاعفة النقاط");
  } else if (item.id === "hint") {
    setHidden("hint-box", false);
    addActiveBadge("💡 تلميح مفعّل");
    } else if (item.id === "time") {
    state.timeLeft += 20;
    updateTimerDisplay();
    if (!state.timerId && $("answer-box").classList.contains("hidden")) {
      startQuestionTimer();
    }
    addActiveBadge("📞 +20 ثانية");
  } else if (item.id === "block") {
    const opponent = teamKey === "A" ? "B" : "A";
    state.blockedTeam = opponent;
    addActiveBadge("🚫 حظر الخصم في دوره القادم");
  } else if (item.id === "pit") {
    state.currentPitActive = true;
    addActiveBadge("🕳️ الحفرة (-200 عند الخطأ)");
  }

  renderTeamHelpPills("A");
  renderTeamHelpPills("B");
  renderModalHelpButtons();
}

function addActiveBadge(text) {
  const badge = document.createElement("span");
  badge.className = "active-badge";
  badge.textContent = text;
  $("active-help-badges").appendChild(badge);
}

function renderMultiChoices(question) {
  const box = $("choices-box");
  const grid = $("choices-grid");
  const opts = shuffleArray(question.options);

  grid.innerHTML = "";
  box.classList.remove("hidden");

  const letters = ["أ", "ب", "ج", "د"];
  opts.forEach((opt, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "choice-btn";
    btn.textContent = `${letters[idx]}) ${opt}`;

    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      if (opt === question.a) {
        btn.classList.add("correct");
        btn.disabled = true;
      } else {
        btn.classList.add("wrong");
        btn.disabled = true;
      }
    });
    grid.appendChild(btn);
  });
}

function revealAnswer() {
  if (!state.active) return;
  clearTimer();
  setHidden("answer-box", false);
  setHidden("reveal-btn", true);
  setHidden("correct-btn", false);
  setHidden("wrong-btn", false);
  setHidden("steal-btn", false);
  $("timer").textContent = state.timeLeft <= 0 ? "انتهى الوقت" : "—";
}

function award(isCorrect) {
  if (!state.active) return;

  const { key, points } = state.active;
  const currentTeam = state.current === "A" ? state.teamA : state.teamB;
  const opponentTeam = state.current === "A" ? state.teamB : state.teamA;

  if (isCorrect) {
    currentTeam.score += points * state.currentMultiplier;
  } else if (state.currentPitActive) {
    currentTeam.score = Math.max(0, currentTeam.score - 200);
    opponentTeam.score += 200;
  }

  state.used.add(key);

  const savedTrivia = loadSet(STORAGE_KEYS.triviaUsed);
  savedTrivia.add(`${state.active.category.id}::${state.active.question.q}`);
  saveSet(STORAGE_KEYS.triviaUsed, savedTrivia);

  state.currentPitActive = false;
  state.currentMultiplier = 1;

  closeQuestionModal();
  renderBoard();
  renderScores();

  state.current = state.current === "A" ? "B" : "A";
  renderScores();

  if (state.used.size >= totalBoardQuestions()) showWinner();
}
function awardSteal() {
  if (!state.active) return;

  const { key, points } = state.active;
  const stealer = state.current === "A" ? state.teamB : state.teamA;
  const stealPoints = Math.round((points / 2) * state.currentMultiplier);

  stealer.score += stealPoints;

  state.used.add(key);
  const savedTrivia = loadSet(STORAGE_KEYS.triviaUsed);
  savedTrivia.add(`${state.active.category.id}::${state.active.question.q}`);
  saveSet(STORAGE_KEYS.triviaUsed, savedTrivia);

  state.currentPitActive = false;
  state.currentMultiplier = 1;

  closeQuestionModal();
  renderBoard();
  renderScores();

  state.current = state.current === "A" ? "B" : "A";
  renderScores();

  if (state.used.size >= totalBoardQuestions()) showWinner();
}

function totalBoardQuestions() {
  return state.activeCategories.reduce((sum, c) => sum + c.questions.length, 0);
}

function closeQuestionModal() {
  clearTimer();
  setHidden("question-modal", true);
  $("question-modal").setAttribute("aria-hidden", "true");
  state.active = null;
}

function clearTimer() {
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }
}

function updateTimerDisplay() {
  $("timer").textContent = Math.max(0, state.timeLeft);
}

function showWinner() {
  const a = state.teamA.score;
  const b = state.teamB.score;
  let text = "";

  if (a > b) text = `فاز ${state.teamA.name} بنتيجة ${a} مقابل ${b}`;
  else if (b > a) text = `فاز ${state.teamB.name} بنتيجة ${b} مقابل ${a}`;
  else text = `تعادل الفريقان بنتيجة ${a} - ${b}`;

  $("winner-text").textContent = text;
  setHidden("winner-modal", false);
}

// ===== Game 4: Impostor Logic =====
function renderImpPlayerFields(names = null) {
  const countEl = $("imp-player-count");
  const container = $("imp-player-fields");
  if (!countEl || !container) return;
  const count = parseInt(countEl.value, 10) || 4;
  container.innerHTML = "";
  for (let i = 0; i < count; i++) {
    const label = document.createElement("label");
    label.innerHTML = `اسم اللاعب ${i + 1}<input type="text" class="imp-name-input" maxlength="20" value="${names && names[i] ? names[i] : "لاعب " + (i + 1)}" />`;
    container.appendChild(label);
  }
}


function startImpostorGame() {
  const count = parseInt($("imp-player-count").value, 10) || 4;
  let impCount = parseInt($("imp-impostor-count").value, 10) || 1;
  if (count < 5) impCount = 1;
  if (impCount >= count - 1) impCount = 1;

  const inputs = document.querySelectorAll(".imp-name-input");
  const rawNames = Array.from(inputs).map((inp) => inp.value.trim()).filter(Boolean);

  const players = [];
  for (let i = 0; i < count; i++) {
    players.push({
      name: rawNames[i] || `لاعب ${i + 1}`,
      avatar: IMP_AVATARS[i % IMP_AVATARS.length],
      word: "",
      isImpostor: false
    });
  }

  const pair = IMPOSTOR_PAIRS[Math.floor(Math.random() * IMPOSTOR_PAIRS.length)];
  const indexes = players.map((_, idx) => idx);
  const shuffledIdx = shuffleArray(indexes);
  const impostorSet = new Set(shuffledIdx.slice(0, impCount));

  players.forEach((p, idx) => {
    if (impostorSet.has(idx)) {
      p.isImpostor = true;
      p.word = pair.impostor;
    } else {
      p.isImpostor = false;
      p.word = pair.civilian;
    }
  });

  const roundsTotal = parseInt($("imp-rounds-count")?.value, 10) || 3;
  const n = players.length;

  impostorState.players = players;
  impostorState.pair = pair;
  impostorState.roundsTotal = roundsTotal;
  impostorState.currentRound = 1;
  impostorState.questionInRound = 1;
  impostorState.questionsPerRound = n;
  impostorState.roleIndex = 0;
  impostorState.askerIndex = 0;
  impostorState.answererIndex = 1 % n;
  impostorState.promptIndex = 0;
  impostorState.votes = {};
  impostorState.votingIndex = 0;
  impostorState.suspectIndex = null;
  impostorState.guessCorrect = false;

  setHidden("imp-setup", true);
  setHidden("imp-roles", false);
  renderImpRoleStep();
}
function renderImpRoleStep() {
  const p = impostorState.players[impostorState.roleIndex];
  if (!p) return;

  $("imp-current-player-name").textContent = p.name;
  $("imp-card-category").textContent = impostorState.pair.category;
  $("imp-card-word").textContent = p.word;

  setHidden("imp-card-open", true);
  setHidden("imp-card-closed", false);
}

function revealImpRoleCard() {
  setHidden("imp-card-closed", true);
  setHidden("imp-card-open", false);
}

function hideAndNextImpRole() {
  impostorState.roleIndex++;
  if (impostorState.roleIndex >= impostorState.players.length) {
    setHidden("imp-roles", true);
    setHidden("imp-discussion", false);
    startImpDiscussion();
  } else {
    renderImpRoleStep();
  }
}


function startImpDiscussion() {
  const n = impostorState.players.length || 1;
  impostorState.currentRound = 1;
  impostorState.questionInRound = 1;
  impostorState.questionsPerRound = n;
  impostorState.askerIndex = 0;
  impostorState.answererIndex = 1 % n;
  impostorState.promptIndex = Math.floor(Math.random() * IMPOSTOR_PROMPTS.length);
  $("imp-suggested-question").textContent = IMPOSTOR_PROMPTS[impostorState.promptIndex];
  updateImpRoundLabel();
  const nextTurnBtn = $("imp-next-turn-btn");
  if (nextTurnBtn) nextTurnBtn.disabled = false;
  renderImpTable();
}
function updateImpRoundLabel() {
  const el = $("imp-round-label");
  if (!el) return;
  el.textContent = `الجولة ${impostorState.currentRound} من ${impostorState.roundsTotal} • السؤال ${impostorState.questionInRound} من ${impostorState.questionsPerRound}`;
}

function nextImpTurn() {
  const n = impostorState.players.length || 1;

  if (impostorState.questionInRound < impostorState.questionsPerRound) {
    impostorState.questionInRound++;
  } else if (impostorState.currentRound < impostorState.roundsTotal) {
    impostorState.currentRound++;
    impostorState.questionInRound = 1;
  } else {
    $("imp-suggested-question").textContent = "انتهت كل الجولات! يمكنكم الآن التصويت.";
    const nextTurnBtn = $("imp-next-turn-btn");
    if (nextTurnBtn) nextTurnBtn.disabled = true;
    return;
  }

  impostorState.askerIndex = impostorState.questionInRound - 1;
  let target =
    (impostorState.askerIndex + 1 + (impostorState.currentRound - 1)) % n;
  if (target === impostorState.askerIndex) {
    target = (target + 1) % n;
  }
  impostorState.answererIndex = target;

  updateImpRoundLabel();
  renderImpTable();
}

function renderImpTable() {
  const ring = $("imp-table-ring");
  ring.innerHTML = "";

  const players = impostorState.players;
  const n = players.length;
  const asker = players[impostorState.askerIndex];
  const answerer = players[impostorState.answererIndex];

  $("imp-asker-display").textContent = asker ? asker.name : "—";
  $("imp-answerer-display").textContent = answerer ? answerer.name : "—";

  players.forEach((p, idx) => {
    const angle = (-90 + (360 / n) * idx) * (Math.PI / 180);
    const radiusX = 42;
    const radiusY = 38;
    const x = 50 + Math.cos(angle) * radiusX;
    const y = 50 + Math.sin(angle) * radiusY;

    const el = document.createElement("div");
    el.className = "imp-avatar-seat";
    el.style.left = `${x}%`;
    el.style.top = `${y}%`;

    let roleTag = "";
    if (idx === impostorState.askerIndex) roleTag = "يسأل الحين";
    else if (idx === impostorState.answererIndex) roleTag = "يجاوب";

    el.innerHTML = `
      <div class="imp-avatar-bubble">${idx === impostorState.askerIndex ? "؟" : "💬"}</div>
      <div class="imp-avatar-frame ${idx === impostorState.askerIndex ? "asking" : ""}">
        <span>${p.avatar}</span>
      </div>
      <div class="imp-avatar-name">${p.name}</div>
      ${roleTag ? `<div class="imp-avatar-role">${roleTag}</div>` : ""}
    `;
    ring.appendChild(el);
  });
}

function nextImpPrompt() {
  impostorState.promptIndex = (impostorState.promptIndex + 1) % IMPOSTOR_PROMPTS.length;
  $("imp-suggested-question").textContent = IMPOSTOR_PROMPTS[impostorState.promptIndex];
}


function goToImpVoting() {
  setHidden("imp-discussion", true);
  setHidden("imp-voting", false);
  impostorState.votes = {};
  impostorState.votingIndex = 0;
  renderImpVotingStep();
}

function renderImpVotingStep() {
  const voter = impostorState.players[impostorState.votingIndex];
  if (!voter) return;

  $("imp-voter-prompt").textContent = `دور ${voter.name}: اضغط على اللاعب الذي تشك أنه خارج الدائرة (الجاسوس):`;

  const grid = $("imp-vote-grid");
  grid.innerHTML = "";

  impostorState.players.forEach((p, idx) => {
    if (idx === impostorState.votingIndex) return;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "imp-vote-btn";
    btn.innerHTML = `<span>${p.avatar}</span> <strong>${p.name}</strong>`;
    btn.addEventListener("click", () => recordImpVote(idx));
    grid.appendChild(btn);
  });
}

function recordImpVote(suspectIdx) {
  impostorState.votes[impostorState.votingIndex] = suspectIdx;
  impostorState.votingIndex++;

  if (impostorState.votingIndex >= impostorState.players.length) {
    const tally = {};
    Object.values(impostorState.votes).forEach((idx) => {
      tally[idx] = (tally[idx] || 0) + 1;
    });

    let maxVotes = -1;
    let topIdx = 0;
    Object.entries(tally).forEach(([idxStr, count]) => {
      if (count > maxVotes) {
        maxVotes = count;
        topIdx = parseInt(idxStr, 10);
      }
    });

    impostorState.suspectIndex = topIdx;
    goToImpGuess();
  } else {
    renderImpVotingStep();
  }
}

function goToImpGuess() {
  setHidden("imp-voting", true);
  setHidden("imp-guess", false);

  const suspect = impostorState.players[impostorState.suspectIndex];
  $("imp-guess-title").textContent = `المشتبه به: ${suspect.name}`;
  $("imp-guess-subtitle").textContent = suspect.isImpostor
    ? `${suspect.name} هو الجاسوس فعلاً! لديه فرصة أخيرة لإنقاذ نفسه بتخمين الكلمة الأصلية.`
    : `${suspect.name} بريء! لديه فرصة لتخمين الكلمة الأصلية ليكسب الجولة للفريق.`;

  const input = $("imp-guess-input");
  input.value = "";
  input.focus();
}

function submitImpGuess(skip = false) {
  const suspect = impostorState.players[impostorState.suspectIndex];
  const raw = ($("imp-guess-input").value || "").trim();

  if (!skip && raw) {
    const norm = normalizeLbText(raw);
    const target = normalizeLbText(impostorState.pair.civilian);
    impostorState.guessCorrect = norm === target || target.includes(norm) || norm.includes(target);
  } else {
    impostorState.guessCorrect = false;
  }

  setHidden("imp-guess", true);
  setHidden("imp-result", false);
  renderImpResult();
}

function renderImpResult() {
  const suspect = impostorState.players[impostorState.suspectIndex];
  const impostors = impostorState.players.filter((p) => p.isImpostor);

  let civiliansWin = false;
  if (suspect.isImpostor && !impostorState.guessCorrect) {
    civiliansWin = true;
  }

  $("imp-result-title").textContent = civiliansWin
    ? "🎉 فاز المواطنون! تم كشف الجاسوس"
    : "🕵️ فاز الجاسوس / الجواسيس!";

  const impNames = impostors.map((p) => p.name).join(" و ");

  $("imp-result-body").innerHTML = `
    <div class="imp-result-cards">
      <div class="imp-res-card civilian">
        <span>الكلمة الأصلية (المواطنون)</span>
        <strong>${impostorState.pair.civilian}</strong>
      </div>
      <div class="imp-res-card impostor">
        <span>الكلمة المزيفة (الجاسوس)</span>
        <strong>${impostorState.pair.impostor}</strong>
      </div>
    </div>
    <p class="imp-res-line">الجاسوس كان: <strong>${impNames}</strong></p>
    <p class="imp-res-line">المصوّت عليه: <strong>${suspect.name}</strong> ${suspect.isImpostor ? "(جاسوس)" : "(بريء)"} — ${impostorState.guessCorrect ? "نجح في تخمين الكلمة!" : "لم ينجح في التخمين"}</p>
  `;
}

// ===== Init =====
document.addEventListener("DOMContentLoaded", init);

function init() {
  on("to-categories-btn", "click", () => {
    const nameA = $("team-a-input").value.trim() || "الفريق أ";
    const nameB = $("team-b-input").value.trim() || "الفريق ب";
    state.teamA.name = nameA;
    state.teamB.name = nameB;
    $("help-team-a-title").textContent = nameA;
    $("help-team-b-title").textContent = nameB;
    showStep("step-categories");
    renderCategoryLibrary();
  });

  on("back-to-names-btn", "click", () => showStep("step-names"));
  on("clear-cats-btn", "click", () => {
    state.selectedCategoryIds.clear();
    renderCategoryLibrary();
  });
  on("select-random-cats-btn", "click", pickRandomCategories);

  on("to-help-btn", "click", () => {
    if (state.selectedCategoryIds.size < MIN_CATEGORIES) {
      alert(`اختر ${MIN_CATEGORIES} فئات على الأقل للبدء.`);
      return;
    }
    showStep("step-help");
    renderHelpLobby();
  });

  on("back-to-cats-btn", "click", () => {
    showStep("step-categories");
    renderCategoryLibrary();
  });
  on("deal-help-btn", "click", dealRandomHelpCards);
  on("start-game-btn", "click", startGameFromLobby);

  on("reset-btn", "click", () => {
    setHidden("winner-modal", true);
    showStep("step-categories");
    renderCategoryLibrary();
  });



  on("reset-btn", "click", () => { });

  on("reveal-btn", "click", revealAnswer);
  on("correct-btn", "click", () => award(true));
  on("wrong-btn", "click", () => award(false));
  on("steal-btn", "click", awardSteal);   // ← NEW
  on("close-btn", "click", closeQuestionModal);

  on("play-again-same-btn", "click", restartSameSetup);
  on("play-new-setup-btn", "click", () => {
    setHidden("winner-modal", true);
    showStep("step-categories");
    renderCategoryLibrary();
  });

  on("feud-start-btn", "click", startFeudGame);
  on("feud-guess-btn", "click", checkFeudGuess);
  on("feud-guess-input", "keydown", (e) => {
    if (e.key === "Enter") checkFeudGuess();
  });
  on("feud-strike-btn", "click", addFeudStrike);
  on("feud-next-round-btn", "click", nextFeudRound);
  on("feud-reset-btn", "click", () => {
    setHidden("feud-game", true);
    setHidden("feud-setup", false);
  });

  on("lb-start-btn", "click", startLeaderboardGame);
  on("lb-guess-btn", "click", submitLbGuess);
  on("lb-guess-input", "keydown", (e) => {
    if (e.key === "Enter") submitLbGuess();
  });
  on("lb-pass-btn", "click", () => {
    showLbFeedback("⏭️ تم تخطي الدور.", "info");
    passLbTurn();
  });
  on("lb-next-round-btn", "click", () => {
    setHidden("lb-game", true);
    setHidden("lb-setup", false);
    populateLbTopics();
  });
  on("lb-reset-btn", "click", () => {
    clearLbTimer();
    setHidden("lb-game", true);
    setHidden("lb-setup", false);
    populateLbTopics();
  });

  on("imp-player-count", "change", () => renderImpPlayerFields());
  renderImpPlayerFields();
  on("imp-start-btn", "click", startImpostorGame);
  on("imp-reveal-card-btn", "click", revealImpRoleCard);
  on("imp-hide-card-btn", "click", hideAndNextImpRole);
  on("imp-next-prompt-btn", "click", nextImpPrompt);
  on("imp-next-turn-btn", "click", nextImpTurn);
  on("imp-go-vote-btn", "click", goToImpVoting);
  on("imp-guess-submit-btn", "click", () => submitImpGuess(false));
  on("imp-guess-skip-btn", "click", () => submitImpGuess(true));
  on("imp-guess-input", "keydown", (e) => {
    if (e.key === "Enter") submitImpGuess(false);
  });
  on("imp-play-again-btn", "click", startImpostorGame);

  const boardEl = $("board");
  if (boardEl) {
    boardEl.addEventListener("click", (e) => {
      const btn = e.target.closest(".q-btn");
      if (!btn || btn.disabled) return;
      const [catIdx, qIdx] = btn.dataset.key.split("-").map(Number);
      openQuestion(catIdx, qIdx);
    });
  }
}