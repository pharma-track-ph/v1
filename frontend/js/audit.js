// PharmaTrack - audit.js - Audit log viewer: paginated table, filters
document.addEventListener('DOMContentLoaded', () => {
    if (!Auth.requireAuth(['admin', 'super_admin'])) return;   // Admin sees only what Pharmacists did

    // State
    let allLogs      = [];
    let filteredLogs = [];
    let auditSort     = null; // set once the table's sortable headers are wired up
    let auditPaginate = null; // set once, right alongside auditSort (see loadAuditLogs)

    // Column widths (shared rule, tableLayout.js): measured from ALL loaded logs, so Prev/Next, sorting and filters never move a column
    let auditLayout = null, shownLogs = [];

    // DOM
    const tbody        = document.getElementById('audit-tbody');
    const pagination   = document.getElementById('pagination');
    const searchInput  = document.getElementById('audit-search');
    const actionFilter = document.getElementById('filter-action');
    const entityFilter = document.getElementById('filter-entity');
    const dateFilter   = document.getElementById('filter-date');
    if (dateFilter) dateFilter.max = Fmt.todayManila();   // no future dates on any calendar
    const clearBtn     = document.getElementById('btn-clear-filters');
    const refreshBtn   = document.getElementById('btn-refresh');

    // Boot
    loadAuditLogs();

    // Event listeners
    searchInput?.addEventListener('input',    applyFilters);
    actionFilter?.addEventListener('change',  applyFilters);
    entityFilter?.addEventListener('change',  applyFilters);
    dateFilter?.addEventListener('change',    applyFilters);
    clearBtn?.addEventListener('click',       clearFilters);
    refreshBtn?.addEventListener('click',     loadAuditLogs);

    // Suggests by cashier/user name
    SearchSuggest.attach(searchInput, {
        getItems:    () => allLogs,
        getLabel:    l => l.user_name || '',
        getSubLabel: l => (l.action || '').replace(/_/g, ' ')
    });

    // Export dropdown (Excel / PDF / Word) - Mirrors whatever filters are currently...
    const exportToggleBtn = document.getElementById('btn-export-toggle');
    const exportMenu       = document.getElementById('export-menu');

    exportToggleBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        exportMenu?.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
        if (exportMenu && !exportMenu.classList.contains('hidden') && !e.target.closest('#export-dropdown')) {
            exportMenu.classList.add('hidden');
        }
    });
    document.querySelectorAll('.export-menu-item').forEach(btn => {
        btn.addEventListener('click', () => {
            exportMenu?.classList.add('hidden');
            exportAuditLogs(btn.dataset.format);
        });
    });

    async function exportAuditLogs(format) {
        const params = new URLSearchParams();
        if (searchInput?.value.trim()) params.set('search', searchInput.value.trim());
        if (actionFilter?.value)       params.set('action', actionFilter.value);
        if (entityFilter?.value)       params.set('entity', entityFilter.value);
        if (dateFilter?.value)         params.set('date', dateFilter.value);

        Toast.show('Preparing report…', 'info');
        const config = typeof getRuntimeConfig === 'function' ? getRuntimeConfig() : CONFIG;
        const ok = await downloadAuthenticatedFile(
            `${config.API_BASE}/auth/audit-logs/export/${format}?${params.toString()}`,
            `PharmaTrack_Audit_Log.${format === 'excel' ? 'xlsx' : format === 'word' ? 'docx' : 'pdf'}`
        );
        if (!ok) Toast.show('Export failed. Check your connection.', 'error');
    }

    // Load audit logs from API
    async function loadAuditLogs() {
        if (tbody) {
            tbody.innerHTML = `<tr><td colspan="6" class="text-center" style="padding:40px">
                <div class="spinner" style="margin:0 auto"></div>
            </td></tr>`;
        }

        const data = await API.get('/auth/audit-logs?limit=500');

        if (!data?.success) {
            Toast.show('Failed to load audit logs.', 'error');
            if (tbody) {
                tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted" style="padding:40px">
                    Failed to load audit logs. Check your connection.
                </td></tr>`;
            }
            return;
        }

        allLogs = data.data || [];
        renderStats();

        if (!auditLayout && typeof TableLayout !== 'undefined') {
            auditLayout = TableLayout.attach(document.getElementById('audit-table'), {
                // renderTable looks at the FILTERED list, so for the moment of measuring every log counts
                rowsHtml: () => {
                    const keep = filteredLogs;
                    filteredLogs = allLogs;
                    const html = TableLayout.captureRows(tbody, renderTable, allLogs, shownLogs);
                    filteredLogs = keep;
                    return html;
                }
            });
        }
        auditLayout?.refresh();

        // Sorting operates on allLogs ITSELF...
        if (!auditSort) {
            auditSort = TableSort.attach(document.querySelector('#audit-table thead'), {
                getData: () => allLogs,
                getValue: (row, key) => {
                    if (key === 'created_at') return new Date(row.created_at).getTime();
                    if (key === 'entity_id')  return row.entity_id != null ? String(row.entity_id) : null;
                    return (row[key] || '').toString().toLowerCase();
                },
                onSorted: applyFilters // already re-derives filteredLogs, resets to page 1
            });
        } else {
            auditSort.resort();
        }

        // Paginate operates on filteredLogs (the current search/filter view)
        if (!auditPaginate) {
            auditPaginate = Paginate.attach(pagination, {
                getData:  () => filteredLogs,
                onRender: (pageItems) => renderTable(pageItems),
                pageSize: 25
            });
        }
        applyFilters();
    }

    // Stats bar
    function renderStats() {
        const today = Fmt.todayManila();   // Manila's date (the browser's UTC date is a day behind from midnight to 8 AM)

        const todayLogs    = allLogs.filter(l => l.created_at?.startsWith(today));
        const loginCount   = todayLogs.filter(l => l.action?.includes('LOGIN')).length;
        const editCount    = todayLogs.filter(l => l.action?.includes('UPDATE') || l.action?.includes('CREATE') || l.action?.includes('CHANGE')).length;
        const deleteCount  = todayLogs.filter(l => l.action?.includes('DELETE') || l.action?.includes('REMOVE')).length;

        const statTotal   = document.getElementById('stat-total');
        const statLogins  = document.getElementById('stat-logins');
        const statEdits   = document.getElementById('stat-edits');
        const statDeletes = document.getElementById('stat-deletes');

        if (statTotal)   statTotal.textContent   = allLogs.length;
        if (statLogins)  statLogins.textContent  = loginCount;
        if (statEdits)   statEdits.textContent   = editCount;
        if (statDeletes) statDeletes.textContent = deleteCount;
    }

    // Filtering
    function applyFilters() {
        const term   = searchInput?.value.toLowerCase().trim() || '';
        const action = actionFilter?.value || '';
        const entity = entityFilter?.value || '';
        const date   = dateFilter?.value   || '';

        filteredLogs = allLogs.filter(log => {
            const matchText = !term || (
                log.user_name?.toLowerCase().includes(term) ||
                log.action?.toLowerCase().includes(term)    ||
                log.entity?.toLowerCase().includes(term)
            );
            const matchAction = !action || log.action?.startsWith(action);
            const matchEntity = !entity || log.entity === entity;
            const matchDate   = !date   || log.created_at?.startsWith(date);

            return matchText && matchAction && matchEntity && matchDate;
        });

        // resetToFirstPage() re-slices filteredLogs for page 1 and calls renderTable...
        auditPaginate.resetToFirstPage();
    }

    function clearFilters() {
        if (searchInput)  searchInput.value  = '';
        if (actionFilter) actionFilter.value = '';
        if (entityFilter) entityFilter.value = '';
        if (dateFilter)   dateFilter.value   = '';
        applyFilters();
    }

    // Display-only maps - underlying values in the database/logic

    const ENTITY_LABELS = {
        products:       'Product',
        users:          'User',
        orders:         'Order',
        order_items:    'Order Item',
        cash_sessions:  'Cash Session',
        cash_movements: 'Cash Movement',
        audit_logs:     'Audit Log'
    };

    function entityLabel(entity) {
        if (!entity) return '—';
        return ENTITY_LABELS[entity] || entity.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    }

    // Render table
    function renderTable(pageItems) {
        shownLogs = pageItems;
        if (!tbody) return;

        if (!filteredLogs.length) {
            tbody.innerHTML = `
                <tr><td colspan="6">
                    <div class="empty-audit">
                        <div>No audit logs found for the selected filters.</div>
                    </div>
                </td></tr>`;
            return;
        }

        const activeKey = auditSort?.getCurrentSort().key;
        const tint = (key) => key === activeKey ? ' sort-col-tint' : '';

        tbody.innerHTML = pageItems.map((log) => {
            const badgeHtml = getActionBadge(log.action);
            const roleLabelText = log.user_role ? `<span style="font-size:0.68rem;color:var(--secondary);margin-left:4px">(${roleLabel(log.user_role)})</span>` : '';

            return `
            <tr>
                <td>
                    <button class="btn-expand" data-id="${log.id}" title="View details">▶</button>
                </td>
                <td class="col-text sticky-col${tint('created_at')}" style="white-space:nowrap;font-size:0.83rem">${Fmt.datetime(log.created_at)}</td>
                <td class="col-text${tint('user_name')}">
                    <span class="fw-600">${escHtml(log.user_name || '—')}</span>${roleLabelText}
                </td>
                <td class="col-text${tint('action')}">${badgeHtml}</td>
                <td class="col-text${tint('entity')}" style="font-size:0.83rem">${entityLabel(log.entity)}</td>
                <td class="col-text${tint('entity_id')}" style="font-size:0.83rem;color:var(--secondary)">${log.entity_id || '—'}</td>
            </tr>
            <tr class="detail-row hidden" id="detail-${log.id}">
                <td colspan="6">
                    <strong style="font-size:0.82rem">Details:</strong>
                    ${formatDetails(log)}
                </td>
            </tr>`;
        }).join('');

        // Wire expand buttons
        tbody.querySelectorAll('.btn-expand').forEach(btn => {
            btn.addEventListener('click', () => {
                const id        = btn.dataset.id;
                const detailRow = document.getElementById(`detail-${id}`);
                if (!detailRow) return;

                const isHidden = detailRow.classList.contains('hidden');
                detailRow.classList.toggle('hidden', !isHidden);
                btn.textContent = isHidden ? '▼' : '▶';
            });
        });
    }

    // Action badge
    function getActionBadge(action) {
        if (!action) return '<span class="action-badge DEFAULT">—</span>';

        let cls = 'DEFAULT';
        if (action.includes('CREATE') || action.includes('IMPORT')) cls = 'CREATE';
        else if (action.includes('UPDATE') || action.includes('CHANGE'))                          cls = 'UPDATE';
        else if (action.includes('DELETE') || action.includes('REMOVE'))                          cls = 'DELETE';
        else if (action.includes('LOGIN'))                           cls = 'LOGIN';
        else if (action.includes('CHECKOUT'))                        cls = 'CHECKOUT';

        const label = action.replace(/_/g, ' ');
        return `<span class="action-badge ${cls}">${escHtml(label)}</span>`;
    }

    // Format details JSON
    function detailGrid(rows) {
        return `<div class="detail-grid">${rows.map(([label, value]) =>
            `<div class="detail-row-item"><span class="detail-label">${label}</span><span class="detail-value">${value}</span></div>`
        ).join('')}</div>`;
    }

    function prettyLabel(key) {
        return String(key).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    }

    function formatDetails(log) {
        const raw = log.details;
        let parsed;
        try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { parsed = null; }

        if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).length === 0) {
            return '<span class="text-muted">No additional details.</span>';
        }

        const action = log.action || '';

        if (action === 'OPEN_CASH_SESSION') {
            return detailGrid([['Opening Cash', Fmt.currency(parsed.opening_cash)]]);
        }

        if (action === 'CLOSE_CASH_SESSION') {
            const variance = parseFloat(parsed.variance || 0);
            const label = variance === 0 ? 'Balanced' : variance > 0 ? 'Overage' : 'Shortage';
            const color = variance === 0 ? 'var(--success)' : variance > 0 ? '#92400e' : 'var(--danger)';
            return detailGrid([
                ['Expected Cash', Fmt.currency(parsed.expected)],
                ['Actual Cash', Fmt.currency(parsed.actual)],
                ['Variance', `<span style="color:${color}">${Fmt.currency(Math.abs(variance))} (${label})</span>`]
            ]);
        }

        if (action === 'CASH_IN' || action === 'CASH_OUT') {
            return detailGrid([
                ['Amount', Fmt.currency(parsed.amount)],
                ['Reason', escHtml(parsed.reason || '—')]
            ]);
        }

        if (action === 'VOID_ORDER') {
            const rows = [
                ['Order #', escHtml(parsed.order_number || '—')],
                ['Total', Fmt.currency(parsed.total)]
            ];
            // A partial void records what was voided, the refund and the new receipt
            if (parsed.partial) {
                rows.push(['Type', 'Partial void']);
                rows.push(['Voided', escHtml((parsed.voided_items || []).map(v => `${v.name} x${v.quantity}`).join(', ') || '—')]);
                rows.push(['Refund', Fmt.currency(parsed.refund_amount)]);
                rows.push(['New Receipt', escHtml(parsed.replacement_order_number || '—')]);
            }
            if (parsed.original_cashier) rows.push(['Rung Up By', escHtml(parsed.original_cashier)]);
            if (parsed.approved_by)      rows.push(['Approved By', escHtml(parsed.approved_by)]);
            // What happened to the refund money and to any units that could not...
            if (parsed.refund) {
                const rf = parsed.refund;
                if (rf.recorded) {
                    rows.push(['Refund Recorded', escHtml(Fmt.currency(rf.amount) + ' out of the voider\'s register' + (rf.original_register_open ? ', and back in to the other open register' : ''))]);
                } else if (rf.reason === 'no_open_register') {
                    rows.push(['Refund Recorded', 'No - the voider had no open register']);
                } else if (rf.reason === 'same_register') {
                    rows.push(['Refund Recorded', 'Not needed - the sale was in the voider\'s own register']);
                }
            }
            (parsed.stock_notes || []).forEach(n => {
                const units = `${n.qty} unit${n.qty === 1 ? '' : 's'} of ${n.name}`;
                const text = n.status === 'revived'         ? `${units} brought back as an Item No. (expires ${n.expiry})`
                           : n.status === 'merged'          ? `${units} added to the Item No. that expires ${n.expiry}`
                           : n.status === 'product_deleted' ? `${units} not added back - the product was deleted`
                           : null;
                if (text) rows.push(['Stock', escHtml(text)]);
            });
            if (parsed.requested_by) rows.push(['Requested By (Pharmacist)', escHtml(parsed.requested_by)]);
            return detailGrid(rows);
        }

        // The replacement receipt issued by a partial void
        if (action === 'PARTIAL_VOID_RECEIPT') {
            return detailGrid([
                ['Order #', escHtml(parsed.order_number || '—')],
                ['Replaces', escHtml(parsed.replaces || '—')],
                ['Total', Fmt.currency(parsed.total)],
                ['Refund', Fmt.currency(parsed.refund_amount)]
            ]);
        }

        if (action === 'CHANGE_USER_ROLE') {
            return detailGrid([
                ['User', escHtml(parsed.user || '—')],
                ['Role', escHtml(roleLabel(parsed.from_role)) + ' &rarr; ' + escHtml(roleLabel(parsed.to_role))]
            ]);
        }

        if (action === 'CHANGE_USER_STATUS') {
            const statusLabel = s => s === 'active' ? 'Active' : s === 'inactive' ? 'Inactive' : (s || '—');
            return detailGrid([
                ['User', escHtml(parsed.user || '—')],
                ['Status', escHtml(statusLabel(parsed.from_status)) + ' &rarr; ' + escHtml(statusLabel(parsed.to_status))]
            ]);
        }

        if (action === 'CHANGE_OWN_EMAIL') {
            return detailGrid([
                ['Old Email', escHtml(parsed.old_email || '—')],
                ['New Email', escHtml(parsed.new_email || '—')]
            ]);
        }

        if (action === 'CHECKOUT') {
            return detailGrid([
                ['Order #', escHtml(parsed.order_number || '—')],
                ['Total', Fmt.currency(parsed.total)]
            ]);
        }

        if (action === 'IMPORT_INVENTORY') {
            return detailGrid([
                ['Inserted', parsed.inserted != null ? parsed.inserted : 0],
                ['Updated', parsed.updated != null ? parsed.updated : 0],
                ['Errors', (parsed.errors || []).length]
            ]);
        }

        // Inventory removals.
        if (action === 'REMOVE_ITEM') {
            const why = String(parsed.reason || '');
            return detailGrid([
                ['Product',          escHtml(parsed.product || '\u2014')],
                ['Item No.',         escHtml(parsed.item_no ?? '\u2014')],
                ['Units Removed',    escHtml(parsed.units ?? '\u2014')],
                ['Expiry Date',      parsed.expiry_date ? escHtml(Fmt.date(parsed.expiry_date)) : '\u2014'],
                ['Reason',           escHtml(why ? why.charAt(0).toUpperCase() + why.slice(1) : '\u2014')],
                ['Only Item No.?',   parsed.last_item ? 'Yes - the product stayed in Inventory' : 'No'],
                ['Kept in Database', parsed.kept_in_database ? 'Yes' : 'No']
            ]);
        }

        if (action === 'DELETE_ITEM') {
            return detailGrid([
                ['Product',     escHtml(parsed.product || '\u2014')],
                ['Item No.',    escHtml(parsed.item_no ?? '\u2014')],
                ['Units',       escHtml(parsed.units ?? '\u2014')],
                ['Expiry Date', parsed.expiry_date ? escHtml(Fmt.date(parsed.expiry_date)) : '\u2014']
            ]);
        }

        if (action === 'DELETE_PRODUCT') {
            return detailGrid([
                ['Product',        escHtml(parsed.product || '\u2014')],
                ['Item Nos',       escHtml(parsed.item_nos ?? '\u2014')],
                ['Units In Stock', escHtml(parsed.units_in_stock ?? '\u2014')],
                ['Expired Units',  escHtml(parsed.expired_units ?? '\u2014')]
            ]);
        }

        if (action === 'UPDATE_PRODUCT' && parsed.before && parsed.after) {
            const changed = Object.keys(parsed.after).filter(function(k) {
                const b = parsed.before[k] == null ? '' : parsed.before[k];
                const a = parsed.after[k]  == null ? '' : parsed.after[k];
                return String(b) !== String(a);
            });
            if (!changed.length) return '<span class="text-muted">No fields changed.</span>';
            return detailGrid(changed.map(function(k) {
                const displayVal = v => k === 'role' ? roleLabel(v) : (v || '—');
                return [prettyLabel(k), escHtml(displayVal(parsed.before[k])) + ' → ' + escHtml(displayVal(parsed.after[k]))];
            }));
        }

        if (action === 'CREATE_PRODUCT') {
            return detailGrid(
                Object.entries(parsed)
                    .filter(function(entry) { return entry[0] !== 'description'; })
                    .map(function(entry) { return [prettyLabel(entry[0]), escHtml(entry[1] || '—')]; })
            );
        }

        // Generic fallback for any action without a dedicated handler above
        return detailGrid(Object.entries(parsed).map(function(entry) {
            const k = entry[0], v = entry[1];
            if (k === 'role' || k.endsWith('_role')) {
                return [prettyLabel(k), escHtml(roleLabel(v))];
            }
            const display = (typeof v === 'object' && v !== null) ? JSON.stringify(v) : v;
            return [prettyLabel(k), escHtml(display == null ? '—' : display)];
        }));
    }

    // Pagination - Pagination is now handled entirely by main.js's shared Paginate...

});

// Utilities
function escHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}