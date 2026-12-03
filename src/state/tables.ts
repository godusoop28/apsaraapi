import type { DemoState } from "../domain/types";

/**
 * Cada colección del estado se guarda en su propia tabla:
 *   id (PK) · company_id · data (JSONB con el registro completo) · columnas derivadas tipadas para consultas e integridad.
 */
export type EntityKey =
  | "clients"
  | "guarantors"
  | "promoters"
  | "credits"
  | "installments"
  | "guarantees"
  | "collections"
  | "investors"
  | "investments"
  | "investmentMovements"
  | "banks"
  | "accounts"
  | "cashMovements"
  | "cashCuts"
  | "documents"
  | "drafts";

export interface TableDef {
  key: EntityKey;
  table: string;
  /** Columnas generadas a partir de data (SQL). */
  columns: string[];
  indexes?: string[];
}

const fk = (col: string, path: string, ref: string) =>
  `${col} text GENERATED ALWAYS AS (data->>'${path}') STORED REFERENCES ${ref}(id) DEFERRABLE INITIALLY DEFERRED`;
const txt = (col: string, path: string) => `${col} text GENERATED ALWAYS AS (data->>'${path}') STORED`;
const money = (col: string, path: string) => `${col} bigint GENERATED ALWAYS AS ((data->>'${path}')::bigint) STORED`;

export const TABLES: TableDef[] = [
  { key: "clients", table: "clients", columns: [txt("key", "key"), txt("name", "name"), txt("rfc", "rfc"), txt("curp", "curp")], indexes: ["name"] },
  { key: "promoters", table: "promoters", columns: [txt("key", "key"), txt("name", "name")] },
  { key: "credits", table: "credits", columns: [fk("client_id", "clientId", "clients"), txt("key", "key"), money("principal_cents", "principalCents"), txt("start_date", "startDate"), txt("due_date", "dueDate")], indexes: ["client_id", "key"] },
  { key: "guarantors", table: "related_persons", columns: [fk("credit_id", "creditId", "credits"), txt("name", "name")], indexes: ["credit_id"] },
  {
    key: "installments",
    table: "installments",
    columns: [fk("credit_id", "creditId", "credits"), txt("kind", "kind"), txt("due_date", "dueDate"), money("original_cents", "originalCents"), money("paid_cents", "paidCents")],
    indexes: ["credit_id", "due_date"],
  },
  { key: "guarantees", table: "guarantees", columns: [fk("credit_id", "creditId", "credits"), txt("type", "type"), money("value_cents", "valueCents")], indexes: ["credit_id"] },
  { key: "collections", table: "collections", columns: [fk("credit_id", "creditId", "credits"), txt("folio", "folio"), txt("paid_at", "paidAt"), txt("status", "status"), txt("method", "method")], indexes: ["credit_id", "paid_at"] },
  { key: "investors", table: "investors", columns: [txt("key", "key"), txt("name", "name"), txt("rfc", "rfc")], indexes: ["name"] },
  { key: "investments", table: "investments", columns: [fk("investor_id", "investorId", "investors"), txt("key", "key"), money("principal_cents", "principalCents"), txt("start_date", "startDate"), txt("due_date", "dueDate")], indexes: ["investor_id"] },
  {
    key: "investmentMovements",
    table: "investment_movements",
    columns: [fk("investment_id", "investmentId", "investments"), txt("folio", "folio"), txt("type", "type"), txt("paid_at", "paidAt"), money("amount_cents", "amountCents"), txt("status", "status")],
    indexes: ["investment_id", "paid_at"],
  },
  { key: "banks", table: "banks", columns: [txt("name", "name")] },
  { key: "accounts", table: "accounts", columns: [fk("bank_id", "bankId", "banks"), txt("alias", "alias")] },
  { key: "cashMovements", table: "cash_movements", columns: [txt("folio", "folio"), txt("date", "date"), txt("direction", "direction"), money("amount_cents", "amountCents")], indexes: ["date"] },
  { key: "cashCuts", table: "cash_cuts", columns: [txt("date", "date"), money("counted_cents", "countedCents")] },
  { key: "documents", table: "documents", columns: [txt("type", "type"), txt("source_id", "sourceId")], indexes: ["source_id"] },
  { key: "drafts", table: "drafts", columns: [txt("credit_id", "creditId")] },
];

/** Metadatos globales del estado (una fila por clave en app_meta). */
export const META_KEYS = ["companies", "permissions", "catalogs", "seq", "cashOpening"] as const satisfies readonly (keyof DemoState)[];
export type MetaKey = (typeof META_KEYS)[number];
