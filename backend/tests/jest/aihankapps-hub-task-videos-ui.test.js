/* global describe, test, expect */
'use strict';
// Clips on a routine card, on the hub page: players, covers, "看更多", and what happens when the card is closed.
const fs = require('fs');
const path = require('path');
const { openTab, El } = require('./helpers/mini-dom');

const source = fs.readFileSync(path.join(__dirname, '../../aihankapps-hub/hub-tasks.js'), 'utf8');
const AT = Date.UTC(2026, 11, 25, 2, 5);
const url = id => '/api/aihankapps/hub/tasks/7/attachments/' + id;
const clip = (id, uploadedBy = 'muse-9', filename = 'clip' + id + '.mp4') => ({ id, mime: 'video/mp4', filename, uploadedBy, createdAt: AT });
const picture = (id, uploadedBy = 'muse-9', filename = 'pic' + id + '.webp') => ({ id, mime: 'image/webp', filename, uploadedBy, createdAt: AT });
const note = (text, actor = 'muse-9') => ({ id: 1, actor, fromStatus: 'claimed', toStatus: 'claimed', note: text, at: AT });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };

async function openCard(attachments, { events = [], clearedVideos = 0 } = {}) {
    const task = { id: 7, title: '例行：每天交短片', status: 'claimed', kind: 'ops', routine: true, claimedBy: 'muse-1', prUrls: [], updatedAt: AT, lastEventAt: AT };
    const answer = { '/tasks': { success: true, me: 'hank', tasks: [task] }, '/tasks/7': { success: true, task, events, attachments, clearedVideos } };
    const photo = () => ({ el: new El('div'), bindPaste() {}, ready: () => [], processing: () => false, consume() {}, clear() {} });
    const tab = openTab({ ids: ['board'],
        fetch: async address => ({ ok: true, status: 200, json: async () => answer[address.replace('/api/aihankapps/hub', '')] }),
        globals: { AbortController, navigator: {}, HubDrafts: { bind() {}, set() {}, clear() {}, forbidden() {} }, HubPhoto: { create: photo },
            HubLinkify: { linkify: (el, text) => { el.textContent = text; }, paragraph: (_c, text) => new El('p', text) } } })
        .load(source, document => {
            const create = document.createElement;
            document.createElement = tag => Object.assign(create(tag), tag === 'video' && { paused: true, pause() { this.paused = true; } });
        });
    tab.window.HubTasks.mount(tab.get('board'));
    await settle();
    tab.window.HubTasks.openTask(7);
    await settle();
    const dialog = tab.document.querySelector('.task-drawer');
    return { dialog, videos: () => dialog.querySelectorAll('video'), more: () => dialog.querySelector('.task-video-more') };
}

describe('clips on a routine card', () => {
    test('a clip is a player that loads nothing by itself, with its name, who sent it and when; pictures stay pictures', async () => {
        const { dialog, videos } = await openCard([picture(1), clip(2)], { clearedVideos: 3 });
        const [video] = videos();
        expect(video).toMatchObject({ src: url(2), controls: true, preload: 'none', playsInline: true });
        expect(video.autoplay).toBeUndefined();
        const text = dialog.querySelector('.task-video').textContent;
        expect(text).toContain('clip2.mp4');
        expect(text).toContain('Muse 9 號');
        expect(text).toMatch(/2026\/12\/25.*10:05/);
        expect(dialog.querySelector('.task-videos').textContent).toContain('之前交的 3 支已經滿 3 天清掉');
        expect(dialog.querySelectorAll('.task-attachment')).toHaveLength(1);
        expect(dialog.textContent).toContain('附件截圖（1 張）');
    });

    test('a card without clips looks as before', async () => {
        const { dialog, videos } = await openCard([picture(1)]);
        expect(videos()).toHaveLength(0);
        expect(dialog.querySelector('.task-videos')).toBeNull();
    });

    test('cover: the picture with the same name, else the first picture of the note about the clip, else none', async () => {
        const { videos } = await openCard([
            picture(1), // "第 1 支" in a note is not attachment 1
            picture(10), clip(11), picture(12), picture(13, 'muse-9', 'dance.webp'), clip(14, 'muse-9', 'dance.mp4'),
            picture(15, 'muse-8', 'song.webp'), clip(16, 'muse-9', 'song.mp4'), clip(17),
        ], { events: [note('今天第 1 支：附件 #11，封面 #12、#10'), note('第 2 支：附件 #14，封面 #12'), note('附件 #16 沒有封面')] });
        // newest first: 17, 16 (same name, but somebody else's picture), 14, 11
        expect(videos().map(v => v.poster)).toEqual([undefined, undefined, url(13), url(12)]);
    });

    test('the latest 20 first, the rest behind 看更多', async () => {
        const { videos, more } = await openCard(Array.from({ length: 45 }, (_, i) => clip(i + 1)));
        expect(videos().map(v => v.src).slice(0, 2)).toEqual([url(45), url(44)]);
        expect(videos()).toHaveLength(20);
        expect(more().textContent).toBe('看更多（還有 25 支）');
        more().click();
        expect(videos()).toHaveLength(40);
        more().click();
        expect(videos().map(v => v.src).at(-1)).toBe(url(1));
        expect(more().hidden).toBe(true);
    });

    test('one plays at a time, closing the card stops it, and a clip that will not play says so', async () => {
        const { dialog, videos } = await openCard([clip(1), clip(2)]);
        const [first, second] = videos();
        first.paused = false; first.fire('play');
        second.paused = false; second.fire('play');
        expect([first.paused, second.paused]).toEqual([true, false]);
        dialog.close();
        expect(second.paused).toBe(true);
        first.fire('error');
        expect(first.parentElement.textContent).toContain('播不出來');
    });
});
