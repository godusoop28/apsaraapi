/**
 * Pruebas de los cambios de la reunión del 11/12/2026 (inversiones, prorrateo de créditos, claves y precisión).
 * Todos los datos son FICTICIOS: no contienen nombres, claves ni importes de las bases de Access.
 * Ejecutar: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeActions } from "../src/domain/actions";
import { COMPANIES } from "../src/domain/config";
import { accountMovements, agendaEvents } from "../src/domain/finance";
import { accessFixedPaymentTerm, monthlyInterestCents, tramosInterestCents } from "../src/domain/money";
import { buildSchedule, capitalEvents, periodInterest, recalcCreditInterest } from "../src/domain/schedule";
import { investmentHistory, investmentSchedule, summarizeInvestment, yieldPayments } from "../src/domain/selectors";
import { templateData } from "../src/domain/templates";
import type { Collection, Credit, DemoState, Installment, Investment, InvestmentFrequency, InvestmentMovement, Investor } from "../src/domain/types";

/* ---------------------------------- Fixtures ---------------------------------- */

const PESOS = (n: number) => Math.round(n * 100);
const R2 = { value: 2, period: "mensual" as const };

function investment(over: Partial<Investment> = {}): Investment {
  const term = over.term ?? 6;
  const start = over.startDate ?? "2025-01-01";
  const [y, m] = start.split("-").map(Number);
  const t = y * 12 + (m - 1) + term;
  return {
    id: "in1", companyId: "apsara", key: "I0025", investorId: "iv1", investmentType: "Inversión a plazo", principalCents: PESOS(100_000), channel: "transferencia",
    startDate: start, dueDate: `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}-${start.slice(8)}`, term, rate: R2, frequency: "Mensual", notes: "", ...over,
  } as Investment;
}

const mov = (id: string, investmentId: string, type: InvestmentMovement["type"], paidAt: string, amountCents: number, over: Partial<InvestmentMovement> = {}): InvestmentMovement => ({
  id, companyId: "apsara", folio: `MI-${id}`, investmentId, type, recordedAt: paidAt, paidAt, amountCents, method: "transferencia", accountId: "ac1", status: "Emitido", notes: "", ...over,
}) as InvestmentMovement;

const investor = (id: string, name: string, companyId = "apsara"): Investor => ({ id, companyId, key: `X-${id}`, name, beneficiaries: [], documents: [] }) as unknown as Investor;

function state(invs: Investment[], movs: InvestmentMovement[], investors: Investor[] = [investor("iv1", "Persona Ficticia Uno")]): DemoState {
  const z = { collection: 0, cash: 0, invMov: 0, credit: 0, client: 0, investor: 0, investment: 0, guarantee: 0 };
  return {
    version: 1, companies: COMPANIES, clients: [{ id: "cl1", companyId: "apsara", name: "Cliente Ficticio", key: "C1", documents: [] }], guarantors: [], promoters: [], credits: [credit],
    installments: [], guarantees: [], collections: [], investors, investments: invs, investmentMovements: movs, banks: [],
    accounts: [{ id: "ac1", companyId: "apsara", bankId: "b1", alias: "Inversiones", masked: "0000", holder: "", partida: "", openingCents: 0, status: "Activa" }],
    cashMovements: [], cashOpening: { apsara: 0, ashir: 0 }, cashOpeningCents: 0, cashCuts: [], documents: [], audit: [], users: [], permissions: {}, catalogs: {}, drafts: [],
    seq: { apsara: { ...z }, ashir: { ...z }, audit: 0, ids: 0 }, ledgerMovements: [], bankImports: [], bankLines: [], reconciliations: [], files: [], notificationReads: [], generatedDocs: [], templates: [],
  } as unknown as DemoState;
}

function harness(s0: DemoState, company: "apsara" | "ashir" = "apsara") {
  let s = s0;
  const a = makeActions((fn) => { s = fn(s); }, () => company, () => "Prueba", () => "u1");
  return { a, get: () => s };
}

const opening = (inv: Investment) => mov("m0", inv.id, "Aportación", inv.startDate, inv.principalCents);
const amounts = (inv: Investment, movs: InvestmentMovement[], asOf = "2030-01-01") => investmentSchedule(inv, movs, asOf).map((r) => r.amount);

/* -------------------------------- Inversiones -------------------------------- */

test("1 · inversión mensual simple: $2,000 × 6 = $12,000 y el capital no cambia", () => {
  const inv = investment();
  const movs = [opening(inv)];
  assert.deepEqual(amounts(inv, movs), Array(6).fill(PESOS(2_000)));
  const s = summarizeInvestment(inv, movs);
  assert.equal(investmentSchedule(inv, movs).reduce((x, r) => x + r.amount, 0), PESOS(12_000));
  assert.equal(s.capital, PESOS(100_000));
});

test("2 · pago semestral: generado visible, nada vencido antes de la fecha; $12,000 exigibles al llegar", () => {
  const inv = investment({ frequency: "Semestral" });
  const movs = [opening(inv)];
  const before = investmentSchedule(inv, movs, "2025-06-15");
  assert.deepEqual(before.map((r) => r.status), ["Generado", "Generado", "Generado", "Generado", "Generado", "Programado"]);
  assert.ok(before.every((r) => !r.overdue && !r.due && r.date === "2025-07-01"));
  const at = investmentSchedule(inv, movs, "2025-07-01");
  assert.ok(at.every((r) => r.status === "Exigible"));
  assert.equal(at.filter((r) => r.due).reduce((x, r) => x + r.pending, 0), PESOS(12_000));
  assert.equal(yieldPayments(at, "2025-07-01").length, 1);
});

