import { beforeAll, describe, expect, test } from "bun:test";
import { clickhouseInsertJsonEachRow, pingClickHouse } from "../shared/clickhouse";
import { migrateStore } from "../shared/migrate";

// A service of this run only, so reruns on one ClickHouse do not read each other's rows.
const run = `lines_test_${Date.now().toString(36)}`;
const api = `${run}-api`;
const other = `${run}-web`;

type Read = { status: number; body: Record<string, unknown> };
let reads: Record<string, Read>;

function ts(msAgo: number): string {
  return new Date(Date.now() - msAgo).toISOString().replace("T", " ").replace("Z", "");
}

function row(service: string, msAgo: number, level: string, message: string, attrs: Record<string, string>): string {
  return JSON.stringify({ tenant_id: "default", service, host: "control", ts: ts(msAgo), level, message, attrs: JSON.stringify(attrs), attr_map: attrs });
}

beforeAll(async () => {
  process.env.CLICKHOUSE_USER ??= "default";
  process.env.CLICKHOUSE_PASSWORD ??= "toposcope";
  if (!(await pingClickHouse())) throw new Error("ClickHouse is required for share lines reads");
  await migrateStore();
  const rows = [
    row(api, 50_000, "info", "sandbox sbx_1 started", { event: "sandbox.started", sandbox_id: "sbx_1", ip: "203.0.113.77" }),
    row(api, 40_000, "warn", "sandbox sbx_1 refused ann@example.com from 203.0.113.77", { event: "sandbox.refused", sandbox_id: "sbx_1", body: "{\"token\":\"t\"}" }),
    row(api, 30_000, "info", "sandbox sbx_2 started", { event: "sandbox.started", sandbox_id: "sbx_2" }),
    row(other, 20_000, "error", "sandbox sbx_1 page failed", { sandbox_id: "sbx_1" }),
  ];
  await clickhouseInsertJsonEachRow(rows.join("\n"), "logs");

  const script = `
    const root = ${JSON.stringify(import.meta.dir)} + "/..";
    const { Hono } = await import("hono");
    const { shareAuth } = await import(root + "/share/operator.ts");
    const { shareReadCache } = await import(root + "/share/read.ts");
    const { shareLinesRoute } = await import(root + "/share/lines.ts");
    const { putShare } = await import(root + "/share/store.ts");
    const { parseShareScope } = await import(root + "/share/scope.ts");
    const { defaultShareLimits } = await import(root + "/share/limits.ts");
    const { defaultShareEmbed } = await import(root + "/share/embed.ts");
    const app = new Hono();
    app.use("/share/*", shareAuth);
    app.get("/share/v1/*", shareReadCache);
    app.get("/share/v1/lines", shareLinesRoute);
    const base = { embed: defaultShareEmbed, limits: defaultShareLimits, expires_at: Date.now() + 86400000, panels: [], raw_params: true };
    const lines = putShare({ ...base, name: "lines", scope: parseShareScope({ logs: "service:${api}", lines: { about: ["sandbox_id"], fields: ["event", "sandbox_id", "ip"] } }) }).secret;
    const counts = putShare({ ...base, name: "counts", scope: parseShareScope({ logs: "service:${api}" }) }).secret;
    const get = async (secret, path) => { const r = await app.request(path, { headers: { authorization: "Bearer " + secret } }); return { status: r.status, body: await r.json() }; };
    const out = {
      one: await get(lines, "/share/v1/lines?about=sandbox_id:sbx_1&range=15m"),
      warn: await get(lines, "/share/v1/lines?about=sandbox_id:sbx_1&range=15m&level=warn"),
      paged: await get(lines, "/share/v1/lines?about=sandbox_id:sbx_1,sandbox_id:sbx_2&range=15m&limit=2"),
      none: await get(counts, "/share/v1/lines?about=sandbox_id:sbx_1&range=15m"),
      tooFar: await get(lines, "/share/v1/lines?about=sandbox_id:sbx_1&range=400d"),
    };
    out.next = await get(lines, "/share/v1/lines?about=sandbox_id:sbx_1,sandbox_id:sbx_2&range=15m&limit=2&cursor=" + encodeURIComponent(out.paged.body.next_cursor));
    console.log(JSON.stringify(out));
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

describe("GET /share/v1/lines", () => {
  test("the rows about the id named, inside the share's logs, newest first, with only the fields listed, masked", () => {
    expect(reads.one!.status).toBe(200);
    const lines = reads.one!.body.lines as Array<Record<string, unknown>>;
    expect(lines.map((l) => [l.service, l.level, l.message, l.attrs])).toEqual([
      [api, "warn", "sandbox sbx_1 refused [email] from 203.0.113.0/24", { event: "sandbox.refused", sandbox_id: "sbx_1" }],
      [api, "info", "sandbox sbx_1 started", { event: "sandbox.started", sandbox_id: "sbx_1", ip: "203.0.113.0/24" }],
    ]);
  });

  test("a level reads that level and above", () => {
    expect((reads.warn!.body.lines as unknown[]).length).toBe(1);
  });

  test("pages by next_cursor", () => {
    expect((reads.paged!.body.lines as unknown[]).length).toBe(2);
    expect(typeof reads.paged!.body.next_cursor).toBe("string");
    expect((reads.next!.body.lines as Array<Record<string, unknown>>).map((l) => l.message)).toEqual(["sandbox sbx_1 started"]);
  });

  test("a share without lines reads none, and the window keeps to the share's limits", () => {
    expect(reads.none!).toEqual({ status: 404, body: { error: "this share reads no log lines" } });
    expect(reads.tooFar!.status).toBe(400);
  });
});
