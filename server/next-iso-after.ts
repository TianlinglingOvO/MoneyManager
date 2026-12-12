// SQLite updates can share a clock tick. A version must still advance.
export function nextIsoAfter(current: string): string {
  const currentMs = Date.parse(current);
  const minimum = Number.isFinite(currentMs) ? currentMs + 1 : Date.now();
  return new Date(Math.max(Date.now(), minimum)).toISOString();
}
