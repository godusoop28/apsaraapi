import { createHash, randomBytes } from "node:crypto";
import express, { Router, type Response } from "express";
import { z } from "zod";
import { pool } from "../db";
import { isOfficialType, OFFICIAL_FORMATS, officialAvailable, officialFileName, pickWordTemplate, resolutionDigest, resolveOfficialDoc, type OfficialContext, type OfficialDocType } from "../domain/officialdocs";
import type { CompanyId, DemoState, GeneratedDoc } from "../domain/types";
import { normalizeTemplate } from "../docs/normalize";
import { DOCX_MIME } from "../docs/ooxml";
import { docxToPdf, pdfAvailable } from "../docs/pdf";
import { renderTemplate, UnsafeTemplateError } from "../docs/render";
import { clientIp } from "../security/middleware";
import type { SessionUser } from "../security/sessions";
import { canAccessCompany, getState, hasPermission, HttpError, runAction, scopeRows } from "../state/engine";
import type { EntityKey } from "../state/tables";

/**
 * Documentos oficiales en Word (formatos entregados por APSARA y ASHIR).
 *  POST /api/templates/word          incorpora un formato (se normaliza: sin macros ni conexión a Access) · Plantillas/administrar
 *  GET  /api/templates/:id/file      descarga la plantilla normalizada · Plantillas/consultar
 *  POST /api/documents/preview       vista previa (no guarda nada ni registra movimientos) · Documentos/crear
 *  POST /api/documents/generate      genera, guarda el archivo y lo registra en el historial · Documentos/crear
 *  GET  /api/documents/:id/:kind     descarga docx | pdf de un documento generado · Documentos/consultar
 * Todo se valida en el servidor: sesión, empresa, permiso, pertenencia del expediente, garantía u operación, plantilla
 * de la empresa y campos manuales permitidos. El navegador sólo envía identificadores, selecciones y campos manuales.
 */
export const docs = Router();

const MAX_TEMPLATE = 6 * 1024 * 1024;
const company = z.enum(["apsara", "ashir"]);
const officialType = z.string().refine((t) => isOfficialType(t), "Tipo de documento desconocido") as unknown as z.ZodType<OfficialDocType>;
const idStr = z.string().min(1).max(80).regex(/^[A-Za-z0-9._:-]+$/);
const ctxSchema = z.object({
  type: officialType,
  sourceId: idStr,
  guaranteeId: idStr.optional(),
  operationId: idStr.optional(),
  guarantorId: idStr.optional(),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  manual: z.record(z.string().regex(/^[A-Za-z0-9]{1,40}$/), z.string().max(200)).optional(),
});
const docBody = z.object({ company, ctx: ctxSchema, context: z.string().max(60).optional() });

const SOURCE_MODULE = { credit: "Créditos", investment: "Inversiones" } as const;

function fail(res: Response, status: number, error: string, extra?: Record<string, unknown>) {
  return res.status(status).json({ error, ...extra });
}

function scopedPatch(st: DemoState, user: SessionUser, patch: { upserts: Record<string, unknown[]> } & Record<string, unknown>) {
  const upserts = Object.fromEntries(Object.entries(patch.upserts).map(([k, v]) => [k, scopeRows(st, user, k as EntityKey, (v ?? []) as { companyId: string }[])]));
  return { ...patch, upserts };
}

