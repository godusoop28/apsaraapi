/**
 * Migración incremental «Correcciones del cliente» (idempotente, transaccional y reversible).
 *
 *   npx tsx src/scripts/correcciones-cliente.ts --plan plan_correcciones.json            (simulación: no guarda nada)
 *   npx tsx src/scripts/correcciones-cliente.ts --plan plan_correcciones.json --apply    (aplica y guarda respaldo)
 *   npx tsx src/scripts/correcciones-cliente.ts --rollback <run_id>                      (restaura lo modificado por esa corrida)
 *
 * Qué cambia (sólo campos dentro de data; no cambia llaves primarias, no borra registros, no toca cobros ni movimientos):
 *  1. Partidas (installments): lateRatePct = tasa moratoria de la partida en Express (DetalleDocumentos.IntMoratorio).
 *  2. Partidas con SaldoMorat > 0 en el último cobro emitido de Express: el moratorio pendiente queda registrado
 *     (lateFeeCents = lateFeePaidCents + SaldoMorat), igual que lo mostraba DetalleSaldosX. Sólo si hoy no hay
 *     moratorio registrado pendiente (no se duplica).
 *  3. Claves repetidas de personas generadas por la migración inicial: cuando un registro de Access no tenía IdEntidad
 *     su clave se formó con IdCliente/IdInversor y coincidió con la de otra persona (p. ej. AP-I0017). El registro
 *     sin entidad recibe la clave «<P>-CX####» / «<P>-IX####» y conserva la anterior en previousKey.
 *     No se fusionan ni eliminan personas.
 * Cada fila modificada se respalda en correction_backup (run_id, tabla, id, data anterior) antes del cambio.
 */
import "./load-env";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { pool } from "../db";

type Plan = { version: number; installments: Record<string, Record<string, { ratePct?: number; saldoMoratCents?: number }>> };
type Row = { id: string; company_id: string; data: Record<string, unknown> };

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const val = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const PREFIX: Record<string, string> = { apsara: "AP", ashir: "AS" };

async function ensureBackupTable(c: PoolClient) {
  await c.query(`CREATE TABLE IF NOT EXISTS correction_backup (
    run_id text NOT NULL, table_name text NOT NULL, id text NOT NULL, data jsonb NOT NULL, at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (run_id, table_name, id))`);
}

