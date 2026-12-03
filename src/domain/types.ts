/**
 * Modelo VISUAL normalizado de la demostración (propuesta).
 * No es el esquema definitivo de MySQL ni una copia del esquema heredado de Access.
 * Todos los importes en centavos enteros (MXN).
 */

/* ---------- Empresa y contexto ---------- */
export type CompanyId = "apsara" | "ashir";
export type CompanyContext = CompanyId | "consolidado";

/** Forma de pago: concepto independiente de la empresa. */
export type PaymentMethod = "efectivo" | "transferencia";
/** Alias conservado por compatibilidad con pantallas anteriores. */
export type Channel = PaymentMethod;
/** Filtro de forma de pago (ya no representa empresa). */
export type ContextFilter = "todas" | PaymentMethod;

export interface CompanyProfile {
  id: CompanyId;
  name: string;
  shortName: string;
  /** Prefijo de folios: evita que un folio de una empresa se use en otra. */
  folioPrefix: string;
  cashEnabled: boolean;
  taxFieldsEnabled: boolean;
  withholdingFieldsEnabled: boolean;
  /** Factor ILUSTRATIVO definido por el usuario en catálogos. null = pendiente de validación (no se calcula). */
  demoVatPct: number | null;
  demoWithholdingPct: number | null;
  defaultPaymentMethod: PaymentMethod;
  configurationStatus: "demo" | "pending-validation";
  notes: string;
}

/** Campos comunes de toda entidad operativa. */
export interface Owned {
  companyId: CompanyId;
  /** Identificador heredado de Access (ilustrativo). NO es único entre empresas. */
  legacyId?: string;
}

export type CreditStatus = "Activo" | "En mora" | "Liquidado";
export type InstallmentStatus = "Pagada" | "Parcial" | "Vencida" | "Próxima" | "Programada";
/** Las tres modalidades operativas documentadas. No equivalen a códigos de producto definitivos. */
export type PlanMode = "capital_total" | "saldos_insolutos" | "pago_fijo";
export type PersonType = "Persona física" | "Persona moral";
export type MovementStatus = "Borrador" | "Emitido" | "Cancelado" | "Revertido";
export type DocStatus = "Disponible" | "Pendiente" | "En revisión" | "No aplica";

export interface Rate {
  value: number;
  period: "mensual" | "anual";
}

export interface Contact {
  home: string;
  work: string;
  mobile: string;
  whatsapp: string;
  email: string;
}

export interface Address {
  street: string;
  colony: string;
  municipality: string;
  state: string;
  zip: string;
}

export interface Note {
  text: string;
  author: string;
  date: string;
}

/* ---------- Clientes ---------- */
export interface EmploymentProfile {
  education: string;
  occupation: string;
  experience: string;
  activity: string;
  company: string;
  industry: string;
  address: Address;
  phone: string;
  extension: string;
  website: string;
  email: string;
}

export interface EconomicProfile {
  annualSalaryCents: number;
  bonusCents: number;
  profitSharingCents: number;
  otherIncomeCents: number;
  fundsOrigin?: string;
}

export interface ClientReference {
  id: string;
  name: string;
  relation: string;
  yearsKnown: string;
  address: Address;
  phones: string;
  whatsapp: string;
  email: string;
  contact?: string;
  position?: string;
}

export interface ClientDocument {
  id: string;
  label: string;
  group: "Identificación" | "Domicilio" | "Fiscal" | "Financiero" | "Aval" | "Garantías" | "Inversión";
  status: DocStatus;
  updatedAt?: string;
}

export interface Client extends Owned {
  id: string;
  key: string;
  name: string;
  personType: PersonType;
  sex?: "Mujer" | "Hombre";
  birthDate?: string;
  birthPlace?: string;
  constitutionDate?: string;
  legalRep?: string;
  maritalStatus?: string;
  spouse?: string;
  maritalRegime?: string;
  dependents?: number;
  status: "Activo" | "Inactivo" | "En revisión";
  rfc: string;
  curp: string;
  contact: Contact;
  address: Address;
  employment?: EmploymentProfile;
  economic?: EconomicProfile;
  references: ClientReference[];
  documents: ClientDocument[];
  notes: string;
  createdAt: string;
  demo?: boolean;
}

