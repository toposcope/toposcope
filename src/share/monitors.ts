import type { Context } from "hono";
import { passesBetween, type MonitorPass } from "../alerts/monitor-results";
import { openStretch, stretchesBetween, type MonitorStretch } from "../alerts/monitor-store";
import { histogramIntervalMs } from "../query/histogram";
import { allAlertRules, type AlertRule } from "../control/alerts";
import { refuseShareRead, shareReadDone } from "./read";
import { windowWithin } from "./limits";
import { monitorAllowed, type ShareScope } from "./scope";
import { maskLine } from "./lines";
import type { StretchAbout } from "../shared/monitor";

/**
 * What a share reads of one monitor: who it is, its state and its stretches. Never its query,
 * the message of a result that opened it, its results' rows, where it calls or with what body:
 * those can carry ids, addresses and secrets a share must not.
 */
export type ShareMonitor = {
  id: string;
  name: string;
  service: string | null;
  host: string | null;
  source: AlertRule["source"];
  kind: AlertRule["kind"];
  state: AlertRule["state"];
  paused: boolean;
  /** When its open stretch opened, ISO; null while it is ok. */
  open_since: string | null;
  last_result: AlertRule["last_result"];
  last_value: number | null;
  last_result_at: string | null;
  /** Its stretches open at any time in the window, oldest first. */
  stretches: Array<{
    opened_at: string;
    resolved_at: string | null;
    closed_by: MonitorStretch["closed_by"];
    open_value: number | null;
    open_count: number | null;
    last_value: number | null;
    /**
     * What it was about when it opened: the noted values whose key the share's `lines.about`
     * holds, masked as lines are. Left out when the share reads no lines.
     */
    about?: StretchAbout[];
  }>;
};

/**
 * A stretch's noted values as a share may read them: only keys its `lines.about` holds, each value
 * masked as a line is. Null when the share reads no lines: then it reads none.
 */
export function aboutUnderScope(scope: ShareScope, about: StretchAbout[]): StretchAbout[] | null {
  if (!scope.lines) {
    return null;
  }
  const allowed = new Set(scope.lines.about.map((k) => k.toLowerCase()));
  return about
    .filter((a) => allowed.has(a.key.toLowerCase()))
    .map((a) => ({ key: a.key, value: maskLine(a.value), count: a.count }));
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/** The monitors a scope may read, by name, with their stretches in the window. */
export function monitorsUnderScope(
  scope: ShareScope,
  rules: AlertRule[],
  stretches: MonitorStretch[],
  openSince: (monitorId: string) => number | null,
): ShareMonitor[] {
  const byMonitor = new Map<string, MonitorStretch[]>();
  for (const stretch of stretches) {
    byMonitor.set(stretch.monitor_id, [...(byMonitor.get(stretch.monitor_id) ?? []), stretch]);
  }
  return rules
    .filter((rule) => monitorAllowed(scope, rule.service))
    .map((rule) => {
      const own = (byMonitor.get(rule.id) ?? []).sort((a, b) => a.opened_at - b.opened_at);
      return {
        id: rule.id,
        name: rule.name,
        service: rule.service || null,
        host: rule.host || null,
        source: rule.source,
        kind: rule.kind,
        state: rule.state,
        paused: rule.paused_at !== null,
        open_since: rule.state === "open" ? iso(openSince(rule.id)) : null,
        last_result: rule.last_result,
        last_value: rule.last_value,
        last_result_at: iso(rule.last_result_at),
        stretches: own.map((s) => {
          const about = aboutUnderScope(scope, s.about ?? []);
          return {
            opened_at: iso(s.opened_at)!,
            resolved_at: iso(s.resolved_at),
            closed_by: s.closed_by,
            open_value: s.open_value,
            open_count: s.open_count,
            last_value: s.last_value,
            ...(about ? { about } : {}),
          };
        }),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * `GET /share/v1/monitors?range=` (or `from`/`to`) — the monitors of the services the share's
 * scope names: each one's state, since when it is open, and its stretches in the window, which
 * the share's limits bound as any read's.
 */
export async function shareMonitorsRoute(c: Context): Promise<Response> {
  const share = c.get("share");
  if (share.scope.monitors.length === 0) {
    return refuseShareRead(c, "this share reads no monitors", 404);
  }
  if (!share.raw_params) {
    return refuseShareRead(c, "this share answers its named panels only: name one with panel=", 400);
  }
  const p = c.req.query();
  // A range is read over from and to: 24 hours only when neither is given.
  const window = windowWithin(share.limits, { from: p.from || undefined, to: p.to || undefined, range: p.range || (p.from ? undefined : "24h") });
  if ("error" in window) {
    return refuseShareRead(c, window.error, 400);
  }
  const now = Date.now();
  const fromMs = Date.parse(window.from!);
  const toMs = window.to ? Date.parse(window.to) : now;
  const monitors = monitorsUnderScope(share.scope, allAlertRules(), stretchesBetween(fromMs, toMs), (id) => openStretch(id)?.opened_at ?? null);
  return shareReadDone(c, { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), monitors });
}

/** A monitor's passes as a share answers them: its time ISO, its result, its value. */
export function passesOut(passes: MonitorPass[]): Array<{ at: string; result: MonitorPass["result"]; value: number | null }> {
  return passes.map((pass) => ({ at: new Date(pass.at).toISOString(), result: pass.result, value: pass.value }));
}

/**
 * `GET /share/v1/monitors/:id/results?range=` (or `from`/`to`, `step`) — one monitor's passes in
 * the window, a column a bar as a series read cuts it, each the worst result of its column and that
 * pass's value: an alert's value over time. Of a monitor the scope may read; never a result's
 * message, host or exit code. Kept as long as monitor results are, 30 days unless set.
 */
export async function shareMonitorResultsRoute(c: Context): Promise<Response> {
  const share = c.get("share");
  if (share.scope.monitors.length === 0) {
    return refuseShareRead(c, "this share reads no monitors", 404);
  }
  if (!share.raw_params) {
    return refuseShareRead(c, "this share answers its named panels only: name one with panel=", 400);
  }
  const id = c.req.param("id");
  const rule = allAlertRules().find((one) => one.id === id);
  // One the scope may not read is answered as one there is not: the share does not say which exist.
  if (!rule || !monitorAllowed(share.scope, rule.service)) {
    return refuseShareRead(c, "no monitor this share reads has that id", 404);
  }
  const p = c.req.query();
  // A range is read over from and to: 24 hours only when neither is given.
  const window = windowWithin(share.limits, { from: p.from || undefined, to: p.to || undefined, range: p.range || (p.from ? undefined : "24h"), step: p.step || undefined });
  if ("error" in window) {
    return refuseShareRead(c, window.error, 400);
  }
  const fromMs = Date.parse(window.from!);
  const toMs = window.to ? Date.parse(window.to) : Date.now();
  const stepMs = histogramIntervalMs(window.from, window.to, window.step);
  const passes = await passesBetween(rule.id, fromMs, toMs, stepMs);
  return shareReadDone(c, { id: rule.id, name: rule.name, from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), step_ms: stepMs, passes: passesOut(passes) });
}
