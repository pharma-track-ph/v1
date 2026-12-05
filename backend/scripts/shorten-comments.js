// Shortens every comment to one line. Code is never changed (checked file by file).
//   node scripts/shorten-comments.js --dry-run      only report, change nothing
//   node scripts/shorten-comments.js                backup, then shorten
//   node scripts/shorten-comments.js --restore=<backup folder>
//   node scripts/shorten-comments.js --verify=<backup folder>     compare the files on disk with the backup
const fs = require('fs');
const path = require('path');

let acorn;
try { acorn = require('acorn'); } catch (e) {
    console.error('Run this first:  npm install --no-save acorn');
    process.exit(1);
}

const ROOT = process.env.SHORTEN_ROOT ? path.resolve(process.env.SHORTEN_ROOT) : path.resolve(__dirname, '../..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor', 'uploads', 'backups']);
const KINDS = { '.js': 'js', '.css': 'css', '.html': 'html', '.sql': 'sql' };
const WIDTH = 88;          // longest standalone comment line
const INLINE_WIDTH = 110;  // longest line holding code + a trailing comment
const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const RESTORE = (args.find(a => a.startsWith('--restore=')) || '').slice(10);
const VERIFY = (args.find(a => a.startsWith('--verify=')) || '').slice(9);
const SAMPLES = Number((args.find(a => a.startsWith('--samples=')) || '--samples=0').slice(10));

// ---------- finding comments ----------
const parseJs = (code, sourceType) => acorn.parse(code, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true });

function jsComments(code) {
    const list = [];
    const onComment = (block, text, start, end) => list.push({ block, text, start, end });
    try { acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, onComment }); }
    catch (e) { list.length = 0; acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, onComment }); }
    return list;
}

function skipString(code, i) {
    const q = code[i]; i++;
    while (i < code.length && code[i] !== q && code[i] !== '\n') { if (code[i] === '\\') i++; i++; }
    return i + 1;
}

function cssComments(code) {
    const list = [];
    for (let i = 0; i < code.length;) {
        if (code[i] === '"' || code[i] === "'") { i = skipString(code, i); continue; }
        if (code[i] === '/' && code[i + 1] === '*') {
            const close = code.indexOf('*/', i + 2), end = close < 0 ? code.length : close + 2;
            list.push({ block: true, text: code.slice(i + 2, Math.max(i + 2, end - 2)), start: i, end });
            i = end; continue;
        }
        i++;
    }
    return list;
}

function sqlComments(code) {
    const list = [];
    for (let i = 0; i < code.length;) {
        const c = code[i];
        if (c === "'" || c === '"' || c === '`') { i = skipString(code, i); continue; }
        if (c === '-' && code[i + 1] === '-' && (i + 2 >= code.length || /[\s]/.test(code[i + 2]))) {
            let end = code.indexOf('\n', i); if (end < 0) end = code.length;
            list.push({ block: false, text: code.slice(i + 2, end), start: i, end }); i = end; continue;
        }
        if (c === '/' && code[i + 1] === '*') {
            const close = code.indexOf('*/', i + 2), end = close < 0 ? code.length : close + 2;
            list.push({ block: true, text: code.slice(i + 2, Math.max(i + 2, end - 2)), start: i, end }); i = end; continue;
        }
        i++;
    }
    return list;
}

function htmlComments(code) {
    const list = []; const re = /<!--([\s\S]*?)-->/g; let m;
    while ((m = re.exec(code))) list.push({ block: true, text: m[1], start: m.index, end: m.index + m[0].length });
    return list;
}

