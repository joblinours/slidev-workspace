/**
 * Replays the interactions made in the presenter view (clicks, form inputs,
 * scrolling inside a slide) on every other view of the same deck.
 *
 * Interactive components keep their state in local Vue refs that Slidev never
 * syncs. The presenter and the display render the same slide components, with
 * the same DOM, so we record *where* the presenter interacted (slide number +
 * DOM path from the slide root) and replay the same DOM event elsewhere.
 * Works for any deck without changing it.
 */

export const INTERACTIONS_CHANNEL = "__workspace_interactions__";
export const MAX_ENTRIES_PER_SLIDE = 200;

/** Where the interaction happened, relative to the slide root. */
export interface Target {
  /** Author-provided stable id (`data-sync-id`), preferred over the path. */
  syncId?: string;
  /** [child index, TAG] pairs from the slide root down to the element. */
  path?: Array<[number, string]>;
}

export interface Entry {
  id: number;
  kind: "click" | "input" | "scroll";
  target: Target;
  value?: string;
  checked?: boolean;
  top?: number;
  left?: number;
}

export interface InteractionLog {
  /** Highest entry id (also used to drop stale logs). */
  seq: number;
  slides: Record<string, Entry[]>;
}

export const emptyLog = (): InteractionLog => ({ seq: 0, slides: {} });

const SLIDE_ATTR = "data-slidev-no";
const FORM_FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION"]);
const CLICKABLE_TAGS = new Set(["BUTTON", "SUMMARY", "LABEL"]);
const CLICKABLE_ROLES = new Set([
  "button",
  "tab",
  "link",
  "checkbox",
  "radio",
  "switch",
  "menuitem",
  "option",
  "treeitem",
]);

/** True on Slidev's presenter route (`…/presenter/<n>`, history or hash). */
export function isPresenterPage(loc: { pathname: string; hash: string }) {
  return /\/presenter(\/|$|\?)/.test(loc.pathname + loc.hash);
}

/** The main slide (not the "next slide" preview) containing `el`. */
export function slideRootOf(el: Element | null): Element | null {
  const root = el?.closest(`[${SLIDE_ATTR}]`) ?? null;
  return root && root.closest("#slideshow") ? root : null;
}

export function slideNo(root: Element): string {
  return root.getAttribute(SLIDE_ATTR) ?? "";
}

function isExcluded(el: Element, root: Element): boolean {
  const off = el.closest('[data-sync="off"]');
  return !!off && root.contains(off);
}

function hasVueClickListener(el: Element): boolean {
  const invokers = (el as unknown as { _vei?: Record<string, unknown> })._vei;
  return !!invokers && Object.keys(invokers).some((k) => /^onClick/i.test(k));
}

function isClickable(el: Element): boolean {
  if (CLICKABLE_TAGS.has(el.tagName)) return true;
  const role = el.getAttribute("role");
  if (role && CLICKABLE_ROLES.has(role)) return true;
  return el.hasAttribute("onclick") || hasVueClickListener(el);
}

/**
 * Element whose click should be replayed for a click on `el`, or null.
 * Form fields are synced through their value, and links through Slidev's own
 * navigation sync, so neither is recorded as a click.
 */
export function findClickable(el: Element, root: Element): Element | null {
  let current: Element | null = el;
  while (current && current !== root) {
    if (FORM_FIELDS.has(current.tagName)) return null;
    if (current.tagName === "A" && current.hasAttribute("href")) return null;
    if (isClickable(current)) return current;
    current = current.parentElement;
  }
  return null;
}

export function describeTarget(el: Element, root: Element): Target {
  const syncId = el.getAttribute("data-sync-id");
  if (syncId) return { syncId };
  const path: Array<[number, string]> = [];
  let current: Element | null = el;
  while (current && current !== root) {
    const parent: Element | null = current.parentElement;
    if (!parent) break;
    path.unshift([
      Array.prototype.indexOf.call(parent.children, current),
      current.tagName,
    ]);
    current = parent;
  }
  return { path };
}

function cssEscape(value: string): string {
  return typeof CSS !== "undefined" && CSS.escape
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&");
}

export function resolveTarget(root: Element, target: Target): Element | null {
  if (target.syncId) {
    return root.querySelector(`[data-sync-id="${cssEscape(target.syncId)}"]`);
  }
  let current: Element | null = root;
  for (const [index, tag] of target.path ?? []) {
    current = current?.children[index] ?? null;
    if (!current || current.tagName !== tag) return null;
  }
  return current === root ? null : current;
}

export function targetKey(target: Target): string {
  return target.syncId
    ? `#${target.syncId}`
    : (target.path ?? []).map(([i, t]) => `${t}${i}`).join(">");
}

/**
 * Append an entry to a slide's list. Successive inputs / scrolls on the same
 * element are merged (only the last value matters); the list is capped.
 */
