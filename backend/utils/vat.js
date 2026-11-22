// VAT / Senior-PWD math for the server. The arithmetic itself lives in ONE shared module (frontend/js/money.js),
// which the browser uses too, so a receipt shown on screen always equals the one stored by the server.
// This file keeps the names the controllers already use and returns the receipt-level values.
const Money = require('./money');

const VAT_PERCENT  = 12;
const toCents      = Money.toCents;
const centsToPesos = Money.fromCents;

/** One entry per CART LINE (a product family): { rowGrossCents: [...], taxExempt, seniorPwd } */
function computeOrder(lines) {
    // The receipt is computed ONCE, from the whole cart (whole-total rounding)
    const items = lines.map(line => ({
        grossCents: line.rowGrossCents.reduce((a, b) => a + b, 0),
        taxExempt:  !!line.taxExempt,
        scpwd:      !!line.seniorPwd
    }));
    const receipt = Money.computeReceipt(items);

    // A line's share of the deduction is for display and the item records only; it never feeds a total
    const lineShares = Money.itemDeductions(items, receipt);
    const lineResults = lines.map((line, i) => ({
        grossCents:      items[i].grossCents,
        rowDiscountCents: Money.allocate(lineShares[i], line.rowGrossCents)
    }));

    return {
        receipt,
        totals: {
            grossCents:                receipt.subtotal,
            discountCents:             receipt.totalDeduction,      // VAT exempted + SC/PWD discount
            totalCents:                receipt.totalDue,
            vatCents:                  receipt.vat,
            vatableSalesCents:         receipt.vatableSales,
            vatExemptSalesCents:       receipt.vatExemptSales,
            vatExemptionDiscountCents: receipt.vatExempted,
            seniorDiscountCents:       receipt.discount
        },
        lines: lineResults
    };
}

module.exports = { VAT_PERCENT, toCents, centsToPesos, computeOrder };
