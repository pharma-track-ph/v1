const express = require('express');
const router  = express.Router();
const {
    getSalesReport, getExpiredReport, getDashboardKPIs, getVoidReport, getRegisterReport, getReportUsers, getPartialVoidDetails,
    exportSalesReport, exportExpiredReport, exportVoidReport, exportRegisterReport
} = require('../controllers/reportController');
const { verifyToken, requireRole } = require('../middleware/authMiddleware');
const { checkReportDates, defaultToToday } = require('../middleware/dateRange');

// Reports are open to every operational role.
const ALL_ROLES = ['cashier', 'admin', 'super_admin'];

// Every report: the dates must be real, not in the future, and From not later than To.
// Sales, Void and Register show TODAY when no dates are given; Expired Inventory shows everything expired up to today.
router.get('/sales',         verifyToken, requireRole(...ALL_ROLES), checkReportDates, defaultToToday, getSalesReport);
router.get('/expired',       verifyToken, requireRole(...ALL_ROLES), checkReportDates, getExpiredReport);
router.get('/void',          verifyToken, requireRole(...ALL_ROLES), checkReportDates, defaultToToday, getVoidReport);
router.get('/register',      verifyToken, requireRole(...ALL_ROLES), checkReportDates, defaultToToday, getRegisterReport);
router.get('/dashboard-kpis',verifyToken, getDashboardKPIs);

// The "View Partial Void" popup (Sales Report and Void Report).
router.get('/partial-void/:orderId', verifyToken, requireRole(...ALL_ROLES), getPartialVoidDetails);

// Feeds the "User" filter dropdown
router.get('/users',         verifyToken, requireRole('admin'), getReportUsers);

// Export routes - :format is excel|pdf|word.
router.get('/sales/export/:format',    verifyToken, requireRole(...ALL_ROLES), checkReportDates, defaultToToday, exportSalesReport);
router.get('/expired/export/:format',  verifyToken, requireRole(...ALL_ROLES), checkReportDates, exportExpiredReport);
router.get('/void/export/:format',     verifyToken, requireRole(...ALL_ROLES), checkReportDates, defaultToToday, exportVoidReport);
router.get('/register/export/:format', verifyToken, requireRole(...ALL_ROLES), checkReportDates, defaultToToday, exportRegisterReport);

module.exports = router;
