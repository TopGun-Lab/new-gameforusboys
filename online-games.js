(function () {
  const og = (id) => document.getElementById(id);

  const OG = (window.OnlineGames = {
    state: null,
    myId: null,
    isHost: false,
    activeGame: null,
    trivia: null,
    feud: null,
    feudRounds: null,
    lb: null,
    lbPrompt: null,
    imp: null,
    impCount: 1,
    impRevealed: false,
    lastImpPhase: null,
    timers: { trivia: null, lb: null }
  });

  function getRoom() {
    return (window.Online && window.Online.currentRoom) || null;
  }

  function inRoom() {
    return !!getRoom();
  }

  function isHostNow() {
    if (OG.state) return OG.state.hostId === OG.myId;
    return !!(window.Online && window.Online.isCreator);
  }

  function sendAction(action, payload) {
    const room = getRoom();
    if (room) room.action(action, payload || {});
  }

  function getOrderedPlayers(s) {
    if (!s) return [];
    const players = (s.players || []).filter((p) => p.connected !== false);
    const host = players.find((p) => p.id === s.hostId);
    const others = players.filter((p) => p.id !== s.hostId);
    return host ? [host, ...others] : players;
  }

  function getNames(s) {
    const ordered = getOrderedPlayers(s || OG.state);
    return {
      A: (ordered[0] && ordered[0].name) || "اللاعب الأول",
      B: (ordered[1] && ordered[1].name) || "اللاعب الثاني"
    };
  }

  function teamOf(pid) {
    const ordered = getOrderedPlayers(OG.state);
    const idx = ordered.findIndex((p) => p.id === pid);
    if (idx <= 0) return "A";
    if (idx === 1) return "B";
    return idx % 2 === 0 ? "A" : "B";
  }

  function myTeam() {
    return teamOf(OG.myId);
  }

  function clearOGTimer(name) {
    if (OG.timers[name]) {
      clearInterval(OG.timers[name]);
      OG.timers[name] = null;
    }
  }

  function clearAllOGTimers() {
    clearOGTimer("trivia");
    clearOGTimer("lb");
  }

  function resetOGGameState() {
    OG.activeGame = null;
    OG.trivia = null;
    OG.feud = null;
    OG.lb = null;
    OG.imp = null;
    clearAllOGTimers();
    setHidden("question-modal", true);
    setHidden("winner-modal", true);
  }

  function onlineStartOrSync(gameType, snap) {
    const room = getRoom();
    if (!room) return;
    if (OG.state && OG.state.phase === "playing" && OG.state.gameType === gameType) {
      room.sync({ game: snap, turnPlayerId: null, turnSeconds: null });
    } else {
      room.setGame(gameType);
      room.startGame({ game: snap, turnSeconds: null });
    }
  }

  // ===== State / Event listeners =====
  window.addEventListener("asbghm:online-state", (e) => {
    const s = e.detail;
    OG.state = s;
    OG.myId = (window.Online && window.Online.getPlayerId && window.Online.getPlayerId()) || OG.myId;
    OG.isHost = !!(s && s.hostId === OG.myId);
    if (!s) return;

    if (s.phase === "playing" && s.gameType && s.game) {
      if (s.gameType === "trivia") enterOrUpdateTrivia(s.game);
      else if (s.gameType === "feud") enterOrUpdateFeud(s.game);
      else if (s.gameType === "leaderboard") enterOrUpdateLb(s.game);
      else if (s.gameType === "impostor") enterOrUpdateImp(s.game);
    } else if (s.phase === "lobby" || s.phase === "ended") {
      if (OG.activeGame) {
        resetOGGameState();
        hideScreens(ALL_SCREENS);
        setHidden("hub-screen", false);
        setHidden("global-home-btn", true);
      }
    }
  });

  window.addEventListener("asbghm:online-event", (e) => {
    const ev = e.detail;
    if (!ev || ev.event !== "action") return;
    if (!OG.isHost) return;
    if (ev.from === OG.myId) return;
    const action = ev.action;
    const payload = ev.payload || {};
    if (OG.activeGame === "trivia") applyTriviaHostAction(action, payload, ev.from);
    else if (OG.activeGame === "feud") applyFeudHostAction(action, payload, ev.from);
    else if (OG.activeGame === "leaderboard") applyLbHostAction(action, payload, ev.from);
    else if (OG.activeGame === "impostor") applyImpHostAction(action, payload, ev.from);
  });

  window.addEventListener("asbghm:online-left", () => {
    const wasActive = OG.activeGame;
    resetOGGameState();
    if (wasActive) {
      hideScreens(ALL_SCREENS);
      setHidden("hub-screen", false);
      setHidden("global-home-btn", true);
    }
  });

  // ===== Save original local functions =====
  const orig = {
    openTriviaFlow: window.openTriviaFlow,
    openFeudFlow: window.openFeudFlow,
    openLeaderboardFlow: window.openLeaderboardFlow,
    openImpostorFlow: window.openImpostorFlow,
    startGameFromLobby: window.startGameFromLobby,
    startFeudGame: window.startFeudGame,
    startLeaderboardGame: window.startLeaderboardGame,
    startImpostorGame: window.startImpostorGame,
    goToHub: window.goToHub,
    openQuestion: window.openQuestion,
    revealAnswer: window.revealAnswer,
    award: window.award,
    closeQuestionModal: window.closeQuestionModal,
    checkFeudGuess: window.checkFeudGuess,
    addFeudStrike: window.addFeudStrike,
    nextFeudRound: window.nextFeudRound,
    submitLbGuess: window.submitLbGuess,
    passLbTurn: window.passLbTurn,
    revealImpRoleCard: window.revealImpRoleCard,
    hideAndNextImpRole: window.hideAndNextImpRole,
    nextImpPrompt: window.nextImpPrompt,
    nextImpTurn: window.nextImpTurn,
    goToImpVoting: window.goToImpVoting,
    submitImpGuess: window.submitImpGuess
  };

  // ===== Override open flows =====
  window.openTriviaFlow = function () {
    if (!inRoom()) return orig.openTriviaFlow();
    if (!isHostNow()) return alert("المضيف هو من يبدأ اللعبة");
    const names = getNames(OG.state);
    const a = og("team-a-input");
    const b = og("team-b-input");
    if (a) a.value = names.A;
    if (b) b.value = names.B;
    orig.openTriviaFlow();
  };

  window.openFeudFlow = function () {
    if (!inRoom()) return orig.openFeudFlow();
    if (!isHostNow()) return alert("المضيف هو من يبدأ اللعبة");
    const names = getNames(OG.state);
    const a = og("feud-team-a-input");
    const b = og("feud-team-b-input");
    if (a) a.value = names.A;
    if (b) b.value = names.B;
    orig.openFeudFlow();
  };

  window.openLeaderboardFlow = function () {
    if (!inRoom()) return orig.openLeaderboardFlow();
    if (!isHostNow()) return alert("المضيف هو من يبدأ اللعبة");
    const names = getNames(OG.state);
    const a = og("lb-player-a-input");
    const b = og("lb-player-b-input");
    if (a) a.value = names.A;
    if (b) b.value = names.B;
    orig.openLeaderboardFlow();
  };

  window.openImpostorFlow = function () {
    if (!inRoom()) return orig.openImpostorFlow();
    if (!isHostNow()) return alert("المضيف هو من يبدأ اللعبة");
    const names = getOrderedPlayers(OG.state).map((p) => p.name).join(", ");
    const inp = og("imp-player-names");
    if (inp) inp.value = names;
    const cnt = og("imp-player-count");
    if (cnt) cnt.value = String(Math.min(8, Math.max(3, getOrderedPlayers(OG.state).length)));
    orig.openImpostorFlow();
  };

  window.goToHub = function () {
    if (inRoom() && OG.activeGame) {
      if (!OG.isHost) return alert("المضيف فقط يمكنه إنهاء اللعبة");
      try { getRoom().endGame(); } catch {}
      resetOGGameState();
    } else {
      resetOGGameState();
    }
    orig.goToHub();
  };

  // ===== Trivia online =====
  function buildTriviaSnapshotHost() {
    return {
      categories: state.activeCategories,
      used: [...state.used],
      scores: { A: state.teamA.score, B: state.teamB.score },
      names: { A: state.teamA.name, B: state.teamB.name },
      current: state.current,
      help: { A: state.teamA.help, B: state.teamB.help },
      blockedTeam: state.blockedTeam || null,
      modal: null,
      gameOver: false,
      winnerText: null
    };
  }

  window.startGameFromLobby = function () {
    if (!inRoom()) return orig.startGameFromLobby();
    if (!isHostNow()) return;
    if (state.lobbyHelpA.length !== HELP_PER_TEAM || state.lobbyHelpB.length !== HELP_PER_TEAM) {
      return alert(`تأكد من اختيار ${HELP_PER_TEAM} وسائل مساعدة لكل فريق.`);
    }
    const names = getNames(OG.state);
    state.teamA.name = names.A;
    state.teamB.name = names.B;
    state.teamA.score = 0;
    state.teamB.score = 0;
    state.current = "A";
    state.blockedTeam = null;
    state.teamA.help = state.lobbyHelpA.map((id) => ({ id, used: false }));
    state.teamB.help = state.lobbyHelpB.map((id) => ({ id, used: false }));
    state.activeCategories = buildBoardCategories(
      QUESTIONS.filter((c) => state.selectedCategoryIds.has(c.id))
    );
    state.used.clear();

    const snap = buildTriviaSnapshotHost();
    OG.trivia = snap;
    OG.activeGame = "trivia";
    onlineStartOrSync("trivia", snap);
    enterOrUpdateTrivia(snap);
  };

  function enterOrUpdateTrivia(snap) {
    OG.activeGame = "trivia";
    OG.trivia = snap;
    hideScreens(ALL_SCREENS);
    setHidden("game-screen", false);
    setHidden("global-home-btn", false);
    renderOnlineTrivia(snap);
  }

  function renderOnlineTrivia(snap) {
    if (!snap) return;
    const names = snap.names || getNames(OG.state);
    const isA = snap.current === "A";

    og("team-a-label").textContent = names.A;
    og("team-b-label").textContent = names.B;
    og("team-a-score").textContent = snap.scores.A;
    og("team-b-score").textContent = snap.scores.B;
    og("team-a-card").classList.toggle("active", isA);
    og("team-b-card").classList.toggle("active", !isA);
    og("turn-indicator").textContent = "دور: " + (isA ? names.A : names.B);

    renderOnlineHelpPills("team-a-help-pills", snap.help.A, snap.blockedTeam === "A");
    renderOnlineHelpPills("team-b-help-pills", snap.help.B, snap.blockedTeam === "B");

    // Board
    const board = og("board");
    board.innerHTML = "";
    const usedSet = new Set(snap.used || []);
    (snap.categories || []).forEach((cat, catIndex) => {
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
      cat.questions.forEach((q, qIndex) => {
        const key = `${catIndex}-${qIndex}`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "q-btn";
        btn.dataset.key = key;
        btn.textContent = q.value;
        if (usedSet.has(key)) {
          btn.disabled = true;
          btn.textContent = "✓ " + q.value;
        }
        grid.appendChild(btn);
      });
      board.appendChild(card);
    });

    const modal = snap.modal;
    if (!modal) {
      setHidden("question-modal", true);
      clearOGTimer("trivia");
      if (snap.gameOver) {
        og("winner-text").textContent = snap.winnerText || "";
        setHidden("winner-modal", false);
        const again = og("play-again-same-btn");
        const newSetup = og("play-new-setup-btn");
        if (again) again.disabled = !OG.isHost;
        if (newSetup) newSetup.disabled = !OG.isHost;
      } else {
        setHidden("winner-modal", true);
      }
      return;
    }

    const category = snap.categories[modal.catIdx];
    const question = category.questions[modal.qIdx];
    setHidden("question-modal", false);
    og("question-modal").setAttribute("aria-hidden", "false");
    og("modal-category").textContent = `${category.icon} ${category.name}`;
    og("modal-value").textContent = `${question.value} نقطة`;
    og("question-text").textContent = question.q;
    og("answer-text").textContent = question.a;
    og("hint-text").textContent = question.hint || "لا يوجد تلميح.";

    setHidden("hint-box", !modal.hintVisible);
    setHidden("answer-box", !modal.revealed);

    const badgesEl = og("active-help-badges");
    badgesEl.innerHTML = "";
    (modal.badges || []).forEach((txt) => {
      const b = document.createElement("span");
      b.className = "active-badge";
      b.textContent = txt;
      badgesEl.appendChild(b);
    });

    // choices
    const choicesBox = og("choices-box");
    const choicesGrid = og("choices-grid");
    if (modal.choicesRendered) {
      choicesBox.classList.remove("hidden");
      choicesGrid.innerHTML = "";
      const opts = modal.choices || [];
      const letters = ["أ", "ب", "ج", "د"];
      opts.forEach((opt, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "choice-btn";
        btn.textContent = `${letters[idx]}) ${opt}`;
        if (modal.selectedChoice) {
          if (opt === question.a) btn.classList.add("correct");
          else if (opt === modal.selectedChoice) btn.classList.add("wrong");
          btn.disabled = true;
        } else if (myTeam() !== snap.current) {
          btn.disabled = true;
        }
        btn.addEventListener("click", () => sendOrApplyTrivia("choice", { opt }));
        choicesGrid.appendChild(btn);
      });
    } else {
      choicesBox.classList.add("hidden");
      choicesGrid.innerHTML = "";
    }

    // help buttons
    const helpContainer = og("modal-help-buttons");
    helpContainer.innerHTML = "";
    if (modal.blocked) {
      const note = document.createElement("span");
      note.style.color = "#b84a45";
      note.style.fontSize = "13px";
      note.style.fontWeight = "700";
      note.textContent = "🚫 محظور من استخدام وسائل المساعدة في هذا الدور!";
      helpContainer.appendChild(note);
    } else {
      const currentHelp = snap.help[snap.current] || [];
      currentHelp.forEach((item) => {
        const meta = getHelpMeta(item.id);
        if (!meta) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "help-action-btn";
        btn.disabled =
          item.used ||
          myTeam() !== snap.current ||
          modal.revealed ||
          (item.id === "multi" && modal.choicesRendered);
        const label = item.id === "multi" ? "اختيارات متعددة (Multi)" : meta.title;
        btn.textContent = `${meta.icon} ${label}${item.used ? " (مستخدمة)" : ""}`;
        btn.addEventListener("click", () => sendOrApplyTrivia("help", { helpId: item.id }));
        helpContainer.appendChild(btn);
      });
    }

    // buttons visibility
    const isMyTurn = myTeam() === snap.current;
    setHidden("reveal-btn", modal.revealed);
    setHidden("correct-btn", !modal.revealed);
    setHidden("wrong-btn", !modal.revealed);
    setHidden("close-btn", false);
    const revealBtn = og("reveal-btn");
    if (revealBtn) revealBtn.disabled = !isMyTurn;
    const correctBtn = og("correct-btn");
    const wrongBtn = og("wrong-btn");
    if (correctBtn) correctBtn.disabled = !isMyTurn;
    if (wrongBtn) wrongBtn.disabled = !isMyTurn;
    const closeBtn = og("close-btn");
    if (closeBtn) closeBtn.disabled = !isMyTurn;

    // timer
    const timerEl = og("timer");
    const updateTimer = () => {
      const m = OG.trivia && OG.trivia.modal;
      if (!m) {
        clearOGTimer("trivia");
        return;
      }
      if (m.revealed) {
        timerEl.textContent = "—";
        return;
      }
      const sec = Math.max(0, Math.ceil((m.deadline - Date.now()) / 1000));
      timerEl.textContent = sec;
      if (OG.isHost && Date.now() >= m.deadline) {
        m.revealed = true;
        pushTriviaSnapshot();
      }
    };
    clearOGTimer("trivia");
    updateTimer();
    OG.timers.trivia = setInterval(updateTimer, 500);
  }

  function renderOnlineHelpPills(containerId, helpArr, blocked) {
    const c = og(containerId);
    if (!c) return;
    c.innerHTML = "";
    (helpArr || []).forEach((item) => {
      const meta = getHelpMeta(item.id);
      const pill = document.createElement("span");
      pill.className = "help-pill";
      if (item.used) pill.classList.add("used");
      if (blocked && !item.used) {
        pill.classList.add("blocked");
        pill.textContent = `🚫 ${meta ? meta.icon : item.id}`;
      } else {
        pill.textContent = meta
          ? `${meta.icon} ${item.id === "multi" ? "Multi" : meta.title}`
          : item.id;
      }
      c.appendChild(pill);
    });
  }

  function sendOrApplyTrivia(action, payload) {
    if (!OG.isHost) {
      sendAction("trivia_" + action, payload || {});
      return;
    }
    applyTriviaHostAction(action, payload || {}, OG.myId);
    pushTriviaSnapshot();
  }

  function pushTriviaSnapshot() {
    if (!OG.isHost || !OG.trivia) return;
    const room = getRoom();
    if (room) room.sync({ game: OG.trivia, turnPlayerId: null, turnSeconds: null });
    renderOnlineTrivia(OG.trivia);
  }

  function applyTriviaHostAction(action, payload, actorId) {
    const snap = OG.trivia;
    if (!snap) return;
    const actorTeam = teamOf(actorId);
    const isSystem = actorId === "system";

    if (action === "pick") {
      if (snap.modal) return;
      if (actorTeam !== snap.current) return;
      const { catIdx, qIdx } = payload;
      if (catIdx == null || qIdx == null) return;
      const key = `${catIdx}-${qIdx}`;
      if ((snap.used || []).includes(key)) return;
      const blocked = snap.blockedTeam === snap.current;
      snap.modal = {
        catIdx,
        qIdx,
        revealed: false,
        choicesRendered: false,
        hintVisible: false,
        badges: [],
        multiplier: 1,
        pitActive: false,
        deadline: Date.now() + 45000,
        choices: null,
        selectedChoice: null,
        choiceCorrect: null,
        blocked
      };
      if (blocked) {
        snap.modal.badges.push("🚫 محظور من وسائل المساعدة");
        snap.blockedTeam = null;
      }
      return;
    }

    if (!snap.modal) return;

    if (action === "reveal") {
      if (!isSystem && actorTeam !== snap.current) return;
      snap.modal.revealed = true;
      return;
    }

    if (action === "close") {
      if (actorTeam !== snap.current) return;
      snap.modal = null;
      return;
    }

    if (action === "choice") {
      if (!snap.modal.choicesRendered) return;
      if (actorTeam !== snap.current) return;
      if (snap.modal.selectedChoice) return;
      const opt = payload.opt;
      const q = snap.categories[snap.modal.catIdx].questions[snap.modal.qIdx];
      snap.modal.selectedChoice = opt;
      snap.modal.choiceCorrect = opt === q.a;
      return;
    }

    if (action === "help") {
      if (actorTeam !== snap.current) return;
      if (snap.modal.revealed || snap.modal.blocked) return;
      const helpId = payload.helpId;
      const currentHelp = snap.help[snap.current] || [];
      const item = currentHelp.find((h) => h.id === helpId && !h.used);
      if (!item) return;
      if (helpId === "multi" && snap.modal.choicesRendered) return;
      item.used = true;
      const q = snap.categories[snap.modal.catIdx].questions[snap.modal.qIdx];

      if (helpId === "multi") {
        snap.modal.choicesRendered = true;
        snap.modal.choices = shuffleArray(q.options);
        snap.modal.badges.push("🔤 اختيارات متعددة (Multi)");
      } else if (helpId === "double") {
        snap.modal.multiplier = 2;
        snap.modal.badges.push("2x مضاعفة النقاط");
      } else if (helpId === "hint") {
        snap.modal.hintVisible = true;
        snap.modal.badges.push("💡 تلميح مفعّل");
      } else if (helpId === "time") {
        snap.modal.deadline += 20000;
        snap.modal.badges.push("📞 +20 ثانية");
      } else if (helpId === "block") {
        const opp = snap.current === "A" ? "B" : "A";
        snap.blockedTeam = opp;
        snap.modal.badges.push("🚫 حظر الخصم في دوره القادم");
      } else if (helpId === "pit") {
        snap.modal.pitActive = true;
        snap.modal.badges.push("🕳️ الحفرة (-200 عند الخطأ)");
      }
      return;
    }

    if (action === "award") {
      if (actorTeam !== snap.current) return;
      if (!snap.modal.revealed) return;
      const correct = !!payload.correct;
      const q = snap.categories[snap.modal.catIdx].questions[snap.modal.qIdx];
      const points = q.value;
      const key = `${snap.modal.catIdx}-${snap.modal.qIdx}`;
      const cur = snap.current;
      const opp = cur === "A" ? "B" : "A";

      if (correct) {
        snap.scores[cur] += points * (snap.modal.multiplier || 1);
      } else if (snap.modal.pitActive) {
        snap.scores[cur] = Math.max(0, snap.scores[cur] - 200);
        snap.scores[opp] += 200;
      }

      if (!snap.used.includes(key)) snap.used.push(key);
      try {
        // نسجّل السؤال كملعوب عند المضيف حتى لا يتكرر في الألعاب القادمة
        const doneCat = snap.categories[snap.modal.catIdx];
        const saved = loadSet(STORAGE_KEYS.triviaUsed);
        saved.add(triviaKey(doneCat, q));
        saveSet(STORAGE_KEYS.triviaUsed, saved);
      } catch (e) {}
      snap.modal = null;
      snap.current = opp;

      const total = snap.categories.reduce((sum, c) => sum + c.questions.length, 0);
      if (snap.used.length >= total) {
        snap.gameOver = true;
        const a = snap.scores.A;
        const b = snap.scores.B;
        if (a > b) snap.winnerText = `فاز ${snap.names.A} بنتيجة ${a} مقابل ${b}`;
        else if (b > a) snap.winnerText = `فاز ${snap.names.B} بنتيجة ${b} مقابل ${a}`;
        else snap.winnerText = `تعادل الفريقان بنتيجة ${a} - ${b}`;
      }
      return;
    }
  }

  window.openQuestion = function (catIdx, qIdx) {
    if (OG.activeGame === "trivia") {
      const snap = OG.trivia;
      if (!snap || snap.modal) return;
      if (myTeam() !== snap.current) return;
      sendOrApplyTrivia("pick", { catIdx, qIdx });
      return;
    }
    return orig.openQuestion(catIdx, qIdx);
  };

  window.revealAnswer = function () {
    if (OG.activeGame === "trivia") {
      const snap = OG.trivia;
      if (!snap || !snap.modal) return;
      if (myTeam() !== snap.current) return;
      sendOrApplyTrivia("reveal", {});
      return;
    }
    return orig.revealAnswer();
  };

  window.award = function (isCorrect) {
    if (OG.activeGame === "trivia") {
      const snap = OG.trivia;
      if (!snap || !snap.modal) return;
      if (myTeam() !== snap.current) return;
      sendOrApplyTrivia("award", { correct: !!isCorrect });
      return;
    }
    return orig.award(isCorrect);
  };

  window.closeQuestionModal = function () {
    if (OG.activeGame === "trivia") {
      sendOrApplyTrivia("close", {});
      return;
    }
    return orig.closeQuestionModal();
  };

  // ===== Family Feud online =====
  window.startFeudGame = function () {
    if (!inRoom()) return orig.startFeudGame();
    if (!isHostNow()) return;
    const names = getNames(OG.state);
    const rounds = shuffleArray(FEUD_QUESTIONS).slice(0, FEUD_ROUNDS_COUNT);
    OG.feudRounds = rounds;
    const q = rounds[0];
    const snap = {
      names,
      scores: { A: 0, B: 0 },
      roundIndex: 0,
      totalRounds: rounds.length,
      question: q,
      revealed: q.answers.map(() => false),
      bank: 0,
      strikes: 0,
      stealMode: false,
      stealTeam: null,
      normalTeam: null,
      roundOver: false,
      activeTeam: "A",
      startingTeam: "A",
      bannerText: "",
      finalText: null
    };
    OG.feud = snap;
    OG.activeGame = "feud";
    onlineStartOrSync("feud", snap);
    enterOrUpdateFeud(snap);
  };

  function enterOrUpdateFeud(snap) {
    OG.activeGame = "feud";
    OG.feud = snap;
    hideScreens(ALL_SCREENS);
    setHidden("feud-screen", false);
    setHidden("feud-setup", true);
    setHidden("feud-game", false);
    setHidden("global-home-btn", false);
    renderOnlineFeud(snap);
  }

  function renderOnlineFeud(snap) {
    if (!snap) return;
    const names = snap.names || getNames(OG.state);
    og("feud-team-a-label").textContent = names.A;
    og("feud-team-b-label").textContent = names.B;
    og("feud-team-a-score").textContent = snap.scores.A;
    og("feud-team-b-score").textContent = snap.scores.B;

    const activeTeam = snap.activeTeam;
    og("feud-team-a-card").classList.toggle("active", activeTeam === "A");
    og("feud-team-b-card").classList.toggle("active", activeTeam === "B");
    const activeName = activeTeam === "A" ? names.A : names.B;
    og("feud-turn-indicator").textContent =
      snap.roundOver ? "انتهت الجولة" : (snap.stealMode ? "سرقة: " : "دور: ") + activeName;

    og("feud-round-badge").textContent = `الجولة ${snap.roundIndex + 1} من ${snap.totalRounds}`;
    og("feud-bank-badge").textContent = `نقاط الجولة: ${snap.bank}`;

    const strikesEl = og("feud-strikes");
    strikesEl.innerHTML = "";
    for (let i = 0; i < 3; i++) {
      const m = document.createElement("span");
      m.className = "strike-mark" + (i < snap.strikes ? " active" : "");
      m.textContent = "✖";
      strikesEl.appendChild(m);
    }

    og("feud-question").textContent = snap.question.question;

    const board = og("feud-answers-board");
    board.innerHTML = "";
    snap.question.answers.forEach((ans, idx) => {
      const revealed = !!snap.revealed[idx];
      const slot = document.createElement("div");
      slot.className = "feud-answer-slot" + (revealed ? " revealed" : "");
      if (revealed) {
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
      }
      board.appendChild(slot);
    });

    const banner = og("feud-steal-banner");
    if (snap.bannerText) {
      banner.textContent = snap.bannerText;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
      banner.textContent = "";
    }

    const myT = myTeam();
    const canAct = !snap.roundOver && myT === snap.activeTeam;
    const guessInput = og("feud-guess-input");
    const guessBtn = og("feud-guess-btn");
    const strikeBtn = og("feud-strike-btn");
    if (guessInput) guessInput.disabled = !canAct;
    if (guessBtn) guessBtn.disabled = !canAct;
    if (strikeBtn) strikeBtn.disabled = !canAct;

    const nextBtn = og("feud-next-round-btn");
    if (nextBtn) {
      if (snap.roundOver) {
        nextBtn.classList.remove("hidden");
        nextBtn.disabled = !OG.isHost;
        nextBtn.textContent = snap.finalText
          ? "انتهت اللعبة"
          : (snap.roundIndex + 1 >= snap.totalRounds ? "عرض النتيجة النهائية" : "الجولة التالية");
      } else {
        nextBtn.classList.add("hidden");
      }
    }
  }

  function pushFeudSnapshot() {
    if (!OG.isHost || !OG.feud) return;
    const room = getRoom();
    if (room) room.sync({ game: OG.feud, turnPlayerId: null, turnSeconds: null });
    renderOnlineFeud(OG.feud);
  }

  function applyFeudHostAction(action, payload, actorId) {
    const snap = OG.feud;
    if (!snap) return;
    const actorTeam = teamOf(actorId);
    if (snap.roundOver && action !== "next") return;
    if (action !== "next" && actorTeam !== snap.activeTeam) return;

    if (action === "guess") {
      const raw = String(payload.text || "").trim();
      if (!raw) return;
      const guessNorm = normalizeFeudText(raw);
      let foundIndex = -1;
      snap.question.answers.forEach((ans, idx) => {
        if (snap.revealed[idx]) return;
        const targets = [ans.text, ...(ans.accept || [])].map(normalizeFeudText);
        if (targets.includes(guessNorm)) foundIndex = idx;
      });
      if (foundIndex !== -1) feudReveal(foundIndex);
      else feudStrike();
      return;
    }

    if (action === "strike") {
      feudStrike();
      return;
    }

    if (action === "reveal") {
      const idx = payload.idx;
      if (idx != null && !snap.revealed[idx]) feudReveal(idx);
      return;
    }

    if (action === "next") {
      hostNextFeudRoundInternal();
    }
  }

  function feudReveal(idx) {
    const snap = OG.feud;
    if (snap.revealed[idx]) return;
    snap.revealed[idx] = true;
    snap.bank += snap.question.answers[idx].points;

    if (snap.stealMode) {
      feudFinishRound(snap.stealTeam);
      return;
    }
    if (snap.revealed.every(Boolean)) {
      feudFinishRound(snap.activeTeam);
    }
  }

  function feudStrike() {
    const snap = OG.feud;
    if (snap.stealMode) {
      feudFinishRound(snap.normalTeam);
      return;
    }
    snap.strikes++;
    if (snap.strikes >= 3) {
      snap.stealMode = true;
      snap.normalTeam = snap.activeTeam;
      snap.stealTeam = snap.activeTeam === "A" ? "B" : "A";
      snap.activeTeam = snap.stealTeam;
      const stealName = snap.names[snap.stealTeam];
      snap.bannerText = `3 أخطاء! فرصة سرقة لـ ${stealName} — محاولة واحدة لسرقة ${snap.bank} نقطة.`;
    }
  }

  function feudFinishRound(winnerTeamKey) {
    const snap = OG.feud;
    if (snap.roundOver) return;
    snap.roundOver = true;
    snap.scores[winnerTeamKey] += snap.bank;
    const winnerName = snap.names[winnerTeamKey];
    snap.bannerText = `انتهت الجولة: حصل ${winnerName} على ${snap.bank} نقطة.`;
  }

  function hostNextFeudRoundInternal() {
    const snap = OG.feud;
    if (!snap || !snap.roundOver) return;
    if (snap.finalText) return;

    if (snap.roundIndex + 1 >= snap.totalRounds) {
      const a = snap.scores.A;
      const b = snap.scores.B;
      let text = "";
      if (a > b) text = `فاز ${snap.names.A} بنتيجة ${a} مقابل ${b}`;
      else if (b > a) text = `فاز ${snap.names.B} بنتيجة ${b} مقابل ${a}`;
      else text = `تعادل الفريقان بنتيجة ${a} - ${b}`;
      snap.finalText = text;
      snap.bannerText = `انتهت اللعبة — ${text}`;
      pushFeudSnapshot();
      return;
    }

    snap.roundIndex++;
    snap.startingTeam = snap.startingTeam === "A" ? "B" : "A";
    const q = OG.feudRounds[snap.roundIndex];
    snap.question = q;
    snap.revealed = q.answers.map(() => false);
    snap.bank = 0;
    snap.strikes = 0;
    snap.stealMode = false;
    snap.stealTeam = null;
    snap.normalTeam = null;
    snap.roundOver = false;
    snap.activeTeam = snap.startingTeam;
    snap.bannerText = "";
    snap.finalText = null;
    pushFeudSnapshot();
  }

  window.checkFeudGuess = function () {
    if (OG.activeGame === "feud") {
      const snap = OG.feud;
      if (!snap || snap.roundOver) return;
      if (myTeam() !== snap.activeTeam) return;
      const input = og("feud-guess-input");
      const raw = input ? input.value.trim() : "";
      if (!raw) return;
      if (input) input.value = "";
      if (OG.isHost) {
        applyFeudHostAction("guess", { text: raw }, OG.myId);
        pushFeudSnapshot();
      } else {
        sendAction("feud_guess", { text: raw });
      }
      return;
    }
    return orig.checkFeudGuess();
  };

  window.addFeudStrike = function () {
    if (OG.activeGame === "feud") {
      const snap = OG.feud;
      if (!snap || snap.roundOver) return;
      if (myTeam() !== snap.activeTeam) return;
      if (OG.isHost) {
        applyFeudHostAction("strike", {}, OG.myId);
        pushFeudSnapshot();
      } else {
        sendAction("feud_strike", {});
      }
      return;
    }
    return orig.addFeudStrike();
  };

  window.nextFeudRound = function () {
    if (OG.activeGame === "feud") {
      if (!OG.isHost) return;
      hostNextFeudRoundInternal();
      return;
    }
    return orig.nextFeudRound();
  };

  // ===== Leaderboard online =====
  window.startLeaderboardGame = function () {
    if (!inRoom()) return orig.startLeaderboardGame();
    if (!isHostNow()) return;
    const names = getNames(OG.state);
    const turns = parseInt(og("lb-turns-select").value, 10) || 5;
    const topicId = og("lb-topic-select").value;
    const prompt = resolveLbPrompt(topicId);
    markLbPromptUsed(prompt.id);
    OG.lbPrompt = prompt;

    const snap = {
      promptId: prompt.id,
      title: prompt.title,
      prompt: prompt.prompt,
      hint: prompt.hint || "",
      names,
      scores: { A: 0, B: 0 },
      guessesLeft: { A: turns, B: turns },
      current: "A",
      discovered: [],
      usedIndexes: [],
      feedback: null,
      lastPointsText: "آخر نقاط: —",
      turnDeadline: Date.now() + LB_TURN_TIME * 1000,
      gameOver: false,
      resultText: null
    };
    OG.lb = snap;
    OG.activeGame = "leaderboard";
    onlineStartOrSync("leaderboard", snap);
    enterOrUpdateLb(snap);
  };

  function enterOrUpdateLb(snap) {
    OG.activeGame = "leaderboard";
    OG.lb = snap;
    hideScreens(ALL_SCREENS);
    setHidden("leaderboard-screen", false);
    setHidden("lb-setup", true);
    setHidden("lb-game", false);
    setHidden("global-home-btn", false);
    renderOnlineLb(snap);
    ensureLbTimer();
  }

  function renderOnlineLb(snap) {
    if (!snap) return;
    const names = snap.names || getNames(OG.state);
    og("lb-player-a-label").textContent = names.A;
    og("lb-player-b-label").textContent = names.B;
    og("lb-player-a-score").textContent = snap.scores.A;
    og("lb-player-b-score").textContent = snap.scores.B;

    const isA = snap.current === "A";
    og("lb-player-a-card").classList.toggle("active", isA && !snap.gameOver);
    og("lb-player-b-card").classList.toggle("active", !isA && !snap.gameOver);
    og("lb-turn-indicator").textContent = snap.gameOver
      ? "انتهى التحدي"
      : "دور: " + (isA ? names.A : names.B);

    og("lb-turns-left-badge").textContent =
      `متبقي ${names.A}: ${snap.guessesLeft.A} | ${names.B}: ${snap.guessesLeft.B}`;
    og("lb-found-count").textContent = `الإجابات المكتشفة: ${snap.discovered.length}`;
    og("lb-topic-badge").textContent = snap.title;
    og("lb-prompt-title").textContent = snap.prompt;
    og("lb-topic-hint").textContent = snap.hint || "";
    og("lb-last-points").textContent = snap.lastPointsText || "آخر نقاط: —";

    const fb = og("lb-feedback");
    if (snap.feedback) {
      fb.textContent = snap.feedback.text;
      fb.className = "lb-feedback " + snap.feedback.type;
      fb.classList.remove("hidden");
    } else {
      fb.classList.add("hidden");
    }

    const list = og("lb-discovered-list");
    list.innerHTML = "";
    const sorted = [...snap.discovered].sort((a, b) => b.points - a.points);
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
      list.appendChild(el);
    });

    const myT = myTeam();
    const canAct = !snap.gameOver && myT === snap.current;
    const inp = og("lb-guess-input");
    const btn = og("lb-guess-btn");
    const pass = og("lb-pass-btn");
    if (inp) inp.disabled = !canAct;
    if (btn) btn.disabled = !canAct;
    if (pass) pass.disabled = !canAct;

    const nextBtn = og("lb-next-round-btn");
    if (nextBtn) nextBtn.classList.add("hidden");
    const resetBtn = og("lb-reset-btn");
    if (resetBtn) resetBtn.classList.add("hidden");

    updateLbTimerDisplay(snap);
  }

  function updateLbTimerDisplay(snap) {
    const el = og("lb-timer");
    if (!el) return;
    if (!snap || snap.gameOver || !snap.turnDeadline) {
      el.textContent = "—";
      return;
    }
    const sec = Math.max(0, Math.ceil((snap.turnDeadline - Date.now()) / 1000));
    el.textContent = sec;
  }

  function ensureLbTimer() {
    clearOGTimer("lb");
    OG.timers.lb = setInterval(() => {
      const snap = OG.lb;
      if (!snap) return;
      updateLbTimerDisplay(snap);
      if (OG.isHost && !snap.gameOver && snap.turnDeadline && Date.now() >= snap.turnDeadline) {
        applyLbHostAction("timeout", {}, "system");
        pushLbSnapshot();
      }
    }, 500);
  }

  function pushLbSnapshot() {
    if (!OG.isHost || !OG.lb) return;
    const room = getRoom();
    if (room) room.sync({ game: OG.lb, turnPlayerId: null, turnSeconds: null });
    renderOnlineLb(OG.lb);
  }

  function lbAdvanceHost(actorTeam) {
    const snap = OG.lb;
    snap.guessesLeft[actorTeam] = Math.max(0, snap.guessesLeft[actorTeam] - 1);
    if (snap.guessesLeft.A <= 0 && snap.guessesLeft.B <= 0) {
      lbFinishHost();
      return;
    }
    let next = actorTeam === "A" ? "B" : "A";
    if (snap.guessesLeft[next] <= 0) {
      const other = next === "A" ? "B" : "A";
      if (snap.guessesLeft[other] > 0) next = other;
      else {
        lbFinishHost();
        return;
      }
    }
    snap.current = next;
    snap.turnDeadline = Date.now() + LB_TURN_TIME * 1000;
  }

  function lbFinishHost() {
    const snap = OG.lb;
    snap.gameOver = true;
    snap.turnDeadline = null;
    const a = snap.scores.A;
    const b = snap.scores.B;
    let text = "";
    if (a > b) text = `🏆 فاز ${snap.names.A} بنتيجة ${a} مقابل ${b}!`;
    else if (b > a) text = `🏆 فاز ${snap.names.B} بنتيجة ${b} مقابل ${a}!`;
    else text = `🤝 تعادل اللاعبان بنتيجة ${a} - ${b}!`;
    snap.resultText = text;
    snap.feedback = { text, type: a === b ? "info" : "success" };
  }

  function applyLbHostAction(action, payload, actorId) {
    const snap = OG.lb;
    if (!snap || snap.gameOver) return;
    const actorTeam = teamOf(actorId);
    const isSystem = actorId === "system";

    if (action === "guess") {
      if (!isSystem && actorTeam !== snap.current) return;
      const raw = String(payload.text || "").trim();
      if (!raw) return;
      const norm = normalizeLbText(raw);
      const prompt = OG.lbPrompt;
      let foundIndex = -1;
      for (let i = 0; i < prompt.answers.length; i++) {
        if (snap.usedIndexes.includes(i)) continue;
        const ans = prompt.answers[i];
        const targets = [ans.name, ...(ans.aliases || [])].map(normalizeLbText);
        if (targets.includes(norm)) {
          foundIndex = i;
          break;
        }
      }
      if (foundIndex === -1) {
        snap.feedback = { text: `❌ «${raw}» غير مدرجة أو غير صحيحة.`, type: "error" };
      } else {
        const ans = prompt.answers[foundIndex];
        snap.usedIndexes.push(foundIndex);
        snap.scores[actorTeam] += ans.points;
        snap.discovered.push({
          name: ans.name,
          points: ans.points,
          tier: ans.tier,
          by: snap.names[actorTeam]
        });
        snap.feedback = {
          text: `✅ إجابة صحيحة: ${ans.name} — ${ans.tier} (+${ans.points} نقطة)!`,
          type: "success"
        };
        snap.lastPointsText = `آخر نقاط: +${ans.points} (${ans.tier})`;
      }
      lbAdvanceHost(actorTeam);
      return;
    }

    if (action === "pass") {
      if (actorTeam !== snap.current) return;
      snap.feedback = { text: "⏭️ تم تخطي الدور.", type: "info" };
      lbAdvanceHost(actorTeam);
      return;
    }

    if (action === "timeout") {
      snap.feedback = { text: "⏰ انتهى الوقت! ينتقل الدور للاعب الآخر.", type: "info" };
      lbAdvanceHost(snap.current);
      return;
    }
  }

  window.submitLbGuess = function () {
    if (OG.activeGame === "leaderboard") {
      const snap = OG.lb;
      if (!snap || snap.gameOver) return;
      if (myTeam() !== snap.current) return;
      const input = og("lb-guess-input");
      const raw = input ? input.value.trim() : "";
      if (!raw) return;
      if (input) input.value = "";
      if (OG.isHost) {
        applyLbHostAction("guess", { text: raw }, OG.myId);
        pushLbSnapshot();
      } else {
        sendAction("lb_guess", { text: raw });
      }
      return;
    }
    return orig.submitLbGuess();
  };

  window.passLbTurn = function () {
    if (OG.activeGame === "leaderboard") {
      const snap = OG.lb;
      if (!snap || snap.gameOver) return;
      if (myTeam() !== snap.current) return;
      if (OG.isHost) {
        applyLbHostAction("pass", {}, OG.myId);
        pushLbSnapshot();
      } else {
        sendAction("lb_pass", {});
      }
      return;
    }
    return orig.passLbTurn();
  };

  // ===== Impostor online =====
  function buildImpSnapshot(players, impCount) {
    const pair = IMPOSTOR_PAIRS[Math.floor(Math.random() * IMPOSTOR_PAIRS.length)];
    const ids = players.map((p) => p.id);
    const shuffled = shuffleArray(ids);
    const impSet = new Set(shuffled.slice(0, impCount));
    const roles = {};
    players.forEach((p) => {
      const isImp = impSet.has(p.id);
      roles[p.id] = {
        word: isImp ? pair.impostor : pair.civilian,
        isImpostor: isImp
      };
    });
    const snap = {
      phase: "roles",
      players: players.map((p, i) => ({
        id: p.id,
        name: p.name,
        avatar: IMP_AVATARS[i % IMP_AVATARS.length],
        connected: true
      })),
      pair,
      roles,
      ready: [],
      askerIndex: 0,
      answererIndex: 1 % players.length,
      roundNum: 1,
      promptIndex: 0,
      promptSuggestions: IMPOSTOR_PROMPTS,
      votes: {},
      suspectId: null,
      guessCorrect: false,
      result: null
    };
    return snap;
  }

  window.startImpostorGame = function () {
    if (!inRoom()) return orig.startImpostorGame();
    if (!isHostNow()) return;

    if (OG.activeGame === "impostor" && OG.imp && OG.imp.phase === "result") {
      const players = OG.imp.players;
      OG.imp = buildImpSnapshot(players, OG.impCount);
      OG.impRevealed = false;
      const room = getRoom();
      if (room) room.sync({ game: OG.imp, turnPlayerId: null, turnSeconds: null });
      renderOnlineImp(OG.imp);
      return;
    }

    const ordered = getOrderedPlayers(OG.state);
    if (ordered.length < 2) return alert("تحتاج لاعبين على الأقل");
    let impCount = parseInt(og("imp-impostor-count").value, 10) || 1;
    if (ordered.length < 5) impCount = 1;
    if (impCount >= ordered.length - 1) impCount = 1;
    OG.impCount = impCount;
    OG.imp = buildImpSnapshot(ordered, impCount);
    OG.impRevealed = false;
    OG.activeGame = "impostor";
    onlineStartOrSync("impostor", OG.imp);
    enterOrUpdateImp(OG.imp);
  };

  function enterOrUpdateImp(snap) {
    OG.activeGame = "impostor";
    OG.imp = snap;
    hideScreens(ALL_SCREENS);
    setHidden("impostor-screen", false);
    setHidden("global-home-btn", false);
    renderOnlineImp(snap);
  }

  function renderOnlineImp(snap) {
    if (!snap) return;
    const phase = snap.phase;
    if (phase === "roles" && OG.lastImpPhase !== "roles") OG.impRevealed = false;
    OG.lastImpPhase = phase;

    setHidden("imp-setup", true);
    setHidden("imp-roles", true);
    setHidden("imp-discussion", true);
    setHidden("imp-voting", true);
    setHidden("imp-guess", true);
    setHidden("imp-result", true);

    const me = snap.players.find((p) => p.id === OG.myId);
    const myRole = snap.roles ? snap.roles[OG.myId] : null;

    if (phase === "roles") {
      setHidden("imp-roles", false);
      og("imp-current-player-name").textContent = (me && me.name) || "أنت";
      og("imp-card-category").textContent = snap.pair.category;
      og("imp-card-word").textContent = (myRole && myRole.word) || "—";
      setHidden("imp-card-closed", OG.impRevealed);
      setHidden("imp-card-open", !OG.impRevealed);
      const ready = (snap.ready || []).includes(OG.myId);
      const hideBtn = og("imp-hide-card-btn");
      if (hideBtn) {
        hideBtn.textContent = ready ? "تم الاستعداد ✓" : "تم، فهمت";
        hideBtn.disabled = ready;
      }
      const revealBtn = og("imp-reveal-card-btn");
      if (revealBtn) revealBtn.disabled = ready;
      return;
    }

    if (phase === "discussion") {
      setHidden("imp-discussion", false);
      renderOnlineImpTable(snap);
      const qs = snap.promptSuggestions || [];
      og("imp-suggested-question").textContent = qs[snap.promptIndex % qs.length] || "—";
      og("imp-round-label").textContent = `السؤال ${snap.roundNum}`;
      const voteBtn = og("imp-go-vote-btn");
      if (voteBtn) voteBtn.disabled = !OG.isHost;
      return;
    }

    if (phase === "voting") {
      setHidden("imp-voting", false);
      const voted = snap.votes && snap.votes[OG.myId];
      og("imp-voter-prompt").textContent = voted
        ? "تم تسجيل تصويتك ✓ بانتظار باقي اللاعبين..."
        : `صوّت يا ${(me && me.name) || ""}: اختر من تشك أنه خارج الدائرة:`;
      const grid = og("imp-vote-grid");
      grid.innerHTML = "";
      snap.players.forEach((p) => {
        if (p.id === OG.myId) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "imp-vote-btn";
        btn.innerHTML = `<span>${p.avatar}</span> <strong>${p.name}</strong>`;
        btn.disabled = !!voted;
        btn.addEventListener("click", () => sendOrApplyImpVote(p.id));
        grid.appendChild(btn);
      });
      return;
    }

    if (phase === "guess") {
      setHidden("imp-guess", false);
      const suspect = snap.players.find((p) => p.id === snap.suspectId);
      const isSuspect = snap.suspectId === OG.myId;
      og("imp-guess-title").textContent = `المشتبه به: ${suspect ? suspect.name : "—"}`;
      og("imp-guess-subtitle").textContent = isSuspect
        ? "أنت المشتبه به! خمّن الكلمة الأصلية لإنقاذ نفسك."
        : "بانتظار تخمين المشتبه به...";
      const inp = og("imp-guess-input");
      const sub = og("imp-guess-submit-btn");
      const skip = og("imp-guess-skip-btn");
      if (inp) { inp.disabled = !isSuspect; inp.value = ""; }
      if (sub) sub.disabled = !isSuspect;
      if (skip) skip.disabled = !isSuspect;
      return;
    }

    if (phase === "result") {
      setHidden("imp-result", false);
      const r = snap.result || {};
      og("imp-result-title").textContent = r.civiliansWin
        ? "🎉 فاز المواطنون! تم كشف الجاسوس"
        : "🕵️ فاز الجاسوس / الجواسيس!";
      og("imp-result-body").innerHTML = `
        <div class="imp-result-cards">
          <div class="imp-res-card civilian">
            <span>الكلمة الأصلية (المواطنون)</span>
            <strong>${r.civilian || snap.pair.civilian}</strong>
          </div>
          <div class="imp-res-card impostor">
            <span>الكلمة المزيفة (الجاسوس)</span>
            <strong>${r.impostor || snap.pair.impostor}</strong>
          </div>
        </div>
        <p class="imp-res-line">الجاسوس كان: <strong>${r.impNames || ""}</strong></p>
        <p class="imp-res-line">المصوّت عليه: <strong>${r.suspectName || ""}</strong> ${r.suspectIsImpostor ? "(جاسوس)" : "(بريء)"} — ${r.guessCorrect ? "نجح في تخمين الكلمة!" : "لم ينجح في التخمين"}</p>
      `;
      const again = og("imp-play-again-btn");
      if (again) again.disabled = !OG.isHost;
      return;
    }
  }

  function renderOnlineImpTable(snap) {
    const ring = og("imp-table-ring");
    ring.innerHTML = "";
    const players = snap.players || [];
    const n = players.length || 1;
    const asker = players[snap.askerIndex];
    const answerer = players[snap.answererIndex];
    og("imp-asker-display").textContent = asker ? asker.name : "—";
    og("imp-answerer-display").textContent = answerer ? answerer.name : "—";

    players.forEach((p, idx) => {
      const angle = (-90 + (360 / n) * idx) * (Math.PI / 180);
      const x = 50 + Math.cos(angle) * 42;
      const y = 50 + Math.sin(angle) * 38;
      const el = document.createElement("div");
      el.className = "imp-avatar-seat";
      el.style.left = `${x}%`;
      el.style.top = `${y}%`;
      let roleTag = "";
      if (idx === snap.askerIndex) roleTag = "يسأل الحين";
      else if (idx === snap.answererIndex) roleTag = "يجاوب";
      el.innerHTML = `
        <div class="imp-avatar-bubble">${idx === snap.askerIndex ? "؟" : "💬"}</div>
        <div class="imp-avatar-frame ${idx === snap.askerIndex ? "asking" : ""}">
          <span>${p.avatar}</span>
        </div>
        <div class="imp-avatar-name">${p.name}</div>
        ${roleTag ? `<div class="imp-avatar-role">${roleTag}</div>` : ""}
      `;
      ring.appendChild(el);
    });
  }

  function pushImpSnapshot() {
    if (!OG.isHost || !OG.imp) return;
    const room = getRoom();
    if (room) room.sync({ game: OG.imp, turnPlayerId: null, turnSeconds: null });
    renderOnlineImp(OG.imp);
  }

  function sendOrApplyImpVote(suspectId) {
    if (OG.isHost) {
      applyImpHostAction("vote", { suspectId }, OG.myId);
      pushImpSnapshot();
    } else {
      sendAction("imp_vote", { suspectId });
    }
  }

  function finalizeImpResult(guessCorrect) {
    const snap = OG.imp;
    const suspectId = snap.suspectId;
    const suspect = snap.players.find((p) => p.id === suspectId);
    const impostors = snap.players.filter((p) => snap.roles[p.id]?.isImpostor);
    const impNames = impostors.map((p) => p.name).join(" و ");
    const suspectIsImpostor = !!snap.roles[suspectId]?.isImpostor;
    let civiliansWin = false;
    if (suspectIsImpostor && !guessCorrect) civiliansWin = true;

    snap.result = {
      civiliansWin,
      suspectId,
      suspectName: suspect ? suspect.name : "",
      suspectIsImpostor,
      impNames,
      guessCorrect,
      civilian: snap.pair.civilian,
      impostor: snap.pair.impostor,
      category: snap.pair.category
    };
    snap.phase = "result";
  }

  function applyImpHostAction(action, payload, actorId) {
    const snap = OG.imp;
    if (!snap) return;

    if (action === "ready") {
      if (snap.phase !== "roles") return;
      if (!snap.ready.includes(actorId)) snap.ready.push(actorId);
      if (snap.ready.length >= snap.players.length) {
        snap.phase = "discussion";
        snap.askerIndex = 0;
        snap.answererIndex = 1 % snap.players.length;
        snap.roundNum = 1;
        snap.promptIndex = 0;
      }
      return;
    }

    if (action === "next_prompt") {
      if (snap.phase !== "discussion") return;
      snap.promptIndex = (snap.promptIndex + 1) % snap.promptSuggestions.length;
      return;
    }

    if (action === "next_turn") {
      if (snap.phase !== "discussion") return;
      const n = snap.players.length;
      snap.answererIndex = (snap.askerIndex + 1) % n;
      snap.askerIndex = snap.answererIndex;
      snap.answererIndex = (snap.askerIndex + 1) % n;
      snap.roundNum++;
      return;
    }

    if (action === "go_vote") {
      if (snap.phase !== "discussion") return;
      snap.phase = "voting";
      snap.votes = {};
      return;
    }

    if (action === "vote") {
      if (snap.phase !== "voting") return;
      if (snap.votes[actorId]) return;
      const suspectId = payload.suspectId;
      if (!suspectId || suspectId === actorId) return;
      if (!snap.players.some((p) => p.id === suspectId)) return;
      snap.votes[actorId] = suspectId;
      const voterCount = Object.keys(snap.votes).length;
      if (voterCount >= snap.players.length) {
        const counts = {};
        Object.values(snap.votes).forEach((id) => {
          counts[id] = (counts[id] || 0) + 1;
        });
        let max = -1;
        let top = [];
        Object.entries(counts).forEach(([id, c]) => {
          if (c > max) { max = c; top = [id]; }
          else if (c === max) top.push(id);
        });
        const suspect = top[Math.floor(Math.random() * top.length)];
        snap.suspectId = suspect;
        if (snap.roles[suspect]?.isImpostor) {
          snap.phase = "guess";
        } else {
          finalizeImpResult(false);
        }
      }
      return;
    }

    if (action === "guess") {
      if (snap.phase !== "guess") return;
      if (actorId !== snap.suspectId) return;
      const raw = payload.skip ? "" : String(payload.text || "").trim();
      let correct = false;
      if (raw) {
        const norm = normalizeLbText(raw);
        const target = normalizeLbText(snap.pair.civilian);
        correct = norm === target || target.includes(norm) || norm.includes(target);
      }
      snap.guessCorrect = correct;
      finalizeImpResult(correct);
      return;
    }
  }

  window.revealImpRoleCard = function () {
    if (OG.activeGame === "impostor") {
      OG.impRevealed = true;
      renderOnlineImp(OG.imp);
      return;
    }
    return orig.revealImpRoleCard();
  };

  window.hideAndNextImpRole = function () {
    if (OG.activeGame === "impostor") {
      if (OG.isHost) {
        applyImpHostAction("ready", {}, OG.myId);
        pushImpSnapshot();
      } else {
        sendAction("imp_ready", {});
      }
      return;
    }
    return orig.hideAndNextImpRole();
  };

  window.nextImpPrompt = function () {
    if (OG.activeGame === "impostor") {
      if (OG.isHost) {
        applyImpHostAction("next_prompt", {}, OG.myId);
        pushImpSnapshot();
      } else {
        sendAction("imp_next_prompt", {});
      }
      return;
    }
    return orig.nextImpPrompt();
  };

  window.nextImpTurn = function () {
    if (OG.activeGame === "impostor") {
      if (OG.isHost) {
        applyImpHostAction("next_turn", {}, OG.myId);
        pushImpSnapshot();
      } else {
        sendAction("imp_next_turn", {});
      }
      return;
    }
    return orig.nextImpTurn();
  };

  window.goToImpVoting = function () {
    if (OG.activeGame === "impostor") {
      if (!OG.isHost) return alert("المضيف يبدأ التصويت");
      applyImpHostAction("go_vote", {}, OG.myId);
      pushImpSnapshot();
      return;
    }
    return orig.goToImpVoting();
  };

  window.submitImpGuess = function (skip = false) {
    if (OG.activeGame === "impostor") {
      const snap = OG.imp;
      if (!snap || snap.phase !== "guess") return;
      if (OG.myId !== snap.suspectId) return;
      const input = og("imp-guess-input");
      const raw = skip ? "" : (input ? input.value.trim() : "");
      if (input) input.value = "";
      if (OG.isHost) {
        applyImpHostAction("guess", { text: raw, skip }, OG.myId);
        pushImpSnapshot();
      } else {
        sendAction("imp_guess", { text: raw, skip });
      }
      return;
    }
    return orig.submitImpGuess(skip);
  };
})();