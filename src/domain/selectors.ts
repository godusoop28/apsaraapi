import { addDays, addMonths, CUTOFF, diffDays } from "./format";
import { FIN_MONTH_DAYS, monthlyInterestCents, tramoInterestCents, tramosInterestCents } from "./money";
import type {
  CashMovement,
  Collection,
  CompanyContext,
  CompanyId,
  ConceptKind,
  ContextFilter,
  Credit,
  CreditStatus,
  DemoState,
  Installment,
  InstallmentStatus,
  Investment,
  InvestmentFrequency,
  InvestmentMovement,
  InvestmentTerms,
  MovementStatus,
} from "./types";

/* ---------- Alcance por empresa ---------- */
export const inScope = (ctx: CompanyContext, companyId: CompanyId) => ctx === "consolidado" || ctx === companyId;

/**
 * Devuelve una vista del estado limitada a la empresa activa.
 * Es la barrera que evita fugas de registros entre empresas en todas las pantallas.
 */
export function scopeState(s: DemoState, ctx: CompanyContext): DemoState {
  if (ctx === "consolidado") return s;
  const f = <T extends { companyId: string }>(xs: T[]) => xs.filter((x) => x.companyId === ctx);
  return {
    ...s,
    clients: f(s.clients),
    guarantors: f(s.guarantors),
    promoters: f(s.promoters),
    credits: f(s.credits),
    installments: f(s.installments),
    guarantees: f(s.guarantees),
    collections: f(s.collections),
    investors: f(s.investors),
    investments: f(s.investments),
    investmentMovements: f(s.investmentMovements),
    banks: f(s.banks),
    accounts: f(s.accounts),
    cashMovements: f(s.cashMovements),
    cashCuts: f(s.cashCuts),
    documents: f(s.documents),
    drafts: f(s.drafts),
    ledgerMovements: f(s.ledgerMovements ?? []),
    bankImports: f(s.bankImports ?? []),
    bankLines: f(s.bankLines ?? []),
    reconciliations: f(s.reconciliations ?? []),
    files: f(s.files ?? []),
    notificationReads: f(s.notificationReads ?? []),
    generatedDocs: f(s.generatedDocs ?? []),
    templates: (s.templates ?? []).filter((t) => t.companyId === "ambas" || t.companyId === ctx),
    audit: s.audit.filter((e) => e.companyId === ctx || e.companyId === "sistema"),
    cashOpeningCents: s.cashOpening[ctx],
  };
}

/** Estatus que NO deben sumarse en totales. */
export const isVoid = (st: MovementStatus) => st === "Cancelado" || st === "Revertido" || st === "Borrador";

/* ---------- Cuotas ---------- */
/** Saldo de una partida. Un gasto cancelado deja de ser exigible (el registro se conserva). */
export const balanceOf = (i: Installment) => (i.expense?.cancelled ? 0 : Math.max(0, i.originalCents - i.paidCents));
export const lateOf = (i: Installment) => Math.max(0, i.lateFeeCents - i.lateFeePaidCents);
export const vatOf = (i: Installment) => (i.expense?.cancelled ? 0 : Math.max(0, (i.vatCents ?? 0) - (i.vatPaidCents ?? 0)));
/** Todo lo pendiente de una partida: saldo + moratorio + IVA. */
export const pendingOf = (i: Installment) => balanceOf(i) + lateOf(i) + vatOf(i);

/**
 * Una partida sólo se considera pagada si NO conserva componentes pendientes
 * (saldo, moratorio ni IVA). Corrige el criterio anterior que ignoraba moratorios.
 */
export function installmentStatus(i: Installment): InstallmentStatus {
  const bal = balanceOf(i);
  const rest = lateOf(i) + vatOf(i);
  if (bal <= 0 && rest <= 0) return "Pagada";
  if (i.dueDate < CUTOFF) return "Vencida";
  if (i.paidCents > 0 || bal <= 0) return "Parcial";
  if (diffDays(i.dueDate, CUTOFF) <= 10) return "Próxima";
  return "Programada";
}

/** Filtro por forma de pago (independiente de la empresa). */
export function matchContext(ctx: ContextFilter, channel: "efectivo" | "transferencia") {
  return ctx === "todas" || ctx === channel;
}

export type KindTotals = Record<ConceptKind, number>;
const zeroKinds = (): KindTotals => ({ capital: 0, interes: 0, gps: 0, seguro: 0, gastos: 0, otro: 0 });

export interface CreditSummary {
  credit: Credit;
  rows: Installment[];
  status: CreditStatus;
  capitalBalance: number;
  capitalPaid: number;
  /** Sólo interés ordinario (ya no incluye GPS ni otros conceptos). */
  interestPaid: number;
  interestPending: number;
  interestOverdue: number;
  paidByKind: KindTotals;
  pendingByKind: KindTotals;
  otherPaid: number;
  otherPending: number;
  latePaid: number;
  vatPending: number;
  vatPaid: number;
  totalPaid: number;
  overdue: number;
  lateFee: number;
  pendingTotal: number;
  nextDue?: { date: string; amount: number };
  monthlyPayment: number;
  overdueDays: number;
}

/** Crédito cerrado en el sistema (pagado, cancelado o reestructurado): conserva lo pagado y no genera saldos pendientes. */
function closedSummary(credit: Credit, all: Installment[]): CreditSummary {
  const rows = all.filter((r) => r.creditId === credit.id).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.n - b.n);
  const paidByKind = zeroKinds();
  let latePaid = 0,
    vatPaid = 0;
  for (const r of rows) {
    paidByKind[r.kind] += r.paidCents;
    latePaid += r.lateFeePaidCents;
    vatPaid += r.vatPaidCents ?? 0;
  }
  const otherPaid = paidByKind.gps + paidByKind.seguro + paidByKind.gastos + paidByKind.otro;
  return {
    credit, rows, status: "Liquidado", capitalBalance: 0, capitalPaid: paidByKind.capital, interestPaid: paidByKind.interes, interestPending: 0, interestOverdue: 0,
    paidByKind, pendingByKind: zeroKinds(), otherPaid, otherPending: 0, latePaid, vatPending: 0, vatPaid,
    totalPaid: Object.values(paidByKind).reduce((x, v) => x + v, 0) + latePaid + vatPaid,
    overdue: 0, lateFee: 0, pendingTotal: 0, nextDue: undefined,
    monthlyPayment: rows.find((r) => r.kind === "interes")?.originalCents ?? 0, overdueDays: 0,
  };
}

