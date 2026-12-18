import { addMonths, diffDays, nowStamp } from "./format";
import { accessFixedPaymentTerm, divHalfUp, FIN_MONTH_DAYS, monthlyInterestCents, rateFraction, tramoInterestCents, tramosInterestCents, type Tramo } from "./money";
import type { Collection, CompanyId, ConceptKind, Credit, Installment, InterestCalc, PlanMode, Rate } from "./types";

/**
 * Generador de planes de pago de créditos NUEVOS, con las reglas recuperadas de las consultas de Access
 * (APSARA.mdb y ASHIR.mdb, lectura en solo lectura; detalle en docs/REGLAS_FINANCIERAS_ACCESS.md):
 *
 *  - Intereses normales (capital_total): AnexarCapital + AnexarIntMesN1.
 *      CAPITAL = Monto en un solo pago a Fecha + Plazo meses; INT MES = Monto × Tasa en cada uno de los Plazo meses.
 *  - Saldos insolutos (saldos_insolutos): AnexarCapital1B + AnexarIntMesN1.
 *      CAPITAL = Monto / Plazo cada mes; INT MES = Monto × Tasa al generarse. El interés baja con el saldo porque
 *      cada pago de capital recalcula las partidas de interés no pagadas (ActIntMen1A, ver recalcCreditInterest).
 *  - Pagos fijos (pago_fijo): AnexarCapital1C + AnexarIntMesNC.
 *      Con el pago fijo contractual (IntMesPagoFijo = A): NumPagos = Round(−Log(1 − Monto×Tasa/A)/Log(1+Tasa), 0);
 *      la primera partida de capital es A − Monto×Tasa. El reparto de los periodos siguientes y el ajuste del último
 *      pago no están en las consultas recuperadas (Access los resuelve en código no exportable): el sistema aplica
 *      interés = saldo × tasa y capital = A − interés, y el último pago liquida el saldo. Pendiente de validar.
 *
 * Todo calendario nuevo nace «Pendiente de validar» (pendingCreditRules) hasta que alguien con permiso lo autorice.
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
  /** Factor definido por la empresa. null/undefined = no se calcula IVA. */
  vatPct?: number | null;
  /** Capital al vencimiento en saldos insolutos (Express: CAPITAL con NumPagos = 1). En intereses normales siempre lo es. */
  capitalAtMaturity?: boolean;
  /** Pago fijo contractual (IntMesPagoFijo). Si se indica, el plazo se calcula como en Access. */
  fixedPaymentCents?: number;
}): Installment[] {
  const { creditId, companyId, mode, principalCents: P, rate, startDate } = opts;
  let n = opts.term;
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
    // Reparto entero: las primeras partidas llevan el residuo de centavos (la suma es exacta).
    const base = Math.floor(c.cents / p);
    const rest = c.cents - base * p;
    for (let k = 1; k <= p; k++) rows.push(mk(k, p > 1 ? `${c.label} ${k}/${p}` : c.label, c.kind, dueOf(k), base + (k <= rest ? 1 : 0), `x${i}${k}`, true));
  });

  const interestOn = (capital: number) => monthlyInterestCents(capital, rate);

  if (mode === "pago_fijo") {
    let A = opts.fixedPaymentCents && opts.fixedPaymentCents > 0 ? opts.fixedPaymentCents : 0;
    if (A) n = accessFixedPaymentTerm(P, rate, A) ?? n;
    else A = annuityPaymentCents(P, rate, n);
    let balance = P;
    for (let k = 1; k <= n; k++) {
      const due = dueOf(k);
      const interest = interestOn(balance);
      const capital = k === n ? balance : Math.min(balance, Math.max(0, A - interest));
      rows.push(mk(k, `Interés ${k}/${n}`, "interes", due, interest, "i", true));
      rows.push(mk(k, `Capital ${k}/${n}`, "capital", due, capital, "c"));
      balance -= capital;
    }
    return rows;
  }

  const atMaturity = mode === "capital_total" || !!opts.capitalAtMaturity;
  const equalCap = Math.floor(P / n);
  let balance = P;
  for (let k = 1; k <= n; k++) {
    const due = dueOf(k);
    // AnexarIntMesN1: Monto × Tasa en todas las partidas al generarse (el recálculo por abonos lo ajusta después).
    rows.push(mk(k, `Interés ${k}/${n}`, "interes", due, interestOn(P), "i", true));
    if (atMaturity) {
      if (k === n) rows.push(mk(k, "Capital al vencimiento", "capital", due, P, "c"));
    } else {
      const capital = k === n ? balance : equalCap;
      rows.push(mk(k, `Capital ${k}/${n}`, "capital", due, capital, "c"));
      balance -= capital;
    }
  }
  return rows;
}

