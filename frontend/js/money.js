// Money - ONE module for the receipt math, used by the browser (window.Money) and by the server (require).
// Rules (whole-total method):
//   1. Integer centavos only - never floating point for money.
//   2. Round to 2 decimals, ROUND_HALF_UP, at the RECEIPT level only (never per item).
//   3. A receipt is computed ONCE, its results are stored, and every screen and report reuses the stored values.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.Money = factory();
}(typeof self !== 'undefined' ? self : this, function () {

    // The currency symbol lives in ONE place (a printer that cannot print the peso sign can use 'PHP ').
    const CURRENCY_SYMBOL = '\u20B1';
    const RECEIPT_WIDTH   = 37;          // characters per line (fits 58 mm paper at the print font size in receipt.css)

    // ---------- exact conversions ----------
    // A DECIMAL string ("12.50"), a number or a string -> integer centavos, rounded half up on the 3rd decimal.
    function toCents(value) {
        const text = String(value === undefined || value === null || value === '' ? 0 : value).trim();
        if (!/^-?\d+(\.\d+)?$/.test(text)) throw new Error(`Not a money amount: "${text}"`);
        const negative = text[0] === '-';
        const [whole, fraction = ''] = text.replace('-', '').split('.');
        const padded = (fraction + '000').slice(0, 3);
        let cents = Number(whole) * 100 + Number(padded.slice(0, 2)) + (Number(padded[2]) >= 5 ? 1 : 0);
        return negative ? -cents : cents;
    }

    function fromCents(cents)  { return Math.round(cents) / 100; }                 // for JSON / the database
    function toFixed2(cents)   { const c = Math.round(cents); const s = String(Math.abs(c)).padStart(3, '0'); return `${c < 0 ? '-' : ''}${s.slice(0, -2)}.${s.slice(-2)}`; }
    function withCommas(text)  { return text.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

    // 12345 -> "123.45" with thousands separators, no symbol
    function amountText(cents) {
        const [whole, frac] = toFixed2(Math.abs(cents)).split('.');
        return `${withCommas(whole)}.${frac}`;
    }
    // 12345 -> "P123.45", -86 -> "-P0.86"
    function pesos(cents) { return `${cents < 0 ? '-' : ''}${CURRENCY_SYMBOL}${amountText(cents)}`; }

    // Integer division rounded HALF UP (for non-negative numerators)
    function divRound(numerator, denominator) { return Math.floor((2 * numerator + denominator) / (2 * denominator)); }

    // ---------- the receipt computation ----------
    // items: [{ grossCents, taxExempt, scpwd }]  -  one entry per item row (price x quantity)
    function computeReceipt(items, tenderedCents) {
        let regularGross = 0, exemptGross = 0, scpwdGross = 0, scpwdExemptGross = 0;

        for (const it of items) {
            const gross = Math.round(it.grossCents);
            if (it.scpwd && it.taxExempt)  scpwdExemptGross += gross;   // VAT-exempt product + SC/PWD: only the 20%
            else if (it.scpwd)             scpwdGross       += gross;   // VATable product + SC/PWD: VAT removed, then 20%
            else if (it.taxExempt)         exemptGross      += gross;   // VAT-exempt product, no discount
            else                           regularGross     += gross;   // regular VATable
        }

        const vatableSales = divRound(regularGross * 100, 112);
        const vat          = regularGross - vatableSales;

        const scpwdNet   = divRound(scpwdGross * 100, 112);             // the SC/PWD price without VAT
        const vatExempted = scpwdGross - scpwdNet;                      // VAT removed for SC/PWD
        const scpwdBase  = scpwdNet + scpwdExemptGross;                 // what the 20% is taken from
        const discount   = divRound(scpwdBase * 20, 100);               // SC/PWD discount (20%)
        const vatExemptSales = exemptGross + scpwdBase - discount;

        const subtotal = regularGross + exemptGross + scpwdGross + scpwdExemptGross;
        const totalDue = subtotal - vatExempted - discount;
        const zeroRatedSales = 0;

        const r = {
            regularGross, exemptGross, scpwdGross, scpwdExemptGross,
            subtotal, vatExempted, netOfVatExemption: subtotal - vatExempted, discount,
            totalDue, vatableSales, vat, vatExemptSales, zeroRatedSales,
            totalDeduction: vatExempted + discount
        };
        if (tenderedCents !== undefined && tenderedCents !== null) {
            r.tendered = Math.round(tenderedCents);
            r.change   = r.tendered - totalDue;
        }
        return r;
    }

    // Returns a list of problems (empty = the receipt is consistent)
    function validateReceipt(r) {
        const problems = [];
        if (r.vatableSales + r.vat + r.vatExemptSales + r.zeroRatedSales !== r.totalDue) {
            problems.push('vatable sales + VAT + VAT-exempt sales + zero-rated sales must equal the total due');
        }
        // VAT must be 12% of the vatable sales, to within one centavo
        if (Math.abs(r.vat * 100 - r.vatableSales * 12) > 100) problems.push('VAT is not within 0.01 of 12% of the vatable sales');
        if (r.tendered !== undefined && r.change !== r.tendered - r.totalDue) problems.push('change must equal tendered minus total due');
        if (r.subtotal - r.vatExempted - r.discount !== r.totalDue) problems.push('total due must equal subtotal minus VAT exempted minus discount');
        return problems;
    }

    // Splits `totalCents` across rows in proportion to `weights`, in whole centavos that add up exactly
    function allocate(totalCents, weights) {
        const sum = weights.reduce((a, b) => a + b, 0);
        if (!weights.length || sum <= 0 || totalCents === 0) return weights.map(() => 0);
        const shares = weights.map(w => Math.floor(totalCents * w / sum));
        let left = totalCents - shares.reduce((a, b) => a + b, 0);
        const order = weights.map((w, i) => ({ i, rem: (totalCents * w) % sum })).sort((a, b) => b.rem - a.rem);
        for (let k = 0; left > 0 && k < order.length; k++, left--) shares[order[k].i]++;
        return shares;
    }

    // Per-item share of the receipt's total deduction (VAT exempted + discount), for display and the item records only.
    // The receipt-level values are the authority - these shares never feed a total.
    function itemDeductions(items, receipt) {
        const weights = items.map(it => it.scpwd ? Math.round(it.grossCents) : 0);
        return allocate(receipt.vatExempted + receipt.discount, weights);
    }

    // Per-line split of the receipt's "Less VAT" and "SC/PWD" amounts, for DISPLAY only (cart rows, the Confirm Checkout lines
    // and the receipt lines). lines: [{ grossCents, taxExempt, scpwd }]. totals (optional): { vatExempted, discount } to split;
    // leave it out to use this cart's own computeReceipt. Each amount is split by largest remainder in whole centavos, so the
    // lines add up EXACTLY to the receipt-level amount, and one SC/PWD line gets the receipt-level amount as it is.
    //   - VAT removed is shared by the SC/PWD lines that carried VAT, in proportion to their price.
    //   - The 20% is shared by every SC/PWD line, in proportion to the base the 20% is taken from (a VATable line's price
    //     without VAT: price x 100/112; a VAT-exempt product's price: price x 112/112).
    // These shares never feed a total, a stored value or a report: the receipt-level values stay the authority.
    function splitDeductions(lines, totals) {
        const t = totals || computeReceipt(lines);
        const vatWeights  = lines.map(l => (l.scpwd && !l.taxExempt) ? Math.round(l.grossCents) : 0);
        const discWeights = lines.map(l => !l.scpwd ? 0 : Math.round(l.grossCents) * (l.taxExempt ? 112 : 100));
        return {
            vat:      allocate(t.vatExempted, vatWeights),
            discount: allocate(t.discount,    discWeights)
        };
    }

    // The small label lines under ONE item in the Confirm Checkout box and on the receipt, so both always say the same thing:
    //   a Tax Exempt label for a VAT-exempt product or any SC/PWD item (with the VAT taken off this line, when some was), and
    //   an SC/PWD 20% label with this line's share of the discount. A plain item gets no lines at all.
    // line: { taxExempt, scpwd }; vatCents / discountCents: this line's share from splitDeductions. Display only.
    function itemNotes(line, vatCents, discountCents) {
        const notes = [];
        if (line.taxExempt || line.scpwd) notes.push({ label: 'Tax Exempt', value: vatCents > 0 ? pesos(-vatCents) : '' });
        if (line.scpwd)                   notes.push({ label: 'SC/PWD 20%', value: discountCents > 0 ? pesos(-discountCents) : '' });
        return notes;
    }

    // ---------- the printed / on-screen layout (monospaced, amounts right-aligned) ----------
    function line(label, amountText, width) {
        const w = width || RECEIPT_WIDTH;
        const gap = Math.max(1, w - label.length - amountText.length);
        return label + ' '.repeat(gap) + amountText;
    }
    function rule(width) { return '-'.repeat(width || RECEIPT_WIDTH); }

    // The block from "Subtotal" down to "Change Due", as ROWS ({ label, value, kind }; a 'rule' row is the dashed line).
    // SC/PWD lines are hidden when they are zero. The receipt text and the Confirm Checkout box both read these rows,
    // so they always show the same lines.
    function totalsRows(r) {
        const out = [{ label: 'Subtotal', value: pesos(r.subtotal), kind: 'row' }];
        if (r.vatExempted > 0) {
            out.push({ label: 'Less: VAT Exemption',  value: pesos(-r.vatExempted),        kind: 'row' });
            out.push({ label: 'Net of VAT Exemption', value: pesos(r.netOfVatExemption),   kind: 'row' });
        }
        if (r.discount > 0) out.push({ label: 'Less: SC/PWD Discount (20%)', value: pesos(-r.discount), kind: 'row' });
        out.push({ kind: 'rule' });
        out.push({ label: 'TOTAL AMOUNT DUE', value: pesos(r.totalDue), kind: 'grand' });
        if (r.tendered !== undefined) {
            out.push({ label: 'Cash Tendered', value: pesos(r.tendered), kind: 'row' });
            out.push({ label: 'Change Due',    value: pesos(r.change),   kind: 'change' });
        }
        return out;
    }

    // The same block as printed text lines
    function totalsLines(r, width) {
        return totalsRows(r).map(x => (x.kind === 'rule' ? rule(width) : line(x.label, x.value, width)));
    }

    function breakdownLines(r, width) {
        return [
            'VAT BREAKDOWN',
            line('VATable Sales', pesos(r.vatableSales), width),
            line('VAT (12%)', pesos(r.vat), width),
            line('VAT-Exempt Sales', pesos(r.vatExemptSales), width)
        ];
    }

    return {
        CURRENCY_SYMBOL, RECEIPT_WIDTH, toCents, fromCents, toFixed2, amountText, pesos, divRound,
        computeReceipt, validateReceipt, allocate, itemDeductions, splitDeductions, itemNotes, line, rule, totalsRows, totalsLines, breakdownLines
    };
}));
