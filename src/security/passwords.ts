import { hash, verify, Algorithm } from "@node-rs/argon2";

/** Argon2id con parámetros recomendados por OWASP (m=19 MiB, t=2, p=1). */
const OPTS = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(plain: string): Promise<string> {
  return hash(plain, OPTS);
}

export async function verifyPassword(stored: string, plain: string): Promise<boolean> {
  try {
    return await verify(stored, plain);
  } catch {
    return false;
  }
}

/** Hash ficticio para igualar el tiempo de respuesta cuando el usuario no existe. */
let dummy: Promise<string> | null = null;
export function dummyHash(): Promise<string> {
  dummy ??= hashPassword("contraseña-ficticia-para-igualar-tiempos");
  return dummy;
}

export function passwordProblems(pw: string, username?: string): string | null {
  if (typeof pw !== "string" || pw.length < 12) return "La contraseña debe tener al menos 12 caracteres.";
  if (pw.length > 128) return "La contraseña es demasiado larga.";
  if (!/[a-zA-Z]/.test(pw) || !/\d/.test(pw)) return "La contraseña debe combinar letras y números.";
  if (!/[^a-zA-Z0-9]/.test(pw) && !(/[a-z]/.test(pw) && /[A-Z]/.test(pw))) return "Incluye mayúsculas y minúsculas o un símbolo.";
  if (username && pw.toLowerCase().includes(username.toLowerCase())) return "La contraseña no puede contener el nombre de usuario.";
  return null;
}
