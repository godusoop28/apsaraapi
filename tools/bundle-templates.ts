/**
 * Empaqueta los formatos oficiales entregados por la empresa como plantillas de fábrica.
 * Uso: npx tsx tools/bundle-templates.ts <carpeta con los .docm/.docx originales>
 * Normaliza cada archivo (sin macros, sin conexión a Access, sin datos residuales, imágenes del cuerpo sanitizadas)
 * y escribe la copia normalizada en templates/<empresa>/<tipo>.docx con su manifiesto. Los originales NO se copian.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KNOWN_FORMAT_FILES, normalizeTemplate } from "../src/docs/normalize";
import type { OfficialDocType } from "../src/domain/officialdocs";
import type { CompanyId } from "../src/domain/types";

const dir = process.argv[2];
if (!dir) throw new Error("Indique la carpeta con los formatos originales.");
const out = join(__dirname, "..", "templates");
const manifest: Record<string, unknown>[] = [];
for (const k of KNOWN_FORMAT_FILES) {
  const src = join(dir, k.file);
  if (!existsSync(src)) {
    console.warn(`FALTA ${k.file}`);
    continue;
  }
  // Un formato puede ser el de la otra empresa (compraventa): se valida contra la consulta de Access de su archivo.
  const owner = (k.file.toUpperCase().startsWith("ASHIR") ? "ashir" : "apsara") as CompanyId;
  const r = normalizeTemplate(new Uint8Array(readFileSync(src)), k.type as OfficialDocType, owner);
  mkdirSync(join(out, k.company), { recursive: true });
  const file = `${k.company}/${k.type}.docx`;
  writeFileSync(join(out, file), r.docx);
  manifest.push({ company: k.company, type: k.type, file, name: k.file, sha256: r.sha256, sourceSha256: r.sourceSha256, size: r.docx.length, tokens: r.tokens, issues: r.issues, observations: r.observations });
  console.log(`${r.issues.length ? "PROBLEMAS" : "OK"} ${k.file} · ${r.tokens.length} campos · ${r.sanitizedImages} imágenes sanitizadas${r.issues.length ? `\n  - ${r.issues.join("\n  - ")}` : ""}`);
}
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