export function summarizeCredit(credit: Credit, all: Installment[]): CreditSummary {
  if (credit.closedStatus) return closedSummary(credit, all);
  const rows = all.filter((r) => r.creditId === credit.id).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.n - b.n || a.kind.localeCompare(b.kind));
  const paidByKind = zeroKinds();
  const pendingByKind = zeroKinds();
  let latePaid = 0,
    overdue = 0,
    lateFee = 0,
    vatPending = 0,
    vatPaid = 0,
    interestOverdue = 0;
  let oldestOverdue: string | undefined;
  for (const r of rows) {
    const bal = balanceOf(r);
    paidByKind[r.kind] += r.paidCents;
    pendingByKind[r.kind] += bal;
    latePaid += r.lateFeePaidCents;
    lateFee += lateOf(r);
    vatPending += vatOf(r);
    vatPaid += r.vatPaidCents ?? 0;
    if (r.dueDate < CUTOFF && (bal > 0 || lateOf(r) > 0 || vatOf(r) > 0)) {
      overdue += bal;
      if (r.kind === "interes") interestOverdue += bal;
      if (bal > 0 && (!oldestOverdue || r.dueDate < oldestOverdue)) oldestOverdue = r.dueDate;
    }
  }
  const pendingTotal = Object.values(pendingByKind).reduce((x, v) => x + v, 0);
  const upcoming = rows.filter((r) => balanceOf(r) > 0 && r.dueDate >= CUTOFF);
  const nd = upcoming[0]?.dueDate;
  const nextDue = nd ? { date: nd, amount: upcoming.filter((r) => r.dueDate === nd).reduce((s, r) => s + balanceOf(r) + vatOf(r), 0) } : undefined;
  const status: CreditStatus = pendingTotal === 0 && lateFee === 0 && vatPending === 0 ? "Liquidado" : overdue > 0 || (lateFee > 0 && rows.some((r) => r.dueDate < CUTOFF && lateOf(r) > 0)) ? "En mora" : "Activo";
  const firstMonth = rows.filter((r) => r.n === 1 && (r.kind === "capital" || r.kind === "interes"));
  const monthlyPayment = credit.mode === "pago_fijo" ? firstMonth.reduce((s, r) => s + r.originalCents, 0) : rows.find((r) => r.kind === "interes")?.originalCents ?? 0;
  const otherPaid = paidByKind.gps + paidByKind.seguro + paidByKind.gastos + paidByKind.otro;
  const otherPending = pendingByKind.gps + pendingByKind.seguro + pendingByKind.gastos + pendingByKind.otro;
  return {
    credit,
    rows,
    status,
    capitalBalance: pendingByKind.capital,
    capitalPaid: paidByKind.capital,
    interestPaid: paidByKind.interes,
    interestPending: pendingByKind.interes,
    interestOverdue,
    paidByKind,
    pendingByKind,
    otherPaid,
    otherPending,
    latePaid,
    vatPending,
    vatPaid,
    totalPaid: Object.values(paidByKind).reduce((x, v) => x + v, 0) + latePaid + vatPaid,
    overdue,
    lateFee,
    pendingTotal,
    nextDue,
    monthlyPayment,
    overdueDays: oldestOverdue ? diffDays(CUTOFF, oldestOverdue) : 0,
  };
}

export function summarizeAll(s: DemoState): CreditSummary[] {
  return s.credits.map((c) => summarizeCredit(c, s.installments));
}

/* ---------- Cobros ---------- */
export const collectionTotal = (c: Collection) =>
  c.allocations.reduce((s, a) => s + a.toBalanceCents + a.toLateFeeCents + (a.toVatCents ?? 0), 0) + c.extras.reduce((s, e) => s + e.cents + (e.vatCents ?? 0), 0);
export const collectionToBalance = (c: Collection) => c.allocations.reduce((s, a) => s + a.toBalanceCents, 0);
export const collectionToLate = (c: Collection) => c.allocations.reduce((s, a) => s + a.toLateFeeCents, 0);
export const collectionToVat = (c: Collection) => c.allocations.reduce((s, a) => s + (a.toVatCents ?? 0), 0) + c.extras.reduce((s, e) => s + (e.vatCents ?? 0), 0);

/** Desglose explícito de un cobro: nunca agrupa GPS u otros conceptos como interés. */
export function collectionBreakdown(c: Collection, installments: Installment[]) {
  const kindOf = (id: string, fallback?: ConceptKind) => fallback ?? installments.find((r) => r.id === id)?.kind ?? "otro";
  const out = { capital: 0, interes: 0, moratorio: 0, otros: 0, iva: 0, total: 0 };
  for (const a of c.allocations) {
    const k = kindOf(a.installmentId, a.kind);
    if (k === "capital") out.capital += a.toBalanceCents;
    else if (k === "interes") out.interes += a.toBalanceCents;
    else out.otros += a.toBalanceCents;
    out.moratorio += a.toLateFeeCents;
    out.iva += a.toVatCents ?? 0;
  }
  for (const e of c.extras) {
    if (e.kind === "interes") out.interes += e.cents;
    else out.otros += e.cents;
    out.iva += e.vatCents ?? 0;
  }
  out.total = out.capital + out.interes + out.moratorio + out.otros + out.iva;
  return out;
}

/**
 * Saldo de capital del crédito antes y después de un cobro: saldo de capital vigente más el capital abonado por
 * los cobros válidos posteriores (orden: fecha de pago, registro, hora y folio). Funciona también con los créditos
 * migrados, cuyos pagos de Access no tienen cobro. Un cobro anulado o revertido no cambia el saldo.
 */
