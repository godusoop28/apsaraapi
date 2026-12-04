import type { PoolClient } from "pg";
import { pool } from "./db";
import { buildPermissions, NEW_PERMISSION_MODULES } from "./domain/config";
import { TABLES, TABLES_002, type EntityKey } from "./state/tables";

/** Migraciones idempotentes del esquema. Se ejecutan al iniciar el servidor. */
function entityDDL(keys?: EntityKey[]): string {
  const list = keys ? TABLES.filter((t) => keys.includes(t.key)) : TABLES.filter((t) => !TABLES_002.includes(t.key));
  return list.map((t) => {
    const cols = [
      "id text PRIMARY KEY",
      "ord bigserial",
      "company_id text NOT NULL CHECK (company_id IN ('apsara','ashir'))",
      "data jsonb NOT NULL",
      ...t.columns,
      "created_at timestamptz NOT NULL DEFAULT now()",
      "updated_at timestamptz NOT NULL DEFAULT now()",
    ];
    const idx = [`CREATE INDEX IF NOT EXISTS ${t.table}_company_idx ON ${t.table}(company_id, ord);`, ...(t.indexes ?? []).map((c) => `CREATE INDEX IF NOT EXISTS ${t.table}_${c}_idx ON ${t.table}(${c});`)];
    return `CREATE TABLE IF NOT EXISTS ${t.table} (\n  ${cols.join(",\n  ")}\n);\n${idx.join("\n")}`;
  }).join("\n\n");
}

const MIGRATIONS: { id: string; sql: () => string; run?: (c: PoolClient) => Promise<void> }[] = [
  {
    id: "001_init",
    sql: () => `
CREATE TABLE IF NOT EXISTS app_meta (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9._-]{3,40}$'),
  name text NOT NULL,
  email text NOT NULL DEFAULT '',
  role text NOT NULL CHECK (role IN ('Administrador','Dirección','Operación de créditos','Cobranza','Inversiones','Tesorería','Consulta')),
  companies text[] NOT NULL DEFAULT '{}',
  consolidated_access boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'Activo' CHECK (status IN ('Activo','Suspendido')),
  password_hash text NOT NULL,
  must_change_password boolean NOT NULL DEFAULT false,
  failed_attempts int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  last_activity_at timestamptz,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,               -- SHA-256 del token; el token en claro sólo vive en la cookie
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ip text,
  user_agent text
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);

CREATE TABLE IF NOT EXISTS audit_events (
  id text PRIMARY KEY,
  ord bigserial,
  at text NOT NULL,
  actor text NOT NULL,
  company_id text NOT NULL,
  module text NOT NULL,
  action text NOT NULL,
  folio text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT '',
  result text NOT NULL,
  user_id uuid,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_events_ord_idx ON audit_events(ord DESC);

-- Copia fiel de las tablas de Access (sin contraseñas ni imágenes)
CREATE TABLE IF NOT EXISTS legacy_rows (
  id bigserial PRIMARY KEY,
  company_id text NOT NULL,
  table_name text NOT NULL,
  row_n int NOT NULL,
  data jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS legacy_rows_tbl_idx ON legacy_rows(company_id, table_name, row_n);

${entityDDL()}
`,
  },
  {
    // Incremental y no destructiva: sólo crea tablas nuevas y agrega permisos de módulos nuevos.
    id: "002_gastos_conciliacion_documentos",
    sql: () => `
${entityDDL(TABLES_002)}

-- Contenido de archivos cargados (fuera del estado en memoria). Sólo se sirve por la ruta autenticada.
CREATE TABLE IF NOT EXISTS file_blobs (
  id text PRIMARY KEY,
  company_id text NOT NULL CHECK (company_id IN ('apsara','ashir')),
  mime text NOT NULL,
  size int NOT NULL CHECK (size > 0 AND size <= 8388608),
  sha256 text NOT NULL,
  content bytea NOT NULL,
  uploaded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS file_blobs_company_idx ON file_blobs(company_id);
CREATE UNIQUE INDEX IF NOT EXISTS bank_lines_fingerprint_uq ON bank_lines(account_id, fingerprint);
CREATE UNIQUE INDEX IF NOT EXISTS notification_reads_user_key_uq ON notification_reads(user_id, key);

-- Solicitudes externas (función apagada por defecto). Nunca generan créditos automáticamente.
CREATE TABLE IF NOT EXISTS loan_applications (
  id text PRIMARY KEY,
  company_id text NOT NULL CHECK (company_id IN ('apsara','ashir')),
  data jsonb NOT NULL,
  status text NOT NULL DEFAULT 'Recibida' CHECK (status IN ('Recibida','En revisión','Descartada','Convertida manualmente')),
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
`,
    run: async (c) => {
      // Agrega a la matriz guardada SÓLO los módulos nuevos, con los valores por rol propuestos.
      // No modifica ningún permiso que ya exista.
      const r = await c.query<{ value: Record<string, Record<string, unknown>> }>("SELECT value FROM app_meta WHERE key = 'permissions'");
      if (!r.rows.length) return;
      const current = r.rows[0].value;
      const defaults = buildPermissions() as unknown as Record<string, Record<string, unknown>>;
      let changed = false;
      for (const role of Object.keys(defaults)) {
        current[role] ??= {};
        for (const mod of NEW_PERMISSION_MODULES) {
          if (current[role][mod] === undefined) {
            current[role][mod] = defaults[role][mod];
            changed = true;
          }
        }
      }
      if (changed) await c.query("UPDATE app_meta SET value = $1, updated_at = now() WHERE key = 'permissions'", [JSON.stringify(current)]);
    },
  },
];

export async function migrate(): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock(728001)");
    await c.query("CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await c.query<{ id: string }>("SELECT id FROM schema_migrations")).rows.map((r) => r.id));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await c.query("BEGIN");
      try {
        await c.query(m.sql());
        if (m.run) await m.run(c);
        await c.query("INSERT INTO schema_migrations(id) VALUES ($1)", [m.id]);
        await c.query("COMMIT");
        console.log(`Migración aplicada: ${m.id}`);
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      }
    }
  } finally {
    await c.query("SELECT pg_advisory_unlock(728001)").catch(() => {});
    c.release();
  }
}
