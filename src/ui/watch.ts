import { seriesLabel } from "../query/agg";
import { parseRangeMs } from "../query/relative";
import { formatChangeMarkLabel, type ChangeMark } from "../shared/change-mark";
import { formatCertShort, parseConditions } from "../shared/http-check";
import { cantTellWords, laneColumns, opensWhenWords, topAbout, type MonitorSource, type StretchAbout } from "../shared/monitor";
import { isLate, isRunning, pushDueAt, pushOpensAt, type PushClock } from "../shared/push";
import { clusterChangeMarks, clusterHasLaneLabel, clusterKinds, newestFirst, type MarkCluster } from "./change-marks";
import { formatCompactCount } from "./count-format";
import { formatAggStat } from "./fill-histogram";
import { valueUnit, valueWithUnit } from "./home-since";
import { sourceGaps, type HeldSource } from "../shared/held";
import type { MonitorCall, MonitorStretch, MonitorView, MonitorsFromSource, PushResultRow, SourceMonitor, SourceStretch } from "./types";
import { formatDuration } from "../shared/duration";

/**
 * Watch (#175, frame 18c): every monitor a lane on one clock, open ones first. The clock is
 * 24h, 7d or 30d back from now.
 */
export const watchRanges = ["24h", "7d", "30d"] as const;
export type WatchRange = (typeof watchRanges)[number];

const hourMs = 60 * 60_000;
const dayMs = 24 * hourMs;

export function watchRangeMs(range: WatchRange): number {
  return range === "24h" ? dayMs : range === "7d" ? 7 * dayMs : 30 * dayMs;
}

export type WatchFilter = "all" | MonitorSource;

/** The segments over the lanes: All, then each source a monitor has, in 18c's order. */
export function watchFilters(monitors: readonly Pick<MonitorView, "source" | "kind">[]): Array<{ id: WatchFilter; label: string; n: number }> {
  const order: Array<[MonitorSource, string]> = [
    ["search", "Search"],
    ["http", "HTTP"],
    ["tcp", "TCP"],
    ["cert", "Certificate"],
    ["push", "Push"],
    ["fingerprints", "Fingerprints"],
  ];
  const out: Array<{ id: WatchFilter; label: string; n: number }> = [{ id: "all", label: "All", n: monitors.length }];
  for (const [id, label] of order) {
    const n = monitors.filter((m) => sourceOf(m) === id).length;
    if (n > 0) {
      out.push({ id, label, n });
    }
  }
  return out;
}

export function sourceOf(m: Pick<MonitorView, "source" | "kind">): MonitorSource {
  return m.source ?? (m.kind === "first_seen" ? "fingerprints" : "search");
}

/** Open and acknowledged (sheet 50g): someone has it, so it sends no reminders and leaves the open count. */
export function isAcked(m: Pick<MonitorView, "state" | "acked">): boolean {
  return m.state === "open" && m.acked != null;
}

/**
 * Open ones first, the one opened last on top, acknowledged ones after the rest of the open (50g);
 * then the rest as they were made, newest first.
 */
export function sortForWatch(monitors: readonly MonitorView[]): MonitorView[] {
  const open = monitors
    .filter((m) => m.state === "open")
    .sort((a, b) => Number(isAcked(a)) - Number(isAcked(b)) || (b.open?.opened_at ?? 0) - (a.open?.opened_at ?? 0));
  return [...open, ...monitors.filter((m) => m.state !== "open")];
}

/**
 * The header's tell (18c): how many are open and not acknowledged (50g), how many push monitors
 * are late, and how many last said warn.
 */
export function watchCounts(
  monitors: readonly MonitorView[],
  nowMs = Date.now(),
): { open: number; late: number; warn: number } {
  return {
    open: monitors.filter((m) => m.state === "open" && !isAcked(m)).length,
    late: monitors.filter((m) => sourceOf(m) === "push" && isLate(pushClock(m), nowMs)).length,
    warn: monitors.filter((m) => m.state !== "open" && m.last_result === "warn").length,
  };
}

/** A push monitor's clock, as the server keeps it (#177). */
export function pushClock(m: MonitorView): PushClock {
  return {
    enabled: m.enabled ?? 1,
    state: m.state ?? "ok",
    every_ms: m.every_ms ?? null,
    grace_ms: m.grace_ms ?? null,
    due_from: m.due_from ?? null,
    created_at: m.created_at ?? 0,
    started_at: m.started_at ?? null,
  };
}

/** "at least 50", "fewer than 1", "p99(duration_ms) at least 800": what opens a search monitor. */
export function opensWhen(m: Pick<MonitorView, "threshold" | "saved" | "opens_when" | "measure">): string {
  const agg = m.saved?.agg ?? null;
  return opensWhenWords(m.opens_when ?? "at_least", agg ? seriesLabel(agg) : null, m.threshold, m.measure ?? "series");
}

/** A search monitor that opens when its search goes quiet (#176). */
export function readsQuiet(m: Pick<MonitorView, "opens_when" | "source" | "kind">): boolean {
  return sourceOf(m) === "search" && m.opens_when === "fewer_than";
}

/** "10:26:41, 37m ago", "10-19 23:58:02, 11h 5m ago": when a quiet search last matched a line. */
export function lastLineWords(at: number | null | undefined, nowMs: number): string {
  if (at === undefined) {
    return "—";
  }
  if (at === null) {
    return "none in a year";
  }
  return `${secondsAt(at, nowMs)}, ${formatDuration(nowMs - at, "long")} ago`;
}

/** "10:26:41", or "10-19 10:26:41" when it was not today. */
export function secondsAt(ms: number, nowMs: number): string {
  const hms = `${hhmm(ms)}:${pad(new Date(ms).getUTCSeconds())}`;
  return mmdd(ms) === mmdd(nowMs) ? hms : `${mmdd(ms)} ${hms}`;
}

/** Why a quiet monitor stays shut now, when it can't tell (#176); null when it can. */
export function cantTellNow(m: MonitorView, nowMs: number): string | null {
  if (!readsQuiet(m) || m.state === "open") {
    return null;
  }
  const windowMs = (m.saved?.range ? parseRangeMs(m.saved.range) : null) ?? 5 * 60_000;
  return cantTellWords({ cant_tell: m.cant_tell ?? null, last_status: m.last_status }, windowMs, nowMs);
}

/** An HTTP(S) monitor's lines, read. */
function httpLines(m: MonitorView) {
  const read = parseConditions(m.http?.conditions ?? "");
  return "error" in read ? [] : read;
}

/** An HTTP(S) monitor whose only line is `cert > …`: it reads days left, not time (18c). */
function certOnly(m: MonitorView): boolean {
  const lines = httpLines(m);
  return lines.length === 1 && lines[0]!.cond.what === "cert";
}

