// Backup Controller - Manual/scheduled backup, restore, list, delete, download
const backupService   = require('../services/backupService');
const AppSetting      = require('../models/AppSetting');
const { SETTING_KEY, DEFAULT_TIME, TIME_PATTERN, rescheduleNow } = require('../utils/backupScheduler');
const { logAudit }    = require('../middleware/authMiddleware');
const { dateRangeProblem } = require('../utils/dateRules');

/** GET /api/backup - Lists existing backup files, newest first. */
const getBackups = async (req, res, next) => {
    try {
        const backups = await backupService.listBackups();
        res.json({ success: true, data: backups });
    } catch (err) { next(err); }
};

/** POST /api/backup/run - Triggers a manual, on-demand backup. */
const triggerBackup = async (req, res, next) => {
    try {
        const result = await backupService.runBackup('manual');
        await logAudit(req.user.id, 'CREATE_BACKUP', 'backups', null, result, req.ip);
        res.json({ success: true, message: `Backup created: ${result.filename}`, data: result });
    } catch (err) { next(err); }
};

/** POST /api/backup/run-date - Body: { start_date, end_date } (YYYY-MM-DD). A download-only backup of a RANGE of dates,
 *  both days included, never later than today. One day = the same date twice. */
const triggerDateBackup = async (req, res, next) => {
    try {
        const start = String(req.body?.start_date ?? '').trim();
        const end   = String(req.body?.end_date ?? '').trim();
        if (!start || !end) return res.status(400).json({ success: false, message: 'Select both dates.' });

        const problem = dateRangeProblem(start, end);
        if (problem) return res.status(400).json({ success: false, message: problem });

        const result = await backupService.runDateBackup(start, end);
        await logAudit(req.user.id, 'CREATE_DATE_BACKUP', 'backups', null, { filename: result.filename, start_date: start, end_date: end, rows: result.rows }, req.ip);
        res.json({ success: true, message: `Backup of ${start === end ? start : `${start} to ${end}`} created: ${result.filename}`, data: result });
    } catch (err) { next(err); }
};

/** POST /api/backup/:filename/restore - DESTRUCTIVE - truncates and replaces... */
const restore = async (req, res, next) => {
    try {
        const result = await backupService.restoreBackup(req.params.filename);
        await logAudit(req.user.id, 'RESTORE_BACKUP', 'backups', null,
            { filename: req.params.filename, ...result }, req.ip);
        res.json({ success: true, message: 'Database restored from backup.', data: result });
    } catch (err) { next(err); }
};

/** DELETE /api/backup/:filename */
const remove = async (req, res, next) => {
    try {
        await backupService.deleteBackup(req.params.filename);
        await logAudit(req.user.id, 'DELETE_BACKUP', 'backups', null, { filename: req.params.filename }, req.ip);
        res.json({ success: true, message: 'Backup deleted.' });
    } catch (err) { next(err); }
};

/** GET /api/backup/:filename/download */
const download = async (req, res, next) => {
    try {
        const content = await backupService.getBackupContent(req.params.filename);
        res.set({
            'Content-Type': 'application/sql',
            'Content-Disposition': `attachment; filename="${req.params.filename}"`
        });
        res.send(content);
    } catch (err) { next(err); }
};

/** GET /api/backup/schedule - Returns the currently configured daily auto-backup... */
const getSchedule = async (req, res, next) => {
    try {
        const time = await AppSetting.get(SETTING_KEY, DEFAULT_TIME);
        res.json({ success: true, data: { time } });
    } catch (err) { next(err); }
};

/** PUT /api/backup/schedule - Body: { time: "HH:MM" } Takes effect immediately */
const updateSchedule = async (req, res, next) => {
    try {
        const { time } = req.body;

        if (!TIME_PATTERN.test(time || '')) {
            return res.status(400).json({ success: false, message: 'Time must be in HH:MM 24-hour format.' });
        }

        await AppSetting.set(SETTING_KEY, time);
        rescheduleNow();
        await logAudit(req.user.id, 'UPDATE_BACKUP_SCHEDULE', 'app_settings', null, { time }, req.ip);

        res.json({ success: true, message: `Auto-backup time updated to ${time}. Takes effect immediately.` });
    } catch (err) { next(err); }
};

module.exports = { getBackups, triggerBackup, triggerDateBackup, restore, remove, download, getSchedule, updateSchedule };
