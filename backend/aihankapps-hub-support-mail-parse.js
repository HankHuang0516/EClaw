'use strict';
// Takes one raw mail message apart for aihankapps-hub-support-mail.js: who it is from, its subject, its words, and which types
// of file came with it. Written here because the message comes from anybody and is read inside the main server: general mail
// parsers were measured to need half a minute, or all the memory, for a 256 KB message built for that. Every step here
// goes over the text once (no pattern may try a run of characters again from each of its positions), and the number of parts, their depth and the headers have limits. What does not fit is left out:
// the whole message is in the owner's mailbox.
//
// The message is handled as latin1, one character per byte, until a text's own charset is known.

const HEAD_MAX = 64 * 1024, VALUE_MAX = 2000, PARTS_MAX = 60, DEPTH_MAX = 8, BOUNDARY_MAX = 70, PEOPLE_MAX = 10;

// Names mail programs use that TextDecoder does not know.
const PAGES = { 950: 'big5', 936: 'gbk', 932: 'shift_jis', 949: 'euc-kr', 65001: 'utf-8' };
const bad = text => text.split('\ufffd').length;
// No charset, or one that says nothing: UTF-8 when it is, else Big5 when that fits better. Half a character at the end is no sign.
function guess(bytes) {
    const text = new TextDecoder('utf-8').decode(bytes, { stream: true });
    if (!text.includes('\ufffd')) return text;
    const big5 = new TextDecoder('big5').decode(bytes, { stream: true });
    return bad(big5) < bad(text) ? big5 : text;
}
function decode(bytes, charset = '') {
    const name = String(charset).trim().toLowerCase(), page = /^(?:x-)?(?:cp|ms|windows|ibm)?[-_]?(\d{3,5})$/.exec(name);
    if (['', 'us-ascii', 'ascii', '7bit', '8bit'].includes(name)) return guess(bytes);
    try { return new TextDecoder((page && PAGES[page[1]]) || (/big-?5/.test(name) ? 'big5' : name)).decode(bytes); } catch (_) { return guess(bytes); }
}
// A header value: its bytes above 127, if there are any, are text in a charset nobody named.
const readable = (value = '') => (/[\u0080-\u00ff]/.test(value) ? guess(Buffer.from(value, 'latin1')) : value);
const quoted = text => text.replace(/=\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_all, code) => String.fromCharCode(parseInt(code, 16)));

// =?utf-8?B?…?= words. One character can be split over two of them, so neighbours in one charset are joined before decoding.
function headerText(value) {
    const out = [], word = /=\?([\w.:-]{1,40})(?:\*[\w-]{0,20})?\?([bq])\?([^?]*)\?=/gi;
    let at = 0, bytes = [], charset = null;
    const flush = () => { if (bytes.length) out.push(decode(Buffer.concat(bytes), charset)); bytes = []; charset = null; };
    const plain = text => { if (text) { flush(); out.push(text); } };
    for (let found = word.exec(value); found; found = word.exec(value)) {
        const between = value.slice(at, found.index), name = found[1].toLowerCase();
        if (between.trim() || charset === null) plain(between);
        if (charset !== null && charset !== name) flush();
        charset = name;
        bytes.push(/b/i.test(found[2]) ? Buffer.from(found[3], 'base64') : Buffer.from(quoted(found[3].replace(/_/g, ' ')), 'latin1'));
        at = found.index + found[0].length;
    }
    plain(value.slice(at));
    flush();
    return out.join('');
}

