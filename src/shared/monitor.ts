import { seriesLabel } from "../query/agg";
import { formatDuration } from "./duration";

/**
 * A monitor (#175): a name, a source, a state and the calls it sends. Shared by the server,
 * which keeps the state, and Watch, which draws it.
 */

/**
 * Where a monitor's results come from: a saved search, new fingerprints, pushed results (#177),
 * a URL it calls (#178), or a port it connects to and the certificate it answers with (#180).
 */
export const monitorSources = ["search", "fingerprints", "push", "http", "tcp", "cert"] as const;
export type MonitorSource = (typeof monitorSources)[number];

export function parseSource(value: unknown): MonitorSource | null {
  return typeof value === "string" && (monitorSources as readonly string[]).includes(value)
    ? (value as MonitorSource)
    : null;
}

/** A saved search's series (an alert's `threshold` kind), or new fingerprints after a mark (`first_seen`). */
export function sourceOfKind(kind: "threshold" | "first_seen"): MonitorSource {
  return kind === "first_seen" ? "fingerprints" : "search";
}

export function kindOfSource(source: MonitorSource): "threshold" | "first_seen" {
  return source === "fingerprints" ? "first_seen" : "threshold";
}

export type MonitorState = "ok" | "open";

/**
 * What opens a search monitor (#176): its series at least the threshold (a search that goes
 * loud), or fewer than it (a search that goes quiet).
 */
export const opensWhenIds = ["at_least", "fewer_than"] as const;
export type OpensWhen = (typeof opensWhenIds)[number];

/**
 * What a search monitor compares (#279): its saved search's series (a count, or its `agg`), or the
 * share of all rows its search matches in the window, in percent.
 */
export const monitorMeasures = ["series", "share"] as const;
export type MonitorMeasure = (typeof monitorMeasures)[number];

export function parseMonitorMeasure(value: unknown): MonitorMeasure | null {
  return typeof value === "string" && (monitorMeasures as readonly string[]).includes(value) ? (value as MonitorMeasure) : null;
}

export function parseOpensWhen(value: unknown): OpensWhen | null {
  return typeof value === "string" && (opensWhenIds as readonly string[]).includes(value)
    ? (value as OpensWhen)
    : null;
}

/**
 * Why fewer than cannot read a saved search: a percentile or an average over no rows has no
 * value, and a fixed from/to never moves on. Null when it can.
 */
export function fewerThanProblem(saved: { agg?: string | null; range: string | null }): string | null {
  if (saved.agg && saved.agg.trim().toLowerCase() !== "rate") {
    return `fewer than reads a count or a rate; ${seriesLabel(saved.agg.trim())} over no lines has no value`;
  }
  if (!saved.range) {
    return "fewer than needs a relative window (range=15m), not a fixed from/to";
  }
  return null;
}

/**
 * Why a fewer-than monitor stayed shut on its last pass while its reading said it would open
 * (#176): Toposcope has not been up for one whole window yet, or a linked source that could feed
 * the count is short inside the window, so the count is a floor. A refused or failed reading is
 * the monitor's `last_status`.
 */
export type CantTell =
  | { kind: "starting"; at: number; until: number }
  | { kind: "held"; at: number; sources: Array<{ name: string; state: "behind" | "quiet" | "hole" }> };

export function parseCantTell(raw: string | null | undefined): CantTell | null {
  if (!raw) {
    return null;
  }
  try {
    const value = JSON.parse(raw) as CantTell;
    if (value && typeof value === "object" && (value.kind === "starting" || value.kind === "held")) {
      return value;
    }
  } catch {
    // An unreadable note says nothing.
  }
  return null;
}

/** "starting, up 4m of 15m", "prod-us behind", "a refused reading": why it can't tell, in Watch's words. */
export function cantTellWords(
  m: { cant_tell: CantTell | null; last_status: string | null },
  windowMs: number,
  nowMs: number,
): string | null {
  if (m.last_status === "refused") {
    return "a refused reading";
  }
  if (m.last_status === "error") {
    return "a failed reading";
  }
  const why = m.cant_tell;
  if (!why) {
    return null;
  }
  if (why.kind === "starting") {
    const up = Math.max(0, nowMs - (why.until - windowMs));
    return `starting, up ${formatDuration(Math.min(up, windowMs), "long")} of ${formatDuration(windowMs, "long")}`;
  }
  const shown = why.sources.slice(0, 2).map((s) => `${s.name} ${s.state === "hole" ? "has a hole" : s.state}`);
  const more = why.sources.length - shown.length;
  return more > 0 ? `${shown.join(", ")} +${more}` : shown.join(", ");
}

/** A result: a fail opens a monitor, the first ok after it resolves it, a warn shows and changes nothing. */
export type MonitorResult = "ok" | "warn" | "fail";

