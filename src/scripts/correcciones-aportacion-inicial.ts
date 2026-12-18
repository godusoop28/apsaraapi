/**
 * Corrección de datos (12/2026): aportación inicial desfasada de la fecha de apertura por una corrección de captura.
 *
 *   npx tsx src/scripts/correcciones-aportacion-inicial.ts                    (simulación: lista antes/después, no guarda)
 *   npx tsx src/scripts/correcciones-aportacion-inicial.ts --apply            (aplica en una transacción, con respaldo)
 *   npx tsx src/scripts/correcciones-aportacion-inicial.ts --rollback <run>   (restaura lo respaldado por esa corrida)
 *
 * Causa: antes de esta corrección, «Corregir captura» cambiaba la fecha de apertura sin mover la aportación inicial
 * que se había registrado con esa misma fecha. El calendario quedaba con capital base $0, una sola fila «Liquidada» y
 * sin próximo pago. Hoy el motor genera el calendario completo, pero el primer mes se prorratearía como si el dinero
 * hubiera llegado después.
 *
 * Sólo corrige casos COMPROBADOS por la bitácora: un evento «Condiciones de inversión modificadas» con
 * `startDate: "A" → "B"` cuya aportación inicial (del sistema, no migrada) sigue con fecha A, siendo B la apertura
 * vigente. Si la aportación tiene un movimiento de caja con corte cerrado, no se toca y queda listada para revisión.
 * Idempotente: una segunda corrida no encuentra casos. Cada fila modificada se respalda en correction_backup.
 */
import "./load-env";
import { randomBytes } from "node:crypto";
import { pool } from "../db";

type Row = { id: string; company_id: string; data: Record<string, unknown> };
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const rb = args.includes("--rollback") ? args[args.indexOf("--rollback") + 1] : undefined;

async function run() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(728004)");
    await c.query(`CREATE TABLE IF NOT EXISTS correction_backup (
      run_id text NOT NULL, table_name text NOT NULL, id text NOT NULL, data jsonb NOT NULL, at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (run_id, table_name, id))`);
    if (rb) {
      const r = await c.query<{ table_name: string; id: string; data: unknown }>("SELECT table_name, id, data FROM correction_backup WHERE run_id = $1", [rb]);
      if (!r.rows.length) throw new Error(`No hay respaldo para la corrida ${rb}`);
      for (const x of r.rows) await c.query(`UPDATE ${x.table_name} SET data = $2 WHERE id = $1`, [x.id, x.data]);
      await c.query("COMMIT");
      console.log(JSON.stringify({ rollback: rb, filas: r.rows.length }));
      return;
    }
    const runId = `ap-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString("hex")}`;
    const ev = await c.query<{ folio: string; company_id: string; detail: string }>(
      "SELECT folio, company_id, detail FROM audit_events WHERE action = 'Condiciones de inversión modificadas' AND detail LIKE '%startDate:%' ORDER BY ord",
    );
    const invs = new Map((await c.query<Row>("SELECT id, company_id, data FROM investments")).rows.map((r) => [`${r.company_id}|${r.data.key}`, r]));
    const movs = (await c.query<Row>("SELECT id, company_id, data FROM investment_movements WHERE data->>'type' = 'Aportación' AND data->>'status' = 'Emitido'")).rows;
    const cash = (await c.query<Row>("SELECT id, company_id, data FROM cash_movements")).rows;
    const cuts = (await c.query<Row>("SELECT id, company_id, data FROM cash_cuts")).rows;
    const out = { runId, modo: apply ? "APLICAR" : "SIMULACIÓN", corregidas: [] as object[], revision: [] as object[], revisadas: 0 };
    const done = new Set<string>();
    for (const e of ev.rows) {
      const m = /startDate: "(\d{4}-\d{2}-\d{2})" → "(\d{4}-\d{2}-\d{2})"/.exec(e.detail);
      const inv = invs.get(`${e.company_id}|${e.folio}`);
      if (!m || !inv || done.has(inv.id)) continue;
      done.add(inv.id);
      out.revisadas++;
      const [, oldStart] = m;
      const start = String(inv.data.startDate);
      const opening = movs
        .filter((x) => x.data.investmentId === inv.id)
        .sort((a, b) => String(a.data.paidAt).localeCompare(String(b.data.paidAt)) || a.id.localeCompare(b.id))[0];
      if (!opening || opening.data.legacy || /-(ia|ip|ic)-\d+$/.test(opening.id)) continue;
      if (opening.data.paidAt !== oldStart || oldStart === start) continue; // ya alineada o recibida en otra fecha real
      const cm = cash.find((x) => x.data.sourceId === opening.id);
      if (cm && cuts.some((k) => k.company_id === inv.company_id && k.data.status === "Cerrado" && (k.data.date === cm.data.date || k.data.date === start))) {
        out.revision.push({ inversion: inv.data.key, motivo: "aportación en caja con corte cerrado" });
        continue;
      }
      out.corregidas.push({ inversion: inv.data.key, aportacion: opening.data.folio, antes: oldStart, despues: start });
      if (!apply) continue;
      const upd = async (table: string, r: Row, data: Record<string, unknown>) => {
        await c.query("INSERT INTO correction_backup (run_id, table_name, id, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [runId, table, r.id, r.data]);
        await c.query(`UPDATE ${table} SET data = $2 WHERE id = $1`, [r.id, data]);
      };
      await upd("investment_movements", opening, { ...opening.data, paidAt: start, notes: `${opening.data.notes ?? ""} · Fecha alineada con la apertura corregida (${oldStart} → ${start})`.trim() });
      if (cm) await upd("cash_movements", cm, { ...cm.data, date: start });
    }
    await c.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify(out, null, 1));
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
