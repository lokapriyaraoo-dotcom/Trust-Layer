# Trust Layer API

Node.js 20+, Express and PostgreSQL REST API for Trust Layer.

## Included
- Email/password accounts with bcrypt hashing and signed JWTs.
- Customer/professional roles; administrator privilege is granted only out-of-band by a database owner.
- Public professional search and profiles.
- Professional self-service profile creation/update.
- Customer ratings/reviews (one review per customer per professional).
- Admin verification queue and approve/reject/unverify endpoint.
- Validation, auth/review rate limits, Helmet, CORS allowlist and parameterized SQL.

## Run locally with Docker
1. Install Docker Compose.
2. From this directory export a strong secret: `export JWT_SECRET="$(openssl rand -hex 32)"`.
3. Set `export CORS_ORIGINS="http://localhost:3000"` to the exact frontend origin(s).
4. Run `docker compose up --build`.
5. Check `http://localhost:4000/health`.

PostgreSQL data persists in the `trustlayer_pgdata` volume. The example compose database credentials are for local development; replace them before deploying.

## Run without Docker
Use PostgreSQL 14+ and Node.js 20+. Copy `.env.example` to `.env`, set DATABASE_URL and a random JWT_SECRET (32+ chars), then run `npm install`, `npm run db:migrate`, and `npm start`.

## Admin bootstrap
Public registration cannot create admin accounts. After registering your own account, promote it using a trusted database-owner connection:

`UPDATE users SET role='admin' WHERE email='admin@example.com';`

Do not expose database credentials or JWT secrets to the client. Do not grant admin access based only on an unverified email address.

## API routes
Protected endpoints require `Authorization: Bearer <token>`.

| Method | Path | Access |
|---|---|---|
| GET | `/health` | Public health check |
| POST | `/api/auth/register` | Public registration |
| POST | `/api/auth/login` | Public login |
| GET | `/api/auth/me` | Signed-in |
| GET | `/api/professionals` | Public search |
| GET | `/api/professionals/:id` | Public profile and reviews |
| GET | `/api/professionals/me` | Professional |\n| POST | `/api/professionals/me` | Professional |
| POST | `/api/professionals/:id/reviews` | Customer |
| GET | `/api/admin/professionals/pending` | Admin |
| PATCH | `/api/admin/professionals/:id/verification` | Admin |\n| POST | `/api/bookings` | Customer |\n| GET | `/api/bookings` | Signed-in customer or professional |\n| PATCH | `/api/bookings/:id/status` | Booking owner with role-checked transitions |

Search supports `q`, `category`, `location`, `verified=true`, `limit` (1–100), and `offset`.\n\nBooking requests require a future ISO-8601 date/time and are rate-limited. Customers can cancel their own requested or accepted bookings. The assigned professional can accept/reject requested bookings and mark accepted bookings completed. Every transition is checked against ownership and current status.

A newly created professional profile is pending. Only an admin can mark it verified. Verification is an administrative record, not a guarantee of service quality.

## Production checklist
- Use managed PostgreSQL with backups and TLS.\n- Add `https://appassets.androidplatform.net` and the exact production web origin to `CORS_ORIGINS` for Android WebView and web clients. The Android client uses WebViewAssetLoader's HTTPS origin; do not enable file-URL universal access or broad wildcard CORS.
- Use strong unique secrets and exact HTTPS CORS origins.
- Configure HTTPS, trusted proxy settings, monitoring and backups.
- Add email verification, password reset, account deletion and privacy/retention policies before public launch.
- Define a documented evidence-review process before representing verification as identity assurance.
- Do not store identity documents until encrypted private storage, access controls and retention rules exist.
- Connect the frontend using a configurable HTTPS API base URL. Never place secrets in browser or Android code.

This is an initial backend foundation. It has not been deployed or penetration-tested.