/** Persona relacionada con un crédito. La equivalencia con los campos secundarios del legado queda pendiente. */
export type RelationType = "Aval" | "Segundo titular" | "Obligado solidario" | "Otra (por clasificar)";

export interface RelatedPerson extends Owned {
  id: string;
  creditId: string;
  relation: RelationType;
  name: string;
  rfc: string;
  curp: string;
  contact: Contact;
  address: Address;
  mappingPending?: boolean;
}
/** Alias por compatibilidad. */
export type Guarantor = RelatedPerson;

export interface Promoter extends Owned {
  id: string;
  key: string;
  name: string;
  scope: "Créditos" | "Inversiones";
  /** Dato informativo; el cálculo de comisiones está fuera del alcance. */
  commissionPct: number;
}

export interface ExtraConcept {
  id: string;
  label: string;
  cents: number;
  kind?: ConceptKind;
  vatCents?: number;
}

/* ---------- Créditos ---------- */
export interface CreditRenewal {
  date: string;
  amountCents: number;
  newDueDate: string;
  rate: Rate;
  lateRate: Rate;
  previous: string;
  next: string;
  status: "Simulación pendiente de validar";
}

export interface Credit extends Owned {
  id: string;
  key: string;
  clientId: string;
  /** Forma de pago habitual del crédito (no es la empresa). */
  channel: PaymentMethod;
  planCode: string;
  mode: PlanMode;
  creditType: string;
  startDate: string;
  firstDueDate?: string;
  dueDate: string;
  paymentDay?: number;
  renewalDate?: string;
  renewal?: CreditRenewal;
  principalCents: number;
  term: number;
  termUnit: "meses";
  rate: Rate;
  lateRate: Rate;
  fixedConditions?: string;
  commissionPct?: number;
  promoterIds: string[];
  notesGeneral: Note;
  notesCollection: Note;
  extraConcepts: ExtraConcept[];
  /** Estatus original de Access (ACTIVO, PAGADO, CANCELADO, REESTRUCTURA). */
  legacyStatus?: string;
  /** Si el crédito fue cerrado (pagado/cancelado/reestructurado) no genera saldo pendiente. */
  closedStatus?: "Liquidado" | "Cancelado" | "Reestructurado";
  demo?: boolean;
}

/** Tipos de concepto: se mantienen separados para no mezclar capital, interés, moratorio, GPS, gastos ni impuestos. */
export type ConceptKind = "capital" | "interes" | "gps" | "seguro" | "gastos" | "otro";
export type InstallmentKind = ConceptKind;

export interface Installment extends Owned {
  id: string;
  creditId: string;
  /** Identificador de documento ilustrativo. */
  docId?: string;
  n: number;
  concept: string;
  kind: ConceptKind;
  dueDate: string;
  originalCents: number;
  paidCents: number;
  lateFeeCents: number;
  lateFeePaidCents: number;
  vatCents: number;
  vatPaidCents: number;
  paidAt?: string;
}

export type GuaranteeType = "Vehículo" | "Inmueble" | "Maquinaria" | "Otro";

export interface VehicleDetails {
  vehicleType: string;
  brand: string;
  model: string;
  year: number;
  serial: string;
  engine: string;
  plates: string;
  invoice: string;
}

export interface Guarantee extends Owned {
  id: string;
  key: string;
  creditId: string;
  type: GuaranteeType;
  description: string;
  identifier: string;
  valueCents: number;
  appraisalDate: string;
  documentRef: string;
  status: "Vigente" | "En revisión" | "Liberada";
  risk: "Bajo" | "Medio" | "Alto";
  photos: number;
  vehicle?: VehicleDetails;
  notes: string;
}

/* ---------- Cobranza ---------- */
export interface Allocation {
  installmentId: string;
  concept: string;
  dueDate: string;
  kind?: ConceptKind;
  toBalanceCents: number;
  toLateFeeCents: number;
  toVatCents?: number;
}