/** Comprobaciones comunes de una solicitud de documento. Devuelve la resolución y la plantilla vigente. */
async function prepare(res: Response, user: SessionUser, body: z.infer<typeof docBody>) {
  if (!canAccessCompany(user, body.company)) return void fail(res, 403, "El expediente no pertenece a la empresa activa.");
  const st = await getState();
  if (!hasPermission(st, user.role, "Documentos", "crear")) return void fail(res, 403, "No tiene permisos para realizar esta operación.");
  const fmt = OFFICIAL_FORMATS[body.ctx.type];
  if (!hasPermission(st, user.role, SOURCE_MODULE[fmt.source], "consultar")) return void fail(res, 403, "No tiene permisos para consultar este expediente.");
  if (!officialAvailable(body.ctx.type, body.company)) return void fail(res, 404, "No existe una plantilla disponible para esta empresa.");
  const r = resolveOfficialDoc(st, body.company, body.ctx as OfficialContext);
  if (r.error) return void fail(res, r.error.includes("empresa activa") ? 403 : 409, r.error);
  if (r.blockers.length) return void fail(res, 409, r.blockers.join(" "), { blockers: r.blockers });
  const tpl = pickWordTemplate(st.templates ?? [], body.company, body.ctx.type);
  if (!tpl?.fileId) return void fail(res, 404, "No existe una plantilla disponible para esta empresa: incorpore el formato en Configuración › Plantillas.");
  const blob = await pool.query<{ content: Buffer }>("SELECT content FROM file_blobs WHERE id = $1 AND company_id = $2", [tpl.fileId, body.company]);
  if (!blob.rows.length) return void fail(res, 404, "El archivo de la plantilla no está disponible.");
  return { st, r, tpl, template: new Uint8Array(blob.rows[0].content) };
}

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