async function update(c: PoolClient, runId: string, table: string, row: Row, data: Record<string, unknown>) {
  await c.query("INSERT INTO correction_backup (run_id, table_name, id, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [runId, table, row.id, row.data]);
  await c.query(`UPDATE ${table} SET data = $2 WHERE id = $1`, [row.id, data]);
}

async function integrity(c: PoolClient) {
  const q = async (sql: string) => Number((await c.query(sql)).rows[0].n);
  return {
    partidasSinCredito: await q("SELECT count(*) n FROM installments i LEFT JOIN credits c ON c.id = i.credit_id WHERE c.id IS NULL"),
    creditosSinCliente: await q("SELECT count(*) n FROM credits c LEFT JOIN clients k ON k.id = c.client_id WHERE k.id IS NULL"),
    inversionesSinInversionista: await q("SELECT count(*) n FROM investments i LEFT JOIN investors v ON v.id = i.investor_id WHERE v.id IS NULL"),
    cobrosSinCredito: await q("SELECT count(*) n FROM collections x LEFT JOIN credits c ON c.id = x.credit_id WHERE c.id IS NULL"),
    moratorioPagadoMayorAlAsentado: await q("SELECT count(*) n FROM installments WHERE (data->>'lateFeePaidCents')::bigint > (data->>'lateFeeCents')::bigint"),
  };
}

async function run() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(728002)");
    await ensureBackupTable(c);

    const rb = val("--rollback");
    if (rb) {
      const r = await c.query<{ table_name: string; id: string; data: unknown }>("SELECT table_name, id, data FROM correction_backup WHERE run_id = $1", [rb]);
      if (!r.rows.length) throw new Error(`No hay respaldo para la corrida ${rb}`);
      for (const x of r.rows) await c.query(`UPDATE ${x.table_name} SET data = $2 WHERE id = $1`, [x.id, x.data]);
      await c.query("COMMIT");
      console.log(JSON.stringify({ rollback: rb, filasRestauradas: r.rows.length }, null, 1));
      return;
    }

    const planPath = val("--plan");
    if (!planPath) throw new Error("Falta --plan <archivo>");
    const plan = JSON.parse(readFileSync(planPath, "utf8")) as Plan;
    const apply = flag("--apply");
    const runId = `cc-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString("hex")}`;
    const before = await integrity(c);
    const out = { runId, modo: apply ? "APLICAR" : "SIMULACIÓN", tasas: 0, saldoMorat: 0, saldoMoratOmitido: 0, partidasSinCorrespondencia: 0, claves: [] as { tabla: string; id: string; antes: string; despues: string }[], ambiguas: [] as string[], integridadAntes: before, integridadDespues: before };

    // 1 y 2. Partidas
    const inst = await c.query<Row>("SELECT id, company_id, data FROM installments");
    const byLegacy = new Map<string, Row>();
    for (const r of inst.rows) if (r.data.legacyId) byLegacy.set(`${r.company_id}|${r.data.legacyId}`, r);
    for (const [cid, docs] of Object.entries(plan.installments)) {
      for (const [doc, p] of Object.entries(docs)) {
        const row = byLegacy.get(`${cid}|${doc}`);
        if (!row) {
          out.partidasSinCorrespondencia++;
          continue;
        }
        const d = { ...row.data };
        let changed = false;
        if (p.ratePct != null && d.lateRatePct !== p.ratePct) {
          d.lateRatePct = p.ratePct;
          out.tasas++;
          changed = true;
        }
        if (p.saldoMoratCents && p.saldoMoratCents > 0) {
          const fee = Number(d.lateFeeCents ?? 0);
          const paid = Number(d.lateFeePaidCents ?? 0);
          if (fee - paid <= 0) {
            d.lateFeeCents = paid + p.saldoMoratCents;
            out.saldoMorat++;
            changed = true;
          } else if (fee - paid !== p.saldoMoratCents) out.saldoMoratOmitido++; // ya hay moratorio registrado distinto: no se toca
        }
        if (changed) await update(c, runId, "installments", row, d);
      }
    }

    // 3. Claves repetidas de personas
    for (const [table, letter] of [["clients", "C"], ["investors", "I"]] as const) {
      const r = await c.query<Row & { key: string }>(`SELECT id, company_id, data, data->>'key' AS key FROM ${table}`);
      const taken = new Set(r.rows.map((x) => `${x.company_id}|${String(x.key).toUpperCase()}`));
      const groups = new Map<string, (Row & { key: string })[]>();
      for (const x of r.rows) {
        const k = `${x.company_id}|${String(x.key).toUpperCase()}`;
        groups.set(k, [...(groups.get(k) ?? []), x]);
      }
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        const noEntity = g.filter((x) => /-x\d+$/.test(x.id));
        if (noEntity.length !== g.length - 1) {
          out.ambiguas.push(`${table}: ${g.map((x) => x.id).join(", ")} (clave ${g[0].key})`);
          continue; // no se reasigna automáticamente: requiere revisión humana
        }
        for (const x of noEntity) {
          const n = x.id.match(/-x(\d+)$/)![1];
          const nk = `${PREFIX[x.company_id]}-${letter}X${n.padStart(4, "0")}`;
          if (taken.has(`${x.company_id}|${nk}`) || x.data.previousKey) continue;
          taken.add(`${x.company_id}|${nk}`);
          out.claves.push({ tabla: table, id: x.id, antes: x.key, despues: nk });
          await update(c, runId, table, x, { ...x.data, key: nk, previousKey: x.key });
        }
      }
    }

    out.integridadDespues = await integrity(c);
    if (apply) {
      await c.query(
        "INSERT INTO audit_events (id, at, actor, company_id, module, action, folio, detail, result) VALUES ($1, to_char(now() AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI'), 'Migración', 'sistema', 'Migración', 'Corrección incremental aplicada', $2, $3, 'Éxito')",
        [`mig-${runId}`, runId, `tasas ${out.tasas} · saldoMorat ${out.saldoMorat} · claves ${out.claves.length}`],
      );
      await c.query("COMMIT");
    } else await c.query("ROLLBACK");
    console.log(JSON.stringify(out, null, 1));
    if (apply) console.log(`\nAplicado. Reinicia la API para recargar el estado. Reversión: npx tsx src/scripts/correcciones-cliente.ts --rollback ${runId}`);
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}

run().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