export function capitalBalanceAround(c: Collection, credit: Credit, installments: Installment[], collections: Collection[]) {
  const ord = (x: Collection) => `${x.paidAt}|${x.recordedAt}|${x.time ?? ""}|${x.folio}`;
  const later = collections.filter((x) => x.creditId === c.creditId && x.id !== c.id && !isVoid(x.status) && ord(x) > ord(c));
  const current = summarizeCredit(credit, installments).capitalBalance;
  const after = current + later.reduce((s, x) => s + collectionBreakdown(x, installments).capital, 0);
  const before = after + (isVoid(c.status) ? 0 : collectionBreakdown(c, installments).capital);
  return { before, after };
}

/* ---------- Inversiones ---------- */
/**
 * Motor de rendimientos (interés simple, confirmado en la reunión del 11/12/2026):
 *   rendimiento del mes k = capital vigente al INICIO del mes k × tasa mensual vigente al inicio del mes k.
 * - Se genera un rendimiento por mes, aunque el pago sea bimestral, semestral, anual o al vencimiento.
 * - Los rendimientos no generan rendimientos: el capital sólo cambia con aportaciones, retiros o reinversiones
 *   registradas expresamente (importe siempre positivo; la dirección la da el tipo de movimiento).
 * - Un movimiento de capital con fecha igual al inicio de un mes rige para ese mes; uno a mitad de mes se PRORRATEA
 *   por tramos (solicitado por el cliente, 12/2026; Access ActRendMen2A/2B): Σ capital del tramo × tasa × días / 30,
 *   con los días naturales entre movimientos y el último tramo completando 30 días (misma convención que créditos).
 *   Un cambio de TASA con fecha efectiva también abre un tramo dentro del mes.
 * - Cada movimiento rige desde su fecha efectiva real (una aportación recibida después de la apertura prorratea el
 *   primer mes). El calendario se genera completo aunque el capital al inicio de un mes sea $0; sólo se corta si un
 *   retiro dejó la inversión sin capital.
 * - Cada mes se agrupa en su fecha exigible de pago según la frecuencia vigente al iniciar el mes.
 * - Inversiones migradas: se conservan los importes de Access (inv.schedule); sólo los meses no pagados posteriores a
 *   un movimiento o cambio de condiciones registrado en el sistema se recalculan (capital × tasa × meses de la partida).
 */
export type YieldStatus = "Programado" | "Generado" | "Exigible" | "Vencido" | "Parcial" | "Liquidado";

export interface YieldRow {
  n: number;
  /** Inicio del mes y fecha en que se genera el rendimiento (fin del mes). */
  from: string;
  accrualDate: string;
  /** Fecha exigible de pago. Vacía si la frecuencia está «Por confirmar». */
  date: string;
  capital: number;
  ratePct: number;
  /** Meses que cubre la partida (1; 2 en partidas «REND BIM» migradas). */
  months: number;
  amount: number;
  paidCents: number;
  reinvestedCents: number;
  pending: number;
  status: YieldStatus;
  /** Llegó su fecha de pago con saldo (exigible) / la superó con saldo (vencido). */
  due: boolean;
  overdue: boolean;
  /** Último movimiento que la liquidó por completo (compatibilidad con vistas existentes). */
  paid?: InvestmentMovement;
  movementIds: string[];
  concept?: string;
  docId?: string;
  source: "access" | "sistema" | "recalculado";
  /** Plazo no divisible entre la frecuencia: el último pago se agrupa al vencimiento (pendiente de validar). */
  residual?: boolean;
  /** Desglose del prorrateo cuando hubo modificaciones de capital o tasa dentro del periodo. */
  tramos?: YieldTramo[];
}

export interface YieldTramo {
  from: string;
  to: string;
  days: number;
  capitalCents: number;
  ratePct: number;
  cents: number;
  /** Centavos de ajuste por redondeo asignados a este tramo para que el desglose sume el total. */
  rounding?: number;
  /** Movimiento o cambio que abre el tramo. */
  move?: { date: string; type: string; folio: string; beforeCents: number; afterCents: number };
}

export interface InvestmentSummary {
  investment: Investment;
  movements: InvestmentMovement[];
  contributed: number;
  withdrawn: number;
  reinvested: number;
  capital: number;
  yieldsPaid: number;
  withholdingPaid: number;
  /** Rendimientos EXIGIBLES (llegó su fecha de pago) pendientes. */
  yieldsPending: number;
  /** Rendimientos ya generados (mes cumplido) pendientes, exigibles o no. */
  yieldsAccrued: number;
  yieldsGenerated: number;
  /** Rendimiento mensual con el capital y la tasa vigentes. */
  monthlyYield: number;
  nextYield?: { date: string; amount: number };
  status: "Vigente" | "Vencida" | "Liquidada";
}

export const INVESTMENT_FREQUENCIES: InvestmentFrequency[] = ["Mensual", "Bimestral", "Trimestral", "Semestral", "Anual", "Al vencimiento", "Personalizada"];

/** Meses entre pagos. null = frecuencia por confirmar (no se generan fechas exigibles). */
export function frequencyStep(f: InvestmentFrequency, term: number, months?: number): number | null {
  switch (f) {
    case "Mensual":
      return 1;
    case "Bimestral":
      return 2;
    case "Trimestral":
      return 3;
    case "Semestral":
      return 6;
    case "Anual":
      return 12;
    case "Al vencimiento":
      return Math.max(1, term);
    case "Personalizada":
      return Math.min(12, Math.max(1, Math.round(months ?? 1)));
    default:
      return null;
  }
}

export function frequencyLabel(inv: Pick<Investment, "frequency" | "frequencyMonths" | "legacyFrequency">): string {
  if (inv.frequency === "Personalizada") return `Cada ${inv.frequencyMonths ?? 1} mes(es)`;
  if (inv.frequency === "Por confirmar") return `Por confirmar (Access: ${inv.legacyFrequency ?? "sin dato"})`;
  return inv.frequency;
}

