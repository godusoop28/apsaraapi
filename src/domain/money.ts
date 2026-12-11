import type { Rate } from "./types";

/**
 * Aritmética financiera exacta (compartida por el front y la API mediante `npm run sync-domain`).
 *
 * Convenciones:
 *  - Entrada: importes en centavos enteros (number). Tasas como porcentaje (2 = 2 %) con hasta 8 decimales.
 *  - Cálculo interno: racional exacto con BigInt (sin punto flotante acumulado).
 *  - Contabilización: UN solo redondeo por partida, a centavos, «mitad hacia arriba» (el mismo criterio con el que el
 *    importador convierte los importes Currency de Access a centavos).
 *  - Presentación: dos decimales (format.ts).
 *
 * Lo que se sabe de Access (verificado en las bases, ver docs/REGLAS_FINANCIERAS_ACCESS.md):
 *  - Los importes son Currency (4 decimales). Jet redondea a 4 decimales con redondeo bancario (CCur(0.00025) = 0.0002).
 *  - Las tasas se guardan como Single (0.035 → 0.0350000001490116), por lo que Access arrastra residuos en el 5.º decimal.
 *  - El sistema nuevo usa la tasa capturada exacta. Diferencia máxima esperada contra Access: 1 centavo por partida en
 *    casos de medio centavo exacto (pendiente de confirmar con la empresa si debe imitarse el redondeo de Access).
 */

/** Base financiera de los créditos: meses de 30 días (confirmado en la reunión del 11/12/2026). */
export const FIN_MONTH_DAYS = 30;

const SCALE = BigInt(100000000); // 8 decimales de porcentaje

/** Tasa MENSUAL como fracción exacta num/den. Una tasa anual se divide entre 12 (criterio existente de monthlyRate). */
export function rateFraction(r: Rate): { num: bigint; den: bigint } {
  const v = Number.isFinite(r.value) ? r.value : 0;
  const num = BigInt(Math.round(v * Number(SCALE)));
  const den = SCALE * BigInt(100) * (r.period === "anual" ? BigInt(12) : BigInt(1));
  return { num, den };
}

/** n/d redondeado a entero, mitad hacia arriba (lejos de cero). */
export function divHalfUp(n: bigint, d: bigint): bigint {
  if (d < BigInt(0)) return divHalfUp(-n, -d);
  const neg = n < BigInt(0);
  const a = neg ? -n : n;
  const q = (a * BigInt(2) + d) / (BigInt(2) * d);
  return neg ? -q : q;
}

/** n/d redondeado a entero con redondeo bancario (mitad al par), como CCur/Round de Jet. */
export function divBankers(n: bigint, d: bigint): bigint {
  if (d < BigInt(0)) return divBankers(-n, -d);
  const neg = n < BigInt(0);
  const a = neg ? -n : n;
  let q = a / d;
  const r2 = (a % d) * BigInt(2);
  if (r2 > d || (r2 === d && q % BigInt(2) === BigInt(1))) q += BigInt(1);
  return neg ? -q : q;
}

/** Interés simple de un mes completo: capital × tasa mensual (una sola partida, redondeada a centavos). */
export function monthlyInterestCents(capitalCents: number, r: Rate, months = 1): number {
  const { num, den } = rateFraction(r);
  return Number(divHalfUp(BigInt(Math.round(capitalCents)) * num * BigInt(months), den));
}

/** Tramo de un periodo financiero: capital vigente durante `days` días financieros. */
export interface Tramo {
  capitalCents: number;
  days: number;
}

/**
 * Interés de un periodo dividido en tramos (base de 30 días):
 *   Σ capital_i × tasa mensual × días_i / 30, con un solo redondeo al final.
 */
export function tramosInterestCents(tramos: Tramo[], r: Rate): number {
  const { num, den } = rateFraction(r);
  let acc = BigInt(0);
  for (const t of tramos) acc += BigInt(Math.round(t.capitalCents)) * BigInt(Math.max(0, Math.round(t.days)));
  return Number(divHalfUp(acc * num, den * BigInt(FIN_MONTH_DAYS)));
}

/** Interés de cada tramo por separado (sólo para mostrarlo; la partida usa tramosInterestCents). */
export function tramoInterestCents(t: Tramo, r: Rate): number {
  return tramosInterestCents([t], r);
}

/**
 * Convierte texto con hasta 2 decimales a centavos sin punto flotante ("1,234.5" → 123450).
 * Devuelve null si el texto no es un importe válido o tiene más de dos decimales.
 */
export function parseCentsStrict(s: string): number | null {
  const clean = s.replace(/[\s,$]/g, "");
  const m = /^(\d+)(?:\.(\d{0,2}))?$/.exec(clean);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}

/** Verdadero si el número es un importe válido en centavos (entero, finito y no negativo). */
export const isCents = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 1e13;

/**
 * Plazo de un crédito de pagos fijos tal como lo calcula Access (consultas AnexarCapital1C y AnexarIntMesNC):
 *   NumPagos = Round(−Log(1 − Monto × Tasa / IntMesPagoFijo) / Log(1 + Tasa), 0)
 * Round de Access es bancario. Devuelve null si el pago fijo no cubre el interés del primer mes.
 */
export function accessFixedPaymentTerm(principalCents: number, r: Rate, paymentCents: number): number | null {
  const { num, den } = rateFraction(r);
  const m = Number(num) / Number(den);
  if (!(paymentCents > 0) || !(principalCents > 0)) return null;
  if (m === 0) return Math.ceil(principalCents / paymentCents);
  const ratio = 1 - (principalCents * m) / paymentCents;
  if (!(ratio > 0)) return null;
  const n = -Math.log(ratio) / Math.log(1 + m);
  const f = Math.floor(n);
  const diff = n - f;
  const rounded = Math.abs(diff - 0.5) < 1e-12 ? (f % 2 === 0 ? f : f + 1) : Math.round(n);
  return Math.max(1, rounded);
}
