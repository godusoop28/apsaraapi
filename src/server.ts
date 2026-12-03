import "./scripts/load-env";
import { env } from "./env";
import { buildApp } from "./app";
import { migrate } from "./migrate";
import { getState } from "./state/engine";

async function main() {
  await migrate();
  await getState(); // precarga el estado en memoria
  const app = buildApp();
  const server = app.listen(env.PORT, () => console.log(`API Apsara escuchando en el puerto ${env.PORT} (${env.NODE_ENV})`));
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((e) => {
  console.error("No se pudo iniciar la API:", e);
  process.exit(1);
});
