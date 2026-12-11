/**
 * Corrección incremental de datos ya migrados — reunión del 11/12/2026 (idempotente, transaccional y reversible).
 *
 *   npx tsx src/scripts/correcciones-reunion.ts                         (simulación: no guarda nada; recomendado primero)
 *   npx tsx src/scripts/correcciones-reunion.ts --apply                 (aplica frecuencias y signo de capital)
 *   npx tsx src/scripts/correcciones-reunion.ts --apply --identidades   (además separa personas fusionadas por error)
 *   npx tsx src/scripts/correcciones-reunion.ts --rollback <run_id>     (restaura lo modificado y quita lo creado por esa corrida)
 *
 * Qué corrige (no borra registros, no cambia importes históricos, no recalcula créditos migrados):
 *  1. Frecuencias: la migración inicial convertía en «Mensual» cualquier Inversores.PagoRend desconocido (p. ej. ACTIVO).
 *     Esas inversiones pasan a «Por confirmar» con el valor original en legacyFrequency. Los valores conocidos no cambian.
 *  2. Signo del capital: partidas CAPITAL de DetallePagos con PagoSaldo negativo se importaron como «Retiro de capital»
 *     con importe negativo. Según ConSaldoCapital2 de Access un negativo es un AUMENTO: el movimiento pasa a «Aportación»
 *     con importe positivo y el original queda en legacy.pagoSaldoCents.
 *  3. Identidades (sólo con --identidades): registros de Access con el mismo IdEntidad y nombres incompatibles (p. ej.
 *     hermanos con los mismos apellidos) que la migración fusionó en una persona. Se crea una persona por registro con su
 *     nombre, RFC y CURP de Access, se le reasignan sus créditos o inversiones y ambas quedan con identityReview para que
 *     alguien verifique domicilio y contacto (esos datos venían mezclados). En la salida sólo aparecen ids y claves.
 * Cada fila modificada se respalda en correction_backup antes del cambio; las filas creadas se registran para la reversión.
 */
import "./load-env";
import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "../db";

type Row = { id: string; company_id: string; data: Record<string, unknown> };
type Legacy = Record<string, unknown>;

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const val = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const PREFIX: Record<string, string> = { apsara: "AP", ashir: "AS" };
const IDP: Record<string, string> = { apsara: "ap", ashir: "as" };
const CREATED = { __created: true };

/** Mismas equivalencias que tools/migrate_access.py (tabla Frecuencias de Access). */
const KNOWN_FREQ: Record<string, string> = { MES: "Mensual", MEN: "Mensual", MENSUAL: "Mensual", BIM: "Bimestral", TRIM: "Trimestral", QTM: "Personalizada", SEM: "Semestral", ANUAL: "Anual", VENC: "Al vencimiento", UNICA: "Al vencimiento" };

const str = (v: unknown) => (v == null ? "" : String(v).trim());
function normName(v: unknown): Set<string> {
  const t = str(v).toUpperCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Z ]/g, " ");
  return new Set(t.split(/\s+/).filter((w) => w.length > 1));
}
function namesCompatible(a: unknown, b: unknown): boolean {
  const A = normName(a);
  const B = normName(b);
  if (!A.size || !B.size) return true;
  const sub = (x: Set<string>, y: Set<string>) => [...x].every((w) => y.has(w));
  return sub(A, B) || sub(B, A);
}

async function ensureBackupTable(c: PoolClient) {
  await c.query(`CREATE TABLE IF NOT EXISTS correction_backup (
    run_id text NOT NULL, table_name text NOT NULL, id text NOT NULL, data jsonb NOT NULL, at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (run_id, table_name, id))`);
}

