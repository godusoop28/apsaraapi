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
  /**
   * Efectivo sin caja física (comprobado en Express para ASHIR: todos sus Cobros, Pagos y Movimientos son EFECTIVO y se
   * asientan en las cuentas internas por concepto —CAP, ORD, MOR, GTOS, GPS, REND…— del banco interno de la empresa,
   * mediante las consultas TransPagoSaldo, TransPagoMorat, TransCapital1/2 y TransPagoSaldo2). No hay caja ni corte.
   */
  cashViaAccounts?: boolean;
  taxFieldsEnabled: boolean;
  withholdingFieldsEnabled: boolean;
  /** Factor ILUSTRATIVO definido por el usuario en catálogos. null = pendiente de validación (no se calcula). */
  demoVatPct: number | null;
  demoWithholdingPct: number | null;
  defaultPaymentMethod: PaymentMethod;
  configurationStatus: "demo" | "pending-validation";
  notes: string;
  /** Ruta del logotipo oficial (p. ej. /branding/apsara.png). Vacío = se muestra el nombre. No se inventan logotipos. */
  logoUrl?: string;
  /** Anticipación (días) de las alertas de vencimiento de seguros y GPS. Propuesta técnica: 30, 15, 7 y 1. */
  alertDays?: number[];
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
  /** Archivo vigente cargado en el sistema (los anteriores quedan como "Reemplazado"). */
  fileId?: string;
  uploadedBy?: string;
  notes?: string;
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
  /** Clave anterior, si se corrigió una colisión de claves generadas en la migración. */
  previousKey?: string;
  /**
   * Identidad pendiente de revisión: en Access varios registros compartían IdEntidad con nombres incompatibles.
   * No se fusionaron; cada registro conserva su propia persona. Texto sin datos personales (claves de Access).
   */
  identityReview?: string;
  updatedAt?: string;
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
  /** Cargo suelto de Access (cobro con IdDocumento = 0) cuyo concepto no se pudo clasificar automáticamente. */
  legacyReview?: boolean;
  /** Revisión manual: sólo reclasifica el concepto; el importe original nunca cambia. */
  review?: { by: string; at: string; note: string; previousKind?: ConceptKind };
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

/** Revisión del calendario generado por el sistema para operaciones NUEVAS (no aplica a registros migrados). */
export interface ScheduleReview {
  status: "Pendiente de validar" | "Autorizado";
  rules: string[];
  generatedBy: string;
  generatedAt: string;
  authorizedBy?: string;
  authorizedAt?: string;
  notes?: string;
}

export interface Credit extends Owned {
  id: string;
  scheduleReview?: ScheduleReview;
  key: string;
  clientId: string;
  /** Forma de pago habitual del crédito (no es la empresa). */
  channel: PaymentMethod;
  /** Cuenta bancaria desde la que se desembolsó (transferencia). Sin dato = «sin cuenta asignada»: nunca se supone una. */
  disbursementAccountId?: string;
  planCode: string;
  mode: PlanMode;
  /** Capital en un solo pago al vencimiento (Express: concepto CAPITAL con NumPagos = 1 en DetalleClientes). No aplica a pago fijo. */
  capitalAtMaturity?: boolean;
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
  /** Pago fijo mensual contractual (Access: Clientes.IntMesPagoFijo). Sólo modalidad de pagos fijos. */
  fixedPaymentCents?: number;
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
  /** Tasa moratoria de la partida en % (Access: DetalleDocumentos.IntMoratorio). Si falta, se usa la del crédito en partidas de interés. */
  lateRatePct?: number;
  /**
   * Datos del gasto o gestión recuperable. En Access los gastos son partidas de DetalleDocumentos
   * (GTOS…, GPS, COM APERTURA…) que se cobran con DetalleCobros: aquí se conserva esa misma estructura
   * (una partida sin interés ni moratorio) y se agregan folio, responsable, comprobante y cancelación.
   */
  expense?: ExpenseInfo;
  /** Último recálculo del interés por abonos a capital (regla ActIntMen1A de Access, por tramos de 30 días). */
  interestCalc?: InterestCalc;
}