export function appendEntry(
  entries: Entry[],
  entry: Entry,
  max = MAX_ENTRIES_PER_SLIDE,
): Entry[] {
  const key = targetKey(entry.target);
  const kept =
    entry.kind === "click"
      ? entries
      : entries.filter(
          (e) => e.kind !== entry.kind || targetKey(e.target) !== key,
        );
  const next = [...kept, entry];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** Apply one entry to the DOM. Returns false if the element is not found. */
export function applyEntry(root: Element, entry: Entry): boolean {
  const el = resolveTarget(root, entry.target);
  if (!el) return false;
  if (entry.kind === "click") {
    (el as HTMLElement).click();
  } else if (entry.kind === "input") {
    const field = el as HTMLInputElement;
    if (entry.checked !== undefined) field.checked = entry.checked;
    if (
      entry.value !== undefined &&
      field.type !== "checkbox" &&
      field.type !== "radio"
    ) {
      field.value = entry.value;
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    el.scrollTop = entry.top ?? 0;
    el.scrollLeft = entry.left ?? 0;
  }
  return true;
}

export interface InteractionSyncOptions {
  /** Send the whole log to the other devices. */
  send: (log: InteractionLog) => void;
  /** Only the presenter records interactions (it drives, displays follow). */
  record: boolean | (() => boolean);
  doc?: Document;
  /** Scheduler between two replayed entries (lets Vue update the DOM). */
  nextFrame?: (cb: () => void) => void;
}

export interface InteractionSync {
  /** Feed the log received from another device. */
  receive: (log: InteractionLog) => void;
  /** Replay what is not applied yet (also triggered by DOM mutations). */
  flush: () => Promise<void>;
  getLog: () => InteractionLog;
  stop: () => void;
}

export function createInteractionSync(
  options: InteractionSyncOptions,
): InteractionSync {
  const doc = options.doc ?? document;
  const shouldRecord =
    typeof options.record === "function"
      ? options.record
      : () => options.record as boolean;
  const nextFrame =
    options.nextFrame ??
    ((cb: () => void) =>
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => cb())
        : setTimeout(cb, 16));
  const wait = () => new Promise<void>((r) => nextFrame(r));

  let log = emptyLog();
  /** Per slide: which root element was replayed and up to which entry. */
  const applied = new Map<string, { root: Element; upTo: number }>();
  let flushing = false;
  let flushAgain = false;

  const record = (root: Element, entry: Omit<Entry, "id">) => {
    const no = slideNo(root);
    const full = { ...entry, id: log.seq + 1 } as Entry;
    log = {
      seq: full.id,
      slides: { ...log.slides, [no]: appendEntry(log.slides[no] ?? [], full) },
    };
    // Already applied here, by the user.
    applied.set(no, { root, upTo: full.id });
    options.send(log);
  };

  const onClick = (event: Event) => {
    if (!event.isTrusted || !shouldRecord()) return;
    const root = slideRootOf(event.target as Element);
    if (!root || isExcluded(event.target as Element, root)) return;
    const el = findClickable(event.target as Element, root);
    if (el) record(root, { kind: "click", target: describeTarget(el, root) });
  };

  const onInput = (event: Event) => {
    if (!event.isTrusted || !shouldRecord()) return;
    const el = event.target as HTMLInputElement;
    if (!el || !FORM_FIELDS.has(el.tagName)) return;
    const root = slideRootOf(el);
    if (!root || isExcluded(el, root)) return;
    const isToggle = el.type === "checkbox" || el.type === "radio";
    record(root, {
      kind: "input",
      target: describeTarget(el, root),
      ...(isToggle ? { checked: el.checked } : { value: el.value }),
    });
  };

  const scrollTimers = new Map<Element, ReturnType<typeof setTimeout>>();
  const onScroll = (event: Event) => {
    if (!event.isTrusted || !shouldRecord()) return;
    const el = event.target as Element;
    if (!(el instanceof Element)) return;
    const root = slideRootOf(el);
    if (!root || isExcluded(el, root)) return;
    clearTimeout(scrollTimers.get(el));
    scrollTimers.set(
      el,
      setTimeout(() => {
        scrollTimers.delete(el);
        record(root, {
          kind: "scroll",
          target: describeTarget(el, root),
          top: el.scrollTop,
          left: el.scrollLeft,
        });
      }, 100),
    );
  };

  const flush = async (): Promise<void> => {
    if (flushing) {
      flushAgain = true;
      return;
    }
    flushing = true;
    try {
      do {
        flushAgain = false;
        for (const [no, entries] of Object.entries(log.slides)) {
          const root = doc.querySelector(`#slideshow [${SLIDE_ATTR}="${no}"]`);
          if (!root) continue; // not mounted yet: replayed when it is
          let state = applied.get(no);
          if (!state || state.root !== root) {
            // First time, or the slide was re-mounted (state reset): from start.
            state = { root, upTo: 0 };
            applied.set(no, state);
          }
          for (const entry of entries) {
            if (entry.id <= state.upTo) continue;
            applyEntry(root, entry);
            state.upTo = entry.id;
            await wait();
          }
        }
      } while (flushAgain);
    } finally {
      flushing = false;
    }
  };

  let observerTimer: ReturnType<typeof setTimeout> | undefined;
  const observer =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          clearTimeout(observerTimer);
          observerTimer = setTimeout(() => void flush(), 200);
        })
      : null;
  observer?.observe(doc.documentElement, { childList: true, subtree: true });

  doc.addEventListener("click", onClick, true);
  doc.addEventListener("input", onInput, true);
  doc.addEventListener("change", onInput, true);
  doc.addEventListener("scroll", onScroll, true);

  return {
    receive(remote) {
      if (!remote || typeof remote !== "object" || !remote.slides) return;
      if (remote.seq < log.seq) return; // stale
      log = { seq: Number(remote.seq) || 0, slides: remote.slides };
      void flush();
    },
    flush,
    getLog: () => log,
    stop() {
      observer?.disconnect();
      doc.removeEventListener("click", onClick, true);
      doc.removeEventListener("input", onInput, true);
      doc.removeEventListener("change", onInput, true);
      doc.removeEventListener("scroll", onScroll, true);
    },
  };
}
