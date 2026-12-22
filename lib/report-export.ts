export type CsvCellValue = string | number | boolean | null | undefined;

const FORMULA_TRIGGER_RE = /^[\t\r ]*[=+\-@]/;

/**
 * Escapes CSV cell values safely and neutralizes spreadsheet formula injection.
 */
export function escapeCsvCell(value: CsvCellValue): string {
  if (value === null || value === undefined) return "";
  let str = String(value);
  if (FORMULA_TRIGGER_RE.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeCsvDocument(
  headers: string[],
  rows: CsvCellValue[][]
): string {
  const headerLine = headers.map(escapeCsvCell).join(",");
  const rowLines = rows.map((row) => row.map(escapeCsvCell).join(","));
  return [headerLine, ...rowLines].join("\r\n");
}

export function slugifyReportFilename(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "report"
  );
}

export function downloadCsvFile(
  filename: string,
  headers: string[],
  rows: CsvCellValue[][]
): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const csv = `\uFEFF${serializeCsvDocument(headers, rows)}`;
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
