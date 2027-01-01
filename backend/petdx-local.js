/**
 * petdx-local — pet sprites on the host's own disk, in front of R2.
 *
 * PETDX_LOCAL_DIR points at a read-only folder laid out like the R2 prefix:
 * `<dir>/<slug>/sprite.webp`. Unset = feature off, everything stays on R2.
 *
 * Switch back to R2 at any time, no restart: create `<dir>/.use-r2`.
 * Any local problem (missing file, unreadable disk) also falls through to R2.
 */

const fs = require('fs');
const path = require('path');

const SWITCH_FILE = '.use-r2';
const SPRITE = 'sprite.webp';

function localDir() {
    return process.env.PETDX_LOCAL_DIR || null;
}

// Resolves { stream, size } or null. `slug` and `filename` must already be
// validated by the caller (petdex-route whitelists both).
async function openLocalPetdx(slug, filename, dir = localDir()) {
    if (!dir) return null;
    try {
        await fs.promises.access(path.join(dir, SWITCH_FILE));
        return null; // switched back to R2
    } catch (err) {
        if (err.code !== 'ENOENT') return null;
    }
    let handle;
    try {
        handle = await fs.promises.open(path.join(dir, slug, filename), 'r');
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size === 0) {
            await handle.close();
            return null;
        }
        return { stream: handle.createReadStream(), size: stat.size };
    } catch (_) {
        if (handle) await handle.close().catch(() => {});
        return null;
    }
}

// Slugs with a sprite on disk, for the daily catalog compare. Returns an empty
// list when the feature is off. Throws when the folder is configured but cannot
// be read: "cannot look" must never be taken as "the sprites are gone".
async function listLocalPetdxSlugs(dir = localDir()) {
    if (!dir) return [];
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    const slugs = [];
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
            const stat = await fs.promises.stat(path.join(dir, entry.name, SPRITE));
            if (stat.isFile() && stat.size > 0) slugs.push(entry.name);
        } catch (err) {
            if (err.code !== 'ENOENT') throw err;
        }
    }
    return slugs;
}

// True once sprites are supposed to come from disk. From then on every sprite
// R2 still has to serve is a gap in the disk copy worth counting.
function isLocalPetdxOn() {
    return Boolean(localDir());
}

module.exports = { isLocalPetdxOn, openLocalPetdx, listLocalPetdxSlugs, SWITCH_FILE };
