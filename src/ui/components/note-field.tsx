import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { maxNoteKeys, parseNote } from "../../shared/monitor";
import { cn } from "@/lib/utils";

/** Keys never offered: their values are text, not what a line is about. */
const unoffered = new Set(["message", "body", "msg"]);

/**
 * The keys the menu offers (sheet 53d): what the hunt's rows carry, most rows first, without the
 * ones already noted or text keys, narrowed by what is typed.
 */
export function noteKeyChoices(keys: Array<{ k: string; n: number }>, chosen: string[], typed: string): Array<{ k: string; n: number }> {
  const t = typed.trim().toLowerCase();
  return keys.filter((item) => !chosen.includes(item.k) && !unoffered.has(item.k.toLowerCase()) && (!t || item.k.toLowerCase().includes(t))).slice(0, 8);
}

/** Add a typed key to a note: the note as it would be saved, or why not. */
export function addNoteKey(note: string[], key: string): string[] | { error: string } {
  return parseNote([...note, key.trim()]);
}

/**
 * Sheet 53d/e: Note · up to 4 keys. Chips for the noted keys; a menu of the keys this query's rows
 * carry in its window; a typed key and ↵ adds one. With `off`, it says why there is nothing to note.
 */
export function NoteField({
  value,
  onChange,
  q,
  range,
  off,
  bare = false,
}: {
  value: string[];
  onChange: (note: string[]) => void;
  /** The query whose rows' keys the menu offers. */
  q: string;
  /** Its window, as `/api/attr-keys` takes `range`. */
  range: string;
  /** Why it cannot note now (fewer than); the keys stay and are saved as they are. */
  off?: string | null;
  /** Inside a labelled editor row (18j): no label of its own. */
  bare?: boolean;
}) {
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);
  const [keys, setKeys] = useState<Array<{ k: string; n: number }>>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) {
      return;
    }
    const ac = new AbortController();
    const params = new URLSearchParams({ q, range });
    void fetch(`/api/attr-keys?${params.toString()}`, { signal: ac.signal })
      .then((res) => (res.ok ? (res.json() as Promise<{ keys: Array<{ k: string; n: number }> }>) : { keys: [] }))
      .then((json) => setKeys(json.keys))
      .catch(() => undefined);
    return () => ac.abort();
  }, [open, q, range]);
  const add = (key: string) => {
    if (!key.trim()) {
      return;
    }
    const next = addNoteKey(value, key);
    if (!Array.isArray(next)) {
      setProblem(next.error);
      return;
    }
    setProblem(null);
    setTyped("");
    onChange(next);
  };
  const choices = noteKeyChoices(keys, value, typed);
  const full = value.length >= maxNoteKeys;
  return (
    <div className="flex flex-col gap-1.5" data-note-field="">
      {bare ? null : <span className="text-sm text-muted-foreground">Note · up to {maxNoteKeys} keys</span>}
      <div className={cn("relative flex min-h-[34px] w-[460px] max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-white/10 bg-surface-1 px-1.5 py-1 focus-within:border-foreground/40", off && "opacity-45")}>
        {value.map((key) => (
          <span key={key} className="inline-flex h-6 items-center gap-1 rounded-md bg-white/[0.07] pr-0.5 pl-2 font-mono text-sm">
            {key}
            <button type="button" aria-label={`Stop noting ${key}`} disabled={Boolean(off)} className="flex size-5 items-center justify-center text-faint hover:text-foreground" onClick={() => onChange(value.filter((k) => k !== key))}>
              <X className="size-3" />
            </button>
          </span>
        ))}
        {full || off ? null : (
          <input
            aria-label="Add a key to note"
            value={typed}
            placeholder="add a key…"
            spellCheck={false}
            autoComplete="off"
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 120)}
            onChange={(e) => {
              setTyped(e.target.value);
              setProblem(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add(typed);
              }
            }}
            className="h-6 min-w-[120px] flex-1 bg-transparent px-1 font-mono text-sm placeholder:text-faint focus-visible:outline-none"
          />
        )}
        {open && !full && !off ? (
          <div role="listbox" aria-label="Keys in this hunt" className="absolute top-full left-0 z-20 mt-1 w-[280px] rounded-lg border border-white/10 bg-popover p-1 shadow-xl">
            <div className="px-2 py-1 text-2xs text-faint">Keys in this hunt · last {range}</div>
            {choices.map((item) => (
              <button
                key={item.k}
                type="button"
                role="option"
                aria-selected={false}
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-2 rounded-md px-2 py-1 text-left font-mono text-sm hover:bg-white/[0.07]"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => add(item.k)}
              >
                <span className="truncate">{item.k}</span>
                <span className="text-faint">{item.n}</span>
              </button>
            ))}
            {choices.length > 0 ? <div className="my-1 h-px bg-white/10" /> : null}
            <div className="px-2 py-1 text-sm text-muted-foreground">Type a key and press ↵</div>
          </div>
        ) : null}
      </div>
      <span className={cn("text-sm", problem ? "text-danger-fg" : "text-muted-foreground")}>
        {problem ?? off ?? (value.length ? `Each call names the top value of ${value[0]}.` : "Each call names the top value of the first key.")}
      </span>
    </div>
  );
}
