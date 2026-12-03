import { addMonths, CUTOFF, money, nowStamp, nowTime } from "./format";
import { buildSchedule } from "./schedule";
import { collectionTotal } from "./selectors";
import type {
  Allocation,
  AuditEvent,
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

export function makeActions(set: (fn: (s: DemoState) => DemoState) => void, getCompany: () => CompanyContext, getActor: () => string = () => "Sistema") {
  const actor = () => getActor();
  const prefix = (s: DemoState, cid: CompanyId) => s.companies.find((c) => c.id === cid)!.folioPrefix;
  const audit = (s: DemoState, e: Omit<AuditEvent, "id" | "at" | "actor"> & { at?: string; actor?: string }): DemoState => {
    const n = s.seq.audit + 1;
    return { ...s, seq: { ...s.seq, audit: n }, audit: [{ id: `ev${n}`, at: e.at ?? nowStamp(), actor: e.actor ?? actor(), ...e }, ...s.audit] };
  };
  const bump = (s: DemoState, cid: CompanyId, k: keyof DemoState["seq"]["apsara"]) => {
    const n = s.seq[cid][k] + 1;
    return { n, seq: { ...s.seq, [cid]: { ...s.seq[cid], [k]: n } } as DemoState["seq"] };
  };
  const addCash = (s: DemoState, c: Omit<CashMovement, "id" | "folio">): DemoState => {
    const cid = c.companyId;
    const profile = s.companies.find((x) => x.id === cid)!;
    if (!profile.cashEnabled) return s; // la caja física sólo existe si el perfil la habilita
    const { n, seq } = bump(s, cid, "cash");
    return { ...s, seq, cashMovements: [...s.cashMovements, { ...c, id: `${IDP[cid]}cj${pad(n)}`, folio: `${prefix(s, cid)}-CJ-${n}` }] };
  };
  /** Barrera de escritura: ninguna operación desde la vista consolidada ni hacia otra empresa. */
  const guard = (cid: CompanyId): string | null => {
    const ctx = getCompany();
    if (ctx === "consolidado") return "La vista consolidada es sólo de consulta. Selecciona APSARA o ASHIR para operar.";
    if (ctx !== cid) return "El registro pertenece a otra empresa. Cambia de empresa para operar sobre él.";
    return null;
  };
  const rejected = (s: DemoState, module: string, reason: string): DemoState =>
    audit(s, { companyId: getCompany(), module, action: "Operación rechazada", folio: "—", detail: reason, result: "Rechazado" });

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
        const inv: Investment = { investmentType: "Inversión a plazo", ...v, id, key, companyId: cid, dueDate: addMonths(v.startDate, v.term), demo: true };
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

    logView(module: string, folio: string, detail: string) {
      set((s) => audit(s, { companyId: getCompany(), module, action: "Consulta", folio, detail, result: "Consulta" }));
    },
  };
}

