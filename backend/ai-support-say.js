'use strict';
// The few sentences the server itself says in the AI assistant's chat, in the person's language.
// Installed apps show a refusal's `message` word for word only when the status is none of 401, 413, 429 and 503: for
// 429 and 503 they print an English sentence of their own. That is why a used-up allowance is answered with REFUSED.
const REFUSED = 403;

const SAY = {
    'zh-TW': {
        down: '抱歉，AI 助理現在沒辦法回答，請過幾分鐘再問一次。急的話，到「設定」→「意見回饋」告訴我們。',
        limit: '這段時間可以問的次數用完了，{wait}後就可以再問。急的話，到「設定」→「意見回饋」告訴我們。',
        full: 'AI 助理今天能回答的題數已經滿了，{wait}後就可以再問。急的話，到「設定」→「意見回饋」告訴我們。',
        left: '接下來還可以再問 {n} 題。',
        last: '這段時間可以問的次數用完了，{wait}後就可以再問。',
        fast: '剛才送出的次數太多，{wait}後再送一次就可以。',
        again: '這則訊息沒有送成功，請再送一次。',
        signin: '登入資料對不上，請把 App 關掉再打開一次。',
    },
    'zh-CN': {
        down: '抱歉，AI 助理现在没办法回答，请过几分钟再问一次。急的话，到“设置”→“意见反馈”告诉我们。',
        limit: '这段时间可以问的次数用完了，{wait}后就可以再问。急的话，到“设置”→“意见反馈”告诉我们。',
        full: 'AI 助理今天能回答的题数已经满了，{wait}后就可以再问。急的话，到“设置”→“意见反馈”告诉我们。',
        left: '接下来还可以再问 {n} 题。',
        last: '这段时间可以问的次数用完了，{wait}后就可以再问。',
        fast: '刚才发送的次数太多，{wait}后再发一次就可以。',
        again: '这条消息没有发送成功，请再发一次。',
        signin: '登录信息对不上，请把 App 关掉再打开一次。',
    },
    en: {
        down: 'Sorry, the AI assistant cannot answer right now. Please ask again in a few minutes. If it is urgent, tell us in Settings > Feedback.',
        limit: 'You have used all your questions for now. You can ask again in {wait}. If it is urgent, tell us in Settings > Feedback.',
        full: 'The AI assistant has answered as many questions as it can for today. You can ask again in {wait}. If it is urgent, tell us in Settings > Feedback.',
        left: 'Questions you have left for now: {n}.',
        last: 'That was your last question for now. You can ask again in {wait}.',
        fast: 'That was too many requests at once. Please send it again in {wait}.',
        again: 'This message was not sent. Please send it again.',
        signin: 'We could not confirm this device. Please close the app and open it again.',
    },
    ja: {
        down: '申し訳ありません。AIアシスタントは今お答えできません。数分後にもう一度お試しください。お急ぎの場合は「設定」→「フィードバック」からお知らせください。',
        limit: '今回の質問回数の上限に達しました。{wait}後にまた質問できます。お急ぎの場合は「設定」→「フィードバック」からお知らせください。',
        full: 'AIアシスタントが本日お答えできる質問数の上限に達しました。{wait}後にまた質問できます。お急ぎの場合は「設定」→「フィードバック」からお知らせください。',
        left: 'あと {n} 回質問できます。',
        last: '今回の質問回数の上限に達しました。{wait}後にまた質問できます。',
        fast: '短い時間に送信が集中しました。{wait}後にもう一度送信してください。',
        again: 'メッセージを送信できませんでした。もう一度送信してください。',
        signin: 'このデバイスを確認できませんでした。アプリを閉じて、もう一度開いてください。',
    },
    ko: {
        down: '죄송합니다. 지금은 AI 어시스턴트가 답변할 수 없습니다. 몇 분 뒤에 다시 질문해 주세요. 급한 경우 설정 > 피드백으로 알려 주세요.',
        limit: '지금 질문할 수 있는 횟수를 모두 사용했습니다. {wait} 후에 다시 질문할 수 있습니다. 급한 경우 설정 > 피드백으로 알려 주세요.',
        full: 'AI 어시스턴트가 오늘 답변할 수 있는 질문 수가 모두 찼습니다. {wait} 후에 다시 질문할 수 있습니다. 급한 경우 설정 > 피드백으로 알려 주세요.',
        left: '앞으로 {n}번 더 질문할 수 있습니다.',
        last: '지금 질문할 수 있는 횟수를 모두 사용했습니다. {wait} 후에 다시 질문할 수 있습니다.',
        fast: '짧은 시간에 너무 많이 보냈습니다. {wait} 후에 다시 보내 주세요.',
        again: '메시지를 보내지 못했습니다. 다시 보내 주세요.',
        signin: '이 기기를 확인할 수 없습니다. 앱을 닫고 다시 열어 주세요.',
    },
    es: {
        down: 'Lo sentimos, el asistente de IA no puede responder ahora. Vuelve a preguntar en unos minutos. Si es urgente, escríbenos en Ajustes > Comentarios.',
        limit: 'Has usado todas tus preguntas por ahora. Podrás preguntar de nuevo en {wait}. Si es urgente, escríbenos en Ajustes > Comentarios.',
        full: 'El asistente de IA ya ha respondido todas las preguntas que puede por hoy. Podrás preguntar de nuevo en {wait}. Si es urgente, escríbenos en Ajustes > Comentarios.',
        left: 'Preguntas que te quedan por ahora: {n}.',
        last: 'Era tu última pregunta por ahora. Podrás preguntar de nuevo en {wait}.',
        fast: 'Se enviaron demasiadas solicitudes seguidas. Vuelve a enviarla en {wait}.',
        again: 'El mensaje no se envió. Vuelve a enviarlo.',
        signin: 'No pudimos confirmar este dispositivo. Cierra la app y ábrela de nuevo.',
    },
    fr: {
        down: "Désolé, l'assistant IA ne peut pas répondre pour le moment. Reposez votre question dans quelques minutes. Si c'est urgent, écrivez-nous dans Paramètres > Commentaires.",
        limit: "Vous avez utilisé toutes vos questions pour le moment. Vous pourrez en poser une autre dans {wait}. Si c'est urgent, écrivez-nous dans Paramètres > Commentaires.",
        full: "L'assistant IA a atteint le nombre de questions auxquelles il peut répondre aujourd'hui. Vous pourrez en poser une dans {wait}. Si c'est urgent, écrivez-nous dans Paramètres > Commentaires.",
        left: 'Questions restantes pour le moment : {n}.',
        last: "C'était votre dernière question pour le moment. Vous pourrez en poser une autre dans {wait}.",
        fast: 'Trop de demandes envoyées à la suite. Renvoyez-la dans {wait}.',
        again: "Le message n'a pas été envoyé. Veuillez le renvoyer.",
        signin: "Nous n'avons pas pu confirmer cet appareil. Fermez l'application et rouvrez-la.",
    },
    de: {
        down: 'Der KI-Assistent kann gerade leider nicht antworten. Bitte frag in ein paar Minuten noch einmal. Wenn es eilt, schreib uns unter Einstellungen > Feedback.',
        limit: 'Du hast deine Fragen für den Moment aufgebraucht. Die nächste Frage ist möglich in: {wait}. Wenn es eilt, schreib uns unter Einstellungen > Feedback.',
        full: 'Der KI-Assistent hat für heute so viele Fragen beantwortet, wie er kann. Die nächste Frage ist möglich in: {wait}. Wenn es eilt, schreib uns unter Einstellungen > Feedback.',
        left: 'Verbleibende Fragen für den Moment: {n}.',
        last: 'Das war deine letzte Frage für den Moment. Die nächste ist möglich in: {wait}.',
        fast: 'Das waren zu viele Anfragen auf einmal. Bitte sende sie noch einmal in: {wait}.',
        again: 'Die Nachricht wurde nicht gesendet. Bitte sende sie noch einmal.',
        signin: 'Dieses Gerät konnte nicht bestätigt werden. Bitte schließe die App und öffne sie wieder.',
    },
    pt: {
        down: 'Desculpe, o assistente de IA não pode responder agora. Pergunte de novo em alguns minutos. Se for urgente, fale conosco em Configurações > Feedback.',
        limit: 'Você já usou todas as suas perguntas por enquanto. Poderá perguntar de novo em {wait}. Se for urgente, fale conosco em Configurações > Feedback.',
        full: 'O assistente de IA já respondeu a todas as perguntas que pode por hoje. Poderá perguntar de novo em {wait}. Se for urgente, fale conosco em Configurações > Feedback.',
        left: 'Perguntas que restam por enquanto: {n}.',
        last: 'Essa foi sua última pergunta por enquanto. Poderá perguntar de novo em {wait}.',
        fast: 'Foram muitos pedidos de uma vez. Envie de novo em {wait}.',
        again: 'A mensagem não foi enviada. Envie de novo.',
        signin: 'Não foi possível confirmar este dispositivo. Feche o app e abra de novo.',
    },
    vi: {
        down: 'Xin lỗi, trợ lý AI hiện chưa thể trả lời. Vui lòng hỏi lại sau vài phút. Nếu gấp, hãy báo cho chúng tôi trong Cài đặt > Phản hồi.',
        limit: 'Bạn đã dùng hết lượt hỏi trong thời gian này. Bạn có thể hỏi lại sau {wait}. Nếu gấp, hãy báo cho chúng tôi trong Cài đặt > Phản hồi.',
        full: 'Trợ lý AI đã đạt giới hạn số câu hỏi có thể trả lời trong hôm nay. Bạn có thể hỏi lại sau {wait}. Nếu gấp, hãy báo cho chúng tôi trong Cài đặt > Phản hồi.',
        left: 'Số câu bạn còn có thể hỏi trong thời gian này: {n}.',
        last: 'Bạn đã dùng hết lượt hỏi trong thời gian này. Bạn có thể hỏi lại sau {wait}.',
        fast: 'Bạn vừa gửi quá nhiều lần. Vui lòng gửi lại sau {wait}.',
        again: 'Tin nhắn chưa được gửi. Vui lòng gửi lại.',
        signin: 'Không xác nhận được thiết bị này. Vui lòng đóng ứng dụng rồi mở lại.',
    },
    th: {
        down: 'ขออภัย ตอนนี้ผู้ช่วย AI ยังตอบไม่ได้ โปรดถามอีกครั้งในอีกไม่กี่นาที หากเร่งด่วน แจ้งเราได้ที่ การตั้งค่า > ความคิดเห็น',
        limit: 'คุณใช้จำนวนคำถามในช่วงนี้ครบแล้ว ถามได้อีกครั้งในอีก {wait} หากเร่งด่วน แจ้งเราได้ที่ การตั้งค่า > ความคิดเห็น',
        full: 'วันนี้ผู้ช่วย AI ตอบคำถามครบจำนวนที่ตอบได้แล้ว ถามได้อีกครั้งในอีก {wait} หากเร่งด่วน แจ้งเราได้ที่ การตั้งค่า > ความคิดเห็น',
        left: 'ตอนนี้ถามได้อีก {n} คำถาม',
        last: 'คุณใช้จำนวนคำถามในช่วงนี้ครบแล้ว ถามได้อีกครั้งในอีก {wait}',
        fast: 'ส่งคำขอติดกันมากเกินไป โปรดส่งอีกครั้งในอีก {wait}',
        again: 'ข้อความยังไม่ได้ส่ง โปรดส่งอีกครั้ง',
        signin: 'ยืนยันอุปกรณ์นี้ไม่ได้ โปรดปิดแอปแล้วเปิดใหม่',
    },
    id: {
        down: 'Maaf, asisten AI belum bisa menjawab sekarang. Silakan tanya lagi beberapa menit lagi. Jika mendesak, beri tahu kami di Setelan > Masukan.',
        limit: 'Jatah pertanyaan Anda untuk saat ini sudah habis. Anda bisa bertanya lagi dalam {wait}. Jika mendesak, beri tahu kami di Setelan > Masukan.',
        full: 'Asisten AI sudah menjawab semua pertanyaan yang bisa dijawab hari ini. Anda bisa bertanya lagi dalam {wait}. Jika mendesak, beri tahu kami di Setelan > Masukan.',
        left: 'Sisa pertanyaan Anda untuk saat ini: {n}.',
        last: 'Itu pertanyaan terakhir Anda untuk saat ini. Anda bisa bertanya lagi dalam {wait}.',
        fast: 'Terlalu banyak permintaan sekaligus. Silakan kirim lagi dalam {wait}.',
        again: 'Pesan belum terkirim. Silakan kirim lagi.',
        signin: 'Perangkat ini tidak dapat dikonfirmasi. Tutup aplikasi lalu buka lagi.',
    },
};

