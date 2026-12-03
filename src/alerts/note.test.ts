import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { getAlert, recordEvalAttempt, recordWebhookAttempt } from "../control/alerts";
import { migrateControlDb } from "../control/index";
import type { SavedSearch } from "../control/saved-searches";
import type { FacetValue, SearchFilters } from "../query";
import { aboutPerKey, capAbout, maxAboutValueLength, parseNote, topAbout } from "../shared/monitor";
import { readAbout } from "./about";
import type { WebhookOutcome } from "./delivery";
import { passSearchMonitor, type SearchMonitorDeps } from "./monitor";
import { monitorHistory, openStretch } from "./monitor-store";
import { alertWebhookBody, type WebhookPayload } from "./payload";
import { nameOpens } from "./preview";

const minute = 60_000;
const t0 = Date.parse("2026-12-03T10:00:00.000Z");

const saved = {
  id: "saved-1",
  name: "checkout waits",
  query: "service:checkout level:warn",
  range: "10m",
  from_ts: null,
  to_ts: null,
  agg: null,
} as SavedSearch;

function freshDb(): Database {
  const db = new Database(":memory:");
  migrateControlDb(db);
  return db;
}

function addRule(db: Database, over: Record<string, unknown> = {}): void {
  const row: Record<string, unknown> = {
    id: "mon-1",
    name: "Checkout waits",
    query: saved.query,
    webhook_url: "https://hooks.example.com/page",
    saved_search_id: saved.id,
    threshold: 5,
    enabled: 1,
    created_at: t0 - 60 * minute,
    kind: "threshold",
    body_kind: "default",
    source: "search",
    remind_every: "window",
    service: "checkout",
    ...over,
  };
  const cols = Object.keys(row);
  db.query(`INSERT INTO alert_rules (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(
    ...(Object.values(row) as Array<string | number | null>),
  );
}

const values: Record<string, Array<{ value: string; count: number }>> = {
  tenant: [
    { value: "t-7", count: 4 },
    { value: "t-2", count: 1 },
  ],
  pod: [{ value: "web-3", count: 5 }],
};

function rig(db: Database) {
  const sent: Array<Record<string, unknown>> = [];
  const asked: string[][] = [];
  let reading = 0;
  const deps: SearchMonitorDeps = {
    db,
    read: async () => ({ expr: null, count: reading, value: reading, refused: false }),
    post: async (_url: string, payload: WebhookPayload): Promise<WebhookOutcome> => {
      sent.push(JSON.parse(payload.body) as Record<string, unknown>);
      return { ok: true, status: "200", error: null };
    },
    publicUrl: () => null,
    recordWebhook: recordWebhookAttempt,
    recordEval: recordEvalAttempt,
    about: async (_s, keys) => {
      asked.push(keys);
      return keys.flatMap((k) => capAbout(k, values[k] ?? []));
    },
  };
  return {
    sent,
    asked,
    async at(minutes: number, value: number) {
      reading = value;
      await passSearchMonitor(getAlert("mon-1", db)!, saved, t0 + minutes * minute, deps);
    },
  };
}

describe("a monitor notes which values it opened on", () => {
  test("a stretch keeps the noted keys' top values when it opens, read once", async () => {
    const db = freshDb();
    addRule(db, { note: JSON.stringify(["pod", "tenant"]) });
    const m = rig(db);
    await m.at(0, 5);
    await m.at(1, 6);
    expect(m.asked).toEqual([["pod", "tenant"]]);
    expect(openStretch("mon-1", db)!.about).toEqual([
      { key: "pod", value: "web-3", count: 5 },
      { key: "tenant", value: "t-7", count: 4 },
      { key: "tenant", value: "t-2", count: 1 },
    ]);
    expect(m.sent[0]).toMatchObject({ state: "open", about: [{ key: "pod", value: "web-3", count: 5 }, {}, {}] });
  });

  test("a monitor with no note reads nothing more, keeps none, and its call is as before", async () => {
    const db = freshDb();
    addRule(db);
    expect(getAlert("mon-1", db)!.note).toEqual([]);
    const m = rig(db);
    await m.at(0, 9);
    expect(m.asked).toEqual([]);
    expect(monitorHistory("mon-1", 1, db)[0]!.about).toEqual([]);
    expect(monitorHistory("mon-1", 1, db)[0]!.about_failed).toBe(false);
    expect(m.sent[0]).not.toHaveProperty("about");
  });

  test("a fewer-than monitor keeps none: there are no rows to be about", async () => {
    const db = freshDb();
    addRule(db, { note: JSON.stringify(["pod"]), opens_when: "fewer_than", threshold: 1 });
    const m = rig(db);
    await m.at(0, 0);
    expect(openStretch("mon-1", db)).not.toBeNull();
    expect(m.asked).toEqual([]);
    expect(openStretch("mon-1", db)!.about).toEqual([]);
  });

  test("a failed read of what it was about still opens it", async () => {
    const db = freshDb();
    addRule(db, { note: JSON.stringify(["pod"]) });
    const sent: unknown[] = [];
    await passSearchMonitor(getAlert("mon-1", db)!, saved, t0, {
      db,
      read: async () => ({ expr: null, count: 9, value: 9, refused: false }),
      post: async () => {
        sent.push(1);
        return { ok: true, status: "200", error: null };
      },
      publicUrl: () => null,
      recordWebhook: recordWebhookAttempt,
      recordEval: recordEvalAttempt,
      about: async () => {
        throw new Error("ClickHouse is down");
      },
    });
    expect(openStretch("mon-1", db)!.about).toEqual([]);
    expect(openStretch("mon-1", db)!.about_failed).toBe(true);
    expect(sent).toHaveLength(1);
  });
});

describe("the cap", () => {
  test("at most 10 values a key, most rows first; empty and over-long values are dropped", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ value: `v${i}`, count: i + 1 }));
    const kept = capAbout("tenant", [...many, { value: "", count: 99 }, { value: "x".repeat(maxAboutValueLength + 1), count: 99 }]);
    expect(kept).toHaveLength(aboutPerKey);
    expect(kept[0]).toEqual({ key: "tenant", value: "v24", count: 25 });
    expect(kept.every((a) => a.value.length > 0 && a.value.length <= maxAboutValueLength)).toBe(true);
  });

  test("readAbout asks for 10 a key over the saved search's window and caps what comes back", async () => {
    const calls: Array<{ filters: SearchFilters; key: string; limit?: number }> = [];
    const top = async (filters: SearchFilters, key: string, limit?: number): Promise<FacetValue[]> => {
      calls.push({ filters, key, limit });
      return Array.from({ length: 30 }, (_, i) => ({ v: `${key}-${i}`, n: 100 - i }));
    };
    const about = await readAbout(saved, ["pod", "tenant"], top);
    expect(calls).toEqual([
      { filters: { q: saved.query, range: "10m" }, key: "pod", limit: 10 },
      { filters: { q: saved.query, range: "10m" }, key: "tenant", limit: 10 },
    ]);
    expect(about).toHaveLength(20);
  });
});

describe("note", () => {
  test("up to 4 keys; message and body are text, not values", () => {
    expect(parseNote(["pod", " tenant ", "pod"])).toEqual(["pod", "tenant"]);
    expect(parseNote("pod, tenant")).toEqual(["pod", "tenant"]);
    expect(parseNote(null)).toEqual([]);
    expect(parseNote(["a", "b", "c", "d", "e"])).toEqual({ error: "note holds at most 4 keys" });
    expect(parseNote(["message"])).toMatchObject({ error: expect.stringContaining("text") });
    expect(parseNote(["no spaces"])).toMatchObject({ error: expect.stringContaining("not a key") });
  });

  test("the top value is the first noted key's", () => {
    const about = [
      { key: "tenant", value: "t-7", count: 4 },
      { key: "pod", value: "web-3", count: 5 },
    ];
    expect(topAbout(about, ["pod", "tenant"])).toEqual({ key: "pod", value: "web-3", count: 5 });
    expect(topAbout([], ["pod"])).toBeNull();
  });

  test("Slack's words name the top value", () => {
    const body = alertWebhookBody({
      url: "https://hooks.slack.com/services/x",
      alert: { id: "m", name: "Checkout waits", threshold: 5 },
      count: 6,
      value: 6,
      agg: null,
      query: saved.query,
      firedAt: new Date(t0).toISOString(),
      top: { key: "pod", value: "web-3", count: 5 },
      about: [{ key: "pod", value: "web-3", count: 5 }],
    }) as { text: string };
    expect(body.text).toStartWith("Toposcope: Checkout waits: pod web-3 — ");
  });
});

describe("the preview names what each would-be open was about", () => {
  test("the last 3 opens each name the key's top value in the bar that opened them; older ones none", async () => {
    const step = 5 * minute;
    const opens = [0, 1, 2, 3].map((i) => ({ from: new Date(t0 + i * 10 * step).toISOString(), to: null as string | null }));
    const asked: Array<{ filters: SearchFilters; key: string; limit?: number }> = [];
    const top = async (filters: SearchFilters, key: string, limit?: number): Promise<FacetValue[]> => {
      asked.push({ filters, key, limit });
      return filters.from === opens[2]!.from ? [] : [{ v: "web-3", n: 7 }];
    };
    await nameOpens(opens, "pod", "service:checkout", step, top);
    expect(asked.map((a) => a.filters)).toEqual(
      opens.slice(1).map((o) => ({ q: "service:checkout", from: o.from, to: new Date(Date.parse(o.from) + step).toISOString() })),
    );
    expect(opens.map((o) => (o as { about?: unknown }).about)).toEqual([undefined, { key: "pod", value: "web-3", count: 7 }, null, { key: "pod", value: "web-3", count: 7 }]);
  });

  test("no note names nothing", async () => {
    const opens = [{ from: new Date(t0).toISOString(), to: null }];
    await nameOpens(opens, undefined, "", minute, async () => {
      throw new Error("not read");
    });
    expect(opens[0]).not.toHaveProperty("about");
  });
});