/** Traza del cálculo de interés de una partida: tramos, capital de cada tramo y días financieros. */
export interface InterestCalc {
  rule: string;
  at: string;
  /** Cobro que originó el recálculo. */
  eventFolio?: string;
  previousCents: number;
  periodFrom: string;
  periodTo: string;
  ratePct: number;
  tramos: { from: string; to: string; days: number; capitalCents: number; cents: number }[];
  /** Los días reales hasta el abono exceden 30 (fin de mes): caso pendiente de confirmar con la empresa. */
  capped?: boolean;
}

/* ---------- Gastos y gestiones (recuperables del acreditado) ---------- */
export type ExpenseStatus = "Pendiente" | "Parcialmente recuperado" | "Recuperado" | "Cancelado";

export interface ExpenseInfo {
  folio: string;
  /** Fecha en que la empresa realizó el gasto. */
  date: string;
  description: string;
  notes: string;
  createdBy: string;
  createdAt: string;
  origin: "access" | "sistema";
  /** Salida real de tesorería asociada (evita contabilizar dos veces la misma salida). */
  outflow?: { method: PaymentMethod; accountId?: string; cashMovementId?: string; ledgerMovementId?: string; reference?: string; corrected?: { at: string; by: string; reason: string; adjustmentId?: string } };
  attachmentId?: string;
  /**
   * Cancelación del derecho de cobro: el cliente deja de deberlo. NO toca tesorería: la salida de dinero
   * ocurrió y se conserva (cancelar un gasto nunca genera una entrada de dinero ficticia).
   */
  cancelled?: { at: string; by: string; reason: string };
  /** Reembolsos reales recibidos de un tercero (p. ej. el proveedor devuelve el pago): entradas reales de dinero. */
  refunds?: { id: string; date: string; amountCents: number; method: PaymentMethod; accountId?: string; reference: string; notes: string; movementId?: string; by: string; at: string }[];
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
  /** Póliza de seguro de la garantía. Access no guardaba la vigencia: se captura en el sistema. */
  insurance?: GuaranteeInsurance;
  /** Servicio de localización GPS. */
  gps?: GuaranteeGps;
}

export interface GuaranteeInsurance {
  policy: string;
  insurer: string;
  startDate?: string;
  expiresAt?: string;
  notes?: string;
}

export interface GuaranteeGps {
  provider: string;
  device: string;
  startDate?: string;
  expiresAt?: string;
  notes?: string;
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
  /**
   * Moratorio que este cobro asentó en la partida (regla de Express: al capturar PagoMorat se guarda
   * SaldoMorat = Morat − PagoMorat). Se descuenta si el cobro se revierte, para no duplicar moratorios.
   */
  lateAssessedCents?: number;
}

/** Parte de un cobro asentada en una cuenta interna por concepto (Express: IdCuenta1 saldo, IdCuenta2 moratorio, IdCuenta3 IVA). */
export interface CollectionSplit {
  accountId: string;
  part: "saldo" | "moratorio" | "iva" | "otro";
  concept: string;
  cents: number;
}

export interface Collection extends Owned {
  id: string;
  folio: string;
  creditId: string;
  movementType: "Cobro de cuota" | "Abono a capital" | "Pago de conceptos" | "Recuperación de gastos";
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
  /** Distribución por cuenta interna (efectivo sin caja física, como en Express). */
  distribution?: CollectionSplit[];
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
  /** Status de Express (ACTIVO / INACTIVO…). */
  status?: string;
  sex?: string;
  /** Clave anterior, si se corrigió una colisión de claves generadas en la migración. */
  previousKey?: string;
  /**
   * Identidad pendiente de revisión: en Access varios registros compartían IdEntidad con nombres incompatibles.
   * No se fusionaron; cada registro conserva su propia persona. Texto sin datos personales (claves de Access).
   */
  identityReview?: string;
  updatedAt?: string;
}

/**
 * Frecuencia de PAGO de rendimientos (la generación siempre es mensual). «Trimestral» se conserva por los registros de
 * Access; «Personalizada» usa `frequencyMonths` (1 a 12); «Por confirmar» guarda un valor de Access sin equivalencia
 * (se conserva en `legacyFrequency` y sus rendimientos nunca se marcan exigibles hasta mapearlo).
 */
export type InvestmentFrequency = "Mensual" | "Bimestral" | "Trimestral" | "Semestral" | "Anual" | "Al vencimiento" | "Personalizada" | "Por confirmar";

