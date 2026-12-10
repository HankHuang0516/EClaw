'use strict';
// Synthetic only: the Flickr storage and REST calls are local functions, so nothing here goes online.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFlickrPhotos, pickRenditions, validLocation, signedOAuthParams } = require('./photo-flickr.cjs');

const OWNER = '12345678@N01';
const url = (id, suffix, secret = '0a1b2c3d4e') => `https://live.staticflickr.com/65535/${id}_${secret}${suffix}.jpg`;
// The sizes Flickr lists for a 1600 x 1200 upload, smallest first.
const sizes = (id, secret) => [
    ['Square', 75, 75, '_s'], ['Large Square', 150, 150, '_q'], ['Thumbnail', 100, 75, '_t'], ['Small', 240, 180, '_m'],
    ['Small 320', 320, 240, '_n'], ['Small 400', 400, 300, '_w'], ['Medium', 500, 375, ''], ['Medium 640', 640, 480, '_z'],
    ['Medium 800', 800, 600, '_c'], ['Large', 1024, 768, '_b'], ['Large 1600', 1600, 1200, '_h'], ['Original', 1600, 1200, '_o'],
].map(([label, width, height, suffix]) => ({ label, width, height, source: url(id, suffix, secret), media: 'photo' }));

function fakes({ missing = new Set(), perms = 'delete', pro = '0', count = '700' } = {}) {
    const calls = [], secrets = new Map();
    let next = 9000;
    const storage = {
        credentials: { apiKey: 'k', apiSecret: 's', oauthToken: 't', oauthTokenSecret: 'u' },
        async putImage(input) {
            calls.push(['put', input.mimeType, input.context, input.bytes.length]);
            const id = String(++next);
            return { storageProvider: 'flickr', storageKey: id, sourceUrl: `https://www.flickr.com/photos/${OWNER}/${id}` };
        },
        async getPhotoInfo(id) { calls.push(['info', id]); return { photo: { id, owner: { nsid: OWNER } } }; },
        async publishImage(id) { calls.push(['publish', id]); },
        // As on Flickr, a copy made private gets a new secret, so its earlier addresses stop working.
        async hideImage(id) { calls.push(['hide', id]); secrets.set(id, 'b0b0b0b0b' + (secrets.size + 1)); },
        async deleteImage(id) { calls.push(['delete', id]); },
    };
    const rest = async (method, params = {}) => {
        calls.push([method, params.photo_id || params.user_id || null]);
        if (method === 'flickr.photos.getSizes') {
            if (missing.has(params.photo_id)) throw Object.assign(Error('missing'), { code: 'FLICKR_1' });
            return { stat: 'ok', sizes: { size: sizes(params.photo_id, secrets.get(params.photo_id)) } };
        }
        if (method === 'flickr.test.login') return { stat: 'ok', user: { id: OWNER } };
        if (method === 'flickr.people.getInfo') return { stat: 'ok', person: { ispro: pro, photos: { count: { _content: count } } } };
        if (method === 'flickr.auth.oauth.checkToken') return { stat: 'ok', oauth: { perms: { _content: perms } } };
        throw Error('unexpected ' + method);
    };
    return { storage, rest, calls };
}

test('renditions come from the sizes Flickr lists: display up to 1024, thumbnail up to 500, never square or original', () => {
    assert.deepEqual(pickRenditions(sizes('9001')), { url: url('9001', '_b'), thumbnailUrl: url('9001', '') });
    // A small upload only has small sizes; the largest it has stands in for both.
    const small = sizes('9002').filter(size => size.width <= 320);
    assert.deepEqual(pickRenditions(small), { url: url('9002', '_n'), thumbnailUrl: url('9002', '_n') });
    assert.equal(pickRenditions(sizes('9003').filter(size => /square|original/i.test(size.label))), null);
    assert.equal(pickRenditions([{ label: 'Medium', width: 500, height: 375, source: 'https://evil.example/9004_0a1b2c3d4e.jpg' }]), null);
    assert.equal(pickRenditions([{ label: 'Medium', width: 500, height: 375, source: url('9005', ''), media: 'video' }]), null);
    assert.equal(pickRenditions(null), null);
});

test('a stored location must be Flickr\'s own photo, image and page addresses', () => {
    const good = { id: '9001', url: url('9001', '_b'), thumbnailUrl: url('9001', ''), pageUrl: `https://www.flickr.com/photos/${OWNER}/9001` };
    assert.equal(validLocation(good), true);
    for (const change of [{ id: '9001x' }, { url: 'https://live.staticflickr.com.evil.example/65535/9001_0a1b2c3d4e_b.jpg' },
        { url: url('9001', '_b') + '?x=1' }, { thumbnailUrl: 'http://live.staticflickr.com/65535/9001_0a1b2c3d4e.jpg' },
        { pageUrl: 'https://www.flickr.com.evil.example/photos/x/9001' }, { pageUrl: 'https://www.flickr.com/photos/x/9001/extra' },
        // Addresses of another photo, or values that only look like addresses once turned into text.
        { url: url('9002', '_b') }, { thumbnailUrl: url('90011', '') }, { pageUrl: `https://www.flickr.com/photos/${OWNER}/9002` },
        { id: 9001 }, { url: [url('9001', '_b')] }]) {
        assert.equal(validLocation({ ...good, ...change }), false, JSON.stringify(change));
    }
    assert.equal(validLocation(null), false);
});

