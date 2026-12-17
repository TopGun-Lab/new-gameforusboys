/* online.js — connection layer + room UI (PartyServer / Cloudflare Durable Objects)
   Talks to src/index.ts. Game logic lives in online-games.js. */
(function () {
  const PARTY_NAME = "game-server";
  const RATE_CAPACITY = 12;
  const RATE_REFILL_PER_SEC = 12;
  const NAME_KEY = "asbghm_player_name";

  function getHost(overrideHost) {
    const h = overrideHost || window.ASBGHM_PARTY_HOST || window.location.origin;
    return String(h).trim().replace(/\/+$/, "");
  }
  function getWsHost(overrideHost) {
    const h = getHost(overrideHost);
    if (h.startsWith("wss://") || h.startsWith("ws://")) return h;
    if (h.startsWith("https://")) return h.replace("https://", "wss://");
    if (h.startsWith("http://")) return h.replace("http://", "ws://");
    return "wss://" + h;
  }
  function getPlayerId() {
    let id = null;
    try { id = localStorage.getItem("asbghm_player_id"); } catch {}
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : "p-" + Date.now() + "-" + Math.random().toString(36).slice(2);
      try { localStorage.setItem("asbghm_player_id", id); } catch {}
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
    return normalizeRoomCode(new URLSearchParams(window.location.search).get("room") || "");
  }
  function setRoomInUrl(code) {
    const url = new URL(window.location.href);
    if (code) url.searchParams.set("room", code);
    else url.searchParams.delete("room");
    window.history.replaceState(null, "", url.toString());
  }
  function emit(detail) {
    window.dispatchEvent(new CustomEvent("asbghm:online", { detail }));
  }

  function connectOnlineRoom({ room, name = "لاعب", host }) {
    const roomCode = normalizeRoomCode(room);
    const url = `${getWsHost(host)}/parties/${PARTY_NAME}/${roomCode}`;

    let ws = null;
    let tokens = RATE_CAPACITY;
    let lastRefill = Date.now();
    let closedByUser = false;
    let retry = 0;
    let retryTimer = null;
    let pingTimer = null;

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

    const api = {
      room: roomCode,
      send,
      // host -> everyone
      nav(game) { return send({ type: "nav", game: game || null }); },
      snapshot(data) { return send({ type: "snapshot", data }); },
      secret(data) { return send({ type: "secret", data }); },
      privateTo(slot, data) { return send({ type: "private", to: slot, data }); },
      // anyone -> host
      action(action, payload = null) { return send({ type: "action", action, payload }); },
      close() {
        closedByUser = true;
        clearTimeout(retryTimer);
        clearInterval(pingTimer);
        if (ws) { try { ws.close(); } catch {} }
        setRoomInUrl("");
        emit({ kind: "left" });
      }
    };

    function open() {
      emit({ kind: "status", status: retry === 0 ? "connecting" : "reconnecting" });
      ws = new WebSocket(url);

      ws.addEventListener("open", () => {
        retry = 0;
        tokens = RATE_CAPACITY;
        ws.send(JSON.stringify({ type: "join", name, playerId: getPlayerId() }));
        clearInterval(pingTimer);
        pingTimer = setInterval(() => send({ type: "ping" }), 25000);
        emit({ kind: "status", status: "open" });
      });

      ws.addEventListener("message", (event) => {
        let msg;
        try { msg = JSON.parse(event.data); } catch { return; }
        if (msg.type === "state") emit({ kind: "state", state: msg.state, you: msg.you, conn: api });
        else if (msg.type === "event") emit({ kind: "event", ev: msg, conn: api });
        else if (msg.type === "error") emit({ kind: "error", message: msg.message });
      });

      ws.addEventListener("close", (e) => {
        clearInterval(pingTimer);
        if (closedByUser) return;
        if (e.code === 4000) { // same player opened the room in another tab
          emit({ kind: "error", message: "تم فتح الغرفة في نافذة أخرى" });
          return;
        }
        emit({ kind: "status", status: "reconnecting" });
        const delay = Math.min(8000, 800 * Math.pow(2, retry++));
        retryTimer = setTimeout(open, delay);
      });
    }

    open();
    return api;
  }

  window.Online = {
    connectOnlineRoom,
    getRoomFromUrl,
    generateRoomCode,
    normalizeRoomCode,
    currentRoom: null
  };

  // ===== Room UI (the bar on the main menu + the floating room badge) =====
  document.addEventListener("DOMContentLoaded", () => {
    const $ = (id) => document.getElementById(id);
    const statusBadge = $("online-status-badge");
    const nameInput = $("online-name-input");
    const codeInput = $("online-code-input");
    const createBtn = $("online-create-btn");
    const joinBtn = $("online-join-btn");
    const copyBtn = $("online-copy-btn");
    const leaveBtn = $("online-leave-btn");
    const roomInfo = $("online-room-info");
    const roomCodeEl = $("online-room-code");
    const playersEl = $("online-players-list");

    let current = null;
    let status = "idle";

    try {
      const saved = localStorage.getItem(NAME_KEY);
      if (saved && nameInput) nameInput.value = saved;
    } catch {}

    const STATUS_TEXT = {
      idle: "غير متصل",
      connecting: "جارٍ الاتصال...",
      reconnecting: "انقطع الاتصال — جارٍ إعادة المحاولة...",
      open: "متصل"
    };
    function setStatus(s, extra) {
      status = s;
      if (statusBadge) statusBadge.textContent = extra || STATUS_TEXT[s] || s;
    }

    function myName() {
      const n = (nameInput?.value || "").trim() || "لاعب";
      try { localStorage.setItem(NAME_KEY, n); } catch {}
      return n;
    }

    function showRoomUi(show) {
      roomInfo?.classList.toggle("hidden", !show);
      copyBtn?.classList.toggle("hidden", !show);
      leaveBtn?.classList.toggle("hidden", !show);
      createBtn?.classList.toggle("hidden", show);
      joinBtn?.classList.toggle("hidden", show);
    }

    function renderState(s, you) {
      if (!s) return;
      if (roomCodeEl) roomCodeEl.textContent = s.code || (current && current.room) || "—";
      if (playersEl) {
        playersEl.textContent =
          (s.players || [])
            .filter((p) => p.connected)
            .map((p) => (p.slot === s.hostSlot ? "👑 " : "") + p.name + (p.slot === you ? " (أنت)" : ""))
            .join("، ") || "—";
      }
      showRoomUi(true);
      setStatus("open", s.phase === "lobby" ? "متصل — في الانتظار" : "متصل — اللعبة جارية");
    }

    function connect(code, isCreator) {
      if (current) current.close();
      const name = myName();
      setRoomInUrl(code);
      showRoomUi(true);
      if (roomCodeEl) roomCodeEl.textContent = code;
      if (playersEl) playersEl.textContent = isCreator ? "جارٍ الاتصال..." : "جارٍ الانضمام...";
      setStatus("connecting");
      current = connectOnlineRoom({ room: code, name });
      window.Online.currentRoom = current;
    }

    window.addEventListener("asbghm:online", (e) => {
      const d = e.detail;
      if (d.kind === "state") renderState(d.state, d.you);
      else if (d.kind === "status") setStatus(d.status);
      else if (d.kind === "error") setStatus(status, "خطأ: " + d.message);
      else if (d.kind === "left") {
        current = null;
        window.Online.currentRoom = null;
        showRoomUi(false);
        setStatus("idle");
      }
    });

    createBtn?.addEventListener("click", () => connect(generateRoomCode(), true));

    joinBtn?.addEventListener("click", () => {
      const code = normalizeRoomCode(codeInput?.value || "");
      if (!code) return alert("أدخل كود الغرفة أولاً");
      connect(code, false);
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

    leaveBtn?.addEventListener("click", () => current && current.close());

    // Opened from a friend's invite link: ?room=ABC123 -> code filled in, just pick a name and press join
    const urlCode = getRoomFromUrl();
    if (urlCode && codeInput) {
      codeInput.value = urlCode;
      if (statusBadge) statusBadge.textContent = "تمت دعوتك — اكتب اسمك واضغط «انضمام بالكود»";
      joinBtn?.classList.add("pulse");
      nameInput?.focus();
      nameInput?.select();
    }
  });
})();
