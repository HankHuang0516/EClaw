'use strict';
// Takes one raw mail message apart for aihankapps-hub-support-mail.js: who it is from, its subject, its words, and which types
// of file came with it. Written here because the message comes from anybody and is read inside the main server: general mail
// parsers were measured to need half a minute, or all the memory, for a 256 KB message built for that. Every step here
// goes over the text once, and the number of parts, their depth and the headers have limits. What does not fit is left out:
// the whole message is in the owner's mailbox.
//
// The message is handled as latin1, one character per byte, until a text's own charset is known.

const HEAD_MAX = 64 * 1024, VALUE_MAX = 2000, PARTS_MAX = 60, DEPTH_MAX = 8;

const decode = (bytes, charset) => {
    try { return new TextDecoder(String(charset || 'utf-8').trim() || 'utf-8').decode(bytes); } catch (_) { return new TextDecoder('utf-8').decode(bytes); }
};
const quoted = text => text.replace(/=\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_all, code) => String.fromCharCode(parseInt(code, 16)));

// =?utf-8?B?…?= words. One character can be split over two of them, so neighbours in one charset are joined before decoding.
function headerText(value) {
    const out = [], word = /=\?([\w.:-]{1,40})(?:\*[\w-]{0,20})?\?([bq])\?([^?]*)\?=/gi;
    let at = 0, bytes = [], charset = null;
    const flush = () => { if (bytes.length) out.push(decode(Buffer.concat(bytes), charset)); bytes = []; charset = null; };
    const plain = text => { if (text) { flush(); out.push(decode(Buffer.from(text, 'latin1'))); } };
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

// Names to first values. A line that starts with a space continues the one before it.
function headersOf(head) {
    const headers = new Map();
    let name = null;
    for (const line of head.slice(0, HEAD_MAX).split('\n')) {
        if (/^[ \t]/.test(line)) {
            if (name && headers.get(name).length < VALUE_MAX) headers.set(name, (headers.get(name) + ' ' + line.slice(0, VALUE_MAX).trim()).slice(0, VALUE_MAX));
            continue;
        }
        const colon = line.indexOf(':'), key = colon > 0 && colon < 80 ? line.slice(0, colon).trim().toLowerCase() : '';
        name = /^[a-z0-9-]+$/.test(key) && !headers.has(key) ? key : null;
        if (name) headers.set(name, line.slice(colon + 1, colon + 1 + VALUE_MAX).trim());
    }
    return headers;
}
function split(text) {
    if (text[0] === '\n') return { headers: new Map(), body: text.slice(1) };
    const end = text.indexOf('\n\n');
    return { headers: headersOf(end < 0 ? text : text.slice(0, end)), body: end < 0 ? '' : text.slice(end + 2) };
}
const typed = value => {
    const params = {};
    for (const [, name, inQuotes, bare] of String(value || '').matchAll(/;\s*([\w*-]+)\s*=\s*(?:"([^"]*)"|([^;\s"]*))/g)) params[name.toLowerCase()] = inQuotes === undefined ? bare : inQuotes;
    return { type: String(value || '').split(';')[0].trim().toLowerCase(), params };
};
// "Name" <address>, …; an address alone counts too.
function people(value) {
    const list = [];
    for (const [, inQuotes, bare, address] of String(value || '').matchAll(/(?:"((?:[^"\\]|\\.)*)"|([^<>,"]*))\s*<([^<>]*)>/g)) list.push({ name: headerText((inQuotes || bare || '').trim()).slice(0, 80), address: address.trim().slice(0, 120) });
    for (const [address] of String(value || '').matchAll(/[^\s<>,;:"()]{1,64}@[^\s<>,;:"()]{1,60}/g)) if (!list.some(p => p.address === address)) list.push({ name: '', address });
    return list.slice(0, 4);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntity = (whole, name) => {
    if (name[0] !== '#') return Object.prototype.hasOwnProperty.call(ENTITIES, name.toLowerCase()) ? ENTITIES[name.toLowerCase()] : whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 31 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
};
// The words of an HTML message.
function htmlText(html) {
    const lower = html.toLowerCase(), out = [];
    for (let at = 0; at < html.length;) {
        const open = html.indexOf('<', at);
        if (open < 0) { out.push(html.slice(at)); break; }
        out.push(html.slice(at, open));
        if (!/[a-z/!?]/.test(lower[open + 1] || '')) { out.push('<'); at = open + 1; continue; }
        const comment = html.startsWith('<!--', open);
        const end = html.indexOf(comment ? '-->' : '>', open + 1);
        if (end < 0) break;
        at = end + (comment ? 3 : 1);
        const tag = comment ? '' : (/^<(\/?[a-z0-9]{1,12})/.exec(lower.slice(open, open + 14)) || [])[1] || '';
        if (['style', 'script', 'head', 'title', 'template'].includes(tag)) {
            const close = lower.indexOf('</' + tag, at);
            if (close < 0) break;
            at = close;
        } else if (/^\/?(?:br|p|div|tr|li|h[1-6]|table|ul|ol|blockquote|hr)$/.test(tag)) out.push('\n');
        else if (/^\/?t[dh]$/.test(tag)) out.push(' ');
    }
    return out.join('').replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, decodeEntity);
}
const tidy = text => {
    const lines = [];
    for (const line of String(text).split(/\r\n|\r|\n/)) {
        const one = line.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim();
        if (one || (lines.length && lines[lines.length - 1])) lines.push(one);
    }
    return lines.join('\n').trim();
};

