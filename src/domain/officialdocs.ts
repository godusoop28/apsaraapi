/**
 * Formatos oficiales en Word de APSARA y ASHIR (dominio compartido: el front lo usa para mostrar y validar los campos;
 * la API es la autoridad y genera el archivo con estos mismos resolvedores).
 *
 * Sustituye la combinación de correspondencia de Access (SELECT * FROM ApsaraContratos / AshirContratos /
 * ApsaraInversiones / AshirInversiones y las consultas DATABASE de garantías). Cada campo de Word conserva su nombre
 * original (Nombre, Clave, Monto…) y aquí se define su significado POR FORMATO: «Monto» no significa lo mismo en un
 * pagaré, en un recibo de efectivo o en un contrato de mutuo.
 *
 * Reglas: no se inventan datos, no se recalculan condiciones financieras (se representan las registradas), no se
 * mezclan empresas ni personas (todo se resuelve por identificadores internos), y generar un documento nunca registra
 * movimientos financieros ni cambia el expediente.
 */
import { centsDigits, pesosPhrase, amountInWords } from "./amount-words";
import { investmentCapitalAt, investmentTermsAt } from "./selectors";
import type { CompanyId, Credit, DemoState, DocTemplate, Guarantee, Investment, PersonType, TemplateType } from "./types";

export type OfficialDocType = Extract<TemplateType, "solicitud-credito-pf" | "solicitud-credito-pm" | "pagare-oficial" | "compraventa-vehiculo" | "autorizacion-efectivo" | "recibo-efectivo" | "solicitud-inversion" | "contrato-mutuo">;

export interface OfficialFormat {
  type: OfficialDocType;
  label: string;
  description: string;
  source: "credit" | "investment";
  /** Archivo entregado por cada empresa. Sin archivo: no existe formato oficial para esa empresa (no se copia el de la otra). */
  files: Partial<Record<CompanyId, string>>;
  /** Consulta de Access que alimentaba la combinación de correspondencia. */
  legacyQuery: Record<CompanyId, string>;
  /** Dónde se genera dentro del sistema. */
  locations: string[];
  /** Borrador de texto al que reemplaza cuando la empresa tiene este formato. */
  supersedes?: TemplateType;
  personType?: PersonType;
  /** Selección obligatoria antes de generar. */
  needs?: "vehicle" | "disbursement";
  /** Nombre corto del archivo descargado: APSARA-P0025-Pagare.docx */
  slug: string;
}

const CONTRATOS: Record<CompanyId, string> = { apsara: "ApsaraContratos", ashir: "AshirContratos" };
const INVERSIONES: Record<CompanyId, string> = { apsara: "ApsaraInversiones", ashir: "AshirInversiones" };

export const OFFICIAL_FORMATS: Record<OfficialDocType, OfficialFormat> = {
  "solicitud-credito-pf": {
    type: "solicitud-credito-pf", label: "Solicitud de crédito · persona física", slug: "Solicitud-Credito-Persona-Fisica", source: "credit", personType: "Persona física",
    description: "Detalles del préstamo, generales, domicilio, ingresos, referencias, aval y garantías del expediente.",
    files: { apsara: "APSARA CRED P FISICA.docm", ashir: "ASHIR CRED P FISICA.docm" }, legacyQuery: CONTRATOS,
    locations: ["Cliente (persona física)", "Crédito › Contratos y documentos"], supersedes: "solicitud-prestamo",
  },
  "solicitud-credito-pm": {
    type: "solicitud-credito-pm", label: "Solicitud de crédito · persona moral", slug: "Solicitud-Credito-Persona-Moral", source: "credit", personType: "Persona moral",
    description: "Razón social, apoderado legal, constitución, domicilio, ingresos, referencias, aval y garantías del expediente.",
    files: { apsara: "APSARA CRED P MORAL.docm", ashir: "ASHIR CRED P MORAL.docm" }, legacyQuery: CONTRATOS,
    locations: ["Cliente (persona moral)", "Crédito › Contratos y documentos"], supersedes: "solicitud-prestamo",
  },
  "pagare-oficial": {
    type: "pagare-oficial", label: "Pagaré", slug: "Pagare", source: "credit",
    description: "Importe, vencimiento, interés ordinario y moratorio y domicilio del suscriptor, con las condiciones autorizadas del crédito.",
    files: { apsara: "APSARA PAGARÉ.docm", ashir: "ASHIR PAGARÉ.docm" }, legacyQuery: CONTRATOS,
    locations: ["Crédito › Contratos y documentos"], supersedes: "pagare",
  },
  "compraventa-vehiculo": {
    type: "compraventa-vehiculo", label: "Contrato de compraventa de automóvil", slug: "Contrato-Compraventa", source: "credit", needs: "vehicle",
    description: "Compraventa del vehículo seleccionado del expediente. Precio, pago y fechas se capturan y confirman en el documento.",
    // La empresa entregó un solo machote de compraventa (el de ASHIR): no menciona a la empresa y sus partes fijas son
    // las mismas que en los pagarés de ambas, así que APSARA usa ese mismo formato.
    files: { apsara: "ASHIR CONT COMPRA-VENTA.docm", ashir: "ASHIR CONT COMPRA-VENTA.docm" }, legacyQuery: CONTRATOS,
    locations: ["Crédito › Contratos y documentos", "Crédito › Garantías (vehículo)"],
  },
  "autorizacion-efectivo": {
    type: "autorizacion-efectivo", label: "Autorización de entrega de efectivo", slug: "Autorizacion-Efectivo", source: "credit",
    description: "Clave, persona, importe autorizado y fecha. Puede prepararse antes de la entrega; no registra salidas de caja.",
    files: { apsara: "APSARA AUT ENT EFECTIVO.docm", ashir: "ASHIR AUT ENT EFECTIVO.docm" }, legacyQuery: CONTRATOS,
    locations: ["Crédito › Contratos y documentos", "Caja (desembolso del crédito)"],
  },
  "recibo-efectivo": {
    type: "recibo-efectivo", label: "Recibo de efectivo (disposición de préstamo)", slug: "Recibo-Efectivo", source: "credit", needs: "disbursement",
    description: "Constancia firmada por el acreditado de que recibió en efectivo la disposición del préstamo. Corresponde a una entrega registrada.",
    files: { apsara: "APSARA RECIBO DE EFECTIVO.docm", ashir: "ASHIR RECIBO DE EFECTIVO.docm" }, legacyQuery: CONTRATOS,
    locations: ["Crédito › Contratos y documentos", "Caja (desembolso del crédito)"],
  },
  "solicitud-inversion": {
    type: "solicitud-inversion", label: "Solicitud de inversión", slug: "Solicitud-Inversion", source: "investment",
    description: "Detalles de la inversión, generales, domicilio, actividad profesional y beneficiarios del inversionista.",
    files: { apsara: "APSARA INVERSION.docm", ashir: "ASHIR INVERSION.docm" }, legacyQuery: INVERSIONES,
    locations: ["Inversionista", "Inversión › Contratos y documentos"],
  },
  "contrato-mutuo": {
    type: "contrato-mutuo", label: "Contrato de mutuo con interés", slug: "Contrato-Mutuo", source: "investment",
    description: "Carátula y contrato de mutuo con las condiciones de la inversión seleccionada (versión de condiciones a una fecha).",
    files: { apsara: "APSARA CONT DE MUTUO.docx", ashir: "ASHIR CONT DE MUTUO.docx" }, legacyQuery: INVERSIONES,
    locations: ["Inversión › Contratos y documentos"], supersedes: "contrato-inversion",
  },
};

