(function () {
  const SUPABASE_URL = "https://sdxetscazkgqeizysbvt.supabase.co";      
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNkeGV0c2NhemtncWVpenlzYnZ0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc1NTE3NjUsImV4cCI6MjExMzEyNzc2NX0.5dUv3GL76TP3S5cG9mPaKgN9Tv4wLX7uC2-ep51Q420";    

  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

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

  function getSavedName() {
    return localStorage.getItem("asbghm_player_name") || "لاعب";
  }

  function saveName(n) {
    localStorage.setItem("asbghm_player_name", String(n || "لاعب").trim() || "لاعب");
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

  function connectRoom({ room, name, hostId, onState, onAction, onPresence, onError }) {
    const roomCode = normalizeRoomCode(room);
    const playerId = getPlayerId();
    const playerName = name || getSavedName();
    const resolvedHostId = hostId || playerId;

    const channel = sb.channel(`room:${roomCode}`, {
      config: {
        broadcast: { self: false },
        presence: { key: playerId }
      }
    });

    channel.on("broadcast", { event: "state" }, (payload) => {
      if (onState) onState(payload.payload);
    });

    channel.on("broadcast", { event: "action" }, (payload) => {
      if (onAction) onAction(payload.payload);
    });

    channel.on("presence", { event: "sync" }, () => {
      if (onPresence) onPresence(channel.presenceState());
    });

    channel.subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        await channel.track({
          playerId,
          name: playerName,
          joinedAt: Date.now()
        });
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        if (onError) onError("فشل الاتصال — تحقق من الإنترنت");
      }
    });

    return {
      room: roomCode,
      hostId: resolvedHostId,
      playerId,
      channel,

      broadcastState(state) {
        return channel.send({
          type: "broadcast",
          event: "state",
          payload: state
        });
      },

      sendAction(action, payload = {}) {
        return channel.send({
          type: "broadcast",
          event: "action",
          payload: { from: playerId, action, payload }
        });
      },

      async close() {
        try {
          await channel.untrack();
          await sb.removeChannel(channel);
        } catch {}
        setRoomInUrl("");
      }
    };
  }

  async function createRoom({ name, onState, onAction, onPresence, onError }) {
    const code = generateRoomCode();
    const playerId = getPlayerId();

    const { error } = await sb.from("rooms").insert({
      code,
      host_id: playerId,
      phase: "lobby"
    });
    if (error) throw new Error("فشل إنشاء الغرفة: " + error.message);

    setRoomInUrl(code);
    return connectRoom({
      room: code,
      name,
      hostId: playerId,
      onState,
      onAction,
      onPresence,
      onError
    });
  }

  async function joinRoom({ code, name, onState, onAction, onPresence, onError }) {
    const roomCode = normalizeRoomCode(code);
    if (!roomCode) throw new Error("أدخل كود الغرفة");

    const { data, error } = await sb
      .from("rooms")
      .select("code, host_id, phase")
      .eq("code", roomCode)
      .maybeSingle();

    if (error) throw new Error("خطأ في الاتصال: " + error.message);
    if (!data) throw new Error("الغرفة غير موجودة");

    setRoomInUrl(roomCode);
    return connectRoom({
      room: roomCode,
      name,
      hostId: data.host_id,
      onState,
      onAction,
      onPresence,
      onError
    });
  }

  window.SupabaseOnline = {
    createRoom,
    joinRoom,
    connectRoom,
    generateRoomCode,
    normalizeRoomCode,
    getRoomFromUrl,
    getPlayerId,
    getSavedName,
    saveName,
    client: sb,
    currentRoom: null
  };
})();