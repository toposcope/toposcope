import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

import { maskKey } from "../../shared/push";
import type { MonitorPage, MonitorView } from "@/types";
import { Badge } from "@/components/watch-view";
import { openedOnEmpty, openedOnGroups, searchReading, callHost, cantTellNow, clockAt, lastLineWords, laneReadout, netConditionsLabel, netTargetLabel, opensWhen, readsQuiet, remindLabel, sourceOf } from "@/watch";
import { railPanel } from "@/components/ui/side-panel";
import { cn } from "@/lib/utils";
import { formatDuration } from "../../shared/duration";
import type { StretchAbout } from "../../shared/monitor";

const btn2 = "flex h-7 items-center rounded-md border px-3 text-sm hover:bg-accent";

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <span className="text-muted-foreground">{k}</span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </>
  );
}

/** "failed 503 ×2": what its last calls came back with, when they did not go through. */
function callFailure(m: MonitorView): string | null {
  if ((m.consecutive_failures ?? 0) < 1) {
    return null;
  }
  const status = m.last_status ?? "error";
  return m.consecutive_failures === 1 ? `failed ${status}` : `failed ${status} ×${m.consecutive_failures}`;
}

/** What it last read: its value, or why it could not tell. */
function lastReading(m: MonitorView): string {
  if (m.last_status === "refused" || m.last_status === "error") {
    return m.last_status;
  }
  if (typeof m.last_value !== "number") {
    return "—";
  }
  return searchReading(m, m.last_value);
}

/**
 * Sheet 53b/c: the values an open stretch was about, a group a key, each a button that adds
 * `key:value` to the hunt; or why there are none.
 */
function OpenedOn({ about, failed, note, onPick }: { about: StretchAbout[]; failed: boolean; note: string[]; onPick?: (key: string, value: string) => void }) {
  if (about.length === 0) {
    return <span className="font-mono text-muted-foreground">{openedOnEmpty({ about_failed: failed }, note)}</span>;
  }
  return (
    <span className="flex flex-col gap-1" data-opened-on-values="">
      {openedOnGroups(about, note).map((g) => (
        <span key={g.key} className="flex flex-col gap-0.5">
          <span className="font-mono text-muted-foreground">{g.key}</span>
          {g.values.map((v) => (
            <button
              key={v.value}
              type="button"
              title={`Add ${g.key}:${v.value} to this hunt`}
              disabled={!onPick}
              onClick={() => onPick?.(g.key, v.value)}
              className="group grid grid-cols-[minmax(0,1fr)_34px] items-center gap-x-2 rounded-sm text-left font-mono enabled:hover:bg-white/[0.04]"
            >
              <span className="truncate group-enabled:group-hover:underline">{v.value}</span>
              <span className="text-right text-faint">{v.count}</span>
              <span className="col-span-2 h-0.5 bg-white/[0.06]">
                <span className="block h-0.5 bg-plate/55" style={{ width: `${Math.round((v.count / g.max) * 100)}%` }} />
              </span>
            </button>
          ))}
        </span>
      ))}
    </span>
  );
}

/**
 * A push monitor's own rows (18i): its keyed URL, which only its page prints, its schedule, its
 * last ok and who it calls.
 */
function PushRows({ monitor, nowMs }: { monitor: MonitorView; nowMs: number }) {
  const [key, setKey] = useState<string | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    void fetch(`/api/monitors/${encodeURIComponent(monitor.name)}`)
      .then((res) => (res.ok ? (res.json() as Promise<MonitorPage>) : null))
      .then((page) => {
        if (!stop) {
          setKey(page?.ping_key ?? null);
        }
      })
      .catch(() => undefined);
    if (!monitor.webhook_url) {
      void fetch("/api/settings")
        .then((res) => (res.ok ? (res.json() as Promise<{ default_webhook_url?: string | null }>) : null))
        .then((json) => {
          if (!stop) {
            setFallback(json?.default_webhook_url ?? null);
          }
        })
        .catch(() => undefined);
    }
    return () => {
      stop = true;
    };
  }, [monitor.name, monitor.webhook_url]);
  const every = monitor.every_ms ?? null;
  const url = key ? `${window.location.origin}/ping/${key}` : null;
  const failure = callFailure(monitor);
  return (
    <>
      <Row k="keyed URL">
        <span className="font-mono">{key ? `/ping/${maskKey(key)}` : "—"}</span>
        {url ? (
          <button
            type="button"
            className="ml-2 hover:underline"
            onClick={() =>
              void navigator.clipboard.writeText(url).then(
                () => toast.success("Keyed URL copied"),
                () => toast.error("Copy failed"),
              )
            }
          >
            Copy
          </button>
        ) : null}
      </Row>
      <Row k="every">
        <span className="font-mono">
          {every === null
            ? "by its results"
            : `${formatDuration(every, "short", { whole: true })}, grace ${formatDuration(monitor.grace_ms ?? Math.min(every, 60 * 60_000), "short", { whole: true })}`}
        </span>
      </Row>
      <Row k="last ok">
        <span className="font-mono">{monitor.last_ok_at ? clockAt(monitor.last_ok_at, nowMs) : "—"}</span>
      </Row>
      <Row k="calls">
        <span className="font-mono">
          {monitor.webhook_url ? callHost(monitor.webhook_url) : fallback ? `default · ${callHost(fallback)}` : "nobody"}
          {` · ${remindLabel(monitor)}`}
        </span>
        {failure ? (
          <span className="block font-mono text-danger-fg" title={monitor.last_error ?? undefined}>
            {failure}
          </span>
        ) : null}
      </Row>
    </>
  );
}

