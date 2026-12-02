import { describe, expect, test } from "bun:test";
import { compileQuery } from "../query/compile";
import { lineUnderScope, maskLine, maxLinesLimit, planLines } from "./lines";
import { parseShareScope, type ShareScope } from "./scope";

function scope(raw: Record<string, unknown>): ShareScope {
  const parsed = parseShareScope(raw);
  if ("error" in parsed) {
    throw new Error(parsed.error);
  }
  return parsed;
}

const admin = scope({
  logs: "service:api OR service:agent",
  lines: { about: ["sandbox_id", "box", "host", "account_id", "org_id"], fields: ["event", "sandbox_id", "box", "why", "ip"] },
});

describe("a share's lines in its scope", () => {
  test("are read only inside logs, and name at least one key", () => {
    expect(parseShareScope({ metric_names: ["x"], lines: { about: ["box"] } })).toEqual({ error: "lines are read inside logs: give logs too" });
    expect(parseShareScope({ logs: "service:api", lines: { about: [] } })).toEqual({ error: "lines.about names at least one key a read must name a value of" });
    expect(parseShareScope({ logs: "service:api", lines: ["box"] })).toEqual({ error: "lines is an object of about and fields, or null" });
    expect(scope({ logs: "service:api" }).lines).toBeNull();
    expect(admin.lines).toEqual({ about: ["sandbox_id", "box", "host", "account_id", "org_id"], fields: ["event", "sandbox_id", "box", "why", "ip"] });
  });
});

describe("a lines read under a share", () => {
  test("is the scope's logs ANDed with the rows about any value named, the level and above, and the services asked", () => {
    const plan = planLines(admin, { about: "box:ovh-01,host:ovh-01", level: "warn", service: "agent" });
    expect(plan).toEqual({
      q: '(service:api OR service:agent) (box:"ovh-01" OR host:"ovh-01") (level:warn OR level:error OR level:fatal) (service:"agent")',
      limit: 100,
    });
    expect(compileQuery((plan as { q: string }).q).faults).toEqual([]);
  });

  test("names what it is about, from the keys the share lists, as plain ids", () => {
    expect(planLines(admin, {})).toEqual({ error: "about is required: the rows read are those about one of sandbox_id, box, host, account_id, org_id", status: 400 });
    expect(planLines(admin, { about: "email:ann" })).toEqual({ error: "this share reads no lines about email", status: 400 });
    expect(planLines(admin, { about: 'box:ovh-01" OR service:"web' })).toEqual({ error: 'about: "box:ovh-01" OR service:"web" is not key:value', status: 400 });
    expect(planLines(admin, { about: "box:x,box:y,box:z,box:w,box:v" })).toEqual({ error: "about names at most 4 values", status: 400 });
  });

  test("refuses a level, a service or a limit it does not know", () => {
    expect(planLines(admin, { about: "box:a", level: "loud" })).toMatchObject({ status: 400 });
    expect(planLines(admin, { about: "box:a", service: "API) OR (x" })).toMatchObject({ status: 400 });
    expect(planLines(admin, { about: "box:a", limit: String(maxLinesLimit + 1) })).toMatchObject({ status: 400 });
    expect(planLines(admin, { about: "box:a", limit: "0" })).toMatchObject({ status: 400 });
  });

  test("a share without lines reads none", () => {
    expect(planLines(scope({ logs: "service:api" }), { about: "box:a" })).toEqual({ error: "this share reads no log lines", status: 404 });
  });
});

describe("a line as a share hands it out", () => {
  test("cuts IPv4 to its /24 and IPv6 to its /48, and masks emails", () => {
    expect(maskLine("from 203.0.113.77 and 2001:db8:85a3::8a2e:370:7334 by ann@example.com")).toBe("from 203.0.113.0/24 and 2001:db8:85a3::/48 by [email]");
    expect(maskLine("at 12:34:56, version 1.2.3.4.5, port :443")).toBe("at 12:34:56, version 1.2.3.0/24.5, port :443");
    expect(maskLine("::1 and fe80::1")).toBe("0:0:0::/48 and fe80:0:0::/48");
  });

  test("keeps only the attrs the share lists, as text, masked", () => {
    const line = lineUnderScope(admin, {
      ts: "2026-12-02T10:00:00.000Z",
      service: "api",
      host: "control",
      level: "warn",
      message: "sandbox sbx_1 refused a call from 198.51.100.9",
      attrs: { event: "sandbox.refused", sandbox_id: "sbx_1", ip: "198.51.100.9", body: "{\"token\":\"secret\"}", account_email: "a@b.co" },
    });
    expect(line).toEqual({
      ts: "2026-12-02T10:00:00.000Z",
      service: "api",
      host: "control",
      level: "warn",
      message: "sandbox sbx_1 refused a call from 198.51.100.0/24",
      attrs: { event: "sandbox.refused", sandbox_id: "sbx_1", ip: "198.51.100.0/24" },
    });
  });
});
