import { addMonths, CUTOFF, money, nowStamp, nowTime } from "./format";
import { accountMovements, isExpenseKind } from "./finance";
import { bankFingerprint } from "./recon";
import { buildSchedule, pendingCreditRules, pendingInvestmentRules } from "./schedule";
import { balanceOf, collectionTotal } from "./selectors";
import { defaultTemplates, missingFields, pickTemplate, templateData, TEMPLATE_LABEL } from "./templates";
import type {
  Allocation,
  AuditEvent,
  BankImport,
  BankLine,
  CashCategory,
  ConceptKind,
  CsvMapping,
  DocTemplate,
  FileEntity,
  GeneratedDoc,
  Installment,
  LedgerMovement,
  ReconMatchType,
  StoredFile,
  TemplateType,
  CashMovement,
  CatalogItem,
  CatalogName,
  Client,
  Collection,
  CompanyContext,
  CompanyId,
  CompanyProfile,
  Credit,
  DemoState,
  DemoUser,
  ExtraConcept,
  Guarantee,
  Investment,
  InvestmentMovement,
  InvestmentMovementType,
  Investor,
  PaymentMethod,
  PermissionMatrix,
  RelatedPerson,
} from "./types";

/**
 * Reglas de operación (sin React). Se ejecutan igual en el navegador (respuesta inmediata)
 * y en la API, que es la fuente de verdad y persiste el resultado en la base de datos.
 * Toda escritura valida la empresa activa: nada se registra desde el consolidado ni hacia otra empresa.
 */
export type WriteResult = { ok: true; id: string } | { ok: false; reason: string };

const pad = (n: number, w = 4) => String(n).padStart(w, "0");
const IDP: Record<CompanyId, string> = { apsara: "", ashir: "s" };
const fmt = (c: number) => money(c);
/** Plantillas incluidas (borradores) más las versiones guardadas en el sistema. */
export const allTemplates = (s: Pick<DemoState, "templates">): DocTemplate[] => [...defaultTemplates(), ...(s.templates ?? [])];

