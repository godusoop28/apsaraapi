import { tx } from "../db";
import { makeActions, type WriteResult } from "../domain/actions";
import { refreshCutoff } from "../domain/format";
import type { AuditEvent, CompanyContext, CompanyId, DemoState, Role } from "../domain/types";
import type { SessionUser } from "../security/sessions";
import { AUDIT_IN_STATE, diffState, insertAudit, loadState, loadUsersAsDemo, persistDiff, type Diff } from "./repo";
import { ACTIONS, sanitize } from "./validation";
import { TABLES } from "./tables";

/**
 * Estado en memoria (una sola instancia del servicio) + cola de escritura serializada.
 * La base de datos es la fuente de verdad: el caché se reconstruye al iniciar y tras cualquier error.
 */
let cache: DemoState | null = null;
let queue: Promise<unknown> = Promise.resolve();
export let stateVersion = 0;

export async function getState(): Promise<DemoState> {
  if (!cache) {
    cache = await loadState();
    stateVersion++;
  }
  return cache;
}

export function invalidate() {
  cache = null;
}

export async function refreshUsers() {
  if (!cache) return;
  cache = { ...cache, users: await loadUsersAsDemo() };
  stateVersion++;
}

function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

export function canAccessCompany(u: SessionUser, ctx: CompanyContext): boolean {
  if (ctx === "consolidado") return u.consolidatedAccess || u.role === "Administrador";
  return u.role === "Administrador" || u.companies.includes(ctx);
}

export function visibleCompanies(u: SessionUser): CompanyId[] {
  return u.role === "Administrador" ? ["apsara", "ashir"] : (u.companies.filter((c) => c === "apsara" || c === "ashir") as CompanyId[]);
}

/** Recorta el estado a las empresas que el usuario puede ver. */
export function scopeForUser(s: DemoState, u: SessionUser): DemoState {
  const allowed = new Set<string>(visibleCompanies(u));
  const out: DemoState = { ...s };
  for (const t of TABLES) {
    (out as unknown as Record<string, unknown>)[t.key] = (s[t.key] as unknown as { companyId: string }[]).filter((x) => allowed.has(x.companyId));
  }
  out.audit = s.audit.filter((e) => allowed.has(e.companyId) || e.companyId === "sistema" || (e.companyId === "consolidado" && allowed.size > 1));
  out.cashOpening = { apsara: allowed.has("apsara") ? s.cashOpening.apsara : 0, ashir: allowed.has("ashir") ? s.cashOpening.ashir : 0 };
  out.cashOpeningCents = out.cashOpening.apsara + out.cashOpening.ashir;
  out.users = u.role === "Administrador" ? s.users : s.users.filter((x) => x.id === u.id);
  // Las marcas de lectura de notificaciones son personales.
  out.notificationReads = (s.notificationReads ?? []).filter((r) => r.userId === u.id && allowed.has(r.companyId));
  out.templates = (s.templates ?? []).filter((t) => t.companyId === "ambas" || allowed.has(t.companyId));
  return out;
}

export function hasPermission(s: DemoState, role: Role, module: string, perm: string): boolean {
  if (role === "Administrador") return true;
  if (!module) return true;
  return !!(s.permissions as Record<string, Record<string, Record<string, boolean>>>)?.[role]?.[module]?.[perm];
}

const REF_KEYS: Record<string, keyof DemoState> = {
  creditId: "credits",
  clientId: "clients",
  investorId: "investors",
  investmentId: "investments",
  accountId: "accounts",
  installmentId: "installments",
  bankId: "banks",
};

