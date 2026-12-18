/**
 * Cálculos financieros consolidados (dominio compartido: se ejecuta igual en el navegador y en la API).
 *
 * Principios:
 *  - Todos los importes en centavos enteros (sin punto flotante en sumas).
 *  - No se inventan reglas: sólo se usan las partidas, cobros y movimientos registrados.
 *  - Las reglas de Access que no se pudieron confirmar con los registros históricos
 *    (prorrateos, moratorio calculado) se presentan como ESTIMACIONES y no se suman al adeudo.
 */
import { addDays, CUTOFF, diffDays } from "./format";
import { balanceOf, collectionTotal, investmentSchedule, isVoid, lateOf, summarizeCredit, summarizeInvestment, vatOf, yieldPayments, type CreditSummary } from "./selectors";
import type {
  BankLine,
  Client,
  Collection,
  ConceptKind,
  Credit,
  DemoState,
  ExpenseStatus,
  Guarantee,
  Installment,
  Investment,
  ReconMatchType,
} from "./types";

/* ====================================================================================
 * Gastos y gestiones
 * ==================================================================================== */

/** Conceptos que se tratan como gastos o gestiones recuperables (no generan interés ni moratorio). */
export const EXPENSE_KINDS: ConceptKind[] = ["gastos", "gps", "seguro"];
export const isExpenseKind = (k: ConceptKind) => EXPENSE_KINDS.includes(k);
export const isCancelledExpense = (i: Installment) => !!i.expense?.cancelled;

export function expenseStatus(i: Installment): ExpenseStatus {
  if (i.expense?.cancelled) return "Cancelado";
  if (balanceOf(i) <= 0) return "Recuperado";
  return i.paidCents > 0 ? "Parcialmente recuperado" : "Pendiente";
}

export interface ExpenseRow {
  row: Installment;
  credit: Credit;
  client?: Client;
  folio: string;
  date: string;
  concept: string;
  description: string;
  original: number;
  recovered: number;
  pending: number;
  vatPending: number;
  status: ExpenseStatus;
  createdBy: string;
  origin: "access" | "sistema";
}

export function listExpenses(s: Pick<DemoState, "installments" | "credits" | "clients">, filter?: { clientId?: string; creditId?: string }): ExpenseRow[] {
  const credits = new Map(s.credits.map((c) => [c.id, c]));
  const clients = new Map(s.clients.map((c) => [c.id, c]));
  const out: ExpenseRow[] = [];
  for (const r of s.installments) {
    if (!isExpenseKind(r.kind)) continue;
    const credit = credits.get(r.creditId);
    if (!credit) continue;
    if (filter?.creditId && credit.id !== filter.creditId) continue;
    if (filter?.clientId && credit.clientId !== filter.clientId) continue;
    const st = expenseStatus(r);
    out.push({
      row: r,
      credit,
      client: clients.get(credit.clientId),
      folio: r.expense?.folio ?? r.docId ?? r.id,
      date: r.expense?.date ?? r.dueDate,
      concept: r.concept,
      description: r.expense?.description ?? "",
      original: r.originalCents,
      recovered: r.paidCents,
      pending: st === "Cancelado" ? 0 : balanceOf(r),
      vatPending: st === "Cancelado" ? 0 : vatOf(r),
      status: st,
      createdBy: r.expense?.createdBy ?? "Sistema Access",
      origin: r.expense?.origin ?? "access",
    });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || b.folio.localeCompare(a.folio));
}

export function expenseTotals(rows: ExpenseRow[]) {
  const live = rows.filter((r) => r.status !== "Cancelado");
  return {
    registered: live.reduce((x, r) => x + r.original, 0),
    recovered: live.reduce((x, r) => x + r.recovered, 0),
    pending: live.reduce((x, r) => x + r.pending, 0),
    pendingCount: live.filter((r) => r.pending > 0).length,
    cancelled: rows.length - live.length,
  };
}

/* ====================================================================================
 * Adeudo por crédito y consolidado por cliente
 * ==================================================================================== */

export interface Debt {
  /** Saldo insoluto de capital. */
  capital: number;
  /** Intereses ordinarios exigibles (vencidos a la fecha de corte y no pagados). */
  interest: number;
  /** Intereses ordinarios programados a futuro: NO forman parte del adeudo a la fecha. */
  interestFuture: number;
  /** Moratorios registrados pendientes. */
  late: number;
  /** Obsoleto: el moratorio calculado con la regla de Express ya se incluye en `late`. Se conserva en 0 por compatibilidad. */
  lateEstimated: number;
  /** Gastos y gestiones pendientes de recuperar. */
  expenses: number;
  /** Otros conceptos por clasificar (no son capital, interés ni gasto reconocido). */
  other: number;
  /** IVA trasladado pendiente sobre conceptos exigibles. */
  vat: number;
  /** Capital de partidas exigibles (vencimiento hasta hoy) no pagado; incluido en `capital`, no se suma dos veces. */
  capitalDue: number;
  /** Capital VENCIDO según la regla de la empresa (DetalleSaldosX: APSARA hoy > venc. + 10 días; ASHIR hoy > venc.). */
  capitalOverdue: number;
  /** Intereses VENCIDOS según la misma regla (subconjunto de `interest`). */
  interestOverdue: number;
  /** Adeudo vencido: capital vencido + intereses vencidos + moratorios + IVA/otros de partidas vencidas + gastos vencidos. */
  overdueTotal: number;
  total: number;
}

