/* global describe, test, expect */
'use strict';

// Board #243: shared add-photos picker in commander chat, task creation
// and task notes. Source-level contract checks; behaviour is covered by
// the local fake-data E2E recorded on the card, and the server-side type /
// size / permission checks by the commander and tasks suites.
const fs = require('fs');
const path = require('path');

const pageDir = path.join(__dirname, '..', '..', 'aihankapps-hub');
const read = name => fs.readFileSync(path.join(pageDir, name), 'utf8');

describe('hub add-photos picker (#243)', () => {
    test('picker: 56px button, image/* multiple, no forced capture, jpeg conversion, HEIC guidance', () => {
        const js = read('hub-photo.js');
        const css = read('hub-photo.css');
        expect(js).toContain("'加照片'");
        expect(js).toContain("input.accept = 'image/*'");
        expect(js).toContain('input.multiple = true');
        expect(js).not.toMatch(/\.capture\s*=|setAttribute\('capture'/);
        expect(js).toContain("'image/jpeg'");
        expect(js).toContain('HEIC');
        expect(js).toContain('不是圖片');
        expect(js).toContain('bindPaste');
        expect(js).toContain("'drop'");
        expect(css).toMatch(/\.hub-photo-button \{[^}]*min-height: 56px/);
        expect(css).toContain('.task-drawer button.btn.hub-photo-button { min-height: 56px; }');
    });

    test('all three places mount the picker and keep drafts on failure', () => {
        const commander = read('hub-commander.js');
        const tasks = read('hub-tasks.js');
        expect(commander).toContain('window.HubPhoto.create');
        expect(commander).toContain('chatPhoto.bindPaste(chatInput)');
        expect(commander).toContain('重新傳送');
        // create form + note form + detail upload
        expect(tasks.match(/window\.HubPhoto\.create/g)).toHaveLength(3);
        expect(tasks).toContain('createdId');
        expect(tasks).toContain('notePosted');
        expect(tasks).toContain('uploadPhotos');
        expect(tasks).toContain('createPhoto'); // chosen photos survive drawer close/reopen
    });

    test('page loads picker assets and server allowlist serves them', () => {
        const html = read('index.html');
        expect(html).toContain('hub-photo.css');
        expect(html.indexOf('hub-photo.js')).toBeLessThan(html.indexOf('hub-tasks.js'));
        const hub = require('../../aihankapps-hub');
        expect(hub.PAGE_FILES['hub-photo.js']).toContain('javascript');
        expect(hub.PAGE_FILES['hub-photo.css']).toContain('css');
    });
});