export interface Collection extends Owned {
  id: string;
  folio: string;
  creditId: string;
  movementType: "Cobro de cuota" | "Abono a capital" | "Pago de conceptos";
  recordedAt: string;
  paidAt: string;
  time: string;
  method: PaymentMethod;
  accountId?: string;
  bank?: string;
  reference?: string;
  invoice?: string;
  allocations: Allocation[];
  extras: ExtraConcept[];
  notes: string;
  status: MovementStatus;
  operator: string;
  /** Reversión ficticia rastreable (no se borra el historial). */
  reversedAt?: string;
  reversalNote?: string;
}

/* ---------- Inversiones ---------- */
export interface InvestorBeneficiary {
  id: string;
  name: string;
  relation: string;
  pct: number;
  rfc: string;
  curp: string;
  address: Address;
  phones: string;
  whatsapp: string;
  email: string;
}

export interface Investor extends Owned {
  id: string;
  key: string;
  name: string;
  personType: PersonType;
  contact: Contact;
  address: Address;
  rfc: string;
  curp: string;
  birthDate?: string;
  constitutionDate?: string;
  legalRep?: string;
  maritalStatus?: string;
  maritalRegime?: string;
  employment?: EmploymentProfile;
  economic?: EconomicProfile;
  beneficiaries: InvestorBeneficiary[];
  documents: ClientDocument[];
  notes: string;
  createdAt: string;
}

export type InvestmentFrequency = "Mensual" | "Bimestral" | "Trimestral" | "Al vencimiento";

/** Calendario de rendimientos registrado en el sistema (migrado de Access). */
export interface InvestmentScheduleRow {
  n: number;
  date: string;
  capital: number;
  amount: number;
  concept?: string;
  docId?: string;
}

export interface Investment extends Owned {
  id: string;
  key: string;
  investorId: string;
  investmentType: string;
  principalCents: number;
  channel: PaymentMethod;
  startDate: string;
  firstPaymentDate?: string;
  dueDate: string;
  term: number;
  rate: Rate;
  frequency: InvestmentFrequency;
  promoterId?: string;
  notes: string;
  notesOps?: string;
  advisor?: string;
  vatApplies?: boolean;
  withholdingApplies?: boolean;
  legacyStatus?: string;
  schedule?: InvestmentScheduleRow[];
  demo?: boolean;
}

export type InvestmentMovementType = "Aportación" | "Rendimiento" | "Retiro de capital" | "Retiro total" | "Vencimiento" | "Renovación (pendiente)";

export interface InvestmentMovement extends Owned {
  id: string;
  folio: string;
  investmentId: string;
  type: InvestmentMovementType;
  recordedAt: string;
  paidAt: string;
  /** Importe neto entregado/recibido (afecta tesorería). */
  amountCents: number;
  /** Desglose fiscal OPCIONAL, sólo si el perfil de la empresa lo habilita. */
  grossCents?: number;
  vatCents?: number;
  withholdingCents?: number;
  dueDate?: string;
  method: PaymentMethod;
  accountId?: string;
  bank?: string;
  reference?: string;
  status: MovementStatus;
  notes: string;
}

/* ---------- Tesorería ---------- */
export interface Bank extends Owned {
  id: string;
  key: string;
  name: string;
  branch: string;
  location: string;
  contact: string;
  position: string;
  phone: string;
}

export interface FinancialAccount extends Owned {
  id: string;
  bankId: string;
  alias: string;
  masked: string;
  holder: string;
  /** Partida ilustrativa: su significado contable está pendiente de confirmar. */
  partida: string;
  openingCents: number;
  status: "Activa" | "Inactiva" | "Pendiente de validar";
}

export type CashOrigin = "Cobro" | "Desembolso" | "Inversión" | "Rendimiento" | "Retiro" | "Traspaso" | "Ajuste";

