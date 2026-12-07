/**
 * Run a Slidev build on a temporary copy of a deck, with extra Vite plugins
 * injected, so the deck folder itself (often a git clone) is never modified.
 */
import {
  cpSync,
  existsSync,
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

const COPY_EXCLUDE = new Set(["node_modules", "dist", ".git", ".slidev"]);
const VITE_CONFIG_NAMES = [
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.js",
  "vite.config.mjs",
];

export interface TempDeckOptions {
  /** Vite plugin object literals, as source code (must be self-contained). */
  plugins: string[];
  /** Optional rewrite of slides.md in the copy. */
  transformSlides?: (content: string) => string;
}

/**
 * Write `vite.config.mjs` adding `plugins`; an existing deck config is kept
 * (renamed `vite.config.user.*`) and merged.
 */
export function writeViteConfig(dir: string, plugins: string[]): void {
  const list = `[${plugins.join(",\n")}]`;
  const existing = VITE_CONFIG_NAMES.find((name) =>
    existsSync(join(dir, name)),
  );
  if (!existing) {
    writeFileSync(
      join(dir, "vite.config.mjs"),
      `export default { plugins: ${list} };\n`,
    );
    return;
  }
  const userName = existing.replace("vite.config", "vite.config.user");
  renameSync(join(dir, existing), join(dir, userName));
  writeFileSync(
    join(dir, "vite.config.mjs"),
    `import userConfig from "./${userName}";
const injected = ${list};
export default async (env) => {
  const base = typeof userConfig === "function" ? await userConfig(env) : (userConfig ?? {});
  return { ...base, plugins: [...(base.plugins ?? []), ...injected] };
};
`,
  );
}

export function runCommand(
  cmd: string,
  args: string[],
  cwd: string,
): Promise<void> {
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
 * Copy the deck sources to a temp dir (node_modules symlinked), inject the
 * plugins, run `fn(workDir)` and always clean up.
 */
export async function withTempDeck<T>(
  slideDir: string,
  options: TempDeckOptions,
  fn: (workDir: string) => Promise<T>,
): Promise<T> {
  const nodeModules = join(slideDir, "node_modules");
  if (!existsSync(nodeModules)) {
    throw new Error(`node_modules manquant dans ${slideDir}`);
  }

  const workDir = mkdtempSync(join(tmpdir(), "slidev-build-"));
  try {
    cpSync(slideDir, workDir, {
      recursive: true,
      filter: (src) => src === slideDir || !COPY_EXCLUDE.has(basename(src)),
    });
    symlinkSync(
      realpathSync(nodeModules),
      join(workDir, "node_modules"),
      "dir",
    );

    if (options.transformSlides) {
      const slidesPath = join(workDir, "slides.md");
      writeFileSync(
        slidesPath,
        options.transformSlides(readFileSync(slidesPath, "utf8")),
      );
    }
    writeViteConfig(workDir, options.plugins);

    return await fn(workDir);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
