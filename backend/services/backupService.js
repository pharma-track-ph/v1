// Backup Service - Full-database backup as one plain SQL dump
const mysql = require('mysql2/promise');
const db    = require('../config/db');
const manilaTime = require('../utils/manilaTime');

// Two accepted shapes: the original UTC stamp
const FILENAME_PATTERN = /^backup-(manual|scheduled|pre-restore-safety)-(?:[0-9T-]+Z|\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3})\.sql$/;

// Every generated file starts with this exact line
const FILE_HEADER = '-- PharmaTrack database backup';

// A date backup (download-only): the records of a RANGE of dates (one day = the same date twice). The app never restores it.
// The range is written in the file name:  backup-date-<From>_to_<To>-<time stamp>.sql
const DATE_FILE_HEADER = '-- PharmaTrack date-range backup';
const DATE_FILENAME_PATTERN = /^backup-date-\d{4}-\d{2}-\d{2}_to_\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}\.sql$/;

// How many SCHEDULED backups to keep before the oldest ones are pruned automatically
const MAX_SCHEDULED_BACKUPS = 30;

function validateFilename(filename) {
    if (typeof filename !== 'string' || !(FILENAME_PATTERN.test(filename) || DATE_FILENAME_PATTERN.test(filename))) {
        const err = new Error('Invalid backup filename.');
        err.statusCode = 400;
        throw err;
    }
}

async function getAllTableNames() {
    const [rows] = await db.query(
        `SELECT table_name AS name FROM information_schema.tables
         WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'
           AND table_name != 'backups'`   // don't back up the backups table into itself
    );
    return rows.map(r => r.name);
}

// MySQL DATE/DATETIME columns come back from mysql2 as JS Date objects.
function dateToSqlString(value) {
    const shifted = new Date(value.getTime() + 8 * 60 * 60 * 1000);
    return shifted.toISOString().slice(0, 19).replace('T', ' ');
}

// Converts one cell's JS value into a literal safe to embed directly in an INSERT...
function escapeValue(value) {
    if (value === null || value === undefined) return 'NULL';
    if (value instanceof Date) return db.escape(dateToSqlString(value));
    if (typeof value === 'object') return db.escape(JSON.stringify(value));
    return db.escape(value);
}

async function buildSqlDump(triggeredBy) {
    const tables = await getAllTableNames();

    const lines = [
        FILE_HEADER,
        `-- Generated:     ${new Date().toISOString()}`,
        `-- Triggered by:  ${triggeredBy}`,
        `-- Tables:        ${tables.length}`,
        '--',
        '-- This is a plain SQL dump. To restore it WITHOUT the app:',
        '--   * MySQL Workbench: open this file and run it (or Server > Data Import).',
        '--   * Command line:    mysql -h HOST -P PORT -u USER -p DB_NAME < this_file.sql',
        '',
        'SET FOREIGN_KEY_CHECKS=0;',
        ''
    ];

    for (const table of tables) {
        const [[createRow]] = await db.query(`SHOW CREATE TABLE \`${table}\``);
        const createSql = createRow['Create Table'];

        lines.push(`-- ------------------------------------------------------------`);
        lines.push(`-- Table: ${table}`);
        lines.push(`-- ------------------------------------------------------------`);
        lines.push(`DROP TABLE IF EXISTS \`${table}\`;`);
        lines.push(`${createSql};`);
        lines.push('');

        const [rows] = await db.query(`SELECT * FROM \`${table}\``);
        if (rows.length) {
            const columns    = Object.keys(rows[0]);
            const columnList = columns.map(c => `\`${c}\``).join(', ');

            // Batched in chunks rather than one giant statement, so a very large table
            const CHUNK_SIZE = 500;
            for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
                const chunk = rows.slice(i, i + CHUNK_SIZE);
                const valuesList = chunk
                    .map(row => `(${columns.map(c => escapeValue(row[c])).join(', ')})`)
                    .join(',\n');
                lines.push(`INSERT INTO \`${table}\` (${columnList}) VALUES\n${valuesList};`);
            }
        }
        lines.push('');
    }

    lines.push('SET FOREIGN_KEY_CHECKS=1;');
    lines.push('');

    return { sqlContent: lines.join('\n'), tableCount: tables.length };
}