export interface CashMovement extends Owned {
  id: string;
  folio: string;
  date: string;
  time: string;
  direction: "entrada" | "salida";
  origin: CashOrigin;
  concept: string;
  party: string;
  reference: string;
  sourceType?: "collection" | "investmentMovement" | "credit";
  sourceId?: string;
  amountCents: number;
  operator: string;
}

export interface CashCut extends Owned {
  id: string;
  date: string;
  openingCents?: number;
  expectedCents?: number;
  countedCents: number;
  status: "Cerrado" | "Abierto";
  operator: string;
  notes: string;
}

/* ---------- Documentos ---------- */
export type DocType =
  | "solicitud"
  | "pagare"
  | "contrato-credito"
  | "contrato-inversion"
  | "estado-credito"
  | "recibo-cobro"
  | "estado-inversion"
  | "recibo-inversion"
  | "corte-caja"
  | "expediente";

export interface DocumentRecord extends Owned {
  id: string;
  type: DocType;
  sourceId: string;
  date: string;
  version: string;
  status: "Generado" | "Borrador" | "Pendiente";
}

/* ---------- Bitácora, usuarios, permisos ---------- */
export interface AuditEvent {
  id: string;
  at: string;
  actor: string;
  companyId: CompanyId | "consolidado" | "sistema";
  module: string;
  action: string;
  folio: string;
  detail: string;
  result: "Éxito" | "Simulación" | "Consulta" | "Rechazado";
}

export type Role = "Administrador" | "Dirección" | "Operación de créditos" | "Cobranza" | "Inversiones" | "Tesorería" | "Consulta";

export interface DemoUser {
  id: string;
  username: string;
  name: string;
  role: Role;
  email: string;
  companies: CompanyId[];
  consolidatedAccess: boolean;
  status: "Activo" | "Suspendido";
  createdAt: string;
  lastActivity: string;
}

export type PermissionAction = "consultar" | "crear" | "editar" | "registrar" | "autorizar" | "cancelar" | "imprimir" | "exportar" | "administrar";
export type PermissionMatrix = Record<Role, Record<string, Record<PermissionAction, boolean>>>;

/* ---------- Catálogos ---------- */
export type CatalogName =
  | "empresas"
  | "tipos-credito"
  | "planes-credito"
  | "tipos-inversion"
  | "frecuencias"
  | "conceptos-cobro"
  | "conceptos-pago"
  | "estados"
  | "tipos-garantia"
  | "proveedores"
  | "promotores-credito"
  | "promotores-inversion";

export interface CatalogItem {
  id: string;
  companyId: CompanyId | "ambas";
  key: string;
  name: string;
  legacyKey?: string;
  status: "Activo" | "Inactivo" | "Pendiente de aprobación";
  notes: string;
}

/* ---------- Estado global ---------- */
export interface CompanySeq {
  collection: number;
  cash: number;
  invMov: number;
  credit: number;
  client: number;
  investor: number;
  investment: number;
  guarantee: number;
}

export interface DemoState {
  version: number;
  companies: CompanyProfile[];
  clients: Client[];
  guarantors: RelatedPerson[];
  promoters: Promoter[];
  credits: Credit[];
  installments: Installment[];
  guarantees: Guarantee[];
  collections: Collection[];
  investors: Investor[];
  investments: Investment[];
  investmentMovements: InvestmentMovement[];
  banks: Bank[];
  accounts: FinancialAccount[];
  cashMovements: CashMovement[];
  cashOpening: Record<CompanyId, number>;
  /** Saldo inicial de caja dentro del alcance visible (se calcula al filtrar por empresa). */
  cashOpeningCents: number;
  cashCuts: CashCut[];
  documents: DocumentRecord[];
  audit: AuditEvent[];
  users: DemoUser[];
  permissions: PermissionMatrix;
  catalogs: Record<CatalogName, CatalogItem[]>;
  drafts: CollectionDraft[];
  seq: Record<CompanyId, CompanySeq> & { audit: number; ids: number };
}

export interface CollectionDraft {
  id: string;
  companyId: CompanyId;
  creditId: string;
  savedAt: string;
  payload: string;
}
