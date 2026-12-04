/**
 * Turn the output of a "standalone" Slidev build (single JS chunk, hash router,
 * relative base) into ONE self-contained HTML file that works from file://
 * and offline: scripts, styles, public assets and Google Fonts are inlined.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";

type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface StandaloneOptions {
  /** Injected for tests; defaults to the global fetch. */
  fetchImpl?: FetchLike;
  log?: (message: string) => void;
}

const MIME_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".csv": "text/csv",
};

/** Google Fonts subsets kept offline (French content only needs latin). */
const FONT_SUBSETS = new Set(["latin", "latin-ext"]);
/** A desktop Chrome UA so Google Fonts serves woff2. */
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export function mimeType(path: string): string {
  return MIME_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

export function toDataUri(content: Uint8Array, path: string): string {
  return `data:${mimeType(path)};base64,${Buffer.from(content).toString("base64")}`;
}

/** Prevent `</script>` inside JS from closing the inline <script> tag. */
export function escapeInlineScript(code: string): string {
  return code.replace(/<\/(script)/gi, "<\\/$1");
}

export function escapeInlineStyle(css: string): string {
  return css.replace(/<\/(style)/gi, "<\\/$1");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Replace references to local asset files (`"../logo.svg"`, `'./logo.svg'`,
 * `"/logo.svg"`, `url(logo.svg)`…) by their data URI.
 */
export function inlineAssetReferences(
  text: string,
  assets: Map<string, string>,
): string {
  let result = text;
  // Longest paths first so `img/a.png` wins over `a.png`.
  const paths = [...assets.keys()].sort((a, b) => b.length - a.length);
  for (const path of paths) {
    const pattern = new RegExp(
      `(["'(])(?:\\.\\.?/|/)?${escapeRegExp(path)}(["')])`,
      "g",
    );
    const uri = assets.get(path)!;
    result = result.replace(
      pattern,
      (_m, open, close) => `${open}${uri}${close}`,
    );
  }
  return result;
}

/** List every file of `dir`, as POSIX paths relative to `dir`. */
function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const full = join(current, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(relative(dir, full).split(sep).join("/"));
    }
  };
  walk(dir);
  return out;
}

/**
 * Download a Google Fonts stylesheet and inline its latin / latin-ext woff2
 * files as data URIs. Returns null if anything fails (caller keeps the link).
 */
export async function inlineGoogleFontCss(
  href: string,
  fetchImpl: FetchLike,
): Promise<string | null> {
  const cssRes = await fetchImpl(href, {
    headers: { "User-Agent": CHROME_UA },
  });
  if (!cssRes.ok) throw new Error(`HTTP ${cssRes.status} for ${href}`);
  const css = await cssRes.text();

  // Google returns `/* subset */\n@font-face {…}` blocks.
  const blocks = [
    ...css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*(@font-face\s*{[^}]*})/g),
  ];
  const kept = blocks.length
    ? blocks.filter(([, subset]) => FONT_SUBSETS.has(subset)).map((m) => m[2])
    : [...css.matchAll(/@font-face\s*{[^}]*}/g)].map((m) => m[0]);

  const cache = new Map<string, string>();
  const out: string[] = [];
  for (const block of kept) {
    let inlined = block;
    for (const [, url] of block.matchAll(
      /url\(\s*['"]?(https:[^'")\s]+)['"]?\s*\)/g,
    )) {
      if (!cache.has(url)) {
        const fontRes = await fetchImpl(url);
        if (!fontRes.ok) throw new Error(`HTTP ${fontRes.status} for ${url}`);
        const bytes = new Uint8Array(await fontRes.arrayBuffer());
        const path = new URL(url).pathname;
        cache.set(
          url,
          toDataUri(bytes, extname(path) ? path : `${path}.woff2`),
        );
      }
      inlined = inlined.split(url).join(cache.get(url)!);
    }
    out.push(inlined);
  }
  return out.join("\n");
}

/** Build the single-file HTML from a standalone Slidev `dist/` directory. */
export async function buildStandaloneHtml(
  distDir: string,
  options: StandaloneOptions = {},
): Promise<string> {
  const log = options.log ?? (() => {});
  const fetchImpl = options.fetchImpl ?? (fetch as unknown as FetchLike);

  const files = listFiles(distDir);
  const isCode = (p: string) =>
    p === "index.html" ||
    p === "404.html" ||
    p === "_redirects" ||
    (p.startsWith("assets/") && /\.(js|css)$/.test(p));

  // Every non-code file (public/ assets, leftover emitted assets) → data URI.
  const assets = new Map<string, string>();
  for (const path of files.filter((p) => !isCode(p))) {
    assets.set(path, toDataUri(readFileSync(join(distDir, path)), path));
  }

  const readCode = (ref: string) => {
    const path = ref.replace(/^\.?\//, "").split(/[?#]/)[0];
    return inlineAssetReferences(
      readFileSync(join(distDir, path), "utf8"),
      assets,
    );
  };

  let html = readFileSync(join(distDir, "index.html"), "utf8");

  // Drop hints / remote favicon that make no sense in a single file.
  html = html.replace(
    /<link\s[^>]*rel="(?:modulepreload|preload|prefetch)"[^>]*>\s*/g,
    "",
  );
  html = html.replace(
    /<link\s[^>]*rel="icon"[^>]*href="https?:[^"]*"[^>]*>\s*/g,
    "",
  );

  // Local stylesheets → <style>.
  html = html.replace(
    /<link\s[^>]*rel="stylesheet"[^>]*href="(?!https?:)([^"]+)"[^>]*>/g,
    (_m, href: string) =>
      `<style>\n${escapeInlineStyle(readCode(href))}\n</style>`,
  );

  // Local module scripts → inline module scripts.
  html = html.replace(
    /<script\s[^>]*src="(?!https?:)([^"]+)"[^>]*><\/script>/g,
    (_m, src: string) =>
      `<script type="module">\n${escapeInlineScript(readCode(src))}\n</script>`,
  );

  // Google Fonts → offline @font-face with data URIs.
  const fontLinks = [
    ...html.matchAll(
      /<link\s[^>]*href="(https:\/\/fonts\.googleapis\.com\/[^"]+)"[^>]*>/g,
    ),
  ];
  for (const [tag, rawHref] of fontLinks) {
    const href = rawHref.replace(/&amp;/g, "&");
    try {
      const css = await inlineGoogleFontCss(href, fetchImpl);
      if (css)
        html = html.replace(
          tag,
          () => `<style>\n${escapeInlineStyle(css)}\n</style>`,
        );
    } catch (err) {
      log(
        `⚠️ Polices non intégrées (${(err as Error).message}) — lien en ligne conservé.`,
      );
    }
  }

  // Remaining references in the HTML itself (e.g. <img src="./logo.svg">).
  html = inlineAssetReferences(html, assets);

  return html.replace(
    /<head>/,
    `<head>\n<meta name="generator" content="slidev-workspace standalone export">`,
  );
}