/** Creates a full backup and stores it as a row in the `backups` table. */
async function runBackup(triggeredBy = 'manual') {
    const { sqlContent, tableCount } = await buildSqlDump(triggeredBy);

    // Named in MANILA time (a UTC stamp looked 8 hours behind).
    const mp = manilaTime.parts();
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${mp.year}-${two(mp.month)}-${two(mp.day)}_${two(mp.hour)}-${two(mp.minute)}-${two(mp.second)}-${String(Date.now() % 1000).padStart(3, '0')}`;
    const filename = `backup-${triggeredBy}-${stamp}.sql`;
    const size = Buffer.byteLength(sqlContent);

    await db.query(
        `INSERT INTO backups (filename, triggered_by, content, size) VALUES (?, ?, ?, ?)`,
        [filename, triggeredBy, sqlContent, size]
    );

    if (triggeredBy === 'scheduled') {
        await pruneOldScheduledBackups();
    }

    return { filename, size, table_count: tableCount, triggered_by: triggeredBy };
}

/**
 * A date backup: only the records from the From date to the To date, both days included (Manila time). It is a plain SQL file to DOWNLOAD and keep.
 * It is stored with kind = 'date' and the app refuses to restore it: putting back part of a day could duplicate records
 * or leave the stock quantities out of step with the sales.
 */
async function buildDateDump(startStr, endStr) {
    const range = [startStr, endStr];
    const tables = [
        { name: 'orders',         where: 'DATE(created_at) BETWEEN ? AND ?',  params: range },
        { name: 'order_items',    where: 'order_id IN (SELECT id FROM orders WHERE DATE(created_at) BETWEEN ? AND ?)', params: range },
        { name: 'cash_sessions',  where: 'DATE(opened_at) BETWEEN ? AND ?',   params: range },
        { name: 'cash_movements', where: 'DATE(created_at) BETWEEN ? AND ?',  params: range },
        { name: 'audit_logs',     where: 'DATE(created_at) BETWEEN ? AND ?',  params: range }
    ];

    const body = [];
    const counts = {};
    for (const t of tables) {
        const [rows] = await db.query(`SELECT * FROM \`${t.name}\` WHERE ${t.where} ORDER BY id`, t.params);
        counts[t.name] = rows.length;
        body.push(`-- Table: ${t.name} (${rows.length} row(s))`);
        if (rows.length) {
            const columns    = Object.keys(rows[0]);
            const columnList = columns.map(c => `\`${c}\``).join(', ');
            for (let i = 0; i < rows.length; i += 500) {
                const valuesList = rows.slice(i, i + 500)
                    .map(row => `(${columns.map(c => escapeValue(row[c])).join(', ')})`)
                    .join(',\n');
                body.push(`INSERT INTO \`${t.name}\` (${columnList}) VALUES\n${valuesList};`);
            }
        }
        body.push('');
    }

    const lines = [
        DATE_FILE_HEADER,
        `-- Dates:         ${startStr} to ${endStr} (Asia/Manila, both days included)`,
        `-- Generated:     ${new Date().toISOString()}`,
        '--',
        '-- DOWNLOAD-ONLY. This file holds only the records of the dates above, so the app does not restore it.',
        '-- To look at it, load it into a COPY of the database (MySQL Workbench: open the file and run it).',
        `-- Rows: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`,
        '',
        'SET FOREIGN_KEY_CHECKS=0;',
        '',
        ...body,
        'SET FOREIGN_KEY_CHECKS=1;',
        ''
    ];
    return { sqlContent: lines.join('\n'), counts };
}

/** Creates a date-range backup and stores it (kind = 'date') beside the full backups. */
async function runDateBackup(startStr, endStr) {
    const { sqlContent, counts } = await buildDateDump(startStr, endStr);

    const mp = manilaTime.parts();
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${mp.year}-${two(mp.month)}-${two(mp.day)}_${two(mp.hour)}-${two(mp.minute)}-${two(mp.second)}-${String(Date.now() % 1000).padStart(3, '0')}`;
    const filename = `backup-date-${startStr}_to_${endStr}-${stamp}.sql`;
    const size = Buffer.byteLength(sqlContent);

    // triggered_by stays 'manual' (a person asked for it); kind tells the two kinds of backup apart
    await db.query(
        `INSERT INTO backups (filename, triggered_by, content, size, kind) VALUES (?, 'manual', ?, ?, 'date')`,
        [filename, sqlContent, size]
    );

    return { filename, size, kind: 'date', start_date: startStr, end_date: endStr, rows: counts };
}

// Keeps the table from growing forever on its own
async function pruneOldScheduledBackups() {
    await db.query(
        `DELETE FROM backups
         WHERE triggered_by = 'scheduled'
           AND id NOT IN (
               SELECT id FROM (
                   SELECT id FROM backups
                   WHERE triggered_by = 'scheduled'
                   ORDER BY created_at DESC
                   LIMIT ?
               ) AS keep_these
           )`,
        [MAX_SCHEDULED_BACKUPS]
    );
}

async function listBackups() {
    const [rows] = await db.query(
        `SELECT filename, size, triggered_by, kind, created_at
         FROM backups ORDER BY created_at DESC`
    );
    return rows;
}

async function getBackupContent(filename) {
    validateFilename(filename);
    const [rows] = await db.query(
        `SELECT content FROM backups WHERE filename = ? LIMIT 1`,
        [filename]
    );
    if (!rows.length) {
        const err = new Error('Backup not found.');
        err.statusCode = 404;
        throw err;
    }
    return rows[0].content;
}

async function deleteBackup(filename) {
    validateFilename(filename);
    await db.query(`DELETE FROM backups WHERE filename = ?`, [filename]);
}

/** Restores the database by executing a stored backup's SQL directly. */
async function restoreBackup(filename) {
    validateFilename(filename);
    const [kindRows] = await db.query('SELECT kind FROM backups WHERE filename = ? LIMIT 1', [filename]);
    if (kindRows[0] && kindRows[0].kind === 'date') {
        const err = new Error('A one-date backup is download-only and cannot be restored.');
        err.statusCode = 400;
        throw err;
    }
    const sqlContent = await getBackupContent(filename);

    if (!sqlContent.startsWith(FILE_HEADER)) {
        const err = new Error('This backup does not look like a valid PharmaTrack backup.');
        err.statusCode = 400;
        throw err;
    }

    // Safety net: snapshot whatever is in the database RIGHT NOW before touching...
    const safetySnapshot = await runBackup('pre-restore-safety');

    const restoreConnection = await mysql.createConnection({
        host:     process.env.DB_HOST,
        port:     parseInt(process.env.DB_PORT),
        user:     process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        timezone: '+08:00',
        multipleStatements: true,
        ssl: { rejectUnauthorized: false }
    });

    try {
        await restoreConnection.query(sqlContent);
    } finally {
        await restoreConnection.end();
    }

    return { safety_backup: safetySnapshot.filename };
}

module.exports = {
    validateFilename,
    runBackup,
    listBackups,
    getBackupContent,
    deleteBackup,
    restoreBackup,
    runDateBackup
};
