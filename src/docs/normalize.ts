/**
 * Normalización de los formatos oficiales entregados por la empresa (DOCM/DOCX de Word con combinación de
 * correspondencia de Access) a una plantilla DOCX sin dependencias antiguas.
 *
 *  - Elimina el proyecto VBA (macros), sus relaciones y el tipo de contenido «macroEnabled».
 *  - Elimina la conexión de combinación de correspondencia (w:mailMerge, mailMergeSource → APSARA.mdb / ASHIR.mdb),
 *    la plantilla adjunta, variables de documento, comentarios y metadatos personales (autor, empresa…).
 *  - Sustituye cada campo de Word por un marcador {{Campo|formato}} en un único run, conservando el formato del texto:
 *      MERGEFIELD X [\* Caps | \# "$ #,###,###.00" | \@ "dd-MMMM-yyyy"]  → {{X|caps|money|date}}
 *      = «X» * 100 \# "0.00 %"                                          → {{X|pct}}
 *      IF … " millones " … (cantidad con letra) + texto « pesos »          → {{Monto|letras}}  («cien mil pesos»)
 *      = ( «X» - INT( «X» ) ) * 100 \# "00"                               → {{X|centavos}}
 *      DATABASE … ApsaraGarantias/AshirGarantias WHERE IdCliente = …       → tabla dinámica de garantías del expediente
 *    Los resultados almacenados de los campos (datos del último expediente combinado) se eliminan junto con el campo.
 *  - Los campos de presentación (PAGE, NUMPAGES…) se conservan.
 *  - Reglas por formato: textos fijos por capturar ($000,000.00, «DD de MMMM de YYYY») y la concatenación con «&» que
 *    la compraventa mostraba literalmente.
 * El resultado indica los campos encontrados y los problemas técnicos (que impiden aprobar la plantilla).
 */
import { createHash } from "node:crypto";
import type { Document, Element } from "@xmldom/xmldom";
import { GUARANTEE_COLUMNS, OFFICIAL_FIELDS, OFFICIAL_FORMATS, TEMPLATE_OBSERVATIONS, type OfficialDocType } from "../domain/officialdocs";
import type { CompanyId } from "../domain/types";
import { sanitizeBodyImages, unsafeBodyImages } from "./images";
import { all, child, children, isEl, isZip, MAIN_DOCM, MAIN_DOCX, makeRun, parseXml, readPkg, serializeXml, setText, text, textParts, W_NS, writePkg, type Pkg } from "./ooxml";

export interface NormalizeResult {
  docx: Uint8Array;
  sha256: string;
  sourceSha256: string;
  tokens: string[];
  issues: string[];
  observations: string[];
  removed: string[];
  /** Imágenes del cuerpo (identificaciones de operaciones anteriores) sustituidas por un espacio en blanco. */
  sanitizedImages: number;
}

interface Rule {
  find: RegExp;
  replace: string[] | ((m: RegExpExecArray) => string);
  /** Número de apariciones esperadas en todo el documento (min-max). */
  count: [number, number];
  label: string;
}

const RULES: Partial<Record<OfficialDocType, Rule[]>> = {
  "compraventa-vehiculo": [
    // En el formato de APSARA el vehículo está escrito como texto «Vehiculo1» (no es un campo de combinación).
    { find: /«Vehiculo1»/g, replace: ["{{Vehiculo1}}"], count: [0, 1], label: "vehículo escrito como texto" },
    // La plantilla mostraba la fórmula de Access: «Direccion»&” “&«Colonia»&” “&«Municipio»&” “&«Estado»&” CP “&«CP»
    { find: /\{\{Direccion(\|\w+)?\}\}[^{}]*\{\{Colonia(\|\w+)?\}\}[^{}]*\{\{Municipio(\|\w+)?\}\}[^{}]*\{\{Estado(\|\w+)?\}\}[^{}]*\{\{CP(\|\w+)?\}\}/g, replace: ["{{DirComp}}"], count: [1, 1], label: "domicilio concatenado con &" },
    { find: /\$000,000\.00 \(Cantidad con Letra 00\/100\)/g, replace: ["{{PrecioCompraventa|money0}} ({{PrecioCompraventa|letrasmn}})", "{{ImportePago|money0}} ({{ImportePago|letrasmn}})"], count: [2, 2], label: "importes por capturar" },
    { find: /DD de MMMM de YYYY/g, replace: ["{{FechaPago|datelong}}", "{{FechaFirma|datelong}}"], count: [2, 2], label: "fechas por capturar" },
  ],
  "solicitud-credito-pf": [
    // Residuo técnico de edición en la declaración final («bajo MERGEprotesta»).
    { find: /bajo MERGEprotesta/g, replace: ["bajo protesta"], count: [0, 1], label: "residuo «MERGE» en la declaración" },
  ],
};