/** Condiciones de una inversión en una fecha (tasa mensual, plazo y frecuencia de pago). */
export interface InvestmentTerms {
  rate: Rate;
  term: number;
  dueDate: string;
  frequency: InvestmentFrequency;
  frequencyMonths?: number;
}

/**
 * Modificación de condiciones con vigencia (cambio de tasa, plazo o frecuencia). Nunca se borra: el historial completo
 * permite calcular cada mes con la tasa y la frecuencia que le correspondían.
 */
export interface InvestmentCondition {
  id: string;
  /** Fecha desde la que rige. Se aplica a los meses que inician en esa fecha o después. */
  effectiveDate: string;
  previous: Partial<InvestmentTerms>;
  next: Partial<InvestmentTerms>;
  reason: string;
  reference?: string;
  /** Addendum relacionado (documento generado), si existe. Generar un addendum NO cambia condiciones por sí solo. */
  addendumId?: string;
  /** La fecha efectiva no coincide con el inicio de un mes de la inversión (caso a validar por la empresa). */
  offPeriod?: boolean;
  by: string;
  at: string;
}

/** Aplicación de un pago o reinversión a un rendimiento mensual concreto. */
export interface YieldApplication {
  /** Número del mes de rendimiento (1 = primer mes). */
  n: number;
  cents: number;
  /** Partida de Access (DetalleDocumentos2), si proviene de la migración. */
  docId?: string;
}

/** Calendario de rendimientos registrado en el sistema (migrado de Access). */
export interface InvestmentScheduleRow {
  n: number;
  date: string;
  capital: number;
  amount: number;
  concept?: string;
  docId?: string;
  /** Partida conservada al corregir condiciones (ya tenía pagos): su importe no se recalcula. */
  frozen?: boolean;
  /** Fecha exigible de pago de una partida conservada (si difiere de la de generación). */
  payDate?: string;
}

export interface Investment extends Owned {
  id: string;
  scheduleReview?: ScheduleReview;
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
  /** Calendarios reemplazados por una corrección de captura (trazabilidad: no se pierde el historial de Access). */
  supersededSchedules?: { at: string; reason: string; rows: InvestmentScheduleRow[] }[];
  demo?: boolean;
  /** Inversión anterior del mismo inversionista de la que proviene (reinversión registrada como nueva operación, como en Express). */
  relatedInvestmentId?: string;
  updatedAt?: string;
  /** Meses entre pagos cuando la frecuencia es «Personalizada» (1 a 12). */
  frequencyMonths?: number;
  /** Valor original de Access (Inversores.PagoRend) cuando no tiene equivalencia confirmada. */
  legacyFrequency?: string;
  /** Historial de modificaciones de tasa, plazo y frecuencia (rate/term/frequency/dueDate son los vigentes). */
  conditions?: InvestmentCondition[];
}

/**
 * Tipos de movimiento. El importe siempre es positivo: la dirección la da el tipo (Aportación y Reinversión suman capital;
 * los retiros lo restan). «Reinversión» capitaliza rendimientos sin mover dinero (no genera caja ni banco).
 */
export type InvestmentMovementType = "Aportación" | "Rendimiento" | "Reinversión" | "Retiro de capital" | "Retiro total" | "Vencimiento" | "Renovación (pendiente)";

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
  /** Rendimientos mensuales que liquida (pago o reinversión). Un pago agrupado liquida varios meses. */
  applications?: YieldApplication[];
  /** Capital antes y después del movimiento (aportación, retiro o reinversión), a su fecha efectiva. */
  capitalBeforeCents?: number;
  capitalAfterCents?: number;
  /** Identificador de la solicitud: evita registrar dos veces la misma operación (doble clic o reintento). */
  requestId?: string;
  /** La fecha no coincide con el inicio de un mes de la inversión: el cambio de capital se prorratea por días en ese mes. */
  offPeriod?: boolean;
  /** Procedencia en Access (importe con su signo original y concepto), para movimientos migrados. */
  legacy?: { table: string; idPago?: string; concept?: string; pagoSaldoCents?: number; evidence?: string; review?: boolean };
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

