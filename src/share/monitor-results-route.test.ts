import { beforeAll, describe, expect, test } from "bun:test";
import { pingClickHouse } from "../shared/clickhouse";
import { migrateStore } from "../shared/migrate";

// Monitors of this run only, so reruns on one ClickHouse do not read each other's results.
const run = `results_test_${Date.now().toString(36)}`;

type Read = { status: number; body: Record<string, unknown> };
let reads: Record<string, Read>;
const minute = 60_000;
// A whole hour back, so that each minute's passes fall in one 1m bar whatever the clock says.
const t0 = Math.floor(Date.now() / (60 * minute)) * 60 * minute - 60 * minute;

beforeAll(async () => {
  process.env.CLICKHOUSE_USER ??= "default";
  process.env.CLICKHOUSE_PASSWORD ??= "toposcope";
  if (!(await pingClickHouse())) throw new Error("ClickHouse is required for share monitor results reads");
  await migrateStore();

  const script = `
    const root = ${JSON.stringify(import.meta.dir)} + "/..";
    const { Hono } = await import("hono");
    const { getDb } = await import(root + "/control/index.ts");
    const { recordPushResults } = await import(root + "/alerts/monitor-results.ts");
    const { shareAuth } = await import(root + "/share/operator.ts");
    const { shareReadCache } = await import(root + "/share/read.ts");
    const { shareMonitorResultsRoute } = await import(root + "/share/monitors.ts");
    const { putShare } = await import(root + "/share/store.ts");
    const { parseShareScope } = await import(root + "/share/scope.ts");
    const { defaultShareLimits } = await import(root + "/share/limits.ts");
    const { defaultShareEmbed } = await import(root + "/share/embed.ts");
    const db = getDb();
    for (const [id, service] of [["${run}-box", "api"], ["${run}-pay", "payroll"]]) {
      db.query("INSERT INTO alert_rules (id, name, query, webhook_url, threshold, enabled, created_at, kind, source, service) VALUES (?, ?, 'event:box.unreachable', '', 1, 1, ?, 'threshold', 'search', ?)").run(id, id, Date.now(), service);
    }
    const pass = (monitor, minutes, result, value, message = "") => ({ monitor_id: monitor, at: ${t0} + minutes * ${minute}, result, value, exit_code: null, duration_ms: null, unit: null, message, host: "", via: "search", service: "api" });
    await recordPushResults([
      pass("${run}-box", 0, "ok", 0),
      pass("${run}-box", 0.5, "fail", 3, "on host 10.0.0.7"),
      pass("${run}-box", 0.9, "ok", 1),
      pass("${run}-box", 2, "ok", 0),
      pass("${run}-pay", 0, "fail", 9),
    ]);
    const app = new Hono();
    app.use("/share/*", shareAuth);
    app.get("/share/v1/*", shareReadCache);
    app.get("/share/v1/monitors/:id/results", shareMonitorResultsRoute);
    const base = { embed: defaultShareEmbed, limits: defaultShareLimits, expires_at: Date.now() + 86400000, panels: [], raw_params: true };
    const api = putShare({ ...base, name: "api", scope: parseShareScope({ monitors: ["api"] }) }).secret;
    const none = putShare({ ...base, name: "none", scope: parseShareScope({ logs: "service:api" }) }).secret;
    const get = async (secret, path) => { const r = await app.request(path, { headers: { authorization: "Bearer " + secret } }); return { status: r.status, body: await r.json() }; };
    const window = "from=" + new Date(${t0} - ${minute}).toISOString() + "&to=" + new Date(${t0} + 10 * ${minute}).toISOString();
    console.log(JSON.stringify({
      box: await get(api, "/share/v1/monitors/${run}-box/results?" + window),
      wide: await get(api, "/share/v1/monitors/${run}-box/results?" + window + "&step=5m"),
      other: await get(api, "/share/v1/monitors/${run}-pay/results?" + window),
      unknown: await get(api, "/share/v1/monitors/nobody/results?" + window),
      noMonitors: await get(none, "/share/v1/monitors/${run}-box/results?" + window),
      tooFar: await get(api, "/share/v1/monitors/${run}-box/results?range=400d"),
    }));
  `;
  const child = Bun.spawnSync([process.execPath, "--eval", script], {
    env: { ...process.env, SQLITE_PATH: ":memory:" },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (child.exitCode !== 0) {
    throw new Error(child.stderr.toString());
  }
  reads = JSON.parse(child.stdout.toString().trim().split("\n").at(-1)!);
});

const iso = (ms: number) => new Date(ms).toISOString();

describe("GET /share/v1/monitors/:id/results", () => {
  test("a bar a column that has any: the worst result in it and the value read then, oldest first, and nothing else", () => {
    expect(reads.box!.status).toBe(200);
    expect(reads.box!.body).toMatchObject({ id: `${run}-box`, name: `${run}-box`, step_ms: minute });
    expect(reads.box!.body.passes).toEqual([
      { at: iso(t0 + 0.5 * minute), result: "fail", value: 3 },
      { at: iso(t0 + 2 * minute), result: "ok", value: 0 },
    ]);
  });

  test("a wider step asked for gives wider bars", () => {
    expect(reads.wide!.body.step_ms).toBe(5 * minute);
    expect(reads.wide!.body.passes).toEqual([{ at: iso(t0 + 0.5 * minute), result: "fail", value: 3 }]);
  });

  test("a monitor the scope may not read is answered as one there is not", () => {
    expect(reads.other!).toEqual({ status: 404, body: { error: "no monitor this share reads has that id" } });
    expect(reads.unknown!).toEqual(reads.other!);
  });

  test("a share that reads no monitors reads no results, and the window keeps to the share's limits", () => {
    expect(reads.noMonitors!).toEqual({ status: 404, body: { error: "this share reads no monitors" } });
    expect(reads.tooFar!.status).toBe(400);
  });
});
