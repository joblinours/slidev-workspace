/**
 * Import d'un deck Slidev au format .zip.
 *
 * Les règles de validation reprennent celles du template Couche 8
 * (couche8/slide/HOW_TO_USE.md) :
 *   - slides.md, package.json et pnpm-lock.yaml à la racine du deck
 *   - @slidev/cli et @slidev/theme-seriph en version EXACTE (jamais `latest`)
 *   - script `build` présent, aucun script lifecycle (postinstall…)
 *   - frontmatter de slides.md avec `theme` et `title`
 *   - assets dans public/, référencés en chemin absolu
 */
import { unzipSync, strFromU8 } from "fflate";
import { parse as parseYaml } from "yaml";

export const PINNED_SLIDEV_CLI = "52.14.2";
export const MAX_ZIP_BYTES = 100 * 1024 * 1024;
export const MAX_UNZIPPED_BYTES = 200 * 1024 * 1024;
export const MAX_FILES = 2000;

const REQUIRED_FILES = ["slides.md", "package.json", "pnpm-lock.yaml"];
const PINNED_DEPS = ["@slidev/cli", "@slidev/theme-seriph"];
const LIFECYCLE_SCRIPTS = [
  "preinstall",
  "install",
  "postinstall",
  "preprepare",
  "prepare",
  "postprepare",
  "prepublish",
  "prepublishOnly",
  "prepack",
  "postpack",
  "dependencies",
];
/** Dossiers/fichiers ignorés silencieusement s'ils sont présents dans le zip. */
const IGNORED_SEGMENTS = new Set([
  "__MACOSX",
  ".DS_Store",
  "Thumbs.db",
  "node_modules",
  "dist",
  ".git",
  ".slidev",
]);
const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const DECK_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export interface DeckImportResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** Fichiers du deck, chemins relatifs à la racine du deck. */
  files: Map<string, Uint8Array>;
  /** `name` du package.json (si lisible). */
  packageName?: string;
}

export interface DeckImportOptions {
  /** Noms de packages (package.json#name) déjà utilisés par d'autres decks. */
  existingPackageNames?: Set<string>;
}