export type CashOrigin = "Cobro" | "Desembolso" | "Inversión" | "Rendimiento" | "Retiro" | "Traspaso" | "Ajuste" | "Gasto";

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
  sourceType?: "collection" | "investmentMovement" | "credit" | "expense";
  sourceId?: string;
  amountCents: number;
  operator: string;
  /** Distingue gastos administrativos de la empresa de gastos recuperables de un acreditado. */
  category?: CashCategory;
}

export type CashCategory = "operativo" | "administrativo" | "gasto-recuperable";

/**
 * Libro de tesorería por cuenta (tabla Movimientos de Access).
 * En Access las "cuentas" de DetalleBancos son partidas internas (CAPITAL, ORDINARIOS, MORATORIOS, GASTOS,
 * GPS, IVA, RENDIMIENTOS, NÓMINA…) además de cuentas bancarias reales que se den de alta en el sistema.
 */
export interface LedgerMovement extends Owned {
  id: string;
  folio: string;
  date: string;
  time: string;
  type: "deposito" | "retiro";
  accountId?: string;
  method: PaymentMethod | "otro";
  reference: string;
  amountCents: number;
  concept: string;
  party: string;
  /** Clave de expediente o inversión relacionada (campo Clave de Access). */
  sourceKey?: string;
  dueDate?: string;
  status: "Emitido" | "Cancelado";
  category: CashCategory;
  sourceType?: "collection" | "investmentMovement" | "expense" | "manual";
  sourceId?: string;
  operator: string;
  origin: "access" | "sistema";
  cancelled?: { at: string; by: string; reason: string };
}

/* ---------- Conciliación bancaria ---------- */
export interface CsvMapping {
  delimiter: "," | ";" | "\t" | "|";
  dateFormat: "DD/MM/AAAA" | "AAAA-MM-DD" | "MM/DD/AAAA" | "DD-MM-AAAA";
  headerRow: boolean;
  /** Índices de columna (0 = primera). -1 = no existe en el archivo. */
  date: number;
  concept: number;
  reference: number;
  deposit: number;
  withdrawal: number;
  /** Columna de importe con signo (si el banco no separa depósitos y retiros). */
  amount: number;
  balance: number;
  decimalComma: boolean;
}

export interface BankImport extends Owned {
  id: string;
  folio: string;
  accountId: string;
  fileName: string;
  fileHash: string;
  importedAt: string;
  importedBy: string;
  periodFrom: string;
  periodTo: string;
  rows: number;
  valid: number;
  invalid: number;
  duplicates: number;
  mapping: CsvMapping;
}

export type ReconStatus = "Pendiente" | "Conciliado" | "Diferencia detectada" | "No identificado" | "Requiere revisión";
export type ReconMatchType = "collection" | "investmentMovement" | "ledger" | "cash" | "expense";

export interface BankLine extends Owned {
  id: string;
  importId: string;
  accountId: string;
  date: string;
  concept: string;
  reference: string;
  depositCents: number;
  withdrawalCents: number;
  balanceCents?: number;
  /** Huella para detectar duplicados entre importaciones (cuenta + fecha + importes + referencia + concepto). */
  fingerprint: string;
  status: ReconStatus;
  match?: { type: ReconMatchType; id: string; label: string; amountCents: number; confirmedBy: string; confirmedAt: string };
  classification?: string;
  notes?: string;
}

export interface BankReconciliation extends Owned {
  id: string;
  folio: string;
  accountId: string;
  periodFrom: string;
  periodTo: string;
  closedAt: string;
  closedBy: string;
  lines: number;
  reconciled: number;
  pending: number;
  depositsCents: number;
  withdrawalsCents: number;
  differenceCents: number;
  notes: string;
}

/* ---------- Archivos (documentos cargados) ---------- */
export type FileEntity = "client" | "credit" | "expense" | "investor" | "investment" | "guarantee";

export interface StoredFile extends Owned {
  id: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
  uploadedAt: string;
  uploadedBy: string;
  entityType: FileEntity;
  entityId: string;
  docId?: string;
  status: "Vigente" | "Reemplazado";
  replacedReason?: string;
}

/* ---------- Notificaciones ---------- */
export interface NotificationRead extends Owned {
  id: string;
  userId: string;
  key: string;
  readAt: string;
}

/* ---------- Plantillas y documentos generados ---------- */
/**
 * Tipos de documento. Los seis primeros son borradores estructurales de texto; los siguientes son los FORMATOS OFICIALES
 * en Word entregados por APSARA y ASHIR (ver officialdocs.ts), que se generan en la API a partir de la plantilla normalizada.
 */
