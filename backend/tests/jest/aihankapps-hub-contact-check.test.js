'use strict';
const { findContact } = require('../../aihankapps-hub-contact-check');

describe('hub card comments: mailbox and phone check', () => {
    test.each(['fake.shop@mail-host.tw', '信箱（someone.fake@gmail.com）', 'mailto someone+tag@mail-host.com.tw。'])('email: %s', text => {
        expect(findContact(text)).toBe('email');
    });
    test.each(['0900000000', '0900-000-000', '+886 900 000 000', '電話（02）改寫 02-0000-0000', '(04)000-0000'])('phone: %s', text => {
        expect(findContact(text)).toBe('phone');
    });
    test.each(['noreply@mail-host.tw', 'security@facebookmail.com', 'shop-notifications@mail-host.tw', 'support@eclawbot.com', 'a@example.com',
        '@someone 在 Threads 留言', 'https://www.threads.com/@someone/post/abc', 'npm i foo@1.2.3', 'git@github.com:a/b.git',
        'event 46823、貼文 2317729175617510', '2026-12-31 13:50', '1798696175361', '12-31 09:00', '#0900000000abc', '09:00-23:00',
        'f6551bd0-ff52-45d0-9452-0967073032aa', '', null])('fine: %s', text => {
        expect(findContact(text)).toBeNull();
    });
});
