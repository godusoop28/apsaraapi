import type { PoolClient } from "pg";
import { pool } from "../db";
import type { AuditEvent, CompanyId, DemoState, DemoUser } from "../domain/types";
import { META_KEYS, TABLES, type EntityKey, type MetaKey } from "./tables";

export const AUDIT_IN_STATE = 3000;

type Row = { id: string; company_id: string; data: unknown };

export async function loadUsersAsDemo(c: PoolClient | typeof pool = pool): Promise<DemoUser[]> {
  const r = await c.query(
    `SELECT id, username, name, email, role, companies, consolidated_access, status, created_at, last_activity_at FROM users ORDER BY created_at`,
  );
  return r.rows.map((u) => ({
    id: u.id,
    username: u.username,
    name: u.name,
    role: u.role,
    email: u.email,
    companies: u.companies as CompanyId[],
    consolidatedAccess: u.consolidated_access,
    status: u.status,
    createdAt: (u.created_at as Date).toISOString().slice(0, 10),
    lastActivity: u.last_activity_at ? (u.last_activity_at as Date).toISOString().slice(0, 16).replace("T", " ") : "—",
  }));
}

export async function loadAudit(limit = AUDIT_IN_STATE): Promise<AuditEvent[]> {
  const r = await pool.query(`SELECT id, at, actor, company_id, module, action, folio, detail, result FROM audit_events ORDER BY ord DESC LIMIT $1`, [limit]);
  return r.rows.map((e) => ({ id: e.id, at: e.at, actor: e.actor, companyId: e.company_id, module: e.module, action: e.action, folio: e.folio, detail: e.detail, result: e.result }));
}

/** Carga el estado completo (todas las empresas) desde la base de datos. */
export async function loadState(): Promise<DemoState> {
  const s: Record<string, unknown> = { version: 1 };
  for (const t of TABLES) {
    const r = await pool.query<Row>(`SELECT id, company_id, data FROM ${t.table} ORDER BY ord`);
    s[t.key] = r.rows.map((x) => x.data);
  }
  const meta = await pool.query<{ key: string; value: unknown }>(`SELECT key, value FROM app_meta`);
  for (const m of meta.rows) s[m.key] = m.value;
  s.audit = await loadAudit();
  s.users = await loadUsersAsDemo();
  const st = s as unknown as DemoState;
  st.cashOpening ??= { apsara: 0, ashir: 0 };
  st.cashOpeningCents = st.cashOpening.apsara + st.cashOpening.ashir;
  st.seq ??= { apsara: emptySeq(), ashir: emptySeq(), audit: 0, ids: 0 };
  st.templates ??= [];
  return st;
}

export function emptySeq() {
  return { collection: 0, cash: 0, invMov: 0, credit: 0, client: 0, investor: 0, investment: 0, guarantee: 0 };
}

export interface Diff {
  upserts: Partial<Record<EntityKey, { id: string; companyId: CompanyId }[]>>;
  deletes: Partial<Record<EntityKey, string[]>>;
  meta: Partial<Record<MetaKey, unknown>>;
  audit: AuditEvent[];
}

/**
 * Compara dos estados. Las acciones son inmutables: un registro sin cambios conserva
 * la misma referencia, así que sólo se persisten los objetos nuevos o modificados.
 */
export function diffState(before: DemoState, after: DemoState): Diff {
  const d: Diff = { upserts: {}, deletes: {}, meta: {}, audit: [] };
  for (const t of TABLES) {
    const a = before[t.key] as unknown as { id: string; companyId: CompanyId }[];
    const b = after[t.key] as unknown as { id: string; companyId: CompanyId }[];
    if (a === b) continue;
    const old = new Map(a.map((x) => [x.id, x]));
    const ups = b.filter((x) => old.get(x.id) !== x);
    const ids = new Set(b.map((x) => x.id));
    const dels = a.filter((x) => !ids.has(x.id)).map((x) => x.id);
    if (ups.length) d.upserts[t.key] = ups;
    if (dels.length) d.deletes[t.key] = dels;
  }
  for (const k of META_KEYS) if (before[k] !== after[k]) d.meta[k] = after[k];
  if (before.audit !== after.audit) {
    const known = new Set(before.audit.map((e) => e.id));
    d.audit = after.audit.filter((e) => !known.has(e.id));
  }
  return d;
}

export async function upsertEntities(c: PoolClient, key: EntityKey, items: { id: string; companyId: CompanyId }[]) {
  const t = TABLES.find((x) => x.key === key)!;
  for (let i = 0; i < items.length; i += 500) {
    const chunk = items.slice(i, i + 500);
    await c.query(
      `INSERT INTO ${t.table} (id, company_id, data)
       SELECT * FROM unnest($1::text[], $2::text[], $3::jsonb[])
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, company_id = EXCLUDED.company_id, updated_at = now()`,
      [chunk.map((x) => x.id), chunk.map((x) => x.companyId), chunk.map((x) => JSON.stringify(x))],
    );
  }
}

export async function insertAudit(c: PoolClient | typeof pool, events: AuditEvent[], userId?: string | null, ip?: string | null) {
  // Los eventos llegan del más reciente al más antiguo; se insertan en orden cronológico.
  for (const e of [...events].reverse()) {
    await c.query(
      `INSERT INTO audit_events (id, at, actor, company_id, module, action, folio, detail, result, user_id, ip)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
      [e.id, e.at, e.actor, e.companyId, e.module, e.action, e.folio ?? "", e.detail ?? "", e.result, userId ?? null, ip ?? null],
    );
  }
}

export async function persistDiff(c: PoolClient, d: Diff, userId: string | null, ip: string | null) {
  for (const t of TABLES) {
    const ups = d.upserts[t.key];
    if (ups?.length) await upsertEntities(c, t.key, ups);
    const dels = d.deletes[t.key];
    if (dels?.length) await c.query(`DELETE FROM ${t.table} WHERE id = ANY($1::text[])`, [dels]);
  }
  for (const [k, v] of Object.entries(d.meta)) {
    await c.query(`INSERT INTO app_meta(key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [k, JSON.stringify(v)]);
  }
  if (d.audit.length) await insertAudit(c, d.audit, userId, ip);
}
