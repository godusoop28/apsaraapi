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
});

export interface ActionSpec {
  module: string;
  perm: PermissionAction;
  args: z.ZodTypeAny;
  adminOnly?: boolean;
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
        movementType: z.enum(["Cobro de cuota", "Abono a capital", "Pago de conceptos"]).optional(),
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
      }),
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
      }),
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
