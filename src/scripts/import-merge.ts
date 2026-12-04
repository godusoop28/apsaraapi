/**
 * Migración INCREMENTAL y NO DESTRUCTIVA desde Access (re-ejecutable).
 *
 *   npm run import:merge -- RUTA\salida.json                 → simulación (dry-run): no escribe nada
 *   npm run import:merge -- RUTA\salida.json --report r.json → además guarda el informe de diferencias
 *   npm run import:merge -- RUTA\salida.json --apply         → inserta SÓLO registros nuevos
 *   ... --apply --fill expense,ledger                         → además completa campos que falten (sin sobrescribir)
 *
 * Reglas:
 *  - Nunca borra registros ni trunca tablas.
 *  - Nunca sobrescribe un registro existente: los registros que cambiaron en Access se REPORTAN para revisión.
 *  - --fill sólo agrega una propiedad cuando el registro guardado no la tiene (p. ej. metadatos de gasto).
 *  - Las secuencias de folios sólo avanzan (máximo entre la base y Access).
 *  - Recomendación: respaldar la base antes de --apply y ejecutar primero en un entorno de prueba.
 *
 * El informe incluye conteos e importes por empresa (Access vs base) para la auditoría de migración.
 * No imprime datos personales: sólo identificadores internos y totales.
 */
import "./load-env";
import { readFileSync, writeFileSync } from "node:fs";
import { pool, tx } from "../db";
import { migrate } from "../migrate";
import { upsertEntities } from "../state/repo";
import { TABLES, type EntityKey } from "../state/tables";

type Item = { id: string; companyId: "apsara" | "ashir"; [k: string]: unknown };

const AMOUNT_FIELDS: Partial<Record<EntityKey, string[]>> = {
  credits: ["principalCents"],
  installments: ["originalCents", "paidCents"],
  investments: ["principalCents"],
  investmentMovements: ["amountCents"],
  ledgerMovements: ["amountCents"],
  guarantees: ["valueCents"],
};

const FILLABLE: Record<string, { key: EntityKey; field: string }> = {
  expense: { key: "installments", field: "expense" },
  extras: { key: "collections", field: "extras" },
};

