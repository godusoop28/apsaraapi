import { z } from "zod";
import type { PermissionAction } from "../domain/types";

/**
 * Lista blanca de operaciones que el front puede pedir a la API, con:
 *  - el módulo y la acción del permiso requerido (matriz de permisos por rol),
 *  - la validación de los argumentos.
 * Cualquier operación fuera de esta lista se rechaza.
 */

const str = (max = 500) => z.string().max(max);
const optStr = (max = 500) => z.string().max(max).optional().nullable().transform((v) => v ?? undefined);
const id = z.string().min(1).max(80);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida");
const hhmm = z.string().regex(/^\d{2}:\d{2}$/, "Hora inválida");
const cents = z.number().int().min(0).max(1e13);
const method = z.enum(["efectivo", "transferencia"]);
const rate = z.object({ value: z.number().min(0).max(1000), period: z.enum(["mensual", "anual"]) });
/** Frecuencias de pago que se pueden capturar («Por confirmar» sólo existe para valores migrados de Access). */
const frequency = z.enum(["Mensual", "Bimestral", "Trimestral", "Semestral", "Anual", "Al vencimiento", "Personalizada"]);
const yieldApplication = z.object({ n: z.number().int().min(1).max(1200), cents: z.number().int().min(1).max(1e13), docId: optStr(80) }).strict();
const requestId = z.string().min(8).max(80).regex(/^[A-Za-z0-9_.:-]+$/, "Identificador de solicitud inválido");

/** Objeto libre pero acotado (perfiles de cliente/inversionista con datos anidados). */
const bounded = z.record(z.string().max(60), z.unknown()).superRefine((v, ctx) => {
  if (JSON.stringify(v).length > 60_000) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Registro demasiado grande" });
});

const extra = z.object({ id: str(80), label: str(200), cents, kind: z.enum(["capital", "interes", "gps", "seguro", "gastos", "otro"]).optional(), vatCents: cents.optional() });
const allocation = z.object({
  installmentId: id,
  concept: str(200),
  dueDate: z.string().max(20),
  kind: z.enum(["capital", "interes", "gps", "seguro", "gastos", "otro"]).optional(),
  toBalanceCents: cents,
  toLateFeeCents: cents,
  toVatCents: cents.optional(),
});

const guaranteeFields = z.object({
  type: z.enum(["Vehículo", "Inmueble", "Maquinaria", "Otro"]),
  description: str(1000),
  identifier: str(200),
  valueCents: cents,
  appraisalDate: z.string().max(20),
  documentRef: str(200),
  status: z.enum(["Vigente", "En revisión", "Liberada"]),
  risk: z.enum(["Bajo", "Medio", "Alto"]),
  photos: z.number().int().min(0).max(1000).optional(),
  vehicle: bounded.optional(),
  notes: str(2000),
  insurance: z.object({ policy: str(100), insurer: str(200), startDate: isoDate.optional(), expiresAt: isoDate.optional(), notes: optStr(1000) }).optional(),
  gps: z.object({ provider: str(200), device: str(200), startDate: isoDate.optional(), expiresAt: isoDate.optional(), notes: optStr(1000) }).optional(),
});

const csvMapping = z.object({
  delimiter: z.enum([",", ";", "\t", "|"]),
  dateFormat: z.enum(["DD/MM/AAAA", "AAAA-MM-DD", "MM/DD/AAAA", "DD-MM-AAAA"]),
  headerRow: z.boolean(),
  date: z.number().int().min(-1).max(100),
  concept: z.number().int().min(-1).max(100),
  reference: z.number().int().min(-1).max(100),
  deposit: z.number().int().min(-1).max(100),
  withdrawal: z.number().int().min(-1).max(100),
  amount: z.number().int().min(-1).max(100),
  balance: z.number().int().min(-1).max(100),
  decimalComma: z.boolean(),
});
const templateType = z.enum(["solicitud-prestamo", "contrato-prestamo", "caratula", "pagare", "contrato-inversion", "addendum-inversion"]);
const signedCents = z.number().int().min(-1e13).max(1e13);
const officialDocType = z.enum(["solicitud-credito-pf", "solicitud-credito-pm", "pagare-oficial", "compraventa-vehiculo", "autorizacion-efectivo", "recibo-efectivo", "solicitud-inversion", "contrato-mutuo"]);
const refId = z.string().min(1).max(80).regex(/^[A-Za-z0-9._:-]+$/);
const fileId = z.string().regex(/^f-[a-f0-9]{24}$/);
const officialCtx = z.object({
  type: officialDocType,
  sourceId: refId,
  guaranteeId: refId.optional(),
  operationId: refId.optional(),
  guarantorId: refId.optional(),
  asOf: isoDate.optional(),
  manual: z.record(z.string().regex(/^[A-Za-z0-9]{1,40}$/), z.string().max(200)).optional(),
});