/** A TCP or certificate monitor (#180). */
function isNet(m: MonitorView): boolean {
  return sourceOf(m) === "tcp" || sourceOf(m) === "cert";
}

/** "2 conditions", "cert > 14d", "connects", "trusted": a TCP or certificate monitor's lines, short. */
export function netConditionsLabel(m: MonitorView): string {
  const source = sourceOf(m) === "cert" ? "cert" : "tcp";
  const read = parseConditions(m.net?.conditions ?? "", source);
  const lines = "error" in read ? [] : read;
  if (lines.length === 0) {
    return source === "cert" ? "trusted" : "connects";
  }
  return lines.length === 1 ? lines[0]!.text : `${lines.length} conditions`;
}

/** "TLS", "SMTP": how a certificate monitor reaches its certificate (18y). */
function certKind(m: MonitorView): string {
  return (m.net?.starttls ?? "tls").toUpperCase();
}

/** "SMTP smtp.example.dev:587", "db.internal:5432": where it connects, and how for a certificate. */
export function netTargetLabel(m: MonitorView): string {
  return sourceOf(m) === "cert" ? `${certKind(m)} ${m.net?.target ?? ""}` : (m.net?.target ?? "");
}

/** "3 conditions", "cert > 14d", "any 2xx". */
export function httpConditionsLabel(m: MonitorView): string {
  const lines = httpLines(m);
  if (lines.length === 0) {
    return "any 2xx";
  }
  if (lines.length === 1) {
    return lines[0]!.text;
  }
  return `${lines.length} conditions`;
}

/**
 * Under a lane's name: "search · at least 50 · 15m", "fingerprints · 24h", "push · 1d · grace 1h",
 * "http · 30s · 3 conditions", "tcp · 30s · connected", "certificate · SMTP · 1h".
 */
export function laneKind(m: MonitorView): string {
  if (sourceOf(m) === "fingerprints") {
    return "fingerprints · 24h";
  }
  if (sourceOf(m) === "http") {
    return `http · ${m.http?.every ?? "30s"} · ${httpConditionsLabel(m)}`;
  }
  if (sourceOf(m) === "cert") {
    // 18y: "certificate · SMTP · 1h".
    return `certificate · ${certKind(m)} · ${m.net?.every ?? "30s"}`;
  }
  if (isNet(m)) {
    return `tcp · ${m.net?.every ?? "30s"} · ${netConditionsLabel(m)}`;
  }
  if (sourceOf(m) === "push") {
    const every = m.every_ms ?? null;
    if (every === null) {
      return m.enabled === 0 ? "push · paused" : "push";
    }
    if (m.enabled === 0) {
      return `push · ${formatDuration(every, "short", { whole: true })} · paused`;
    }
    return `push · ${formatDuration(every, "short", { whole: true })} · grace ${formatDuration(m.grace_ms ?? Math.min(every, 60 * 60_000), "short", { whole: true })}`;
  }
  return `search · ${opensWhen(m)} · ${m.saved?.range ?? "custom"}`;
}

/** "at least 50 lines in 15m", "fewer than 1 line in 15m", "rate fewer than 0.5 in 15m". */
export function opensWhenLine(m: MonitorView): string {
  if (m.measure === "share") {
    return `${opensWhen(m)} in ${m.saved?.range ?? "its window"}`;
  }
  const agg = m.saved?.agg ?? null;
  const what = agg ? opensWhen(m) : `${opensWhen(m)} line${m.threshold === 1 ? "" : "s"}`;
  return `${what} in ${m.saved?.range ?? "its window"}`;
}

/**
 * An open card's second line: "search · host:ci-box · at least 50 lines in 15m", and for a quiet
 * search "· last line 10:26" (18c).
 */
export function openCardLine(m: MonitorView, nowMs = Date.now()): string {
  const q = m.saved?.query.trim() || "*";
  if (sourceOf(m) === "fingerprints") {
    return `fingerprints · ${q} · after a deploy or flag`;
  }
  if (sourceOf(m) === "push") {
    return pushCardLine(m, nowMs);
  }
  if (sourceOf(m) === "http") {
    const why = m.http?.last_run?.why ?? m.open?.open_message ?? "";
    return `http · ${m.http?.method ?? "GET"} ${m.http?.url ?? ""}${why ? ` · ${why}` : ""}`;
  }
  if (isNet(m)) {
    const why = m.net?.last_run?.why ?? m.open?.open_message ?? "";
    return `${sourceOf(m) === "cert" ? "certificate" : "tcp"} · ${netTargetLabel(m)}${why ? ` · ${why}` : ""}`;
  }
  const last = readsQuiet(m) && typeof m.last_line_at === "number" ? ` · last line ${clockAt(m.last_line_at, nowMs)}` : "";
  return `search · ${q} · ${opensWhenLine(m)}${last}`;
}

/** Red is open; amber a warn, late, or a run from this node that failed before it opens (18c). */
export type LaneReadout = { badge: string; tone: "red" | "amber" | "sec" | "out"; text: string; title?: string };

/** Right of a lane: its state, and what it last read. */
export function laneReadout(m: MonitorView, nowMs: number, sentInWindow: number): LaneReadout {
  if (sourceOf(m) === "push") {
    const r = pushReadout(m, nowMs, null);
    // On 18c's one line a push lane says its state, and its value when it has one.
    return { badge: r.badge, tone: r.tone, text: r.value };
  }
  if (m.enabled === 0) {
    return { badge: "paused", tone: "sec", text: "" };
  }
  const silenced = typeof m.silenced_until === "number" && m.silenced_until > nowMs ? "silenced" : "";
  if (m.state === "open" && m.open) {
    return { badge: `open ${formatDuration(nowMs - m.open.opened_at, "long")}`, tone: "red", text: silenced };
  }
  let reading = "";
  if (sourceOf(m) === "http") {
    const run = m.http?.last_run;
    const left = run?.cert_valid_to ? Date.parse(run.cert_valid_to) - nowMs : null;
    if (run && certOnly(m)) {
      reading = left !== null ? `${formatCertShort(left)} left` : (run.why ?? "");
    } else if (run) {
      reading = run.status === null ? "no response" : `${run.duration_ms}ms`;
    }
    const badge = run?.result === "warn" ? "warn" : run?.result === "fail" ? "fail" : "ok";
    return { badge, tone: badge === "ok" ? "sec" : "amber", text: [reading, silenced].filter(Boolean).join(" · ") };
  }
  if (isNet(m)) {
    // A certificate monitor reads days left; a TCP monitor its time, or that nothing took it.
    const run = m.net?.last_run;
    const left = run?.cert_valid_to ? Date.parse(run.cert_valid_to) - nowMs : null;
    if (run && sourceOf(m) === "cert") {
      reading = left !== null ? `${formatCertShort(left)} left` : (run.why ?? "");
    } else if (run) {
      reading = run.connected ? `${run.duration_ms}ms` : "no connection";
    }
    const badge = run?.result === "warn" ? "warn" : run?.result === "fail" ? "fail" : "ok";
    return { badge, tone: badge === "ok" ? "sec" : "amber", text: [reading, silenced].filter(Boolean).join(" · ") };
  }
  // A quiet search that could not tell stays shut, and says so (#176).
  const why = cantTellNow(m, nowMs);
  if (why) {
    return { badge: "ok", tone: "sec", text: ["can't tell", silenced].filter(Boolean).join(" · "), title: `can't tell: ${why}` };
  }
  if (sourceOf(m) === "fingerprints") {
    reading = `${sentInWindow} sent`;
  } else if (m.last_status === "refused" || m.last_status === "error") {
    reading = m.last_status;
  } else if (typeof m.last_value === "number") {
    reading = searchReading(m, m.last_value);
  }
  return { badge: "ok", tone: "sec", text: [reading, silenced].filter(Boolean).join(" · ") };
}

