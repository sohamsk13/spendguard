export const cfg = {
  port: Number(process.env.PORT || 4000),
  db: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/spendguard',
  redis: process.env.REDIS_URL || '',
  ai: (process.env.AI_URL || 'http://localhost:8000').replace(/\/$/, ''),
  jwt: process.env.JWT_SECRET || 'dev-only-secret-change-me',
  cors: process.env.CORS_ORIGIN || '*',
};
