/**
 * Plantillas documentales y datos dinámicos (dominio compartido).
 *
 * IMPORTANTE: las plantillas incluidas son BORRADORES ESTRUCTURALES. No contienen cláusulas legales:
 * sólo ordenan los datos ya registrados en el sistema para validar la generación automática.
 * Los formatos oficiales (contrato, carátula, pagaré, solicitud, contrato de inversión y addendum)
 * los proporcionará el cliente y se cargarán como nuevas versiones con estatus "Oficial".
 */
import { CUTOFF, fdateLong, money, rateLabel } from "./format";
import { summarizeCredit } from "./selectors";
import type { DemoState, DocTemplate, TemplateType } from "./types";

export const TEMPLATE_LABEL: Record<TemplateType, string> = {
  "solicitud-prestamo": "Solicitud de préstamo",
  "contrato-prestamo": "Contrato de préstamo",
  caratula: "Carátula del contrato",
  pagare: "Pagaré",
  "contrato-inversion": "Contrato de inversión",
  "addendum-inversion": "Addendum de inversión",
  // Formatos oficiales en Word entregados por la empresa (officialdocs.ts).
  "solicitud-credito-pf": "Solicitud de crédito · persona física",
  "solicitud-credito-pm": "Solicitud de crédito · persona moral",
  "pagare-oficial": "Pagaré (formato oficial)",
  "compraventa-vehiculo": "Contrato de compraventa de automóvil",
  "autorizacion-efectivo": "Autorización de entrega de efectivo",
  "recibo-efectivo": "Recibo de efectivo",
  "solicitud-inversion": "Solicitud de inversión",
  "contrato-mutuo": "Contrato de mutuo con interés",
};

export const CREDIT_TEMPLATES: TemplateType[] = ["solicitud-prestamo", "contrato-prestamo", "caratula", "pagare"];
export const INVESTMENT_TEMPLATES: TemplateType[] = ["contrato-inversion", "addendum-inversion"];

/** Variables disponibles y su descripción (se muestran al administrar plantillas). */
export const TEMPLATE_FIELDS: Record<string, string> = {
  empresa: "Nombre de la empresa",
  fecha_emision: "Fecha de emisión del documento",
  cliente_nombre: "Nombre o razón social del acreditado",
  cliente_tipo: "Tipo de persona",
  cliente_rfc: "RFC del acreditado",
  cliente_curp: "CURP del acreditado",
  cliente_domicilio: "Domicilio del acreditado",
  cliente_telefono: "Teléfono del acreditado",
  representante_legal: "Representante legal (persona moral)",
  expediente: "Clave del expediente",
  monto: "Monto del crédito",
  tasa: "Tasa ordinaria y periodicidad",
  tasa_moratoria: "Tasa moratoria y periodicidad",
  plazo: "Plazo",
  modalidad: "Modalidad de pago",
  fecha_otorgamiento: "Fecha de otorgamiento",
  fecha_vencimiento: "Fecha de vencimiento",
  primer_pago: "Fecha del primer pago",
  condiciones_pago: "Condiciones de pago registradas",
  pago_mensual: "Pago periódico de referencia",
  aval_nombre: "Nombre del aval u obligado",
  aval_domicilio: "Domicilio del aval",
  garantias: "Garantías del expediente",
  inversionista_nombre: "Nombre del inversionista",
  inversionista_rfc: "RFC del inversionista",
  inversionista_domicilio: "Domicilio del inversionista",
  inversion_clave: "Clave de la inversión",
  capital: "Capital invertido",
  tasa_rendimiento: "Tasa de rendimiento y periodicidad",
  periodicidad_rendimientos: "Periodicidad de pago de rendimientos",
  fecha_inicio: "Fecha de inicio",
  beneficiarios: "Beneficiarios",
  addendum_motivo: "Motivo de la modificación (addendum)",
  addendum_vigencia: "Fecha efectiva de la modificación",
  addendum_cambios: "Condiciones modificadas (addendum)",
};

const DRAFT_NOTE = "DOCUMENTO DE PRUEBA · SIN VALIDEZ CONTRACTUAL. Plantilla estructural en espera del formato oficial de la empresa.";

