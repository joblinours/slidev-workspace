import { describe, it, expect, beforeEach, vi } from "vitest";

import {
  appendEntry,
  applyEntry,
  createInteractionSync,
  describeTarget,
  findClickable,
  isPresenterPage,
  resolveTarget,
  slideRootOf,
  type Entry,
  type InteractionLog,
} from "./interactions";

/** Minimal "component": a tab bar whose state lives in the DOM. */
function slideHtml(no: number) {
  return `
  <div data-slidev-no="${no}" class="slidev-page">
    <div class="tabs">
      <button class="tab on">A</button>
      <button class="tab">B</button>
      <a href="#/3" class="link"><span>Go</span></a>
    </div>
    <div class="cell"><span class="chip" data-sync-id="rk-01">01</span></div>
    <input class="q" />
    <input type="checkbox" class="cb" />
    <div class="scroller" style="height:20px;overflow:auto"><div style="height:200px"></div></div>
    <div data-sync="off"><button class="ignored">x</button></div>
  </div>`;
}

/** Wire tab buttons so a click moves the `on` class (like a Vue ref would). */
function wireTabs(root: Element) {
  root.querySelectorAll<HTMLElement>(".tab").forEach((tab) => {
    tab.onclick = () => {
      root.querySelectorAll(".tab").forEach((t) => t.classList.remove("on"));
      tab.classList.add("on");
    };
  });
}

function mount(html: string) {
  document.body.innerHTML = `<div id="slideshow">${html}</div><div class="next">${slideHtml(9)}</div>`;
  const root = document.querySelector('#slideshow [data-slidev-no="2"]')!;
  wireTabs(root);
  return root;
}

const immediate = (cb: () => void) => cb();

/** happy-dom events are untrusted; mark them as real user events. */
function userEvent(type: string, el: Element) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "isTrusted", { value: true });
  el.dispatchEvent(event);
}

let root: Element;

beforeEach(() => {
  root = mount(slideHtml(2));
});

describe("helpers", () => {
  it("detects the presenter route (history and hash modes)", () => {
    expect(
      isPresenterPage({ pathname: "/slides/deck/presenter/3", hash: "" }),
    ).toBe(true);
    expect(isPresenterPage({ pathname: "/", hash: "#/presenter/1" })).toBe(
      true,
    );
    expect(isPresenterPage({ pathname: "/slides/deck/3", hash: "" })).toBe(
      false,
    );
  });

  it("only considers the main slideshow, not the next-slide preview", () => {
    expect(slideRootOf(root.querySelector(".tab"))).toBe(root);
    expect(slideRootOf(document.querySelector(".next .tab"))).toBeNull();
  });

  it("finds clickable ancestors but ignores links and form fields", () => {
    const tab = root.querySelectorAll(".tab")[1];
    expect(findClickable(tab, root)).toBe(tab);
    expect(findClickable(root.querySelector(".link span")!, root)).toBeNull();
    expect(findClickable(root.querySelector(".q")!, root)).toBeNull();
    expect(findClickable(root.querySelector(".cell")!, root)).toBeNull();
  });

  it("round-trips DOM paths and data-sync-id", () => {
    const tab = root.querySelectorAll(".tab")[1];
    const target = describeTarget(tab, root);
    expect(target.path).toEqual([
      [0, "DIV"],
      [1, "BUTTON"],
    ]);
    expect(resolveTarget(root, target)).toBe(tab);
    expect(describeTarget(root.querySelector(".chip")!, root)).toEqual({
      syncId: "rk-01",
    });
    expect(resolveTarget(root, { path: [[0, "SPAN"]] })).toBeNull(); // tag mismatch
  });

  it("merges successive inputs on the same element and caps the list", () => {
    const t = { path: [[2, "INPUT"]] as Array<[number, string]> };
    let list: Entry[] = [];
    list = appendEntry(list, { id: 1, kind: "input", target: t, value: "a" });
    list = appendEntry(list, { id: 2, kind: "click", target: { syncId: "x" } });
    list = appendEntry(list, { id: 3, kind: "input", target: t, value: "ab" });
    expect(list.map((e) => e.id)).toEqual([2, 3]);
    const many = Array.from({ length: 5 }, (_, i) => ({
      id: i + 1,
      kind: "click" as const,
      target: { syncId: "x" },
    }));
    expect(
      appendEntry(
        many,
        { id: 6, kind: "click", target: { syncId: "x" } },
        3,
      ).map((e) => e.id),
    ).toEqual([4, 5, 6]);
  });

  it("applies clicks, inputs and scrolls", () => {
    const tabB = root.querySelectorAll(".tab")[1];
    applyEntry(root, {
      id: 1,
      kind: "click",
      target: describeTarget(tabB, root),
    });
    expect(tabB.classList.contains("on")).toBe(true);

    const q = root.querySelector<HTMLInputElement>(".q")!;
    const onInput = vi.fn();
    q.addEventListener("input", onInput);
    applyEntry(root, {
      id: 2,
      kind: "input",
      target: describeTarget(q, root),
      value: "ACC",
    });
    expect(q.value).toBe("ACC");
    expect(onInput).toHaveBeenCalled();

    const cb = root.querySelector<HTMLInputElement>(".cb")!;
    applyEntry(root, {
      id: 3,
      kind: "input",
      target: describeTarget(cb, root),
      checked: true,
    });
    expect(cb.checked).toBe(true);
  });
});

