require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const { rateLimit } = require('express-rate-limit');
const { z } = require('zod');

for (const key of ['DATABASE_URL', 'JWT_SECRET']) {
  if (!process.env[key]) throw new Error(key + ' environment variable is required');
}
if (process.env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000
});
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);
app.use(helmet());
const origins = (process.env.CORS_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean);
app.use(cors({
  origin(origin, cb) {
    if (!origin || origins.includes(origin)) return cb(null, true);
    cb(new Error('Origin is not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '32kb' }));

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false });
const reviewLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });
const bookingLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false });
const emailSchema = z.string().trim().email().max(254).transform(v => v.toLowerCase());
const registerSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: emailSchema,
  password: z.string().min(12).max(128),
  role: z.enum(['customer', 'professional']).default('customer')
});
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) });
const profileSchema = z.object({
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(80),
  phone: z.string().trim().min(7).max(24),
  area: z.string().trim().min(2).max(120),
  city: z.string().trim().max(120).optional().default(''),
  state: z.string().trim().max(120).optional().default(''),
  services: z.string().trim().max(2000).optional().default(''),
  notes: z.string().trim().max(1000).optional().default('')
});
const reviewSchema = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(1200).optional().default('') });
const verificationSchema = z.object({ status: z.enum(['verified', 'rejected', 'unverified']), notes: z.string().trim().max(1000).optional().default('') });
const bookingSchema = z.object({ professionalId: z.string().uuid(), service: z.string().trim().min(3).max(500), requestedAt: z.string().datetime(), customerNote: z.string().trim().max(1000).optional().default('') });
const bookingStatusSchema = z.object({ status: z.enum(['accepted','rejected','cancelled','completed']) });

function parse(schema, body) {
  const result = schema.safeParse(body);
  if (!result.success) {
    const err = new Error('Invalid request data');
    err.status = 400;
    err.details = result.error.flatten();
    throw err;
  }
  return result.data;
}
function tokenFor(user) {
  return jwt.sign({ sub: user.id, role: user.role, email: user.email }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '12h',
    issuer: 'trust-layer-api',
    audience: 'trust-layer-app'
  });
}
function publicUser(row) {
  return { id: row.id, fullName: row.full_name, email: row.email, role: row.role, createdAt: row.created_at };
}
function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    req.auth = jwt.verify(token, process.env.JWT_SECRET, { issuer: 'trust-layer-api', audience: 'trust-layer-app' });
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}
function requireRole(...roles) {
  return (req, res, next) => req.auth && roles.includes(req.auth.role)
    ? next()
    : res.status(403).json({ error: 'Insufficient permissions' });
}

app.get('/health', (req, res) => res.json({ status: 'ok', service: 'trust-layer-api' }));
app.get('/api', (req, res) => res.json({ name: 'Trust Layer API', version: '1.0.0' }));

app.post('/api/auth/register', authLimiter, asyncRoute(async (req, res) => {
  const input = parse(registerSchema, req.body);
  // Public registration can never grant administrator privileges. Promote admins out-of-band via SQL.
  const role = input.role;
  const hash = await bcrypt.hash(input.password, 12);
  const result = await pool.query(
    'INSERT INTO users(full_name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING *',
    [input.fullName, input.email, hash, role]
  );
  const user = result.rows[0];
  res.status(201).json({ user: publicUser(user), token: tokenFor(user) });
}));

app.post('/api/auth/login', authLimiter, asyncRoute(async (req, res) => {
  const input = parse(loginSchema, req.body);
  const result = await pool.query('SELECT * FROM users WHERE email=$1', [input.email]);
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(input.password, user.password_hash))) {
    return res.status(401).json({ error: 'Email or password is incorrect' });
  }
  res.json({ user: publicUser(user), token: tokenFor(user) });
}));

app.get('/api/auth/me', requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query('SELECT * FROM users WHERE id=$1', [req.auth.sub]);
  if (!result.rows[0]) return res.status(401).json({ error: 'Account no longer exists' });
  res.json({ user: publicUser(result.rows[0]) });
}));