/** Movimientos que cuentan (excluye cancelados, revertidos y borradores). */
const liveMoves = (invId: string, movs: InvestmentMovement[]) => movs.filter((m) => m.investmentId === invId && !isVoid(m.status));
/** +1 suma capital, −1 lo resta, 0 no lo afecta. */
export const capitalSign = (m: Pick<InvestmentMovement, "type">): number =>
  m.type === "Aportación" || m.type === "Reinversión" ? 1 : m.type === "Retiro de capital" || m.type === "Retiro total" ? -1 : 0;
/** Movimiento creado por la migración de Access (no dispara recálculos de su calendario histórico). */
export const isLegacyMove = (m: InvestmentMovement) => !!m.legacy || /-(ia|ip|ic)-\d+$/.test(m.id);

/** Movimientos de capital con su fecha efectiva real (la de recepción o salida del dinero), en orden estable. */
function capitalMovesOf(inv: Pick<Investment, "id" | "startDate">, movs: InvestmentMovement[]): (InvestmentMovement & { eff: string })[] {
  return liveMoves(inv.id, movs)
    .filter((m) => capitalSign(m) !== 0)
    .map((m) => ({ ...m, eff: m.paidAt }))
    .sort((a, b) => a.eff.localeCompare(b.eff) || a.id.localeCompare(b.id));
}

/**
 * Rendimiento de un mes [from, to) con prorrateo por tramos si el capital o la tasa cambian dentro del mes.
 * Sin cambios intermedios es exactamente capital × tasa (interés simple mensual).
 */