describe("createInteractionSync", () => {
  it("records presenter interactions and sends the log", () => {
    const send = vi.fn();
    const sync = createInteractionSync({
      send,
      record: true,
      nextFrame: immediate,
    });

    userEvent("click", root.querySelectorAll(".tab")[1]);
    const q = root.querySelector<HTMLInputElement>(".q")!;
    q.value = "IA";
    userEvent("input", q);
    userEvent("click", root.querySelector(".ignored")!); // data-sync="off"
    userEvent("click", document.querySelector(".next .tab")!); // preview

    const log: InteractionLog = send.mock.calls.at(-1)![0];
    expect(log.seq).toBe(2);
    expect(log.slides["2"].map((e) => e.kind)).toEqual(["click", "input"]);
    expect(log.slides["2"][1].value).toBe("IA");
    sync.stop();
  });

  it("ignores synthetic events and does not record when not presenter", () => {
    const send = vi.fn();
    const sync = createInteractionSync({
      send,
      record: false,
      nextFrame: immediate,
    });
    userEvent("click", root.querySelectorAll(".tab")[1]);
    expect(send).not.toHaveBeenCalled();
    sync.stop();

    const sync2 = createInteractionSync({
      send,
      record: true,
      nextFrame: immediate,
    });
    (root.querySelectorAll(".tab")[1] as HTMLElement).click(); // isTrusted false
    expect(send).not.toHaveBeenCalled();
    sync2.stop();
  });

  it("replays a received log on the display, in order, only once", async () => {
    // Presenter side, in its own document.
    const send = vi.fn();
    const presenter = createInteractionSync({
      send,
      record: true,
      nextFrame: immediate,
    });
    userEvent("click", root.querySelectorAll(".tab")[1]);
    const q = root.querySelector<HTMLInputElement>(".q")!;
    q.value = "tiers";
    userEvent("input", q);
    const log: InteractionLog = send.mock.calls.at(-1)![0];
    presenter.stop();

    // Display side: fresh DOM (initial state), receives the log.
    root = mount(slideHtml(2));
    const display = createInteractionSync({
      send: vi.fn(),
      record: false,
      nextFrame: immediate,
    });
    const tabB = root.querySelectorAll(".tab")[1];
    let clicks = 0;
    tabB.addEventListener("click", () => clicks++);

    display.receive(log);
    await display.flush();
    expect(tabB.classList.contains("on")).toBe(true);
    expect(root.querySelector<HTMLInputElement>(".q")!.value).toBe("tiers");

    display.receive(log); // same log again → nothing replayed twice
    await display.flush();
    expect(clicks).toBe(1);

    // Stale logs are ignored.
    display.receive({ seq: 1, slides: {} });
    expect(display.getLog().seq).toBe(2);
    display.stop();
  });

  it("waits for a slide to be mounted, and replays again if re-mounted", async () => {
    const display = createInteractionSync({
      send: vi.fn(),
      record: false,
      nextFrame: immediate,
    });
    const tabPath = describeTarget(root.querySelectorAll(".tab")[1], root);
    const log: InteractionLog = {
      seq: 1,
      slides: { "5": [{ id: 1, kind: "click", target: tabPath }] },
    };
    display.receive(log);
    await display.flush(); // slide 5 not mounted yet: nothing happens

    const slide5 = document.createElement("div");
    slide5.innerHTML = slideHtml(5);
    document.querySelector("#slideshow")!.append(slide5.firstElementChild!);
    const root5 = document.querySelector('[data-slidev-no="5"]')!;
    wireTabs(root5);
    await display.flush();
    expect(root5.querySelectorAll(".tab")[1].classList.contains("on")).toBe(
      true,
    );

    // Re-mount (component state reset) → replayed from the start.
    root5.remove();
    const again = document.createElement("div");
    again.innerHTML = slideHtml(5);
    document.querySelector("#slideshow")!.append(again.firstElementChild!);
    const root5b = document.querySelector('[data-slidev-no="5"]')!;
    wireTabs(root5b);
    await display.flush();
    expect(root5b.querySelectorAll(".tab")[1].classList.contains("on")).toBe(
      true,
    );
    display.stop();
  });
});
