/**
 * Correcciones solicitadas por el cliente (12/2026): calendario completo de rendimientos, prorrateo por modificaciones
 * de capital, próximo pago, corrección de captura / modificación financiera y desglose del adeudo vencido.
 * Datos FICTICIOS (sin nombres ni claves reales). Ejecutar: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeActions } from "../src/domain/actions";
import { COMPANIES } from "../src/domain/config";
import { creditDebt } from "../src/domain/finance";
import { buildSchedule, planCreditTermsChange } from "../src/domain/schedule";
import { investmentSchedule, summarizeCredit, summarizeInvestment, yieldPayments } from "../src/domain/selectors";
import type { Credit, DemoState, Installment, Investment, InvestmentMovement } from "../src/domain/types";

const PESOS = (n: number) => Math.round(n * 100);
const R125 = { value: 1.25, period: "mensual" as const };
const FAR = "2030-01-01";

function investment(over: Partial<Investment> = {}): Investment {
  const term = over.term ?? 6;
  const start = over.startDate ?? "2025-01-01";
  const [y, m] = start.split("-").map(Number);
  const t = y * 12 + (m - 1) + term;
  return {
    id: "in1", companyId: "ashir", key: "I0043", investorId: "iv1", investmentType: "Inversión a plazo", principalCents: PESOS(750_000), channel: "transferencia",
    startDate: start, dueDate: `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}-${start.slice(8)}`, term, rate: R125, frequency: "Mensual", notes: "", ...over,
  } as Investment;
}
const mov = (id: string, type: InvestmentMovement["type"], paidAt: string, amountCents: number, over: Partial<InvestmentMovement> = {}): InvestmentMovement =>
  ({ id, companyId: "ashir", folio: `MI-${id}`, investmentId: "in1", type, recordedAt: paidAt, paidAt, amountCents, method: "transferencia", accountId: "ac1", status: "Emitido", notes: "", ...over }) as InvestmentMovement;

function state(invs: Investment[], movs: InvestmentMovement[], credits: Credit[] = [], installments: Installment[] = []): DemoState {
  const z = { collection: 0, cash: 0, invMov: 0, credit: 0, client: 0, investor: 0, investment: 0, guarantee: 0 };
  return {
    version: 1, companies: COMPANIES, clients: [{ id: "cl1", companyId: "ashir", name: "Cliente Ficticio", key: "C1", documents: [] }], guarantors: [], promoters: [], credits,
    installments, guarantees: [], collections: [], investors: [{ id: "iv1", companyId: "ashir", key: "X1", name: "Persona Ficticia", beneficiaries: [], documents: [] }], investments: invs, investmentMovements: movs, banks: [],
    accounts: [{ id: "ac1", companyId: "ashir", bankId: "b1", alias: "Inversiones", masked: "0000", holder: "", partida: "", openingCents: 0, status: "Activa" }],
    cashMovements: [], cashOpening: { apsara: 0, ashir: 0 }, cashOpeningCents: 0, cashCuts: [], documents: [], audit: [], users: [], permissions: {}, catalogs: {}, drafts: [],
    seq: { apsara: { ...z }, ashir: { ...z }, audit: 0, ids: 0 }, ledgerMovements: [], bankImports: [], bankLines: [], reconciliations: [], files: [], notificationReads: [], generatedDocs: [], templates: [],
  } as unknown as DemoState;
}
function harness(s0: DemoState) {
  let s = s0;
  const a = makeActions((fn) => { s = fn(s); }, () => "ashir", () => "Prueba", () => "u1");
  return { a, get: () => s };
}

/* ------------------------------ Calendario completo ------------------------------ */

test("1 · inversión mensual de 6 pagos: aparecen los 6 rendimientos desde el inicio ($9,375 c/u)", () => {
  const inv = investment();
  const rows = investmentSchedule(inv, [mov("m0", "Aportación", inv.startDate, inv.principalCents)], "2025-01-01");
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => r.amount === PESOS(9_375) && r.capital === PESOS(750_000)));
  assert.ok(rows.every((r) => r.status === "Programado"), "futuros: programados, no exigibles");
});