/** Pago constante de una anualidad (sólo cuando no se captura el pago fijo contractual). */
export function annuityPaymentCents(P: number, rate: Rate, n: number): number {
  const { num, den } = rateFraction(rate);
  const m = Number(num) / Number(den);
  if (n <= 0) return P;
  if (m === 0) return Math.ceil(P / n);
  return Math.round((P * m) / (1 - Math.pow(1 + m, -n)));
}

/* ====================================================================================
 * Recálculo de intereses por abonos a capital (prorrateo por tramos, base de 30 días)
 * ==================================================================================== */

/**
 * Regla de Access (consultas ActIntMen1A y ProrrateoIntereses), recuperada de las dos bases:
 *   Al registrar un pago a CAPITAL, cada partida «INT MES» SIN pagos y NO vencida a la fecha del cobro se recalcula:
 *     Importe = Saldo × Tasa + PagoUltimo × Tasa / 30 × días(Vencimiento − 1 mes → fecha del abono)
 *   que equivale a: saldo anterior × Tasa × d/30 + saldo nuevo × Tasa × (30 − d)/30,
 *   con d = días naturales transcurridos desde el inicio del periodo (Vencimiento − 1 mes) hasta el abono.
 *   Las partidas de periodos posteriores quedan en saldo vigente × Tasa.
 *
 * Generalización (reunión del 11/12/2026: varios abonos en el mismo mes): cada abono abre un tramo; los días de cada
 * tramo son los días naturales entre eventos y el último tramo completa 30 días. Con un solo abono el resultado es el
 * de Access. Access sólo consideraba el último abono (Last()), lo que cobraba de más con dos abonos en el mismo mes.
 *
 * Caso límite: si los días naturales hasta un abono exceden 30 (periodos de 31 días), Access produce un tramo final
 * negativo; aquí se limitan a 30 y la partida queda marcada `capped` para que la empresa confirme el criterio.
 */
export const INTEREST_RULE = "ActIntMen1A / ProrrateoIntereses (tramos, base 30 días)";

export interface CapitalEvent {
  date: string;
  cents: number;
  folio: string;
  order: number;
}

/** Abonos efectivos a capital de un crédito, en orden cronológico estable (fecha, folio, id). Excluye cancelados. */
export function capitalEvents(credit: Pick<Credit, "id">, installments: Installment[], collections: Collection[]): CapitalEvent[] {
  const capitalIds = new Set(installments.filter((r) => r.creditId === credit.id && r.kind === "capital").map((r) => r.id));
  const out: { date: string; cents: number; folio: string; id: string }[] = [];
  for (const c of collections) {
    if (c.creditId !== credit.id || c.status !== "Emitido") continue;
    const cents = c.allocations.filter((a) => capitalIds.has(a.installmentId)).reduce((x, a) => x + Math.max(0, a.toBalanceCents), 0);
    if (cents > 0) out.push({ date: c.paidAt, cents, folio: c.folio, id: c.id });
  }
  const num = (f: string) => Number((f.match(/(\d+)(?!.*\d)/) ?? ["", "0"])[1]);
  out.sort((a, b) => a.date.localeCompare(b.date) || num(a.folio) - num(b.folio) || a.id.localeCompare(b.id));
  return out.map((e, i) => ({ date: e.date, cents: e.cents, folio: e.folio, order: i }));
}

