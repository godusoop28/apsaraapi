import { createHash, randomBytes } from "node:crypto";
import express, { Router } from "express";
import { z } from "zod";
import { pool } from "../db";
import type { CompanyId, DemoState, Role } from "../domain/types";
import { clientIp } from "../security/middleware";
import { canAccessCompany, FILE_MODULE, getState, HttpError, runAction, scopeRows } from "../state/engine";
import type { EntityKey } from "../state/tables";

/**
 * Carga y descarga protegida de archivos (expedientes, comprobantes de gastos).
 *  - Sólo usuarios autenticados, con acceso a la empresa del expediente y con permiso.
 *  - Se valida el tipo REAL del archivo por su firma (no por la extensión ni por el tipo declarado).
 *  - Máximo 6 MB. El contenido se guarda en file_blobs y nunca se sirve como HTML.
 */
export const files = Router();

// 6 MB: en base64 ocupa ~8 MB, por debajo del límite del proxy del front (10 MB).
const MAX_BYTES = 6 * 1024 * 1024;

/** Firmas permitidas: PDF, PNG, JPEG y WEBP. */
function sniff(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return { mime: "image/webp", ext: "webp" };
  return null;
}

function can(s: DemoState, role: Role, module: string, perm: string) {
  if (role === "Administrador") return true;
  return !!(s.permissions as Record<string, Record<string, Record<string, boolean>>>)?.[role]?.[module]?.[perm];
}

const uploadBody = z.object({
  company: z.enum(["apsara", "ashir"]),
  entityType: z.enum(["client", "credit", "expense", "investor", "investment", "guarantee"]),
  entityId: z.string().min(1).max(80),
  docId: z.string().max(80).optional(),
  name: z.string().min(1).max(160),
  contentBase64: z.string().min(4).max(Math.ceil((MAX_BYTES * 4) / 3) + 8),
  replaceReason: z.string().max(500).optional(),
});

files.post("/files", express.json({ limit: "12mb" }), async (req, res, next) => {
  try {
    const p = uploadBody.safeParse(req.body);
    if (!p.success) return res.status(400).json({ error: "Solicitud inválida" });
    const b = p.data;
    const user = req.user!;
    if (!canAccessCompany(user, b.company)) return res.status(403).json({ error: "No tienes acceso a esta empresa" });
    const s = await getState();
    const module = b.entityType === "expense" ? "Gastos y gestiones" : "Documentos";
    const perm = b.entityType === "expense" ? "registrar" : "crear";
    if (!can(s, user.role, module, perm)) return res.status(403).json({ error: `Tu rol (${user.role}) no permite cargar archivos en ${module}` });
    const replacing = (s.files ?? []).some((f) => f.entityType === b.entityType && f.entityId === b.entityId && f.status === "Vigente" && (b.docId ? f.docId === b.docId : b.entityType === "expense"));
    if (replacing && !can(s, user.role, "Documentos", "autorizar")) return res.status(403).json({ error: "Reemplazar un archivo vigente requiere autorización (permiso Autorizar en Documentos)." });

    const buf = Buffer.from(b.contentBase64, "base64");
    if (!buf.length || buf.length > MAX_BYTES) return res.status(413).json({ error: "El archivo excede 6 MB o está vacío" });
    const kind = sniff(buf);
    if (!kind) return res.status(415).json({ error: "Formato no permitido. Sólo PDF, PNG, JPG o WEBP." });
    const sha256 = createHash("sha256").update(buf).digest("hex");
    const id = `f-${randomBytes(12).toString("hex")}`;
    const safeName = b.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/\.[^.]*$/, "") + "." + kind.ext;

    await pool.query("INSERT INTO file_blobs (id, company_id, mime, size, sha256, content, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [id, b.company, kind.mime, buf.length, sha256, buf, user.id]);
    let out;
    try {
      out = await runAction(user, b.company, "registerFile", [{ id, name: safeName, mime: kind.mime, size: buf.length, sha256, entityType: b.entityType, entityId: b.entityId, docId: b.docId, replaceReason: b.replaceReason }], clientIp(req), true);
    } catch (e) {
      await pool.query("DELETE FROM file_blobs WHERE id = $1", [id]).catch(() => {});
      throw e;
    }
    const r = out.result as { ok: boolean; reason?: string } | null;
    if (!r?.ok) {
      await pool.query("DELETE FROM file_blobs WHERE id = $1", [id]).catch(() => {});
      return res.status(409).json({ error: r?.reason ?? "No se pudo registrar el archivo" });
    }
    const st = await getState();
    const upserts = Object.fromEntries(Object.entries(out.patch.upserts).map(([k, v]) => [k, scopeRows(st, user, k as EntityKey, (v ?? []) as { companyId: string }[])]));
    res.json({ id, result: out.result, version: out.version, patch: { ...out.patch, upserts } });
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

files.get("/files/:id", async (req, res, next) => {
  try {
    const id = z.string().regex(/^f-[a-f0-9]{24}$/).safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ error: "Solicitud inválida" });
    const s = await getState();
    const meta = (s.files ?? []).find((f) => f.id === id.data);
    if (!meta || !canAccessCompany(req.user!, meta.companyId as CompanyId)) return res.status(404).json({ error: "No encontrado" });
    const module = meta.entityType === "expense" ? "Gastos y gestiones" : "Documentos";
    if (!can(s, req.user!.role, module, "consultar")) return res.status(403).json({ error: "Sin permiso para consultar este archivo" });
    // Además del módulo Documentos, el rol debe poder consultar el módulo dueño del expediente (p. ej. Inversiones).
    if (!can(s, req.user!.role, FILE_MODULE[meta.entityType] ?? module, "consultar")) return res.status(403).json({ error: "Sin permiso para consultar este archivo" });
    const r = await pool.query<{ mime: string; content: Buffer }>("SELECT mime, content FROM file_blobs WHERE id = $1 AND company_id = $2", [meta.id, meta.companyId]);
    if (!r.rows.length) return res.status(404).json({ error: "No encontrado" });
    res.set({
      "Content-Type": r.rows[0].mime,
      "Content-Disposition": `attachment; filename="${meta.name.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
    res.send(r.rows[0].content);
  } catch (e) {
    next(e);
  }
});
