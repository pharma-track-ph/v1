// BarcodeScanner - for a USB (keyboard-style) scanner: it "types" the code very fast and presses Enter.
//   BarcodeScanner.listen(onScan)  -> calls onScan(code) for every scan, wherever the cursor is on the page
//   BarcodeScanner.parseGs1(code)  -> { gtin, expiry, batch, qty } for a medicine-box (GS1) code, else null
// A person typing is far slower than the scanner, so ordinary typing is never mistaken for a scan.
const BarcodeScanner = (() => {
    // The two numbers to tune if a scanner is slower or faster than expected
    const MAX_KEY_GAP_MS = 60;     // the longest pause between two characters of one scan
    const MIN_LENGTH     = 4;      // the shortest code that counts

    function listen(onScan) {
        let buffer = '', lastAt = 0, target = null, before = null;

        document.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.altKey || e.metaKey) return;
            const now = performance.now();

            if (e.key === 'Enter') {
                if (buffer.length >= MIN_LENGTH && now - lastAt <= MAX_KEY_GAP_MS * 3) {
                    e.preventDefault();
                    e.stopPropagation();
                    // The first characters may already have been typed into a box: put the box back as it was
                    if (target && 'value' in target && before !== null) target.value = before;
                    const code = buffer;
                    buffer = ''; target = null; before = null;
                    onScan(code);
                    return;
                }
                buffer = '';
                return;
            }

            if (e.key.length !== 1) return;                       // Shift, Tab, arrows: never part of a code

            if (now - lastAt > MAX_KEY_GAP_MS) {                  // a pause: this is the start of something new
                buffer = '';
                target = document.activeElement;
                before = target && 'value' in target ? target.value : null;
            }
            buffer += e.key;
            lastAt = now;
            if (buffer.length >= 3) e.preventDefault();           // a scan in progress: do not type it into the page or trigger shortcuts
        }, true);
    }

    // GS1: (01) GTIN, (17) expiry or (15) best-before as YYMMDD, (10) batch, (30)/(37) quantity.
    // Accepts "(01)0480...(17)261231(10)LOT1" and the raw form where variable fields end with the GS character.
    function parseGs1(raw) {
        let s = String(raw || '').replace(/^\](d2|C1|E0|Q3)/, '');
        const out = {};

        if (/\(\d{2,4}\)/.test(s)) {
            s.replace(/\((\d{2,4})\)([^(]+)/g, (m, ai, value) => { out[ai] = value.trim(); return ''; });
        } else {
            if (!/^01\d{14}/.test(s) || s.length < 16) return null;   // a plain EAN-13 or UPC is NOT a GS1 string
            const fixed    = { '01': 14, '02': 14, '11': 6, '13': 6, '15': 6, '17': 6 };
            const variable = { '10': 20, '21': 20, '30': 8, '37': 8 };
            let i = 0;
            while (i < s.length) {
                const ai = s.substr(i, 2); i += 2;
                if (fixed[ai]) { out[ai] = s.substr(i, fixed[ai]); i += fixed[ai]; }
                else if (variable[ai]) {
                    let end = s.indexOf('\x1d', i);
                    if (end < 0) end = Math.min(s.length, i + variable[ai]);
                    out[ai] = s.slice(i, end); i = end + 1;
                } else return null;
            }
        }
        if (!out['01']) return null;

        const ymd = (v) => {
            if (!/^\d{6}$/.test(v || '')) return null;
            const year = 2000 + Number(v.slice(0, 2)), month = Number(v.slice(2, 4));
            let day = Number(v.slice(4, 6));
            if (month < 1 || month > 12) return null;
            if (day === 0) day = new Date(Date.UTC(year, month, 0)).getUTCDate();     // "00" = the last day of the month
            return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        };
        const qty = parseInt(out['30'] || out['37'], 10);
        return { gtin: out['01'], expiry: ymd(out['17']) || ymd(out['15']), batch: out['10'] || null, qty: qty > 0 ? qty : null };
    }

    return { listen, parseGs1, MAX_KEY_GAP_MS, MIN_LENGTH };
})();

window.BarcodeScanner = BarcodeScanner;
