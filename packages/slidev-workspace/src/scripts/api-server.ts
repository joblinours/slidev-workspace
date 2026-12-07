#!/usr/bin/env node
/**
 * Standalone HTTP API server for production use.
 * Nginx proxies /api/ → http://localhost:3099/ in the Docker container.
 *
 * Routes:
 *   POST /api/slides/tags            – update tags in slides.md + rebuild workspace SPA
 *   GET  /api/slides/export-status   – check which export files exist for a slide
 *   POST /api/slides/export          – generate an export on-demand
 *   POST /api/slides/upload?name=x   – import a deck from a .zip (raw body)
 *   GET  /api/slides/upload-status   – build status of an imported deck
 *   DELETE /api/slides/upload?name=x – remove an imported deck
 *   WS   /api/sync?room=<deck>       – presenter ↔ display sync relay
 */
import http from "http";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
} from "fs";
import { join, resolve, sep } from "path";
import { fileURLToPath } from "url";
import { execFileSync, spawn } from "child_process";
import { randomBytes } from "crypto";
import { dirname } from "path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { exportSingleSlide } from "../cli/export.js";
import { loadConfig, resolveSlidesDirs } from "./config.js";
import { attachSyncRelay } from "./syncRelay.js";
import { collectSlides } from "./collectSlides.js";
import {
  extractAndValidateDeckZip,
  isValidDeckName,
  MAX_ZIP_BYTES,
} from "./deckImport.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = join(__dirname, "cli.js");
const WORKSPACE_CWD = process.env.SLIDEV_WORKSPACE_CWD || "/workspace";

const PORT = 3099;

// Simple mutex — tracks which slides are currently exporting
const exportingSlides = new Set<string>();

/** Separate volume where decks imported from the web UI are stored. */
const UPLOADS_DIR = resolve(process.env.UPLOADS_DIR || "/workspace/uploads");
/** Staging area inside the uploads volume (same FS → atomic rename). */
const UPLOADS_TMP_DIR = join(UPLOADS_DIR, ".import-tmp");
/** Names that would collide with the workspace SPA output in dist/. */
const RESERVED_NAMES = new Set(["api", "assets", "index", "favicon"]);

/** All slides directories: the GitHub clone + the uploads volume. */
function collectSlidesDirs(): string[] {
  const config = loadConfig(WORKSPACE_CWD);
  const dirs = resolveSlidesDirs(config, WORKSPACE_CWD);
  const fallback = process.env.SLIDES_EFFECTIVE_DIR;
  if (fallback && !dirs.includes(resolve(fallback))) dirs.unshift(fallback);
  if (dirs.length === 0) {
    console.error("❌ No slides directory configured");
    process.exit(1);
  }
  return dirs;
}

// ── Deck import (zip) ──────────────────────────────────────────────────────

type ImportStatus = "queued" | "building" | "done" | "failed";
const importJobs = new Map<string, { status: ImportStatus; log: string[] }>();
let importQueue: Promise<void> = Promise.resolve();

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

/** Run the workspace CLI, appending its output to the job log. */
function runCli(args: string[], log: string[]): Promise<number> {
  return new Promise((resolvePromise) => {
    const child = spawn("node", [CLI_PATH, ...args], {
      env: { ...process.env, SLIDEV_WORKSPACE_CWD: WORKSPACE_CWD },
    });
    const onData = (chunk: Buffer) => {
      const text = chunk.toString();
      process.stdout.write(text);
      log.push(...text.split("\n").filter(Boolean));
      if (log.length > 200) log.splice(0, log.length - 200);
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (err) => {
      log.push(String(err));
      resolvePromise(1);
    });
    child.on("close", (code) => resolvePromise(code ?? 1));
  });
}

/** Queue a job so that only one import build runs at a time. */
function enqueue(task: () => Promise<void>): void {
  importQueue = importQueue.then(task).catch((err) => {
    console.error("❌ Import job error:", err);
  });
}

