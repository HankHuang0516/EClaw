/**
 * Chat photos and bot avatars go to Flickr private. The upload only counts as done when the
 * photo really is private and its address really opens; it never falls back to public.
 */
'use strict';

const mockUpload = jest.fn();
const mockGetInfo = jest.fn();
const mockClient = {
    photos: { getInfo: mockGetInfo, setPerms: jest.fn() },
    photosets: {
        getList: jest.fn().mockResolvedValue({ body: { photosets: { photoset: [{ id: 'album', title: { _content: 'Eclaw' } }] } } }),
        addPhoto: jest.fn().mockResolvedValue({}),
    },
};
jest.mock('flickr-sdk', () => {
    function Flickr() { return mockClient; }
    Flickr.OAuth = { createPlugin: () => ({}) };
    Flickr.Upload = function Upload(_auth, _file, args) { return mockUpload(args); };
    return Flickr;
}, { virtual: true });

const fs = require('fs');
const path = require('path');

const PHOTO = { id: '55', server: '65535', secret: 'abc123', visibility: { ispublic: 0, isfriend: 0, isfamily: 0 } };
const BASE = 'https://live.staticflickr.com/65535/55_abc123';
const answer = (status, type = 'image/jpeg') => ({ status, headers: { get: () => type } });
const noWait = () => Promise.resolve();

let flickr;
const env = { ...process.env };
beforeEach(() => {
    jest.resetModules();
    Object.assign(process.env, { FLICKR_API_KEY: 'k', FLICKR_API_SECRET: 's', FLICKR_OAUTH_TOKEN: 't', FLICKR_OAUTH_TOKEN_SECRET: 'ts' });
    for (const m of ['log', 'warn', 'error']) jest.spyOn(console, m).mockImplementation(() => {});
    mockUpload.mockResolvedValue({ body: { photoid: { _content: '55' } } });
    mockGetInfo.mockResolvedValue({ body: { photo: PHOTO } });
    mockClient.photosets.getList.mockResolvedValue({ body: { photosets: { photoset: [{ id: 'album', title: { _content: 'Eclaw' } }] } } });
    mockClient.photosets.addPhoto.mockResolvedValue({});
    flickr = require('../../flickr');
    flickr.initFlickr();
});
afterEach(() => { process.env = { ...env }; });

const upload = fetchImpl => flickr.uploadPhoto(Buffer.from('x'), 'a.jpg', { fetchImpl, wait: noWait });

test('the upload is private, also for friends and family', async () => {
    const r = await upload(async () => answer(200));
    expect(mockUpload).toHaveBeenCalledWith(expect.objectContaining({ is_public: 0, is_friend: 0, is_family: 0 }));
    expect(r).toEqual({ success: true, url: `${BASE}_b.jpg`, photoId: '55' });
});

test('no code path in this module makes a photo public', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../flickr.js'), 'utf8');
    expect(src).not.toMatch(/is_public['"]?\s*:\s*['"]?1/);
    expect(src).not.toContain('setPerms');
});

test('the check uses HEAD and never touches the plain address (the CDN keeps "gone" answers for a day)', async () => {
    const seen = [];
    await upload(async (url, opts) => { seen.push([url, opts.method]); return answer(seen.length < 3 ? 410 : 200); });
    expect(seen).toHaveLength(3);
    for (const [url, method] of seen) {
        expect(method).toBe('HEAD');
        expect(url).toMatch(/_b\.jpg\?check=\w+$/);
    }
    expect(new Set(seen.map(x => x[0])).size).toBe(3);
});

test('a small picture without a 1024 px copy gets the largest size that opens', async () => {
    const r = await upload(async url => answer(/_z\.jpg/.test(url) ? 200 : 410, /_z\.jpg/.test(url) ? 'image/jpeg' : 'text/html'));
    expect(r).toMatchObject({ success: true, url: `${BASE}_z.jpg` });
});

test.each([
    ['410 for every size', async () => answer(410, 'text/html')],
    ['a redirect to the "unavailable" picture', async () => answer(302)],
    ['a page instead of a picture', async () => answer(200, 'text/html')],
    ['no answer', async () => { throw new Error('timeout'); }],
])('%s: the upload fails and nothing is made public', async (_name, fetchImpl) => {
    const r = await upload(fetchImpl);
    expect(r.success).toBe(false);
    expect(r.url).toBeUndefined();
    expect(r.error).toMatch(/could not be opened/);
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockClient.photos.setPerms).not.toHaveBeenCalled();
});

test.each([[{ ispublic: 1 }], [undefined]])('a photo that is not confirmed private (%p) is not handed out', async visibility => {
    mockGetInfo.mockResolvedValue({ body: { photo: { ...PHOTO, visibility } } });
    const fetchImpl = jest.fn(async () => answer(200));
    const r = await upload(fetchImpl);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/not stored as private/);
    expect(fetchImpl).not.toHaveBeenCalled();
});

test('the photo address does not reach the log', async () => {
    await upload(async () => answer(200));
    const lines = JSON.stringify([...console.log.mock.calls, ...console.warn.mock.calls, ...console.error.mock.calls]);
    expect(lines).not.toMatch(/staticflickr|abc123/);
});

test('the temp file is removed when the upload fails', async () => {
    mockUpload.mockRejectedValue(new Error('flickr down'));
    const unlink = jest.spyOn(fs, 'unlinkSync');
    const r = await upload(async () => answer(200));
    expect(r).toEqual({ success: false, error: 'flickr down' });
    expect(unlink).toHaveBeenCalled();
});