export const OFFICIAL_TYPES = Object.keys(OFFICIAL_FORMATS) as OfficialDocType[];
export const isOfficialType = (t: string): t is OfficialDocType => t in OFFICIAL_FORMATS;
export const officialAvailable = (type: OfficialDocType, cid: CompanyId) => !!OFFICIAL_FORMATS[type].files[cid];

/* ------------------------------------------------------------------------------------------------------------------ */
/* Campos                                                                                                              */
/* ------------------------------------------------------------------------------------------------------------------ */

export type FieldOrigin = "Automático" | "Financiero" | "Calculado" | "Manual";
export type FieldKind = "text" | "money" | "date" | "rate" | "int" | "percent";

export interface FieldSpec {
  /** Nombre del campo en la plantilla Word (MERGEFIELD original o campo manual nuevo). */
  id: string;
  label: string;
  origin: FieldOrigin;
  kind: FieldKind;
  required: boolean;
  /** Se puede capturar o corregir en el documento (sólo en ese documento; el expediente no cambia). */
  editable?: boolean;
  /** Procedencia en el sistema. */
  source: string;
  /** Equivalencia en Access. */
  access: string;
}

/** Todos los campos se pueden corregir a mano en el documento (sólo en ese documento: el expediente no cambia). */
const f = (id: string, label: string, origin: FieldOrigin, kind: FieldKind, required: boolean, source: string, access: string, editable = true): FieldSpec => ({ id, label, origin, kind, required, source, access, editable });

const CREDIT_TERMS = (q: string): FieldSpec[] => [
  f("Fecha", "Fecha del préstamo", "Financiero", "date", true, "Crédito · fecha de otorgamiento", `${q}.Fecha (Clientes.Fecha)`),
  f("Plazo", "Plazo (meses)", "Financiero", "int", true, "Crédito · plazo", `${q}.Plazo`),
  f("Monto", "Monto del préstamo", "Financiero", "money", true, "Crédito · monto otorgado", `${q}.Monto`),
  f("TasaInteres", "Tasa de interés mensual", "Financiero", "rate", true, "Crédito · tasa ordinaria (mensual)", `${q}.TasaInteres`),
  f("IntMoratorio", "Interés moratorio mensual", "Financiero", "rate", true, "Crédito · tasa moratoria (mensual)", `${q}.IntMoratorio`),
];

const ADDRESS = (q: string, req: boolean): FieldSpec[] => [
  f("Direccion", "Dirección", "Automático", "text", req, "Persona · domicilio (calle y número)", `${q}.Direccion`),
  f("Colonia", "Colonia", "Automático", "text", false, "Persona · domicilio (colonia)", `${q}.Colonia`),
  f("Municipio", "Municipio", "Automático", "text", req, "Persona · domicilio (municipio)", `${q}.Municipio`),
  f("Estado", "Estado", "Automático", "text", req, "Persona · domicilio (estado)", `${q}.Estado (Estados.Estado)`),
  f("CP", "Código postal", "Automático", "text", false, "Persona · domicilio (C.P.)", `${q}.CP`),
];

const CONTACT = (q: string, home: boolean): FieldSpec[] => [
  ...(home ? [f("TelCasa", "Teléfono de casa", "Automático", "text", false, "Persona · contacto", `${q}.TelCasa`)] : []),
  f("TelTrabajo", "Teléfono de trabajo / fijo", "Automático", "text", false, "Persona · contacto", `${q}.TelTrabajo`),
  f("TelMovil", "Teléfono móvil", "Automático", "text", false, "Persona · contacto", `${q}.TelMovil`),
  f("Whats", "WhatsApp", "Automático", "text", false, "Persona · contacto", `${q}.Whats`),
  f("Mail", "Correo", "Automático", "text", false, "Persona · contacto", `${q}.Mail`),
];

const REFS = (q: string): FieldSpec[] =>
  [1, 2].flatMap((k) => [
    f(`NombreRP${k}`, `Referencia ${k} · nombre`, "Automático", "text", false, `Cliente · referencia personal ${k}`, `${q}.NombreRP${k}`),
    f(`RelacionRP${k}`, `Referencia ${k} · relación`, "Automático", "text", false, `Cliente · referencia personal ${k}`, `${q}.RelacionRP${k}`),
    f(`AntiguedadRP${k}`, `Referencia ${k} · antigüedad`, "Automático", "text", false, `Cliente · referencia personal ${k}`, `${q}.AntiguedadRP${k}`),
    f(`EstadoRP${k}`, `Referencia ${k} · estado`, "Automático", "text", false, `Cliente · referencia personal ${k} (domicilio)`, `${q}.EstadoRP${k}`),
    f(`TelMovilRP${k}`, `Referencia ${k} · teléfono`, "Automático", "text", false, `Cliente · referencia personal ${k} (teléfonos registrados)`, `${q}.TelMovilRP${k}`),
  ]);

const AVAL = (q: string): FieldSpec[] => [
  f("Nombre2", "Aval · nombre", "Automático", "text", false, "Crédito · persona relacionada (aval)", `${q}.Nombre2`),
  f("Direccion2", "Aval · dirección", "Automático", "text", false, "Aval · domicilio", `${q}.Direccion2`),
  f("CURP2", "Aval · CURP", "Automático", "text", false, "Aval", `${q}.CURP2`),
  f("Colonia2", "Aval · colonia", "Automático", "text", false, "Aval · domicilio", `${q}.Colonia2`),
  f("RFC2", "Aval · RFC", "Automático", "text", false, "Aval", `${q}.RFC2`),
  f("Municipio2", "Aval · municipio", "Automático", "text", false, "Aval · domicilio", `${q}.Municipio2`),
  f("TelMovil2", "Aval · teléfono móvil", "Automático", "text", false, "Aval · contacto", `${q}.TelMovil2`),
  f("Estado2", "Aval · estado", "Automático", "text", false, "Aval · domicilio", `${q}.Estado2`),
  f("Mail2", "Aval · correo", "Automático", "text", false, "Aval · contacto", `${q}.Mail2`),
  f("CP2", "Aval · código postal", "Automático", "text", false, "Aval · domicilio", `${q}.CP2`),
];

const CQ = "ApsaraContratos/AshirContratos";
const IQ = "ApsaraInversiones/AshirInversiones";

export const GUARANTEE_COLUMNS = ["Tipo", "Documento", "Valor", "Descripcion"] as const;

