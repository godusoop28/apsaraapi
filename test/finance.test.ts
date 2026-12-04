/**
 * Pruebas de reglas financieras con datos ANÓNIMOS y ficticios (no contienen información de Access).
 * Ejecutar: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeActions } from "../src/domain/actions";
import { COMPANIES } from "../src/domain/config";
import { creditDebt, creditStatement, expenseStatus, expenseTotals, filterStatement, investmentRates, listExpenses, matchCandidates, coverageStatus } from "../src/domain/finance";
import { bankFingerprint, interpretCsv, parseAmount, parseDate, safeCell, splitCsv, DEFAULT_MAPPING } from "../src/domain/recon";
import { summarizeCredit } from "../src/domain/selectors";
import { missingFields, renderTemplate, defaultTemplates } from "../src/domain/templates";
import type { BankLine, Collection, Credit, DemoState, Installment } from "../src/domain/types";

const credit = {
  id: "cr1", companyId: "apsara", key: "EXP-001", clientId: "cl1", channel: "transferencia", planCode: "T", mode: "capital_total", creditType: "Prueba",
  startDate: "2024-01-15", dueDate: "2024-07-15", principalCents: 10_000_000, term: 6, termUnit: "meses", rate: { value: 3, period: "mensual" },
  lateRate: { value: 10, period: "mensual" }, promoterIds: [], notesGeneral: {}, notesCollection: {}, extraConcepts: [],
} as unknown as Credit;

const row = (id: string, kind: Installment["kind"], due: string, orig: number, paid = 0, extra: Partial<Installment> = {}): Installment => ({
  id, companyId: "apsara", creditId: "cr1", n: 1, concept: kind === "interes" ? `INT MES ${id}` : kind.toUpperCase(), kind, dueDate: due,
  originalCents: orig, paidCents: paid, lateFeeCents: 0, lateFeePaidCents: 0, vatCents: 0, vatPaidCents: 0, ...extra,
});

const rows: Installment[] = [
  row("cap", "capital", "2024-07-15", 10_000_000),
  row("i1", "interes", "2024-02-15", 300_000, 300_000),
  row("i2", "interes", "2024-03-15", 300_000, 0),
  row("g1", "gastos", "2024-02-20", 150_000, 50_000, { expense: { folio: "GG-1", date: "2024-02-20", description: "Notaría", notes: "", createdBy: "Prueba", createdAt: "2024-02-20", origin: "sistema" } }),
];

const col = (id: string, paidAt: string, allocs: Collection["allocations"], status: Collection["status"] = "Emitido"): Collection => ({
  id, companyId: "apsara", folio: `CB-${id}`, creditId: "cr1", movementType: "Cobro de cuota", recordedAt: paidAt, paidAt, time: "10:00",
  method: "transferencia", allocations: allocs, extras: [], notes: "", status, operator: "Prueba",
});

const cols: Collection[] = [
  col("1", "2024-02-15", [{ installmentId: "i1", concept: "INT", dueDate: "2024-02-15", kind: "interes", toBalanceCents: 300_000, toLateFeeCents: 0 }]),
  col("2", "2024-02-25", [{ installmentId: "g1", concept: "GASTOS", dueDate: "2024-02-20", kind: "gastos", toBalanceCents: 50_000, toLateFeeCents: 0 }]),
];

test("estado de cuenta: orden cronológico estable y saldos ascendentes", () => {
  const st = creditStatement(credit, rows, cols);
  const dates = st.map((r) => r.date);
  assert.deepEqual(dates, [...dates].sort());
  assert.equal(st[0].kind, "Otorgamiento");
  // En la misma fecha (15/02) el cargo de interés va antes que el pago.
  const same = st.filter((r) => r.date === "2024-02-15").map((r) => r.kind);
  assert.deepEqual(same, ["Interés ordinario", "Pago"]);
  const last = st[st.length - 1];
  assert.equal(last.capitalBalance, 10_000_000); // los gastos e intereses no alteran el capital
  assert.equal(last.interestBalance, 300_000);
  assert.equal(last.expenseBalance, 100_000);
  assert.equal(last.totalBalance, 10_400_000);
});

test("estado de cuenta: el filtro conserva el saldo inicial", () => {
  const st = creditStatement(credit, rows, cols);
  const f = filterStatement(st, { from: "2024-02-21" });
  assert.equal(f.opening.capital, 10_000_000);
  assert.equal(f.opening.expense, 150_000);
  assert.equal(f.closing.expense, 100_000);
  const onlyPayments = filterStatement(st, { type: "pagos" });
  assert.ok(onlyPayments.rows.every((r) => r.payment !== 0));
  assert.equal(onlyPayments.totals.payments, 350_000);
});

test("estado de cuenta: un cobro cancelado no reduce saldos", () => {
  const st = creditStatement(credit, rows.map((r) => (r.id === "g1" ? { ...r, paidCents: 0 } : r)), [cols[0], { ...cols[1], status: "Cancelado" }]);
  assert.equal(st[st.length - 1].expenseBalance, 150_000);
});

test("gastos: no generan interés ni moratorio y su estatus se deriva del saldo", () => {
  const s = { installments: rows, credits: [credit], clients: [] } as unknown as DemoState;
  const list = listExpenses(s);
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "Parcialmente recuperado");
  const t = expenseTotals(list);
  assert.deepEqual([t.registered, t.recovered, t.pending, t.pendingCount], [150_000, 50_000, 100_000, 1]);
  assert.equal(expenseStatus({ ...rows[3], paidCents: 150_000 }), "Recuperado");
  assert.equal(expenseStatus({ ...rows[3], expense: { ...rows[3].expense!, cancelled: { at: "x", by: "y", reason: "z" } } }), "Cancelado");
  const debt = creditDebt(summarizeCredit(credit, rows));
  assert.equal(debt.capital, 10_000_000);
  assert.equal(debt.expenses, 100_000);
  assert.equal(debt.late, 0);
  // Moratorio estimado (regla Access) sólo sobre intereses, nunca sobre gastos: 10% de 3,000.00
  assert.equal(debt.lateEstimated, 30_000);
  assert.equal(debt.total, debt.capital + debt.interest + debt.late + debt.expenses + debt.other + debt.vat);
});

function baseState(): DemoState {
  const z = { collection: 0, cash: 0, invMov: 0, credit: 0, client: 0, investor: 0, investment: 0, guarantee: 0 };
  return {
    version: 1, companies: COMPANIES, clients: [{ id: "cl1", companyId: "apsara", name: "Cliente Prueba", key: "C1", documents: [] }], guarantors: [], promoters: [], credits: [credit],
    installments: rows, guarantees: [], collections: [], investors: [], investments: [], investmentMovements: [], banks: [], accounts: [{ id: "ac1", companyId: "apsara", bankId: "b1", alias: "Cuenta prueba", masked: "1234", holder: "", partida: "", openingCents: 0, status: "Activa" }],
    cashMovements: [], cashOpening: { apsara: 0, ashir: 0 }, cashOpeningCents: 0, cashCuts: [], documents: [], audit: [], users: [], permissions: {}, catalogs: {}, drafts: [],
    seq: { apsara: { ...z }, ashir: { ...z }, audit: 0, ids: 0 }, ledgerMovements: [], bankImports: [], bankLines: [], reconciliations: [], files: [], notificationReads: [], generatedDocs: [], templates: [],
  } as unknown as DemoState;
}

function harness(company: "apsara" | "ashir" | "consolidado" = "apsara") {
  let s = baseState();
  const a = makeActions((fn) => { s = fn(s); }, () => company, () => "Prueba", () => "u1");
  return { a, get: () => s };
}

test("gastos: registro con salida por transferencia se refleja una sola vez", () => {
  const h = harness();
  const r = h.a.registerExpense({ creditId: "cr1", concept: "GTOS NOTARIA", kind: "gastos", date: "2024-03-01", description: "Ratificación", notes: "", amountCents: 80_000, outflow: { method: "transferencia", accountId: "ac1" } });
  assert.ok(r.ok);
  const s = h.get();
  assert.equal(s.ledgerMovements.length, 1);
  assert.equal(s.ledgerMovements[0].category, "gasto-recuperable");
  const exp = s.installments.find((x) => x.id === (r as { id: string }).id)!;
  assert.equal(exp.expense?.outflow?.ledgerMovementId, s.ledgerMovements[0].id);
  // el capital no cambia
  assert.equal(creditDebt(summarizeCredit(credit, s.installments)).capital, 10_000_000);
});

test("gastos: no se recupera más del saldo y no se cancela con recuperaciones", () => {
  const h = harness();
  const over = h.a.registerCollection({ creditId: "cr1", paidAt: "2024-03-02", method: "transferencia", accountId: "ac1", movementType: "Recuperación de gastos", allocations: [{ installmentId: "g1", concept: "GASTOS", dueDate: "2024-02-20", kind: "gastos", toBalanceCents: 100_001, toLateFeeCents: 0 }], extras: [], notes: "" });
  assert.equal(over.ok, false);
  const cancel = h.a.cancelExpense("g1", "Capturado por error");
  assert.equal(cancel.ok, false); // ya tiene 500.00 recuperados
});

test("gastos: la cancelación conserva el registro y lo excluye del adeudo", () => {
  const h = harness();
  const r = h.a.registerExpense({ creditId: "cr1", concept: "GTOS GPS", kind: "gps", date: "2024-03-01", description: "", notes: "", amountCents: 50_000 });
  assert.ok(r.ok);
  const id = (r as { id: string }).id;
  assert.ok(h.a.cancelExpense(id, "Duplicado").ok);
  const s = h.get();
  const e = s.installments.find((x) => x.id === id)!;
  assert.ok(e.expense?.cancelled);
  assert.equal(creditDebt(summarizeCredit(credit, s.installments)).expenses, 100_000);
});

test("aislamiento: no se opera desde el consolidado ni sobre otra empresa", () => {
  assert.equal(harness("consolidado").a.registerExpense({ creditId: "cr1", concept: "X", kind: "gastos", date: "2024-03-01", description: "", notes: "", amountCents: 1 }).ok, false);
  assert.equal(harness("ashir").a.registerExpense({ creditId: "cr1", concept: "X", kind: "gastos", date: "2024-03-01", description: "", notes: "", amountCents: 1 }).ok, false);
});

test("conciliación: CSV configurable, duplicados y sugerencias no ambiguas", () => {
  assert.equal(parseAmount("$1,234.56", false), 123_456);
  assert.equal(parseAmount("-1.234,56", true), -123_456);
  assert.equal(parseAmount("(500.00)", false), -50_000);
  assert.equal(parseAmount("abc", false), null);
  assert.equal(parseDate("31/01/2024", "DD/MM/AAAA"), "2024-01-31");
  assert.equal(parseDate("31/02/2024", "DD/MM/AAAA"), null);
  const csv = 'Fecha,Concepto,Referencia,Deposito,Retiro,Saldo\n01/03/2024,"PAGO, CLIENTE",R1,"3,000.00",,10000\n02/03/2024,COMISION,,,15.00,9985\nmal,x,,1,,\n';
  const lines = interpretCsv(splitCsv(csv, ","), DEFAULT_MAPPING);
  assert.equal(lines.length, 3);
  assert.equal(lines[0].concept, "PAGO, CLIENTE");
  assert.equal(lines[0].depositCents, 300_000);
  assert.equal(lines[1].withdrawalCents, 1_500);
  assert.equal(lines[2].error, "Fecha inválida");

  const h = harness();
  const ok = lines.filter((l) => !l.error);
  const imp = h.a.importBankStatement({ accountId: "ac1", fileName: "edo.csv", fileHash: "a".repeat(64), mapping: DEFAULT_MAPPING, invalid: 1, lines: ok });
  assert.ok(imp.ok);
  assert.equal(h.get().bankLines.length, 2);
  // Mismo contenido con otro archivo: se omiten como duplicados.
  const again = h.a.importBankStatement({ accountId: "ac1", fileName: "edo2.csv", fileHash: "b".repeat(64), mapping: DEFAULT_MAPPING, invalid: 0, lines: ok });
  assert.equal((again as { duplicates?: number }).duplicates, 2);
  assert.equal(h.get().bankLines.length, 2);
  assert.notEqual(bankFingerprint("ac1", ok[0], 0), bankFingerprint("ac1", ok[0], 1));

  // Dos movimientos idénticos en el sistema → coincidencia ambigua, no se sugiere ninguno.
  const s = h.get();
  const line = s.bankLines.find((l) => l.depositCents === 300_000) as BankLine;
  const two = { ...s, collections: [col("a", "2024-03-01", []), col("b", "2024-03-01", [])].map((c) => ({ ...c, accountId: "ac1", extras: [{ id: "e", label: "x", cents: 300_000 }] })) } as DemoState;
  const m = matchCandidates(two, line, new Set());
  assert.equal(m.candidates.length, 2);
  assert.equal(m.ambiguous, true);
  assert.equal(m.suggestion, undefined);
});

test("exportación: celdas protegidas contra inyección de fórmulas", () => {
  assert.equal(safeCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(safeCell("+1"), "'+1");
  assert.equal(safeCell("Texto"), "Texto");
});

test("plantillas: borradores sin validez, variables y campos obligatorios", () => {
  const t = defaultTemplates().find((x) => x.type === "pagare")!;
  assert.equal(t.status, "Borrador");
  assert.match(t.body, /SIN VALIDEZ CONTRACTUAL/);
  assert.ok(missingFields(t, {}).length > 0);
  assert.equal(renderTemplate("Monto: {{monto}}", { monto: "$1.00" }), "Monto: $1.00");
  assert.match(renderTemplate("RFC: {{cliente_rfc}}", {}), /sin dato/);
});

test("garantías: vigencia de seguro y GPS", () => {
  assert.equal(coverageStatus(undefined), "Sin fecha");
  assert.equal(coverageStatus("2000-01-01"), "Vencido");
  assert.equal(coverageStatus("2999-01-01"), "Vigente");
});

test("moratorios: el registrado se suma una sola vez y el estimado queda aparte", () => {
  const withLate = rows.map((r) => (r.id === "i2" ? { ...r, lateFeeCents: 25_000, lateFeePaidCents: 5_000 } : r));
  const debt = creditDebt(summarizeCredit(credit, withLate));
  assert.equal(debt.late, 20_000);
  // El total no incluye el moratorio estimado (regla de Access pendiente de validar).
  assert.equal(debt.total, debt.capital + debt.interest + debt.late + debt.expenses + debt.other + debt.vat);
});

test("inversiones: tasas individuales por inversión", () => {
  const inv = (v: number, p: string) => ({ rate: { value: v, period: p } }) as unknown as Parameters<typeof investmentRates>[0][number];
  assert.equal(investmentRates([]), "—");
  assert.equal(investmentRates([inv(1.5, "mensual"), inv(1.5, "mensual")]), "1.5% mensual");
  assert.equal(investmentRates([inv(1.5, "mensual"), inv(18, "anual")]), "2 tasas distintas");
});
