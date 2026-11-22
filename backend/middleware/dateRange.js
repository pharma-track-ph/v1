// Date checks for the report routes (applied before the controller runs).
const { dateRangeProblem, todayManila } = require('../utils/dateRules');

// Real dates, none later than today (Manila), From not later than To. The reply is a 400 with a plain message.
function checkReportDates(req, res, next) {
    const problem = dateRangeProblem(req.query.start_date, req.query.end_date);
    if (problem) return res.status(400).json({ success: false, message: problem });
    next();
}

// Sales, Void and Register show TODAY when no dates are given (Expired Inventory shows everything expired up to today)
function defaultToToday(req, res, next) {
    if (!req.query.start_date && !req.query.end_date) {
        req.query.start_date = todayManila();
        req.query.end_date   = todayManila();
    }
    next();
}

// Audit Logs filter by date_start / date_end (the list) or a single date (the export): never a future date
function checkAuditDates(req, res, next) {
    const q = req.query;
    const problem = dateRangeProblem(q.date_start, q.date_end) || dateRangeProblem(q.date, q.date);
    if (problem) return res.status(400).json({ success: false, message: problem });
    next();
}

module.exports = { checkReportDates, defaultToToday, checkAuditDates };