function draft(type: TemplateType, sections: [string, string[]][]): DocTemplate {
  const required = sections.flatMap(([, f]) => f).filter((f) => !f.startsWith("addendum_") && f !== "representante_legal" && !f.startsWith("aval_") && f !== "garantias" && f !== "beneficiarios" && f !== "cliente_curp");
  const body = [`# ${TEMPLATE_LABEL[type]}`, `> ${DRAFT_NOTE}`, ...sections.map(([title, fields]) => [`## ${title}`, ...fields.map((f) => `- ${TEMPLATE_FIELDS[f] ?? f}: {{${f}}}`)].join("\n"))].join("\n\n");
  return { id: `tpl-${type}-v0`, companyId: "ambas", type, title: TEMPLATE_LABEL[type], version: "0.1-borrador", status: "Borrador", body, requiredFields: [...new Set(required)], updatedAt: "2026-12-04", updatedBy: "Sistema" };
}

export function defaultTemplates(): DocTemplate[] {
  const acreditado: [string, string[]] = ["Datos del acreditado", ["cliente_nombre", "cliente_tipo", "cliente_rfc", "cliente_curp", "cliente_domicilio", "cliente_telefono", "representante_legal"]];
  const credito: [string, string[]] = ["Condiciones de la operación", ["expediente", "monto", "tasa", "tasa_moratoria", "plazo", "modalidad", "fecha_otorgamiento", "primer_pago", "fecha_vencimiento", "condiciones_pago", "pago_mensual"]];
  const inversionista: [string, string[]] = ["Datos del inversionista", ["inversionista_nombre", "inversionista_rfc", "inversionista_domicilio", "beneficiarios"]];
  const inversion: [string, string[]] = ["Condiciones de la inversión", ["inversion_clave", "capital", "tasa_rendimiento", "periodicidad_rendimientos", "plazo", "fecha_inicio", "fecha_vencimiento"]];
  return [
    draft("solicitud-prestamo", [["Empresa", ["empresa", "fecha_emision"]], acreditado, credito, ["Aval y garantías", ["aval_nombre", "aval_domicilio", "garantias"]]]),
    draft("contrato-prestamo", [["Partes", ["empresa", "cliente_nombre", "representante_legal"]], acreditado, credito, ["Aval y garantías", ["aval_nombre", "aval_domicilio", "garantias"]], ["Emisión", ["fecha_emision"]]]),
    draft("caratula", [["Empresa", ["empresa"]], ["Acreditado", ["cliente_nombre", "cliente_rfc"]], credito, ["Emisión", ["fecha_emision"]]]),
    draft("pagare", [["Suscriptor", ["cliente_nombre", "cliente_domicilio"]], ["Beneficiario", ["empresa"]], ["Importe y vencimiento", ["expediente", "monto", "tasa", "tasa_moratoria", "fecha_vencimiento"]], ["Aval", ["aval_nombre", "aval_domicilio"]], ["Emisión", ["fecha_emision"]]]),
    draft("contrato-inversion", [["Partes", ["empresa", "inversionista_nombre"]], inversionista, inversion, ["Emisión", ["fecha_emision"]]]),
    draft("addendum-inversion", [["Partes", ["empresa", "inversionista_nombre"]], ["Inversión original", ["inversion_clave", "capital", "tasa_rendimiento", "periodicidad_rendimientos", "plazo", "fecha_inicio", "fecha_vencimiento"]], ["Modificación autorizada", ["addendum_motivo", "addendum_vigencia", "addendum_cambios"]], ["Emisión", ["fecha_emision"]]]),
  ];
}

const addr = (a?: { street: string; colony: string; municipality: string; state: string; zip: string }) => (a ? [a.street, a.colony, a.municipality, a.state, a.zip && `C.P. ${a.zip}`].filter(Boolean).join(", ") : "");

const MODE_LABEL: Record<string, string> = { capital_total: "Intereses periódicos y capital al vencimiento", saldos_insolutos: "Amortización sobre saldos insolutos", pago_fijo: "Pago fijo periódico" };