/** Toda referencia a otro registro debe pertenecer a la empresa activa (evita operar sobre datos ajenos). */
function foreignRef(s: DemoState, company: CompanyId, v: unknown, depth = 0): string | null {
  if (depth > 12 || v == null || typeof v !== "object") return null;
  if (Array.isArray(v)) {
    for (const x of v) {
      const r = foreignRef(s, company, x, depth + 1);
      if (r) return r;
    }
    return null;
  }
  for (const [k, x] of Object.entries(v)) {
    const coll = REF_KEYS[k];
    if (coll && typeof x === "string" && x) {
      const found = (s[coll] as unknown as { id: string; companyId: string }[]).find((e) => e.id === x);
      if (!found || found.companyId !== company) return k;
    } else {
      const r = foreignRef(s, company, x, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

export interface ActionOutcome {
  result: WriteResult | string | null;
  patch: Diff;
  version: number;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const ENTITY_ID_ARG: Record<string, keyof DemoState> = {
  reverseCollection: "collections",
  updateGuarantee: "guarantees",
  cancelExpense: "installments",
  correctExpenseOutflow: "installments",
  reviewCollectionExtra: "collections",
  authorizeCreditSchedule: "credits",
  authorizeInvestmentSchedule: "investments",
  registerExpenseRefund: "installments",
  cancelLedgerMovement: "ledgerMovements",
  confirmMatch: "bankLines",
  unmatchLine: "bankLines",
  classifyLine: "bankLines",
  cancelGeneratedDoc: "generatedDocs",
  setClientDocStatus: "clients",
};

/** Operaciones que no dependen de la empresa activa (configuración general). */
const GLOBAL_ACTIONS = new Set(["logView", "updateCompany", "upsertCatalogItem", "setPermissions", "saveTemplate"]);

export function runAction(user: SessionUser, company: CompanyContext, name: string, rawArgs: unknown, ip: string | null, internal = false): Promise<ActionOutcome> {
  return serialize(async () => {
    try {
      return await runActionInner(user, company, name, rawArgs, ip, internal);
    } catch (e) {
      // Los intentos denegados por la API (permiso o empresa) quedan en la bitácora, sin datos de la solicitud.
      if (e instanceof HttpError && e.status === 403) {
        await securityEvent({ companyId: company, actor: user.name, module: ACTIONS[name]?.module || "Seguridad", action: "Operación denegada", folio: name.slice(0, 40), detail: e.message.slice(0, 200), result: "Rechazado" }, user.id, ip).catch(() => {});
      }
      throw e;
    }
  });
}

async function runActionInner(user: SessionUser, company: CompanyContext, name: string, rawArgs: unknown, ip: string | null, internal: boolean): Promise<ActionOutcome> {
  {
    const spec = Object.prototype.hasOwnProperty.call(ACTIONS, name) ? ACTIONS[name] : undefined;
    if (!spec || (spec.internal && !internal)) throw new HttpError(404, "Operación no disponible");
    if (!canAccessCompany(user, company)) throw new HttpError(403, "No tienes acceso a esta empresa");
    if (spec.adminOnly && user.role !== "Administrador") throw new HttpError(403, "Sólo un administrador puede realizar esta operación");

    const parsed = spec.args.safeParse(sanitize(rawArgs, 0, name === "upsertCatalogItem" || name === "saveTemplate"));
    if (!parsed.success) throw new HttpError(400, "Datos inválidos: " + parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "));
    const args = parsed.data as unknown[];

    refreshCutoff();
    const before = await getState();
    if (!hasPermission(before, user.role, spec.module, spec.perm)) throw new HttpError(403, `Tu rol (${user.role}) no permite esta operación en ${spec.module}`);

    if (!GLOBAL_ACTIONS.has(name)) {
      if (company === "consolidado") throw new HttpError(409, "La vista consolidada es sólo de consulta. Selecciona APSARA o ASHIR para operar.");
      const bad = foreignRef(before, company, args);
      if (bad) throw new HttpError(403, `El registro indicado (${bad}) no pertenece a la empresa activa`);
      const coll = ENTITY_ID_ARG[name];
      if (coll) {
        const e = (before[coll] as unknown as { id: string; companyId: string }[]).find((x) => x.id === args[0]);
        if (!e || e.companyId !== company) throw new HttpError(403, "El registro no pertenece a la empresa activa");
      }
    }
    if (name === "updateCompany" && !canAccessCompany(user, args[0] as CompanyId)) throw new HttpError(403, "No tienes acceso a esta empresa");

    let next = before;
    const actions = makeActions(
      (fn) => {
        next = fn(next);
      },
      () => company,
      () => user.name,
      () => user.id,
    );
    const fn = (actions as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
    const result = fn(...args) as WriteResult | string | null;

    // El arreglo de usuarios no se modifica por esta vía (usar /api/users).
    next = { ...next, users: before.users };
    const patch = diffState(before, next);
    if (next.audit.length > AUDIT_IN_STATE) next = { ...next, audit: next.audit.slice(0, AUDIT_IN_STATE) };

    try {
      await tx(async (c) => {
        await c.query("SELECT pg_advisory_xact_lock(728002)");
        await persistDiff(c, patch, user.id, ip);
      });
    } catch (e) {
      invalidate();
      throw e;
    }
    cache = next;
    stateVersion++;
    return { result: result ?? null, patch, version: stateVersion };
  }
}

let evn = 0;
/** Registra un evento de seguridad (inicio de sesión, cambios de usuarios…) en la bitácora. */
export async function securityEvent(e: Omit<AuditEvent, "id" | "at">, userId: string | null, ip: string | null) {
  const now = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date()).replace(",", "");
  const ev: AuditEvent = { ...e, id: `sec-${Date.now().toString(36)}-${(evn++).toString(36)}-${Math.random().toString(36).slice(2, 7)}`, at: now };
  await insertAudit((await import("../db")).pool, [ev], userId, ip);
  if (cache) {
    cache = { ...cache, audit: [ev, ...cache.audit].slice(0, AUDIT_IN_STATE) };
    stateVersion++;
  }
}