/** The first language of an Accept-Language header (or one tag) that we have sentences in, or null. */
function known(tags) {
    for (const part of String(tags || '').split(',').slice(0, 10)) {
        const tag = part.split(';')[0].trim().toLowerCase();
        if (/^zh(?:-|$)/.test(tag)) return /^zh-(?:cn|sg|hans)/.test(tag) ? 'zh-CN' : 'zh-TW';
        const base = tag.split('-')[0];
        if (base === 'in') return 'id'; // Android's old name for it
        if (Object.hasOwn(SAY, base)) return base;
    }
    return null;
}
/** Only what the writing itself tells: null for Latin letters. */
function written(text) {
    if (/[\u3040-\u30ff]/.test(text)) return 'ja';
    if (/[\uac00-\ud7af]/.test(text)) return 'ko';
    if (/[\u0e00-\u0e7f]/.test(text)) return 'th';
    if (/[\u3400-\u9fff]/.test(text)) return 'zh-TW';
    return null;
}
const COUNTRY = { TW: 'zh-TW', HK: 'zh-TW', MO: 'zh-TW', CN: 'zh-CN', JP: 'ja', KR: 'ko', TH: 'th', VN: 'vi', ID: 'id' };
const text = value => (typeof value === 'string' ? value : '');
/**
 * The language of the person behind a chat request: how the question is written, then the one the portal or app is shown
 * in, then the one their system asks for, then what the person wrote before, then (for a question as short as "hi") the country the CDN reports.
 */
