import { compileQuery } from "../query/compile";
import { formatMetricLabels, isMetricIdent, maxMetricLabels, parseMetricLabels } from "../shared/metric";

/**
 * What a share can ever read (#225). Toposcope adds it to every read made with the share; the
 * caller never states it and cannot widen it.
 */
export type ShareScope = {
  /** Metric names the share may read: exact, or a prefix glob (`shop_*`). Empty: no metrics. */
  metric_names: string[];
  /** Label matchers ANDed onto every metric read (`service:payroll`). */
  metric_labels: Record<string, string>;
  /** A `q` ANDed onto every log read, or null: the share reads no logs. */
  logs: string | null;
  /** Keys a read may split or Top-N by: their values are shown. */
  split: string[];
  /** Keys a caller may narrow by, as `key:value`. */
  narrow: string[];
  /**
   * The services whose monitors the share may read (`GET /share/v1/monitors`), or `*` for every
   * monitor. Empty: none. A monitor is read as its state and stretches, never its query, its
   * results' messages or where it calls.
   */
  monitors: string[];
  /**
   * Log lines the share may read (`GET /share/v1/lines`), or null: none. A read names the rows it
   * is about by `about` keys (`sandbox_id:sbx_1`) and gets only rows that carry one of them, inside
   * `logs`. Each row comes back with the attrs `fields` lists, and with IP addresses cut to their
   * network and email addresses masked in its message and those attrs.
   */
  lines: ShareLines | null;
};

export type ShareLines = {
  /** The keys a lines read must name a value of: a row is read only when it carries one of them. */
  about: string[];
  /** The attrs a row comes back with; any other attr is left out. */
  fields: string[];
};

export const maxScopeNames = 50;
/** A service a monitor is about, as a monitor's save takes it. */
const servicePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Keys in split, and in narrow: an admin console narrows by a dozen labels across its metrics (agental's API, 2026-12-01). */
export const maxScopeKeys = 16;

type Fail = { error: string };

function namePattern(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const text = raw.trim().toLowerCase();
  if (text === "*") {
    return text;
  }
  return isMetricIdent(text.endsWith("*") ? text.slice(0, -1) : text) ? text : null;
}

function keyList(raw: unknown, what: string, max = maxScopeKeys): string[] | Fail {
  if (raw === undefined || raw === null) {
    return [];
  }
  const items = typeof raw === "string" ? raw.split(/[\s,]+/) : Array.isArray(raw) ? raw : null;
  if (!items) {
    return { error: `${what} is a list of keys` };
  }
  const keys: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") {
      return { error: `${what} is a list of keys` };
    }
    const key = item.trim().toLowerCase();
    if (key === "") {
      continue;
    }
    if (!isMetricIdent(key)) {
      return { error: `${what}: "${item}" is not a key` };
    }
    if (!keys.includes(key)) {
      keys.push(key);
    }
  }
  if (keys.length > max) {
    return { error: `${what} holds at most ${max} keys` };
  }
  return keys;
}

/** A scope from the operator API, checked whole; anything off is an error naming it. */
export function parseShareScope(raw: unknown): ShareScope | Fail {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "scope is an object" };
  }
  const rec = raw as Record<string, unknown>;
  const namesRaw = rec.metric_names ?? [];
  const nameItems = typeof namesRaw === "string" ? namesRaw.split(/[\s,]+/).filter(Boolean) : namesRaw;
  if (!Array.isArray(nameItems)) {
    return { error: "metric_names is a list" };
  }
  const metric_names: string[] = [];
  for (const item of nameItems) {
    const pattern = namePattern(item);
    if (!pattern) {
      return { error: `metric_names: "${String(item)}" is not a metric name or a prefix glob` };
    }
    if (!metric_names.includes(pattern)) {
      metric_names.push(pattern);
    }
  }
  if (metric_names.length > maxScopeNames) {
    return { error: `metric_names holds at most ${maxScopeNames} names` };
  }
  const labelsRaw = rec.metric_labels ?? "";
  if (typeof labelsRaw !== "string") {
    return { error: "metric_labels is key:value text, as ml= is" };
  }
  const metric_labels = parseMetricLabels(labelsRaw);
  const labelParts = labelsRaw.split(",").filter((part) => part.trim() !== "");
  if (labelParts.length !== Object.keys(metric_labels).length) {
    return { error: `metric_labels: equality matchers only, at most ${maxMetricLabels}, one per key` };
  }
  let logs: string | null = null;
  if (rec.logs !== undefined && rec.logs !== null) {
    if (typeof rec.logs !== "string") {
      return { error: "logs is a q, or null" };
    }
    const q = rec.logs.trim();
    if (q !== "") {
      const fault = compileQuery(q).faults[0];
      if (fault) {
        return { error: `logs: ${fault.msg}` };
      }
      logs = q;
    }
  }
  const monitors = monitorServices(rec.monitors);
  if ("error" in monitors) {
    return monitors;
  }
  const lines = shareLines(rec.lines, logs);
  if (lines !== null && "error" in lines) {
    return lines;
  }
  if (metric_names.length === 0 && logs === null && monitors.length === 0) {
    return { error: "a share reads metrics, logs or monitors: give metric_names, logs or monitors" };
  }
  const split = keyList(rec.split, "split");
  if ("error" in split) {
    return split;
  }
  const narrow = keyList(rec.narrow, "narrow");
  if ("error" in narrow) {
    return narrow;
  }
  for (const key of narrow) {
    if (key in metric_labels) {
      return { error: `narrow: ${key} is fixed by metric_labels` };
    }
  }
  return { metric_names, metric_labels, logs, split, narrow, monitors, lines };
}

