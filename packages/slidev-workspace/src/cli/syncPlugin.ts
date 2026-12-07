/**
 * Cross-device sync for statically built decks.
 *
 * In a static build Slidev only syncs presenter ↔ display through
 * BroadcastChannel (same browser). This Vite plugin appends a small client to
 * `@slidev/client/main.ts` that registers an extra sync method (public
 * `addSyncMethod` API) talking to the workspace WebSocket relay
 * (src/scripts/syncRelay.ts). Slidev's own logic (setup/root.ts) then makes
 * the display follow the presenter, whatever the device.
 */

/** Client code appended to @slidev/client/main.ts (plain JS, valid TS). */
export function syncClientCode(apiPath: string, room: string): string {
  return `
import { addSyncMethod as __swAddSyncMethod } from "./state/syncState";
(() => {
  if (typeof WebSocket === "undefined" || location.protocol === "file:") return;
  const url = (location.protocol === "https:" ? "wss://" : "ws://") + location.host
    + ${JSON.stringify(apiPath)} + "?room=" + encodeURIComponent(${JSON.stringify(room)});
  const handlers = new Map();
  const pending = new Map();
  // States received before the app is ready (late joiner): Slidev's first
  // navigation would override them, so they are applied once loaded.
  const received = new Map();
  let ready = false;
  const flushReceived = () => {
    for (const [channel, state] of received) {
      const onUpdate = handlers.get(channel);
      if (onUpdate) {
        onUpdate(state);
        received.delete(channel);
      }
    }
  };
  const markReady = () => setTimeout(() => { ready = true; flushReceived(); }, 500);
  if (document.readyState === "complete") markReady();
  else window.addEventListener("load", markReady, { once: true });
  let ws;
  let delay = 1000;
  const send = (channel, state) => ws.send(JSON.stringify({ channel, state }));
  const connect = () => {
    try { ws = new WebSocket(url); } catch { return; }
    ws.onopen = () => {
      delay = 1000;
      for (const [channel, state] of pending) send(channel, state);
      pending.clear();
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (!msg.state || typeof msg.state !== "object") return;
        const onUpdate = handlers.get(msg.channel);
        if (ready && onUpdate) onUpdate(msg.state);
        else received.set(msg.channel, msg.state);
      } catch {}
    };
    ws.onclose = () => {
      setTimeout(connect, delay);
      delay = Math.min(delay * 2, 10000);
    };
  };
  connect();
  __swAddSyncMethod({
    enabled: true,
    init(channelKey, onUpdate, _state, persist) {
      if (persist) return undefined;
      handlers.set(channelKey, onUpdate);
      if (ready) setTimeout(flushReceived, 0);
      return (state, updating) => {
        if (updating) return; // change received from another device
        const snapshot = JSON.parse(JSON.stringify(state));
        if (ws && ws.readyState === 1) send(channelKey, snapshot);
        else pending.set(channelKey, snapshot);
      };
    },
  });
})();
`;
}

/** Vite plugin (source code, self-contained) injecting the sync client. */
export function syncPluginSource(apiPath: string, room: string): string {
  return `{
  name: "slidev-workspace-sync",
  enforce: "pre",
  transform(code, id) {
    if (!/[\\\\/]@slidev[\\\\/]client[\\\\/]main\\.ts$/.test(id.split("?")[0])) return null;
    return { code: code + ${JSON.stringify(syncClientCode(apiPath, room))}, map: null };
  },
}`;
}
