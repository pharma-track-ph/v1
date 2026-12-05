// PharmaTrack - receipt.js - ONE receipt template, shared by
const Receipt = {
    // The receipt currently shown in the POS window
    current: null,

    esc(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    },

    /** Splits an order's stored discount into its two parts for display */
    splitDiscount(items, totalDiscount) {
        const groups = new Map();
        (items || []).forEach(i => {
            const key = i.product_name + '|' + (i.is_tax_exempt ? 1 : 0);
            const g = groups.get(key) || { grossC: 0, discC: 0, exempt: !!i.is_tax_exempt };
            g.grossC += Math.round(Number(i.subtotal) * 100);
            g.discC  += Math.round(Number(i.discount_amount) * 100);
            groups.set(key, g);
        });

        let vatExC = 0;
        groups.forEach(g => {
            if (g.discC > 0 && !g.exempt) {
                vatExC += g.grossC - Math.round(g.grossC * 100 / 112);
            }
        });

        const totalC = Math.round(Number(totalDiscount) * 100);
        vatExC = Math.min(vatExC, totalC);
        return { vatExemption: vatExC / 100, senior: (totalC - vatExC) / 100 };
    },

    /** Builds receipt data from a stored order (Sales Report row with its items). */
    fromOrder(order) {
        const num   = v => Number(v) || 0;
        const items = (order.items || []).map(i => ({
            product_name:    i.product_name,
            quantity:        num(i.quantity),
            unit_price:      num(i.unit_price),
            subtotal:        num(i.subtotal),
            is_tax_exempt:   num(i.is_tax_exempt),
            discount_amount: num(i.discount_amount),
            // empty for an order made before the flag existed (those keep their old receipt layout)
            is_scpwd:        (i.is_scpwd === null || i.is_scpwd === undefined) ? null : num(i.is_scpwd)
        }));

        const discount = num(order.discount);
        const hasVat   = num(order.vatable_sales) > 0 || num(order.vat_exempt_sales) > 0 || num(order.tax) > 0;

        let vatEx = null, senior = null;
        if (hasVat) {
            const split = this.splitDiscount(items, discount);
            vatEx  = split.vatExemption;
            senior = split.senior;
        }
        // A newer order: every item row carries its Senior/PWD flag (older orders have none). Its split is worked out again
        // from those rows with the SAME shared math the checkout used, so it cannot differ from what was printed the first time.
        if (items.length && items.every(i => i.is_scpwd !== null)) {
            const r = Money.computeReceipt(items.map(i => ({
                grossCents: Money.toCents(i.unit_price) * i.quantity,
                taxExempt:  !!i.is_tax_exempt,
                scpwd:      i.is_scpwd === 1
            })));
            vatEx  = Money.fromCents(r.vatExempted);
            senior = Money.fromCents(r.discount);
        }

        return {
            order_number:           order.order_number,
            transaction_number:     order.transaction_number || null,
            created_at:             order.created_at,
            cashier_name:           order.cashier_name,
            items,
            subtotal:               num(order.subtotal),
            discount,
            vat_exemption_discount: vatEx,
            senior_pwd_discount:    senior,
            tax:                    num(order.tax),
            vatable_sales:          hasVat ? num(order.vatable_sales)    : null,
            vat_exempt_sales:       hasVat ? num(order.vat_exempt_sales) : null,
            total:                  num(order.total),
            amount_tendered:        num(order.amount_tendered),
            change:                 num(order.change_amount),
            payment_method:         order.payment_method || 'cash',
            replaces_order_number:  order.parent_order_number || null
        };
    },

    // Characters per line on the printed receipt: the 58 mm printer's own text is 12 dots wide, so its 48 mm line holds 32.
    PRINT_WIDTH: 32,

    /** The receipt markup. `options.width` = characters per line for the text blocks (the printed receipt uses PRINT_WIDTH). */
    build(r, options = {}) {
        const esc   = v => this.esc(v);
        const money = v => Fmt.currency(v);
        const row   = (label, value, cls = '') =>
            `<div class="rc-row ${cls}"><span>${label}</span><span>${value}</span></div>`;

        // Everything below the product list is the receipt's fixed layout (amounts right-aligned). On screen it is 37 characters
        // wide; the PRINTED receipt is narrower (PRINT_WIDTH) to match the printer.
        const W = options.width || Money.RECEIPT_WIDTH, c = v => Money.toCents(v || 0);
        const hasSplit    = r.vat_exemption_discount != null;
        const vatExempted = hasSplit ? c(r.vat_exemption_discount) : 0;
        const calc = {
            subtotal: c(r.subtotal), vatExempted, netOfVatExemption: c(r.subtotal) - vatExempted,
            discount: hasSplit ? c(r.senior_pwd_discount) : c(r.discount),
            totalDue: c(r.total), tendered: c(r.amount_tendered), change: c(r.change),
            vatableSales: c(r.vatable_sales), vat: c(r.tax), vatExemptSales: c(r.vat_exempt_sales)
        };

        // Per-item labels and reduced values. A newer order (every item row carries its SC/PWD flag) splits the receipt's own
        // stored VAT-exempted and discount amounts across its lines, so the lines add up to the printed summary. An older order
        // keeps its old single tag and shows no per-item values. Display only: no total is touched.
        const rowsItems = r.items || [];
        const perItem = rowsItems.length > 0 && hasSplit && rowsItems.every(i => i.is_scpwd !== null && i.is_scpwd !== undefined);
        let split = null, lines = null;
        if (perItem) {
            lines = rowsItems.map(i => ({ grossCents: Money.toCents(i.unit_price) * Number(i.quantity), taxExempt: !!Number(i.is_tax_exempt), scpwd: Number(i.is_scpwd) === 1 }));
            split = Money.splitDeductions(lines, { vatExempted: calc.vatExempted, discount: calc.discount });
        }
        const items = rowsItems.map((i, idx) => {
            let extra = '';
            if (perItem) {
                extra = Money.itemNotes(lines[idx], split.vat[idx], split.discount[idx])
                    .map(n => `<div class="rc-row rc-note"><span>${esc(n.label)}</span><span>${esc(n.value)}</span></div>`).join('');
            } else if (Number(i.discount_amount) > 0) {
                extra = '<div class="rc-tag">Senior/PWD 20%</div>';
            }
            return `
            <div class="rc-item">
                <div class="rc-item-name">${esc(i.product_name)}</div>
                <div class="rc-row"><span>${i.quantity} x ${money(i.unit_price)}</span><span>${money(i.subtotal)}</span></div>
                ${extra}
            </div>`;
        }).join('');
        // The labels: an old receipt with no VAT split only knows ONE discount ("Discount", not "SC/PWD"), and on the narrower
        // printed receipt the long SC/PWD label is shortened so it still fits on one line with its amount
        const labelFor = (label) => {
            if (label !== 'Less: SC/PWD Discount (20%)') return label;
            if (!hasSplit) return 'Less: Discount';
            return W < Money.RECEIPT_WIDTH ? 'Less: SC/PWD 20%' : label;
        };
        const totalLines = Money.totalsRows(calc).map(x => (x.kind === 'rule' ? Money.rule(W) : Money.line(labelFor(x.label), x.value, W)));
        // TOTAL AMOUNT DUE and Change Due are bold, the label AND the amount.
        const BOLD_LINES = ['TOTAL AMOUNT DUE', 'Change Due'];
        let totalsBlock, vatBlock;
        if (options.width) {
            // PRINTED: fixed-width text lines (the printer's own column grid). Bold Courier has the same character width as
            // regular, so the layout and the right-aligned amounts do not move.
            totalsBlock = `<pre class="rc-mono">${totalLines.map(l => (BOLD_LINES.some(b => l.startsWith(b)) ? `<span class="rc-bold">${esc(l)}</span>` : esc(l))).join('\n')}</pre>`;
            vatBlock = r.vatable_sales != null
                ? `<div class="rc-sep"></div><pre class="rc-mono">${esc(Money.breakdownLines(calc, W).join('\n'))}</pre>` : '';
        } else {
            // ON SCREEN: real rows, so every label starts at the left edge and every amount ends on the SAME right edge as the
            // items' amounts above, and the dashed line spans the full width.
            const rowsHtml = Money.totalsRows(calc).map(x => {
                if (x.kind === 'rule') return '<div class="rc-sep"></div>';
                const label = labelFor(x.label);
                return row(esc(label), esc(x.value), BOLD_LINES.some(b => label.startsWith(b)) ? 'rc-bold' : '');
            }).join('');
            totalsBlock = `<div class="rc-totals">${rowsHtml}</div>`;
            vatBlock = r.vatable_sales != null
                ? `<div class="rc-sep"></div><div class="rc-totals"><div>VAT BREAKDOWN</div>` +
                  row('VATable Sales', esc(Money.pesos(calc.vatableSales))) +
                  row('VAT (12%)', esc(Money.pesos(calc.vat))) +
                  row('VAT-Exempt Sales', esc(Money.pesos(calc.vatExemptSales))) + `</div>` : '';
        }

        return `
        <div class="receipt">
            <div class="rc-center">
                <img class="rc-logo" src="../images/pharmatrack-logo.png" alt="">
                <div class="rc-brand">PharmaTrack</div>
                <div>Invoice</div>
                <div>${esc(Fmt.datetime(r.created_at))}</div>
            </div>
            <div class="rc-sep"></div>
            <div><strong>Invoice #:</strong> ${esc(r.order_number)}</div>
            ${r.transaction_number ? `<div><strong>Transaction No.:</strong> ${esc(r.transaction_number)}</div>` : ''}
            ${r.replaces_order_number ? `<div><strong>Replaces:</strong> ${esc(r.replaces_order_number)}</div>` : ''}
            <div><strong>Processed By:</strong> ${esc(r.cashier_name)}</div>
            <div class="rc-sep"></div>
            ${items}
            <div class="rc-sep"></div>
            ${totalsBlock}
            ${vatBlock}
            <div class="rc-sep"></div>
            <div>Payment: ${esc(String(r.payment_method || 'cash').toUpperCase())}</div>
            <div class="rc-center rc-thanks">
                Thank you for your purchase!<br>
                Please consult your pharmacist for medication advice.
            </div>
        </div>`;
    },

    /** Prints ONLY the receipt. */
    print(data) {
        let area = document.getElementById('receipt-print-area');
        if (!area) {
            area = document.createElement('div');
            area.id = 'receipt-print-area';
            document.body.appendChild(area);
        }
        area.innerHTML = this.build(data, { width: this.PRINT_WIDTH });

        const imagesReady = Promise.all(Array.from(area.querySelectorAll('img')).map(img =>
            img.complete ? Promise.resolve() : new Promise(resolve => { img.onload = img.onerror = resolve; })
        ));

        const cleanup = () => {
            document.body.classList.remove('printing-receipt');
            area.innerHTML = '';
            window.removeEventListener('afterprint', cleanup);
        };

        document.body.classList.add('printing-receipt');
        window.addEventListener('afterprint', cleanup);

        imagesReady.then(() => setTimeout(() => window.print(), 50));
    },

    /** Print button inside the POS receipt window */
    printCurrent() {
        if (this.current) this.print(this.current);
    }
};

window.Receipt = Receipt;
