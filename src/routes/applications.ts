import { randomBytes } from "node:crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { pool } from "../db";
import { env } from "../env";
import { clientIp } from "../security/middleware";

/**
 * Solicitud externa de préstamo (§24). PENDIENTE DE CONFIRMACIÓN DEL CLIENTE.
 *  - Apagada por defecto (FEATURE_EXTERNAL_APPLICATIONS=false): todas las rutas responden 404.
 *  - Sólo recibe y guarda la solicitud con estatus "Recibida" para revisión interna.
 *  - NUNCA crea clientes ni créditos automáticamente.
 *  - No acepta archivos (los documentos se solicitan después por un canal interno).
 */
export const applications = Router();

applications.use((_req, res, next) => (env.FEATURE_EXTERNAL_APPLICATIONS === "true" ? next() : res.status(404).json({ error: "No encontrado" })));
applications.use(rateLimit({ windowMs: 60 * 60_000, limit: 5, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiadas solicitudes. Intenta más tarde." } }));

const body = z.object({
  company: z.enum(["apsara", "ashir"]),
  name: z.string().trim().min(3).max(200),
  phone: z.string().trim().regex(/^[0-9 +()-]{8,20}$/),
  email: z.string().trim().email().max(200).optional().or(z.literal("")),
  amountCents: z.number().int().min(100_00).max(100_000_000_00),
  termMonths: z.number().int().min(1).max(120),
  purpose: z.string().trim().max(1000),
  guarantee: z.string().trim().max(1000),
  consent: z.literal(true),
  // Campo trampa contra envíos automatizados: debe llegar vacío.
  website: z.string().max(0).optional(),
});

applications.post("/applications", async (req, res, next) => {
  try {
    const p = body.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: "Revisa los datos capturados." });
    const { website: _w, consent: _c, ...data } = p.data;
    const id = `sol-${randomBytes(8).toString("hex")}`;
    await pool.query("INSERT INTO loan_applications (id, company_id, data, status, ip) VALUES ($1,$2,$3,'Recibida',$4)", [id, data.company, JSON.stringify(data), clientIp(req)]);
    res.status(201).json({ ok: true, folio: id });
  } catch (e) {
    next(e);
  }
});