export interface ActionSpec {
  module: string;
  perm: PermissionAction;
  args: z.ZodTypeAny;
  adminOnly?: boolean;
  /** Sólo invocable desde rutas internas de la API (no desde /actions). */
  internal?: boolean;
}

export const ACTIONS: Record<string, ActionSpec> = {
  registerCollection: {
    module: "Cobranza",
    perm: "registrar",
    args: z.tuple([
      z.object({
        creditId: id,
        paidAt: isoDate,
        time: hhmm.optional(),
        method,
        accountId: optStr(80),
        reference: optStr(200),
        invoice: optStr(100),
        movementType: z.enum(["Cobro de cuota", "Abono a capital", "Pago de conceptos", "Recuperación de gastos"]).optional(),
        allocations: z.array(allocation).max(500),
        extras: z.array(extra).max(50),
        notes: str(2000),
      }),
    ]),
  },
  saveCollectionDraft: { module: "Cobranza", perm: "registrar", args: z.tuple([id, str(50_000)]) },
  reverseCollection: { module: "Cobranza", perm: "cancelar", args: z.tuple([id, str(1000)]) },
  addClient: { module: "Clientes", perm: "crear", args: z.tuple([bounded]) },
  addCredit: {
    module: "Créditos",
    perm: "crear",
    args: z.tuple([
      z.object({
        credit: bounded,
        guarantor: bounded.optional(),
        guarantees: z.array(guaranteeFields.omit({ photos: true })).max(20),
        extras: z.array(extra).max(50),
        gpsCents: cents.optional(),
        cashDisbursement: z.boolean().optional(),
        legacyKey: optStr(30),
      }),
    ]),
  },
  updateClient: { module: "Clientes", perm: "editar", args: z.tuple([id, bounded]) },
  updateInvestor: { module: "Inversiones", perm: "editar", args: z.tuple([id, bounded]) },
  updateInvestment: {
    module: "Inversiones",
    perm: "editar",
    args: z.tuple([
      id,
      z.object({ key: optStr(30), notes: optStr(2000), notesOps: optStr(2000), advisor: optStr(200), promoterId: optStr(80), channel: method.optional(), relatedInvestmentId: optStr(80), vatApplies: z.boolean().optional(), withholdingApplies: z.boolean().optional() }).strict(),
    ]),
  },
  updateInvestmentTerms: {
    module: "Inversiones",
    perm: "autorizar",
    args: z.tuple([
      id,
      z
        .object({
          principalCents: cents.optional(),
          rate: rate.optional(),
          term: z.number().int().min(1).max(600).optional(),
          startDate: isoDate.optional(),
          firstPaymentDate: isoDate.optional(),
          frequency: frequency.optional(),
          frequencyMonths: z.number().int().min(1).max(12).optional(),
        })
        .strict(),
      str(1000),
    ]),
  },
  updateCredit: {
    module: "Créditos",
    perm: "editar",
    args: z.tuple([
      id,
      z
        .object({
          key: optStr(30),
          channel: method.optional(),
          promoterIds: z.array(id).max(20).optional(),
          notesGeneral: optStr(4000),
          notesCollection: optStr(4000),
          fixedConditions: optStr(4000),
          paymentDay: z.number().int().min(1).max(31).optional(),
        })
        .strict(),
    ]),
  },
  updateCreditTerms: {
    module: "Créditos",
    perm: "autorizar",
    args: z.tuple([
      id,
      z
        .object({
          principalCents: cents.optional(),
          rate: rate.optional(),
          lateRate: rate.optional(),
          term: z.number().int().min(1).max(600).optional(),
          startDate: isoDate.optional(),
          firstDueDate: isoDate.optional(),
          mode: z.enum(["capital_total", "saldos_insolutos", "pago_fijo"]).optional(),
          capitalAtMaturity: z.boolean().optional(),
          fixedPaymentCents: cents.optional(),
        })
        .strict(),
      str(1000),
      z.object({ kind: z.enum(["captura", "modificacion"]), effectiveDate: isoDate.optional() }).strict(),
    ]),
  },
  addGuarantee: { module: "Garantías", perm: "crear", args: z.tuple([guaranteeFields.extend({ creditId: id })]) },
  updateGuarantee: { module: "Garantías", perm: "editar", args: z.tuple([id, guaranteeFields.partial().strict()]) },
  addInvestor: { module: "Inversiones", perm: "crear", args: z.tuple([bounded]) },
  addInvestment: { module: "Inversiones", perm: "crear", args: z.tuple([bounded, optStr(80), optStr(200)]) },
  registerInvestmentMovement: {
    module: "Inversiones",
    perm: "registrar",
    args: z.tuple([
      z.object({
        investmentId: id,
        type: z.enum(["Rendimiento", "Retiro de capital", "Retiro total", "Aportación"]),
        paidAt: isoDate,
        amountCents: cents,
        grossCents: cents.optional(),
        vatCents: cents.optional(),
        withholdingCents: cents.optional(),
        dueDate: isoDate.optional(),
        method,
        accountId: optStr(80),
        reference: optStr(200),
        notes: str(2000),
        applications: z.array(yieldApplication).max(600).optional(),
        requestId: requestId.optional(),
      }),
    ]),
  },
  reinvestYields: {
    module: "Inversiones",
    perm: "registrar",
    args: z.tuple([
      z
        .object({
          investmentId: id,
          effectiveDate: isoDate,
          applications: z.array(yieldApplication).min(1).max(600),
          reason: str(1000),
          reference: optStr(200),
          requestId,
        })
        .strict(),
    ]),
  },
  modifyInvestmentConditions: {
    module: "Inversiones",
    perm: "autorizar",
    args: z.tuple([
      z
        .object({
          investmentId: id,
          effectiveDate: isoDate,
          rate: rate.optional(),
          term: z.number().int().min(1).max(600).optional(),
          frequency: frequency.optional(),
          frequencyMonths: z.number().int().min(1).max(12).optional(),
          reason: str(1000),
          reference: optStr(200),
          addendumId: optStr(120),
        })
        .strict(),
    ]),
  },
  addCashOperation: {
    module: "Caja",
    perm: "registrar",
    args: z.tuple([z.object({ direction: z.enum(["entrada", "salida"]), concept: str(300), party: str(300), reference: str(200), amountCents: cents, time: hhmm })]),
  },
  saveCashCut: { module: "Caja", perm: "registrar", args: z.tuple([isoDate, cents, str(2000)]).rest(z.number().int().min(-1e13).max(1e13).optional()) },
  updateCompany: {
    module: "Catálogos",
    perm: "administrar",
    adminOnly: true,
    args: z.tuple([
      z.enum(["apsara", "ashir"]),
      z
        .object({
          name: str(100),
          shortName: str(40),
          cashEnabled: z.boolean(),
          taxFieldsEnabled: z.boolean(),
          withholdingFieldsEnabled: z.boolean(),
          demoVatPct: z.number().min(0).max(100).nullable(),
          demoWithholdingPct: z.number().min(0).max(100).nullable(),
          defaultPaymentMethod: method,
          configurationStatus: z.enum(["demo", "pending-validation"]),
          notes: str(2000),
          // Sólo rutas locales servidas por el front (/branding/...): no se aceptan URLs externas.
          logoUrl: z.string().max(200).regex(/^(\/branding\/[A-Za-z0-9._-]+\.(png|svg|jpg|jpeg|webp))?$/, "Ruta de logotipo inválida"),
          alertDays: z.array(z.number().int().min(1).max(120)).min(1).max(6),
        })
        .partial()
        .strict(),
    ]),
  },
  upsertCatalogItem: {
    module: "Catálogos",
    perm: "editar",
    args: z.tuple([
      z.enum(["empresas", "tipos-credito", "planes-credito", "tipos-inversion", "frecuencias", "conceptos-cobro", "conceptos-pago", "estados", "tipos-garantia", "proveedores", "promotores-credito", "promotores-inversion"]),
      z.object({
        id: optStr(80),
        companyId: z.enum(["apsara", "ashir", "ambas"]),
        key: str(60),
        name: str(300),
        legacyKey: optStr(60),
        status: z.enum(["Activo", "Inactivo", "Pendiente de aprobación"]),
        notes: str(1000),
      }),
    ]),
  },
  setPermissions: { module: "Usuarios y permisos", perm: "administrar", adminOnly: true, args: z.tuple([z.record(z.string(), z.record(z.string(), z.record(z.string(), z.boolean())))]) },
  logView: { module: "", perm: "consultar", args: z.tuple([str(80), str(200), str(500)]) },

  // ---- Gastos y gestiones ----
  registerExpense: {
    module: "Gastos y gestiones",
    perm: "registrar",
    args: z.tuple([
      z.object({
        creditId: id,
        concept: str(200).min(1),
        kind: z.enum(["gastos", "gps", "seguro"]),
        date: isoDate,
        description: str(1000),
        notes: str(2000),
        amountCents: cents.min(1),
        vatCents: cents.optional(),
        outflow: z.object({ method, accountId: optStr(80), reference: optStr(200) }).optional(),
        attachmentId: optStr(80),
      }),
    ]),
  },
  cancelExpense: { module: "Gastos y gestiones", perm: "cancelar", args: z.tuple([id, str(1000).min(3)]) },
  authorizeCreditSchedule: { module: "Créditos", perm: "autorizar", args: z.tuple([id, str(1000).min(3)]) },
  authorizeInvestmentSchedule: { module: "Inversiones", perm: "autorizar", args: z.tuple([id, str(1000).min(3)]) },
  reviewCollectionExtra: { module: "Cobranza", perm: "editar", args: z.tuple([id, id, z.object({ kind: z.enum(["capital", "interes", "gps", "seguro", "gastos", "otro"]), note: str(500).min(3) })]) },
  correctExpenseOutflow: { module: "Tesorería", perm: "autorizar", args: z.tuple([id, str(1000).min(3)]) },
  registerExpenseRefund: { module: "Tesorería", perm: "registrar", args: z.tuple([id, z.object({ date: isoDate, amountCents: cents.min(1), method, accountId: optStr(80), reference: str(120), notes: str(500) })]) },

  // ---- Tesorería ----
  addLedgerMovement: {
    module: "Tesorería",
    perm: "registrar",
    args: z.tuple([
      z.object({
        type: z.enum(["deposito", "retiro"]),
        accountId: id,
        date: isoDate,
        concept: str(300).min(1),
        party: str(300),
        reference: str(200),
        amountCents: cents.min(1),
        category: z.enum(["operativo", "administrativo", "gasto-recuperable"]),
        method: z.enum(["efectivo", "transferencia", "otro"]),
      }),
    ]),
  },
  cancelLedgerMovement: { module: "Tesorería", perm: "cancelar", args: z.tuple([id, str(1000).min(3)]) },

  // ---- Conciliación bancaria ----
  importBankStatement: {
    module: "Conciliación bancaria",
    perm: "registrar",
    args: z.tuple([
      z.object({
        accountId: id,
        fileName: str(200),
        fileHash: z.string().regex(/^[a-f0-9]{64}$/),
        mapping: csvMapping,
        invalid: z.number().int().min(0).max(100_000),
        lines: z
          .array(z.object({ date: isoDate, concept: str(300), reference: str(120), depositCents: cents, withdrawalCents: cents, balanceCents: signedCents.optional() }))
          .min(1)
          .max(5000),
      }),
    ]),
  },
  confirmMatch: { module: "Conciliación bancaria", perm: "registrar", args: z.tuple([id, z.object({ type: z.enum(["collection", "investmentMovement", "ledger", "cash", "expense"]), id }), optStr(500)]) },
  unmatchLine: { module: "Conciliación bancaria", perm: "registrar", args: z.tuple([id, str(500)]) },
  classifyLine: { module: "Conciliación bancaria", perm: "registrar", args: z.tuple([id, z.object({ status: z.enum(["Pendiente", "No identificado", "Requiere revisión"]), classification: str(120), notes: str(500) })]) },
  closeReconciliation: { module: "Conciliación bancaria", perm: "autorizar", args: z.tuple([z.object({ accountId: id, periodFrom: isoDate, periodTo: isoDate, notes: str(2000) })]) },

  // ---- Documentos ----
  setClientDocStatus: { module: "Documentos", perm: "editar", args: z.tuple([id, id, z.enum(["Pendiente", "En revisión", "No aplica"]), str(1000)]) },
  generateDocument: {
    module: "Documentos",
    perm: "crear",
    args: z.tuple([z.object({ sourceType: z.enum(["credit", "investment"]), sourceId: id, type: templateType, addendum: z.object({ reason: str(1000), effectiveDate: isoDate, changes: str(4000) }).optional() })]),
  },
  cancelGeneratedDoc: { module: "Documentos", perm: "cancelar", args: z.tuple([id, str(1000).min(3)]) },
  saveTemplate: {
    module: "Plantillas",
    perm: "administrar",
    args: z.tuple([
      z.object({
        type: templateType,
        companyId: z.enum(["apsara", "ashir", "ambas"]),
        title: str(200).min(1),
        body: str(60_000).min(1),
        requiredFields: z.array(z.string().regex(/^[a-z0-9_]{1,40}$/)).max(80),
        status: z.enum(["Borrador", "Oficial"]),
      }),
    ]),
  },

  // ---- Formatos oficiales en Word: sólo desde /api/templates/word y /api/documents/generate (la API ya normalizó o generó el archivo) ----
  registerWordTemplate: {
    module: "Plantillas",
    perm: "administrar",
    internal: true,
    args: z.tuple([
      z.object({
        type: officialDocType,
        fileId,
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        size: z.number().int().min(1).max(8 * 1024 * 1024),
        source: z.object({ name: str(160), sha256: z.string().regex(/^[a-f0-9]{64}$/) }),
        tokens: z.array(z.string().max(60)).max(400),
        issues: z.array(z.string().max(400)).max(100),
        observations: z.array(z.string().max(600)).max(20),
      }),
    ]),
  },
  // Formatos de fábrica (carpeta templates/): sólo los instala la API al arrancar.
  installBundledTemplate: {
    module: "Plantillas",
    perm: "administrar",
    internal: true,
    args: z.tuple([
      z.object({
        type: officialDocType,
        fileId,
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        size: z.number().int().min(1).max(8 * 1024 * 1024),
        source: z.object({ name: str(160), sha256: z.string().regex(/^[a-f0-9]{64}$/) }),
        tokens: z.array(z.string().max(60)).max(400),
        observations: z.array(z.string().max(600)).max(20),
      }),
    ]),
  },
  approveTemplate: { module: "Plantillas", perm: "administrar", args: z.tuple([z.string().regex(/^tpl-[a-z-]+-(apsara|ashir)-w[0-9]{1,4}$/), str(500)]) },
  registerWordDocument: {
    module: "Documentos",
    perm: "crear",
    internal: true,
    args: z.tuple([
      z.object({
        ctx: officialCtx,
        templateId: z.string().max(80),
        digest: z.string().max(40),
        context: str(60),
        files: z.object({ docx: fileId, docxName: str(160), docxSha256: z.string().regex(/^[a-f0-9]{64}$/), pdf: fileId.optional(), pdfName: str(160).optional() }),
      }),
    ]),
  },

  // ---- Archivos: sólo desde la ruta protegida /api/files (el contenido ya fue validado) ----
  registerFile: {
    module: "Documentos",
    perm: "consultar",
    internal: true,
    args: z.tuple([
      z.object({
        id: z.string().regex(/^f-[a-f0-9]{24}$/),
        name: str(160),
        mime: z.enum(["application/pdf", "image/png", "image/jpeg", "image/webp"]),
        size: z.number().int().min(1).max(6 * 1024 * 1024),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        entityType: z.enum(["client", "credit", "expense", "investor", "investment", "guarantee"]),
        entityId: id,
        docId: optStr(80),
        replaceReason: optStr(500),
      }),
    ]),
  },

  // ---- Notificaciones ----
  markNotificationsRead: { module: "Notificaciones", perm: "consultar", args: z.tuple([z.array(z.string().min(1).max(160)).min(1).max(500)]) },
};

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Elimina claves peligrosas y la empresa enviada por el cliente: la empresa la decide el servidor. */
export function sanitize(v: unknown, depth = 0, keepCompany = false): unknown {
  if (depth > 12) throw new Error("Estructura demasiado profunda");
  if (Array.isArray(v)) return v.map((x) => sanitize(x, depth + 1, keepCompany));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      if (k === "companyId" && !keepCompany) continue;
      out[k] = sanitize(x, depth + 1, keepCompany);
    }
    return out;
  }
  return v;
}