const zeroDebt = (): Debt => ({ capital: 0, interest: 0, interestFuture: 0, late: 0, lateEstimated: 0, expenses: 0, other: 0, vat: 0, capitalDue: 0, capitalOverdue: 0, interestOverdue: 0, overdueTotal: 0, total: 0 });

/** Días de gracia antes de considerar moratorio (consulta DetalleSaldosX: Vencimiento + 10, igual en APSARA y ASHIR). */
export const LATE_GRACE_DAYS = 10;
/** Saldo mínimo considerado pendiente en DetalleSaldosX (Importe − PagoSaldo ≥ 0.5). */
export const MIN_PENDING_CENTS = 50;
/**
 * Días tras el vencimiento para contar una partida en «Saldo vencido» (DetalleSaldosX.SaldoVenc):
 * APSARA usa Date() > Vencimiento + 10; ASHIR usa Date() > Vencimiento.
 */
export const OVERDUE_GRACE_DAYS: Record<string, number> = { apsara: 10, ashir: 0 };

/** Tasa moratoria (%) de una partida: la de la partida (DetalleDocumentos.IntMoratorio) o, en interés sin dato, la del crédito. */
export function lateRateOf(r: Installment, credit: Pick<Credit, "lateRate">): number {
  if (r.lateRatePct != null) return r.lateRatePct;
  if (r.kind !== "interes") return 0; // En Express CAPITAL, GPS y GTOS no tienen IntMoratorio.
  return credit.lateRate.period === "mensual" ? credit.lateRate.value : credit.lateRate.value / 12;
}

export interface LateFee {
  /** Moratorio vigente de la partida. */
  cents: number;
  /** registrado = SaldoMorat que quedó de un cobro anterior; calculado = saldo × tasa (regla de Express); ninguno. */
  source: "registrado" | "calculado" | "ninguno";
  ratePct: number;
  /** Días transcurridos desde el vencimiento. */
  days: number;
  /** Saldo de la partida sobre el que se calcula. */
  base: number;
}

/**
 * Moratorio de una partida según la consulta DetalleSaldosX de Express (APSARA.mdb y ASHIR.mdb):
 *   Morat = SaldoMorat del último cobro EMITIDO, si es > 0;
 *           si no, (Importe − PagoSaldo) × IntMoratorio cuando Date() > Vencimiento + 10 y el saldo es ≥ $0.50.
 * Es un cargo único sobre el saldo (no se acumula por día ni por mes). El SaldoMorat se representa con
 * lateFeeCents − lateFeePaidCents (moratorio asentado menos pagado).
 */
export function lateFeeDue(r: Installment, credit: Pick<Credit, "lateRate">, asOf: string = CUTOFF): LateFee {
  const ratePct = lateRateOf(r, credit);
  const days = Math.max(0, diffDays(asOf, r.dueDate));
  const pend = balanceOf(r);
  const reg = lateOf(r);
  if (reg > 0) return { cents: reg, source: "registrado", ratePct, days, base: pend };
  if (!isCancelledExpense(r) && pend >= MIN_PENDING_CENTS && days > LATE_GRACE_DAYS && ratePct > 0) return { cents: Math.round((pend * ratePct) / 100), source: "calculado", ratePct, days, base: pend };
  return { cents: 0, source: "ninguno", ratePct, days, base: pend };
}

/**
 * Posición del crédito según la consulta `ConCliente` de Access (sobre `DetalleSaldosX`):
 * - SaldoCapital = Σ CAPITAL (Importe − PagoSaldo)
 * - SaldoVenc    = Σ INT MES vencidos (ASHIR: Date() > Vencimiento; APSARA: Date() > Vencimiento + 10) con saldo ≥ $0.50
 * - Moratorios   = Σ INT MES: SaldoMorat si existe; si no, saldo × IntMoratorio cuando Date() > Vencimiento + 10 y saldo ≥ $0.50
 * - PagoPend     = SaldoVenc + Moratorios
 * - PagoLiquid   = SaldoCapital + SaldoVenc + Moratorios
 * - Aforo        = Σ valor de garantías ÷ PagoLiquid (consulta ConCliente1)
 * Los créditos CANCELADO no cuentan. Los moratorios (registrados + calculados con lateFeeDue) forman parte del pago, como en Express.
 */
export interface AccessPosition {
  saldoCapital: number;
  saldoVenc: number;
  moratoriosRegistrados: number;
  moratoriosCalculados: number;
  pagoPend: number;
  pagoLiquid: number;
}
export function accessPosition(summary: CreditSummary): AccessPosition {
  const p: AccessPosition = { saldoCapital: 0, saldoVenc: 0, moratoriosRegistrados: 0, moratoriosCalculados: 0, pagoPend: 0, pagoLiquid: 0 };
  if (summary.credit.closedStatus === "Cancelado") return p;
  const grace = OVERDUE_GRACE_DAYS[summary.credit.companyId] ?? 0;
  for (const r of summary.rows) {
    const bal = balanceOf(r);
    if (r.kind === "capital") p.saldoCapital += bal;
    else if (r.kind === "interes") {
      const pend = bal >= MIN_PENDING_CENTS ? bal : 0;
      if (pend && diffDays(CUTOFF, r.dueDate) > grace) p.saldoVenc += pend;
    }
    const lf = lateFeeDue(r, summary.credit);
    if (lf.source === "registrado") p.moratoriosRegistrados += lf.cents;
    else if (lf.source === "calculado") p.moratoriosCalculados += lf.cents;
  }
  const mor = p.moratoriosRegistrados + p.moratoriosCalculados;
  p.pagoPend = p.saldoVenc + mor;
  p.pagoLiquid = p.saldoCapital + p.saldoVenc + mor;
  return p;
}
/** Aforo de Access: valor de garantías ÷ PagoLiquid; null si no hay pago de liquidación. */
export const accessAforo = (guaranteeValue: number, pagoLiquid: number): number | null => (pagoLiquid > 0 ? guaranteeValue / pagoLiquid : null);