/** Interés de un periodo mensual [inicio, vencimiento] con el capital vigente en cada tramo. */
export function periodInterest(principalCents: number, events: CapitalEvent[], periodFrom: string, periodTo: string, rate: Rate): { cents: number; tramos: InterestCalc["tramos"]; capped: boolean } {
  let saldo = principalCents - events.filter((e) => e.date <= periodFrom).reduce((x, e) => x + e.cents, 0);
  const inside = events.filter((e) => e.date > periodFrom && e.date <= periodTo);
  const tramos: (Tramo & { from: string; to: string })[] = [];
  let cur = periodFrom;
  let used = 0;
  let capped = false;
  for (const e of inside) {
    let d = diffDays(e.date, cur);
    if (used + d > FIN_MONTH_DAYS) {
      d = FIN_MONTH_DAYS - used;
      capped = true;
    }
    if (d > 0) tramos.push({ from: cur, to: e.date, days: d, capitalCents: Math.max(0, saldo) });
    used += d;
    saldo -= e.cents;
    cur = e.date;
  }
  const last = FIN_MONTH_DAYS - used;
  if (last > 0) tramos.push({ from: cur, to: periodTo, days: last, capitalCents: Math.max(0, saldo) });
  const cents = tramosInterestCents(tramos, rate);
  return { cents, tramos: tramos.map((t) => ({ ...t, cents: tramoInterestCents(t, rate) })), capped };
}

/**
 * Recalcula las partidas de interés que corresponden después de un pago a capital (o de revertirlo).
 * `asOf` es la fecha del abono: sólo se tocan partidas de interés sin pagos con vencimiento en esa fecha o después
 * (las vencidas, pagadas o parcialmente pagadas conservan su importe: historial protegido).
 * Devuelve la lista completa (las partidas sin cambio conservan su referencia) y las modificadas.
 */
export function recalcCreditInterest(
  credit: Credit,
  installments: Installment[],
  collections: Collection[],
  opts: { asOf: string; eventFolio?: string; at?: string },
): { installments: Installment[]; changed: Installment[] } {
  if (credit.closedStatus) return { installments, changed: [] };
  const mine = installments.filter((r) => r.creditId === credit.id);
  const events = capitalEvents(credit, mine, collections);
  const changed: Installment[] = [];
  const next = installments.map((r) => {
    if (r.creditId !== credit.id || r.kind !== "interes" || r.expense) return r;
    if (r.paidCents > 0 || (r.vatPaidCents ?? 0) > 0 || r.lateFeePaidCents > 0) return r;
    if (r.dueDate < opts.asOf) return r;
    const from = addMonths(r.dueDate, -1);
    const calc = periodInterest(credit.principalCents, events, from, r.dueDate, credit.rate);
    if (calc.cents === r.originalCents && !r.interestCalc) return r;
    if (calc.cents === r.originalCents && r.interestCalc && JSON.stringify(r.interestCalc.tramos) === JSON.stringify(calc.tramos)) return r;
    const vatCents = r.vatCents && r.originalCents > 0 ? Math.round((calc.cents * r.vatCents) / r.originalCents) : r.vatCents;
    const interestCalc: InterestCalc = {
      rule: INTEREST_RULE,
      at: opts.at ?? nowStamp(),
      eventFolio: opts.eventFolio,
      previousCents: r.interestCalc?.previousCents ?? r.originalCents,
      periodFrom: from,
      periodTo: r.dueDate,
      ratePct: credit.rate.value,
      tramos: calc.tramos,
      capped: calc.capped || undefined,
    };
    const u: Installment = { ...r, originalCents: calc.cents, vatCents, interestCalc };
    changed.push(u);
    return u;
  });
  return { installments: changed.length ? next : installments, changed };
}

/* ====================================================================================
 * Edición de condiciones de un crédito existente (corrección de captura o modificación con fecha efectiva)
 * ==================================================================================== */

