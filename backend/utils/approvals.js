// Approval by ID Number: a Pharmacist asks an Admin or the Owner to approve a void, a cash in/out, or opening/closing
// the register. The approver types ONLY their 6-digit ID Number, so the number is a secret and is protected like one:
//   * only an ACTIVE Admin or Owner ID can approve (a Pharmacist ID, an inactive account or a wrong number is refused)
//   * the refusal never says WHICH of those it was
//   * 5 wrong numbers from one account lock that account's approvals for 15 minutes
//   * one approver can give at most MAX_APPROVALS_PER_HOUR approvals per hour
//   * every refusal is written to the Audit Logs (the number that was typed is NOT stored)
const User          = require('../models/User');
const loginThrottle = require('./loginThrottle');
const { logAudit }  = require('../middleware/authMiddleware');

const ELEVATED_ROLES         = ['admin', 'super_admin'];
const MAX_APPROVALS_PER_HOUR = 30;
const ONE_HOUR_MS            = 60 * 60 * 1000;

const approvalsByApprover = new Map();     // approver user id -> times (ms) of recent approvals

const lockedMessage = (seconds) =>
    `Too many wrong ID numbers. Try again in ${Math.max(1, Math.ceil(seconds / 60))} minute(s).`;

/**
 * Checks the approver named in the request body (field manager_id_number).
 * Returns { ok: true, approver: { id, name, role } } or { ok: false, status, message }.
 * (A 403, never a 401: the browser treats any 401 as "your login expired" and signs the person out.)
 */
async function verifyApprover(req, field = 'manager_id_number') {
    const entered = String(req.body?.[field] ?? '').trim();
    const key     = `approval:${req.user.id}`;

    const lock = loginThrottle.check(key);
    if (lock.locked) return { ok: false, status: 403, message: lockedMessage(lock.retryAfterSeconds) };

    if (!/^\d{6}$/.test(entered)) {
        return { ok: false, status: 400, message: 'Enter the 6-digit ID Number of an admin or the owner.' };
    }

    const approver = await User.findByIdNumber(entered);
    const valid = approver && Number(approver.is_active) === 1
        && ELEVATED_ROLES.includes(approver.role) && approver.id !== req.user.id;

    if (!valid) {
        const attempt = loginThrottle.fail(key);
        try { await logAudit(req.user.id, 'APPROVAL_DENIED', 'users', req.user.id, { locked: !!attempt.justLocked }, req.ip); } catch (_) { /* logging must never block the answer */ }
        return {
            ok: false, status: 403,
            message: attempt.justLocked ? lockedMessage(attempt.retryAfterSeconds) : 'That ID Number cannot approve this action.'
        };
    }

    loginThrottle.clear(key);

    const now    = Date.now();
    const recent = (approvalsByApprover.get(approver.id) || []).filter(t => now - t < ONE_HOUR_MS);
    if (recent.length >= MAX_APPROVALS_PER_HOUR) {
        try { await logAudit(req.user.id, 'APPROVAL_DENIED', 'users', req.user.id, { reason: 'hourly_limit', approved_by_id: approver.id }, req.ip); } catch (_) { /* see above */ }
        return { ok: false, status: 403, message: `This approver has reached the limit of ${MAX_APPROVALS_PER_HOUR} approvals per hour.` };
    }
    recent.push(now);
    approvalsByApprover.set(approver.id, recent);

    return { ok: true, approver: { id: approver.id, name: approver.name, role: approver.role } };
}

module.exports = { verifyApprover, ELEVATED_ROLES, MAX_APPROVALS_PER_HOUR };
