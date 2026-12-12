/**
 * Llenado de una plantilla Word normalizada con los datos resueltos del expediente.
 * Sustituye los marcadores {{Campo|formato}} (cada uno vive en un único w:t) y repite las filas modelo de las tablas
 * dinámicas ({{g:Columna}}) una vez por registro, conservando estilos, anchos y bordes. El resultado no tiene macros,
 * conexiones externas ni campos de combinación: es un archivo independiente y editable.
 */
import type { Document, Element } from "@xmldom/xmldom";
import { formatValue, type FieldKind } from "../domain/officialdocs";
import { unsafeBodyImages } from "./images";
import { all, makeRun, parseXml, readPkg, serializeXml, setText, text, textParts, W_NS, writePkg } from "./ooxml";

const TOKEN = /\{\{([A-Za-z0-9:]+)(?:\|(\w+))?\}\}/g;

export interface RenderInput {
  values: Record<string, string>;
  kinds: Record<string, FieldKind>;
  rows: Record<string, Record<string, string>[]>;
  /** Plantilla pendiente de aprobación: el documento lleva una leyenda visible de prueba sin validez. */
  draft: boolean;
}

const ROW_PREFIX: Record<string, string> = { g: "garantias" };

function fillRows(doc: Document, rows: RenderInput["rows"]) {
  for (const tr of all(doc, "w:tr")) {
    const txt = all(tr, "w:t").map((t) => t.textContent ?? "").join("");
    const m = /\{\{(\w+):/.exec(txt);
    if (!m) continue;
    const list = rows[ROW_PREFIX[m[1]] ?? m[1]] ?? [];
    for (const item of list) {
      const clone = tr.cloneNode(true) as Element;
      for (const t of all(clone, "w:t")) {
        const v = (t.textContent ?? "").replace(TOKEN, (_, name: string) => item[name.split(":")[1]] ?? "");
        while (t.firstChild) t.removeChild(t.firstChild);
        t.appendChild(doc.createTextNode(v));
      }
      tr.parentNode!.insertBefore(clone, tr);
    }
    tr.parentNode!.removeChild(tr);
  }
}

function fillTokens(doc: Document, input: RenderInput) {
  for (const t of all(doc, "w:t")) {
    const v = t.textContent ?? "";
    if (!v.includes("{{")) continue;
    const out = v.replace(TOKEN, (_, name: string, fmt?: string) => formatValue(input.kinds[name] ?? "text", input.values[name] ?? "", fmt ?? ""));
    while (t.firstChild) t.removeChild(t.firstChild);
    t.appendChild(doc.createTextNode(out));
    t.setAttribute("xml:space", "preserve");
  }
}

function draftBanner(doc: Document) {
  const body = all(doc, "w:body")[0];
  if (!body) return;
  const p = doc.createElementNS(W_NS, "w:p");
  const pPr = doc.createElementNS(W_NS, "w:pPr");
  const jc = doc.createElementNS(W_NS, "w:jc");
  jc.setAttribute("w:val", "center");
  pPr.appendChild(jc);
  p.appendChild(pPr);
  const r = makeRun(doc, "DOCUMENTO DE PRUEBA · FORMATO PENDIENTE DE APROBACIÓN · SIN VALIDEZ");
  const rPr = doc.createElementNS(W_NS, "w:rPr");
  const bold = doc.createElementNS(W_NS, "w:b");
  const color = doc.createElementNS(W_NS, "w:color");
  color.setAttribute("w:val", "C00000");
  const sz = doc.createElementNS(W_NS, "w:sz");
  sz.setAttribute("w:val", "18");
  rPr.appendChild(bold);
  rPr.appendChild(color);
  rPr.appendChild(sz);
  r.insertBefore(rPr, r.firstChild);
  p.appendChild(r);
  body.insertBefore(p, body.firstChild);
}

export class UnsafeTemplateError extends Error {}

export function renderTemplate(template: Uint8Array, input: RenderInput): Uint8Array {
  const pkg = readPkg(template);
  // Nunca se entrega (ni en vista previa ni como prueba) una plantilla con imágenes del cuerpo sin sanitizar.
  if (unsafeBodyImages(pkg).length) throw new UnsafeTemplateError("La plantilla contiene imágenes sin revisar en el cuerpo del documento (posibles identificaciones de terceros). Incorpore de nuevo el formato para sanitizarlo.");
  for (const part of textParts(pkg)) {
    const doc = parseXml(text(pkg, part)!);
    fillRows(doc, input.rows);
    fillTokens(doc, input);
    if (input.draft && part === "word/document.xml") draftBanner(doc);
    const xml = serializeXml(doc);
    if (/\{\{[A-Za-z0-9:]+(\|\w+)?\}\}/.test(xml)) throw new Error("Quedaron marcadores sin sustituir");
    setText(pkg, part, xml);
  }
  return writePkg(pkg);
}