test("2 · inversión mensual de 12 pagos: 12 rendimientos", () => {
  const inv = investment({ term: 12 });
  assert.equal(investmentSchedule(inv, [mov("m0", "Aportación", inv.startDate, inv.principalCents)]).length, 12);
});

test("3 · inversión bimestral (12 meses): 6 pagos bimestrales de $18,750, tasa mensual sin cambiar", () => {
  const inv = investment({ term: 12, frequency: "Bimestral" });
  const pays = yieldPayments(investmentSchedule(inv, [mov("m0", "Aportación", inv.startDate, inv.principalCents)], "2025-01-01"), "2025-01-01");
  assert.equal(pays.length, 6);
  assert.ok(pays.every((p) => p.amount === PESOS(18_750) && p.rows.length === 2));
});

test("4 · causa raíz: aportación con fecha posterior a la apertura ya no corta el calendario ni lo marca «Liquidado»", () => {
  // Dinero recibido realmente el 16/ene (contrato 1/ene): se respeta la fecha real y el primer mes se prorratea.
  const inv = investment({ startDate: "2025-01-01" });
  const movs = [mov("m0", "Aportación", "2025-01-16", inv.principalCents)];
  const rows = investmentSchedule(inv, movs, "2025-01-01");
  assert.equal(rows.length, 6);
  assert.equal(rows[0].amount, PESOS(4_687.5)); // 15 días con $0 + 15 días con $750,000
  assert.notEqual(rows[0].status, "Liquidado");
  assert.ok(rows.slice(1).every((r) => r.amount === PESOS(9_375)));
});

test("4b · corregir la apertura (captura) mueve la aportación registrada con la misma fecha; calendario completo", () => {
  const inv = investment({ startDate: "2025-01-15" });
  const h = harness(state([inv], [mov("m0", "Aportación", "2025-01-15", inv.principalCents)]));
  assert.ok(h.a.updateInvestmentTerms("in1", { startDate: "2025-01-01" }, "Fecha de apertura mal capturada").ok);
  const s = h.get();
  assert.equal(s.investmentMovements[0].paidAt, "2025-01-01");
  const rows = investmentSchedule(s.investments[0], s.investmentMovements, "2025-01-01");
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => r.amount === PESOS(9_375) && r.capital === PESOS(750_000)));
  assert.equal(summarizeInvestment({ ...s.investments[0], startDate: "2099-01-01", dueDate: "2099-07-01" }, s.investmentMovements.map((m) => ({ ...m, paidAt: "2099-01-01" }))).nextYield?.date, "2099-02-01");
});

test("5 · un rendimiento en $0 sin pagos no se marca «Liquidado»", () => {
  const inv = investment();
  const rows = investmentSchedule(inv, [], "2025-03-01");
  assert.ok(rows.every((r) => r.status !== "Liquidado"));
});

/* ---------------------------------- Prorrateo ---------------------------------- */

test("6 · incremento a mitad de mes: 15 días $500,000 + 15 días $750,000 = $7,812.50; mes siguiente $9,375", () => {
  const inv = investment({ principalCents: PESOS(500_000), startDate: "2025-03-01" });
  const movs = [mov("m0", "Aportación", "2025-03-01", PESOS(500_000)), mov("m1", "Aportación", "2025-03-16", PESOS(250_000))];
  const rows = investmentSchedule(inv, movs, FAR);
  assert.deepEqual(rows[0].tramos?.map((t) => [t.days, t.capitalCents, t.cents]), [[15, PESOS(500_000), PESOS(3_125)], [15, PESOS(750_000), PESOS(4_687.5)]]);
  assert.equal(rows[0].amount, PESOS(7_812.5));
  assert.equal(rows[1].amount, PESOS(9_375));
  assert.equal(rows[0].tramos?.[1].move?.beforeCents, PESOS(500_000));
  assert.equal(rows[0].tramos?.[1].move?.afterCents, PESOS(750_000));
});

