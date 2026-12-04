/**
 * "HTML interactif" export: rebuilds a deck as ONE self-contained HTML file
 * (single JS chunk, hash router, everything inlined) that can be shared and
 * opened by double-click, offline, with full Slidev navigation.
 *
 * The build runs in a temporary copy of the deck so the original folder is
 * never modified (no race with the git-pull cron or regular builds).
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { spawn } from "node:child_process";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { buildStandaloneHtml } from "./standaloneInline";

export const STANDALONE_FILE = "export-standalone.html";

const COPY_EXCLUDE = new Set(["node_modules", "dist", ".git", ".slidev"]);
const VITE_CONFIG_NAMES = [
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.js",
  "vite.config.mjs",
];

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

function writeViteConfig(dir: string): void {
  const existing = VITE_CONFIG_NAMES.find((name) =>
    existsSync(join(dir, name)),
  );
  if (!existing) {
    writeFileSync(
      join(dir, "vite.config.mjs"),
      `export default { plugins: [${STANDALONE_PLUGIN}] };\n`,
    );
    return;
  }
  // Keep the deck's own config and append our plugin to it.
  const userName = existing.replace("vite.config", "vite.config.user");
  renameSync(join(dir, existing), join(dir, userName));
  writeFileSync(
    join(dir, "vite.config.mjs"),
    `import userConfig from "./${userName}";
const standalone = ${STANDALONE_PLUGIN};
export default async (env) => {
  const base = typeof userConfig === "function" ? await userConfig(env) : (userConfig ?? {});
  return { ...base, plugins: [...(base.plugins ?? []), standalone] };
};
`,
  );
}

function run(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolvePromise()
        : reject(
            new Error(`${basename(cmd)} ${args.join(" ")} exited with ${code}`),
          ),
    );
  });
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

  const workDir = mkdtempSync(join(tmpdir(), "slidev-standalone-"));
  try {
    // 1. Temporary copy of the deck (sources only) + shared node_modules.
    cpSync(slideDir, workDir, {
      recursive: true,
      filter: (src) => src === slideDir || !COPY_EXCLUDE.has(basename(src)),
    });
    symlinkSync(
      realpathSync(join(slideDir, "node_modules")),
      join(workDir, "node_modules"),
      "dir",
    );

    // 2. Hash router + single-chunk build config.
    const slidesPath = join(workDir, "slides.md");
    writeFileSync(slidesPath, withHashRouter(readFileSync(slidesPath, "utf8")));
    writeViteConfig(workDir);

    // 3. Build with a relative base so nothing points to /slides/<deck>/.
    console.log(`🧩 Building standalone HTML: ${slideName}`);
    await run(
      join(workDir, "node_modules", ".bin", "slidev"),
      ["build", "slides.md", "--base", "./", "--out", "dist"],
      workDir,
    );

    // 4. Inline everything into one file.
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
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
