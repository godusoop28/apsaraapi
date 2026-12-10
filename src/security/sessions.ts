import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { pool } from "../db";
import type { CompanyId, Role } from "../domain/types";
import { env, isProd, SESSION_COOKIE } from "../env";

export interface SessionUser {
  id: string;
  username: string;
  name: string;
  email: string;
  role: Role;
  companies: CompanyId[];
  consolidatedAccess: boolean;
  mustChangePassword: boolean;
  /** PROVISIONAL: sesión del acceso de prueba sin contraseña (solo lectura). */
  readOnly?: boolean;
}

/** PROVISIONAL: marca de las sesiones del acceso de prueba sin contraseña. */
export const TEST_SESSION_MARK = "[acceso-prueba-solo-lectura]";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function createSession(res: Response, userId: string, ip: string | null, ua: string | null, expiresAt?: Date) {
  const token = randomBytes(32).toString("base64url");
  const expires = expiresAt ?? new Date(Date.now() + env.SESSION_ABSOLUTE_HOURS * 3600_000);
  await pool.query(`INSERT INTO sessions (id, user_id, expires_at, ip, user_agent) VALUES ($1,$2,$3,$4,$5)`, [sha256(token), userId, expires, ip, ua?.slice(0, 300) ?? null]);
  // Limpieza oportunista de sesiones vencidas
  pool.query(`DELETE FROM sessions WHERE expires_at < now() OR last_seen_at < now() - ($1 || ' minutes')::interval`, [String(env.SESSION_IDLE_MINUTES)]).catch(() => {});
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isProd,
    sameSite: "strict",
    path: "/",
    expires,
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: isProd, sameSite: "strict", path: "/" });
}

export async function destroySession(req: Request) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string" && token) await pool.query(`DELETE FROM sessions WHERE id = $1`, [sha256(token)]);
}

export async function revokeUserSessions(userId: string, exceptToken?: string) {
  if (exceptToken) await pool.query(`DELETE FROM sessions WHERE user_id = $1 AND id <> $2`, [userId, sha256(exceptToken)]);
  else await pool.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
}

/** Valida la cookie: sesión vigente, sin inactividad excesiva y usuario activo. */
export async function readSession(req: Request): Promise<SessionUser | null> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== "string" || token.length < 20 || token.length > 100) return null;
  const r = await pool.query(
    `SELECT s.id AS sid, s.last_seen_at, s.user_agent, u.id, u.username, u.name, u.email, u.role, u.companies, u.consolidated_access, u.must_change_password
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now() AND u.status = 'Activo'
        AND s.last_seen_at > now() - ($2 || ' minutes')::interval`,
    [sha256(token), String(env.SESSION_IDLE_MINUTES)],
  );
  const row = r.rows[0];
  if (!row) return null;
  if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
    pool.query(`UPDATE sessions SET last_seen_at = now() WHERE id = $1`, [row.sid]).catch(() => {});
    pool.query(`UPDATE users SET last_activity_at = now() WHERE id = $1`, [row.id]).catch(() => {});
  }
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    email: row.email,
    role: row.role,
    companies: row.companies,
    consolidatedAccess: row.consolidated_access,
    mustChangePassword: row.must_change_password,
    readOnly: typeof row.user_agent === "string" && row.user_agent.startsWith(TEST_SESSION_MARK),
  };
}
