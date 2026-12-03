import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ChangeMark } from "../../shared/change-mark";

import { markKindColor } from "./histogram-marks";
import { AgentBadge, OpenAgent } from "./agent-badge";
import { agentWatchWords } from "../agents";
import type { HeldSource } from "../../shared/held";
import type { MonitorCall, MonitorStretch, MonitorView, MonitorsFromSource, MonitorsResponse, PushResultRow, SourceMonitor } from "@/types";
import { openedOnTag, ackedLine, checksLine, checksTitle, clockAt, httpLane, isAcked, nowTitle, laneKind, laneReadout, markHover, markPeek, markRowTime, markSpanLabel, watchMarkText, type WatchMarkGroup, pushBands, pushDueLine, pushReadout, pushTicks, pushValue, resultCard, type LaneReadout, nowLabel, openedToday, deliveries, lastCheckAt, watchDot, type WatchDot, sentDots, sortForWatch, sourceOf, stretchSpans, watchFilters, watchMarks, watchRanges, watchTicks, type WatchFilter, type WatchRange, placeShows, sourceDefinition, sourceKindWords, sourceRow, sourceStanding, sourceStretch, watchPlaces, watchSummary, type SourceStanding, type WatchPlace } from "@/watch";
import { Empty } from "@/components/ui/states";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDuration } from "../../shared/duration";

type Props = {
  data: MonitorsResponse | null;
  /** Saved searches exist, so a search monitor can be made. */
  canCreate: boolean;
  range: WatchRange;
  onRange: (range: WatchRange) => void;
  filter: WatchFilter;
  onFilter: (filter: WatchFilter) => void;
  marks: ChangeMark[];
  onNew: () => void;
  /** Open a monitor as a hunt: its search, with the monitor beside it (18i); at a stretch or a result when one is given. */
  onOpen: (monitor: MonitorView, stretch?: Pick<MonitorStretch, "opened_at" | "resolved_at">) => void;
  /** Acknowledge an open monitor (50g); absent for a Viewer. */
  onAck?: (monitor: MonitorView) => void;
  /** Open a chip's stretch in Search, every service (#212, 20c). */
  onOpenMarks?: (fromMs: number, toMs: number) => void;
  /** Where each linked source stands (#139), so a short one's lanes are hatched (#333). */
  held?: HeldSource[];
  /** The sources with a pull link here, whose link page opens from their group. */
  linked?: ReadonlySet<string>;
  onOpenLink?: (source: string) => void;
  /** An agent's badge opens its row in Access (#357, 34c); absent for those who see no Access. */
  onOpenAgent?: () => void;
};

/**
 * 50g: one line per monitor (#263, 26g): its dot, its name and service, what it checks once and
 * short, its strip, and now. Its state line and last check are in now's tooltip.
 */
const wrow = "grid grid-cols-[14px_minmax(0,1.1fr)_minmax(0,1fr)_minmax(140px,1.2fr)_230px] items-center gap-3 border-b border-white/[0.06] px-4 py-2";
const dotTone: Record<WatchDot, string> = { open: "text-danger-fg", acked: "text-muted-foreground", ok: "text-ok-fg", warn: "text-warn-fg", paused: "text-faint" };

/** A cell whose full text is a tooltip, reachable by keyboard (50g). */
function Tip({ text, className, children }: { text: string; className?: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={cn("min-w-0 truncate rounded-sm focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none", className)}>
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" className="max-w-sm font-mono whitespace-pre-line">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

const nowTone: Record<LaneReadout["tone"], string> = { red: "text-danger-fg", amber: "text-warn-fg", sec: "text-muted-foreground", out: "text-muted-foreground" };

/** NOW (50g): an open monitor's Acknowledge, then its readout, with its state line and last check as a tooltip. */
function NowCell({
  monitor,
  text,
  tone,
  title,
  nowMs,
  onAck,
}: {
  monitor: MonitorView;
  nowMs: number;
  text: string;
  tone: LaneReadout["tone"];
  title: string;
  onAck?: (monitor: MonitorView) => void;
}) {
  const acked = ackedLine(monitor, nowMs);
  const canAck = onAck && monitor.state === "open" && monitor.open && !isAcked(monitor) && monitor.enabled !== 0;
  return (
    <span className="flex min-w-0 items-center justify-end gap-2">
      {canAck ? (
        <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => onAck(monitor)}>
          Acknowledge
        </Button>
      ) : null}
      <Tip text={title} className={cn("text-right font-mono text-sm", acked ? "text-muted-foreground" : nowTone[tone])}>
        {acked ?? text}
      </Tip>
    </span>
  );
}

/** 33g: the service a monitor is about and the host it checks, under its name (#335). */
export function PlaceTags({ monitor }: { monitor: Pick<MonitorView, "service" | "host"> & { made_by?: MonitorView["made_by"] } }) {
  const service = (monitor.service ?? "").trim();
  const host = (monitor.host ?? "").trim();
  return (
    <span className="flex max-w-full min-w-0 items-center gap-1 font-mono">
      {monitor.made_by?.agent ? <AgentBadge name={monitor.made_by.name} className="mr-0.5" /> : null}
      {service ? (
        <Badge tone="sec">
          <span className="max-w-[140px] truncate" title={`service:${service}`}>
            {service}
          </span>
        </Badge>
      ) : null}
      {host ? (
        <Badge tone="out">
          <span className="max-w-[160px] truncate" title={`host:${host}`}>
            {host}
          </span>
        </Badge>
      ) : null}
    </span>
  );
}

/** Sheet 53a: an open monitor's first noted key's top value, and how many lines carried it. */
export function OpenedOnTag({ monitor }: { monitor: Pick<MonitorView, "state" | "open" | "note"> }) {
  const top = openedOnTag(monitor);
  if (!top) {
    return null;
  }
  return (
    <span
      data-opened-on=""
      title={`Opened on ${top.key} ${top.value} · ${top.count} ${top.count === 1 ? "line" : "lines"}`}
      className="inline-flex h-[18px] max-w-[220px] shrink-0 items-center gap-1 rounded-md border border-plate/35 px-1.5 font-mono text-2xs whitespace-nowrap text-plate"
    >
      <span className="truncate">
        {top.key} {top.value}
      </span>
      <span className="text-faint">{top.count}</span>
    </span>
  );
}

function RowHead({ monitor, nowMs, onOpen }: { monitor: MonitorView; nowMs: number; onOpen: Props["onOpen"] }) {
  const dot = watchDot(monitor);
  return (
    <>
      <span className={cn("text-sm", dotTone[dot])} aria-label={dot}>
        ●
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          className="min-w-0 truncate text-left text-sm font-medium hover:underline"
          title={`Open ${monitor.name} as a hunt · opens a new tab`}
          onClick={() => onOpen(monitor, monitor.open ?? undefined)}
        >
          <span className={cn(dot === "paused" && "text-muted-foreground")}>{monitor.name}</span>
        </button>
        <span className="flex min-w-0 shrink">
          <PlaceTags monitor={monitor} />
        </span>
        <OpenedOnTag monitor={monitor} />
      </span>
      <Tip text={checksTitle(monitor, nowMs)} className="font-mono text-xs text-muted-foreground">
        {checksLine(monitor)}
      </Tip>
    </>
  );
}
/** 18f: push lanes on their own, taller, with when the next result is due under the state. */
const prow = "grid grid-cols-[190px_minmax(0,1fr)_128px] items-center gap-3 border-b border-white/[0.06] px-3 py-1.5";

function Seg({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-md px-2 text-sm",
        on ? "bg-control text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

export function Badge({ tone, children }: { tone: LaneReadout["tone"]; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] items-center rounded-md px-1.5 text-2xs whitespace-nowrap",
        tone === "red"
          ? "bg-danger/[0.16] text-danger-fg"
          : tone === "amber"
            ? "bg-warn/[0.14] text-warn-fg"
            : tone === "out"
              ? "border border-white/[0.18] text-muted-foreground"
              : "bg-control text-zinc-300",
      )}
    >
      {children}
    </span>
  );
}

