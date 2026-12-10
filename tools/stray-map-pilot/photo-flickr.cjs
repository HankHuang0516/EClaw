'use strict';

const { createHmac, randomBytes } = require('node:crypto');

// Photo bytes live only on Flickr. The database keeps the Flickr photo id and
// the addresses of renditions Flickr itself reported, never the image.
const REST_URL = 'https://www.flickr.com/services/rest';
const PHOTO_ID = /^\d{1,20}$/;
const STATIC_URL = /^https:\/\/live\.staticflickr\.com\/\d{1,6}\/\d{1,20}_[a-f0-9]{6,40}(?:_[a-z0-9]{1,2})?\.jpg$/;
const PAGE_URL = /^https:\/\/www\.flickr\.com\/photos\/[A-Za-z0-9@_-]{1,60}\/\d{1,20}$/;
// Flickr only renders sizes up to the uploaded original, so the renditions
// come from flickr.photos.getSizes instead of a guessed suffix.
const DISPLAY_EDGE = 1024, THUMBNAIL_EDGE = 500;
// The API's storage calls carry no time limit of their own; a stalled one must not hold up the steps behind it.
const STORAGE_LIMIT_MS = 30000, UPLOAD_LIMIT_MS = 120000;

function within(promise, ms) {
    let timer;
    const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(Error('FLICKR_TIMEOUT'), { code: 'FLICKR_TIMEOUT' })), ms);
    });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const encode = value => encodeURIComponent(value)
    .replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);

// Same OAuth 1.0a HMAC-SHA1 signature as the API's storage/flickr-oauth.js.
function signedOAuthParams(method, url, requestParams, credentials) {
    const oauth = {
        oauth_consumer_key: credentials.apiKey,
        oauth_nonce: randomBytes(16).toString('hex'),
        oauth_signature_method: 'HMAC-SHA1',
        oauth_timestamp: String(Math.floor(Date.now() / 1000)),
        oauth_version: '1.0',
    };
    if (credentials.oauthToken) oauth.oauth_token = credentials.oauthToken;
    const parameters = { ...requestParams, ...oauth };
    const parameterString = Object.entries(parameters)
        .sort(([leftKey, leftValue], [rightKey, rightValue]) => leftKey === rightKey
            ? String(leftValue).localeCompare(String(rightValue)) : leftKey.localeCompare(rightKey))
        .map(([key, value]) => `${encode(key)}=${encode(value)}`).join('&');
    const baseString = `${method}&${encode(url)}&${encode(parameterString)}`;
    const signingKey = `${encode(credentials.apiSecret)}&${encode(credentials.oauthTokenSecret ?? '')}`;
    oauth.oauth_signature = createHmac('sha1', signingKey).update(baseString).digest('base64');
    return oauth;
}

function signedRest(credentials, request = fetch) {
    if (!credentials?.apiKey || !credentials?.apiSecret || !credentials?.oauthToken || !credentials?.oauthTokenSecret) return null;
    return async (method, params = {}) => {
        const requestParams = { method, ...params, format: 'json', nojsoncallback: '1' };
        const query = new URLSearchParams({ ...requestParams, ...signedOAuthParams('GET', REST_URL, requestParams, credentials) });
        const response = await request(`${REST_URL}?${query}`, { redirect: 'error', signal: AbortSignal.timeout(15000) });
        const body = await response.json().catch(() => null);
        if (!response.ok || body?.stat !== 'ok') {
            throw Object.assign(Error('FLICKR_REQUEST_FAILED'), { code: `FLICKR_${String(body?.code ?? response.status).replace(/[^A-Z0-9]/gi, '')}` });
        }
        return body;
    };
}

function pickRenditions(list) {
    const sizes = (Array.isArray(list) ? list : [])
        .filter(size => size && size.media !== 'video' && typeof size.label === 'string' && !/square|original/i.test(size.label)
            && STATIC_URL.test(size.source))
        .map(size => ({ url: size.source, edge: Math.max(Number(size.width) || 0, Number(size.height) || 0) }))
        .filter(size => size.edge > 0)
        .sort((left, right) => left.edge - right.edge);
    const largestUpTo = edge => sizes.filter(size => size.edge <= edge).pop() || sizes[0];
    const display = largestUpTo(DISPLAY_EDGE), thumbnail = largestUpTo(THUMBNAIL_EDGE);
    return display && thumbnail ? { url: display.url, thumbnailUrl: thumbnail.url } : null;
}

