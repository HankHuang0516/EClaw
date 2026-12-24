'use strict';

// Puts ?v=<content hash> on every local .js/.css a page loads.
//
// Cloudflare and browsers keep these files for hours (the zone turns our max-age=600 into 4 h),
// so after a deploy a returning visitor got the new page with yesterday's scripts: on 2026-12-24
// the home page showed the English default and /arena showed the key "arena_comments_empty".
// The address now changes exactly when the file's content changes, so an unchanged 8 MB
// translation file is not downloaded again after every deploy.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TAG_RE = /<(?:script|link)\b[^>]*>/gi;
const ATTR_RE = /(\s(?:src|href)\s*=\s*)(["'])([^"']+)\2/i;

/** @param {Array<[string, string]>} mounts URL prefix -> folder, e.g. ['/shared/', '/app/public/shared'] */
function createAssetVersions(mounts) {
    const known = new Map(); // file -> { stamp, version }

    function fileFor(urlPath) {
        if (!/\.(?:js|css)$/i.test(urlPath)) return null;
        for (const [prefix, dir] of mounts) {
            if (!urlPath.startsWith(prefix)) continue;
            const file = path.join(dir, urlPath.slice(prefix.length));
            return file.startsWith(dir + path.sep) ? file : null;
        }
        return null;
    }

    function versionOfFile(file) {
        let stat;
        try { stat = fs.statSync(file); } catch (_) { return null; }
        if (!stat.isFile()) return null;
        const stamp = `${stat.mtimeMs}:${stat.size}`;
        const hit = known.get(file);
        if (hit && hit.stamp === stamp) return hit.version;
        const version = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
        known.set(file, { stamp, version });
        return version;
    }

    /** '/shared/i18n.js' -> '/shared/i18n.js?v=0123456789ab'. Anything not ours comes back unchanged. */
    function url(address, pagePath = '/') {
        let target;
        try { target = new URL(address, 'http://page.invalid' + pagePath); } catch (_) { return address; }
        if (target.host !== 'page.invalid') return address;
        let urlPath;
        try { urlPath = decodeURIComponent(target.pathname); } catch (_) { return address; }
        const file = fileFor(urlPath);
        const version = file && versionOfFile(file);
        if (!version) return address;
        const hashAt = address.indexOf('#');
        // A version typed by hand would never match the file, so it is replaced.
        const main = (hashAt < 0 ? address : address.slice(0, hashAt)).replace(/([?&])v=[^&]*&?/, '$1').replace(/[?&]$/, '');
        return main + (main.includes('?') ? '&' : '?') + 'v=' + version + (hashAt < 0 ? '' : address.slice(hashAt));
    }

    function stamp(html, pagePath) {
        return html.replace(TAG_RE, tag => tag.replace(ATTR_RE, (_all, lead, quote, address) =>
            lead + quote + url(address, pagePath) + quote));
    }

    /** Send an HTML file with its script and style addresses versioned. */
    function sendPage(res, file, pagePath, next) {
        fs.readFile(file, 'utf8', (err, html) => {
            if (err) return next(err.code === 'ENOENT' ? undefined : err);
            // The page itself must be asked for again, otherwise it keeps pointing at old versions.
            res.set('Cache-Control', 'no-cache');
            res.type('html').send(stamp(html, pagePath));
        });
    }

    /**
     * Middleware in front of express.static: versions the pages in `dir`. Pages that load none of
     * our versioned folders fall through to express.static untouched.
     */
    function pages(dir, setHeaders) {
        return (req, res, next) => {
            if (req.method !== 'GET' && req.method !== 'HEAD') return next();
            let rel;
            try { rel = decodeURIComponent(req.path); } catch (_) { return next(); }
            if (rel.endsWith('/')) rel += 'index.html';
            if (!rel.endsWith('.html')) return next();
            const file = path.join(dir, rel);
            if (!file.startsWith(dir + path.sep)) return next();
            fs.readFile(file, 'utf8', (err, html) => {
                if (err) return next();
                const out = stamp(html, req.baseUrl + req.path);
                if (out === html) return next();
                res.set('Cache-Control', 'no-cache');
                if (setHeaders) setHeaders(res, file);
                res.type('html').send(out);
            });
        };
    }

    /**
     * For express.static's setHeaders. Returns true when the request named a version.
     * A version that is not this file's happens while two deploys overlap: the old server must not
     * let its copy be stored under the new address.
     */
    function setVersionedHeaders(res, file) {
        const asked = res.req && res.req.query && res.req.query.v;
        if (typeof asked !== 'string' || !/\.(?:js|css)$/i.test(file)) return false;
        if (asked === versionOfFile(file)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
        else res.set('Cache-Control', 'no-store');
        return true;
    }

    return { url, stamp, sendPage, pages, setVersionedHeaders };
}

module.exports = { createAssetVersions };
