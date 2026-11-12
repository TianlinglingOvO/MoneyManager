/** Every cell is quoted, so commas, quotes and line breaks in notes survive a round trip. */
export function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

/** Builds a CSV document. The leading BOM makes Excel read the UTF-8 Chinese headers correctly. */
export function toCsv(rows: unknown[][]): string {
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
}

/** Integer minor units as a plain two-decimal number for spreadsheets, e.g. 1234 → "12.34". */
export function minorToDecimal(amountMinor: number): string {
  return (amountMinor / 100).toFixed(2);
}
