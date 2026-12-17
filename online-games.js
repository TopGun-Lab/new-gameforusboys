/* online-games.js — turns your 4 local games into online games WITHOUT editing game.js.
 *
 * How it works (host-authoritative):
 *  - The host's browser runs the real game code (game.js).
 *  - A friend's click/answer is sent to the host as an "action"; the host applies it.
 *  - After every change the host publishes a snapshot; every other browser renders it.
 *  - Player 1 (first to join) = Team A / Player A, Player 2 = Team B / Player B.
 *  - Impostor: every player gets a private role card on their own device.
 *
 * Load order in index.html:  questions.js -> online.js -> game.js -> online-games.js
 */
(function () {
  "use strict";

  const $id = (id) => document.getElementById(id);
  const GAME_TITLES = {
    trivia: "سؤال وجواب",
    feud: "فاملي فيود",
    leaderboard: "لعبة المتصدرين",
    impostor: "من هو خارج الدائرة؟"
  };
  const IMP_PANELS = ["imp-setup", "imp-roles", "imp-discussion", "imp-voting", "imp-guess", "imp-result"];

  // ---------------------------------------------------------------- state
  const Net = {
    conn: null,
    code: null,
    you: -1,
    hostSlot: -1,
    players: [],
    game: null,
    applying: false, // true while rendering a received snapshot (blocks re-broadcast)
    internal: false, // true while the host runs a game function on behalf of a player
    lastSnap: null,
    lastToastId: null,
    status: "idle",
    myRole: null,
    imp: null
  };
  const O = {}; // original (unpatched) game.js functions

  const online = () => !!Net.conn && !!Net.code && Net.you >= 0;
  const isHost = () => online() && Net.you === Net.hostSlot;
  const isGuest = () => online() && Net.you !== Net.hostSlot;
  const nameOf = (slot) => (Net.players[slot] && Net.players[slot].name) || "لاعب";
  const slotConnected = (slot) => !!(Net.players[slot] && Net.players[slot].connected);
  const connectedPlayers = () => Net.players.filter((p) => p.connected);

  function wrap(name, make) {
    const orig = window[name];
    if (typeof orig !== "function") {
      console.warn("[online] game.js function not found:", name);
      return;
    }
    O[name] = orig;
    window[name] = make(orig);
  }

  // capture-phase listener that can swallow the original handler while online
  function intercept(id, evt, fn) {
    const el = $id(id);
    if (!el) return;
    el.addEventListener(
      evt,
      (e) => {
        if (!online()) return;
        const swallow = fn(e);
        if (swallow !== false) {
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      },
      true
    );
  }

  // ---------------------------------------------------------------- small UI helpers
  let toastTimer = null;
  function toast(text, kind, ms) {
    const el = $id("online-toast");
    if (!el) return;
    el.textContent = text;
    el.className = "online-toast show " + (kind || "info");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), ms || 2800);
  }
  function showToastMsg(m) {
    if (!m || m.id === Net.lastToastId) return;
    Net.lastToastId = m.id;
    toast(m.text, m.ok ? "success" : "error", 3200);
  }

  const CD = {};
  function stopCountdown(key) {
    if (CD[key]) {
      clearInterval(CD[key]);
      delete CD[key];
    }
  }
  function countdown(key, el, secs) {
    stopCountdown(key);
    if (!el || secs == null) return;
    const end = Date.now() + secs * 1000;
    el.textContent = Math.max(0, Math.ceil(secs));
    CD[key] = setInterval(() => {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      el.textContent = left;
      if (left <= 0) stopCountdown(key);
    }, 250);
  }

  function ensureUi() {
    if ($id("online-toast")) return;
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div id="online-toast" class="online-toast" role="status" aria-live="polite"></div>
       <div id="online-wait" class="online-wait hidden">
         <div class="online-wait-card"><div class="online-wait-spin"></div><p id="online-wait-text">...</p></div>
       </div>
       <div id="online-float" class="online-float hidden">
         <span id="online-float-text"></span>
         <button id="online-float-leave" type="button">مغادرة</button>
       </div>`
    );
    $id("online-float-leave").addEventListener("click", () => {
      if (confirm("هل تريد مغادرة الغرفة؟") && Net.conn) Net.conn.close();
    });
  }

  function updateFloat() {
    ensureUi();
    const box = $id("online-float");
    const on = online();
    document.body.classList.toggle("online-active", on);
    document.body.classList.toggle("online-guest", isGuest());
    box.classList.toggle("hidden", !on);
    if (!on) return;
    const status = Net.status === "reconnecting" ? " — ⚠️ إعادة الاتصال..." : "";
    $id("online-float-text").textContent =
      `🌐 ${Net.code} · ${connectedPlayers().length} لاعبين` + (isHost() ? " · 👑 أنت المضيف" : "") + status;
  }

  function showWait(text) {
    ensureUi();
    $id("online-wait-text").textContent = text;
    $id("online-wait").classList.remove("hidden");
  }
  function hideWait() {
    const w = $id("online-wait");
    if (w) w.classList.add("hidden");
  }

  function showScreen(id) {
    hideScreens(ALL_SCREENS);
    setHidden("winner-modal", true);
    setHidden(id, false);
    setHidden("global-home-btn", false);
    hideWait();
  }

  // a guest sits here while the host is choosing settings
  function guestWait(game) {
    stopCountdown("lb");
    stopCountdown("tv");
    hideScreens(ALL_SCREENS);
    setHidden("question-modal", true);
    setHidden("winner-modal", true);
    setHidden("global-home-btn", true);
    showWait(`المضيف يجهّز لعبة «${GAME_TITLES[game] || ""}»… ستنتقل تلقائياً عند البدء 🎮`);
  }

  // ---------------------------------------------------------------- outgoing messages
  let bcTimer = null;
  let pending = null;
  let flushTimer = null;
  const outQ = [];
  let outTimer = null;

  function flush() {
    clearTimeout(flushTimer);
    if (!pending || !Net.conn) return;
    if (Net.conn.snapshot(pending)) pending = null;
    else flushTimer = setTimeout(flush, 120);
  }
  function scheduleBroadcast() {
    if (!isHost() || Net.applying) return;
    clearTimeout(bcTimer);
    bcTimer = setTimeout(() => {
      if (!isHost()) return;
      const snap = buildSnapshot();
      if (!snap) return;
      pending = snap;
      Net.lastSnap = snap;
      flush();
    }, 40);
  }
  function enqueue(fn) {
    outQ.push(fn);
    if (!outTimer) {
      outTimer = setInterval(() => {
        while (outQ.length && outQ[0]()) outQ.shift();
        if (!outQ.length) {
          clearInterval(outTimer);
          outTimer = null;
        }
      }, 70);
    }
  }
  function sendAction(action, payload) {
    if (Net.conn) Net.conn.action(action, payload);
  }

  // ================================================================ LEADERBOARD (game 3)
  const lbSlot = () => (lbState.current === "A" ? 0 : 1);
  const lbMyTurn = () => online() && !lbState.gameOver && lbSlot() === Net.you;

  function lbSyncInput() {
    if (!online()) return;
    const my = lbMyTurn();
    ["lb-guess-input", "lb-guess-btn", "lb-pass-btn"].forEach((id) => {
      const el = $id(id);
      if (el) el.disabled = !my;
    });
    const inp = $id("lb-guess-input");
    if (!inp) return;
    inp.placeholder = my
      ? "دورك! اكتب اسم الإجابة ثم اضغط Enter..."
      : lbState.gameOver
      ? "انتهى التحدي"
      : `بانتظار ${lbState.current === "A" ? lbState.playerA.name : lbState.playerB.name}...`;
    if (my && document.activeElement !== inp) inp.focus();
  }

  function snapLb() {
    if ($id("lb-game").classList.contains("hidden")) return { game: "leaderboard", waiting: true };
    const s = lbState;
    const fb = $id("lb-feedback");
    return {
      game: "leaderboard",
      lb: {
        playerA: s.playerA,
        playerB: s.playerB,
        current: s.current,
        promptId: s.prompt && s.prompt.id,
        used: [...s.usedAnswerIndexes],
        discovered: s.discovered,
        turnTimeLeft: s.turnTimeLeft,
        gameOver: s.gameOver
      },
      ui: { fbText: fb.textContent, fbClass: fb.className, lastPoints: $id("lb-last-points").textContent }
    };
  }

  function applyLb(d) {
    if (d.waiting) return guestWait("leaderboard");
    const s = d.lb;
    lbState.playerA = s.playerA;
    lbState.playerB = s.playerB;
    lbState.current = s.current;
    lbState.prompt = LEADERBOARD_PROMPTS.find((p) => p.id === s.promptId) || null;
    lbState.usedAnswerIndexes = new Set(s.used);
    lbState.discovered = s.discovered;
    lbState.gameOver = s.gameOver;
    lbState.turnTimeLeft = s.turnTimeLeft;

    showScreen("leaderboard-screen");
    setHidden("lb-setup", true);
    setHidden("lb-game", false);
    if (lbState.prompt) {
      $id("lb-prompt-title").textContent = lbState.prompt.prompt;
      $id("lb-topic-badge").textContent = lbState.prompt.title;
      $id("lb-topic-hint").textContent = lbState.prompt.hint || "";
    }
    const fb = $id("lb-feedback");
    fb.textContent = d.ui.fbText;
    fb.className = d.ui.fbClass;
    $id("lb-last-points").textContent = d.ui.lastPoints;
    setHidden("lb-next-round-btn", !s.gameOver);
    renderLbScores();
    renderLbDiscovered();
    lbSyncInput();
    if (s.gameOver) {
      stopCountdown("lb");
    } else countdown("lb", $id("lb-timer"), s.turnTimeLeft);
  }

  // ================================================================ FAMILY FEUD (game 2)
  const feudActiveSlot = () => ((feudState.stealMode ? feudState.stealTeam : feudState.current) === "A" ? 0 : 1);
  const feudMyTurn = () => online() && !feudState.roundOver && !!feudState.question && feudActiveSlot() === Net.you;
  let feudToast = null;

  function feudSyncInput() {
    if (!online()) return;
    const my = feudMyTurn() && !$id("feud-controls").classList.contains("hidden");
    ["feud-guess-input", "feud-guess-btn"].forEach((id) => {
      const el = $id(id);
      if (el) el.disabled = !my;
    });
    const inp = $id("feud-guess-input");
    if (inp) {
      const t = feudState.stealMode ? feudState.stealTeam : feudState.current;
      const n = t === "A" ? feudState.teamA.name : feudState.teamB.name;
      inp.placeholder = my ? "دورك! اكتب الإجابة بالإنجليزية ثم Enter..." : `بانتظار ${n}...`;
      if (my && document.activeElement !== inp) inp.focus();
    }
  }

  function snapFeud() {
    if ($id("feud-game").classList.contains("hidden")) return { game: "feud", waiting: true };
    const f = feudState;
    const banner = $id("feud-steal-banner");
    const next = $id("feud-next-round-btn");
    return {
      game: "feud",
      feud: {
        teamA: f.teamA,
        teamB: f.teamB,
        current: f.current,
        startingTeam: f.startingTeam,
        roundIds: f.rounds.map((q) => q.id),
        roundIndex: f.roundIndex,
        revealed: f.revealed,
        bank: f.bank,
        strikes: f.strikes,
        stealMode: f.stealMode,
        stealTeam: f.stealTeam,
        normalTeam: f.normalTeam,
        roundOver: f.roundOver
      },
      ui: {
        bannerHidden: banner.classList.contains("hidden"),
        bannerText: banner.textContent,
        nextHidden: next.classList.contains("hidden"),
        nextText: next.textContent,
        controlsHidden: $id("feud-controls").classList.contains("hidden"),
        toast: feudToast
      }
    };
  }

  function applyFeud(d) {
    if (d.waiting) return guestWait("feud");
    const f = d.feud;
    Object.assign(feudState, {
      teamA: f.teamA,
      teamB: f.teamB,
      current: f.current,
      startingTeam: f.startingTeam,
      roundIndex: f.roundIndex,
      revealed: f.revealed,
      bank: f.bank,
      strikes: f.strikes,
      stealMode: f.stealMode,
      stealTeam: f.stealTeam,
      normalTeam: f.normalTeam,
      roundOver: f.roundOver
    });
    feudState.rounds = f.roundIds.map((id) => FEUD_QUESTIONS.find((q) => q.id === id)).filter(Boolean);
    feudState.question = feudState.rounds[f.roundIndex] || null;

    showScreen("feud-screen");
    setHidden("feud-setup", true);
    setHidden("feud-game", false);
    $id("feud-question").textContent = feudState.question ? feudState.question.question : "";
    setHidden("feud-steal-banner", d.ui.bannerHidden);
    $id("feud-steal-banner").textContent = d.ui.bannerText;
    setHidden("feud-next-round-btn", d.ui.nextHidden);
    $id("feud-next-round-btn").textContent = d.ui.nextText;
    setHidden("feud-controls", d.ui.controlsHidden);

    renderFeudBoard();
    renderFeudStrikes();
    renderFeudScores();
    updateFeudBankBadge();
    feudSyncInput();
    showToastMsg(d.ui.toast);
  }

  function hostFeudGuess(slot, text) {
    const f = feudState;
    if (f.roundOver || !f.question || slot !== feudActiveSlot()) return;
    const before = f.revealed.filter(Boolean).length;
    const inp = $id("feud-guess-input");
    const saved = inp.value;
    inp.value = text;
    Net.internal = true;
    try {
      O.checkFeudGuess();
    } finally {
      Net.internal = false;
      inp.value = saved;
    }
    const ok = f.revealed.filter(Boolean).length > before;
    feudToast = { id: Date.now() + ":" + slot, ok, text: `${nameOf(slot)}: «${text}» — ${ok ? "✅ صحيحة" : "❌ خطأ"}` };
    showToastMsg(feudToast);
    scheduleBroadcast();
  }

  // ================================================================ TRIVIA (game 1)
  const T = { tv: null, timerId: null, winner: null, uiBuilt: false };
  const triviaSlot = () => (state.current === "A" ? 0 : 1);
  const triviaMyTurn = () => online() && triviaSlot() === Net.you;

  function lev(a, b) {
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }
  function judgeTrivia(text, answer) {
    const norm = (s) =>
      normalizeLbText(s)
        .split(" ")
        .map((w) => w.replace(/^ال(?=.{2,})/, ""))
        .join(" ")
        .trim();
    const g = norm(text), a = norm(answer);
    if (!g || !a) return false;
    if (g === a) return true;
    const gc = g.replace(/\s/g, ""), ac = a.replace(/\s/g, "");
    if (gc === ac) return true;
    if (gc.length >= 3 && ac.includes(gc) && gc.length >= ac.length * 0.6) return true;
    if (ac.length >= 3 && gc.includes(ac) && gc.length <= ac.length * 2) return true;
    const tol = ac.length >= 9 ? 2 : ac.length >= 5 ? 1 : 0;
    return tol > 0 && lev(gc, ac) <= tol;
  }

  function buildTriviaUi() {
    if (T.uiBuilt) return;
    const card = document.querySelector("#question-modal .modal-card");
    const actions = card && card.querySelector(".modal-actions");
    if (!card || !actions) return;
    actions.insertAdjacentHTML(
      "beforebegin",
      `<div id="ot-box" class="ot-box hidden">
         <div id="ot-answer-row" class="ot-row hidden">
           <input id="ot-answer-input" type="text" placeholder="اكتب إجابتك ثم اضغط Enter..." autocomplete="off" />
           <button id="ot-answer-btn" class="primary" type="button">إرسال الإجابة</button>
         </div>
         <div id="ot-status" class="ot-status"></div>
         <div id="ot-result" class="ot-result hidden"></div>
         <div class="ot-actions">
           <button id="ot-override-btn" class="secondary hidden" type="button">اعتبرها صحيحة (تحكيم)</button>
           <button id="ot-next-btn" class="primary hidden" type="button">متابعة</button>
         </div>
       </div>`
    );
    const send = () => {
      const inp = $id("ot-answer-input");
      const text = inp.value.trim();
      if (!text) return;
      inp.value = "";
      tDispatch("t_answer", { text });
    };
    $id("ot-answer-btn").addEventListener("click", send);
    $id("ot-answer-input").addEventListener("keydown", (e) => e.key === "Enter" && send());
    $id("ot-override-btn").addEventListener("click", () => tDispatch("t_override"));
    $id("ot-next-btn").addEventListener("click", () => tDispatch("t_next"));
    T.uiBuilt = true;
  }

  function tDispatch(action, payload) {
    if (isHost()) hostTriviaAction(Net.you, action, payload);
    else sendAction(action, payload);
  }

  function tvQ(tv) {
    const cat = state.activeCategories[tv.catIndex];
    return { cat, q: cat.questions[tv.qIndex] };
  }

  function stopTvTimer() {
    if (T.timerId) clearInterval(T.timerId);
    T.timerId = null;
  }
  function startTvTimer() {
    stopTvTimer();
    T.timerId = setInterval(() => {
      const tv = T.tv;
      if (!tv || tv.phase !== "asking") return stopTvTimer();
      tv.timeLeft--;
      $id("timer").textContent = Math.max(0, tv.timeLeft);
      if (tv.timeLeft <= 0) {
        finalizeTv(false, "", true);
        renderTv(true);
        scheduleBroadcast();
      }
    }, 1000);
  }

  function finalizeTv(ok, given, timedOut) {
    const tv = T.tv;
    stopTvTimer();
    const { cat, q } = tvQ(tv);
    const curT = state.current === "A" ? state.teamA : state.teamB;
    const oppT = state.current === "A" ? state.teamB : state.teamA;
    tv.applied = { cur: 0, opp: 0 };
    if (ok) {
      const pts = q.value * tv.multiplier;
      curT.score += pts;
      tv.applied.cur = pts;
    } else if (tv.pit) {
      const lose = Math.min(200, curT.score);
      curT.score -= lose;
      oppT.score += 200;
      tv.applied = { cur: -lose, opp: 200 };
    }
    tv.phase = "result";
    tv.result = { ok, given, timedOut: !!timedOut, by: curT.name, answer: q.a, overridden: false };
    state.used.add(tv.key);
    try {
      const saved = loadSet(STORAGE_KEYS.triviaUsed);
      saved.add(`${cat.id}::${q.q}`);
      saveSet(STORAGE_KEYS.triviaUsed, saved);
    } catch {}
    renderScores();
  }

  function hostTriviaAction(slot, action, p) {
    p = p || {};
    if (!state.activeCategories.length) return;
    const cur = state.current;
    const curSlot = cur === "A" ? 0 : 1;
    const oppSlot = 1 - curSlot;
    const curT = cur === "A" ? state.teamA : state.teamB;
    const oppT = cur === "A" ? state.teamB : state.teamA;
    const tv = T.tv;

    switch (action) {
      case "t_open": {
        if (tv || slot !== curSlot) return;
        const ci = Number(p.catIndex), qi = Number(p.qIndex);
        const cat = state.activeCategories[ci];
        const q = cat && cat.questions[qi];
        if (!q) return;
        const key = `${ci}-${qi}`;
        if (state.used.has(key)) return;
        const blocked = state.blockedTeam === cur;
        if (blocked) state.blockedTeam = null;
        T.tv = {
          catIndex: ci, qIndex: qi, key, phase: "asking", timeLeft: TOTAL_TIME, multiplier: 1,
          pit: false, hint: false, choices: null, picked: null, badges: [], blocked, result: null
        };
        startTvTimer();
        break;
      }
      case "t_help": {
        if (!tv || tv.phase !== "asking" || slot !== curSlot || tv.blocked) return;
        const item = curT.help.find((h) => h.id === p.id && !h.used);
        if (!item) return;
        const { q } = tvQ(tv);
        if (item.id === "multi") {
          if (tv.choices) return;
          tv.choices = shuffleArray(q.options && q.options.length ? q.options : [q.a]);
          tv.badges.push("🔤 اختيارات متعددة (Multi)");
        } else if (item.id === "double") {
          tv.multiplier = 2;
          tv.badges.push("2x مضاعفة النقاط");
        } else if (item.id === "hint") {
          tv.hint = true;
          tv.badges.push("💡 تلميح مفعّل");
        } else if (item.id === "time") {
          tv.timeLeft += 20;
          tv.badges.push("📞 +20 ثانية");
        } else if (item.id === "block") {
          state.blockedTeam = cur === "A" ? "B" : "A";
          tv.badges.push("🚫 حظر الخصم في دوره القادم");
        } else if (item.id === "pit") {
          tv.pit = true;
          tv.badges.push("🕳️ الحفرة (-200 عند الخطأ)");
        } else return;
        item.used = true;
        renderScores();
        break;
      }
      case "t_answer": {
        if (!tv || tv.phase !== "asking" || slot !== curSlot) return;
        const text = String(p.text || "").slice(0, 120);
        if (!text.trim()) return;
        const { q } = tvQ(tv);
        finalizeTv(judgeTrivia(text, q.a), text, false);
        break;
      }
      case "t_choose": {
        if (!tv || tv.phase !== "asking" || slot !== curSlot || !tv.choices) return;
        const { q } = tvQ(tv);
        if (!tv.choices.includes(p.opt)) return;
        tv.picked = p.opt;
        finalizeTv(p.opt === q.a, p.opt, false);
        break;
      }
      case "t_override": {
        // the OTHER player can overrule a wrong verdict (typo, different wording...)
        if (!tv || tv.phase !== "result" || tv.result.ok || tv.result.overridden || slot !== oppSlot) return;
        const { q } = tvQ(tv);
        curT.score -= tv.applied.cur;
        oppT.score -= tv.applied.opp;
        const pts = q.value * tv.multiplier;
        curT.score += pts;
        tv.applied = { cur: pts, opp: 0 };
        tv.result.ok = true;
        tv.result.overridden = true;
        renderScores();
        break;
      }
      case "t_next": {
        if (!tv || tv.phase !== "result" || (slot !== 0 && slot !== 1)) return;
        T.tv = null;
        state.current = cur === "A" ? "B" : "A";
        renderScores();
        renderBoard();
        if (state.used.size >= totalBoardQuestions()) {
          showWinner();
          T.winner = $id("winner-text").textContent;
        }
        break;
      }
      default:
        return;
    }
    renderTv(true);
    renderWinnerOnline();
    scheduleBroadcast();
  }

  function renderWinnerOnline() {
    if (T.winner) {
      $id("winner-text").textContent = T.winner;
      setHidden("winner-modal", false);
    } else setHidden("winner-modal", true);
  }

  function renderTv(full) {
    buildTriviaUi();
    const modal = $id("question-modal");
    const tv = T.tv;
    if (!tv) {
      stopCountdown("tv");
      setHidden("question-modal", true);
      modal.setAttribute("aria-hidden", "true");
      return;
    }
    const { cat, q } = tvQ(tv);
    const iAmCur = triviaMyTurn();
    const iAmOpp = online() && (Net.you === 0 || Net.you === 1) && !iAmCur;
    const curName = state.current === "A" ? state.teamA.name : state.teamB.name;

    if (full) {
      $id("modal-category").textContent = `${cat.icon} ${cat.name}`;
      $id("modal-value").textContent = `${q.value} نقطة`;
      $id("question-text").textContent = q.q;
      $id("hint-text").textContent = q.hint || "لا يوجد تلميح.";
      setHidden("hint-box", !tv.hint);
      setHidden("answer-box", tv.phase !== "result");
      $id("answer-text").textContent = q.a;

      const grid = $id("choices-grid");
      grid.innerHTML = "";
      if (tv.choices) {
        setHidden("choices-box", false);
        const letters = ["أ", "ب", "ج", "د"];
        tv.choices.forEach((opt, i) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "choice-btn";
          b.textContent = `${letters[i] || ""}) ${opt}`;
          if (tv.phase === "result") {
            b.disabled = true;
            if (opt === q.a) b.classList.add("correct");
            else if (opt === tv.picked) b.classList.add("wrong");
          } else {
            b.disabled = !iAmCur;
            b.addEventListener("click", () => tDispatch("t_choose", { opt }));
          }
          grid.appendChild(b);
        });
      } else setHidden("choices-box", true);

      const badges = $id("active-help-badges");
      badges.innerHTML = "";
      tv.badges.forEach((t) => {
        const s = document.createElement("span");
        s.className = "active-badge";
        s.textContent = t;
        badges.appendChild(s);
      });

      // help cards of the team whose turn it is
      const hb = $id("modal-help-buttons");
      hb.innerHTML = "";
      if (tv.blocked) {
        const note = document.createElement("span");
        note.style.cssText = "color:#b84a45;font-size:13px;font-weight:700";
        note.textContent = "🚫 تم حظر وسائل المساعدة في هذا الدور!";
        hb.appendChild(note);
      } else {
        const team = state.current === "A" ? state.teamA : state.teamB;
        team.help.forEach((item) => {
          const meta = getHelpMeta(item.id);
          if (!meta) return;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "help-action-btn";
          btn.disabled = item.used || tv.phase !== "asking" || !iAmCur || (item.id === "multi" && !!tv.choices);
          btn.textContent = `${meta.icon} ${item.id === "multi" ? "اختيارات متعددة (Multi)" : meta.title}${item.used ? " (مستخدمة)" : ""}`;
          btn.addEventListener("click", () => tDispatch("t_help", { id: item.id }));
          hb.appendChild(btn);
        });
      }
    }

    // original moderator buttons are not used online
    const origActions = modal.querySelector(".modal-actions");
    if (origActions) origActions.classList.add("hidden");
    setHidden("ot-box", false);

    // answer box
    const showAnswer = iAmCur && tv.phase === "asking";
    setHidden("ot-answer-row", !showAnswer);
    if (showAnswer && Net.tvKey !== tv.key) {
      $id("ot-answer-input").value = "";
      setTimeout(() => $id("ot-answer-input").focus(), 50);
    }
    Net.tvKey = tv.key;

    $id("ot-status").textContent =
      tv.phase === "asking"
        ? iAmCur
          ? "دورك! اكتب الإجابة أو اختر وسيلة مساعدة 👇"
          : `⏳ ${curName} يجيب الآن...`
        : "";

    const res = $id("ot-result");
    if (tv.phase === "result") {
      const r = tv.result;
      res.className = "ot-result " + (r.ok ? "ok" : "bad");
      res.textContent = r.timedOut
        ? `⏰ انتهى الوقت! الإجابة الصحيحة: ${r.answer}`
        : r.ok
        ? `✅ ${r.by} أجاب «${r.given}» — إجابة صحيحة!${r.overridden ? " (بحكم الخصم)" : ""}`
        : `❌ ${r.by} أجاب «${r.given}» — خطأ. الإجابة الصحيحة: ${r.answer}`;
    } else res.className = "ot-result hidden";
    setHidden("ot-override-btn", !(tv.phase === "result" && !tv.result.ok && !tv.result.overridden && iAmOpp));
    setHidden("ot-next-btn", !(tv.phase === "result" && (Net.you === 0 || Net.you === 1)));

    $id("timer").textContent = tv.phase === "asking" ? Math.max(0, tv.timeLeft) : tv.result && tv.result.timedOut ? "انتهى الوقت" : "—";

    setHidden("question-modal", false);
    modal.setAttribute("aria-hidden", "false");

    if (!isHost()) {
      if (tv.phase === "asking") countdown("tv", $id("timer"), tv.timeLeft);
      else stopCountdown("tv");
    }
  }

  function snapTrivia() {
    if ($id("game-screen").classList.contains("hidden")) return { game: "trivia", waiting: true };
    return {
      game: "trivia",
      st: {
        teamA: state.teamA,
        teamB: state.teamB,
        current: state.current,
        blockedTeam: state.blockedTeam,
        catIds: state.activeCategories.map((c) => c.id),
        used: [...state.used]
      },
      tv: T.tv,
      winner: T.winner
    };
  }

  function applyTrivia(d) {
    if (d.waiting) return guestWait("trivia");
    const s = d.st;
    state.teamA = s.teamA;
    state.teamB = s.teamB;
    state.current = s.current;
    state.blockedTeam = s.blockedTeam;
    state.activeCategories = s.catIds.map((id) => QUESTIONS.find((c) => c.id === id)).filter(Boolean);
    state.used = new Set(s.used);
    T.tv = d.tv || null;
    T.winner = d.winner || null;
    showScreen("game-screen");
    renderScores();
    renderBoard();
    renderTv(true);
    renderWinnerOnline();
  }

  // ================================================================ IMPOSTOR (game 4)
  let I = null; // host only: the full secret game state
  const rand = (n) => Math.floor(Math.random() * n);

  function impPublic() {
    if (!I) return null;
    const done = I.phase === "result";
    return {
      phase: I.phase,
      round: I.round,
      category: I.pair.category,
      players: I.players.map((p) => ({ slot: p.slot, name: p.name, avatar: p.avatar })),
      askerIndex: I.askerIndex,
      answererIndex: I.answererIndex,
      promptIndex: I.promptIndex,
      roundNo: I.roundNo,
      ready: Object.keys(I.ready).map(Number),
      voted: Object.keys(I.votes).map(Number),
      suspectIndex: I.suspectIndex,
      result: done
        ? {
            impostorSlots: I.players.filter((p) => p.isImpostor).map((p) => p.slot),
            civilian: I.pair.civilian,
            impostor: I.pair.impostor,
            guessCorrect: I.guessCorrect
          }
        : null
    };
  }
  const roleFor = (slot) => {
    const p = I && I.players.find((x) => x.slot === slot);
    return p ? { kind: "role", round: I.round, word: p.isImpostor ? I.pair.impostor : I.pair.civilian, category: I.pair.category } : null;
  };

  function hostStartImpostor() {
    const ps = connectedPlayers();
    if (ps.length < 3) return toast("تحتاج 3 لاعبين على الأقل في الغرفة 👥", "error");
    const n = ps.length;
    let imp = parseInt($id("imp-impostor-count").value, 10) || 1;
    if (n < 5) imp = 1;
    if (imp >= n - 1) imp = 1;
    const pair = IMPOSTOR_PAIRS[rand(IMPOSTOR_PAIRS.length)];
    const spies = new Set(shuffleArray([...Array(n).keys()]).slice(0, imp));
    I = {
      phase: "roles",
      round: Date.now(),
      pair,
      players: ps.map((p, i) => ({ slot: p.slot, name: p.name, avatar: IMP_AVATARS[i % IMP_AVATARS.length], isImpostor: spies.has(i) })),
      ready: {},
      votes: {},
      askerIndex: 0,
      answererIndex: 1 % n,
      promptIndex: rand(IMPOSTOR_PROMPTS.length),
      roundNo: 1,
      suspectIndex: null,
      guessCorrect: false
    };
    Net.myRole = roleFor(Net.you);
    sendAllRoles();
    publishImp();
  }

  function sendAllRoles() {
    I.players.forEach((p) => {
      if (p.slot === Net.you) return;
      enqueue(() => Net.conn.privateTo(p.slot, roleFor(p.slot)));
    });
  }

  function publishImp() {
    Net.applying = true;
    try {
      applyImp({ game: "impostor", imp: impPublic() });
    } finally {
      Net.applying = false;
    }
    const snapshotOfI = JSON.parse(JSON.stringify(I));
    enqueue(() => Net.conn.secret({ I: snapshotOfI }));
    scheduleBroadcast();
  }

  const liveImpPlayers = () => I.players.filter((p) => slotConnected(p.slot));

  function impCheckProgress() {
    if (!isHost() || !I) return;
    const live = liveImpPlayers();
    if (!live.length) return;
    if (I.phase === "roles" && live.every((p) => I.ready[p.slot])) {
      I.phase = "discussion";
      return publishImp();
    }
    if (I.phase === "voting" && live.every((p) => p.slot in I.votes)) return tallyVotes();
    publishImp();
  }

  function tallyVotes() {
    const tally = {};
    Object.values(I.votes).forEach((idx) => (tally[idx] = (tally[idx] || 0) + 1));
    let max = -1, top = 0;
    Object.entries(tally).forEach(([k, c]) => {
      if (c > max) { max = c; top = parseInt(k, 10); }
    });
    I.suspectIndex = top;
    I.phase = "guess";
    publishImp();
  }

  function hostImpAction(slot, action, p) {
    p = p || {};
    if (!I) return;
    const meIdx = I.players.findIndex((x) => x.slot === slot);
    const n = I.players.length;
    switch (action) {
      case "imp_ready":
        if (I.phase !== "roles" || meIdx < 0) return;
        I.ready[slot] = true;
        return impCheckProgress();
      case "imp_next_prompt":
        if (slot !== Net.hostSlot || I.phase !== "discussion") return;
        I.promptIndex = (I.promptIndex + 1) % IMPOSTOR_PROMPTS.length;
        return publishImp();
      case "imp_next_turn":
        if (slot !== Net.hostSlot || I.phase !== "discussion") return;
        I.askerIndex = I.answererIndex;
        I.answererIndex = (I.askerIndex + 1) % n;
        I.roundNo++;
        return publishImp();
      case "imp_go_vote":
        if (slot !== Net.hostSlot || I.phase !== "discussion") return;
        I.phase = "voting";
        I.votes = {};
        return publishImp();
      case "imp_vote": {
        if (I.phase !== "voting" || meIdx < 0 || slot in I.votes) return;
        const target = Number(p.suspect);
        if (!Number.isInteger(target) || target < 0 || target >= n || target === meIdx) return;
        I.votes[slot] = target;
        return impCheckProgress();
      }
      case "imp_guess": {
        if (I.phase !== "guess") return;
        const sus = I.players[I.suspectIndex];
        if (!sus) return;
        const hostSkipsAbsent = slot === Net.hostSlot && p.skip && !slotConnected(sus.slot);
        if (sus.slot !== slot && !hostSkipsAbsent) return;
        const raw = String(p.text || "").trim();
        let ok = false;
        if (!p.skip && raw) {
          const g = normalizeLbText(raw), t = normalizeLbText(I.pair.civilian);
          ok = g === t || (g.length >= 2 && (t.includes(g) || g.includes(t)));
        }
        I.guessCorrect = ok;
        I.phase = "result";
        return publishImp();
      }
    }
  }
  function impDispatch(action, payload) {
    if (isHost()) hostImpAction(Net.you, action, payload);
    else sendAction(action, payload);
  }

  function applyImp(d) {
    if (d.waiting || !d.imp) return guestWait("impostor");
    const im = d.imp;
    Net.imp = im;
    showScreen("impostor-screen");
    IMP_PANELS.forEach((id) => setHidden(id, true));

    impostorState.players = im.players.map((p) => ({ name: p.name, avatar: p.avatar, word: "", isImpostor: false }));
    impostorState.askerIndex = im.askerIndex;
    impostorState.answererIndex = im.answererIndex;
    const me = im.players.findIndex((p) => p.slot === Net.you);

    if (im.phase === "roles") {
      setHidden("imp-roles", false);
      const readySelf = im.ready.includes(Net.you);
      const note = $id("imp-ready-note");
      $id("imp-current-player-name").textContent = me >= 0 ? im.players[me].name : "متفرّج";
      const role = Net.myRole && Net.myRole.round === im.round ? Net.myRole : null;
      if (me < 0) {
        setHidden("imp-card-closed", true);
        setHidden("imp-card-open", true);
        note.textContent = "بدأت الجولة قبل انضمامك — انتظر الجولة القادمة.";
        note.classList.remove("hidden");
      } else if (readySelf) {
        setHidden("imp-card-closed", true);
        setHidden("imp-card-open", true);
        note.textContent = `✅ جاهز — بانتظار باقي اللاعبين (${im.ready.length}/${im.players.length})`;
        note.classList.remove("hidden");
      } else if (!role) {
        setHidden("imp-card-closed", true);
        setHidden("imp-card-open", true);
        note.textContent = "جارٍ استلام بطاقتك السرية...";
        note.classList.remove("hidden");
      } else {
        note.classList.add("hidden");
        $id("imp-card-category").textContent = role.category;
        $id("imp-card-word").textContent = role.word;
        if (Net.cardRound !== im.round) {
          Net.cardRound = im.round;
          setHidden("imp-card-open", true);
          setHidden("imp-card-closed", false);
        }
      }
    } else if (im.phase === "discussion") {
      setHidden("imp-discussion", false);
      $id("imp-suggested-question").textContent = IMPOSTOR_PROMPTS[im.promptIndex];
      $id("imp-round-label").textContent = `السؤال ${im.roundNo}`;
      renderImpTable();
    } else if (im.phase === "voting") {
      setHidden("imp-voting", false);
      const grid = $id("imp-vote-grid");
      grid.innerHTML = "";
      const voted = im.voted.includes(Net.you);
      if (me < 0) {
        $id("imp-voter-prompt").textContent = "التصويت جارٍ — أنت متفرّج في هذه الجولة.";
      } else if (voted) {
        $id("imp-voter-prompt").textContent = `✅ تم تسجيل صوتك — بانتظار الباقين (${im.voted.length}/${im.players.length})`;
      } else {
        $id("imp-voter-prompt").textContent = "اضغط على اللاعب الذي تشك أنه خارج الدائرة (الجاسوس):";
        im.players.forEach((p, idx) => {
          if (idx === me) return;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "imp-vote-btn";
          btn.innerHTML = `<span></span> <strong></strong>`;
          btn.children[0].textContent = p.avatar;
          btn.children[1].textContent = p.name;
          btn.addEventListener("click", () => impDispatch("imp_vote", { suspect: idx }));
          grid.appendChild(btn);
        });
      }
    } else if (im.phase === "guess") {
      setHidden("imp-guess", false);
      const sus = im.players[im.suspectIndex];
      const mine = sus && sus.slot === Net.you;
      $id("imp-guess-title").textContent = `المشتبه به: ${sus ? sus.name : ""}`;
      $id("imp-guess-subtitle").textContent = mine
        ? "أغلبية اللاعبين اتهموك! لديك فرصة أخيرة: خمّن الكلمة الأصلية التي مع أغلبية اللاعبين."
        : `⏳ بانتظار ${sus ? sus.name : ""} ليخمّن الكلمة الأصلية...`;
      const lbl = document.querySelector("#imp-guess label");
      const acts = document.querySelector("#imp-guess .center-actions");
      if (lbl) lbl.classList.toggle("hidden", !mine);
      // the host may skip the guess if the suspect has left the room
      const hostCanSkip = isHost() && sus && !slotConnected(sus.slot);
      if (acts) acts.classList.toggle("hidden", !(mine || hostCanSkip));
      if (mine) {
        $id("imp-guess-input").value = "";
        setTimeout(() => $id("imp-guess-input").focus(), 50);
      }
    } else if (im.phase === "result") {
      setHidden("imp-result", false);
      const r = im.result;
      impostorState.players = im.players.map((p) => ({
        name: p.name, avatar: p.avatar, word: "", isImpostor: r.impostorSlots.includes(p.slot)
      }));
      impostorState.pair = { category: im.category, civilian: r.civilian, impostor: r.impostor };
      impostorState.suspectIndex = im.suspectIndex;
      impostorState.guessCorrect = r.guessCorrect;
      renderImpResult();
    }
  }

  function snapImp() {
    return I ? { game: "impostor", imp: impPublic() } : { game: "impostor", waiting: true };
  }

  // ================================================================ snapshot dispatch
  function buildSnapshot() {
    switch (Net.game) {
      case "leaderboard": return snapLb();
      case "feud": return snapFeud();
      case "trivia": return snapTrivia();
      case "impostor": return snapImp();
    }
    return null;
  }

  function applySnapshot(d) {
    if (!d || !d.game) return;
    Net.game = d.game;
    Net.lastSnap = d;
    Net.applying = true;
    try {
      if (d.game === "leaderboard") applyLb(d);
      else if (d.game === "feud") applyFeud(d);
      else if (d.game === "trivia") applyTrivia(d);
      else if (d.game === "impostor") applyImp(d);
    } finally {
      Net.applying = false;
    }
  }

  // ================================================================ incoming actions (host)
  function onAction(ev) {
    if (!isHost()) return;
    const slot = ev.from, p = ev.payload || {};
    switch (ev.action) {
      case "lb_guess": {
        if (Net.game !== "leaderboard" || lbState.gameOver || !lbState.prompt || lbSlot() !== slot) return;
        const inp = $id("lb-guess-input");
        const saved = inp.value;
        inp.value = String(p.text || "").slice(0, 80);
        Net.internal = true;
        try { O.submitLbGuess(); } finally { Net.internal = false; inp.value = saved; }
        return;
      }
      case "lb_pass":
        if (Net.game !== "leaderboard" || lbState.gameOver || lbSlot() !== slot) return;
        showLbFeedback("⏭️ تم تخطي الدور.", "info");
        return passLbTurn();
      case "feud_guess":
        if (Net.game !== "feud") return;
        return hostFeudGuess(slot, String(p.text || "").slice(0, 80));
      case "feud_next":
        if (Net.game !== "feud" || !feudState.roundOver || (slot !== 0 && slot !== 1)) return;
        return O.nextFeudRound();
      default:
        if (ev.action.startsWith("t_")) return Net.game === "trivia" && hostTriviaAction(slot, ev.action, p);
        if (ev.action.startsWith("imp_")) return Net.game === "impostor" && hostImpAction(slot, ev.action, p);
    }
  }

  // ================================================================ lifecycle
  function resetLocalOnlineState() {
    stopTvTimer();
    stopCountdown("tv");
    stopCountdown("lb");
    T.tv = null;
    T.winner = null;
    I = null;
    Net.imp = null;
    Net.myRole = null;
    Net.cardRound = null;
    Net.tvKey = null;
    feudToast = null;
  }

  // trivia's original moderator buttons are hidden while online; bring them back for offline play
  function restoreOfflineModal() {
    const actions = document.querySelector("#question-modal .modal-actions");
    if (actions) actions.classList.remove("hidden");
    setHidden("ot-box", true);
    setHidden("question-modal", true);
    setHidden("winner-modal", true);
  }

  function becomeHost(ev) {
    Net.game = ev.game || Net.game;
    const snap = ev.snapshot || Net.lastSnap;
    if (snap) applySnapshot(snap);
    if (Net.game === "leaderboard" && lbState.prompt && !lbState.gameOver && !$id("lb-game").classList.contains("hidden")) startLbTurnTimer();
    if (Net.game === "trivia" && T.tv && T.tv.phase === "asking") startTvTimer();
    if (Net.game === "impostor" && ev.secret && ev.secret.I) {
      I = ev.secret.I;
      Net.myRole = roleFor(Net.you);
      sendAllRoles();
      publishImp();
    }
    stopCountdown("lb");
    stopCountdown("tv");
    toast("أصبحت أنت المضيف 👑 — تابع اللعب", "info");
    updateFloat();
    scheduleBroadcast();
  }

  function onOnlineEvent(d) {
    if (d.kind === "status") {
      Net.status = d.status;
      updateFloat();
      return;
    }
    if (d.kind === "error") return toast(d.message, "error");
    if (d.kind === "left") {
      const wasOnline = online();
      restoreOfflineModal();
      Net.conn = null; Net.code = null; Net.you = -1; Net.hostSlot = -1; Net.players = []; Net.game = null; Net.status = "idle";
      resetLocalOnlineState();
      hideWait();
      updateFloat();
      if (wasOnline) goToHub();
      return;
    }
    if (d.kind === "state") {
      const wasHost = isHost();
      Net.conn = d.conn || Net.conn;
      Net.code = d.state.code || (Net.conn && Net.conn.room) || null;
      Net.you = d.you;
      Net.hostSlot = d.state.hostSlot;
      Net.players = d.state.players;
      if (wasHost && !isHost()) {
        // we lost the host role (reconnected after someone took over): stop host-only timers
        stopTvTimer();
        clearLbTimer();
        I = null;
      }
      updateFloat();
      if (isHost() && Net.game === "impostor") impCheckProgress();
      return;
    }
    if (d.kind !== "event") return;
    const ev = d.ev;
    switch (ev.event) {
      case "nav":
        if (isHost()) return;
        Net.game = ev.game;
        resetLocalOnlineState();
        Net.applying = true;
        try {
          if (ev.game) guestWait(ev.game);
          else { hideWait(); goToHub(); }
        } finally { Net.applying = false; }
        return;
      case "snapshot":
        if (!isHost()) applySnapshot(ev.data);
        return;
      case "action":
        return onAction(ev);
      case "private":
        if (ev.data && ev.data.kind === "role") {
          Net.myRole = ev.data;
          if (Net.imp) { Net.applying = true; try { applyImp({ game: "impostor", imp: Net.imp }); } finally { Net.applying = false; } }
        }
        return;
      case "peer_joined":
        if (isHost() && I) {
          const r = roleFor(ev.slot);
          if (r) enqueue(() => Net.conn.privateTo(ev.slot, r));
        }
        return;
      case "promoted":
        return becomeHost(ev);
    }
  }

  // ================================================================ boot
  function patchGameFunctions() {
    // ---- navigation: only the host moves the room between menu / games
    [["openTriviaFlow", "trivia"], ["openFeudFlow", "feud"], ["openLeaderboardFlow", "leaderboard"], ["openImpostorFlow", "impostor"]].forEach(
      ([fn, game]) =>
        wrap(fn, (orig) => function () {
          if (online() && !Net.applying) {
            if (isGuest()) return toast("المضيف هو من يختار اللعبة ✋", "info");
            resetLocalOnlineState();
            Net.game = game;
            orig();
            if (game === "trivia") {
              $id("team-a-input").value = nameOf(0);
              $id("team-b-input").value = nameOf(1);
            }
            Net.conn.nav(game);
            return;
          }
          return orig.apply(this, arguments);
        })
    );
    wrap("goToHub", (orig) => function () {
      if (online() && !Net.applying) {
        if (isGuest()) return toast("المضيف هو من يتحكم بالقائمة ✋", "info");
        resetLocalOnlineState();
        Net.game = null;
        orig();
        Net.conn.nav(null);
        return;
      }
      return orig.apply(this, arguments);
    });

    // ---- broadcast hooks (host re-publishes after every render of game state)
    const hook = (name, after) =>
      wrap(name, (orig) => function () {
        const r = orig.apply(this, arguments);
        if (online()) {
          if (after) after();
          scheduleBroadcast();
        }
        return r;
      });
    hook("renderLbScores", lbSyncInput);
    ["renderLbDiscovered", "showLbFeedback", "populateLbTopics"].forEach((n) => hook(n));
    hook("renderFeudScores", feudSyncInput);
    ["renderFeudBoard", "renderFeudStrikes", "updateFeudBankBadge", "finishFeudRound", "showFeudFinal", "startFeudRound"].forEach((n) => hook(n));
    ["renderScores", "renderBoard"].forEach((n) => hook(n));

    // ---- leaderboard
    wrap("submitLbGuess", (orig) => function () {
      if (!online() || Net.internal) return orig.apply(this, arguments);
      const inp = $id("lb-guess-input");
      const text = inp.value.trim();
      if (!text || !lbMyTurn()) return;
      if (isGuest()) {
        inp.value = "";
        return sendAction("lb_guess", { text });
      }
      return orig.apply(this, arguments);
    });

    // ---- feud: strikes/reveals only happen through real answers
    wrap("checkFeudGuess", (orig) => function () {
      if (!online() || Net.internal) return orig.apply(this, arguments);
      const inp = $id("feud-guess-input");
      const text = inp.value.trim();
      if (!text || !feudMyTurn()) return;
      inp.value = "";
      if (isGuest()) return sendAction("feud_guess", { text });
      hostFeudGuess(Net.you, text);
    });
    ["revealFeudAnswer", "addFeudStrike"].forEach((n) =>
      wrap(n, (orig) => function () {
        if (online() && !Net.internal) return;
        return orig.apply(this, arguments);
      })
    );
    wrap("nextFeudRound", (orig) => function () {
      if (!online() || Net.internal) return orig.apply(this, arguments);
      if (!feudState.roundOver) return;
      if (isGuest()) return sendAction("feud_next");
      return orig.apply(this, arguments);
    });

    // ---- trivia
    wrap("startGameFromLobby", (orig) => function () {
      if (online()) {
        stopTvTimer();
        T.tv = null;
        T.winner = null;
      }
      return orig.apply(this, arguments);
    });
    wrap("openQuestion", (orig) => function (ci, qi) {
      if (!online()) return orig.apply(this, arguments);
      if (isHost()) hostTriviaAction(Net.you, "t_open", { catIndex: ci, qIndex: qi });
    });
  }

  function needTwoPlayers() {
    if (slotConnected(0) && slotConnected(1)) return true;
    toast("ادعُ صديقك للانضمام أولاً — اللعبة تحتاج لاعبين اثنين 👥", "error", 3600);
    return false;
  }

  function wireButtons() {
    // ---- starting games (host only; names come from the room)
    intercept("lb-start-btn", "click", () => {
      if (!isHost()) { toast("المضيف فقط يبدأ اللعبة", "info"); return true; }
      if (!needTwoPlayers()) return true;
      $id("lb-player-a-input").value = nameOf(0);
      $id("lb-player-b-input").value = nameOf(1);
      return false;
    });
    intercept("feud-start-btn", "click", () => {
      if (!isHost()) { toast("المضيف فقط يبدأ اللعبة", "info"); return true; }
      if (!needTwoPlayers()) return true;
      $id("feud-team-a-input").value = nameOf(0);
      $id("feud-team-b-input").value = nameOf(1);
      return false;
    });
    intercept("to-categories-btn", "click", () => {
      if (!isHost()) return true;
      if (!needTwoPlayers()) return true;
      $id("team-a-input").value = nameOf(0);
      $id("team-b-input").value = nameOf(1);
      return false;
    });
    intercept("start-game-btn", "click", () => (isHost() ? false : true));

    // ---- leaderboard: pass
    intercept("lb-pass-btn", "click", () => {
      if (!lbMyTurn()) return true;
      if (isGuest()) { sendAction("lb_pass"); return true; }
      return false;
    });

    // ---- trivia board: every click goes through the turn check
    intercept("board", "click", (e) => {
      const btn = e.target.closest(".q-btn");
      if (!btn || btn.disabled) return true;
      if (T.tv) return true;
      if (!triviaMyTurn()) { toast(`ليس دورك — الدور على ${state.current === "A" ? state.teamA.name : state.teamB.name}`, "info"); return true; }
      const [catIndex, qIndex] = btn.dataset.key.split("-").map(Number);
      tDispatch("t_open", { catIndex, qIndex });
      return true;
    });

    // ---- impostor
    intercept("imp-start-btn", "click", () => { if (isHost()) hostStartImpostor(); return true; });
    intercept("imp-play-again-btn", "click", () => { if (isHost()) hostStartImpostor(); return true; });
    intercept("imp-hide-card-btn", "click", () => { impDispatch("imp_ready"); return true; });
    intercept("imp-next-prompt-btn", "click", () => { if (isHost()) impDispatch("imp_next_prompt"); return true; });
    intercept("imp-next-turn-btn", "click", () => { if (isHost()) impDispatch("imp_next_turn"); return true; });
    intercept("imp-go-vote-btn", "click", () => { if (isHost()) impDispatch("imp_go_vote"); return true; });
    const guessSubmit = (skip) => {
      const text = ($id("imp-guess-input").value || "").trim();
      impDispatch("imp_guess", { text, skip: !!skip || !text });
    };
    intercept("imp-guess-submit-btn", "click", () => { guessSubmit(false); return true; });
    intercept("imp-guess-skip-btn", "click", () => { guessSubmit(true); return true; });
    intercept("imp-guess-input", "keydown", (e) => {
      if (e.key !== "Enter") return false;
      guessSubmit(false);
      return true;
    });

    // ---- buttons that go back to a setup screen -> tell the others to wait
    ["feud-reset-btn", "lb-reset-btn", "lb-next-round-btn", "reset-btn", "play-new-setup-btn"].forEach((id) => {
      const el = $id(id);
      if (el) el.addEventListener("click", () => setTimeout(scheduleBroadcast, 0));
    });
  }

  function markHostOnlyAndHidden() {
    const hostOnly = [
      "global-home-btn", "lb-reset-btn", "lb-next-round-btn", "feud-reset-btn", "reset-btn",
      "imp-next-prompt-btn", "imp-next-turn-btn", "imp-go-vote-btn", "imp-play-again-btn"
    ];
    hostOnly.forEach((id) => { const el = $id(id); if (el) el.classList.add("host-only"); });
    document
      .querySelectorAll(".footer-actions button, #winner-modal .center-actions button, #imp-result .center-actions button, #imp-roles .center-actions button")
      .forEach((el) => el.classList.add("host-only"));

    // not used online (the game judges answers itself / players come from the room)
    const hide = ["feud-strike-btn"];
    hide.forEach((id) => { const el = $id(id); if (el) el.classList.add("online-hide"); });
    ["imp-player-count", "imp-player-names"].forEach((id) => {
      const lbl = $id(id) && $id(id).closest("label");
      if (lbl) lbl.classList.add("online-hide");
    });

    // impostor card screen: a private card on each device
    const pass = document.querySelector("#imp-roles .imp-pass-box");
    if (pass) {
      const intro = pass.querySelector(":scope > p.muted");
      if (intro) intro.textContent = "بطاقتك السرية (لا تُرِها لأحد):";
      pass.insertAdjacentHTML("beforeend", `<p id="imp-ready-note" class="muted hidden" style="font-weight:700"></p>`);
    }
    const hideBtn = $id("imp-hide-card-btn");
    if (hideBtn) hideBtn.textContent = "تم، أنا جاهز";
  }

  patchGameFunctions();

  document.addEventListener("DOMContentLoaded", () => {
    ensureUi();
    buildTriviaUi();
    wireButtons();
    markHostOnlyAndHidden();
    window.addEventListener("asbghm:online", (e) => onOnlineEvent(e.detail));
  });
})();