/**
 * What a search monitor last read: a measure whose field carries a unit reads as Home prints it,
 * `1470 ms`; any other measure and a count stay compact. A share is a percent of rows, not the field.
 */
export function searchReading(m: Pick<MonitorView, "saved" | "measure">, value: number): string {
  const agg = m.saved?.agg;
  if (!agg) {
    return formatCompactCount(value);
  }
  const kind = seriesLabel(agg).toLowerCase();
  return m.measure !== "share" && valueUnit(kind) ? valueWithUnit(value, kind) : formatAggStat(value);
}

/** Where a time falls on the clock, 0 to 1. */
export function clockFrac(ms: number, fromMs: number, toMs: number): number {
  return toMs > fromMs ? (ms - fromMs) / (toMs - fromMs) : 0;
}

/** Smallest a stretch is drawn, as a share of the lane, so a short one still shows. */
export const minStretchFrac = 0.006;

export type StretchSpan = { id: string; left: number; width: number; open: boolean; stretch: MonitorStretch };

/** A monitor's stretches as spans of its lane: dim when resolved, red to now while open. */
export function stretchSpans(
  stretches: readonly MonitorStretch[],
  fromMs: number,
  toMs: number,
  nowMs: number,
): StretchSpan[] {
  const out: StretchSpan[] = [];
  for (const s of stretches) {
    const end = s.resolved_at ?? nowMs;
    if (end < fromMs || s.opened_at > toMs) {
      continue;
    }
    let left = Math.max(0, clockFrac(s.opened_at, fromMs, toMs));
    const right = Math.min(1, clockFrac(end, fromMs, toMs));
    let width = Math.max(minStretchFrac, right - left);
    if (left + width > 1) {
      left = Math.max(0, 1 - width);
      width = Math.min(width, 1);
    }
    out.push({ id: s.id, left, width, open: s.resolved_at === null, stretch: s });
  }
  return out;
}

export type HttpTick = { id: number; left: number; width: number; tone: "ok" | "warn" | "fail"; result: PushResultRow };

/**
 * An HTTP(S) lane (18c). Runs closer together than a column (every 30s over 24h) read as a
 * texture, with each column that warned or failed drawn on it; sparser runs (every 1h) are each
 * a tick. The results are already the worst of each column.
 */
export function httpLane(
  results: readonly PushResultRow[],
  everyMs: number,
  fromMs: number,
  toMs: number,
): { dense: boolean; ticks: HttpTick[] } {
  const column = 1 / laneColumns;
  const dense = everyMs < (toMs - fromMs) * column;
  const ticks: HttpTick[] = [];
  for (const r of results) {
    const at = clockFrac(r.at, fromMs, toMs);
    if (at < 0 || at > 1 || (dense && r.result === "ok")) {
      continue;
    }
    ticks.push(
      dense
        ? { id: r.id, left: Math.min(laneColumns - 1, Math.floor(at * laneColumns)) * column, width: column, tone: r.result, result: r }
        : { id: r.id, left: at, width: 0, tone: r.result, result: r },
    );
  }
  return { dense, ticks };
}

/** Each new-fingerprints call a dot on its lane. */
export function sentDots(calls: readonly MonitorCall[], fromMs: number, toMs: number): Array<{ id: number; left: number }> {
  return calls
    .filter((c) => c.at >= fromMs && c.at <= toMs)
    .map((c) => ({ id: c.id, left: clockFrac(c.at, fromMs, toMs) }));
}

const pad = (n: number) => String(n).padStart(2, "0");