test("7 · retiro parcial a mitad de mes: el siguiente rendimiento se recalcula con el capital nuevo", () => {
  const inv = investment({ startDate: "2025-03-01" });
  const movs = [mov("m0", "Aportación", "2025-03-01", PESOS(750_000)), mov("m1", "Retiro de capital", "2025-03-16", PESOS(250_000))];
  const rows = investmentSchedule(inv, movs, FAR);
  assert.equal(rows[0].amount, PESOS(4_687.5 + 3_125));
  assert.equal(rows[1].amount, PESOS(6_250));
  assert.equal(rows.length, 6);
});

test("8 · varias modificaciones en el mismo mes se consideran cronológicamente (3 tramos de 10 días)", () => {
  const inv = investment({ principalCents: PESOS(500_000), startDate: "2025-03-01" });
  const movs = [mov("m0", "Aportación", "2025-03-01", PESOS(500_000)), mov("m1", "Aportación", "2025-03-11", PESOS(100_000)), mov("m2", "Retiro de capital", "2025-03-21", PESOS(50_000))];
  const r = investmentSchedule(inv, movs, FAR)[0];
  assert.deepEqual(r.tramos?.map((t) => t.days), [10, 10, 10]);
  assert.equal(r.amount, PESOS(6_875));
});

test("9 · movimiento en la fecha de inicio de un mes: sin prorrateo (rige el mes completo)", () => {
  const inv = investment({ principalCents: PESOS(500_000), startDate: "2025-03-01" });
  const movs = [mov("m0", "Aportación", "2025-03-01", PESOS(500_000)), mov("m1", "Aportación", "2025-04-01", PESOS(250_000))];
  const rows = investmentSchedule(inv, movs, FAR);
  assert.equal(rows[0].amount, PESOS(6_250));
  assert.equal(rows[0].tramos, undefined);
  assert.equal(rows[1].amount, PESOS(9_375));
});

/* --------------------------------- Próximo pago --------------------------------- */

test("10 · próximo pago: siguiente fecha exigible con saldo, no vacío mientras haya pagos futuros", () => {
  const inv = investment({ startDate: "2099-01-01", dueDate: "2099-07-01" });
  const s = summarizeInvestment(inv, [mov("m0", "Aportación", inv.startDate, inv.principalCents)]);
  assert.equal(s.nextYield?.date, "2099-02-01");
  assert.equal(s.nextYield?.amount, PESOS(9_375));
});

/* --------------------------- Corrección de captura (inversión) --------------------------- */

test("11 · corrección de captura con un mes pagado: el pagado se conserva, el resto se recalcula, sin duplicados", () => {
  const inv = investment({ startDate: "2025-01-01" });
  const h = harness(state([inv], [mov("m0", "Aportación", inv.startDate, inv.principalCents)]));
  assert.ok(h.a.registerInvestmentMovement({ investmentId: "in1", type: "Rendimiento", paidAt: "2025-02-01", amountCents: PESOS(9_375), method: "transferencia", accountId: "ac1", notes: "", applications: [{ n: 1, cents: PESOS(9_375) }] }).ok);
  const r = h.a.updateInvestmentTerms("in1", { rate: { value: 1.5, period: "mensual" } }, "Tasa mal capturada");
  assert.ok(r.ok, (r as { reason?: string }).reason);
  const s = h.get();
  const rows = investmentSchedule(s.investments[0], s.investmentMovements, FAR);
  assert.equal(rows.length, 6);
  assert.equal(rows[0].amount, PESOS(9_375));
  assert.equal(rows[0].status, "Liquidado");
  assert.ok(rows.slice(1).every((x) => x.amount === PESOS(11_250)));
  // Idempotente: aplicar la misma corrección otra vez no cambia nada.
  assert.equal(h.a.updateInvestmentTerms("in1", { rate: { value: 1.5, period: "mensual" } }, "Tasa mal capturada").ok, false);
  assert.equal(investmentSchedule(h.get().investments[0], h.get().investmentMovements, FAR).length, 6);
});

