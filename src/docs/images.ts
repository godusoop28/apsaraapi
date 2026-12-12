/**
 * Imágenes de las plantillas de Word.
 *
 * Criterio (verificado en los 16 formatos entregados): los logotipos y elementos gráficos institucionales están en los
 * encabezados y pies de página; las imágenes del CUERPO del documento son identificaciones (INE, pasaporte) de
 * operaciones anteriores. Por eso:
 *  - las imágenes de encabezados y pies se conservan;
 *  - las del cuerpo se sustituyen por una imagen en blanco que conserva el espacio y el tamaño del diseño, se retira la
 *    capa HD Photo asociada y el texto alternativo. La empresa debe aprobar la sustitución antes de usar el formato.
 * La generación (vista previa incluida) se bloquea en el servidor si una plantilla conserva imágenes del cuerpo sin
 * sanitizar, aunque el documento sea de prueba.
 */
import { createHash } from "node:crypto";
import { setText, text, type Pkg } from "./ooxml";

/** PNG en blanco de 1×1 (el tamaño visible lo da el dibujo de Word, que se conserva). */
export const BLANK_PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC", "base64"));
const BLANK_SHA = createHash("sha256").update(BLANK_PNG).digest("hex");

const DOC_RELS = "word/_rels/document.xml.rels";
const IMAGE_TYPE = /\/relationships\/image"/;
const HDPHOTO_TYPE = /\/relationships\/hdphoto"/;

interface Rel {
  xml: string;
  id: string;
  target: string;
  path: string;
  kind: "image" | "hdphoto";
}

function bodyRels(pkg: Pkg): Rel[] {
  const xml = text(pkg, DOC_RELS) ?? "";
  const out: Rel[] = [];
  for (const m of xml.match(/<Relationship [^>]*\/>/g) ?? []) {
    const kind = IMAGE_TYPE.test(m) ? "image" : HDPHOTO_TYPE.test(m) ? "hdphoto" : null;
    if (!kind || /TargetMode="External"/.test(m)) continue;
    const id = /Id="([^"]+)"/.exec(m)?.[1] ?? "";
    const target = /Target="([^"]+)"/.exec(m)?.[1] ?? "";
    out.push({ xml: m, id, target, path: target.startsWith("/") ? target.slice(1) : `word/${target}`, kind });
  }
  return out;
}

/** Imágenes del cuerpo que no han sido sanitizadas (cualquier contenido distinto de la imagen en blanco). */
export function unsafeBodyImages(pkg: Pkg): string[] {
  return bodyRels(pkg)
    .filter((r) => r.kind === "hdphoto" || !pkg.has(r.path) || createHash("sha256").update(pkg.get(r.path)!).digest("hex") !== BLANK_SHA)
    .map((r) => r.path);
}

/** Sanitiza las imágenes del cuerpo en la copia de trabajo. Devuelve cuántas se sustituyeron o retiraron. */
export function sanitizeBodyImages(pkg: Pkg): { replaced: number; removedLayers: number } {
  let rels = text(pkg, DOC_RELS) ?? "";
  let doc = text(pkg, "word/document.xml") ?? "";
  let ct = text(pkg, "[Content_Types].xml") ?? "";
  let replaced = 0;
  let removedLayers = 0;
  const otherRefs = (path: string) =>
    [...pkg.keys()].filter((n) => n.endsWith(".rels") && n !== DOC_RELS).some((n) => (text(pkg, n) ?? "").includes(path.replace(/^word\//, "")));
  for (const r of bodyRels(pkg)) {
    if (r.kind === "hdphoto") {
      // Capa de alta definición de la misma fotografía: se elimina junto con su referencia en el dibujo.
      // Sólo etiquetas <a:ext ...> de apertura: <a:ext cx=".." cy=".."/> (tamaño del dibujo, autocerrada) no debe tomarse
      // como inicio, porque la coincidencia se extendería hasta el </a:ext> de la capa y rompería el XML.
      doc = doc.replace(new RegExp(`<a:ext\\b(?:[^>/]|/(?!>))*>(?:(?!</a:ext>)[\\s\\S])*?r:embed="${r.id}"(?:(?!</a:ext>)[\\s\\S])*?</a:ext>`, "g"), "");
      rels = rels.replace(r.xml, "");
      if (!otherRefs(r.path)) pkg.delete(r.path);
      removedLayers++;
      continue;
    }
    if (/\.png$/i.test(r.path)) {
      if (!otherRefs(r.path)) pkg.set(r.path, BLANK_PNG);
      else {
        const np = `media/sanitizada-${r.id}.png`;
        pkg.set(`word/${np}`, BLANK_PNG);
        rels = rels.replace(r.xml, r.xml.replace(/Target="[^"]+"/, `Target="${np}"`));
      }
    } else {
      const np = `media/sanitizada-${r.id}.png`;
      pkg.set(`word/${np}`, BLANK_PNG);
      rels = rels.replace(r.xml, r.xml.replace(/Target="[^"]+"/, `Target="${np}"`));
      if (!otherRefs(r.path)) pkg.delete(r.path);
    }
    replaced++;
  }
  // Sin texto alternativo ni títulos (pueden contener nombres) en los dibujos del cuerpo; listas de extensiones vacías fuera.
  doc = doc
    .replace(/(<wp:docPr\b[^>]*?)\s(?:descr|title)="[^"]*"/g, "$1")
    .replace(/(<wp:docPr\b[^>]*?)\s(?:descr|title)="[^"]*"/g, "$1")
    .replace(/<a:extLst>\s*<\/a:extLst>/g, "");
  if (replaced && !/<Default Extension="png"/i.test(ct)) ct = ct.replace("<Default ", '<Default Extension="png" ContentType="image/png"/><Default ');
  setText(pkg, DOC_RELS, rels);
  setText(pkg, "word/document.xml", doc);
  setText(pkg, "[Content_Types].xml", ct);
  return { replaced, removedLayers };
}
