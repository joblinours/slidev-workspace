/**
 * Cross-device sync for statically built decks.
 *
 * In a static build Slidev only syncs presenter ↔ display through
 * BroadcastChannel (same browser). This Vite plugin appends to
 * `@slidev/client/main.ts` a call to the workspace sync client
 * (src/sync-client, shipped as dist/sync-client.js), which:
 *  - registers an extra Slidev sync method talking to the WebSocket relay
 *    (src/scripts/syncRelay.ts) so the display follows the presenter on any
 *    device;
 *  - replays the presenter's interactions with the slides' components.
 */
import { join } from "node:path";

import { packageRoot } from "./constants";

/** Absolute path of the browser bundle built from src/sync-client. */
export const SYNC_CLIENT_PATH = join(packageRoot, "dist", "sync-client.js");

/** Vite plugin (source code, self-contained) injecting the sync client. */
export function syncPluginSource(
  apiPath: string,
  room: string,
  clientPath = SYNC_CLIENT_PATH,
): string {
  return `(() => {
  const CLIENT = ${JSON.stringify(clientPath)};
  const OPTIONS = ${JSON.stringify({ apiPath, room })};
  return {
    name: "slidev-workspace-sync",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0].split("\\\\").join("/");
      if (!file.endsWith("/@slidev/client/main.ts")) return null;
      const syncState = file.slice(0, -"main.ts".length) + "state/syncState.ts";
      const injected = [
        "import { addSyncMethod as __swAddSyncMethod } from " + JSON.stringify(syncState) + ";",
        "import { startWorkspaceSync as __swStart } from " + JSON.stringify(CLIENT) + ";",
        "__swStart(Object.assign(" + JSON.stringify(OPTIONS) + ", { addSyncMethod: __swAddSyncMethod }));",
      ];
      return { code: code + "\\n" + injected.join("\\n") + "\\n", map: null };
    },
  };
})()`;
}