test("12 · corrección de capital (captura) ajusta la aportación inicial, no crea incremento ni retiro", () => {
  const inv = investment({ principalCents: PESOS(700_000) });
  const h = harness(state([inv], [mov("m0", "Aportación", inv.startDate, PESOS(700_000))]));
  assert.ok(h.a.updateInvestmentTerms("in1", { principalCents: PESOS(750_000) }, "Capital mal capturado").ok);
  const s = h.get();
  assert.equal(s.investmentMovements.length, 1);
  assert.equal(s.investmentMovements[0].amountCents, PESOS(750_000));
  assert.equal(summarizeInvestment(s.investments[0], s.investmentMovements).capital, PESOS(750_000));
});

test("13 · calendario histórico de Access: una partida con pago aplicado no se recalcula por un movimiento posterior", () => {
  const inv = investment({ startDate: "2025-01-01", schedule: [1, 2, 3].map((n) => ({ n, date: `2025-0${n + 1}-01`, capital: PESOS(750_000), amount: PESOS(9_375), concept: `REND MES ${n}`, docId: `AS-R${n}` })) });
  const movs = [
    mov("as-ia-1", "Aportación", inv.startDate, inv.principalCents, { legacy: { table: "Inversores" } as never }),
    mov("as-ip-1", "Rendimiento", "2025-02-01", PESOS(9_375), { applications: [{ n: 1, cents: PESOS(9_375), docId: "AS-R1" }] }),
    mov("m1", "Retiro de capital", "2025-01-16", PESOS(250_000)),
  ];
  const rows = investmentSchedule(inv, movs, FAR);
  assert.equal(rows[0].amount, PESOS(9_375)); // pagada: intacta
  assert.equal(rows[1].amount, PESOS(6_250)); // posterior: recalculada con el capital vigente
});

/* ---------------------------------- Créditos ---------------------------------- */

const credit = (over: Partial<Credit> = {}): Credit =>
  ({
    id: "cr1", companyId: "ashir", key: "P0001", clientId: "cl1", channel: "transferencia", planCode: "T", mode: "capital_total", creditType: "Prueba",
    startDate: "2025-01-01", dueDate: "2025-07-01", principalCents: PESOS(100_000), term: 6, termUnit: "meses", rate: { value: 5, period: "mensual" },
    lateRate: { value: 9, period: "mensual" }, promoterIds: [], notesGeneral: { text: "" }, notesCollection: { text: "" }, extraConcepts: [], demo: true, ...over,
  }) as unknown as Credit;
const sched = (c: Credit) => buildSchedule({ creditId: c.id, companyId: c.companyId, mode: c.mode, principalCents: c.principalCents, term: c.term, rate: c.rate, startDate: c.startDate, fixedPaymentCents: c.fixedPaymentCents });

test("14 · crédito del sistema sin pagos: corrección de captura regenera el calendario sin duplicar partidas", () => {
  const c = credit();
  const p = planCreditTermsChange(c, sched(c), [], { rate: { value: 4, period: "mensual" }, term: 12 }, { kind: "captura", at: "x", reason: "Plazo mal capturado" });
  assert.equal(p.error, undefined);
  assert.ok(p.regenerated);
  const mine = p.installments.filter((r) => r.creditId === "cr1");
  assert.equal(mine.filter((r) => r.kind === "interes").length, 12);
  assert.equal(new Set(mine.map((r) => r.id)).size, mine.length);
  assert.ok(mine.filter((r) => r.kind === "interes").every((r) => r.originalCents === PESOS(4_000)));
  assert.equal(p.credit.dueDate, "2026-01-01");
});

test("15 · crédito migrado: plazo de encabezado inconsistente se corrige sin sustituir el calendario histórico", () => {
  const c = credit({ demo: undefined, term: 17 });
  const rows = sched(credit({ term: 36 }));
  const p = planCreditTermsChange(c, rows, [], { term: 36 }, { kind: "captura", at: "x", reason: "Plazo de Access inconsistente" });
  assert.equal(p.regenerated, false);
  assert.deepEqual(p.headerOnly, ["term"]);
  assert.equal(p.installments, rows);
  assert.equal(p.credit.term, 36);
});