export function investmentPeriodYield(inv: Investment, movs: InvestmentMovement[], from: string, to: string): { capital: number; ratePct: number; cents: number; tramos?: YieldTramo[] } {
  const cm = capitalMovesOf(inv, movs);
  let saldo = cm.filter((m) => m.eff <= from).reduce((x, m) => x + capitalSign(m) * m.amountCents, 0);
  const capital = saldo;
  const rate0 = investmentTermsAt(inv, from).rate;
  type Ev = { date: string; kind: "cap"; m: InvestmentMovement } | { date: string; kind: "rate"; folio: string };
  const evs: Ev[] = [
    ...cm.filter((m) => m.eff > from && m.eff < to).map((m) => ({ date: m.eff, kind: "cap" as const, m })),
    ...(inv.conditions ?? []).filter((c) => c.next.rate && c.effectiveDate > from && c.effectiveDate < to).map((c) => ({ date: c.effectiveDate, kind: "rate" as const, folio: c.addendumId ?? c.id })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  if (!evs.length) return { capital, ratePct: rate0.value, cents: monthlyInterestCents(Math.max(0, saldo), rate0) };
  const tramos: YieldTramo[] = [];
  let cur = from;
  let used = 0;
  let rate = rate0;
  let move: YieldTramo["move"];
  // Un solo redondeo por tasa: se agrupan los tramos con la misma tasa (Σ capital × días) y se suman.
  const byRate = new Map<string, { rate: Investment["rate"]; t: { capitalCents: number; days: number }[] }>();
  const push = (end: string, d: number) => {
    if (d <= 0) return;
    const t = { capitalCents: Math.max(0, saldo), days: d };
    tramos.push({ from: cur, to: end, days: d, capitalCents: t.capitalCents, ratePct: rate.value, cents: tramoInterestCents(t, rate), move });
    const k = `${rate.value}|${rate.period}`;
    const g = byRate.get(k) ?? { rate, t: [] };
    g.t.push(t);
    byRate.set(k, g);
  };
  for (const e of evs) {
    const d = Math.min(Math.max(0, diffDays(e.date, cur)), FIN_MONTH_DAYS - used);
    push(e.date, d);
    used += d;
    if (e.kind === "cap") {
      const before = saldo;
      saldo += capitalSign(e.m) * e.m.amountCents;
      move = { date: e.date, type: e.m.type, folio: e.m.folio, beforeCents: before, afterCents: saldo };
    } else {
      rate = investmentTermsAt(inv, e.date).rate;
      move = { date: e.date, type: `Cambio de tasa a ${rate.value}%`, folio: e.folio, beforeCents: saldo, afterCents: saldo };
    }
    cur = e.date;
  }
  push(to, FIN_MONTH_DAYS - used);
  const cents = [...byRate.values()].reduce((x, g) => x + tramosInterestCents(g.t, g.rate), 0);
  // El total lleva un solo redondeo; el desglose se concilia asignando la diferencia de centavos al último tramo.
  const diff = cents - tramos.reduce((x, t) => x + t.cents, 0);
  if (diff && tramos.length) tramos[tramos.length - 1] = { ...tramos[tramos.length - 1], cents: tramos[tramos.length - 1].cents + diff, rounding: diff };
  return { capital, ratePct: rate0.value, cents, tramos };
}

/** Capital de la inversión con los movimientos cuya fecha efectiva es igual o anterior a `date`. */
export function investmentCapitalAt(invId: string, movs: InvestmentMovement[], date: string): number {
  return liveMoves(invId, movs)
    .filter((m) => m.paidAt <= date)
    .reduce((x, m) => x + capitalSign(m) * m.amountCents, 0);
}

/** Capital mínimo desde `date` en adelante (para impedir que un retiro deje capital negativo en cualquier fecha). */
export function investmentCapitalMinFrom(invId: string, movs: InvestmentMovement[], date: string): number {
  const live = liveMoves(invId, movs).filter((m) => capitalSign(m) !== 0);
  const dates = [...new Set([date, ...live.map((m) => m.paidAt).filter((d) => d >= date)])].sort();
  return Math.min(...dates.map((d) => investmentCapitalAt(invId, movs, d)));
}

/**
 * Condiciones vigentes en una fecha. Las originales se reconstruyen con el valor «anterior» de la primera modificación
 * de cada campo; luego se aplican, en orden, las modificaciones con fecha efectiva igual o anterior a `date`.
 */
export function investmentTermsAt(inv: Investment, date: string): InvestmentTerms & { anchor: string } {
  const conds = [...(inv.conditions ?? [])].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const firstPrev = <K extends keyof InvestmentTerms>(k: K): InvestmentTerms[K] | undefined => {
    const c = conds.find((x) => k in x.next);
    return c ? (c.previous[k] as InvestmentTerms[K]) : undefined;
  };
  const freqCond = conds.find((x) => "frequency" in x.next);
  const t: InvestmentTerms & { anchor: string } = {
    rate: firstPrev("rate") ?? inv.rate,
    term: firstPrev("term") ?? inv.term,
    dueDate: firstPrev("dueDate") ?? inv.dueDate,
    frequency: freqCond ? (freqCond.previous.frequency ?? inv.frequency) : inv.frequency,
    frequencyMonths: freqCond ? freqCond.previous.frequencyMonths : inv.frequencyMonths,
    anchor: inv.startDate,
  };
  for (const c of conds) {
    if (c.effectiveDate > date) break;
    if (c.next.rate) t.rate = c.next.rate;
    if (c.next.term != null) t.term = c.next.term;
    if (c.next.dueDate) t.dueDate = c.next.dueDate;
    if (c.next.frequency) {
      t.frequency = c.next.frequency;
      t.frequencyMonths = c.next.frequencyMonths;
      t.anchor = c.effectiveDate;
    }
  }
  return t;
}

/** Fecha de inicio del mes k de la inversión (k = 0 es la apertura). Siempre desde la fecha de apertura, sin arrastrar días. */
export const investmentMonth = (inv: Pick<Investment, "startDate">, k: number) => addMonths(inv.startDate, k);

/** Verdadero si la fecha coincide con el inicio de un mes de la inversión (aniversario mensual). */
export function isInvestmentBoundary(inv: Pick<Investment, "startDate">, date: string): boolean {
  for (let k = 0; k <= 600; k++) {
    const d = investmentMonth(inv, k);
    if (d === date) return true;
    if (d > date) return false;
  }
  return false;
}

/** Fecha exigible del mes k según la frecuencia vigente al iniciar el mes. */
function payDateOf(inv: Investment, k: number, T: number, terms: InvestmentTerms & { anchor: string }): { date: string; residual: boolean } {
  const step = frequencyStep(terms.frequency, T, terms.frequencyMonths);
  if (step == null) return { date: "", residual: false };
  if (terms.frequency === "Al vencimiento") return { date: investmentMonth(inv, T), residual: false };
  let anchorIdx = 0;
  while (anchorIdx < T && investmentMonth(inv, anchorIdx) < terms.anchor) anchorIdx++;
  const idx = anchorIdx + Math.ceil(Math.max(1, k - anchorIdx) / step) * step;
  return idx > T ? { date: investmentMonth(inv, T), residual: true } : { date: investmentMonth(inv, idx), residual: false };
}

/** Calendario de rendimientos mensuales con su fecha exigible, aplicaciones de pago/reinversión y estatus. */
export function investmentSchedule(inv: Investment, movs: InvestmentMovement[], asOf: string = CUTOFF): YieldRow[] {
  const live = liveMoves(inv.id, movs);
  const T = Math.max(1, inv.term);
  const rows: YieldRow[] = [];
  const blank = { paidCents: 0, reinvestedCents: 0, pending: 0, status: "Programado" as YieldStatus, due: false, overdue: false, movementIds: [] as string[] };
  // Movimientos de capital registrados en el sistema DESPUÉS de la apertura (la aportación inicial no cambia nada).
  const sysMoves = live.filter((m) => capitalSign(m) !== 0 && !isLegacyMove(m) && m.paidAt > inv.startDate);
  // Un movimiento o cambio de tasa a mitad de mes afecta ese mes (prorrateo por tramos).
  const changedSince = (to: string) => sysMoves.some((m) => m.paidAt < to) || (inv.conditions ?? []).some((c) => c.effectiveDate < to && ("rate" in c.next || "term" in c.next));
  /** Rendimiento de una partida de `months` meses que inicia en `from` (tramos concatenados). */
  const periodYield = (from: string, months: number) => {
    let cents = 0;
    let capital = 0;
    const tramos: YieldTramo[] = [];
    for (let i = 0; i < months; i++) {
      const p = investmentPeriodYield(inv, movs, addMonths(from, i), addMonths(from, i + 1));
      if (i === 0) capital = p.capital;
      cents += p.cents;
      if (p.tramos) tramos.push(...p.tramos);
    }
    return { capital, cents, tramos: tramos.length ? tramos : undefined };
  };
  const withdrawnBy = (date: string) => live.some((m) => capitalSign(m) < 0 && m.paidAt <= date);

  // Partidas de Access con pagos aplicados: su importe no se recalcula (no se alteran pagos realizados).
  const paidDocs = new Set(live.flatMap((m) => (m.type === "Rendimiento" || m.type === "Reinversión" ? (m.applications ?? []).map((a) => a.docId).filter(Boolean) : [])) as string[]);
  let nextK = 1;
  if (inv.schedule && inv.schedule.length) {
    const legacy = [...inv.schedule].sort((a, b) => a.date.localeCompare(b.date) || a.n - b.n);
    for (const r of legacy) {
      const months = /BIM/i.test(r.concept ?? "") ? 2 : 1;
      const from = addMonths(r.date, -months);
      const terms = investmentTermsAt(inv, from);
      const recalc = !r.frozen && !(r.docId && paidDocs.has(r.docId)) && changedSince(r.date);
      const py = recalc ? periodYield(from, months) : undefined;
      const capital = py ? Math.max(0, py.capital) : r.capital;
      const amount = py ? py.cents : r.amount;
      const date = r.payDate ?? (inv.frequency === "Por confirmar" ? "" : inv.frequency === "Al vencimiento" ? inv.dueDate : r.date);
      rows.push({ ...blank, n: rows.length + 1, from, accrualDate: r.date, date, capital, ratePct: terms.rate.value, months, amount, concept: r.concept, docId: r.docId, source: recalc ? "recalculado" : "access", tramos: py?.tramos, movementIds: [] });
    }
    // Plazo extendido en el sistema: los meses posteriores a la última partida de Access se generan con el motor.
    const lastAccrual = rows[rows.length - 1].accrualDate;
    nextK = 1;
    while (nextK <= T && investmentMonth(inv, nextK) <= lastAccrual) nextK++;
  }
  for (let k = nextK; k <= T; k++) {
    const from = investmentMonth(inv, k - 1);
    const to = investmentMonth(inv, k);
    const terms = investmentTermsAt(inv, from);
    const py = investmentPeriodYield(inv, movs, from, to);
    // Sólo se corta el calendario si un retiro dejó la inversión sin capital (no por un capital base mal registrado).
    if (k > 1 && py.capital <= 0 && !py.tramos && withdrawnBy(from)) break;
    const pay = payDateOf(inv, k, T, terms);
    rows.push({ ...blank, n: rows.length + 1, from, accrualDate: to, date: pay.date, capital: Math.max(0, py.capital), ratePct: terms.rate.value, months: 1, amount: py.cents, source: "sistema", residual: pay.residual || undefined, tramos: py.tramos, movementIds: [] });
  }

  // Aplicación de pagos y reinversiones (orden cronológico estable).
  const yieldMoves = live.filter((m) => m.type === "Rendimiento" || m.type === "Reinversión").sort((a, b) => a.paidAt.localeCompare(b.paidAt) || a.id.localeCompare(b.id));
  const lastMove = new Map<number, InvestmentMovement>();
  const apply = (r: YieldRow, cents: number, m: InvestmentMovement) => {
    const room = Math.max(0, r.amount - r.paidCents - r.reinvestedCents);
    const c = Math.min(room, Math.max(0, cents));
    if (c <= 0) return 0;
    if (m.type === "Reinversión") r.reinvestedCents += c;
    else r.paidCents += c;
    r.movementIds.push(m.id);
    lastMove.set(r.n, m);
    return c;
  };
  for (const m of yieldMoves) {
    if (m.applications?.length) {
      for (const a of m.applications) {
        const r = rows.find((x) => (a.docId && x.docId === a.docId) || (!a.docId && x.n === a.n));
        if (r) apply(r, a.cents, m);
      }
      continue;
    }
    // Movimientos anteriores a este cambio (sin aplicaciones): se aplican por importe, del mes más antiguo pendiente.
    let left = m.type === "Reinversión" ? m.amountCents : (m.grossCents ?? m.amountCents);
    for (const r of rows) {
      if (left <= 0) break;
      if (m.dueDate && !(r.date >= m.dueDate || r.accrualDate >= m.dueDate)) continue;
      left -= apply(r, left, m);
    }
  }
  for (const r of rows) {
    r.pending = Math.max(0, r.amount - r.paidCents - r.reinvestedCents);
    const generated = r.accrualDate <= asOf;
    r.due = r.pending > 0 && generated && !!r.date && r.date <= asOf;
    r.overdue = r.due && r.date < asOf;
    const settled = r.paidCents + r.reinvestedCents;
    // Una partida en $0 sin pagos no está «Liquidada»: no se pagó nada.
    const zero = r.amount === 0 && settled === 0;
    r.status = r.pending === 0 && !zero ? "Liquidado" : settled > 0 ? "Parcial" : !generated ? "Programado" : r.overdue ? "Vencido" : r.due ? "Exigible" : "Generado";
    if (r.pending === 0 && !zero) r.paid = lastMove.get(r.n);
  }
  return rows;
}

/**
 * Corrección de captura de condiciones (capital, tasa, plazo, fechas, frecuencia): NO es un movimiento de dinero.
 * - Las partidas ya pagadas o reinvertidas (y las anteriores a ellas) se conservan con su importe («congeladas»).
 * - Las demás se recalculan con las condiciones corregidas desde el inicio.
 * - Un calendario histórico de Access sin pagos se reemplaza por el recalculado; el original queda en supersededSchedules.
 * - El capital corregido ajusta el importe de la aportación inicial (corrección de captura, no incremento ni retiro).
 * Función pura: la usan la vista previa y la acción, así lo que se confirma es lo que se guarda.
 */
export function correctInvestmentCapture(
  inv: Investment,
  movs: InvestmentMovement[],
  patch: Partial<Pick<Investment, "principalCents" | "rate" | "term" | "startDate" | "firstPaymentDate" | "frequency" | "frequencyMonths">>,
  meta: { at: string; reason: string; keepOpeningDate?: boolean },
): { inv: Investment; movs: InvestmentMovement[]; frozen: number; openingId?: string } {
  const rows = investmentSchedule(inv, movs);
  let last = -1;
  rows.forEach((r, i) => {
    if (r.paidCents + r.reinvestedCents > 0) last = i;
  });
  const next: Investment = { ...inv, ...patch };
  next.dueDate = addMonths(next.startDate, next.term);
  if (last >= 0 || inv.schedule?.length) {
    const keep = rows.slice(0, last + 1).map((r) => ({ n: r.n, date: r.accrualDate, payDate: r.date || undefined, capital: r.capital, amount: r.amount, concept: r.concept ?? (r.months > 1 ? `REND BIM ${r.n}` : undefined), docId: r.docId, frozen: true }));
    next.schedule = keep.length ? keep : undefined;
    if (inv.schedule?.length) next.supersededSchedules = [...(inv.supersededSchedules ?? []), { at: meta.at, reason: meta.reason, rows: inv.schedule }];
  }
  let openingId: string | undefined;
  let outMovs = movs;
  const opening = liveMoves(inv.id, movs)
    .filter((m) => m.type === "Aportación")
    .sort((a, b) => a.paidAt.localeCompare(b.paidAt) || a.id.localeCompare(b.id))[0];
  if (opening) {
    let o = opening;
    if (patch.principalCents !== undefined && patch.principalCents !== inv.principalCents) {
      o = { ...o, amountCents: patch.principalCents, notes: `${o.notes ?? ""} · Importe corregido (captura): ${inv.principalCents / 100} → ${patch.principalCents / 100}`.trim() };
    }
    // La aportación registrada con la fecha de apertura la acompaña si la apertura se corrige (era la misma fecha
    // capturada). Si se recibió en otra fecha real, conserva su fecha y el primer mes se prorratea.
    if (patch.startDate && patch.startDate !== inv.startDate && opening.paidAt === inv.startDate && !meta.keepOpeningDate) {
      o = { ...o, paidAt: patch.startDate, notes: `${o.notes ?? ""} · Fecha corregida con la apertura: ${inv.startDate} → ${patch.startDate}`.trim() };
    }
    if (o !== opening) {
      openingId = opening.id;
      outMovs = movs.map((m) => (m.id === opening.id ? o : m));
    }
  }
  return { inv: next, movs: outMovs, frozen: last + 1, openingId };
}

/** Pagos agrupados por fecha exigible (un pago bimestral, semestral o al vencimiento agrupa varios meses). */
export interface YieldPayment {
  date: string;
  rows: YieldRow[];
  amount: number;
  paidCents: number;
  reinvestedCents: number;
  pending: number;
  /** Todos los meses del pago ya se generaron. */
  complete: boolean;
  status: "Liquidado" | "Vencido" | "Exigible" | "Pendiente" | "Programado";
}

export function yieldPayments(rows: YieldRow[], asOf: string = CUTOFF): YieldPayment[] {
  const map = new Map<string, YieldRow[]>();
  for (const r of rows) if (r.date) map.set(r.date, [...(map.get(r.date) ?? []), r]);
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, rs]) => {
      const pending = rs.reduce((x, r) => x + r.pending, 0);
      const complete = rs.every((r) => r.accrualDate <= asOf);
      const status: YieldPayment["status"] = pending === 0 ? "Liquidado" : date < asOf ? "Vencido" : date === asOf ? "Exigible" : complete ? "Pendiente" : "Programado";
      return { date, rows: rs, amount: rs.reduce((x, r) => x + r.amount, 0), paidCents: rs.reduce((x, r) => x + r.paidCents, 0), reinvestedCents: rs.reduce((x, r) => x + r.reinvestedCents, 0), pending, complete, status };
    });
}

