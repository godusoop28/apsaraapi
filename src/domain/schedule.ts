import { addMonths, monthlyRate } from "./format";
import type { CompanyId, ConceptKind, Installment, PlanMode, Rate } from "./types";

/**
 * Generador ILUSTRATIVO de planes de pago.
 * NO replica las fórmulas de Access: produce tablas deterministas y coherentes
 * para mostrar la experiencia de usuario. Fórmulas pendientes de conciliación
 * (ver docs/reglas-financieras-pendientes.md).
 */
export interface ScheduleConcept {
  label: string;
  kind: ConceptKind;
  cents: number;
  payments?: number;
}

export function buildSchedule(opts: {
  creditId: string;
  companyId: CompanyId;
  mode: PlanMode;
  principalCents: number;
  term: number;
  rate: Rate;
  startDate: string;
  firstDueDate?: string;
  gps?: { label: string; cents: number };
  concepts?: ScheduleConcept[];
  /** Factor ilustrativo definido por el usuario. null/undefined = no se calcula IVA. */
  vatPct?: number | null;
  /** Capital al vencimiento (Express: CAPITAL con NumPagos = 1): un solo pago de capital en el último periodo. No aplica a pago fijo. */
  capitalAtMaturity?: boolean;
}): Installment[] {
  const { creditId, companyId, mode, principalCents: P, term: n, rate, startDate } = opts;
  const m = monthlyRate(rate);
  const first = opts.firstDueDate ?? addMonths(startDate, 1);
  const dueOf = (k: number) => addMonths(first, k - 1);
  const vat = (cents: number) => (opts.vatPct ? Math.round((cents * opts.vatPct) / 100) : 0);
  const rows: Installment[] = [];
  const mk = (k: number, concept: string, kind: ConceptKind, due: string, cents: number, suffix: string, withVat = false): Installment => {
    const original = Math.max(0, Math.round(cents));
    return {
      id: `${creditId}-${String(k).padStart(2, "0")}${suffix}`,
      creditId,
      companyId,
      docId: `${creditId.toUpperCase()}-${String(k).padStart(3, "0")}${suffix.toUpperCase()}`,
      n: k,
      concept,
      kind,
      dueDate: due,
      originalCents: original,
      paidCents: 0,
      lateFeeCents: 0,
      lateFeePaidCents: 0,
      vatCents: withVat ? vat(original) : 0,
      vatPaidCents: 0,
    };
  };

  if (opts.gps) rows.push(mk(0, opts.gps.label, "gps", first, opts.gps.cents, "g", true));
  (opts.concepts ?? []).forEach((c, i) => {
    const p = Math.max(1, c.payments ?? 1);
    for (let k = 1; k <= p; k++) rows.push(mk(k, p > 1 ? `${c.label} ${k}/${p}` : c.label, c.kind, dueOf(k), c.cents / p, `x${i}${k}`, true));
  });

  let balance = P;
  const atMaturity = !!opts.capitalAtMaturity && mode !== "pago_fijo";
  const equalCap = atMaturity ? 0 : Math.floor(P / n);
  const fixed = m === 0 ? P / n : (P * m) / (1 - Math.pow(1 + m, -n));
  for (let k = 1; k <= n; k++) {
    const due = dueOf(k);
    let interest: number;
    let capital: number;
    if (mode === "capital_total") {
      interest = P * m;
      capital = k === n ? balance : equalCap;
    } else if (mode === "saldos_insolutos") {
      interest = balance * m;
      capital = k === n ? balance : equalCap;
    } else {
      interest = balance * m;
      capital = k === n ? balance : Math.round(fixed - interest);
    }
    interest = Math.round(interest);
    rows.push(mk(k, `Interés ${k}/${n}`, "interes", due, interest, "i", true));
    if (!atMaturity || k === n) rows.push(mk(k, atMaturity ? "Capital al vencimiento" : `Capital ${k}/${n}`, "capital", due, capital, "c"));
    balance -= capital;
  }
  return rows;
}

export const MODE_LABEL: Record<PlanMode, string> = {
  capital_total: "Intereses normales (sobre capital original)",
  saldos_insolutos: "Saldos insolutos",
  pago_fijo: "Pagos fijos",
};
export const MODE_SHORT: Record<PlanMode, string> = {
  capital_total: "Intereses normales",
  saldos_insolutos: "Saldos insolutos",
  pago_fijo: "Pagos fijos",
};

export const KIND_LABEL: Record<ConceptKind, string> = {
  capital: "Capital",
  interes: "Interés ordinario",
  gps: "GPS",
  seguro: "Seguro",
  gastos: "Gastos",
  otro: "Otros conceptos",
};

/**
 * Reglas de Access que el generador del sistema NO reproduce con certeza (ver docs/AUDITORIA_FINAL_APSARA_ASHIR.md).
 * Un crédito o inversión nuevo nace «Pendiente de validar»: su calendario es una simulación hasta que un usuario
 * con permiso de autorizar lo revise. Los registros migrados de Access conservan sus importes y no se marcan.
 */
export function pendingCreditRules(mode: PlanMode, startDate: string, firstDueDate?: string, vat?: boolean): string[] {
  const out = [
    "Interés ordinario: el sistema calcula periodos completos sobre capital o saldo. Access recalcula los intereses no vencidos después de cada abono a capital (consultas ActIntMen1A/1B, ProrrateoIntereses).",
    "Moratorio: Access cobra una sola vez la tasa moratoria sobre el saldo vencido a partir del día 11 (DetalleSaldosX); el sistema sólo lo estima, no lo carga.",
  ];
  const sd = Number(startDate.slice(8, 10));
  const fd = firstDueDate ? Number(firstDueDate.slice(8, 10)) : sd;
  if (sd !== 1 || fd !== sd) out.unshift("Primer periodo: Access prorratea el interés del mes 0 por días (base 30) y lo vence a fin de mes (AnexarIntMes0); el sistema genera un periodo completo.");
  if (mode === "pago_fijo") out.push("Pagos fijos: ASHIR amortiza con la fórmula de AnexarCapital1B/1C y AnexarIntMesNC; confirmar redondeos y el último pago.");
  if (vat) out.push("IVA: el porcentaje es el factor configurado en el perfil de la empresa; confirmar su aplicación por concepto.");
  return out;
}

export function pendingInvestmentRules(frequency: string): string[] {
  return [
    `Rendimiento ${frequency.toLowerCase()}: Access calcula monto × tasa (× 2 si es bimestral), prorratea el primer rendimiento por días (REND 0) y el último (30M − k), y recalcula tras retiros de capital (ActRendMen2A/2B).`,
    "IVA y retenciones del rendimiento: confirmar con la contadora si aplican y sobre qué base.",
  ];
}