test("16 · modificación de tasa con fecha efectiva a mitad de periodo: prorrateo por días; pagadas intactas", () => {
  const c = credit({ principalCents: PESOS(359_975), demo: undefined });
  const rows = sched(c).map((r) => (r.id.endsWith("01i") ? { ...r, paidCents: r.originalCents } : r));
  const i2 = rows.find((r) => r.id.endsWith("02i"))!; // periodo 2025-02-01 → 2025-03-01
  assert.equal(i2.originalCents, PESOS(17_998.75)); // $359,975 × 5%
  const p = planCreditTermsChange(c, rows, [], { rate: { value: 4, period: "mensual" } }, { kind: "modificacion", effectiveDate: "2025-02-11", at: "x", reason: "Nueva tasa pactada" });
  const after = (id: string) => p.installments.find((r) => r.id === id)!.originalCents;
  assert.equal(after(rows[0].id), rows[0].originalCents); // pagada
  // 10 días al 5% + 20 días al 4%: 359,975 × (0.05×10 + 0.04×20)/30 = $15,598.92
  assert.equal(after(i2.id), PESOS(15_598.92));
  assert.equal(after(rows.find((r) => r.id.endsWith("03i"))!.id), PESOS(14_399));
  assert.ok(p.installments.find((r) => r.id === i2.id)!.interestCalc);
});

test("17 · modificación financiera no acepta cambios de capital (se registran con su movimiento)", () => {
  const c = credit();
  const p = planCreditTermsChange(c, sched(c), [], { principalCents: PESOS(200_000) }, { kind: "modificacion", effectiveDate: "2025-03-01", at: "x", reason: "Incremento" });
  assert.ok(p.error);
});

test("18 · acción updateCreditTerms deja auditoría con valores anteriores y nuevos", () => {
  const c = credit();
  const h = harness(state([], [], [c], sched(c)));
  const r = h.a.updateCreditTerms("cr1", { lateRate: { value: 4, period: "mensual" } }, "Moratoria mal capturada", { kind: "captura" });
  assert.ok(r.ok, (r as { reason?: string }).reason);
  const last = h.get().audit.at(-1) as { action: string; detail: string };
  assert.match(last.action, /captura/i);
  assert.match(last.detail, /lateRate/);
  assert.equal(h.get().credits[0].lateRate.value, 4);
});

test("19 · pagos fijos (caso ASHIR): 1.ª mensualidad $12,845.25 = capital $4,753.25 + interés $8,092; capital vencido visible", () => {
  const c = credit({ mode: "pago_fijo", principalCents: PESOS(289_000), rate: { value: 2.8, period: "mensual" }, fixedPaymentCents: PESOS(12_845.25), term: 36, startDate: "2020-01-01" });
  const rows = sched(c);
  const first = rows.filter((r) => r.n === 1);
  assert.equal(first.find((r) => r.kind === "interes")!.originalCents, PESOS(8_092));
  assert.equal(first.find((r) => r.kind === "capital")!.originalCents, PESOS(4_753.25));
  const d = creditDebt(summarizeCredit(c, rows));
  // Todo venció (2020): capital vencido = capital pendiente; el adeudo total no lo cuenta dos veces.
  assert.equal(d.capitalOverdue, d.capital);
  assert.equal(d.total, d.capital + d.interest + d.late + d.expenses + d.other + d.vat);
  assert.equal(d.overdueTotal, d.capitalOverdue + d.interest + d.late + d.expenses + d.other + d.vat);
});

/* ------------------------------ Vuelta 2: verificaciones ------------------------------ */