test("3 · incremento de capital: $100,000 + $500,000 → $2,000 y luego $12,000 (el primero no cambia)", () => {
  const inv = investment();
  const h = harness(state([inv], [opening(inv)]));
  const r = h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Aportación", paidAt: "2025-02-01", amountCents: PESOS(500_000), method: "transferencia", accountId: "ac1", notes: "Incremento" });
  assert.ok(r.ok);
  const m = h.get().investmentMovements.find((x) => x.id === (r as { id: string }).id)!;
  assert.deepEqual([m.capitalBeforeCents, m.capitalAfterCents, m.offPeriod], [PESOS(100_000), PESOS(600_000), undefined]);
  const a = amounts(inv, h.get().investmentMovements);
  assert.equal(a[0], PESOS(2_000));
  assert.equal(a[1], PESOS(12_000));
  assert.equal(summarizeInvestment(inv, h.get().investmentMovements).capital, PESOS(600_000));
});

test("4 · retiro parcial: $600,000 − $50,000 → $550,000 y rendimiento posterior $11,000", () => {
  const inv = investment({ principalCents: PESOS(600_000) });
  const h = harness(state([inv], [opening(inv)]));
  assert.ok(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Retiro de capital", paidAt: "2025-03-01", amountCents: PESOS(50_000), method: "transferencia", accountId: "ac1", notes: "" }).ok);
  const a = amounts(inv, h.get().investmentMovements);
  assert.deepEqual(a.slice(0, 3), [PESOS(12_000), PESOS(12_000), PESOS(11_000)]);
  assert.equal(summarizeInvestment(inv, h.get().investmentMovements).capital, PESOS(550_000));
});

test("5 · reinversión: $12,000 → capital $112,000, rendimiento posterior $2,240 y sin movimiento de dinero", () => {
  const inv = investment({ term: 12, frequency: "Semestral" });
  const h = harness(state([inv], [opening(inv)]));
  const rows = investmentSchedule(inv, h.get().investmentMovements, "2025-07-01");
  const apps = rows.filter((r) => r.due).map((r) => ({ n: r.n, cents: r.pending }));
  assert.equal(apps.reduce((x, a) => x + a.cents, 0), PESOS(12_000));
  const before = h.get();
  const r = h.a.reinvestYields({ investmentId: inv.id, effectiveDate: "2025-07-01", applications: apps, reason: "Reinversión pactada", requestId: "req-reinv-0001" });
  assert.ok(r.ok);
  const s = h.get();
  assert.equal(summarizeInvestment(inv, s.investmentMovements).capital, PESOS(112_000));
  const after = investmentSchedule(inv, s.investmentMovements, "2025-07-01");
  assert.ok(after.slice(0, 6).every((x) => x.status === "Liquidado" && x.reinvestedCents === PESOS(2_000)));
  assert.equal(after[6].amount, PESOS(2_240));
  // Sin caja, sin libro y sin movimiento bancario.
  assert.equal(s.cashMovements.length, before.cashMovements.length);
  assert.equal(s.ledgerMovements.length, before.ledgerMovements.length);
  assert.equal(accountMovements(s, "ac1").filter((x) => x.type === "investmentMovement" && x.id === (r as { id: string }).id).length, 0);
});

test("6 · cambio de tasa con fecha efectiva: $2,000, $2,000, $1,800 (= $5,800) y se conserva el historial", () => {
  const inv = investment({ term: 3 });
  const h = harness(state([inv], [opening(inv)]));
  const r = h.a.modifyInvestmentConditions({ investmentId: inv.id, effectiveDate: "2025-03-01", rate: { value: 1.8, period: "mensual" }, reason: "Acuerdo con el inversionista" });
  assert.ok(r.ok);
  const upd = h.get().investments[0];
  assert.equal(upd.rate.value, 1.8);
  assert.equal(upd.conditions?.length, 1);
  assert.equal(upd.conditions?.[0].previous.rate?.value, 2);
  const a = amounts(upd, h.get().investmentMovements);
  assert.deepEqual(a, [PESOS(2_000), PESOS(2_000), PESOS(1_800)]);
  assert.equal(a.reduce((x, y) => x + y, 0), PESOS(5_800));
});

test("7 · bimestral con incremento en el segundo mes: el pago agrupado es $14,000, no $24,000", () => {
  const inv = investment({ frequency: "Bimestral" });
  const movs = [opening(inv), mov("m1", inv.id, "Aportación", "2025-02-01", PESOS(500_000))];
  const pays = yieldPayments(investmentSchedule(inv, movs, "2025-03-01"), "2025-03-01");
  assert.equal(pays[0].date, "2025-03-01");
  assert.equal(pays[0].amount, PESOS(14_000));
});

test("8 · cambio de frecuencia: conserva generados y fechas históricas, sin duplicar ni perder importes", () => {
  const inv = investment();
  const h = harness(state([inv], [opening(inv)]));
  const prev = investmentSchedule(inv, h.get().investmentMovements, "2025-03-15");
  assert.ok(h.a.modifyInvestmentConditions({ investmentId: inv.id, effectiveDate: "2025-04-01", frequency: "Bimestral", reason: "Cambio solicitado" }).ok);
  const upd = h.get().investments[0];
  const next = investmentSchedule(upd, h.get().investmentMovements, "2025-03-15");
  assert.equal(next.length, prev.length);
  assert.equal(next.reduce((x, r) => x + r.amount, 0), prev.reduce((x, r) => x + r.amount, 0));
  assert.deepEqual(next.slice(0, 3).map((r) => r.date), prev.slice(0, 3).map((r) => r.date)); // meses anteriores intactos
  assert.deepEqual(next.slice(3).map((r) => r.date), ["2025-06-01", "2025-06-01", "2025-07-01"]);
  assert.equal(next.filter((r) => r.due).reduce((x, r) => x + r.pending, 0), prev.filter((r) => r.due).reduce((x, r) => x + r.pending, 0));
  // Frecuencia desconocida no se acepta y personalizada fuera de 1–12 se rechaza.
  assert.equal(h.a.modifyInvestmentConditions({ investmentId: inv.id, effectiveDate: "2025-05-01", frequency: "Personalizada", frequencyMonths: 13, reason: "Prueba de límite" }).ok, false);
});

test("9 · cambio de plazo: extiende sólo los periodos nuevos y conserva las condiciones originales", () => {
  const inv = investment();
  const h = harness(state([inv], [opening(inv)]));
  assert.ok(h.a.modifyInvestmentConditions({ investmentId: inv.id, effectiveDate: "2025-04-01", term: 9, reason: "Extensión de plazo" }).ok);
  const upd = h.get().investments[0];
  assert.deepEqual([upd.term, upd.dueDate, upd.conditions?.[0].previous.term, upd.conditions?.[0].previous.dueDate], [9, "2025-10-01", 6, "2025-07-01"]);
  const rows = investmentSchedule(upd, h.get().investmentMovements);
  assert.equal(rows.length, 9);
  assert.ok(rows.every((r) => r.amount === PESOS(2_000)));
});

test("10 · pago agrupado: un pago liquida dos meses con aplicaciones individuales", () => {
  const inv = investment({ frequency: "Bimestral" });
  const h = harness(state([inv], [opening(inv)]));
  const r = h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Rendimiento", paidAt: "2025-03-01", dueDate: "2025-03-01", amountCents: PESOS(4_000), method: "transferencia", accountId: "ac1", notes: "" });
  assert.ok(r.ok);
  const m = h.get().investmentMovements.find((x) => x.id === (r as { id: string }).id)!;
  assert.deepEqual(m.applications?.map((a) => [a.n, a.cents]), [[1, PESOS(2_000)], [2, PESOS(2_000)]]);
  const rows = investmentSchedule(inv, h.get().investmentMovements, "2025-03-01");
  assert.deepEqual(rows.slice(0, 2).map((x) => x.status), ["Liquidado", "Liquidado"]);
});

test("11 · pago parcial: no marca el rendimiento como liquidado", () => {
  const inv = investment();
  const h = harness(state([inv], [opening(inv)]));
  assert.ok(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Rendimiento", paidAt: "2025-02-01", amountCents: PESOS(1_500), method: "transferencia", accountId: "ac1", notes: "", applications: [{ n: 1, cents: PESOS(1_500) }] }).ok);
  const r1 = investmentSchedule(inv, h.get().investmentMovements, "2025-02-01")[0];
  assert.deepEqual([r1.status, r1.pending, r1.paid], ["Parcial", PESOS(500), undefined]);
  // Un mes no generado a la fecha de pago no se puede pagar, ni más de lo pendiente.
  assert.equal(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Rendimiento", paidAt: "2025-02-01", amountCents: PESOS(600), method: "transferencia", accountId: "ac1", notes: "", applications: [{ n: 1, cents: PESOS(600) }] }).ok, false);
  assert.equal(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Rendimiento", paidAt: "2025-02-01", amountCents: PESOS(100), method: "transferencia", accountId: "ac1", notes: "", applications: [{ n: 2, cents: PESOS(100) }] }).ok, false);
});

test("12 · retiro superior al capital: se rechaza (también si dejaría capital negativo después)", () => {
  const inv = investment();
  const h = harness(state([inv], [opening(inv), mov("w1", inv.id, "Retiro de capital", "2025-04-01", PESOS(80_000))]));
  assert.equal(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Retiro de capital", paidAt: "2025-02-01", amountCents: PESOS(100_001), method: "transferencia", accountId: "ac1", notes: "" }).ok, false);
  // A febrero hay $100,000, pero en abril ya se retiraron $80,000: un retiro de $30,000 en febrero dejaría −$10,000.
  assert.equal(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Retiro de capital", paidAt: "2025-02-01", amountCents: PESOS(30_000), method: "transferencia", accountId: "ac1", notes: "" }).ok, false);
  assert.equal(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Aportación", paidAt: "2025-02-01", amountCents: 0, method: "transferencia", accountId: "ac1", notes: "" }).ok, false);
});

test("13 · reinversión duplicada: la segunda operación no vuelve a aumentar el capital", () => {
  const inv = investment();
  const h = harness(state([inv], [opening(inv)]));
  const req = { investmentId: inv.id, effectiveDate: "2025-03-01", applications: [{ n: 1, cents: PESOS(2_000) }], reason: "Reinversión mes 1", requestId: "req-dup-0001" };
  const a = h.a.reinvestYields(req);
  const b = h.a.reinvestYields(req);
  assert.ok(a.ok && b.ok);
  assert.equal((a as { id: string }).id, (b as { id: string }).id);
  assert.equal(h.a.reinvestYields({ ...req, requestId: "req-dup-0002" }).ok, false); // el mes ya está liquidado
  assert.equal(summarizeInvestment(inv, h.get().investmentMovements).capital, PESOS(102_000));
  assert.equal(h.get().investmentMovements.filter((m) => m.type === "Reinversión").length, 1);
});

test("14 · personas con apellidos iguales: movimientos completamente separados", () => {
  const a = investment({ id: "inA", key: "I0101", investorId: "ivA" });
  const b = investment({ id: "inB", key: "I0102", investorId: "ivB" });
  const movs = [opening(a), { ...opening(b), id: "m0b" }, mov("y1", "inA", "Rendimiento", "2025-02-01", PESOS(2_000))];
  const s = state([a, b], movs, [investor("ivA", "Hermana Apellido Igual"), investor("ivB", "Hermano Apellido Igual")]);
  assert.equal(summarizeInvestment(a, s.investmentMovements).yieldsPaid, PESOS(2_000));
  assert.equal(summarizeInvestment(b, s.investmentMovements).yieldsPaid, 0);
  assert.notEqual(templateData(s, "investment", "inA").inversionista_nombre, templateData(s, "investment", "inB").inversionista_nombre);
});

test("15 · varias inversiones de una persona: cada estado de cuenta sólo tiene sus movimientos", () => {
  const a = investment({ id: "inA", key: "I0201" });
  const b = investment({ id: "inB", key: "I0202", principalCents: PESOS(50_000) });
  const movs = [opening(a), { ...opening(b), id: "m0b" }, mov("w", "inB", "Retiro de capital", "2025-03-01", PESOS(10_000))];
  assert.ok(investmentHistory(a, movs).every((h) => h.ref !== "MI-w"));
  assert.deepEqual([summarizeInvestment(a, movs).capital, summarizeInvestment(b, movs).capital], [PESOS(100_000), PESOS(40_000)]);
});

test("16 · claves iguales en empresas distintas no se mezclan; 17 · I0025 se conserva exactamente", () => {
  const ap = investment({ id: "inAp", key: "I0025" });
  const s = state([ap], [opening(ap)], [investor("iv1", "Persona Ficticia Uno"), investor("ivX", "Persona Ficticia Dos", "ashir")]);
  const h = harness(s, "ashir");
  const id = h.a.addInvestment({ investorId: "ivX", principalCents: PESOS(10_000), channel: "transferencia", startDate: "2025-01-01", term: 6, rate: R2, frequency: "Mensual", notes: "", legacyKey: "I0025" } as never);
  const created = h.get().investments.find((x) => x.id === id)!;
  assert.deepEqual([created.key, created.companyId], ["I0025", "ashir"]);
  // En la misma empresa la clave repetida se rechaza.
  const h2 = harness(s);
  assert.equal(h2.a.addInvestment({ investorId: "iv1", principalCents: PESOS(1_000), channel: "transferencia", startDate: "2025-01-01", term: 6, rate: R2, frequency: "Mensual", notes: "", legacyKey: "I0025" } as never), "");
});

test("claves nuevas con la nomenclatura de Access: prefijo dominante, mayor + 1 y ceros a la izquierda", () => {
  const list = ["I0025", "I0009", "I017-2", "I0026"].map((key, i) => investment({ id: `k${i}`, key }));
  const h = harness(state(list, []));
  const id = h.a.addInvestment({ investorId: "iv1", principalCents: PESOS(1_000), channel: "transferencia", startDate: "2025-01-01", term: 6, rate: R2, frequency: "Mensual", notes: "" } as never);
  assert.equal(h.get().investments.find((x) => x.id === id)!.key, "I0027");
});

test("frecuencia personalizada 1–12 y rechazo de «Por confirmar» en altas nuevas", () => {
  const h = harness(state([], []));
  const base = { investorId: "iv1", principalCents: PESOS(10_000), channel: "transferencia", startDate: "2025-01-01", term: 12, rate: R2, notes: "" };
  assert.equal(h.a.addInvestment({ ...base, frequency: "Personalizada", frequencyMonths: 13 } as never), "");
  assert.equal(h.a.addInvestment({ ...base, frequency: "Por confirmar" as InvestmentFrequency } as never), "");
  const id = h.a.addInvestment({ ...base, frequency: "Personalizada", frequencyMonths: 4 } as never);
  const inv = h.get().investments.find((x) => x.id === id)!;
  const dates = [...new Set(investmentSchedule(inv, h.get().investmentMovements).map((r) => r.date))];
  assert.deepEqual(dates, ["2025-05-01", "2025-09-01", "2026-01-01"]);
});

/* ---------------------------- Créditos: prorrateo ---------------------------- */

const credit = {
  id: "cr1", companyId: "apsara", key: "P0001", clientId: "cl1", channel: "transferencia", planCode: "T", mode: "capital_total", creditType: "Prueba",
  startDate: "2025-01-01", dueDate: "2025-07-01", principalCents: PESOS(100_000), term: 6, termUnit: "meses", rate: { value: 3, period: "mensual" },
  lateRate: { value: 10, period: "mensual" }, promoterIds: [], notesGeneral: {}, notesCollection: {}, extraConcepts: [],
} as unknown as Credit;
const R3 = { value: 3, period: "mensual" as const };
const ev = (date: string, cents: number, folio = "F1", order = 0) => ({ date, cents, folio, order });

test("18 · interés sin abono: $100,000 × 3% en 30 días = $3,000", () => {
  assert.equal(periodInterest(PESOS(100_000), [], "2025-03-01", "2025-04-01", R3).cents, PESOS(3_000));
});

test("19 · prorrateo con un abono: 12 días con $100,000 y 18 con $80,000 = $2,640 (ahorro $360)", () => {
  const r = periodInterest(PESOS(100_000), [ev("2025-03-13", PESOS(20_000))], "2025-03-01", "2025-04-01", R3);
  assert.deepEqual(r.tramos.map((t) => [t.days, t.capitalCents, t.cents]), [[12, PESOS(100_000), PESOS(1_200)], [18, PESOS(80_000), PESOS(1_440)]]);
  assert.equal(r.cents, PESOS(2_640));
  assert.equal(PESOS(3_000) - r.cents, PESOS(360));
});

test("20 · prorrateo con varios abonos: tres tramos de 10 días, abonos $10,000 y $20,000 = $2,600; capital $70,000", () => {
  const events = [ev("2025-03-11", PESOS(10_000), "F1", 0), ev("2025-03-21", PESOS(20_000), "F2", 1)];
  const r = periodInterest(PESOS(100_000), events, "2025-03-01", "2025-04-01", R3);
  assert.deepEqual(r.tramos.map((t) => t.days), [10, 10, 10]);
  assert.equal(r.cents, PESOS(2_600));
  assert.equal(r.tramos[2].capitalCents, PESOS(70_000));
});

function creditHarness() {
  const rows: Installment[] = [];
  for (let k = 1; k <= 6; k++) rows.push({ id: `i${k}`, companyId: "apsara", creditId: "cr1", n: k, concept: `INT MES ${k}`, kind: "interes", dueDate: `2025-0${k + 1}-01`, originalCents: PESOS(3_000), paidCents: 0, lateFeeCents: 0, lateFeePaidCents: 0, vatCents: 0, vatPaidCents: 0 } as Installment);
  rows.push({ id: "cap", companyId: "apsara", creditId: "cr1", n: 6, concept: "CAPITAL", kind: "capital", dueDate: "2025-07-01", originalCents: PESOS(100_000), paidCents: 0, lateFeeCents: 0, lateFeePaidCents: 0, vatCents: 0, vatPaidCents: 0 } as Installment);
  rows.push({ id: "g1", companyId: "apsara", creditId: "cr1", n: 1, concept: "GASTOS", kind: "gastos", dueDate: "2025-02-15", originalCents: PESOS(500), paidCents: 0, lateFeeCents: 0, lateFeePaidCents: 0, vatCents: 0, vatPaidCents: 0, expense: { folio: "G1", date: "2025-02-15", description: "", notes: "", createdBy: "x", createdAt: "2025-02-15", origin: "sistema" } } as Installment);
  const s = { ...state([], []), installments: rows };
  return harness(s);
}
const pay = (installmentId: string, kind: Installment["kind"], cents: number) => [{ installmentId, concept: installmentId, dueDate: "2025-07-01", kind, toBalanceCents: cents, toLateFeeCents: 0 }];
const base = { creditId: "cr1", method: "transferencia" as const, accountId: "ac1", reference: "REF1", extras: [], notes: "" };
const int = (h: ReturnType<typeof creditHarness>, id: string) => h.get().installments.find((r) => r.id === id)!;

test("abono a capital recalcula sólo las partidas de interés no pagadas y no vencidas (regla ActIntMen1A)", () => {
  const h = creditHarness();
  const r = h.a.registerCollection({ ...base, paidAt: "2025-03-13", movementType: "Abono a capital", allocations: pay("cap", "capital", PESOS(20_000)) });
  assert.ok(r.ok);
  assert.equal(int(h, "i2").originalCents, PESOS(3_000)); // periodo 1/feb–1/mar: vencido a la fecha del abono, intacto
  assert.equal(int(h, "i3").originalCents, PESOS(2_640)); // periodo 1/mar–1/abr: 12 + 18 días
  assert.deepEqual(int(h, "i3").interestCalc?.tramos.map((t) => t.days), [12, 18]);
  assert.equal(int(h, "i4").originalCents, PESOS(2_400)); // periodos posteriores: saldo $80,000 × 3%
});

test("21 · cobro sólo a intereses y 22 · sólo a gastos: no reducen el capital ni recalculan", () => {
  const h = creditHarness();
  assert.ok(h.a.registerCollection({ ...base, paidAt: "2025-02-01", movementType: "Cobro de cuota", allocations: pay("i1", "interes", PESOS(3_000)) }).ok);
  assert.ok(h.a.registerCollection({ ...base, paidAt: "2025-02-20", movementType: "Recuperación de gastos", allocations: pay("g1", "gastos", PESOS(500)) }).ok);
  assert.ok(h.get().installments.filter((r) => r.kind === "interes" && r.id !== "i1").every((r) => r.originalCents === PESOS(3_000) && !r.interestCalc));
  assert.equal(int(h, "cap").paidCents, 0);
});

test("23 · cobro revertido: el interés vuelve a calcularse sin el abono", () => {
  const h = creditHarness();
  const r = h.a.registerCollection({ ...base, paidAt: "2025-03-13", movementType: "Abono a capital", allocations: pay("cap", "capital", PESOS(20_000)) });
  assert.equal(int(h, "i3").originalCents, PESOS(2_640));
  assert.ok(h.a.reverseCollection((r as { id: string }).id, "Captura equivocada").ok);
  assert.equal(int(h, "i3").originalCents, PESOS(3_000));
  assert.equal(int(h, "i4").originalCents, PESOS(3_000));
  assert.equal(int(h, "i3").interestCalc?.previousCents, PESOS(3_000));
});

test("24 · dos abonos en la misma fecha: orden estable y determinista (fecha, folio, id)", () => {
  const cols = [
    { id: "b", folio: "CB-10", creditId: "cr1", paidAt: "2025-03-11", status: "Emitido", allocations: pay("cap", "capital", 100) },
    { id: "a", folio: "CB-9", creditId: "cr1", paidAt: "2025-03-11", status: "Emitido", allocations: pay("cap", "capital", 200) },
    { id: "c", folio: "CB-8", creditId: "cr1", paidAt: "2025-03-11", status: "Cancelado", allocations: pay("cap", "capital", 999) },
  ] as unknown as Collection[];
  const rows = [{ id: "cap", creditId: "cr1", kind: "capital" }] as Installment[];
  assert.deepEqual(capitalEvents(credit, rows, cols).map((e) => e.folio), ["CB-9", "CB-10"]);
  assert.deepEqual(capitalEvents(credit, rows, [...cols].reverse()).map((e) => e.folio), ["CB-9", "CB-10"]);
});

test("25 · febrero, bisiestos y meses de 31 días: el periodo completo suma 30 días financieros", () => {
  for (const [from, to, d] of [["2025-01-31", "2025-02-28", "2025-02-10"], ["2024-01-31", "2024-02-29", "2024-02-29"], ["2025-02-28", "2025-03-28", "2025-03-01"], ["2025-01-01", "2025-02-01", "2025-01-21"]]) {
    const r = periodInterest(PESOS(100_000), [ev(d, PESOS(10_000))], from, to, R3);
    assert.equal(r.tramos.reduce((x, t) => x + t.days, 0), 30, `${from}→${to}`);
  }
  // Abono el último día de un mes de 31 días: los días reales exceden 30; se limita y queda marcado para confirmar.
  const capped = periodInterest(PESOS(100_000), [ev("2025-02-01", PESOS(10_000))], "2025-01-01", "2025-02-01", R3);
  assert.deepEqual([capped.capped, capped.cents], [true, PESOS(3_000)]);
});

test("26 · precisión: tasas decimales, centavos, medio centavo y un solo redondeo por partida", () => {
  assert.equal(monthlyInterestCents(1_234_567, { value: 1.75, period: "mensual" }), 21_605); // 21,604.9225 → 21,605
  assert.equal(monthlyInterestCents(50, { value: 1, period: "mensual" }), 1); // 0.5 centavo → 1 (mitad hacia arriba)
  assert.equal(monthlyInterestCents(PESOS(100_000), { value: 24, period: "anual" }), PESOS(2_000));
  assert.equal(monthlyInterestCents(PESOS(100_000), { value: 1.8, period: "mensual" }), PESOS(1_800)); // sin residuos de punto flotante
  // Tres tramos de 0.1 centavo cada uno suman 0.3 → 0, no 3 × redondeo.
  assert.equal(tramosInterestCents([{ capitalCents: 1, days: 10 }, { capitalCents: 1, days: 10 }, { capitalCents: 1, days: 10 }], { value: 30, period: "mensual" }), 0);
});

test("27 · conservación histórica: importes de Access intactos y partidas pagadas o vencidas sin recalcular", () => {
  const inv = investment({ schedule: [{ n: 1, date: "2025-02-01", capital: PESOS(100_000), amount: 200_037, concept: "REND MES", docId: "D1" }, { n: 2, date: "2025-03-01", capital: PESOS(100_000), amount: 199_993, concept: "REND MES", docId: "D2" }] });
  assert.deepEqual(amounts(inv, [opening(inv)]).slice(0, 2), [200_037, 199_993]);
  const rows = [
    { id: "p", creditId: "cr1", kind: "interes", dueDate: "2025-04-01", originalCents: 123_457, paidCents: 1, vatCents: 0, vatPaidCents: 0, lateFeePaidCents: 0 },
    { id: "cap", creditId: "cr1", kind: "capital", dueDate: "2025-07-01", originalCents: PESOS(100_000), paidCents: 0 },
  ] as Installment[];
  const cols = [{ id: "x", folio: "CB-1", creditId: "cr1", paidAt: "2025-03-13", status: "Emitido", allocations: pay("cap", "capital", PESOS(20_000)) }] as unknown as Collection[];
  assert.equal(recalcCreditInterest(credit, rows, cols, { asOf: "2025-03-13" }).changed.length, 0);
});

test("28 · documentos: los datos de la plantilla son los del expediente correcto", () => {
  const a = investment({ id: "inA", investorId: "ivA" });
  const s = state([a], [], [investor("ivA", "Titular Ficticio A"), investor("ivB", "Titular Ficticio B")]);
  const d = templateData(s, "investment", "inA");
  assert.equal(d.inversionista_nombre, "Titular Ficticio A");
  assert.ok(!Object.values(d).some((v) => v.includes("Titular Ficticio B")));
});

test("29 · aislamiento por empresa: las operaciones nuevas no tocan inversiones de otra empresa", () => {
  const inv = investment();
  const h = harness(state([inv], [opening(inv)]), "ashir");
  assert.equal(h.a.reinvestYields({ investmentId: inv.id, effectiveDate: "2025-03-01", applications: [{ n: 1, cents: PESOS(2_000) }], reason: "Otra empresa", requestId: "req-iso-0001" }).ok, false);
  assert.equal(h.a.modifyInvestmentConditions({ investmentId: inv.id, effectiveDate: "2025-03-01", rate: { value: 1, period: "mensual" }, reason: "Otra empresa" }).ok, false);
  assert.equal(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Aportación", paidAt: "2025-03-01", amountCents: 100, method: "transferencia", notes: "" }).ok, false);
  assert.equal(h.get().investmentMovements.length, 1);
});

test("30 · consistencia: detalle, calendario y agenda muestran los mismos importes pendientes", () => {
  const inv = investment({ frequency: "Bimestral" });
  const movs = [opening(inv), mov("m1", inv.id, "Aportación", "2025-02-01", PESOS(500_000))];
  const s = state([inv], movs);
  const rows = investmentSchedule(inv, movs, "2025-03-01");
  const fromSchedule = yieldPayments(rows, "2025-03-01")[0].pending;
  const agenda = agendaEvents(s, "2025-03-01", "2025-03-01").filter((e) => e.type === "inversion-rendimiento");
  assert.equal(agenda.length, 1);
  assert.equal(agenda[0].amount, fromSchedule);
  assert.equal(fromSchedule, PESOS(14_000));
});

test("31 · operación repetida (doble envío): el mismo requestId no duplica el movimiento", () => {
  const inv = investment();
  const h = harness(state([inv], [opening(inv)]));
  const req = { investmentId: inv.id, type: "Aportación" as const, paidAt: "2025-02-01", amountCents: PESOS(1_000), method: "transferencia" as const, accountId: "ac1", notes: "", requestId: "req-rep-0001" };
  const a = h.a.registerInvestmentMovement(req);
  const b = h.a.registerInvestmentMovement(req);
  assert.equal((a as { id: string }).id, (b as { id: string }).id);
  assert.equal(h.get().investmentMovements.length, 2);
});

test("32 · sincronización del dominio: src/domain es copia exacta de las reglas del front", () => {
  for (const f of ["types", "actions", "format", "schedule", "selectors", "config", "finance", "recon", "templates", "money"]) {
    let front: string;
    try {
      front = readFileSync(`../apsaraweb/src/lib/${f}.ts`, "utf8");
    } catch {
      return; // sin el repositorio del front junto a éste (p. ej. en CI) la comparación no aplica
    }
    assert.equal(readFileSync(`src/domain/${f}.ts`, "utf8"), front, `${f}.ts desincronizado: ejecutar npm run sync-domain`);
  }
});

/* ------------------------- Modalidades de crédito (Access) ------------------------- */

test("modalidades: intereses normales, saldos insolutos y pagos fijos según las consultas de Access", () => {
  const common = { creditId: "c", companyId: "apsara" as const, principalCents: PESOS(120_000), term: 12, rate: R3, startDate: "2025-01-01" };
  const normal = buildSchedule({ ...common, mode: "capital_total" });
  assert.deepEqual(normal.filter((r) => r.kind === "capital").map((r) => [r.originalCents, r.dueDate]), [[PESOS(120_000), "2026-01-01"]]);
  assert.ok(normal.filter((r) => r.kind === "interes").every((r) => r.originalCents === PESOS(3_600)));
  const insolutos = buildSchedule({ ...common, mode: "saldos_insolutos" });
  assert.ok(insolutos.filter((r) => r.kind === "capital").every((r) => r.originalCents === PESOS(10_000)));
  assert.ok(insolutos.filter((r) => r.kind === "interes").every((r) => r.originalCents === PESOS(3_600))); // AnexarIntMesN1: Monto × Tasa; baja con cada pago de capital
  // Pagos fijos: NumPagos = Round(−Log(1 − Monto×Tasa/Pago)/Log(1+Tasa)); primera partida de capital = Pago − Monto×Tasa.
  const n = accessFixedPaymentTerm(PESOS(120_000), R3, PESOS(12_055.47));
  assert.equal(n, 12);
  const fijo = buildSchedule({ ...common, mode: "pago_fijo", fixedPaymentCents: PESOS(12_055.47) });
  const cap = fijo.filter((r) => r.kind === "capital");
  assert.equal(cap.length, 12);
  assert.equal(cap[0].originalCents, PESOS(12_055.47) - PESOS(3_600));
  assert.equal(cap.reduce((x, r) => x + r.originalCents, 0), PESOS(120_000));
  assert.equal(accessFixedPaymentTerm(PESOS(120_000), R3, PESOS(3_600)), null); // no cubre el interés
});

/* ------------------------- Auditoría final: pagos fijos e inversiones ------------------------- */

const fixedCredit = (h: ReturnType<typeof harness>, fixedPaymentCents: number, rate: { value: number; period: "mensual" | "anual" }, principalCents = PESOS(10_000)) =>
  h.a.addCredit({
    credit: { clientId: "cl1", channel: "transferencia", mode: "pago_fijo", fixedPaymentCents, creditType: "Prueba", startDate: "2025-01-01", principalCents, term: 6, termUnit: "meses", rate, lateRate: { value: 10, period: "mensual" }, promoterIds: [] } as never,
    guarantees: [],
    extras: [],
  });

test("33 · pagos fijos: rechazo de pagos insuficientes y plazos fuera de límite, sin crear nada", () => {
  const h = harness(state([], []));
  const before = h.get().credits.length;
  // Interés del primer mes = $300 (3 % mensual sobre $10,000): un pago igual no amortiza.
  assert.equal(fixedCredit(h, PESOS(300), { value: 3, period: "mensual" }), "", "el rechazo no debe devolver un id");
  // Tasa ANUAL 36 % = 3 % mensual: un pago de $400 sí cubre el interés (antes se comparaba contra 36 % del capital).
  assert.notEqual(fixedCredit(h, PESOS(400), { value: 36, period: "anual" }), "");
  // 1 % mensual con pago de $100.01: el plazo resultante (~925 meses) excede el límite.
  assert.equal(fixedCredit(h, PESOS(100.01), { value: 1, period: "mensual" }), "");
  assert.equal(h.get().credits.length, before + 1);
  assert.ok(h.get().audit.some((e) => e.result !== "Éxito" && /plazo fuera de límites/.test(e.detail)));
});

test("34 · pagos fijos: tasa cero y pago mayor que el capital no dejan residuos", () => {
  const h = harness(state([], []));
  const sum = (id: string) => h.get().installments.filter((r) => r.creditId === id && r.kind === "capital");
  const zero = fixedCredit(h, PESOS(1_000), { value: 0, period: "mensual" });
  assert.equal(sum(zero).length, 10);
  assert.equal(sum(zero).reduce((x, r) => x + r.originalCents, 0), PESOS(10_000));
  assert.ok(h.get().installments.filter((r) => r.creditId === zero && r.kind === "interes").every((r) => r.originalCents === 0));
  const big = fixedCredit(h, PESOS(20_000), { value: 3, period: "mensual" });
  assert.equal(sum(big).length, 1);
  assert.equal(sum(big)[0].originalCents, PESOS(10_000), "el último pago liquida exactamente el saldo");
  for (const id of [zero, big]) assert.equal(h.get().credits.find((c) => c.id === id)?.scheduleReview?.status, "Pendiente de validar");
});

test("35 · inversión: capital o tasa a mitad de mes se prorratea (ya no queda «Pendiente de validar»); plazo/frecuencia sí", () => {
  const inv = investment({ term: 12 });
  const h = harness(state([inv], [opening(inv)]));
  assert.ok(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Aportación", paidAt: "2025-03-01", amountCents: PESOS(1_000), method: "transferencia", accountId: "ac1", notes: "" }).ok);
  assert.equal(h.get().investments[0].scheduleReview, undefined, "en la fecha del mes no se marca");
  assert.ok(h.a.registerInvestmentMovement({ investmentId: inv.id, type: "Aportación", paidAt: "2025-03-15", amountCents: PESOS(1_000), method: "transferencia", accountId: "ac1", notes: "" }).ok);
  assert.equal(h.get().investments[0].scheduleReview, undefined, "capital a mitad de mes: prorrateo aprobado por el cliente");
  // Cambio de tasa fuera de fecha: se prorratea por días y conserva el historial de condiciones.
  assert.ok(h.a.modifyInvestmentConditions({ investmentId: inv.id, effectiveDate: "2025-06-10", rate: { value: 1.8, period: "mensual" }, reason: "Prueba fuera de fecha" }).ok);
  const after = h.get().investments[0];
  assert.equal(after.scheduleReview, undefined);
  assert.equal(after.conditions?.length, 1);
  assert.equal(after.conditions?.[0].previous.rate?.value, 2);
  const jun = investmentSchedule(after, h.get().investmentMovements, "2030-01-01").find((r) => r.from === "2025-06-01")!;
  assert.deepEqual(jun.tramos?.map((t) => [t.days, t.ratePct]), [[9, 2], [21, 1.8]]);
  // Plazo fuera de fecha: rige el mes siguiente y se marca para validar.
  assert.ok(h.a.modifyInvestmentConditions({ investmentId: inv.id, effectiveDate: "2025-07-10", term: 14, reason: "Ampliación de plazo" }).ok);
  assert.equal(h.get().investments[0].scheduleReview?.status, "Pendiente de validar");
});

test("36 · redondeo: medio centavo exacto, mitad hacia arriba (sistema) frente a bancario (Access) — diferencia documentada", async () => {
  const { divBankers, divHalfUp } = await import("../src/domain/money");
  // 0.5, 1.5, 2.5 centavos
  assert.deepEqual([1n, 3n, 5n].map((n) => Number(divHalfUp(n, 2n))), [1, 2, 3]);
  assert.deepEqual([1n, 3n, 5n].map((n) => Number(divBankers(n, 2n))), [0, 2, 2]);
  // Capital $1,234.50 × 2 % = $24.69 exacto: sin medio centavo ambos criterios coinciden.
  assert.equal(monthlyInterestCents(123_450, R2), 2_469);
  // $1,234.25 × 2 % = $24.685: aquí difieren por 1 centavo (sistema 24.69; Access con Currency bancario guardaría 24.685 y redondearía al mostrar).
  assert.equal(monthlyInterestCents(123_425, R2), 2_469);
});