/** La cantidad con letra ya incluye «pesos»: se quita la palabra fija que seguía al campo. */
const POST_RULES: Rule[] = [{ find: /(\{\{\w+\|letras\}\})\s*pesos\s*/g, replace: (m) => `${m[1]} `, count: [0, 99], label: "palabra «pesos» tras la cantidad con letra" }];

interface FieldRec {
  begin?: Element;
  sep?: Element;
  end?: Element;
  simple?: Element;
  instrTop: string;
  nested: string[];
  /** Instrucción completa (incluye anidados) para reconocer fórmulas con valores congelados. */
  instrAll: string;
}

const mergeName = (instr: string) => /^\s*MERGEFIELD\s+"?([A-Za-z0-9_]+)"?/i.exec(instr)?.[1];

function collectFields(doc: Document): FieldRec[] {
  const out: FieldRec[] = [];
  const stack: { instr: string; phase: "instr" | "result" }[] = [];
  let cur: FieldRec | null = null;
  const visit = (n: Element) => {
    for (const c of children(n)) {
      const name = c.nodeName;
      if (name === "w:fldSimple") {
        const instr = c.getAttribute("w:instr") ?? "";
        if (cur) {
          const m = mergeName(instr);
          if (m) cur.nested.push(m);
          cur.instrAll += ` ${instr} `;
        } else out.push({ simple: c, instrTop: instr, nested: [], instrAll: instr });
        continue;
      }
      if (name === "w:fldChar") {
        const ty = c.getAttribute("w:fldCharType");
        if (ty === "begin") {
          if (!stack.length) cur = { begin: c, instrTop: "", nested: [], instrAll: "" };
          stack.push({ instr: "", phase: "instr" });
        } else if (ty === "separate" && stack.length) {
          stack[stack.length - 1].phase = "result";
          if (stack.length === 1 && cur) cur.sep = c;
        } else if (ty === "end" && stack.length) {
          const fr = stack.pop()!;
          if (stack.length && cur) {
            const m = mergeName(fr.instr);
            if (m) cur.nested.push(m);
          } else if (cur) {
            cur.end = c;
            out.push(cur);
            cur = null;
          }
        }
        continue;
      }
      if (name === "w:instrText") {
        const t = c.textContent ?? "";
        const fr = stack[stack.length - 1];
        if (fr && fr.phase === "instr") {
          fr.instr += t;
          if (cur) {
            cur.instrAll += t;
            if (stack.length === 1) cur.instrTop += t;
          }
        }
        continue;
      }
      visit(c);
    }
  };
  visit(doc.documentElement as unknown as Element);
  return out;
}

type Action = { kind: "token"; token: string } | { kind: "remove" } | { kind: "keep" } | { kind: "database" } | { kind: "issue"; message: string };