/** Comparación estable (ignora el orden de claves). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const file = process.argv[2];
  if (!file || file.startsWith("--")) throw new Error("Indica el archivo JSON generado por tools/migrate_access.py");
  const apply = process.argv.includes("--apply");
  const fill = (arg("--fill") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const reportPath = arg("--report");
  for (const f of fill) if (!FILLABLE[f]) throw new Error(`--fill admite: ${Object.keys(FILLABLE).join(", ")}`);

  const data = JSON.parse(readFileSync(file, "utf8")) as { generatedAt: string; entities: Record<string, Item[]>; seq: Record<string, Record<string, number>> };
  await migrate();

  const report: Record<string, unknown> = { generatedAt: data.generatedAt, mode: apply ? "apply" : "dry-run", fill, tables: {} as Record<string, unknown> };
  const plan: { key: EntityKey; inserts: Item[]; fills: Item[] }[] = [];

  for (const t of TABLES) {
    const incoming = (data.entities[t.key] ?? []) as Item[];
    const r = await pool.query<{ id: string; data: Item }>(`SELECT id, data FROM ${t.table}`);
    const current = new Map(r.rows.map((x) => [x.id, x.data]));
    const inserts: Item[] = [];
    const changed: string[] = [];
    const fills: Item[] = [];
    let same = 0;
    for (const it of incoming) {
      const cur = current.get(it.id);
      if (!cur) {
        inserts.push(it);
        continue;
      }
      if (stable(cur) === stable(it)) {
        same++;
        continue;
      }
      changed.push(it.id);
      for (const f of fill) {
        const spec = FILLABLE[f];
        if (spec.key !== t.key) continue;
        if (f === "extras") {
          // Cargos sueltos (IdDocumento = 0): antes quedaban como partidas huérfanas del cobro. Se mueven a "extras"
          // sólo si el cobro guardado no tiene extras y sus demás partidas son idénticas a las de Access.
          const curAlloc = ((cur.allocations as { installmentId: string }[]) ?? []).filter((a) => !a.installmentId.endsWith("-dd-0"));
          const curExtras = (cur.extras as unknown[]) ?? [];
          const incExtras = (it.extras as unknown[]) ?? [];
          if (!curExtras.length && incExtras.length && stable(curAlloc) === stable(it.allocations)) fills.push({ ...cur, allocations: it.allocations, extras: it.extras, movementType: it.movementType });
          continue;
        }
        const has = cur[spec.field];
        const empty = has === undefined || has === null || (Array.isArray(has) && has.length === 0);
        if (empty && it[spec.field] !== undefined && !(Array.isArray(it[spec.field]) && (it[spec.field] as unknown[]).length === 0)) fills.push({ ...cur, [spec.field]: it[spec.field] });
      }
    }
    const incomingIds = new Set(incoming.map((x) => x.id));
    const onlyInDb = [...current.keys()].filter((id) => !incomingIds.has(id));
    const totals: Record<string, Record<string, { access: number; base: number }>> = {};
    for (const cid of ["apsara", "ashir"] as const) {
      totals[cid] = { registros: { access: incoming.filter((x) => x.companyId === cid).length, base: r.rows.filter((x) => x.data.companyId === cid).length } };
      for (const f of AMOUNT_FIELDS[t.key] ?? []) {
        const sum = (xs: Item[]) => xs.filter((x) => x.companyId === cid && x.status !== "Cancelado").reduce((a, x) => a + (Number(x[f]) || 0), 0);
        totals[cid][f] = { access: sum(incoming), base: sum(r.rows.map((x) => x.data)) };
      }
    }
    (report.tables as Record<string, unknown>)[t.table] = {
      access: incoming.length,
      base: current.size,
      nuevos: inserts.length,
      sinCambios: same,
      cambiadosEnAccess: changed.length,
      soloEnBase: onlyInDb.length,
      completar: fills.length,
      totales: totals,
      muestraCambiados: changed.slice(0, 20),
      muestraSoloEnBase: onlyInDb.slice(0, 20),
    };
    plan.push({ key: t.key, inserts, fills });
    console.log(`${t.table.padEnd(24)} access=${incoming.length} base=${current.size} nuevos=${inserts.length} cambiados=${changed.length} soloBase=${onlyInDb.length} completar=${fills.length}`);
  }

  if (reportPath) {
    writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf8");
    console.log(`Informe: ${reportPath}`);
  }
  if (!apply) {
    console.log("Simulación terminada: no se escribió nada. Usa --apply para insertar los registros nuevos.");
    return;
  }

  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(728002)");
    // Orden de TABLES = orden de dependencias (las llaves foráneas son diferibles).
    for (const p of plan) {
      if (p.inserts.length) await upsertEntities(c, p.key, p.inserts);
      if (p.fills.length) await upsertEntities(c, p.key, p.fills);
    }
    const cur = await c.query<{ value: Record<string, Record<string, number>> }>("SELECT value FROM app_meta WHERE key = 'seq'");
    const seq = cur.rows[0]?.value ?? {};
    for (const [cid, s] of Object.entries(data.seq ?? {})) {
      seq[cid] ??= {};
      for (const [k, n] of Object.entries(s)) seq[cid][k] = Math.max(Number(seq[cid][k] ?? 0), Number(n) || 0);
    }
    await c.query(`INSERT INTO app_meta(key, value) VALUES ('seq', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(seq)]);
    const n = plan.reduce((a, p) => a + p.inserts.length, 0);
    const f = plan.reduce((a, p) => a + p.fills.length, 0);
    await c.query(
      `INSERT INTO audit_events (id, at, actor, company_id, module, action, folio, detail, result) VALUES ($1, to_char(now() AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI'), 'Sistema', 'sistema', 'Migración', 'Migración incremental desde Access', '—', $2, 'Éxito')`,
      [`mig-inc-${Date.now()}`, `Archivo ${data.generatedAt} · ${n} registros nuevos · ${f} campos completados`],
    );
  });
  console.log("Migración incremental aplicada. Reinicia la API para recargar el estado en memoria.");
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
