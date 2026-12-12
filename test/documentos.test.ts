/**
 * Documentos oficiales de Word: pruebas con datos FICTICIOS y plantillas sintéticas construidas en el código.
 * No se usan los formatos ni las bases de Access de la empresa. Ejecutar: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync, unzipSync, strFromU8 } from "fflate";
import { makeActions } from "../src/domain/actions";
import { COMPANIES } from "../src/domain/config";
import { amountInWords, pesosPhrase } from "../src/domain/amount-words";
import { formatValue, OFFICIAL_TYPES, officialAvailable, officialFileName, pickWordTemplate, resolutionDigest, resolveOfficialDoc, type OfficialContext } from "../src/domain/officialdocs";
import { normalizeTemplate } from "../src/docs/normalize";
import { renderTemplate } from "../src/docs/render";
import { DOCX_MIME } from "../src/docs/ooxml";
import { bundledFile, bundledManifest } from "../src/docs/bundled";
import type { DemoState, DocTemplate } from "../src/domain/types";

/* ------------------------------------------------ Datos ficticios ------------------------------------------------ */

const addr = (street: string, colony: string) => ({ street, colony, municipality: "Zapopan", state: "Jalisco", zip: "45000" });
const contact = { home: "33 0000 0001", work: "33 0000 0002", mobile: "33 0000 0003", whatsapp: "33 0000 0003", email: "persona@ejemplo.test" };
const emp = { education: "LICENCIATURA", occupation: "COMERCIANTE", experience: "10 AÑOS", activity: "VENTAS", company: "COMERCIAL FICTICIA", industry: "COMERCIO", address: addr("AV. EJEMPLO 1", "CENTRO"), phone: "33 0000 0009", extension: "", website: "", email: "" };
const econ = { annualSalaryCents: 48_000_000, bonusCents: 0, profitSharingCents: 0, otherIncomeCents: 0, fundsOrigin: "AHORROS" };
const z = { collection: 0, cash: 0, invMov: 0, credit: 0, client: 0, investor: 0, investment: 0, guarantee: 0, doc: 0 };

function vehicle(cid: string, id: string, creditId: string, brand: string, serial: string, value: number) {
  return { id, companyId: cid, key: id.toUpperCase(), creditId, type: "Vehículo", description: brand, identifier: serial, valueCents: value, documentRef: "FACTURA F-1", status: "Vigente", risk: "Medio", photos: 0, notes: "", vehicle: { vehicleType: "AUTOMÓVIL", brand, model: "MODELO", year: 2020, serial, engine: "M-" + serial, plates: "P-" + serial } };
}