function Grid({ ticks }: { ticks: Array<{ left: number }> }) {
  return (
    <>
      {ticks.map((t) => (
        <span
          key={t.left}
          className="absolute inset-y-0 w-px bg-white/[0.07]"
          style={{ left: `${(t.left * 100).toFixed(3)}%` }}
        />
      ))}
    </>
  );
}

/** A run's tick (18c), HTTP(S), TCP or certificate: an ok is a faint hairline, a warn or a fail taller and in colour. */
const runTone: Record<"ok" | "warn" | "fail", string> = {
  ok: "top-[5px] bottom-[5px] bg-[rgba(231,225,211,.7)]",
  warn: "top-[3px] bottom-[3px] bg-warn",
  fail: "top-[3px] bottom-[3px] bg-danger/60",
};

function Lane({
  monitor,
  stretches,
  sent,
  results,
  fromMs,
  toMs,
  nowMs,
  ticks,
  onOpen,
  onAck,
}: {
  monitor: MonitorView;
  stretches: MonitorStretch[];
  sent: MonitorCall[];
  results: PushResultRow[];
  fromMs: number;
  toMs: number;
  nowMs: number;
  ticks: Array<{ left: number }>;
  onOpen: Props["onOpen"];
  onAck?: Props["onAck"];
}) {
  const fingerprints = sourceOf(monitor) === "fingerprints";
  const dots = fingerprints ? sentDots(sent.filter((c) => c.ok), fromMs, toMs) : [];
  const readout = laneReadout(monitor, nowMs, dots.length);
  // A lane of runs from this node draws them (18c): a texture when they are dense, else a tick each.
  const source = sourceOf(monitor);
  const runs =
    source === "http" || source === "tcp" || source === "cert"
      ? httpLane(results, (monitor.http ?? monitor.net)?.every_ms ?? 30_000, fromMs, toMs)
      : null;
  const checked = lastCheckAt(monitor, results);
  return (
    <div className={cn(wrow, isAcked(monitor) && "bg-surface-1/40")} data-monitor={monitor.id}>
      <RowHead monitor={monitor} nowMs={nowMs} onOpen={onOpen} />
      <span
        className="relative h-[18px] overflow-hidden rounded-sm bg-surface-1"
        style={
          runs?.dense && results.length > 0
            ? { backgroundImage: "repeating-linear-gradient(to right,rgba(231,225,211,.35) 0 1px,transparent 1px 3px)" }
            : undefined
        }
      >
        {runs?.dense && results.length > 0 ? null : <Grid ticks={ticks} />}
        {runs?.ticks.map((t) => (
          <span
            key={t.id}
            title={`${clockAt(t.result.at, nowMs)} ${t.result.result} · ${t.result.message}`}
            className={cn("absolute", runTone[t.tone], t.width > 0 ? "rounded-sm" : "")}
            style={{
              left: `${(t.left * 100).toFixed(3)}%`,
              width: t.width > 0 ? `max(2px, ${(t.width * 100).toFixed(3)}%)` : "2px",
            }}
          />
        ))}
        {stretchSpans(stretches, fromMs, toMs, nowMs).map((span) => {
          const end = span.stretch.resolved_at ?? nowMs;
          return (
            <button
              key={span.id}
              type="button"
              aria-label={`${monitor.name} open ${clockAt(span.stretch.opened_at, nowMs)}`}
              title={`${monitor.name} open ${clockAt(span.stretch.opened_at, nowMs)} → ${
                span.open ? "now" : clockAt(end, nowMs)
              } · ${formatDuration(end - span.stretch.opened_at, "long")}${span.stretch.closed_by === "edit" ? " · closed by edit" : ""}`}
              onClick={() => onOpen(monitor, span.stretch)}
              className={cn(
                "absolute top-[3px] bottom-[3px]",
                span.open ? "bg-danger" : "rounded-sm bg-danger/45",
              )}
              style={{ left: `${(span.left * 100).toFixed(3)}%`, width: `${(span.width * 100).toFixed(3)}%` }}
            />
          );
        })}
        {dots.map((dot) => (
          <span
            key={dot.id}
            className="absolute top-[5px] size-2 rounded-full bg-plate"
            style={{ left: `calc(${(dot.left * 100).toFixed(3)}% - 4px)` }}
          />
        ))}
      </span>
      <NowCell
        monitor={monitor}
        nowMs={nowMs}
        text={readout.text || readout.badge}
        tone={readout.tone}
        title={nowTitle(monitor, stretches, nowMs, checked, readout.title ?? (readout.text ? readout.badge : undefined))}
        onAck={onAck}
      />
    </div>
  );
}

