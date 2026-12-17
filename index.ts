import { Server, routePartykitRequest, type Connection, type WSMessage } from "partyserver";

interface Env {
  GameServer: DurableObjectNamespace;
  ASSETS: Fetcher;
}

type Player = { id: string; name: string; connected: boolean };

const MAX_PLAYERS = 8;
const MAX_MSG_CHARS = 64 * 1024;
const GAMES = ["trivia", "feud", "leaderboard", "impostor"];

/**
 * One GameServer instance = one room (the room code is the URL part after /parties/game-server/).
 *
 * Design: HOST-AUTHORITATIVE RELAY.
 *  - The host's browser runs the game rules (your existing game.js code).
 *  - Other players send "action" messages -> the server forwards them to the host only.
 *  - The host publishes a "snapshot" of the game -> the server stores the latest one and
 *    forwards it to everybody else (and to anyone who joins/reconnects later).
 *  - If the host leaves, the next connected player becomes host and continues from the
 *    last snapshot (+ a private "secret" blob the host may store, e.g. who the impostor is).
 *
 * Player ids (secret tokens kept in each browser) are never sent to other players.
 * Everyone is addressed by "slot" = join order (stable while a game is running).
 */
export class GameServer extends Server<Env> {
  players: Player[] = [];
  connToPlayer = new Map<string, string>(); // connection id -> player id
  hostId: string | null = null;
  game: string | null = null;
  snapshot: unknown = null;
  secret: unknown = null;
  buckets = new Map<string, { tokens: number; ts: number }>();

  // ---------- helpers ----------
  roomCode(): string {
    try {
      return String(this.name || "");
    } catch {
      return "";
    }
  }

  slotOf(playerId: string | null | undefined): number {
    return this.players.findIndex((p) => p.id === playerId);
  }

  hostSlot(): number {
    return this.slotOf(this.hostId);
  }

  publicState() {
    return {
      code: this.roomCode(),
      phase: this.game ? "playing" : "lobby",
      game: this.game,
      hostSlot: this.hostSlot(),
      players: this.players.map((p, i) => ({ slot: i, name: p.name, connected: p.connected }))
    };
  }

  sendTo(connId: string, obj: unknown) {
    const c = this.getConnection(connId);
    if (c) c.send(JSON.stringify(obj));
  }

  sendToSlot(slot: number, obj: unknown) {
    const p = this.players[slot];
    if (!p) return;
    for (const [cid, pid] of this.connToPlayer) if (pid === p.id) this.sendTo(cid, obj);
  }

  sendToHost(obj: unknown) {
    const slot = this.hostSlot();
    if (slot >= 0) this.sendToSlot(slot, obj);
  }

  broadcastState() {
    const state = this.publicState();
    for (const [cid, pid] of this.connToPlayer) {
      this.sendTo(cid, { type: "state", state, you: this.slotOf(pid) });
    }
  }

  err(conn: Connection, message: string) {
    conn.send(JSON.stringify({ type: "error", message }));
  }

  allow(connId: string): boolean {
    const now = Date.now();
    const b = this.buckets.get(connId) || { tokens: 40, ts: now };
    b.tokens = Math.min(40, b.tokens + ((now - b.ts) / 1000) * 25);
    b.ts = now;
    if (b.tokens < 1) {
      this.buckets.set(connId, b);
      return false;
    }
    b.tokens -= 1;
    this.buckets.set(connId, b);
    return true;
  }

  cleanName(raw: unknown): string {
    const s = String(raw ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 20);
    return s || "لاعب";
  }

  uniqueName(name: string, playerId: string): string {
    let n = name;
    let i = 2;
    while (this.players.some((p) => p.id !== playerId && p.name === n)) n = `${name} (${i++})`;
    return n;
  }

  pruneDisconnected() {
    this.players = this.players.filter((p) => p.connected);
    if (this.hostId && this.slotOf(this.hostId) < 0) this.hostId = null;
  }

  /** Picks a new host. Returns the new host's player id if the host changed. */
  electHost(): string | null {
    const old = this.hostId;
    const next = this.players.find((p) => p.connected);
    if (next) this.hostId = next.id;
    else if (this.slotOf(old) < 0) this.hostId = null;
    return next && next.id !== old ? next.id : null;
  }

  /** Tells a (new) host to take over from the stored snapshot. Send AFTER broadcastState(). */
  sendPromoted(playerId: string) {
    this.sendToSlot(this.slotOf(playerId), {
      type: "event",
      event: "promoted",
      game: this.game,
      snapshot: this.snapshot,
      secret: this.secret
    });
  }

  // ---------- lifecycle ----------
  onConnect(conn: Connection) {
    conn.send(JSON.stringify({ type: "state", state: this.publicState(), you: -1 }));
  }