export function creditDebt(summary: CreditSummary): Debt {
  const d = zeroDebt();
  if (summary.credit.closedStatus) return d;
  const grace = OVERDUE_GRACE_DAYS[summary.credit.companyId] ?? 0;
  for (const r of summary.rows) {
    if (isCancelledExpense(r)) continue;
    const bal = balanceOf(r);
    // Exigible: vence hoy o antes. Vencido: pasó la tolerancia de la empresa. Futuro: vence después de hoy.
    const exigible = r.dueDate <= CUTOFF;
    const vencido = diffDays(CUTOFF, r.dueDate) > grace;
    const late = lateFeeDue(r, summary.credit).cents;
    const vat = r.kind !== "capital" && (exigible || isExpenseKind(r.kind)) ? vatOf(r) : 0;
    if (r.kind === "capital") {
      d.capital += bal;
      if (exigible) d.capitalDue += bal;
      if (vencido) d.capitalOverdue += bal;
    } else if (r.kind === "interes") {
      if (exigible) d.interest += bal;
      else d.interestFuture += bal;
      if (vencido) d.interestOverdue += bal;
    } else if (isExpenseKind(r.kind)) d.expenses += bal;
    else if (exigible) d.other += bal;
    d.late += late;
    d.vat += vat;
    if (vencido) d.overdueTotal += (r.kind === "capital" || r.kind === "interes" ? bal : isExpenseKind(r.kind) || exigible ? bal : 0) + vat;
    d.overdueTotal += late;
  }
  d.total = d.capital + d.interest + d.late + d.expenses + d.other + d.vat;
  return d;
}

export function addDebt(a: Debt, b: Debt): Debt {
  const o = zeroDebt();
  for (const k of Object.keys(o) as (keyof Debt)[]) o[k] = a[k] + b[k];
  return o;
}

export interface ClientCreditRow {
  summary: CreditSummary;
  debt: Debt;
  nextDue?: { date: string; amount: number };
  status: string;
}

export function clientFinancials(s: DemoState, clientId: string) {
  const credits = s.credits.filter((c) => c.clientId === clientId);
  const rows: ClientCreditRow[] = credits.map((c) => {
    const summary = summarizeCredit(c, s.installments);
    return { summary, debt: creditDebt(summary), nextDue: summary.nextDue, status: summary.credit.closedStatus ?? summary.status };
  });
  const total = rows.reduce((acc, r) => addDebt(acc, r.debt), zeroDebt());
  const active = rows.filter((r) => !r.summary.credit.closedStatus && r.summary.status !== "Liquidado");
  const creditIds = new Set(credits.map((c) => c.id));
  // Una garantía pertenece a un expediente: se listan una sola vez aunque el cliente tenga varios créditos.
  const seen = new Set<string>();
  const guarantees = s.guarantees.filter((g) => creditIds.has(g.creditId) && !seen.has(g.id) && seen.add(g.id));
  return { rows: rows.sort((a, b) => a.summary.credit.key.localeCompare(b.summary.credit.key, "es", { numeric: true })), total, activeCount: active.length, guarantees };
}

/* ====================================================================================
 * Estado de cuenta cronológico
 * ==================================================================================== */

export type StatementKind = "Otorgamiento" | "Interés ordinario" | "Moratorio" | "Gasto" | "Otro cargo" | "Pago" | "Pago histórico" | "Reversa" | "Cancelación de gasto";
export type StatementFilter = "todos" | "pagos" | "capital" | "intereses" | "gastos";

export interface StatementRow {
  key: string;
  date: string;
  order: number;
  kind: StatementKind;
  concept: string;
  reference?: string;
  href?: string;
  /** Cargo exigible (otorgamiento, interés vencido, gasto, moratorio). */
  charge: number;
  chargeVat: number;
  /** Total del pago (una sola fila por cobro: sus componentes no se duplican). */
  payment: number;
  toCapital: number;
  toInterest: number;
  toLate: number;
  toExpense: number;
  toVat: number;
  toOther: number;
  capitalBalance: number;
  interestBalance: number;
  expenseBalance: number;
  totalBalance: number;
  voided?: boolean;
  tags: StatementFilter[];
}

const KIND_ORDER: Record<StatementKind, number> = { Otorgamiento: 0, "Interés ordinario": 1, Gasto: 2, "Otro cargo": 2, Moratorio: 3, "Pago histórico": 4, Pago: 5, Reversa: 6, "Cancelación de gasto": 7 };

