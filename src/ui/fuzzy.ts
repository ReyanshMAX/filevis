/** Score a label against a query. Higher is better, null is no match. */
export function fuzzyScore(query: string, label: string): number | null {
  const q = query.trim().toLowerCase();
  const l = label.toLowerCase();
  if (!q) return null;
  const at = l.indexOf(q);
  if (at >= 0) {
    const wordStart = at === 0 || /[^a-z0-9]/.test(l[at - 1]);
    return 1000 - at - l.length * 0.1 + (wordStart ? 200 : 0) + (l === q ? 500 : 0);
  }
  // Letters in order, preferring tight runs: "tlmcsv" finds telemetry.csv.
  let from = 0;
  let gaps = 0;
  for (const ch of q.replace(/\s+/g, '')) {
    const i = l.indexOf(ch, from);
    if (i < 0) return null;
    gaps += i - from;
    from = i + 1;
  }
  return 400 - gaps * 10 - l.length * 0.1;
}
