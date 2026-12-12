/**
 * Formatos oficiales de fábrica. Los Word entregados por APSARA y ASHIR se normalizaron con `tools/bundle-templates.ts`
 * (sin macros, sin conexión a Access, sin datos residuales e imágenes del cuerpo sanitizadas) y viven en `templates/`.
 * Al arrancar, la API instala como plantilla OFICIAL cada formato que la empresa todavía no tenga, para que los
 * documentos se puedan generar desde el primer momento sin incorporarlos a mano.
 *
 * Reglas:
 *  - Si la empresa ya tiene una plantilla oficial de ese tipo incorporada por un administrador, se respeta.
 *  - Si la oficial vigente es de fábrica y el paquete trae una versión distinta, se instala la nueva como versión siguiente.
 *  - El archivo se verifica contra la huella del manifiesto y no debe conservar imágenes del cuerpo sin sanitizar.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OFFICIAL_FORMATS, officialAvailable, pickWordTemplate, type OfficialDocType } from "../domain/officialdocs";
import type { CompanyId } from "../domain/types";
import type { SessionUser } from "../security/sessions";
import { unsafeBodyImages } from "./images";
import { DOCX_MIME, readPkg } from "./ooxml";

export interface BundledEntry {
  company: CompanyId;
  type: OfficialDocType;
  file: string;
  name: string;
  sha256: string;
  sourceSha256: string;
  size: number;
  tokens: string[];
  issues: string[];
  observations: string[];
}

/** Carpeta templates/ en la raíz del proyecto (desde src/docs o dist/docs). */
export const TEMPLATES_DIR = join(__dirname, "..", "..", "templates");

const SYSTEM: SessionUser = { id: "", username: "sistema", name: "Sistema", email: "", role: "Administrador", companies: ["apsara", "ashir"], consolidatedAccess: true, mustChangePassword: false };

export function bundledManifest(dir = TEMPLATES_DIR): BundledEntry[] {
  const file = join(dir, "manifest.json");
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, "utf8")) as BundledEntry[];
}

/** Lee y verifica el DOCX normalizado de un formato de fábrica. */
export function bundledFile(e: BundledEntry, dir = TEMPLATES_DIR): Uint8Array {
  const buf = new Uint8Array(readFileSync(join(dir, e.file)));
  if (createHash("sha256").update(buf).digest("hex") !== e.sha256) throw new Error(`La plantilla de fábrica ${e.file} no coincide con su huella.`);
  if (unsafeBodyImages(readPkg(buf)).length) throw new Error(`La plantilla de fábrica ${e.file} conserva imágenes sin sanitizar.`);
  return buf;
}

const isBundled = (sha: string | undefined, manifest: BundledEntry[]) => !!sha && manifest.some((m) => m.sha256 === sha);

/** Instala los formatos de fábrica que falten. Devuelve cuántos se instalaron. Nunca impide arrancar la API. */
export async function seedBundledTemplates(dir = TEMPLATES_DIR): Promise<number> {
  const manifest = bundledManifest(dir);
  if (!manifest.length) return 0;
  // Carga diferida: las pruebas usan los auxiliares de este módulo sin base de datos.
  const { pool } = await import("../db");
  const { getState, runAction } = await import("../state/engine");
  let installed = 0;
  for (const e of manifest) {
    try {
      if (!OFFICIAL_FORMATS[e.type] || !officialAvailable(e.type, e.company) || e.issues.length) continue;
      const st = await getState();
      const current = pickWordTemplate(st.templates ?? [], e.company, e.type);
      if (current?.status === "Oficial" && (current.sha256 === e.sha256 || !isBundled(current.sha256, manifest))) continue;
      const buf = bundledFile(e, dir);
      const id = `f-${randomBytes(12).toString("hex")}`;
      await pool.query("INSERT INTO file_blobs (id, company_id, mime, size, sha256, content, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,NULL)", [id, e.company, DOCX_MIME, buf.length, e.sha256, Buffer.from(buf)]);
      try {
        const r = await runAction(SYSTEM, e.company, "installBundledTemplate", [{ type: e.type, fileId: id, sha256: e.sha256, size: buf.length, source: { name: e.name, sha256: e.sourceSha256 }, tokens: e.tokens, observations: e.observations.slice(0, 20) }], null, true);
        const res = r.result as { ok: boolean; reason?: string } | null;
        if (!res?.ok) throw new Error(res?.reason ?? "no registrado");
        installed++;
      } catch (err) {
        await pool.query("DELETE FROM file_blobs WHERE id = $1", [id]).catch(() => {});
        throw err;
      }
    } catch (err) {
      console.error(`[plantillas] No se instaló ${e.company.toUpperCase()} · ${e.type}:`, err instanceof Error ? err.message : err);
    }
  }
  if (installed) console.log(`[plantillas] ${installed} formato(s) oficial(es) de fábrica instalado(s).`);
  return installed;
}
