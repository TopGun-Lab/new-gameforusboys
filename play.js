(function () {
  const og = (id) => document.getElementById(id);
  const params = new URLSearchParams(window.location.search);
  const ROOM = window.SupabaseOnline.normalizeRoomCode(params.get("room") || "");
  const GAME_TYPE = (params.get("game") || "").toLowerCase();

  const QUESTION_TIME_BY_VALUE = { 200: 25, 400: 35, 600: 45 };
  function questionTimeFor(points) {
    return QUESTION_TIME_BY_VALUE[points] || 45;
  }

  let roomApi = null;
  let gameState = null;
  let playersList = [];
  let myId = window.SupabaseOnline.getPlayerId();
  let isHost = false;
  let uiTimer = null;
  let hostResendTimer = null;

  const shuffle = (a) => {
    const arr = [...a];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  const setHidden = (id, h) => { const el = og(id); if (el) el.classList.toggle("hidden", h); };
  const getHelpMeta = (id) => HELP_CARDS.find((h) => h.id === id);

  function norm(str) {
    return String(str || "").toLowerCase().trim()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ي")
      .replace(/[^\p{L}\p{N}\s]/gu, "")
      .replace(/\s+/g, " ");
  }

  function flattenPresence(presenceState) {
    const list = [];
    Object.values(presenceState || {}).forEach((arr) => {
      (arr || []).forEach((p) => {
        if (p && p.playerId) list.push({ id: p.playerId, name: p.name || "لاعب", joinedAt: p.joinedAt || 0 });
      });
    });
    const map = new Map();
    list.forEach((p) => {
      if (!map.has(p.id) || p.joinedAt < map.get(p.id).joinedAt) map.set(p.id, p);
    });
    return [...map.values()].sort((a, b) => a.joinedAt - b.joinedAt);
  }

  function orderedPlayers() {
    if (!playersList.length) return [];
    if (gameState && gameState.playerIds && gameState.playerIds.length) {
      const byId = new Map(playersList.map((p) => [p.id, p]));
      const ordered = gameState.playerIds.map((id) => byId.get(id)).filter(Boolean);
      playersList.forEach((p) => { if (!gameState.playerIds.includes(p.id)) ordered.push(p); });
      return ordered;
    }
    return playersList;
  }

  function teamOf(pid) {
    if (pid === "system") return null;
    const hostId = gameState && gameState.hostId;
    const ordered = orderedPlayers();
    let sorted = ordered;
    if (hostId) {
      const host = ordered.find((p) => p.id === hostId);
      const others = ordered.filter((p) => p.id !== hostId);
      sorted = host ? [host, ...others] : ordered;
    }
    const idx = sorted.findIndex((p) => p.id === pid);
    if (idx <= 0) return "A";
    if (idx === 1) return "B";
    return idx % 2 === 0 ? "A" : "B";
  }

  const myTeam = () => teamOf(myId);

  function setBadge(id, text) {
    const el = og(id);
    if (el) el.textContent = text;
  }

  window.leaveToHub = async function () {
    try {
      if (roomApi && isHost && gameState) {
        roomApi.broadcastState({ ...gameState, phase: "ended" });
      }
      if (roomApi) await roomApi.close();
    } catch {}
    window.location.href = "index.html" + (ROOM ? `?room=${encodeURIComponent(ROOM)}` : "");
  };

  function syncState() {
    if (!roomApi || !isHost || !gameState) return;
    roomApi.broadcastState(gameState);
    render();
  }

  function act(action, payload) {
    if (!gameState) return;
    if (isHost) {
      applyHostAction(action, payload || {}, myId);
      syncState();
    } else {
      roomApi.sendAction(action, payload || {});
    }
  }

  function applyHostAction(action, payload, actorId) {
    if (!gameState) return;
    if (gameState.gameType === "trivia") applyTrivia(action, payload, actorId);
    else if (gameState.gameType === "feud") applyFeud(action, payload, actorId);
    else if (gameState.gameType === "leaderboard") applyLb(action, payload, actorId);
    else if (gameState.gameType === "impostor") applyImp(action, payload, actorId);
  }

  function getHostInitialState() {
    try {
      const raw = localStorage.getItem("asbghm_online_start");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.room === ROOM && parsed.gameType === GAME_TYPE && parsed.snapshot) {
        return parsed.snapshot;
      }
    } catch {}
    return null;
  }

  function connect() {
    if (!ROOM || !GAME_TYPE) {
      og("play-root").innerHTML = `<div class="panel setup-panel"><h2>رابط الغرفة غير صالح</h2></div>`;
      return;
    }

    setBadge("play-room-badge", "الغرفة: " + ROOM);

    roomApi = window.SupabaseOnline.connectRoom({
      room: ROOM,
      name: window.SupabaseOnline.getSavedName(),
      onState: (payload) => {
        if (!payload) return;
        if (payload.phase === "ended") {
          window.location.href = "index.html?room=" + encodeURIComponent(ROOM);
          return;
        }
        gameState = payload;
        isHost = !!(gameState.hostId === myId);
        setBadge("play-role-badge", isHost ? "أنت المضيف" : "لاعب");
        render();
      },
      onAction: (ev) => {
        if (!isHost || !ev || ev.from === myId) return;
        applyHostAction(ev.action, ev.payload || {}, ev.from);
        syncState();
      },
      onPresence: (presenceState) => {
        playersList = flattenPresence(presenceState);
        setBadge("play-players-badge", "اللاعبون: " + (playersList.map((p) => p.name).join("، ") || "—"));

        if (!isHost && gameState && gameState.hostId === myId) {
          isHost = true;
          setBadge("play-role-badge", "أنت المضيف");
        }

        const initial = getHostInitialState();
        if (initial && !gameState) {
          if (initial.hostId === myId) {
            isHost = true;
            gameState = { ...initial, players: playersList };
            setBadge("play-role-badge", "أنت المضيف");
            roomApi.broadcastState(gameState);
            clearInterval(hostResendTimer);
            let tries = 0;
            hostResendTimer = setInterval(() => {
              tries++;
              if (gameState && tries <= 8) roomApi.broadcastState(gameState);
              else clearInterval(hostResendTimer);
            }, 600);
            render();
          }
        }

        if (isHost && gameState) {
          gameState.players = playersList;
        }
      },
      onError: (msg) => {
        setBadge("play-role-badge", "خطأ: " + msg);
      }
    });

    window.SupabaseOnline.currentRoom = roomApi;
    window.addEventListener("beforeunload", () => {
      if (roomApi) roomApi.close();
    });
  }

  function render() {
    if (!gameState || !gameState.game) {
      og("play-root").innerHTML = `<div class="panel setup-panel" style="text-align:center;"><h2>بانتظار استلام حالة اللعبة من المضيف...</h2></div>`;
      return;
    }
    const titles = {
      trivia: "سؤال وجواب — أونلاين",
      feud: "فاملي فيود — أونلاين",
      leaderboard: "المتصدّرين — أونلاين",
      impostor: "من هو خارج الدائرة؟ — أونلاين"
    };
    og("play-title").textContent = titles[gameState.gameType] || "لعبة أونلاين";
    og("play-subtitle").textContent = isHost
      ? "أنت المضيف — تحكم في سير اللعبة"
      : "العب مع أصدقائك في نفس الغرفة";

    if (gameState.gameType === "trivia") renderTrivia();
    else if (gameState.gameType === "feud") renderFeud();
    else if (gameState.gameType === "leaderboard") renderLb();
    else if (gameState.gameType === "impostor") renderImp();
  }

  // ================= TRIVIA =================
  function renderTrivia() {
    const g = gameState.game;
    const root = og("play-root");
    const isA = g.current === "A";
    const myTurn = myTeam() === g.current;
    const curName = isA ? g.names.A : g.names.B;

    root.innerHTML = `
      <div class="scoreboard">
        <div class="team-card ${isA ? "active" : ""}"><div class="team-name">${g.names.A}</div><div class="team-score">${g.scores.A}</div></div>
        <div class="turn-badge">دور: ${curName}</div>
        <div class="team-card ${!isA ? "active" : ""}"><div class="team-name">${g.names.B}</div><div class="team-score">${g.scores.B}</div></div>
      </div>
      <div id="board" class="board"></div>
      <div class="footer-actions"><button class="secondary" onclick="leaveToHub()">القائمة الرئيسية</button></div>
      <div id="qmodal" class="modal hidden"><div class="modal-card">
        <div class="modal-top"><span id="m-cat"></span><span id="m-val"></span></div>
        <div class="modal-status-row"><div id="timer" class="timer">45</div><div id="m-badges" class="active-help-badges"></div></div>
        <h2 id="q-text"></h2>
        <div id="hint-box" class="hint-box hidden">💡 <strong id="hint-text"></strong></div>
        <div id="choices-box" class="choices-box hidden"><p class="choices-label">اختر إجابة:</p><div id="choices-grid" class="choices-grid"></div></div>
        <div id="answer-box" class="answer hidden">الإجابة: <strong id="answer-text"></strong></div>
        <div class="modal-help-bar"><span class="help-bar-label">وسائل مساعدة الفريق الحالي:</span><div id="help-btns" class="modal-help-buttons"></div></div>
        <div class="modal-actions">
          <button id="reveal-btn" class="primary">إظهار الإجابة</button>
          <button id="correct-btn" class="success hidden">إجابة صحيحة</button>
          <button id="wrong-btn" class="danger hidden">إجابة خاطئة</button>
          <button id="steal-btn" class="danger hidden">🥷 سرقة</button>
          <button id="close-btn" class="secondary">إغلاق</button>
        </div>
      </div></div>
    `;

    const board = og("board");
    const usedSet = new Set(g.used || []);
    (g.categories || []).forEach((cat, ci) => {
      const card = document.createElement("article");
      card.className = "category-card";
      card.innerHTML = `<div class="category-head"><span class="cat-icon">${cat.icon}</span><h3>${cat.name}</h3></div><div class="q-grid"></div>`;
      const grid = card.querySelector(".q-grid");
      cat.questions.forEach((q, qi) => {
        const key = `${ci}-${qi}`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "q-btn";
        btn.textContent = q.value;
        if (usedSet.has(key)) {
          btn.disabled = true;
          btn.textContent = "✓ " + q.value;
        } else if (!myTurn || g.modal || g.gameOver) {
          btn.disabled = true;
        }
        btn.onclick = () => act("trivia_pick", { catIdx: ci, qIdx: qi });
        grid.appendChild(btn);
      });
      board.appendChild(card);
    });

    const m = g.modal;
    const modal = og("qmodal");
    if (!m) {
      modal.classList.add("hidden");
      if (g.gameOver) {
        root.insertAdjacentHTML("afterbegin", `<div class="panel" style="text-align:center;margin-bottom:12px;"><h2>انتهت اللعبة</h2><p>${g.winnerText || ""}</p></div>`);
      }
      return;
    }

    modal.classList.remove("hidden");
    const cat = g.categories[m.catIdx];
    const q = cat.questions[m.qIdx];
    og("m-cat").textContent = `${cat.icon} ${cat.name}`;
    og("m-val").textContent = `${q.value} نقطة`;
    og("q-text").textContent = q.q;
    og("answer-text").textContent = q.a;
    og("hint-text").textContent = q.hint || "";
    setHidden("hint-box", !m.hintVisible);
    setHidden("answer-box", !m.revealed);

    const badges = og("m-badges");
    badges.innerHTML = "";
    (m.badges || []).forEach((t) => {
      const b = document.createElement("span");
      b.className = "active-badge";
      b.textContent = t;
      badges.appendChild(b);
    });

    const cbox = og("choices-box");
    const cgrid = og("choices-grid");
    if (m.choicesRendered) {
      cbox.classList.remove("hidden");
      cgrid.innerHTML = "";
      const letters = ["أ", "ب", "ج", "د"];
      (m.choices || []).forEach((opt, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "choice-btn";
        btn.textContent = `${letters[idx]}) ${opt}`;
        if (m.selectedChoice) {
          if (opt === q.a) btn.classList.add("correct");
          else if (opt === m.selectedChoice) btn.classList.add("wrong");
          btn.disabled = true;
        } else if (!myTurn) {
          btn.disabled = true;
        }
        btn.onclick = () => act("trivia_choice", { opt });
        cgrid.appendChild(btn);
      });
    } else {
      cbox.classList.add("hidden");
    }

    const hbtns = og("help-btns");
    hbtns.innerHTML = "";
    if (m.blocked) {
      hbtns.innerHTML = `<span style="color:#b84a45;font-weight:700;font-size:13px;">🚫 محظور من استخدام وسائل المساعدة</span>`;
    } else {
      (g.help[g.current] || []).forEach((item) => {
        const meta = getHelpMeta(item.id);
        if (!meta) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "help-action-btn";
        btn.disabled = item.used || !myTurn || m.revealed || (item.id === "multi" && m.choicesRendered);
        btn.textContent = `${meta.icon} ${item.id === "multi" ? "Multi" : meta.title}${item.used ? " (مستخدمة)" : ""}`;
        btn.onclick = () => act("trivia_help", { helpId: item.id });
        hbtns.appendChild(btn);
      });
    }

    const oppTeam = g.current === "A" ? "B" : "A";
    const canSteal = m.revealed && !m.stealUsed && (myTeam() === oppTeam || isHost);

    setHidden("reveal-btn", m.revealed);
    setHidden("correct-btn", !m.revealed);
    setHidden("wrong-btn", !m.revealed);
    setHidden("steal-btn", !(m.revealed && !m.stealUsed));

    og("reveal-btn").disabled = !myTurn;
    og("correct-btn").disabled = !myTurn;
    og("wrong-btn").disabled = !myTurn;
    og("steal-btn").disabled = !canSteal;
    og("close-btn").disabled = !myTurn;

    og("reveal-btn").onclick = () => act("trivia_reveal", {});
    og("correct-btn").onclick = () => act("trivia_award", { correct: true });
    og("wrong-btn").onclick = () => act("trivia_award", { correct: false });
    og("steal-btn").onclick = () => act("trivia_steal", {});
    og("close-btn").onclick = () => act("trivia_close", {});

    if (uiTimer) clearInterval(uiTimer);
    const timerEl = og("timer");
    const upd = () => {
      const cur = gameState && gameState.game && gameState.game.modal;
      if (!cur) return;
      if (cur.revealed) {
        timerEl.textContent = "—";
        return;
      }
      if (cur.timedOut) {
        timerEl.textContent = "انتهى الوقت";
        return;
      }
      const left = Math.max(0, Math.ceil((cur.deadline - Date.now()) / 1000));
      timerEl.textContent = left;
      if (Date.now() >= cur.deadline) {
        timerEl.textContent = "انتهى الوقت";
        if (isHost && !cur.timedOut) {
          cur.timedOut = true;
          syncState();
        }
      }
    };
    upd();
    uiTimer = setInterval(upd, 500);
  }

  function applyTrivia(action, payload, actorId) {
    const g = gameState.game;
    const team = teamOf(actorId);
    const isSys = actorId === "system";

    if (action === "trivia_pick") {
      if (g.modal || team !== g.current) return;
      const key = `${payload.catIdx}-${payload.qIdx}`;
      if (g.used.includes(key)) return;
      const blocked = g.blockedTeam === g.current;
      const qVal = g.categories[payload.catIdx].questions[payload.qIdx].value;
      const secs = questionTimeFor(qVal);
      g.modal = {
        catIdx: payload.catIdx,
        qIdx: payload.qIdx,
        revealed: false,
        choicesRendered: false,
        hintVisible: false,
        badges: [],
        multiplier: 1,
        pitActive: false,
        deadline: Date.now() + secs * 1000,
        choices: null,
        selectedChoice: null,
        blocked,
        stealUsed: false,
        timedOut: false
      };
      if (blocked) {
        g.modal.badges.push("🚫 محظور");
        g.blockedTeam = null;
      }
      return;
    }

    const m = g.modal;
    if (!m) return;

    if (action === "trivia_reveal") {
      if (isSys || team === g.current) m.revealed = true;
      return;
    }
    if (action === "trivia_close") {
      if (team === g.current) g.modal = null;
      return;
    }
    if (action === "trivia_choice") {
      if (!m.choicesRendered || team !== g.current || m.selectedChoice) return;
      const q = g.categories[m.catIdx].questions[m.qIdx];
      m.selectedChoice = payload.opt;
      m.choiceCorrect = payload.opt === q.a;
      return;
    }
    if (action === "trivia_help") {
      if (team !== g.current || m.revealed || m.blocked) return;
      const item = (g.help[g.current] || []).find((h) => h.id === payload.helpId && !h.used);
      if (!item) return;
      if (item.id === "multi" && m.choicesRendered) return;
      item.used = true;
      const q = g.categories[m.catIdx].questions[m.qIdx];
      if (item.id === "multi") {
        m.choicesRendered = true;
        m.choices = shuffle(q.options);
        m.badges.push("🔤 اختيارات متعددة");
      } else if (item.id === "double") {
        m.multiplier = 2;
        m.badges.push("2x مضاعفة");
      } else if (item.id === "hint") {
        m.hintVisible = true;
        m.badges.push("💡 تلميح");
      } else if (item.id === "time") {
        m.deadline += 20000;
        m.timedOut = false;
        m.badges.push("📞 +20 ثانية");
      } else if (item.id === "block") {
        g.blockedTeam = g.current === "A" ? "B" : "A";
        m.badges.push("🚫 حظر الخصم");
      } else if (item.id === "pit") {
        m.pitActive = true;
        m.badges.push("🕳️ الحفرة");
      }
      return;
    }
    if (action === "trivia_award") {
      if (team !== g.current || !m.revealed) return;
      const q = g.categories[m.catIdx].questions[m.qIdx];
      const key = `${m.catIdx}-${m.qIdx}`;
      const opp = g.current === "A" ? "B" : "A";
      if (payload.correct) {
        g.scores[g.current] += q.value * (m.multiplier || 1);
      } else if (m.pitActive) {
        g.scores[g.current] = Math.max(0, g.scores[g.current] - 200);
        g.scores[opp] += 200;
      }
      if (!g.used.includes(key)) g.used.push(key);
      g.modal = null;
      g.current = opp;
      const total = g.categories.reduce((s, c) => s + c.questions.length, 0);
      if (g.used.length >= total) {
        g.gameOver = true;
        const a = g.scores.A;
        const b = g.scores.B;
        g.winnerText = a > b ? `فاز ${g.names.A} بنتيجة ${a} - ${b}` : b > a ? `فاز ${g.names.B} بنتيجة ${b} - ${a}` : `تعادل ${a} - ${b}`;
      }
      return;
    }
    if (action === "trivia_steal") {
      if (!m.revealed || m.stealUsed) return;
      const opp = g.current === "A" ? "B" : "A";
      if (team !== opp && actorId !== gameState.hostId) return;
      const q = g.categories[m.catIdx].questions[m.qIdx];
      const stealPoints = Math.round((q.value / 2) * (m.multiplier || 1));
      g.scores[opp] += stealPoints;
      m.stealUsed = true;
      const key = `${m.catIdx}-${m.qIdx}`;
      if (!g.used.includes(key)) g.used.push(key);
      g.modal = null;
      g.current = opp;
      const total = g.categories.reduce((s, c) => s + c.questions.length, 0);
      if (g.used.length >= total) {
        g.gameOver = true;
        const a = g.scores.A;
        const b = g.scores.B;
        g.winnerText = a > b ? `فاز ${g.names.A} بنتيجة ${a} - ${b}` : b > a ? `فاز ${g.names.B} بنتيجة ${b} - ${a}` : `تعادل ${a} - ${b}`;
      }
      return;
    }
  }

  // ================= FAMILY FEUD =================
  function renderFeud() {
    const g = gameState.game;
    const root = og("play-root");
    const activeName = g.activeTeam === "A" ? g.names.A : g.names.B;
    const myT = myTeam();
    const canAct = !g.roundOver && myT === g.activeTeam && !g.finalText;

    root.innerHTML = `
      <div class="scoreboard">
        <div class="team-card ${g.activeTeam === "A" ? "active" : ""}"><div class="team-name">${g.names.A}</div><div class="team-score">${g.scores.A}</div></div>
        <div class="turn-badge">${g.roundOver ? "انتهت الجولة" : (g.stealMode ? "سرقة: " : "دور: ") + activeName}</div>
        <div class="team-card ${g.activeTeam === "B" ? "active" : ""}"><div class="team-name">${g.names.B}</div><div class="team-score">${g.scores.B}</div></div>
      </div>
      <div class="panel feud-panel">
        <div class="feud-round-info">
          <span class="badge">الجولة ${g.roundIndex + 1} من ${g.totalRounds}</span>
          <span class="badge">نقاط الجولة: ${g.bank}</span>
          <span class="feud-strikes">${[0, 1, 2].map((i) => `<span class="strike-mark ${i < g.strikes ? "active" : ""}">✖</span>`).join("")}</span>
        </div>
        <h2 class="feud-question">${g.question.question}</h2>
        <div class="feud-answers-board"></div>
        <div class="feud-steal-banner ${g.bannerText ? "" : "hidden"}">${g.bannerText || ""}</div>
        <div class="feud-controls">
          <input id="feud-input" type="text" placeholder="اكتب الإجابة بالإنجليزية..." ${canAct ? "" : "disabled"} />
          <button id="feud-check" class="primary" ${canAct ? "" : "disabled"}>تحقق</button>
          <button id="feud-strike" class="danger" ${canAct ? "" : "disabled"}>خطأ (Strike)</button>
        </div>
        ${g.roundOver && !g.finalText && isHost ? `<div class="center-actions"><button id="feud-next" class="primary big">الجولة التالية</button></div>` : ""}
        ${g.finalText ? `<div class="center-actions"><h3>${g.finalText}</h3></div>` : ""}
      </div>
      <div class="footer-actions"><button class="secondary" onclick="leaveToHub()">القائمة الرئيسية</button></div>
    `;

    const board = root.querySelector(".feud-answers-board");
    g.question.answers.forEach((ans, idx) => {
      const rev = !!g.revealed[idx];
      const slot = document.createElement("div");
      slot.className = "feud-answer-slot" + (rev ? " revealed" : "");
      slot.innerHTML = rev
        ? `<span class="feud-answer-rank">${idx + 1}</span><span class="feud-answer-text">${ans.text}</span><span class="feud-answer-points">${ans.points}</span>`
        : `<span class="feud-answer-rank">${idx + 1}</span><span class="feud-answer-text">— — — —</span><span class="feud-answer-points">?</span>`;
      board.appendChild(slot);
    });

    const inp = og("feud-input");
    const chk = og("feud-check");
    const stk = og("feud-strike");
    if (chk) {
      chk.onclick = () => {
        const raw = (inp.value || "").trim();
        if (!raw) return;
        inp.value = "";
        act("feud_guess", { text: raw });
      };
    }
    if (inp) {
      inp.onkeydown = (e) => { if (e.key === "Enter" && chk) chk.click(); };
    }
    if (stk) stk.onclick = () => act("feud_strike", {});
    const nxt = og("feud-next");
    if (nxt) nxt.onclick = () => act("feud_next", {});
  }

  function applyFeud(action, payload, actorId) {
    const g = gameState.game;
    const team = teamOf(actorId);
    if (g.finalText) return;

    if (action === "feud_next") {
      if (!g.roundOver) return;
      if (g.roundIndex + 1 >= g.totalRounds) {
        const a = g.scores.A;
        const b = g.scores.B;
        g.finalText = a > b ? `فاز ${g.names.A} ${a} - ${b}` : b > a ? `فاز ${g.names.B} ${b} - ${a}` : `تعادل ${a} - ${b}`;
        g.bannerText = `انتهت اللعبة — ${g.finalText}`;
        return;
      }
      g.roundIndex++;
      g.startingTeam = g.startingTeam === "A" ? "B" : "A";
      const q = g.rounds[g.roundIndex];
      g.question = q;
      g.revealed = q.answers.map(() => false);
      g.bank = 0;
      g.strikes = 0;
      g.stealMode = false;
      g.stealTeam = null;
      g.normalTeam = null;
      g.roundOver = false;
      g.activeTeam = g.startingTeam;
      g.bannerText = "";
      return;
    }

    if (g.roundOver || team !== g.activeTeam) return;

    if (action === "feud_guess") {
      const n = norm(payload.text);
      let found = -1;
      g.question.answers.forEach((ans, idx) => {
        if (g.revealed[idx]) return;
        const list = [ans.text, ...(ans.accept || [])].map(norm);
        if (list.includes(n)) found = idx;
      });
      if (found !== -1) feudReveal(found);
      else feudStrike();
    } else if (action === "feud_strike") {
      feudStrike();
    }
  }

  function feudReveal(idx) {
    const g = gameState.game;
    if (g.revealed[idx]) return;
    g.revealed[idx] = true;
    g.bank += g.question.answers[idx].points;
    if (g.stealMode) feudFinish(g.stealTeam);
    else if (g.revealed.every(Boolean)) feudFinish(g.activeTeam);
  }

  function feudStrike() {
    const g = gameState.game;
    if (g.stealMode) return feudFinish(g.normalTeam);
    g.strikes++;
    if (g.strikes >= 3) {
      g.stealMode = true;
      g.normalTeam = g.activeTeam;
      g.stealTeam = g.activeTeam === "A" ? "B" : "A";
      g.activeTeam = g.stealTeam;
      g.bannerText = `3 أخطاء! فرصة سرقة لـ ${g.names[g.stealTeam]} لسرقة ${g.bank} نقطة.`;
    }
  }

  function feudFinish(teamKey) {
    const g = gameState.game;
    if (g.roundOver) return;
    g.roundOver = true;
    g.scores[teamKey] += g.bank;
    g.bannerText = `انتهت الجولة: حصل ${g.names[teamKey]} على ${g.bank} نقطة.`;
  }

  // ================= LEADERBOARD =================
  function renderLb() {
    const g = gameState.game;
    const root = og("play-root");
    const isA = g.current === "A";
    const canAct = !g.gameOver && myTeam() === g.current;

    root.innerHTML = `
      <div class="scoreboard">
        <div class="team-card ${isA ? "active" : ""}"><div class="team-name">${g.names.A}</div><div class="team-score">${g.scores.A}</div></div>
        <div class="turn-badge">${g.gameOver ? "انتهى التحدي" : "دور: " + (isA ? g.names.A : g.names.B)}</div>
        <div class="team-card ${!isA ? "active" : ""}"><div class="team-name">${g.names.B}</div><div class="team-score">${g.scores.B}</div></div>
      </div>
      <div class="panel lb-panel">
        <div class="lb-top-info">
          <span class="badge">${g.promptObj.title}</span>
          <span class="badge">متبقي ${g.names.A}: ${g.guessesLeft.A} | ${g.names.B}: ${g.guessesLeft.B}</span>
          <div class="lb-timer" id="lb-timer">—</div>
        </div>
        <h2 class="lb-prompt-title">${g.promptObj.prompt}</h2>
        <p class="muted lb-hint-text">${g.promptObj.hint || ""}</p>
        <div class="lb-feedback ${g.feedback ? g.feedback.type : "hidden"}">${g.feedback ? g.feedback.text : ""}</div>
        <div class="lb-input-row">
          <input id="lb-input" type="text" placeholder="اكتب اسم الإجابة..." ${canAct ? "" : "disabled"} />
          <button id="lb-send" class="primary big" ${canAct ? "" : "disabled"}>إرسال الإجابة</button>
          <button id="lb-pass" class="secondary" ${canAct ? "" : "disabled"}>تخطي الدور</button>
        </div>
        <div class="lb-stats-row">
          <span class="badge">الإجابات المكتشفة: ${g.discovered.length}</span>
          <span class="badge">${g.lastPointsText || "آخر نقاط: —"}</span>
        </div>
        <div class="lb-discovered-wrap"><h3>سجل الإجابات</h3><div id="lb-list" class="lb-discovered-list"></div></div>
        ${g.gameOver ? `<div class="center-actions"><h3>${g.resultText || ""}</h3></div>` : ""}
      </div>
      <div class="footer-actions"><button class="secondary" onclick="leaveToHub()">القائمة الرئيسية</button></div>
    `;

    const list = og("lb-list");
    [...g.discovered].sort((a, b) => b.points - a.points).forEach((item) => {
      const el = document.createElement("div");
      el.className = "lb-discovered-item" + (item.points >= 300 ? " rare-high" : "");
      el.innerHTML = `<div class="lb-item-top"><span>${item.name}</span><span class="lb-item-points">+${item.points}</span></div><div class="lb-item-meta"><span>${item.tier}</span><span>بواسطة: ${item.by}</span></div>`;
      list.appendChild(el);
    });

    const inp = og("lb-input");
    const send = og("lb-send");
    const pass = og("lb-pass");
    if (send) {
      send.onclick = () => {
        const raw = (inp.value || "").trim();
        if (!raw) return;
        inp.value = "";
        act("lb_guess", { text: raw });
      };
    }
    if (inp) {
      inp.onkeydown = (e) => { if (e.key === "Enter" && send) send.click(); };
    }
    if (pass) pass.onclick = () => act("lb_pass", {});

    if (uiTimer) clearInterval(uiTimer);
    const tEl = og("lb-timer");
    const upd = () => {
      const cur = gameState && gameState.game;
      if (!cur || cur.gameOver || !cur.turnDeadline) {
        if (tEl) tEl.textContent = "—";
        return;
      }
      const left = Math.max(0, Math.ceil((cur.turnDeadline - Date.now()) / 1000));
      if (tEl) tEl.textContent = left;
      if (isHost && Date.now() >= cur.turnDeadline) {
        applyHostAction("timeout", {}, "system");
        syncState();
      }
    };
    upd();
    uiTimer = setInterval(upd, 500);
  }

  function applyLb(action, payload, actorId) {
    const g = gameState.game;
    if (g.gameOver) return;
    const team = teamOf(actorId);
    const isSys = actorId === "system";

    function advance(t) {
      g.guessesLeft[t] = Math.max(0, g.guessesLeft[t] - 1);
      if (g.guessesLeft.A <= 0 && g.guessesLeft.B <= 0) {
        g.gameOver = true;
        g.turnDeadline = null;
        const a = g.scores.A;
        const b = g.scores.B;
        g.resultText = a > b ? `فاز ${g.names.A} ${a} - ${b}` : b > a ? `فاز ${g.names.B} ${b} - ${a}` : `تعادل ${a} - ${b}`;
        g.feedback = { text: g.resultText, type: a === b ? "info" : "success" };
        return;
      }
      let next = t === "A" ? "B" : "A";
      if (g.guessesLeft[next] <= 0) {
        const other = next === "A" ? "B" : "A";
        if (g.guessesLeft[other] > 0) next = other;
        else {
          g.gameOver = true;
          g.turnDeadline = null;
          return;
        }
      }
      g.current = next;
      g.turnDeadline = Date.now() + 30000;
    }

    if (action === "lb_guess") {
      if (!isSys && team !== g.current) return;
      const raw = String(payload.text || "").trim();
      if (!raw) return;
      const n = norm(raw);
      const p = g.promptObj;
      let found = -1;
      for (let i = 0; i < p.answers.length; i++) {
        if (g.usedIndexes.includes(i)) continue;
        const ans = p.answers[i];
        const targets = [ans.name, ...(ans.aliases || [])].map(norm);
        if (targets.includes(n)) {
          found = i;
          break;
        }
      }
      if (found === -1) {
        g.feedback = { text: `❌ «${raw}» غير مدرجة أو غير صحيحة.`, type: "error" };
      } else {
        const ans = p.answers[found];
        g.usedIndexes.push(found);
        g.scores[team] += ans.points;
        g.discovered.push({ name: ans.name, points: ans.points, tier: ans.tier, by: g.names[team] });
        g.feedback = { text: `✅ إجابة صحيحة: ${ans.name} — ${ans.tier} (+${ans.points} نقطة)!`, type: "success" };
        g.lastPointsText = `آخر نقاط: +${ans.points} (${ans.tier})`;
      }
      advance(team);
    } else if (action === "lb_pass") {
      if (team !== g.current) return;
      g.feedback = { text: "⏭️ تم تخطي الدور.", type: "info" };
      advance(team);
    } else if (action === "timeout") {
      g.feedback = { text: "⏰ انتهى الوقت! ينتقل الدور للاعب الآخر.", type: "info" };
      advance(g.current);
    }
  }

  // ================= IMPOSTOR =================
  function renderImp() {
    const g = gameState.game;
    const root = og("play-root");
    const me = (g.players || []).find((p) => p.id === myId);
    const role = g.roles ? g.roles[myId] : null;

    if (g.phase === "roles") {
      const ready = (g.ready || []).includes(myId);
      root.innerHTML = `
        <div class="panel setup-panel">
          <div class="imp-stepper">
            <span class="imp-step active">1. الأدوار</span>
            <span class="imp-step">2. السوالف</span>
            <span class="imp-step">3. التصويت</span>
            <span class="imp-step">4. التخمين</span>
            <span class="imp-step">5. النتيجة</span>
          </div>
          <div class="imp-pass-box">
            <p class="muted">بطاقتك السرية يا ${me ? me.name : ""}:</p>
            <div class="imp-secret-card imp-revealed">
              <span class="badge">${g.pair.category}</span>
              <h3>${role ? role.word : "—"}</h3>
              <p class="muted">احفظ الكلمة ولا تخبر أحداً! اضغط استعداد عندما تكون جاهزاً.</p>
              <button id="imp-ready" class="primary big" ${ready ? "disabled" : ""}>${ready ? "بانتظار باقي اللاعبين..." : "تم، فهمت"}</button>
            </div>
          </div>
        </div>
      `;
      const b = og("imp-ready");
      if (b && !ready) b.onclick = () => act("imp_ready", {});
      return;
    }

    if (g.phase === "discussion") {
      const qs = g.promptSuggestions || [];
      const asker = g.players[g.askerIndex];
      const ansr = g.players[g.answererIndex];
      const qInRound = g.questionInRound || 1;
      const qPerRound = g.questionsPerRound || g.players.length;
      const curRound = g.currentRound || 1;
      const totalRounds = g.roundsTotal || 3;
      const isLastQ = qInRound >= qPerRound && curRound >= totalRounds;

      root.innerHTML = `
        <div class="panel" style="max-width:920px;margin:0 auto;">
          <div class="imp-stepper">
            <span class="imp-step done">✓ الأدوار</span>
            <span class="imp-step active">2. السوالف</span>
            <span class="imp-step">3. التصويت</span>
            <span class="imp-step">4. التخمين</span>
            <span class="imp-step">5. النتيجة</span>
          </div>
          <div class="imp-board">
            <div class="imp-table-stage">
              <div class="imp-table-ring" id="ring"></div>
              <div class="imp-table-center">
                <span class="imp-round-label">الجولة ${curRound} من ${totalRounds} • السؤال ${qInRound} من ${qPerRound}</span>
                <div class="imp-turn-duel">
                  <span class="imp-asker-name">${asker ? asker.name : "—"}</span>
                  <span class="imp-duel-label">يسأل ←</span>
                  <span class="imp-answerer-name">${ansr ? ansr.name : "—"}</span>
                </div>
              </div>
            </div>
            <div class="imp-prompt-box">
              <div class="imp-prompt-text-wrap">
                <span class="imp-prompt-sub">اقتراح سؤال:</span>
                <strong>${qs[g.promptIndex % qs.length] || ""}</strong>
              </div>
              ${isHost ? `<button id="imp-newq" class="secondary">سؤال ثاني</button>` : ""}
            </div>
            ${isHost ? `<div class="center-actions">
              <button id="imp-nt" class="secondary" ${isLastQ ? "disabled" : ""}>${isLastQ ? "انتهت الجولات" : "السؤال التالي"}</button>
              <button id="imp-vote" class="primary big">انتقل إلى التصويت</button>
            </div>` : `<p class="muted" style="text-align:center;margin-top:12px;">بانتظار المضيف...</p>`}
          </div>
        </div>
      `;
      const ring = og("ring");
      const n = g.players.length || 1;
      g.players.forEach((p, idx) => {
        const ang = ((-90 + (360 / n) * idx) * Math.PI) / 180;
        const el = document.createElement("div");
        el.className = "imp-avatar-seat";
        el.style.left = `${50 + Math.cos(ang) * 42}%`;
        el.style.top = `${50 + Math.sin(ang) * 38}%`;
        const tag = idx === g.askerIndex ? "يسأل" : idx === g.answererIndex ? "يجاوب" : "";
        el.innerHTML = `<div class="imp-avatar-frame ${idx === g.askerIndex ? "asking" : ""}"><span>${p.avatar}</span></div><div class="imp-avatar-name">${p.name}</div>${tag ? `<div class="imp-avatar-role">${tag}</div>` : ""}`;
        ring.appendChild(el);
      });
      const nq = og("imp-newq");
      if (nq) nq.onclick = () => act("imp_next_prompt", {});
      const nt = og("imp-nt");
      if (nt) nt.onclick = () => act("imp_next_turn", {});
      const vt = og("imp-vote");
      if (vt) vt.onclick = () => act("imp_go_vote", {});
      return;
    }

    if (g.phase === "voting") {
      const voted = g.votes && g.votes[myId];
      root.innerHTML = `
        <div class="panel setup-panel">
          <div class="imp-stepper">
            <span class="imp-step done">✓ الأدوار</span>
            <span class="imp-step done">✓ السوالف</span>
            <span class="imp-step active">3. التصويت</span>
            <span class="imp-step">4. التخمين</span>
            <span class="imp-step">5. النتيجة</span>
          </div>
          <h2>من تشعر أنه خارج الدائرة؟</h2>
          <p class="muted">${voted ? "تم تسجيل تصويتك ✓ بانتظار باقي اللاعبين..." : `صوّت يا ${me ? me.name : ""}:`}</p>
          <div id="vote-grid" class="imp-vote-grid"></div>
        </div>
      `;
      const grid = og("vote-grid");
      g.players.forEach((p) => {
        if (p.id === myId) return;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "imp-vote-btn";
        btn.disabled = !!voted;
        btn.innerHTML = `<span>${p.avatar}</span> <strong>${p.name}</strong>`;
        btn.onclick = () => act("imp_vote", { suspectId: p.id });
        grid.appendChild(btn);
      });
      return;
    }

    if (g.phase === "guess") {
      const sus = g.players.find((p) => p.id === g.suspectId);
      const isSus = g.suspectId === myId;
      root.innerHTML = `
        <div class="panel setup-panel">
          <div class="imp-stepper">
            <span class="imp-step done">✓ الأدوار</span>
            <span class="imp-step done">✓ السوالف</span>
            <span class="imp-step done">✓ التصويت</span>
            <span class="imp-step active">4. التخمين</span>
            <span class="imp-step">5. النتيجة</span>
          </div>
          <h2>المشتبه به: ${sus ? sus.name : "—"}</h2>
          <p class="muted">${isSus ? "أنت المشتبه به! خمّن الكلمة الأصلية لإنقاذ نفسك." : "بانتظار تخمين المشتبه به..."}</p>
          <label>
            الكلمة الأصلية:
            <input id="imp-g" type="text" ${isSus ? "" : "disabled"} placeholder="اكتب الكلمة..." />
          </label>
          <div class="center-actions">
            <button id="imp-gs" class="primary big" ${isSus ? "" : "disabled"}>تأكيد التخمين</button>
            <button id="imp-gskip" class="secondary" ${isSus ? "" : "disabled"}>تخطي</button>
          </div>
        </div>
      `;
      const inp = og("imp-g");
      const s = og("imp-gs");
      const sk = og("imp-gskip");
      if (s) s.onclick = () => act("imp_guess", { text: (inp.value || "").trim(), skip: false });
      if (sk) sk.onclick = () => act("imp_guess", { text: "", skip: true });
      return;
    }

    if (g.phase === "result") {
      const r = g.result || {};
      root.innerHTML = `
        <div class="panel setup-panel">
          <div class="imp-stepper">
            <span class="imp-step done">✓ الأدوار</span>
            <span class="imp-step done">✓ السوالف</span>
            <span class="imp-step done">✓ التصويت</span>
            <span class="imp-step done">✓ التخمين</span>
            <span class="imp-step active">5. النتيجة</span>
          </div>
          <h2>${r.civiliansWin ? "🎉 فاز المواطنون! تم كشف الجاسوس" : "🕵️ فاز الجاسوس!"}</h2>
          <div class="imp-result-cards">
            <div class="imp-res-card civilian"><span>الكلمة الأصلية</span><strong>${g.pair.civilian}</strong></div>
            <div class="imp-res-card impostor"><span>الكلمة المزيفة</span><strong>${g.pair.impostor}</strong></div>
          </div>
          <p class="imp-res-line">الجاسوس كان: <strong>${r.impNames || ""}</strong></p>
          <p class="imp-res-line">المصوّت عليه: <strong>${r.suspectName || ""}</strong> ${r.suspectIsImpostor ? "(جاسوس)" : "(بريء)"} — ${r.guessCorrect ? "نجح في تخمين الكلمة!" : "لم ينجح في التخمين"}</p>
          ${isHost ? `<div class="center-actions"><button id="imp-again" class="primary big">جولة جديدة</button></div>` : ""}
        </div>
      `;
      const ag = og("imp-again");
      if (ag) {
        ag.onclick = () => {
          const pair = shuffle(IMPOSTOR_PAIRS)[0];
          const players = g.players;
          const ids = players.map((p) => p.id);
          const impSet = new Set(shuffle(ids).slice(0, 1));
          const roles = {};
          players.forEach((p) => {
            const isImp = impSet.has(p.id);
            roles[p.id] = { word: isImp ? pair.impostor : pair.civilian, isImpostor: isImp };
          });
          const N = players.length;
          gameState.game = {
            phase: "roles",
            players,
            pair,
            roles,
            ready: [],
            roundsTotal: g.roundsTotal || 3,
            currentRound: 1,
            questionInRound: 1,
            questionsPerRound: N,
            askerIndex: 0,
            answererIndex: 1 % N,
            roundNum: 1,
            promptIndex: 0,
            promptSuggestions: IMPOSTOR_PROMPTS,
            votes: {},
            suspectId: null,
            guessCorrect: false,
            result: null
          };
          syncState();
        };
      }
    }
  }

  function applyImp(action, payload, actorId) {
    const g = gameState.game;
    if (!g) return;

    if (action === "imp_ready") {
      if (g.phase !== "roles") return;
      if (!g.ready.includes(actorId)) g.ready.push(actorId);
      if (g.ready.length >= g.players.length) {
        const n = g.players.length;
        g.phase = "discussion";
        g.currentRound = 1;
        g.questionInRound = 1;
        g.questionsPerRound = n;
        g.askerIndex = 0;
        g.answererIndex = 1 % n;
        g.roundNum = 1;
        g.promptIndex = 0;
      }
      return;
    }

    if (action === "imp_next_prompt") {
      if (g.phase !== "discussion") return;
      g.promptIndex = (g.promptIndex + 1) % (g.promptSuggestions || []).length;
      return;
    }

    if (action === "imp_next_turn") {
      if (g.phase !== "discussion") return;
      const n = g.players.length || 1;
      const qInRound = g.questionInRound || 1;
      const qPerRound = g.questionsPerRound || n;
      const curRound = g.currentRound || 1;
      const totalRounds = g.roundsTotal || 3;

      if (qInRound < qPerRound) {
        g.questionInRound = qInRound + 1;
      } else if (curRound < totalRounds) {
        g.currentRound = curRound + 1;
        g.questionInRound = 1;
      } else {
        return;
      }

      g.askerIndex = g.questionInRound - 1;
      let target = (g.askerIndex + 1 + (g.currentRound - 1)) % n;
      if (target === g.askerIndex) {
        target = (target + 1) % n;
      }
      g.answererIndex = target;
      g.roundNum = (g.currentRound - 1) * n + g.questionInRound;
      return;
    }

    if (action === "imp_go_vote") {
      if (g.phase === "discussion") {
        g.phase = "voting";
        g.votes = {};
      }
      return;
    }

    if (action === "imp_vote") {
      if (g.phase !== "voting" || g.votes[actorId]) return;
      const sid = payload.suspectId;
      if (!sid || sid === actorId || !g.players.some((p) => p.id === sid)) return;
      g.votes[actorId] = sid;

      if (Object.keys(g.votes).length >= g.players.length) {
        const counts = {};
        Object.values(g.votes).forEach((id) => {
          counts[id] = (counts[id] || 0) + 1;
        });
        let max = -1;
        let top = [];
        Object.entries(counts).forEach(([id, c]) => {
          if (c > max) {
            max = c;
            top = [id];
          } else if (c === max) {
            top.push(id);
          }
        });
        const suspect = top[Math.floor(Math.random() * top.length)];
        g.suspectId = suspect;
        if (g.roles[suspect] && g.roles[suspect].isImpostor) {
          g.phase = "guess";
        } else {
          finalizeImp(false);
        }
      }
      return;
    }

    if (action === "imp_guess") {
      if (g.phase !== "guess" || actorId !== g.suspectId) return;
      const raw = payload.skip ? "" : String(payload.text || "").trim();
      let ok = false;
      if (raw) {
        const n = norm(raw);
        const t = norm(g.pair.civilian);
        ok = n === t || t.includes(n) || n.includes(t);
      }
      g.guessCorrect = ok;
      finalizeImp(ok);
    }
  }

  function finalizeImp(ok) {
    const g = gameState.game;
    const sid = g.suspectId;
    const sus = g.players.find((p) => p.id === sid);
    const imps = g.players.filter((p) => g.roles[p.id] && g.roles[p.id].isImpostor);
    const susIsImp = !!(g.roles[sid] && g.roles[sid].isImpostor);
    g.result = {
      civiliansWin: susIsImp && !ok,
      suspectId: sid,
      suspectName: sus ? sus.name : "",
      suspectIsImpostor: susIsImp,
      impNames: imps.map((p) => p.name).join(" و "),
      guessCorrect: ok,
      civilian: g.pair.civilian,
      impostor: g.pair.impostor
    };
    g.phase = "result";
  }

  document.addEventListener("DOMContentLoaded", connect);
})();