/** Frame 18i: a monitor read beside the hunt it opened. */
export function MonitorRail({
  monitor,
  nowMs,
  onClose,
  onEdit,
  onPause,
  onSilence,
  onPickValue,
}: {
  monitor: MonitorView;
  nowMs: number;
  onClose: () => void;
  onEdit: () => void;
  onPause: (paused: boolean) => void;
  onSilence: (forId: "1h" | "4h" | "24h" | null) => void;
  /** Sheet 53b: a noted value adds `key:value` to this hunt. */
  onPickValue?: (key: string, value: string) => void;
}) {
  const fingerprints = sourceOf(monitor) === "fingerprints";
  const push = sourceOf(monitor) === "push";
  const http = sourceOf(monitor) === "http" ? (monitor.http ?? null) : null;
  const net = sourceOf(monitor) === "tcp" || sourceOf(monitor) === "cert" ? (monitor.net ?? null) : null;
  // A monitor run from this node without a webhook of its own calls the default in Settings (#177).
  const [fallback, setFallback] = useState<string | null>(null);
  const wantsDefault = (http !== null || net !== null) && !monitor.webhook_url;
  useEffect(() => {
    if (!wantsDefault) {
      return;
    }
    let stop = false;
    void fetch("/api/settings")
      .then((res) => (res.ok ? (res.json() as Promise<{ default_webhook_url?: string | null }>) : null))
      .then((json) => {
        if (!stop) {
          setFallback(json?.default_webhook_url ?? null);
        }
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [wantsDefault]);
  const readout = laneReadout(monitor, nowMs, 0);
  const open = monitor.state === "open" ? monitor.open : null;
  const reminded = open?.calls.filter((c) => c.what === "reminder" && c.ok).at(-1);
  const silenced = typeof monitor.silenced_until === "number" && monitor.silenced_until > nowMs;
  const paused = monitor.enabled === 0;
  const failure = callFailure(monitor);
  const quiet = readsQuiet(monitor);
  const cantTell = cantTellNow(monitor, nowMs);
  return (
    <aside className={cn("flex flex-col gap-3 overflow-y-auto border-l bg-surface-1 p-3", railPanel)}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 truncate text-sm font-semibold">{monitor.name}</span>
        <span className="inline-flex h-[18px] items-center rounded-md border border-white/[0.18] px-1.5 text-2xs text-muted-foreground">
          {sourceOf(monitor)}
        </span>
        <button
          type="button"
          aria-label="Close"
          className="ml-auto flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
          onClick={onClose}
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="flex items-center gap-2">
        <Badge tone={open ? "red" : readout.tone}>
          {open ? `open ${formatDuration(nowMs - open.opened_at, "long")}` : readout.badge}
        </Badge>
        {open ? (
          <span className="font-mono text-xs text-muted-foreground">
            since {clockAt(open.opened_at, nowMs)}
            {reminded ? ` · reminded ${clockAt(reminded.at, nowMs)}` : ""}
          </span>
        ) : null}
      </div>
      <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-sm">
        {push ? <PushRows monitor={monitor} nowMs={nowMs} /> : null}
        {http ? (
          <>
            <Row k="checks">
              <span className="font-mono">
                {http.method} {http.url}
              </span>
            </Row>
            <Row k="conditions">
              <span className="block font-mono whitespace-pre-wrap">{http.conditions || "any 2xx"}</span>
            </Row>
            <Row k="runs">
              <span className="font-mono">
                every {http.every} · opens after {http.fail_after} failed run{http.fail_after === 1 ? "" : "s"}
              </span>
            </Row>
            {http.last_run ? (
              <Row k="last run">
                <span className="font-mono">
                  {clockAt(http.last_run.at, nowMs)} · {http.last_run.result}
                  {http.last_run.status !== null ? ` · ${http.last_run.status} in ${http.last_run.duration_ms}ms` : ""}
                  {http.last_run.why ? ` · ${http.last_run.why}` : ""}
                </span>
              </Row>
            ) : null}
          </>
        ) : null}
        {net ? (
          <>
            <Row k="checks">
              <span className="font-mono">{netTargetLabel(monitor)}</span>
            </Row>
            <Row k="conditions">
              <span className="block font-mono whitespace-pre-wrap">{net.conditions || netConditionsLabel(monitor)}</span>
            </Row>
            <Row k="runs">
              <span className="font-mono">
                every {net.every} · opens after {net.fail_after} failed run{net.fail_after === 1 ? "" : "s"}
              </span>
            </Row>
            {net.last_run ? (
              <Row k="last run">
                <span className="font-mono">
                  {clockAt(net.last_run.at, nowMs)} · {net.last_run.result}
                  {net.last_run.connected ? ` · ${net.last_run.duration_ms}ms` : ""}
                  {net.last_run.why ? ` · ${net.last_run.why}` : ""}
                </span>
              </Row>
            ) : null}
          </>
        ) : null}
        {push || http || net ? null : <Row k="search">{monitor.saved?.name ?? "—"}</Row>}
        {push || http || net ? null : fingerprints ? (
          <Row k="opens on">
            <span className="font-mono">≥ {monitor.threshold} after a deploy or flag · 24h</span>
          </Row>
        ) : (
          <Row k="opens when">
            <span className="font-mono">
              {opensWhen(monitor)} in {monitor.saved?.range ?? "its window"}
            </span>
          </Row>
        )}
        {quiet ? (
          <Row k="last line">
            <span className="font-mono">{lastLineWords(monitor.last_line_at, nowMs)}</span>
          </Row>
        ) : null}
        {cantTell ? (
          <Row k="can't tell">
            <span className="font-mono">{cantTell}</span>
          </Row>
        ) : null}
        {!fingerprints && !push && !http && !net && monitor.last_result_at ? (
          <Row k="last read">
            <span className="font-mono">
              {clockAt(monitor.last_result_at, nowMs)} · {lastReading(monitor)}
            </span>
          </Row>
        ) : null}
        {!fingerprints && !push && !http && !net && open && (monitor.note?.length || open.about?.length) ? (
          <Row k="opened on">
            <OpenedOn about={open.about ?? []} failed={open.about_failed ?? false} note={monitor.note ?? []} onPick={onPickValue} />
          </Row>
        ) : null}
        {!fingerprints && !push && !http && !net && monitor.note?.length ? (
          <Row k="notes">
            <span className="font-mono">{monitor.note.join(", ")}</span>
          </Row>
        ) : null}
        {push ? null : (
        <Row k="calls">
          <span className="font-mono">
            {wantsDefault ? (fallback ? `default · ${callHost(fallback)}` : "nobody") : callHost(monitor.webhook_url)}
            {fingerprints ? "" : ` · ${remindLabel(monitor)}`}
          </span>
          {failure ? (
            <span className="block font-mono text-danger-fg" title={monitor.last_error ?? undefined}>
              {failure}
            </span>
          ) : null}
        </Row>
        )}
        {silenced ? (
          <Row k="silenced">
            <span className="font-mono">until {clockAt(monitor.silenced_until!, nowMs)}</span>
          </Row>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={btn2} onClick={onEdit}>
          Edit
        </button>
        <button type="button" className={btn2} onClick={() => onPause(!paused)}>
          {paused ? "Resume" : "Pause"}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={btn2}>
              Silence
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {(["1h", "4h", "24h"] as const).map((id) => (
              <DropdownMenuItem key={id} onSelect={() => onSilence(id)}>
                {id === "1h" ? "1 hour" : id === "4h" ? "4 hours" : "24 hours"}
              </DropdownMenuItem>
            ))}
            {silenced ? <DropdownMenuItem onSelect={() => onSilence(null)}>Clear silence</DropdownMenuItem> : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </aside>
  );
}