/** Estado con los mismos números de expediente en las dos empresas (aislamiento por empresa). */
function state(): DemoState {
  const per = (cid: "apsara" | "ashir") => {
    const p = cid === "apsara" ? "" : "s";
    return {
      clients: [
        { id: `${p}cl1`, companyId: cid, key: "C0001", name: `CLIENTE FICTICIO ${cid.toUpperCase()}`, personType: "Persona física", birthDate: "1980-05-10", birthPlace: "GUADALAJARA", maritalStatus: "CASADO", spouse: "CONYUGE FICTICIA", maritalRegime: "SOCIEDAD CONYUGAL", dependents: 2, status: "Activo", rfc: "XAXX010101000", curp: "XEXX010101HNEXXXA4", contact, address: addr("CALLE FICTICIA 1", "CENTRO"), employment: emp, economic: econ, references: [], documents: [] },
        { id: `${p}cl2`, companyId: cid, key: "C0002", name: "EMPRESA FICTICIA SA DE CV", personType: "Persona moral", constitutionDate: "2015-03-01", legalRep: "APODERADO FICTICIO", status: "Activo", rfc: "EFI150301AAA", curp: "", contact, address: addr("BLVD. FICTICIO 2", "INDUSTRIAL"), employment: emp, economic: econ, references: [], documents: [] },
        // Mismo apellido que el cliente 1: nunca se busca por nombre.
        { id: `${p}cl3`, companyId: cid, key: "C0003", name: `CLIENTE FICTICIO ${cid.toUpperCase()}`, personType: "Persona física", status: "Activo", rfc: "", curp: "", contact, address: addr("OTRA CALLE 3", "NORTE"), employment: emp, economic: econ, references: [], documents: [] },
      ],
      credits: [
        { id: `${p}cr1`, companyId: cid, key: "P0001", clientId: `${p}cl1`, channel: "efectivo", mode: "capital_total", creditType: "Crédito", startDate: "2026-01-15", dueDate: "2028-01-15", principalCents: cid === "apsara" ? 10_000_000 : 20_000_000, term: 24, termUnit: "meses", rate: { value: 2.8, period: "mensual" }, lateRate: { value: 10, period: "mensual" }, extraConcepts: [] },
        { id: `${p}cr2`, companyId: cid, key: "P0002", clientId: `${p}cl2`, channel: "efectivo", mode: "capital_total", creditType: "Crédito", startDate: "2026-02-01", dueDate: "2027-02-01", principalCents: 50_000_000, term: 12, termUnit: "meses", rate: { value: 3, period: "mensual" }, lateRate: { value: 10, period: "mensual" }, extraConcepts: [] },
        { id: `${p}cr3`, companyId: cid, key: "P0003", clientId: `${p}cl3`, channel: "efectivo", mode: "capital_total", creditType: "Crédito", startDate: "2026-02-01", dueDate: "2027-02-01", principalCents: 1_000_000, term: 12, termUnit: "meses", rate: { value: 36, period: "anual" }, lateRate: { value: 10, period: "mensual" }, extraConcepts: [], scheduleReview: { status: "Pendiente de validar" } },
      ],
      guarantees: [
        vehicle(cid, `${p}g1`, `${p}cr1`, "MARCA UNO", "AAA111", 25_000_000),
        vehicle(cid, `${p}g2`, `${p}cr1`, "MARCA DOS", "BBB222", 30_000_000),
        { id: `${p}g3`, companyId: cid, key: "G3", creditId: `${p}cr1`, type: "Inmueble", description: "CASA FICTICIA", identifier: "", valueCents: 150_000_000, documentRef: "ESCRITURA 1", status: "Vigente", risk: "Bajo", photos: 0, notes: "" },
        { id: `${p}g9`, companyId: cid, key: "G9", creditId: `${p}cr2`, type: "Vehículo", description: "OTRO CRÉDITO", identifier: "", valueCents: 1, documentRef: "", status: "Vigente", risk: "Bajo", photos: 0, notes: "" },
      ],
      guarantors: [{ id: `${p}av1`, companyId: cid, creditId: `${p}cr1`, relation: "Aval", name: "AVAL FICTICIO", rfc: "", curp: "", contact, address: addr("AV. AVAL 1", "SUR") }],
      cashMovements: [
        { id: `${p}cm1`, companyId: cid, folio: "CJ-1", date: "2026-01-16", time: "10:00", direction: "salida", origin: "Desembolso", concept: "Entrega parcial", party: "", reference: "P0001", sourceType: "credit", sourceId: `${p}cr1`, amountCents: 4_000_000, operator: "x" },
        { id: `${p}cm2`, companyId: cid, folio: "CJ-2", date: "2026-01-20", time: "10:00", direction: "salida", origin: "Desembolso", concept: "Segunda entrega", party: "", reference: "P0001", sourceType: "credit", sourceId: `${p}cr1`, amountCents: 6_000_000, operator: "x" },
      ],
      investors: [
        { id: `${p}iv1`, companyId: cid, key: "I0001", name: "INVERSIONISTA FICTICIA", personType: "Persona física", contact, address: addr("PRIV. FICTICIA 4", "LOMAS"), rfc: "", curp: "", birthDate: "1975-01-01", maritalStatus: "SOLTERA", employment: emp, economic: econ, documents: [],
          beneficiaries: [{ id: "b1", name: "BENEFICIARIO UNO", relation: "HIJO", pct: 60, curp: "", phones: "1" }, { id: "b2", name: "BENEFICIARIA DOS", relation: "HIJA", pct: 40, curp: "", phones: "2" }] },
        { id: `${p}iv2`, companyId: cid, key: "I0002", name: "INVERSIONISTA TRES BENEF", personType: "Persona física", contact, address: addr("C. 5", "X"), rfc: "", curp: "", employment: emp, economic: econ, documents: [],
          beneficiaries: [1, 2, 3].map((n) => ({ id: `b${n}`, name: `BENEFICIARIO ${n}`, relation: "HIJO", pct: n === 1 ? 34 : 33, curp: "", phones: "" })) },
      ],
      investments: [
        { id: `${p}in1`, companyId: cid, key: "I0001", investorId: `${p}iv1`, investmentType: "Inversión", principalCents: 100_000_000, channel: "transferencia", startDate: "2026-01-10", dueDate: "2027-01-10", term: 12, rate: { value: 1.5, period: "mensual" }, frequency: "Mensual", advisor: "ASESOR FICTICIO" },
        { id: `${p}in2`, companyId: cid, key: "I0001-B", investorId: `${p}iv1`, investmentType: "Inversión", principalCents: 50_000_000, channel: "transferencia", startDate: "2026-03-01", dueDate: "2026-09-01", term: 6, rate: { value: 2, period: "mensual" }, frequency: "Bimestral", advisor: "" },
        { id: `${p}in3`, companyId: cid, key: "I0002", investorId: `${p}iv2`, investmentType: "Inversión", principalCents: 10_000_000, channel: "transferencia", startDate: "2026-03-01", dueDate: "2026-09-01", term: 6, rate: { value: 2, period: "mensual" }, frequency: "Al vencimiento", advisor: "" },
      ],
      investmentMovements: [{ id: `${p}im1`, companyId: cid, folio: "AP-1", investmentId: `${p}in1`, type: "Aportación", recordedAt: "2026-01-10", paidAt: "2026-01-10", amountCents: 100_000_000, method: "transferencia", status: "Emitido", notes: "" }],
    };
  };
  const a = per("apsara");
  const b = per("ashir");
  const merged = Object.fromEntries(Object.keys(a).map((k) => [k, [...(a as Record<string, unknown[]>)[k], ...(b as Record<string, unknown[]>)[k]]]));
  return {
    version: 1, companies: COMPANIES, promoters: [], installments: [], collections: [], banks: [], accounts: [], cashOpening: { apsara: 0, ashir: 0 }, cashOpeningCents: 0, cashCuts: [], documents: [], audit: [], users: [], permissions: {}, catalogs: {}, drafts: [],
    seq: { apsara: { ...z }, ashir: { ...z }, audit: 0, ids: 0 }, ledgerMovements: [], bankImports: [], bankLines: [], reconciliations: [], files: [], notificationReads: [], generatedDocs: [], templates: [],
    ...merged,
  } as unknown as DemoState;
}

const resolve = (cid: "apsara" | "ashir", ctx: OfficialContext, st = state()) => resolveOfficialDoc(st, cid, ctx);

