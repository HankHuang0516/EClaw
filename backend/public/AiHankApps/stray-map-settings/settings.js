(() => {
    'use strict';
    const translations = {
        'zh-Hant': { back:'返回浪浪地圖', title:'設定', feedback:'回饋與建議', intro:'告訴我們遇到的問題或想法，內容只提供管理團隊處理。請勿輸入姓名、聯絡方式或其他個人資訊。', category:'類型', bug:'問題', feature:'建議', other:'其他', message:'內容', hint:'請輸入 5 至 1,200 個字，避免加入連結或聯絡資料。', submit:'送出', sending:'正在送出…', saved:'已收到，謝謝你的回饋。', invalid:'請檢查內容長度，並移除連結、聯絡方式及其他敏感資料。', conflict:'這筆回饋的識別資料有衝突，請複製內容後重新開啟此頁。', waiting:'目前連不上，保留此頁將自動繼續送出。', support:'贊助流浪動物', promise:'作者將每季把贊助收益捐贈給流浪動物協會，並附上證明文件。', funds:'截至 2026-12-04，作者提供的資金資料為 0 元；幣別及之後的金額待確認。', records:'目前尚無可查驗的捐贈證明文件。', payment:'贊助管道尚待確認。', unavailable:'目前無法建立安全的送件識別，請使用支援此功能的瀏覽器。' },
        'zh-Hans': { back:'返回浪浪地图', title:'设置', feedback:'反馈与建议', intro:'告诉我们遇到的问题或想法，内容仅供管理团队处理。请勿输入姓名、联系方式或其他个人信息。', category:'类型', bug:'问题', feature:'建议', other:'其他', message:'内容', hint:'请输入 5 至 1,200 个字，避免加入链接或联系方式。', submit:'发送', sending:'正在发送…', saved:'已收到，谢谢你的反馈。', invalid:'请检查内容长度，并移除链接、联系方式及其他敏感资料。', conflict:'这条反馈的识别资料有冲突，请复制内容后重新打开此页。', waiting:'目前无法连接，保留此页面将自动继续发送。', support:'赞助流浪动物', promise:'作者将每季度把赞助收益捐赠给流浪动物协会，并附上证明文件。', funds:'截至 2026-12-04，作者提供的资金资料为 0 元；币种及之后的金额待确认。', records:'目前尚无可查验的捐赠证明文件。', payment:'赞助渠道尚待确认。', unavailable:'无法建立安全的提交识别，请使用支持此功能的浏览器。' },
        ja: { back:'迷子動物マップに戻る', title:'設定', feedback:'ご意見・ご提案', intro:'問題やご意見をお知らせください。内容は管理チームのみが確認します。氏名や連絡先などの個人情報は入力しないでください。', category:'種類', bug:'問題', feature:'提案', other:'その他', message:'内容', hint:'5〜1,200文字で入力し、リンクや連絡先は含めないでください。', submit:'送信', sending:'送信中…', saved:'受け付けました。ありがとうございます。', invalid:'文字数を確認し、リンクや連絡先などの情報を削除してください。', conflict:'送信識別子が重複しました。内容をコピーしてこのページを開き直してください。', waiting:'接続できません。このページを開いたままにすると自動で送信を続けます。', support:'動物たちを支援', promise:'作者は四半期ごとに支援収益を動物保護団体へ寄付し、証明書類を提供します。', funds:'2026-12-04時点で作者が示した資金は0です。通貨とその後の金額は未確認です。', records:'確認できる寄付証明書類はまだありません。', payment:'支援方法は確認中です。', unavailable:'安全な送信識別子を作れません。この機能に対応したブラウザーをご利用ください。' },
        ko: { back:'유기동물 지도로 돌아가기', title:'설정', feedback:'의견 및 제안', intro:'문제나 의견을 알려 주세요. 내용은 관리팀만 확인합니다. 이름, 연락처 등 개인정보는 입력하지 마세요.', category:'유형', bug:'문제', feature:'제안', other:'기타', message:'내용', hint:'5~1,200자로 입력하고 링크와 연락처를 넣지 마세요.', submit:'보내기', sending:'보내는 중…', saved:'접수했습니다. 의견을 보내 주셔서 감사합니다.', invalid:'글자 수를 확인하고 링크, 연락처 및 민감한 정보를 삭제해 주세요.', conflict:'접수 식별자가 충돌했습니다. 내용을 복사한 후 이 페이지를 다시 열어 주세요.', waiting:'연결할 수 없습니다. 이 페이지를 열어 두면 자동으로 전송을 계속합니다.', support:'유기동물 후원', promise:'제작자는 분기마다 후원 수익을 유기동물 단체에 기부하고 증빙 서류를 제공합니다.', funds:'2026-12-04 기준 제작자가 제공한 금액은 0입니다. 통화와 이후 금액은 확인되지 않았습니다.', records:'확인 가능한 기부 증빙 서류가 아직 없습니다.', payment:'후원 방법은 확인 중입니다.', unavailable:'안전한 접수 식별자를 만들 수 없습니다. 이 기능을 지원하는 브라우저를 사용해 주세요.' },
        en: { back:'Back to Stray Map', title:'Settings', feedback:'Feedback and suggestions', intro:'Tell us about a problem or idea. Only the management team can read it. Please do not include names, contact details or other personal information.', category:'Category', bug:'Problem', feature:'Suggestion', other:'Other', message:'Message', hint:'Enter 5–1,200 characters without links or contact information.', submit:'Send', sending:'Sending…', saved:'Received. Thank you for your feedback.', invalid:'Check the length and remove links, contact details and other sensitive information.', conflict:'The submission identifier conflicts. Copy your message and reopen this page.', waiting:'Connection unavailable. Keep this page open to continue sending automatically.', support:'Support stray animals', promise:'Each quarter, the author will donate sponsorship proceeds to a stray animal association and provide proof.', funds:'As of 2026-12-04, the author reported funds of 0; currency and subsequent amounts are unconfirmed.', records:'No verifiable donation documents are available yet.', payment:'The sponsorship payment method is yet to be confirmed.', unavailable:'A secure submission identifier cannot be created. Use a browser that supports this feature.' }
    };
    function mount(root, opts = {}) {
        if (!root) throw new TypeError('root required');
        const lang = (opts.language || document.documentElement.lang || '').toLowerCase();
        const locale = lang.startsWith('en') ? 'en' : lang.startsWith('ja') ? 'ja' : lang.startsWith('ko') ? 'ko' : /^zh-(cn|sg|hans)/.test(lang) ? 'zh-Hans' : 'zh-Hant';
        const t = translations[locale];
        const node = (tag, key, parent, attrs = {}) => { const e = document.createElement(tag); if (key) { e.textContent = t[key]; e.dataset.i18n = key; } Object.entries(attrs).forEach(([k,v]) => e.setAttribute(k,v)); parent.append(e); return e; };
        const box = node('div', null, root, { class:'sm-settings' });
        const back = node('a', 'back', box, { href: opts.backHref || '../stray-map/' });
        let fromMap = false;
        try {
            const ref = new URL(document.referrer), target = new URL(back.href);
            fromMap = ref.origin === location.origin && ref.pathname === target.pathname && history.length > 1;
        } catch (_) { /* Direct entry has no same-site referrer. */ }
        const fallbackState = '__strayMapSettingsFallback';
        if (!fromMap && !(history.state && Object.prototype.hasOwnProperty.call(history.state, fallbackState))) {
            const current = location.href;
            history.replaceState({ [fallbackState]:true }, '', back.href);
            history.pushState({ [fallbackState]:false }, '', current);
        }
        back.addEventListener('click', event => { event.preventDefault(); history.back(); });
        node('h1', 'title', box);
        const section = node('section', null, box); node('h2', 'feedback', section); node('p', 'intro', section, { class:'note' });
        const form = node('form', null, section); node('label', 'category', form, { for:'sm-feedback-category' });
        const category = node('select', null, form, { id:'sm-feedback-category', name:'category' });
        ['bug','feature','other'].forEach(key => node('option', key, category, { value:key }));
        node('label', 'message', form, { for:'sm-feedback-message' });
        const message = node('textarea', null, form, { id:'sm-feedback-message', name:'message', required:'', maxlength:'1200', 'aria-describedby':'sm-feedback-hint' });
        node('p', 'hint', form, { id:'sm-feedback-hint', class:'note' });
        const button = node('button', 'submit', form, { type:'submit' });
        const status = node('p', null, form, { role:'status', 'aria-live':'polite' });
        const support = node('section', null, box); node('h2', 'support', support);
        ['promise','funds','records','payment'].forEach(k => node('p', k, support, { class:'note' }));
        let pending = null, delay = 1000, timer = null, guarding = false, skipGuard = false;
        const prompts = { 'zh-Hant':'回饋尚未送出，確定要離開嗎？', 'zh-Hans':'反馈尚未发送，确定要离开吗？', ja:'ご意見はまだ送信されていません。移動しますか？', ko:'의견을 아직 보내지 않았습니다. 나가시겠습니까?', en:'Your feedback has not been sent. Leave this page?' };
        const dirty = () => Boolean(pending || message.value.trim() || category.value !== 'bug');
        const beforeLeave = event => { if (!skipGuard) { event.preventDefault(); event.returnValue = ''; } };
        const updateLeaveGuard = () => {
            const needed = dirty();
            if (needed && !guarding) window.addEventListener('beforeunload', beforeLeave);
            if (!needed && guarding) window.removeEventListener('beforeunload', beforeLeave);
            guarding = needed;
        };
        const onPop = event => {
            if (!event.state?.[fallbackState]) return;
            if (dirty() && !window.confirm(prompts[locale])) { history.forward(); return; }
            skipGuard = true; location.replace(back.href);
        };
        window.addEventListener('popstate', onPop);
        const onPageShow = () => { skipGuard = false; };
        window.addEventListener('pageshow', onPageShow);
        message.addEventListener('input', updateLeaveGuard); category.addEventListener('change', updateLeaveGuard);
        const setBusy = value => { button.disabled = value; category.disabled = value; message.readOnly = value; updateLeaveGuard(); };
        async function send() {
            if (!pending) return;
            status.textContent = t.sending;
            try {
                const response = await fetch('/api/aihankapps/stray-map/feedback', { method:'POST', headers:{'Content-Type':'application/json'}, credentials:'omit', cache:'no-store', redirect:'error', body:JSON.stringify(pending) });
                const data = await response.json();
                if ((response.status === 200 || response.status === 201) && data.success === true && data.saved === true && data.id === pending.id) {
                    pending = null; message.value = ''; category.value = 'bug'; delay = 1000; setBusy(false); status.textContent = t.saved; return;
                }
                if (response.status === 400 || response.status === 409) { status.textContent = t[response.status === 400 ? 'invalid' : 'conflict']; pending = null; setBusy(false); return; }
                throw new Error('unavailable');
            } catch (_) { status.textContent = t.waiting; timer = setTimeout(send, delay); delay = Math.min(delay * 2, 30000); }
        }
        form.addEventListener('submit', e => {
            e.preventDefault(); if (pending) return;
            const value = message.value.trim();
            if ([...value].length < 5 || [...value].length > 1200) { status.textContent = t.invalid; return; }
            if (!window.crypto?.randomUUID) { status.textContent = t.unavailable; return; }
            pending = { id:window.crypto.randomUUID(), category:category.value, message:value }; setBusy(true); void send();
        });
        return { destroy() { if (timer) clearTimeout(timer); pending = null; window.removeEventListener('beforeunload', beforeLeave); window.removeEventListener('popstate', onPop); window.removeEventListener('pageshow', onPageShow); box.remove(); } };
    }
    window.StrayMapSettings = { mount };
})();