/** Normalise un nom libre (ou un nom de fichier .zip) en nom de dossier de deck. */
export function normalizeDeckName(raw: string): string {
  return raw
    .replace(/\.zip$/i, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
}

export function isValidDeckName(name: string): boolean {
  return DECK_NAME.test(name);
}

function isUnsafePath(path: string): boolean {
  return (
    path.includes("\\") ||
    path.startsWith("/") ||
    /^[a-zA-Z]:/.test(path) ||
    path.split("/").some((seg) => seg === "..") ||
    path.includes("\0")
  );
}

function isIgnored(path: string): boolean {
  return path.split("/").some((seg) => IGNORED_SEGMENTS.has(seg));
}

/**
 * Si tous les fichiers sont dans un unique dossier racine (cas « compresser le
 * dossier »), renvoie ce préfixe (`mon-deck/`), sinon une chaîne vide.
 */
function detectRootPrefix(paths: string[]): string {
  if (paths.some((p) => REQUIRED_FILES.includes(p))) return "";
  const firstSegments = new Set(paths.map((p) => p.split("/")[0]));
  if (firstSegments.size !== 1) return "";
  const [only] = firstSegments;
  return paths.every((p) => p.startsWith(`${only}/`)) ? `${only}/` : "";
}

/** Extrait le zip en mémoire puis valide son contenu. */
export function extractAndValidateDeckZip(
  zip: Uint8Array,
  options: DeckImportOptions = {},
): DeckImportResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const files = new Map<string, Uint8Array>();
  const fail = (msg: string): DeckImportResult => ({
    ok: false,
    errors: [...errors, msg],
    warnings,
    files: new Map(),
  });

  if (zip.byteLength > MAX_ZIP_BYTES) {
    return fail(
      `Archive trop volumineuse (max ${MAX_ZIP_BYTES / 1024 / 1024} Mo).`,
    );
  }

  // ── 1. Lecture des en-têtes + garde-fous avant décompression ─────────────
  let declaredTotal = 0;
  let fileCount = 0;
  const unsafe: string[] = [];
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(zip, {
      filter: (entry) => {
        if (entry.name.endsWith("/")) return false; // dossier
        if (isUnsafePath(entry.name)) {
          unsafe.push(entry.name);
          return false;
        }
        if (isIgnored(entry.name)) return false;
        fileCount++;
        declaredTotal += entry.originalSize;
        // On ne décompresse plus rien dès qu'une limite est dépassée.
        return fileCount <= MAX_FILES && declaredTotal <= MAX_UNZIPPED_BYTES;
      },
    });
  } catch (err) {
    return fail(
      `Archive zip illisible ou corrompue (${(err as Error).message}).`,
    );
  }

  if (unsafe.length > 0) {
    return fail(
      `Chemins interdits dans l'archive (absolus ou contenant ".."): ${unsafe
        .slice(0, 5)
        .join(", ")}`,
    );
  }
  if (fileCount > MAX_FILES) {
    return fail(`Trop de fichiers dans l'archive (max ${MAX_FILES}).`);
  }
  const realTotal = Object.values(raw).reduce((n, f) => n + f.byteLength, 0);
  if (declaredTotal > MAX_UNZIPPED_BYTES || realTotal > MAX_UNZIPPED_BYTES) {
    return fail(
      `Contenu décompressé trop volumineux (max ${MAX_UNZIPPED_BYTES / 1024 / 1024} Mo).`,
    );
  }

  const paths = Object.keys(raw);
  if (paths.length === 0) return fail("L'archive est vide.");

  // ── 2. Racine du deck ────────────────────────────────────────────────────
  const prefix = detectRootPrefix(paths);
  for (const path of paths) {
    if (!path.startsWith(prefix)) continue;
    files.set(path.slice(prefix.length), raw[path]);
  }

  // ── 3. Fichiers obligatoires (§1) ────────────────────────────────────────
  for (const required of REQUIRED_FILES) {
    if (!files.has(required)) {
      errors.push(
        `Fichier obligatoire manquant à la racine du deck : ${required}`,
      );
    }
  }
  if (!files.has("slides.md")) {
    const nested = [...files.keys()].find((p) => p.endsWith("/slides.md"));
    if (nested) {
      errors.push(
        `slides.md trouvé dans un sous-dossier (${nested}) : le zip doit contenir un seul deck, slides.md à la racine.`,
      );
    }
  }

  // ── 4. package.json (§2) ─────────────────────────────────────────────────
  let packageName: string | undefined;
  const pkgRaw = files.get("package.json");
  if (pkgRaw) {
    let pkg: Record<string, unknown> | null = null;
    try {
      pkg = JSON.parse(strFromU8(pkgRaw)) as Record<string, unknown>;
    } catch {
      errors.push("package.json n'est pas un JSON valide.");
    }
    if (pkg) {
      if (typeof pkg.name !== "string" || !pkg.name.trim()) {
        errors.push('package.json : le champ "name" est obligatoire.');
      } else {
        packageName = pkg.name;
        if (options.existingPackageNames?.has(pkg.name)) {
          errors.push(
            `package.json : le nom "${pkg.name}" est déjà utilisé par un autre deck (il doit être unique).`,
          );
        }
      }

      const scripts = (pkg.scripts ?? {}) as Record<string, unknown>;
      if (typeof scripts.build !== "string") {
        errors.push('package.json : script "build" manquant.');
      } else if (!/^slidev build\b/.test(scripts.build.trim())) {
        errors.push(
          `package.json : le script "build" doit être "slidev build slides.md" (trouvé : "${scripts.build}").`,
        );
      }
      const lifecycle = LIFECYCLE_SCRIPTS.filter((s) => s in scripts);
      if (lifecycle.length > 0) {
        errors.push(
          `package.json : scripts d'installation interdits (${lifecycle.join(", ")}).`,
        );
      }

      const deps = {
        ...((pkg.devDependencies ?? {}) as Record<string, string>),
        ...((pkg.dependencies ?? {}) as Record<string, string>),
      };
      for (const dep of PINNED_DEPS) {
        const version = deps[dep];
        if (!version) {
          errors.push(`package.json : dépendance "${dep}" manquante.`);
        } else if (!EXACT_SEMVER.test(version)) {
          errors.push(
            `package.json : "${dep}" doit avoir une version exacte (trouvé "${version}", jamais "latest" ni "^"/"~").`,
          );
        }
      }
      const cli = deps["@slidev/cli"];
      if (cli && EXACT_SEMVER.test(cli) && cli !== PINNED_SLIDEV_CLI) {
        errors.push(
          `package.json : "@slidev/cli" doit être épinglé sur ${PINNED_SLIDEV_CLI} (trouvé ${cli}).`,
        );
      }
      for (const [dep, version] of Object.entries(deps)) {
        if (
          typeof version === "string" &&
          /^(file:|link:|git|github:|https?:)/.test(version)
        ) {
          errors.push(
            `package.json : source de dépendance non autorisée pour "${dep}" (${version}).`,
          );
        }
      }
    }
  }

  // ── 5. slides.md (§5) ────────────────────────────────────────────────────
  const slidesRaw = files.get("slides.md");
  if (slidesRaw) {
    const content = strFromU8(slidesRaw);
    const match = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n/);
    if (!match) {
      errors.push(
        "slides.md : bloc frontmatter (--- … ---) manquant en début de fichier.",
      );
    } else {
      let fm: Record<string, unknown> | null = null;
      try {
        fm = (parseYaml(match[1]) ?? {}) as Record<string, unknown>;
      } catch (err) {
        errors.push(
          `slides.md : frontmatter YAML invalide (${(err as Error).message}).`,
        );
      }
      if (fm) {
        if (!fm.theme)
          errors.push('slides.md : "theme" manquant dans le frontmatter.');
        if (!fm.title)
          errors.push('slides.md : "title" manquant dans le frontmatter.');
        if (fm.theme && fm.theme !== "seriph") {
          warnings.push(
            `slides.md : thème "${String(fm.theme)}" (le template Couche 8 utilise "seriph").`,
          );
        }
      }
    }
  }

  // ── 6. Assets (§4) ───────────────────────────────────────────────────────
  const sources = [...files.keys()].filter(
    (p) => !p.includes("/") && /\.(md|vue|css)$/.test(p),
  );
  const missing = new Set<string>();
  for (const source of sources) {
    const text = strFromU8(files.get(source)!);
    const refs = text.matchAll(
      /(?:src=["']|url\(\s*["']?|\]\()([^"')\s]+\.(?:png|jpe?g|gif|svg|webp|avif|ico|mp4|webm))/gi,
    );
    for (const [, ref] of refs) {
      if (/^(https?:)?\/\//.test(ref) || ref.startsWith("data:")) continue;
      if (ref.includes("../")) {
        errors.push(
          `${source} : asset référencé hors du deck (${ref}). Placez-le dans public/ et utilisez /fichier.ext.`,
        );
        continue;
      }
      if (ref.startsWith("/") && !files.has(`public${ref}`)) {
        missing.add(ref);
      }
    }
  }
  if (missing.size > 0) {
    warnings.push(
      `Assets introuvables dans public/ : ${[...missing].slice(0, 10).join(", ")}`,
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    files: errors.length === 0 ? files : new Map(),
    packageName,
  };
}