const pct = (n: number) => `${(n * 100).toFixed(3)}%`;

const tickTone: Record<PushResultRow["result"], string> = {
  ok: "bg-plate",
  warn: "bg-warn",
  fail: "bg-danger",
};

const bandTone: Record<"late" | "open" | "resolved" | "running", string> = {
  late: "bg-warn/70",
  open: "bg-danger",
  resolved: "bg-danger/35",
  running: "border border-plate",
};

/** What a result said, beside its tick (18f). */
function ResultCard({
  monitor,
  result,
  stretches,
  nowMs,
  left,
  onOpen,
}: {
  monitor: MonitorView;
  result: PushResultRow;
  stretches: MonitorStretch[];
  nowMs: number;
  left: number;
  onOpen: Props["onOpen"];
}) {
  const card = resultCard(result, stretches, nowMs);
  // Toward the middle of the lane, so it never runs off either end.
  const place = left > 0.55 ? { right: pct(1 - left) } : { left: pct(left) };
  return (
    <div
      role="dialog"
      aria-label={`${monitor.name} result ${card.at}`}
      data-result-card
      className="absolute top-full z-20 mt-1 flex w-[300px] flex-col gap-1.5 rounded-lg border bg-overlay px-3 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,.5)]"
      style={place}
    >
      <span className="flex items-center gap-2">
        <Badge tone={card.tone}>{card.badge}</Badge>
        <span className="font-mono text-sm">{card.at}</span>
      </span>
      {card.ran ? <span className="font-mono text-xs text-muted-foreground">{card.ran}</span> : null}
      {card.message ? (
        <code className="max-h-[120px] overflow-hidden rounded-md bg-surface-1 px-2 py-1.5 font-mono text-xs whitespace-pre-wrap text-zinc-200 [overflow-wrap:anywhere]">
          {card.message}
        </code>
      ) : null}
      <span className="flex items-center gap-1.5">
        <Button size="sm"
          type="button"
          variant="outline"
          className="px-2 text-xs whitespace-nowrap"
          onClick={() => onOpen(monitor, card.stretch ?? { opened_at: result.at, resolved_at: result.at })}
        >
          Open in Search
        </Button>
        {card.opened ? <span className="text-xs text-muted-foreground">{card.opened}</span> : null}
      </span>
    </div>
  );
}

/**
 * A push monitor's lane (18f; on 18c's clock too): each result a tick (the worst of its column of
 * the clock), a run a bar back to its /start, its stretches red, late amber, and a dashed line at
 * the due time it waits for.
 */
function PushLane({
  monitor,
  stretches,
  results,
  fromMs,
  toMs,
  nowMs,
  ticks,
  tall,
  card,
  onCard,
  onOpen,
  onAck,
}: {
  monitor: MonitorView;
  stretches: MonitorStretch[];
  results: PushResultRow[];
  fromMs: number;
  toMs: number;
  nowMs: number;
  ticks: Array<{ left: number }>;
  /** 18f's layout, on the Push segment. */
  tall: boolean;
  card: number | null;
  onCard: (resultId: number | null) => void;
  onOpen: Props["onOpen"];
  onAck?: Props["onAck"];
}) {
  const paused = monitor.enabled === 0;
  const readout = pushReadout(monitor, nowMs, null);
  const marks = pushTicks(results, fromMs, toMs);
  const bands = pushBands(monitor, stretches, nowMs, fromMs, toMs);
  const due = pushDueLine(monitor, nowMs, fromMs, toMs);
  const unit = results.at(-1)?.unit ?? null;
  const value = pushValue(monitor.last_value, unit);
  const shown = card !== null ? marks.find((t) => t.id === card) : undefined;
  const inset = tall ? "top-[7px] bottom-[7px]" : "top-1 bottom-1";
  const bandInset = tall ? "top-1 bottom-1" : "top-[3px] bottom-[3px]";

  /** A click reads the nearest result within 6px; else the stretch under it opens as a hunt. */
  function onLane(e: React.MouseEvent<HTMLSpanElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width <= 0) {
      return;
    }
    const x = (e.clientX - box.left) / box.width;
    const near = 6 / box.width;
    let best: { id: number; d: number } | null = null;
    for (const t of marks) {
      const d = x < t.left ? t.left - x : x > t.left + t.width ? x - (t.left + t.width) : 0;
      if (d <= near && (!best || d < best.d)) {
        best = { id: t.id, d };
      }
    }
    if (best) {
      onCard(best.id === card ? null : best.id);
      return;
    }
    const band = bands.find((b) => b.stretch && x >= b.left && x <= b.left + b.width && b.kind !== "late");
    if (band?.stretch) {
      onOpen(monitor, band.stretch);
    }
  }

  return (
    <div className={cn(tall ? prow : wrow, !tall && isAcked(monitor) && "bg-surface-1/40")} data-monitor={monitor.id}>
      {tall ? (
        <button
          type="button"
          className="flex min-w-0 flex-col items-start text-left"
          title={`Open ${monitor.name} in Search · opens a new tab`}
          onClick={() => onOpen(monitor)}
        >
          <span className={cn("max-w-full truncate text-sm hover:underline", paused && "text-muted-foreground")}>
            {monitor.name}
          </span>
          <PlaceTags monitor={monitor} />
          <span className="max-w-full truncate font-mono text-xs text-muted-foreground">{laneKind(monitor)}</span>
        </button>
      ) : (
        <RowHead monitor={monitor} nowMs={nowMs} onOpen={onOpen} />
      )}
      <span className="relative">
        <span
          className={cn("relative block cursor-pointer overflow-hidden rounded-sm bg-surface-1", tall ? "h-[30px]" : "h-[18px]")}
          style={
            paused
              ? { backgroundImage: "repeating-linear-gradient(135deg,rgba(255,255,255,.05) 0 4px,transparent 4px 8px)" }
              : undefined
          }
          onClick={onLane}
        >
          <Grid ticks={ticks} />
          {bands.map((b) => (
            <span
              key={b.key}
              className={cn("absolute box-border", bandInset, bandTone[b.kind])}
              style={{ left: pct(b.left), width: pct(b.width) }}
            />
          ))}
          {marks.map((t) => (
            <span
              key={t.id}
              aria-hidden
              className={cn("absolute min-w-[2px] rounded-sm", inset, tickTone[t.tone], t.id === card && "outline outline-1 outline-white")}
              style={{ left: pct(t.left), width: t.width > 0 ? pct(t.width) : "2px" }}
            />
          ))}
          {due !== null ? (
            <span className="absolute inset-y-0 w-0 border-l border-dashed border-plate" style={{ left: pct(due) }} />
          ) : null}
        </span>
        {shown ? (
          <ResultCard
            monitor={monitor}
            result={shown.result}
            stretches={stretches}
            nowMs={nowMs}
            left={shown.left + shown.width}
            onOpen={onOpen}
          />
        ) : null}
      </span>
      {tall ? (
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <Badge tone={readout.tone}>{readout.badge}</Badge>
          {readout.next ? (
            <span className="truncate font-mono text-2xs text-muted-foreground">{readout.next}</span>
          ) : null}
        </span>
      ) : (
        <NowCell
          monitor={monitor}
          nowMs={nowMs}
          text={value || readout.badge}
          tone={readout.tone}
          title={nowTitle(monitor, stretches, nowMs, lastCheckAt(monitor, results), [value ? readout.badge : "", readout.next ?? ""].filter(Boolean).join(" · "))}
          onAck={onAck}
        />
      )}
    </div>
  );
}

function Glyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 10 9" width="10" height="9" aria-hidden className={cn("shrink-0 text-plate", className)}>
      <path fill="currentColor" d="M5 0 10 9H0Z" />
    </svg>
  );
}

/** Where a chip's peek or list opens, below the lane: right of it, or ending at it past 60% (as on Search). */
function popAnchor(at: number): React.CSSProperties {
  return { left: pct(at), transform: at > 0.6 ? "translateX(-100%)" : "translateX(8px)" };
}

/** The marks row's lane (#212): lone triangles, chips for trains, a chip's peek and its pinned list (20b, 20c). */
export function MarksLane({
  groups,
  nowMs,
  hot,
  open,
  onHot,
  onOpenGroup,
  onOpenMarks,
}: {
  groups: WatchMarkGroup[];
  nowMs: number;
  hot: string | null;
  open: string | null;
  onHot: (key: string | null) => void;
  onOpenGroup: (key: string | null) => void;
  onOpenMarks?: (fromMs: number, toMs: number) => void;
}) {
  const peek = hot && hot !== open ? groups.find((g) => g.key === hot) : undefined;
  const list = open ? groups.find((g) => g.key === open) : undefined;
  return (
    <span className="relative h-[18px]">
      {groups.map((g) =>
        g.members.length === 1 ? (
          <span key={g.key}>
            <span
              data-mark={g.key}
              className="absolute inset-y-0 z-[3] flex w-[14px] items-center justify-center"
              style={{ left: `calc(${pct(g.at)} - 7px)` }}
              onPointerEnter={() => onHot(g.key)}
              onPointerLeave={() => onHot(null)}
            >
              <Glyph className={hot === g.key ? "text-foreground" : undefined} />
            </span>
            {g.label ? (
              <span
                className="absolute top-0.5 truncate font-mono text-2xs whitespace-nowrap text-muted-foreground"
                style={{
                  ...(g.label.end
                    ? { right: `calc(${pct(1 - g.at)} + 10px)` }
                    : { left: `calc(${pct(g.at)} + 8px)` }),
                  maxWidth: `calc(${pct(g.label.room)} - ${g.label.reservePx}px)`,
                }}
              >
                {g.label.text}
              </span>
            ) : null}
          </span>
        ) : (
          <button
            key={g.key}
            type="button"
            data-mark-chip={g.key}
            aria-label={`${g.members.length} marks, ${markSpanLabel(g.fromMs, g.toMs, nowMs)}`}
            aria-expanded={open === g.key}
            className={cn(
              "absolute top-1/2 z-[3] flex h-[18px] -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-sm border border-white/18 bg-accent/70 px-1 whitespace-nowrap text-xs text-foreground/80",
              hot === g.key ? "border-white/30 bg-accent text-foreground" : "",
              open === g.key ? "shadow-[0_0_0_1px_color-mix(in_oklab,var(--ring)_50%,transparent)]" : "",
            )}
            style={{ left: pct(g.at) }}
            onPointerEnter={() => onHot(g.key)}
            onPointerLeave={() => onHot(null)}
            onFocus={() => onHot(g.key)}
            onBlur={() => onHot(null)}
            onClick={() => onOpenGroup(open === g.key ? null : g.key)}
          >
            {g.kinds.length > 1 ? (
              <>
                <span className="font-mono text-2xs">{g.members.length}</span>
                {g.kinds.map((kind) => (
                  <span key={kind} className="size-[5px] rounded-full" style={{ background: markKindColor(kind) }} />
                ))}
              </>
            ) : (
              <>
                <Glyph />
                <span className="font-mono text-2xs">{g.members.length}</span>
              </>
            )}
          </button>
        ),
      )}

      {peek ? (
        peek.members.length === 1 ? (
          <span
            role="tooltip"
            className="absolute top-[24px] z-20 flex items-center gap-1.5 rounded-md border bg-popover px-2 py-1 whitespace-nowrap shadow-lg"
            style={popAnchor(peek.at)}
          >
            <Glyph />
            <span className="font-mono text-2xs text-foreground/90">{markHover(peek.members[0]!, nowMs)}</span>
          </span>
        ) : (
          <MarkPeek group={peek} nowMs={nowMs} />
        )
      ) : null}

      {list ? (
        <div
          role="dialog"
          aria-label={`${list.members.length} marks`}
          data-mark-list={list.key}
          className="absolute top-[24px] z-30 w-[266px] rounded-md border bg-popover shadow-lg"
          style={popAnchor(list.at)}
        >
          <div className="flex items-center gap-2 border-b px-2.5 py-1.5 text-sm font-semibold">
            {list.members.length} marks
            <span className="font-mono text-2xs font-normal text-muted-foreground">
              {markSpanLabel(list.fromMs, list.toMs, nowMs)}
            </span>
            <button
              type="button"
              aria-label="Close"
              className="ml-auto flex size-[18px] items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
              onClick={() => onOpenGroup(null)}
            >
              ×
            </button>
          </div>
          <div className="flex max-h-[176px] flex-col overflow-y-auto p-1">
            {list.members.map((m) => (
              <div key={m.id} className="flex h-6 shrink-0 items-center gap-1.5 rounded-sm px-1.5">
                <Glyph />
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground/85">{watchMarkText(m)}</span>
                <span className="font-mono text-2xs text-muted-foreground">{markRowTime(Date.parse(m.ts), nowMs)}</span>
              </div>
            ))}
          </div>
          {onOpenMarks ? (
            <button
              type="button"
              className="flex w-full flex-col items-start gap-0.5 border-t px-2.5 py-1.5 text-left text-2xs text-muted-foreground hover:bg-accent/50"
              onClick={() => onOpenMarks(list.fromMs, list.toMs)}
            >
              <span className="text-foreground/85">Open {markSpanLabel(list.fromMs, list.toMs, nowMs)} in Search ↗</span>
              <span>Every service, this stretch, in a new tab.</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}

/** 20c: a chip's hover. */
function MarkPeek({ group, nowMs }: { group: WatchMarkGroup; nowMs: number }) {
  const peek = markPeek(group, nowMs);
  return (
    <span
      role="tooltip"
      className="absolute top-[24px] z-20 flex w-max max-w-[260px] flex-col gap-1 rounded-md border bg-popover px-2.5 py-1.5 shadow-lg"
      style={popAnchor(group.at)}
    >
      <span className="font-mono text-xs whitespace-nowrap">{peek.head}</span>
      {peek.names.map((name, i) => (
        <span key={`${i}-${name}`} className="flex min-w-0 items-center gap-1.5">
          <Glyph />
          <span className="truncate font-mono text-2xs text-foreground/85">{name}</span>
        </span>
      ))}
      <span className="text-2xs whitespace-nowrap text-muted-foreground">{peek.more}</span>
    </span>
  );
}

/** 33g: a short source's spans, hatched amber on its lanes; never green. */
const shortHatch = "repeating-linear-gradient(135deg,rgba(251,191,36,.35) 0 2px,transparent 2px 5px)";

/** A source's monitor (#333, 33g): drawn as its source judged it, read-only; opening it shows what came, never Edit. */
function SourceLane({
  monitor,
  source,
  stretches,
  results,
  standing,
  fromMs,
  toMs,
  nowMs,
  ticks,
  open,
  onToggle,
}: {
  monitor: SourceMonitor;
  source: string;
  stretches: MonitorsFromSource["stretches"];
  results: PushResultRow[];
  standing: SourceStanding;
  fromMs: number;
  toMs: number;
  nowMs: number;
  ticks: Array<{ left: number }>;
  open: boolean;
  onToggle: () => void;
}) {
  const row = sourceRow(monitor, source, stretches, results, standing, nowMs);
  const kind = sourceOf(monitor);
  const runs =
    kind === "http" || kind === "tcp" || kind === "cert" ? httpLane(results, monitor.every_ms ?? 30_000, fromMs, toMs) : null;
  const marks = kind === "push" ? pushTicks(results, fromMs, toMs) : [];
  const spans = stretchSpans(stretches.map(sourceStretch), fromMs, toMs, nowMs);
  return (
    <>
      <div className={cn(wrow, row.dot === "open" && "bg-danger/[0.04]")} data-monitor={monitor.id} data-source={source}>
        <span className={cn("text-sm", dotTone[row.dot])} aria-label={standing.short ? "short" : row.dot}>
          ●
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            className="min-w-0 truncate text-left text-sm font-medium hover:underline"
            title={`${monitor.name} · read-only, judged at ${source}`}
            aria-expanded={open}
            onClick={onToggle}
          >
            {monitor.name}
          </button>
          <span className="flex min-w-0 shrink">
            <PlaceTags monitor={monitor} />
          </span>
        </span>
        <span className="truncate font-mono text-xs text-muted-foreground">{sourceKindWords(monitor)}</span>
        <span
          className="relative h-[18px] overflow-hidden rounded-sm bg-surface-1"
          style={
            runs?.dense && results.length > 0
              ? { backgroundImage: "repeating-linear-gradient(to right,rgba(231,225,211,.35) 0 1px,transparent 1px 3px)" }
              : undefined
          }
        >
          {runs?.dense && results.length > 0 ? null : <Grid ticks={ticks} />}
          {runs?.ticks.map((t) => (
            <span
              key={t.id}
              title={`${clockAt(t.result.at, nowMs)} ${t.result.result} · ${t.result.message}`}
              className={cn("absolute", runTone[t.tone], t.width > 0 ? "rounded-sm" : "")}
              style={{ left: pct(t.left), width: t.width > 0 ? `max(2px, ${pct(t.width)})` : "2px" }}
            />
          ))}
          {marks.map((t) => (
            <span
              key={t.id}
              title={`${clockAt(t.result.at, nowMs)} ${t.result.result} · ${t.result.message}`}
              className={cn("absolute top-1 bottom-1 min-w-[2px] rounded-sm", tickTone[t.tone])}
              style={{ left: pct(t.left), width: t.width > 0 ? pct(t.width) : "2px" }}
            />
          ))}
          {spans.map((span) => (
            <span
              key={span.id}
              title={`open at ${source} ${clockAt(span.stretch.opened_at, nowMs)} → ${
                span.open ? "now" : clockAt(span.stretch.resolved_at ?? nowMs, nowMs)
              } · ${formatDuration((span.stretch.resolved_at ?? nowMs) - span.stretch.opened_at, "long")}`}
              className={cn("absolute top-[3px] bottom-[3px]", span.open ? "bg-danger" : "rounded-sm bg-danger/45")}
              style={{ left: pct(span.left), width: pct(span.width) }}
            />
          ))}
          {standing.hatches.map((h) => (
            <span
              key={`${h.left}-${h.width}`}
              data-short
              title={`not here yet: ${source} is short`}
              className="absolute inset-y-0"
              style={{ left: pct(h.left), width: pct(h.width), backgroundImage: shortHatch }}
            />
          ))}
        </span>
        <span className="flex min-w-0 justify-end">
          <Tip
            text={`${row.line}\nlast check ${row.lastCheck !== null ? clockAt(row.lastCheck, nowMs) : "—"}`}
            className={cn("text-right font-mono text-sm", nowTone[row.now.tone])}
          >
            {row.now.text}
          </Tip>
        </span>
      </div>
      {open ? <SourceDetail monitor={monitor} source={source} stretches={stretches} results={results} nowMs={nowMs} /> : null}
    </>
  );
}

/** A source's monitor opened (33g): its definition, results and stretches as the source holds them; no Edit, Pause, Silence or delete. */
export function SourceDetail({
  monitor,
  source,
  stretches,
  results,
  nowMs,
}: {
  monitor: SourceMonitor;
  source: string;
  stretches: MonitorsFromSource["stretches"];
  results: PushResultRow[];
  nowMs: number;
}) {
  const recent = [...results].sort((a, b) => b.at - a.at).slice(0, 12);
  const spans = [...stretches].sort((a, b) => b.opened_at - a.opened_at);
  return (
    <div
      role="region"
      aria-label={`${monitor.name}, read-only`}
      data-source-detail={monitor.id}
      className="grid grid-cols-1 gap-4 border-b border-white/[0.06] bg-surface-1 px-4 py-3 text-sm lg:grid-cols-3"
    >
      <div className="flex flex-col gap-1">
        <span className="flex items-center gap-2 text-sm font-medium">
          Definition <Badge tone="out">read-only</Badge>
        </span>
        {sourceDefinition(monitor, source).map((d) => (
          <span key={d.label} className="flex gap-2">
            <span className="w-[84px] shrink-0 text-muted-foreground">{d.label}</span>
            <span className="min-w-0 truncate font-mono">{d.value}</span>
          </span>
        ))}
        <span className="mt-1 text-muted-foreground">Judged and called at {source}; nothing is judged or called again here. Change it there.</span>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium">Results here</span>
        {recent.length === 0 ? <span className="text-muted-foreground">None in this window.</span> : null}
        {recent.map((r) => (
          <span key={r.id} className="flex gap-2">
            <span className="font-mono text-muted-foreground">{clockAt(r.at, nowMs)}</span>
            <span className={r.result === "fail" ? "text-danger-fg" : r.result === "warn" ? "text-warn-fg" : "text-zinc-300"}>{r.result}</span>
            <span className="min-w-0 truncate text-muted-foreground">{r.message}</span>
          </span>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium">Stretches</span>
        {spans.length === 0 ? <span className="text-muted-foreground">None open or resolved in this window.</span> : null}
        {spans.map((st) => (
          <span key={st.id} className="flex gap-2">
            <span className={st.resolved_at === null ? "text-danger-fg" : "text-faint"}>●</span>
            <span className="font-mono text-muted-foreground">{clockAt(st.opened_at, nowMs)}</span>
            <span className="min-w-0 truncate text-zinc-300">
              {st.resolved_at === null
                ? `open ${formatDuration(nowMs - st.opened_at, "long")}`
                : `resolved ${clockAt(st.resolved_at, nowMs)} · ${formatDuration(st.resolved_at - st.opened_at, "long")}${st.closed_by === "edit" ? " · closed by edit" : ""}`}
              {st.open_message ? ` · ${st.open_message}` : ""}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** 33g: a group's head: Here, or a source by name, read-only, with where it stands and its link. */
function GroupHead({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-baseline gap-2 border-b border-white/[0.06] px-4 py-2.5">{children}</div>;
}

/** Frame 18c: Watch, every monitor on one clock, open ones first. */
export function WatchView({ data, canCreate, range, onRange, filter, onFilter, marks, onNew, onOpen, onAck, onOpenMarks, held = [], linked, onOpenLink, onOpenAgent }: Props) {
  const monitors = data?.monitors ?? [];
  // #333, 33g: each linked source's monitors, read-only under its name.
  const sources = data?.sources ?? [];
  const away = sources.flatMap((g) => g.monitors);
  const [placePick, setPlace] = useState<WatchPlace>("all");
  const places = watchPlaces(monitors.length, sources);
  const place: WatchPlace = places.some((p) => p.id === placePick) ? placePick : "all";
  const [peek, setPeek] = useState<string | null>(null);
  const nowMs = data?.now ?? Date.now();
  const fromMs = data ? Date.parse(data.from) : nowMs;
  const toMs = data ? Date.parse(data.to) : nowMs;
  const filters = watchFilters([...monitors, ...away]);
  const shown = sortForWatch(monitors).filter((m) => filter === "all" || sourceOf(m) === filter);
  const open = sortForWatch(monitors).filter((m) => m.state === "open" && m.open && !isAcked(m));
  const awayOpen = sources.reduce(
    (n, g) => n + g.monitors.filter((m) => m.state === "open" && g.stretches.some((st) => st.monitor_id === m.id && st.resolved_at === null)).length,
    0,
  );
  const deliveryRows = deliveries(monitors);
  const today = openedToday(data?.stretches ?? [], monitors, nowMs);
  const ticks = watchTicks(fromMs, toMs, range);
  const onClock = watchMarks(marks, fromMs, toMs, range);
  const byMonitor = new Map<string, MonitorStretch[]>();
  for (const s of data?.stretches ?? []) {
    byMonitor.set(s.monitor_id, [...(byMonitor.get(s.monitor_id) ?? []), s]);
  }
  const sentBy = new Map<string, MonitorCall[]>();
  for (const c of data?.sent ?? []) {
    sentBy.set(c.monitor_id, [...(sentBy.get(c.monitor_id) ?? []), c]);
  }
  const resultsBy = new Map<string, PushResultRow[]>();
  for (const r of data?.results ?? []) {
    resultsBy.set(r.monitor_id, [...(resultsBy.get(r.monitor_id) ?? []), r]);
  }
  // 18f: the Push segment draws push lanes taller, with when each is next due.
  const tall = filter === "push";
  const [card, setCard] = useState<{ monitor: string; result: number } | null>(null);
  // #212, 20c: the mark or chip under the pointer, and the chip whose list is pinned.
  const [markHot, setMarkHot] = useState<string | null>(null);
  const [markOpen, setMarkOpen] = useState<string | null>(null);
  useEffect(() => {
    setMarkHot(null);
    setMarkOpen(null);
  }, [range]);
  useEffect(() => {
    if (!markOpen) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMarkOpen(null);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [markOpen]);
  useEffect(() => {
    if (!card) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCard(null);
      }
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest("[data-result-card]") && !target?.closest("[data-monitor]")) {
        setCard(null);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [card]);

  const byAgents = agentWatchWords(monitors);
  return (
    <OpenAgent.Provider value={onOpenAgent}>
    <TooltipProvider>
    <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="m-0 text-xl font-semibold tracking-[-0.01em]">Watch</h1>
          <span className="text-sm text-muted-foreground">
            {watchSummary(monitors.length, sources)}
            {byAgents ? (
              <>
                {` · ${byAgents.count} saved by `}
                <span className="font-mono text-[#c4b5fd]">{byAgents.by}</span>
              </>
            ) : null}
            {open.length + awayOpen > 0 ? <span className="text-danger-fg"> · {open.length + awayOpen} open</span> : null}
            {deliveryRows.length > 0 ? ` · webhooks to ${deliveryRows.map((d) => d.host).join(" and ")}` : ""}
          </span>
          <span className="inline-flex rounded-lg border border-white/10 bg-overlay p-0.5">
            {filters.map((f) => (
              <Seg key={f.id} on={filter === f.id} onClick={() => onFilter(f.id)}>
                {f.label} <span className="font-mono text-muted-foreground">{f.n}</span>
              </Seg>
            ))}
          </span>
          {places.length > 0 ? (
            <span className="inline-flex rounded-lg border border-white/10 bg-overlay p-0.5" aria-label="Where">
              {places.map((p) => (
                <Seg key={p.id} on={place === p.id} onClick={() => setPlace(p.id)}>
                  {p.label} <span className="font-mono text-muted-foreground">{p.n}</span>
                </Seg>
              ))}
            </span>
          ) : null}
          {tall ? (
            <span className="text-sm text-muted-foreground">
              Each tick is a result. A bar is a run, from its /start to its end. The dashed line is when the next one
              is due.
            </span>
          ) : null}
          <span className="ml-auto inline-flex rounded-lg border border-white/10 bg-overlay p-0.5">
            {watchRanges.map((id) => (
              <Seg key={id} on={range === id} onClick={() => onRange(id)}>
                {id}
              </Seg>
            ))}
          </span>
          {canCreate ? (
            <Button type="button" onClick={onNew}>
              New monitor
            </Button>
          ) : (
            <span className="text-sm text-muted-foreground">read-only for you · ask an Operator to change a monitor</span>
          )}
        </div>

        {monitors.length === 0 && away.length === 0 ? (
          <Empty
            title={data ? "No monitors yet." : "Loading monitors…"}
            line={
              canCreate
                ? "A monitor opens when its search has at least, or fewer than, N lines in its window, or a URL, a port or a certificate it checks fails its conditions; it reminds while open, and says when it resolved."
                : "An Operator makes monitors; you see each one here as it opens and resolves."
            }
            action={
              canCreate ? (
                <Button type="button" onClick={onNew}>
                  New monitor
                </Button>
              ) : null
            }
          />
        ) : !placeShows(place, null) ? null : (
          <div className={cn("relative rounded-lg border bg-card", sources.length > 0 ? "pb-1" : "py-1")}>
            {sources.length > 0 ? (
              <GroupHead>
                <h2 className="m-0 text-base font-medium">Here</h2>
                <span className="text-sm text-muted-foreground">
                  {monitors.length > 0 ? "judged and called from this instance" : "no monitors on this instance yet"}
                </span>
              </GroupHead>
            ) : null}
            {tall ? (
            <div className={cn(prow, "border-b-0 py-0.5")}>
              <span />
              <span className="relative h-3.5">
                {ticks.map((t) => (
                  <span
                    key={t.left}
                    className="absolute top-0 -translate-x-1/2 font-mono text-2xs text-muted-foreground"
                    style={{ left: `${(t.left * 100).toFixed(3)}%` }}
                  >
                    {t.label}
                  </span>
                ))}
              </span>
              <span className="font-mono text-2xs text-muted-foreground">{nowLabel(nowMs, range)}</span>
            </div>
            ) : (
              <div className={cn(wrow, "py-2 text-xs tracking-[0.04em] text-muted-foreground uppercase")}>
                <span />
                <span>Monitor</span>
                <span>Checks</span>
                <span>Last {range}</span>
                <span className="text-right">Now</span>
              </div>
            )}
            {shown.map((m) =>
              sourceOf(m) === "push" ? (
                <PushLane
                  key={m.id}
                  monitor={m}
                  stretches={byMonitor.get(m.id) ?? []}
                  results={resultsBy.get(m.id) ?? []}
                  fromMs={fromMs}
                  toMs={toMs}
                  nowMs={nowMs}
                  ticks={ticks}
                  tall={tall}
                  card={card?.monitor === m.id ? card.result : null}
                  onCard={(result) => setCard(result === null ? null : { monitor: m.id, result })}
                  onOpen={onOpen}
                  onAck={onAck}
                />
              ) : (
                <Lane
                  key={m.id}
                  monitor={m}
                  stretches={byMonitor.get(m.id) ?? []}
                  sent={sentBy.get(m.id) ?? []}
                  results={resultsBy.get(m.id) ?? []}
                  fromMs={fromMs}
                  toMs={toMs}
                  nowMs={nowMs}
                  ticks={ticks}
                  onOpen={onOpen}
                  onAck={onAck}
                />
              ),
            )}
            {tall ? null : (
            <div className={wrow}>
              <span />
              <span className="text-sm">marks</span>
              <span className="truncate text-sm text-muted-foreground">deploys and flags on the same clock</span>
              <MarksLane
                groups={onClock.groups}
                nowMs={nowMs}
                hot={markHot}
                open={markOpen}
                onHot={setMarkHot}
                onOpenGroup={setMarkOpen}
                onOpenMarks={onOpenMarks}
              />
              <span className="text-right font-mono text-sm text-muted-foreground">
                {onClock.count} mark{onClock.count === 1 ? "" : "s"}
              </span>
            </div>
            )}
          </div>
        )}

        {sources
          .filter((g) => placeShows(place, g.source))
          .map((g) => {
            const standing = sourceStanding(g.source, held.find((h) => h.name === g.source), g.at, fromMs, toMs, nowMs);
            const rows = g.monitors.filter((m) => filter === "all" || sourceOf(m) === filter);
            const openFirst = [...rows.filter((m) => m.state === "open"), ...rows.filter((m) => m.state !== "open")];
            return (
              <section key={g.source} className="rounded-lg border bg-card pb-1" data-source-group={g.source}>
                <GroupHead>
                  <h2 className="m-0 flex items-center gap-2 text-base font-medium">
                    <Badge tone="sec">
                      <span className="font-mono">{g.source}</span>
                    </Badge>
                    from {g.source}
                  </h2>
                  <Badge tone="out">read-only</Badge>
                  <span className={cn("text-sm", standing.short ? "text-warn-fg" : "text-muted-foreground")}>{standing.line}</span>
                  {onOpenLink && linked?.has(g.source) ? (
                    <button
                      type="button"
                      className="ml-auto text-sm text-muted-foreground hover:text-foreground"
                      onClick={() => onOpenLink(g.source)}
                    >
                      the link →
                    </button>
                  ) : null}
                </GroupHead>
                {openFirst.length === 0 ? (
                  <div className="px-4 py-3 text-sm text-muted-foreground">
                    {g.monitors.length === 0 ? `No monitors came from ${g.source}.` : "None of this kind."}
                  </div>
                ) : null}
                {openFirst.map((m) => {
                  const key = `${g.source}:${m.id}`;
                  return (
                    <SourceLane
                      key={key}
                      monitor={m}
                      source={g.source}
                      stretches={g.stretches.filter((st) => st.monitor_id === m.id)}
                      results={resultsBy.get(m.id) ?? []}
                      standing={standing}
                      fromMs={fromMs}
                      toMs={toMs}
                      nowMs={nowMs}
                      ticks={ticks}
                      open={peek === key}
                      onToggle={() => setPeek(peek === key ? null : key)}
                    />
                  );
                })}
              </section>
            );
          })}
        {sources.length > 0 && place !== "here" ? (
          <span className="text-sm text-muted-foreground">
            A source's monitor opens read-only: its definition, results and stretches as its source holds them. Nothing is
            judged or called again here, and there is no Edit.
          </span>
        ) : null}

        {monitors.length > 0 && !tall && placeShows(place, null) ? (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <section className="flex flex-col gap-2 rounded-xl border border-white/10 bg-surface-2 px-4 py-3.5">
              <span className="text-base font-medium">What opened today</span>
              {today.length === 0 ? <span className="text-sm text-muted-foreground">Nothing opened since midnight UTC.</span> : null}
              {today.slice(0, 6).map((t) => (
                <div key={`${t.monitor}-${t.at}`} className="flex gap-3 text-sm text-muted-foreground">
                  <span className="font-mono">{clockAt(t.at, nowMs)}</span>
                  <span className={t.open ? "text-danger-fg" : "text-faint"}>●</span>
                  <span className="min-w-0 flex-1 truncate text-zinc-300">
                    {t.monitor} · {t.open ? "still open" : `resolved ${t.resolvedAt ? clockAt(t.resolvedAt, nowMs) : ""}`}
                  </span>
                  <span className="font-mono">{t.call}</span>
                </div>
              ))}
            </section>
            <section className="flex flex-col gap-2 rounded-xl border border-white/10 bg-surface-2 px-4 py-3.5">
              <span className="text-base font-medium">Delivery</span>
              {deliveryRows.length === 0 ? (
                <span className="text-sm text-muted-foreground">No webhook yet: a monitor calls the default webhook in Settings, or its own.</span>
              ) : null}
              {deliveryRows.map((d) => (
                <div key={d.host} className="flex gap-3 text-sm text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate text-zinc-300">
                    {d.host} · {d.monitors} monitor{d.monitors === 1 ? "" : "s"}
                  </span>
                  <span className={d.ok === false ? "text-danger-fg" : d.ok ? "text-ok-fg" : ""}>{d.ok === false ? "failed" : d.ok ? "ok" : "not called yet"}</span>
                  <span className="font-mono">{d.lastAt ? `last ${clockAt(d.lastAt, nowMs)}` : ""}</span>
                </div>
              ))}
              <span className="text-sm text-muted-foreground">A monitor reminds while open and says when it resolves.</span>
            </section>
          </div>
        ) : null}
      </div>
    </div>
    </TooltipProvider>
    </OpenAgent.Provider>
  );
}