function partsOf(body, boundary) {
    const parts = [], text = '\n' + body, mark = '\n--' + boundary;
    let from = -1;
    for (let at = text.indexOf(mark); at >= 0 && parts.length < PARTS_MAX; at = text.indexOf(mark, at + 1)) {
        const after = at + mark.length, newline = text.indexOf('\n', after), end = newline < 0 ? text.length : newline;
        const rest = text.slice(after, Math.min(end, after + 80)).trim();
        if (rest !== '' && rest !== '--') continue;
        if (from >= 0) parts.push(text.slice(from, at));
        from = rest === '--' ? -1 : end + 1;
        if (rest === '--') return parts;
    }
    if (from >= 0 && parts.length < PARTS_MAX) parts.push(text.slice(from));       // the message was cut before its end
    return parts;
}
// The words of one part, its own parts included. files: the types of the files met on the way.
function wordsOf({ headers, body }, files, left, depth = 0) {
    const { type, params } = typed(headers.get('content-type'));
    if (left.parts-- <= 0) return '';
    if (type.startsWith('multipart/')) {
        if (!params.boundary || depth >= DEPTH_MAX) return '';
        const words = partsOf(body, params.boundary).map(part => { const own = split(part); return { type: typed(own.headers.get('content-type')).type, text: wordsOf(own, files, left, depth + 1) }; });
        if (type !== 'multipart/alternative') return words.map(w => w.text).filter(Boolean).join('\n\n');
        const best = words.find(w => w.text && (w.type === '' || w.type === 'text/plain')) || words.find(w => w.text);
        return best ? best.text : '';
    }
    const where = typed(headers.get('content-disposition'));
    const isText = (type === '' || type === 'text/plain' || type === 'text/html') && where.type !== 'attachment' && !['filename', 'filename*', 'filename*0', 'filename*0*'].some(k => k in where.params);
    if (!isText) { files.push(type || 'application/octet-stream'); return ''; }
    const encoding = String(headers.get('content-transfer-encoding') || '').trim().toLowerCase();
    const bytes = encoding === 'base64' ? Buffer.from(body, 'base64') : Buffer.from(encoding === 'quoted-printable' ? quoted(body) : body, 'latin1');
    const text = decode(bytes, params.charset);
    return tidy(type === 'text/html' ? htmlText(text) : text);
}

// raw: Buffer. Answers null when it is not a mail message at all.
function parse(raw) {
    const message = split(raw.toString('latin1').replace(/\r\n?/g, '\n')), { headers } = message;
    if (!['from', 'subject', 'date', 'message-id'].some(name => headers.has(name))) return null;
    const files = [], text = wordsOf(message, files, { parts: PARTS_MAX });
    return { headers, from: people(headers.get('from')), replyTo: people(headers.get('reply-to')), cc: people(headers.get('cc')),
        subject: tidy(headerText(headers.get('subject') || '')).replace(/\n/g, ' '), text, files };
}

module.exports = { parse, headerText, htmlText, PARTS_MAX, DEPTH_MAX };