/** At most this many `about` keys and `fields` on a share's lines. */
export const maxLineFields = 50;

function shareLines(raw: unknown, logs: string | null): ShareLines | Fail | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "lines is an object of about and fields, or null" };
  }
  const rec = raw as Record<string, unknown>;
  if (logs === null) {
    return { error: "lines are read inside logs: give logs too" };
  }
  const about = keyList(rec.about, "lines.about", maxScopeKeys);
  if ("error" in about) {
    return about;
  }
  if (about.length === 0) {
    return { error: "lines.about names at least one key a read must name a value of" };
  }
  const fields = keyList(rec.fields, "lines.fields", maxLineFields);
  if ("error" in fields) {
    return fields;
  }
  return { about, fields };
}

function monitorServices(raw: unknown): string[] | Fail {
  if (raw === undefined || raw === null) {
    return [];
  }
  const items = typeof raw === "string" ? raw.split(/[\s,]+/) : Array.isArray(raw) ? raw : null;
  if (!items) {
    return { error: "monitors is a list of services, or *" };
  }
  const services: string[] = [];
  for (const item of items) {
    const service = typeof item === "string" ? item.trim().toLowerCase() : null;
    if (service === "") {
      continue;
    }
    if (service === null || (service !== "*" && !servicePattern.test(service))) {
      return { error: `monitors: "${String(item)}" is not a service` };
    }
    if (!services.includes(service)) {
      services.push(service);
    }
  }
  if (services.length > maxScopeNames) {
    return { error: `monitors holds at most ${maxScopeNames} services` };
  }
  return services;
}

/** Whether a monitor about this service is inside the scope. */
export function monitorAllowed(scope: ShareScope, service: string | undefined): boolean {
  return scope.monitors.includes("*") || (service !== undefined && scope.monitors.includes(service.toLowerCase()));
}

/** The scope as the API writes it back: labels in their `ml=` spelling. */
export function formatShareScope(scope: ShareScope): Record<string, unknown> {
  return { ...scope, metric_labels: formatMetricLabels(scope.metric_labels) };
}

/** Whether a metric name (a histogram's own name, not `.count`) is inside the scope. */
export function metricAllowed(scope: ShareScope, name: string): boolean {
  return scope.metric_names.some((pattern) =>
    pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern,
  );
}

/**
 * A caller's narrowing, `host:box-1,pool:a`: only `narrow` keys, one value each. Empty or absent
 * is no narrowing.
 */
export function parseNarrowing(scope: ShareScope, raw: string | undefined | null): Record<string, string> | Fail {
  const text = (raw ?? "").trim();
  if (text === "") {
    return {};
  }
  const out: Record<string, string> = {};
  for (const part of text.split(",")) {
    const colon = part.indexOf(":");
    const key = colon > 0 ? part.slice(0, colon).trim().toLowerCase() : "";
    const value = colon > 0 ? part.slice(colon + 1).trim() : "";
    if (!key || !value || value.includes('"')) {
      return { error: `"${part.trim()}" is not key:value` };
    }
    if (!scope.narrow.includes(key)) {
      return { error: `this share cannot narrow by ${key}` };
    }
    if (key in out) {
      return { error: `${key} is given twice` };
    }
    out[key] = value;
  }
  return out;
}

/** The scope's labels with the caller's narrowing; a narrowing never replaces a scope label. */
export function metricLabelsFor(scope: ShareScope, narrowing: Record<string, string>): Record<string, string> | Fail {
  const labels = { ...narrowing, ...scope.metric_labels };
  if (Object.keys(labels).length > maxMetricLabels) {
    return { error: `at most ${maxMetricLabels} label matchers in all` };
  }
  return labels;
}

/** The scope's log `q` with the caller's narrowing ANDed on, or null when the share reads no logs. */
export function logQueryFor(scope: ShareScope, narrowing: Record<string, string>): string | null {
  if (scope.logs === null) {
    return null;
  }
  // Quoted, so a narrowing is one exact value: `box*` is not a prefix glob here.
  const tokens = Object.entries(narrowing).map(([key, value]) => `${key}:"${value}"`);
  return tokens.length === 0 ? scope.logs : `(${scope.logs}) ${tokens.join(" ")}`;
}
