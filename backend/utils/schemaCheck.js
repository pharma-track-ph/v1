// Tells you at start-up when the database has not been migrated for this version of the application.
// It only WARNS (it never changes anything): run  node scripts/migrate.js  (dry run first), then  --apply.
const REQUIRED = [
    ['orders',      'transaction_number'],
    ['order_items', 'is_scpwd'],
    ['users',       'id_number'],
    ['backups',     'kind']
];

async function warnIfMigrationMissing(connection) {
    try {
        const [rows] = await connection.query(
            `SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE()`
        );
        const have = new Set(rows.map(r => `${String(r.t).toLowerCase()}.${String(r.c).toLowerCase()}`));
        const missing = REQUIRED.filter(([t, c]) => !have.has(`${t}.${c}`)).map(([t, c]) => `${t}.${c}`);

        // The Transaction Number counter is one row of app_settings
        let counterOk = false;
        try {
            const [found] = await connection.query("SELECT 1 AS ok FROM app_settings WHERE setting_key = 'transaction_number_counter'");
            counterOk = found.length > 0;
        } catch (err) { counterOk = false; }
        if (!counterOk) missing.push("app_settings row 'transaction_number_counter'");

        if (missing.length) {
            console.error('\n!! DATABASE NOT MIGRATED: these are missing: ' + missing.join(', '));
            console.error('!! Take "Backup Now", then run:  node scripts/migrate.js   (dry run)  and  node scripts/migrate.js --apply');
            console.error('!! Until then checkout, login by ID Number and approvals will fail.\n');
        } else {
            console.log('[DB] Migration check: the database is up to date for this version.');
        }
    } catch (err) {
        console.error('[DB] Migration check could not run:', err.message);
    }
}

module.exports = { warnIfMigrationMissing };
