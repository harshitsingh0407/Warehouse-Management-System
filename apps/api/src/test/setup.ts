import { existsSync } from 'node:fs';

// Runs before every test file. Load apps/api/.env (if present) so DB integration tests can
// find DATABASE_URL_TEST. Unit tests never need it.
if (existsSync('.env')) process.loadEnvFile('.env');
process.env.NODE_ENV = 'test';
