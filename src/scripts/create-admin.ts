/**
 * Crea (o restablece) un usuario administrador.
 *   ADMIN_PASSWORD=... npm run create-admin -- --username admin --name "Administrador"
 * La contraseña se toma de la variable de entorno para que no quede en el historial de la terminal.
 */
import "./load-env";
import { pool } from "../db";
import { migrate } from "../migrate";
import { hashPassword, passwordProblems } from "../security/passwords";

function arg(name: string, def?: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}

async function main() {
  const username = (arg("username", "admin") ?? "admin").toLowerCase();
  const name = arg("name", "Administrador") ?? "Administrador";
  const email = arg("email", "") ?? "";
  const password = process.env.ADMIN_PASSWORD ?? "";
  const problem = passwordProblems(password, username);
  if (problem) throw new Error(problem);
  await migrate();
  const h = await hashPassword(password);
  await pool.query(
    `INSERT INTO users (username, name, email, role, companies, consolidated_access, status, password_hash, must_change_password)
     VALUES ($1,$2,$3,'Administrador','{apsara,ashir}',true,'Activo',$4,false)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'Administrador', status = 'Activo', failed_attempts = 0, locked_until = NULL, password_changed_at = now()`,
    [username, name, email, h],
  );
  await pool.query(`DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = $1)`, [username]);
  console.log(`Administrador "${username}" listo.`);
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
