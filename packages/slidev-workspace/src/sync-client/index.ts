/**
 * Browser client injected into every deck built by the workspace (see
 * src/cli/syncPlugin.ts). It connects to the workspace WebSocket relay
 * (src/scripts/syncRelay.ts) and:
 *  1. registers an extra Slidev sync method (public `addSyncMethod` API) so the
 *     navigation state (slide, clicks, timer, drawings) is shared across
 *     devices, not only between tabs of one browser;
 *  2. replays the presenter's interactions with the slides' own components
 *     (see ./interactions.ts).
 */
import {
  INTERACTIONS_CHANNEL,
  createInteractionSync,
  isPresenterPage,
  type InteractionLog,
} from "./interactions";

type OnUpdate = (state: object) => void;
type SyncWrite = (state: object, updating?: boolean) => void;

export interface SlidevSync {
  enabled?: boolean;
  init: (
    channelKey: string,
    onUpdate: OnUpdate,
    state: object,
    persist?: boolean,
  ) => SyncWrite | undefined;
}

export interface WorkspaceSyncOptions {
  /** Relay endpoint path, e.g. "/slides/api/sync". */
  apiPath: string;
  /** Room = deck name. */
  room: string;
  addSyncMethod: (sync: SlidevSync) => void;
}

/** One reconnecting WebSocket shared by every channel. */
function createConnection(url: string) {
  const handlers = new Map<string, OnUpdate>();
  const pending = new Map<string, unknown>();
  // States received before the app is ready (late joiner): Slidev's first
  // navigation would override them, so they are applied once loaded.
  const received = new Map<string, object>();
  let ready = false;
  let ws: WebSocket | undefined;
  let delay = 1000;

  const flushReceived = () => {
    for (const [channel, state] of received) {
      const onUpdate = handlers.get(channel);
      if (onUpdate) {
        received.delete(channel);
        onUpdate(state);
      }
    }
  };
  const markReady = () =>
    setTimeout(() => {
      ready = true;
      flushReceived();
    }, 500);
  if (document.readyState === "complete") markReady();
  else window.addEventListener("load", markReady, { once: true });

  const rawSend = (channel: string, state: unknown) =>
    ws!.send(JSON.stringify({ channel, state }));

  const connect = () => {
    try {
      ws = new WebSocket(url);
    } catch {
      return;
    }
    ws.onopen = () => {
      delay = 1000;
      for (const [channel, state] of pending) rawSend(channel, state);
      pending.clear();
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (!msg.state || typeof msg.state !== "object") return;
        const onUpdate = handlers.get(msg.channel);
        if (ready && onUpdate) onUpdate(msg.state);
        else received.set(msg.channel, msg.state);
      } catch {
        // ignore malformed frames
      }
    };
    ws.onclose = () => {
      setTimeout(connect, delay);
      delay = Math.min(delay * 2, 10000);
    };
  };
  connect();

  return {
    on(channel: string, onUpdate: OnUpdate) {
      handlers.set(channel, onUpdate);
      if (ready) setTimeout(flushReceived, 0);
    },
    send(channel: string, state: unknown) {
      if (ws && ws.readyState === WebSocket.OPEN) rawSend(channel, state);
      else pending.set(channel, state); // only the latest state matters
    },
  };
}

export function startWorkspaceSync(options: WorkspaceSyncOptions): void {
  if (typeof WebSocket === "undefined" || location.protocol === "file:") return;
  const url =
    (location.protocol === "https:" ? "wss://" : "ws://") +
    location.host +
    options.apiPath +
    "?room=" +
    encodeURIComponent(options.room);
  const conn = createConnection(url);

  // 1. Slidev's own shared state (navigation, timer, drawings…).
  options.addSyncMethod({
    enabled: true,
    init(channelKey, onUpdate, _state, persist) {
      if (persist) return undefined;
      conn.on(channelKey, onUpdate);
      return (state, updating) => {
        if (updating) return; // change received from another device
        conn.send(channelKey, JSON.parse(JSON.stringify(state)));
      };
    },
  });

  // 2. Interactions with the slides' components (presenter → others).
  const interactions = createInteractionSync({
    record: () => isPresenterPage(location),
    send: (log) => conn.send(INTERACTIONS_CHANNEL, log),
  });
  conn.on(INTERACTIONS_CHANNEL, (state) =>
    interactions.receive(state as InteractionLog),
  );
}
