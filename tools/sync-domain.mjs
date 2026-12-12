// Copia las reglas de negocio compartidas desde el front (../apsaraweb o ../apsara) a src/domain.
import { copyFileSync, existsSync } from "node:fs";
const front = ["../apsara/src/lib", "../apsaraweb/src/lib"].find((p) => existsSync(p));
if (!front) throw new Error("No se encontró el repositorio del front junto a este.");
for (const f of ["types", "actions", "format", "schedule", "selectors", "config", "finance", "recon", "templates", "money", "officialdocs", "amount-words"]) copyFileSync(`${front}/${f}.ts`, `src/domain/${f}.ts`);
console.log("Dominio sincronizado desde", front);
