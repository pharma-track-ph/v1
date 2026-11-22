// Runs the database migrations in database/migrations, in order, once each.
//   node scripts/migrate.js            DRY RUN: shows what would run, changes nothing
//   node scripts/migrate.js --apply    runs them (asks you to type YES after showing WHICH database it will change)
// Safe to run twice: a step already recorded (in app_settings, the row 'migrations_applied') is skipped, and "already exists" errors are ignored.
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const fs       = require('fs');
const path     = require('path');
const crypto   = require('crypto');
const readline = require('readline');
const mysql    = require('mysql2/promise');
const { buildSslOptions } = require('../utils/dbSsl');

const DIR   = path.join(__dirname, '../../database/migrations');
const APPLY = process.argv.includes('--apply');
const YES   = process.argv.includes('--yes');          // for automated tests only

const STEPS = [
    { name: '001_receipt_columns_and_transaction_number', file: '001_receipt_columns_and_transaction_number.sql' },
    { name: '002_user_id_numbers',                        file: '002_user_id_numbers.sql' },
    { name: 'id_number_backfill',                         run: backfillIdNumbers },
    { name: '003_user_id_required',                       file: '003_user_id_required.sql' },
    { name: '004_backup_kinds',                           file: '004_backup_kinds.sql' }
];

// MySQL errors that only mean "this was already done"
const ALREADY_DONE = new Set(['ER_DUP_FIELDNAME', 'ER_DUP_KEYNAME', 'ER_TABLE_EXISTS_ERROR', 'ER_MULTIPLE_PRI_KEY']);

// Which steps have run is ONE row of the existing app_settings table: a comma-separated list of step names
const RECORD_KEY = 'migrations_applied';

async function loadDone(db) {
    try {
        const [[row]] = await db.query('SELECT setting_value AS v FROM app_settings WHERE setting_key = ?', [RECORD_KEY]);
        return new Set(row && row.v ? String(row.v).split(',').map(s => s.trim()).filter(Boolean) : []);
    } catch (err) {
        if (err.code === 'ER_NO_SUCH_TABLE') return new Set();        // app_settings does not exist yet: nothing has run
        throw err;
    }
}

async function recordDone(db, name) {
    const done = await loadDone(db);
    done.add(name);
    await db.query(
        'INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)',
        [RECORD_KEY, [...done].join(',')]
    );
}

function statementsOf(sql) {
    return sql.split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
        .split(/;\s*(?:\n|$)/).map(s => s.trim()).filter(Boolean);
}

async function backfillIdNumbers(db) {
    const [taken] = await db.query('SELECT id_number FROM users WHERE id_number IS NOT NULL');
    const used = new Set(taken.map(r => r.id_number));
    const [users] = await db.query('SELECT id FROM users WHERE id_number IS NULL ORDER BY id');
    for (const u of users) {
        let code;
        do { code = String(crypto.randomInt(100000, 1000000)); } while (used.has(code));
        used.add(code);
        await db.query('UPDATE users SET id_number = ? WHERE id = ?', [code, u.id]);
    }
    return `gave ${users.length} user(s) a random unique ID Number`;
}

function ask(question) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise(resolve => rl.question(question, a => { rl.close(); resolve(a); }));
}

async function main() {
    const db = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT) || 3306,
        user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
        ssl: buildSslOptions().ssl, multipleStatements: false
    });
    await db.query("SET time_zone = '+08:00'");
    const done = await loadDone(db);

    console.log(`\nDatabase: ${process.env.DB_NAME} on ${process.env.DB_HOST}\n`);
    const pending = STEPS.filter(s => !done.has(s.name));
    STEPS.forEach(s => console.log(`  ${done.has(s.name) ? 'already applied' : 'PENDING        '}  ${s.name}`));
    if (!pending.length) { console.log('\nNothing to do: every migration is already applied.'); return db.end(); }

    if (!APPLY) {
        console.log('\nDRY RUN: nothing was changed. Read the .sql files in database/migrations, take "Backup Now" in the app,');
        console.log('then run:  node scripts/migrate.js --apply');
        return db.end();
    }

    if (!YES) {
        console.log('\nThis will CHANGE the database above. Have you downloaded a backup (Backup Now)?');
        const answer = await ask('Type YES to continue: ');
        if (answer.trim() !== 'YES') { console.log('Cancelled. Nothing was changed.'); return db.end(); }
    }

    for (const step of pending) {
        console.log(`\n== ${step.name}`);
        if (step.file) {
            for (const statement of statementsOf(fs.readFileSync(path.join(DIR, step.file), 'utf8'))) {
                try { await db.query(statement); }
                catch (err) {
                    if (ALREADY_DONE.has(err.code)) console.log(`   skipped (already there): ${statement.slice(0, 70).replace(/\s+/g, ' ')}`);
                    else { console.error(`\nFAILED on: ${statement.slice(0, 160)}\n${err.message}\nStopped. Earlier steps stay applied; fix the problem and run again.`); await db.end(); process.exit(1); }
                }
            }
            console.log('   done');
        } else {
            console.log('   ' + await step.run(db));
        }
        await recordDone(db, step.name);
    }

    const [[u]] = await db.query('SELECT COUNT(*) AS c FROM users WHERE id_number IS NULL');
    const [[o]] = await db.query('SELECT COUNT(*) AS c FROM orders WHERE transaction_number IS NULL');
    const [[seq]] = await db.query("SELECT setting_value AS value FROM app_settings WHERE setting_key = 'transaction_number_counter'");
    console.log(`\nChecks: users without an ID Number: ${u.c} | orders without a Transaction Number: ${o.c} | next Transaction Number after: ${seq ? seq.value : 'n/a'}`);
    console.log(u.c === 0 && o.c === 0 ? 'All migrations applied.' : 'WARNING: some rows were not filled in; do not start the new version yet.');
    await db.end();
}

main().catch(err => { console.error('Migration failed:', err.message); process.exit(1); });
