import type { Rate } from "./types";

/** Fecha de operación (hoy en la Ciudad de México), en formato ISO AAAA-MM-DD. */
export function todayISO(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function labelOf(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).replace(".", "");
}
/** Fecha de corte = hoy. Es un enlace "vivo": refreshCutoff() la actualiza para procesos de larga duración. */
export let CUTOFF = todayISO();
export let CUTOFF_LABEL = labelOf(CUTOFF);
export function refreshCutoff(): string {
  CUTOFF = todayISO();
  CUTOFF_LABEL = labelOf(CUTOFF);
  return CUTOFF;
}

const mxn = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
const mxn0 = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN", maximumFractionDigits: 0 });
const num = new Intl.NumberFormat("es-MX");

export function money(cents: number): string {
  return mxn.format(cents / 100);
}
export function money0(cents: number): string {
  return mxn0.format(cents / 100);
}
export function moneyShort(cents: number): string {
  const v = cents / 100;
  if (Math.abs(v) >= 1_000_000) return `$${(v / 1_000_000).toLocaleString("es-MX", { maximumFractionDigits: 2 })} M`;
  if (Math.abs(v) >= 1_000) return `$${(v / 1_000).toLocaleString("es-MX", { maximumFractionDigits: 0 })} k`;
  return mxn0.format(v);
}
export function integer(n: number): string {
  return num.format(n);
}
export function pct(n: number, digits = 1): string {
  return `${n.toLocaleString("es-MX", { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}
export function rateLabel(r: Rate): string {
  return `${r.value.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}% ${r.period}`;
}
export function monthlyRate(r: Rate): number {
  return r.period === "mensual" ? r.value / 100 : r.value / 100 / 12;
}

/** Convierte "123,456.78" o "123456.78" a centavos. */
export function parseMoney(s: string): number {
  const clean = s.replace(/[^0-9.]/g, "");
  if (!clean) return 0;
  const v = Number.parseFloat(clean);
  return Number.isFinite(v) ? Math.round(v * 100) : 0;
}
export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const MONTHS_LONG = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

function parts(iso: string): [number, number, number] {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return [y, m, d];
}
export function fdate(iso?: string): string {
  if (!iso) return "—";
  const [y, m, d] = parts(iso);
  return `${String(d).padStart(2, "0")} ${MONTHS[m - 1]} ${y}`;
}
export function fdateShort(iso: string): string {
  const [y, m, d] = parts(iso);
  return `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
}
export function fdateLong(iso: string): string {
  const [y, m, d] = parts(iso);
  return `${d} de ${MONTHS_LONG[m - 1]} de ${y}`;
}
export function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}
export function monthLong(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return `${MONTHS_LONG[m - 1]} ${y}`;
}
export function monthShort(ym: string): string {
  const m = Number(ym.split("-")[1]);
  return MONTHS[m - 1].charAt(0).toUpperCase() + MONTHS[m - 1].slice(1);
}

/** Aritmética de fechas sin zona horaria (días UTC). */
function toDays(iso: string): number {
  const [y, m, d] = parts(iso);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}
function fromDays(n: number): string {
  const dt = new Date(n * 86_400_000);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}
export function addDays(iso: string, n: number): string {
  return fromDays(toDays(iso) + n);
}
export function diffDays(a: string, b: string): number {
  return toDays(a) - toDays(b);
}
/** Primer día del mes de la fecha dada (por omisión, el mes de la fecha de corte = hoy). */
export const monthStart = (iso: string = CUTOFF): string => `${iso.slice(0, 7)}-01`;

export function addMonths(iso: string, n: number): string {
  const [y, m, d] = parts(iso);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}
export function weekday(iso: string): number {
  return new Date(toDays(iso) * 86_400_000).getUTCDay();
}
export function ym(iso: string): string {
  return iso.slice(0, 7);
}
export function initials(name: string): string {
  return name
    .replace(/(S\.A\.|de C\.V\.|S\.P\.R\.|Demo)/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");
}
export function cn(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(" ");
}

/** Hora actual (Ciudad de México) "HH:MM". */
export function nowTime(): string {
  return new Intl.DateTimeFormat("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
}
/** Marca de tiempo "AAAA-MM-DD HH:MM" (Ciudad de México). */
export function nowStamp(): string {
  return `${todayISO()} ${nowTime()}`;
}
