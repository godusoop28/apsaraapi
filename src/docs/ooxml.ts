/**
 * Utilidades Open XML: paquete ZIP (fflate) y XML (xmldom). Sin dependencias nativas ni servicios externos.
 */
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { DOMParser, XMLSerializer, type Document, type Element, type Node } from "@xmldom/xmldom";

export const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const MAIN_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
export const MAIN_DOCM = "application/vnd.ms-word.document.macroEnabled.main+xml";

export type Pkg = Map<string, Uint8Array>;

export function isZip(buf: Uint8Array): boolean {
  return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

export function readPkg(buf: Uint8Array): Pkg {
  const files = unzipSync(buf);
  return new Map(Object.entries(files));
}

export function writePkg(pkg: Pkg): Uint8Array {
  const entries: Zippable = {};
  // [Content_Types].xml primero (convención de Office).
  const names = [...pkg.keys()].sort((a, b) => (a === "[Content_Types].xml" ? -1 : b === "[Content_Types].xml" ? 1 : a.localeCompare(b)));
  for (const n of names) entries[n] = [pkg.get(n)!, { level: /\.(png|jpe?g|wdp|gif)$/i.test(n) ? 0 : 6 }];
  return zipSync(entries);
}

export const text = (pkg: Pkg, name: string): string | null => (pkg.has(name) ? strFromU8(pkg.get(name)!) : null);
export const setText = (pkg: Pkg, name: string, xml: string) => pkg.set(name, strToU8(xml));

export function parseXml(xml: string): Document {
  const errors: string[] = [];
  const doc = new DOMParser({ onError: (level, msg) => { if (level !== "warning") errors.push(msg); } }).parseFromString(xml, "text/xml");
  if (errors.length) throw new Error("XML inválido en la plantilla");
  return doc;
}

export function serializeXml(doc: Document): string {
  let out = new XMLSerializer().serializeToString(doc);
  if (!out.startsWith("<?xml")) out = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${out}`;
  return out;
}

export const isEl = (n: Node | null | undefined): n is Element => !!n && n.nodeType === 1;
export const children = (n: Node): Element[] => {
  const out: Element[] = [];
  for (let c = n.firstChild; c; c = c.nextSibling) if (isEl(c)) out.push(c);
  return out;
};
export const child = (n: Node, name: string): Element | undefined => children(n).find((c) => c.nodeName === name);
export const all = (n: Document | Element, name: string): Element[] => Array.from(n.getElementsByTagName(name) as unknown as ArrayLike<Element>);

/** Partes de texto de Word donde puede haber campos: cuerpo, encabezados, pies y notas. */
export function textParts(pkg: Pkg): string[] {
  return [...pkg.keys()].filter((n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n)).sort();
}

export function ancestor(n: Node, name: string): Element | undefined {
  for (let p = n.parentNode; p; p = p.parentNode) if (isEl(p) && p.nodeName === name) return p;
  return undefined;
}

/** Run nuevo con las propiedades de formato de `like` (si existe) y el texto indicado. */
export function makeRun(doc: Document, value: string, like?: Element | null): Element {
  const r = doc.createElementNS(W_NS, "w:r");
  const rPr = like ? child(like, "w:rPr") : undefined;
  if (rPr) r.appendChild(rPr.cloneNode(true));
  const t = doc.createElementNS(W_NS, "w:t");
  t.setAttribute("xml:space", "preserve");
  t.appendChild(doc.createTextNode(value));
  r.appendChild(t);
  return r;
}

/** Texto visible de un elemento (w:t), sin códigos de campo. */
export function visibleText(n: Element): string {
  return all(n, "w:t").map((t) => t.textContent ?? "").join("");
}