export function makeActions(set: (fn: (s: DemoState) => DemoState) => void, getCompany: () => CompanyContext, getActor: () => string = () => "Sistema", getUserId: () => string = () => "anon") {
  const actor = () => getActor();
  /** Secuencias agregadas después del esquema original (pueden no existir en datos migrados). */
  const bumpX = (s: DemoState, cid: CompanyId, k: "expense" | "ledger" | "bankImport" | "recon" | "file" | "doc") => {
    const n = (s.seq[cid][k] ?? 0) + 1;
    return { n, seq: { ...s.seq, [cid]: { ...s.seq[cid], [k]: n } } as DemoState["seq"] };
  };
  const prefix = (s: DemoState, cid: CompanyId) => s.companies.find((c) => c.id === cid)!.folioPrefix;
  const audit = (s: DemoState, e: Omit<AuditEvent, "id" | "at" | "actor"> & { at?: string; actor?: string }): DemoState => {
    const n = s.seq.audit + 1;
    return { ...s, seq: { ...s.seq, audit: n }, audit: [{ id: `ev${n}`, at: e.at ?? nowStamp(), actor: e.actor ?? actor(), ...e }, ...s.audit] };
  };
  const bump = (s: DemoState, cid: CompanyId, k: keyof DemoState["seq"]["apsara"]) => {
    const n = (s.seq[cid][k] ?? 0) + 1;
    return { n, seq: { ...s.seq, [cid]: { ...s.seq[cid], [k]: n } } as DemoState["seq"] };
  };
  const addCash = (s: DemoState, c: Omit<CashMovement, "id" | "folio">): DemoState => {
    const cid = c.companyId;
    const profile = s.companies.find((x) => x.id === cid)!;
    if (!profile.cashEnabled) return s; // la caja física sólo existe si el perfil la habilita
    const { n, seq } = bump(s, cid, "cash");
    return { ...s, seq, cashMovements: [...s.cashMovements, { ...c, id: `${IDP[cid]}cj${pad(n)}`, folio: `${prefix(s, cid)}-CJ-${n}` }] };
  };
  /** Una línea bancaria dentro de un periodo de conciliación cerrado ya no puede modificarse. */
  const closedPeriod = (s: DemoState, line: BankLine) => (s.reconciliations ?? []).find((r) => r.accountId === line.accountId && line.date >= r.periodFrom && line.date <= r.periodTo);
  /** Barrera de escritura: ninguna operación desde la vista consolidada ni hacia otra empresa. */
  const guard = (cid: CompanyId): string | null => {
    const ctx = getCompany();
    if (ctx === "consolidado") return "La vista consolidada es sólo de consulta. Selecciona APSARA o ASHIR para operar.";
    if (ctx !== cid) return "El registro pertenece a otra empresa. Cambia de empresa para operar sobre él.";
    return null;
  };
  const rejected = (s: DemoState, module: string, reason: string): DemoState =>
    audit(s, { companyId: getCompany(), module, action: "Operación rechazada", folio: "—", detail: reason, result: "Rechazado" });

  const authorizeSchedule = (kind: "credit" | "investment", id: string, notes: string): WriteResult => {
    let result: WriteResult = { ok: false, reason: "" };
    const mod = kind === "credit" ? "Créditos" : "Inversiones";
    set((s) => {
      const src = kind === "credit" ? s.credits.find((c) => c.id === id) : s.investments.find((i) => i.id === id);
      if (!src) {
        result = { ok: false, reason: "Operación inexistente" };
        return s;
      }
      const g = guard(src.companyId);
      if (g) {
        result = { ok: false, reason: g };
        return rejected(s, mod, g);
      }
      if (src.scheduleReview?.status !== "Pendiente de validar") {
        result = { ok: false, reason: "La operación no tiene un calendario pendiente de validar." };
        return s;
      }
      if (notes.trim().length < 3) {
        result = { ok: false, reason: "Describe qué se revisó (reglas y conceptos confirmados)." };
        return s;
      }
      const review = { ...src.scheduleReview, status: "Autorizado" as const, authorizedBy: actor(), authorizedAt: nowStamp(), notes: notes.trim() };
      const ns =
        kind === "credit"
          ? { ...s, credits: s.credits.map((c) => (c.id === id ? { ...c, scheduleReview: review } : c)) }
          : { ...s, investments: s.investments.map((i) => (i.id === id ? { ...i, scheduleReview: review } : i)) };
      result = { ok: true, id };
      return audit(ns, { companyId: src.companyId, module: mod, action: "Calendario autorizado", folio: src.key, detail: notes.trim().slice(0, 200), result: "Éxito" });
    });
    return result;
  };

  return {
    registerCollection(input: {
      creditId: string;
      paidAt: string;
      time?: string;
      method: PaymentMethod;
      accountId?: string;
      reference?: string;
      invoice?: string;
      movementType?: Collection["movementType"];
      allocations: Allocation[];
      extras: ExtraConcept[];
      notes: string;
    }): WriteResult {
      let result: WriteResult = { ok: false, reason: "Sin cambios" };
      set((s0) => {
        let s = s0;
        const credit = s.credits.find((c) => c.id === input.creditId);
        if (!credit) {
          result = { ok: false, reason: "Crédito inexistente" };
          return s;
        }
        const cid = credit.companyId;
        const g = guard(cid);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Cobranza", g);
        }
        if (input.accountId && !s.accounts.some((a) => a.id === input.accountId && a.companyId === cid)) {
          result = { ok: false, reason: "La cuenta seleccionada no pertenece a la empresa del crédito." };
          return rejected(s, "Cobranza", "Cuenta de otra empresa");
        }
        if (input.allocations.some((a) => !s.installments.some((r) => r.id === a.installmentId && r.creditId === credit.id))) {
          result = { ok: false, reason: "Hay partidas que no pertenecen al crédito seleccionado." };
          return rejected(s, "Cobranza", "Partidas de otro crédito");
        }
        if (input.allocations.some((a) => a.toBalanceCents < 0 || a.toLateFeeCents < 0 || (a.toVatCents ?? 0) < 0)) {
          result = { ok: false, reason: "Los importes aplicados no pueden ser negativos." };
          return rejected(s, "Cobranza", "Importes negativos");
        }
        // Ninguna partida recibe más que su saldo pendiente (también si se repite en el mismo cobro o si dos cobros
        // llegan al mismo tiempo: la API los procesa en serie y el segundo ve el saldo ya aplicado).
        const perInst = new Map<string, number>();
        for (const a of input.allocations) perInst.set(a.installmentId, (perInst.get(a.installmentId) ?? 0) + a.toBalanceCents);
        for (const [instId, amount] of perInst) {
          const r = s.installments.find((x) => x.id === instId)!;
          if (amount > balanceOf(r)) {
            result = { ok: false, reason: `El pago a ${r.concept} (${fmt(amount)}) excede su saldo pendiente (${fmt(balanceOf(r))}).` };
            return rejected(s, "Cobranza", "Pago mayor al saldo de la partida");
          }
        }
        const totalIn = input.allocations.reduce((x, a) => x + a.toBalanceCents + a.toLateFeeCents + (a.toVatCents ?? 0), 0) + input.extras.reduce((x, e) => x + Math.max(0, e.cents) + Math.max(0, e.vatCents ?? 0), 0);
        if (totalIn <= 0) {
          result = { ok: false, reason: "El cobro no tiene importes." };
          return s;
        }
        // Gastos y gestiones: no se recupera más del saldo pendiente ni se aplica a un gasto cancelado.
        for (const a of input.allocations) {
          const r = s.installments.find((x) => x.id === a.installmentId)!;
          if (!isExpenseKind(r.kind)) continue;
          if (r.expense?.cancelled && a.toBalanceCents > 0) {
            result = { ok: false, reason: `El gasto ${r.expense.folio} está cancelado.` };
            return rejected(s, "Cobranza", "Recuperación de gasto cancelado");
          }
          if (a.toBalanceCents > balanceOf(r)) {
            result = { ok: false, reason: `La recuperación de ${r.concept} (${fmt(a.toBalanceCents)}) excede su saldo pendiente (${fmt(balanceOf(r))}).` };
            return rejected(s, "Cobranza", "Recuperación mayor al saldo del gasto");
          }
        }
        const client = s.clients.find((c) => c.id === credit.clientId)!;
        const { n, seq } = bump(s, cid, "collection");
        const id = `${IDP[cid]}cb${pad(n)}`;
        const folio = `${prefix(s, cid)}-CB-${n}`;
        const acc = s.accounts.find((a) => a.id === input.accountId);
        const col: Collection = {
          id,
          companyId: cid,
          folio,
          creditId: input.creditId,
          movementType: input.movementType ?? "Cobro de cuota",
          recordedAt: CUTOFF,
          paidAt: input.paidAt,
          time: input.time ?? nowTime(),
          method: input.method,
          accountId: input.method === "transferencia" ? input.accountId : undefined,
          bank: input.method === "transferencia" ? s.banks.find((b) => b.id === acc?.bankId)?.name : undefined,
          reference: input.reference,
          invoice: input.invoice,
          allocations: input.allocations.filter((a) => a.toBalanceCents > 0 || a.toLateFeeCents > 0 || (a.toVatCents ?? 0) > 0),
          extras: input.extras,
          notes: input.notes,
          status: "Emitido",
          operator: actor(),
        };
        const installments = s.installments.map((r) => {
          const a = col.allocations.find((x) => x.installmentId === r.id);
          if (!a) return r;
          return { ...r, paidCents: r.paidCents + a.toBalanceCents, lateFeePaidCents: r.lateFeePaidCents + a.toLateFeeCents, vatPaidCents: (r.vatPaidCents ?? 0) + (a.toVatCents ?? 0), paidAt: input.paidAt };
        });
        s = { ...s, seq, collections: [...s.collections, col], installments };
        const total = collectionTotal(col);
        if (input.method === "efectivo") {
          s = addCash(s, { companyId: cid, date: input.paidAt, time: col.time, direction: "entrada", origin: "Cobro", concept: `Cobro ${credit.key}`, party: client.name, reference: folio, sourceType: "collection", sourceId: id, amountCents: total, operator: actor() });
        }
        s = audit(s, { companyId: cid, module: "Cobranza", action: "Cobro registrado", folio, detail: `${credit.key} · ${input.method === "efectivo" ? "Efectivo" : "Transferencia"} · ${fmt(total)}`, result: "Éxito" });
        s = { ...s, drafts: s.drafts.filter((d) => d.creditId !== credit.id), documents: [{ id: `recibo-cobro--${id}`, companyId: cid, type: "recibo-cobro", sourceId: id, date: input.paidAt, version: "v1.0", status: "Generado" }, ...s.documents] };
        result = { ok: true, id };
        return s;
      });
      return result;
    },

    saveCollectionDraft(creditId: string, payload: string): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const credit = s.credits.find((c) => c.id === creditId);
        if (!credit) return s;
        const g = guard(credit.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return s;
        }
        const id = `dr-${creditId}`;
        result = { ok: true, id };
        const ns = { ...s, drafts: [...s.drafts.filter((d) => d.id !== id), { id, companyId: credit.companyId, creditId, savedAt: nowStamp(), payload }] };
        return audit(ns, { companyId: credit.companyId, module: "Cobranza", action: "Borrador de cobro guardado", folio: credit.key, detail: "Borrador guardado; no afecta saldos", result: "Éxito" });
      });
      return result;
    },

    /** Reversión ficticia rastreable: no borra el cobro, lo marca y compensa saldos y caja. */
    reverseCollection(id: string, note: string): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const col = s.collections.find((c) => c.id === id);
        if (!col || col.status !== "Emitido") {
          result = { ok: false, reason: "Sólo se pueden revertir cobros emitidos." };
          return s;
        }
        const g = guard(col.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Cobranza", g);
        }
        const installments = s.installments.map((r) => {
          const a = col.allocations.find((x) => x.installmentId === r.id);
          if (!a) return r;
          return { ...r, paidCents: Math.max(0, r.paidCents - a.toBalanceCents), lateFeePaidCents: Math.max(0, r.lateFeePaidCents - a.toLateFeeCents), vatPaidCents: Math.max(0, (r.vatPaidCents ?? 0) - (a.toVatCents ?? 0)) };
        });
        s = { ...s, installments, collections: s.collections.map((c) => (c.id === id ? { ...c, status: "Revertido" as const, reversedAt: CUTOFF, reversalNote: note } : c)) };
        if (col.method === "efectivo") {
          const credit = s.credits.find((c) => c.id === col.creditId)!;
          s = addCash(s, { companyId: col.companyId, date: CUTOFF, time: "18:00", direction: "salida", origin: "Ajuste", concept: `Reversa de ${col.folio}`, party: s.clients.find((c) => c.id === credit.clientId)?.name ?? "", reference: `${col.folio}-R`, sourceType: "collection", sourceId: col.id, amountCents: collectionTotal(col), operator: actor() });
        }
        result = { ok: true, id };
        return audit(s, { companyId: col.companyId, module: "Cobranza", action: "Reversión de cobro", folio: col.folio, detail: note || "Sin observación", result: "Éxito" });
      });
      return result;
    },

    addClient(c: Omit<Client, "id" | "key" | "createdAt" | "companyId" | "references" | "documents" | "status"> & Partial<Pick<Client, "references" | "documents" | "status">>): string {
      let id = "";
      set((s) => {
        const cid = getCompany();
        if (cid === "consolidado") return rejected(s, "Clientes", "Alta bloqueada en consolidado");
        const { n, seq } = bump(s, cid, "client");
        id = `${IDP[cid]}cl${pad(n, 2)}`;
        const key = `${prefix(s, cid)}-CL-${pad(n, 3)}`;
        const ns = { ...s, seq, clients: [...s.clients, { references: [], documents: [], status: "En revisión" as const, ...c, id, key, companyId: cid, createdAt: CUTOFF, demo: true }] };
        return audit(ns, { companyId: cid, module: "Clientes", action: "Alta de cliente", folio: key, detail: c.name, result: "Éxito" });
      });
      return id;
    },

    addCredit(input: {
      credit: Omit<Credit, "id" | "key" | "dueDate" | "notesGeneral" | "notesCollection" | "extraConcepts" | "planCode" | "companyId"> & { notes?: string };
      guarantor?: Omit<RelatedPerson, "id" | "creditId" | "companyId" | "relation">;
      guarantees: Omit<Guarantee, "id" | "key" | "creditId" | "companyId" | "photos">[];
      extras: ExtraConcept[];
      gpsCents?: number;
      cashDisbursement?: boolean;
    }): string {
      let id = "";
      set((s0) => {
        let s = s0;
        const cid = getCompany();
        if (cid === "consolidado") return rejected(s, "Créditos", "Alta bloqueada en consolidado");
        const client = s.clients.find((c) => c.id === input.credit.clientId);
        if (!client || client.companyId !== cid) return rejected(s, "Créditos", "Cliente de otra empresa");
        const profile = s.companies.find((c) => c.id === cid)!;
        const { n, seq } = bump(s, cid, "credit");
        s = { ...s, seq };
        id = `${IDP[cid]}cr${pad(n, 2)}`;
        const key = `${prefix(s, cid)}-CR-${pad(n, 3)}`;
        const { notes, ...rest } = input.credit;
        const credit: Credit = {
          ...rest,
          id,
          key,
          companyId: cid,
          planCode: rest.mode === "capital_total" ? "PLAN-A" : rest.mode === "saldos_insolutos" ? "PLAN-B" : "PLAN-C",
          dueDate: addMonths(rest.startDate, rest.term),
          notesGeneral: { text: notes || "Crédito registrado en el sistema.", author: actor(), date: CUTOFF },
          notesCollection: { text: "Sin observaciones de cobranza.", author: actor(), date: CUTOFF },
          extraConcepts: input.extras,
          scheduleReview: { status: "Pendiente de validar", rules: pendingCreditRules(rest.mode, rest.startDate, rest.firstDueDate, !!profile.taxFieldsEnabled), generatedBy: actor(), generatedAt: nowStamp() },
          disbursementAccountId: rest.disbursementAccountId && s.accounts.some((x) => x.id === rest.disbursementAccountId && x.companyId === cid) ? rest.disbursementAccountId : undefined,
          demo: true,
        };
        const rows = buildSchedule({
          creditId: id,
          companyId: cid,
          mode: credit.mode,
          principalCents: credit.principalCents,
          term: credit.term,
          rate: credit.rate,
          startDate: credit.startDate,
          gps: input.gpsCents ? { label: "GPS", cents: input.gpsCents } : undefined,
          concepts: input.extras.map((e) => ({ label: e.label, kind: e.kind ?? "otro", cents: e.cents })),
          vatPct: profile.taxFieldsEnabled ? profile.demoVatPct : null,
        });
        let gseq = s.seq[cid].guarantee;
        const guarantees: Guarantee[] = input.guarantees.map((g) => {
          gseq += 1;
          return { ...g, id: `${IDP[cid]}ga${pad(gseq, 2)}`, key: `${prefix(s, cid)}-GA-${pad(gseq, 3)}`, creditId: id, companyId: cid, photos: 0 };
        });
        s = {
          ...s,
          seq: { ...s.seq, [cid]: { ...s.seq[cid], guarantee: gseq } } as DemoState["seq"],
          credits: [...s.credits, credit],
          installments: [...s.installments, ...rows],
          guarantees: [...s.guarantees, ...guarantees],
          guarantors: input.guarantor ? [...s.guarantors, { ...input.guarantor, id: `av-${id}`, creditId: id, companyId: cid, relation: "Aval" }] : s.guarantors,
        };
        if (credit.channel === "efectivo" && input.cashDisbursement) {
          s = addCash(s, { companyId: cid, date: credit.startDate, time: "17:00", direction: "salida", origin: "Desembolso", concept: `Desembolso ${key}`, party: client.name, reference: key, sourceType: "credit", sourceId: id, amountCents: credit.principalCents, operator: actor() });
        }
        return audit(s, { companyId: cid, module: "Créditos", action: "Alta de crédito", folio: key, detail: `${credit.channel === "efectivo" ? "Efectivo" : "Transferencia"}`, result: "Éxito" });
      });
      return id;
    },

    addGuarantee(g: Omit<Guarantee, "id" | "key" | "companyId">): string {
      let id = "";
      set((s) => {
        const credit = s.credits.find((c) => c.id === g.creditId);
        if (!credit) return s;
        const err = guard(credit.companyId);
        if (err) return rejected(s, "Garantías", err);
        const cid = credit.companyId;
        const { n, seq } = bump(s, cid, "guarantee");
        id = `${IDP[cid]}ga${pad(n, 2)}`;
        const key = `${prefix(s, cid)}-GA-${pad(n, 3)}`;
        const ns = { ...s, seq, guarantees: [...s.guarantees, { ...g, id, key, companyId: cid }] };
        return audit(ns, { companyId: cid, module: "Garantías", action: "Alta de garantía", folio: key, detail: g.description, result: "Éxito" });
      });
      return id;
    },

    updateGuarantee(id: string, patch: Partial<Guarantee>) {
      set((s) => {
        const g = s.guarantees.find((x) => x.id === id);
        if (!g) return s;
        const err = guard(g.companyId);
        if (err) return rejected(s, "Garantías", err);
        const ns = { ...s, guarantees: s.guarantees.map((x) => (x.id === id ? { ...x, ...patch, id: x.id, companyId: x.companyId, key: x.key } : x)) };
        return audit(ns, { companyId: g.companyId, module: "Garantías", action: "Garantía editada", folio: g.key, detail: patch.description ?? g.description, result: "Éxito" });
      });
    },

    addInvestor(v: Omit<Investor, "id" | "key" | "createdAt" | "companyId" | "beneficiaries" | "documents" | "rfc" | "curp"> & Partial<Pick<Investor, "beneficiaries" | "documents" | "rfc" | "curp">>): string {
      let id = "";
      set((s) => {
        const cid = getCompany();
        if (cid === "consolidado") return rejected(s, "Inversiones", "Alta bloqueada en consolidado");
        const { n, seq } = bump(s, cid, "investor");
        id = `${IDP[cid]}iv${n}`;
        const key = `${prefix(s, cid)}-IN-${pad(n, 3)}`;
        const ns = { ...s, seq, investors: [...s.investors, { beneficiaries: [], documents: [], rfc: "Por capturar", curp: "Por capturar", ...v, id, key, companyId: cid, createdAt: CUTOFF }] };
        return audit(ns, { companyId: cid, module: "Inversiones", action: "Alta de inversionista", folio: key, detail: v.name, result: "Éxito" });
      });
      return id;
    },

    addInvestment(v: Omit<Investment, "id" | "key" | "dueDate" | "companyId" | "investmentType"> & { investmentType?: string }, accountId?: string, reference?: string): string {
      let id = "";
      set((s0) => {
        let s = s0;
        const investor = s.investors.find((x) => x.id === v.investorId);
        if (!investor) return s;
        const err = guard(investor.companyId);
        if (err) return rejected(s, "Inversiones", err);
        const cid = investor.companyId;
        const a1 = bump(s, cid, "investment");
        s = { ...s, seq: a1.seq };
        const a2 = bump(s, cid, "invMov");
        s = { ...s, seq: a2.seq };
        id = `${IDP[cid]}in${pad(a1.n, 2)}`;
        const key = `${prefix(s, cid)}-INV-${pad(a1.n, 3)}`;
        const inv: Investment = { investmentType: "Inversión a plazo", ...v, id, key, companyId: cid, dueDate: addMonths(v.startDate, v.term), demo: true, scheduleReview: { status: "Pendiente de validar", rules: pendingInvestmentRules(v.frequency), generatedBy: actor(), generatedAt: nowStamp() } };
        const acc = s.accounts.find((x) => x.id === accountId && x.companyId === cid);
        const mv: InvestmentMovement = { id: `${IDP[cid]}im${pad(a2.n, 3)}`, companyId: cid, folio: `${prefix(s, cid)}-MI-${a2.n}`, investmentId: id, type: "Aportación", recordedAt: CUTOFF, paidAt: v.startDate, amountCents: v.principalCents, method: v.channel, accountId: acc?.id, bank: s.banks.find((b) => b.id === acc?.bankId)?.name, reference, status: "Emitido", notes: "Inversión recibida (simulación)" };
        s = { ...s, investments: [...s.investments, inv], investmentMovements: [...s.investmentMovements, mv] };
        if (v.channel === "efectivo") s = addCash(s, { companyId: cid, date: v.startDate, time: "17:20", direction: "entrada", origin: "Inversión", concept: `Aportación ${key}`, party: investor.name, reference: mv.folio, sourceType: "investmentMovement", sourceId: mv.id, amountCents: v.principalCents, operator: actor() });
        return audit(s, { companyId: cid, module: "Inversiones", action: "Alta de inversión", folio: key, detail: v.channel === "efectivo" ? "Recibida en efectivo" : "Recibida por transferencia", result: "Éxito" });
      });
      return id;
    },

    registerInvestmentMovement(v: {
      investmentId: string;
      type: Extract<InvestmentMovementType, "Rendimiento" | "Retiro de capital" | "Retiro total" | "Aportación">;
      paidAt: string;
      amountCents: number;
      grossCents?: number;
      vatCents?: number;
      withholdingCents?: number;
      dueDate?: string;
      method: PaymentMethod;
      accountId?: string;
      reference?: string;
      notes: string;
    }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const inv = s.investments.find((x) => x.id === v.investmentId);
        if (!inv) return s;
        const err = guard(inv.companyId);
        if (err) {
          result = { ok: false, reason: err };
          return rejected(s, "Inversiones", err);
        }
        const cid = inv.companyId;
        if (v.type.startsWith("Retiro")) {
          const capital = s.investmentMovements.filter((m) => m.investmentId === inv.id && m.status === "Emitido").reduce((x, m) => x + (m.type === "Aportación" ? m.amountCents : m.type.startsWith("Retiro") ? -m.amountCents : 0), 0);
          if (v.amountCents > capital) {
            result = { ok: false, reason: `El retiro excede el capital disponible en la simulación (${fmt(capital)}).` };
            return rejected(s, "Inversiones", "Retiro mayor al capital disponible");
          }
        }
        const investor = s.investors.find((x) => x.id === inv.investorId)!;
        const { n, seq } = bump(s, cid, "invMov");
        const id = `${IDP[cid]}im${pad(n, 3)}`;
        const acc = s.accounts.find((x) => x.id === v.accountId && x.companyId === cid);
        const mv: InvestmentMovement = { id, companyId: cid, folio: `${prefix(s, cid)}-MI-${n}`, investmentId: v.investmentId, type: v.type, recordedAt: CUTOFF, paidAt: v.paidAt, dueDate: v.dueDate, amountCents: v.amountCents, grossCents: v.grossCents, vatCents: v.vatCents, withholdingCents: v.withholdingCents, method: v.method, accountId: acc?.id, bank: s.banks.find((b) => b.id === acc?.bankId)?.name, reference: v.reference, status: "Emitido", notes: v.notes };
        s = { ...s, seq, investmentMovements: [...s.investmentMovements, mv], documents: [{ id: `recibo-inversion--${id}`, companyId: cid, type: "recibo-inversion", sourceId: id, date: v.paidAt, version: "v1.0", status: "Generado" }, ...s.documents] };
        if (v.method === "efectivo") {
          s = addCash(s, { companyId: cid, date: v.paidAt, time: "17:30", direction: v.type === "Aportación" ? "entrada" : "salida", origin: v.type === "Aportación" ? "Inversión" : v.type === "Rendimiento" ? "Rendimiento" : "Retiro", concept: `${v.type} ${inv.key}`, party: investor.name, reference: mv.folio, sourceType: "investmentMovement", sourceId: id, amountCents: v.amountCents, operator: actor() });
        }
        result = { ok: true, id };
        return audit(s, { companyId: cid, module: "Inversiones", action: `${v.type}`, folio: inv.key, detail: `${mv.folio} · ${fmt(v.amountCents)}`, result: "Éxito" });
      });
      return result;
    },

    /** Operación manual de caja para la empresa activa con caja habilitada. */
    addCashOperation(v: { direction: "entrada" | "salida"; concept: string; party: string; reference: string; amountCents: number; time: string }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const cid = getCompany();
        if (cid === "consolidado") {
          result = { ok: false, reason: "Vista consolidada de sólo consulta." };
          return rejected(s, "Caja", result.reason);
        }
        const profile = s.companies.find((c) => c.id === cid)!;
        if (!profile.cashEnabled) {
          result = { ok: false, reason: "La empresa activa no tiene caja física habilitada en el perfil de la empresa." };
          return s;
        }
        const ns = addCash(s, { companyId: cid, date: CUTOFF, time: v.time, direction: v.direction, origin: "Ajuste", concept: `${v.concept}`, party: v.party, reference: v.reference, amountCents: v.amountCents, operator: actor() });
        result = { ok: true, id: ns.cashMovements[ns.cashMovements.length - 1].id };
        return audit(ns, { companyId: cid, module: "Caja", action: "Operación de caja", folio: v.reference, detail: `${v.direction} · ${fmt(v.amountCents)}`, result: "Éxito" });
      });
      return result;
    },

    saveCashCut(date: string, countedCents: number, notes: string, expectedCents?: number, openingCents?: number): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const cid = getCompany();
        if (cid === "consolidado" || !s.companies.find((c) => c.id === cid)?.cashEnabled) {
          result = { ok: false, reason: "Corte no disponible en este contexto." };
          return s;
        }
        const others = s.cashCuts.filter((c) => !(c.date === date && c.companyId === cid));
        const id = `cc-${cid}-${date}`;
        const ns = { ...s, cashCuts: [...others, { id, companyId: cid, date, countedCents, expectedCents, openingCents, status: "Cerrado" as const, operator: actor(), notes }].sort((a, b) => a.date.localeCompare(b.date)) };
        result = { ok: true, id };
        const withDoc = { ...ns, documents: [{ id: `corte-caja--${cid}~${date}`, companyId: cid, type: "corte-caja" as const, sourceId: `${cid}~${date}`, date, version: "v1.0", status: "Generado" as const }, ...ns.documents.filter((d) => d.id !== `corte-caja--${cid}~${date}`)] };
        return audit(withDoc, { companyId: cid, module: "Caja", action: "Corte diario", folio: `CC-${date.replace(/-/g, "")}`, detail: "Corte de caja registrado", result: "Éxito" });
      });
      return result;
    },

    updateCompany(id: CompanyId, patch: Partial<CompanyProfile>) {
      set((s) => audit({ ...s, companies: s.companies.map((c) => (c.id === id ? { ...c, ...patch, id: c.id, folioPrefix: c.folioPrefix } : c)) }, { companyId: id, actor: actor(), module: "Catálogos", action: "Perfil de empresa actualizado", folio: id.toUpperCase(), detail: "Configuración provisional", result: "Éxito" }));
    },

    upsertCatalogItem(name: CatalogName, item: Omit<CatalogItem, "id"> & { id?: string }) {
      set((s) => {
        const list = s.catalogs[name];
        const exists = item.id && list.some((x) => x.id === item.id);
        const next = exists ? list.map((x) => (x.id === item.id ? { ...x, ...item, id: x.id } : x)) : [...list, { ...item, id: `c${list.length + 1}-${s.seq.audit}` }];
        return audit({ ...s, catalogs: { ...s.catalogs, [name]: next } }, { companyId: item.companyId === "ambas" ? "sistema" : item.companyId, actor: actor(), module: "Catálogos", action: exists ? "Elemento de catálogo editado" : "Elemento de catálogo agregado", folio: item.key, detail: `${name} · ${item.name}`, result: "Éxito" });
      });
    },

    setPermissions(p: PermissionMatrix) {
      set((s) => audit({ ...s, permissions: p }, { companyId: "sistema", actor: actor(), module: "Usuarios y permisos", action: "Permisos actualizados", folio: "—", detail: "Matriz de permisos", result: "Éxito" }));
    },

    upsertUser(u: Omit<DemoUser, "id" | "createdAt" | "lastActivity"> & { id?: string }) {
      set((s) => {
        if (u.id) return audit({ ...s, users: s.users.map((x) => (x.id === u.id ? { ...x, ...u, id: x.id } : x)) }, { companyId: "sistema", actor: actor(), module: "Usuarios y permisos", action: "Usuario editado", folio: u.username, detail: u.role, result: "Éxito" });
        const id = `u${s.users.length + 1}`;
        return audit({ ...s, users: [...s.users, { ...u, id, createdAt: CUTOFF, lastActivity: "—" }] }, { companyId: "sistema", actor: actor(), module: "Usuarios y permisos", action: "Usuario creado", folio: u.username, detail: u.role, result: "Éxito" });
      });
    },

    /* ======================= Gastos y gestiones ======================= */

    /**
     * Registra un gasto o gestión recuperable del acreditado. Se guarda como partida del crédito
     * (igual que los GTOS… de DetalleDocumentos en Access): no genera interés ni moratorio y no altera el capital.
     * Si la empresa pagó el gasto, se registra la salida real (caja o cuenta) UNA sola vez, vinculada al gasto.
     */
    registerExpense(v: {
      creditId: string;
      concept: string;
      kind: Extract<ConceptKind, "gastos" | "gps" | "seguro">;
      date: string;
      description: string;
      notes: string;
      amountCents: number;
      vatCents?: number;
      outflow?: { method: PaymentMethod; accountId?: string; reference?: string };
      attachmentId?: string;
    }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const credit = s.credits.find((c) => c.id === v.creditId);
        if (!credit) {
          result = { ok: false, reason: "Crédito inexistente" };
          return s;
        }
        const cid = credit.companyId;
        const g = guard(cid);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Gastos y gestiones", g);
        }
        if (!(v.amountCents > 0)) {
          result = { ok: false, reason: "El importe debe ser mayor a cero." };
          return s;
        }
        if (credit.closedStatus) {
          result = { ok: false, reason: `El crédito ${credit.key} está ${credit.closedStatus.toLowerCase()}; no admite cargos nuevos.` };
          return rejected(s, "Gastos y gestiones", "Gasto sobre crédito cerrado");
        }
        if (v.outflow?.accountId && !s.accounts.some((a) => a.id === v.outflow!.accountId && a.companyId === cid)) {
          result = { ok: false, reason: "La cuenta de salida no pertenece a la empresa del crédito." };
          return rejected(s, "Gastos y gestiones", "Cuenta de otra empresa");
        }
        const client = s.clients.find((c) => c.id === credit.clientId);
        const a = bumpX(s, cid, "expense");
        s = { ...s, seq: a.seq };
        const folio = `${prefix(s, cid)}-GG-${pad(a.n)}`;
        const id = `${IDP[cid]}gg${pad(a.n)}`;
        const n = s.installments.filter((r) => r.creditId === credit.id).reduce((x, r) => Math.max(x, r.n), 0) + 1;
        const outflow: NonNullable<Installment["expense"]>["outflow"] = v.outflow ? { method: v.outflow.method, accountId: v.outflow.accountId, reference: v.outflow.reference } : undefined;
        if (outflow?.method === "efectivo") {
          const before = s.cashMovements.length;
          s = addCash(s, { companyId: cid, date: v.date, time: nowTime(), direction: "salida", origin: "Gasto", concept: `${v.concept} · ${credit.key}`, party: client?.name ?? "", reference: folio, sourceType: "expense", sourceId: id, amountCents: v.amountCents + (v.vatCents ?? 0), operator: actor(), category: "gasto-recuperable" });
          if (s.cashMovements.length > before) outflow.cashMovementId = s.cashMovements[s.cashMovements.length - 1].id;
        } else if (outflow?.method === "transferencia" && outflow.accountId) {
          const l = bumpX(s, cid, "ledger");
          s = { ...s, seq: l.seq };
          const lm: LedgerMovement = { id: `${IDP[cid]}lm${pad(l.n, 5)}`, companyId: cid, folio: `${prefix(s, cid)}-MV-${l.n}`, date: v.date, time: nowTime(), type: "retiro", accountId: outflow.accountId, method: "transferencia", reference: outflow.reference ?? folio, amountCents: v.amountCents + (v.vatCents ?? 0), concept: `${v.concept} · ${credit.key}`, party: client?.name ?? "", sourceKey: credit.key, status: "Emitido", category: "gasto-recuperable", sourceType: "expense", sourceId: id, operator: actor(), origin: "sistema" };
          s = { ...s, ledgerMovements: [...(s.ledgerMovements ?? []), lm] };
          outflow.ledgerMovementId = lm.id;
        }
        const row: Installment = {
          id,
          companyId: cid,
          creditId: credit.id,
          docId: folio,
          n,
          concept: v.concept,
          kind: v.kind,
          dueDate: v.date,
          originalCents: v.amountCents,
          paidCents: 0,
          lateFeeCents: 0,
          lateFeePaidCents: 0,
          vatCents: v.vatCents ?? 0,
          vatPaidCents: 0,
          expense: { folio, date: v.date, description: v.description, notes: v.notes, createdBy: actor(), createdAt: nowStamp(), origin: "sistema", outflow, attachmentId: v.attachmentId },
        };
        s = { ...s, installments: [...s.installments, row] };
        result = { ok: true, id };
        return audit(s, { companyId: cid, module: "Gastos y gestiones", action: "Gasto registrado", folio, detail: `${credit.key} · ${v.concept} · ${fmt(v.amountCents)}`, result: "Éxito" });
      });
      return result;
    },

    /** Cancelación autorizada: el registro se conserva, deja de sumar al adeudo y se compensa su salida. */
    cancelExpense(id: string, reason: string): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const r = s.installments.find((x) => x.id === id);
        if (!r || !isExpenseKind(r.kind)) {
          result = { ok: false, reason: "Gasto inexistente" };
          return s;
        }
        const g = guard(r.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Gastos y gestiones", g);
        }
        if (r.expense?.cancelled) {
          result = { ok: false, reason: "El gasto ya está cancelado." };
          return s;
        }
        if (r.paidCents > 0 || (r.vatPaidCents ?? 0) > 0) {
          result = { ok: false, reason: "El gasto tiene recuperaciones registradas. Revierte primero los cobros correspondientes." };
          return rejected(s, "Gastos y gestiones", "Cancelación de gasto con recuperaciones");
        }
        if (!reason.trim()) {
          result = { ok: false, reason: "Indica el motivo de la cancelación." };
          return s;
        }
        // Sólo se cancela el DERECHO DE COBRO al cliente. La salida de tesorería (si la hubo) ocurrió y se conserva:
        // corregir un registro de tesorería erróneo o registrar un reembolso real son operaciones distintas y autorizadas.
        const folio = r.expense?.folio ?? r.docId ?? r.id;
        const base = r.expense ?? { folio, date: r.dueDate, description: "", notes: "", createdBy: "Sistema Access", createdAt: "", origin: "access" as const };
        s = { ...s, installments: s.installments.map((x) => (x.id === id ? { ...x, expense: { ...base, cancelled: { at: nowStamp(), by: actor(), reason } } } : x)) };
        result = { ok: true, id };
        return audit(s, { companyId: r.companyId, module: "Gastos y gestiones", action: "Gasto cancelado (derecho de cobro)", folio, detail: `${reason} · la salida de tesorería se conserva`, result: "Éxito" });
      });
      return result;
    },

    /**
     * Corrige un registro de tesorería ERRÓNEO asociado a un gasto (la salida nunca ocurrió o se capturó mal).
     * Banco: el movimiento del libro se marca Cancelado (no se borra). Caja: los movimientos son inmutables, así que
     * se registra un ajuste de corrección identificado como tal. Requiere autorización de Tesorería.
     */
    correctExpenseOutflow(id: string, reason: string): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const r = s.installments.find((x) => x.id === id);
        const o = r?.expense?.outflow;
        if (!r || !isExpenseKind(r.kind) || !o || (!o.ledgerMovementId && !o.cashMovementId)) {
          result = { ok: false, reason: "El gasto no tiene una salida de tesorería registrada en el sistema." };
          return s;
        }
        const g = guard(r.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Tesorería", g);
        }
        if (o.corrected) {
          result = { ok: false, reason: "La salida de este gasto ya fue corregida." };
          return s;
        }
        if (!reason.trim()) {
          result = { ok: false, reason: "Indica el motivo de la corrección." };
          return s;
        }
        const folio = r.expense!.folio;
        let adjustmentId: string | undefined;
        if (o.ledgerMovementId) {
          const lm = (s.ledgerMovements ?? []).find((l) => l.id === o.ledgerMovementId);
          if (lm && s.bankLines.some((b) => b.match?.type === "ledger" && b.match.id === lm.id && b.status === "Conciliado")) {
            result = { ok: false, reason: "La salida ya está conciliada con el estado de cuenta: deshaz primero la conciliación." };
            return rejected(s, "Tesorería", "Corrección de salida conciliada");
          }
          s = { ...s, ledgerMovements: (s.ledgerMovements ?? []).map((l) => (l.id === o.ledgerMovementId ? { ...l, status: "Cancelado" as const, cancelled: { at: nowStamp(), by: actor(), reason: `Registro erróneo: ${reason}` } } : l)) };
        }
        if (o.cashMovementId) {
          const cm = s.cashMovements.find((c) => c.id === o.cashMovementId);
          if (cm) {
            const before = s.cashMovements.length;
            s = addCash(s, { companyId: r.companyId, date: CUTOFF, time: nowTime(), direction: "entrada", origin: "Ajuste", concept: `Corrección de registro erróneo ${folio}`, party: cm.party, reference: `${folio}-CORR`, sourceType: "expense", sourceId: r.id, amountCents: cm.amountCents, operator: actor(), category: "gasto-recuperable" });
            if (s.cashMovements.length > before) adjustmentId = s.cashMovements[s.cashMovements.length - 1].id;
          }
        }
        const corrected = { at: nowStamp(), by: actor(), reason, adjustmentId };
        s = { ...s, installments: s.installments.map((x) => (x.id === id && x.expense?.outflow ? { ...x, expense: { ...x.expense, outflow: { ...x.expense.outflow, corrected } } } : x)) };
        result = { ok: true, id };
        return audit(s, { companyId: r.companyId, module: "Tesorería", action: "Corrección de salida de gasto", folio, detail: reason, result: "Éxito" });
      });
      return result;
    },

    /** Registra un reembolso REAL recibido de un tercero por un gasto (entrada real de dinero, no una cancelación). */
    registerExpenseRefund(id: string, v: { date: string; amountCents: number; method: PaymentMethod; accountId?: string; reference: string; notes: string }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const r = s.installments.find((x) => x.id === id);
        if (!r || !isExpenseKind(r.kind) || !r.expense) {
          result = { ok: false, reason: "Gasto inexistente" };
          return s;
        }
        const g = guard(r.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Tesorería", g);
        }
        const cid = r.companyId;
        const spent = r.originalCents + (r.vatCents ?? 0);
        const prev = (r.expense.refunds ?? []).reduce((x, f) => x + f.amountCents, 0);
        if (!(v.amountCents > 0) || prev + v.amountCents > spent) {
          result = { ok: false, reason: "El reembolso debe ser mayor a cero y no puede exceder el importe del gasto." };
          return s;
        }
        if (v.method === "transferencia" && !s.accounts.some((a) => a.id === v.accountId && a.companyId === cid)) {
          result = { ok: false, reason: "Selecciona la cuenta bancaria que recibió el reembolso." };
          return s;
        }
        const folio = r.expense.folio;
        const credit = s.credits.find((c) => c.id === r.creditId);
        const n = (r.expense.refunds ?? []).length + 1;
        let movementId: string | undefined;
        if (v.method === "efectivo") {
          const before = s.cashMovements.length;
          s = addCash(s, { companyId: cid, date: v.date, time: nowTime(), direction: "entrada", origin: "Ajuste", concept: `Reembolso de gasto ${folio}`, party: v.notes || "Proveedor", reference: v.reference || `${folio}-R${n}`, sourceType: "expense", sourceId: r.id, amountCents: v.amountCents, operator: actor(), category: "gasto-recuperable" });
          if (s.cashMovements.length > before) movementId = s.cashMovements[s.cashMovements.length - 1].id;
        } else if (v.accountId) {
          const l = bumpX(s, cid, "ledger");
          s = { ...s, seq: l.seq };
          const lm: LedgerMovement = { id: `${IDP[cid]}lm${pad(l.n, 5)}`, companyId: cid, folio: `${prefix(s, cid)}-MV-${l.n}`, date: v.date, time: nowTime(), type: "deposito", accountId: v.accountId, method: "transferencia", reference: v.reference || `${folio}-R${n}`, amountCents: v.amountCents, concept: `Reembolso de gasto ${folio}`, party: v.notes || "Proveedor", sourceKey: credit?.key ?? "", status: "Emitido", category: "gasto-recuperable", sourceType: "expense", sourceId: r.id, operator: actor(), origin: "sistema" };
          s = { ...s, ledgerMovements: [...(s.ledgerMovements ?? []), lm] };
          movementId = lm.id;
        }
        const refund = { id: `${r.id}-r${n}`, date: v.date, amountCents: v.amountCents, method: v.method, accountId: v.accountId, reference: v.reference, notes: v.notes, movementId, by: actor(), at: nowStamp() };
        s = { ...s, installments: s.installments.map((x) => (x.id === id && x.expense ? { ...x, expense: { ...x.expense, refunds: [...(x.expense.refunds ?? []), refund] } } : x)) };
        result = { ok: true, id };
        return audit(s, { companyId: cid, module: "Tesorería", action: "Reembolso de gasto recibido", folio, detail: `${(v.amountCents / 100).toFixed(2)} · ${v.method}`, result: "Éxito" });
      });
      return result;
    },

    /* ======================= Tesorería: libro de movimientos ======================= */

    addLedgerMovement(v: { type: "deposito" | "retiro"; accountId: string; date: string; concept: string; party: string; reference: string; amountCents: number; category: CashCategory; method: PaymentMethod | "otro" }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const acc = s.accounts.find((a) => a.id === v.accountId);
        if (!acc) {
          result = { ok: false, reason: "Cuenta inexistente" };
          return s;
        }
        const g = guard(acc.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Tesorería", g);
        }
        if (!(v.amountCents > 0) || !v.concept.trim()) {
          result = { ok: false, reason: "Captura concepto e importe mayor a cero." };
          return s;
        }
        const cid = acc.companyId;
        const l = bumpX(s, cid, "ledger");
        s = { ...s, seq: l.seq };
        const id = `${IDP[cid]}lm${pad(l.n, 5)}`;
        const folio = `${prefix(s, cid)}-MV-${l.n}`;
        s = { ...s, ledgerMovements: [...(s.ledgerMovements ?? []), { id, companyId: cid, folio, date: v.date, time: nowTime(), type: v.type, accountId: v.accountId, method: v.method, reference: v.reference, amountCents: v.amountCents, concept: v.concept, party: v.party, status: "Emitido", category: v.category, sourceType: "manual", operator: actor(), origin: "sistema" }] };
        result = { ok: true, id };
        return audit(s, { companyId: cid, module: "Tesorería", action: v.type === "deposito" ? "Depósito registrado" : "Retiro registrado", folio, detail: `${acc.alias} · ${v.concept} · ${fmt(v.amountCents)}`, result: "Éxito" });
      });
      return result;
    },

    cancelLedgerMovement(id: string, reason: string): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const l = (s.ledgerMovements ?? []).find((x) => x.id === id);
        if (!l || l.status !== "Emitido") {
          result = { ok: false, reason: "Sólo se cancelan movimientos emitidos." };
          return s;
        }
        const g = guard(l.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Tesorería", g);
        }
        if (l.sourceType === "expense") {
          result = { ok: false, reason: "Este movimiento pertenece a un gasto recuperable: cancélalo desde Gastos y gestiones." };
          return s;
        }
        if ((s.bankLines ?? []).some((b) => b.match?.type === "ledger" && b.match.id === id)) {
          result = { ok: false, reason: "El movimiento está conciliado con el banco. Deshaz la conciliación primero." };
          return s;
        }
        result = { ok: true, id };
        const ns = { ...s, ledgerMovements: s.ledgerMovements.map((x) => (x.id === id ? { ...x, status: "Cancelado" as const, cancelled: { at: nowStamp(), by: actor(), reason } } : x)) };
        return audit(ns, { companyId: l.companyId, module: "Tesorería", action: "Movimiento cancelado", folio: l.folio, detail: reason, result: "Éxito" });
      });
      return result;
    },

    /* ======================= Conciliación bancaria ======================= */

    /**
     * Confirma la importación ya interpretada (la vista previa se hace en el navegador). La operación es atómica:
     * se recalculan las huellas y se descartan duplicados contra todo lo importado antes en la misma cuenta.
     */
    importBankStatement(v: { accountId: string; fileName: string; fileHash: string; mapping: CsvMapping; invalid: number; lines: { date: string; concept: string; reference: string; depositCents: number; withdrawalCents: number; balanceCents?: number }[] }): WriteResult & { imported?: number; duplicates?: number } {
      let result: WriteResult & { imported?: number; duplicates?: number } = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const acc = s.accounts.find((a) => a.id === v.accountId);
        if (!acc) {
          result = { ok: false, reason: "Cuenta inexistente" };
          return s;
        }
        const g = guard(acc.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Conciliación bancaria", g);
        }
        const cid = acc.companyId;
        const existing = new Set((s.bankLines ?? []).filter((l) => l.accountId === acc.id).map((l) => l.fingerprint));
        if ((s.bankImports ?? []).some((b) => b.accountId === acc.id && b.fileHash === v.fileHash)) {
          result = { ok: false, reason: "Este archivo ya fue importado en la cuenta seleccionada." };
          return rejected(s, "Conciliación bancaria", "Archivo duplicado");
        }
        const valid = v.lines.filter((l) => /^\d{4}-\d{2}-\d{2}$/.test(l.date) && (l.depositCents > 0) !== (l.withdrawalCents > 0) && l.depositCents >= 0 && l.withdrawalCents >= 0);
        if (!valid.length) {
          result = { ok: false, reason: "El archivo no tiene movimientos válidos para importar." };
          return s;
        }
        const a = bumpX(s, cid, "bankImport");
        s = { ...s, seq: a.seq };
        const importId = `${IDP[cid]}bi${pad(a.n)}`;
        const seen = new Map<string, number>();
        const lines: BankLine[] = [];
        let dup = 0;
        valid.forEach((l, i) => {
          const base = bankFingerprint(acc.id, l);
          const occ = seen.get(base) ?? 0;
          seen.set(base, occ + 1);
          const fp = bankFingerprint(acc.id, l, occ);
          if (existing.has(fp)) {
            dup++;
            return;
          }
          lines.push({ id: `${importId}-${pad(i + 1)}`, companyId: cid, importId, accountId: acc.id, date: l.date, concept: l.concept.slice(0, 300), reference: l.reference.slice(0, 120), depositCents: l.depositCents, withdrawalCents: l.withdrawalCents, balanceCents: l.balanceCents, fingerprint: fp, status: "Pendiente" });
        });
        const dates = valid.map((l) => l.date).sort();
        const imp: BankImport = { id: importId, companyId: cid, folio: `${prefix(s, cid)}-EB-${a.n}`, accountId: acc.id, fileName: v.fileName.slice(0, 160), fileHash: v.fileHash, importedAt: nowStamp(), importedBy: actor(), periodFrom: dates[0], periodTo: dates[dates.length - 1], rows: v.lines.length + v.invalid, valid: lines.length, invalid: v.invalid + (v.lines.length - valid.length), duplicates: dup, mapping: v.mapping };
        s = { ...s, bankImports: [...(s.bankImports ?? []), imp], bankLines: [...(s.bankLines ?? []), ...lines] };
        result = { ok: true, id: importId, imported: lines.length, duplicates: dup };
        return audit(s, { companyId: cid, module: "Conciliación bancaria", action: "Estado de cuenta importado", folio: imp.folio, detail: `${acc.alias} · ${lines.length} movimientos · ${dup} duplicados omitidos`, result: "Éxito" });
      });
      return result;
    },

    /** Confirmación manual: nunca se concilia automáticamente. */
    confirmMatch(lineId: string, target: { type: ReconMatchType; id: string }, note?: string): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const line = (s.bankLines ?? []).find((l) => l.id === lineId);
        if (!line) {
          result = { ok: false, reason: "Movimiento bancario inexistente" };
          return s;
        }
        const g = guard(line.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Conciliación bancaria", g);
        }
        const closed = closedPeriod(s, line);
        if (closed) {
          result = { ok: false, reason: `La línea pertenece al periodo cerrado ${closed.folio}; no puede modificarse.` };
          return rejected(s, "Conciliación bancaria", "Línea en periodo cerrado");
        }
        if (line.match) {
          result = { ok: false, reason: "La línea ya está conciliada. Deshaz primero la conciliación (queda en bitácora)." };
          return s;
        }
        if ((s.bankLines ?? []).some((l) => l.id !== lineId && l.match?.type === target.type && l.match.id === target.id)) {
          result = { ok: false, reason: "Ese movimiento del sistema ya está conciliado con otra línea del banco." };
          return s;
        }
        let label = "";
        let amount = 0;
        let ok = false;
        if (target.type === "collection") {
          const c = s.collections.find((x) => x.id === target.id && x.companyId === line.companyId && x.accountId === line.accountId && x.status === "Emitido");
          if (c) [ok, amount, label] = [true, collectionTotal(c), `Cobro ${c.folio}`];
        } else if (target.type === "investmentMovement") {
          const m = s.investmentMovements.find((x) => x.id === target.id && x.companyId === line.companyId && x.accountId === line.accountId && x.status === "Emitido");
          if (m) [ok, amount, label] = [true, m.amountCents, `${m.type} ${m.folio}`];
        } else if (target.type === "ledger") {
          const m = (s.ledgerMovements ?? []).find((x) => x.id === target.id && x.companyId === line.companyId && x.accountId === line.accountId && x.status === "Emitido");
          if (m) [ok, amount, label] = [true, m.amountCents, `${m.folio} · ${m.concept}`];
        }
        if (!ok) {
          result = { ok: false, reason: "El movimiento del sistema no existe, está cancelado o pertenece a otra cuenta." };
          return rejected(s, "Conciliación bancaria", "Coincidencia inválida");
        }
        // Un depósito sólo concilia con una entrada y un retiro con una salida.
        const sysDir = accountMovements(s, line.accountId).find((m) => m.type === target.type && m.id === target.id)?.direction;
        if (sysDir !== (line.depositCents ? "deposito" : "retiro")) {
          result = { ok: false, reason: "La dirección no coincide: un depósito sólo concilia con una entrada y un retiro con una salida." };
          return rejected(s, "Conciliación bancaria", "Dirección distinta");
        }
        const bankAmount = line.depositCents || line.withdrawalCents;
        const status = amount === bankAmount ? ("Conciliado" as const) : ("Diferencia detectada" as const);
        result = { ok: true, id: lineId };
        const ns = { ...s, bankLines: s.bankLines.map((l) => (l.id === lineId ? { ...l, status, notes: note ?? l.notes, match: { type: target.type, id: target.id, label, amountCents: amount, confirmedBy: actor(), confirmedAt: nowStamp() } } : l)) };
        return audit(ns, { companyId: line.companyId, module: "Conciliación bancaria", action: status === "Conciliado" ? "Coincidencia confirmada" : "Coincidencia con diferencia", folio: lineId, detail: `${label} · banco ${fmt(bankAmount)} · sistema ${fmt(amount)}`, result: "Éxito" });
      });
      return result;
    },

    unmatchLine(lineId: string, reason: string): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const line = (s.bankLines ?? []).find((l) => l.id === lineId);
        if (!line?.match) {
          result = { ok: false, reason: "La línea no está conciliada." };
          return s;
        }
        const g = guard(line.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Conciliación bancaria", g);
        }
        const closedU = closedPeriod(s, line);
        if (closedU) {
          result = { ok: false, reason: `La línea pertenece al periodo cerrado ${closedU.folio}; no puede modificarse.` };
          return rejected(s, "Conciliación bancaria", "Línea en periodo cerrado");
        }
        if (!reason.trim()) {
          result = { ok: false, reason: "Indica el motivo para deshacer la conciliación." };
          return s;
        }
        result = { ok: true, id: lineId };
        const ns = { ...s, bankLines: s.bankLines.map((l) => (l.id === lineId ? { ...l, status: "Pendiente" as const, match: undefined, notes: reason ? `${l.notes ? `${l.notes} · ` : ""}Conciliación deshecha: ${reason}` : l.notes } : l)) };
        return audit(ns, { companyId: line.companyId, module: "Conciliación bancaria", action: "Conciliación deshecha", folio: lineId, detail: `${line.match.label} · ${reason || "Sin motivo"}`, result: "Éxito" });
      });
      return result;
    },

    /** Clasifica una línea sin coincidencia. No crea cobros ni movimientos automáticamente. */
    classifyLine(lineId: string, v: { status: "Pendiente" | "No identificado" | "Requiere revisión"; classification: string; notes: string }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const line = (s.bankLines ?? []).find((l) => l.id === lineId);
        if (!line) {
          result = { ok: false, reason: "Movimiento bancario inexistente" };
          return s;
        }
        const g = guard(line.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Conciliación bancaria", g);
        }
        if (line.match) {
          result = { ok: false, reason: "La línea está conciliada. Deshaz la conciliación para clasificarla." };
          return s;
        }
        const closedC = closedPeriod(s, line);
        if (closedC) {
          result = { ok: false, reason: `La línea pertenece al periodo cerrado ${closedC.folio}; no puede modificarse.` };
          return rejected(s, "Conciliación bancaria", "Línea en periodo cerrado");
        }
        result = { ok: true, id: lineId };
        const ns = { ...s, bankLines: s.bankLines.map((l) => (l.id === lineId ? { ...l, status: v.status, classification: v.classification.slice(0, 120), notes: v.notes.slice(0, 500) } : l)) };
        return audit(ns, { companyId: line.companyId, module: "Conciliación bancaria", action: "Línea clasificada", folio: lineId, detail: `${v.status} · ${v.classification}`, result: "Éxito" });
      });
      return result;
    },

    closeReconciliation(v: { accountId: string; periodFrom: string; periodTo: string; notes: string }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const acc = s.accounts.find((a) => a.id === v.accountId);
        if (!acc) {
          result = { ok: false, reason: "Cuenta inexistente" };
          return s;
        }
        const g = guard(acc.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Conciliación bancaria", g);
        }
        if (v.periodFrom > v.periodTo) {
          result = { ok: false, reason: "El periodo es inválido." };
          return s;
        }
        const overlap = (s.reconciliations ?? []).find((r) => r.accountId === acc.id && r.periodFrom <= v.periodTo && v.periodFrom <= r.periodTo);
        if (overlap) {
          result = { ok: false, reason: `El periodo se traslapa con el cierre ${overlap.folio} (${overlap.periodFrom} a ${overlap.periodTo}).` };
          return rejected(s, "Conciliación bancaria", "Cierre traslapado");
        }
        const lines = (s.bankLines ?? []).filter((l) => l.accountId === acc.id && l.date >= v.periodFrom && l.date <= v.periodTo);
        if (!lines.length) {
          result = { ok: false, reason: "No hay movimientos bancarios importados en ese periodo." };
          return s;
        }
        const cid = acc.companyId;
        const a = bumpX(s, cid, "recon");
        s = { ...s, seq: a.seq };
        const id = `${IDP[cid]}rc${pad(a.n)}`;
        const folio = `${prefix(s, cid)}-CB-CONC-${a.n}`;
        const reconciled = lines.filter((l) => l.status === "Conciliado").length;
        const difference = lines.filter((l) => l.status === "Diferencia detectada" && l.match).reduce((x, l) => x + ((l.depositCents || l.withdrawalCents) - (l.match?.amountCents ?? 0)), 0);
        s = { ...s, reconciliations: [...(s.reconciliations ?? []), { id, companyId: cid, folio, accountId: acc.id, periodFrom: v.periodFrom, periodTo: v.periodTo, closedAt: nowStamp(), closedBy: actor(), lines: lines.length, reconciled, pending: lines.length - reconciled, depositsCents: lines.reduce((x, l) => x + l.depositCents, 0), withdrawalsCents: lines.reduce((x, l) => x + l.withdrawalCents, 0), differenceCents: difference, notes: v.notes }] };
        result = { ok: true, id };
        return audit(s, { companyId: cid, module: "Conciliación bancaria", action: "Conciliación registrada", folio, detail: `${acc.alias} · ${reconciled}/${lines.length} conciliados`, result: "Éxito" });
      });
      return result;
    },

    /* ======================= Archivos y checklist documental ======================= */

    /**
     * Registra el archivo que la API ya guardó y validó (tamaño, tipo real, huella). No se invoca
     * directamente desde el navegador: sólo desde la ruta protegida de carga de archivos.
     */
    registerFile(f: { id: string; name: string; mime: string; size: number; sha256: string; entityType: FileEntity; entityId: string; docId?: string; replaceReason?: string }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const owner =
          f.entityType === "client" ? s.clients.find((c) => c.id === f.entityId) :
          f.entityType === "credit" ? s.credits.find((c) => c.id === f.entityId) :
          f.entityType === "expense" ? s.installments.find((c) => c.id === f.entityId) :
          f.entityType === "investor" ? s.investors.find((c) => c.id === f.entityId) :
          f.entityType === "investment" ? s.investments.find((c) => c.id === f.entityId) :
          s.guarantees.find((c) => c.id === f.entityId);
        if (!owner) {
          result = { ok: false, reason: "El expediente al que se adjunta no existe." };
          return s;
        }
        const g = guard(owner.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Documentos", g);
        }
        const cid = owner.companyId;
        const previous = (s.files ?? []).filter((x) => x.entityType === f.entityType && x.entityId === f.entityId && x.status === "Vigente" && (f.docId ? x.docId === f.docId : f.entityType === "expense"));
        if (previous.length && !f.replaceReason?.trim()) {
          result = { ok: false, reason: "Ya existe un archivo vigente: indica el motivo del reemplazo." };
          return s;
        }
        const file: StoredFile = { id: f.id, companyId: cid, name: f.name.slice(0, 160), mime: f.mime, size: f.size, sha256: f.sha256, uploadedAt: nowStamp(), uploadedBy: actor(), entityType: f.entityType, entityId: f.entityId, docId: f.docId, status: "Vigente" };
        s = { ...s, files: [...(s.files ?? []).map((x) => (previous.includes(x) ? { ...x, status: "Reemplazado" as const, replacedReason: f.replaceReason } : x)), file] };
        if (f.entityType === "client" && f.docId) {
          s = { ...s, clients: s.clients.map((c) => (c.id === f.entityId ? { ...c, documents: c.documents.map((d) => (d.id === f.docId ? { ...d, status: "Disponible" as const, updatedAt: CUTOFF, fileId: file.id, uploadedBy: actor() } : d)) } : c)) };
        }
        if (f.entityType === "expense") {
          s = { ...s, installments: s.installments.map((r) => (r.id === f.entityId && r.expense ? { ...r, expense: { ...r.expense, attachmentId: file.id } } : r)) };
        }
        result = { ok: true, id: file.id };
        return audit(s, { companyId: cid, module: "Documentos", action: previous.length ? "Archivo reemplazado" : "Archivo cargado", folio: f.docId ?? f.entityId, detail: `${file.name} · ${(f.size / 1024).toFixed(0)} KB${f.replaceReason ? ` · Motivo: ${f.replaceReason}` : ""}`, result: "Éxito" });
      });
      return result;
    },

    setClientDocStatus(clientId: string, docId: string, status: "Pendiente" | "En revisión" | "No aplica", notes: string): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const c = s.clients.find((x) => x.id === clientId);
        if (!c || !c.documents.some((d) => d.id === docId)) {
          result = { ok: false, reason: "Documento inexistente" };
          return s;
        }
        const g = guard(c.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Documentos", g);
        }
        result = { ok: true, id: docId };
        const ns = { ...s, clients: s.clients.map((x) => (x.id === clientId ? { ...x, documents: x.documents.map((d) => (d.id === docId ? { ...d, status, notes, updatedAt: CUTOFF, uploadedBy: actor() } : d)) } : x)) };
        return audit(ns, { companyId: c.companyId, module: "Documentos", action: "Estatus de documento", folio: c.key, detail: `${c.documents.find((d) => d.id === docId)!.label} · ${status}`, result: "Éxito" });
      });
      return result;
    },

    /* ======================= Notificaciones ======================= */

    markNotificationsRead(keys: string[]): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const cid = getCompany();
        if (cid === "consolidado") {
          result = { ok: false, reason: "Selecciona una empresa para marcar notificaciones." };
          return s;
        }
        const uid = getUserId();
        const have = new Set((s.notificationReads ?? []).filter((r) => r.userId === uid).map((r) => r.key));
        const fresh = [...new Set(keys)].filter((k) => k && !have.has(k)).slice(0, 500);
        result = { ok: true, id: String(fresh.length) };
        if (!fresh.length) return s;
        const at = nowStamp();
        return { ...s, notificationReads: [...(s.notificationReads ?? []), ...fresh.map((key) => ({ id: `nr-${uid}-${key}`.slice(0, 200), companyId: cid, userId: uid, key, readAt: at }))] };
      });
      return result;
    },

    /* ======================= Documentos contractuales ======================= */

    /** Revisión autorizada del calendario de un crédito nuevo (no recalcula importes: deja constancia de la validación). */
    authorizeCreditSchedule(id: string, notes: string): WriteResult {
      return authorizeSchedule("credit", id, notes);
    },
    authorizeInvestmentSchedule(id: string, notes: string): WriteResult {
      return authorizeSchedule("investment", id, notes);
    },

    /** Revisión de un cargo suelto migrado: reclasifica el concepto sin modificar el importe ni el recibo. */
    reviewCollectionExtra(collectionId: string, extraId: string, v: { kind: ConceptKind; note: string }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const c = s.collections.find((x) => x.id === collectionId);
        const e = c?.extras?.find((x) => x.id === extraId);
        if (!c || !e) {
          result = { ok: false, reason: "Cargo inexistente" };
          return s;
        }
        const g = guard(c.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Cobranza", g);
        }
        if (v.note.trim().length < 3) {
          result = { ok: false, reason: "Anota el motivo de la clasificación." };
          return s;
        }
        const review = { by: actor(), at: nowStamp(), note: v.note.trim(), previousKind: e.kind };
        const ns = { ...s, collections: s.collections.map((x) => (x.id === collectionId ? { ...x, extras: x.extras.map((y) => (y.id === extraId ? { ...y, kind: v.kind, legacyReview: false, review } : y)) } : x)) };
        result = { ok: true, id: collectionId };
        return audit(ns, { companyId: c.companyId, module: "Cobranza", action: "Cargo suelto revisado", folio: c.folio, detail: `${e.label} · ${e.kind ?? "otro"} → ${v.kind} · ${v.note.trim().slice(0, 120)}`, result: "Éxito" });
      });
      return result;
    },

    generateDocument(v: { sourceType: "credit" | "investment"; sourceId: string; type: TemplateType; addendum?: { reason: string; effectiveDate: string; changes: string } }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s0) => {
        let s = s0;
        const src = v.sourceType === "credit" ? s.credits.find((c) => c.id === v.sourceId) : s.investments.find((i) => i.id === v.sourceId);
        if (!src) {
          result = { ok: false, reason: "Operación inexistente" };
          return s;
        }
        const g = guard(src.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Documentos", g);
        }
        const tpl = pickTemplate(allTemplates(s), src.companyId, v.type);
        if (!tpl) {
          result = { ok: false, reason: "No hay plantilla para este documento." };
          return s;
        }
        if (v.type === "addendum-inversion" && (!v.addendum?.reason.trim() || !v.addendum.changes.trim() || !v.addendum.effectiveDate)) {
          result = { ok: false, reason: "El addendum requiere motivo, fecha efectiva y condiciones modificadas." };
          return s;
        }
        const extra = v.addendum ? { addendum_motivo: v.addendum.reason, addendum_vigencia: v.addendum.effectiveDate, addendum_cambios: v.addendum.changes } : undefined;
        const snapshot = templateData(s, v.sourceType, v.sourceId, extra);
        if (tpl.status === "Oficial" && src.scheduleReview?.status === "Pendiente de validar") {
          result = { ok: false, reason: "El calendario de esta operación está pendiente de validar: sólo pueden generarse borradores hasta que se autorice." };
          return rejected(s, "Documentos", "Documento oficial con calendario pendiente de validar");
        }
        const missing = missingFields(tpl, snapshot);
        if (missing.length && tpl.status === "Oficial") {
          result = { ok: false, reason: `Faltan datos obligatorios: ${missing.join(", ")}.` };
          return rejected(s, "Documentos", `Documento sin datos obligatorios (${missing.length})`);
        }
        const cid = src.companyId;
        const a = bumpX(s, cid, "doc");
        s = { ...s, seq: a.seq };
        const id = `${IDP[cid]}gd${pad(a.n)}`;
        const folio = `${prefix(s, cid)}-DOC-${pad(a.n)}`;
        // El addendum documenta una modificación; NO altera los términos financieros registrados de la inversión.
        const doc: GeneratedDoc = { id, companyId: cid, folio, type: v.type, templateId: tpl.id, templateVersion: tpl.version, templateStatus: tpl.status, sourceType: v.sourceType, sourceId: v.sourceId, generatedAt: nowStamp(), generatedBy: actor(), snapshot, status: tpl.status === "Oficial" ? "Emitido" : "Prueba sin validez", addendum: v.addendum };
        s = { ...s, generatedDocs: [...(s.generatedDocs ?? []), doc] };
        result = { ok: true, id };
        return audit(s, { companyId: cid, module: "Documentos", action: "Documento generado", folio, detail: `${TEMPLATE_LABEL[v.type]} · ${src.key} · plantilla ${tpl.version}${tpl.status === "Borrador" ? " (borrador sin validez)" : ""}`, result: "Éxito" });
      });
      return result;
    },

    cancelGeneratedDoc(id: string, reason: string): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        const d = (s.generatedDocs ?? []).find((x) => x.id === id);
        if (!d || d.status === "Cancelado") {
          result = { ok: false, reason: "Documento inexistente o ya cancelado." };
          return s;
        }
        const g = guard(d.companyId);
        if (g) {
          result = { ok: false, reason: g };
          return rejected(s, "Documentos", g);
        }
        result = { ok: true, id };
        const ns = { ...s, generatedDocs: s.generatedDocs.map((x) => (x.id === id ? { ...x, status: "Cancelado" as const } : x)) };
        return audit(ns, { companyId: d.companyId, module: "Documentos", action: "Documento cancelado", folio: d.folio, detail: reason, result: "Éxito" });
      });
      return result;
    },

    /** Cada cambio crea una versión nueva; las versiones anteriores se conservan para los documentos ya emitidos. */
    saveTemplate(t: { type: TemplateType; companyId: CompanyId | "ambas"; title: string; body: string; requiredFields: string[]; status: "Borrador" | "Oficial" }): WriteResult {
      let result: WriteResult = { ok: false, reason: "" };
      set((s) => {
        if (getCompany() === "consolidado" && t.companyId !== "ambas") {
          result = { ok: false, reason: "Selecciona la empresa de la plantilla." };
          return s;
        }
        if (t.companyId !== "ambas" && t.companyId !== getCompany()) {
          result = { ok: false, reason: "La plantilla pertenece a otra empresa." };
          return rejected(s, "Plantillas", "Plantilla de otra empresa");
        }
        if (!t.body.trim()) {
          result = { ok: false, reason: "La plantilla no puede estar vacía." };
          return s;
        }
        const same = allTemplates(s).filter((x) => x.type === t.type && x.companyId === t.companyId);
        const major = same.reduce((x, y) => Math.max(x, Number.parseInt(y.version, 10) || 0), 0) + 1;
        const version = `${major}.0${t.status === "Borrador" ? "-borrador" : ""}`;
        const id = `tpl-${t.type}-${t.companyId}-${major}`;
        const tpl: DocTemplate = { id, companyId: t.companyId, type: t.type, title: t.title, version, status: t.status, body: t.body, requiredFields: t.requiredFields, updatedAt: nowStamp(), updatedBy: actor() };
        result = { ok: true, id };
        return audit({ ...s, templates: [...(s.templates ?? []), tpl] }, { companyId: t.companyId === "ambas" ? "sistema" : t.companyId, module: "Plantillas", action: "Versión de plantilla", folio: id, detail: `${TEMPLATE_LABEL[t.type]} · v${version} · ${t.status}`, result: "Éxito" });
      });
      return result;
    },

    logView(module: string, folio: string, detail: string) {
      set((s) => audit(s, { companyId: getCompany(), module, action: "Consulta", folio, detail, result: "Consulta" }));
    },
  };
}

