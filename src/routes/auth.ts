import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { pool } from "../db";
import { SESSION_COOKIE } from "../env";
import { clientIp, requireAuth } from "../security/middleware";
import { dummyHash, hashPassword, passwordProblems, verifyPassword } from "../security/passwords";
import { clearSessionCookie, createSession, destroySession, revokeUserSessions, TEST_SESSION_MARK } from "../security/sessions";
import { refreshUsers, securityEvent } from "../state/engine";

export const auth = Router();

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Demasiados intentos. Espera unos minutos e inténtalo de nuevo." },
});

const loginBody = z.object({ username: z.string().trim().toLowerCase().min(1).max(40), password: z.string().min(1).max(128) });

auth.post("/login", loginLimiter, async (req, res, next) => {
  try {
    const parsed = loginBody.safeParse(req.body);
    const generic = { error: "Usuario o contraseña incorrectos." };
    if (!parsed.success) return res.status(400).json(generic);
    const { username, password } = parsed.data;
    const ip = clientIp(req);
    const r = await pool.query(`SELECT id, name, password_hash, status, failed_attempts, locked_until FROM users WHERE username = $1`, [username]);
    const u = r.rows[0];
    if (!u) {
      await verifyPassword(await dummyHash(), password);
      await securityEvent({ actor: username, companyId: "sistema", module: "Seguridad", action: "Inicio de sesión fallido", folio: "—", detail: "Usuario inexistente", result: "Rechazado" }, null, ip);
      return res.status(401).json(generic);
    }
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      await verifyPassword(await dummyHash(), password);
      return res.status(423).json({ error: `Cuenta bloqueada temporalmente por intentos fallidos. Intenta después de ${LOCK_MINUTES} minutos.` });
    }
    const ok = await verifyPassword(u.password_hash, password);
    if (!ok || u.status !== "Activo") {
      const fails = u.failed_attempts + 1;
      const lock = fails >= MAX_FAILED;
      await pool.query(`UPDATE users SET failed_attempts = $2, locked_until = CASE WHEN $3 THEN now() + ($4 || ' minutes')::interval ELSE locked_until END WHERE id = $1`, [u.id, lock ? 0 : fails, lock, String(LOCK_MINUTES)]);
      await securityEvent({ actor: username, companyId: "sistema", module: "Seguridad", action: lock ? "Cuenta bloqueada por intentos" : "Inicio de sesión fallido", folio: "—", detail: u.status !== "Activo" ? "Usuario suspendido" : `Intento ${fails} de ${MAX_FAILED}`, result: "Rechazado" }, u.id, ip);
      return res.status(401).json(generic);
    }
    await pool.query(`UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = now(), last_activity_at = now() WHERE id = $1`, [u.id]);
    // Rotación: una sesión nueva por inicio de sesión
    await destroySession(req);
    await createSession(res, u.id, ip, req.get("user-agent") ?? null);
    await securityEvent({ actor: u.name, companyId: "sistema", module: "Seguridad", action: "Inicio de sesión", folio: "—", detail: "Acceso correcto", result: "Éxito" }, u.id, ip);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

/**
 * PROVISIONAL (verificación de la publicación): acceso con un botón, sin contraseña.
 * - Solo lectura: requireAuth rechaza cualquier operación que no sea consulta.
 * - Vence solo en TEST_LOGIN_UNTIL, igual que las sesiones que crea, aunque no se revierta el código.
 * - Queda registrado en la bitácora de seguridad.
 */
export const TEST_LOGIN_UNTIL = new Date("2026-12-10T09:00:00Z");

auth.get("/test-login", (_req, res) => res.json({ enabled: Date.now() < TEST_LOGIN_UNTIL.getTime(), until: TEST_LOGIN_UNTIL.toISOString() }));

auth.post("/test-login", loginLimiter, async (req, res, next) => {
  try {
    if (Date.now() >= TEST_LOGIN_UNTIL.getTime()) return res.status(404).json({ error: "No encontrado" });
    const r = await pool.query(
      `SELECT id, name FROM users WHERE role = 'Administrador' AND status = 'Activo' AND consolidated_access AND NOT must_change_password ORDER BY username LIMIT 1`,
    );
    const u = r.rows[0];
    if (!u) return res.status(404).json({ error: "No hay un usuario disponible para el acceso de prueba" });
    const ip = clientIp(req);
    await destroySession(req);
    await createSession(res, u.id, ip, `${TEST_SESSION_MARK} ${req.get("user-agent") ?? ""}`, TEST_LOGIN_UNTIL);
    await securityEvent({ actor: u.name, companyId: "sistema", module: "Seguridad", action: "Acceso de prueba sin contraseña", folio: "—", detail: "Sesión de solo lectura para verificar la publicación", result: "Éxito" }, u.id, ip);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

auth.post("/logout", async (req, res, next) => {
  try {
    await destroySession(req);
    clearSessionCookie(res);
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

auth.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

const changeBody = z.object({ current: z.string().min(1).max(128), next: z.string().min(1).max(128) });

auth.post("/change-password", requireAuth, rateLimit({ windowMs: 15 * 60_000, limit: 10, message: { error: "Demasiados intentos." } }), async (req, res, next) => {
  try {
    const p = changeBody.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: "Datos inválidos" });
    const u = req.user!;
    const r = await pool.query(`SELECT password_hash FROM users WHERE id = $1`, [u.id]);
    if (!(await verifyPassword(r.rows[0].password_hash, p.data.current))) return res.status(400).json({ error: "La contraseña actual no es correcta." });
    const problem = passwordProblems(p.data.next, u.username);
    if (problem) return res.status(400).json({ error: problem });
    if (p.data.next === p.data.current) return res.status(400).json({ error: "La nueva contraseña debe ser distinta de la actual." });
    await pool.query(`UPDATE users SET password_hash = $2, must_change_password = false, password_changed_at = now() WHERE id = $1`, [u.id, await hashPassword(p.data.next)]);
    await revokeUserSessions(u.id, req.cookies?.[SESSION_COOKIE]);
    await securityEvent({ actor: u.name, companyId: "sistema", module: "Seguridad", action: "Cambio de contraseña", folio: u.username, detail: "Se cerraron las demás sesiones", result: "Éxito" }, u.id, clientIp(req));
    await refreshUsers();
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});
