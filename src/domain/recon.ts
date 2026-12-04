/**
 * Interpretación configurable de estados de cuenta bancarios en CSV (dominio compartido).
 * No se asume un banco en particular: el usuario indica delimitador, formato de fecha y columnas.
 */
import type { CsvMapping } from "./types";

export const DEFAULT_MAPPING: CsvMapping = { delimiter: ",", dateFormat: "DD/MM/AAAA", headerRow: true, date: 0, concept: 1, reference: 2, deposit: 3, withdrawal: 4, amount: -1, balance: 5, decimalComma: false };

export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_CSV_ROWS = 5000;

/** Divide un CSV respetando comillas dobles (RFC 4180). */
export function splitCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

export function guessDelimiter(text: string): CsvMapping["delimiter"] {
  const head = text.split(/\r?\n/).slice(0, 5).join("\n");
  const counts = ([",", ";", "\t", "|"] as const).map((d) => [d, head.split(d).length] as const);
  return counts.sort((a, b) => b[1] - a[1])[0][0];
}

export function parseDate(raw: string, fmt: CsvMapping["dateFormat"]): string | null {
  const v = raw.trim();
  let y: number, m: number, d: number;
  const nums = v.split(/[\/\-. ]/).map((x) => Number.parseInt(x, 10));
  if (nums.length < 3 || nums.some((n) => Number.isNaN(n))) return null;
  if (fmt === "AAAA-MM-DD") [y, m, d] = nums;
  else if (fmt === "MM/DD/AAAA") [m, d, y] = nums;
  else [d, m, y] = nums;
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > last) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Convierte "$1,234.56", "-1.234,56", "(500.00)" a centavos con signo. null = no es un importe. */
export function parseAmount(raw: string, decimalComma: boolean): number | null {
  let v = raw.trim();
  if (!v) return 0;
  let neg = false;
  if (/^\(.*\)$/.test(v)) {
    neg = true;
    v = v.slice(1, -1);
  }
  if (v.startsWith("-")) {
    neg = true;
    v = v.slice(1);
  }
  if (v.endsWith("-")) {
    neg = true;
    v = v.slice(0, -1);
  }
  v = v.replace(/[$\s]|MXN|MN/gi, "");
  v = decimalComma ? v.replace(/\./g, "").replace(",", ".") : v.replace(/,/g, "");
  if (!/^\d+(\.\d{1,4})?$/.test(v)) return null;
  const [int, dec = ""] = v.split(".");
  const cents = Number(int) * 100 + Number((dec + "00").slice(0, 2)) + (Number(dec[2] ?? 0) >= 5 ? 1 : 0);
  return neg ? -cents : cents;
}

export interface ParsedLine {
  row: number;
  date: string;
  concept: string;
  reference: string;
  depositCents: number;
  withdrawalCents: number;
  balanceCents?: number;
  error?: string;
}

/** Huella para detectar el mismo movimiento en importaciones distintas. */
export function bankFingerprint(accountId: string, l: Pick<ParsedLine, "date" | "depositCents" | "withdrawalCents" | "reference" | "concept">, occurrence = 0): string {
  const norm = (s: string) => s.toUpperCase().replace(/\s+/g, " ").trim().slice(0, 80);
  return [accountId, l.date, l.depositCents, l.withdrawalCents, norm(l.reference), norm(l.concept), occurrence].join("|");
}

export function interpretCsv(rows: string[][], m: CsvMapping): ParsedLine[] {
  const body = m.headerRow ? rows.slice(1) : rows;
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
  return body.slice(0, MAX_CSV_ROWS).map((r, idx) => {
    const n = idx + (m.headerRow ? 2 : 1);
    const date = parseDate(cell(r, m.date), m.dateFormat);
    const concept = cell(r, m.concept).slice(0, 300);
    const reference = cell(r, m.reference).slice(0, 120);
    let dep = 0,
      wd = 0;
    if (m.amount >= 0) {
      const a = parseAmount(cell(r, m.amount), m.decimalComma);
      if (a === null) return { row: n, date: date ?? "", concept, reference, depositCents: 0, withdrawalCents: 0, error: "Importe inválido" };
      if (a >= 0) dep = a;
      else wd = -a;
    } else {
      const a = parseAmount(cell(r, m.deposit), m.decimalComma);
      const b = parseAmount(cell(r, m.withdrawal), m.decimalComma);
      if (a === null || b === null) return { row: n, date: date ?? "", concept, reference, depositCents: 0, withdrawalCents: 0, error: "Importe inválido" };
      dep = Math.abs(a);
      wd = Math.abs(b);
    }
    const bal = m.balance >= 0 ? parseAmount(cell(r, m.balance), m.decimalComma) : null;
    const base: ParsedLine = { row: n, date: date ?? "", concept, reference, depositCents: dep, withdrawalCents: wd, balanceCents: bal ?? undefined };
    if (!date) return { ...base, error: "Fecha inválida" };
    if (dep > 0 && wd > 0) return { ...base, error: "La fila tiene depósito y retiro" };
    if (dep === 0 && wd === 0) return { ...base, error: "Sin importe" };
    return base;
  });
}

/** Evita que un archivo CSV/Excel exportado ejecute fórmulas (inyección de fórmulas). */
export function safeCell(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}
