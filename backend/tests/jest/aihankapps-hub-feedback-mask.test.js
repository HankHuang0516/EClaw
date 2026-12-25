/* global describe, test, expect */
'use strict';
/**
 * What the feedback inbox removes from people's own words (aihankapps-hub-feedback-mask.js). Every name, number, address
 * and key here was made up for the test; keys are put together from pieces so that no whole key-like string sits in the file.
 */
const { mask, RULES, LABELS, TEXT_MAX, RAW_MAX, CUT_TAIL } = require('../../aihankapps-hub-feedback-mask');

const j = (...parts) => parts.join('');
// rule: [text, what must not be left]. The first sample of a rule is one that no other rule would catch.
const SAMPLES = {
    'private-key': [[j('-----BEGIN PRIVATE', ' KEY-----\nqwe\nrty\n-----END PRIVATE', ' KEY-----'), 'rty'], [j('-----BEGIN RSA PRIVATE', ' KEY-----\nqwe\nrty'), 'rty']],
    email: [['wang @ example . qqq', 'wang'], ['王小假 wang@example.com', '小假'], ['王小假wang@example.com', '小假'], ['假人甲 <wang@example.com>', '假人甲'], ['wang@example.com', 'wang'], ['ｗａｎｇ＠ｅｘａｍｐｌｅ．ｃｏｍ', 'wang'], ['wang(at)example(dot)com', 'wang'], ['寄到wang@mail.example.com.tw謝謝', 'example']],
    'scheme-link': [['eclaw://bind/wang-page', 'wang'], ['eclaw://auth?code=qwer', 'qwer'], ['https://example.com/u/wang?x=1#t', 'wang'], ['ｈｔｔｐｓ：／／example.com/wang', 'wang'], ['tel://wang', 'wang']],
    'host-with-path': [['example.qqq/wang', 'wang'], ['example.com?token=qwer', 'qwer'], ['www.facebook.com/wang.da', 'wang'], ['example.com:8080/wang', 'wang']],
    'bare-host': [['wang-studio.com.tw 打不開', 'wang'], ['到 wangshop.example.com 看', 'wang']],
    'keyed-secret': [['password: 我家小狗', '小狗'], ['password: qwer', 'qwer'], ['token=qwer', 'qwer'], ['secret: qwer', 'qwer'], ['{"password":"qw, er","ok":1}', 'er"'], ['{\\"deviceSecret\\":\\"qwer\\",\\"n\\":1}', 'qwer'],
        ['{"botSecret": "qwer"}', 'qwer'], ['WISHLIST_API_KEY=qwer', 'qwer'], ['Authorization: Bearer qwer', 'qwer'], ['ｐａｓｓｗｏｒｄ：ｑｗｅｒ', 'qwer'], ['password: correct horse battery', 'battery'], ['refresh_token => qwer', 'qwer']],
    'keyed-code': [['code=qwer', 'qwer'], ['auth: qwer', 'qwer'], ['pin: 4821', '4821'], ['pw: qwer', 'qwer'], ['pw：我家小狗', '小狗'], ['pass=qwer', 'qwer']],
    'spoken-secret': [['my password qwerty', 'qwerty'], ['token qwerty', 'qwerty'], ['password is qwer', 'qwer'], ['pw qwer', 'qwer']],
    'one-time-code': [['otp 4829', '4829'], ['OTP是 482913', '482913'], ['otp code: 482 913', '913']],
    'chinese-secret': [['密碼：我家小狗', '小狗'], ['密碼是 qwer', 'qwer'], ['密碼是qwer asdf', 'asdf'], ['密碼是我的生日0101', '0101'], ['密碼是「qwer」', 'qwer'], ['密碼：qwer', 'qwer'], ['密碼 qwer', 'qwer'], ['密碼我都用 qwer', 'qwer'], ['驗證碼 482913', '482913'], ['金鑰「qwer」', 'qwer'], ['密碼改成 qwer', 'qwer']],
    jwt: [[j('ey', 'Jabcdefgh', '.abcd.efgh'), 'abcd']],
    'aws-key': [[j('AK', 'IA', 'ABCDEFGHIJKLMNOP'), 'EFGH'], [j('AS', 'IA', 'ABCDEFGHIJKLMNOP'), 'EFGH']],
    'google-key': [[j('AI', 'za', 'SyAbcdefghijkl'), 'cdef'], [j('ya', '29', '.abcdefgh'), 'cdef'], [j('GOC', 'SPX-', 'abcdefgh'), 'cdef']],
    'vendor-key': [[j('gh', 'p_', 'abcdefghij'), 'cdef'], [j('sk', '-', 'abcdefghij'), 'cdef']],
    'user-path': [['/Users/wang/app.log', 'wang'], ['/home/wang/x', 'wang'], ['/data/user/0/wang', 'wang'], ['C:\\Users\\Wang Da\\app.log', 'Da'], ['C:\\\\Users\\\\Wang\\\\x', 'Wang'], ['~/wang/x', 'wang']],
    'mac-address': [['aabb.ccdd.eeff', 'ccdd'], ['aa:bb:cc:dd:ee:ff', 'dd'], ['AA-BB-CC-DD-EE-FF', 'DD']],
    ipv4: [['203.0.1.7', '203'], ['203.0.113.7', '113'], ['從 203.0.113.77:8080 連', '113'], ['２０３．０．１１３．７', '113']],
    ipv6: [['2001:db8::a1', 'db8'], ['2001:db8:0:0:8:800:200c:417a', '800'], ['fe80::1', 'fe80']],
    'device-code': [['裝置 q7wx', 'q7wx'], ['裝置編號：q7wx', 'q7wx'], ['device q7wx', 'q7wx'], ['entity #18a', '18a'], ['會員 48213', '48213'], ['訂單編號 48213', '48213']],
    'id-value': [['userId: wangda', 'wangda'], ['device_name="wangda"', 'wangda'], ['login ok user=wangda ip=x', 'wangda'], ['user=假人甲 status=500', '假人甲'], ['{"user":"wangda"}', 'wangda'], ['account: wangda', 'wangda']],
    'hex-code': [['3f2b8c1e...', '3f2b'], ['3F2B8C', '3F2B']],
    'long-code': [['qwertyuiopasdfghjk1', 'asdf']],
    'app-account': [['加我賴wangda', 'wangda'], ['賴 wangda', 'wangda'], ['Line ID - wangda', 'wangda'], ['line: wangda', 'wangda'], ['LINE是wangda', 'wangda'], ['ＬＩＮＥ　ＩＤ：ｗａｎｇｄａ', 'wangda'], ['IG wangda', 'wangda'], ['ig：wang.da', 'wang'],
        ['微信 wangda', 'wangda'], ['微信號：wangda', 'wangda'], ['Telegram: wangda', 'wangda'], ['tg @wangda', 'wangda'], ['WhatsApp wangda', 'wangda'], ['my line is wangda', 'wangda'],
        ['instagram wangda', 'wangda'], ['Instagram：wangda', 'wangda'], ['LINE的ID是wangda', 'wangda'], ['LINE ID「wangda」', 'wangda'], ['{"lineId":"wangda"}', 'wangda'], ['{\\"line_id\\": \\"wangda\\"}', 'wangda'], ['LINE (wangda)', 'wangda']],
    'app-name': [['臉書搜尋 假人甲', '假人甲'], ['LINE 暱稱：假人甲', '假人甲'], ['FB 王小假', '王小假'], ['LINE的名字是假人甲', '假人甲']],
    'at-account': [['@wangda', 'wangda'], ['＠假人甲', '假人甲']],
    'national-id': [['A 1 2 3 4 5 6 7 8 9', 'A'], ['A123456789', '1234'], ['Ａ１２３４５６７８９', '1234']],
    'labelled-address': [['地址：假大樓後面', '假大樓'], ['住在假大樓後面', '假大樓'], ['Address: Fake Tower', 'Tower']],
    'house-number': [['大里村12號', '12'], ['大里 村 12 號 3 樓', '3'], ['測試路一段 12 巷 3 弄 4 之 5 號', '5'], ['假市假區１２３之４號', '123']],
    road: [['測試路一段12巷', '12'], ['假大道 100', '100']],
    district: [['假市假區', '假區'], ['假縣 假鎮', '假鎮']],
    'english-address': [['12 Fake Test Street, Fakeville', 'Fakeville'], ['No. 12, Ln. 3, Sec. 1, Test Rd., Fake Dist.', 'Dist'], ['Fakely Road 12, Fakeville', 'Fakeville'], ['PO Box 123', '123']],
    number: [['0912 34 56 78', '34'], ['0912-345-678', '345'], ['０９１２３４５６７８', '345'], ['+886 912 345 678', '345'], ['(02) 2712-3456', '3456'], ['零九一二三四五六七八', '三四'], ['0912，345，678', '345'], ['4111 1111 1111 1111', '1111'], ['0912·345·678', '345'], ['0912      345      678', '345']],
    'labelled-phone': [['電話 271-2345', '2345'], ['手機末三碼不說，分機 1234', '1234'], ['tel: 2712 345', '345']],
    'said-name': [['我叫假人甲想請問', '假人甲'], ['姓名：假人甲', '假人甲'], ['我的名字是假人甲', '假人甲'], ['聯絡人: Fake Person', 'Person'], ['聯絡人王小假', '王小假'], ['姓名 王小假', '王小假']],
    surname: [['我是王大假', '王大假'], ['王小姐說的', '王小姐']],
    'english-name': [['my name is Fake Person', 'Fake'], ['Name: Fakey', 'Fakey']],
    'public-text': [['aaaaaaaa-aaaa-abcd-abcd-abcdefabcdef', 'abcd']],
};