test("20 · prorrateo: el desglose concilia con el total incluso con redondeo (tramos de 7/11/12 días)", () => {
  const inv = investment({ principalCents: PESOS(333_333.33), startDate: "2025-03-01", rate: { value: 1.3333, period: "mensual" } });
  const movs = [mov("m0", "Aportación", "2025-03-01", PESOS(333_333.33)), mov("m1", "Aportación", "2025-03-08", PESOS(111_111.11)), mov("m2", "Retiro de capital", "2025-03-19", PESOS(77_777.77))];
  const r = investmentSchedule(inv, movs, FAR)[0];
  assert.deepEqual(r.tramos?.map((t) => t.days), [7, 11, 12]);
  assert.equal(r.tramos!.reduce((x, t) => x + t.cents, 0), r.amount);
});

test("21 · capital y tasa el mismo día + mes de febrero (28 días): tramos coherentes y suman 30 días", () => {
  const inv = investment({ principalCents: PESOS(500_000), startDate: "2025-02-01", conditions: [{ id: "c1", effectiveDate: "2025-02-15", previous: { rate: R125 }, next: { rate: { value: 1.5, period: "mensual" } }, reason: "x", at: "2025-02-15" }] as never });
  const movs = [mov("m0", "Aportación", "2025-02-01", PESOS(500_000)), mov("m1", "Aportación", "2025-02-15", PESOS(100_000))];
  const r = investmentSchedule(inv, movs, FAR)[0];
  assert.deepEqual(r.tramos?.map((t) => [t.days, t.capitalCents, t.ratePct]), [[14, PESOS(500_000), 1.25], [16, PESOS(600_000), 1.5]]);
  // 500,000 × 1.25% × 14/30 + 600,000 × 1.5% × 16/30 = 2,916.67 + 4,800 = 7,716.67
  assert.equal(r.amount, PESOS(7_716.67));
  assert.equal(r.tramos!.reduce((x, t) => x + t.cents, 0), r.amount);
});

test("22 · editar frecuencia/plazo con pagos conserva la relación pago ↔ partida (sin duplicar pagos)", () => {
  const inv = investment({ startDate: "2025-01-01", term: 6 });
  const h = harness(state([inv], [mov("m0", "Aportación", inv.startDate, inv.principalCents)]));
  assert.ok(h.a.registerInvestmentMovement({ investmentId: "in1", type: "Rendimiento", paidAt: "2025-03-01", amountCents: PESOS(18_750), method: "transferencia", accountId: "ac1", notes: "", applications: [{ n: 1, cents: PESOS(9_375) }, { n: 2, cents: PESOS(9_375) }] }).ok);
  assert.ok(h.a.updateInvestmentTerms("in1", { frequency: "Bimestral", term: 12 }, "Frecuencia y plazo mal capturados").ok);
  const s = h.get();
  const rows = investmentSchedule(s.investments[0], s.investmentMovements, FAR);
  assert.equal(rows.length, 12);
  assert.equal(rows.filter((r) => r.status === "Liquidado").length, 2);
  assert.equal(rows.reduce((x, r) => x + r.paidCents, 0), PESOS(18_750));
});

test("23 · aportación por caja sin corte cerrado: la corrección concilia el movimiento de caja; con corte cerrado se rechaza con alternativa", () => {
  const inv = investment({ principalCents: PESOS(700_000), channel: "efectivo" });
  const base = state([inv], [mov("m0", "Aportación", inv.startDate, PESOS(700_000), { method: "efectivo" })]);
  const cashMv = { id: "cm1", companyId: "ashir", date: inv.startDate, amountCents: PESOS(700_000), sourceId: "m0", sourceType: "investmentMovement", direction: "entrada" };
  const h = harness({ ...base, cashMovements: [cashMv] } as never);
  assert.ok(h.a.updateInvestmentTerms("in1", { principalCents: PESOS(750_000) }, "Capital mal capturado").ok);
  assert.equal(h.get().cashMovements[0].amountCents, PESOS(750_000));
  const h2 = harness({ ...base, cashMovements: [cashMv], cashCuts: [{ id: "k1", companyId: "ashir", date: inv.startDate, countedCents: 0, status: "Cerrado", operator: "x", notes: "" }] } as never);
  const r = h2.a.updateInvestmentTerms("in1", { principalCents: PESOS(750_000) }, "Capital mal capturado");
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /Gestión de inversión/);
});