export type CreditTermsPatch = Partial<Pick<Credit, "principalCents" | "rate" | "lateRate" | "term" | "startDate" | "firstDueDate" | "mode" | "capitalAtMaturity" | "fixedPaymentCents">>;
export interface CreditTermsChange {
  id: string;
  concept: string;
  dueDate: string;
  beforeCents: number | null;
  afterCents: number | null;
}
export interface CreditTermsPlan {
  credit: Credit;
  installments: Installment[];
  changes: CreditTermsChange[];
  /** Se regeneró el calendario completo (crédito del sistema sin pagos). */
  regenerated: boolean;
  /** Sólo se corrigió el encabezado: el calendario histórico (Access o con pagos) se conserva. */
  headerOnly: string[];
  error?: string;
}

const sameRate = (a?: Rate, b?: Rate) => !!a && !!b && a.value === b.value && a.period === b.period;

/**
 * Plan de edición (función pura; la vista previa y la acción usan exactamente el mismo resultado):
 *  - Captura en crédito del sistema SIN pagos: el calendario de capital e interés se regenera con las condiciones
 *    corregidas (mismas reglas que el alta). Conceptos adicionales (GPS, gastos…) se conservan.
 *  - Crédito migrado de Access o con pagos: se corrige el encabezado (p. ej. un Plazo de Access que no coincide con
 *    el calendario histórico) SIN sustituir el calendario. Si cambia la tasa, las partidas de interés SIN pagos se
 *    ajustan proporcionalmente (interés = capital × tasa); los periodos con pagos quedan intactos.
 *  - Modificación financiera: sólo la tasa (ordinaria/moratoria) con fecha efectiva. El periodo que contiene la fecha
 *    se prorratea: días antes con la tasa anterior y el resto (hasta 30) con la nueva. Los cambios de capital se
 *    registran con sus movimientos (abono o incremento), nunca como corrección.
 */