function mmdd(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** "now 11:03", or "now 10-20 11:03" on a clock longer than a day (18f). */
export function nowLabel(nowMs: number, range: WatchRange): string {
  return range === "24h" ? `now ${hhmm(nowMs)}` : `now ${mmdd(nowMs)} ${hhmm(nowMs)}`;
}

/**
 * The clock's ticks, in UTC: every 3h over 24h (a midnight says its date, 18c), every day over
 * 7d, every 5 days over 30d.
 */
export function watchTicks(fromMs: number, toMs: number, range: WatchRange): Array<{ left: number; label: string }> {
  const step = watchTickStepMs(range);
  const out: Array<{ left: number; label: string }> = [];
  let t = Math.ceil(fromMs / step) * step;
  for (; t < toMs; t += step) {
    const left = clockFrac(t, fromMs, toMs);
    // Too near either end, a label would run off the lane.
    if (left < 0.02 || left > 0.97) {
      continue;
    }
    const midnight = t % dayMs === 0;
    out.push({ left, label: range === "24h" && !midnight ? hhmm(t) : mmdd(t) });
  }
  return out;
}

/** What a deploy or flag is called on Watch: "api v0.9.3", or the flag's own label. */
export function watchMarkText(mark: ChangeMark): string {
  return mark.kind === "deploy" ? `${mark.service} ${mark.title}`.trim() : formatChangeMarkLabel(mark);
}

export type WatchMarkGroup = {
  key: string;
  /** Newest first. */
  members: ChangeMark[];
  fromMs: number;
  toMs: number;
  /** Where its triangle or chip sits on the clock, 0 to 1. */
  at: number;
  from: number;
  to: number;
  kinds: ChangeMark["kind"][];
  /**
   * A lone mark's name (#212, 20b): only with nothing else within 12% of the clock, Search's
   * rule (Marks 1e). It is kept to `room` of the lane less `reservePx`, so it never reaches the
   * next triangle or chip.
   */
  label: { text: string; end: boolean; room: number; reservePx: number } | null;
};

/** How far apart the clock's ticks are, and so how much a chip holds past 24h (20f). */
export function watchTickStepMs(range: WatchRange): number {
  return range === "24h" ? 3 * hourMs : range === "7d" ? dayMs : 5 * dayMs;
}

/**
 * Deploy and flag marks on the clock's last row (#212). At 24h they fold as Search's lane
 * folds them (20b): marks less than 1.6% of the clock apart chain into one chip. At 7d and
 * 30d a chain would fuse days, so a chip is what falls between two ticks (20f).
 */
export function watchMarks(
  marks: readonly ChangeMark[],
  fromMs: number,
  toMs: number,
  range: WatchRange = "24h",
): { groups: WatchMarkGroup[]; washes: boolean; count: number } {
  const spanMs = toMs - fromMs;
  const shown = marks.filter((m) => {
    if (m.kind !== "deploy" && m.kind !== "flag") {
      return false;
    }
    const t = Date.parse(m.ts);
    return t >= fromMs && t <= toMs;
  });
  const clusters = range === "24h" ? clusterChangeMarks(shown, spanMs) : foldByTick(shown, watchTickStepMs(range));
  const at = clusters.map((c) => clockFrac((c.fromMs + c.toMs) / 2, fromMs, toMs));
  const groups = clusters.map((c, i): WatchMarkGroup => {
    const members = newestFirst(c.members);
    let label: WatchMarkGroup["label"] = null;
    if (clusterHasLaneLabel(c, clusters, spanMs)) {
      const end = at[i]! > 0.7;
      const other = end ? i - 1 : i + 1;
      const room = end ? at[i]! - (at[other] ?? 0) : (at[other] ?? 1) - at[i]!;
      // Its own triangle's 8px, then clear of a triangle or a chip's half.
      const reservePx = 8 + (clusters[other] ? (clusters[other]!.members.length > 1 ? 30 : 10) : 4);
      label = { text: watchMarkText(members[0]!), end, room, reservePx };
    }
    return {
      key: `${members[0]!.id}-${members.length}`,
      members,
      fromMs: c.fromMs,
      toMs: c.toMs,
      at: at[i]!,
      from: clockFrac(c.fromMs, fromMs, toMs),
      to: clockFrac(c.toMs, fromMs, toMs),
      kinds: clusterKinds(c),
      label,
    };
  });
  return { groups, washes: range === "24h", count: shown.length };
}

/** 20f: past 24h, one chip for the marks between two ticks, the ticks `watchTicks` draws. */
function foldByTick(marks: readonly ChangeMark[], stepMs: number): MarkCluster[] {
  const sorted = [...marks].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  const clusters: MarkCluster[] = [];
  let slot = Number.NaN;
  for (const mark of sorted) {
    const t = Date.parse(mark.ts);
    const at = Math.floor(t / stepMs);
    const last = clusters.at(-1);
    if (last && at === slot) {
      last.members.push(mark);
      last.toMs = t;
      continue;
    }
    slot = at;
    clusters.push({ members: [mark], fromMs: t, toMs: t });
  }
  return clusters;
}

/** "07:21 – 09:02", "10-17 00:30 – 22:20", or one time for one mark. */
export function markSpanLabel(fromMs: number, toMs: number, nowMs: number): string {
  if (fromMs === toMs) {
    return clockAt(fromMs, nowMs);
  }
  return `${clockAt(fromMs, nowMs)} – ${mmdd(fromMs) === mmdd(toMs) ? hhmm(toMs) : clockAt(toMs, nowMs)}`;
}

/** 20c: a chip's hover, its span, the newest two names and how many more. */
export function markPeek(group: Pick<WatchMarkGroup, "members" | "fromMs" | "toMs">, nowMs: number): { head: string; names: string[]; more: string } {
  const n = group.members.length;
  return {
    head: `${n} marks · ${markSpanLabel(group.fromMs, group.toMs, nowMs)}`,
    names: group.members.slice(0, 2).map(watchMarkText),
    more: n > 2 ? `+${n - 2} more — click opens the list` : "click opens the list",
  };
}

/** A lone triangle's hover: "api v0.9.3 · 10:41". */
export function markHover(mark: ChangeMark, nowMs: number): string {
  return `${watchMarkText(mark)} · ${clockAt(Date.parse(mark.ts), nowMs)}`;
}

/** A row of a chip's list (20c): "22:20:54" today, "10-17 22:20" before. */
export function markRowTime(ms: number, nowMs: number): string {
  return mmdd(ms) === mmdd(nowMs) ? hhmmss(ms) : `${mmdd(ms)} ${hhmm(ms)}`;
}

/** The Search window a chip's foot opens (20c): its stretch, with room either side. */
export function marksHuntWindow(nowMs: number, fromMs: number, toMs: number): { fromMs: number; toMs: number } {
  const pad = Math.max(15 * 60_000, (toMs - fromMs) / 2);
  return { fromMs: fromMs - pad, toMs: Math.min(nowMs, toMs + pad) };
}

/** "10:41", or "10-19 10:41" when it was not today. */
export function clockAt(ms: number, nowMs: number): string {
  return mmdd(ms) === mmdd(nowMs) ? hhmm(ms) : `${mmdd(ms)} ${hhmm(ms)}`;
}

/** "ntfy.sh": where its calls go. */
export function callHost(url: string | null): string {
  if (!url) {
    return "—";
  }
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** "ntfy" for ntfy.sh, "slack" for hooks.slack.com; an address or a bare name as it is. */
export function serviceName(host: string): string {
  const name = host.replace(/:\d+$/, "");
  if (/^[\d.]+$/.test(name) || name.includes(":") || !name.includes(".")) {
    return host;
  }
  const labels = name.split(".");
  return labels[labels.length - 2]!;
}

/** "10:41 open · ntfy 200": a call as a stretch lists it (18o). */
export function callLine(call: MonitorCall, host: string, nowMs: number): string {
  const how = call.status === "silenced" ? "silenced" : `${serviceName(host)} ${call.status}`;
  return `${clockAt(call.at, nowMs)} ${call.what} · ${how}`;
}

/** "14:41 reminder, if still open": the next call an open stretch will make, when it reminds. */
export function nextReminder(m: MonitorView, nowMs: number): number | null {
  const s = m.open;
  if (!s || m.state !== "open" || m.enabled === 0) {
    return null;
  }
  const remind = m.remind_every ?? "window";
  if (remind === "off") {
    return null;
  }
  const windowMs = m.http?.every_ms ?? m.net?.every_ms ?? (m.saved?.range ? parseRangeMs(m.saved.range) : null) ?? 5 * 60_000;
  const every = remind === "window" ? windowMs : remind === "1h" ? hourMs : remind === "4h" ? 4 * hourMs : dayMs;
  const at = (s.called_at ?? s.opened_at) + every;
  return at > nowMs ? at : nowMs;
}

/** "remind 4h", "remind every 15m", "no reminders". */
export function remindLabel(m: Pick<MonitorView, "remind_every" | "saved">): string {
  const r = m.remind_every ?? "window";
  if (r === "off") {
    return "no reminders";
  }
  if (r === "window") {
    return `remind every ${m.saved?.range ?? "5m"}`;
  }
  return `remind ${r}`;
}

/** The deploy or flag a stretch opened after (18o's "before it"). */
export function markBefore(
  marks: readonly ChangeMark[],
  before: ChangeMark | null,
  atMs: number,
): ChangeMark | null {
  const all = before ? [before, ...marks] : [...marks];
  let best: ChangeMark | null = null;
  for (const m of all) {
    if ((m.kind !== "deploy" && m.kind !== "flag") || Date.parse(m.ts) > atMs) {
      continue;
    }
    if (!best || Date.parse(m.ts) > Date.parse(best.ts)) {
      best = m;
    }
  }
  return best;
}

/** Quick ranges a monitor's hunt can open on, smallest first. */
const huntRanges = [
  ["1h", hourMs],
  ["4h", 4 * hourMs],
  ["24h", dayMs],
  ["7d", 7 * dayMs],
] as const;

/**
 * The clock a monitor opens on as a hunt (18i, 18o): the smallest Quick range that holds its
 * stretch with room before it, or a window around a stretch older than that.
 */
export function monitorHuntRange(
  nowMs: number,
  stretch: Pick<MonitorStretch, "opened_at" | "resolved_at">,
): { range: "1h" | "4h" | "24h" | "7d" } | { range: "custom"; fromMs: number; toMs: number } {
  for (const [range, ms] of huntRanges) {
    if (nowMs - stretch.opened_at <= 0.75 * ms) {
      return { range };
    }
  }
  const end = stretch.resolved_at ?? nowMs;
  const pad = Math.max(15 * 60_000, (end - stretch.opened_at) / 2);
  return { range: "custom", fromMs: stretch.opened_at - pad, toMs: Math.min(nowMs, end + pad) };
}

/** "87.2 %", "3": a pushed value with its unit. */
export function pushValue(value: number | null | undefined, unit: string | null | undefined): string {
  if (typeof value !== "number") {
    return "";
  }
  const n = Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(6)));
  return unit ? `${n} ${unit}` : n;
}

