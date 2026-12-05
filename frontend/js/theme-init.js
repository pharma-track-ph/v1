/* PharmaTrack - Theme bootstrap
   Loaded at the very top of <body> (before any content) so the right theme is applied before first paint.
   Rule: a saved choice from the profile menu wins; with no saved choice, follow the device setting.
   The saved value is only '1' (dark) or '0' (light) in this browser. Nothing else is stored. */
(function () {
    // Data pages start in the loading look (everything inside the page area is a skeleton) until their data is in. main.js removes it.
    try {
        if (/\/(dashboard|audit|users|forecasting|inventory|reports|backup|pos)\.html/.test(location.pathname)) document.documentElement.classList.add('pt-loading');
    } catch (e) {}
    // Sidebar hidden with the hamburger stays hidden on reload, and a register that was closed shows the closed look while loading
    try {
        var su = JSON.parse(localStorage.getItem('pharmatrack_user') || 'null');
        var sid = su && su.id != null ? su.id : 'guest';
        if (localStorage.getItem('pt_sidebar_collapsed_' + sid) === '1' && document.body) document.body.classList.add('sidebar-no-anim', 'sidebar-collapsed');
        if (/\/pos\.html/.test(location.pathname) && localStorage.getItem('pt_register_open_' + sid) === '0') document.documentElement.setAttribute('data-pt-reg', 'closed');
    } catch (e) {}
    var KEY = 'pharmatrack_dark_mode';

    function stored() {
        try {
            var v = localStorage.getItem(KEY);
            return v === '1' ? true : v === '0' ? false : null;
        } catch (e) { return null; }
    }

    function systemDark() {
        return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    }

    function isDark() {
        var s = stored();
        return s === null ? systemDark() : s;
    }

    function apply(dark) {
        document.documentElement.classList.toggle('pt-dark', dark);
        if (document.body) document.body.classList.toggle('dark-mode', dark);
        try { window.dispatchEvent(new Event('pt-theme-change')); } catch (e) {}
    }

    window.PTTheme = { KEY: KEY, stored: stored, isDark: isDark, apply: apply };

    apply(isDark());

    // Role bootstrap: put the signed-in role on <html> before the sidebar is parsed, so CSS can hide links this role
    // may not use from the first paint. Display only; the server still checks every request.
    try {
        var u = JSON.parse(localStorage.getItem('pharmatrack_user') || 'null');
        if (u && u.role) document.documentElement.setAttribute('data-pt-role', u.role);
    } catch (e) { /* no stored user: main.js handles it */ }

    if (window.matchMedia) {
        var mq = window.matchMedia('(prefers-color-scheme: dark)');
        var onChange = function () { if (stored() === null) apply(mq.matches); };
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else if (mq.addListener) mq.addListener(onChange);
    }
})();
