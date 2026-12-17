(function () {
  const PARTY_NAME = "game-server";
  const RATE_CAPACITY = 12;
  const RATE_REFILL_PER_SEC = 12;

  function getHost(overrideHost) {
    let h = overrideHost || window.ASBGHM_PARTY_HOST || window.location.origin;
    return String(h).trim().replace(/\/+$/, "");
  }

  function getWsHost(overrideHost) {
    const h = getHost(overrideHost);
    if (h.startsWith("wss://")) return h;
    if (h.startsWith("https://")) return h.replace("https://", "wss://");
    if (h.startsWith("http://")) return h.replace("http://", "ws://");
    return "wss://" + h;
  }

  function getPlayerId() {
    let id = localStorage.getItem("asbghm_player_id");
    if (!id) {
      id = crypto.randomUUID
        ? crypto.randomUUID()
        : "p-" + Date.now() + "-" + Math.random().toString(36).slice(2);
      localStorage.setItem("asbghm_player_id", id);
    }
    return id;
  }

  function generateRoomCode() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    let code = "";
    for (const b of bytes) code += alphabet[b % alphabet.length];
    return code;
  }

  function normalizeRoomCode(code) {
    return String(code || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  function getRoomFromUrl() {
    const params = new URLSearchParams(window.location.search);
    return normalizeRoomCode(params.get("room") || "");
  }

  function setRoomInUrl(code) {
    const url = new URL(window.location.href);
    if (code) url.searchParams.set("room", code);
    else url.searchParams.delete("room");
    window.history.replaceState(null, "", url.toString());
  }

  function connectOnlineRoom({ room, name = "لاعب", host, onState, onEvent, onError, onOpen }) {
    const roomCode = normalizeRoomCode(room);
    const wsBase = getWsHost(host);
    const url = `${wsBase}/parties/${PARTY_NAME}/${roomCode}`;

    let ws = null;
    let tokens = RATE_CAPACITY;
    let lastRefill = Date.now();
    let closedByUser = false;

    function allowSend() {
      const now = Date.now();
      tokens = Math.min(RATE_CAPACITY, tokens + ((now - lastRefill) / 1000) * RATE_REFILL_PER_SEC);
      lastRefill = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    }

    function send(message) {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      if (!allowSend()) return false;
      ws.send(JSON.stringify(message));
      return true;
    }

    function join(nextName = name) {
      send({ type: "join", name: nextName, playerId: getPlayerId() });
    }

    ws = new WebSocket(url);

    ws.addEventListener("open", () => {
      join(name);
      if (onOpen) onOpen();
    });

    ws.addEventListener("message", (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === "state" && onState) onState(msg.state);
      else if (msg.type === "event" && onEvent) onEvent(msg);
      else if (msg.type === "error" && onError) onError(msg.message);
    });

    ws.addEventListener("error", () => {
      if (onError) onError("فشل الاتصال بالسيرفر");
    });

    ws.addEventListener("close", () => {
      if (!closedByUser && onError) onError("انقطع الاتصال");
    });

    return {
      room: roomCode,
      get socket() { return ws; },
      send,
      join,
      setGame(gameType) { return send({ type: "set_game", gameType }); },
      startGame(opts = {}) {
        return send({
          type: "start_game",
          game: opts.game ?? null,
          turnSeconds: opts.turnSeconds ?? null
        });
      },
      sync(opts = {}) {
        return send({
          type: "sync",
          game: opts.game,
          turnPlayerId: opts.turnPlayerId,
          turnSeconds: opts.turnSeconds
        });
      },
      action(action, payload = null) {
        return send({ type: "action", action, payload });
      },
      endGame() { return send({ type: "end_game" }); },
      close() {
        closedByUser = true;
        if (ws) ws.close();
        setRoomInUrl("");
      }
    };
  }

  function createRoom(options) {
    const code = options.room ? normalizeRoomCode(options.room) : generateRoomCode();
    setRoomInUrl(code);
    return connectOnlineRoom({ ...options, room: code });
  }

  function joinRoom(code, options) {
    const roomCode = normalizeRoomCode(code);
    setRoomInUrl(roomCode);
    return connectOnlineRoom({ ...options, room: roomCode });
  }

  window.Online = {
    createRoom,
    joinRoom,
    connectOnlineRoom,
    getRoomFromUrl,
    generateRoomCode,
    normalizeRoomCode,
    getPlayerId,
    currentRoom: null,
    state: null,
    isCreator: false,
    myName: "لاعب"
  };

  document.addEventListener("DOMContentLoaded", () => {
    const statusBadge = document.getElementById("online-status-badge");
    const nameInput = document.getElementById("online-name-input");
    const codeInput = document.getElementById("online-code-input");
    const createBtn = document.getElementById("online-create-btn");
    const joinBtn = document.getElementById("online-join-btn");
    const copyBtn = document.getElementById("online-copy-btn");
    const leaveBtn = document.getElementById("online-leave-btn");
    const roomInfo = document.getElementById("online-room-info");
    const roomCodeEl = document.getElementById("online-room-code");
    const playersEl = document.getElementById("online-players-list");

    let current = null;

    function showRoomInfo(code, playersText = "جارٍ الاتصال...") {
      if (roomCodeEl) roomCodeEl.textContent = code;
      if (playersEl) playersEl.textContent = playersText;
      roomInfo?.classList.remove("hidden");
      copyBtn?.classList.remove("hidden");
      leaveBtn?.classList.remove("hidden");
    }

    function renderState(s) {
      if (!s) return;
      window.Online.state = s;
      showRoomInfo(
        s.code,
        (s.players || []).filter((p) => p.connected).map((p) => p.name).join("، ") || "لا يوجد لاعبون"
      );
      if (statusBadge) {
        statusBadge.textContent =
          s.phase === "lobby" ? "متصل — في الانتظار" : "متصل — اللعبة جارية";
      }
      window.dispatchEvent(new CustomEvent("asbghm:online-state", { detail: s }));
    }

    createBtn?.addEventListener("click", () => {
      const name = (nameInput?.value || "المضيف").trim();
      if (current) current.close();

      const code = window.Online.generateRoomCode();
      setRoomInUrl(code);
      showRoomInfo(code, "جارٍ الاتصال...");
      if (statusBadge) statusBadge.textContent = "جارٍ الاتصال...";

      window.Online.isCreator = true;
      window.Online.myName = name;

      current = window.Online.createRoom({
        room: code,
        name,
        onOpen: () => {
          if (statusBadge) statusBadge.textContent = "متصل — في الانتظار";
        },
        onState: (s) => renderState(s),
        onEvent: (ev) =>
          window.dispatchEvent(new CustomEvent("asbghm:online-event", { detail: ev })),
        onError: (msg) => {
          if (statusBadge) statusBadge.textContent = "خطأ: " + msg;
        }
      });
      window.Online.currentRoom = current;
    });

    joinBtn?.addEventListener("click", () => {
      const code = normalizeRoomCode(codeInput?.value || "");
      if (!code) return alert("أدخل كود الغرفة أولاً");
      const name = (nameInput?.value || "لاعب").trim();
      if (current) current.close();

      showRoomInfo(code, "جارٍ الانضمام...");
      if (statusBadge) statusBadge.textContent = "جارٍ الانضمام...";

      window.Online.isCreator = false;
      window.Online.myName = name;

      current = window.Online.joinRoom(code, {
        name,
        onOpen: () => {
          if (statusBadge) statusBadge.textContent = "متصل";
        },
        onState: (s) => renderState(s),
        onEvent: (ev) =>
          window.dispatchEvent(new CustomEvent("asbghm:online-event", { detail: ev })),
        onError: (msg) => {
          if (statusBadge) statusBadge.textContent = "خطأ: " + msg;
        }
      });
      window.Online.currentRoom = current;
    });

    copyBtn?.addEventListener("click", async () => {
      if (!current) return;
      const url = new URL(window.location.href);
      url.searchParams.set("room", current.room);
      try {
        await navigator.clipboard.writeText(url.toString());
        copyBtn.textContent = "تم النسخ ✓";
        setTimeout(() => (copyBtn.textContent = "نسخ رابط الغرفة"), 1800);
      } catch {
        prompt("انسخ رابط الغرفة:", url.toString());
      }
    });

    leaveBtn?.addEventListener("click", () => {
      if (current) current.close();
      current = null;
      window.Online.currentRoom = null;
      window.Online.state = null;
      roomInfo?.classList.add("hidden");
      copyBtn?.classList.add("hidden");
      leaveBtn?.classList.add("hidden");
      if (statusBadge) statusBadge.textContent = "غير متصل";
      window.dispatchEvent(new CustomEvent("asbghm:online-left"));
    });

    const urlCode = getRoomFromUrl();
    if (urlCode && codeInput) codeInput.value = urlCode;
  });
})();