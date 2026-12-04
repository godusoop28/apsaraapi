import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL es obligatoria"),
  ALLOWED_ORIGINS: z.string().default("http://localhost:3000"),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(60),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(72).default(12),
  /** Desactiva SSL sólo para un Postgres local. */
  DATABASE_SSL: z.enum(["true", "false"]).optional(),
  /** Solicitud externa de préstamo (pendiente de confirmación del cliente). Apagada por defecto. */
  FEATURE_EXTERNAL_APPLICATIONS: z.enum(["true", "false"]).default("false"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Configuración inválida:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === "production";
export const allowedOrigins = env.ALLOWED_ORIGINS.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
/** En producción se usa el prefijo __Host- (exige Secure, Path=/ y sin Domain). */
export const SESSION_COOKIE = isProd ? "__Host-apsara_sid" : "apsara_sid";