// Names to first values, each run of spaces as one. A line that starts with a space continues the one before it. A value of
// VALUE_MAX characters was cut there.
function headersOf(head) {
    const headers = new Map();
    let name = null, value = [], length = 0;
    const keep = () => { if (name) headers.set(name, value.join(' ').replace(/[ \t]+/g, ' ').trim().slice(0, VALUE_MAX)); };
    for (const line of head.slice(0, HEAD_MAX).split('\n')) {
        if (line[0] === ' ' || line[0] === '\t') {
            if (name && length < HEAD_MAX) { value.push(line); length += line.length; }
            continue;
        }
        keep();
        const colon = line.indexOf(':'), key = colon > 0 && colon < 80 ? line.slice(0, colon).trim().toLowerCase() : '';
        name = /^[a-z0-9-]+$/.test(key) && !headers.has(key) ? key : null;
        if (name) { value = [line.slice(colon + 1)]; length = 0; }
    }
    keep();
    return headers;
}
function split(text) {
    if (text[0] === '\n') return { headers: new Map(), body: text.slice(1), long: false };
    const end = text.indexOf('\n\n');
    return { headers: headersOf(end < 0 ? text : text.slice(0, end)), body: end < 0 ? '' : text.slice(end + 2), long: (end < 0 ? text.length : end) > HEAD_MAX };
}
// text/plain; name="a; b". whole: false when the value was cut or a quote never ends, so a parameter may be missing.
function typed(value = '') {
    const fields = [[]];
    let inQuotes = false;
    for (let at = 0; at < value.length; at++) {
        const c = value[at];
        if (inQuotes && c === '\\') { fields[fields.length - 1].push(value[++at] || ''); continue; }
        if (c === '"') inQuotes = !inQuotes;
        else if (c === ';' && !inQuotes) fields.push([]);
        else fields[fields.length - 1].push(c);
    }
    const [type, ...rest] = fields.map(f => f.join('').trim()), params = new Map();
    for (const field of rest) {
        const equals = field.indexOf('='), name = field.slice(0, equals < 0 ? field.length : equals).trim().toLowerCase();
        if (name && !params.has(name)) params.set(name, equals < 0 ? '' : field.slice(equals + 1).trim());
    }
    return { type: type.toLowerCase(), params, whole: !inQuotes && value.length < VALUE_MAX };
}
// "Name" <address>, address (Name), address; the first ten.
function people(value = '') {
    const list = [];
    let words = [], note = [], address = null, inside = '';                  // inside: '"', '<', '(' or nothing
    const end = () => {
        const text = words.join('').trim(), plain = address === null ? text.split(' ').find(w => w.includes('@')) : undefined;
        const found = (address === null ? plain || '' : address.join('')).trim();
        const name = (plain === undefined ? text : text.split(' ').filter(w => w !== plain).join(' ')) || note.join('').trim();
        if (found || name) list.push({ name: headerText(name).slice(0, 80), address: found.slice(0, 120) });
        words = []; note = []; address = null;
    };
    for (let at = 0; at < value.length && list.length < PEOPLE_MAX; at++) {
        const c = value[at], into = inside === '<' ? address : inside === '(' ? note : words;
        if (c === '\\' && (inside === '"' || inside === '(')) into.push(value[++at] || '');
        else if (inside) { if (c === { '"': '"', '<': '>', '(': ')' }[inside]) inside = ''; else into.push(c); }
        else if (c === ',' || c === ';') end();
        else if (c === '"' || c === '(' || c === '<') { inside = c; if (c === '<') address = []; }
        else words.push(c);
    }
    if (list.length < PEOPLE_MAX) end();
    return list;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', zwnj: '', zwj: '' };
const decodeEntity = (whole, name) => {
    if (name[0] !== '#') return Object.prototype.hasOwnProperty.call(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 31 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
};
const entities = text => text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, decodeEntity);
// Everything in an HTML text, for telling which app it is about: its words with the tags taken out, so that a word a tag cut in
// two is whole again and quotes are in it, and then the tags, for their links.
function wholeHtml(html) {
    const tags = [];
    const words = html.replace(/<[^<>]*>/g, tag => { if (tag.length > 9) tags.push(tag); return ''; });         // a shorter one has no link
    const all = entities(words + '\n' + tags.join('\n'));
    return all.includes('&#') ? entities(all) : all;
}
// The words of an HTML message. A quoted block becomes one line 「>」, the mark of a quote in plain mail.
function htmlText(html) {
    const lower = html.replace(/[A-Z]+/g, s => s.toLowerCase()), out = [];      // the same length, unlike toLowerCase() of any text
    let quotes = 0;
    const say = text => { if (quotes === 0) out.push(text); };
    for (let at = 0; at < html.length;) {
        const open = html.indexOf('<', at);
        if (open < 0) { say(html.slice(at)); break; }
        say(html.slice(at, open));
        if (!/[a-z/!?]/.test(lower[open + 1] || '')) { say('<'); at = open + 1; continue; }
        const comment = html.startsWith('<!--', open);
        const end = html.indexOf(comment ? '-->' : '>', open + 1);
        if (end < 0) break;
        at = end + (comment ? 3 : 1);
        const tag = comment ? '' : (/^<(\/?[a-z0-9]{1,12})/.exec(lower.slice(open, open + 14)) || [])[1] || '';
        if (['style', 'script', 'head', 'title', 'template'].includes(tag)) {
            const close = lower.indexOf('</' + tag, at);
            if (close < 0) break;
            at = close;
        } else if (tag === 'blockquote') { say('\n>\n\n'); quotes++; }
        else if (tag === '/blockquote') quotes = Math.max(0, quotes - 1);
        else if (/^\/?(?:br|p|div|tr|li|h[1-6]|table|ul|ol|hr)$/.test(tag)) say('\n');
        else if (/^\/?t[dh]$/.test(tag)) say(' ');
    }
    return entities(out.join(''));
}
// One space for a run of them, no more than one empty line in a row.
const tidy = text => String(text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u0020\u007f\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g, ' ')
    .replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// Each part's text; open: the message ended before the part did.
function partsOf(body, boundary) {
    const parts = [], text = '\n' + body, mark = '\n--' + boundary;
    let from = -1;
    for (let at = text.indexOf(mark); at >= 0 && parts.length < PARTS_MAX; at = text.indexOf(mark, at + 1)) {
        const after = at + mark.length, newline = text.indexOf('\n', after), end = newline < 0 ? text.length : newline;
        const rest = text.slice(after, Math.min(end, after + 80)).trim();
        if (rest !== '' && rest !== '--') continue;
        if (from >= 0) parts.push({ text: text.slice(from, at), open: false });
        from = rest === '--' ? -1 : end + 1;
        if (rest === '--') return parts;
    }
    if (from >= 0 && parts.length < PARTS_MAX) parts.push({ text: text.slice(from), open: true });
    return parts;
}
const NO_WORDS = { text: '', open: false };
const isName = key => /^(?:file)?name(?:\*|$)/.test(key);                      // name, name*, name*0, filename*0*
// The words of one part, its own parts included. open: they may go on after the end of what was sent here.
// seen collects on the way: files, the types of the files; about, everything that can tell which app the letter is about,
// also what is not among its words; unread, a limit was met and something was left out.
function wordsOf({ headers, body, long }, open, seen, depth = 0) {
    const { type, params, whole } = typed(headers.get('content-type')), where = typed(headers.get('content-disposition'));
    if (long) seen.unread = true;
    if (seen.left-- <= 0 || depth > DEPTH_MAX) { seen.unread = true; return NO_WORDS; }
    if (type.startsWith('multipart/')) {
        const boundary = params.get('boundary') || '';
        if (!boundary || boundary.length > BOUNDARY_MAX) { seen.unread = true; return NO_WORDS; }
        const parts = partsOf(body, boundary);
        if (parts.length >= PARTS_MAX) seen.unread = true;
        const words = parts.map(part => {
            const own = split(part.text);
            return { type: typed(own.headers.get('content-type')).type, ...wordsOf(own, open && part.open, seen, depth + 1) };
        }).filter(w => w.text);
        if (type !== 'multipart/alternative') return { text: words.map(w => w.text).join('\n\n'), open: words.some(w => w.open) };
        return words.find(w => w.type === '' || w.type === 'text/plain') || words[0] || NO_WORDS;
    }
    const names = [params, where.params].map(p => [...p].filter(([key]) => isName(key)).map(([, value]) => headerText(readable(value))).join(''));
    seen.about.push(...names);
    // A part with a file name, in either header, is a file. So is one whose header could not be read to its end.
    const isText = (type === '' || type === 'text/plain' || type === 'text/html') && where.type !== 'attachment' && whole && where.whole && ![...params.keys(), ...where.params.keys()].some(isName);
    if (!isText) seen.files.push(type || 'application/octet-stream');
    if (type !== '' && !/^(?:text|message)\//.test(type)) return NO_WORDS;
    const encoding = String(headers.get('content-transfer-encoding') || '').toLowerCase();
    const bytes = encoding === 'base64' ? Buffer.from(body, 'base64') : Buffer.from(encoding === 'quoted-printable' ? quoted(body) : body, 'latin1');
    if (type.startsWith('message/')) {                                          // a letter as a file: only for what it is about
        const inner = split(bytes.toString('latin1')), aside = { ...seen, files: [] };
        for (const name of ABOUT_HEADERS) aside.about.push(headerText(readable(inner.headers.get(name))));
        wordsOf(inner, open, aside, depth + 1);
        seen.left = aside.left;
        seen.unread = aside.unread;
        return NO_WORDS;
    }
    const text = decode(bytes, params.get('charset'));
    seen.about.push(type === 'text/html' ? wholeHtml(text) : entities(text));
    return isText ? { text: tidy(type === 'text/html' ? htmlText(text) : text), open } : NO_WORDS;
}

const ABOUT_HEADERS = ['subject', 'from', 'reply-to', 'sender', 'to', 'cc', 'list-id'];
// raw: Buffer; cut: the message went on after it. Answers null when it is not a mail message at all.
function parse(raw, { cut = false } = {}) {
    const message = split(raw.toString('latin1').replace(/\r\n?/g, '\n')), { headers } = message;
    if (!['from', 'subject', 'date', 'message-id'].some(name => headers.has(name))) return null;
    const seen = { files: [], about: ABOUT_HEADERS.map(name => headerText(readable(headers.get(name)))), unread: false, left: PARTS_MAX };
    const { text, open } = wordsOf(message, cut, seen), who = name => people(readable(headers.get(name)));
    return { headers, from: who('from'), replyTo: who('reply-to'), others: [...who('sender'), ...who('to'), ...who('cc')],
        subject: tidy(headerText(readable(headers.get('subject')))).replace(/\n/g, ' '), text, open, files: seen.files, about: seen.about.join('\n'), unread: seen.unread };
}

module.exports = { parse, headerText, htmlText, PARTS_MAX, DEPTH_MAX };