/** How often an open monitor reminds: never, once per its search's window, or every 1h, 4h or 24h. An HTTP(S) monitor has no window. */
export const remindIds = ["off", "window", "1h", "4h", "24h"] as const;
export type RemindId = (typeof remindIds)[number];

/** A new monitor reminds every 4h; an alert that existed before 0.6 keeps calling once per window. */
export const defaultRemind: RemindId = "4h";

const remindFixedMs: Record<"1h" | "4h" | "24h", number> = {
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "24h": 24 * 60 * 60_000,
};

export function parseRemind(value: unknown): RemindId | null {
  return typeof value === "string" && (remindIds as readonly string[]).includes(value)
    ? (value as RemindId)
    : null;
}

/** Milliseconds between reminders, or null when it does not remind. */
export function remindEveryMs(id: RemindId, windowMs: number): number | null {
  if (id === "off") {
    return null;
  }
  if (id === "window") {
    return windowMs;
  }
  return remindFixedMs[id];
}

/** An open or resolved call that does not go through is tried each pass for this long. */
export const callRetryMs = 60 * 60_000;

/** Stretches kept a monitor; older ones and their calls are dropped. */
export const keptStretches = 200;

/** Columns a lane's results are read in (`monitor_results`), whatever the clock: 6 minutes a column over 24h. */
export const laneColumns = 240;

/** "fewer than 1", "rate fewer than 0.5", "p99(duration_ms) at least 800": what opens it, in words. */
export function opensWhenWords(opensWhen: OpensWhen, series: string | null, threshold: number, measure: MonitorMeasure = "series"): string {
  const n = Number.isInteger(threshold) ? threshold.toLocaleString("en-US") : String(Number(threshold.toPrecision(6)));
  if (measure === "share") {
    return `${opensWhen === "fewer_than" ? "fewer than" : "at least"} ${n}% of all rows`;
  }
  return `${series ? `${series} ` : ""}${opensWhen === "fewer_than" ? "fewer than" : "at least"} ${n}`;
}


/** The most keys a monitor notes the values of. */
export const maxNoteKeys = 4;
/** The most values kept a noted key when a stretch opens. */
export const aboutPerKey = 10;
/** A value longer than this is not kept: a noted key names a record, not a message. */
export const maxAboutValueLength = 200;
/** Keys whose values are text, never a record's name: a monitor does not note them. */
const unnotedKeys = new Set(["message", "body", "msg"]);

/** One value a stretch was about when it opened, and how many matched rows carried it. */
export type StretchAbout = { key: string; value: string; count: number };

/**
 * A monitor's `note` from a create or update: up to 4 attribute keys whose top values a stretch
 * keeps when it opens. A list or a comma-separated string; empty is none.
 */
export function parseNote(raw: unknown): string[] | { error: string } {
  if (raw === undefined || raw === null) {
    return [];
  }
  const items = typeof raw === "string" ? raw.split(/[\s,]+/) : Array.isArray(raw) ? raw : null;
  if (!items) {
    return { error: "note is a list of keys" };
  }
  const keys: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") {
      return { error: "note is a list of keys" };
    }
    const key = item.trim();
    if (key === "") {
      continue;
    }
    if (!/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(key) || key.length > 64) {
      return { error: `note: "${item}" is not a key` };
    }
    if (unnotedKeys.has(key.toLowerCase())) {
      return { error: `note: ${key} is text, not a value a line is about` };
    }
    if (!keys.includes(key)) {
      keys.push(key);
    }
  }
  if (keys.length > maxNoteKeys) {
    return { error: `note holds at most ${maxNoteKeys} keys` };
  }
  return keys;
}

/** A stored note: a JSON list, or none. */
export function parseStoredNote(raw: string | null | undefined): string[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed = parseNote(JSON.parse(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** A stretch's stored `about`: a JSON list of {key, value, count}, or none. */
export function parseStoredAbout(raw: string | null | undefined): StretchAbout[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (a): a is StretchAbout =>
        !!a && typeof a === "object" && typeof a.key === "string" && typeof a.value === "string" && typeof a.count === "number",
    );
  } catch {
    return [];
  }
}

/**
 * What a stretch keeps of one noted key's top values: at most 10, each an exact value no longer
 * than 200 characters, most rows first.
 */
export function capAbout(key: string, values: Array<{ value: string; count: number }>): StretchAbout[] {
  return values
    .filter((v) => v.value !== "" && v.value.length <= maxAboutValueLength && v.count > 0)
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, aboutPerKey)
    .map((v) => ({ key, value: v.value, count: v.count }));
}

/** "box lat-burst-3": the top value of the first noted key that has one, for a call's words. */
export function topAbout(about: StretchAbout[], note: string[] = []): StretchAbout | null {
  for (const key of note) {
    const top = about.find((a) => a.key === key);
    if (top) {
      return top;
    }
  }
  return about[0] ?? null;
}