type Draft = Omit<StatementRow, "capitalBalance" | "interestBalance" | "expenseBalance" | "totalBalance" | "order" | "tags"> & { tiebreak: string };

const blank = { charge: 0, chargeVat: 0, payment: 0, toCapital: 0, toInterest: 0, toLate: 0, toExpense: 0, toVat: 0, toOther: 0 };

/**
 * Libro del crédito. Los saldos se calculan en orden cronológico ASCENDENTE (fecha efectiva y,
 * en la misma fecha, otorgamiento → cargos → pagos → reversas) y se devuelven en ese orden;
 * la pantalla los invierte sólo para mostrarlos (los saldos de cada fila no cambian).
 */
export function creditStatement(credit: Credit, installments: Installment[], collections: Collection[]): StatementRow[] {
  const rows = installments.filter((r) => r.creditId === credit.id);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const drafts: Draft[] = [];
  drafts.push({ ...blank, key: "otorgamiento", date: credit.startDate, kind: "Otorgamiento", concept: `Otorgamiento del crédito ${credit.key}`, reference: credit.key, charge: credit.principalCents, tiebreak: "0" });

  for (const r of rows) {
    if (r.kind === "capital") continue; // el capital se carga una sola vez en el otorgamiento
    if (r.kind === "interes") {
      if (r.dueDate > CUTOFF) continue; // intereses futuros no son exigibles
      drafts.push({ ...blank, key: `c-${r.id}`, date: r.dueDate, kind: "Interés ordinario", concept: /^int/i.test(r.concept) ? r.concept : `Interés ${r.concept}`, reference: r.docId, charge: r.originalCents, chargeVat: r.vatCents ?? 0, tiebreak: r.id });
    } else {
      const date = r.expense?.date ?? r.dueDate;
      if (date > CUTOFF) continue;
      const kind: StatementKind = isExpenseKind(r.kind) ? "Gasto" : "Otro cargo";
      drafts.push({ ...blank, key: `c-${r.id}`, date, kind, concept: r.expense?.description ? `${r.concept} · ${r.expense.description}` : r.concept, reference: r.expense?.folio ?? r.docId, charge: r.originalCents, chargeVat: r.vatCents ?? 0, tiebreak: r.id });
      if (r.expense?.cancelled) {
        drafts.push({ ...blank, key: `x-${r.id}`, date: r.expense.cancelled.at.slice(0, 10), kind: "Cancelación de gasto", concept: `Cancelación de ${r.concept}: ${r.expense.cancelled.reason}`, reference: r.expense.folio, charge: -(r.originalCents - r.paidCents), chargeVat: -((r.vatCents ?? 0) - (r.vatPaidCents ?? 0)), tiebreak: r.id });
      }
    }
  }

  const allocated = new Map<string, number>();
  for (const c of collections.filter((x) => x.creditId === credit.id && x.status !== "Borrador")) {
    const p = { ...blank };
    for (const a of c.allocations) {
      const k = a.kind ?? byId.get(a.installmentId)?.kind ?? "otro";
      if (k === "capital") p.toCapital += a.toBalanceCents;
      else if (k === "interes") p.toInterest += a.toBalanceCents;
      else if (isExpenseKind(k)) p.toExpense += a.toBalanceCents;
      else p.toOther += a.toBalanceCents;
      p.toLate += a.toLateFeeCents;
      p.toVat += a.toVatCents ?? 0;
      if (c.status !== "Cancelado") allocated.set(a.installmentId, (allocated.get(a.installmentId) ?? 0) + a.toBalanceCents);
    }
    for (const e of c.extras) {
      if (e.kind === "interes") p.toInterest += e.cents;
      else if (e.kind && isExpenseKind(e.kind)) p.toExpense += e.cents;
      else p.toOther += e.cents;
      p.toVat += e.vatCents ?? 0;
    }
    p.payment = collectionTotal(c);
    const tb = `${c.time ?? ""}-${c.folio}`;
    // El moratorio se carga en la fecha del cobro (así lo calculaba Access al cobrar).
    if (p.toLate) drafts.push({ ...blank, key: `m-${c.id}`, date: c.paidAt, kind: "Moratorio", concept: `Moratorio cobrado en ${c.folio}`, reference: c.folio, charge: p.toLate, tiebreak: tb, voided: c.status === "Cancelado" });
    // Los extras (cargos sueltos del catálogo de conceptos) se cargan y pagan en el mismo cobro.
    const extraCharge = c.extras.reduce((x, e) => x + e.cents, 0);
    if (extraCharge) drafts.push({ ...blank, key: `e-${c.id}`, date: c.paidAt, kind: "Gasto", concept: c.extras.map((e) => e.label).join(", "), reference: c.folio, charge: extraCharge, chargeVat: c.extras.reduce((x, e) => x + (e.vatCents ?? 0), 0), tiebreak: tb, voided: c.status === "Cancelado" });
    const label = [p.toInterest && "intereses", p.toCapital && "capital", p.toExpense && "gastos", p.toLate && "moratorio", p.toOther && "otros"].filter(Boolean).join(" + ");
    drafts.push({ ...p, key: `p-${c.id}`, date: c.paidAt, kind: "Pago", concept: `${c.movementType}${label ? ` · ${label}` : ""}`, reference: c.folio, href: `/cobranza/${c.id}`, tiebreak: tb, voided: c.status === "Cancelado" });
    if (c.status === "Revertido" && c.reversedAt) {
      drafts.push({ ...blank, key: `r-${c.id}`, date: c.reversedAt, kind: "Reversa", concept: `Reversa de ${c.folio}${c.reversalNote ? `: ${c.reversalNote}` : ""}`, reference: `${c.folio}-R`, href: `/cobranza/${c.id}`, payment: -p.payment, toCapital: -p.toCapital, toInterest: -p.toInterest, toLate: -p.toLate, toExpense: -p.toExpense, toVat: -p.toVat, toOther: -p.toOther, tiebreak: tb });
    }
  }

  // Pagos registrados en Access sin recibo vinculado (diferencia entre lo pagado y lo asignado por cobros).
  for (const r of rows) {
    const diff = r.paidCents - (allocated.get(r.id) ?? 0);
    if (diff <= 0) continue;
    const p = { ...blank, payment: diff };
    if (r.kind === "capital") p.toCapital = diff;
    else if (r.kind === "interes") p.toInterest = diff;
    else if (isExpenseKind(r.kind)) p.toExpense = diff;
    else p.toOther = diff;
    drafts.push({ ...p, key: `h-${r.id}`, date: r.paidAt ?? r.dueDate, kind: "Pago histórico", concept: `Pago registrado en Access · ${r.concept}`, reference: r.docId, tiebreak: r.id });
  }

  drafts.sort((a, b) => a.date.localeCompare(b.date) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.tiebreak.localeCompare(b.tiebreak));
  let cap = 0,
    int = 0,
    exp = 0,
    other = 0;
  return drafts.map((d, i) => {
    if (!d.voided) {
      if (d.kind === "Otorgamiento") cap += d.charge;
      else if (d.kind === "Interés ordinario" || d.kind === "Moratorio") int += d.charge + d.chargeVat;
      else if (d.kind === "Gasto" || d.kind === "Cancelación de gasto") exp += d.charge + d.chargeVat;
      else if (d.kind === "Otro cargo") other += d.charge + d.chargeVat;
      cap -= d.toCapital;
      int -= d.toInterest + d.toLate;
      exp -= d.toExpense;
      other -= d.toOther;
      // El IVA pagado se descuenta del concepto al que acompaña (interés si lo hay; si no, gasto).
      if (d.toVat) {
        if (d.toInterest || d.toLate) int -= d.toVat;
        else if (d.toExpense) exp -= d.toVat;
        else other -= d.toVat;
      }
    }
    const tags: StatementFilter[] = ["todos"];
    if (d.payment) tags.push("pagos");
    if (d.kind === "Otorgamiento" || d.toCapital) tags.push("capital");
    if (d.kind === "Interés ordinario" || d.kind === "Moratorio" || d.toInterest || d.toLate) tags.push("intereses");
    if (d.kind === "Gasto" || d.kind === "Cancelación de gasto" || d.toExpense) tags.push("gastos");
    const row: Omit<typeof d, "tiebreak"> & { tiebreak?: string } = { ...d };
    delete row.tiebreak;
    return { ...row, order: i, capitalBalance: cap, interestBalance: int, expenseBalance: exp, totalBalance: cap + int + exp + other, tags };
  });
}