function enqueueImportBuild(name: string): void {
  const job = { status: "queued" as ImportStatus, log: [] as string[] };
  importJobs.set(name, job);
  enqueue(async () => {
    job.status = "building";
    console.log(`📥 Building imported deck: ${name}`);
    const code = await runCli(["build", name], job.log);
    const built = existsSync(join(resolveOutputSlideDir(name), "index.html"));
    if (code !== 0 || !built) {
      job.status = "failed";
      job.log.push(`❌ Build du deck "${name}" en échec.`);
      return;
    }
    job.status = "done";
    // PDF/PPTX exports are best-effort and run after the deck is available.
    await runCli(["export", name], job.log);
  });
}

/** Read the raw request body, rejecting anything larger than `limit`. */
function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolvePromise, reject) => {
    const declared = Number(req.headers["content-length"] || 0);
    if (declared > limit) {
      reject(Object.assign(new Error("Payload too large"), { status: 413 }));
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolvePromise(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** package.json names of every existing deck (they must stay unique). */
function existingPackageNames(): Set<string> {
  const config = loadConfig(WORKSPACE_CWD);
  const names = new Set<string>();
  for (const { slideDir } of collectSlides({
    slidesDirs: collectSlidesDirs(),
    exclude: config.exclude,
  })) {
    try {
      const pkg = JSON.parse(
        readFileSync(join(slideDir, "package.json"), "utf8"),
      ) as { name?: string };
      if (pkg.name) names.add(pkg.name);
    } catch {
      // no / invalid package.json → ignore
    }
  }
  return names;
}

/** True if a deck (or any folder) with this name already exists somewhere. */
function deckNameTaken(name: string): boolean {
  return (
    RESERVED_NAMES.has(name) ||
    collectSlidesDirs().some((dir) => existsSync(join(dir, name))) ||
    existsSync(resolveOutputSlideDir(name))
  );
}

async function handleUpload(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  name: string,
): Promise<void> {
  if (!isValidDeckName(name)) {
    sendJson(res, 400, {
      errors: [
        "Nom de deck invalide : lettres minuscules, chiffres, - et _ (64 caractères max).",
      ],
    });
    req.resume();
    return;
  }
  if (deckNameTaken(name) || importJobs.get(name)?.status === "building") {
    sendJson(res, 409, {
      errors: [`Un deck nommé "${name}" existe déjà. Choisissez un autre nom.`],
    });
    req.resume();
    return;
  }

  let body: Buffer;
  try {
    body = await readBody(req, MAX_ZIP_BYTES);
  } catch (err) {
    const status = (err as { status?: number }).status ?? 400;
    sendJson(res, status, {
      errors: [
        status === 413
          ? `Archive trop volumineuse (max ${MAX_ZIP_BYTES / 1024 / 1024} Mo).`
          : "Lecture de l'archive impossible.",
      ],
    });
    return;
  }

  const result = extractAndValidateDeckZip(new Uint8Array(body), {
    existingPackageNames: existingPackageNames(),
  });
  if (!result.ok) {
    sendJson(res, 400, { errors: result.errors, warnings: result.warnings });
    return;
  }

  // Write into a staging dir, then move atomically into the uploads volume.
  mkdirSync(UPLOADS_TMP_DIR, { recursive: true });
  const stagingDir = join(UPLOADS_TMP_DIR, randomBytes(8).toString("hex"));
  const targetDir = join(UPLOADS_DIR, name);
  try {
    for (const [relPath, content] of result.files) {
      const dest = resolve(stagingDir, relPath);
      if (!dest.startsWith(stagingDir + sep)) {
        throw new Error(`Unsafe path in archive: ${relPath}`);
      }
      mkdirSync(resolve(dest, ".."), { recursive: true });
      writeFileSync(dest, content);
    }
    if (deckNameTaken(name)) {
      throw Object.assign(new Error("exists"), { status: 409 });
    }
    renameSync(stagingDir, targetDir);
  } catch (err) {
    rmSync(stagingDir, { recursive: true, force: true });
    if ((err as { status?: number }).status === 409) {
      sendJson(res, 409, { errors: [`Un deck nommé "${name}" existe déjà.`] });
      return;
    }
    throw err;
  }

  console.log(`📥 Deck imported into ${targetDir}`);
  enqueueImportBuild(name);
  sendJson(res, 202, { ok: true, name, warnings: result.warnings });
}

function handleDeleteUpload(res: http.ServerResponse, name: string): void {
  if (!isValidDeckName(name) || !existsSync(join(UPLOADS_DIR, name))) {
    sendJson(res, 404, { errors: [`Deck importé introuvable : ${name}`] });
    return;
  }
  const status = importJobs.get(name)?.status;
  if (
    status === "building" ||
    status === "queued" ||
    exportingSlides.has(name)
  ) {
    sendJson(res, 409, { errors: ["Ce deck est en cours de build/export."] });
    return;
  }
  rmSync(join(UPLOADS_DIR, name), { recursive: true, force: true });
  rmSync(resolveOutputSlideDir(name), { recursive: true, force: true });
  importJobs.delete(name);
  console.log(`🗑️ Imported deck removed: ${name}`);
  const job = { status: "queued" as ImportStatus, log: [] as string[] };
  enqueue(async () => {
    await runCli(["build-workspace"], job.log);
  });
  sendJson(res, 200, { ok: true });
}

function updateTagsInFile(fullPath: string, tags: string[]): void {
  const content = readFileSync(fullPath, "utf8");
  const match = content.match(/^---\s*\n([\s\S]*?)\n---\s*\n/);
  if (!match) throw new Error("No frontmatter found in slides.md");

  const frontmatter = parseYaml(match[1]) as Record<string, unknown>;
  if (tags.length > 0) {
    frontmatter.tags = tags;
  } else {
    delete frontmatter.tags;
  }

  const newFm = stringifyYaml(frontmatter, { lineWidth: 0 });
  writeFileSync(
    fullPath,
    content.replace(match[0], `---\n${newFm}---\n`),
    "utf8",
  );
}

/** Resolve the dist output directory for a slide. */
function resolveOutputSlideDir(slideName: string): string {
  const config = loadConfig(WORKSPACE_CWD);
  return resolve(WORKSPACE_CWD, config.outputDir, slideName);
}

/** Find the source directory for a given slide name. */
function findSlideDir(slideName: string): string | null {
  const slidesDirs = collectSlidesDirs();
  for (const slidesDir of slidesDirs) {
    const candidate = join(slidesDir, slideName);
    if (existsSync(join(candidate, "slides.md"))) return candidate;
  }
  return null;
}

// ── HTTP server ─────────────────────────────────────────────────────────────

const server = http.createServer((req, res) => {
  const setCors = () => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  };

  if (req.method === "OPTIONS") {
    setCors();
    res.writeHead(204);
    res.end();
    return;
  }

  // ── Deck import: POST/DELETE /api/slides/upload, GET upload-status ─────
  if (req.url?.startsWith("/api/slides/upload")) {
    setCors();
    const url = new URL(req.url, "http://localhost");
    const name = url.searchParams.get("name") ?? "";

    if (req.method === "GET" && url.pathname === "/api/slides/upload-status") {
      const job = importJobs.get(name);
      if (!job) {
        sendJson(res, 404, { status: "unknown" });
        return;
      }
      sendJson(res, 200, { status: job.status, log: job.log.slice(-30) });
      return;
    }

    if (url.pathname === "/api/slides/upload") {
      if (req.method === "POST") {
        handleUpload(req, res, name).catch((err) => {
          console.error("❌ Upload API error:", err);
          if (!res.headersSent) {
            sendJson(res, 500, { errors: [String(err)] });
          }
        });
        return;
      }
      if (req.method === "DELETE") {
        handleDeleteUpload(res, name);
        return;
      }
    }
  }

  // ── GET /api/slides/export-status?slideName=xxx ────────────────────────
  if (
    req.method === "GET" &&
    req.url?.startsWith("/api/slides/export-status")
  ) {
    setCors();
    const url = new URL(req.url, "http://localhost");
    const slideName = url.searchParams.get("slideName");

    if (!slideName) {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("Missing slideName query parameter");
      return;
    }

    const outputDir = resolveOutputSlideDir(slideName);
    const status = {
      pdf: existsSync(join(outputDir, "export.pdf")),
      pdfDark: existsSync(join(outputDir, "export-dark.pdf")),
      pptx: existsSync(join(outputDir, "export.pptx")),
      pptxDark: existsSync(join(outputDir, "export-dark.pptx")),
      pdfWatermark: existsSync(join(outputDir, "export-watermark.pdf")),
      exporting: exportingSlides.has(slideName),
    };

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(status));
    return;
  }

  // ── POST /api/slides/export ────────────────────────────────────────────
  if (req.method === "POST" && req.url === "/api/slides/export") {
    setCors();
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      (async () => {
        try {
          const { slideName, format, watermarkText } = JSON.parse(body) as {
            slideName: string;
            format:
              | "pdf"
              | "pptx"
              | "pdf-dark"
              | "pptx-dark"
              | "pdf-watermark"
              | "html";
            watermarkText?: string;
          };

          if (!slideName || !format) {
            res.writeHead(400, { "Content-Type": "text/plain" });
            res.end("Missing slideName or format");
            return;
          }

          if (exportingSlides.has(slideName)) {
            res.writeHead(409, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: "Export already in progress for this slide",
              }),
            );
            return;
          }

          const slideDir = findSlideDir(slideName);
          if (!slideDir) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            res.end(`Slide not found: ${slideName}`);
            return;
          }

          const outputSlideDir = resolveOutputSlideDir(slideName);
          exportingSlides.add(slideName);

          try {
            await exportSingleSlide(
              slideDir,
              outputSlideDir,
              slideName,
              format,
              watermarkText,
            );
          } finally {
            exportingSlides.delete(slideName);
          }

          // Build file URL relative to the workspace base URL
          const config = loadConfig(WORKSPACE_CWD);
          const baseUrl = config.baseUrl.endsWith("/")
            ? config.baseUrl
            : config.baseUrl + "/";
          const fileNames: Record<typeof format, string> = {
            pdf: "export.pdf",
            "pdf-dark": "export-dark.pdf",
            pptx: "export.pptx",
            "pptx-dark": "export-dark.pptx",
            "pdf-watermark": "export-watermark.pdf",
            html: "export-standalone.html",
          };
          const fileUrl = `${baseUrl}${slideName}/${fileNames[format]}`;

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, fileUrl }));
        } catch (err) {
          exportingSlides.delete(""); // cleanup (no-op if already deleted)
          console.error("❌ Export API error:", err);
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end(String(err));
        }
      })();
    });
    return;
  }

  // ── POST /api/slides/tags ───────────────────────────────────────────────
  if (req.method === "POST" && req.url === "/api/slides/tags") {
    setCors();
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      try {
        const { path: slidePath, tags } = JSON.parse(body) as {
          path: string;
          tags: string[];
        };

        if (typeof slidePath !== "string" || !Array.isArray(tags)) {
          res.writeHead(400, { "Content-Type": "text/plain" });
          res.end("Invalid payload: path and tags required");
          return;
        }

        const slidesDirs = collectSlidesDirs();
        let found = false;

        for (const slidesDir of slidesDirs) {
          const fullPath = join(slidesDir, slidePath, "slides.md");
          if (existsSync(fullPath)) {
            updateTagsInFile(fullPath, tags);
            found = true;
            break;
          }
        }

        if (!found) {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end(`Slide not found: ${slidePath}`);
          return;
        }

        console.log("🔄 Rebuilding workspace SPA after tag update…");
        execFileSync("node", [CLI_PATH, "build-workspace"], {
          env: { ...process.env, SLIDEV_WORKSPACE_CWD: WORKSPACE_CWD },
          stdio: "inherit",
        });
        console.log("✅ Workspace SPA rebuilt.");

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        console.error("❌ API error:", err);
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(String(err));
      }
    });
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

// Cross-device presenter ↔ display sync (WebSocket upgrade on /api/sync).
attachSyncRelay(server);

server.listen(PORT, "127.0.0.1", () => {
  console.log(`✅ API server listening on http://127.0.0.1:${PORT}`);
});
