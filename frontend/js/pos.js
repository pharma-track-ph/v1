// PharmaTrack - pos.js - Point of Sale: product search, barcode sim, cart, checkout
document.addEventListener('DOMContentLoaded', () => {
    // Cashier, admin, and super_admin can access POS
    if (!Auth.requireAuth(['cashier', 'admin', 'super_admin'])) return;

    // The cart's VAT / Senior-PWD math is the SHARED module (js/money.js): the same code the server runs, so the
    // total shown here is the total that is stored.

    const cart = {
        items:            [],    // Array of { product, quantity }
        discountEnabled:  false, // true = flat 20% discount applied
        paymentMethod:    'cash',
        amountTendered:   0,

        addItem(product, qty = 1) {
            const existing = this.items.find(i => i.product.id === product.id);
            if (existing) {
                existing.quantity += qty;
            } else {
                this.items.push({ product, quantity: qty, seniorPwd: false });
            }
            renderCart();
            saveCartToStorage();
        },

        removeItem(productId) {
            this.items = this.items.filter(i => i.product.id !== productId);
            renderCart();
            saveCartToStorage();
        },

        updateQty(productId, delta) {
            const item = this.items.find(i => i.product.id === productId);
            if (!item) return;
            item.quantity += delta;
            if (item.quantity <= 0) this.removeItem(productId);
            else { renderCart(); saveCartToStorage(); }
        },

        // Directly setting a quantity...
        setQty(productId, newQty) {
            const item = this.items.find(i => i.product.id === productId);
            if (!item) return;

            newQty = parseInt(newQty);

            if (isNaN(newQty) || newQty < 1) {
                this.removeItem(productId);
                return;
            }

            if (newQty > item.product.stock_quantity) {
                Toast.show(`Only ${item.product.stock_quantity} units of ${item.product.name} available.`, 'warning');
                newQty = item.product.stock_quantity;
            }

            item.quantity = newQty;
            renderCart();
            saveCartToStorage();
        },

        // Totals come from the shared receipt math: ONE computation for the whole cart, in whole centavos
        _calc() {
            const lines = this.items.map(i => ({
                grossCents: Money.toCents(i.product.price) * i.quantity,
                taxExempt:  Number(i.product.is_tax_exempt) === 1,
                scpwd:      this.discountEnabled || i.seniorPwd === true
            }));
            return Money.computeReceipt(lines);
        },
        get subtotal()  { return this._calc().subtotal / 100; },
        get discount()  { return this._calc().totalDeduction / 100; },
        get total()     { return Math.max(0, this._calc().totalDue / 100); },
        get vatAmount() { return this._calc().vat / 100; },
        get change()    { return this.amountTendered - this.total; },
        get isEmpty()   { return !this.items.length; },

        clear() {
            this.items = [];
            this.discountEnabled = false;
            this.amountTendered = 0;
            this.paymentMethod = 'cash';
            resetPaymentUI();   // the boxes on screen too, not just the numbers behind them
            renderCart();
            saveCartToStorage();
            setCartExpanded(false); // back to the compact peek bar on mobile
        }
    };

    // Cash register state - null means no OPEN session for this cashier
    let currentCashSession = null;

    // Cart persistence - This is a traditional multi-page app, not a single-page app
    const CART_STORAGE_KEY = 'pharmatrack_pos_cart';

    function saveCartToStorage() {
        try {
            sessionStorage.setItem(CART_STORAGE_KEY, JSON.stringify({
                items:           cart.items,
                discountEnabled: cart.discountEnabled,
                paymentMethod:   cart.paymentMethod,
                amountTendered:  cart.amountTendered
            }));
        } catch (e) { /* storage unavailable/full */ }
    }

    function loadCartFromStorage() {
        try {
            const raw = sessionStorage.getItem(CART_STORAGE_KEY);
            if (!raw) return;
            const saved = JSON.parse(raw);
            cart.items           = saved.items           || [];
            cart.discountEnabled = saved.discountEnabled || false;
            cart.paymentMethod   = saved.paymentMethod    || 'cash';
            cart.amountTendered  = saved.amountTendered   || 0;
        } catch (e) { /* corrupted data - just start fresh */ }
    }

    // After a sale (or Clear) the paying-customer controls go back to a blank slate
    function resetPaymentUI() {
        if (tenderedInput) tenderedInput.value = '';
        if (discountToggle) {
            discountToggle.classList.remove('active');
            discountToggle.setAttribute('aria-pressed', 'false');
        }
        document.querySelectorAll('.pay-method-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.method === 'cash');
        });
    }

    // Syncs the DOM controls (which aren't part of the `cart` object itself)...
    function restoreCartUI() {
        if (discountToggle) {
            discountToggle.classList.toggle('active', cart.discountEnabled);
            discountToggle.setAttribute('aria-pressed', String(cart.discountEnabled));
        }
        if (tenderedInput && cart.amountTendered) {
            tenderedInput.value = cart.amountTendered;
        }
        document.querySelectorAll('.pay-method-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.method === cart.paymentMethod);
        });
        renderCart();
    }

    // DOM References
    const posSearchBar    = document.getElementById('pos-search-bar');
    const searchInput     = document.getElementById('pos-search');
    const cartItemsEl     = document.getElementById('cart-items');
    const cartCountEl     = document.getElementById('cart-count');
    const tdRowsEl        = document.getElementById('td-rows');        // Transaction Details: Subtotal ... TOTAL AMOUNT DUE
    const tdBreakdownEl   = document.getElementById('td-breakdown');   // Transaction Details: VATable Sales, VAT, VAT-Exempt Sales
    const totalEl         = document.getElementById('cart-total');     // the total shown on the mobile peek bar
    const changeEl        = document.getElementById('change-display');
    const discountToggle  = document.getElementById('discount-toggle');
    const tenderedInput   = document.getElementById('amount-tendered');

    // The category dropdown is gone (there are no product cards to filter any more). A category an older version saved in this
    // browser would otherwise keep narrowing the search without any way to see or clear it, so the saved value is removed.
    try { sessionStorage.removeItem('pharmatrack_pos_category'); } catch (e) { /* storage unavailable */ }

    // The product list and the id of the latest reload: declared HERE, above the "Boot" lines, because loading starts there
    let allProducts = [];
    let loadTicket  = 0;
    const checkoutBtn     = document.getElementById('btn-checkout');
    const clearCartBtn    = document.getElementById('btn-clear-cart');
    const voidBtn         = document.getElementById('btn-void');

    let registerLoadedOnce = false;   // the placeholder is only for the first load; later refreshes keep the strip as it is (declared here, above the first loadCashSession() call)
    const registerStrip   = document.getElementById('register-strip');
    const registerBlocker = document.getElementById('register-blocker');
    const posLayout       = document.getElementById('pos-layout');

    // Mobile cart peek/expand controls
    const cartPanel        = document.querySelector('.pos-right');
    const cartToggleBtn    = document.getElementById('cart-toggle-btn');
    const cartToggleIcon   = document.getElementById('cart-toggle-icon');
    const cartMobileOverlay= document.getElementById('cart-mobile-overlay');

    // Mobile cart peek/expand - Toggles the cart between its compact "peek" bar...
    function setCartExpanded(expanded) {
        if (!cartPanel) return;
        cartPanel.classList.toggle('cart-expanded', expanded);
        cartToggleBtn?.setAttribute('aria-expanded', String(expanded));
        cartToggleBtn?.setAttribute('aria-label', expanded ? 'Collapse cart' : 'Expand cart');
        if (cartToggleIcon) cartToggleIcon.textContent = expanded ? '▼' : '▲';
        cartMobileOverlay?.classList.toggle('active', expanded);
    }

    cartToggleBtn?.addEventListener('click', () => {
        setCartExpanded(!cartPanel.classList.contains('cart-expanded'));
    });

    cartMobileOverlay?.addEventListener('click', () => setCartExpanded(false));

    // Boot
    loadCartFromStorage();
    loadPOSProducts();
    // After a refresh, put the person back in the register window they had open
    PageState.onRestore('open-register-modal',  () => { if (!currentCashSession) document.getElementById('btn-open-register')?.click(); });
    PageState.onRestore('cash-in-modal',        () => { if (currentCashSession)  document.getElementById('btn-cash-in')?.click(); });
    PageState.onRestore('cash-out-modal',       () => { if (currentCashSession)  document.getElementById('btn-cash-out')?.click(); });
    PageState.onRestore('close-register-modal', () => { if (currentCashSession)  document.getElementById('btn-close-register')?.click(); });
    loadCashSession().then(() => PageState.restore());
    restoreCartUI();

    // Changes the server refused...
    SyncIssues.mount('pos');
    const FailedSyncPanel = { refresh: () => SyncIssues.refresh() };

    // Pending Sales (offline checkouts waiting to reach the server) Lists every sale...
    const PendingPanel = {
        isOpen:          false,
        busy:            false,
        syncedThisVisit: [],   // rows that synced while the list was open
        notes:           new Map(),   // queue id -> last "will retry" message

        async refresh() {
            const { total, failed } = await OfflineAPI.getPendingCheckoutCount(Auth.getUser()?.id);
            this.renderButton(total, failed);
            if (this.isOpen) this.renderList();
        },

        renderButton(total, failed) {
            let btn = document.getElementById('pending-sales-banner');
            if (total > 0) {
                if (!btn) {
                    btn = document.createElement('button');
                    btn.id   = 'pending-sales-banner';
                    btn.type = 'button';
                    btn.addEventListener('click', () => this.openModal());
                    document.body.appendChild(btn);
                }
                btn.className   = 'pending-sales-banner' + (failed > 0 ? ' has-failed' : '');
                btn.textContent = failed > 0
                    ? `Pending sales (${total}) - ${failed} failed`
                    : `Pending sales (${total})`;
            } else if (btn) {
                btn.remove();
            }
        },

        ensureModal() {
            if (document.getElementById('pending-sales-modal')) return;
            const overlay = document.createElement('div');
            overlay.className = 'modal-overlay';
            overlay.id = 'pending-sales-modal';
            overlay.innerHTML = `
                <div class="modal modal-sev modal-sev-warning modal-md">
                    <div class="modal-header">
                        <h3>Pending sales</h3>
                        <button class="btn-close" id="btn-close-pending-sales">X</button>
                    </div>
                    <div class="modal-body" id="pending-sales-body" style="max-height:60vh;overflow-y:auto"></div>
                    <div class="modal-footer pending-sales-footer">
                        <span class="pending-sales-status" id="pending-sales-status"></span>
                        <button class="btn btn-light" id="btn-close-pending-sales-2">Close</button>
                        <button class="btn btn-primary" id="btn-sync-all-pending">Sync all</button>
                    </div>
                </div>`;
            document.body.appendChild(overlay);

            document.getElementById('btn-close-pending-sales')?.addEventListener('click', () => this.closeModal());
            document.getElementById('btn-close-pending-sales-2')?.addEventListener('click', () => this.closeModal());
            document.getElementById('btn-sync-all-pending')?.addEventListener('click', () => this.runSync());

            document.getElementById('pending-sales-body')?.addEventListener('click', async (e) => {
                const btn = e.target.closest('button');
                if (!btn || this.busy) return;
                const id = parseInt(btn.dataset.id);

                if (btn.classList.contains('btn-pending-sync')) {
                    this.runSync({ id });
                } else if (btn.classList.contains('btn-pending-retry')) {
                    const newId = await OfflineAPI.retryFailedCheckout(id);
                    if (newId != null) this.runSync({ id: newId });
                } else if (btn.classList.contains('btn-pending-dismiss')) {
                    const ok = await TypedConfirm.show({
                        title:       'Dismiss this sale',
                        message:     'This sale was never recorded. Dismissing removes it from this list for good, so only do it if the sale was handled another way.',
                        confirmText: 'Dismiss sale'
                    });
                    if (!ok) return;
                    await OfflineAPI.clearFailedSync(id);
                    this.refresh();
                }
            });
        },

        async openModal() {
            this.ensureModal();
            this.syncedThisVisit = [];
            this.isOpen = true;
            this.setStatus('');
            Modal.open('pending-sales-modal');
            await this.renderList();
        },

        closeModal() {
            this.isOpen = false;
            this.syncedThisVisit = [];
            Modal.close('pending-sales-modal');
            this.refresh();
        },

        setStatus(text) {
            const el = document.getElementById('pending-sales-status');
            if (el) el.textContent = text;
        },

        setBusy(isBusy) {
            document.getElementById('pending-sales-body')?.querySelectorAll('button')
                .forEach(b => { b.disabled = isBusy; });
            const all = document.getElementById('btn-sync-all-pending');
            if (all) { all.disabled = isBusy; all.textContent = isBusy ? 'Syncing…' : 'Sync all'; }
        },

        // Syncs one queued sale (id given) or everything queued (no id)
        async runSync({ id = null } = {}) {
            if (this.busy) return;

            if (!offlineSync.isOnline) {
                this.setStatus("You're offline. Pending sales sync by themselves when the connection returns.");
                return;
            }

            this.busy = true;
            this.setBusy(true);
            this.setStatus('');

            // Snapshot first: a sale that syncs disappears from storage
            const before = await OfflineAPI.getPendingCheckouts();

            try {
                const outcome = id == null ? await offlineSync.processSyncQueue() : await offlineSync.syncOne(id);

                if (outcome.skipped === 'busy') {
                    this.setStatus('A sync is already running. Try again in a moment.');
                } else if (outcome.skipped === 'offline') {
                    this.setStatus("You're offline. Pending sales sync by themselves when the connection returns.");
                } else {
                    (outcome.results || []).forEach(res => {
                        if (res.endpoint !== '/pos/checkout') return;
                        const row = before.find(r => r.source === 'queue' && r.id === res.id);
                        if (res.status === 'synced' && row) {
                            this.syncedThisVisit.push({ ...row, orderNumber: res.orderNumber, duplicate: res.duplicate });
                        } else if (res.status === 'retry' || res.status === 'auth') {
                            this.notes.set(res.id, res.message);
                        }
                    });
                }
            } catch (err) {
                console.warn('Pending sync failed:', err);
                this.setStatus('Sync failed. Check your connection and try again.');
            } finally {
                this.busy = false;
                this.setBusy(false);
            }

            await this.refresh();
        },

        async renderList() {
            const body = document.getElementById('pending-sales-body');
            if (!body) return;

            const me   = Auth.getUser();
            const rows = await OfflineAPI.getPendingCheckouts();
            const done = this.syncedThisVisit;

            const allBtn = document.getElementById('btn-sync-all-pending');
            if (allBtn) allBtn.disabled = !rows.some(r => r.status === 'pending');

            if (!rows.length && !done.length) {
                body.innerHTML = `<p class="text-muted" style="text-align:center;padding:20px">Nothing pending. Every sale has been recorded.</p>`;
                return;
            }

            const itemsText = r => (r.items || []).map(i => `${escHtml(i.name)} x${i.quantity}`).join(', ');
            const totalText = r => r.total != null ? Fmt.currency(r.total) : 'Total not available';

            const doneHtml = done.map(r => `
                <div class="pending-item synced">
                    <div class="pending-item-head">
                        <strong>${Fmt.datetime(r.createdAt)}</strong>
                        <span class="pending-badge synced">Synced</span>
                    </div>
                    <div class="pending-item-lines">${itemsText(r)}</div>
                    <div class="pending-item-total">${totalText(r)}</div>
                    <div class="pending-item-note synced">${r.orderNumber ? 'Recorded as ' + escHtml(r.orderNumber) + '.' : 'Recorded.'}${r.duplicate ? ' (It had already been saved earlier.)' : ''}</div>
                </div>`).join('');

            const rowsHtml = rows.map(r => {
                const mine = r.cashierId == null || r.cashierId === me?.id;
                const note = r.status === 'failed'
                    ? (r.reason || 'The server refused this sale.')
                    : (this.notes.get(r.id) || r.reason || '');
                const buttons = r.status === 'failed'
                    ? `<button class="btn btn-primary btn-sm btn-pending-retry" data-id="${r.id}" ${mine ? '' : 'disabled'}>Retry</button>
                       <button class="btn btn-light btn-sm btn-pending-dismiss" data-id="${r.id}">Dismiss</button>`
                    : `<button class="btn btn-primary btn-sm btn-pending-sync" data-id="${r.id}" ${mine ? '' : 'disabled'}>Sync</button>`;

                return `
                <div class="pending-item ${r.status}">
                    <div class="pending-item-head">
                        <strong>${Fmt.datetime(r.createdAt)}</strong>
                        <span class="pending-badge ${r.status}">${r.status === 'failed' ? 'Failed' : 'Pending'}</span>
                    </div>
                    <div class="pending-item-lines">${itemsText(r)}</div>
                    <div class="pending-item-total">${totalText(r)}${r.cashierName ? ' &middot; ' + escHtml(r.cashierName) : ''}</div>
                    ${note ? `<div class="pending-item-note ${r.status}">${escHtml(note)}</div>` : ''}
                    ${mine ? '' : `<div class="pending-item-note">Sign in as ${escHtml(r.cashierName || 'the cashier who made it')} to sync this sale.</div>`}
                    <div class="pending-item-actions">${buttons}</div>
                </div>`;
            }).join('');

            body.innerHTML = rowsHtml + doneHtml;
        }
    };

    // Housekeeping for the offline queue, once per page load
    (async () => {
        try {
            const removedVoids = await OfflineAPI.purgeStoredVoidRequests();
            if (removedVoids > 0) {
                Toast.show(
                    `${removedVoids} offline void request${removedVoids === 1 ? ' was' : 's were'} removed for security. Voids now need an internet connection. Redo ${removedVoids === 1 ? 'it' : 'them'} online.`,
                    'warning'
                );
            }
            await OfflineAPI.ensureCheckoutRefs();
        } catch (err) {
            console.warn('Offline queue housekeeping failed:', err);
        }
        PendingPanel.refresh();
    })();

    window.addEventListener('pharmatrack:sync-complete', () => {
        FailedSyncPanel.refresh();
        PendingPanel.refresh();
        loadPOSProducts();
        loadCashSession();
    });

    // The POS keeps the WHOLE product list and searches it right here in the browser, so typing sends no requests, and the
    // dropdown and the cards use ONE matcher (below) and can never disagree. Every card here represents one product *family*.
    async function loadPOSProducts() {
        const mine = ++loadTicket;
        const data = await OfflineAPI.get('/pos/products');
        if (mine !== loadTicket || !data?.success) return;      // a newer reload exists: this answer is stale

        allProducts = data.data;
        refreshSuggestions();
    }

    // ONE matcher for the cards and the dropdown: the name, generic name, a batch number or the barcode CONTAINS what was typed
    function matchProduct(p, term) {
        const q = String(term || '').trim().toLowerCase();
        if (!q) return true;
        return [p.name, p.generic_name, p.barcode, ...(p.batch_numbers || [])]
            .some(v => String(v ?? '').toLowerCase().includes(q));
    }

    // Keep the list fresh: coming back to this tab, Inventory changing products in another tab of this browser, and every minute.
    // (Opening or reloading this page always fetches it again; so do a sale, a sync and opening the register.)
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadPOSProducts(); });
    if (typeof ProductsChanged !== 'undefined') ProductsChanged.listen(() => loadPOSProducts());
    setInterval(() => { if (document.visibilityState === 'visible') loadPOSProducts(); }, 60000);

    // The products the search can offer: all of them
    function categoryProducts() {
        return allProducts;
    }

    // The list under the search box is built from the products above: when they change while someone is typing, redraw it
    function refreshSuggestions() {
        if (searchInput && searchInput.value.trim() && document.activeElement === searchInput) {
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }

    // CASH REGISTER (Opening Cash / Cash In-Out / Close Register)
    async function loadCashSession() {
        const stripSkHost = registerLoadedOnce ? null : document.getElementById('register-strip-skeleton');
        // The covers show at once (the two panel hosts are visible in pos.html from the first paint)
        const covers = [];
        const cover = (host, html, label) => {
            if (!host) return;
            host.classList.remove('hidden');
            covers.push({ host, sk: Skeleton.show(host, { html, label }) });
        };
        if (stripSkHost) stripSkHost.classList.remove('hidden');
        const regSk = Skeleton.show(stripSkHost, { html: Skeleton.block('28px', '60%'), label: 'Loading register' });
        if (!registerLoadedOnce) {
            const B = (w, h, r) => Skeleton.bar(w, h, r);
            const between = (a, b) => `<div class="skeleton-between">${a}${b}</div>`;
            const cartRow = `<div class="skeleton-between" style="gap:12px"><div class="skeleton-stack" style="flex:1;gap:8px">${B('55%', '13px')}${B('28%', '10px')}</div>${B('96px', '30px', '6px')}${B('52px', '13px')}</div>`;
            // Checkout: title row with the count circle, the search bar, then the cart area
            cover(document.getElementById('pos-skel-left'),
                `<div class="ps-head" style="padding-bottom:4px">${between(B('34%', '18px'), B('24px', '24px', '50%'))}</div>` +
                `<div style="padding:8px 16px 14px;flex-shrink:0">${B('100%', '46px', '8px')}</div>` +
                `<div class="ps-sec ps-grow"><div class="skeleton-stack" style="gap:20px">${cartRow}${cartRow}${cartRow}</div></div>`,
                'Loading checkout');
            // Transaction details: title and divider on top, totals, a flexible gap, then Discount/Amount Paid, Change, Clear/Checkout and Void at the bottom
            const row = (l, v) => between(B(l, '12px'), B(v, '12px'));
            const field = `<div class="skeleton-stack" style="gap:6px">${B('46%', '11px')}${B('100%', '44px', '8px')}</div>`;
            cover(document.getElementById('pos-skel-right'),
                `<div class="ps-head" style="border-bottom:1px solid var(--gray-200)">${between(B('52%', '16px'), B('64px', '16px'))}</div>` +
                `<div class="ps-sec" style="border-top:none"><div class="skeleton-stack" style="gap:12px">${row('26%', '22%')}${row('14%', '18%')}${row('22%', '18%')}${between(B('18%', '16px'), B('30%', '18px'))}</div></div>` +
                `<div class="ps-grow"></div>` +
                `<div class="ps-sec"><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">${field}${field}</div></div>` +
                `<div class="ps-sec">${row('20%', '24%')}</div>` +
                `<div style="display:flex;gap:8px;padding:10px 14px;flex-shrink:0">${B('34%', '46px', '8px')}${B('66%', '46px', '8px')}</div>` +
                `<div style="padding:0 14px 16px;flex-shrink:0">${B('100%', '46px', '8px')}</div>`,
                'Loading transaction details');
        }
        let data;
        try { data = await OfflineAPI.get('/pos/cash-session/current'); }
        finally {
            regSk.stop(); stripSkHost?.classList.add('hidden');
            covers.forEach(c => { c.sk.stop(); c.host.classList.add('hidden'); c.host.classList.remove('skeleton-wait'); });
        }
        registerLoadedOnce = true;
        currentCashSession = data?.success ? data.data : null;
        renderRegisterUI();
    }

    function renderRegisterUI() {
        if (!registerStrip || !registerBlocker || !posLayout) return;
        document.body.classList.toggle('register-open', !!currentCashSession);
        // Remembered so the next page load shows the right skeleton (open layout or closed-register card)
        try { localStorage.setItem('pt_register_open_' + ((Auth.getUser() || {}).id ?? 'guest'), currentCashSession ? '1' : '0'); } catch (e) { /* not remembered */ }

        if (currentCashSession) {
            registerStrip.classList.remove('hidden');
            registerBlocker.classList.add('hidden');
            posLayout.classList.remove('hidden');
            cartPanel?.classList.remove('hidden');
            posSearchBar?.classList.remove('hidden');

            const openedTime = new Date(currentCashSession.opened_at).toLocaleTimeString('en-PH', {
                hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Manila'
            });

            document.getElementById('reg-opening-cash').textContent = Fmt.currency(currentCashSession.opening_cash);
            document.getElementById('reg-opened-time').textContent  = openedTime;
            document.getElementById('reg-cash-sales').textContent   = Fmt.currency(currentCashSession.cash_sales);
            document.getElementById('reg-expected-cash').textContent = Fmt.currency(currentCashSession.expected_cash);
        } else {
            registerStrip.classList.add('hidden');
            registerBlocker.classList.remove('hidden');
            posLayout.classList.add('hidden');
            cartPanel?.classList.add('hidden');
            // Nothing to search or scan for until a register session is open
            posSearchBar?.classList.add('hidden');
        }
    }

    // Open Register
    document.getElementById('btn-open-register')?.addEventListener('click', () => {
        const input = document.getElementById('open-register-amount');
        if (input) input.value = '';
        Modal.open('open-register-modal', { focus: '#open-register-amount', state: {} });
    });

    // Quick-cash buttons: each button ADDS its amount to the box, and Clear empties it. Open Register AND Close Register use this.
    function bindQuickCash(rootId, inputId, clearId) {
        const box = document.getElementById(inputId);
        if (!box) return;

        document.querySelectorAll(`#${rootId} .quick-cash-btn`).forEach(btn => {
            btn.addEventListener('click', () => {
                const add     = parseFloat(btn.dataset.amount) || 0;
                const current = parseFloat(box.value);
                const base    = (isNaN(current) || current < 0) ? 0 : current;
                const result  = Math.round(base * 100 + add * 100) / 100;

                if (result > 99999999.99) {
                    Toast.show('That amount is too large.', 'warning');
                    return;
                }

                box.value = String(result);
                box.dispatchEvent(new Event('input', { bubbles: true }));   // e.g. Close Register works out the variance from this
            });
        });

        document.getElementById(clearId)?.addEventListener('click', () => {
            box.value = '';
            box.dispatchEvent(new Event('input', { bubbles: true }));
        });
    }

    const openRegisterAmountInput = document.getElementById('open-register-amount');
    bindQuickCash('open-register-quick-cash',  'open-register-amount', 'open-register-clear');
    bindQuickCash('close-register-quick-cash', 'close-register-actual', 'close-register-clear');
    bindQuickCash('cash-in-quick-cash',  'cash-in-amount',  'cash-in-clear');
    bindQuickCash('cash-out-quick-cash', 'cash-out-amount', 'cash-out-clear');

    const confirmOpenRegister = Inputs.once(async () => {
        const btn    = document.getElementById('btn-confirm-open-register');
        const amount = parseFloat(document.getElementById('open-register-amount')?.value);

        if (isNaN(amount) || amount < 0) {
            Toast.show('Enter a valid opening cash amount.', 'warning');
            return;
        }

        const confirmed = await ConfirmDialog.show({
            title:       'Open register',
            message:     `Open your register with ${Fmt.currency(amount)}?`,
            confirmText: 'Open register',
            danger:      false
        });
        if (!confirmed) return;

        const isCashier = Auth.getUser()?.role === 'cashier';

        if (isCashier) {
            // Manager/owner approval required to open too now
            let promptMessage = 'Opening the register requires an admin or owner to approve.';

            while (true) {
                const creds = await ManagerApprovalDialog.show(promptMessage);
                if (!creds) return; // cashier cancelled

                btn.disabled = true;
                const result = await API.post('/pos/cash-session/open', {
                    opening_cash: amount,
                    manager_id_number: creds.idNumber
                });
                btn.disabled = false;

                if (result?.success) {
                    Modal.close('open-register-modal');
                    Toast.show('Register opened.', 'success');
                    await loadCashSession();
                    return;
                }

                if (result?.message?.toLowerCase().includes('credentials')) {
                    promptMessage = `${result.message} Try again.`;
                    continue;
                }

                Toast.show(result?.message || 'Could not open register.', 'error');
                return;
            }
        } else {
            btn.disabled = true;
            const result = await API.post('/pos/cash-session/open', { opening_cash: amount });
            btn.disabled = false;

            if (result?.success) {
                Modal.close('open-register-modal');
                Toast.show('Register opened.', 'success');
                await loadCashSession();
            } else {
                Toast.show(result?.message || 'Could not open register.', 'error');
            }
        }
    });
    document.getElementById('btn-confirm-open-register')?.addEventListener('click', confirmOpenRegister);

    // The cash boxes of the register windows: numbers only, the up/down arrows step by ₱1, and Enter confirms (a second Enter
    // while it is working is ignored). Cash In and Cash Out: Enter in Amount moves to Reason, Enter in Reason confirms.
    ['open-register-amount', 'close-register-actual', 'cash-in-amount', 'cash-out-amount'].forEach(id => {
        Inputs.numberField(document.getElementById(id), { min: 0, integer: false, step: 1, emptyOk: true });
    });
    Inputs.enterChain([document.getElementById('open-register-amount')],  () => document.getElementById('btn-confirm-open-register')?.click());
    Inputs.enterChain([document.getElementById('close-register-actual')], () => document.getElementById('btn-confirm-close-register')?.click());
    Inputs.enterChain([document.getElementById('cash-in-amount'),  document.getElementById('cash-in-reason')],  () => document.getElementById('btn-confirm-cash-in')?.click());
    Inputs.enterChain([document.getElementById('cash-out-amount'), document.getElementById('cash-out-reason')], () => document.getElementById('btn-confirm-cash-out')?.click());

    // Cash In
    document.getElementById('btn-cash-in')?.addEventListener('click', () => {
        document.getElementById('cash-in-amount').value = '';
        document.getElementById('cash-in-reason').value = '';
        Modal.open('cash-in-modal', { state: {} });
    });

    const confirmCashIn = Inputs.once(() => handleCashMovement('CASH_IN'));
    document.getElementById('btn-confirm-cash-in')?.addEventListener('click', confirmCashIn);

    // Cash Out
    document.getElementById('btn-cash-out')?.addEventListener('click', () => {
        document.getElementById('cash-out-amount').value = '';
        document.getElementById('cash-out-reason').value = '';
        Modal.open('cash-out-modal', { state: {} });
    });

    const confirmCashOut = Inputs.once(() => handleCashMovement('CASH_OUT'));
    document.getElementById('btn-confirm-cash-out')?.addEventListener('click', confirmCashOut);

    async function handleCashMovement(type) {
        const isIn        = type === 'CASH_IN';
        const modalId      = isIn ? 'cash-in-modal'  : 'cash-out-modal';
        const amountInput  = document.getElementById(isIn ? 'cash-in-amount' : 'cash-out-amount');
        const reasonInput  = document.getElementById(isIn ? 'cash-in-reason' : 'cash-out-reason');
        const confirmBtn   = document.getElementById(isIn ? 'btn-confirm-cash-in' : 'btn-confirm-cash-out');

        const amount = parseFloat(amountInput?.value);
        const reason = (reasonInput?.value || '').trim();

        if (isNaN(amount) || amount <= 0) {
            Toast.show('Enter a valid amount.', 'warning');
            return;
        }
        if (!reason) {
            Toast.show('Enter a reason.', 'warning');
            return;
        }

        // Standard confirmation, same as everywhere else in the app
        const confirmed = await ConfirmDialog.show({
            title:       isIn ? 'Confirm cash in' : 'Confirm cash out',
            message:     `${Fmt.currency(amount)}\nReason: ${reason}`,
            confirmText: isIn ? 'Add cash' : 'Remove cash',
            severity:    isIn ? 'success' : 'warning'
        });
        if (!confirmed) return;

        const endpoint = isIn ? '/pos/cash-session/cash-in' : '/pos/cash-session/cash-out';
        const isCashier = Auth.getUser()?.role === 'cashier';

        if (isCashier) {
            // Manager/owner approval required - same retry loop pattern as Void
            let promptMessage = `${isIn ? 'Adding' : 'Removing'} ${Fmt.currency(amount)} requires an admin or owner to approve.`;

            while (true) {
                const creds = await ManagerApprovalDialog.show(promptMessage);
                if (!creds) return; // cashier cancelled

                confirmBtn.disabled = true;
                const result = await API.post(endpoint, {
                    amount, reason,
                    manager_id_number: creds.idNumber
                });
                confirmBtn.disabled = false;

                if (result?.success) {
                    Modal.close(modalId);
                    Toast.show(result.message, 'success');
                    await loadCashSession();
                    return;
                }

                if (result?.message?.toLowerCase().includes('credentials')) {
                    promptMessage = `${result.message} Try again.`;
                    continue;
                }

                Toast.show(result?.message || 'Failed.', 'error');
                return;
            }
        } else {
            confirmBtn.disabled = true;
            const result = await API.post(endpoint, { amount, reason });
            confirmBtn.disabled = false;

            if (result?.success) {
                Modal.close(modalId);
                Toast.show(result.message, 'success');
                await loadCashSession();
            } else {
                Toast.show(result?.message || 'Failed.', 'error');
            }
        }
    }

    // Close Register
    document.getElementById('btn-close-register')?.addEventListener('click', async () => {
        if (!currentCashSession) return;

        // Sales still waiting to sync are not in the register's totals yet
        const pending = await OfflineAPI.getPendingCheckoutCount(Auth.getUser()?.id);
        if (pending.total > 0) {
            const openList = await ConfirmDialog.show({
                title:       'Sales still pending',
                message:     `${pending.total} sale${pending.total === 1 ? ' has' : 's have'} not been recorded on the server yet${pending.failed ? ` (${pending.failed} failed)` : ''}. Sync ${pending.total === 1 ? 'it' : 'them'} before closing the register, or the drawer total will not match.`,
                confirmText: 'Open pending sales',
                severity:    'warning'
            });
            if (openList) PendingPanel.openModal();
            return;
        }

        const summaryEl  = document.getElementById('close-reg-summary');
        const actualInput = document.getElementById('close-register-actual');
        const varianceEl  = document.getElementById('close-reg-variance');

        summaryEl.innerHTML = `
            <div class="crs-row"><span>Opening Cash</span><span>${Fmt.currency(currentCashSession.opening_cash)}</span></div>
            <div class="crs-row"><span>Cash Sales</span><span>${Fmt.currency(currentCashSession.cash_sales)}</span></div>
            <div class="crs-row"><span>Cash in</span><span>+${Fmt.currency(currentCashSession.cash_in)}</span></div>
            <div class="crs-row"><span>Cash out</span><span>-${Fmt.currency(currentCashSession.cash_out)}</span></div>
            <div class="crs-row crs-total"><span>Expected Cash</span><span>${Fmt.currency(currentCashSession.expected_cash)}</span></div>
        `;
        actualInput.value = '';
        varianceEl.textContent = '';
        varianceEl.className = 'close-reg-variance';

        Modal.open('close-register-modal', { focus: '#close-register-actual', state: {} });
    });

    // Live variance preview as the cashier types the actual counted cash
    document.getElementById('close-register-actual')?.addEventListener('input', (e) => {
        const varianceEl = document.getElementById('close-reg-variance');
        const actual = parseFloat(e.target.value);

        if (isNaN(actual) || !currentCashSession) {
            varianceEl.textContent = '';
            varianceEl.className = 'close-reg-variance';
            return;
        }

        const variance = Math.round((actual - currentCashSession.expected_cash) * 100) / 100;
        let cls = 'zero', label = 'Balanced — no variance';
        if (variance < 0) { cls = 'shortage'; label = `Shortage: -${Fmt.currency(Math.abs(variance))}`; }
        if (variance > 0) { cls = 'overage';  label = `Overage: +${Fmt.currency(variance)}`; }

        varianceEl.textContent = label;
        varianceEl.className = `close-reg-variance ${cls}`;
    });

    const confirmCloseRegister = Inputs.once(async () => {
        const btn    = document.getElementById('btn-confirm-close-register');
        const actual = parseFloat(document.getElementById('close-register-actual')?.value);

        if (isNaN(actual) || actual < 0) {
            Toast.show('Enter the actual cash counted.', 'warning');
            return;
        }

        const variance = Math.round((actual - currentCashSession.expected_cash) * 100) / 100;
        const varianceLabel = variance === 0 ? 'No variance' : variance > 0
            ? `Overage of ${Fmt.currency(variance)}`
            : `Shortage of ${Fmt.currency(Math.abs(variance))}`;

        const confirmed = await ConfirmDialog.show({
            title:       'Confirm close register',
            message:     `Actual cash counted: ${Fmt.currency(actual)}\nExpected: ${Fmt.currency(currentCashSession.expected_cash)}\n${varianceLabel}\n\nThis cannot be undone.`,
            confirmText: 'Close register',
            severity:    variance === 0 ? 'success' : 'warning'
        });
        if (!confirmed) return;

        const isCashier = Auth.getUser()?.role === 'cashier';

        if (isCashier) {
            let promptMessage = 'Closing the register requires an admin or owner to approve.';

            while (true) {
                const creds = await ManagerApprovalDialog.show(promptMessage);
                if (!creds) return;

                btn.disabled = true;
                const result = await API.post('/pos/cash-session/close', {
                    actual_cash: actual,
                    manager_id_number: creds.idNumber
                });
                btn.disabled = false;

                if (result?.success) {
                    Modal.close('close-register-modal');
                    Toast.show(result.message, 'success');
                    await loadCashSession();
                    return;
                }

                if (result?.message?.toLowerCase().includes('credentials')) {
                    promptMessage = `${result.message} Try again.`;
                    continue;
                }

                Toast.show(result?.message || 'Could not close register.', 'error');
                return;
            }
        } else {
            btn.disabled = true;
            const result = await API.post('/pos/cash-session/close', { actual_cash: actual });
            btn.disabled = false;

            if (result?.success) {
                Modal.close('close-register-modal');
                Toast.show(result.message, 'success');
                await loadCashSession();
            } else {
                Toast.show(result?.message || 'Could not close register.', 'error');
            }
        }
    });
    document.getElementById('btn-confirm-close-register')?.addEventListener('click', confirmCloseRegister);

    // Product search: the list under the search box filters the products already loaded in the browser (no request, so no
    // waiting either). It matches the name, generic name, a batch number or the barcode.
    // Arrow to a result and press Enter (or click it): the product goes straight into the cart.
    SearchSuggest.attach(searchInput, {
        getItems:    categoryProducts,
        getLabel:    p => p.name,
        matchItem:   matchProduct,
        maxResults:  50,                  // this list is now the only way to find a product by name, so it is longer than the usual 8
        getSubLabel: p => `${Fmt.currency(p.price)} · Stock: ${p.stock_quantity}`,
        onSelect:    (p) => {
            addToCart(p, 1);
            searchInput.value = '';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));   // closes the list and shows every product again
        }
    });

    // Add to cart - Expired batches are never returned by the backend at all
    function addToCart(product, qty = 1) {
        qty = Math.max(1, parseInt(qty) || 1);

        // Stock check against the combined total across all non-expired batches
        const currentQty = cart.items.find(i => i.product.id === product.id)?.quantity || 0;
        if (currentQty >= product.stock_quantity) {
            Toast.show(`Only ${product.stock_quantity} units available.`, 'warning');
            return false;
        }
        if (currentQty + qty > product.stock_quantity) {
            const room = product.stock_quantity - currentQty;
            Toast.show(`Only ${room} more unit${room === 1 ? '' : 's'} of ${product.name} available — added ${room} instead of ${qty}.`, 'warning');
            cart.addItem(product, room);
            return true;
        }

        cart.addItem(product, qty);
        return true;
    }

    // Render cart - The label above the 20% toggle is fixed text
    function renderCart() {
        if (!cartItemsEl) return;

        if (cart.isEmpty) {
            cartItemsEl.innerHTML = `
                <div class="cart-empty">
                    <strong>Cart is empty</strong>
                    <span>Scan a barcode or search above to add a product.</span>
                </div>`;
        } else {
            // Each ticked row shows what IT takes off (VAT removed | SC/PWD 20%), split from the receipt-level amounts so that
            // the rows add up exactly to them (the receipt-level amounts stay the authority; this is display only)
            const spLines  = cart.items.map(i => ({
                grossCents: Money.toCents(i.product.price) * i.quantity,
                taxExempt:  Number(i.product.is_tax_exempt) === 1,
                scpwd:      cart.discountEnabled || i.seniorPwd === true
            }));
            const spSplit = Money.splitDeductions(spLines);
            const saveText = (idx) => {
                const parts = [];
                if (spSplit.vat[idx] > 0)      parts.push(`VAT &minus;${Money.pesos(spSplit.vat[idx])}`);
                if (spSplit.discount[idx] > 0) parts.push(`SC/PWD &minus;${Money.pesos(spSplit.discount[idx])}`);
                return parts.join(' | ');
            };
            cartItemsEl.innerHTML = cart.items.map((item, idx) => `
                <div class="cart-item">
                    <div class="cart-item-info">
                        <div class="cart-item-namerow">
                            <div class="cart-item-name">${escHtml(item.product.name)}</div>
                            ${(spLines[idx].taxExempt || spLines[idx].scpwd) ? '<span class="cart-item-taxex">Tax Exempt</span>' : ''}
                        </div>
                        <div class="cart-item-price">${Fmt.currency(item.product.price)} each</div>
                        <div class="cart-item-sp-row">
                            <label class="cart-item-sp${(cart.discountEnabled || item.seniorPwd) ? ' active' : ''}${cart.discountEnabled ? ' locked' : ''}"
                                   title="${cart.discountEnabled ? 'Applied to every item by the 20% OFF toggle' : 'Apply the Senior/PWD 20% discount to this item only'}">
                                <input type="checkbox" class="sp-checkbox" data-id="${item.product.id}"
                                       ${(cart.discountEnabled || item.seniorPwd) ? 'checked' : ''} ${cart.discountEnabled ? 'disabled' : ''}>
                                Senior/PWD 20%
                            </label>
                            ${(spLines[idx].scpwd && saveText(idx)) ? `<span class="cart-item-save" title="Amount taken off this item">${saveText(idx)}</span>` : ''}
                        </div>
                    </div>
                    <div class="cart-item-controls">
                        <button class="qty-btn" data-action="dec" data-id="${item.product.id}">−</button>
                        <input type="number" class="qty-input" data-id="${item.product.id}"
                               value="${item.quantity}" min="1" max="${item.product.stock_quantity}">
                        <button class="qty-btn" data-action="inc" data-id="${item.product.id}">+</button>
                    </div>
                    <span class="cart-item-total">${Fmt.currency(item.product.price * item.quantity)}</span>
                    <button class="btn-remove-item" data-id="${item.product.id}" title="Remove">✕</button>
                </div>
            `).join('');

            // Qty buttons
            cartItemsEl.querySelectorAll('.qty-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const id = parseInt(btn.dataset.id);
                    cart.updateQty(id, btn.dataset.action === 'inc' ? 1 : -1);
                });
            });

            // Direct quantity entry
            cartItemsEl.querySelectorAll('.qty-input').forEach(input => {
                input.addEventListener('change', () => {
                    const id = parseInt(input.dataset.id);
                    cart.setQty(id, input.value);
                });
                input.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') input.blur(); // commits via the change handler above
                });
                // Selecting the existing value on focus means typing immediately...
                input.addEventListener('focus', () => input.select());
            });

            // Senior/PWD tick on a single cart line
            cartItemsEl.querySelectorAll('.sp-checkbox').forEach(cb => {
                cb.addEventListener('change', () => {
                    const item = cart.items.find(i => i.product.id === parseInt(cb.dataset.id));
                    if (!item) return;
                    item.seniorPwd = cb.checked;
                    renderCart();
                    saveCartToStorage();
                });
            });

            // Remove buttons
            cartItemsEl.querySelectorAll('.btn-remove-item').forEach(btn => {
                btn.addEventListener('click', () => cart.removeItem(parseInt(btn.dataset.id)));
            });
        }

        // Update counts and totals
        if (cartCountEl)  cartCountEl.textContent  = cart.items.reduce((s, i) => s + i.quantity, 0);
        // Transaction Details: the SAME rows the Confirm Checkout box and the receipt show, straight from the shared money module
        const calc = cart._calc();
        if (tdRowsEl) {
            tdRowsEl.innerHTML = Money.totalsRows(calc).filter(x => x.kind !== 'rule').map(x =>
                `<div class="totals-row${x.kind === 'grand' ? ' total-final' : ''}"><span>${x.label}</span><span>${x.value}</span></div>`
            ).join('');
        }
        if (tdBreakdownEl) {
            tdBreakdownEl.innerHTML = `
                <div class="td-breakdown-title">VAT BREAKDOWN</div>
                <div class="totals-row"><span>VATable Sales</span><span>${Money.pesos(calc.vatableSales)}</span></div>
                <div class="totals-row"><span>VAT (12%)</span><span>${Money.pesos(calc.vat)}</span></div>
                <div class="totals-row"><span>VAT-Exempt Sales</span><span>${Money.pesos(calc.vatExemptSales)}</span></div>`;
        }
        if (totalEl)      totalEl.textContent       = Fmt.currency(cart.total);

        updateChange();
    }

    // Discount toggle (flat 20%)
    discountToggle?.addEventListener('click', () => {
        cart.discountEnabled = !cart.discountEnabled;
        discountToggle.classList.toggle('active', cart.discountEnabled);
        discountToggle.setAttribute('aria-pressed', String(cart.discountEnabled));
        renderCart();
        saveCartToStorage();
    });

    // Tendered amount
    tenderedInput?.addEventListener('input', () => {
        cart.amountTendered = parseFloat(tenderedInput.value) || 0;
        updateChange();
        saveCartToStorage();
    });

    function updateChange() {
        if (!changeEl) return;
        const change = cart.amountTendered - cart.total;
        changeEl.textContent = change >= 0 ? Fmt.currency(change) : '—';
        changeEl.style.color = change >= 0 ? 'var(--success)' : 'var(--danger)';
    }

    // Amount Paid quick add (it opens upward). Each tap ADDS its amount, like the Open Register window; Clear empties the box.
    const quickPay = document.getElementById('quick-pay');
    if (tenderedInput && quickPay) {
        const openQuickPay  = () => { quickPay.hidden = false; };
        const closeQuickPay = () => { quickPay.hidden = true; };
        const setTendered   = (value) => {
            tenderedInput.value = value;
            tenderedInput.dispatchEvent(new Event('input', { bubbles: true }));   // the cart works out Change from this
        };

        tenderedInput.addEventListener('focus', openQuickPay);
        tenderedInput.addEventListener('click', openQuickPay);
        tenderedInput.addEventListener('blur', closeQuickPay);
        tenderedInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeQuickPay(); });

        // Tapping a button must not take the cursor out of the box, or the list would close on the first tap
        quickPay.addEventListener('mousedown', (e) => e.preventDefault());

        quickPay.querySelectorAll('.quick-cash-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const add     = parseFloat(btn.dataset.amount) || 0;
                const current = parseFloat(tenderedInput.value);
                const base    = (isNaN(current) || current < 0) ? 0 : current;
                const result  = Math.round(base * 100 + add * 100) / 100;
                if (result > 99999999.99) { Toast.show('That amount is too large.', 'warning'); return; }
                setTendered(String(result));
            });
        });
        document.getElementById('quick-pay-clear')?.addEventListener('click', () => setTendered(''));
    }

    // Payment method buttons
    document.querySelectorAll('.pay-method-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.pay-method-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            cart.paymentMethod = btn.dataset.method;
            saveCartToStorage();
        });
    });

    // Barcodes: ONE search box finds a product by name OR barcode (the server matches both, and the suggestion list shows the
    // product's name). Enter on an exact barcode adds that product to the cart; a real (USB) scanner works from anywhere.
    const BARCODE_SHAPE = /^[A-Za-z0-9._-]{4,}$/;

    // Adds the product with this barcode to the cart. Returns { added: true } or { added: false, message }.
    async function addByBarcode(code) {
        const data = await OfflineAPI.get(`/pos/products?barcode=${encodeURIComponent(code)}`);
        if (data?.success && data.data.length) {
            addToCart(data.data[0], 1);
            return { added: true };
        }
        return { added: false, message: data?.message || `Barcode "${code}" not found.` };
    }

    // Typed by hand: Enter on an exact barcode adds it. Anything else (a name, part of a number) is just the search.
    searchInput?.addEventListener('keydown', async (e) => {
        if (e.key !== 'Enter') return;
        const code = searchInput.value.trim();
        if (!BARCODE_SHAPE.test(code)) return;
        const result = await addByBarcode(code);
        if (result.added) {
            searchInput.value = '';
            searchInput.dispatchEvent(new Event('input', { bubbles: true }));   // shows every product again and closes the list
        }
    });

    // A USB (keyboard-style) scanner works from anywhere on this page, whatever box has the cursor.
    // The scan is handed to the same code that handles an exact barcode typed in the search box.
    if (typeof BarcodeScanner !== 'undefined') {
        BarcodeScanner.listen(async (raw) => {
            if (document.querySelector('.modal-overlay.active')) return;   // a window is open: leave the scan alone
            const g      = BarcodeScanner.parseGs1(raw);
            const result = await addByBarcode(g?.gtin || raw);
            if (!result.added) Toast.show(result.message, 'warning');
        });
    }

    // Clear cart
    clearCartBtn?.addEventListener('click', async () => {
        if (cart.isEmpty) return;
        const confirmed = await ConfirmDialog.show({
            title: 'Clear cart',
            message: 'Remove all items from the cart?',
            confirmText: 'Clear',
            severity: 'warning'
        });
        if (confirmed) cart.clear();
    });

    // Void: pick which transaction - Shows up to the last 50 completed sales...
    let voidCandidates = []; // full list from the server, filtered client-side...

    voidBtn?.addEventListener('click', async () => {
        // A fast load opens the list with the sales, as before. A slow one opens it with placeholder rows after a short delay.
        const voidListBody = document.getElementById('void-list-body');
        const voidModalEl  = document.getElementById('void-list-modal');
        let voidSk = null, openedEarly = false;
        const earlyOpen = setTimeout(() => {
            openedEarly = true;
            const row = '<div class="skeleton skeleton-block" style="height:64px"></div>';
            voidSk = Skeleton.show(voidListBody, { html: `<div style="display:grid;gap:10px">${row}${row}${row}</div>`, label: 'Loading sales', delay: 0 });
            Modal.open('void-list-modal');
        }, Skeleton.DELAY);

        let candidates;
        try { candidates = await OfflineAPI.get('/pos/void-candidates'); }
        finally { clearTimeout(earlyOpen); if (voidSk) voidSk.stop(); }

        if (!candidates?.success || !candidates.data?.length) {
            if (openedEarly) Modal.close('void-list-modal');
            Toast.show('No transaction from the last month available to void.', 'info');
            return;
        }
        if (openedEarly && !voidModalEl?.classList.contains('active')) return;   // closed while it was loading

        voidCandidates = candidates.data;
        const voidSearchInput = document.getElementById('void-search');
        if (voidSearchInput) voidSearchInput.value = '';
        renderVoidList(voidCandidates);
        Modal.open('void-list-modal');
        setTimeout(() => voidSearchInput?.focus(), 50);
    });

    // The full ~50-candidate list is already loaded client-side in one shot above
    document.getElementById('void-search')?.addEventListener('input', debounce((e) => {
        const term = e.target.value.trim().toLowerCase();
        const filtered = term
            ? voidCandidates.filter(o => o.order_number.toLowerCase().includes(term))
            : voidCandidates;
        renderVoidList(filtered);
    }, 150));

    function renderVoidList(orders) {
        const body = document.getElementById('void-list-body');
        if (!body) return;

        if (!orders.length) {
            body.innerHTML = '<p class="text-muted" style="text-align:center;padding:20px">No matching transactions.</p>';
            return;
        }

        body.innerHTML = orders.map(order => {
            const items = order.items || [];
            const chips = items.slice(0, 4)
                .map(i => `<span class="void-chip">${escHtml(i.product_name)} <b>x${i.quantity}</b></span>`)
                .join('');
            const more = items.length > 4 ? `<span class="void-chip void-chip-more">+${items.length - 4} more</span>` : '';
            return `
            <div class="void-list-item">
                <div class="void-list-item-header">
                    <div>
                        <strong class="void-order-no">${order.order_number}</strong>
                        <div class="void-list-item-meta">${Fmt.datetime(order.created_at)} &middot; ${escHtml(order.cashier_name)}</div>
                    </div>
                    <span class="void-amount">${Fmt.currency(order.total)}</span>
                </div>
                <div class="void-list-item-items">${chips}${more}</div>
                <div class="void-list-item-actions">
                    <button class="btn btn-danger btn-sm btn-void-this" data-id="${order.id}">Void this transaction</button>
                    <button class="btn btn-light btn-sm btn-partial-void" data-id="${order.id}">Partial Void</button>
                </div>
            </div>`;
        }).join('');

        body.querySelectorAll('.btn-void-this').forEach(btn => {
            btn.addEventListener('click', () => {
                const order = orders.find(o => o.id === parseInt(btn.dataset.id));
                if (order) confirmAndVoidOrder(order);
            });
        });

        body.querySelectorAll('.btn-partial-void').forEach(btn => {
            btn.addEventListener('click', () => {
                const order = orders.find(o => o.id === parseInt(btn.dataset.id));
                if (order) PartialVoid.open(order);
            });
        });
    }

    // Where the REFUND money goes, shown in the Void and Partial Void windows before...
    function refundNoticeHtml(order, refundAmount) {
        const amount = Number(refundAmount) || 0;
        if (amount <= 0) return '';
        if (!currentCashSession) {
            return `<div class="dlg-alert warn">You have no open register, so the refund of ${Fmt.currency(amount)} will not be recorded in a drawer.</div>`;
        }
        if (order.cash_session_id && Number(order.cash_session_id) === Number(currentCashSession.id)) return '';
        const expected = Number(currentCashSession.expected_cash) || 0;
        if (amount > expected + 0.004) {
            return `<div class="dlg-alert danger">Your drawer is expected to hold only ${Fmt.currency(expected)}, so a refund of ${Fmt.currency(amount)} will be refused. Add cash with "Cash in" first.</div>`;
        }
        return `<div class="dlg-alert info">This sale was rung up in another register. The refund of ${Fmt.currency(amount)} will be recorded as money out of your register.</div>`;
    }

    async function confirmAndVoidOrder(order) {
        const itemsList = (order.items || [])
            .map(i => `• ${i.product_name} x${i.quantity}`)
            .join('\n');

        // Voiding something from a PREVIOUS day (or a different cashier's sale)...
        const orderDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(order.created_at));
        const today     = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        const isOlderDay = orderDay !== today;

        const currentUserId = Auth.getUser()?.id;
        const isOtherCashier = order.cashier_id !== currentUserId;

        let warningLine = '';
        if (isOlderDay) {
            warningLine += `\nThis sale is from ${Fmt.date(order.created_at)}, not today. Reports already generated for that date won't automatically reflect this void.\n`;
        }
        if (isOtherCashier) {
            warningLine += `\nThis sale was rung up by ${order.cashier_name}, not you.\n`;
        }

        // Step 1: show what would be voided (same for every role)
        const voidItemRows = (order.items || []).map(i => `
            <div class="dlg-item">
                <div>${escHtml(i.product_name)}<small>Quantity ${i.quantity}</small></div>
            </div>`).join('');

        const voidHtml = `
            <div class="dlg-lead">
                <div><div class="dlg-label">Sale total</div><div class="dlg-big">${Fmt.currency(order.total)}</div></div>
                <div class="dlg-label">${escHtml(order.cashier_name)}</div>
            </div>
            <div class="dlg-items">${voidItemRows}</div>
            ${isOlderDay ? `<div class="dlg-alert warn">This sale is from ${Fmt.date(order.created_at)}, not today. Reports already generated for that date will not automatically reflect this void.</div>` : ''}
            ${isOtherCashier ? `<div class="dlg-alert info">This sale was rung up by ${escHtml(order.cashier_name)}, not you.</div>` : ''}
            ${refundNoticeHtml(order, order.total)}
            <div class="dlg-alert danger">This restores stock and cannot be undone.</div>`;

        // The normal Confirm / Cancel dialog comes FIRST, then (for a Pharmacist) the manager's approval by ID
        const isCashier = Auth.getUser()?.role === 'cashier';

        const confirmed = await ConfirmDialog.show({
            title:        `Void ${order.order_number}?`,
            message:      `Total: ${Fmt.currency(order.total)}\n${itemsList}\n${warningLine}\nThis restores stock and cannot be undone.`,
            html:         voidHtml + (isCashier ? '<div class="dlg-alert info">Next, an Admin or Owner will be asked to approve.</div>' : ''),
            confirmText:  'Void transaction',
            danger:       true
        });

        if (!confirmed) return;

        if (isCashier) {
            // Cashiers cannot void on their own authority
            let promptMessage = `Voiding ${order.order_number} requires an admin or owner to approve.`;

            while (true) {
                const creds = await ManagerApprovalDialog.show(promptMessage);
                if (!creds) return; // cashier cancelled

                const result = await OfflineAPI.post('/pos/void', {
                    order_id: order.id,
                    manager_id_number: creds.idNumber
                });

                if (result?.offline) {
                    Toast.show(result.message, 'warning');
                    return;
                }

                if (result?.success) {
                    Toast.show(result.message, 'success');
                    Modal.close('void-list-modal');
                    loadPOSProducts();
                    loadCashSession(); // a void can change cash sales for the shift
                    return;
                }

                if (result?.message?.toLowerCase().includes('credentials')) {
                    // Wrong email/password or not an admin/owner - let them retry
                    promptMessage = `${result.message} Try again.`;
                    continue;
                }

                // Any other failure (already voided, closed session, etc.) - stop
                Toast.show(result?.message || 'Void failed.', 'error');
                return;
            }
        } else {
            // Admins and Owners already have the authority.
            const result = await OfflineAPI.post('/pos/void', { order_id: order.id });

            if (result?.offline) {
                Toast.show(result.message, 'warning');
                return;
            }

            if (result?.success) {
                Toast.show(result.message, 'success');
                Modal.close('void-list-modal');
                loadPOSProducts();
                loadCashSession(); // a void can change cash sales for the shift
            } else {
                Toast.show(result?.message || 'Void failed.', 'error');
            }
        }
    }

    // Checkout - Partial Void Void only some of the items
    const PartialVoid = {
        order: null,
        qty:   new Map(),   // order_items.id -> quantity to void
        pick:  new Map(),   // order_items.id -> what the Qty box shows before Remove is pressed

        ensureModal() {
            if (document.getElementById('partial-void-modal')) return;
            const overlay = document.createElement('div');
            overlay.className = 'modal-overlay';
            overlay.id = 'partial-void-modal';
            overlay.innerHTML = `
                <div class="modal modal-sev modal-sev-warning modal-md">
                    <div class="modal-header">
                        <h3 id="partial-void-title">Partial Void</h3>
                        <button class="btn-close" id="btn-close-partial-void">X</button>
                    </div>
                    <div class="modal-body" id="partial-void-body" style="max-height:65vh;overflow-y:auto"></div>
                    <div class="modal-footer">
                        <button class="btn btn-light" id="btn-cancel-partial-void">Cancel</button>
                        <button class="btn btn-danger" id="btn-confirm-partial-void" disabled>Void selected items</button>
                    </div>
                </div>`;
            document.body.appendChild(overlay);

            document.getElementById('btn-close-partial-void')?.addEventListener('click', () => this.close());
            document.getElementById('btn-cancel-partial-void')?.addEventListener('click', () => this.close());
            document.getElementById('btn-confirm-partial-void')?.addEventListener('click', () => this.submit());

            document.getElementById('partial-void-body')?.addEventListener('click', (e) => {
                const btn = e.target.closest('button');
                if (!btn) return;
                const id   = parseInt(btn.dataset.id);
                const item = (this.order?.items || []).find(i => i.id === id);
                if (!item) return;
                if (btn.classList.contains('pv-remove')) {
                    // an item sold once comes out whole; an item sold several times removes the quantity in its Qty box
                    const box  = document.querySelector(`#partial-void-body .pv-qty-input[data-id="${id}"]`);
                    const pick = item.quantity > 1 ? (parseInt(box?.value, 10) || 1) : 1;
                    this.qty.set(id, Math.min(item.quantity, Math.max(1, pick)));
                }
                if (btn.classList.contains('pv-undo')) this.qty.set(id, 0);
                this.render();
            });
        },

        open(order) {
            this.ensureModal();
            this.order = order;
            this.qty   = new Map();
            this.pick  = new Map();
            document.getElementById('partial-void-title').textContent = `Partial Void - ${order.order_number}`;
            this.render();
            Modal.open('partial-void-modal');
        },

        close() {
            Modal.close('partial-void-modal');
            this.order = null;
            this.qty   = new Map();
            this.pick  = new Map();
        },

        // Live numbers for the summary, worked out with the same VAT/Senior-PWD math...
        summary() {
            const items = this.order?.items || [];
            const soldUnits = items.reduce((s, i) => s + i.quantity, 0);
            const voidUnits = [...this.qty.values()].reduce((s, q) => s + q, 0);

            const groups = new Map();
            items.forEach(i => {
                const key = `${i.product_name}|${Number(i.is_tax_exempt) ? 1 : 0}`;
                const g = groups.get(key) || { taxExempt: Number(i.is_tax_exempt) === 1, discounted: false, keptGross: 0 };
                // the stored per-item flag decides; items from before the flag existed fall back to their discount
                if (i.is_scpwd === 1 || i.is_scpwd === true || ((i.is_scpwd === null || i.is_scpwd === undefined) && Math.round(Number(i.discount_amount || 0) * 100) > 0)) g.discounted = true;
                g.keptGross += Math.round(Number(i.unit_price) * 100) * (i.quantity - (this.qty.get(i.id) || 0));
                groups.set(key, g);
            });

            // The replacement receipt is computed ONCE from the whole kept cart (the same math the server runs)
            const keptItems = [];
            groups.forEach(g => { if (g.keptGross > 0) keptItems.push({ grossCents: g.keptGross, taxExempt: g.taxExempt, scpwd: g.discounted }); });
            const newTotalCents = keptItems.length ? Money.computeReceipt(keptItems).totalDue : 0;

            const refundCents = Math.max(0, Math.round(Number(this.order.total) * 100) - newTotalCents);
            return { soldUnits, voidUnits, newTotalCents, refundCents, valid: voidUnits >= 1 && voidUnits < soldUnits };
        },

        render() {
            const body = document.getElementById('partial-void-body');
            if (!body || !this.order) return;
            const order = this.order;
            const items = order.items || [];
            const s = this.summary();

            // same cautions as a full void: an older day / someone else's sale
            const dayFmt = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
            let warnings = '';
            if (dayFmt(order.created_at) !== dayFmt(new Date())) {
                warnings += `<div class="pv-warning">This sale is from ${Fmt.date(order.created_at)}, not today. The new receipt keeps that date, so a report already generated for that day will not automatically reflect this change.</div>`;
            }
            if (order.cashier_id !== Auth.getUser()?.id) {
                warnings += `<div class="pv-warning">This sale was rung up by ${escHtml(order.cashier_name)}, not you.</div>`;
            }

            // when a brand was filled from several batches it has several rows
            const nameCount = items.reduce((m, i) => m.set(i.product_name, (m.get(i.product_name) || 0) + 1), new Map());

            const rows = items.map(i => {
                const v = this.qty.get(i.id) || 0;
                const batch = nameCount.get(i.product_name) > 1 && i.batch_number ? ` <span class="pv-batch">(batch ${escHtml(i.batch_number)})</span>` : '';
                // The box starts at the most that can still be voided on this line (what is on the receipt now: sold minus earlier voids)
                const chosen = Math.min(i.quantity, Math.max(1, this.pick.has(i.id) ? (this.pick.get(i.id) || 1) : i.quantity));
                // A number box on EVERY row. Sold once: fixed at 1 with no arrows. Sold more than once: 1 up to what was sold, with arrows.
                const qtyBox = i.quantity > 1
                    ? `<input type="number" class="pv-qty-input" data-id="${i.id}" min="1" max="${i.quantity}" step="1" value="${chosen}" inputmode="numeric" aria-label="Quantity to remove, 1 to ${i.quantity}">`
                    : `<input type="text" class="pv-qty-input pv-qty-fixed" data-id="${i.id}" value="1" readonly tabindex="-1" aria-label="Quantity to remove: 1">`;
                const action = v > 0
                    ? `<button type="button" class="pv-undo" data-id="${i.id}">Undo</button>`
                    : `<label class="pv-qty-label">Qty ${qtyBox}</label><button type="button" class="pv-remove" data-id="${i.id}">Remove</button>`;
                return `
                <div class="pv-row${v > 0 ? ' selected' : ''}${(v === 0 && i.quantity > 1 && chosen === i.quantity) ? ' pv-at-max' : ''}">
                    <div class="pv-name"><span class="pv-title">${escHtml(i.product_name)}</span>${batch}
                        <div class="pv-meta">${Fmt.currency(i.unit_price)} each &middot; sold ${i.quantity}</div>
                        ${v > 0 ? `<div class="pv-removed">Removed: ${v} of ${i.quantity}</div>` : ''}
                        <div class="pv-hint">The box starts at the most you can remove (${i.quantity}). Lower it to remove fewer.</div>
                        <div class="pv-limit" data-id="${i.id}" role="status" aria-live="polite"></div>
                    </div>
                    <div class="pv-actions">${action}</div>
                </div>`;
            }).join('');

            let note = 'Press Remove on each item you want to take out of the sale.';
            if (s.voidUnits >= s.soldUnits && s.voidUnits > 0) note = 'That takes out every item. Lower a quantity to keep at least one, or use "Void a transaction" to void the whole sale.';
            else if (s.voidUnits > 0) note = 'The original receipt is voided and a new receipt is issued for the rest.';

            body.innerHTML = `
                <div class="pv-info">${Fmt.datetime(order.created_at)} &middot; ${escHtml(order.cashier_name)} &middot; Total ${Fmt.currency(order.total)}</div>
                ${warnings}
                <div class="pv-rows">${rows}</div>
                <div class="pv-summary">
                    <div class="pv-summary-row"><span>Refund</span><strong>${Fmt.currency(s.refundCents / 100)}</strong></div>
                    <div class="pv-summary-row"><span>New receipt total</span><strong>${Fmt.currency(s.newTotalCents / 100)}</strong></div>
                    <div class="pv-note">${note}</div>
                </div>`;

            // Each Qty box (rows sold more than once): whole numbers only, 1 up to the quantity sold, with arrows and ArrowUp/ArrowDown.
            // Typed or pasted values are clamped, and going over the maximum shows a short message under the box (no pop-up).
            body.querySelectorAll('.pv-qty-input:not(.pv-qty-fixed)').forEach(inp => {
                const rowId = parseInt(inp.dataset.id, 10);
                const max   = parseInt(inp.max, 10);
                const msg   = body.querySelector(`.pv-limit[data-id="${rowId}"]`);
                Inputs.numberField(inp, {
                    min: 1, max, integer: true,
                    onLimit:  (m) => { if (msg) msg.textContent = `Only ${m} ${m === 1 ? 'was' : 'were'} sold on this line.`; },
                    // the highlight is only a reminder that the box began at the maximum: it goes away once the number is changed
                    onChange: (n) => { this.pick.set(rowId, n); if (msg && n < max) msg.textContent = ''; inp.closest('.pv-row')?.classList.toggle('pv-at-max', n === max); }
                });
            });

            const confirmBtn = document.getElementById('btn-confirm-partial-void');
            if (confirmBtn) confirmBtn.disabled = !s.valid;
        },

        async submit() {
            const s = this.summary();
            if (!s.valid || !this.order) return;
            const order = this.order;

            const voidedRows = (order.items || [])
                .filter(i => (this.qty.get(i.id) || 0) > 0)
                .map(i => `<div class="dlg-item"><div>${escHtml(i.product_name)}<small>Quantity to void: ${this.qty.get(i.id)}</small></div></div>`)
                .join('');
            const refundText   = Fmt.currency(s.refundCents / 100);
            const newTotalText = Fmt.currency(s.newTotalCents / 100);
            const isCashier    = Auth.getUser()?.role === 'cashier';

            // The two figures that matter
            const partialHtml = `
                <div class="dlg-lead">
                    <div><div class="dlg-label">Refund to customer</div><div class="dlg-big">${refundText}</div></div>
                    <div class="dlg-label" style="text-align:right">New receipt total<br><strong style="font-size:1.05rem;color:var(--dark)">${newTotalText}</strong></div>
                </div>
                <div class="dlg-label" style="margin-bottom:6px">Items being voided</div>
                <div class="dlg-items">${voidedRows}</div>
                ${refundNoticeHtml(order, s.refundCents / 100)}
                <div class="dlg-alert warn">The original receipt is voided and a new one is issued for the remaining items. This restores stock for the voided items and cannot be undone.</div>`;

            // The normal Confirm / Cancel dialog first, then (for a Pharmacist) the manager's approval by ID
            const confirmed = await ConfirmDialog.show({
                title:        `Partial Void ${order.order_number}?`,
                message:      `Voiding part of ${order.order_number}. Refund: ${refundText}. New receipt total: ${newTotalText}.`,
                html:         partialHtml + (isCashier ? '<div class="dlg-alert info">Next, an Admin or Owner will be asked to approve.</div>' : ''),
                confirmText:  'Void selected items',
                danger:       true
            });
            if (!confirmed) return;

            const selections = [...this.qty].filter(([, q]) => q > 0).map(([id, q]) => ({ order_item_id: id, quantity: q }));
            let promptMessage = `Voiding part of ${order.order_number} requires an admin or owner to approve.`;

            while (true) {
                const body = { order_id: order.id, items: selections };

                if (isCashier) {
                    const creds = await ManagerApprovalDialog.show(promptMessage);
                    if (!creds) return;   // cancelled
                    body.manager_id_number = creds.idNumber;
                }

                const result = await OfflineAPI.post('/pos/partial-void', body);

                if (result?.offline) {
                    Toast.show(result.message, 'warning');
                    return;
                }

                if (result?.success) {
                    Toast.show(result.message, 'success');
                    this.close();
                    Modal.close('void-list-modal');
                    loadPOSProducts();
                    loadCashSession();
                    if (result.receipt) showReceipt(result.receipt);   // the NEW receipt, ready to print
                    return;
                }

                if (isCashier && result?.message?.toLowerCase().includes('credentials')) {
                    promptMessage = `${result.message} Try again.`;
                    continue;
                }

                Toast.show(result?.message || 'Partial void failed.', 'error');
                return;
            }
        }
    };

    checkoutBtn?.addEventListener('click', handleCheckout);

    // Enter in Amount Paid does the same as the Checkout button: validation, then the Confirm checkout window.
    // A held key (repeat) and a checkout already running are ignored, so the window cannot open twice.
    let enterCheckoutBusy = false;
    tenderedInput?.addEventListener('keydown', async (e) => {
        if (e.key !== 'Enter' || e.repeat) return;
        e.preventDefault();
        if (enterCheckoutBusy || checkoutBtn?.disabled) return;
        enterCheckoutBusy = true;
        const quick = document.getElementById('quick-pay');
        if (quick) quick.hidden = true;
        try { await handleCheckout(); } finally { enterCheckoutBusy = false; }
    });

    async function handleCheckout() {
        if (cart.isEmpty) {
            Toast.show('Cart is empty.', 'warning');
            return;
        }

        if (!currentCashSession) {
            Toast.show('Open your register before processing sales.', 'warning');
            return;
        }

        const tendered = parseFloat(tenderedInput?.value) || 0;
        if (cart.discount < 0 || cart.discount > cart.subtotal) {
            Toast.show('Discount cannot be greater than subtotal.', 'warning');
            return;
        }

        if (tendered < cart.total) {
            Toast.show(`Amount tendered must be at least ${Fmt.currency(cart.total)}.`, 'warning');
            return;
        }

        // Show a summary of exactly what's about to be charged before doing anything...
        const itemsList = cart.items
            .map(i => `• ${i.product.name} x${i.quantity} @ ${Fmt.currency(i.product.price)} = ${Fmt.currency(i.product.price * i.quantity)}${(cart.discountEnabled || i.seniorPwd) ? '  [Senior/PWD 20%]' : ''}`)
            .join('\n');

        const summary =
            `${itemsList}\n\n` +
            `Subtotal: ${Fmt.currency(cart.subtotal)}\n` +
            (cart.discount > 0 ? `Discount: -${Fmt.currency(cart.discount)}\n` : '') +
            `TOTAL: ${Fmt.currency(cart.total)}\n` +
            `VAT (12%) included: ${Fmt.currency(cart.vatAmount)}\n` +
            `Payment: ${cart.paymentMethod.toUpperCase()}\n` +
            `Tendered: ${Fmt.currency(tendered)}\n` +
            `Change: ${Fmt.currency(tendered - cart.total)}`;

        // The same facts as the plain-text summary above
        const money = (v) => Fmt.currency(v);

        // The Subtotal-to-Change block, in the receipt's own layout (shared module)
        const tenderedCents = Money.toCents(tendered);
        const cartCalc      = cart._calc();
        const confirmLines  = Money.totalsLines({ ...cartCalc, tendered: tenderedCents, change: tenderedCents - cartCalc.totalDue });
        // The very same rows, laid out as the grey summary box (Subtotal, dashed line, TOTAL AMOUNT DUE, Cash Tendered, Change Due)
        const totalsHtml = Money.totalsRows({ ...cartCalc, tendered: tenderedCents, change: tenderedCents - cartCalc.totalDue })
            .map(x => (x.kind === 'rule'
                ? '<div class="dlg-rule"></div>'
                : `<div class="dlg-total-row${x.kind === 'grand' ? ' dlg-grand' : ''}${x.kind === 'change' ? ' dlg-change' : ''}"><span>${escHtml(x.label)}</span><span>${escHtml(x.value)}</span></div>`))
            .join('');
        // Per-item labels and reduced values: the SAME split and wording the receipt uses (Money.splitDeductions / itemNotes)
        const ckLines = cart.items.map(i => ({
            grossCents: Money.toCents(i.product.price) * i.quantity,
            taxExempt:  Number(i.product.is_tax_exempt) === 1,
            scpwd:      cart.discountEnabled || i.seniorPwd === true
        }));
        const ckSplit = Money.splitDeductions(ckLines);
        const itemRows = cart.items.map((i, idx) => {
            const notes = Money.itemNotes(ckLines[idx], ckSplit.vat[idx], ckSplit.discount[idx])
                .map(n => `<small class="dlg-note"><span>${escHtml(n.label)}</span><span>${escHtml(n.value)}</span></small>`).join('');
            return `<div class="dlg-item">
                <div>${escHtml(i.product.name)}
                    <small>${i.quantity} x ${money(i.product.price)}</small>${notes}</div>
                <div class="dlg-amt">${money(i.product.price * i.quantity)}</div>
            </div>`;
        }).join('');

        const checkoutHtml = `
            <div class="dlg-lead">
                <div><div class="dlg-label">Total to pay</div><div class="dlg-big">${money(cart.total)}</div></div>
                <div class="dlg-label">${escHtml(String(cart.paymentMethod).toUpperCase())}</div>
            </div>
            <div class="dlg-items">${itemRows}</div>
            <div class="dlg-totals">${totalsHtml}</div>`;

        const confirmed = await ConfirmDialog.show({
            title:       'Confirm checkout',
            message:     confirmLines.join('\n'),
            html:        checkoutHtml,
            confirmText: 'Confirm & checkout',
            danger:      false
        });

        if (!confirmed) return;

        checkoutBtn.disabled = true;
        checkoutBtn.textContent = 'Processing…';

        // batch_ids lets the backend consume stock FEFO
        const payload = {
            items: cart.items.map(i => ({
                product_id: i.product.id,
                batch_ids:  i.product.batch_ids,
                quantity:   i.quantity,
                senior_pwd: i.seniorPwd === true
            })),
            payment_method:  cart.paymentMethod,
            amount_tendered: tendered,
            senior_pwd_all:  cart.discountEnabled,
            cash_session_id: currentCashSession.id,
            // A random reference for THIS sale.
            client_ref:      OfflineAPI.newSaleRef()
        };

        // Details kept with a sale that ends up queued, only
        const me = Auth.getUser();
        const saleMeta = {
            created_at:   new Date().toISOString(),
            total:        cart.total,
            cashier_id:   me?.id ?? null,
            cashier_name: me?.name ?? null,
            items:        cart.items.map(i => ({
                name:      i.product.name,
                quantity:  i.quantity,
                price:     Number(i.product.price),
                seniorPwd: cart.discountEnabled || i.seniorPwd === true
            }))
        };

        const result = await OfflineAPI.post('/pos/checkout', payload, saleMeta);

        checkoutBtn.disabled = false;
        checkoutBtn.textContent = 'Checkout';

        if (result?.success) {
            if (result.queued) {
                Toast.show(
                    `Checkout queued for sync${result.queueCount ? ` (${result.queueCount} pending)` : ''}.`,
                    'info'
                );
                cart.clear();
                loadPOSProducts();
                PendingPanel.refresh();
            } else if (result.duplicate && !result.receipt) {
                // The server had already recorded this exact sale
                Toast.show(`This sale was already recorded${result.order_number ? ' as ' + result.order_number : ''}.`, 'info');
                cart.clear();
                loadPOSProducts();
                loadCashSession();
            } else {
                showReceipt(result.receipt);
                cart.clear();
                loadPOSProducts();  // Refresh stock
                loadCashSession();  // Refresh live cash totals
            }
        } else {
            if (result?.blocked && result?.reason === 'no_open_register') {
                // Our cached state was stale (e.g. register closed in another tab)
                Toast.show(result.message, 'error');
                loadCashSession();
            } else if (result?.blocked && result?.reason === 'session_mismatch') {
                Toast.show(result.message, 'error');
                loadCashSession();
            } else if (result?.blocked && result?.reason === 'expired') {
                Toast.show(result.message, 'error', 'Sale Blocked');
            } else {
                Toast.show(result?.message || 'Checkout failed.', 'error');
            }
        }
    }

    // Receipt Modal
    function showReceipt(receipt) {
        const receiptBody = document.getElementById('receipt-body');
        if (!receiptBody) return;

        // The receipt layout lives in receipt.js...
        Receipt.current = receipt;
        receiptBody.innerHTML = Receipt.build(receipt);

        Modal.open('receipt-modal');

        // The receipt prints by itself: there is no Print button in this window. (A normal browser still shows its own print
        // window; for fully silent printing see the kiosk-printing note.) Reprints from Reports keep their Print button.
        setTimeout(() => Receipt.printCurrent(), 150);
    }

    // AI Suggestion (Mock Prototype) - AI medicine suggestions are now handled...
});

function escHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function debounce(fn, ms) {
    return Inputs.debounce(fn, ms);     // the shared helper in main.js
}