// Flickr names its files and photo page after the photo id, so an address of another photo is refused.
function isStaticUrlOf(url, id) {
    return typeof url === 'string' && STATIC_URL.test(url) && url.slice(url.lastIndexOf('/') + 1).split('_')[0] === id;
}
function validLocation(value) {
    return !!value && typeof value.id === 'string' && PHOTO_ID.test(value.id)
        && isStaticUrlOf(value.url, value.id) && isStaticUrlOf(value.thumbnailUrl, value.id)
        && typeof value.pageUrl === 'string' && PAGE_URL.test(value.pageUrl) && value.pageUrl.endsWith('/' + value.id);
}

function createFlickrPhotos({ storage, rest } = {}) {
    if (!storage || typeof storage.putImage !== 'function') return null;
    const call = rest || signedRest(storage.credentials);
    if (!call) return null;

    async function locate(id, pageUrl = null) {
        if (!PHOTO_ID.test(id)) throw Error('FLICKR_PHOTO_ID');
        const sizes = await call('flickr.photos.getSizes', { photo_id: id });
        const picked = pickRenditions(sizes?.sizes?.size);
        let page = pageUrl;
        if (!PAGE_URL.test(page || '')) {
            const owner = (await storage.getPhotoInfo(id))?.photo?.owner?.nsid;
            page = `https://www.flickr.com/photos/${owner}/${id}`;
        }
        const location = picked && { id, ...picked, pageUrl: page };
        if (!validLocation(location)) throw Error('FLICKR_RENDITIONS_UNAVAILABLE');
        return location;
    }
    async function discard(id) {
        if (!PHOTO_ID.test(id)) return;
        try {
            await within(typeof storage.deleteImage === 'function' ? storage.deleteImage(id) : storage.hideImage(id), STORAGE_LIMIT_MS);
        } catch (error) {
            // A copy Flickr no longer has is already what discarding asked for.
            const gone = await call('flickr.photos.getSizes', { photo_id: id }).then(() => false, failure => failure?.code === 'FLICKR_1');
            if (!gone) throw error;
        }
    }
    // Uploads start private; publication follows the record's visibility.
    async function upload(bytes) {
        const stored = await within(storage.putImage({ bytes, mimeType: 'image/jpeg', context: 'external-lead' }), UPLOAD_LIMIT_MS);
        if (stored?.storageProvider !== 'flickr' || !PHOTO_ID.test(stored.storageKey || '')) throw Error('FLICKR_RESULT');
        try { return await locate(stored.storageKey, stored.sourceUrl); }
        catch (error) {
            await discard(stored.storageKey).catch(() => {});
            throw error;
        }
    }
    // Free accounts stop taking uploads at 1,000 photos, and a token without delete permission can only make a
    // withdrawn photo private, so both are reported when the service starts.
    async function account() {
        const login = await call('flickr.test.login');
        const person = (await call('flickr.people.getInfo', { user_id: login?.user?.id }))?.person;
        const photos = Number(person?.photos?.count?._content);
        const perms = (await call('flickr.auth.oauth.checkToken'))?.oauth?.perms?._content;
        return { pro: String(person?.ispro) === '1', photos: Number.isSafeInteger(photos) ? photos : null,
            perms: ['read', 'write', 'delete'].includes(perms) ? perms : null };
    }
    // Flickr gives a photo new addresses (a new secret) when its privacy changes, and the old ones then answer 410,
    // so the addresses of a copy that was ever private are read again once it is public. Resolves to them.
    async function publish(id, pageUrl = null) {
        await within(storage.publishImage(id), STORAGE_LIMIT_MS);
        return locate(id, pageUrl);
    }
    return {
        upload, locate, discard, account, publish,
        hide: id => within(storage.hideImage(id), STORAGE_LIMIT_MS),
    };
}

module.exports = { STATIC_URL, PAGE_URL, PHOTO_ID, createFlickrPhotos, pickRenditions, validLocation, isStaticUrlOf, signedOAuthParams };
