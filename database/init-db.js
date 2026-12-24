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

    // Safe idempotent column migrations for existing databases
    const [cols] = await connection.query("SHOW COLUMNS FROM `inquiries` LIKE 'deleted_at'");
    if (cols.length === 0) {
      await connection.query('ALTER TABLE `inquiries` ADD COLUMN `deleted_at` TIMESTAMP NULL DEFAULT NULL AFTER `source_ip`');
      await connection.query('ALTER TABLE `inquiries` ADD INDEX `idx_inquiries_deleted_created` (`deleted_at`, `created_at`)').catch(() => {});
      console.log('   ↳ Migrated: added inquiries.deleted_at column for Trash/Restore');
    }

    const [statusCols] = await connection.query("SHOW COLUMNS FROM `inquiries` LIKE 'status'");
    if (statusCols.length > 0 && !String(statusCols[0].Type || '').includes("'spam'")) {
      await connection.query(
        "ALTER TABLE `inquiries` MODIFY COLUMN `status` ENUM('new', 'in_progress', 'replied', 'closed', 'spam') NOT NULL DEFAULT 'new'"
      );
      console.log("   ↳ Migrated: added 'spam' value to inquiries.status ENUM");
    }

    const [utmCols] = await connection.query("SHOW COLUMNS FROM `analytics_events` LIKE 'utm_source'");
    if (utmCols.length === 0) {
      await connection.query('ALTER TABLE `analytics_events` ADD COLUMN `utm_source` VARCHAR(100) DEFAULT NULL AFTER `scroll_depth`');
      await connection.query('ALTER TABLE `analytics_events` ADD COLUMN `utm_medium` VARCHAR(100) DEFAULT NULL AFTER `utm_source`');
      await connection.query('ALTER TABLE `analytics_events` ADD COLUMN `utm_campaign` VARCHAR(150) DEFAULT NULL AFTER `utm_medium`');
      console.log('   ↳ Migrated: added utm_source/utm_medium/utm_campaign columns to analytics_events');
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