/** "10-08", or "14:02" today. */
function dayAt(ms: number, nowMs: number): string {
  return mmdd(ms) === mmdd(nowMs) ? hhmm(ms) : mmdd(ms);
}

export type PushReadout = LaneReadout & {
  /** 18f's second line: when it is next due, when it opens, when its run started. */
  next: string;
  /** Its last value, for 18c's one line. */
  value: string;
};

/**
 * Right of a push lane (18f): open, late, running, warn or ok, and under it when the next result
 * is due, when a late one opens ("down"), or the due time it missed.
 */
export function pushReadout(m: MonitorView, nowMs: number, open: MonitorStretch | null): PushReadout {
  const clock = pushClock(m);
  const value = pushValue(m.last_value, null);
  if (m.enabled === 0) {
    return { badge: "paused", tone: "out", text: "", next: m.paused_at ? `since ${dayAt(m.paused_at, nowMs)}` : "", value: "" };
  }
  const due = pushDueAt(clock);
  const stretch = open ?? m.open;
  if (m.state === "open" && stretch) {
    const badge = `open ${formatDuration(nowMs - stretch.opened_at, "long")}`;
    if (stretch.due_at != null) {
      return { badge, tone: "red", text: "", next: `due ${clockAt(stretch.due_at, nowMs)} · missed`, value };
    }
    return { badge, tone: "red", text: "", next: due !== null && due > nowMs ? `next ${clockAt(due, nowMs)}` : "", value };
  }
  if (isLate(clock, nowMs)) {
    const opens = pushOpensAt(clock)!;
    return { badge: `late ${formatDuration(nowMs - due!, "long")}`, tone: "amber", text: "", next: `down ${clockAt(opens, nowMs)}`, value };
  }
  if (isRunning(clock)) {
    return {
      badge: `running ${formatDuration(nowMs - clock.started_at!, "long")}`,
      tone: "sec",
      text: "",
      next: `started ${clockAt(clock.started_at!, nowMs)}`,
      value,
    };
  }
  const next =
    due !== null
      ? `next ${clockAt(due, nowMs)}`
      : m.last_result_at
        ? `last ${clockAt(m.last_result_at, nowMs)}`
        : "";
  return m.last_result === "warn"
    ? { badge: "warn", tone: "amber", text: "", next, value }
    : { badge: "ok", tone: "sec", text: "", next, value };
}

/** An open push card's second line (18c): "push · every 1d, grace 1h · last result 10-19 02:04 ok". */
export function pushCardLine(m: MonitorView, nowMs: number): string {
  const every = m.every_ms ?? null;
  const schedule =
    every === null ? "by its results" : `every ${formatDuration(every, "short", { whole: true })}, grace ${formatDuration(m.grace_ms ?? Math.min(every, 60 * 60_000), "short", { whole: true })}`;
  const last = m.last_result_at ? ` · last result ${clockAt(m.last_result_at, nowMs)} ${m.last_result ?? ""}`.trimEnd() : "";
  return `push · ${schedule}${last}`;
}

export type PushTick = {
  id: number;
  left: number;
  /** A run's bar, from its /start to its end; 0 draws a 2px tick. */
  width: number;
  tone: "ok" | "warn" | "fail";
  result: PushResultRow;
};

/** Each result a tick, each run a bar back to its /start (18f). */
export function pushTicks(results: readonly PushResultRow[], fromMs: number, toMs: number): PushTick[] {
  const out: PushTick[] = [];
  for (const r of results) {
    const end = clockFrac(r.at, fromMs, toMs);
    if (end < 0 || end > 1) {
      continue;
    }
    const start = r.duration_ms ? Math.max(0, clockFrac(r.at - r.duration_ms, fromMs, toMs)) : end;
    out.push({ id: r.id, left: start, width: end - start, tone: r.result, result: r });
  }
  return out;
}

export type PushBand = { key: string; left: number; width: number; kind: "late" | "open" | "resolved" | "running"; stretch: MonitorStretch | null };

function span(fromT: number, toT: number, fromMs: number, toMs: number): { left: number; width: number } | null {
  if (toT < fromMs || fromT > toMs) {
    return null;
  }
  const left = Math.max(0, clockFrac(fromT, fromMs, toMs));
  const right = Math.min(1, clockFrac(toT, fromMs, toMs));
  return { left, width: Math.max(minStretchFrac / 2, right - left) };
}