app.get('/api/professionals', asyncRoute(async (req, res) => {
  const where = [];
  const values = [];
  const bind = value => { values.push(value); return '$' + values.length; };
  if (req.query.category) where.push('p.category ILIKE ' + bind('%' + String(req.query.category).slice(0, 80) + '%'));
  if (req.query.location) {
    const term = '%' + String(req.query.location).slice(0, 120) + '%';
    const a = bind(term), b = bind(term), c = bind(term);
    where.push('(p.area ILIKE ' + a + ' OR p.city ILIKE ' + b + ' OR p.state ILIKE ' + c + ')');
  }
  if (req.query.verified === 'true') where.push("p.verification_status='verified'");
  if (req.query.q) {
    const term = '%' + String(req.query.q).slice(0, 120) + '%';
    const a = bind(term), b = bind(term), c = bind(term);
    where.push('(p.name ILIKE ' + a + ' OR p.services ILIKE ' + b + ' OR p.category ILIKE ' + c + ')');
  }
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 100);
  const offset = Math.max(Number.parseInt(req.query.offset, 10) || 0, 0);
  const limitParam = bind(limit), offsetParam = bind(offset);
  const sql = `SELECT p.id,p.name,p.category,p.phone,p.area,p.city,p.state,p.services,p.notes,
    p.verification_status,p.verified_at,p.created_at,
    COALESCE(AVG(r.rating),0)::numeric(2,1) AS rating, COUNT(r.id)::int AS review_count
    FROM professionals p LEFT JOIN reviews r ON r.professional_id=p.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    GROUP BY p.id ORDER BY (p.verification_status='verified') DESC,rating DESC,p.created_at DESC
    LIMIT ${limitParam} OFFSET ${offsetParam}`;
  const result = await pool.query(sql, values);
  res.json({ professionals: result.rows, pagination: { limit, offset } });
}));

app.get('/api/professionals/:id', asyncRoute(async (req, res) => {
  const result = await pool.query(`SELECT p.id,p.name,p.category,p.phone,p.area,p.city,p.state,p.services,p.notes,
    p.verification_status,p.verified_at,p.created_at,
    COALESCE(AVG(r.rating),0)::numeric(2,1) AS rating,COUNT(r.id)::int AS review_count
    FROM professionals p LEFT JOIN reviews r ON r.professional_id=p.id WHERE p.id=$1 GROUP BY p.id`, [req.params.id]);
  if (!result.rows[0]) return res.status(404).json({ error: 'Professional not found' });
  const reviews = await pool.query(`SELECT r.id,r.rating,r.comment,r.created_at,u.full_name AS author_name
    FROM reviews r JOIN users u ON u.id=r.author_id WHERE r.professional_id=$1 ORDER BY r.created_at DESC LIMIT 50`, [req.params.id]);
  res.json({ professional: result.rows[0], reviews: reviews.rows });
}));

app.get('/api/professionals/me', requireAuth, requireRole('professional'), asyncRoute(async (req, res) => {
  const result = await pool.query('SELECT * FROM professionals WHERE user_id=$1', [req.auth.sub]);
  res.json({ professional: result.rows[0] || null });
}));

app.post('/api/professionals/me', requireAuth, requireRole('professional'), asyncRoute(async (req, res) => {
  const input = parse(profileSchema, req.body);
  const result = await pool.query(`INSERT INTO professionals(user_id,name,category,phone,area,city,state,services,notes)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
    ON CONFLICT(user_id) DO UPDATE SET name=EXCLUDED.name,category=EXCLUDED.category,phone=EXCLUDED.phone,
    area=EXCLUDED.area,city=EXCLUDED.city,state=EXCLUDED.state,services=EXCLUDED.services,notes=EXCLUDED.notes,
    verification_status='pending',verified_at=NULL,verified_by=NULL,updated_at=NOW()
    RETURNING *`, [req.auth.sub,input.name,input.category,input.phone,input.area,input.city,input.state,input.services,input.notes]);
  res.json({ professional: result.rows[0] });
}));

app.post('/api/professionals/:id/reviews', requireAuth, requireRole('customer'), reviewLimiter, asyncRoute(async (req, res) => {
  const input = parse(reviewSchema, req.body);
  const profile = await pool.query('SELECT id,user_id FROM professionals WHERE id=$1', [req.params.id]);
  if (!profile.rows[0]) return res.status(404).json({ error: 'Professional not found' });
  if (profile.rows[0].user_id === req.auth.sub) return res.status(403).json({ error: 'You cannot review your own profile' });
  const result = await pool.query(`INSERT INTO reviews(professional_id,author_id,rating,comment)
    VALUES($1,$2,$3,$4) ON CONFLICT(professional_id,author_id)
    DO UPDATE SET rating=EXCLUDED.rating,comment=EXCLUDED.comment,updated_at=NOW() RETURNING *`,
    [req.params.id,req.auth.sub,input.rating,input.comment]);
  res.status(201).json({ review: result.rows[0] });
}));

app.get('/api/admin/professionals/pending', requireAuth, requireRole('admin'), asyncRoute(async (req, res) => {
  const result = await pool.query(`SELECT id,name,category,phone,area,city,state,services,notes,created_at
    FROM professionals WHERE verification_status='pending' ORDER BY created_at ASC LIMIT 100`);
  res.json({ professionals: result.rows });
}));

app.patch('/api/admin/professionals/:id/verification', requireAuth, requireRole('admin'), asyncRoute(async (req, res) => {
  const input = parse(verificationSchema, req.body);
  const result = await pool.query(`UPDATE professionals SET verification_status=$1,verification_notes=$2,
    verified_at=CASE WHEN $1='verified' THEN NOW() ELSE NULL END,verified_by=$3,updated_at=NOW()
    WHERE id=$4 RETURNING id,verification_status,verification_notes,verified_at`,
    [input.status,input.notes,req.auth.sub,req.params.id]);
  if (!result.rows[0]) return res.status(404).json({ error: 'Professional not found' });
  res.json({ professional: result.rows[0] });
}));


