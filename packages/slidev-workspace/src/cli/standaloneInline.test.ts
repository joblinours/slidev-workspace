// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildStandaloneHtml,
  escapeInlineScript,
  inlineAssetReferences,
  mimeType,
} from "./standaloneInline";
import { withHashRouter } from "./exportStandaloneHtml";

const FONT_HREF =
  "https://fonts.googleapis.com/css2?family=Inter:wght@400&amp;display=swap";

const GOOGLE_CSS = `/* cyrillic */
@font-face { font-family: 'Inter'; src: url(https://fonts.gstatic.com/s/inter/cyr.woff2) format('woff2'); }
/* latin */
@font-face { font-family: 'Inter'; src: url(https://fonts.gstatic.com/s/inter/latin.woff2) format('woff2'); }
`;

function fakeResponse(body: string | Uint8Array, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    text: async () => String(body),
    arrayBuffer: async () =>
      (typeof body === "string" ? new TextEncoder().encode(body) : body)
        .buffer as ArrayBuffer,
  };
}

let dist: string;

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), "standalone-"));
  mkdirSync(join(dist, "assets"));
  mkdirSync(join(dist, "img"));
  writeFileSync(
    join(dist, "index.html"),
    `<!DOCTYPE html><html><head>
<link rel="stylesheet" href="${FONT_HREF}" type="text/css">
<link rel="preload" as="image" href="./logo.svg">
<link rel="icon" href="https://cdn.jsdelivr.net/favicon.png">
<script type="module" crossorigin src="./assets/index-abc.js"></script>
<link rel="stylesheet" crossorigin href="./assets/style-abc.css">
</head><body><div id="app"></div><img src="./img/photo.png"></body></html>`,
  );
  writeFileSync(
    join(dist, "assets", "index-abc.js"),
    `const a = new URL("../logo.svg", import.meta.url).href; const s = "</script>";`,
  );
  writeFileSync(
    join(dist, "assets", "style-abc.css"),
    `.bg { background: url(../img/photo.png) }`,
  );
  writeFileSync(join(dist, "logo.svg"), "<svg/>");
  writeFileSync(join(dist, "img", "photo.png"), "PNG");
  writeFileSync(join(dist, "404.html"), "404");
});

afterEach(() => {
  rmSync(dist, { recursive: true, force: true });
});

describe("standalone helpers", () => {
  it("detects MIME types", () => {
    expect(mimeType("a.svg")).toBe("image/svg+xml");
    expect(mimeType("a.WOFF2")).toBe("font/woff2");
    expect(mimeType("a.unknown")).toBe("application/octet-stream");
  });

  it("escapes closing script tags", () => {
    expect(escapeInlineScript('x = "</script>"')).toBe('x = "<\\/script>"');
  });

  it("replaces relative / absolute asset references", () => {
    const assets = new Map([["logo.svg", "data:LOGO"]]);
    expect(
      inlineAssetReferences(
        `"../logo.svg" './logo.svg' "/logo.svg" url(logo.svg) "other-logo.svg"`,
        assets,
      ),
    ).toBe(
      `"data:LOGO" 'data:LOGO' "data:LOGO" url(data:LOGO) "other-logo.svg"`,
    );
  });

  it("forces the hash router in the headmatter", () => {
    expect(withHashRouter("---\ntheme: seriph\n---\n\n# Hi\n")).toBe(
      "---\ntheme: seriph\nrouterMode: hash\n---\n\n# Hi\n",
    );
    expect(withHashRouter("# No headmatter\n")).toContain("routerMode: hash");
  });
});

describe("buildStandaloneHtml", () => {
  it("inlines scripts, styles, assets and latin Google Fonts only", async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url.includes("fonts.googleapis.com")
        ? fakeResponse(GOOGLE_CSS)
        : fakeResponse(new Uint8Array([1, 2, 3])),
    );

    const html = await buildStandaloneHtml(dist, { fetchImpl });

    expect(html).not.toMatch(/src="\.\/assets/);
    expect(html).not.toMatch(/href="\.\/assets/);
    expect(html).not.toContain('rel="preload"');
    expect(html).not.toContain("cdn.jsdelivr.net");
    expect(html).toContain('<script type="module">');
    expect(html).toContain('"<\\/script>"');
    expect(html).toContain('new URL("data:image/svg+xml;base64,');
    expect(html).toContain("url(data:image/png;base64,");
    expect(html).toContain('<img src="data:image/png;base64,');
    // Fonts: latin kept and inlined, cyrillic dropped, link removed.
    expect(html).toContain("font/woff2;base64,AQID");
    expect(html).not.toContain("fonts.googleapis.com");
    expect(html).not.toContain("cyr.woff2");
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://fonts.googleapis.com/css2?family=Inter:wght@400&display=swap",
      expect.anything(),
    );
  });

  it("keeps the online font link when fonts cannot be downloaded", async () => {
    const log = vi.fn();
    const html = await buildStandaloneHtml(dist, {
      fetchImpl: async () => fakeResponse("", false),
      log,
    });
    expect(html).toContain("fonts.googleapis.com");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Polices"));
    expect(html).toContain('<script type="module">');
  });
});