/**
 * A push lane's bands (18f): each stretch red (dim once resolved), amber before it from the due
 * time it missed, amber from the due time to now while late, and an outline while a run is going.
 */
export function pushBands(
  m: MonitorView,
  stretches: readonly MonitorStretch[],
  nowMs: number,
  fromMs: number,
  toMs: number,
): PushBand[] {
  const out: PushBand[] = [];
  for (const s of stretches) {
    if (s.due_at != null && s.due_at < s.opened_at) {
      const late = span(s.due_at, s.opened_at, fromMs, toMs);
      if (late) {
        out.push({ key: `${s.id}-late`, ...late, kind: "late", stretch: s });
      }
    }
    const open = span(s.opened_at, s.resolved_at ?? nowMs, fromMs, toMs);
    if (open) {
      out.push({ key: s.id, ...open, kind: s.resolved_at === null ? "open" : "resolved", stretch: s });
    }
  }
  const clock = pushClock(m);
  if (isLate(clock, nowMs)) {
    const late = span(pushDueAt(clock)!, nowMs, fromMs, toMs);
    if (late) {
      out.push({ key: "late-now", ...late, kind: "late", stretch: null });
    }
  }
  if (isRunning(clock) && m.state !== "open") {
    const run = span(clock.started_at!, nowMs, fromMs, toMs);
    if (run) {
      out.push({ key: "running", ...run, kind: "running", stretch: null });
    }
  }
  return out;
}

/** The dashed line (18f): when the result it waits for was due, while that is on the clock. */
export function pushDueLine(m: MonitorView, nowMs: number, fromMs: number, toMs: number): number | null {
  const missed = m.state === "open" ? (m.open?.due_at ?? null) : null;
  const clock = pushClock(m);
  const due = missed ?? (isLate(clock, nowMs) ? pushDueAt(clock) : null);
  if (due === null) {
    return null;
  }
  const at = clockFrac(due, fromMs, toMs);
  return at >= 0 && at <= 1 ? at : null;
}

