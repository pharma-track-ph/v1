// PharmaTrack - forecasting.js - Demand Forecasting: 3 algorithms

document.addEventListener('DOMContentLoaded', async () => {
    if (!Auth.requireAuth(['admin', 'super_admin'])) return;

    // State
    let currentAlgorithm = 'holt-winters';
    let forecastChart    = null;

    // Dark mode: recolor the chart that is already on screen when the theme is switched
    window.addEventListener('pt-theme-change', () => {
        if (!forecastChart || !window.ChartTheme) return;
        const T = ChartTheme.get(), ds = forecastChart.data.datasets;
        ds[0].borderColor = T.actual;   ds[0].backgroundColor = T.actualFill; ds[0].pointBackgroundColor = T.actual;
        ds[1].borderColor = T.forecast; ds[1].pointBackgroundColor = T.forecast;
        ds[2].borderColor = T.range;    ds[3].borderColor = T.range;          ds[3].backgroundColor = T.rangeFill;
        forecastChart.update('none');
    });
    let allProducts      = [];
    let trendingProducts = [];
    let lastForecastData = null; // { product, history } from the most recent...
    let isCalculating     = false;

    // Per-algorithm forecast horizon options.
    const HORIZON_OPTIONS = {
        'moving-average': [
            { value: 1, label: '1 Week' },
            { value: 2, label: '2 Weeks' },
            { value: 4, label: '4 Weeks' }
        ],
        'exponential': [
            { value: 1, label: '1 Week' },
            { value: 2, label: '2 Weeks' },
            { value: 4, label: '4 Weeks' },
            { value: 8, label: '8 Weeks' },
            { value: 12, label: '12 Weeks', lowConfidence: true }
        ],
        'holt-winters': [
            { value: 1, label: '1 Week' },
            { value: 4, label: '4 Weeks' },
            { value: 8, label: '8 Weeks' },
            { value: 12, label: '12 Weeks' },
            { value: 'custom', label: 'Custom' }
        ]
    };

    let selectedHorizon = 4; // weeks; 'custom' when the Custom option is chosen

    // DOM
    const productSelect      = document.getElementById('forecast-product');
    const productSearch      = document.getElementById('product-search');
    const compareBtn         = document.getElementById('btn-compare-all');
    const resultsSection     = document.getElementById('forecast-results');
    const modal              = document.getElementById('comparison-modal');
    const closeModal         = document.getElementById('close-modal');
    const horizonButtonsEl   = document.getElementById('horizon-buttons');
    const horizonCustomWrap  = document.getElementById('horizon-custom-wrap');
    const horizonCustomInput = document.getElementById('horizon-custom-input');
    const horizonConfidenceEl= document.getElementById('horizon-confidence-note');

    // Algorithm explainer texts
    const ALGO_INFO = {
        'moving-average': {
            title: 'Simple average method',
            desc:  'This method takes the average of the last 4 weeks of sales and uses that as the prediction for all future weeks. It works best for products with very stable, predictable demand that does not change much over time.'
        },
        'exponential': {
            title: 'Weighted average method',
            desc:  'This method gives more importance to recent sales when making predictions. If sales went up last week, the forecast will reflect that faster than a plain average. Good for products whose demand is slowly changing in one direction.'
        },
        'holt-winters': {
            title: 'Seasonal forecast method (recommended)',
            desc:  'This is the most advanced method. It tracks three things at once: the normal level of demand, whether demand is growing or shrinking over time, and repeating seasonal patterns (like higher antibiotic sales when there is a flu outbreak). This is the best choice for most pharmacy products in the Philippines.'
        }
    };

    // Boot
    renderHorizonButtons(currentAlgorithm);
    await Promise.all([loadProducts(), loadTrendingProducts(), loadRestockSuggestions()]);
    setupEventListeners();
    checkUrlParams();

    // LOAD PRODUCTS
    async function loadProducts() {
        if (productSelect) { productSelect.innerHTML = '<option value="">Loading products…</option>'; productSelect.disabled = true; }
        const data = await API.get('/forecasting/products');
        if (productSelect) productSelect.disabled = false;
        if (!data?.success) {
            if (productSelect) productSelect.innerHTML = '<option value="">Select a product</option>';
            Toast.show('Could not load the product list. Refresh the page.', 'error');
            return;
        }
        allProducts = data.data;
        renderProductOptions(allProducts);
        selectFirstAndRun(allProducts);
    }

    function renderProductOptions(products) {
        if (!productSelect) return;
        productSelect.innerHTML = '<option value="">Select a product</option>';
        products.forEach(p => {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = `${p.name} (${fmtCategory(p.category)})`;
            opt.dataset.category = p.category;
            opt.dataset.name     = p.name;
            productSelect.appendChild(opt);
        });
    }

    // Auto-selects the first product in whatever list is currently shown
    function selectFirstAndRun(products) {
        if (!productSelect) return;
        if (!products.length) {
            productSelect.value = '';
            resultsSection?.classList.add('hidden');
            return;
        }
        productSelect.value = products[0].id;
        runForecast();
    }

    // A dedicated combobox for #product-search
    function setupProductCombobox() {
        if (!productSearch) return;

        const wrap = document.createElement('div');
        wrap.className = 'search-suggest-wrap';
        productSearch.parentNode.insertBefore(wrap, productSearch);
        wrap.appendChild(productSearch);

        const dropdown = document.createElement('div');
        dropdown.className = 'search-suggest-dropdown hidden';
        wrap.appendChild(dropdown);

        function esc(str) {
            return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }

        // Every product, always
        function orderedProducts(query) {
            const q = query.trim().toLowerCase();
            if (!q) return allProducts;
            const starts = [], contains = [], rest = [];
            allProducts.forEach(p => {
                const label = p.name.toLowerCase();
                if (label.startsWith(q))      starts.push(p);
                else if (label.includes(q))   contains.push(p);
                else                          rest.push(p);
            });
            return [...starts, ...contains, ...rest];
        }

        function renderDropdown() {
            const items = orderedProducts(productSearch.value);
            if (!items.length) { dropdown.classList.add('hidden'); return; }

            dropdown.innerHTML = items.map((p, i) => `
                <button type="button" class="search-suggest-item" data-index="${i}">
                    <span class="search-suggest-label">${esc(p.name)}</span>
                    <span class="search-suggest-sub">${esc(fmtCategory(p.category))}</span>
                </button>
            `).join('');

            dropdown.querySelectorAll('.search-suggest-item').forEach(btn => {
                // mousedown (not click) fires BEFORE the input's blur event
                btn.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    selectProduct(items[parseInt(btn.dataset.index)]);
                });
            });

            dropdown.classList.remove('hidden');
        }

        function selectProduct(p) {
            productSearch.value = p.name;
            dropdown.classList.add('hidden');

            // A direct pick from this dropdown isn't scoped to whichever quick...
            document.querySelectorAll('.btn-filter').forEach(b => b.classList.remove('active'));
            document.querySelector('.btn-filter[data-filter="all"]')?.classList.add('active');
            renderProductOptions(allProducts);

            productSelect.value = p.id;
            runForecast();
        }

        productSearch.addEventListener('focus', () => {
            productSearch.select(); // next keystroke starts a fresh search
            renderDropdown();
        });
        productSearch.addEventListener('input', renderDropdown);
        productSearch.addEventListener('blur', () => {
            setTimeout(() => dropdown.classList.add('hidden'), 120);
        });
        productSearch.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') dropdown.classList.add('hidden');
        });
    }

    // TRENDING PRODUCTS
    async function loadTrendingProducts() {
        const trendGrid = document.getElementById('trending-grid');
        // The card as a soft box (same height as a real one) with bars for the name, category, badge and value
        const card = Skeleton.box(
            `<div class="skeleton-stack">${Skeleton.bar('62%', '14px')}${Skeleton.bar('34%', '11px')}` +
            `<div class="skeleton-between">${Skeleton.bar('46%', '20px', '999px')}${Skeleton.bar('28%', '12px')}</div></div>`,
            'height:112px');
        const sk = Skeleton.show(trendGrid, { html: card + card + card + card, label: 'Loading trending products' });
        const data = await API.get('/forecasting/trending');
        sk.stop();
        Skeleton.clear('.trending-section');
        if (data?.success) {
            trendingProducts = data.data;
            renderTrendingGrid(trendingProducts);
        } else if (trendGrid) {
            trendGrid.innerHTML = '<div class="loading-placeholder" style="grid-column:1/-1">Failed to load trending products. Check your connection.</div>';
        }
    }

    function renderTrendingGrid(products) {
        const grid = document.getElementById('trending-grid');
        if (!grid) return;

        if (!products.length) {
            grid.innerHTML = '<div class="loading-placeholder" style="grid-column:1/-1">No sales data yet. Start making sales in the POS to see trending products here!</div>';
            return;
        }

        grid.innerHTML = products.slice(0, 4).map(p => {
            const trendClass = p.trend > 5 ? 'up' : (p.trend < -5 ? 'down' : 'stable');
            const trendLabel = p.trend > 5 ? `▲ ${p.trend}% vs last month`
                             : p.trend < -5 ? `▼ ${Math.abs(p.trend)}% vs last month`
                             : `Stable demand`;

            return `
                <div class="trending-card" data-product-id="${p.id}" title="Click to forecast ${p.name}">
                    <div class="trend-name">${p.name}</div>
                    <div class="trend-category">${fmtCategory(p.category).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))}</div>
                    <div class="trend-stats">
                        <span class="trend-badge ${trendClass}">${trendLabel}</span>
                        <span class="trend-value">${p.weekly_avg} units/wk</span>
                    </div>
                </div>
            `;
        }).join('');

        grid.querySelectorAll('.trending-card').forEach(card => {
            card.addEventListener('click', () => {
                productSelect.value = card.dataset.productId;
                runForecast();
            });
        });
    }

    // RESTOCK SUGGESTIONS
    async function loadRestockSuggestions() {
        // Placeholder cards while loading. The panel closes again if there is nothing to restock or the load fails.
        const section = document.getElementById('restock-section');
        const grid    = document.getElementById('restock-grid');
        let sk = null;
        if (section && grid) {
            section.style.display = '';
            const card = Skeleton.box(
                `<div class="skeleton-between"><div class="skeleton-stack" style="flex:1">${Skeleton.bar('58%', '13px')}${Skeleton.bar('80%', '11px')}</div>` +
                `<div class="skeleton-stack" style="justify-items:end">${Skeleton.bar('64px', '12px')}${Skeleton.bar('72px', '28px')}</div></div>`,
                'height:76px');
            sk = Skeleton.show(grid, { html: card + card + card, label: 'Loading restock suggestions' });
        }
        const data = await API.get('/forecasting/restock-suggestions');
        if (sk) sk.stop();
        Skeleton.clear('#restock-section');
        if (data?.success) renderRestockGrid(data.data);
        else if (section) section.style.display = 'none';
    }

    function renderRestockGrid(suggestions) {
        const grid    = document.getElementById('restock-grid');
        const section = document.getElementById('restock-section');
        if (!grid) return;

        if (!suggestions.length) {
            if (section) section.style.display = 'none';
            return;
        }

        if (section) section.style.display = '';

        grid.innerHTML = suggestions.slice(0, 6).map(s => `
            <div class="restock-item">
                <div class="restock-info">
                    <div class="restock-name">${escHtmlGlobal(s.name)}</div>
                    <div class="restock-reason">${s.reason}</div>
                </div>
                <div class="restock-action">
                    <span class="restock-qty">Order ${s.recommended_qty}</span>
                    <button class="btn btn-sm btn-primary"
                            title="Open this product in Inventory to add stock"
                            onclick="window.location.href='inventory.html?edit=${Number(s.id)}'">Restock</button>
                </div>
            </div>
        `).join('');
    }

    // FORECAST HORIZON SELECTOR
    function renderHorizonButtons(algo) {
        if (!horizonButtonsEl) return;
        const options = HORIZON_OPTIONS[algo] || HORIZON_OPTIONS['holt-winters'];

        // Keep the current selection if it's still valid for this algorithm
        const stillValid = options.some(o => o.value === selectedHorizon);
        if (!stillValid) selectedHorizon = 4;

        horizonButtonsEl.innerHTML = options.map(o => `
            <button type="button" class="horizon-btn ${o.value === selectedHorizon ? 'active' : ''}" data-value="${o.value}">
                ${o.label}${o.lowConfidence ? '<span class="low-confidence-tag">Low confidence</span>' : ''}
            </button>
        `).join('');

        horizonButtonsEl.querySelectorAll('.horizon-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                horizonButtonsEl.querySelectorAll('.horizon-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');

                const raw = btn.dataset.value;
                selectedHorizon = raw === 'custom' ? 'custom' : parseInt(raw);

                horizonCustomWrap?.classList.toggle('hidden', selectedHorizon !== 'custom');

                updateConfidenceNote();
                if (productSelect?.value) runForecast();
            });
        });

        horizonCustomWrap?.classList.toggle('hidden', selectedHorizon !== 'custom');
        updateConfidenceNote();
    }

    horizonCustomInput?.addEventListener('change', () => {
        if (selectedHorizon === 'custom' && productSelect?.value) runForecast();
    });

    function resolvePeriods() {
        if (selectedHorizon === 'custom') {
            const v = parseInt(horizonCustomInput?.value) || 6;
            return Math.min(Math.max(v, 1), 26);
        }
        return selectedHorizon;
    }

    // Shows a plain-language warning when a longer Holt-Winters horizon is requested...
    function updateConfidenceNote() {
        if (!horizonConfidenceEl) return;

        const periods = resolvePeriods();
        const isLongHWHorizon = currentAlgorithm === 'holt-winters' && periods >= 8;
        const isLowConfSES    = currentAlgorithm === 'exponential' && periods === 12;

        if (isLowConfSES) {
            horizonConfidenceEl.textContent = '12-week forecasts with this method drift in a straight line and get less reliable past ~2 months. Treat this as a rough estimate.';
            horizonConfidenceEl.classList.remove('hidden');
            return;
        }

        if (isLongHWHorizon) {
            const spanDays = lastForecastData?.data_span_days;
            if (spanDays != null && spanDays < 300) {
                horizonConfidenceEl.textContent = `Limited historical data: this product only has about ${Math.round(spanDays / 7)} week(s) of sales on record. Seasonal patterns need close to a year of data to be reliable, so treat this ${periods}-week forecast as lower confidence.`;
                horizonConfidenceEl.classList.remove('hidden');
                return;
            }
        }

        horizonConfidenceEl.classList.add('hidden');
    }

    // EVENT LISTENERS
    function setupEventListeners() {
        compareBtn?.addEventListener('click', compareAllMethods);

        // Choosing a product directly from the dropdown runs its forecast immediately
        productSelect?.addEventListener('change', () => {
            if (productSelect.value) runForecast();
        });

        // The visible box is #product-search alone now
        setupProductCombobox();

        // Quick filters - auto-selects & forecasts the first product in whichever...
        document.querySelectorAll('.btn-filter').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.btn-filter').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                applyQuickFilter(btn.dataset.filter);
            });
        });

        // Algorithm card selection - auto-generates the forecast immediately
        document.querySelectorAll('.algo-card').forEach(card => {
            card.addEventListener('click', () => {
                document.querySelectorAll('.algo-card').forEach(c => c.classList.remove('active'));
                card.classList.add('active');
                currentAlgorithm = card.dataset.algo;
                updateAlgoExplainer(currentAlgorithm);
                renderHorizonButtons(currentAlgorithm);

                // Advanced Parameters: alpha applies to both Exponential Smoothing...
                const hwParams     = document.getElementById('hw-params');
                const hwOnlyParams = document.querySelector('.hw-only-params');
                const summaryText  = document.getElementById('hw-params-summary');
                if (hwParams) {
                    hwParams.style.display = currentAlgorithm === 'moving-average' ? 'none' : '';
                }
                if (hwOnlyParams) {
                    hwOnlyParams.style.display = currentAlgorithm === 'holt-winters' ? 'flex' : 'none';
                }
                if (summaryText) {
                    summaryText.textContent = currentAlgorithm === 'holt-winters'
                        ? 'Advanced Parameters (α, β, γ) Holt-Winters only'
                        : 'Advanced Parameters (α) Exponential Smoothing only';
                }

                if (productSelect?.value) runForecast();
            });
        });

        // Slider live labels
        ['alpha', 'beta', 'gamma'].forEach(key => {
            const slider = document.getElementById(`forecast-${key}`);
            const label  = document.getElementById(`${key}-value`);
            slider?.addEventListener('input', () => { if (label) label.textContent = slider.value; });
            slider?.addEventListener('change', () => {
                if (currentAlgorithm === 'holt-winters' && productSelect?.value) runForecast();
            });
        });
        document.getElementById('forecast-season-length')?.addEventListener('change', () => {
            if (currentAlgorithm === 'holt-winters' && productSelect?.value) runForecast();
        });

        // Close modal - only the X button closes this now, not clicking outside
        closeModal?.addEventListener('click', () => modal?.classList.add('hidden'));
    }

    function updateAlgoExplainer(algo) {
        const info     = ALGO_INFO[algo];
        const titleEl  = document.getElementById('explainer-title');
        const descEl   = document.getElementById('explainer-desc');
        if (titleEl) titleEl.textContent = info.title;
        if (descEl)  descEl.textContent  = info.desc;
    }

    function applyQuickFilter(filter) {
        let filtered = [...allProducts];
        switch (filter) {
            case 'trending':
                filtered = filtered.filter(p => trendingProducts.some(t => t.id === p.id));
                break;
            case 'lowstock':
                filtered = filtered.filter(p => p.stock_quantity <= p.low_stock_threshold);
                break;
            case 'expiring':
                filtered = filtered.filter(p => p.days_to_expiry != null && p.days_to_expiry <= 30 && p.days_to_expiry >= 0);
                break;
        }
        renderProductOptions(filtered);
        selectFirstAndRun(filtered);
    }

    // RUN FORECAST - Keeps the visible combobox text in sync with whatever's...
    function syncSearchInputToSelection() {
        if (!productSearch || !productSelect) return;
        const opt = productSelect.options[productSelect.selectedIndex];
        if (opt && opt.value) productSearch.value = opt.dataset.name || opt.textContent;
    }

    async function runForecast() {
        const productId = productSelect?.value;
        if (!productId) { Toast.show('Select a product first.', 'warning'); return; }

        syncSearchInputToSelection();
        PageState.set('forecast', { product: productId, algo: currentAlgorithm });

        if (isCalculating) return; // avoid overlapping calls from rapid clicks
        isCalculating = true;

        // First forecast on screen: a placeholder in the shape of the results. A re-run keeps the old results visible instead.
        const skHost = document.getElementById('forecast-results-skeleton');
        let resultsSk = null;
        if (skHost && resultsSection?.classList.contains('hidden')) {
            skHost.classList.remove('hidden');
            const stat = Skeleton.box(`<div class="skeleton-stack">${Skeleton.bar('50%', '11px')}${Skeleton.bar('70%', '18px')}</div>`);
            const infoCard = Skeleton.box(
                `<div class="skeleton-between" style="align-items:flex-start"><div class="skeleton-stack" style="width:38%">${Skeleton.bar('80%', '18px')}${Skeleton.bar('40%', '12px')}</div>` +
                `<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;width:55%">${stat}${stat}${stat}</div></div>` +
                `<div style="margin-top:16px" class="skeleton-stack">${Skeleton.bar('30%', '14px')}${Skeleton.bar('90%', '12px')}${Skeleton.bar('76%', '12px')}</div>`);
            const chartCard = Skeleton.box(
                `<div class="skeleton-between" style="margin-bottom:14px">${Skeleton.bar('34%', '16px')}${Skeleton.bar('40%', '12px')}</div>${Skeleton.bar('100%', '300px', '8px')}`);
            const tableCard = Skeleton.box(
                `<div class="skeleton-stack">${Skeleton.bar('30%', '16px')}${Skeleton.bar('100%', '12px')}${Skeleton.bar('100%', '12px')}${Skeleton.bar('100%', '12px')}${Skeleton.bar('100%', '12px')}</div>`);
            resultsSk = Skeleton.show(skHost, {
                html:  `<div class="skeleton-stack" style="gap:16px">${infoCard}${chartCard}${tableCard}</div>`,
                label: 'Loading forecast'
            });
        }

        try {
            const data = await API.get(`/forecasting/data/${productId}?weeks=52`);
            if (!data?.success) {
                Toast.show(data?.message || 'Could not load sales history for this product.', 'error');
                return;
            }

            lastForecastData = data;
            updateConfidenceNote();

            const result = runAlgorithm(data.history, currentAlgorithm);
            renderForecastResults(data.product, data.history, result);
            resultsSection?.classList.remove('hidden');
            resultsSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });

        } catch (err) {
            console.error(err);
            Toast.show('Could not run the forecast. Try again.', 'error');
        } finally {
            if (resultsSk) { resultsSk.stop(); skHost.classList.add('hidden'); }
            isCalculating = false;
        }
    }

    // ALGORITHM DISPATCHER
    function runAlgorithm(history, algorithm) {
        const sales   = history.map(h => h.total_qty);
        const periods = resolvePeriods();

        switch (algorithm) {
            case 'moving-average': return runMovingAverage(sales, periods);
            case 'exponential':    return runExponentialSmoothing(sales, periods);
            case 'holt-winters':   return runHoltWinters(sales, periods);
            default:               return runHoltWinters(sales, periods);
        }
    }

    // 1.
    function runMovingAverage(sales, periods, window = 4) {
        const fitted = sales.map((_, i) => {
            if (i < window) return null;
            const slice = sales.slice(i - window, i);
            return Math.round(slice.reduce((s, v) => s + v, 0) / window);
        });

        // Forecast = last window average (flat projection)
        const lastSlice = sales.slice(-window);
        const avg       = Math.round(lastSlice.reduce((s, v) => s + v, 0) / window);
        const std       = Math.sqrt(lastSlice.reduce((s, v) => s + (v - avg) ** 2, 0) / Math.max(window - 1, 1));

        const predictions = Array.from({ length: periods }, () => ({
            forecast:   avg,
            upperBound: Math.round(avg + 1.5 * std),
            lowerBound: Math.max(0, Math.round(avg - 1.5 * std))
        }));

        const pattern = buildPattern(sales, fitted.filter(v => v !== null));
        const mape    = calcMAPE(sales.slice(window), fitted.slice(window).filter(v => v !== null));

        return { predictions, components: { fitted, levels: [], trends: [], seasonals: [] }, pattern, mape, method: 'Moving Average' };
    }

    // 2.
    function runExponentialSmoothing(sales, periods) {
        const alpha = parseFloat(document.getElementById('forecast-alpha')?.value) || 0.3;

        // One-step-ahead: the fitted value for week i is built ONLY from weeks...
        const fitted = [sales[0]];
        for (let i = 1; i < sales.length; i++) {
            fitted.push(Math.round(alpha * sales[i - 1] + (1 - alpha) * fitted[i - 1]));
        }

        // The forecast for the NEXT week also uses the latest actual sales
        const n       = sales.length;
        const last    = Math.round(alpha * sales[n - 1] + (1 - alpha) * fitted[n - 1]);
        const absErrs = sales.map((v, i) => Math.abs(v - fitted[i]));
        const avgErr  = absErrs.reduce((s, v) => s + v, 0) / absErrs.length;

        const predictions = Array.from({ length: periods }, () => ({
            forecast:   last,
            upperBound: Math.round(last + 1.5 * avgErr),
            lowerBound: Math.max(0, Math.round(last - 1.5 * avgErr))
        }));

        const pattern = buildPattern(sales, fitted);
        const mape    = calcMAPE(sales, fitted);

        return { predictions, components: { fitted, levels: [], trends: [], seasonals: [] }, pattern, mape, method: 'Exponential Smoothing' };
    }

    // 3.
    function runHoltWinters(sales, periods) {
        const alpha = parseFloat(document.getElementById('forecast-alpha')?.value)       || 0.3;
        const beta  = parseFloat(document.getElementById('forecast-beta')?.value)        || 0.1;
        const gamma = parseFloat(document.getElementById('forecast-gamma')?.value)       || 0.3;
        const s     = parseInt(document.getElementById('forecast-season-length')?.value) || 4;

        const n = sales.length;

        // Need at least 2 full seasons for HW; fall back to SES otherwise
        if (n < s * 2) {
            const result = runExponentialSmoothing(sales, periods);
            result.method = 'Holt-Winters (limited data, used Exponential Smoothing instead)';
            return result;
        }

        // Initialise
        let L = sales.slice(0, s).reduce((sum, v) => sum + v, 0) / s;
        let T = (sales.slice(s, s * 2).reduce((sum, v) => sum + v, 0) / s - L) / s;

        // Initial seasonal indices
        const overallAvg = sales.slice(0, s * 2).reduce((a, b) => a + b, 0) / (s * 2) || 1;
        const S = [];
        for (let i = 0; i < s; i++) {
            const seasonAvg = (sales[i] + (sales[i + s] || sales[i])) / 2;
            S.push(seasonAvg / overallAvg);
        }

        const levels    = [];
        const trends    = [];
        const seasonals = [...S];
        const fitted    = [];

        for (let t = 0; t < n; t++) {
            const si  = seasonals[t % s] ?? 1;
            const Lp  = L;
            const Tp  = T;

            // One-step-ahead fitted value
            fitted.push(Math.max(0, Math.round((Lp + Tp) * si)));

            // Update Level
            L = alpha * (sales[t] / (si || 1)) + (1 - alpha) * (Lp + Tp);

            // Update Trend
            T = beta * (L - Lp) + (1 - beta) * Tp;

            // Update Seasonal index
            const newS = gamma * (sales[t] / (L || 1)) + (1 - gamma) * si;
            seasonals[t % s] = newS;

            levels.push(Math.round(L * 10) / 10);
            trends.push(Math.round(T * 100) / 100);
        }

        // Forecast
        const absErrors = sales.map((v, i) => Math.abs(v - fitted[i]));
        const rmse      = Math.sqrt(absErrors.reduce((sum, e) => sum + e * e, 0) / absErrors.length);

        const predictions = [];
        for (let m = 1; m <= periods; m++) {
            const sIdx = (n + m - 1) % s;
            const sVal = seasonals[sIdx] ?? 1;
            const fcst = Math.max(0, Math.round((L + m * T) * sVal));

            predictions.push({
                forecast:   fcst,
                upperBound: Math.round(fcst + 1.5 * rmse),
                lowerBound: Math.max(0, Math.round(fcst - 1.5 * rmse))
            });
        }

        const pattern = buildPattern(sales, fitted);
        const mape    = calcMAPE(sales, fitted);

        return {
            predictions,
            components: { levels, trends, seasonals: seasonals.slice(0, n), fitted },
            pattern,
            mape,
            method: 'Holt-Winters'
        };
    }

    // PATTERN ANALYSIS
    function buildPattern(sales, fitted) {
        const nonZero  = sales.filter(v => v > 0);
        const baseline = nonZero.length
            ? Math.round(nonZero.reduce((s, v) => s + v, 0) / nonZero.length)
            : 0;

        const first4  = sales.slice(0, 4).reduce((s, v) => s + v, 0) / 4 || 1;
        const last4   = sales.slice(-4).reduce((s, v) => s + v, 0) / 4;
        const trendPct= Math.round(((last4 - first4) / first4) * 100);

        const maxSale       = Math.max(...sales);
        const seasonalSpike = baseline > 0 ? Math.round(((maxSale - baseline) / baseline) * 100) : 0;
        const maxIdx        = sales.indexOf(maxSale);

        // WHEN the peak happened is worked out from the real week labels...
        return { baseline, trend: trendPct, seasonalSpike, peakIndex: maxIdx, peakUnits: maxSale, peakSeason: '' };
    }

    // RENDER RESULTS
    function renderForecastResults(product, history, result) {
        const { predictions, components, pattern, mape, method } = result;

        // Header
        document.getElementById('forecast-product-name').textContent     = product.name;
        document.getElementById('forecast-product-category').textContent = fmtCategory(product.category);
        document.getElementById('quick-stock').textContent   = (product.stock_quantity ?? '—') + ' units';
        document.getElementById('quick-reorder').textContent = (product.reorder_level  ?? '—') + ' units';
        document.getElementById('quick-price').textContent   = typeof Fmt !== 'undefined'
            ? Fmt.currency(product.price)
            : `₱${parseFloat(product.price || 0).toFixed(2)}`;

        document.getElementById('chart-title').textContent =
            `${product.name}: ${method}`;

        pattern.peakSeason = describePeak(pattern, history);   // real dates of the busiest week
        renderPatternInsights(pattern, mape);
        renderForecastChart(history, predictions, components.fitted);
        renderPredictionsGrid(predictions, dailyContext(history, predictions, components.fitted));
        renderRecommendation(predictions, product);
        renderComponentsTable(history, components);
    }

    function renderPatternInsights(pattern, mape) {
        const container = document.getElementById('pattern-insights');
        if (!container) return;

        const trendLabel = pattern.trend > 5  ? 'Sales are growing'
                         : pattern.trend < -5 ? 'Sales are declining'
                         : 'Sales are stable';
        const trendColor = pattern.trend > 5 ? '#4ade80' : pattern.trend < -5 ? '#f87171' : '#94a3b8';

        container.innerHTML = `
            <div class="pattern-item">
                <div class="pattern-info">
                    <div class="pattern-label">Average Weekly Sales</div>
                    <div class="pattern-value">${pattern.baseline} units/week</div>
                    <div class="pattern-sub">Based on past sales history</div>
                </div>
            </div>
            <div class="pattern-item">
                <div class="pattern-info">
                    <div class="pattern-label">Sales Trend</div>
                    <div class="pattern-value" style="color:${trendColor}">${trendLabel}</div>
                    <div class="pattern-sub">${Math.abs(pattern.trend)}% change vs. earlier period</div>
                </div>
            </div>
            <div class="pattern-item">
                <div class="pattern-info">
                    <div class="pattern-label">Seasonal Pattern</div>
                    <div class="pattern-value">+${pattern.seasonalSpike}% at peak</div>
                    <div class="pattern-sub">${pattern.peakSeason}</div>
                </div>
            </div>
        `;
    }

    // "Oct 19-25, 2026" from a week label such as "Week of Oct 19, 2026"
    const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    function weekRangeText(weekLabel) {
        const label = String(weekLabel || '');
        const m     = /([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),\s+(\d{4})/.exec(label);
        const month = m ? MONTH_NAMES.findIndex(n => n.toLowerCase() === m[1].toLowerCase()) : -1;
        if (!m || month < 0) return label.replace(/^Week of\s*/i, '') || 'unknown week';

        const start = new Date(Date.UTC(+m[3], month, +m[2]));
        const end   = new Date(start.getTime() + 6 * 86400000);
        const fmt   = (d, withYear) => `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}${withYear ? ', ' + d.getUTCFullYear() : ''}`;

        if (start.getUTCFullYear() !== end.getUTCFullYear()) return `${fmt(start, true)} - ${fmt(end, true)}`;
        if (start.getUTCMonth()    !== end.getUTCMonth())    return `${fmt(start)} - ${fmt(end)}, ${start.getUTCFullYear()}`;
        return `${MONTH_NAMES[start.getUTCMonth()]} ${start.getUTCDate()}-${end.getUTCDate()}, ${start.getUTCFullYear()}`;
    }

    // The sentence under "+X% at peak": the REAL dates of the busiest week
    function describePeak(pattern, history) {
        const units = pattern && pattern.peakUnits;
        if (!units || units <= 0 || !Array.isArray(history) || !history.length) return 'No sales recorded in this period';

        const tied = [];
        history.forEach((h, i) => { if (h.total_qty === units) tied.push(i); });
        if (!tied.length) return 'No sales recorded in this period';

        const latest   = weekRangeText(history[tied[tied.length - 1]].week_label);
        const unitWord = units === 1 ? 'unit' : 'units';
        return tied.length === 1
            ? `Peak week: ${latest} (${units} ${unitWord})`
            : `Peak: ${units} ${unitWord} in ${tied.length} weeks, most recently ${latest}`;
    }

    function renderPredictionsGrid(predictions, dayCtx = null) {
        const maxFcst = Math.max(...predictions.map(p => p.forecast), 1);

        const rows = predictions.map((p, i) => {
            let tagClass = 'good', tagText = 'Normal';
            if (p.forecast >= maxFcst * 0.9) {
                tagClass = 'urgent'; tagText = 'Peak Week';
            } else if (p.forecast >= maxFcst * 0.7) {
                tagClass = 'warning'; tagText = 'High Demand';
            }
            return { week: i + 1, label: dayCtx ? forecastWeekLabel(dayCtx, i) : null, forecast: p.forecast, lower: p.lowerBound, upper: p.upperBound, tagClass, tagText };
        });
        // The first row is what is LEFT of this week: the forecast starts today, not on the next Monday
        const rest = restOfThisWeek(dayCtx);
        if (rest) rows.unshift({ week: 0, label: rest.label, forecast: rest.forecast, lower: rest.lower, upper: rest.upper, tagClass: 'good', tagText: 'Normal' });

        renderPaginatedTable({
            tbodyId:      'predictions-tbody',
            paginationId: 'predictions-pagination',
            rows,
            pageSize:     10,
            rowRenderer:  r => `
                <tr>
                    <td class="fw-600">${r.label || 'Week ' + r.week}</td>
                    <td class="fw-700">${r.forecast} <span class="text-muted" style="font-weight:400">units</span></td>
                    <td>${r.lower}–${r.upper} units</td>
                    <td><span class="pred-tag ${r.tagClass}">${r.tagText}</span></td>
                </tr>
            `
        });
    }

    function renderRecommendation(predictions, product) {
        const container = document.getElementById('recommendation-body');
        if (!container) return;

        const totalForecast    = predictions.reduce((s, p) => s + p.forecast, 0);
        const safetyBuffer     = Math.ceil(totalForecast * 0.2);
        const recommendedOrder = totalForecast + safetyBuffer;
        const currentStock     = product.stock_quantity || 0;
        const shortage         = Math.max(0, recommendedOrder - currentStock);

        const stockStatus = currentStock >= recommendedOrder
            ? 'You have enough'
            : currentStock >= totalForecast
            ? 'Borderline, consider ordering'
            : 'Order Now';

        const orderDate = new Date();
        orderDate.setDate(orderDate.getDate() + 7);
        const orderDateLabel = orderDate.toLocaleDateString('en-PH', {
            month: 'long', day: 'numeric', timeZone: 'Asia/Manila'
        });

        const fmtNum = v => v.toLocaleString('en-PH');
        const fmtCur = v => typeof Fmt !== 'undefined' ? Fmt.currency(v)
            : `₱${parseFloat(v || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;

        container.innerHTML = `
            <div class="rec-stat">
                <div class="rec-label">Total Expected Demand</div>
                <div class="rec-value">${fmtNum(totalForecast)}</div>
                <small>units over next ${predictions.length} week${predictions.length > 1 ? 's' : ''}</small>
            </div>
            <div class="rec-stat">
                <div class="rec-label">Current Stock</div>
                <div class="rec-value" style="font-size:1.3rem">${stockStatus}</div>
                <small>${fmtNum(currentStock)} units on hand</small>
            </div>
            <div class="rec-stat">
                <div class="rec-label">Recommended Order</div>
                <div class="rec-value">${fmtNum(recommendedOrder)}</div>
                <small>includes 20% safety buffer</small>
            </div>
            <div class="rec-action">
                <div class="rec-message">
                    ${shortage > 0
                        ? `You may run short by ${fmtNum(shortage)} units. Place an order by <strong>${orderDateLabel}</strong>`
                        : `Stock levels look good for the next ${predictions.length} week${predictions.length > 1 ? 's' : ''}.`}
                </div>
                <div class="rec-deadline" style="margin-top:8px;opacity:0.85">
                    Estimated value of order: ${fmtCur(recommendedOrder * parseFloat(product.price || 0))}
                </div>
            </div>
        `;
    }

    // How many of the most recently fetched weeks to actually PLOT on the chart
    function resolveHistoryDisplayWeeks(periods) {
        if (periods <= 4)  return 12;
        if (periods <= 12) return 26;
        // Holt-Winters Custom beyond 12 weeks
        return Math.min(52, Math.max(26, periods * 2));
    }

    // ─── Day-level view ─────────────────────────────────────────────────
    // The forecasting method works in WEEKS. The chart shows DAYS: each week's forecast is shared out over its days by the
    // product's usual day-of-week pattern (the last 12 weeks of real daily sales). Daily values are therefore ESTIMATES.
    const DAY_MS   = 86400000;
    const utcMs    = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
    const isoOfMs  = (ms) => new Date(ms).toISOString().slice(0, 10);
    const manilaTodayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const dowOf    = (ms) => (new Date(ms).getUTCDay() + 6) % 7;                 // Monday = 0 ... Sunday = 6
    const mdText   = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const longDay  = (ms) => new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

    // What the daily chart and the weekly table share (null when the server sent no daily data)
    function dailyContext(history, predictions, fitted) {
        const fd = lastForecastData;
        if (!history.length || !predictions.length) return null;
        const todayMs = utcMs(fd?.today || manilaTodayIso());                                              // TODAY, as the server (Manila) sees it

        const sums = Array(7).fill(0);
        for (const d of (fd?.daily || [])) {
            const age = (todayMs - utcMs(d.date)) / DAY_MS;
            if (age >= 0 && age < 84) sums[dowOf(utcMs(d.date))] += d.qty;
        }
        const total = sums.reduce((a, b) => a + b, 0);
        const share = total > 0 ? sums.map(s => s / total) : Array(7).fill(1 / 7);

        const fitByWeek = new Map();
        history.forEach((h, i) => { if (h.week_start && fitted && fitted[i] != null) fitByWeek.set(h.week_start, Number(fitted[i])); });

        const thisMonday = todayMs - dowOf(todayMs) * DAY_MS;
        const curFit     = fitByWeek.has(isoOfMs(thisMonday)) ? fitByWeek.get(isoOfMs(thisMonday)) : predictions[0].forecast;
        const halfWidth  = (predictions[0].upperBound - predictions[0].lowerBound) / 2;
        return { todayMs, share, fitByWeek, thisMonday, curFit, halfWidth, dailyMap: new Map((fd?.daily || []).map(d => [d.date, d.qty])), hasDaily: Array.isArray(fd?.daily) };
    }

    // Share `total` whole units over the days, in proportion to `weights` (the days always add up to exactly `total`)
    function splitWhole(total, weights) {
        const sum = weights.reduce((a, b) => a + b, 0) || 1;
        const raw = weights.map(w => total * w / sum);
        const out = raw.map(Math.floor);
        const left = total - out.reduce((a, b) => a + b, 0);
        raw.map((v, i) => ({ i, r: v - out[i] })).sort((a, b) => (b.r - a.r) || (a.i - b.i)).slice(0, left).forEach(o => { out[o.i]++; });
        return out;
    }
    const dayName = (ms) => new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

    // WHOLE units for the days from `fromMs` to the Sunday of the week that starts on `mondayMs`
    function plan(c, mondayMs, fromMs, forecastRaw, lowerRaw, upperRaw) {
        const msList = [];
        for (let ms = fromMs; ms <= mondayMs + 6 * DAY_MS; ms += DAY_MS) msList.push(ms);
        const weights  = msList.map(ms => c.share[dowOf(ms)]);
        const w        = weights.reduce((a, b) => a + b, 0);                  // the part of a whole week these days make up
        const forecast = Math.round(forecastRaw * w);
        const lower    = Math.min(forecast, Math.max(0, Math.round(lowerRaw * w)));
        const upper    = Math.max(forecast, Math.round(upperRaw * w));
        // Each day gets its own whole-unit range: its share of the week's forecast, lower bound and upper bound
        const fc = splitWhole(forecast, weights), lo = splitWhole(lower, weights), hi = splitWhole(upper, weights);
        return {
            forecast, lower, upper,
            days: msList.map((ms, i) => ({ ms, units: fc[i], lo: Math.min(lo[i], fc[i]), hi: Math.max(hi[i], fc[i]) }))
        };
    }

    // The forecast for what is LEFT of this week: the forecast starts today, not on the next Monday
    function restOfThisWeek(c) {
        if (!c) return null;
        const p = plan(c, c.thisMonday, c.todayMs, c.curFit, Math.max(0, c.curFit - c.halfWidth), c.curFit + c.halfWidth);
        return { label: `Rest of this week (${mdText(c.todayMs)} - ${mdText(c.thisMonday + 6 * DAY_MS)})`, ...p };
    }

    // k = 0 is the first FULL forecast week (the Monday after this week)
    function weekDayPlan(c, k, pred) {
        const monday = c.thisMonday + 7 * (k + 1) * DAY_MS;
        return plan(c, monday, monday, pred.forecast, pred.lowerBound, pred.upperBound);
    }

    // k = 0 is the first FULL forecast week (the Monday after this week)
    function forecastWeekLabel(c, k) {
        const monday = c.thisMonday + 7 * (k + 1) * DAY_MS;
        return `${mdText(monday)} - ${mdText(monday + 6 * DAY_MS)}`;
    }

    // ─── What the hover says about one date ───

    // ONE row per DAY for the whole graph: Actual Sales (what happened), Forecast (whole units a day) and the Confidence Range.
    // The chart lines AND the hover both read these rows, so they can never disagree.
    function dailySeries(c, displayHistory, predictions) {
        const nHist = displayHistory.length, totalWeeks = nHist + predictions.length;
        const firstMonday = displayHistory[0].week_start ? utcMs(displayHistory[0].week_start) : c.thisMonday - (nHist - 1) * 7 * DAY_MS;
        const rest = restOfThisWeek(c);
        const rows = [];
        for (let w = 0; w < totalWeeks; w++) {
            const monday   = firstMonday + w * 7 * DAY_MS;
            const weekText = `${mdText(monday)} - ${mdText(monday + 6 * DAY_MS)}`;
            const thisWeek = w === nHist - 1;
            let whole = null, ahead = null;
            if (w < nHist) {                                               // a week that has started: what the method had guessed for it
                const fit = thisWeek ? c.curFit : c.fitByWeek.get(isoOfMs(monday));
                whole = fit == null ? null : plan(c, monday, monday, fit, fit, fit);
            } else {
                ahead = weekDayPlan(c, w - nHist, predictions[w - nHist]);
            }
            for (let d = 0; d < 7; d++) {
                const ms  = monday + d * DAY_MS;
                const row = { ms, thisWeek, isToday: ms === c.todayMs, fcLabel: `Week of ${weekText}`,
                              actual: null, weekActual: null, fc: null, lo: null, hi: null, weekFc: null, weekLo: null, weekHi: null };
                if (ms <= c.todayMs && c.hasDaily) row.actual = c.dailyMap.get(isoOfMs(ms)) ?? 0;
                if (w < nHist) {
                    row.weekActual = displayHistory[w].total_qty;
                    if (thisWeek && ms >= c.todayMs) {                      // from today: the rest of this week
                        const rd = rest.days.find(x => x.ms === ms);
                        Object.assign(row, { fc: rd.units, lo: rd.lo, hi: rd.hi, weekFc: rest.forecast, weekLo: rest.lower, weekHi: rest.upper, fcLabel: rest.label });
                    } else if (whole) {
                        Object.assign(row, { fc: whole.days[d].units, weekFc: whole.forecast });
                    }
                } else {
                    const x = ahead.days[d];
                    Object.assign(row, { fc: x.units, lo: x.lo, hi: x.hi, weekFc: ahead.forecast, weekLo: ahead.lower, weekHi: ahead.upper });
                }
                rows.push(row);
            }
        }
        return { rows, firstMonday, axisMax: firstMonday + totalWeeks * 7 * DAY_MS };
    }

    // What the hover says about one day (the same three names, in the same colors, as the legend above the chart)
    function dayStory(row) {
        const unit    = (n) => `${n} ${n === 1 ? 'unit' : 'units'}`;
        const rangeOf = (lo, hi) => (lo === hi ? unit(lo) : `${lo}–${hi} units`);
        const lines   = [];
        if (row.actual != null || row.weekActual != null) {
            lines.push('\u{1F7E6} Actual Sales');
            if (row.isToday) lines.push(`  Today so far: ${unit(row.actual ?? 0)}`);
            else if (row.actual != null) lines.push(`  This day: ${unit(row.actual)}`);
            lines.push(`  ${row.thisWeek ? 'This week so far' : row.fcLabel}: ${unit(row.weekActual)}`);
        }
        if (row.fc != null) {
            lines.push('\u{1F7E5} Forecast');
            lines.push(`  ${row.fcLabel}: ${unit(row.weekFc)}`);
        }
        if (row.lo != null) {
            lines.push('\u{1F7E8} Confidence Range');
            lines.push(`  ${row.fcLabel.replace(/ \(.*\)$/, '')}: ${rangeOf(row.weekLo, row.weekHi)}`);
        }
        return { ms: row.ms, lines };
    }

    // The weekly chart: ONE Forecast line (the weeks already past, this week, and the weeks ahead). The Confidence Range
    // starts THIS week. Hovering this week or a forecast week lists its days in whole units.
    function renderForecastChart(history, predictions, fitted) {
        const ctx = document.getElementById('forecast-chart')?.getContext('2d');
        if (!ctx) return;
        if (forecastChart) forecastChart.destroy();

        // Trim to a readable recent window for DISPLAY only
        const displayWeeks   = Math.min(resolveHistoryDisplayWeeks(predictions.length), history.length);
        const trimStart      = history.length - displayWeeks;
        const displayHistory = history.slice(trimStart);
        const displayFitted  = (fitted || []).slice(trimStart, history.length);

        // The days of this week and of each forecast week, shared out in WHOLE units (see dailyContext)
        const dayCtx     = dailyContext(history, predictions, fitted);
        // ─── A real DATE axis ───
        // A week's total sits in the middle of its week; the Forecast line and the Confidence Range run from TODAY to the
        // very END of the last forecast week, so they fill the whole width of the graph.
        if (!dayCtx) return;
        const nHist       = displayHistory.length;
        const firstMonday = displayHistory[0].week_start ? utcMs(displayHistory[0].week_start) : dayCtx.thisMonday - (nHist - 1) * 7 * DAY_MS;
        const midWeek     = (k) => firstMonday + k * 7 * DAY_MS + 3.5 * DAY_MS;              // k = the week's place (0 = first week shown)
        const totalWeeks  = nHist + predictions.length;
        const axisMax     = firstMonday + totalWeeks * 7 * DAY_MS;                           // the end of the last forecast week
        const todayMid    = dayCtx.todayMs + DAY_MS / 2;

        // One point per DAY: the dot sits on the day the sales happened, and the line falls back to zero after it
        const series = dailySeries(dayCtx, displayHistory, predictions);
        const rows   = series.rows, mid = (r) => r.ms + DAY_MS / 2;
        const actualData = dayCtx.hasDaily
            ? rows.filter(r => r.actual != null).map(r => ({ x: mid(r), y: r.actual }))
            : displayHistory.map((h, k) => ({ x: midWeek(k), y: h.total_qty }));       // no daily records: the weekly totals

        // Bridge: connect last actual point to first forecast
        // ONE Forecast line: the weekly method's guess for the weeks already past, then this week and the weeks ahead
        // ONE Forecast line, WEEKLY: the method's guess for each week already past (in the middle of that week), then from
        // TODAY the weeks ahead, all the way to the end of the last forecast week. Whole units.
        const forecastData = [
            ...displayFitted.slice(0, nHist - 1).map((v, k) => (v == null ? null : { x: midWeek(k), y: Math.round(v) })).filter(Boolean),
            { x: todayMid, y: Math.round(dayCtx.curFit) },
            ...predictions.map((p, k) => ({ x: midWeek(nHist + k), y: p.forecast })),
            { x: axisMax, y: predictions[predictions.length - 1].forecast }
        ];

        // The Confidence Range starts THIS week (the one that contains today), not next Monday
        const curRange  = { lo: Math.max(0, Math.round(dayCtx.curFit - dayCtx.halfWidth)), hi: Math.round(dayCtx.curFit + dayCtx.halfWidth) };
        const lastPred  = predictions[predictions.length - 1];
        const upperData = [{ x: todayMid, y: curRange.hi }, ...predictions.map((p, k) => ({ x: midWeek(nHist + k), y: p.upperBound })), { x: axisMax, y: lastPred.upperBound }];
        const lowerData = [{ x: todayMid, y: curRange.lo }, ...predictions.map((p, k) => ({ x: midWeek(nHist + k), y: p.lowerBound })), { x: axisMax, y: lastPred.lowerBound }];

        // The day under the cursor: the line stays WEEKLY, but moving the mouse along it picks an actual date
        let hoverX = null;
        const dayHoverPlugin = {
            id: 'dayHover',
            beforeEvent(chart, args) { hoverX = (args.event && args.event.type !== 'mouseout') ? args.event.x : null; }
        };
        if (typeof Chart !== 'undefined' && Chart.Tooltip && Chart.Tooltip.positioners && !Chart.Tooltip.positioners.mouse) {
            Chart.Tooltip.positioners.mouse = (items, pos) => ({ x: pos.x, y: pos.y });   // the box follows the cursor, so it updates day by day
        }
        // The date under the cursor comes straight from the date axis
        const dayUnder = (item) => {
            const raw  = hoverX == null ? item.parsed.x : item.chart.scales.x.getValueForPixel(hoverX);
            const dayN = Math.min(totalWeeks * 7 - 1, Math.max(0, Math.floor((raw - firstMonday) / DAY_MS)));
            return dayStory(rows[dayN]);
        };

        // A light vertical "TODAY" marker at the historical/forecast boundary
        const todayMarkerPlugin = {
            id: 'todayMarker',
            afterDraw(chart) {
                if (!predictions.length) return;
                const xScale = chart.scales.x;
                const yScale = chart.scales.y;
                const idx = displayHistory.length - 1;
                if (idx < 0) return;
                const x = xScale.getPixelForValue(todayMid);
                const c = chart.ctx;
                c.save();
                c.beginPath();
                c.moveTo(x, yScale.top);
                c.lineTo(x, yScale.bottom);
                c.lineWidth = 1.5;
                c.strokeStyle = ChartTheme.get().marker;
                c.setLineDash([4, 4]);
                c.stroke();
                c.setLineDash([]);
                c.fillStyle = ChartTheme.get().text;
                c.font = '600 10px ' + (window.getComputedStyle(document.body).fontFamily || 'sans-serif');
                c.textAlign = 'center';
                c.fillText('TODAY', x, yScale.top - 8);
                c.restore();
            }
        };

        ChartTheme.applyDefaults();
        const T = ChartTheme.get();
        forecastChart = new Chart(ctx, {
            type: 'line',
            data: {
                datasets: [
                    {
                        label: 'Actual Sales',
                        data: actualData,
                        borderColor: T.actual,
                        backgroundColor: T.actualFill,
                        borderWidth: 2.5,
                        pointRadius: (pt) => (pt.raw && pt.raw.y > 0 ? 4 : 0),      // a dot only on the days that had sales
                        pointBackgroundColor: T.actual,
                        fill: true,
                        tension: 0,                                                  // straight segments: a peak stays on its day
                        spanGaps: false
                    },
                    {
                        label: 'Forecast',
                        data: forecastData,
                        borderColor: T.forecast,
                        borderWidth: 3,
                        borderDash: [8, 4],
                        // small dots for the weeks already past, triangles for this week and the weeks ahead (none on the end edge)
                        pointRadius: (pt) => (!pt.raw || pt.raw.x >= axisMax ? 0 : (pt.raw.x >= dayCtx.todayMs ? 6 : 2)),
                        pointStyle: (pt) => (pt.raw && pt.raw.x >= dayCtx.todayMs ? 'triangle' : 'circle'),
                        pointBackgroundColor: T.forecast,
                        fill: false,
                        tension: 0,
                        spanGaps: true
                    },
                    {
                        label: 'Upper Range',
                        data: upperData,
                        borderColor: T.range,
                        borderWidth: 1,
                        borderDash: [3, 3],
                        pointRadius: 0,
                        fill: false,
                        spanGaps: true
                    },
                    {
                        label: 'Lower Range',
                        data: lowerData,
                        borderColor: T.range,
                        borderWidth: 1,
                        borderDash: [3, 3],
                        pointRadius: 0,
                        fill: '-1',
                        backgroundColor: T.rangeFill,
                        spanGaps: true
                    }
                ]
            },
            plugins: [todayMarkerPlugin, dayHoverPlugin],
            options: {
                responsive: true,
                maintainAspectRatio: false,
                // Reserves room above the plot area specifically for the "TODAY"...
                layout: { padding: { top: 22 } },
                interaction: { intersect: false, mode: 'nearest', axis: 'x' },
                plugins: {
                    legend: {
                        display: false  // we use custom legend HTML above the chart
                    },
                    tooltip: {
                        position: 'mouse',                    // follows the cursor, so the day under it is shown
                        displayColors: false,
                        filter: (item, idx) => idx === 0,     // one box, with the whole story of that day in it
                        callbacks: {
                            title: items => longDay(dayUnder(items[0]).ms),
                            label: item => dayUnder(item).lines
                        }
                    },
                    annotation: undefined
                },
                scales: {
                    x: {
                        type: 'linear',
                        min: firstMonday,
                        max: axisMax,
                        // a tick on the Monday of each week (or of every few weeks when there are many)
                        afterBuildTicks: (axis) => {
                            const step = Math.max(1, Math.ceil(totalWeeks / 9));
                            axis.ticks = Array.from({ length: Math.ceil(totalWeeks / step) }, (_, n) => ({ value: firstMonday + n * step * 7 * DAY_MS }));
                        },
                        ticks: {
                            maxRotation: 45,
                            color: T.text,
                            font: { size: 10 },
                            callback: (v) => new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
                        },
                        grid: { color: T.grid }
                    },
                    y: {
                        beginAtZero: true,
                        title: {
                            display: true,
                            text: 'Units Sold / Expected',
                            color: T.text,
                            font: { size: 11 }
                        },
                        ticks: { precision: 0, color: T.text },
                        grid: { color: T.grid }
                    }
                }
            }
        });
    }

    function renderComponentsTable(history, components) {
        const rows = history.map((h, i) => ({
            label:    h.week_label,
            qty:      h.total_qty,
            level:    components.levels?.[i],
            trend:    components.trends?.[i],
            seasonal: components.seasonals?.[i],
            fitted:   components.fitted?.[i]
        }));

        renderPaginatedTable({
            tbodyId:      'components-tbody',
            paginationId: 'components-pagination',
            rows,
            pageSize:     10,
            rowRenderer:  r => `
                <tr>
                    <td>${r.label}</td>
                    <td><strong>${r.qty}</strong></td>
                    <td>${r.level    != null ? r.level                : '—'}</td>
                    <td>${r.trend    != null ? r.trend.toFixed(2)     : '—'}</td>
                    <td>${r.seasonal != null ? r.seasonal.toFixed(2)  : '—'}</td>
                    <td>${r.fitted   != null ? r.fitted               : '—'}</td>
                </tr>
            `
        });
    }

    // Shared by Weekly Demand Predictions and Historical Data
    function renderPaginatedTable({ tbodyId, paginationId, rows, pageSize, rowRenderer }) {
        const tbody = document.getElementById(tbodyId);
        const paginationEl = document.getElementById(paginationId);
        if (!tbody) return;

        let currentPage = 1;
        const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));

        function renderPage() {
            const start = (currentPage - 1) * pageSize;
            tbody.innerHTML = rows.slice(start, start + pageSize).map(rowRenderer).join('');

            if (!paginationEl) return;

            if (totalPages <= 1) {
                paginationEl.innerHTML = '';
                return;
            }

            paginationEl.innerHTML = `
                <button type="button" class="pg-btn" id="${paginationId}-prev" ${currentPage === 1 ? 'disabled' : ''}>‹ Prev</button>
                <span class="pg-info">Page ${currentPage} of ${totalPages}</span>
                <button type="button" class="pg-btn" id="${paginationId}-next" ${currentPage === totalPages ? 'disabled' : ''}>Next ›</button>
            `;
            document.getElementById(`${paginationId}-prev`)?.addEventListener('click', () => { currentPage--; renderPage(); });
            document.getElementById(`${paginationId}-next`)?.addEventListener('click', () => { currentPage++; renderPage(); });
        }

        renderPage();

        // Column widths (shared rule, tableLayout.js): measured from ALL the rows, so Prev/Next never moves a column
        const table = tbody.closest('table');
        if (table && typeof TableLayout !== 'undefined') {
            table._tlRows = () => rows.map(rowRenderer).join('');
            if (!table._tl) table._tl = TableLayout.attach(table, { rowsHtml: () => table._tlRows() });
            table._tl.refresh();
        }
    }

    // COMPARE ALL METHODS - Each method only ever forecasts as far as ITS OWN...
    const METHOD_MAX_PERIODS = { 'moving-average': 4, 'exponential': 12, 'holt-winters': 26 };

    async function compareAllMethods() {
        const productId = productSelect?.value;
        if (!productId) { Toast.show('Select a product first.', 'warning'); return; }

        compareBtn.disabled    = true;
        compareBtn.textContent = 'Comparing…';

        // Uses whatever forecast range is CURRENTLY selected on screen
        const requestedPeriods = resolvePeriods();

        try {
            // Fetch history and run all 3 algorithms client-side for consistent results
            const data = lastForecastData && lastForecastData.product.id == productId
                ? lastForecastData
                : await API.get(`/forecasting/data/${productId}?weeks=52`);

            if (!data?.success) {
                // Fall back to server-side compare
                const serverData = await API.get(`/forecasting/compare/${productId}`);
                if (serverData?.success) {
                    renderComparisonModal(serverData, null);
                    modal?.classList.remove('hidden');
                } else {
                    Toast.show('Could not load comparison data.', 'error');
                }
                return;
            }

            // Run all 3 locally, each capped to its own supported range
            const history = data.history;
            const sales   = history.map(h => h.total_qty);

            const periodsByMethod = {
                'moving-average': Math.min(requestedPeriods, METHOD_MAX_PERIODS['moving-average']),
                'exponential':    Math.min(requestedPeriods, METHOD_MAX_PERIODS['exponential']),
                'holt-winters':   Math.min(requestedPeriods, METHOD_MAX_PERIODS['holt-winters'])
            };

            const maResult  = runMovingAverage(sales, periodsByMethod['moving-average']);
            const sesResult = runExponentialSmoothing(sales, periodsByMethod['exponential']);
            const hwResult  = runHoltWinters(sales, periodsByMethod['holt-winters']);

            renderComparisonModalLocal(data.product, maResult, sesResult, hwResult, periodsByMethod, requestedPeriods);
            modal?.classList.remove('hidden');

        } catch (err) {
            console.error(err);
            Toast.show('Error comparing methods.', 'error');
        } finally {
            compareBtn.disabled    = false;
            compareBtn.textContent = 'Compare all methods';
        }
    }

    function renderComparisonModalLocal(product, ma, ses, hw, periodsByMethod, requestedPeriods) {
        const body = document.getElementById('comparison-body');
        if (!body) return;

        const titleEl = document.getElementById('comparison-modal-title');
        if (titleEl) titleEl.textContent = `Algorithm Comparison: ${product.name}`;

        // Same names shown on the algorithm cards earlier on this page
        const methods = [
            { key: 'moving-average', name: 'Moving Average',        result: ma,  desc: 'Best for stable, predictable products' },
            { key: 'exponential',    name: 'Exponential Smoothing', result: ses, desc: 'Best for products with gradual growth/decline' },
            // No "(recommended)" here
            { key: 'holt-winters',   name: 'Holt-Winters',          result: hw,  desc: 'Best for seasonal patterns' }
        ];

        // Only methods with a measurable MAPE can be meaningfully compared.
        const scorable = methods.filter(m => m.result.mape !== null);

        // A "best" pick is only meaningful if at least one method actually scored...
        const bestMethod = (scorable.length && scorable.some(m => m.result.mape < 90))
            ? scorable.reduce((best, m) => m.result.mape < best.result.mape ? m : best, scorable[0])
            : null;

        body.innerHTML = `
            <div style="overflow-x:auto">
                <table style="width:100%;border-collapse:collapse;font-size:0.85rem">
                    <thead>
                        <tr style="background:var(--light-blue)">
                            <th style="padding:10px 8px;text-align:left;border-bottom:2px solid var(--primary)">Method</th>
                            <th style="padding:10px 8px;text-align:center;border-bottom:2px solid var(--primary)">Accuracy (lower = better)</th>
                            <th style="padding:10px 8px;text-align:center;border-bottom:2px solid var(--primary)">Total Predicted</th>
                            <th style="padding:10px 8px;text-align:left;border-bottom:2px solid var(--primary)">Best Used For</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${methods.map(m => {
                            const isBest   = bestMethod && m.name === bestMethod.name;
                            const total    = m.result.predictions.reduce((s, p) => s + p.forecast, 0);
                            const hasScore = m.result.mape !== null;
                            const periods  = periodsByMethod[m.key];
                            return `
                            <tr style="border-bottom:1px solid var(--gray-200);${isBest ? 'background:#f0f7ff' : ''}">
                                <td style="padding:10px 8px">
                                    <strong>${m.name}</strong>
                                    ${isBest ? '<span style="margin-left:6px;background:var(--primary);color:white;padding:2px 7px;border-radius:10px;font-size:0.65rem;font-weight:700">BEST FIT</span>' : ''}
                                </td>
                                <td style="padding:10px 8px;text-align:center">
                                    ${hasScore ? `
                                    <span style="font-size:1.05rem;font-weight:700;color:${m.result.mape < 20 ? 'var(--success)' : m.result.mape < 40 ? '#f0ad4e' : 'var(--danger)'}">
                                        ${m.result.mape}%
                                    </span>
                                    <div style="font-size:0.68rem;color:var(--secondary)">${m.result.mape < 20 ? 'Excellent' : m.result.mape < 40 ? 'Acceptable' : 'Less accurate'}</div>
                                    ` : `
                                    <span style="font-size:1.05rem;font-weight:700;color:var(--secondary)">N/A</span>
                                    <div style="font-size:0.68rem;color:var(--secondary)">No sales data yet</div>
                                    `}
                                </td>
                                <td style="padding:10px 8px;text-align:center;font-size:1.05rem;font-weight:700;color:var(--primary)">
                                    ${total} units
                                    <div style="font-size:0.68rem;font-weight:600;color:var(--secondary)">${periods} wk${periods > 1 ? 's' : ''}${periods < requestedPeriods ? ' (max for this method)' : ''}</div>
                                </td>
                                <td style="padding:10px 8px;font-size:0.8rem;color:var(--secondary)">${m.desc}</td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>
            ${bestMethod ? `
            <div style="margin-top:14px;padding:12px 14px;background:#eef4ff;border-radius:10px;border-left:4px solid var(--primary)">
                <strong style="font-size:0.88rem">Our Recommendation for ${product.name}:</strong>
                <p style="margin-top:6px;font-size:0.83rem">
                    Based on historical sales, the <strong>${bestMethod.name}</strong> method has the lowest error rate
                    (${bestMethod.result.mape}%). This means it would have predicted past sales most accurately.
                    We recommend using this method for future forecasts of this product.
                </p>
            </div>
            ` : `
            <div style="margin-top:14px;padding:12px 14px;background:#fff8e6;border-radius:10px;border-left:4px solid #f0ad4e">
                <strong style="font-size:0.88rem">Not enough sales data to compare reliably</strong>
                <p style="margin-top:6px;font-size:0.83rem">
                    This product's sales history is too limited or inconsistent for any of the three methods to be scored with confidence right now.
                    The predictions above are still shown, but treat them as rough starting estimates until more real sales accumulate.
                </p>
            </div>
            `}
        `;
    }

    // Fallback for server-side compare response
    function renderComparisonModal(data) {
        const body = document.getElementById('comparison-body');
        if (!body) return;

        const titleEl = document.getElementById('comparison-modal-title');
        if (titleEl) titleEl.textContent = data?.product?.name ? `Algorithm Comparison: ${data.product.name}` : 'Algorithm Comparison';

        body.innerHTML = `
            <table style="width:100%;border-collapse:collapse;font-size:0.875rem">
                <thead>
                    <tr style="background:var(--light-blue)">
                        <th style="padding:10px;text-align:left;border-bottom:2px solid var(--primary)">Method</th>
                        <th style="padding:10px;text-align:center;border-bottom:2px solid var(--primary)">Accuracy</th>
                        <th style="padding:10px;text-align:left;border-bottom:2px solid var(--primary)">Best For</th>
                    </tr>
                </thead>
                <tbody>
                    ${(data.methods || []).map(m => {
                        const mapeDisplay = m.mape === null ? 'N/A'
                            : m.mape === 'Calculated on-demand' ? m.mape
                            : `${m.mape}%`;
                        return `
                    <tr style="border-bottom:1px solid var(--gray-200)">
                        <td style="padding:10px"><strong>${m.name}</strong></td>
                        <td style="padding:10px;text-align:center">${mapeDisplay}</td>
                        <td style="padding:10px;font-size:0.82rem;color:var(--secondary)">${m.bestFor}</td>
                    </tr>`;
                    }).join('')}
                </tbody>
            </table>
            ${data.recommendation ? `<div style="margin-top:16px;padding:14px;background:#eef4ff;border-radius:8px;border-left:4px solid var(--primary);font-size:0.875rem">${data.recommendation}</div>` : ''}
        `;
    }

    // HELPERS
    function calcMAPE(actual, fitted) {
        let sum = 0, count = 0;
        for (let i = 0; i < Math.min(actual.length, fitted.length); i++) {
            if (actual[i] > 0 && fitted[i] != null) {
                sum += Math.abs((actual[i] - fitted[i]) / actual[i]);
                count++;
            }
        }
        // No comparable weeks means accuracy genuinely cannot be measured
        return count === 0 ? null : parseFloat(((sum / count) * 100).toFixed(1));
    }

    function checkUrlParams() {
        const params    = new URLSearchParams(window.location.search);
        let productId = params.get('product');
        // No link given: come back to the product and method that were on screen before a refresh
        const saved = PageState.get('forecast');
        if (!productId && saved && saved.product && productSelect && Array.from(productSelect.options).some(o => o.value === String(saved.product))) {
            productSelect.value = String(saved.product);
            if (saved.algo && saved.algo !== currentAlgorithm) document.querySelector(`.algo-card[data-algo="${saved.algo}"]`)?.click();
            else setTimeout(runForecast, 600);
            return;
        }
        if (productId && productSelect) {
            productSelect.value = productId;
            setTimeout(runForecast, 600);
        }
    }
});