export type TemplateType =
  | "solicitud-prestamo"
  | "contrato-prestamo"
  | "caratula"
  | "pagare"
  | "contrato-inversion"
  | "addendum-inversion"
  | "solicitud-credito-pf"
  | "solicitud-credito-pm"
  | "pagare-oficial"
  | "compraventa-vehiculo"
  | "autorizacion-efectivo"
  | "recibo-efectivo"
  | "solicitud-inversion"
  | "contrato-mutuo";

export interface DocTemplate {
  id: string;
  companyId: CompanyId | "ambas";
  type: TemplateType;
  title: string;
  version: string;
  /** Una plantilla "Borrador" sólo genera documentos de prueba SIN validez contractual. */
  status: "Borrador" | "Oficial";
  /** Texto con variables {{campo}}. No contiene cláusulas legales inventadas. (Vacío en plantillas Word.) */
  body: string;
  requiredFields: string[];
  updatedAt: string;
  updatedBy: string;
  /** «word»: formato oficial entregado por la empresa (DOCX normalizado guardado en la base). Sin valor: plantilla de texto. */
  format?: "texto" | "word";
  /** Archivo DOCX normalizado (file_blobs), sin macros ni conexión a Access. */
  fileId?: string;
  sha256?: string;
  size?: number;
  /** Archivo recibido de la empresa: sólo nombre y huella (el original no se guarda: contiene datos de ejemplo). */
  source?: { name: string; sha256: string };
  /** Campos dinámicos encontrados en la plantilla normalizada. */
  tokens?: string[];
  /** Problemas técnicos que impiden aprobarla (campos sin equivalencia, datos residuales…). */
  issues?: string[];
  /** Observaciones para la empresa (contradicciones jurídicas, consultas heredadas…). No impiden la aprobación técnica. */
  observations?: string[];
  /** Un formato recibido no es oficial hasta que un administrador lo aprueba. */
  review?: "Pendiente de aprobación" | "Aprobada";
  approvedBy?: string;
  approvedAt?: string;
  approvalNote?: string;
}

export interface GeneratedDoc extends Owned {
  id: string;
  folio: string;
  type: TemplateType;
  templateId: string;
  templateVersion: string;
  templateStatus: "Borrador" | "Oficial";
  sourceType: "credit" | "investment";
  sourceId: string;
  generatedAt: string;
  generatedBy: string;
  /** Copia inmutable de los datos usados al generar (un cambio posterior no altera el documento). */
  snapshot: Record<string, string>;
  status: "Prueba sin validez" | "Emitido" | "Cancelado";
  addendum?: { reason: string; effectiveDate: string; changes: string };
  /** «word»: documento generado desde un formato oficial; el archivo emitido queda guardado y no se regenera. */
  format?: "word";
  files?: { docx: string; docxName: string; docxSha256: string; pdf?: string; pdfName?: string };
  /** Garantía, operación de efectivo, persona relacionada o fecha de condiciones usadas. */
  refs?: { guaranteeId?: string; operationId?: string; guarantorId?: string; asOf?: string };
  /** Filas de tablas dinámicas (p. ej. garantías) tal como se imprimieron. */
  rows?: Record<string, Record<string, string>[]>;
  /** Valores capturados a mano en el documento (no modifican el expediente). */
  manual?: Record<string, string>;
  /** Desde dónde se generó (Cliente, Crédito, Garantía, Caja…). */
  context?: string;
  cancelReason?: string;
  cancelledBy?: string;
  cancelledAt?: string;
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
  /** Secuencias agregadas después (pueden faltar en datos anteriores: se tratan como 0). */
  expense?: number;
  ledger?: number;
  bankImport?: number;
  recon?: number;
  file?: number;
  doc?: number;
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
  ledgerMovements: LedgerMovement[];
  bankImports: BankImport[];
  bankLines: BankLine[];
  reconciliations: BankReconciliation[];
  files: StoredFile[];
  notificationReads: NotificationRead[];
  generatedDocs: GeneratedDoc[];
  templates: DocTemplate[];
}

export interface CollectionDraft {
  id: string;
  companyId: CompanyId;
  creditId: string;
  savedAt: string;
  payload: string;
}
