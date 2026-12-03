/**
 * Carga en Postgres el archivo generado por tools/migrate_access.py.
 *   npm run import -- RUTA\salida.json [--force]
 * --force reemplaza los datos operativos existentes (no toca usuarios ni sesiones).
 */
import "./load-env";
import { readFileSync } from "node:fs";
import { tx, pool } from "../db";
import { baseCatalogs, buildPermissions, COMPANIES } from "../domain/config";
import type { CatalogName, CatalogItem } from "../domain/types";
import { migrate } from "../migrate";
import { upsertEntities } from "../state/repo";
import { TABLES, type EntityKey } from "../state/tables";

async function main() {
  const file = process.argv[2];
  const force = process.argv.includes("--force");
  if (!file) throw new Error("Indica el archivo JSON de migración");
  const data = JSON.parse(readFileSync(file, "utf8"));
  await migrate();
  const existing = await pool.query(`SELECT count(*)::int AS n FROM credits`);
  if (existing.rows[0].n > 0 && !force) throw new Error("La base ya tiene datos. Usa --force para reemplazarlos.");

  await tx(async (c) => {
    await c.query(`TRUNCATE ${TABLES.map((t) => t.table).reverse().join(", ")}, legacy_rows RESTART IDENTITY CASCADE`);
    for (const t of TABLES) {
      const items = (data.entities[t.key as EntityKey] ?? []) as { id: string; companyId: "apsara" | "ashir" }[];
      if (items.length) await upsertEntities(c, t.key, items);
      console.log(`${t.table}: ${items.length}`);
    }
    const catalogs: Record<CatalogName, CatalogItem[]> = {
      ...baseCatalogs(),
      "tipos-credito": [], "tipos-inversion": [], frecuencias: [], "conceptos-cobro": [], "conceptos-pago": [], estados: [], proveedores: [], "promotores-credito": [], "promotores-inversion": [],
    } as Record<CatalogName, CatalogItem[]>;
    for (const [k, v] of Object.entries(data.catalogs as Record<string, CatalogItem[]>)) catalogs[k as CatalogName] = [...(catalogs[k as CatalogName] ?? []), ...v];
    const seq = { ...data.seq, audit: 0, ids: 0 };
    const meta: Record<string, unknown> = { companies: COMPANIES, permissions: buildPermissions(), catalogs, seq, cashOpening: { apsara: 0, ashir: 0 } };
    for (const [k, v] of Object.entries(meta)) {
      await c.query(`INSERT INTO app_meta(key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [k, JSON.stringify(v)]);
    }
    const legacy = data.legacy as { company: string; table: string; n: number; row: unknown }[];
    for (let i = 0; i < legacy.length; i += 1000) {
      const ch = legacy.slice(i, i + 1000);
      await c.query(`INSERT INTO legacy_rows (company_id, table_name, row_n, data) SELECT * FROM unnest($1::text[], $2::text[], $3::int[], $4::jsonb[])`, [
        ch.map((x) => x.company), ch.map((x) => x.table), ch.map((x) => x.n), ch.map((x) => JSON.stringify(x.row)),
      ]);
    }
    console.log(`legacy_rows: ${legacy.length}`);
    await c.query(
      `INSERT INTO audit_events (id, at, actor, company_id, module, action, folio, detail, result) VALUES ($1, to_char(now() AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI'), 'Sistema', 'sistema', 'Migración', 'Importación desde Access', '—', $2, 'Éxito') ON CONFLICT DO NOTHING`,
      [`mig-${Date.now()}`, `Archivo generado ${data.generatedAt}`],
    );
  });
  console.log("Importación completa.");
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