export function summarizeInvestment(inv: Investment, movs: InvestmentMovement[]): InvestmentSummary {
  const mine = liveMoves(inv.id, movs).sort((a, b) => a.paidAt.localeCompare(b.paidAt) || a.id.localeCompare(b.id));
  const sumOf = (t: InvestmentMovement["type"][]) => mine.filter((m) => t.includes(m.type)).reduce((s, m) => s + m.amountCents, 0);
  const contributed = sumOf(["Aportación"]);
  const reinvested = sumOf(["Reinversión"]);
  const withdrawn = sumOf(["Retiro de capital", "Retiro total"]);
  const yields = mine.filter((m) => m.type === "Rendimiento");
  const yieldsPaid = yields.reduce((s, m) => s + (m.grossCents ?? m.amountCents), 0);
  const withholdingPaid = yields.reduce((s, m) => s + (m.withholdingCents ?? 0), 0);
  const capital = contributed + reinvested - withdrawn;
  const status = capital <= 0 || inv.legacyStatus === "PAGADO" ? "Liquidada" : inv.dueDate < CUTOFF ? "Vencida" : "Vigente";
  const rows = investmentSchedule(inv, movs);
  const live = status !== "Liquidada";
  // Próximo pago: la siguiente fecha exigible (hoy o futura) con saldo; las vencidas se ven en «pendientes».
  const next = live ? yieldPayments(rows).find((p) => p.pending > 0 && p.date >= CUTOFF) : undefined;
  return {
    investment: inv,
    movements: mine,
    contributed,
    withdrawn,
    reinvested,
    capital,
    yieldsPaid,
    withholdingPaid,
    yieldsPending: live ? rows.filter((r) => r.due).reduce((x, r) => x + r.pending, 0) : 0,
    yieldsAccrued: live ? rows.filter((r) => r.accrualDate <= CUTOFF).reduce((x, r) => x + r.pending, 0) : 0,
    yieldsGenerated: rows.filter((r) => r.accrualDate <= CUTOFF).reduce((x, r) => x + r.amount, 0),
    monthlyYield: live ? monthlyInterestCents(Math.max(0, capital), inv.rate) : 0,
    nextYield: next ? { date: next.date, amount: next.pending } : undefined,
    status,
  };
}