// ---------- making the one-line text ----------
const SPECIAL = /^\s*[#@]\s*(sourceMappingURL|license|preserve)|^!|^\s*(eslint|istanbul|jshint|global\s|prettier-ignore|c8 ignore|@ts-)|^\[if /i;
const ABBREV = /\b(e\.g|i\.e|etc|vs|approx|no|fig|min|max|sec)\.$/i;

function cleanLines(rawLines) {
    const out = [];
    for (let l of rawLines) {
        l = l.replace(/^\s*\*+\s?/, '').replace(/^\s*\/+/, '');
        if (/^\s*@\w+/.test(l)) continue;                                    // JSDoc tag lines
        if (/^[\s=\-_*#~\u2500-\u257f]*$/.test(l)) continue;                // pure decoration
        l = l.replace(/^[\s=\-_*#~\u2500-\u257f]{2,}\s*/, '').replace(/\s*[\s=\-_*#~\u2500-\u257f]{2,}$/, '');
        l = l.replace(/\s*\.{3,}\s+(?=\S)/g, ' - ').replace(/^[-*\u2022+]\s+/, '').replace(/[\u2014\u2013]/g, '-').replace(/\s--\s/g, ' - ').replace(/\u2192/g, '->');
        l = l.replace(/\s+/g, ' ').trim();
        if (l) out.push(l);
    }
    return out;
}

function firstSentence(text) {
    const re = /[.!?](?=\s|$)/g; let m;
    while ((m = re.exec(text))) {
        const upto = text.slice(0, m.index + 1), rest = text.slice(m.index + 1).trim();
        if (ABBREV.test(upto)) continue;
        if (rest && !/^[A-Z0-9"'(\[`<{]/.test(rest)) continue;
        return upto;
    }
    return text;
}

const DANGLING = /\s+(a|an|the|of|to|from|in|on|for|and|or|but|is|are|was|with|by|at|as|that|which|so|if|its|this|than|then|into|per|via)$/i;
const CLAUSE = [', ', '; ', ' - ', ' -> ', ' (', ': ', ' because ', ' so ', ' when ', ' while '];
const balance = (t) => {
    if ((t.match(/\(/g) || []).length > (t.match(/\)/g) || []).length) t = t.slice(0, t.lastIndexOf('(')).trim();
    if ((t.match(/"/g) || []).length % 2) t = t.slice(0, t.lastIndexOf('"')).trim();
    return t.replace(/[\s,;:(\-]+$/, '');
};

// True when position i is not inside an open bracket
const outside = (t, i) => { const p = t.slice(0, i); return (p.match(/\(/g) || []).length <= (p.match(/\)/g) || []).length; };
function lastBoundary(head, b) {
    let i = head.lastIndexOf(b);
    while (i >= 0 && !outside(head, i)) i = i > 0 ? head.lastIndexOf(b, i - 1) : -1;
    return i;
}

// Cut at a dash, else at another natural break (comma, bracket...) in the second half; otherwise at a word and end with "..."
function trimTo(text, max) {
    if (text.length <= max) return text;
    let head = text.slice(0, max + 1), cut = -1;
    const dash = lastBoundary(head, ' - ');
    if (dash >= 18) cut = dash;
    else for (const b of CLAUSE) { const i = lastBoundary(head, b); if (i > cut && i >= max * 0.5) cut = i; }
    if (cut >= 0) return balance(head.slice(0, cut).replace(/[\s,;:(\-]+$/, ''));
    head = text.slice(0, max - 3 + 1);
    cut = head.lastIndexOf(' ');
    if (cut < 10) cut = max - 3;
    let out = head.slice(0, cut).replace(/[\s,;:(\-]+$/, '');
    while (DANGLING.test(out) && out.length > 20) out = out.replace(DANGLING, '');
    out = balance(out);
    while (DANGLING.test(out) && out.length > 20) out = out.replace(DANGLING, '');
    return out.replace(/\.+$/, '') + '...';
}

// A short first line with no full stop is a TITLE ("Generic Column Sort"): keep it and add the next sentence.
function shortText(rawLines, max) {
    const lines = cleanLines(rawLines);
    if (!lines.length) return '';
    const isTitle = lines.length > 1 && lines[0].length <= 48 && !/[.!?:;,]$/.test(lines[0]) && /^[A-Z0-9"'(\[`<{\/]/.test(lines[1])
        && outside(lines[0], lines[0].length) && (lines[0].match(/"/g) || []).length % 2 === 0 && !DANGLING.test(lines[0]);
    if (isTitle) {
        const rest = firstSentence(lines.slice(1).join(' ')).replace(/[:]$/, '');
        const both = `${lines[0]} - ${rest}`;
        const room = max - lines[0].length - 3;
        const out = both.length <= max ? both : (room >= 25 ? `${lines[0]} - ${trimTo(rest, room)}` : (lines[0].length >= 10 ? lines[0] : trimTo(both, max)));
        return trimTo(out, max).replace(/\*\//g, '* /').replace(/--/g, '- -').trim();
    }
    const text = lines.join(' ');
    const s = firstSentence(text).replace(/[:]$/, '');
    return trimTo(s, max).replace(/\*\//g, '* /').replace(/--/g, '- -').trim();
}

// ---------- rewriting one file ----------
function rewrite(text, comments, style) {
    const lineStart = p => text.lastIndexOf('\n', p - 1) + 1;
    const lineEnd = p => { const i = text.indexOf('\n', p); return i < 0 ? text.length : i; };
    const isLine = c => style === 'sql' ? !c.block : (style === 'js' && !c.block);
    for (const c of comments) {
        c.ls = lineStart(c.start); c.le = lineEnd(c.end);
        const before = text.slice(c.ls, c.start), after = text.slice(c.end, c.le);
        c.before = before; c.indentLen = before.length;
        c.alone = /^\s*$/.test(before) && /^\s*$/.test(after);
        c.line = isLine(c);
        c.special = SPECIAL.test(c.text) || (c.block && c.text.startsWith('!'));
    }
    const marker = style === 'sql' ? '-- ' : '// ';
    const edits = []; let samples = []; let prevInline = null;
    for (let i = 0; i < comments.length; i++) {
        const c = comments[i];
        if (c.special) { prevInline = null; continue; }
        if (c.alone && c.line) {                              // a run of full-line comments
            const run = [c]; let last = c;
            while (comments[i + 1] && comments[i + 1].alone && comments[i + 1].line && !comments[i + 1].special && comments[i + 1].ls === last.le + 1) { last = comments[++i]; run.push(last); }
            const indent = c.before;
            if (prevInline && c.ls === prevInline.le + 1 && Math.abs(indent.length - prevInline.col) <= 2) {   // continuation of a trailing comment
                edits.push({ from: c.ls, to: Math.min(text.length, last.le + 1), to2: '' }); prevInline = null; continue;
            }
            prevInline = null;
            const short = shortText(run.map(r => r.text), WIDTH - indent.length - marker.length);
            const original = text.slice(c.ls, last.le);
            if (!short) edits.push({ from: c.ls, to: Math.min(text.length, last.le + 1), to2: '' });
            else { const repl = indent + marker + short; if (repl !== original) edits.push({ from: c.ls, to: last.le, to2: repl }); samples.push([original, repl]); }
            continue;
        }
        if (c.alone && c.block) {                             // one full-line block comment
            prevInline = null;
            const indent = c.before, open = style === 'html' ? '<!-- ' : (c.text.startsWith('*') && style !== 'css' ? '/** ' : '/* '), close = style === 'html' ? ' -->' : ' */';
            const short = shortText(c.text.split('\n'), WIDTH - indent.length - open.length - close.length);
            const original = text.slice(c.ls, c.le);
            if (!short) edits.push({ from: c.ls, to: Math.min(text.length, c.le + 1), to2: '' });
            else { const repl = indent + open + short + close; if (repl !== original) edits.push({ from: c.ls, to: c.le, to2: repl }); samples.push([original, repl]); }
            continue;
        }
        // a comment sharing its line with code
        const codeBefore = c.before.replace(/\s+$/, '');
        const codeLen = style === 'html' && c.block ? c.before.length : codeBefore.length;
        const room = INLINE_WIDTH - codeLen - 2 - marker.length;
        const original = text.slice(c.start, c.end);
        if (c.line) {
            const short = room >= 14 ? shortText([c.text], Math.min(room, 60)) : '';
            const repl = short ? marker + short : '';
            if (repl !== original) edits.push(repl ? { from: c.start, to: c.end, to2: repl } : { from: codeBefore.length + c.ls, to: c.end, to2: '' });
            samples.push([original, repl]); prevInline = { le: c.le, col: c.indentLen };
        } else {
            prevInline = null;
            const open = style === 'html' ? '<!-- ' : '/* ', close = style === 'html' ? ' -->' : ' */';
            const short = shortText(c.text.split('\n'), 40);
            if (short) { const repl = open + short + close; if (repl !== original) edits.push({ from: c.start, to: c.end, to2: repl }); samples.push([original, repl]); }
        }
    }
    edits.sort((a, b) => b.from - a.from);
    let out = text;
    for (const e of edits) out = out.slice(0, e.from) + e.to2 + out.slice(e.to);
    return { text: out, samples };
}

// ---------- per file type ----------
const SCRIPT_RE = /<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/gi;

function processJs(code) { const r = rewrite(code, jsComments(code), 'js'); return r; }
function processCss(code) { return rewrite(code, cssComments(code), 'css'); }
function processSql(code) { return rewrite(code, sqlComments(code), 'sql'); }

function processHtml(code) {
    const blocks = []; let samples = [];
    const masked = code.replace(SCRIPT_RE, (all, tag, attrs, body) => {
        let newBody = body;
        const isJs = tag.toLowerCase() === 'script' && !/\bsrc\s*=/.test(attrs) && !/type\s*=\s*["'](?!text\/javascript|module)/i.test(attrs);
        if (tag.toLowerCase() === 'style') { const r = processCss(body); newBody = r.text; samples.push(...r.samples); }
        else if (isJs && body.trim()) { const r = processJs(body); newBody = r.text; samples.push(...r.samples); }
        blocks.push(`<${tag}${attrs}>${newBody}</${tag}>`);
        return `\u0000BLOCK${blocks.length - 1}\u0000`;
    });
    const r = rewrite(masked, htmlComments(masked).filter(c => !/^\[if /.test(c.text)), 'html');
    samples.push(...r.samples);
    return { text: r.text.replace(/\u0000BLOCK(\d+)\u0000/g, (m, i) => blocks[+i]), samples };
}

// ---------- checking that only comments changed ----------
const sig = (code) => { const ast = (() => { try { return parseJs(code, 'script'); } catch (e) { return parseJs(code, 'module'); } })(); return JSON.stringify(ast, (k, v) => (k === 'start' || k === 'end') ? undefined : v); };
const strip = (code, finder) => { const cs = finder(code); let out = '', p = 0; for (const c of cs) { out += code.slice(p, c.start); p = c.end; } return (out + code.slice(p)).replace(/\s+/g, ' ').trim(); };

function sameCode(before, after, kind) {
    if (kind === 'js') return sig(before) === sig(after);
    if (kind === 'css') return strip(before, cssComments) === strip(after, cssComments);
    if (kind === 'sql') return strip(before, sqlComments) === strip(after, sqlComments);
    const parts = s => { const b = []; const rest = s.replace(SCRIPT_RE, (all, tag, attrs, body) => { b.push([tag.toLowerCase(), attrs, body]); return '\u0000'; }); return { b, rest: rest.replace(/<!--(?!\[if )[\s\S]*?-->/g, '').replace(/\s+/g, ' ').trim() }; };
    const x = parts(before), y = parts(after);
    if (x.rest !== y.rest || x.b.length !== y.b.length) return false;
    return x.b.every(([tag, attrs, body], i) => {
        const [tag2, attrs2, body2] = y.b[i];
        if (tag !== tag2 || attrs !== attrs2) return false;
        if (tag === 'style') return strip(body, cssComments) === strip(body2, cssComments);
        if (/\bsrc\s*=/.test(attrs) || !body.trim()) return body === body2;
        if (/type\s*=\s*["'](?!text\/javascript|module)/i.test(attrs)) return body === body2;
        return sig(body) === sig(body2);
    });
}

// ---------- walking the project ----------
function listFiles(dir, out = []) {
    for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
        if (name.isDirectory()) { if (!SKIP_DIRS.has(name.name)) listFiles(path.join(dir, name.name), out); continue; }
        const ext = path.extname(name.name).toLowerCase();
        if (!KINDS[ext] || /\.min\.js$/.test(name.name) || name.name === 'shorten-comments.js') continue;
        out.push(path.join(dir, name.name));
    }
    return out;
}

const count = (text, kind) => {
    const cs = kind === 'js' ? jsComments(text) : kind === 'css' ? cssComments(text) : kind === 'sql' ? sqlComments(text) : htmlComments(text);
    let lines = 0, longest = 0;
    for (const c of cs) { const s = text.slice(c.start, c.end).split('\n'); lines += s.length; for (const l of s) longest = Math.max(longest, l.trim().length); }
    return { comments: cs.length, lines, longest };
};

const countFile = (text, kind) => {
    if (kind !== 'html') return count(text, kind);
    let a = { comments: 0, lines: 0, longest: 0 };
    const add = r => { a.comments += r.comments; a.lines += r.lines; a.longest = Math.max(a.longest, r.longest); };
    add(count(text.replace(SCRIPT_RE, ''), 'html'));
    text.replace(SCRIPT_RE, (all, tag, attrs, body) => { if (tag.toLowerCase() === 'style') add(count(body, 'css')); else if (!/\bsrc\s*=/.test(attrs) && body.trim() && !/type\s*=\s*["'](?!text\/javascript|module)/i.test(attrs)) add(count(body, 'js')); return all; });
    return a;
};

function restore(dir) {
    const base = path.resolve(dir); let n = 0;
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name !== 'README.txt' && e.name !== 'shorten-comments-report.txt') { fs.copyFileSync(p, path.join(ROOT, path.relative(base, p))); n++; } } })(base);
    console.log(`Restored ${n} files from ${base}`);
}

// Compares every file now on disk with its backup: only comments may differ.
function verify(dir) {
    const base = path.resolve(dir); const bad = []; let n = 0;
    (function walk(d) {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) { walk(p); continue; }
            if (e.name === 'README.txt' || e.name === 'shorten-comments-report.txt') continue;
            const rel = path.relative(base, p), now = path.join(ROOT, rel);
            const kind = KINDS[path.extname(e.name).toLowerCase()];
            const norm = f => fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
            n++;
            try { if (!fs.existsSync(now) || !sameCode(norm(p), norm(now), kind)) bad.push(rel); } catch (err) { bad.push(`${rel} (${err.message.split('\n')[0]})`); }
        }
    })(base);
    console.log(`Compared ${n} files with the backup. Code identical (only comments differ): ${n - bad.length}`);
    if (bad.length) console.log('DIFFERENT:\n  ' + bad.join('\n  ')); else console.log('Every file passed: no code was changed.');
}

function main() {
    if (RESTORE) return restore(RESTORE);
    if (VERIFY) return verify(VERIFY);
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const backup = path.resolve(ROOT, '..', 'comments-backup-' + stamp);
    const total = { files: 0, changed: 0, before: { comments: 0, lines: 0, longest: 0 }, after: { comments: 0, lines: 0, longest: 0 }, skipped: [], reverted: [] };
    const allSamples = [], perFile = [];
    for (const file of listFiles(ROOT)) {
        const kind = KINDS[path.extname(file).toLowerCase()];
        const raw = fs.readFileSync(file, 'utf8');
        const bom = raw.charCodeAt(0) === 0xFEFF ? '\uFEFF' : '';
        const eol = raw.includes('\r\n') ? '\r\n' : '\n';
        const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
        const rel = path.relative(ROOT, file);
        total.files++;
        let result, b;
        try {
            b = countFile(text, kind);
            result = kind === 'js' ? processJs(text) : kind === 'css' ? processCss(text) : kind === 'sql' ? processSql(text) : processHtml(text);
        } catch (e) { total.skipped.push(`${rel} (${e.message.split('\n')[0]})`); continue; }
        total.before.comments += b.comments; total.before.lines += b.lines; total.before.longest = Math.max(total.before.longest, b.longest);
        let after = b;
        if (result.text !== text) {
            let ok = false;
            try { ok = sameCode(text, result.text, kind); } catch (e) { ok = false; }
            if (!ok) { total.reverted.push(rel); }
            else {
                after = countFile(result.text, kind); total.changed++;
                allSamples.push(...result.samples.map(s => [rel, ...s]));
                if (!DRY) {
                    const dest = path.join(backup, rel); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, raw);
                    fs.writeFileSync(file, bom + result.text.replace(/\n/g, eol));
                }
            }
        }
        perFile.push([rel, b.lines, after.lines]);
        total.after.comments += after.comments; total.after.lines += after.lines; total.after.longest = Math.max(total.after.longest, after.longest);
    }
    if (!DRY && total.changed) fs.writeFileSync(path.join(backup, 'README.txt'), `Originals before shortening comments.\nRestore with:\n  node scripts/shorten-comments.js --restore="${backup}"\n`);
    console.log(`${DRY ? 'DRY RUN: nothing was changed.\n' : ''}Files checked: ${total.files}, changed: ${total.changed}`);
    const reportFile = path.join(DRY ? path.resolve(ROOT, '..') : backup, 'shorten-comments-report.txt');
    if (DRY || args.includes('--verbose')) { console.log('\nComment lines per file (before -> after):'); for (const [f, x, y] of perFile) console.log(`  ${f.padEnd(52)} ${String(x).padStart(4)} -> ${String(y).padStart(4)}`); console.log(''); }
    console.log(`Comment lines: ${total.before.lines} -> ${total.after.lines}  | longest comment line: ${total.before.longest} -> ${total.after.longest} characters`);
    if (total.skipped.length) console.log('Skipped (could not be read as code, left alone):\n  ' + total.skipped.join('\n  '));
    if (total.reverted.length) console.log('Left alone because the code check failed:\n  ' + total.reverted.join('\n  '));
    if (!DRY && total.changed) console.log(`Backup of the originals: ${backup}`);
    if (allSamples.length) console.log(`Every change (before => after) is listed in: ${reportFile}`);
    if (SAMPLES) { const step = Math.max(1, Math.floor(allSamples.length / SAMPLES)); console.log('\nSamples (before -> after):'); for (let i = 0; i < allSamples.length; i += step) { const [f, a, r] = allSamples[i]; console.log(`\n[${f}]\n${a.split('\n').map(l => '  - ' + l).join('\n')}\n  + ${r || '(removed)'}`); } }
    if (allSamples.length) fs.writeFileSync(reportFile, allSamples.map(([f, a, r]) => `[${f}]\n${a}\n=> ${r || '(removed)'}\n`).join('\n'));
}

if (require.main === module) main(); else module.exports = { shortText, trimTo, firstSentence, cleanLines };