  onClose(conn: Connection) {
    const pid = this.connToPlayer.get(conn.id);
    this.connToPlayer.delete(conn.id);
    this.buckets.delete(conn.id);
    if (!pid) return;
    const p = this.players.find((x) => x.id === pid);
    if (!p) return;

    // another live connection of the same player (e.g. second tab)? then nothing changes
    for (const other of this.connToPlayer.values()) if (other === pid) return;

    p.connected = false;
    if (this.game === null) this.players = this.players.filter((x) => x.id !== pid);
    const promoted = this.hostId === pid ? this.electHost() : null;
    if (this.players.length === 0) {
      this.hostId = null;
      this.game = null;
      this.snapshot = null;
      this.secret = null;
    }
    this.broadcastState();
    if (promoted) this.sendPromoted(promoted);
  }

  onMessage(conn: Connection, message: WSMessage) {
    if (typeof message !== "string" || message.length > MAX_MSG_CHARS) return;
    if (!this.allow(conn.id)) return;

    let msg: any;
    try {
      msg = JSON.parse(message);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    if (msg.type === "ping") return;
    if (msg.type === "join") return this.handleJoin(conn, msg);

    const pid = this.connToPlayer.get(conn.id);
    if (!pid) return this.err(conn, "انضم إلى الغرفة أولاً");
    const slot = this.slotOf(pid);
    const isHost = pid === this.hostId;

    switch (msg.type) {
      case "nav": {
        // host picked a game (or went back to the main menu)
        if (!isHost) return;
        this.game = GAMES.includes(msg.game) ? msg.game : null;
        this.snapshot = null;
        this.secret = null;
        if (this.game === null) this.pruneDisconnected();
        this.broadcast(JSON.stringify({ type: "event", event: "nav", game: this.game }), [conn.id]);
        this.broadcastState();
        return;
      }
      case "snapshot": {
        if (!isHost) return;
        this.snapshot = msg.data ?? null;
        this.broadcast(JSON.stringify({ type: "event", event: "snapshot", data: this.snapshot }), [conn.id]);
        return;
      }
      case "secret": {
        if (!isHost) return;
        this.secret = msg.data ?? null;
        return;
      }
      case "private": {
        if (!isHost) return;
        const to = Number(msg.to);
        if (!Number.isInteger(to)) return;
        this.sendToSlot(to, { type: "event", event: "private", data: msg.data ?? null });
        return;
      }
      case "action": {
        if (isHost) return; // the host applies its own actions locally
        if (typeof msg.action !== "string" || msg.action.length > 40) return;
        this.sendToHost({
          type: "event",
          event: "action",
          from: slot,
          name: this.players[slot]?.name ?? "",
          action: msg.action,
          payload: msg.payload ?? null
        });
        return;
      }
      default:
        return;
    }
  }

  handleJoin(conn: Connection, msg: any) {
    const id = String(msg.playerId ?? "").slice(0, 64);
    if (id.length < 8) return this.err(conn, "معرّف اللاعب غير صالح");

    let p = this.players.find((x) => x.id === id);
    if (!p) {
      if (this.players.length >= MAX_PLAYERS) return this.err(conn, "الغرفة ممتلئة");
      p = { id, name: this.uniqueName(this.cleanName(msg.name), id), connected: true };
      this.players.push(p);
    } else {
      p.connected = true;
      p.name = this.uniqueName(this.cleanName(msg.name), id);
    }

    // a fresh connection of the same player replaces the old one (refresh / second tab)
    for (const [cid, owner] of [...this.connToPlayer]) {
      if (owner === id && cid !== conn.id) {
        this.connToPlayer.delete(cid);
        try {
          this.getConnection(cid)?.close(4000, "replaced");
        } catch {}
      }
    }
    this.connToPlayer.set(conn.id, id);

    // first player, or the previous host is gone -> this player hosts
    const hostPlayer = this.players.find((x) => x.id === this.hostId);
    const becameHost = !this.hostId || !hostPlayer || !hostPlayer.connected;
    if (becameHost) this.hostId = id;

    this.broadcastState();

    if (becameHost) {
      // resume a running game from the stored snapshot
      if (this.game) this.sendPromoted(id);
    } else {
      // catch the newcomer up
      this.sendTo(conn.id, { type: "event", event: "nav", game: this.game });
      if (this.snapshot) this.sendTo(conn.id, { type: "event", event: "snapshot", data: this.snapshot });
      // let the host know somebody (re)joined, so it can resend private data (impostor roles)
      this.sendToHost({ type: "event", event: "peer_joined", slot: this.slotOf(id) });
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const res = await routePartykitRequest(request, env as unknown as Record<string, unknown>);
    if (res) return res;
    return env.ASSETS.fetch(request);
  }
};