function fmtFromSwitches(instr: string): string {
  if (/\\\*\s*Caps/i.test(instr)) return "caps";
  if (/\\#\s*"\$\s+#/.test(instr)) return "money";
  if (/\\#\s*"\$#/.test(instr)) return "money0";
  if (/\\@\s*"dd-MMMM-yyyy"/i.test(instr)) return "date";
  return "";
}

function classify(r: FieldRec): Action {
  const top = r.instrTop.trim();
  const merge = mergeName(top);
  if (merge) {
    const fmt = fmtFromSwitches(top);
    return { kind: "token", token: fmt ? `{{${merge}|${fmt}}}` : `{{${merge}}}` };
  }
  if (/^DATABASE\b/i.test(top)) return { kind: "database" };
  if (/^(PAGE|NUMPAGES|SECTIONPAGES|SECTION)\b/i.test(top)) return { kind: "keep" };
  const name = r.nested[0];
  if (/^IF\b/i.test(top)) {
    if (/millones/i.test(top)) return name ? { kind: "token", token: `{{${name}|letras}}` } : { kind: "issue", message: "Cantidad con letra sin campo de importe" };
    if (/^IF\s*>\s*0\s*""\s*""\s*$/i.test(top)) return { kind: "remove" };
    return { kind: "issue", message: `Condición no reconocida: ${top.slice(0, 60)}` };
  }
  if (/^=/.test(top)) {
    const all = r.instrAll.replace(/\s+/g, " ");
    if (/-\s*INT\s*\(/i.test(all) && /\*\s*100/.test(all) && /"00"/.test(all)) return name ? { kind: "token", token: `{{${name}|centavos}}` } : { kind: "token", token: "{{Monto|centavos}}" };
    if (/\*\s*100/.test(all) && /0\.00\s*%/.test(all)) return name ? { kind: "token", token: `{{${name}|pct}}` } : { kind: "issue", message: "Porcentaje sin campo de origen (valor congelado)" };
    return { kind: "issue", message: `Fórmula no reconocida: ${top.slice(0, 60)}` };
  }
  return { kind: "issue", message: `Campo no reconocido: ${top.slice(0, 60)}` };
}

const runOf = (el: Element) => (el.parentNode && isEl(el.parentNode) && el.parentNode.nodeName === "w:r" ? (el.parentNode as Element) : el);

/** Run cuyo formato se conserva: el primer run con texto visible del resultado; si no, el run que abre el campo. */
function styleRun(r: FieldRec): Element | null {
  if (r.sep) {
    for (let n = runOf(r.sep).nextSibling; n && (!r.end || n !== runOf(r.end)); n = n.nextSibling) if (isEl(n) && n.nodeName === "w:r" && child(n, "w:t")) return n;
  }
  return r.begin ? runOf(r.begin) : null;
}

/** Quita los nodos hermanos de `from` a `to` (inclusive). Devuelve el nodo siguiente. */
function removeRange(from: Element, to: Element) {
  const parent = from.parentNode!;
  let n: Element | null = from;
  while (n) {
    const next = n.nextSibling as Element | null;
    parent.removeChild(n);
    if (n === to) break;
    n = next;
  }
}

function replaceField(doc: Document, r: FieldRec, token: string | null, issues: string[]) {
  if (r.simple) {
    const like = all(r.simple, "w:r")[0] ?? null;
    if (token) r.simple.parentNode!.insertBefore(makeRun(doc, token, like), r.simple);
    r.simple.parentNode!.removeChild(r.simple);
    return;
  }
  const b = runOf(r.begin!);
  const e = runOf(r.end!);
  if (b.parentNode !== e.parentNode) {
    issues.push(`Campo dividido entre párrafos: ${r.instrTop.trim().slice(0, 50)}`);
    return;
  }
  const like = styleRun(r);
  const run = token ? makeRun(doc, token, like) : null;
  if (run) b.parentNode!.insertBefore(run, b);
  removeRange(b, e);
}

function setCellText(doc: Document, tc: Element, value: string) {
  const ps = all(tc, "w:p");
  const like = ps.flatMap((p) => all(p, "w:r"))[0] ?? null;
  ps.slice(1).forEach((p) => p.parentNode!.removeChild(p));
  const p = ps[0];
  if (!p) return;
  for (const c of children(p)) if (c.nodeName !== "w:pPr") p.removeChild(c);
  if (value) p.appendChild(makeRun(doc, value, like));
}

/** DATABASE de garantías: conserva el diseño de la tabla (encabezado, anchos, bordes) y deja una fila modelo + filas vacías. */
function databaseField(doc: Document, r: FieldRec, type: OfficialDocType, issues: string[], observations: string[]) {
  const b = runOf(r.begin!);
  const e = runOf(r.end!);
  const p1 = b.parentNode as Element;
  const p2 = e.parentNode as Element;
  const isGuarantees = /Garant/i.test(r.instrAll);
  const isForeign = /AshirGarant/i.test(r.instrAll) && /IdInversor/i.test(r.instrAll);
  // Quita los códigos del campo (inicio, instrucción, separador) del primer párrafo y el cierre del último.
  let n: Element | null = b;
  while (n) {
    const next = n.nextSibling as Element | null;
    p1.removeChild(n);
    if (n === runOf(r.sep ?? r.begin!)) break;
    n = next;
  }
  if (p2 !== p1) p2.removeChild(e);
  else if (e.parentNode) p1.removeChild(e);
  // Elementos entre ambos párrafos: resultado almacenado (tabla con datos del último cliente combinado).
  const between: Element[] = [];
  for (let x = p1.nextSibling; x && x !== p2; x = x.nextSibling) if (isEl(x)) between.push(x);
  if (type === "solicitud-inversion" || isForeign) {
    between.forEach((x) => x.parentNode!.removeChild(x));
    return;
  }
  if (!isGuarantees || type.startsWith("solicitud-credito") === false) {
    issues.push("Consulta DATABASE no reconocida");
    return;
  }
  const tbl = between.find((x) => x.nodeName === "w:tbl");
  if (!tbl) {
    issues.push("La tabla de garantías no tiene estructura de tabla");
    return;
  }
  between.filter((x) => x !== tbl).forEach((x) => x.parentNode!.removeChild(x));
  const rows = children(tbl).filter((x) => x.nodeName === "w:tr");
  if (rows.length < 2) {
    issues.push("La tabla de garantías no tiene filas modelo");
    return;
  }
  const header = rows[0];
  // Filas vacías finales del resultado guardado (las del «UNION ALL SELECT TOP 3 '', '', '', ''»): se conservan
  // tal cual, porque su formato (con o sin run) determina la altura visible igual que en el original.
  const isEmptyRow = (tr: Element) => all(tr, "w:t").every((t) => !(t.textContent ?? "").trim());
  const trailing: Element[] = [];
  for (let i = rows.length - 1; i >= 1 && isEmptyRow(rows[i]); i--) trailing.unshift(rows[i]);
  const dataRows = rows.slice(1, rows.length - trailing.length);
  const proto = (dataRows[0] ?? rows[1]).cloneNode(true) as Element;
  const blank = (trailing[trailing.length - 1] ?? rows[rows.length - 1]).cloneNode(true) as Element;
  const keptBlanks = trailing.map((x) => x.cloneNode(true) as Element);
  rows.slice(1).forEach((x) => tbl.removeChild(x));
  const cells = children(proto).filter((x) => x.nodeName === "w:tc");
  if (cells.length !== GUARANTEE_COLUMNS.length) issues.push(`La tabla de garantías tiene ${cells.length} columnas (se esperaban ${GUARANTEE_COLUMNS.length})`);
  cells.forEach((tc, i) => setCellText(doc, tc, GUARANTEE_COLUMNS[i] ? `{{g:${GUARANTEE_COLUMNS[i]}}}` : ""));
  children(blank).filter((x) => x.nodeName === "w:tc").forEach((tc) => setCellText(doc, tc, ""));
  // Encabezado repetido en cada página si la tabla crece.
  const trPr = child(header, "w:trPr") ?? header.insertBefore(doc.createElementNS(W_NS, "w:trPr"), header.firstChild);
  if (!child(trPr, "w:tblHeader")) trPr.appendChild(doc.createElementNS(W_NS, "w:tblHeader"));
  tbl.appendChild(proto);
  // La consulta original agregaba 3 filas vacías (UNION ALL SELECT TOP 3 '', '', '', '').
  const blanks = Number(/TOP\s+(\d+)/i.exec(r.instrAll)?.[1] ?? 3);
  for (let i = 0; i < blanks; i++) {
    const row = keptBlanks[i] ?? (blank.cloneNode(true) as Element);
    all(row, "w:t").forEach((t) => t.parentNode!.removeChild(t));
    tbl.appendChild(row);
  }
  void observations;
}

/** Sustitución de texto que puede estar repartido entre varios runs de un párrafo. */
function applyRule(doc: Document, rule: Rule, state: { n: number }) {
  for (const p of all(doc, "w:p")) {
    const ts = all(p, "w:t");
    if (!ts.length) continue;
    let full = ts.map((t) => t.textContent ?? "").join("");
    rule.find.lastIndex = 0;
    const matches: RegExpExecArray[] = [];
    for (let m = rule.find.exec(full); m; m = rule.find.exec(full)) matches.push(m);
    if (!matches.length) continue;
    // De atrás hacia adelante para no mover los índices pendientes.
    const repl = matches.map((m) => {
      const i = state.n++;
      return typeof rule.replace === "function" ? rule.replace(m) : rule.replace[Math.min(i, rule.replace.length - 1)];
    });
    for (let k = matches.length - 1; k >= 0; k--) {
      const m = matches[k];
      const start = m.index;
      const end = start + m[0].length;
      let pos = 0;
      let first = true;
      for (const t of ts) {
        const tx = t.textContent ?? "";
        const a = pos;
        const z = pos + tx.length;
        pos = z;
        if (z <= start || a >= end) continue;
        const from = Math.max(start, a) - a;
        const to = Math.min(end, z) - a;
        const nv = tx.slice(0, from) + (first ? repl[k] : "") + tx.slice(to);
        first = false;
        while (t.firstChild) t.removeChild(t.firstChild);
        t.appendChild(doc.createTextNode(nv));
        t.setAttribute("xml:space", "preserve");
      }
      full = ts.map((t) => t.textContent ?? "").join("");
    }
  }
}

function cleanPackage(pkg: Pkg, removed: string[], issues: string[]) {
  const drop = (n: string) => {
    if (pkg.delete(n)) removed.push(n);
  };
  for (const n of [...pkg.keys()]) if (/^word\/(vbaProject\.bin|vbaData\.xml|_rels\/vbaProject\.bin\.rels|comments.*\.xml|people\.xml|_rels\/comments.*)$/.test(n) || n === "docProps/custom.xml") drop(n);
  // Tipos de contenido: documento normal, sin macros.
  let ct = text(pkg, "[Content_Types].xml") ?? "";
  ct = ct.replace(MAIN_DOCM, MAIN_DOCX).replace(/<Override [^>]*PartName="\/([^"]+)"[^>]*\/>/g, (m, part: string) => (pkg.has(part) ? m : "")).replace(/<Default Extension="bin"[^>]*vbaProject[^>]*\/>/g, "");
  setText(pkg, "[Content_Types].xml", ct);
  // Relaciones hacia partes eliminadas o externas (macros, origen de combinación, plantilla adjunta).
  for (const n of [...pkg.keys()].filter((x) => x.endsWith(".rels"))) {
    const dir = n.replace(/_rels\/[^/]+\.rels$/, "");
    const xml = (text(pkg, n) ?? "").replace(/<Relationship [^>]*\/>/g, (m) => {
      if (/TargetMode="External"/.test(m) && !/hyperlink/.test(m)) return "";
      if (/vbaProject|mailMergeSource|attachedTemplate|custom-properties|\/comments|\/people/.test(m)) {
        const target = /Target="([^"]+)"/.exec(m)?.[1] ?? "";
        const path = target.startsWith("/") ? target.slice(1) : `${dir}${target}`;
        if (/custom-properties/.test(m) || !pkg.has(path)) return "";
      }
      return m;
    });
    setText(pkg, n, xml);
  }
  // Configuración: sin combinación de correspondencia, plantilla adjunta ni variables.
  const st = text(pkg, "word/settings.xml");
  if (st) setText(pkg, "word/settings.xml", st.replace(/<w:mailMerge>[\s\S]*?<\/w:mailMerge>/g, "").replace(/<w:attachedTemplate[^>]*\/>/g, "").replace(/<w:docVars>[\s\S]*?<\/w:docVars>/g, ""));
  // Metadatos personales.
  const core = text(pkg, "docProps/core.xml");
  if (core) setText(pkg, "docProps/core.xml", core.replace(/<(dc:creator|cp:lastModifiedBy|dc:title|dc:subject|dc:description|cp:keywords|cp:category|cp:lastPrinted)>[^<]*<\/\1>/g, "<$1></$1>").replace(/<cp:lastPrinted><\/cp:lastPrinted>/g, ""));
  const app = text(pkg, "docProps/app.xml");
  if (app) setText(pkg, "docProps/app.xml", app.replace(/<(Template|Company|Manager|HyperlinkBase)>[^<]*<\/\1>/g, "<$1></$1>"));
  // Revisiones o comentarios pendientes: no se aceptan en silencio.
  for (const part of textParts(pkg)) {
    const xml = text(pkg, part) ?? "";
    if (/<w:(ins|del) /.test(xml)) issues.push(`La parte ${part} tiene control de cambios sin resolver.`);
    if (/<w:commentRangeStart|<w:commentReference/.test(xml)) setText(pkg, part, xml.replace(/<w:commentRange(Start|End)[^>]*\/>/g, "").replace(/<w:r>(?:(?!<\/w:r>).)*<w:commentReference[^>]*\/>(?:(?!<\/w:r>).)*<\/w:r>/gs, ""));
  }
}