export function planCreditTermsChange(
  credit: Credit,
  installments: Installment[],
  collections: Collection[],
  patch: CreditTermsPatch,
  opts: { kind: "captura" | "modificacion"; effectiveDate?: string; vatPct?: number | null; at: string; reason: string },
): CreditTermsPlan {
  const mine = installments.filter((r) => r.creditId === credit.id);
  const paid = (r: Installment) => r.paidCents > 0 || (r.vatPaidCents ?? 0) > 0 || r.lateFeePaidCents > 0;
  const hasPayments = mine.some(paid) || collections.some((c) => c.creditId === credit.id && c.status === "Emitido");
  const legacy = !credit.demo;
  const next: Credit = { ...credit, ...patch };
  if (next.mode !== "pago_fijo") delete next.fixedPaymentCents;
  const out: CreditTermsPlan = { credit: next, installments, changes: [], regenerated: false, headerOnly: [] };
  if (!(next.principalCents > 0) || !(next.term > 0) || !(next.rate.value >= 0)) return { ...out, error: "Capital y plazo deben ser mayores a cero." };
  if (opts.kind === "modificacion") {
    const bad = (["principalCents", "term", "startDate", "firstDueDate", "mode", "capitalAtMaturity", "fixedPaymentCents"] as const).filter((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(credit[k]));
    if (bad.length) return { ...out, error: "Una modificación con fecha efectiva sólo cambia tasas. El capital cambia con un abono o incremento registrado; plazo, fechas y modalidad se corrigen como captura." };
    if (!opts.effectiveDate) return { ...out, error: "Indica la fecha efectiva." };
  }
  const calcKeys = (["principalCents", "rate", "term", "startDate", "firstDueDate", "mode", "capitalAtMaturity", "fixedPaymentCents"] as const).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(credit[k]));
  if (!calcKeys.length) return out;

  if (opts.kind === "captura" && !hasPayments && !legacy) {
    if (next.mode === "pago_fijo" && next.fixedPaymentCents) {
      if (next.fixedPaymentCents <= monthlyInterestCents(next.principalCents, next.rate)) return { ...out, error: "El pago fijo no cubre el interés del primer mes." };
      const nPagos = accessFixedPaymentTerm(next.principalCents, next.rate, next.fixedPaymentCents);
      if (nPagos == null || nPagos > 600) return { ...out, error: "El pago fijo produce un plazo fuera de límites." };
    }
    const fresh = buildSchedule({
      creditId: credit.id,
      companyId: credit.companyId,
      mode: next.mode,
      principalCents: next.principalCents,
      term: next.term,
      rate: next.rate,
      startDate: next.startDate,
      firstDueDate: next.firstDueDate,
      vatPct: opts.vatPct,
      capitalAtMaturity: next.capitalAtMaturity && next.mode !== "pago_fijo",
      fixedPaymentCents: next.mode === "pago_fijo" ? next.fixedPaymentCents : undefined,
    }).filter((r) => r.kind === "capital" || r.kind === "interes");
    const caps = fresh.filter((r) => r.kind === "capital").length;
    if (next.mode === "pago_fijo" && next.fixedPaymentCents && caps) next.term = caps;
    next.dueDate = addMonths(next.startDate, next.term);
    const replaced = mine.filter((r) => (r.kind === "capital" || r.kind === "interes") && !r.expense);
    const gone = new Set(replaced.map((r) => r.id));
    const oldById = new Map(replaced.map((r) => [r.id, r]));
    const newIds = new Set(fresh.map((r) => r.id));
    for (const r of fresh) {
      const o = oldById.get(r.id);
      if (!o || o.originalCents !== r.originalCents || o.dueDate !== r.dueDate) out.changes.push({ id: r.id, concept: r.concept, dueDate: r.dueDate, beforeCents: o ? o.originalCents : null, afterCents: r.originalCents });
    }
    for (const o of replaced) if (!newIds.has(o.id)) out.changes.push({ id: o.id, concept: o.concept, dueDate: o.dueDate, beforeCents: o.originalCents, afterCents: null });
    return { ...out, credit: next, regenerated: true, installments: [...installments.filter((r) => !gone.has(r.id)), ...fresh] };
  }

  // Calendario histórico o con pagos: encabezado corregido; sólo la tasa ajusta partidas de interés sin pagos.
  out.headerOnly = calcKeys.filter((k) => k !== "rate");
  if (sameRate(credit.rate, next.rate)) return out;
  const o = rateFraction(credit.rate);
  const n = rateFraction(next.rate);
  if (o.num === BigInt(0)) return { ...out, error: "La tasa anterior es 0: no se puede ajustar proporcionalmente; corrige el calendario por captura sin pagos." };
  const eff = opts.kind === "modificacion" ? opts.effectiveDate! : "0000-01-01";
  const D = BigInt(FIN_MONTH_DAYS);
  const list = installments.map((r) => {
    if (r.creditId !== credit.id || r.kind !== "interes" || r.expense || paid(r) || r.dueDate <= eff) return r;
    const from = addMonths(r.dueDate, -1);
    const d = BigInt(eff <= from ? 0 : Math.min(FIN_MONTH_DAYS, Math.max(0, diffDays(eff, from))));
    // orig × [d/30 + (30−d)/30 × nueva/anterior], exacto con fracciones y un solo redondeo.
    const num = BigInt(r.originalCents) * (d * o.num * n.den + (D - d) * n.num * o.den);
    const cents = Number(divHalfUp(num, D * o.num * n.den));
    if (cents === r.originalCents) return r;
    const vatCents = r.vatCents && r.originalCents > 0 ? Math.round((cents * r.vatCents) / r.originalCents) : r.vatCents;
    out.changes.push({ id: r.id, concept: r.concept, dueDate: r.dueDate, beforeCents: r.originalCents, afterCents: cents });
    const interestCalc: InterestCalc = {
      rule: d > BigInt(0) ? `Cambio de tasa ${credit.rate.value}% → ${next.rate.value}% con prorrateo (${d} de 30 días con la tasa anterior)` : `Tasa corregida ${credit.rate.value}% → ${next.rate.value}%`,
      at: opts.at,
      eventFolio: opts.reason.slice(0, 60),
      previousCents: r.interestCalc?.previousCents ?? r.originalCents,
      periodFrom: from,
      periodTo: r.dueDate,
      ratePct: next.rate.value,
      tramos: [],
    };
    return { ...r, originalCents: cents, vatCents, interestCalc };
  });
  return { ...out, installments: list };
}

