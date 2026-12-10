/**
 * Configuración base de la plataforma: empresas, roles, permisos y metadatos de catálogos.
 * Los datos operativos (clientes, créditos, cobros, inversiones…) viven en la base de datos
 * y se obtienen de la API.
 */
import type { CatalogItem, CatalogName, CompanyId, CompanyProfile, PermissionAction, PermissionMatrix, Role } from "./types";

/** Inicio del historial de caja mostrado por omisión. */
export const CASH_HISTORY_START = "2020-01-01";

export const COMPANIES: CompanyProfile[] = [
  {
    id: "apsara",
    name: "APSARA",
    shortName: "APSARA",
    folioPrefix: "AP",
    cashEnabled: true,
    taxFieldsEnabled: true,
    withholdingFieldsEnabled: true,
    demoVatPct: 16,
    demoWithholdingPct: 20,
    defaultPaymentMethod: "transferencia",
    configurationStatus: "pending-validation",
    notes: "Según la base Access: IVA 16 % sobre intereses y rendimientos; retención 20 % en rendimientos de inversión.",
  },
  {
    id: "ashir",
    name: "ASHIR",
    shortName: "ASHIR",
    folioPrefix: "AS",
    cashEnabled: false,
    cashViaAccounts: true,
    taxFieldsEnabled: false,
    withholdingFieldsEnabled: false,
    demoVatPct: null,
    demoWithholdingPct: null,
    defaultPaymentMethod: "efectivo",
    configurationStatus: "pending-validation",
    notes: "Según la base Access: cobros en efectivo, sin IVA ni retención capturados.",
  },
];

/**
 * Cuentas internas por concepto de Express (DetalleBancos, banco interno «<EMPRESA> MATRIZ»), comprobadas en los datos:
 * DetalleDocumentos.IdCuenta1/IdCuenta2/IdCuenta3 y DetallePagos.IdCuenta1 de APSARA.mdb y ASHIR.mdb.
 *   CAPITAL → 1 (CAP) · INT MES → 2 (ORD), su moratorio → 3 (MOR), su IVA → 8 (IVA, sólo APSARA) · GTOS → 4 · GPS → 5
 *   Desembolso (TransCapital1) y aportación de inversión (TransCapital2) → 1 · rendimientos → 7 (APSARA) / 13 (ASHIR).
 * El número es el IdCuenta de Access; la cuenta del sistema se localiza por legacyId dentro de la misma empresa.
 */
export const CONCEPT_ACCOUNTS: Record<CompanyId, Record<"capital" | "interes" | "moratorio" | "iva" | "gastos" | "gps" | "rendimiento", number | null>> = {
  apsara: { capital: 1, interes: 2, moratorio: 3, iva: 8, gastos: 4, gps: 5, rendimiento: 7 },
  ashir: { capital: 1, interes: 2, moratorio: 3, iva: null, gastos: 4, gps: 5, rendimiento: 13 },
};

export const ROLES: Role[] = ["Administrador", "Dirección", "Operación de créditos", "Cobranza", "Inversiones", "Tesorería", "Consulta"];
export const PERMISSION_MODULES = ["Panel ejecutivo", "Clientes", "Créditos", "Garantías", "Cobranza", "Gastos y gestiones", "Inversiones", "Tesorería", "Conciliación bancaria", "Caja", "Documentos", "Plantillas", "Reportes", "Notificaciones", "Catálogos", "Usuarios y permisos", "Migración"];
/** Módulos agregados tras la reunión: no se otorgan automáticamente a todos los roles. */
export const NEW_PERMISSION_MODULES = ["Gastos y gestiones", "Conciliación bancaria", "Plantillas", "Notificaciones"];
export const PERMISSION_ACTIONS: { key: PermissionAction; label: string }[] = [
  { key: "consultar", label: "Consultar" },
  { key: "crear", label: "Crear" },
  { key: "editar", label: "Editar" },
  { key: "registrar", label: "Registrar movimientos" },
  { key: "autorizar", label: "Autorizar" },
  { key: "cancelar", label: "Cancelar" },
  { key: "imprimir", label: "Imprimir" },
  { key: "exportar", label: "Exportar" },
  { key: "administrar", label: "Administrar" },
];
export const SENSITIVE_MODULES = ["Cobranza", "Gastos y gestiones", "Inversiones", "Tesorería", "Conciliación bancaria", "Caja", "Documentos"];

const ROLE_SCOPE: Record<Role, { full: string[]; read: string[]; register?: boolean; authorize?: boolean; registerIn?: string[] }> = {
  Administrador: { full: PERMISSION_MODULES, read: [], register: true, authorize: true },
  Dirección: { full: [], read: PERMISSION_MODULES.filter((x) => x !== "Usuarios y permisos"), authorize: true },
  "Operación de créditos": { full: ["Clientes", "Créditos", "Garantías", "Documentos", "Gastos y gestiones"], read: ["Panel ejecutivo", "Cobranza", "Reportes", "Notificaciones"], registerIn: ["Gastos y gestiones"] },
  Cobranza: { full: ["Cobranza"], read: ["Panel ejecutivo", "Clientes", "Créditos", "Garantías", "Documentos", "Reportes", "Gastos y gestiones", "Notificaciones"], register: true },
  Inversiones: { full: ["Inversiones"], read: ["Panel ejecutivo", "Documentos", "Reportes", "Tesorería"], register: true },
  Tesorería: { full: ["Tesorería", "Caja", "Conciliación bancaria"], read: ["Panel ejecutivo", "Cobranza", "Inversiones", "Documentos", "Reportes", "Gastos y gestiones"], register: true },
  Consulta: { full: [], read: ["Panel ejecutivo", "Clientes", "Créditos", "Garantías", "Cobranza", "Inversiones", "Reportes"] },
};

