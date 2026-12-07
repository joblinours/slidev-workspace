/**
 * WebSocket relay that lets several devices (e.g. presenter on an iPad,
 * display on a PC) share Slidev's synced state for statically built decks.
 *
 * Protocol (JSON text frames):
 *   client → server  { channel: string, state: unknown }
 *   server → client  { channel: string, state: unknown }
 * One room per deck (`/api/sync?room=<deck>`). The last state of each
 * channel is kept and replayed to newcomers so a late device jumps straight
 * to the current slide.
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";

export const SYNC_PATH = "/api/sync";
export const MAX_MESSAGE_BYTES = 256 * 1024;
const ROOM_NAME = /^[a-z0-9][a-z0-9/_-]{0,127}$/i;
const PING_INTERVAL_MS = 30_000;
const ROOM_TTL_MS = 60 * 60 * 1000;

interface Room {
  clients: Set<WebSocket>;
  /** Last state per channel, replayed to newcomers. */
  states: Map<string, string>;
  emptySince?: number;
}

export interface SyncRelay {
  wss: WebSocketServer;
  rooms: Map<string, Room>;
  close(): void;
}

export function isValidRoom(room: string | null): room is string {
  return !!room && ROOM_NAME.test(room) && !room.includes("..");
}

/** Attach the relay to an HTTP server (handles `upgrade` on SYNC_PATH). */
export function attachSyncRelay(server: Server): SyncRelay {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
  });
  const rooms = new Map<string, Room>();
  const alive = new WeakMap<WebSocket, boolean>();

  const getRoom = (name: string): Room => {
    let room = rooms.get(name);
    if (!room) {
      room = { clients: new Set(), states: new Map() };
      rooms.set(name, room);
    }
    return room;
  };

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const roomName = url.searchParams.get("room");
    if (url.pathname !== SYNC_PATH || !isValidRoom(roomName)) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const room = getRoom(roomName);
      room.clients.add(ws);
      room.emptySince = undefined;
      alive.set(ws, true);

      // Replay the current state so the newcomer catches up.
      for (const [channel, state] of room.states) {
        ws.send(`{"channel":${JSON.stringify(channel)},"state":${state}}`);
      }

      ws.on("pong", () => alive.set(ws, true));
      ws.on("message", (data, isBinary) => {
        if (isBinary) return;
        let msg: { channel?: unknown; state?: unknown };
        try {
          msg = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (typeof msg.channel !== "string" || msg.channel.length > 256) {
          return;
        }
        const state = JSON.stringify(msg.state ?? null);
        room.states.set(msg.channel, state);
        const frame = `{"channel":${JSON.stringify(msg.channel)},"state":${state}}`;
        for (const client of room.clients) {
          if (client !== ws && client.readyState === client.OPEN) {
            client.send(frame);
          }
        }
      });
      ws.on("close", () => {
        room.clients.delete(ws);
        if (room.clients.size === 0) room.emptySince = Date.now();
      });
      ws.on("error", () => ws.terminate());
    });
  });

  // Drop dead sockets and forget rooms left empty for a long time.
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.get(ws)) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
    const now = Date.now();
    for (const [name, room] of rooms) {
      if (room.emptySince && now - room.emptySince > ROOM_TTL_MS) {
        rooms.delete(name);
      }
    }
  }, PING_INTERVAL_MS);
  timer.unref();

  return {
    wss,
    rooms,
    close() {
      clearInterval(timer);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
