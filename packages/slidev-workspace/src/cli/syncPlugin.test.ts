// @vitest-environment node
import { describe, it, expect } from "vitest";

import { syncPluginSource } from "./syncPlugin";

type Plugin = {
  name: string;
  transform: (code: string, id: string) => { code: string } | null;
};

function evalPlugin(source: string): Plugin {
  return new Function(`return ${source};`)() as Plugin;
}

describe("syncPluginSource", () => {
  const plugin = evalPlugin(
    syncPluginSource(
      "/slides/api/sync",
      'mon "deck"',
      "/app/dist/sync-client.js",
    ),
  );

  it("only transforms @slidev/client/main.ts", () => {
    expect(plugin.name).toBe("slidev-workspace-sync");
    expect(plugin.transform("x", "/a/node_modules/vue/index.js")).toBeNull();
  });

  it("appends the sync client start with escaped options", () => {
    const result = plugin.transform(
      "main()",
      "/n/.pnpm/@slidev+client@52/node_modules/@slidev/client/main.ts?v=1",
    )!;
    expect(result.code).toContain(
      'from "/n/.pnpm/@slidev+client@52/node_modules/@slidev/client/state/syncState.ts";',
    );
    expect(result.code).toContain('from "/app/dist/sync-client.js";');
    expect(result.code).toContain(
      '__swStart(Object.assign({"apiPath":"/slides/api/sync","room":"mon \\"deck\\""}',
    );
  });

  it("handles Windows paths", () => {
    const result = plugin.transform(
      "m",
      "C:\\deck\\node_modules\\@slidev\\client\\main.ts",
    );
    expect(result?.code).toContain(
      '"C:/deck/node_modules/@slidev/client/state/syncState.ts"',
    );
  });
});
