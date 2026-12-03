import compression from "compression";
import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { allowedOrigins } from "./env";
import { auth } from "./routes/auth";
import { state } from "./routes/state";
import { users } from "./routes/users";
import { csrf, requireAuth, requirePasswordFresh } from "./security/middleware";

export function buildApp() {
  const app = express();
  app.disable("x-powered-by");
  // Render (y el proxy del front) agregan X-Forwarded-For
  app.set("trust proxy", 2);

  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: "same-site" },
      hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
    }),
  );
  app.use(compression());
  app.use(express.json({ limit: "512kb" }));
  app.use(cookieParser());

  // CORS mínimo: sólo los orígenes del front y con credenciales
  app.use((req, res, next) => {
    const origin = req.get("origin");
    if (origin && allowedOrigins.includes(origin.replace(/\/$/, ""))) {
      res.set("Access-Control-Allow-Origin", origin);
      res.set("Access-Control-Allow-Credentials", "true");
      res.set("Vary", "Origin");
      res.set("Access-Control-Allow-Headers", "Content-Type, X-Apsara-Request");
      res.set("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  app.use("/api", rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Demasiadas solicitudes" } }));
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.use("/api", csrf);
  app.use("/api/auth", auth);
  app.use("/api/users", requireAuth, requirePasswordFresh, users);
  app.use("/api", requireAuth, requirePasswordFresh, state);

  app.use((_req, res) => res.status(404).json({ error: "No encontrado" }));
  app.use((err: Error & { type?: string; status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === "entity.too.large") return res.status(413).json({ error: "Solicitud demasiado grande" });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "JSON inválido" });
    console.error("Error no controlado:", err.message);
    res.status(500).json({ error: "Error interno del servidor" });
  });
  return app;
}
