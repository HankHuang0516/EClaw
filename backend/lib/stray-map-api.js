'use strict';
// Where the Stray Map App API is. STRAY_MAP_API_URL names another host (https, no path) once the API has moved;
// without it, or with anything else in it, the address is the one the installed apps use.
const DEFAULT = 'https://api-production-8bc1.up.railway.app';
function strayMapApi(env = process.env) {
    try {
        const url = new URL(env.STRAY_MAP_API_URL);
        if (url.protocol === 'https:' && !url.username && !url.password && url.href === `${url.origin}/`) return url.origin;
    } catch (_) { /* not set, or not an address */ }
    return DEFAULT;
}
module.exports = { strayMapApi, DEFAULT };