test('without storage or complete credentials there is no Flickr, so nothing can be stored', () => {
    assert.equal(createFlickrPhotos({}), null);
    assert.equal(createFlickrPhotos({ storage: { putImage() {} } }), null);
    assert.equal(createFlickrPhotos({ storage: { putImage() {}, credentials: { apiKey: 'k', apiSecret: 's' } } }), null);
    assert.ok(createFlickrPhotos({ storage: { putImage() {}, credentials: { apiKey: 'k', apiSecret: 's', oauthToken: 't', oauthTokenSecret: 'u' } } }));
});

test('an upload starts private and returns the renditions Flickr reports; one whose sizes cannot be read is deleted', async () => {
    const { storage, rest, calls } = fakes({ missing: new Set(['9002']) });
    const flickr = createFlickrPhotos({ storage, rest });
    const stored = await flickr.upload(Buffer.from('synthetic-jpeg'));
    assert.deepEqual(stored, { id: '9001', url: url('9001', '_b'), thumbnailUrl: url('9001', ''),
        pageUrl: `https://www.flickr.com/photos/${OWNER}/9001` });
    assert.deepEqual(calls[0], ['put', 'image/jpeg', 'external-lead', 14]);
    assert.ok(!calls.some(([kind]) => kind === 'publish'), 'nothing is made public by the upload itself');
    await assert.rejects(flickr.upload(Buffer.from('second')), /FLICKR_RENDITIONS_UNAVAILABLE|missing/);
    assert.ok(calls.some(([kind, id]) => kind === 'delete' && id === '9002'));
    // An existing copy is found by id; its page address is asked for when it is not known.
    assert.equal((await flickr.locate('9003')).pageUrl, `https://www.flickr.com/photos/${OWNER}/9003`);
    assert.ok(calls.some(([kind, id]) => kind === 'info' && id === '9003'));
    await assert.rejects(flickr.locate('../9003'), /FLICKR_PHOTO_ID/);
});

test('publishing reads the addresses again, because a copy that was made private has new ones', async () => {
    const { storage, rest, calls } = fakes();
    const flickr = createFlickrPhotos({ storage, rest });
    const stored = await flickr.upload(Buffer.from('synthetic-jpeg'));
    await flickr.hide(stored.id);
    const shown = await flickr.publish(stored.id, stored.pageUrl);
    assert.deepEqual(shown, { id: '9001', url: url('9001', '_b', 'b0b0b0b0b1'), thumbnailUrl: url('9001', '', 'b0b0b0b0b1'),
        pageUrl: `https://www.flickr.com/photos/${OWNER}/9001` });
    assert.notEqual(shown.url, stored.url);
    // Published first, then read; the known page address saves asking Flickr for the owner.
    assert.deepEqual(calls.slice(-2), [['publish', '9001'], ['flickr.photos.getSizes', '9001']]);
    // A copy Flickr cannot show after publishing is reported, never handed over with guessed addresses.
    const { storage: other, rest: otherRest } = fakes({ missing: new Set(['9001']) });
    await assert.rejects(createFlickrPhotos({ storage: other, rest: otherRest }).publish('9001'), /missing/);
});

test('a copy Flickr no longer has counts as discarded; any other failure is reported', async () => {
    const { storage, rest, calls } = fakes({ missing: new Set(['9001']) });
    storage.deleteImage = async id => { calls.push(['delete-failed', id]); throw Error('Flickr flickr.photos.setPerms failed: Photo not found'); };
    const flickr = createFlickrPhotos({ storage, rest });
    await flickr.discard('9001');
    assert.ok(calls.some(([kind, id]) => kind === 'flickr.photos.getSizes' && id === '9001'));
    await assert.rejects(flickr.discard('9002'), /Photo not found/);
});

test('discarding deletes when the storage can, and otherwise makes the copy private', async () => {
    const { storage, rest, calls } = fakes();
    await createFlickrPhotos({ storage, rest }).discard('9001');
    assert.deepEqual(calls.at(-1), ['delete', '9001']);
    const { deleteImage: _unused, ...withoutDelete } = storage;
    await createFlickrPhotos({ storage: withoutDelete, rest }).discard('9002');
    assert.deepEqual(calls.at(-1), ['hide', '9002']);
    await createFlickrPhotos({ storage, rest }).discard('not-an-id');
    assert.deepEqual(calls.at(-1), ['hide', '9002'], 'an id that is not Flickr\'s is ignored');
});

test('the account check reports Pro status, photo count and whether the token may delete', async () => {
    assert.deepEqual(await createFlickrPhotos(fakes()).account(), { pro: false, photos: 700, perms: 'delete' });
    assert.deepEqual(await createFlickrPhotos(fakes({ pro: '1', perms: 'write', count: 'many' })).account(), { pro: true, photos: null, perms: 'write' });
    assert.equal((await createFlickrPhotos(fakes({ perms: 'admin' })).account()).perms, null);
});

test('OAuth parameters carry the token and an HMAC-SHA1 signature', () => {
    const oauth = signedOAuthParams('GET', 'https://www.flickr.com/services/rest', { method: 'flickr.test.login' },
        { apiKey: 'k', apiSecret: 's', oauthToken: 't', oauthTokenSecret: 'u' });
    assert.equal(oauth.oauth_consumer_key, 'k');
    assert.equal(oauth.oauth_token, 't');
    assert.equal(oauth.oauth_signature_method, 'HMAC-SHA1');
    assert.match(oauth.oauth_nonce, /^[a-f0-9]{32}$/);
    assert.match(oauth.oauth_signature, /^[A-Za-z0-9+/]{27}=$/);
});