function hhmmss(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** A result's card on a push lane (18f): what it said, when, how long it ran and from where. */
export function resultCard(
  r: PushResultRow,
  stretches: readonly MonitorStretch[],
  nowMs: number,
): { badge: string; tone: LaneReadout["tone"]; at: string; ran: string; message: string; stretch: MonitorStretch | null; opened: string } {
  const badge = r.exit_code !== null ? `${r.result} · exit ${r.exit_code}` : r.result;
  const tone = r.result === "fail" ? "red" : r.result === "warn" ? "amber" : "sec";
  const ran = [
    r.duration_ms ? `started ${hhmmss(r.at - r.duration_ms)}` : "",
    r.duration_ms ? `ran ${formatDuration(r.duration_ms, "long", { round: true, seconds: true })}` : "",
    r.host ? `from ${r.host}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  // The stretch this result opened: it opened in the same second the result arrived.
  const stretch = stretches.find((s) => Math.abs(s.opened_at - r.at) < 1000) ?? null;
  const opened = stretch
    ? stretch.resolved_at !== null
      ? `opened · resolved ${clockAt(stretch.resolved_at, nowMs)} · ${formatDuration(stretch.resolved_at - stretch.opened_at, "long")}`
      : `opened · open ${formatDuration(nowMs - stretch.opened_at, "long")}`
    : "";
  return { badge, tone, at: `${mmdd(r.at)} ${hhmmss(r.at)}`, ran, message: r.message, stretch, opened };
}

/** The clock a push monitor opens on as a hunt with nothing open (18i): a few of its results. */
export function pushHuntRange(m: Pick<MonitorView, "every_ms">): "1h" | "4h" | "24h" | "7d" {
  const every = m.every_ms ?? null;
  if (every === null) {
    return "24h";
  }
  const want = every * 6;
  return want <= hourMs ? "1h" : want <= 4 * hourMs ? "4h" : want <= dayMs ? "24h" : "7d";
}

/* Watch as a list (#263, frame 26g): one row per monitor, state first. */

export type WatchDot = "open" | "acked" | "ok" | "warn" | "paused";

export function watchDot(m: MonitorView): WatchDot {
  if (m.enabled === 0) {
    return "paused";
  }
  if (m.state === "open" && m.open) {
    return isAcked(m) ? "acked" : "open";
  }
  if (m.last_result === "warn" || m.last_result === "fail" || (m.last_status != null && m.last_status !== "ok" && m.last_status !== "200")) {
    return "warn";
  }
  return "ok";
}

/** The row's first line under the name: "open since 12:51 · 35 min", "ok · last open yesterday 03:10 for 8 min", "paused". */
export function watchStateLine(m: MonitorView, stretches: readonly MonitorStretch[], nowMs: number): string {
  if (m.enabled === 0) {
    return "paused";
  }
  if (m.state === "open" && m.open) {
    return `open since ${clockAt(m.open.opened_at, nowMs)} · ${formatDuration(nowMs - m.open.opened_at, "long")}`;
  }
  const last = [...stretches].filter((s) => s.resolved_at != null).sort((a, b) => b.opened_at - a.opened_at)[0];
  if (last && last.resolved_at != null) {
    return `ok · last open ${clockAt(last.opened_at, nowMs)} for ${formatDuration(last.resolved_at - last.opened_at, "long")}`;
  }
  return "ok";
}

/**
 * CHECKS on a row's one line (50g), short: "event:backup.failed · ≥ 1 in 1h",
 * "GET api.example.com/health · any 2xx", "TLS hub.example.com:443 · trusted", "push · 1d · grace 1h".
 */
export function checksLine(m: MonitorView): string {
  const source = sourceOf(m);
  const q = m.saved?.query.trim() || "*";
  if (source === "fingerprints") {
    return `${q} · new after a deploy or flag`;
  }
  if (source === "push") {
    return laneKind(m);
  }
  if (source === "http") {
    return `${m.http?.method ?? "GET"} ${(m.http?.url ?? "").replace(/^https?:\/\//, "")} · ${httpConditionsLabel(m)}`;
  }
  if (isNet(m)) {
    return `${netTargetLabel(m)} · ${netConditionsLabel(m)}`;
  }
  const cmp = opensWhen(m).replace(/\bat least\b/, "≥").replace(/\bfewer than\b/, "<");
  return `${q} · ${cmp} in ${m.saved?.range ?? "its window"}`;
}

/** CHECKS in full, for its tooltip: what it reads, how often, and who made it. */
export function checksTitle(m: MonitorView, nowMs: number): string {
  const by = m.made_by && !m.made_by.agent ? `made by ${m.made_by.name}` : "";
  return [openCardLine(m, nowMs), laneKind(m), by].filter(Boolean).join("\n");
}

/** "acked by Maya K. · 14h 47m": who has an acknowledged monitor, and how long it has been open (50g). */
export function ackedLine(m: MonitorView, nowMs: number): string | null {
  if (!isAcked(m) || !m.open) {
    return null;
  }
  const who = m.acked?.by?.name ? ` by ${m.acked.by.name}` : "";
  return `acked${who} · ${formatDuration(nowMs - m.open.opened_at, "long")}`;
}

/**
 * NOW's tooltip (50g): the state line that sat under the name ("open since 12:51 · 35 min",
 * "ok · last open 03:10 for 8 min"), who acknowledged it and when, why it can't tell, and its
 * last check.
 */
export function nowTitle(
  m: MonitorView,
  stretches: readonly MonitorStretch[],
  nowMs: number,
  checkedAt: number | null,
  extra?: string,
): string {
  const acked = isAcked(m) && m.acked ? `acknowledged${m.acked.by ? ` by ${m.acked.by.name}` : ""} at ${clockAt(m.acked.at, nowMs)} · no reminders until it resolves` : "";
  const silenced = typeof m.silenced_until === "number" && m.silenced_until > nowMs ? `silenced until ${clockAt(m.silenced_until, nowMs)}` : "";
  return [
    watchStateLine(m, stretches, nowMs),
    acked,
    silenced,
    extra ?? "",
    `last check ${checkedAt ? clockAt(checkedAt, nowMs) : "—"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** When it last checked: its newest result, else the monitor's own stamp. */
export function lastCheckAt(m: MonitorView, results: readonly PushResultRow[]): number | null {
  const fromResults = results.length ? Math.max(...results.map((r) => r.at)) : null;
  return fromResults ?? m.last_result_at ?? m.last_attempt_at ?? null;
}

export type OpenedToday = { at: number; monitor: string; open: boolean; resolvedAt: number | null; call: string };

/** "What opened today" (26g): every stretch opened since UTC midnight, newest first, and how its call went. */
export function openedToday(stretches: readonly MonitorStretch[], monitors: readonly MonitorView[], nowMs: number): OpenedToday[] {
  const d = new Date(nowMs);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const names = new Map(monitors.map((m) => [m.id, m.name]));
  return stretches
    .filter((s) => s.opened_at >= midnight && names.has(s.monitor_id))
    .sort((a, b) => b.opened_at - a.opened_at)
    .map((s) => ({
      at: s.opened_at,
      monitor: names.get(s.monitor_id)!,
      open: s.resolved_at == null,
      resolvedAt: s.resolved_at,
      call: s.open_call === "sent" ? "sent ✓" : s.open_call === "failed" ? "failed" : s.open_call === "silenced" ? "silenced" : "—",
    }));
}

export type DeliveryRow = { host: string; ok: boolean | null; lastAt: number | null; monitors: number };

/** "Delivery" (26g): each webhook host the monitors call, its last result and when. */
export function deliveries(monitors: readonly MonitorView[]): DeliveryRow[] {
  const by = new Map<string, DeliveryRow>();
  for (const m of monitors) {
    // Every URL it calls (#280); the default webhook (Settings) is not a host here.
    const urls = (m.webhook_urls && m.webhook_urls.length ? m.webhook_urls : [m.webhook_url ?? ""]).filter((u) => u && u !== "default");
    for (const u of urls) {
    const host = callHost(u);
    if (!host || host === "—") {
      continue;
    }
    const row = by.get(host) ?? { host, ok: null, lastAt: null, monitors: 0 };
    row.monitors += 1;
    const at = m.last_attempt_at ?? m.last_fired_at;
    if (at != null && (row.lastAt == null || at > row.lastAt)) {
      row.lastAt = at;
      row.ok = m.last_error == null;
    }
    by.set(host, row);
  }
  }
  return [...by.values()].sort((a, b) => a.host.localeCompare(b.host));
}

/* A source's monitors, read-only under its name (#333, frame 33g). */

/** Where a row was judged: every place, this instance, or one linked source by name. */
export type WatchPlace = "all" | "here" | `from:${string}`;

/** The place segment (33g): All · Here · each source; none on an instance that has no source's monitors. */
export function watchPlaces(here: number, sources: readonly Pick<MonitorsFromSource, "source" | "monitors">[]): Array<{ id: WatchPlace; label: string; n: number }> {
  if (sources.length === 0) {
    return [];
  }
  const total = here + sources.reduce((n, s) => n + s.monitors.length, 0);
  return [
    { id: "all", label: "All", n: total },
    { id: "here", label: "Here", n: here },
    ...sources.map((s) => ({ id: `from:${s.source}` as WatchPlace, label: s.source, n: s.monitors.length })),
  ];
}

/** Whether a group shows under a place: `null` is Here. */
export function placeShows(place: WatchPlace, source: string | null): boolean {
  return place === "all" || (source === null ? place === "here" : place === `from:${source}`);
}

/** The header's count (33g): "7 monitors · 2 here, 5 from 2 linked instances". */
export function watchSummary(here: number, sources: readonly Pick<MonitorsFromSource, "monitors">[]): string {
  const away = sources.reduce((n, s) => n + s.monitors.length, 0);
  const total = here + away;
  const head = `${total} monitor${total === 1 ? "" : "s"}`;
  if (sources.length === 0) {
    return head;
  }
  return `${head} · ${here} here, ${away} from ${sources.length} linked instance${sources.length === 1 ? "" : "s"}`;
}

/** Where a source stands for its monitors: caught up, or short from a time, and the spans to hatch. */
export type SourceStanding = {
  short: boolean;
  /** Since when results are not here; null while caught up. */
  since: number | null;
  line: string;
  /** Hatched on every lane of the source, never drawn green: its spans not here, inside the window. */
  hatches: Array<{ left: number; width: number }>;
};

export function sourceStanding(
  name: string,
  held: HeldSource | undefined,
  copiedAt: number,
  fromMs: number,
  toMs: number,
  nowMs: number,
): SourceStanding {
  if (!held) {
    // No pull link by that name now: what is here is as the last snapshot left it.
    return { short: false, since: null, line: `judged and called at ${name} · copied here ${clockAt(copiedAt, nowMs)}, no link from it now`, hatches: [] };
  }
  const gaps = sourceGaps(held, nowMs);
  const hatches = gaps.flatMap((g) => {
    const s = span(g.from, g.to, fromMs, toMs);
    return s ? [s] : [];
  });
  const open = gaps.find((g) => g.kind !== "hole");
  if (open) {
    return { short: true, since: open.from, line: `short since ${clockAt(open.from, nowMs)} · results after that are not here yet`, hatches };
  }
  return { short: false, since: null, line: `judged and called at ${name} · caught up · its results, stretches and definitions copied here`, hatches };
}

/** A source's stretch with what this instance does not have about it left empty: it is only drawn. */
export function sourceStretch(s: SourceStretch): MonitorStretch {
  return {
    ...s,
    open_value: null,
    last_value: null,
    last_at: s.resolved_at ?? s.opened_at,
    called_at: null,
    open_call: null,
    resolved_call: null,
    calls: [],
  };
}

/** "saved hunt · count", "url · every 30s", "push · every 1d": what a source's monitor checks, from its definition alone. */
export function sourceKindWords(m: SourceMonitor): string {
  const src = sourceOf(m);
  const word =
    src === "search"
      ? `saved hunt · ${m.opens_when === "fewer_than" ? "fewer than" : "at least"} ${m.threshold}`
      : src === "http"
        ? "url"
        : src === "tcp"
          ? "port"
          : src === "cert"
            ? "certificate"
            : src === "fingerprints"
              ? "fingerprints"
              : "push";
  return typeof m.every_ms === "number" && m.every_ms > 0 && src !== "search" && src !== "fingerprints"
    ? `${word} · every ${formatDuration(m.every_ms, "short", { whole: true })}`
    : word;
}

/** A source's monitor's row (33g): its dot, the line under its name, its last check and its Now. Never green while short. */
export type SourceRow = {
  dot: WatchDot;
  line: string;
  lastCheck: number | null;
  now: { text: string; tone: "red" | "amber" | "sec" };
  open: MonitorStretch | null;
};

export function sourceRow(
  m: SourceMonitor,
  source: string,
  stretches: readonly SourceStretch[],
  results: readonly PushResultRow[],
  standing: Pick<SourceStanding, "short">,
  nowMs: number,
): SourceRow {
  const last = results.length ? results.reduce((a, b) => (b.at > a.at ? b : a)) : null;
  const lastCheck = last?.at ?? m.last_result_at ?? null;
  const openS = stretches.filter((s) => s.resolved_at === null).sort((a, b) => b.opened_at - a.opened_at)[0];
  const open = m.state === "open" && openS ? sourceStretch(openS) : null;
  const said = last?.result ?? m.last_result ?? null;
  if (standing.short) {
    return {
      dot: "paused",
      line: lastCheck !== null ? `${said ?? "a result"} at ${clockAt(lastCheck, nowMs)}, the last result here` : "no result here yet",
      lastCheck,
      now: { text: "?", tone: "amber" },
      open,
    };
  }
  if (m.enabled === 0) {
    return { dot: "paused", line: `paused at ${source}`, lastCheck, now: { text: "paused", tone: "sec" }, open: null };
  }
  if (open) {
    return {
      dot: "open",
      line: `open at ${source} since ${clockAt(open.opened_at, nowMs)} · ${formatDuration(nowMs - open.opened_at, "long")}`,
      lastCheck,
      now: { text: sourceReading(m, last) || `open ${formatDuration(nowMs - open.opened_at, "long")}`, tone: "red" },
      open,
    };
  }
  const resolved = [...stretches].filter((s) => s.resolved_at !== null).sort((a, b) => b.opened_at - a.opened_at)[0];
  const line =
    resolved && resolved.resolved_at !== null
      ? `ok · last open ${clockAt(resolved.opened_at, nowMs)} for ${formatDuration(resolved.resolved_at - resolved.opened_at, "long")}`
      : said === "warn" || said === "fail"
        ? `${said} at ${source}`
        : "ok";
  const dot: WatchDot = said === "warn" || said === "fail" ? "warn" : "ok";
  return { dot, line, lastCheck, now: { text: sourceReading(m, last) || (said ?? "—"), tone: dot === "warn" ? "amber" : "sec" }, open: null };
}

/** What it last read: "41 ms" for a URL or a port, a pushed value with its unit, a search's count. */
function sourceReading(m: SourceMonitor, last: PushResultRow | null): string {
  const src = sourceOf(m);
  if ((src === "http" || src === "tcp") && typeof last?.duration_ms === "number") {
    return `${last.duration_ms} ms`;
  }
  if (src === "push") {
    return pushValue(last?.value ?? m.last_value, last?.unit ?? null);
  }
  if (src === "search" && typeof m.last_value === "number") {
    return formatCompactCount(m.last_value);
  }
  return "";
}

/** A source's monitor opened read-only (33g): its definition as lines, nothing to change. */
export function sourceDefinition(m: SourceMonitor, source: string): Array<{ label: string; value: string }> {
  const src = sourceOf(m);
  const rows: Array<{ label: string; value: string }> = [
    { label: "From", value: `${source}, judged and called there` },
    { label: "Checks", value: sourceKindWords(m) },
    { label: "Service", value: m.service },
    { label: "Host", value: m.host || "—" },
  ];
  if (src === "search") {
    rows.push({ label: "Opens when", value: `${m.opens_when === "fewer_than" ? "fewer than" : "at least"} ${m.threshold}` });
  }
  if (typeof m.every_ms === "number" && m.every_ms > 0) {
    rows.push({ label: "Every", value: formatDuration(m.every_ms, "short", { whole: true }) });
  }
  if (typeof m.grace_ms === "number" && m.grace_ms > 0) {
    rows.push({ label: "Grace", value: formatDuration(m.grace_ms, "short", { whole: true }) });
  }
  rows.push({ label: "State there", value: m.enabled === 0 ? "paused" : (m.state ?? "ok") });
  return rows;
}

/**
 * Sheet 53a: what an open monitor opened on, for its row's tag: the first noted key's top value
 * and how many lines carried it. Null when it is ok, or noted nothing, or found none.
 */
export function openedOnTag(monitor: Pick<MonitorView, "state" | "open" | "note">): StretchAbout | null {
  if (monitor.state !== "open" || !monitor.open?.about?.length) {
    return null;
  }
  return topAbout(monitor.open.about, monitor.note ?? []);
}

/** Sheet 53b: a stretch's noted values, one group a key in the note's order, with each key's total lines. */
export function openedOnGroups(about: StretchAbout[], note: string[]): Array<{ key: string; values: StretchAbout[]; max: number }> {
  const keys = [...note.filter((k) => about.some((a) => a.key === k)), ...about.map((a) => a.key).filter((k) => !note.includes(k))];
  return [...new Set(keys)].map((key) => {
    const values = about.filter((a) => a.key === key);
    return { key, values, max: Math.max(...values.map((v) => v.count)) };
  });
}

/** Sheet 53c: why a stretch of a noting monitor shows no values. */
export function openedOnEmpty(stretch: Pick<MonitorStretch, "about_failed">, note: string[]): string {
  if (stretch.about_failed) {
    return "could not be read when it opened";
  }
  const keys = note.length <= 1 ? note.join("") : `${note.slice(0, -1).join(", ")} or ${note.at(-1)}`;
  return `no line carried ${keys}`;
}