/* ------------------------------------------- Plantillas Word sintéticas ------------------------------------------- */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const run = (t: string) => `<w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
const instr = (t: string) => `<w:r><w:instrText xml:space="preserve">${esc(t)}</w:instrText></w:r>`;
const ch = (k: "begin" | "separate" | "end") => `<w:r><w:fldChar w:fldCharType="${k}"/></w:r>`;
/** Campo complejo con valor residual (dato de ejemplo que debe desaparecer). */
const merge = (name: string, sw = "", residual = "RESIDUAL") => ch("begin") + instr(` MERGEFIELD "${name}" ${sw}`) + ch("separate") + run(residual) + ch("end");
const simple = (name: string, residual = "RESIDUAL") => `<w:fldSimple w:instr=" MERGEFIELD ${name} "><w:r><w:t>${residual}</w:t></w:r></w:fldSimple>`;
/** Fórmula de Access con campo anidado: «= «TasaRend» * 100 \# "0.00 %"» (en Word daba «Expression is faulty»). */
const pct = (name: string) => ch("begin") + instr(" = ") + simple(name, "2.8000001E-2") + instr(' * 100 \\# "0.00 %" ') + ch("separate") + run("!Expression is faulty") + ch("end");
const page = ch("begin") + instr(" PAGE \\* MERGEFORMAT ") + ch("separate") + run("1") + ch("end");
const para = (...xs: string[]) => `<w:p>${xs.join("")}</w:p>`;

function docx(body: string, opts: { query?: string; macros?: boolean } = {}) {
  const ct = opts.macros ? "application/vnd.ms-word.document.macroEnabled.main+xml" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${opts.macros ? '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>' : ""}<Override PartName="/word/document.xml" ContentType="${ct}"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>${opts.macros ? '<Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>' : ""}</Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr/></w:body></w:document>`),
    "word/settings.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${opts.query ? `<w:mailMerge><w:mainDocumentType w:val="formLetters"/><w:dataType w:val="native"/><w:connectString w:val="Provider=Microsoft.ACE.OLEDB.12.0;Data Source=C:\\ficticio.mdb"/><w:query w:val="SELECT * FROM \`${opts.query}\` "/></w:mailMerge>` : ""}</w:settings>`),
  };
  if (opts.macros) files["word/vbaProject.bin"] = new Uint8Array([1, 2, 3]);
  return zipSync(files);
}

const documentXml = (buf: Uint8Array) => strFromU8(unzipSync(buf)["word/document.xml"]);
const visible = (buf: Uint8Array) => [...documentXml(buf).matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");

/** Pagaré sintético con todos los campos del formato real (nombres de Access), fórmulas anidadas y número de página. */
const pagareDocx = (query = "ApsaraContratos") =>
  docx(
    para(run("PAGARÉ "), merge("Clave"), run(" vence "), merge("VencInicio", '\\@ "dd-MMMM-yyyy"')) +
      para(run("la cantidad de: "), merge("Monto", '\\# "$ #,###,###.00"'), run(" ("),
        ch("begin"), instr(' IF '), simple("Monto", "339000"), instr(' >= 1000000 "'), ch("begin"), instr(" =INT( "), simple("Monto"), instr(' / 1000000) \\* CardText '), ch("separate"), run("Uno"), ch("end"), instr(' millones " "" '), ch("separate"), run(""), ch("end"),
        ch("begin"), instr(" IF "), ch("begin"), instr(" =MOD(INT( "), simple("Monto"), instr(" ), 1000000) "), ch("separate"), run("339000"), ch("end"), instr(' > 0 "'), ch("begin"), instr(" =MOD(INT( "), simple("Monto"), instr(' ), 1000000) \\* CardText '), ch("separate"), run("Trescientos treinta y nueve mil"), ch("end"), instr('" "" '), ch("separate"), run("Trescientos treinta y nueve mil"), ch("end"),
        run(" pesos "), ch("begin"), instr(" = ( "), simple("Monto", "339000"), instr(" - INT( "), simple("Monto", "339000"), instr(' ) ) * 100 \\# "00" '), ch("separate"), run("00"), ch("end"), run("/100 MN)")) +
      para(run("interés mensual del "), pct("TasaInteres"), run(" y moratorio "), pct("IntMoratorio")) +
      para(run("Zapopan, Jalisco, a "), merge("FchaPag", '\\@ "dd-MMMM-yyyy"')) +
      para(merge("Nombre", "\\* Caps"), merge("Direccion", "\\* Caps"), merge("Colonia", "\\* Caps"), merge("Municipio", "\\* Caps"), merge("Estado", "\\* Caps"), merge("CP")) +
      para(run("Página "), page),
    { query, macros: true },
  );

/* ================================================== 1. Cantidad con letra ================================================== */

test("1 · cantidad con letra: casos frontera", () => {
  assert.equal(amountInWords(0), "CERO PESOS 00/100 M.N.");
  assert.equal(amountInWords(100), "UN PESO 00/100 M.N.");
  assert.equal(amountInWords(2101), "VEINTIÚN PESOS 01/100 M.N.");
  assert.equal(amountInWords(10_000), "CIEN PESOS 00/100 M.N.");
  assert.equal(amountInWords(10_199), "CIENTO UN PESOS 99/100 M.N.");
  assert.equal(amountInWords(100_000), "MIL PESOS 00/100 M.N.");
  assert.equal(amountInWords(10_000_000), "CIEN MIL PESOS 00/100 M.N.");
  assert.equal(amountInWords(100_000_000), "UN MILLÓN DE PESOS 00/100 M.N.");
  assert.equal(amountInWords(150_000_000), "UN MILLÓN QUINIENTOS MIL PESOS 00/100 M.N.");
  assert.equal(amountInWords(99_999_999_999_999), "NOVECIENTOS NOVENTA Y NUEVE MIL NOVECIENTOS NOVENTA Y NUEVE MILLONES NOVECIENTOS NOVENTA Y NUEVE MIL NOVECIENTOS NOVENTA Y NUEVE PESOS 99/100 M.N.");
  assert.equal(pesosPhrase(33_900_000), "trescientos treinta y nueve mil pesos");
  // Formato del Word original: «Trescientos treinta y nueve mil pesos 00/100 MN» (mayúscula inicial de CardText).
  assert.equal(`${formatValue("money", "33900000", "letras")} ${formatValue("money", "33900000", "centavos")}/100 MN`, "Trescientos treinta y nueve mil pesos 00/100 MN");
  assert.equal(formatValue("money", "15025075", "money"), "$ 150,250.75");
  assert.equal(formatValue("money", "18000000", "money0"), "$180,000.00");
  assert.equal(formatValue("rate", "2.8", "pct"), "2.80 %");
  assert.equal(formatValue("date", "2026-12-11", "date"), "11-diciembre-2026");
});

/* ================================================= 2. Normalización ================================================= */

test("2 · normaliza el pagaré: sin macros, sin combinación, sin datos residuales; PAGE se conserva", () => {
  const r = normalizeTemplate(pagareDocx(), "pagare-oficial", "apsara");
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.tokens, ["CP", "Clave", "Colonia", "Direccion", "Estado", "FchaPag", "IntMoratorio", "Monto", "Municipio", "Nombre", "TasaInteres", "VencInicio"]);
  const pkg = unzipSync(r.docx);
  assert.ok(!pkg["word/vbaProject.bin"], "sin proyecto de macros");
  assert.ok(!/macroEnabled|vbaProject/.test(strFromU8(pkg["[Content_Types].xml"])));
  assert.ok(!/mailMerge|\.mdb/.test(strFromU8(pkg["word/settings.xml"])), "sin conexión a Access");
  const xml = documentXml(r.docx);
  assert.ok(!/MERGEFIELD|DATABASE /.test(xml), "sin MERGEFIELD ni DATABASE");
  assert.ok(/PAGE \\\* MERGEFORMAT/.test(xml), "el número de página se conserva");
  assert.ok(!/RESIDUAL|339000|Trescientos|Expression is faulty|2\.8000001E-2/.test(visible(r.docx)), "sin valores del último registro combinado");
});

test("3 · rechaza un formato de otra empresa o de otro tipo", () => {
  assert.throws(() => normalizeTemplate(pagareDocx("AshirContratos"), "pagare-oficial", "apsara"), /ASHIR/);
  assert.throws(() => normalizeTemplate(pagareDocx("ApsaraInversiones"), "pagare-oficial", "apsara"), /ApsaraInversiones/);
  assert.throws(() => normalizeTemplate(strToU8("no es zip"), "pagare-oficial", "apsara"), /Word/);
});

test("4 · campos desconocidos y obligatorios ausentes se reportan como problemas técnicos", () => {
  const r = normalizeTemplate(docx(para(merge("CampoInventado"), merge("Nombre"))), "pagare-oficial", "apsara");
  assert.ok(r.issues.some((x) => /CampoInventado/.test(x)));
  assert.ok(r.issues.some((x) => /Monto/.test(x)));
});

/* ================================================== 3. Generación ================================================== */

test("5 · pagaré: monto, tasas sin «Expression is faulty», fecha de suscripción y nombre del expediente correcto", () => {
  const tpl = normalizeTemplate(pagareDocx(), "pagare-oficial", "apsara").docx;
  const r = resolve("apsara", { type: "pagare-oficial", sourceId: "cr1" });
  assert.ok(r.ok && !r.error, r.error);
  const out = renderTemplate(tpl, { values: r.values, kinds: r.kinds, rows: r.rows, draft: false });
  const t = visible(out);
  assert.match(t, /PAGARÉ P0001 vence 15-enero-2028/);
  assert.match(t, /\$ 100,000\.00 \(Cien mil pesos 00\/100 MN\)/);
  assert.match(t, /interés mensual del 2\.80 % y moratorio 10\.00 %/);
  assert.match(t, /Zapopan, Jalisco, a 15-enero-2026/);
  assert.match(t, /Cliente Ficticio Apsara/);
  assert.ok(!/Expression is faulty|\{\{/.test(t));
});

test("6 · documento de prueba lleva leyenda visible; el oficial no", () => {
  const tpl = normalizeTemplate(pagareDocx(), "pagare-oficial", "apsara").docx;
  const r = resolve("apsara", { type: "pagare-oficial", sourceId: "cr1" });
  assert.match(visible(renderTemplate(tpl, { values: r.values, kinds: r.kinds, rows: r.rows, draft: true })), /SIN VALIDEZ/);
  assert.doesNotMatch(visible(renderTemplate(tpl, { values: r.values, kinds: r.kinds, rows: r.rows, draft: false })), /SIN VALIDEZ/);
});

test("7 · solicitud persona física: varias garantías sólo del crédito, ordenadas por valor; tabla con filas vacías", () => {
  const head = `<w:tr><w:tc><w:p>${run("Tipo")}</w:p></w:tc><w:tc><w:p>${run("Documento")}</w:p></w:tc><w:tc><w:p>${run("Valor")}</w:p></w:tc><w:tc><w:p>${run("Descripcion")}</w:p></w:tc></w:tr>`;
  const data = `<w:tr><w:tc><w:p>${run("Vehiculo")}</w:p></w:tc><w:tc><w:p>${run("Factura residual")}</w:p></w:tc><w:tc><w:p>${run("$ 1.00")}</w:p></w:tc><w:tc><w:p>${run("Auto residual")}</w:p></w:tc></w:tr>`;
  const empty = `<w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>`;
  const db = `<w:p>${ch("begin")}${instr(" DATABASE \\d \"C:\\\\ficticio.mdb\" \\s \"SELECT Tipo, Documento, Valor, Descripcion FROM ApsaraGarantias WHERE IdCliente = 9 UNION ALL SELECT TOP 3 '', '', '', '' FROM ApsaraGarantias\" \\h ")}${ch("separate")}</w:p><w:tbl><w:tblPr/>${head}${data}${empty}${empty}${empty}</w:tbl><w:p>${ch("end")}</w:p>`;
  const r0 = normalizeTemplate(docx(para(merge("Nombre", "\\* Caps")) + db, { query: "ApsaraContratos" }), "solicitud-credito-pf", "apsara");
  assert.ok(r0.tokens.includes("g:Valor"));
  assert.ok(!/residual/i.test(visible(r0.docx)));
  const r = resolve("apsara", { type: "solicitud-credito-pf", sourceId: "cr1" });
  assert.deepEqual(r.rows.garantias.map((g) => g.Valor), ["$ 1,500,000.00", "$ 300,000.00", "$ 250,000.00"]);
  assert.ok(!r.rows.garantias.some((g) => /Otro Crédito/i.test(g.Descripcion)), "no mezcla garantías de otro crédito");
  const out = renderTemplate(r0.docx, { values: r.values, kinds: r.kinds, rows: r.rows, draft: false });
  const rowsOut = documentXml(out).match(/<w:tr[ >]/g)!.length;
  assert.equal(rowsOut, 1 + 3 + 3, "encabezado + 3 garantías + 3 filas vacías del formato");
  assert.match(visible(out), /Casa Ficticia.*Marca Dos.*Marca Uno/);
});

test("8 · solicitud persona moral sólo para personas morales; persona física sólo para físicas", () => {
  assert.ok(resolve("apsara", { type: "solicitud-credito-pm", sourceId: "cr2" }).ok);
  assert.equal(resolve("apsara", { type: "solicitud-credito-pm", sourceId: "cr1" }).ok, false);
  assert.equal(resolve("apsara", { type: "solicitud-credito-pf", sourceId: "cr2" }).ok, false);
  const pm = resolve("apsara", { type: "solicitud-credito-pm", sourceId: "cr2" });
  assert.equal(pm.values.RepLegal, "APODERADO FICTICIO");
});

// Ajuste justificado: la empresa entregó después «APSARA CONT COMPRA-VENTA.docm»; ambas empresas tienen su propio formato.
test("9 · compraventa: cada empresa con su formato; vehículo elegido, precio capturado distinto del crédito y de la garantía", () => {
  assert.equal(officialAvailable("compraventa-vehiculo", "apsara"), true);
  assert.equal(officialAvailable("compraventa-vehiculo", "ashir"), true);
  assert.ok(!resolve("apsara", { type: "compraventa-vehiculo", sourceId: "cr1", guaranteeId: "g1" }).error, "APSARA usa su propio expediente");
  assert.ok(resolve("apsara", { type: "compraventa-vehiculo", sourceId: "scr1", guaranteeId: "sg2" }).error, "APSARA no resuelve un expediente de ASHIR");
  const sinVehiculo = resolve("ashir", { type: "compraventa-vehiculo", sourceId: "scr1" });
  assert.equal(sinVehiculo.ok, false, "con dos vehículos se exige elegir uno");
  assert.equal(sinVehiculo.options.vehicles?.length, 2);
  const r = resolve("ashir", { type: "compraventa-vehiculo", sourceId: "scr1", guaranteeId: "sg2", manual: { PrecioCompraventa: "180,000.00", ImportePago: "180000", FechaPago: "2026-12-15", FechaFirma: "2026-12-11" } });
  assert.ok(r.ok, r.blockers.join());
  assert.match(r.values.Vehiculo1, /MARCA DOS .* SERIE BBB222/);
  assert.equal(r.values.PrecioCompraventa, "18000000");
  assert.notEqual(r.values.PrecioCompraventa, String(20_000_000));
  const otro = resolve("ashir", { type: "compraventa-vehiculo", sourceId: "scr1", guaranteeId: "sg9" });
  assert.equal(otro.ok, false, "no acepta un vehículo de otro crédito");
});

test("10 · recibo y autorización: entrega parcial elegida; generar no crea movimientos", () => {
  const st = state();
  const before = JSON.stringify({ c: st.cashMovements, l: st.ledgerMovements, i: st.installments });
  const recibo = resolve("apsara", { type: "recibo-efectivo", sourceId: "cr1" }, st);
  assert.equal(recibo.ok, false, "el recibo exige seleccionar la entrega");
  const r = resolve("apsara", { type: "recibo-efectivo", sourceId: "cr1", operationId: "cm1" }, st);
  assert.ok(r.ok);
  assert.equal(r.values.Monto, "4000000");
  assert.equal(r.values.Fecha, "2026-01-16");
  const aut = resolve("apsara", { type: "autorizacion-efectivo", sourceId: "cr1", operationId: "cm2" }, st);
  assert.equal(aut.values.Monto, "6000000");
  assert.equal(JSON.stringify({ c: st.cashMovements, l: st.ledgerMovements, i: st.installments }), before);
});

test("11 · inversión: versión de condiciones, frecuencia, beneficiarios y bloqueo con más de dos", () => {
  const r = resolve("apsara", { type: "solicitud-inversion", sourceId: "in1" });
  assert.ok(r.ok);
  assert.equal(r.values.PagoRend, "MENSUAL");
  assert.equal(r.values.NombreB1, "BENEFICIARIO UNO");
  assert.equal(r.values.PorcentB2, "40");
  assert.equal(resolve("apsara", { type: "solicitud-inversion", sourceId: "in2" }).values.PagoRend, "BIMESTRAL");
  assert.equal(resolve("apsara", { type: "solicitud-inversion", sourceId: "in3" }).values.PagoRend, "AL VENCIMIENTO");
  assert.ok(resolve("apsara", { type: "solicitud-inversion", sourceId: "in3" }).officialBlockers.some((x) => /beneficiari/i.test(x)));
  // Dos inversiones del mismo inversionista: cada documento toma su propio expediente.
  assert.equal(resolve("apsara", { type: "solicitud-inversion", sourceId: "in2" }).values.Monto, "50000000");
});

test("12 · contrato de mutuo: representante obligatorio y confirmado; tasa sin error de fórmula", () => {
  const tpl = normalizeTemplate(docx(para(merge("Nombre"), run(" "), pct("TasaRend"), run(" "), merge("Asesor"), run(" "), merge("Monto", '\\# "$ #,###,###.00"'), run(" "), merge("Venc", '\\@ "dd-MMMM-yyyy"'), run(" "), merge("PagoRend"), run(" "), merge("Fecha", '\\@ "dd-MMMM-yyyy"'), run(" "), merge("DirComp")), { query: "ApsaraInversiones" }), "contrato-mutuo", "apsara");
  assert.deepEqual(tpl.issues, []);
  const sinRep = resolve("apsara", { type: "contrato-mutuo", sourceId: "in2" });
  assert.ok(sinRep.missing.length > 0, "sin asesor: el representante queda pendiente");
  const r = resolve("apsara", { type: "contrato-mutuo", sourceId: "in1", manual: { Asesor: "REPRESENTANTE FICTICIO" } });
  const t = visible(renderTemplate(tpl.docx, { values: r.values, kinds: r.kinds, rows: r.rows, draft: false }));
  assert.match(t, /1\.50 %/);
  assert.match(t, /REPRESENTANTE FICTICIO/);
  assert.ok(!/Expression is faulty/.test(t));
});

/* =========================================== 4. Reglas y aislamiento =========================================== */

test("13 · misma clave en APSARA y ASHIR: cada empresa resuelve su propio expediente; no se cruza", () => {
  const a = resolve("apsara", { type: "pagare-oficial", sourceId: "cr1" });
  const b = resolve("ashir", { type: "pagare-oficial", sourceId: "scr1" });
  assert.equal(a.values.Clave, b.values.Clave);
  assert.notEqual(a.values.Monto, b.values.Monto);
  assert.ok(resolve("apsara", { type: "pagare-oficial", sourceId: "scr1" }).error, "un id de ASHIR no se resuelve en APSARA");
  assert.ok(resolveOfficialDoc(state(), "consolidado", { type: "pagare-oficial", sourceId: "cr1" }).error, "consolidado no genera documentos");
});

test("14 · nombres iguales: se resuelve por id del expediente, nunca por nombre", () => {
  const r1 = resolve("apsara", { type: "pagare-oficial", sourceId: "cr1" });
  const r3 = resolve("apsara", { type: "pagare-oficial", sourceId: "cr3" });
  assert.equal(r1.values.Nombre, r3.values.Nombre);
  assert.notEqual(r1.values.Direccion, r3.values.Direccion);
  assert.notEqual(r1.values.Monto, r3.values.Monto);
});

test("15 · calendario pendiente de validar y tasa no mensual bloquean el documento oficial", () => {
  const r = resolve("apsara", { type: "pagare-oficial", sourceId: "cr3" });
  assert.ok(r.officialBlockers.some((x) => /pendiente de validar/.test(x)));
  assert.ok(r.officialBlockers.some((x) => /mensual/i.test(x)));
});

test("16 · todos los campos se pueden editar en el documento; faltantes se completan a mano; el expediente no cambia", () => {
  const st = state();
  (st.clients.find((c) => c.id === "cl1") as { address: { street: string } }).address.street = "";
  const falta = resolve("apsara", { type: "pagare-oficial", sourceId: "cr1" }, st);
  assert.ok(falta.missing.length > 0);
  const r = resolve("apsara", { type: "pagare-oficial", sourceId: "cr1", manual: { Monto: "1,500.00", Nombre: "OTRA PERSONA", Direccion: "CALLE CAPTURADA 9", TasaInteres: "3.5 %" } }, st);
  assert.ok(r.ok, r.blockers.join());
  assert.equal(r.missing.length, 0);
  assert.equal(r.values.Monto, "150000");
  assert.equal(r.values.Nombre, "OTRA PERSONA");
  assert.equal(r.values.TasaInteres, "3.5");
  assert.ok(r.warnings.some((w) => /expediente indica/.test(w)), "un cambio financiero se advierte");
  assert.equal(st.credits.find((c) => c.id === "cr1")!.principalCents, 10_000_000, "el expediente no cambia");
  assert.equal(resolve("apsara", { type: "pagare-oficial", sourceId: "cr1", manual: { TasaInteres: "abc" } }).ok, false, "un porcentaje inválido se rechaza");
});

test("17 · nombre de archivo y tipo MIME", () => {
  assert.equal(officialFileName("apsara", "P0001", "pagare-oficial", "docx"), "APSARA-P0001-Pagare.docx");
  assert.match(officialFileName("ashir", "P/01 x", "compraventa-vehiculo", "pdf", "2"), /^ASHIR-P-01-x-.*-2\.pdf$/);
  assert.equal(DOCX_MIME, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
});

/* ========================================== 5. Historial y permisos ========================================== */

function harness(company: "apsara" | "ashir" = "apsara") {
  let s = state();
  const a = makeActions((fn) => { s = fn(s); }, () => company, () => "Prueba", () => "u1");
  return { a, get: () => s };
}

const tplInput = (type: "pagare-oficial" | "compraventa-vehiculo" = "pagare-oficial") => ({ type, fileId: "f-tpl", sha256: "a".repeat(64), size: 100, source: { name: "PAGARÉ ficticio.docm", sha256: "b".repeat(64) }, tokens: ["Monto"], issues: [], observations: [] });
const files = { docx: "f-doc", docxName: "APSARA-P0001-Pagare.docx", docxSha256: "c".repeat(64) };

test("18 · plantilla nueva queda pendiente de aprobación; versiones incrementales; aprobar exige nota", () => {
  const h = harness();
  const r1 = h.a.registerWordTemplate(tplInput());
  assert.ok(r1.ok);
  const r2 = h.a.registerWordTemplate(tplInput());
  assert.ok(r2.ok);
  const t = (h.get().templates as DocTemplate[]).filter((x) => x.format === "word");
  assert.deepEqual(t.map((x) => [x.version, x.status, x.review]), [["1.0", "Borrador", "Pendiente de aprobación"], ["2.0", "Borrador", "Pendiente de aprobación"]]);
  assert.equal(h.a.approveTemplate(t[1].id, "").ok, false);
  assert.ok(h.a.approveTemplate(t[1].id, "Revisado contra el original").ok);
  assert.equal(pickWordTemplate(h.get().templates, "apsara", "pagare-oficial")?.version, "2.0");
  // Una plantilla registrada en APSARA nunca se elige para ASHIR.
  assert.equal(pickWordTemplate(h.get().templates, "ashir", "pagare-oficial"), undefined);
});

test("19 · generar registra historial inmutable y no toca saldos ni movimientos", () => {
  const h = harness();
  h.a.registerWordTemplate(tplInput());
  const tpl = h.get().templates.find((x) => x.format === "word")!;
  const before = JSON.stringify({ c: h.get().credits, cm: h.get().cashMovements, i: h.get().installments, l: h.get().ledgerMovements, co: h.get().collections });
  const ctx: OfficialContext = { type: "pagare-oficial", sourceId: "cr1" };
  const digest = resolutionDigest(resolveOfficialDoc(h.get(), "apsara", ctx));
  const g = h.a.registerWordDocument({ ctx, templateId: tpl.id, digest, context: "Crédito", files });
  assert.ok(g.ok, g.ok ? "" : g.reason);
  const doc = h.get().generatedDocs.at(-1)!;
  assert.equal(doc.status, "Prueba sin validez");
  assert.equal(doc.snapshot.Monto, "$ 100,000.00 (CIEN MIL PESOS 00/100 M.N.)");
  assert.equal(JSON.stringify({ c: h.get().credits, cm: h.get().cashMovements, i: h.get().installments, l: h.get().ledgerMovements, co: h.get().collections }), before);
  // Cambiar después el expediente no altera el documento emitido.
  h.get().credits[0].principalCents = 1;
  assert.equal(h.get().generatedDocs.at(-1)!.snapshot.Monto, "$ 100,000.00 (CIEN MIL PESOS 00/100 M.N.)");
  // Un resumen de datos distinto (datos cambiados durante la generación) se rechaza.
  assert.equal(h.a.registerWordDocument({ ctx, templateId: tpl.id, digest: "x", context: "Crédito", files }).ok, false);
});

test("20 · cancelar el documento es sólo documental", () => {
  const h = harness();
  h.a.registerWordTemplate(tplInput());
  const tpl = h.get().templates.find((x) => x.format === "word")!;
  const ctx: OfficialContext = { type: "pagare-oficial", sourceId: "cr1" };
  h.a.registerWordDocument({ ctx, templateId: tpl.id, digest: resolutionDigest(resolveOfficialDoc(h.get(), "apsara", ctx)), context: "Crédito", files });
  const doc = h.get().generatedDocs.at(-1)!;
  const credit = JSON.stringify(h.get().credits.find((c) => c.id === "cr1"));
  h.a.cancelGeneratedDoc(doc.id, "Error de captura en prueba");
  const after = h.get().generatedDocs.find((d) => d.id === doc.id)!;
  assert.equal(after.status, "Cancelado");
  assert.equal(after.cancelReason, "Error de captura en prueba");
  assert.equal(JSON.stringify(h.get().credits.find((c) => c.id === "cr1")), credit);
});

test("21 · plantilla oficial con bloqueos no emite; empresa equivocada no registra", () => {
  const h = harness();
  h.a.registerWordTemplate(tplInput());
  const tpl = h.get().templates.find((x) => x.format === "word")!;
  assert.ok(h.a.approveTemplate(tpl.id, "Aprobado en prueba").ok);
  const ctx: OfficialContext = { type: "pagare-oficial", sourceId: "cr3" };
  const r = h.a.registerWordDocument({ ctx, templateId: tpl.id, digest: resolutionDigest(resolveOfficialDoc(h.get(), "apsara", ctx)), context: "Crédito", files });
  assert.equal(r.ok, false, "calendario pendiente: no hay documento oficial");
  const hb = harness("ashir");
  const r2 = hb.a.registerWordDocument({ ctx: { type: "pagare-oficial", sourceId: "cr1" }, templateId: tpl.id, digest: "x", context: "Crédito", files });
  assert.equal(r2.ok, false, "ASHIR no puede emitir sobre un expediente de APSARA");
});

/* ======================================== 6. Seguridad documental ======================================== */

/** Pagaré sintético con un logotipo en el encabezado y una «identificación» (imagen + capa HD) en el cuerpo. */
function withImages(base: Uint8Array) {
  const files = unzipSync(base);
  const logo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const ident = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]);
  files["word/media/logo.png"] = logo;
  files["word/media/ident.png"] = ident;
  files["word/media/hd.wdp"] = new Uint8Array([7, 7, 7]);
  files["word/header1.xml"] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:p><w:r><w:drawing><a:blip r:embed="rIdL"/></w:drawing></w:r></w:p></w:hdr>`);
  files["word/_rels/header1.xml.rels"] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdL" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/></Relationships>`);
  const rels = strFromU8(files["word/_rels/document.xml.rels"]).replace("</Relationships>", `<Relationship Id="rIdI" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/ident.png"/><Relationship Id="rIdH" Type="http://schemas.microsoft.com/office/2007/relationships/hdphoto" Target="media/hd.wdp"/><Relationship Id="rIdHd" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>`);
  files["word/_rels/document.xml.rels"] = strToU8(rels);
  const drawing = `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="100" cy="100"/><wp:docPr id="1" name="Imagen 1" descr="INE PERSONA FICTICIA"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:xfrm><a:ext cx="100" cy="100"/></a:xfrm><a:blip r:embed="rIdI"><a:extLst><a:ext uri="{BEBA8DAE-9C35-4C35-8D9E-39A0C6F4C6D5}"><a14:imgProps xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"><a14:imgLayer r:embed="rIdH"/></a14:imgProps></a:ext></a:extLst></a:blip></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  files["word/document.xml"] = strToU8(strFromU8(files["word/document.xml"]).replace("<w:sectPr/>", `${drawing}<w:sectPr/>`));
  return { buf: zipSync(files), logo, ident };
}

test("22 · imágenes del cuerpo (identificaciones) se sanitizan; el logotipo del encabezado se conserva", () => {
  const { buf, logo } = withImages(pagareDocx());
  const r = normalizeTemplate(buf, "pagare-oficial", "apsara");
  assert.equal(r.sanitizedImages, 1);
  assert.deepEqual(r.issues, []);
  assert.ok(r.observations.some((o) => /identificaciones/.test(o)), "la sustitución queda pendiente de aprobación");
  const pkg = unzipSync(r.docx);
  assert.deepEqual([...pkg["word/media/logo.png"]], [...logo], "logotipo intacto");
  assert.notDeepEqual([...pkg["word/media/ident.png"]], [0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9], "identificación sustituida");
  assert.ok(!pkg["word/media/hd.wdp"], "capa HD retirada");
  const xml = documentXml(r.docx);
  assert.ok(!/INE PERSONA FICTICIA|rIdH/.test(xml), "sin texto alternativo ni referencia a la capa HD");
  assert.match(xml, /<wp:extent cx="100" cy="100"\/>/, "se conserva el espacio del dibujo");
  assert.match(xml, /<a:xfrm><a:ext cx="100" cy="100"\/><\/a:xfrm>/, "el tamaño del dibujo (a:ext autocerrado) queda intacto y el XML es válido");
});

test("23 · el servidor no genera (ni vista previa ni prueba) con una plantilla que conserve imágenes sin sanitizar", () => {
  const { buf } = withImages(pagareDocx());
  // Simula una plantilla almacenada antes de la sanitización: sólo se quitan campos y macros, no imágenes.
  const r = resolve("apsara", { type: "pagare-oficial", sourceId: "cr1" });
  const raw = unzipSync(normalizeTemplate(pagareDocx(), "pagare-oficial", "apsara").docx);
  const withImg = unzipSync(buf);
  raw["word/media/ident.png"] = withImg["word/media/ident.png"];
  raw["word/_rels/document.xml.rels"] = withImg["word/_rels/document.xml.rels"];
  raw["word/media/hd.wdp"] = withImg["word/media/hd.wdp"];
  assert.throws(() => renderTemplate(zipSync(raw), { values: r.values, kinds: r.kinds, rows: r.rows, draft: true }), /imágenes sin revisar/);
});

test("24 · textos fijos contradictorios bloquean la emisión oficial: «Efectivo» con transferencia, «Garantía o Aval: Sí» sin garantías", () => {
  const st = state();
  const cr = st.credits.find((c) => c.id === "cr2")!;
  (cr as { channel: string }).channel = "transferencia";
  st.guarantees = st.guarantees.filter((g) => g.creditId !== "cr2");
  st.guarantors = st.guarantors.filter((g) => g.creditId !== "cr2");
  const r = resolve("apsara", { type: "solicitud-credito-pm", sourceId: "cr2" }, st);
  assert.ok(r.officialBlockers.some((x) => /Forma de pago: Efectivo/.test(x)));
  assert.ok(r.officialBlockers.some((x) => /Garantía o Aval: Sí/.test(x)));
  const recibo = resolve("apsara", { type: "autorizacion-efectivo", sourceId: "cr2" }, st);
  assert.ok(recibo.officialBlockers.some((x) => /transferencia/.test(x)));
  // Expediente coherente (efectivo, con garantías y aval): sin esos bloqueos.
  const ok = resolve("apsara", { type: "solicitud-credito-pf", sourceId: "cr1" });
  assert.ok(!ok.officialBlockers.some((x) => /Efectivo|Garantía o Aval/.test(x)));
});

test("25 · mutuo: el asesor no se usa como representante; debe capturarse explícitamente", () => {
  const r = resolve("apsara", { type: "contrato-mutuo", sourceId: "in1" });
  assert.equal(r.values.Asesor, "", "no se toma el asesor comercial");
  assert.ok(r.missing.length > 0, "el representante es obligatorio");
  assert.ok(r.warnings.some((w) => /representante/.test(w)));
  const ok = resolve("apsara", { type: "contrato-mutuo", sourceId: "in1", manual: { Asesor: "REPRESENTANTE CONFIRMADO" } });
  assert.equal(ok.values.Asesor, "REPRESENTANTE CONFIRMADO");
});

/* ================================ 7. Conversión PDF real (LibreOffice) ================================ */
import { converterPath, docxToPdf } from "../src/docs/pdf";

// Se ejecuta sólo donde LibreOffice está instalado (el mismo programa que usaría producción). Si no está, la prueba
// se reporta como OMITIDA, no como aprobada.
test("27 · formatos de fábrica: los 16 están empaquetados, sin macros ni imágenes sin sanitizar, y se llenan sin marcadores", () => {
  const manifest = bundledManifest();
  for (const cid of ["apsara", "ashir"] as const) for (const t of OFFICIAL_TYPES) if (officialAvailable(t, cid)) assert.ok(manifest.some((m) => m.company === cid && m.type === t), `${cid} · ${t} empaquetado`);
  const ctxs: Record<string, OfficialContext> = {
    "solicitud-credito-pf": { type: "solicitud-credito-pf", sourceId: "cr1" },
    "solicitud-credito-pm": { type: "solicitud-credito-pm", sourceId: "cr2" },
    "pagare-oficial": { type: "pagare-oficial", sourceId: "cr1" },
    "compraventa-vehiculo": { type: "compraventa-vehiculo", sourceId: "cr1", guaranteeId: "g1", manual: { PrecioCompraventa: "100000", ImportePago: "100000", FechaPago: "2026-12-15", FechaFirma: "2026-12-11" } },
    "autorizacion-efectivo": { type: "autorizacion-efectivo", sourceId: "cr1" },
    "recibo-efectivo": { type: "recibo-efectivo", sourceId: "cr1", operationId: "cm1" },
    "solicitud-inversion": { type: "solicitud-inversion", sourceId: "in1" },
    "contrato-mutuo": { type: "contrato-mutuo", sourceId: "in1", manual: { Asesor: "REPRESENTANTE FICTICIO" } },
  };
  for (const m of manifest) {
    assert.deepEqual(m.issues, [], `${m.file} sin problemas técnicos`);
    const buf = bundledFile(m);
    const files = unzipSync(buf);
    assert.ok(!Object.keys(files).some((k) => /vbaProject|comments/i.test(k)), `${m.file} sin macros ni comentarios`);
    const base = ctxs[m.type];
    const pre = m.company === "ashir" ? "s" : "";
    const ctx = { ...base, sourceId: pre + base.sourceId, guaranteeId: base.guaranteeId && pre + base.guaranteeId, operationId: base.operationId && pre + base.operationId };
    const r = resolve(m.company, ctx);
    assert.ok(r.ok && !r.error, `${m.file}: ${r.error ?? r.blockers.join()}`);
    const out = renderTemplate(buf, { values: r.values, kinds: r.kinds, rows: r.rows, draft: false });
    assert.ok(!/\{\{/.test(visible(out)), `${m.file} sin marcadores`);
  }
});

test("26 · conversión real DOCX → PDF con LibreOffice", { skip: converterPath() ? false : "LibreOffice no está instalado en este equipo" }, async () => {
  const tpl = normalizeTemplate(pagareDocx(), "pagare-oficial", "apsara").docx;
  const r = resolve("apsara", { type: "pagare-oficial", sourceId: "cr1" });
  const pdf = await docxToPdf(renderTemplate(tpl, { values: r.values, kinds: r.kinds, rows: r.rows, draft: true }));
  assert.ok(pdf && Buffer.from(pdf.subarray(0, 5)).toString("latin1") === "%PDF-");
});

test("28 · formato de fábrica se instala como oficial y genera sin leyenda de prueba ni aprobación manual", () => {
  const h = harness();
  const { issues: _i, ...input } = tplInput();
  void _i;
  const r = h.a.installBundledTemplate(input);
  assert.ok(r.ok);
  const tpl = pickWordTemplate(h.get().templates ?? [], "apsara", "pagare-oficial")!;
  assert.equal(tpl.status, "Oficial");
  assert.equal(tpl.review, "Aprobada");
  const res = resolve("apsara", { type: "pagare-oficial", sourceId: "cr1" }, h.get());
  const reg = h.a.registerWordDocument({ ctx: { type: "pagare-oficial", sourceId: "cr1" }, templateId: tpl.id, digest: resolutionDigest(res), context: "Crédito", files });
  assert.ok(reg.ok, reg.reason);
  assert.equal(h.get().generatedDocs.at(-1)!.status, "Emitido");
});