export const OFFICIAL_FIELDS: Record<OfficialDocType, FieldSpec[]> = {
  "solicitud-credito-pf": [
    ...CREDIT_TERMS(CQ),
    f("Nombre", "Nombre", "Automático", "text", true, "Cliente · nombre", `${CQ}.Nombre`),
    f("Clave", "Clave del expediente", "Automático", "text", true, "Crédito · clave original (Access)", `${CQ}.Clave`),
    f("FchaNac", "Fecha de nacimiento", "Automático", "date", false, "Cliente", `${CQ}.FchaNac`),
    f("EdoCivil", "Estado civil", "Automático", "text", false, "Cliente", `${CQ}.EdoCivil`),
    f("LugarNac", "Lugar de nacimiento", "Automático", "text", false, "Cliente", `${CQ}.LugarNac`),
    f("Conyuge", "Cónyuge", "Automático", "text", false, "Cliente", `${CQ}.Conyuge`),
    f("CURP", "CURP", "Automático", "text", false, "Cliente", `${CQ}.CURP`),
    f("RegMat", "Régimen matrimonial", "Automático", "text", false, "Cliente", `${CQ}.RegMat`),
    f("RFC", "RFC", "Automático", "text", false, "Cliente", `${CQ}.RFC`),
    f("DepEco", "Dependientes económicos", "Automático", "int", false, "Cliente", `${CQ}.DepEco`),
    ...ADDRESS(CQ, true),
    ...CONTACT(CQ, true),
    f("Formacion", "Formación", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.Formacion`),
    f("Empresa", "Empresa", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.Empresa`),
    f("Ocupacion", "Ocupación", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.Ocupacion`),
    f("Giro", "Giro", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.Giro`),
    f("Talento", "Talento", "Automático", "text", false, "Cliente · perfil laboral (actividad)", `${CQ}.Talento`),
    f("DireccionEmp", "Dirección del empleo", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.DireccionEmp`),
    f("Experiencia", "Experiencia", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.Experiencia`),
    f("MunicipioEmp", "Municipio del empleo", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.MunicipioEmp`),
    f("SueldoAnual", "Sueldo anual", "Automático", "money", false, "Cliente · perfil económico", `${CQ}.SueldoAnual`),
    f("TelEmp", "Teléfono del empleo", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.TelEmp`),
    ...REFS(CQ),
    ...AVAL(CQ),
  ],
  "solicitud-credito-pm": [
    ...CREDIT_TERMS(CQ),
    f("Nombre", "Razón social", "Automático", "text", true, "Cliente · razón social", `${CQ}.Nombre`),
    f("Clave", "Clave del expediente", "Automático", "text", true, "Crédito · clave original (Access)", `${CQ}.Clave`),
    f("Giro", "Giro / actividad", "Automático", "text", false, "Cliente · giro", `${CQ}.Giro`),
    f("RepLegal", "Apoderado legal", "Automático", "text", true, "Cliente · representante legal", `${CQ}.RepLegal`),
    f("FchaConst", "Fecha de constitución", "Automático", "date", false, "Cliente · fecha de constitución", `${CQ}.FchaConst`),
    f("RFC", "RFC", "Automático", "text", true, "Cliente · RFC", `${CQ}.RFC`),
    ...ADDRESS(CQ, true),
    ...CONTACT(CQ, false),
    f("Empresa", "Empresa (ingresos)", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.Empresa`),
    f("SueldoAnual", "Ingresos anuales", "Automático", "money", false, "Cliente · perfil económico", `${CQ}.SueldoAnual`),
    f("DireccionEmp", "Dirección (ingresos)", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.DireccionEmp`),
    f("MunicipioEmp", "Municipio (ingresos)", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.MunicipioEmp`),
    f("TelEmp", "Teléfono (ingresos)", "Automático", "text", false, "Cliente · perfil laboral", `${CQ}.TelEmp`),
    ...REFS(CQ),
    ...AVAL(CQ),
  ],
  "pagare-oficial": [
    f("Clave", "Clave del expediente", "Automático", "text", true, "Crédito · clave original (Access)", `${CQ}.Clave`),
    f("VencInicio", "Vencimiento del pagaré", "Financiero", "date", true, "Crédito · fecha de vencimiento (Access: Clientes.VencInicio = Fecha + Plazo)", `${CQ}.VencInicio`),
    f("Monto", "Importe del pagaré", "Financiero", "money", true, "Crédito · monto otorgado (Clientes.Monto)", `${CQ}.Monto`),
    f("TasaInteres", "Interés mensual", "Financiero", "rate", true, "Crédito · tasa ordinaria (mensual)", `${CQ}.TasaInteres`),
    f("IntMoratorio", "Interés moratorio mensual", "Financiero", "rate", true, "Crédito · tasa moratoria (mensual)", `${CQ}.IntMoratorio`),
    f("FchaPag", "Fecha de suscripción («Zapopan, Jalisco, a …»)", "Financiero", "date", true, "Crédito · fecha de otorgamiento; puede corregirse en el documento", `${CQ}.FchaPag (en Access casi siempre vacío; el único caso registrado es igual a Clientes.Fecha)`, true),
    f("Nombre", "Suscriptor", "Automático", "text", true, "Cliente · nombre", `${CQ}.Nombre`),
    ...ADDRESS(CQ, true),
  ],
  "compraventa-vehiculo": [
    f("Nombre", "Parte vendedora", "Automático", "text", true, "Cliente del crédito (el formato lo identifica como la VENDEDORA)", `${CQ}.Nombre`),
    f("Vehiculo1", "Automóvil", "Automático", "text", true, "Garantía vehicular seleccionada: tipo, marca, modelo, año, serie, motor y placas", `${CQ}.Vehiculo1 = Tipo1 & Marca1 & Modelo1 & Año1 & " SERIE " & Serie1 & " MOTOR " & Motor1 & " PLACAS " & Placas1`),
    f("DirComp", "Domicilio convencional de la vendedora", "Calculado", "text", true, "Cliente · domicilio completo", `${CQ}.Direccion & Colonia & Municipio & Estado & " CP " & CP (la plantilla mostraba los símbolos & de la fórmula)`),
    f("PrecioCompraventa", "Precio de compraventa", "Manual", "money", true, "Capturado en el documento (no se asume igual al monto del crédito ni al valor de la garantía)", "Texto fijo $000,000.00 del machote", true),
    f("ImportePago", "Importe del pago", "Manual", "money", true, "Capturado en el documento", "Texto fijo $000,000.00 del machote", true),
    f("FechaPago", "Fecha del pago", "Manual", "date", true, "Capturada en el documento", "Texto fijo «DD de MMMM de YYYY»", true),
    f("FechaFirma", "Fecha de firma", "Manual", "date", true, "Capturada en el documento", "Texto fijo «DD de MMMM de YYYY»", true),
  ],
  "autorizacion-efectivo": [
    f("Clave", "Clave del expediente", "Automático", "text", true, "Crédito · clave original (Access)", `${CQ}.Clave`),
    f("Nombre", "Nombre", "Automático", "text", true, "Cliente del crédito", `${CQ}.Nombre`),
    f("Monto", "Importe autorizado", "Financiero", "money", true, "Entrega seleccionada; sin entrega registrada, el monto del crédito (como en Access). Puede corregirse si la entrega autorizada es distinta", `${CQ}.Monto`, true),
    f("Fecha", "Fecha", "Financiero", "date", true, "Fecha de la entrega seleccionada o del crédito", `${CQ}.Fecha`, true),
  ],
  "recibo-efectivo": [
    f("Fecha", "Fecha de la entrega", "Financiero", "date", true, "Entrega de efectivo registrada", `${CQ}.Fecha`),
    f("Monto", "Importe entregado", "Financiero", "money", true, "Entrega de efectivo registrada (no el monto original si la entrega fue distinta)", `${CQ}.Monto`),
    f("Nombre", "Recibe", "Automático", "text", true, "Cliente del crédito (firma «Recibe»)", `${CQ}.Nombre`),
  ],
  "solicitud-inversion": [
    f("Fecha", "Fecha de la inversión", "Financiero", "date", true, "Inversión · fecha de apertura", `${IQ}.Fecha`),
    f("Plazo", "Plazo (meses)", "Financiero", "int", true, "Condiciones vigentes a la fecha elegida", `${IQ}.Plazo`),
    f("Monto", "Monto", "Financiero", "money", true, "Capital de la inversión a la fecha elegida", `${IQ}.Monto`),
    f("TasaRend", "Tasa de rendimiento mensual", "Financiero", "rate", true, "Condiciones vigentes a la fecha elegida", `${IQ}.TasaRend`),
    f("PagoRend", "Frecuencia de pago", "Financiero", "text", true, "Condiciones vigentes a la fecha elegida", `${IQ}.PagoRend (MES → MENSUAL, BIM → BIMESTRAL, otro → AL VENCIMIENTO)`),
    f("Nombre", "Nombre", "Automático", "text", true, "Inversionista · nombre", `${IQ}.Nombre`),
    f("Clave", "Clave de la inversión", "Automático", "text", true, "Inversión · clave original (Access)", `${IQ}.Clave`),
    f("FchaNac", "Fecha de nacimiento", "Automático", "date", false, "Inversionista", `${IQ}.FchaNac`),
    f("EdoCivil", "Estado civil", "Automático", "text", false, "Inversionista", `${IQ}.EdoCivil`),
    f("LugarNac", "Lugar de nacimiento", "Automático", "text", false, "Inversionista (no se migró de Access: queda vacío si no está capturado)", `${IQ}.LugarNac`),
    f("Conyuge", "Cónyuge", "Automático", "text", false, "Inversionista (no se migró de Access: queda vacío si no está capturado)", `${IQ}.Conyuge`),
    f("CURP", "CURP", "Automático", "text", false, "Inversionista", `${IQ}.CURP`),
    f("RegMat", "Régimen matrimonial", "Automático", "text", false, "Inversionista", `${IQ}.RegMat`),
    f("RFC", "RFC", "Automático", "text", false, "Inversionista", `${IQ}.RFC`),
    ...ADDRESS(IQ, true),
    ...CONTACT(IQ, true),
    f("Formacion", "Formación", "Automático", "text", false, "Inversionista · actividad profesional", `${IQ}.Formacion`),
    f("Empresa", "Empresa", "Automático", "text", false, "Inversionista · actividad profesional", `${IQ}.Empresa`),
    f("Actividad", "Ocupación / actividad", "Automático", "text", false, "Inversionista · actividad profesional", `${IQ}.Actividad`),
    f("Giro", "Giro", "Automático", "text", false, "Inversionista · actividad profesional", `${IQ}.Giro`),
    f("OrigenRec", "Origen de los recursos", "Automático", "text", false, "Inversionista · perfil económico", `${IQ}.OrigenRec`),
    f("DireccionEmp", "Dirección del empleo", "Automático", "text", false, "Inversionista · actividad profesional", `${IQ}.DireccionEmp`),
    f("MunicipioEmp", "Municipio del empleo", "Automático", "text", false, "Inversionista · actividad profesional", `${IQ}.MunicipioEmp`),
    f("TelEmp", "Teléfono del empleo", "Automático", "text", false, "Inversionista · actividad profesional", `${IQ}.TelEmp`),
    ...[1, 2].flatMap((k) => [
      f(`NombreB${k}`, `Beneficiario ${k} · nombre`, "Automático", "text", false, `Inversionista · beneficiario ${k}`, `${IQ}.NombreB${k}`),
      f(`RelacionB${k}`, `Beneficiario ${k} · relación`, "Automático", "text", false, `Inversionista · beneficiario ${k}`, `${IQ}.RelacionB${k}`),
      f(`PorcentB${k}`, `Beneficiario ${k} · porcentaje`, "Automático", "percent", false, `Inversionista · beneficiario ${k}`, `${IQ}.PorcentB${k}`),
      f(`CURPB${k}`, `Beneficiario ${k} · CURP`, "Automático", "text", false, `Inversionista · beneficiario ${k}`, `${IQ}.CURPB${k}`),
      f(`TelMovilB${k}`, `Beneficiario ${k} · teléfono`, "Automático", "text", false, `Inversionista · beneficiario ${k} (teléfonos registrados)`, `${IQ}.TelMovilB${k}`),
    ]),
  ],
  "contrato-mutuo": [
    f("Asesor", "Representante del mutuario", "Manual", "text", true, "Capturado y confirmado en el documento: representante con facultades indicado por la empresa (no se toma del asesor)", `${IQ}.Asesor (Personal.Nombre por IdPersonal)`, true),
    f("Nombre", "Mutuante", "Automático", "text", true, "Inversionista de la inversión", `${IQ}.Nombre`),
    f("DirComp", "Domicilio convencional del mutuante", "Calculado", "text", true, "Inversionista · domicilio completo", `${IQ}.DirComp = Direccion & Colonia & Municipio & Estado & " CP " & CP`),
    f("Monto", "Monto del mutuo", "Financiero", "money", true, "Capital de la inversión a la fecha de condiciones elegida", `${IQ}.Monto`),
    f("TasaRend", "Tasa de interés ordinaria mensual", "Financiero", "rate", true, "Tasa mensual vigente a la fecha elegida (factor 0.015 = 1.50 %)", `${IQ}.TasaRend (la carátula tenía «Expression is faulty»)`),
    f("PagoRend", "Periodicidad de pago de intereses", "Financiero", "text", true, "Frecuencia de pago vigente a la fecha elegida", `${IQ}.PagoRend`),
    f("Venc", "Fecha límite para el pago del mutuo", "Financiero", "date", true, "Vencimiento vigente a la fecha elegida", `${IQ}.Venc = DateAdd("m", Plazo, Fecha)`),
    f("Fecha", "Fecha de firma", "Financiero", "date", true, "Fecha de apertura (o de la versión de condiciones elegida); puede corregirse en el documento", `${IQ}.Fecha`, true),
  ],
};

/** Fecha de la plantilla que no se reproduce: consulta heredada (ver observaciones). */
export const TEMPLATE_OBSERVATIONS: Partial<Record<OfficialDocType, string[]>> = {
  "solicitud-inversion": [
    "El formato contenía una consulta DATABASE a AshirGarantias filtrada por IdInversor (también en el de APSARA). No se reproduce: no se imprimen garantías ni datos de otra empresa. Pendiente de que la empresa confirme si esa sección se usa.",
  ],
  "contrato-mutuo": [
    "La carátula indica «Tasa de Interés Ordinaria Mensual», pero las cláusulas Tercera y Quinta hablan de «Tasa de Interés Ordinaria Anual» y de una tasa moratoria anual. No se modificó el texto jurídico: la empresa debe confirmar la redacción.",
    "«Asesor» se usaba como representante del mutuario en la carátula. El sistema no lo usa: exige capturar el representante confirmado por la empresa, porque un asesor comercial no necesariamente tiene facultades.",
    "Las cláusulas mencionan Plazo para el Uso del Mutuo, Gastos Administrativos y Pena Convencional «señalados en la Carátula», pero la carátula no los contiene.",
  ],
  "compraventa-vehiculo": [
    "La parte VENDEDORA es el cliente y la COMPRADORA la persona fija del formato; no se invierten los roles. La empresa debe confirmar en qué momento del crédito se usa.",
    "El formato trae incrustadas, como imágenes fijas, una identificación del comprador y la identificación (pasaporte) de una tercera persona en la posición de la vendedora, aparentemente de una operación anterior. Se imprimirían en todos los contratos: la empresa debe confirmar si se retiran antes de aprobar el formato. No se modificaron.",
  ],
  "pagare-oficial": [
    "La cantidad con letra de Word producía «Uno millones …» para montos de un millón o más; el sistema escribe «Un millón …». Aplica a todos los formatos con cantidad con letra. Es la única diferencia intencional de redacción frente al resultado de Access.",
    "«FchaPag» se imprime como fecha de suscripción. En Access casi nunca se capturó; el sistema propone la fecha de otorgamiento del crédito y permite corregirla.",
    "El formato trae incrustadas, como imágenes fijas, credenciales de elector junto a las firmas (la del suscriptor parece un ejemplo y la del obligado solidario es real). Se imprimen en todos los pagarés: la empresa debe confirmar si se conservan. No se modificaron.",
  ],
  "solicitud-credito-pf": ["«Forma de pago: Efectivo» y «Garantía o Aval: Sí» son texto fijo del formato; no dependen del expediente."],
  "solicitud-credito-pm": ["«Forma de pago: Efectivo» y «Garantía o Aval: Sí» son texto fijo del formato; no dependen del expediente."],
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Formato de presentación (lo usan la API al llenar el Word y el front al mostrar los valores)                        */
/* ------------------------------------------------------------------------------------------------------------------ */

const MONTHS_LONG = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const isIso = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** «$ 1,234,567.89» (formato de Word «$ #,###,###.00»). Con space=false: «$1,234.00». */
export function moneyWord(cents: number, space = true): string {
  const neg = cents < 0;
  const a = Math.abs(cents);
  const int = Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}$${space ? " " : ""}${int}.${String(a % 100).padStart(2, "0")}`;
}

/** Interpreta un importe capturado: «150,250.75», «$ 1000» → centavos. null si no es válido. */
export function parseAmount(v: string): number | null {
  const t = v.replace(/[$\s,]/g, "");
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(t)) return null;
  const [i, d = ""] = t.split(".");
  return Number(i) * 100 + Number(d.padEnd(2, "0"));
}

/** Mayúscula inicial en cada palabra (equivale al modificador \* Caps de Word). */
export function titleCase(v: string): string {
  return v.toLocaleLowerCase("es-MX").replace(/(^|[\s.(/"“-])(\p{L})/gu, (_, a: string, b: string) => a + b.toLocaleUpperCase("es-MX"));
}

/** «11-diciembre-2026» (\@ "dd-MMMM-yyyy"). */
export function dateDashed(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}-${MONTHS_LONG[Number(m) - 1]}-${y}`;
}
/** «11 de diciembre de 2026». */
export function dateLong(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${Number(d)} de ${MONTHS_LONG[Number(m) - 1]} de ${y}`;
}
/** «11/12/2026». */
export function dateSlash(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/** Tasa guardada como porcentaje (1.5 = 1.50 %, equivalente al factor 0.015 de Access) → «1.50 %». No se convierte de periodo. */
export const rateWord = (pct: number) => `${pct.toFixed(2)} %`;

/**
 * Representación de un valor según el modificador de la plantilla. Los modificadores salen de los campos originales:
 * caps (\* Caps), money (\# "$ #,###,###.00"), money0 (\# "$#,###,###.00"), date (\@ "dd-MMMM-yyyy"), datelong,
 * pct (= campo * 100 \# "0.00 %"), letras (cantidad con letra + «pesos»), letrasmn (texto completo con M.N.), centavos.
 */
export function formatValue(kind: FieldKind, raw: string, fmt = ""): string {
  if (raw === "" || raw == null) return "";
  if (kind === "money") {
    const c = Number(raw);
    if (!Number.isSafeInteger(c)) return "";
    // Word (* CardText en español) entrega la cantidad con mayúscula inicial: «Trescientos treinta y nueve mil pesos».
    if (fmt === "letras") { const p = pesosPhrase(c); return p.charAt(0).toUpperCase() + p.slice(1); }
    if (fmt === "letrasmn") return amountInWords(c);
    if (fmt === "centavos") return centsDigits(c);
    return moneyWord(c, fmt !== "money0");
  }
  if (kind === "date") {
    if (!isIso(raw)) return "";
    return fmt === "datelong" ? dateLong(raw) : fmt === "dateslash" ? dateSlash(raw) : dateDashed(raw);
  }
  if (kind === "rate") return rateWord(Number(raw));
  if (kind === "percent") return `${Number(raw).toLocaleString("es-MX", { maximumFractionDigits: 2 })}%`;
  if (fmt === "caps") return titleCase(raw);
  if (fmt === "upper") return raw.toLocaleUpperCase("es-MX");
  return raw;
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Resolución de datos                                                                                                 */
/* ------------------------------------------------------------------------------------------------------------------ */

export interface OfficialContext {
  type: OfficialDocType;
  /** Crédito o inversión (desde Clientes / Inversionistas el operador elige primero el expediente). */
  sourceId: string;
  guaranteeId?: string;
  operationId?: string;
  guarantorId?: string;
  /** Fecha de las condiciones de la inversión que debe reflejar el documento (por omisión, la apertura). */
  asOf?: string;
  /** Valores capturados en el documento; sólo se aceptan los campos editables. */
  manual?: Record<string, string>;
}

export interface ResolvedField extends FieldSpec {
  raw: string;
  display: string;
  missing: boolean;
  overridden: boolean;
  /** Valor del expediente cuando se capturó uno distinto. */
  systemRaw?: string;
}

export interface DisbursementOption {
  id: string;
  kind: "caja" | "cuenta";
  date: string;
  amountCents: number;
  label: string;
}

export interface OfficialResolution {
  ok: boolean;
  error?: string;
  format: OfficialFormat;
  companyId: CompanyId;
  sourceType: "credit" | "investment";
  sourceId: string;
  sourceKey: string;
  personName: string;
  fields: ResolvedField[];
  /** Valores crudos por campo (centavos, fecha ISO, tasa en %). */
  values: Record<string, string>;
  kinds: Record<string, FieldKind>;
  rows: Record<string, Record<string, string>[]>;
  /** Campos obligatorios vacíos (impiden la emisión oficial). */
  missing: string[];
  /** Impiden cualquier generación (falta una selección o el expediente no corresponde). */
  blockers: string[];
  /** Impiden la emisión oficial, no un documento de prueba. */
  officialBlockers: string[];
  warnings: string[];
  options: { vehicles?: { id: string; label: string }[]; disbursements?: DisbursementOption[]; guarantors?: { id: string; label: string }[]; versions?: { date: string; label: string }[] };
  refs: { guaranteeId?: string; operationId?: string; guarantorId?: string; asOf?: string };
  manual: Record<string, string>;
}

const s = (v: unknown) => (v == null ? "" : String(v).trim());
const cents = (n: number | undefined | null) => (n ? String(n) : "");

/** «Calle 1, Colonia, Municipio, Estado, C.P. 45000» sin vacíos, comas dobles ni «undefined». */
export function fullAddress(a?: { street?: string; colony?: string; municipality?: string; state?: string; zip?: string } | null): string {
  if (!a) return "";
  const parts = [a.street, a.colony, a.municipality, a.state].map(s).filter(Boolean);
  const zip = s(a.zip);
  return [...parts, zip ? `C.P. ${zip}` : ""].filter(Boolean).join(", ").replace(/\s+/g, " ").replace(/,\s*,/g, ",");
}

/** Descripción del vehículo como la armaba Access (Vehiculo1), omitiendo etiquetas sin dato. */
export function vehicleDescription(g: Guarantee): string {
  const v = g.vehicle;
  if (!v) return "";
  const head = [v.vehicleType, v.brand, v.model, v.year ? String(v.year) : ""].map(s).filter(Boolean).join(" ");
  const tail = [["SERIE", v.serial], ["MOTOR", v.engine], ["PLACAS", v.plates]].filter(([, x]) => s(x)).map(([l, x]) => `${l} ${s(x)}`).join(" ");
  return [head, tail].filter(Boolean).join(" ");
}

/** Entregas de efectivo registradas para un crédito (caja física o cuenta interna de capital). */
export function disbursementsOf(st: DemoState, cr: Credit): DisbursementOption[] {
  const cash = (st.cashMovements ?? [])
    .filter((m) => m.companyId === cr.companyId && m.sourceType === "credit" && m.sourceId === cr.id && m.origin === "Desembolso" && m.direction === "salida")
    .map((m) => ({ id: m.id, kind: "caja" as const, date: m.date, amountCents: m.amountCents, label: `Caja ${m.folio} · ${m.date} · ${moneyWord(m.amountCents)}` }));
  const ledger = (st.ledgerMovements ?? [])
    .filter((m) => m.companyId === cr.companyId && m.type === "retiro" && m.status !== "Cancelado" && m.reference === cr.key && !!cr.disbursementAccountId && m.accountId === cr.disbursementAccountId && /^Préstamo de capital/.test(m.concept))
    .map((m) => ({ id: m.id, kind: "cuenta" as const, date: m.date, amountCents: m.amountCents, label: `Cuenta interna ${m.folio} · ${m.date} · ${moneyWord(m.amountCents)}` }));
  return [...cash, ...ledger].sort((a, b) => a.date.localeCompare(b.date));
}

function frequencyWord(inv: Pick<Investment, "frequency" | "frequencyMonths">): string {
  if (inv.frequency === "Por confirmar") return "";
  if (inv.frequency === "Personalizada") return `Cada ${inv.frequencyMonths ?? 1} meses`;
  return inv.frequency;
}

function base(type: OfficialDocType, companyId: CompanyId, sourceType: "credit" | "investment", sourceId: string): OfficialResolution {
  return { ok: false, format: OFFICIAL_FORMATS[type], companyId, sourceType, sourceId, sourceKey: "", personName: "", fields: [], values: {}, kinds: {}, rows: {}, missing: [], blockers: [], officialBlockers: [], warnings: [], options: {}, refs: {}, manual: {} };
}

/**
 * Datos de un formato oficial para un expediente. Todo se busca por id interno y dentro de la empresa del expediente.
 * `company`: empresa activa del usuario; si no coincide con la del expediente se rechaza (no hay generación consolidada).
 */
export function resolveOfficialDoc(st: DemoState, company: CompanyId | "consolidado", ctx: OfficialContext): OfficialResolution {
  const fmt = OFFICIAL_FORMATS[ctx.type];
  if (!fmt) return { ...base("pagare-oficial", "apsara", "credit", ctx.sourceId), error: "Tipo de documento desconocido." };
  if (company === "consolidado") return { ...base(ctx.type, "apsara", fmt.source, ctx.sourceId), error: "Seleccione APSARA o ASHIR: los documentos no se generan desde la vista consolidada." };
  const src = fmt.source === "credit" ? st.credits.find((c) => c.id === ctx.sourceId) : st.investments.find((i) => i.id === ctx.sourceId);
  if (!src) return { ...base(ctx.type, company, fmt.source, ctx.sourceId), error: "El expediente no existe." };
  if (src.companyId !== company) return { ...base(ctx.type, company, fmt.source, ctx.sourceId), error: "El expediente no pertenece a la empresa activa." };
  const r = base(ctx.type, company, fmt.source, ctx.sourceId);
  r.sourceKey = src.key;
  if (!officialAvailable(ctx.type, company)) return { ...r, error: `No existe un formato oficial de «${fmt.label}» para ${company.toUpperCase()}.` };
  const v: Record<string, string> = {};
  const editable = new Set(OFFICIAL_FIELDS[ctx.type].filter((x) => x.editable).map((x) => x.id));
  const defaults: Record<string, string> = {};

  if (fmt.source === "credit") {
    const cr = src as Credit;
    const cl = st.clients.find((c) => c.id === cr.clientId && c.companyId === cr.companyId);
    if (!cl) return { ...r, error: "El cliente del expediente no existe en esta empresa." };
    r.personName = cl.name;
    if (fmt.personType && cl.personType !== fmt.personType) r.blockers.push(`El cliente está registrado como ${cl.personType.toLowerCase()}; use la solicitud de ${cl.personType.toLowerCase()}.`);
    if (cr.scheduleReview?.status === "Pendiente de validar") r.officialBlockers.push("El calendario de este crédito está pendiente de validar: sólo pueden generarse documentos de prueba hasta que se autorice.");
    if (cr.rate.period !== "mensual" || cr.lateRate.period !== "mensual") r.officialBlockers.push("El formato expresa tasas mensuales y el crédito tiene una tasa anual registrada: no se convierte automáticamente.");
    Object.assign(v, {
      Fecha: cr.startDate, Plazo: cr.term ? String(cr.term) : "", Monto: cents(cr.principalCents), TasaInteres: cr.rate.value ? String(cr.rate.value) : "", IntMoratorio: cr.lateRate.value ? String(cr.lateRate.value) : "",
      Nombre: cl.name, Clave: cr.key, FchaNac: s(cl.birthDate), EdoCivil: s(cl.maritalStatus), LugarNac: s(cl.birthPlace), Conyuge: s(cl.spouse), CURP: s(cl.curp), RegMat: s(cl.maritalRegime), RFC: s(cl.rfc),
      DepEco: cl.dependents != null ? String(cl.dependents) : "", RepLegal: s(cl.legalRep), FchaConst: s(cl.constitutionDate),
      Direccion: s(cl.address?.street), Colonia: s(cl.address?.colony), Municipio: s(cl.address?.municipality), Estado: s(cl.address?.state), CP: s(cl.address?.zip),
      TelCasa: s(cl.contact?.home), TelTrabajo: s(cl.contact?.work), TelMovil: s(cl.contact?.mobile), Whats: s(cl.contact?.whatsapp), Mail: s(cl.contact?.email),
      Formacion: s(cl.employment?.education), Empresa: s(cl.employment?.company), Ocupacion: s(cl.employment?.occupation), Giro: s(cl.employment?.industry), Talento: s(cl.employment?.activity),
      DireccionEmp: s(cl.employment?.address?.street), Experiencia: s(cl.employment?.experience), MunicipioEmp: s(cl.employment?.address?.municipality), SueldoAnual: cents(cl.economic?.annualSalaryCents), TelEmp: s(cl.employment?.phone),
      VencInicio: cr.dueDate, FchaPag: cr.startDate, DirComp: fullAddress(cl.address),
    });
    (cl.references ?? []).slice(0, 2).forEach((ref, i) => {
      const k = i + 1;
      Object.assign(v, { [`NombreRP${k}`]: s(ref.name), [`RelacionRP${k}`]: s(ref.relation), [`AntiguedadRP${k}`]: s(ref.yearsKnown), [`EstadoRP${k}`]: s(ref.address?.state), [`TelMovilRP${k}`]: s(ref.phones) });
    });
    if ((cl.references ?? []).length > 2 && (ctx.type === "solicitud-credito-pf" || ctx.type === "solicitud-credito-pm")) r.warnings.push(`El cliente tiene ${cl.references.length} referencias; el formato admite 2 (se imprimen las dos primeras registradas).`);

    if (ctx.type === "solicitud-credito-pf" || ctx.type === "solicitud-credito-pm") {
      const related = st.guarantors.filter((g) => g.creditId === cr.id && g.companyId === cr.companyId);
      r.options.guarantors = related.map((g) => ({ id: g.id, label: `${g.name} · ${g.relation}` }));
      let aval = related.find((g) => g.id === ctx.guarantorId);
      if (ctx.guarantorId && !aval) r.blockers.push("La persona relacionada elegida no pertenece a este crédito.");
      if (!aval && related.length === 1) aval = related[0];
      if (!aval && related.length > 1) r.blockers.push("El crédito tiene varias personas relacionadas: seleccione el aval que debe aparecer en la solicitud.");
      if (aval) {
        r.refs.guarantorId = aval.id;
        Object.assign(v, { Nombre2: s(aval.name), Direccion2: s(aval.address?.street), CURP2: s(aval.curp), Colonia2: s(aval.address?.colony), RFC2: s(aval.rfc), Municipio2: s(aval.address?.municipality), TelMovil2: s(aval.contact?.mobile), Estado2: s(aval.address?.state), Mail2: s(aval.contact?.email), CP2: s(aval.address?.zip) });
        if (aval.relation !== "Aval") r.warnings.push(`La persona relacionada está clasificada como «${aval.relation}»; el formato la imprime como aval.`);
      }
      // Garantías del expediente (no de otros créditos del mismo cliente), mayor valor primero, como ApsaraGarantias/AshirGarantias.
      r.rows.garantias = st.guarantees
        .filter((g) => g.creditId === cr.id && g.companyId === cr.companyId)
        .sort((a, b) => b.valueCents - a.valueCents || a.key.localeCompare(b.key))
        .map((g) => ({ Tipo: titleCase(s(g.type)), Documento: titleCase(s(g.documentRef)), Valor: g.valueCents ? moneyWord(g.valueCents) : "", Descripcion: titleCase(s(g.description)) }));
      // Textos fijos del machote que pueden contradecir el expediente: no se cambia el formato; se bloquea la emisión oficial.
      if (cr.channel !== "efectivo") r.officialBlockers.push("El formato imprime «Forma de pago: Efectivo» (texto fijo) y el crédito está registrado como transferencia. La empresa debe confirmar el significado del campo antes de emitirlo.");
      if (!r.rows.garantias.length && !related.length) r.officialBlockers.push("El formato imprime «Garantía o Aval: Sí» (texto fijo) y el crédito no tiene garantías ni aval registrados.");
    }

    if (ctx.type === "compraventa-vehiculo") {
      const vehicles = st.guarantees.filter((g) => g.creditId === cr.id && g.companyId === cr.companyId && g.type === "Vehículo" && !!g.vehicle);
      r.options.vehicles = vehicles.map((g) => ({ id: g.id, label: `${g.key} · ${vehicleDescription(g)}` }));
      const g = vehicles.find((x) => x.id === ctx.guaranteeId);
      if (!vehicles.length) r.blockers.push("El crédito no tiene vehículos registrados como garantía.");
      else if (!ctx.guaranteeId) r.blockers.push("Seleccione el vehículo correspondiente.");
      else if (!g) r.blockers.push("El vehículo elegido no pertenece a este crédito.");
      if (g) {
        r.refs.guaranteeId = g.id;
        v.Vehiculo1 = vehicleDescription(g);
        if (!s(g.vehicle?.serial)) r.officialBlockers.push("El vehículo no tiene número de serie registrado.");
      }
    }

    if (ctx.type === "autorizacion-efectivo" || ctx.type === "recibo-efectivo") {
      const ops = disbursementsOf(st, cr);
      r.options.disbursements = ops;
      const op = ops.find((o) => o.id === ctx.operationId);
      if (ctx.operationId && !op) r.blockers.push("La entrega elegida no pertenece a este crédito.");
      if (op) {
        r.refs.operationId = op.id;
        v.Monto = String(op.amountCents);
        v.Fecha = op.date;
        if (op.amountCents !== cr.principalCents) r.warnings.push(`El importe es el de la entrega seleccionada (${moneyWord(op.amountCents)}), distinto del monto del crédito (${moneyWord(cr.principalCents)}).`);
      } else if (ctx.type === "recibo-efectivo") {
        if (!ops.length) r.officialBlockers.push("No hay una entrega de efectivo registrada para este crédito: el recibo oficial debe corresponder a una operación realizada.");
        else r.blockers.push("Seleccione la entrega de efectivo a la que corresponde el recibo.");
      } else if (ops.length) {
        r.warnings.push("Hay entregas registradas para este crédito: seleccione la que se autoriza o confirme el importe.");
      }      // El formato es de entrega EN EFECTIVO: no se emite oficialmente para un crédito dispuesto por transferencia sin una salida de caja.
      if (cr.channel !== "efectivo" && op?.kind !== "caja") r.officialBlockers.push("El formato es de entrega de efectivo y el crédito está registrado como transferencia, sin una salida de caja seleccionada.");
    }
  } else {
    const inv = src as Investment;
    const iv = st.investors.find((x) => x.id === inv.investorId && x.companyId === inv.companyId);
    if (!iv) return { ...r, error: "El inversionista de la inversión no existe en esta empresa." };
    r.personName = iv.name;
    if (inv.scheduleReview?.status === "Pendiente de validar") r.officialBlockers.push("El calendario de esta inversión está pendiente de validar: sólo pueden generarse documentos de prueba hasta que se autorice.");
    const movs = st.investmentMovements.filter((m) => m.investmentId === inv.id);
    const dates = new Set<string>([inv.startDate]);
    (inv.conditions ?? []).forEach((c) => dates.add(c.effectiveDate));
    movs.filter((m) => m.status !== "Cancelado" && m.paidAt > inv.startDate && (m.type === "Aportación" || m.type === "Retiro de capital" || m.type === "Retiro total" || m.type === "Reinversión")).forEach((m) => dates.add(m.paidAt));
    r.options.versions = [...dates].sort().map((d) => ({ date: d, label: d === inv.startDate ? `${d} · condiciones de apertura` : `${d} · condiciones desde esta fecha` }));
    const asOf = ctx.asOf && dates.has(ctx.asOf) ? ctx.asOf : inv.startDate;
    if (ctx.asOf && !dates.has(ctx.asOf)) r.warnings.push("La fecha de condiciones elegida no corresponde a la apertura ni a un cambio registrado; se usan las condiciones de apertura.");
    r.refs.asOf = asOf;
    const terms = investmentTermsAt(inv, asOf);
    const capital = movs.length ? investmentCapitalAt(inv.id, movs, asOf) : inv.principalCents;
    if (terms.rate.period !== "mensual") r.officialBlockers.push("El formato expresa la tasa mensual y la inversión tiene una tasa anual registrada: no se convierte automáticamente.");
    if (terms.frequency === "Por confirmar") r.warnings.push(`La frecuencia de pago está «Por confirmar» (Access: ${inv.legacyFrequency ?? "sin dato"}); corríjala en la inversión antes de emitir.`);
    Object.assign(v, {
      Fecha: asOf, Plazo: terms.term ? String(terms.term) : "", Monto: cents(capital), TasaRend: terms.rate.value ? String(terms.rate.value) : "", PagoRend: frequencyWord(terms).toLocaleUpperCase("es-MX"), Venc: terms.dueDate,
      Nombre: iv.name, Clave: inv.key, FchaNac: s(iv.birthDate), EdoCivil: s(iv.maritalStatus), LugarNac: s((iv as { birthPlace?: string }).birthPlace), Conyuge: s((iv as { spouse?: string }).spouse), CURP: s(iv.curp), RegMat: s(iv.maritalRegime), RFC: s(iv.rfc),
      Direccion: s(iv.address?.street), Colonia: s(iv.address?.colony), Municipio: s(iv.address?.municipality), Estado: s(iv.address?.state), CP: s(iv.address?.zip),
      TelCasa: s(iv.contact?.home), TelTrabajo: s(iv.contact?.work), TelMovil: s(iv.contact?.mobile), Whats: s(iv.contact?.whatsapp), Mail: s(iv.contact?.email),
      Formacion: s(iv.employment?.education), Empresa: s(iv.employment?.company), Actividad: s(iv.employment?.activity), Giro: s(iv.employment?.industry), OrigenRec: s(iv.economic?.fundsOrigin),
      DireccionEmp: s(iv.employment?.address?.street), MunicipioEmp: s(iv.employment?.address?.municipality), TelEmp: s(iv.employment?.phone),
      DirComp: fullAddress(iv.address), Asesor: "",
    });
    const bens = iv.beneficiaries ?? [];
    bens.slice(0, 2).forEach((b, i) => {
      const k = i + 1;
      Object.assign(v, { [`NombreB${k}`]: s(b.name), [`RelacionB${k}`]: s(b.relation), [`PorcentB${k}`]: b.pct ? String(b.pct) : "", [`CURPB${k}`]: s(b.curp), [`TelMovilB${k}`]: s(b.phones) });
    });
    if (ctx.type === "solicitud-inversion" && bens.length > 2) r.officialBlockers.push(`El inversionista tiene ${bens.length} beneficiarios y el formato admite 2: se requiere una ampliación aprobada del formato (no se omiten beneficiarios en silencio).`);
    if (ctx.type === "contrato-mutuo") r.warnings.push(`Capture el representante del mutuario confirmado por la empresa. En Access se imprimía el asesor comercial${inv.advisor ? ` (${inv.advisor})` : ""}; el sistema no lo usa sin confirmación porque un asesor no necesariamente tiene facultades.`);
  }

  // Campos manuales y correcciones autorizadas: sólo en el documento; el expediente no cambia.
  const manual: Record<string, string> = {};
  const specs = OFFICIAL_FIELDS[ctx.type];
  for (const [k, raw] of Object.entries(ctx.manual ?? {})) {
    if (!editable.has(k)) {
      r.blockers.push(`El campo «${k}» no se puede capturar en este documento.`);
      continue;
    }
    const spec = specs.find((x) => x.id === k)!;
    const t = s(raw);
    if (!t) continue;
    let val = t;
    if (spec.kind === "money") {
      const c = parseAmount(t);
      if (c == null || c <= 0) {
        r.blockers.push(`${spec.label}: importe inválido.`);
        continue;
      }
      val = String(c);
    } else if (spec.kind === "date") {
      if (!isIso(t)) {
        r.blockers.push(`${spec.label}: fecha inválida.`);
        continue;
      }
    } else if (spec.kind === "rate" || spec.kind === "percent") {
      const n = t.replace(/[%\s]/g, "");
      if (!/^\d{1,3}(\.\d{1,4})?$/.test(n)) {
        r.blockers.push(`${spec.label}: porcentaje inválido.`);
        continue;
      }
      val = n;
    } else if (spec.kind === "int") {
      if (!/^\d{1,4}$/.test(t)) {
        r.blockers.push(`${spec.label}: número inválido.`);
        continue;
      }
    } else if (t.length > 200) {
      r.blockers.push(`${spec.label}: máximo 200 caracteres.`);
      continue;
    }
    defaults[k] = v[k] ?? "";
    manual[k] = val;
    v[k] = val;
  }
  r.manual = manual;

  for (const spec of specs) {
    const raw = v[spec.id] ?? "";
    const overridden = spec.id in manual && defaults[spec.id] !== "" && defaults[spec.id] !== manual[spec.id];
    if (overridden && spec.origin === "Financiero") r.warnings.push(`${spec.label}: se capturó ${formatValue(spec.kind, manual[spec.id])} y el expediente indica ${formatValue(spec.kind, defaults[spec.id])}. El documento usará el valor capturado; el expediente no cambia.`);
    r.fields.push({ ...spec, raw, display: formatValue(spec.kind, raw), missing: spec.required && !raw, overridden, systemRaw: overridden ? defaults[spec.id] : undefined });
    r.values[spec.id] = raw;
    r.kinds[spec.id] = spec.kind;
  }
  if (ctx.type === "contrato-mutuo" && v.TasaRend && Number(v.TasaRend) > 0 && Number(v.TasaRend) < 0.1) r.officialBlockers.push("La tasa registrada parece un factor (menor a 0.1 %): verifique la unidad antes de emitir.");
  r.missing = r.fields.filter((x) => x.missing).map((x) => x.label);
  r.ok = !r.blockers.length;
  return r;
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* Plantillas Word                                                                                                     */
/* ------------------------------------------------------------------------------------------------------------------ */

/** Plantilla Word vigente de la empresa: la versión oficial más reciente; si no hay, la recibida más reciente. */
export function pickWordTemplate(templates: DocTemplate[], companyId: CompanyId, type: OfficialDocType): DocTemplate | undefined {
  const list = templates.filter((t) => t.format === "word" && t.type === type && t.companyId === companyId).sort((a, b) => (Number.parseFloat(b.version) || 0) - (Number.parseFloat(a.version) || 0));
  return list.find((t) => t.status === "Oficial") ?? list[0];
}

/** Nombre de descarga: APSARA-P0025-Pagare.docx (sin nombres de personas; caracteres válidos en Windows). */
export function officialFileName(companyId: CompanyId, key: string, type: OfficialDocType, ext: "docx" | "pdf", suffix = ""): string {
  const clean = (x: string) => x.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return `${companyId.toUpperCase()}-${clean(key) || "SIN-CLAVE"}-${OFFICIAL_FORMATS[type].slug}${suffix ? `-${clean(suffix)}` : ""}.${ext}`;
}

/** Copia legible de los valores usados (se guarda en el historial del documento). */
export function snapshotOf(r: OfficialResolution): Record<string, string> {
  const out: Record<string, string> = {};
  for (const x of r.fields) out[x.id] = x.kind === "money" && x.raw ? `${x.display} (${formatValue("money", x.raw, "letrasmn")})` : x.display;
  return out;
}

/** Huella de los datos resueltos: la API la compara al registrar para garantizar que el archivo y el historial coinciden. */
export function resolutionDigest(r: Pick<OfficialResolution, "values" | "rows" | "refs" | "manual">): string {
  const keys = Object.keys(r.values).sort();
  const text = JSON.stringify([keys.map((k) => [k, r.values[k]]), r.rows, r.refs, Object.keys(r.manual).sort().map((k) => [k, r.manual[k]])]);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}-${text.length}`;
}
