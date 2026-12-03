import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MonitorRail } from "./components/monitor-rail";
import { addNoteKey, noteKeyChoices } from "./components/note-field";
import { OpenedOnTag } from "./components/watch-view";
import type { MonitorStretch, MonitorView } from "./types";
import { openedOnEmpty, openedOnGroups, openedOnTag } from "./watch";

const now = Date.parse("2026-12-03T14:00:00Z");
const about = [
  { key: "tenant", value: "t-7", count: 6 },
  { key: "pod", value: "web-3", count: 8 },
  { key: "pod", value: "web-1", count: 4 },
];

function stretch(over: Partial<MonitorStretch> = {}): MonitorStretch {
  return {
    id: "s1",
    monitor_id: "m1",
    opened_at: now - 12 * 60_000,
    resolved_at: null,
    closed_by: null,
    open_value: 12,
    open_message: "Count 12 ≥ 5",
    last_value: 7,
    last_at: now,
    called_at: now - 12 * 60_000,
    open_call: "sent",
    resolved_call: null,
    calls: [],
    about,
    ...over,
  };
}

function monitor(over: Partial<MonitorView> = {}): MonitorView {
  return {
    id: "m1",
    name: "Checkout waits",
    kind: "threshold",
    source: "search",
    state: "open",
    query: "service:checkout level:warn",
    saved_search_id: "sv1",
    saved: { id: "sv1", name: "checkout waits", query: "service:checkout level:warn", range: "10m", agg: null },
    threshold: 5,
    enabled: 1,
    webhook_url: "https://hooks.example.com/x",
    note: ["pod", "tenant"],
    open: stretch(),
    ...over,
  } as MonitorView;
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("sheet 53a: an open monitor's row names its top value", () => {
  test("the first noted key's top value and its lines", () => {
    expect(openedOnTag(monitor())).toEqual({ key: "pod", value: "web-3", count: 8 });
    expect(text(renderToStaticMarkup(createElement(OpenedOnTag, { monitor: monitor() })))).toBe("pod web-3 8");
  });

  test("none while ok, or when it notes nothing, or found none", () => {
    expect(openedOnTag(monitor({ state: "ok", open: null }))).toBeNull();
    expect(openedOnTag(monitor({ note: [], open: stretch({ about: [] }) }))).toBeNull();
    expect(openedOnTag(monitor({ open: stretch({ about: undefined }) }))).toBeNull();
    expect(renderToStaticMarkup(createElement(OpenedOnTag, { monitor: monitor({ state: "ok", open: null }) }))).toBe("");
  });
});

describe("sheet 53b/c: the side panel's opened on", () => {
  const rail = (m: MonitorView) =>
    text(renderToStaticMarkup(createElement(MonitorRail, { monitor: m, nowMs: now, onClose: () => {}, onEdit: () => {}, onPause: () => {}, onSilence: () => {}, onPickValue: () => {} })));

  test("a group a key in the note's order, each value with its lines", () => {
    expect(openedOnGroups(about, ["pod", "tenant"]).map((g) => [g.key, g.values.map((v) => v.value), g.max])).toEqual([
      ["pod", ["web-3", "web-1"], 8],
      ["tenant", ["t-7"], 6],
    ]);
    const t = rail(monitor());
    expect(t).toContain("opened on pod web-3 8 web-1 4 tenant t-7 6");
    expect(t).toContain("notes pod, tenant");
  });

  test("honest empties: no line carried the keys, or the read failed", () => {
    expect(openedOnEmpty({ about_failed: false }, ["pod", "tenant"])).toBe("no line carried pod or tenant");
    expect(openedOnEmpty({ about_failed: false }, ["pod", "tenant", "user_id"])).toBe("no line carried pod, tenant or user_id");
    expect(rail(monitor({ open: stretch({ about: [], about_failed: true }) }))).toContain("opened on could not be read when it opened");
  });

  test("a monitor that notes nothing shows neither row", () => {
    const t = rail(monitor({ note: [], open: stretch({ about: [] }) }));
    expect(t).not.toContain("opened on");
    expect(t).not.toContain("notes");
  });
});

describe("sheet 53d: the Note field", () => {
  test("offers the hunt's keys, most rows first, without noted or text keys, narrowed by what is typed", () => {
    const keys = [
      { k: "user_id", n: 12 },
      { k: "message", n: 12 },
      { k: "pod", n: 12 },
      { k: "region", n: 9 },
    ];
    expect(noteKeyChoices(keys, ["pod"], "").map((k) => k.k)).toEqual(["user_id", "region"]);
    expect(noteKeyChoices(keys, [], "reg").map((k) => k.k)).toEqual(["region"]);
  });

  test("a typed key is checked as the API checks it", () => {
    expect(addNoteKey(["pod"], " tenant ")).toEqual(["pod", "tenant"]);
    expect(addNoteKey(["a", "b", "c", "d"], "e")).toEqual({ error: "note holds at most 4 keys" });
    expect(addNoteKey([], "body")).toMatchObject({ error: expect.stringContaining("text") });
  });
});
