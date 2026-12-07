// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";

import {
  attachSyncRelay,
  isValidRoom,
  MAX_MESSAGE_BYTES,
  type SyncRelay,
} from "./syncRelay";

let server: http.Server;
let relay: SyncRelay;
let port: number;
const sockets: WebSocket[] = [];

function connect(
  room: string,
): Promise<{ ws: WebSocket; messages: unknown[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/sync?room=${room}`);
    const messages: unknown[] = [];
    sockets.push(ws);
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    ws.on("open", () => resolve({ ws, messages }));
    ws.on("error", reject);
  });
}

const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  server = http.createServer();
  relay = attachSyncRelay(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  sockets.splice(0).forEach((ws) => ws.terminate());
  relay.close();
  await new Promise((r) => server.close(r));
});

describe("syncRelay", () => {
  it("validates room names", () => {
    expect(isValidRoom("mon-deck")).toBe(true);
    expect(isValidRoom("cat/mon_deck")).toBe(true);
    expect(isValidRoom(null)).toBe(false);
    expect(isValidRoom("../etc")).toBe(false);
    expect(isValidRoom("a b")).toBe(false);
  });

  it("relays messages to the other clients of the room only", async () => {
    const presenter = await connect("deck-a");
    const display = await connect("deck-a");
    const other = await connect("deck-b");

    presenter.ws.send(
      JSON.stringify({ channel: "T - shared", state: { page: 2 } }),
    );
    await tick();

    expect(display.messages).toEqual([
      { channel: "T - shared", state: { page: 2 } },
    ]);
    expect(presenter.messages).toEqual([]);
    expect(other.messages).toEqual([]);
  });

  it("replays the last state of each channel to newcomers", async () => {
    const presenter = await connect("deck-a");
    presenter.ws.send(
      JSON.stringify({ channel: "shared", state: { page: 2 } }),
    );
    presenter.ws.send(
      JSON.stringify({ channel: "shared", state: { page: 3 } }),
    );
    presenter.ws.send(
      JSON.stringify({ channel: "drawings", state: { 1: "x" } }),
    );
    await tick();

    const late = await connect("deck-a");
    await tick();
    expect(late.messages).toEqual([
      { channel: "shared", state: { page: 3 } },
      { channel: "drawings", state: { 1: "x" } },
    ]);
  });

  it("ignores invalid JSON and closes on oversized messages", async () => {
    const a = await connect("deck-a");
    const b = await connect("deck-a");
    a.ws.send("not json");
    await tick();
    expect(b.messages).toEqual([]);

    const closed = new Promise<number>((r) =>
      a.ws.on("close", (code) => r(code)),
    );
    a.ws.send("x".repeat(MAX_MESSAGE_BYTES + 1));
    expect(await closed).toBe(1009);
  });

  it("rejects connections with an invalid room", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/sync?room=..%2Fetc`);
    sockets.push(ws);
    const result = await new Promise<string>((r) => {
      ws.on("open", () => r("open"));
      ws.on("error", () => r("error"));
    });
    expect(result).toBe("error");
  });
});
