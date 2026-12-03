import { describe, expect, test } from "bun:test";
import type { MonitorStretch } from "../alerts/monitor-store";
import type { AlertRule } from "../control/alerts";
import { aboutUnderScope, monitorsUnderScope, passesOut } from "./monitors";
import { parseShareScope, type ShareScope } from "./scope";

function scope(monitors: string[]): ShareScope {
  const parsed = parseShareScope({ monitors });
  if ("error" in parsed) {
    throw new Error(parsed.error);
  }
  return parsed;
}

const at = (iso: string) => Date.parse(iso);

function rule(id: string, name: string, service: string, more: Partial<AlertRule> = {}): AlertRule {
  return {
    id,
    name,
    service,
    host: "",
    kind: "threshold",
    source: "search",
    state: "ok",
    query: "event:box.unreachable account_id:acc_1",
    webhook_url: "https://ntfy.sh/secret-topic",
    webhook_urls: null,
    body_template: '{"topic":"secret-topic"}',
    paused_at: null,
    last_result: "ok",
    last_value: 0,
    last_result_at: at("2026-12-01T11:59:00Z"),
    ...more,
  } as AlertRule;
}

function stretch(monitorId: string, opened: string, resolved: string | null): MonitorStretch {
  return {
    id: `${monitorId}-${opened}`,
    monitor_id: monitorId,
    opened_at: at(opened),
    resolved_at: resolved === null ? null : at(resolved),
    closed_by: resolved === null ? null : "ok",
    open_value: 3,
    open_count: 3,
    open_message: "count 3 ≥ 1 on host 10.0.0.7 for account acc_1",
    last_value: 4,
    last_count: 4,
    last_at: at(opened),
  } as MonitorStretch;
}

const rules = [
  rule("m1", "Box not answering", "api", { state: "open", host: "ovh-01", last_result: "fail", last_value: 2 }),
  rule("m2", "Backup failed", "db-backup"),
  rule("m3", "Payroll slow", "payroll"),
];
const stretches = [
  stretch("m1", "2026-12-01T10:00:00Z", "2026-12-01T10:20:00Z"),
  stretch("m1", "2026-12-01T11:30:00Z", null),
  stretch("m3", "2026-12-01T09:00:00Z", null),
];
const openSince = (id: string) => (id === "m1" ? at("2026-12-01T11:30:00Z") : null);

describe("a share's monitors (GET /share/v1/monitors)", () => {
  test("only the monitors of the services the scope names, by name, with their stretches oldest first", () => {
    const read = monitorsUnderScope(scope(["api", "db-backup"]), rules, stretches, openSince);
    expect(read.map((m) => m.name)).toEqual(["Backup failed", "Box not answering"]);
    const box = read.find((m) => m.id === "m1")!;
    expect(box).toEqual({
      id: "m1",
      name: "Box not answering",
      service: "api",
      host: "ovh-01",
      source: "search",
      kind: "threshold",
      state: "open",
      paused: false,
      open_since: "2026-12-01T11:30:00.000Z",
      last_result: "fail",
      last_value: 2,
      last_result_at: "2026-12-01T11:59:00.000Z",
      stretches: [
        { opened_at: "2026-12-01T10:00:00.000Z", resolved_at: "2026-12-01T10:20:00.000Z", closed_by: "ok", open_value: 3, open_count: 3, last_value: 4 },
        { opened_at: "2026-12-01T11:30:00.000Z", resolved_at: null, closed_by: null, open_value: 3, open_count: 3, last_value: 4 },
      ],
    });
    expect(read.find((m) => m.id === "m2")).toMatchObject({ state: "ok", open_since: null, host: null, stretches: [] });
  });

  test("never its query, where it calls, its body or the message of the result that opened it", () => {
    const text = JSON.stringify(monitorsUnderScope(scope(["*"]), rules, stretches, openSince));
    for (const leak of ["secret-topic", "ntfy.sh", "account_id", "acc_1", "10.0.0.7", "event:box"]) {
      expect(text).not.toContain(leak);
    }
  });

  test("* reads every monitor; a share that names none reads none", () => {
    expect(monitorsUnderScope(scope(["*"]), rules, stretches, openSince)).toHaveLength(3);
    const metricsOnly = parseShareScope({ metric_names: ["cpu"] }) as ShareScope;
    expect(monitorsUnderScope(metricsOnly, rules, stretches, openSince)).toEqual([]);
  });
});

describe("what a share's stretches were about", () => {
  const noted = (monitorId: string, opened: string) => ({
    ...stretch(monitorId, opened, null),
    about: [
      { key: "tenant", value: "t-7", count: 4 },
      { key: "client_ip", value: "10.0.0.7", count: 3 },
      { key: "user_email", value: "ana@example.com", count: 2 },
      { key: "pod", value: "web-3", count: 5 },
    ],
  });
  const withLines = (about: string[]): ShareScope => {
    const parsed = parseShareScope({ monitors: ["api"], logs: "service:api", lines: { about, fields: [] } });
    if ("error" in parsed) {
      throw new Error(parsed.error);
    }
    return parsed;
  };

  test("only keys the share's lines.about holds; the rest are dropped", () => {
    expect(aboutUnderScope(withLines(["tenant", "pod"]), noted("m1", "2026-12-01T11:30:00Z").about)).toEqual([
      { key: "tenant", value: "t-7", count: 4 },
      { key: "pod", value: "web-3", count: 5 },
    ]);
    expect(aboutUnderScope(withLines(["host"]), noted("m1", "2026-12-01T11:30:00Z").about)).toEqual([]);
  });

  test("values are masked as lines are: IPs cut to their network, emails masked", () => {
    expect(aboutUnderScope(withLines(["client_ip", "user_email"]), noted("m1", "2026-12-01T11:30:00Z").about)).toEqual([
      { key: "client_ip", value: "10.0.0.0/24", count: 3 },
      { key: "user_email", value: "[email]", count: 2 },
    ]);
  });

  test("a share without lines gets no about", () => {
    const read = monitorsUnderScope(scope(["api"]), rules, [noted("m1", "2026-12-01T11:30:00Z")], openSince);
    expect(read[0]!.stretches[0]).not.toHaveProperty("about");
    expect(JSON.stringify(read)).not.toContain("t-7");
  });

  test("a share with lines gets about on each stretch, filtered", () => {
    const read = monitorsUnderScope(withLines(["tenant"]), rules, [noted("m1", "2026-12-01T11:30:00Z"), stretch("m1", "2026-12-01T10:00:00Z", "2026-12-01T10:20:00Z")], openSince);
    expect(read[0]!.stretches.map((s) => s.about)).toEqual([[], [{ key: "tenant", value: "t-7", count: 4 }]]);
  });
});

describe("a share's monitor results (GET /share/v1/monitors/:id/results)", () => {
  test("each pass is its time, its result and its value, and nothing else a result row holds", () => {
    const passes = [{ at: at("2026-12-01T11:30:00Z"), result: "fail" as const, value: 3, message: "host 10.0.0.7", host: "ovh-01" }];
    expect(passesOut(passes)).toEqual([{ at: "2026-12-01T11:30:00.000Z", result: "fail", value: 3 }]);
  });
});