docs.post("/templates/word", express.json({ limit: "10mb" }), async (req, res, next) => {
  try {
    const p = z.object({ company, type: officialType, name: z.string().min(1).max(160), contentBase64: z.string().min(8).max(Math.ceil((MAX_TEMPLATE * 4) / 3) + 8) }).safeParse(req.body);
    if (!p.success) return fail(res, 400, "Solicitud inválida");
    const b = p.data;
    const user = req.user!;
    if (!canAccessCompany(user, b.company)) return fail(res, 403, "No tiene acceso a esta empresa.");
    const st = await getState();
    if (!hasPermission(st, user.role, "Plantillas", "administrar")) return fail(res, 403, "No tiene permisos para administrar plantillas.");
    if (!officialAvailable(b.type, b.company)) return fail(res, 409, `${b.company.toUpperCase()} no entregó un formato de «${OFFICIAL_FORMATS[b.type].label}»: no se usa el de la otra empresa.`);
    const buf = Buffer.from(b.contentBase64, "base64");
    if (!buf.length || buf.length > MAX_TEMPLATE) return fail(res, 413, "El archivo excede 6 MB o está vacío.");
    let out;
    try {
      out = normalizeTemplate(new Uint8Array(buf), b.type, b.company);
    } catch (e) {
      return fail(res, 400, e instanceof Error && /^(El archivo|El formato) /.test(e.message) ? e.message : "No fue posible leer el formato de Word.");
    }
    const id = `f-${randomBytes(12).toString("hex")}`;
    await pool.query("INSERT INTO file_blobs (id, company_id, mime, size, sha256, content, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [id, b.company, DOCX_MIME, out.docx.length, out.sha256, Buffer.from(out.docx), user.id]);
    let r;
    try {
      r = await runAction(user, b.company, "registerWordTemplate", [{ type: b.type, fileId: id, sha256: out.sha256, size: out.docx.length, source: { name: b.name.slice(0, 160), sha256: out.sourceSha256 }, tokens: out.tokens, issues: out.issues, observations: out.observations }], clientIp(req), true);
    } catch (e) {
      await pool.query("DELETE FROM file_blobs WHERE id = $1", [id]).catch(() => {});
      throw e;
    }
    const result = r.result as { ok: boolean; reason?: string; id?: string } | null;
    if (!result?.ok) {
      await pool.query("DELETE FROM file_blobs WHERE id = $1", [id]).catch(() => {});
      return fail(res, 409, result?.reason ?? "No se pudo registrar la plantilla.");
    }
    res.json({ id: result.id, report: { tokens: out.tokens, issues: out.issues, observations: out.observations, removed: out.removed }, version: r.version, patch: scopedPatch(await getState(), user, r.patch as never) });
  } catch (e) {
    if (e instanceof HttpError) return fail(res, e.status, e.message);
    next(e);
  }
});

docs.get("/templates/:id/file", async (req, res, next) => {
  try {
    const st = await getState();
    const t = (st.templates ?? []).find((x) => x.id === req.params.id && x.format === "word");
    if (!t || t.companyId === "ambas" || !canAccessCompany(req.user!, t.companyId)) return fail(res, 404, "No encontrado");
    if (!hasPermission(st, req.user!.role, "Plantillas", "consultar") && !hasPermission(st, req.user!.role, "Plantillas", "administrar")) return fail(res, 403, "No tiene permisos para realizar esta operación.");
    const r = await pool.query<{ content: Buffer }>("SELECT content FROM file_blobs WHERE id = $1 AND company_id = $2", [t.fileId, t.companyId]);
    if (!r.rows.length) return fail(res, 404, "No encontrado");
    res.set({ "Content-Type": DOCX_MIME, "Content-Disposition": `attachment; filename="${t.companyId.toUpperCase()}-plantilla-${t.type}-v${t.version}.docx"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" });
    res.send(r.rows[0].content);
  } catch (e) {
    next(e);
  }
});

docs.post("/documents/preview", async (req, res, next) => {
  try {
    const p = docBody.safeParse(req.body);
    if (!p.success) return fail(res, 400, "Solicitud inválida");
    const ok = await prepare(res, req.user!, p.data);
    if (!ok) return;
    const { r, tpl, template } = ok;
    // La vista previa no guarda archivos, no crea registros y no toca saldos.
    const docx = renderTemplate(template, { values: r.values, kinds: r.kinds, rows: r.rows, draft: tpl.status !== "Oficial" });
    let pdf: Uint8Array | null = null;
    if (pdfAvailable()) pdf = await docxToPdf(docx).catch(() => null);
    res.set("Cache-Control", "private, no-store");
    res.json({ docxBase64: b64(docx), pdfBase64: pdf ? b64(pdf) : null, pdfAvailable: pdfAvailable(), template: { id: tpl.id, version: tpl.version, status: tpl.status }, missing: r.missing, warnings: r.warnings, officialBlockers: r.officialBlockers });
  } catch (e) {
    if (e instanceof HttpError) return fail(res, e.status, e.message);
    if (e instanceof UnsafeTemplateError) return fail(res, 423, e.message);
    console.error("[documentos] vista previa:", e instanceof Error ? e.message : "error");
    fail(res, 500, "No fue posible generar la vista previa.");
  }
});

docs.post("/documents/generate", async (req, res, next) => {
  const saved: string[] = [];
  try {
    const p = docBody.safeParse(req.body);
    if (!p.success) return fail(res, 400, "Solicitud inválida");
    const user = req.user!;
    const ok = await prepare(res, user, p.data);
    if (!ok) return;
    const { st, r, tpl, template } = ok;
    const official = tpl.status === "Oficial";
    if (official && (r.missing.length || r.officialBlockers.length)) {
      return fail(res, 422, [r.missing.length ? `Faltan datos obligatorios: ${r.missing.join(", ")}.` : "", ...r.officialBlockers].filter(Boolean).join(" "), { missing: r.missing, officialBlockers: r.officialBlockers });
    }
    const docx = renderTemplate(template, { values: r.values, kinds: r.kinds, rows: r.rows, draft: !official });
    let pdf: Uint8Array | null = null;
    let pdfError: string | undefined;
    if (pdfAvailable()) {
      pdf = await docxToPdf(docx).catch(() => null);
      if (!pdf) pdfError = "No fue posible convertir el documento a PDF. El documento fue generado correctamente en Word.";
    }
    const previous = (st.generatedDocs ?? []).filter((d) => d.type === p.data.ctx.type && d.sourceId === r.sourceId).length;
    const suffix = previous ? `${previous + 1}` : "";
    const docxName = officialFileName(p.data.company, r.sourceKey, p.data.ctx.type, "docx", suffix);
    const docxId = `f-${randomBytes(12).toString("hex")}`;
    const docxSha = createHash("sha256").update(docx).digest("hex");
    await pool.query("INSERT INTO file_blobs (id, company_id, mime, size, sha256, content, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [docxId, p.data.company, DOCX_MIME, docx.length, docxSha, Buffer.from(docx), user.id]);
    saved.push(docxId);
    const files: { docx: string; docxName: string; docxSha256: string; pdf?: string; pdfName?: string } = { docx: docxId, docxName, docxSha256: docxSha };
    if (pdf) {
      const pdfId = `f-${randomBytes(12).toString("hex")}`;
      await pool.query("INSERT INTO file_blobs (id, company_id, mime, size, sha256, content, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [pdfId, p.data.company, "application/pdf", pdf.length, createHash("sha256").update(pdf).digest("hex"), Buffer.from(pdf), user.id]);
      saved.push(pdfId);
      files.pdf = pdfId;
      files.pdfName = officialFileName(p.data.company, r.sourceKey, p.data.ctx.type, "pdf", suffix);
    }
    const out = await runAction(user, p.data.company, "registerWordDocument", [{ ctx: p.data.ctx, templateId: tpl.id, digest: resolutionDigest(r), context: p.data.context ?? "", files }], clientIp(req), true);
    const result = out.result as { ok: boolean; reason?: string; id?: string } | null;
    if (!result?.ok) {
      await pool.query("DELETE FROM file_blobs WHERE id = ANY($1)", [saved]).catch(() => {});
      return fail(res, 409, result?.reason ?? "No se pudo registrar el documento.");
    }
    res.json({ id: result.id, status: official ? "Emitido" : "Prueba sin validez", pdfAvailable: pdfAvailable(), pdfError, version: out.version, patch: scopedPatch(await getState(), user, out.patch as never) });
  } catch (e) {
    if (saved.length) await pool.query("DELETE FROM file_blobs WHERE id = ANY($1)", [saved]).catch(() => {});
    if (e instanceof HttpError) return fail(res, e.status, e.message);
    if (e instanceof UnsafeTemplateError) return fail(res, 423, e.message);
    console.error("[documentos] generación:", e instanceof Error ? e.message : "error");
    if (!res.headersSent) fail(res, 500, "No fue posible generar el documento.");
    else next(e);
  }
});

docs.get("/documents/:id/:kind", async (req, res, next) => {
  try {
    const kind = z.enum(["docx", "pdf"]).safeParse(req.params.kind);
    if (!kind.success) return fail(res, 400, "Solicitud inválida");
    const st = await getState();
    const d = (st.generatedDocs ?? []).find((x) => x.id === req.params.id) as GeneratedDoc | undefined;
    if (!d || d.format !== "word" || !canAccessCompany(req.user!, d.companyId as CompanyId)) return fail(res, 404, "No encontrado");
    if (!hasPermission(st, req.user!.role, "Documentos", "consultar") || !hasPermission(st, req.user!.role, SOURCE_MODULE[d.sourceType], "consultar")) return fail(res, 403, "No tiene permisos para realizar esta operación.");
    const fileId = kind.data === "pdf" ? d.files?.pdf : d.files?.docx;
    if (!fileId) return fail(res, 404, kind.data === "pdf" ? "El PDF no está disponible para este documento: el servidor no tiene conversor configurado." : "No encontrado");
    const r = await pool.query<{ content: Buffer; mime: string }>("SELECT content, mime FROM file_blobs WHERE id = $1 AND company_id = $2", [fileId, d.companyId]);
    if (!r.rows.length) return fail(res, 404, "No encontrado");
    const name = (kind.data === "pdf" ? d.files?.pdfName : d.files?.docxName) ?? `${d.folio}.${kind.data}`;
    res.set({ "Content-Type": kind.data === "pdf" ? "application/pdf" : DOCX_MIME, "Content-Disposition": `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, "_")}"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" });
    res.send(r.rows[0].content);
  } catch (e) {
    next(e);
  }
});