async function update(c: PoolClient, runId: string, table: string, row: Row, data: Record<string, unknown>) {
  await c.query("INSERT INTO correction_backup (run_id, table_name, id, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [runId, table, row.id, row.data]);
  await c.query(`UPDATE ${table} SET data = $2 WHERE id = $1`, [row.id, data]);
}

async function create(c: PoolClient, runId: string, table: string, id: string, companyId: string, data: Record<string, unknown>) {
  await c.query("INSERT INTO correction_backup (run_id, table_name, id, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [runId, table, id, CREATED]);
  await c.query(`INSERT INTO ${table} (id, company_id, data) VALUES ($1, $2, $3)`, [id, companyId, data]);
}

async function legacyRows(c: PoolClient, table: string): Promise<{ company_id: string; data: Legacy }[]> {
  return (await c.query<{ company_id: string; data: Legacy }>("SELECT company_id, data FROM legacy_rows WHERE table_name = $1", [table])).rows;
}

async function run() {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(728003)");
    await ensureBackupTable(c);

    const rb = val("--rollback");
    if (rb) {
      const r = await c.query<{ table_name: string; id: string; data: Record<string, unknown> }>("SELECT table_name, id, data FROM correction_backup WHERE run_id = $1 ORDER BY at DESC", [rb]);
      if (!r.rows.length) throw new Error(`No hay respaldo para la corrida ${rb}`);
      // Primero se restauran las filas modificadas (devuelven sus referencias a la persona original) y al final se quitan
      // sólo las filas que creó esta corrida.
      for (const x of r.rows.filter((x) => !x.data.__created)) await c.query(`UPDATE ${x.table_name} SET data = $2 WHERE id = $1`, [x.id, x.data]);
      for (const x of r.rows.filter((x) => x.data.__created)) await c.query(`DELETE FROM ${x.table_name} WHERE id = $1`, [x.id]);
      await c.query("COMMIT");
      console.log(JSON.stringify({ rollback: rb, filas: r.rows.length }, null, 1));
      return;
    }

    const apply = flag("--apply");
    const identities = flag("--identidades");
    const runId = `cr-${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString("hex")}`;
    const out = {
      runId,
      modo: apply ? "APLICAR" : "SIMULACIÓN",
      frecuenciasPorConfirmar: [] as { inversion: string; valorAccess: string }[],
      capitalAumentos: [] as { movimiento: string; inversion: string; centavos: number }[],
      identidades: [] as { tabla: string; personaFusionada: string; registrosSeparados: string[]; nuevaPersona: string[] }[],
      identidadesOmitidas: [] as string[],
    };

    // 1. Frecuencias desconocidas convertidas en «Mensual» por la migración inicial.
    const inv = await c.query<Row>("SELECT id, company_id, data FROM investments");
    for (const r of inv.rows) {
      if (r.data.frequency !== "Mensual" || r.data.legacyFrequency) continue;
      const m = /rendimiento (.+)$/i.exec(str(r.data.investmentType));
      const raw = m ? m[1].trim().toUpperCase() : "";
      if (!raw || raw === "MENSUAL" || KNOWN_FREQ[raw]) continue;
      out.frecuenciasPorConfirmar.push({ inversion: str(r.data.key), valorAccess: raw });
      await update(c, runId, "investments", r, { ...r.data, frequency: "Por confirmar", legacyFrequency: raw });
    }

    // 2. Partidas CAPITAL con PagoSaldo negativo importadas como retiro negativo.
    const movs = await c.query<Row>("SELECT id, company_id, data FROM investment_movements WHERE data->>'type' = 'Retiro de capital' AND (data->>'amountCents')::bigint < 0");
    for (const r of movs.rows) {
      const cents = Number(r.data.amountCents);
      out.capitalAumentos.push({ movimiento: str(r.data.folio), inversion: str(r.data.investmentId), centavos: -cents });
      await update(c, runId, "investment_movements", r, {
        ...r.data,
        type: "Aportación",
        amountCents: -cents,
        notes: `Incremento de capital${r.data.notes ? ` · ${str(r.data.notes).replace(/^Pago de capital\.?\s*/, "")}` : ""}`,
        legacy: { table: "DetallePagos", idPago: str(r.data.legacyId), pagoSaldoCents: cents, evidence: "ConSaldoCapital2" },
      });
    }

    // 3. Identidades fusionadas por IdEntidad compartido con nombres incompatibles.
    if (identities) {
      const ents = new Map((await legacyRows(c, "Entidades")).map((x) => [`${x.company_id}|${x.data.IdEntidad}`, x.data.Nombre]));
      for (const [table, src, idcol, kind, letter, owned, fk] of [
        ["clients", "Clientes", "IdCliente", "cl", "C", "credits", "clientId"],
        ["investors", "Inversores", "IdInversor", "iv", "I", "investments", "investorId"],
      ] as const) {
        const rows = await legacyRows(c, src);
        const groups = new Map<string, Legacy[]>();
        for (const x of rows) if (x.data.IdEntidad) groups.set(`${x.company_id}|${x.data.IdEntidad}`, [...(groups.get(`${x.company_id}|${x.data.IdEntidad}`) ?? []), { ...x.data, __cid: x.company_id }]);
        for (const [gk, lst] of groups) {
          if (lst.length < 2) continue;
          const anchor = ents.get(gk) ?? lst[0].Nombre;
          const split = lst.filter((x) => !namesCompatible(x.Nombre || anchor, anchor));
          if (!split.length) continue;
          const cid = String(lst[0].__cid);
          const ent = Number(lst[0].IdEntidad);
          const mergedId = `${IDP[cid]}-${kind}-${ent}`;
          const merged = (await c.query<Row>(`SELECT id, company_id, data FROM ${table} WHERE id = $1`, [mergedId])).rows[0];
          if (!merged || merged.data.identityReview) {
            out.identidadesOmitidas.push(`${table}: ${mergedId} (${merged ? "ya revisada" : "no existe"})`);
            continue;
          }
          const keep = lst.find((x) => !split.includes(x));
          const review = `IdEntidad ${ent} compartido en Access por registros de nombre distinto: se separaron. Verificar domicilio, contacto y beneficiarios (venían mezclados).`;
          const item = { tabla: table, personaFusionada: str(merged.data.key), registrosSeparados: [] as string[], nuevaPersona: [] as string[] };
          for (const x of split) {
            const rid = Number(x[idcol]);
            const newId = `${IDP[cid]}-${kind}-x${rid}`;
            if ((await c.query(`SELECT 1 FROM ${table} WHERE id = $1`, [newId])).rowCount) {
              out.identidadesOmitidas.push(`${table}: ${newId} ya existe`);
              continue;
            }
            const key = `${PREFIX[cid]}-${letter}${String(ent).padStart(4, "0")}-R${rid}`;
            // Sólo datos del propio registro de Access; domicilio y contacto quedan vacíos para no usar los de otra persona.
            await create(c, runId, table, newId, cid, {
              id: newId, companyId: cid, legacyId: `${ent}/${rid}`, key, name: str(x.Nombre), rfc: str(x.RFC), curp: str(x.CURP),
              personType: merged.data.personType, contact: {}, address: {}, documents: [], ...(table === "investors" ? { beneficiaries: [] } : { references: [] }),
              notes: "", createdAt: merged.data.createdAt, identityReview: review,
            });
            const children = await c.query<Row>(`SELECT id, company_id, data FROM ${owned} WHERE data->>'${fk}' = $1 AND data->>'legacyId' = $2`, [mergedId, String(rid)]);
            for (const ch of children.rows) await update(c, runId, owned, ch, { ...ch.data, [fk]: newId });
            item.registrosSeparados.push(`${src} ${rid}`);
            item.nuevaPersona.push(key);
          }
          if (item.nuevaPersona.length) {
            await update(c, runId, table, merged, { ...merged.data, ...(keep ? { name: str(keep.Nombre) || merged.data.name, rfc: str(keep.RFC) || merged.data.rfc, curp: str(keep.CURP) || merged.data.curp } : {}), identityReview: review });
            out.identidades.push(item);
          }
        }
      }
    }

    if (apply) {
      await c.query(
        "INSERT INTO audit_events (id, at, actor, company_id, module, action, folio, detail, result) VALUES ($1, to_char(now() AT TIME ZONE 'America/Mexico_City','YYYY-MM-DD HH24:MI'), 'Migración', 'sistema', 'Migración', 'Corrección de la reunión aplicada', $2, $3, 'Éxito')",
        [`mig-${runId}`, runId, `frecuencias ${out.frecuenciasPorConfirmar.length} · aumentos de capital ${out.capitalAumentos.length} · identidades ${out.identidades.length}`],
      );
      await c.query("COMMIT");
    } else await c.query("ROLLBACK");
    console.log(JSON.stringify(out, null, 1));
    if (apply) console.log(`\nAplicado. Reinicia la API para recargar el estado. Reversión: npx tsx src/scripts/correcciones-reunion.ts --rollback ${runId}`);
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