/** Historial cronológico de la inversión: apertura, movimientos, rendimientos generados y cambios de condiciones. */
export interface InvestmentHistoryRow {
  date: string;
  kind: "Apertura" | "Rendimiento generado" | "Aportación" | "Retiro" | "Pago de rendimientos" | "Reinversión" | "Cambio de condiciones" | "Otro";
  concept: string;
  /** Efecto en capital (+/−) y en rendimientos pendientes (+ genera, − liquida). */
  capitalDelta: number;
  yieldDelta: number;
  capitalAfter: number;
  yieldPendingAfter: number;
  ref?: string;
  status?: string;
}

export function investmentHistory(inv: Investment, movs: InvestmentMovement[], asOf: string = CUTOFF): InvestmentHistoryRow[] {
  const all = movs.filter((m) => m.investmentId === inv.id).sort((a, b) => a.paidAt.localeCompare(b.paidAt) || a.id.localeCompare(b.id));
  const rows = investmentSchedule(inv, movs, asOf);
  type Ev = Omit<InvestmentHistoryRow, "capitalAfter" | "yieldPendingAfter"> & { ord: number };
  const ev: Ev[] = [{ date: inv.startDate, kind: "Apertura", concept: `Apertura ${inv.key} · ${inv.rate.value}% ${inv.rate.period} · ${inv.term} meses`, capitalDelta: 0, yieldDelta: 0, ord: 0 }];
  for (const r of rows) if (r.accrualDate <= asOf) ev.push({ date: r.accrualDate, kind: "Rendimiento generado", concept: `${r.concept ?? `Rendimiento mes ${r.n}`} · capital ${(r.capital / 100).toFixed(2)} × ${r.ratePct}%${r.months > 1 ? ` × ${r.months}` : ""}`, capitalDelta: 0, yieldDelta: r.amount, ord: 1 });
  for (const m of all) {
    const voided = isVoid(m.status);
    const sign = capitalSign(m);
    const kind: InvestmentHistoryRow["kind"] = m.type === "Aportación" ? "Aportación" : m.type === "Reinversión" ? "Reinversión" : sign < 0 ? "Retiro" : m.type === "Rendimiento" ? "Pago de rendimientos" : "Otro";
    const ylds = m.type === "Rendimiento" ? -(m.grossCents ?? m.amountCents) : m.type === "Reinversión" ? -m.amountCents : 0;
    ev.push({ date: m.paidAt, kind, concept: `${m.type}${m.notes ? ` · ${m.notes}` : ""}${m.offPeriod ? " · a mitad de mes (prorrateo por días)" : ""}`, capitalDelta: voided ? 0 : sign * m.amountCents, yieldDelta: voided ? 0 : ylds, ref: m.folio, status: m.status, ord: 2 });
  }
  for (const c of inv.conditions ?? []) {
    const parts: string[] = [];
    if (c.next.rate) parts.push(`tasa ${c.previous.rate?.value ?? "—"}% → ${c.next.rate.value}% mensual`);
    if (c.next.term != null) parts.push(`plazo ${c.previous.term ?? "—"} → ${c.next.term} meses (vence ${c.next.dueDate ?? "—"})`);
    if (c.next.frequency) parts.push(`frecuencia ${c.previous.frequency ?? "—"} → ${c.next.frequency}${c.next.frequency === "Personalizada" ? ` (${c.next.frequencyMonths} meses)` : ""}`);
    ev.push({ date: c.effectiveDate, kind: "Cambio de condiciones", concept: `${parts.join("; ")} · ${c.reason}${c.reference ? ` · ref. ${c.reference}` : ""}`, capitalDelta: 0, yieldDelta: 0, ref: c.addendumId, ord: 3 });
  }
  ev.sort((a, b) => a.date.localeCompare(b.date) || a.ord - b.ord);
  let cap = 0;
  let y = 0;
  return ev.map((full) => {
    const { ord, ...e } = full;
    void ord;
    cap += e.capitalDelta;
    y += e.yieldDelta;
    return { ...e, capitalAfter: cap, yieldPendingAfter: Math.max(0, y) };
  });
}

