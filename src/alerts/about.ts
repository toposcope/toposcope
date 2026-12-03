import { topValues, type FacetValue, type SearchFilters } from "../query";
import { aboutPerKey, capAbout, type StretchAbout } from "../shared/monitor";

/**
 * What a stretch was about when it opened: for each noted key, its top values among the rows the
 * saved search matched in its window, at most 10 a key, each with its count. Only exact values of
 * that key are read, never a message.
 */
export async function readAbout(
  saved: { query: string; range: string | null; from_ts: string | null; to_ts: string | null },
  keys: string[],
  top: (filters: SearchFilters, key: string, limit?: number) => Promise<FacetValue[]> = (f, k, l) => topValues(f, k, l, true),
): Promise<StretchAbout[]> {
  const filters: SearchFilters = {
    q: saved.query,
    ...(saved.range ? { range: saved.range } : { from: saved.from_ts ?? undefined, to: saved.to_ts ?? undefined }),
  };
  const read = await Promise.all(
    keys.map(async (key) => capAbout(key, (await top(filters, key, aboutPerKey)).map((v) => ({ value: String(v.v), count: Number(v.n) })))),
  );
  return read.flat();
}
