// Date rules shared by the reports, the audit logs and the backups. "Today" is always Asia/Manila time,
// whatever time zone the server runs in (Render runs in UTC).
const { dateString } = require('./manilaTime');

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function todayManila() { return dateString(); }

// "2026-02-30" looks like a date but is not one
function isRealDate(value) {
    if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
    const d = new Date(`${value}T00:00:00Z`);
    return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** A message when the dates are not acceptable, or null when they are fine.
 *  Real dates, none later than today, and From not later than To. */
function dateRangeProblem(start, end) {
    for (const [label, value] of [['From', start], ['To', end]]) {
        if (value === undefined || value === null || value === '') continue;
        if (!isRealDate(String(value))) return `${label} date is not a valid date.`;
        if (String(value) > todayManila()) return `${label} date cannot be later than today.`;
    }
    if (start && end && String(start) > String(end)) return 'From date cannot be later than the To date.';
    return null;
}

module.exports = { todayManila, isRealDate, dateRangeProblem };