/* ---------- Caja (sólo empresas con caja habilitada) ---------- */
export function cashBalanceAt(s: DemoState, date: string): number {
  return s.cashMovements.filter((c) => c.date <= date).reduce((b, c) => b + (c.direction === "entrada" ? c.amountCents : -c.amountCents), s.cashOpeningCents);
}

export function cashWithRunning(s: DemoState): (CashMovement & { after: number })[] {
  let bal = s.cashOpeningCents;
  return [...s.cashMovements]
    .sort((a, b) => (a.date + a.time + a.folio).localeCompare(b.date + b.time + b.folio))
    .map((c) => {
      bal += c.direction === "entrada" ? c.amountCents : -c.amountCents;
      return { ...c, after: bal };
    });
}

export function dayCashSummary(s: DemoState, date: string) {
  const opening = cashBalanceAt(s, addDays(date, -1));
  const day = s.cashMovements.filter((c) => c.date === date);
  const inC = day.filter((c) => c.direction === "entrada").reduce((x, c) => x + c.amountCents, 0);
  const outC = day.filter((c) => c.direction === "salida").reduce((x, c) => x + c.amountCents, 0);
  return { opening, inC, outC, expected: opening + inC - outC, rows: day };
}

/**
 * Resumen de caja de UNA empresa calculado con los datos del servidor (no con importes del navegador):
 * saldo inicial = saldo de apertura de la empresa + movimientos anteriores al día; esperado = inicial + entradas − salidas.
 */
export function companyCashDay(s: Pick<DemoState, "cashMovements" | "cashOpening">, cid: CompanyId, date: string) {
  const mine = s.cashMovements.filter((c) => c.companyId === cid);
  const sign = (c: CashMovement) => (c.direction === "entrada" ? c.amountCents : -c.amountCents);
  const opening = mine.filter((c) => c.date < date).reduce((b, c) => b + sign(c), s.cashOpening?.[cid] ?? 0);
  const day = mine.filter((c) => c.date === date);
  const inC = day.filter((c) => c.direction === "entrada").reduce((x, c) => x + c.amountCents, 0);
  const outC = day.filter((c) => c.direction === "salida").reduce((x, c) => x + c.amountCents, 0);
  return { opening, inC, outC, expected: opening + inC - outC, count: day.length };
}

/** Saldo de capital de la cartera al cierre de una fecha (para gráfica de evolución). */
export function portfolioAt(s: DemoState, date: string, ctx: ContextFilter): number {
  let total = 0;
  for (const c of s.credits) {
    if (!matchContext(ctx, c.channel) || c.startDate > date) continue;
    let bal = c.principalCents;
    for (const r of s.installments) {
      if (r.creditId !== c.id || r.kind !== "capital" || !r.paidAt || r.paidAt > date) continue;
      bal -= r.paidCents;
    }
    total += Math.max(0, bal);
  }
  return total;
}

/* ---------- Claves originales de Express ----------
 * En Express la clave operativa (Clientes.Clave, p. ej. P0063; Inversores.Clave, p. ej. INVF0020) pertenece a cada
 * EXPEDIENTE (crédito o inversión), no a la persona: una persona con varios créditos tiene varias claves. La persona
 * sólo tiene IdEntidad (sin clave). Por eso la clave de persona del sistema (AS-C0001…) es interna y se muestran
 * las claves de sus expedientes.
 */
const byKey = (a: string, b: string) => a.localeCompare(b, "es", { numeric: true });
export const expedienteKeys = (s: Pick<DemoState, "credits">, clientId: string) => s.credits.filter((c) => c.clientId === clientId).map((c) => c.key).sort(byKey);
export const investmentKeysOf = (s: Pick<DemoState, "investments">, investorId: string) => s.investments.filter((i) => i.investorId === investorId).map((i) => i.key).sort(byKey);
