import { addDays, CUTOFF, diffDays } from "./format";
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
  InvestmentMovement,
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

/* ---------- Inversiones ---------- */
export interface InvestmentSummary {
  investment: Investment;
  movements: InvestmentMovement[];
  contributed: number;
  withdrawn: number;
  capital: number;
  yieldsPaid: number;
  withholdingPaid: number;
  yieldsPending: number;
  nextYield?: { date: string; amount: number };
  status: "Vigente" | "Vencida" | "Liquidada";
}

export function summarizeInvestment(inv: Investment, movs: InvestmentMovement[]): InvestmentSummary {
  const mine = movs.filter((m) => m.investmentId === inv.id && !isVoid(m.status)).sort((a, b) => a.paidAt.localeCompare(b.paidAt));
  const contributed = mine.filter((m) => m.type === "Aportación").reduce((s, m) => s + m.amountCents, 0);
  const withdrawn = mine.filter((m) => m.type === "Retiro de capital" || m.type === "Retiro total").reduce((s, m) => s + m.amountCents, 0);
  const yields = mine.filter((m) => m.type === "Rendimiento");
  const yieldsPaid = yields.reduce((s, m) => s + (m.grossCents ?? m.amountCents), 0);
  const withholdingPaid = yields.reduce((s, m) => s + (m.withholdingCents ?? 0), 0);
  const capital = contributed - withdrawn;
  const step = freqStep(inv);
  const mr = inv.rate.period === "mensual" ? inv.rate.value / 100 : inv.rate.value / 1200;
  let next: string | undefined;
  let pendingCount = 0;
  const paidDates = new Set(yields.map((y) => y.dueDate ?? y.paidAt));
  for (let k = step; k <= inv.term; k += step) {
    const d = addMonthsLocal(inv.startDate, k);
    if (d <= CUTOFF && !paidDates.has(d)) pendingCount++;
    if (d > CUTOFF && !next) next = d;
  }
  const status = capital <= 0 || inv.legacyStatus === "PAGADO" ? "Liquidada" : inv.dueDate < CUTOFF ? "Vencida" : "Vigente";
  if (inv.schedule && inv.schedule.length) {
    const rows = investmentSchedule(inv, movs);
    const pending = status === "Liquidada" ? [] : rows.filter((r) => !r.paid && r.date <= CUTOFF);
    const nx = status === "Liquidada" ? undefined : rows.find((r) => !r.paid && r.date > CUTOFF);
    return {
      investment: inv, movements: mine, contributed, withdrawn, capital, yieldsPaid, withholdingPaid,
      yieldsPending: pending.reduce((x, r) => x + r.amount, 0),
      nextYield: nx ? { date: nx.date, amount: nx.amount } : undefined,
      status,
    };
  }
  return {
    investment: inv,
    movements: mine,
    contributed,
    withdrawn,
    capital,
    yieldsPaid,
    withholdingPaid,
    yieldsPending: capital > 0 ? Math.round(capital * mr * step) * pendingCount : 0,
    nextYield: next && capital > 0 ? { date: next, amount: Math.round(capital * mr * step) } : undefined,
    status,
  };
}

function freqStep(inv: Investment) {
  return inv.frequency === "Mensual" ? 1 : inv.frequency === "Bimestral" ? 2 : inv.frequency === "Trimestral" ? 3 : Math.max(1, inv.term);
}

type ScheduleRow = { n: number; date: string; capital: number; amount: number; paid?: InvestmentMovement; status: "Pagada" | "Vencida" | "Próxima" | "Programada" };

/** Calendario de rendimientos: usa el registrado en el sistema (Access) y, si no existe, lo calcula. */
export function investmentSchedule(inv: Investment, movs: InvestmentMovement[]): ScheduleRow[] {
  if (inv.schedule && inv.schedule.length) {
    const mine = movs.filter((m) => m.investmentId === inv.id && !isVoid(m.status) && m.type === "Rendimiento");
    const used = new Set<string>();
    return inv.schedule.map((r) => {
      const paid = mine.find((m) => !used.has(m.id) && (m.dueDate ?? m.paidAt) === r.date);
      if (paid) used.add(paid.id);
      const st = paid ? "Pagada" : r.date < CUTOFF ? "Vencida" : diffDays(r.date, CUTOFF) <= 10 ? "Próxima" : "Programada";
      return { n: r.n, date: r.date, capital: r.capital, amount: r.amount, paid, status: st as ScheduleRow["status"] };
    });
  }
  const step = freqStep(inv);
  const mr = inv.rate.period === "mensual" ? inv.rate.value / 100 : inv.rate.value / 1200;
  const mine = movs.filter((m) => m.investmentId === inv.id && !isVoid(m.status));
  const rows: { n: number; date: string; capital: number; amount: number; paid?: InvestmentMovement; status: "Pagada" | "Vencida" | "Próxima" | "Programada" }[] = [];
  let n = 0;
  for (let k = step; k <= inv.term; k += step) {
    n++;
    const d = addMonthsLocal(inv.startDate, k);
    const capital = mine.filter((m) => m.paidAt <= d).reduce((s, m) => s + (m.type === "Aportación" ? m.amountCents : m.type.startsWith("Retiro") ? -m.amountCents : 0), 0);
    const paid = mine.find((m) => m.type === "Rendimiento" && (m.dueDate ?? m.paidAt) === d);
    const amount = paid ? paid.grossCents ?? paid.amountCents : Math.round(Math.max(0, capital) * mr * step);
    rows.push({ n, date: d, capital, amount, paid, status: paid ? "Pagada" : d < CUTOFF ? "Vencida" : diffDays(d, CUTOFF) <= 10 ? "Próxima" : "Programada" });
  }
  return rows;
}

function addMonthsLocal(iso: string, n: number) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  const ny = Math.floor(t / 12);
  const nm = (t % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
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