/**
 * Aplica rango de fechas y tipo SIN alterar los saldos: el saldo inicial es el de la última fila
 * anterior al rango (los movimientos previos sí existieron).
 */
export function filterStatement(rows: StatementRow[], opts: { from?: string; to?: string; type?: StatementFilter }) {
  const from = opts.from || "0000-00-00";
  const to = opts.to || "9999-99-99";
  const before = rows.filter((r) => r.date < from);
  const last = before[before.length - 1];
  const opening = { capital: last?.capitalBalance ?? 0, interest: last?.interestBalance ?? 0, expense: last?.expenseBalance ?? 0, total: last?.totalBalance ?? 0 };
  const inRange = rows.filter((r) => r.date >= from && r.date <= to);
  const shown = inRange.filter((r) => !opts.type || opts.type === "todos" || r.tags.includes(opts.type));
  const lastIn = inRange[inRange.length - 1];
  const closing = lastIn ? { capital: lastIn.capitalBalance, interest: lastIn.interestBalance, expense: lastIn.expenseBalance, total: lastIn.totalBalance } : opening;
  const live = shown.filter((r) => !r.voided);
  const totals = {
    charges: live.reduce((x, r) => x + r.charge + r.chargeVat, 0),
    payments: live.reduce((x, r) => x + r.payment, 0),
    toCapital: live.reduce((x, r) => x + r.toCapital, 0),
    toInterest: live.reduce((x, r) => x + r.toInterest + r.toLate, 0),
    toExpense: live.reduce((x, r) => x + r.toExpense, 0),
    toVat: live.reduce((x, r) => x + r.toVat, 0),
  };
  return { opening, closing, rows: shown, totals };
}

/* ====================================================================================
 * Agenda consolidada de vencimientos (créditos e inversiones)
 * ==================================================================================== */

export type AgendaType = "credito-interes" | "credito-capital" | "credito-gasto" | "inversion-rendimiento" | "inversion-capital";
export type AgendaStatus = "Pendiente" | "Vencido" | "Liquidado";

