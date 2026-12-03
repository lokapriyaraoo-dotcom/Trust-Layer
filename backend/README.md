# Trust Layer API

Node.js 20+, Express and PostgreSQL REST API for Trust Layer.

## Included
- Email/password accounts with bcrypt hashing and signed JWTs.
- Customer/professional roles and an environment-configured admin role.
- Public professional search and profiles.
- Professional self-service profile creation/update.
- Customer ratings/reviews (one review per customer per professional).
- Admin verification queue and approve/reject/unverify endpoint.
- Validation, auth/review rate limits, Helmet, CORS allowlist and parameterized SQL.

## Run locally with Docker
1. Install Docker Compose.
2. From this directory export a strong secret: `export JWT_SECRET="$(openssl rand -hex 32)"`.
3. Set `export ADMIN_EMAILS="you@example.com"` and `export CORS_ORIGINS="http://localhost:3000"`.
4. Run `docker compose up --build`.
5. Check `http://localhost:4000/health`.

PostgreSQL data persists in the `trustlayer_pgdata` volume.

## Run without Docker
Use PostgreSQL 14+ and Node.js 20+. Copy `.env.example` to `.env`, set DATABASE_URL and a random JWT_SECRET (32+ chars), then run `npm install`, `npm run db:migrate`, and `npm start`.

## Admin bootstrap
Set `ADMIN_EMAILS` to trusted email addresses before they register. Matching registrations are granted admin access. To promote an existing account, execute directly in the database:
`UPDATE users SET role='admin' WHERE email='admin@example.com';`
Never expose ADMIN_EMAILS, database credentials or JWT secrets to the client.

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
| POST | `/api/professionals/me` | Professional |
| POST | `/api/professionals/:id/reviews` | Customer |
| GET | `/api/admin/professionals/pending` | Admin |
| PATCH | `/api/admin/professionals/:id/verification` | Admin |

Search supports `q`, `category`, `location`, `verified=true`, `limit` (1–100), and `offset`.

A newly created professional profile is pending. Only an admin can mark it verified. Verification is an administrative record, not a guarantee of service quality.

## Production checklist
- Use managed PostgreSQL with backups and TLS.
- Use strong unique secrets and exact HTTPS CORS origins.
- Configure HTTPS, trusted proxy settings, monitoring and backups.
- Add email verification, password reset, account deletion and privacy/retention policies before public launch.
- Define a documented evidence-review process before representing verification as identity assurance.
- Do not store identity documents until encrypted private storage, access controls and retention rules exist.
- Connect the frontend using a configurable HTTPS API base URL. Never place secrets in browser or Android code.

This is an initial backend foundation. It has not been deployed or penetration-tested.
