import { Pool, type PoolClient } from "pg";
import { env } from "./env";

const local = /@(localhost|127\.0\.0\.1)[:/]/.test(env.DATABASE_URL);
const ssl = env.DATABASE_SSL === "false" || (local && env.DATABASE_SSL !== "true") ? false : { rejectUnauthorized: false };
// Render cifra la conexión con TLS; su certificado no se valida contra una CA pública desde fuera de su red.

export const pool = new Pool({ connectionString: env.DATABASE_URL, ssl, max: 5, idleTimeoutMillis: 30_000 });

pool.on("error", (err) => console.error("Error en el pool de Postgres:", err.message));

export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
