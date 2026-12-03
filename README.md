# apsaraapi — API y base de datos de Apsara / Ashir

API REST (Node 20 + Express 5 + TypeScript) sobre PostgreSQL, con los datos migrados de los sistemas Access de **APSARA** y **ASHIR**. El front es Next.js ([apsaraweb](https://github.com/godusoop28/apsaraweb)).

## Arquitectura
- **Reglas de negocio compartidas** (`src/domain`): las mismas funciones del front (`actions`, `selectors`, `schedule`) se ejecutan en el servidor, que es la **fuente de verdad**. El front responde de inmediato y el servidor valida, calcula y persiste. `npm run sync-domain` copia los cambios desde el front.
- **Base de datos**: una tabla por entidad (`clients`, `credits`, `installments`, `collections`, `investors`, `investments`, `investment_movements`, `guarantees`, `banks`, `accounts`, `cash_movements`, `cash_cuts`, `documents`…) con el registro completo en `data jsonb` y columnas tipadas derivadas (llaves foráneas, importes, fechas) para integridad y consultas SQL. `legacy_rows` guarda una copia fiel de todas las tablas de Access. `app_meta` guarda empresas, catálogos, permisos y folios.
- **Folios**: continúan la numeración de Access (`AP-CB-319`, `AS-MI-181`…).

## Seguridad
- Contraseñas con **Argon2id** (parámetros OWASP); política de 12+ caracteres.
- **Sesiones opacas** (token aleatorio de 256 bits en cookie `__Host-` httpOnly, Secure, SameSite=Strict); en la BD sólo se guarda su SHA-256. Expiración por inactividad (60 min) y absoluta (12 h); revocación al cambiar contraseña, rol o suspender.
- **Bloqueo de cuenta** tras 5 intentos fallidos (15 min) + límite de peticiones por IP; tiempos de respuesta iguales para usuarios inexistentes.
- **CSRF**: encabezado `X-Apsara-Request` obligatorio + validación de `Origin`.
- **Autorización**: rol × módulo × acción (matriz de permisos) y acceso por empresa; el servidor recorta los datos a las empresas del usuario y rechaza referencias a registros de otra empresa.
- **Validación** estricta con zod de cada operación (lista blanca), saneamiento de claves peligrosas, límite de tamaño de peticiones, Helmet (HSTS, CSP), bitácora de auditoría con usuario e IP.
- Los datos reales y las credenciales **nunca** se suben al repositorio (`.gitignore`).

## Endpoints
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/health` | Salud |
| POST | `/api/auth/login` · `/logout` · `/change-password` | Sesión |
| GET | `/api/auth/me` | Usuario actual |
| GET | `/api/state` | Estado visible para el usuario |
| POST | `/api/actions/:nombre` | Operación (`registerCollection`, `addCredit`, `registerInvestmentMovement`, `saveCashCut`…) |
| GET | `/api/audit` | Bitácora paginada |
| GET | `/api/legacy/tables`, `/api/legacy/:empresa/:tabla` | Copia fiel de Access |
| GET/POST/PATCH | `/api/users`, `/api/users/:id/reset-password` | Administración de usuarios (sólo admin) |

## Uso local
```bash
cp .env.example .env          # DATABASE_URL de Postgres
npm install
npm run dev                   # http://localhost:4000
```

## Migración desde Access (Windows)
```bash
pip install pyodbc
python tools/migrate_access.py --apsara APSARA.mdb --ashir ASHIR.mdb --out C:\privado\migracion.json
npm run import -- C:\privado\migracion.json        # --force para reemplazar
ADMIN_PASSWORD=... npm run create-admin -- --username admin --name "Administrador"
```
No se migran contraseñas de Access (tabla Personal) ni imágenes OLE.

## Despliegue (Render)
Ver `render.yaml`. Build: `npm ci --include=dev && npm run build` · Start: `npm start`. Variables: `DATABASE_URL` (interna), `NODE_ENV=production`, `ALLOWED_ORIGINS` (URL del front).