export function buildPermissions(): PermissionMatrix {
  const mtx = {} as PermissionMatrix;
  for (const role of ROLES) {
    mtx[role] = {};
    const sc = ROLE_SCOPE[role];
    for (const mod of PERMISSION_MODULES) {
      const full = sc.full.includes(mod);
      const read = full || sc.read.includes(mod);
      const p = {} as Record<PermissionAction, boolean>;
      for (const { key } of PERMISSION_ACTIONS) {
        if (key === "consultar") p[key] = read;
        else if (key === "imprimir" || key === "exportar") p[key] = read && role !== "Consulta" ? true : key === "imprimir" && read;
        else if (key === "administrar") p[key] = role === "Administrador";
        else if (key === "autorizar") p[key] = (full || read) && !!sc.authorize;
        else if (key === "registrar") p[key] = full && (!!sc.register || !!sc.registerIn?.includes(mod));
        else if (key === "cancelar") p[key] = role === "Administrador" && SENSITIVE_MODULES.includes(mod);
        else p[key] = full;
      }
      mtx[role][mod] = p;
    }
  }
  return mtx;
}

export const ROLES_LIST = ROLES;

export const CATALOG_META: Record<CatalogName, { label: string; description: string; scopeNote?: string }> = {
  empresas: { label: "Empresas", description: "Perfiles de operación por empresa." },
  "tipos-credito": { label: "Tipos de crédito", description: "Clasificación comercial del crédito." },
  "planes-credito": { label: "Planes de crédito", description: "Claves de plan. Las equivalencias con modalidades de cálculo están pendientes." },
  "tipos-inversion": { label: "Tipos de inversión", description: "Clasificación de contratos de inversión." },
  frecuencias: { label: "Frecuencias", description: "Periodicidad de cuotas y rendimientos." },
  "conceptos-cobro": { label: "Conceptos de cobro", description: "Conceptos que se cobran a acreditados." },
  "conceptos-pago": { label: "Conceptos de pago", description: "Conceptos pagados a inversionistas o terceros." },
  estados: { label: "Estados geográficos", description: "Entidades federativas para domicilios." },
  "tipos-garantia": { label: "Tipos de garantía", description: "Clasificación de garantías." },
  proveedores: { label: "Proveedores", description: "Proveedores de GPS, seguros u otros servicios.", scopeNote: "Puede implicar ampliación de alcance: pendiente de aprobación." },
  "promotores-credito": { label: "Promotores de créditos", description: "Promotores asociados a expedientes de crédito." },
  "promotores-inversion": { label: "Promotores de inversiones", description: "Promotores asociados a inversiones." },
};

/** Catálogos generales que no dependen de la empresa. Los demás se migran de Access. */
export function baseCatalogs(): Pick<Record<CatalogName, CatalogItem[]>, "empresas" | "planes-credito" | "tipos-garantia"> {
  return {
    empresas: [
      { id: "emp-ap", companyId: "apsara", key: "AP", name: "APSARA", status: "Activo", notes: "Base Access APSARA." },
      { id: "emp-as", companyId: "ashir", key: "AS", name: "ASHIR", status: "Activo", notes: "Base Access ASHIR." },
    ],
    "planes-credito": [
      { id: "pl-a", companyId: "ambas", key: "CAPITAL-VENC", name: "Intereses mensuales y capital al vencimiento", status: "Activo", notes: "" },
      { id: "pl-b", companyId: "ambas", key: "SALDOS-INS", name: "Amortización sobre saldos insolutos", status: "Activo", notes: "" },
      { id: "pl-c", companyId: "ambas", key: "PAGO-FIJO", name: "Pago fijo mensual", status: "Activo", notes: "" },
    ],
    "tipos-garantia": [
      { id: "tg-veh", companyId: "ambas", key: "VEH", name: "Vehículo", status: "Activo", notes: "" },
      { id: "tg-inm", companyId: "ambas", key: "INM", name: "Inmueble", status: "Activo", notes: "" },
      { id: "tg-maq", companyId: "ambas", key: "MAQ", name: "Maquinaria", status: "Activo", notes: "" },
      { id: "tg-otr", companyId: "ambas", key: "OTR", name: "Otro (prendaria, joyería…)", status: "Activo", notes: "" },
    ],
  };
}

/** Cómo opera el efectivo una empresa: caja física con corte, cuentas internas por concepto (Express ASHIR) o sin efectivo. */
export type CashMode = "caja" | "cuentas" | "ninguno";
export function cashModeOf(p?: Pick<CompanyProfile, "id" | "cashEnabled" | "cashViaAccounts"> | null): CashMode {
  if (!p) return "ninguno";
  if (p.cashEnabled) return "caja";
  // Los perfiles guardados antes de este cambio no traen el campo: se toma el de la configuración base.
  const via = p.cashViaAccounts ?? COMPANIES.find((c) => c.id === p.id)?.cashViaAccounts;
  return via ? "cuentas" : "ninguno";
}