/** Captura los datos actuales de una operación (se guardan como copia inmutable al generar). */
export function templateData(s: DemoState, sourceType: "credit" | "investment", sourceId: string, extra?: Record<string, string>): Record<string, string> {
  const d: Record<string, string> = { fecha_emision: fdateLong(CUTOFF), ...extra };
  if (sourceType === "credit") {
    const cr = s.credits.find((c) => c.id === sourceId);
    if (!cr) return d;
    const cl = s.clients.find((c) => c.id === cr.clientId);
    const sum = summarizeCredit(cr, s.installments);
    const aval = s.guarantors.find((g) => g.creditId === cr.id);
    const gs = s.guarantees.filter((g) => g.creditId === cr.id);
    Object.assign(d, {
      empresa: s.companies.find((c) => c.id === cr.companyId)?.name ?? "",
      cliente_nombre: cl?.name ?? "",
      cliente_tipo: cl?.personType ?? "",
      cliente_rfc: cl?.rfc ?? "",
      cliente_curp: cl?.curp ?? "",
      cliente_domicilio: addr(cl?.address),
      cliente_telefono: cl?.contact.mobile || cl?.contact.home || "",
      representante_legal: cl?.legalRep ?? "",
      expediente: cr.key,
      monto: money(cr.principalCents),
      tasa: rateLabel(cr.rate),
      tasa_moratoria: rateLabel(cr.lateRate),
      plazo: `${cr.term} ${cr.termUnit}`,
      modalidad: MODE_LABEL[cr.mode] ?? cr.mode,
      fecha_otorgamiento: fdateLong(cr.startDate),
      fecha_vencimiento: fdateLong(cr.dueDate),
      primer_pago: cr.firstDueDate ? fdateLong(cr.firstDueDate) : "",
      condiciones_pago: cr.fixedConditions ?? cr.planCode,
      pago_mensual: sum.monthlyPayment ? money(sum.monthlyPayment) : "",
      aval_nombre: aval?.name ?? "",
      aval_domicilio: addr(aval?.address),
      garantias: gs.map((g) => `${g.type}: ${g.description}${g.identifier ? ` (${g.identifier})` : ""}`).join("; "),
    });
  } else {
    const inv = s.investments.find((i) => i.id === sourceId);
    if (!inv) return d;
    const iv = s.investors.find((v) => v.id === inv.investorId);
    Object.assign(d, {
      empresa: s.companies.find((c) => c.id === inv.companyId)?.name ?? "",
      inversionista_nombre: iv?.name ?? "",
      inversionista_rfc: iv?.rfc ?? "",
      inversionista_domicilio: addr(iv?.address),
      beneficiarios: (iv?.beneficiaries ?? []).map((b) => `${b.name} (${b.relation}, ${b.pct}%)`).join("; "),
      inversion_clave: inv.key,
      capital: money(inv.principalCents),
      tasa_rendimiento: rateLabel(inv.rate),
      // «Por confirmar» queda vacío: el documento marca el campo como faltante en lugar de imprimir un valor sin confirmar.
      periodicidad_rendimientos: inv.frequency === "Personalizada" ? `Cada ${inv.frequencyMonths ?? 1} meses` : inv.frequency === "Por confirmar" ? "" : inv.frequency,
      plazo: `${inv.term} meses`,
      fecha_inicio: fdateLong(inv.startDate),
      fecha_vencimiento: fdateLong(inv.dueDate),
    });
  }
  return d;
}

export function missingFields(t: DocTemplate, data: Record<string, string>): string[] {
  return t.requiredFields.filter((f) => !data[f]?.trim());
}

/** Sustituye {{variables}}; las que falten se marcan visiblemente. */
export function renderTemplate(body: string, data: Record<string, string>): string {
  return body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_, k: string) => (data[k]?.trim() ? data[k] : `[${TEMPLATE_FIELDS[k] ?? k}: sin dato]`));
}

export function pickTemplate(templates: DocTemplate[], companyId: string, type: TemplateType): DocTemplate | undefined {
  const list = templates.filter((t) => t.type === type && (t.companyId === companyId || t.companyId === "ambas"));
  // Prioridad: plantilla oficial de la empresa > oficial general > borrador.
  return list.find((t) => t.status === "Oficial" && t.companyId === companyId) ?? list.find((t) => t.status === "Oficial") ?? list.find((t) => t.companyId === companyId) ?? list[0];
}
