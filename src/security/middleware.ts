import type { NextFunction, Request, Response } from "express";
import { allowedOrigins } from "../env";
import { readSession, type SessionUser } from "./sessions";

declare module "express-serve-static-core" {
  interface Request {
    user?: SessionUser;
  }
}

export const clientIp = (req: Request): string | null => (req.ip ?? null)?.slice(0, 64) ?? null;

/**
 * Protección CSRF para operaciones que modifican datos:
 *  - la cookie de sesión es SameSite=Strict,
 *  - se exige el encabezado personalizado X-Apsara-Request (un formulario de otro sitio no puede enviarlo),
 *  - si el navegador manda Origin, debe estar en la lista permitida.
 */
export function csrf(req: Request, res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  if (req.get("x-apsara-request") !== "1") return res.status(403).json({ error: "Solicitud rechazada" });
  const origin = req.get("origin");
  if (origin && !allowedOrigins.includes(origin.replace(/\/$/, ""))) return res.status(403).json({ error: "Origen no permitido" });
  next();
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const u = await readSession(req);
    if (!u) return res.status(401).json({ error: "Sesión no válida o vencida" });
    // PROVISIONAL: el acceso de prueba sin contraseña sólo puede consultar.
    if (u.readOnly && req.method !== "GET" && req.method !== "HEAD") return res.status(403).json({ error: "Acceso de prueba: solo lectura" });
    req.user = u;
    next();
  } catch (e) {
    next(e);
  }
}

/** Si el usuario debe cambiar su contraseña, sólo puede consultar su sesión y cambiarla. */
export function requirePasswordFresh(req: Request, res: Response, next: NextFunction) {
  if (req.user?.mustChangePassword) return res.status(428).json({ error: "Debes cambiar tu contraseña antes de continuar", code: "PASSWORD_CHANGE_REQUIRED" });
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== "Administrador") return res.status(403).json({ error: "Sólo un administrador puede realizar esta operación" });
  next();
}
