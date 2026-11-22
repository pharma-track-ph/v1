/* Shared column widths: ONE rule for every table in the system.
 *
 *   Each column is as wide as its LONGEST item (its heading or its widest cell, over the WHOLE dataset, not one page).
 *   Every pair of neighbouring columns gets the SAME gap. Spare width is shared equally between the gaps, so the table fills
 *   its container with even gutters. If the columns do not fit, the web table scrolls sideways; a PDF or Word page keeps every gap
 *   equal and wraps only the longest columns.
 *
 *   A column that holds only a button or an icon (no heading text, or a width written into the page) keeps its own width and takes
 *   no extra gap: spare width is shared between the other columns.
 *
 * The same file runs in the browser (window.TableLayout) and on the server (require), so the maths exists once.
 * Only column widths and the horizontal spacing between columns are decided here: nothing else about a table is touched. */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.TableLayout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // ======================================================================= the pure rule (browser + server)

    /** The widest line of a text that may have several lines (a title with a subtitle). `measure(line)` is the caller's own ruler. */
    function widestLine(text, measure) {
        return String(text ?? '').split('\n').reduce((widest, line) => Math.max(widest, measure(line)), 0);
    }

    /** The content width of every column: the widest of its heading, ALL its rows and its totals cell. */
    function measureColumns({ columns, rows, totalsRow = null, headerWidth, cellWidth, totalsWidth = null }) {
        const tw = totalsWidth || cellWidth;
        return columns.map((col, i) => {
            let widest = headerWidth(col, i);
            for (const row of rows) widest = Math.max(widest, cellWidth(row[i], i));
            if (totalsRow) widest = Math.max(widest, tw(totalsRow[i], i));
            return widest;
        });
    }

    /** Shrinks the LONGEST columns (not the short ones) until the contents add up to `target`: a date or a number keeps its
     *  width, and only long text wraps. */
    function capContent(content, target) {
        if (content.reduce((a, b) => a + b, 0) <= target) return content.slice();
        let lo = 0, hi = Math.max(...content);
        for (let k = 0; k < 50; k++) {
            const mid = (lo + hi) / 2;
            const total = content.reduce((a, c) => a + Math.min(c, mid), 0);
            if (total > target) hi = mid; else lo = mid;
        }
        return content.map(c => Math.min(c, lo));
    }

    /**
     * content: the widest item of each column.  available: the width to fill.
     * pad:     the cell padding on BOTH sides of one cell (it already separates neighbouring columns).
     * minGap:  the smallest distance wanted between the text of two neighbouring columns.
     * fixed:   booleans: a fixed column keeps its width and takes no extra gap after it.
     * onTooWide: 'scroll'   -> keep the minimum gap, the table is wider than `available` (a web table scrolls sideways)
     *            'compress' -> a page cannot scroll: first the gaps shrink EQUALLY (never below the padding); if the text itself does
     *                          not fit, every gap stays at the minimum and only the longest columns are narrowed (their text wraps)
     * Returns { widths, extra, total, fits, compressed, wrapped }. `extra` is the width added after each sharing column.
     */
    function layoutColumns(content, { available, pad = 0, minGap = 0, onTooWide = 'scroll', fixed = [] } = {}) {
        const n    = content.length;
        const base = content.map(w => w + pad);
        const sum  = base.reduce((a, b) => a + b, 0);
        if (n === 0) return { widths: [], extra: 0, total: 0, fits: true, compressed: false, wrapped: [] };
        if (n === 1) {
            const w = Math.max(available, base[0]);
            return { widths: [w], extra: 0, total: w, fits: base[0] <= available, compressed: false, wrapped: [false] };
        }

        // the boundaries that take part in the gap sharing: after every column except the last and the fixed ones
        const slots = [];
        for (let i = 0; i < n - 1; i++) if (!fixed[i]) slots.push(i);
        const G        = slots.length;
        const isSlot   = (i) => slots.includes(i);
        const extraMin = Math.max(0, minGap - pad);
        const needed   = sum + extraMin * G;
        const withExtra = (extra) => base.map((w, i) => (isSlot(i) ? w + extra : w));

        let extra = 0, widths, compressed = false, wrapped = base.map(() => false);
        if (needed <= available) {
            extra  = G ? (available - sum) / G : 0;          // spare width, shared equally between the gaps
            widths = withExtra(extra);
        } else if (onTooWide === 'scroll') {
            extra  = extraMin;                                // keep the minimum gap; the container scrolls
            widths = withExtra(extra);
        } else if (sum <= available) {
            extra  = G ? (available - sum) / G : 0;          // below the minimum, but the SAME gap everywhere
            widths = withExtra(extra);
            compressed = true;
        } else {
            // The text itself does not fit. Keep the padding and the minimum gap exactly as they are, and narrow only the longest
            // columns (their text wraps): the gaps stay equal, nothing is squeezed.
            const room = available - n * pad - G * extraMin;
            if (room > n * 20) {
                const capped = capContent(content, room);
                wrapped = capped.map((c, i) => c < content[i] - 0.01);
                extra   = extraMin;
                widths  = capped.map((c, i) => c + pad + (isSlot(i) ? extraMin : 0));
            } else {
                const k = available / sum;                    // an absurdly narrow page: shrink everything in proportion
                widths  = base.map(w => w * k);
                wrapped = base.map(() => true);
            }
            compressed = true;
        }
        const total = widths.reduce((a, b) => a + b, 0);
        return { widths, extra, total, fits: needed <= available, compressed, wrapped };
    }

    // ======================================================================= the web part (browser only)

    const MIN_GAP_PX = 32;     // what two cells' own padding (16 px + 16 px) already gives: never tighter than today
    const states = new WeakMap();
    let   uid    = 0;

    /** Natural width of every column (padding included), measured on a hidden copy of the table that holds EVERY row. */
    function measure(table, bodyHtml) {
        const host  = table.parentNode;
        const probe = document.createElement('table');
        probe.className = table.className;
        // the copy ignores the real table's own layout rules (a 100% width, a fixed layout, a minimum width): we want NATURAL widths
        probe.style.cssText = 'position:absolute;visibility:hidden;left:-99999px;top:0;width:max-content;min-width:0;max-width:none;table-layout:auto;';
        if (table.tHead) probe.appendChild(table.tHead.cloneNode(true));
        const body = document.createElement('tbody');
        body.innerHTML = bodyHtml != null ? bodyHtml : (table.tBodies[0] ? table.tBodies[0].innerHTML : '');
        probe.appendChild(body);
        // a "no records" row spans every column: it says nothing about any one column
        probe.querySelectorAll('td[colspan], th[colspan]').forEach(c => { if (c.parentNode && c.parentNode.parentNode === body) c.parentNode.remove(); });
        // measure on ONE line, but keep a cell that already truncates with an ellipsis exactly as it is (it is measured at its limit).
        // A cell that is allowed to wrap (two badges side by side) is still measured on one line: its natural width.
        probe.querySelectorAll('th, td').forEach(c => {
            const cs = getComputedStyle(c);
            if (!(cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap')) c.style.whiteSpace = 'nowrap';
        });
        host.appendChild(probe);
        const headRow = probe.tHead && probe.tHead.rows[0];
        const cells   = headRow ? Array.from(headRow.cells) : [];
        const widths  = cells.map(c => { const w = c.getBoundingClientRect().width; return w > 0 ? Math.ceil(w) + 4 : 0; });   // +4 px of slack: a fraction of a pixel must never clip a cell or make it wrap
        // a column with no heading text (a button or an arrow) or a width written into the page keeps its own width
        const fixed   = cells.map(c => !c.textContent.trim() || !!c.style.width);
        host.removeChild(probe);
        return { widths, fixed };
    }

    /** Writes the shared <colgroup> and the fixed layout: header and body can never disagree. */
    function apply(table) {
        const st = states.get(table);
        if (!st || !st.widths || !st.widths.length) return;
        const available = table.parentNode.clientWidth;
        if (!available) return;                                   // hidden for now (another tab): redone when it is shown
        const layout = layoutColumns(st.widths, { available, pad: 0, minGap: 0, onTooWide: 'scroll', fixed: st.fixed });

        // use the table's OWN colgroup when it has one (a second colgroup would be ignored by the browser)
        let group = table.querySelector(':scope > colgroup');
        if (!group) {
            group = document.createElement('colgroup');
            table.insertBefore(group, table.firstChild);
        }
        group.setAttribute('data-table-layout', '');
        while (group.children.length < layout.widths.length) group.appendChild(document.createElement('col'));
        while (group.children.length > layout.widths.length) group.removeChild(group.lastChild);
        layout.widths.forEach((w, i) => { group.children[i].style.width = w + 'px'; });
        table.style.tableLayout = 'fixed';
        table.style.width       = layout.total + 'px';
        table.style.minWidth    = '0';
        table.style.maxWidth    = 'none';

        // The shared gap sits at the RIGHT edge of every sharing column, whatever the cell's alignment: a right-aligned number column
        // would otherwise show it on its LEFT (and the space before the next column would be tighter than the others). It is added to
        // the right padding of that column's cells, with a rule scoped to this one table.
        if (!st.id) {
            st.id = ++uid;
            table.setAttribute('data-tl', String(st.id));
            st.style = document.createElement('style');
            document.head.appendChild(st.style);
        }
        if (!st.basePad && table.tHead && table.tHead.rows[0]) {
            st.basePad = Array.from(table.tHead.rows[0].cells).map(c => parseFloat(getComputedStyle(c).paddingRight) || 0);
        }
        const rules = [];
        layout.widths.forEach((w, i) => {
            if (i >= layout.widths.length - 1 || st.fixed[i] || !st.basePad) return;
            const sel = `table[data-tl="${st.id}"] > thead > tr > :nth-child(${i + 1}), table[data-tl="${st.id}"] > tbody > tr > :nth-child(${i + 1})`;
            rules.push(`${sel} { padding-right: ${st.basePad[i] + layout.extra}px !important; }`);
        });
        st.style.textContent = rules.join('\n');
    }

    /**
     * attach(table, { rowsHtml })   rowsHtml(): the HTML of EVERY row of the full dataset (not only the page on screen).
     *                               Leave it out for a table that already shows all of its rows.
     * Returns { refresh }: call refresh() when the DATA changes (loaded, added, edited, deleted, imported), and never for a page
     * change, a sort or a filter: those must not move a column.
     */
    function attach(table, { rowsHtml = null } = {}) {
        if (!table) return { refresh() {} };
        const st = { widths: null, fixed: [], rowsHtml, needsMeasure: false };
        states.set(table, st);

        const doRefresh = () => {
            const m = measure(table, st.rowsHtml ? st.rowsHtml() : null);
            // A table that is hidden right now (another tab, a closed section) measures as zero: that says nothing about its columns, so
            // wait and measure it when it is shown. (Using zeros would squeeze every word onto its own line.)
            if (!m.widths.length || m.widths.every(w => !w)) { st.needsMeasure = true; return; }
            st.needsMeasure = false;
            st.widths = m.widths;
            st.fixed  = m.fixed;
            apply(table);
        };

        if (typeof ResizeObserver !== 'undefined' && table.parentNode) {
            // the window changed, or the table was just shown: share the spare width again (and measure it if it was waiting)
            new ResizeObserver(() => { if (st.needsMeasure && table.parentNode.clientWidth) doRefresh(); else apply(table); }).observe(table.parentNode);
        }
        // The page's font may still be loading: measure again once it is ready, or the columns come out a little too narrow
        if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
            document.fonts.ready.then(() => { if (st.widths || st.needsMeasure) doRefresh(); });
        }
        return { refresh: doRefresh };
    }

    /** Renders EVERY row through the page's own render function, takes the HTML, then puts the page's current rows back.
     *  All in one go, so nothing flickers. (The page decides what a row looks like; this only asks it for all of them.) */
    function captureRows(tbody, renderFn, allRows, currentRows) {
        renderFn(allRows);
        const html = tbody.innerHTML;
        renderFn(currentRows);
        return html;
    }

    return { MIN_GAP_PX, widestLine, measureColumns, layoutColumns, capContent, measure, apply, attach, captureRows };
});
