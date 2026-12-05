// PharmaTrack - backup.js - Backup & Restore: manual backup, list, restore, delete
document.addEventListener('DOMContentLoaded', () => {
    if (!Auth.requireAuth(['super_admin'])) return;

    let backupsLoadedOnce = false;   // placeholders are only for the first load; later refreshes keep the table on screen (declared here, above the first loadBackups() call)
    const tbody          = document.getElementById('backup-tbody');
    const backupBtn       = document.getElementById('btn-backup-now');
    const lastRunEl        = document.getElementById('backup-last-run');
    const totalCountEl     = document.getElementById('backup-total-count');
    const timeInput        = document.getElementById('backup-schedule-time');
    const timeHint         = document.getElementById('backup-schedule-hint');
    const saveScheduleBtn  = document.getElementById('btn-save-schedule');
    const dateFrom         = document.getElementById('backup-date-from');
    const dateTo           = document.getElementById('backup-date-to');
    const dateBtn          = document.getElementById('btn-backup-date');

    // State (sort + pagination)
    let allBackups     = [];
    let backupSort      = null; // set once the table's sortable headers are wired up
    let backupPaginate  = null; // set once, alongside backupSort (see loadBackups)

    // Column widths (shared rule, tableLayout.js): measured from ALL backups, so Prev/Next and sorting never move a column
    let backupLayout = null, shownBackups = [];

    wireTimeInput();
    loadBackups();
    loadSchedule();

    backupBtn?.addEventListener('click', runManualBackup);
    saveScheduleBtn?.addEventListener('click', saveSchedule);

    // The date backup: a From and a To date, like the Reports page. Neither can go past today (Manila),
    // and the two calendars limit each other (To cannot be before From, From cannot be after To).
    if (dateFrom && dateTo) {
        const today = Fmt.todayManila();
        dateFrom.max = today; dateTo.max = today;
        dateFrom.value = today; dateTo.value = today;
        const sync = () => { dateTo.min = dateFrom.value || ''; dateFrom.max = dateTo.value || today; };
        dateFrom.addEventListener('change', sync); dateTo.addEventListener('change', sync);
        sync();
    }
    dateBtn?.addEventListener('click', runDateBackup);

    // Schedule - the time is typed (see below)

    // The automatic backup time is TYPED as 24-hour HH:MM (23:59, 02:30). The colon is added as you type.
    const TIME_24H = /^([01]\d|2[0-3]):[0-5]\d$/;

    function plainTime(hhmm) {
        const [h, m] = hhmm.split(':').map(Number);
        return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
    }

    function updateTimeHint() {
        if (!timeInput || !timeHint) return;
        const v = timeInput.value.trim();
        timeHint.textContent = !v ? '' : (TIME_24H.test(v)
            ? `Runs every day at ${plainTime(v)} (Manila time).`
            : 'Type the time as HH:MM in 24-hour format, for example 23:59 or 02:30.');
    }

    function wireTimeInput() {
        if (!timeInput) return;
        timeInput.addEventListener('input', () => {
            const digits = timeInput.value.replace(/\D/g, '').slice(0, 4);
            timeInput.value = digits.length > 2 ? digits.slice(0, 2) + ':' + digits.slice(2) : digits;
            updateTimeHint();
        });
        timeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveSchedule(); });
    }

    async function runDateBackup() {
        const start = dateFrom?.value, end = dateTo?.value, today = Fmt.todayManila();
        if (!start || !end)            { Toast.show('Select both dates.', 'warning'); return; }
        if (start > today || end > today) { Toast.show('Dates cannot be later than today.', 'warning'); return; }
        if (start > end)               { Toast.show('From date cannot be later than the To date.', 'warning'); return; }

        dateBtn.disabled = true;
        dateBtn.textContent = 'Backing up…';
        const result = await API.post('/backup/run-date', { start_date: start, end_date: end });
        dateBtn.disabled = false;
        dateBtn.textContent = 'Back up these dates';

        if (result?.success) { Toast.show(result.message, 'success'); loadBackups(); }
        else Toast.show(result?.message || 'Backup failed.', 'error');
    }

    async function loadSchedule() {
        const data = await API.get('/backup/schedule');
        if (data?.success) {
            if (timeInput) { timeInput.value = data.data.time || '23:59'; updateTimeHint(); }
        }
    }

    async function saveSchedule() {
        const time = (timeInput?.value || '').trim();
        if (!TIME_24H.test(time)) {
            Toast.show('Type the time as HH:MM in 24-hour format, for example 23:59.', 'warning');
            return;
        }

        saveScheduleBtn.disabled    = true;
        saveScheduleBtn.textContent = 'Saving…';

        const result = await API.put('/backup/schedule', { time });

        saveScheduleBtn.disabled    = false;
        saveScheduleBtn.textContent = 'Save time';

        if (result?.success) {
            Toast.show(result.message, 'success');
        } else {
            Toast.show(result?.message || 'Could not save schedule.', 'error');
        }
    }

    // Load list
    async function loadBackups() {
        const sk      = backupsLoadedOnce ? null : Skeleton.show(tbody, { kind: 'table', rows: 5, label: 'Loading backups' });
        const skStats = backupsLoadedOnce ? null : Skeleton.values(['backup-last-run', 'backup-total-count'], null);
        const data = await API.get('/backup');
        if (sk) sk.stop();
        if (skStats) skStats.stop();
        if (data?.success) backupsLoadedOnce = true;

        if (!data?.success) {
            Toast.show('Failed to load backups.', 'error');
            if (tbody) {
                tbody.innerHTML = `<tr><td colspan="4" class="text-center text-muted" style="padding:40px">
                    Could not load backups.</td></tr>`;
            }
            return;
        }

        allBackups = data.data || [];
        renderSummary(allBackups);

        if (!backupLayout && typeof TableLayout !== 'undefined' && tbody) {
            backupLayout = TableLayout.attach(tbody.closest('table'), {
                rowsHtml: () => TableLayout.captureRows(tbody, renderTable, allBackups, shownBackups)
            });
        }
        backupLayout?.refresh();

        // Sort operates on allBackups itself; getData
        if (!backupSort) {
            backupSort = TableSort.attach(document.querySelector('#backup-table thead'), {
                getData: () => allBackups,
                getValue: (row, key) => {
                    if (key === 'created_at') return new Date(row.created_at).getTime();
                    if (key === 'size') return parseFloat(row.size || 0);
                    return (row[key] || '').toString().toLowerCase();
                },
                onSorted: () => backupPaginate.resetToFirstPage()
            });
        }

        if (!backupPaginate) {
            backupPaginate = Paginate.attach(document.getElementById('backup-pagination'), {
                getData:  () => allBackups,
                onRender: (pageItems) => renderTable(pageItems),
                pageSize: 25
            });
        }

        // Always - TableSort's resort() unconditionally triggers onSorted regardless...
        backupSort.resort();
    }

    function renderSummary(list) {
        if (totalCountEl) totalCountEl.textContent = list.length;
        if (lastRunEl) {
            lastRunEl.textContent = list.length ? Fmt.datetime(list[0].created_at) : 'No backups yet';
        }
    }

    // Render table
    function renderTable(list) {
        shownBackups = list;
        if (!tbody) return;

        if (!allBackups.length) {
            tbody.innerHTML = `<tr><td colspan="4" class="text-center text-muted" style="padding:40px">
                No backups yet. Click "Back up now" to create the first one.</td></tr>`;
            return;
        }

        const activeKey = backupSort?.getCurrentSort().key;
        const tint = (key) => key === activeKey ? ' sort-col-tint' : '';

        tbody.innerHTML = list.map(b => `
            <tr>
                <td class="col-text sticky-col${tint('created_at')}">${Fmt.datetime(b.created_at)}</td>
                <td class="col-num${tint('size')}">${formatBytes(b.size)}</td>
                <td class="col-text${tint('triggered_by')}">${typeBadge(b.triggered_by, b.kind, b.filename)}</td>
                <td class="action-cell">
                    <div class="d-flex gap-8 row-actions">
                        <button class="btn btn-light btn-sm backup-action-btn btn-download" data-filename="${b.filename}" title="Download this backup file">Download</button>
                        ${b.kind === 'date' ? '' : `<button class="btn btn-light btn-sm backup-action-btn btn-restore"  data-filename="${b.filename}" title="Replace the current database with this backup">Restore</button>`}
                        <button class="btn btn-danger btn-sm backup-action-btn btn-delete"  data-filename="${b.filename}" title="Permanently delete this backup file">Delete</button>
                    </div>
                    <button class="kebab-trigger" data-filename="${b.filename}" title="More actions" aria-label="More actions">⋮</button>
                </td>
            </tr>
        `).join('');

        tbody.querySelectorAll('.btn-download').forEach(btn =>
            btn.addEventListener('click', () => downloadBackup(btn.dataset.filename)));
        tbody.querySelectorAll('.btn-restore').forEach(btn =>
            btn.addEventListener('click', () => confirmRestore(btn.dataset.filename)));
        tbody.querySelectorAll('.btn-delete').forEach(btn =>
            btn.addEventListener('click', () => confirmDelete(btn.dataset.filename)));
        // Touch-device equivalent of the three buttons above
        tbody.querySelectorAll('.kebab-trigger').forEach(btn => {
            const filename = btn.dataset.filename;
            const isDate   = allBackups.find(x => x.filename === filename)?.kind === 'date';   // a one-date backup is download-only
            attachKebabMenu(btn, [
                { label: 'Download', onClick: () => downloadBackup(filename) },
                ...(isDate ? [] : [{ label: 'Restore', onClick: () => confirmRestore(filename) }]),
                { label: 'Delete', danger: true, onClick: () => confirmDelete(filename) }
            ]);
        });
    }

    // "One date: Nov 19, 2026" or "Dates: Nov 1, 2026 - Nov 15, 2026", read from the file name (backup-date-<From>_to_<To>-...)
    function dateBadge(filename) {
        const m = String(filename || '').match(/^backup-date-(\d{4}-\d{2}-\d{2})_to_(\d{4}-\d{2}-\d{2})-/);
        if (!m) return 'Dates';
        const nice = d => Fmt.date(d + 'T00:00:00+08:00');
        return m[1] === m[2] ? `One date: ${nice(m[1])}` : `Dates: ${nice(m[1])} - ${nice(m[2])}`;
    }

    // The Type column is plain text (no pill)
    function typeBadge(triggeredBy, kind, filename) {
        const labels = {
            manual:                 'Manual',
            scheduled:               'Scheduled',
            'pre-restore-safety':    'Safety copy'
        };
        return kind === 'date' ? dateBadge(filename) : (labels[triggeredBy] || 'Manual');
    }

    // Manual backup
    async function runManualBackup() {
        backupBtn.disabled    = true;
        backupBtn.textContent = 'Backing up…';

        const result = await API.post('/backup/run', {});

        backupBtn.disabled    = false;
        backupBtn.textContent = 'Back up now';

        if (result?.success) {
            Toast.show(result.message, 'success');
            loadBackups();
        } else {
            Toast.show(result?.message || 'Backup failed.', 'error');
        }
    }

    // Restore
    async function confirmRestore(filename) {
        const confirmed = await TypedConfirm.show({
            title:       'Restore this backup?',
            message:     `This will replace all your current data with this backup.\nA safety copy of what you have now will be saved first.\n\nContinue?`,
            confirmText: 'Restore',
            danger:      true,
            finalMessage: 'This replaces ALL current data with this backup (a safety copy of the current data is saved first).'
        });
        if (!confirmed) return;

        Toast.show('Restoring… this may take a moment.', 'info');

        const result = await API.post(`/backup/${encodeURIComponent(filename)}/restore`, {});

        if (result?.success) {
            Toast.show('Restored.', 'success');
            loadBackups();
        } else {
            Toast.show(result?.message || 'Restore failed.', 'error');
        }
    }

    // Delete
    async function confirmDelete(filename) {
        const confirmed = await TypedConfirm.show({
            title:       'Delete backup',
            message:     `Delete this backup? This cannot be undone.`,
            confirmText: 'Delete'
        });
        if (!confirmed) return;

        const result = await API.delete(`/backup/${encodeURIComponent(filename)}`);

        if (result?.success) {
            Toast.show('Backup deleted.', 'success');
            loadBackups();
        } else {
            Toast.show(result?.message || 'Delete failed.', 'error');
        }
    }

    // Download - Uses fetch (not a plain <a href>) since the endpoint needs...
    async function downloadBackup(filename) {
        const config = typeof getRuntimeConfig === 'function' ? getRuntimeConfig() : CONFIG;
        const token  = Auth.getToken();

        Toast.show('Preparing download…', 'info');

        try {
            const res = await fetch(`${config.API_BASE}/backup/${encodeURIComponent(filename)}/download`, {
                headers: token ? { 'Authorization': `Bearer ${token}` } : {}
            });

            if (!res.ok) {
                // A real endpoint failure sends a JSON error body
                let message = 'Download failed.';
                try {
                    const errBody = await res.json();
                    if (errBody?.message) message = errBody.message;
                } catch (e) { /* not JSON - keep the generic message */ }
                Toast.show(message, 'error');
                return;
            }

            const blob = await res.blob();
            const url  = URL.createObjectURL(blob);
            const a    = document.createElement('a');
            a.href     = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        } catch (err) {
            // Genuine network-level failure (fetch() itself rejected) distinct...
            Toast.show('Download failed. Check your connection.', 'error');
        }
    }
});

// Utilities
function formatBytes(bytes) {
    if (!bytes) return '0 KB';
    const units = ['B', 'KB', 'MB', 'GB'];
    let val = bytes;
    let i   = 0;
    while (val >= 1024 && i < units.length - 1) {
        val /= 1024;
        i++;
    }
    return `${val.toFixed(val < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}
