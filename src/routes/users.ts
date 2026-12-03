import { Router } from "express";
import { z } from "zod";
import { pool } from "../db";
import { clientIp, requireAdmin } from "../security/middleware";
import { hashPassword, passwordProblems } from "../security/passwords";
import { revokeUserSessions } from "../security/sessions";
import { refreshUsers, securityEvent } from "../state/engine";
import { loadUsersAsDemo } from "../state/repo";

export const users = Router();
users.use(requireAdmin);

const ROLES = ["Administrador", "Dirección", "Operación de créditos", "Cobranza", "Inversiones", "Tesorería", "Consulta"] as const;
const base = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().max(160).email().or(z.literal("")),
  role: z.enum(ROLES),
  companies: z.array(z.enum(["apsara", "ashir"])).max(2),
  consolidatedAccess: z.boolean(),
  status: z.enum(["Activo", "Suspendido"]),
});
const createBody = base.extend({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, "Usuario: 3 a 40 caracteres (letras minúsculas, números, punto, guion)"),
  password: z.string().max(128),
  mustChangePassword: z.boolean().default(true),
});

users.get("/", async (_req, res, next) => {
  try {
    res.json({ users: await loadUsersAsDemo() });
  } catch (e) {
    next(e);
  }
});

users.post("/", async (req, res, next) => {
  try {
    const p = createBody.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: p.error.issues.map((i) => i.message).join("; ") });
    const v = p.data;
    const problem = passwordProblems(v.password, v.username);
    if (problem) return res.status(400).json({ error: problem });
    const exists = await pool.query(`SELECT 1 FROM users WHERE username = $1`, [v.username]);
    if (exists.rowCount) return res.status(409).json({ error: "Ese nombre de usuario ya existe." });
    const r = await pool.query(
      `INSERT INTO users (username, name, email, role, companies, consolidated_access, status, password_hash, must_change_password)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [v.username, v.name, v.email, v.role, v.companies, v.consolidatedAccess, v.status, await hashPassword(v.password), v.mustChangePassword],
    );
    await securityEvent({ actor: req.user!.name, companyId: "sistema", module: "Usuarios y permisos", action: "Usuario creado", folio: v.username, detail: v.role, result: "Éxito" }, req.user!.id, clientIp(req));
    await refreshUsers();
    res.status(201).json({ id: r.rows[0].id });
  } catch (e) {
    next(e);
  }
});

users.patch("/:id", async (req, res, next) => {
  try {
    const id = z.string().uuid().safeParse(req.params.id);
    const p = base.partial().strict().safeParse(req.body);
    if (!id.success || !p.success) return res.status(400).json({ error: "Datos inválidos" });
    const v = p.data;
    if (id.data === req.user!.id && (v.role && v.role !== "Administrador" || v.status === "Suspendido")) return res.status(400).json({ error: "No puedes quitarte el rol de administrador ni suspender tu propia cuenta." });
    const cur = await pool.query(`SELECT username FROM users WHERE id = $1`, [id.data]);
    if (!cur.rowCount) return res.status(404).json({ error: "Usuario no encontrado" });
    const map: Record<string, string> = { name: "name", email: "email", role: "role", companies: "companies", consolidatedAccess: "consolidated_access", status: "status" };
    const sets: string[] = [];
    const vals: unknown[] = [id.data];
    for (const [k, col] of Object.entries(map)) {
      if ((v as Record<string, unknown>)[k] === undefined) continue;
      vals.push((v as Record<string, unknown>)[k]);
      sets.push(`${col} = $${vals.length}`);
    }
    if (sets.length) await pool.query(`UPDATE users SET ${sets.join(", ")} WHERE id = $1`, vals);
    if (v.status === "Suspendido" || v.role || v.companies) await revokeUserSessions(id.data);
    await securityEvent({ actor: req.user!.name, companyId: "sistema", module: "Usuarios y permisos", action: "Usuario editado", folio: cur.rows[0].username, detail: Object.keys(v).join(", "), result: "Éxito" }, req.user!.id, clientIp(req));
    await refreshUsers();
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

users.post("/:id/reset-password", async (req, res, next) => {
  try {
    const id = z.string().uuid().safeParse(req.params.id);
    const pw = z.object({ password: z.string().max(128) }).safeParse(req.body);
    if (!id.success || !pw.success) return res.status(400).json({ error: "Datos inválidos" });
    const cur = await pool.query(`SELECT username FROM users WHERE id = $1`, [id.data]);
    if (!cur.rowCount) return res.status(404).json({ error: "Usuario no encontrado" });
    const problem = passwordProblems(pw.data.password, cur.rows[0].username);
    if (problem) return res.status(400).json({ error: problem });
    await pool.query(`UPDATE users SET password_hash = $2, must_change_password = true, failed_attempts = 0, locked_until = NULL, password_changed_at = now() WHERE id = $1`, [id.data, await hashPassword(pw.data.password)]);
    await revokeUserSessions(id.data);
    await securityEvent({ actor: req.user!.name, companyId: "sistema", module: "Usuarios y permisos", action: "Contraseña restablecida", folio: cur.rows[0].username, detail: "Deberá cambiarla al entrar", result: "Éxito" }, req.user!.id, clientIp(req));
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});