export interface AgendaEvent {
  key: string;
  date: string;
  type: AgendaType;
  direction: "entrada" | "salida";
  party: string;
  sourceKey: string;
  sourceId: string;
  concept: string;
  /** Importe exigible de ESA obligación (no el saldo total del crédito o inversión). */
  amount: number;
  status: AgendaStatus;
  href: string;
  actionLabel: string;
}

export const AGENDA_LABEL: Record<AgendaType, string> = {
  "credito-interes": "Interés por cobrar",
  "credito-capital": "Capital por cobrar",
  "credito-gasto": "Gasto por recuperar",
  "inversion-rendimiento": "Rendimiento por pagar",
  "inversion-capital": "Capital de inversión por vencer",
};

export function agendaEvents(s: DemoState, from: string, to: string): AgendaEvent[] {
  const out: AgendaEvent[] = [];
  const clients = new Map(s.clients.map((c) => [c.id, c]));
  const credits = new Map(s.credits.map((c) => [c.id, c]));
  for (const r of s.installments) {
    if (r.dueDate < from || r.dueDate > to || isCancelledExpense(r)) continue;
    const cr = credits.get(r.creditId);
    if (!cr) continue;
    const pend = balanceOf(r) + vatOf(r) + lateOf(r);
    if (cr.closedStatus && pend > 0) continue; // crédito cerrado: no genera obligaciones pendientes
    const type: AgendaType = r.kind === "capital" ? "credito-capital" : r.kind === "interes" ? "credito-interes" : "credito-gasto";
    const paid = pend <= 0;
    out.push({
      key: `i-${r.id}`,
      date: r.dueDate,
      type,
      direction: "entrada",
      party: clients.get(cr.clientId)?.name ?? "—",
      sourceKey: cr.key,
      sourceId: cr.id,
      concept: r.concept,
      amount: paid ? r.originalCents + (r.vatCents ?? 0) : pend,
      status: paid ? "Liquidado" : r.dueDate < CUTOFF ? "Vencido" : "Pendiente",
      href: paid ? `/creditos/${cr.id}?tab=estado-cuenta` : `/cobranza/nuevo?credito=${cr.id}`,
      actionLabel: paid ? "Ver estado de cuenta" : "Registrar cobro",
    });
  }
  const investors = new Map(s.investors.map((v) => [v.id, v]));
  for (const inv of s.investments) {
    const sum = summarizeInvestment(inv, s.investmentMovements);
    const party = investors.get(inv.investorId)?.name ?? "—";
    // Un evento por FECHA EXIGIBLE de pago (agrupa los meses generados según la frecuencia), no por mes generado.
    for (const p of yieldPayments(investmentSchedule(inv, s.investmentMovements))) {
      if (p.date < from || p.date > to) continue;
      const paid = p.pending === 0;
      if (!paid && sum.status === "Liquidada") continue;
      const ns = p.rows.map((r) => r.n);
      out.push({
        key: `y-${inv.id}-${ns[0]}-${p.date}`,
        date: p.date,
        type: "inversion-rendimiento",
        direction: "salida",
        party,
        sourceKey: inv.key,
        sourceId: inv.id,
        concept: ns.length > 1 ? `Rendimientos ${ns[0]}–${ns[ns.length - 1]}` : `Rendimiento ${ns[0]}`,
        amount: paid ? p.amount : p.pending,
        status: paid ? "Liquidado" : p.date < CUTOFF ? "Vencido" : "Pendiente",
        href: paid ? `/inversiones/${inv.id}` : `/inversiones/pagos/nuevo?inversion=${inv.id}&venc=${p.date}`,
        actionLabel: paid ? "Ver inversión" : "Registrar pago",
      });
    }
    if (inv.dueDate >= from && inv.dueDate <= to) {
      const liquidated = sum.status === "Liquidada";
      out.push({
        key: `k-${inv.id}`,
        date: inv.dueDate,
        type: "inversion-capital",
        direction: "salida",
        party,
        sourceKey: inv.key,
        sourceId: inv.id,
        concept: "Vencimiento de capital",
        amount: liquidated ? sum.withdrawn || inv.principalCents : sum.capital,
        status: liquidated ? "Liquidado" : inv.dueDate < CUTOFF ? "Vencido" : "Pendiente",
        href: liquidated ? `/inversiones/${inv.id}` : `/inversiones/pagos/nuevo?inversion=${inv.id}`,
        actionLabel: liquidated ? "Ver inversión" : "Registrar devolución",
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type) || a.sourceKey.localeCompare(b.sourceKey, "es", { numeric: true }));
}

/** Resumen de entradas y salidas esperadas (no es disponibilidad bancaria). */
export function agendaTotals(events: AgendaEvent[]) {
  const live = events.filter((e) => e.status !== "Liquidado");
  return {
    toCollect: live.filter((e) => e.direction === "entrada").reduce((x, e) => x + e.amount, 0),
    toPay: live.filter((e) => e.direction === "salida").reduce((x, e) => x + e.amount, 0),
    overdue: live.filter((e) => e.status === "Vencido").length,
    count: live.length,
  };
}

/* ====================================================================================
 * Inversiones: obligaciones del periodo (capital y rendimientos por separado)
 * ==================================================================================== */

export function investmentObligations(s: DemoState, from: string, to: string) {
  const ev = agendaEvents({ ...s, installments: [] }, from, to).filter((e) => e.status !== "Liquidado");
  const capital = ev.filter((e) => e.type === "inversion-capital");
  const yields = ev.filter((e) => e.type === "inversion-rendimiento");
  return {
    capital,
    yields,
    capitalDue: capital.reduce((x, e) => x + e.amount, 0),
    yieldsDue: yields.reduce((x, e) => x + e.amount, 0),
    total: capital.reduce((x, e) => x + e.amount, 0) + yields.reduce((x, e) => x + e.amount, 0),
    capitalCount: new Set(capital.map((e) => e.sourceId)).size,
    yieldCount: yields.length,
  };
}

/** Etiqueta de tasa con su periodicidad (evita confundir tasa mensual con anual). */
export function investmentRates(invs: Investment[]): string {
  const set = new Set(invs.map((i) => `${i.rate.value.toLocaleString("es-MX", { maximumFractionDigits: 4 })}% ${i.rate.period}`));
  if (set.size === 0) return "—";
  if (set.size === 1) return [...set][0];
  return `${set.size} tasas distintas`;
}

/* ====================================================================================
 * Garantías: vigencia de seguros y GPS, y alertas
 * ==================================================================================== */

export const DEFAULT_ALERT_DAYS = [30, 15, 7, 1];
export type CoverageStatus = "Sin fecha" | "Vigente" | "Por vencer" | "Vence hoy" | "Vencido";

export function coverageStatus(expiresAt: string | undefined, thresholds = DEFAULT_ALERT_DAYS): CoverageStatus {
  if (!expiresAt) return "Sin fecha";
  const d = diffDays(expiresAt, CUTOFF);
  if (d < 0) return "Vencido";
  if (d === 0) return "Vence hoy";
  return d <= Math.max(...thresholds) ? "Por vencer" : "Vigente";
}

export interface GuaranteeAlert {
  key: string;
  companyId: Guarantee["companyId"];
  guaranteeId: string;
  guaranteeKey: string;
  guaranteeLabel: string;
  creditId: string;
  creditKey: string;
  client: string;
  kind: "seguro" | "gps";
  detail: string;
  expiresAt: string;
  days: number;
  stage: "proximo" | "hoy" | "vencido";
  threshold?: number;
}

/**
 * Alertas de vencimiento. La clave incluye la fecha y la etapa: si cambia la fecha se genera una
 * alerta nueva (la anterior desaparece) y no se repite la misma alerta dentro de una etapa.
 */
export function guaranteeAlerts(s: DemoState, thresholds = DEFAULT_ALERT_DAYS): GuaranteeAlert[] {
  const credits = new Map(s.credits.map((c) => [c.id, c]));
  const clients = new Map(s.clients.map((c) => [c.id, c]));
  const max = Math.max(...thresholds);
  const out: GuaranteeAlert[] = [];
  for (const g of s.guarantees) {
    if (g.status === "Liberada") continue;
    const cr = credits.get(g.creditId);
    if (!cr || cr.closedStatus) continue;
    const add = (kind: "seguro" | "gps", expiresAt: string | undefined, detail: string) => {
      if (!expiresAt) return;
      const days = diffDays(expiresAt, CUTOFF);
      if (days > max) return;
      const stage = days < 0 ? "vencido" : days === 0 ? "hoy" : "proximo";
      const threshold = stage === "proximo" ? [...thresholds].sort((a, b) => a - b).find((t) => days <= t) : undefined;
      out.push({
        key: `${g.id}|${kind}|${expiresAt}|${stage}${threshold ?? ""}`,
        companyId: g.companyId,
        guaranteeId: g.id,
        guaranteeKey: g.key,
        guaranteeLabel: g.description,
        creditId: cr.id,
        creditKey: cr.key,
        client: clients.get(cr.clientId)?.name ?? "—",
        kind,
        detail,
        expiresAt,
        days,
        stage,
        threshold,
      });
    };
    add("seguro", g.insurance?.expiresAt, [g.insurance?.insurer, g.insurance?.policy && `Póliza ${g.insurance.policy}`].filter(Boolean).join(" · "));
    add("gps", g.gps?.expiresAt, [g.gps?.provider, g.gps?.device].filter(Boolean).join(" · "));
  }
  return out.sort((a, b) => a.days - b.days);
}

/* ====================================================================================
 * Tesorería: actividad por cuenta y candidatos de conciliación
 * ==================================================================================== */

export interface AccountMovement {
  type: ReconMatchType;
  id: string;
  date: string;
  direction: "deposito" | "retiro";
  amountCents: number;
  reference: string;
  label: string;
  party: string;
  status: "Emitido" | "Cancelado";
}

/** Movimientos registrados en el sistema para una cuenta (sin duplicar una misma salida). */
export function accountMovements(s: DemoState, accountId: string): AccountMovement[] {
  const out: AccountMovement[] = [];
  const credits = new Map(s.credits.map((c) => [c.id, c]));
  const clients = new Map(s.clients.map((c) => [c.id, c]));
  const invs = new Map(s.investments.map((i) => [i.id, i]));
  const investors = new Map(s.investors.map((v) => [v.id, v]));
  // Las salidas de gastos recuperables pagadas por transferencia se registran como movimiento del libro
  // (ledger) vinculado al gasto: se cuentan una sola vez, por esa vía.
  for (const c of s.collections) {
    // Efectivo sin caja física (Express): el cobro se reparte entre las cuentas internas por concepto.
    const split = c.distribution?.length ? c.distribution.filter((d) => d.accountId === accountId).reduce((x, d) => x + d.cents, 0) : null;
    if (split === null ? c.accountId !== accountId : split <= 0) continue;
    const cr = credits.get(c.creditId);
    const parts = split === null ? "" : ` · ${[...new Set(c.distribution!.filter((d) => d.accountId === accountId).map((d) => d.part))].join(" + ")}`;
    out.push({ type: "collection", id: c.id, date: c.paidAt, direction: "deposito", amountCents: split ?? collectionTotal(c), reference: c.reference ?? c.folio, label: `${c.folio} · ${cr?.key ?? ""}${parts}`, party: clients.get(cr?.clientId ?? "")?.name ?? "", status: isVoid(c.status) ? "Cancelado" : "Emitido" });
  }
  for (const m of s.investmentMovements) {
    if (m.accountId !== accountId || m.type === "Reinversión") continue;
    const inv = invs.get(m.investmentId);
    out.push({ type: "investmentMovement", id: m.id, date: m.paidAt, direction: m.type === "Aportación" ? "deposito" : "retiro", amountCents: m.amountCents, reference: m.reference ?? m.folio, label: `${m.folio} · ${m.type} ${inv?.key ?? ""}`, party: investors.get(inv?.investorId ?? "")?.name ?? "", status: isVoid(m.status) ? "Cancelado" : "Emitido" });
  }
  for (const l of s.ledgerMovements ?? []) {
    if (l.accountId !== accountId) continue;
    out.push({ type: "ledger", id: l.id, date: l.date, direction: l.type, amountCents: l.amountCents, reference: l.reference, label: `${l.folio} · ${l.concept}`, party: l.party, status: l.status });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

export function accountBalance(s: DemoState, accountId: string, upTo = CUTOFF) {
  const acc = s.accounts.find((a) => a.id === accountId);
  let dep = 0,
    ret = 0;
  for (const m of accountMovements(s, accountId)) {
    if (m.status !== "Emitido" || m.date > upTo) continue;
    if (m.direction === "deposito") dep += m.amountCents;
    else ret += m.amountCents;
  }
  return { deposits: dep, withdrawals: ret, balance: (acc?.openingCents ?? 0) + dep - ret };
}

export interface MatchSuggestion {
  line: BankLine;
  candidates: (AccountMovement & { score: number; dateDiff: number })[];
  /** Sólo se sugiere si hay exactamente un candidato con el mejor puntaje (nunca se confirma solo). */
  suggestion?: AccountMovement & { score: number; dateDiff: number };
  ambiguous: boolean;
}

/**
 * Criterio inicial (propuesta técnica, ajustable al formato real del banco):
 * mismo importe exacto y misma dirección; ±5 días; la referencia coincidente suma puntaje.
 */
export function matchCandidates(s: DemoState, line: BankLine, taken: Set<string>, dayWindow = 5): MatchSuggestion {
  const amount = line.depositCents || line.withdrawalCents;
  const direction = line.depositCents ? "deposito" : "retiro";
  const ref = line.reference.trim().toLowerCase();
  const candidates = accountMovements(s, line.accountId)
    .filter((m) => m.status === "Emitido" && m.direction === direction && m.amountCents === amount && !taken.has(`${m.type}:${m.id}`))
    .map((m) => {
      const dateDiff = Math.abs(diffDays(m.date, line.date));
      let score = 50 - dateDiff * 8;
      if (ref && (m.reference.toLowerCase().includes(ref) || ref.includes(m.reference.toLowerCase()))) score += 40;
      return { ...m, score, dateDiff };
    })
    .filter((m) => m.dateDiff <= dayWindow)
    .sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const ambiguous = candidates.length > 1 && candidates[1].score === best.score;
  return { line, candidates, suggestion: best && !ambiguous ? best : undefined, ambiguous };
}

export function reconSummary(lines: BankLine[]) {
  const deposits = lines.reduce((x, l) => x + l.depositCents, 0);
  const withdrawals = lines.reduce((x, l) => x + l.withdrawalCents, 0);
  const reconciled = lines.filter((l) => l.status === "Conciliado").length;
  const difference = lines.filter((l) => l.status === "Diferencia detectada" && l.match).reduce((x, l) => x + ((l.depositCents || l.withdrawalCents) - (l.match?.amountCents ?? 0)), 0);
  return { count: lines.length, deposits, withdrawals, reconciled, pending: lines.length - reconciled, difference, progress: lines.length ? Math.round((reconciled / lines.length) * 100) : 0 };
}

/* ====================================================================================
 * Utilidades
 * ==================================================================================== */

export const monthRange = (iso: string) => {
  const [y, m] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${y}-${String(m).padStart(2, "0")}-01`, to: `${y}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}` };
};

export const nextMonthRange = (iso: string) => {
  const [y, m] = iso.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return monthRange(`${ny}-${String(nm).padStart(2, "0")}-01`);
};

export const inRange = (d: string, from?: string, to?: string) => (!from || d >= from) && (!to || d <= to);

export const todayRange = () => ({ from: CUTOFF, to: addDays(CUTOFF, 0) });