export const MODE_LABEL: Record<PlanMode, string> = {
  capital_total: "Intereses normales (capital al vencimiento)",
  saldos_insolutos: "Saldos insolutos",
  pago_fijo: "Pagos fijos",
};
export const MODE_SHORT: Record<PlanMode, string> = {
  capital_total: "Intereses normales",
  saldos_insolutos: "Saldos insolutos",
  pago_fijo: "Pagos fijos",
};

/** Descripción breve de cómo se calcula cada modalidad (se muestra al operador). */
export const MODE_RULE: Record<PlanMode, string> = {
  capital_total: "Capital en un solo pago al vencimiento. Interés mensual = capital vigente × tasa; un abono a capital reduce el interés por tramos de días (base 30).",
  saldos_insolutos: "Capital en partes iguales cada mes. Interés mensual = saldo de capital efectivamente vigente × tasa; se recalcula con cada pago o abono a capital (por tramos, base 30).",
  pago_fijo: "Pago mensual constante (capital + interés). Interés = saldo × tasa; capital = pago fijo − interés; el último pago liquida el saldo.",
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
 * Reglas de Access que el generador del sistema NO reproduce con certeza (ver docs/REGLAS_FINANCIERAS_ACCESS.md).
 * Un crédito o inversión nuevo nace «Pendiente de validar»: su calendario es una simulación hasta que un usuario
 * con permiso de autorizar lo revise. Los registros migrados de Access conservan sus importes y no se marcan.
 */
export function pendingCreditRules(mode: PlanMode, startDate: string, firstDueDate?: string, vat?: boolean): string[] {
  const out = [
    "Redondeo: el sistema redondea cada partida a centavos (mitad hacia arriba) con la tasa exacta; Access guarda 4 decimales con redondeo bancario y tasas en precisión simple. Diferencias posibles de 1 centavo: confirmar con la empresa.",
    "Moratorio: Access cobra una sola vez la tasa moratoria sobre el saldo vencido a partir del día 11 (DetalleSaldosX); el sistema sólo lo estima, no lo carga.",
  ];
  const sd = Number(startDate.slice(8, 10));
  const fd = firstDueDate ? Number(firstDueDate.slice(8, 10)) : sd;
  if (sd !== 1 || fd !== sd) out.unshift("Primer y último periodo: APSARA prorratea el interés del mes 0 (30 − día de otorgamiento) y del mes final (día de otorgamiento) y vence a fin de mes (AnexarIntMes0/AnexarIntMesF); ASHIR vence el mismo día del mes. El sistema genera periodos completos: confirmar cuál aplica.");
  if (mode === "pago_fijo") out.push("Pagos fijos: el plazo y la primera partida siguen AnexarCapital1C/AnexarIntMesNC; el reparto de los periodos siguientes, el ajuste del último pago, el efecto del IVA en el pago fijo y qué hacer ante un abono extraordinario (reducir plazo o pago) no están en las consultas recuperadas. Pendiente de los ejemplos de la empresa.");
  if (vat) out.push("IVA: el porcentaje es el factor configurado en el perfil de la empresa; confirmar su aplicación por concepto.");
  return out;
}

export function pendingInvestmentRules(frequency: string): string[] {
  const out = [
    `Rendimiento: interés simple mensual = capital vigente al inicio del mes × tasa mensual; el pago (${frequency.toLowerCase()}) agrupa los meses generados. Access prorrateaba por días el primer y último rendimiento (REND 0, AnexarIntMesN2A/N2C) cuando la fecha de primer pago difiere del día de apertura: confirmar si se conserva.`,
    "Movimientos a mitad de mes: los cambios de capital y de tasa se prorratean por tramos de días (capital × tasa × días / 30; Access ActRendMen2A/2B); plazo y frecuencia rigen desde el mes siguiente.",
    "IVA y retenciones del rendimiento: confirmar con la contadora si aplican y sobre qué base (también para reinversiones).",
  ];
  return out;
}