describe('every rule', () => {
    test('has samples', () => expect(Object.keys(SAMPLES)).toEqual(RULES.map(r => r.name)));
    test.each(Object.entries(SAMPLES).flatMap(([name, list]) => list.map(([text, gone]) => [name, text, gone])))('%s masks %j', (_name, text, gone) => {
        const out = mask(text);
        expect(out).not.toContain(gone);
        expect(LABELS.some(l => out.includes(l)) || /\[連結 |\[id\]|\[key\]/.test(out)).toBe(true);
    });
    test.each(RULES.map(r => r.name))('%s is needed: without it its first sample gets through', name => {
        const [text, gone] = SAMPLES[name][0];
        expect(mask(text, [], { rules: RULES.filter(r => r.name !== name) })).toContain(gone);
    });
});

describe('what the form kept in its own fields', () => {
    test.each([
        ['ＦＡＫＥ人甲 想問', ['FAKE人甲'], '人甲'], ['FAKE人甲 想問', ['ＦＡＫＥ人甲'], '人甲'], ['這是 假 人 甲 問的', ['假人甲'], '甲'], ['Fakey here', ['Fakey Person'], 'Fakey'],
        ['wangda 上線', ['wangda@example.com'], 'wangda'], ['fakey person', ['Fakey Person'], 'person'],
    ])('%j without %j', (text, known, gone) => expect(mask(text, known)).not.toContain(gone));
    test.each([
        ['問 other.person@fakecompany.example 比較快', ['me@fakecompany.example'], 'other'], ['問 bob.me@fakecompany.com', ['me@fakecompany.com'], 'bob'], ['問 bob @ fake company . example', ['me@fakecompany.example'], 'bob'],
        ['問 smith.jane@else.com', ['Jane Fake'], 'smith'], ['問 bob@acme.com', ['Acme'], 'bob'], ['看 bob.acme.com/secret/path', ['Acme'], 'secret'], ['看 https://bob.acme.com/secret', ['Acme'], 'secret'],
        ['問 假人乙@fakecompany.com', ['me@fakecompany.com'], '假人乙'], ["問 o'brien@fakecompany.com", ['me@fakecompany.com'], 'brien'], ['我們是 fakecompany.example', ['me@fakecompany.example'], 'fakecompany'], ['寄到 m e @ fakecompany . com', ['me@fakecompany.com'], 'm'],
    ])('whole pieces go before known ones: %j with %j', (text, known, gone) => expect(mask(text, known)).not.toContain(gone));
    test('a short or odd field does not break the text', () => expect(mask('打不開 (test', ['', ' ', 'a', null, 7, '(test', '.*'])).toBe('打不開 [已遮蔽]'));
});

describe('what stays', () => {
    test.each(['2026-12-25 17:42 版本 1.0.96 online store timeline update 第 3 頁打不開，共 120 件', 'LINE login 失敗，LINE bot 沒回，FB 登入壞了，網路 500 錯誤，error code: 500',
        '按鈕按了沒反應，畫面卡在第 2 步，等了 10 秒，iPhone 15 iOS 19.1，網路 4G', '密碼忘記了無法登入，地址無法輸入', 'I click the button 3 times and the page is blank. Password reset page error', '訂單 3 號 發生 HTTP 404',
        '密碼是不是有長度限制', '密碼是錯的', '密碼是不是跟 LINE 一樣', 'password is wrong', 'password is wrong.', 'The password is not working', 'error code: E4821', '錯誤 code: E4821', 'status code=5021',
        '我是高中生', '我是方便回覆的', '我是高中老師', '本人許多次無法登入', 'FB 方面沒問題', 'LINE 程式打不開', 'LINE / Facebook 登入', 'LINE「登入」按鈕', 'LINE is broken.', 'user: cannot login', '聯絡人方便時回覆', '謝謝老師', 'open LINE settings'])('%s', text => expect(mask(text)).toBe(text));
    const APP_NAMES = ['line', '賴', 'ig', 'insta', 'instagram', 'fb', 'facebook', 'messenger', '臉書', 'wechat', 'weixin', '微信', 'wx', 'telegram', 'tg', 'whatsapp', 'discord', 'threads', 'twitter', '推特', '小紅書', '抖音', 'tiktok', 'signal', 'skype', 'viber', 'kakao', 'kakaotalk'];
    test.each(APP_NAMES)('%s: the whole account goes, however it is written', app => {
        for (const text of [app + ' wangda', app + '：wangda', app + '的ID是wangda', app + ' ID「wangda」', '"' + app + 'Id":"wangda"', app.toUpperCase() + '@wangda']) expect(mask(text)).not.toMatch(/wang|gda/i);
    });
    test('a link to a well-known site keeps the site, any other link does not', () => {
        expect(mask('看 https://m.facebook.com/wang?x=1 和 https://facebook.com.wang.example/a 和 https://facebook.com@wang.example/b')).toBe('看 [連結 facebook.com] 和 [連結] 和 [連結]');
    });
    test('a label written by the sender is only text, and private-use characters are dropped', () => expect(mask('\ue003a\ue0ffb\ue003 \u200b好')).toBe('ab 好'));
});

describe('long text', () => {
    test('is cut before it is looked at, and never ends in half a number', () => {
        for (let pad = RAW_MAX - 12; pad <= RAW_MAX; pad++) expect(mask('\n'.repeat(pad) + '0912345678')).not.toMatch(/\d/);
        const out = mask('好'.repeat(RAW_MAX * 3));
        expect(out).toHaveLength(TEXT_MAX + 1);
        expect(mask('好'.repeat(200), [], { cut: true })).toBe('好'.repeat(200 - CUT_TAIL) + '…');
    });
    test('does not take long, whatever it is made of', () => {
        const at = process.hrtime.bigint();
        for (const piece of ['a', '1 ', '王', '市區', 'a.', '路一', '12 a ', 'a:', ' ', 'token', 'line ', '"\\', '-----BEGIN', 'a-', '1之', 'a1_', '我是', '地址', '\ufdfa']) mask(piece.repeat(RAW_MAX), ['假人甲', 'Fake Person']);
        expect(Number(process.hrtime.bigint() - at) / 1e6).toBeLessThan(5000);
    });
});