export function normalizeTemplate(input: Uint8Array, type: OfficialDocType, company?: CompanyId): NormalizeResult {
  if (!isZip(input)) throw new Error("El archivo no es un documento de Word (DOCX/DOCM).");
  const pkg = readPkg(input);
  if (!pkg.has("word/document.xml")) throw new Error("El archivo no contiene un documento de Word.");
  const issues: string[] = [];
  // Correspondencia con la empresa y el tipo: la consulta de combinación original identifica el origen del formato.
  const query = /<w:query w:val="([^"]*)"/.exec(text(pkg, "word/settings.xml") ?? "")?.[1] ?? "";
  if (company && query) {
    const expected = OFFICIAL_FORMATS[type].legacyQuery[company];
    const table = /FROM\s+`?(\w+)`?/i.exec(query)?.[1] ?? "";
    if (table && table.toLowerCase() !== expected.toLowerCase()) {
      const other = /^ashir/i.test(table) ? "ASHIR" : /^apsara/i.test(table) ? "APSARA" : "";
      throw new Error(other && other.toLowerCase() !== company ? `El formato corresponde a ${other} (consulta ${table}); no puede incorporarse en ${company.toUpperCase()}.` : `El formato usa la consulta ${table} y este tipo de documento requiere ${expected}: verifique que eligió el documento correcto de Word.`);
    }
  }
  const removed: string[] = [];
  const tokens = new Set<string>();
  const ruleState = new Map<Rule, { n: number }>();
  const rules = [...(RULES[type] ?? []), ...POST_RULES];
  rules.forEach((r) => ruleState.set(r, { n: 0 }));
  let databaseSeen = false;

  for (const part of textParts(pkg)) {
    const doc = parseXml(text(pkg, part)!);
    const fields = collectFields(doc);
    for (const r of fields) {
      const a = classify(r);
      if (a.kind === "keep") continue;
      if (a.kind === "issue") {
        issues.push(`${part}: ${a.message}`);
        continue;
      }
      if (a.kind === "database") {
        databaseSeen = true;
        databaseField(doc, r, type, issues, []);
        continue;
      }
      replaceField(doc, r, a.kind === "token" ? a.token : null, issues);
    }
    for (const rule of rules) applyRule(doc, rule, ruleState.get(rule)!);
    const xml = serializeXml(doc);
    for (const m of xml.matchAll(/\{\{([A-Za-z0-9:]+)(?:\|(\w+))?\}\}/g)) tokens.add(m[1]);
    if (/MERGEFIELD|DATABASE\s/.test(xml)) issues.push(`${part}: quedaron campos de combinación sin sustituir.`);
    setText(pkg, part, xml);
  }
  for (const rule of rules) {
    const n = ruleState.get(rule)!.n;
    if (n < rule.count[0] || n > rule.count[1]) issues.push(`Regla «${rule.label}»: ${n} aparición(es), se esperaban ${rule.count[0] === rule.count[1] ? rule.count[0] : `${rule.count[0]}–${rule.count[1]}`}.`);
  }
  cleanPackage(pkg, removed, issues);
  // Objetos incrustados (OLE, ActiveX) pueden contener información residual: no se aceptan en silencio.
  for (const n of pkg.keys()) if (/^word\/(embeddings|activeX)\//.test(n)) issues.push(`Objeto incrustado sin revisar: ${n}.`);
  const img = sanitizeBodyImages(pkg);
  if (unsafeBodyImages(pkg).length) issues.push("Quedaron imágenes en el cuerpo del documento sin sanitizar.");
  // La copia de trabajo debe seguir siendo XML válido después de sanitizar (si no, Word no la abriría).
  for (const n of [...pkg.keys()].filter((k) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(k))) {
    try {
      parseXml(text(pkg, n) ?? "");
    } catch {
      issues.push(`La parte ${n} quedó con XML inválido después de procesarla.`);
    }
  }

  // Mapeo completo: cada marcador debe tener equivalencia y cada campo obligatorio debe aparecer.
  const specs = OFFICIAL_FIELDS[type];
  const known = new Set([...specs.map((x) => x.id), ...GUARANTEE_COLUMNS.map((c) => `g:${c}`)]);
  for (const t of tokens) if (!known.has(t)) issues.push(`Campo sin equivalencia en el sistema: ${t}.`);
  for (const sp of specs) if (sp.required && !tokens.has(sp.id)) issues.push(`El campo obligatorio «${sp.label}» (${sp.id}) no aparece en la plantilla.`);
  if (type.startsWith("solicitud-credito") && !databaseSeen) issues.push("No se encontró la tabla de garantías del formato.");
  for (const n of pkg.keys()) if (/vbaProject|vbaData/.test(n)) issues.push("Quedaron partes de macros en el paquete.");
  if (/mailMerge|\.mdb/i.test(text(pkg, "word/settings.xml") ?? "")) issues.push("Quedó una conexión de combinación de correspondencia.");

  const docx = writePkg(pkg);
  return {
    docx,
    sha256: createHash("sha256").update(docx).digest("hex"),
    sourceSha256: createHash("sha256").update(input).digest("hex"),
    tokens: [...tokens].sort(),
    issues,
    observations: [
      ...(img.replaced ? [`Se retiraron ${img.replaced} imagen(es) del cuerpo del documento (identificaciones de operaciones anteriores); se conservó su espacio en blanco. La empresa debe aprobar esta sustitución: no se colocan identificaciones de otras personas ni imágenes ficticias.`] : []),
      ...(TEMPLATE_OBSERVATIONS[type] ?? []),
    ],
    removed,
    sanitizedImages: img.replaced,
  };
}

export const KNOWN_FORMAT_FILES = Object.values(OFFICIAL_FORMATS).flatMap((f) => Object.entries(f.files).map(([c, file]) => ({ company: c, file, type: f.type })));