app.post('/api/bookings', requireAuth, requireRole('customer'), bookingLimiter, asyncRoute(async (req, res) => {
  const input = parse(bookingSchema, req.body);
  const professional = await pool.query('SELECT id,user_id FROM professionals WHERE id=$1', [input.professionalId]);
  if (!professional.rows[0]) return res.status(404).json({ error: 'Professional not found' });
  if (professional.rows[0].user_id === req.auth.sub) return res.status(400).json({ error: 'You cannot book your own profile' });
  const when = new Date(input.requestedAt);
  if (when.getTime() < Date.now() - 60_000) return res.status(400).json({ error: 'Requested time must be in the future' });
  const result = await pool.query(`INSERT INTO bookings(customer_id,professional_id,service,requested_at,customer_note)
    VALUES($1,$2,$3,$4,$5) RETURNING *`,
    [req.auth.sub,input.professionalId,input.service,when,input.customerNote]);
  res.status(201).json({ booking: result.rows[0] });
}));

app.get('/api/bookings', requireAuth, asyncRoute(async (req, res) => {
  const isProfessional = req.auth.role === 'professional';
  if (!['customer','professional','admin'].includes(req.auth.role)) return res.status(403).json({ error: 'Insufficient permissions' });
  const values = [];
  let filter = '';
  if (req.auth.role === 'customer') { values.push(req.auth.sub); filter = 'WHERE b.customer_id=$1'; }
  else if (isProfessional) { values.push(req.auth.sub); filter = 'WHERE p.user_id=$1'; }
  const result = await pool.query(`SELECT b.id,b.service,b.requested_at,b.customer_note,b.status,b.created_at,
    p.id AS professional_id,p.name AS professional_name,p.category,
    u.full_name AS customer_name
    FROM bookings b JOIN professionals p ON p.id=b.professional_id
    JOIN users u ON u.id=b.customer_id ${filter}
    ORDER BY b.requested_at DESC LIMIT 100`, values);
  res.json({ bookings: result.rows });
}));

app.patch('/api/bookings/:id/status', requireAuth, asyncRoute(async (req, res) => {
  const input = parse(bookingStatusSchema, req.body);
  const booking = await pool.query(`SELECT b.*,p.user_id AS professional_user_id
    FROM bookings b JOIN professionals p ON p.id=b.professional_id WHERE b.id=$1`, [req.params.id]);
  if (!booking.rows[0]) return res.status(404).json({ error: 'Booking not found' });
  const current = booking.rows[0];
  const customerOwns = current.customer_id === req.auth.sub;
  const professionalOwns = current.professional_user_id === req.auth.sub;
  if (req.auth.role === 'customer') {
    if (!customerOwns || input.status !== 'cancelled' || !['requested','accepted'].includes(current.status))
      return res.status(403).json({ error: 'You may only cancel your own active booking' });
  } else if (req.auth.role === 'professional') {
    if (!professionalOwns || !['accepted','rejected','completed'].includes(input.status))
      return res.status(403).json({ error: 'You may only update bookings assigned to your professional profile' });
    if (input.status === 'completed' && current.status !== 'accepted')
      return res.status(409).json({ error: 'Only accepted bookings can be completed' });
    if (['accepted','rejected'].includes(input.status) && current.status !== 'requested')
      return res.status(409).json({ error: 'This booking has already been processed' });
  } else {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }
  const allowedCurrent = req.auth.role === 'customer' ? ['requested','accepted'] : (input.status === 'completed' ? ['accepted'] : ['requested']);
  const result = await pool.query(`UPDATE bookings SET status=$1,updated_at=NOW() WHERE id=$2 AND status = ANY($3::text[]) RETURNING *`, [input.status,req.params.id,allowedCurrent]);
  if (!result.rows[0]) return res.status(409).json({ error: 'Booking status changed; refresh and try again' });
  res.json({ booking: result.rows[0] });
}));

app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use((error, req, res, next) => {
  if (error.code === '23505') return res.status(409).json({ error: 'An account or record with these details already exists' });
  if (error.message === 'Origin is not allowed by CORS') return res.status(403).json({ error: error.message });
  const status = Number.isInteger(error.status) ? error.status : 500;
  if (status >= 500) console.error(error);
  res.status(status).json({ error: status >= 500 ? 'Internal server error' : error.message, ...(error.details ? { details: error.details } : {}) });
});

const server = app.listen(Number(process.env.PORT) || 4000, () => console.log('Trust Layer API listening on port ' + (Number(process.env.PORT) || 4000)));
async function shutdown() { server.close(async () => { await pool.end(); process.exit(0); }); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
module.exports = { app, pool };
