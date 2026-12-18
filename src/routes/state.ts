import { Router } from "express";
import { z } from "zod";
import { pool } from "../db";
import type { CompanyContext } from "../domain/types";
import { clientIp } from "../security/middleware";
import { auditModules, getState, hasPermission, HttpError, runAction, scopeForUser, scopeRows, stateVersion, visibleCompanies } from "../state/engine";
import type { EntityKey } from "../state/tables";
import { TABLES } from "../state/tables";

export const state = Router();

/** Estado completo visible para el usuario (sólo sus empresas). */
state.get("/state", async (req, res, next) => {
  try {
    const s = await getState();
    res.set("Cache-Control", "no-store");
    res.json({ version: stateVersion, state: scopeForUser(s, req.user!) });
  } catch (e) {
    next(e);
  }
});

/** Versión del estado (consulta ligera): el front la revisa cada pocos segundos y recarga sólo si cambió. */
state.get("/state/version", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ version: stateVersion });
});

const actionBody = z.object({ company: z.enum(["apsara", "ashir", "consolidado"]), args: z.array(z.unknown()).max(6) });

state.post("/actions/:name", async (req, res, next) => {
  try {
    const name = z.string().regex(/^[a-zA-Z]{3,40}$/).safeParse(req.params.name);
    const body = actionBody.safeParse(req.body);
    if (!name.success || !body.success) return res.status(400).json({ error: "Solicitud inválida" });
    const out = await runAction(req.user!, body.data.company as CompanyContext, name.data, body.data.args, clientIp(req));
    // El parche de respuesta sigue las mismas reglas de lectura que GET /api/state.
    const s = await getState();
    const upserts = Object.fromEntries(Object.entries(out.patch.upserts).map(([k, v]) => [k, scopeRows(s, req.user!, k as EntityKey, (v ?? []) as { companyId: string }[])]));
    res.json({ result: out.result, version: out.version, patch: { ...out.patch, upserts } });
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

/** Bitácora completa paginada. */
state.get("/audit", async (req, res, next) => {
  try {
    const q = z.object({ before: z.coerce.number().int().positive().optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(req.query);
    const comps = visibleCompanies(req.user!);
    const mods = auditModules(await getState(), req.user!.role);
    const r = await pool.query(
      `SELECT ord, id, at, actor, company_id, module, action, folio, detail, result FROM audit_events
        WHERE (company_id = ANY($1::text[]) OR company_id IN ('sistema','consolidado')) AND ($2::bigint IS NULL OR ord < $2)
          AND ($4::text[] IS NULL OR module = ANY($4::text[]) OR actor = $5)
        ORDER BY ord DESC LIMIT $3`,
      [comps, q.before ?? null, q.limit, mods, req.user!.name],
    );
    res.json({ events: r.rows });
  } catch (e) {
    next(e);
  }
});

/** La copia fiel de Access contiene datos personales: sólo roles con permiso de consulta en «Migración». */
async function canReadLegacy(role: string) {
  return hasPermission(await getState(), role as Parameters<typeof hasPermission>[1], "Migración", "consultar");
}

/** Consulta de la copia fiel de Access (sólo lectura). */
state.get("/legacy/tables", async (req, res, next) => {
  try {
    if (!(await canReadLegacy(req.user!.role))) return res.status(403).json({ error: "Tu rol no permite consultar la copia de Access" });
    const r = await pool.query(`SELECT company_id, table_name, count(*)::int AS rows FROM legacy_rows WHERE company_id = ANY($1::text[]) GROUP BY 1,2 ORDER BY 1,2`, [visibleCompanies(req.user!)]);
    res.json({ tables: r.rows });
  } catch (e) {
    next(e);
  }
});

state.get("/legacy/:company/:table", async (req, res, next) => {
  try {
    const p = z.object({ company: z.enum(["apsara", "ashir"]), table: z.string().regex(/^[A-Za-z0-9_]{1,60}$/) }).safeParse(req.params);
    const q = z.object({ offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100) }).safeParse(req.query);
    if (!p.success || !q.success) return res.status(400).json({ error: "Solicitud inválida" });
    if (!visibleCompanies(req.user!).includes(p.data.company)) return res.status(403).json({ error: "Sin acceso a esta empresa" });
    if (!(await canReadLegacy(req.user!.role))) return res.status(403).json({ error: "Tu rol no permite consultar la copia de Access" });
    const r = await pool.query(`SELECT row_n, data FROM legacy_rows WHERE company_id = $1 AND table_name = $2 ORDER BY row_n OFFSET $3 LIMIT $4`, [p.data.company, p.data.table, q.data.offset, q.data.limit]);
    res.json({ rows: r.rows });
  } catch (e) {
    next(e);
  }
});

/** Resumen de conteos por tabla (para la pantalla de migración). */
state.get("/stats", async (req, res, next) => {
  try {
    const comps = visibleCompanies(req.user!);
    const out: Record<string, Record<string, number>> = {};
    for (const t of TABLES) {
      const r = await pool.query(`SELECT company_id, count(*)::int AS n FROM ${t.table} WHERE company_id = ANY($1::text[]) GROUP BY 1`, [comps]);
      out[t.key] = Object.fromEntries(r.rows.map((x) => [x.company_id, x.n]));
    }
    res.json({ stats: out });
  } catch (e) {
    next(e);
  }
});
