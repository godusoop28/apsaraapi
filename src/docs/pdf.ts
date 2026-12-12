/**
 * Conversión DOCX → PDF con LibreOffice en modo headless, en el propio servidor (los documentos no salen a servicios
 * externos). El PDF se obtiene del MISMO DOCX generado, así ambos tienen los mismos valores.
 *
 * Disponibilidad: se usa la ruta de SOFFICE_PATH o «soffice» en el PATH. El servicio actual de Render (runtime Node,
 * plan gratuito) no incluye LibreOffice: en ese caso `available` es false, se entrega sólo el Word y la interfaz lo
 * informa. Nunca se simula una conversión.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CANDIDATES = [process.env.SOFFICE_PATH, "/usr/bin/soffice", "/usr/lib/libreoffice/program/soffice", "/opt/libreoffice/program/soffice", "C:\\Program Files\\LibreOffice\\program\\soffice.exe"].filter(Boolean) as string[];

let cached: string | null | undefined;

export function converterPath(): string | null {
  if (cached !== undefined) return cached;
  cached = CANDIDATES.find((p) => existsSync(p)) ?? null;
  return cached;
}

export const pdfAvailable = () => converterPath() !== null;

/**
 * Una sola conversión a la vez: LibreOffice consume ~150–250 MB por proceso y el servidor actual tiene 512 MB.
 * Las solicitudes siguientes esperan su turno (cola en memoria).
 */
let queue: Promise<unknown> = Promise.resolve();

export function docxToPdf(docx: Uint8Array): Promise<Uint8Array | null> {
  const run = queue.then(() => convert(docx));
  queue = run.catch(() => null);
  return run;
}

async function convert(docx: Uint8Array): Promise<Uint8Array | null> {
  const bin = converterPath();
  if (!bin) return null;
  const dir = await mkdtemp(join(tmpdir(), "apsara-doc-"));
  try {
    const input = join(dir, "documento.docx");
    await writeFile(input, docx);
    await new Promise<void>((resolve, reject) => {
      execFile(
        bin,
        [`-env:UserInstallation=${pathToFileURL(join(dir, "perfil")).href}`, "--headless", "--norestore", "--convert-to", "pdf", "--outdir", dir, input],
        // Sin shell (execFile), con perfil temporal propio y tiempo máximo; la salida del proceso no se registra.
        { timeout: 90_000, windowsHide: true, maxBuffer: 1024 * 1024, killSignal: "SIGKILL" },
        (err) => (err ? reject(err) : resolve()),
      );
    });
    const out = await readFile(join(dir, "documento.pdf"));
    if (out.subarray(0, 5).toString("latin1") !== "%PDF-") return null;
    return new Uint8Array(out);
  } finally {
    // Los temporales se eliminan siempre (también si la conversión falla).
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
