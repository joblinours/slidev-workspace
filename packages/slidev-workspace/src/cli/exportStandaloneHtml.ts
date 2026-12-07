/**
 * "HTML interactif" export: rebuilds a deck as ONE self-contained HTML file
 * (single JS chunk, hash router, everything inlined) that can be shared and
 * opened by double-click, offline, with full Slidev navigation.
 *
 * The build runs in a temporary copy of the deck so the original folder is
 * never modified (no race with the git-pull cron or regular builds).
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { buildStandaloneHtml } from "./standaloneInline";
import { runCommand, withTempDeck } from "./tempDeck";

export const STANDALONE_FILE = "export-standalone.html";

/**
 * Vite plugin injected in the temporary copy. Self-contained (no imports) so it
 * does not depend on the deck's node_modules.
 */
const STANDALONE_PLUGIN = `{
  name: "slidev-workspace-standalone",
  enforce: "post",
  config() {
    return {
      build: {
        assetsInlineLimit: () => true,
        cssCodeSplit: false,
        modulePreload: false,
      },
    };
  },
  // Runs after Slidev's own rollupOptions: one chunk, no dynamic imports.
  outputOptions(opts) {
    const out = { ...opts, inlineDynamicImports: true };
    delete out.manualChunks;
    return out;
  },
}`;

/** Force `routerMode: hash` in the slides.md headmatter (needed for file://). */
export function withHashRouter(slidesMd: string): string {
  const match = slidesMd.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n/);
  if (!match) return `---\nrouterMode: hash\n---\n\n${slidesMd}`;
  const fm = (parseYaml(match[1]) ?? {}) as Record<string, unknown>;
  fm.routerMode = "hash";
  // Remote download button makes no sense offline.
  delete fm.download;
  return slidesMd.replace(
    match[0],
    () => `---\n${stringifyYaml(fm, { lineWidth: 0 })}---\n`,
  );
}

/**
 * Build `<outputSlideDir>/export-standalone.html` for the deck in `slideDir`.
 * Returns the path of the generated file.
 */
export async function exportStandaloneHtml(
  slideDir: string,
  outputSlideDir: string,
  slideName: string,
): Promise<string> {
  const slidevBin = join(slideDir, "node_modules", ".bin", "slidev");
  if (!existsSync(slidevBin)) {
    throw new Error(
      `Slidev n'est pas installé pour ${slideName} (node_modules manquant).`,
    );
  }

  return withTempDeck(
    slideDir,
    { plugins: [STANDALONE_PLUGIN], transformSlides: withHashRouter },
    async (workDir) => {
      // Relative base so nothing points to /slides/<deck>/. No sync plugin:
      // there is no server behind a file:// page.
      console.log(`🧩 Building standalone HTML: ${slideName}`);
      await runCommand(
        join(workDir, "node_modules", ".bin", "slidev"),
        ["build", "slides.md", "--base", "./", "--out", "dist"],
        workDir,
      );

      // Inline everything into one file.
      const html = await buildStandaloneHtml(join(workDir, "dist"), {
        log: (msg) => console.warn(msg),
      });
      mkdirSync(outputSlideDir, { recursive: true });
      const dest = join(outputSlideDir, STANDALONE_FILE);
      writeFileSync(dest, html);
      console.log(
        `✅ Standalone HTML exported: ${slideName} (${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)} Mo)`,
      );
      return dest;
    },
  );
}
