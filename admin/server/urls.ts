// Hugo emits RFC 4180 CSV; titles may contain commas, quotes or line breaks.
export function csv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '"') {
      if (quoted && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" && !quoted) {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
export function urlMap(source: string): Map<string, string> {
  const [header, ...rows] = csv(source);
  if (!header) return new Map();
  const p = header.indexOf("path"),
    u = header.indexOf("permalink");
  return new Map(
    rows
      .filter((r) => r[p] && r[u])
      .map((r) => [r[p].replaceAll("\\", "/"), r[u]]),
  );
}
