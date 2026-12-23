/**
 * HSC Aviation — TiDB / MySQL Production Database Initializer
 * Safely executes database/schema.sql statement-by-statement with TiDB Cloud TLS 1.2+ support.
 *
 * Usage:
 *   cd backend
 *   npm run db:init
 */

const fs = require('fs');
const path = require('path');

const backendDir = path.resolve(__dirname, '../backend');
require(path.join(backendDir, 'node_modules/dotenv')).config({
  path: path.join(backendDir, '.env'),
});

const mysql = require(path.join(backendDir, 'node_modules/mysql2/promise'));

function splitSqlStatements(sql) {
  return sql
    .replace(/^\uFEFF/, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((stmt) => stmt.trim())
    .filter(Boolean);
}

async function initDatabase() {
  const host = (process.env.TIDB_HOST || '').trim();
  const port = Number(process.env.TIDB_PORT || 4000);
  const user = (process.env.TIDB_USER || '').trim();
  const password = process.env.TIDB_PASSWORD || '';
  const rawDb = (process.env.TIDB_DATABASE || 'hsc_aviation').trim();
  const database = rawDb.replace(/[^a-zA-Z0-9_]/g, '') || 'hsc_aviation';
  const useSSL = String(process.env.TIDB_SSL || 'true').toLowerCase() !== 'false';

  if (!host || !user || user === 'your_tidb_username' || password === 'your_tidb_password') {
    console.error('❌ TiDB credentials are missing or still set to placeholders in backend/.env');
    console.error('   Please edit backend/.env with your real TiDB Cloud HOST, PORT, USER, and PASSWORD.');
    process.exit(1);
  }

  console.log(`🔌 Connecting to TiDB/MySQL at ${host}:${port} (Database: ${database}, SSL: ${useSSL})...`);

  const connection = await mysql.createConnection({
    host,
    port,
    user,
    password,
    charset: 'utf8mb4',
    timezone: 'Z',
    connectTimeout: 20000,
    ssl: useSSL
      ? {
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
        }
      : undefined,
  });

  try {
    const schemaPath = path.join(__dirname, 'schema.sql');
    let sql = fs.readFileSync(schemaPath, 'utf8');

    if (database !== 'hsc_aviation') {
      sql = sql.replace(/`hsc_aviation`/g, `\`${database}\``);
    }

    const statements = splitSqlStatements(sql);

    for (const stmt of statements) {
      const upper = stmt.toUpperCase();
      try {
        await connection.query(stmt);
      } catch (err) {
        // Some managed TiDB/MySQL users only have privileges on a pre-provisioned database
        if (upper.startsWith('CREATE DATABASE') && (err.code === 'ER_DBACCESS_DENIED_ERROR' || err.errno === 1044)) {
          console.warn(`⚠️  Skipping CREATE DATABASE (insufficient privilege); attempting USE \`${database}\` directly.`);
          continue;
        }
        throw err;
      }
    }

    const [tables] = await connection.query('SHOW TABLES');
    const tableNames = tables.map((row) => Object.values(row)[0]);
    console.log(`✅ Database "${database}" initialized successfully!`);
    console.log(`   Tables verified (${tableNames.length}): ${tableNames.join(', ')}`);
  } finally {
    await connection.end();
  }
}

initDatabase().catch((err) => {
  console.error('❌ Database initialization failed:', err.code || '', err.message);
  process.exit(1);
});