test("24 · crédito con pagos: ampliar plazo reprograma sólo partidas pendientes, conserva las pagadas y no duplica ids", () => {
  const c = credit({ term: 6 });
  const rows = sched(c).map((r) => (r.n <= 2 && r.kind === "interes" ? { ...r, paidCents: r.originalCents } : r));
  const p = planCreditTermsChange(c, rows, [], { term: 12 }, { kind: "modificacion", effectiveDate: "2025-03-01", at: "x", reason: "Ampliación" });
  assert.equal(p.error, undefined);
  const mine = p.installments.filter((r) => r.creditId === "cr1");
  assert.equal(new Set(mine.map((r) => r.id)).size, mine.length);
  assert.equal(mine.filter((r) => r.kind === "interes").length, 12);
  assert.equal(mine.filter((r) => r.paidCents > 0).length, 2);
  assert.equal(mine.filter((r) => r.kind === "capital").reduce((x, r) => x + r.originalCents, 0), PESOS(100_000));
  assert.equal(p.credit.dueDate, "2026-01-01");
});

test("25 · adeudo: hoy es exigible pero no vencido; vencido según tolerancia de la empresa (APSARA 10 días, ASHIR 0)", async () => {
  const { CUTOFF } = await import("../src/domain/format");
  const { addDays } = await import("../src/domain/format");
  const mk = (id: string, kind: Installment["kind"], due: string, cents: number) => ({ id, companyId: "ashir", creditId: "cr1", n: 1, concept: id, kind, dueDate: due, originalCents: cents, paidCents: 0, lateFeeCents: 0, lateFeePaidCents: 0, vatCents: 0, vatPaidCents: 0 }) as Installment;
  const rows = [mk("hoy", "interes", CUTOFF, PESOS(100)), mk("hace5", "interes", addDays(CUTOFF, -5), PESOS(200)), mk("fut", "interes", addDays(CUTOFF, 20), PESOS(400))];
  const as = creditDebt(summarizeCredit(credit({ companyId: "ashir" } as never), rows));
  assert.equal(as.interest, PESOS(300));
  assert.equal(as.interestFuture, PESOS(400));
  assert.equal(as.interestOverdue, PESOS(200)); // ASHIR: vencido desde el día siguiente; hoy no
  const ap = creditDebt(summarizeCredit(credit({ companyId: "apsara" } as never), rows.map((r) => ({ ...r, companyId: "apsara" }))));
  assert.equal(ap.interestOverdue, 0); // APSARA: tolerancia de 10 días
  assert.equal(ap.interest + ap.interestFuture, PESOS(700)); // cada partida se cuenta una sola vez
});

test("26 · moratorio Access (caso ASHIR de la reunión): 9% una vez tras 10 días = $1,619.89 + $1,473.64 = $3,093.53", async () => {
  const { lateFeeDue } = await import("../src/domain/finance");
  const mk = (cents: number) => ({ id: "x", companyId: "ashir", creditId: "cr1", n: 1, concept: "INT", kind: "interes", dueDate: "2025-01-01", originalCents: cents, paidCents: 0, lateFeeCents: 0, lateFeePaidCents: 0 }) as Installment;
  const c = { lateRate: { value: 9, period: "mensual" } } as Credit;
  const a = lateFeeDue(mk(PESOS(17_998.75)), c, "2025-01-12").cents;
  const b = lateFeeDue(mk(PESOS(16_373.75)), c, "2025-01-12").cents;
  assert.deepEqual([a, b, a + b], [PESOS(1_619.89), PESOS(1_473.64), PESOS(3_093.53)]);
  assert.equal(lateFeeDue(mk(PESOS(17_998.75)), c, "2025-01-11").cents, 0); // día 10: aún en tolerancia
});

test("27 · interés sobre capital vigente con incrementos (caso reunión): $359,975 × 5% = $17,998.75", () => {
  const c = credit({ principalCents: PESOS(359_975) });
  assert.ok(sched(c).filter((r) => r.kind === "interes").every((r) => r.originalCents === PESOS(17_998.75)));
});
