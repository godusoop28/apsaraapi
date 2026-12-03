import "./load-env";
import { pool } from "../db";
import { migrate } from "../migrate";

migrate()
  .then(() => console.log("Esquema al día"))
  .finally(() => pool.end());
