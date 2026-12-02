import { isIPv6 } from "node:net";
import type { Context } from "hono";
import { search } from "../query/index";
import { parseEventCursor } from "../shared/event-cursor";
import { levels, type LogEvent, type LogLevel } from "../shared/log-event";
import { windowWithin } from "./limits";
import { refuseShareRead, shareReadDone } from "./read";
import type { ShareScope } from "./scope";

/**
 * `GET /share/v1/lines` — log lines through a share, for an admin console that shows the rows about
 * one record it opened. Only a share whose scope has `lines` reads them, only rows inside its `logs`
 * that carry one of the `about` values the read names, and each row with the attrs `fields` lists
 * alone, its IP addresses cut to their network and its email addresses masked.
 */

/** A row as a share reads it. */
export type ShareLine = {
  ts: string;
  service: string;
  host: string | null;
  level: LogLevel;
  message: string;
  attrs: Record<string, string>;
};

/** The most `about` values one read names: a record and the few ids it goes by. */
export const maxLinesAbout = 4;
/** The most services one read narrows to. */
export const maxLinesServices = 8;
/** Rows a read answers by default and at most; search pages the rest with `cursor`. */
export const defaultLinesLimit = 100;
export const maxLinesLimit = 200;

/** A value a read may name: an id or a name, never a phrase, never a quote. */
const valuePattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const servicePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;

type Refuse = { error: string; status: 400 | 404 };

export type LinesPlan = { q: string; limit: number };

/**
 * The query one lines read runs: the share's `logs`, ANDed with the rows about any value named, and
 * the level and services asked. Anything the scope does not allow is refused before ClickHouse is.
 */
export function planLines(
  scope: ShareScope,
  params: { about?: string; level?: string; service?: string; limit?: string },
): LinesPlan | Refuse {
  if (scope.lines === null || scope.logs === null) {
    return { error: "this share reads no log lines", status: 404 };
  }
  const about: string[] = [];
  for (const part of (params.about ?? "").split(",").map((p) => p.trim()).filter(Boolean)) {
    const colon = part.indexOf(":");
    const key = colon > 0 ? part.slice(0, colon).trim().toLowerCase() : "";
    const value = colon > 0 ? part.slice(colon + 1).trim() : "";
    if (!key || !valuePattern.test(value)) {
      return { error: `about: "${part}" is not key:value`, status: 400 };
    }
    if (!scope.lines.about.includes(key)) {
      return { error: `this share reads no lines about ${key}`, status: 400 };
    }
    about.push(`${key}:"${value}"`);
  }
  if (about.length === 0) {
    return { error: `about is required: the rows read are those about one of ${scope.lines.about.join(", ")}`, status: 400 };
  }
  if (about.length > maxLinesAbout) {
    return { error: `about names at most ${maxLinesAbout} values`, status: 400 };
  }
  const parts = [`(${scope.logs})`, `(${about.join(" OR ")})`];
  const level = params.level?.trim().toLowerCase();
  if (level) {
    const from = levels.indexOf(level as LogLevel);
    if (from < 0) {
      return { error: `level is one of ${levels.join(", ")}: the rows at it and above`, status: 400 };
    }
    parts.push(`(${levels.slice(from).map((l) => `level:${l}`).join(" OR ")})`);
  }
  const services = (params.service ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (services.length > maxLinesServices || services.some((s) => !servicePattern.test(s))) {
    return { error: `service is up to ${maxLinesServices} services, by comma`, status: 400 };
  }
  if (services.length) {
    parts.push(`(${services.map((s) => `service:"${s}"`).join(" OR ")})`);
  }
  const limit = params.limit === undefined || params.limit === "" ? defaultLinesLimit : Number(params.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLinesLimit) {
    return { error: `limit is 1–${maxLinesLimit}`, status: 400 };
  }
  return { q: parts.join(" "), limit };
}

const ipv4 = /\b(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
/** A run that could be an IPv6 address; it is masked only when it is one. */
const ipv6Like = /[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}/g;
const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

/** The first three groups of an IPv6 address, as its /48. */
function ipv6Network(address: string): string {
  const [head = "", tail = ""] = address.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = address.includes("::") ? [...front, ...Array(8 - front.length - back.length).fill("0"), ...back] : front;
  return `${groups.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, "").toLowerCase()).join(":")}::/48`;
}

/**
 * Text as a share hands it out: an IPv4 address cut to its /24, an IPv6 address to its /48, an
 * email address replaced by `[email]`. Emails first, so a domain that looks like digits stays whole.
 */
export function maskLine(text: string): string {
  return text
    .replace(email, "[email]")
    .replace(ipv4, (_m, a, b, c) => `${a}.${b}.${c}.0/24`)
    .replace(ipv6Like, (m) => (m.split(":").length >= 3 && isIPv6(m) ? ipv6Network(m) : m));
}

/** A row read under the scope: only the attrs it lists, each as text, masked. */
export function lineUnderScope(scope: ShareScope, event: LogEvent): ShareLine {
  const fields = scope.lines?.fields ?? [];
  const attrs: Record<string, string> = {};
  for (const [key, value] of Object.entries(event.attrs ?? {})) {
    if (!fields.includes(key.toLowerCase()) || value === null || value === undefined) {
      continue;
    }
    attrs[key] = maskLine(typeof value === "string" ? value : JSON.stringify(value));
  }
  return {
    ts: event.ts,
    service: event.service,
    host: event.host ?? null,
    level: event.level,
    message: maskLine(event.message),
    attrs,
  };
}

/**
 * `GET /share/v1/lines?about=sandbox_id:sbx_1&range=1h` (or `from`/`to`, inside the share's limits),
 * with `level=` (that level and above), `service=` (by comma), `limit=` (1–200) and `cursor=` (the
 * last answer's `next_cursor`): the rows, newest first.
 */
export async function shareLinesRoute(c: Context): Promise<Response> {
  const share = c.get("share");
  const p = c.req.query();
  const plan = planLines(share.scope, { about: p.about, level: p.level, service: p.service, limit: p.limit });
  if ("error" in plan) {
    return refuseShareRead(c, plan.error, plan.status);
  }
  if (!share.raw_params) {
    return refuseShareRead(c, "this share answers its named panels only: name one with panel=", 400);
  }
  const window = windowWithin(share.limits, { from: p.from || undefined, to: p.to || undefined, range: p.range || (p.from ? undefined : "1h") });
  if ("error" in window) {
    return refuseShareRead(c, window.error, 400);
  }
  const cursor = p.cursor?.trim() || undefined;
  if (cursor !== undefined && Number.isNaN(Date.parse(parseEventCursor(cursor).ts))) {
    return refuseShareRead(c, "cursor is the last answer's next_cursor", 400);
  }
  const result = await search({ from: window.from, to: window.to, q: plan.q, limit: plan.limit, cursor, split: "none" });
  return shareReadDone(c, {
    from: result.from,
    to: result.to,
    total: result.total,
    lines: result.events.map((event) => lineUnderScope(share.scope, event)),
    next_cursor: result.nextCursor,
    ...(result.scan?.source === "refused" ? { refused: result.scan.reason } : {}),
  });
}