function langOf(req) {
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    // The block the clients put in front of a first message says nothing about the person.
    const message = text(body.message).replace(/^\[Auto-injected device context\][\s\S]*?\n\n/, '');
    const set = known(text(body.language)) || known(req.headers?.['accept-language']);
    const own = written(message);
    if (own) return own === 'zh-TW' && set === 'zh-CN' ? set : own;
    if (set) return set;
    const before = (Array.isArray(body.history) ? body.history : []).filter(t => t && t.role === 'user').slice(-5).map(t => written(text(t.content))).filter(Boolean);
    if (before.length) return before[before.length - 1];
    const short = message.trim().split(/\s+/).length <= 3;
    return (short && COUNTRY[String(req.headers?.['cf-ipcountry'] || '').toUpperCase()]) || 'en';
}

function wait(ms, lang) {
    const seconds = Math.max(1, Math.ceil(ms / 1000));
    const [value, unit] = seconds < 90 ? [seconds, 'second'] : seconds < 5400 ? [Math.ceil(seconds / 60), 'minute'] : [Math.ceil(seconds / 3600), 'hour'];
    const words = new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'long' }).format(value);
    return lang.startsWith('zh') ? ' ' + words : words;
}
const say = (lang, key, ms) => {
    const words = SAY[lang] || SAY.en;
    return ms === undefined ? words[key] : words[key].replace('{wait}', wait(ms, SAY[lang] ? lang : 'en')).replace(/([，。、]) /g, '$1').trim();
};

module.exports = { SAY, REFUSED, known, langOf, say };
