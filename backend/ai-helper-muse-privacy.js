'use strict';
// Privacy policy paragraph for the AI assistant. It is only true while AI_HELPER_MUSE=on and an agent is set up, so it is put into the page at
// that moment and the published file itself stays as it is. One entry per language block of public/privacy-policy.html.
const fs = require('fs');
const { modeOf, isActive } = require('./ai-helper-muse');

const SECTIONS = {
    'zh-TW': ['7-1. AI 助理', '你在「AI 助理」輸入的文字會傳給 Meta 的 Muse 產生回覆；Muse 沒有及時回覆時，可能改由 Anthropic 的 Claude 回答同一則問題。送出前，我們會移除裝置編號與密鑰，並盡量遮掉電子郵件、電話、密碼和金鑰；你附的圖片不會傳給 Muse。自動遮蔽不一定完全，請不要在對話裡輸入密碼或其他敏感資料。各供應商依其政策處理資料。'],
    'zh-CN': ['7-1. AI 助理', '你在「AI 助理」输入的文字会传给 Meta 的 Muse 生成回复；Muse 没有及时回复时，可能改由 Anthropic 的 Claude 回答同一个问题。发送前，我们会移除设备编号与密钥，并尽量遮掉电子邮件、电话、密码和密钥；你附的图片不会传给 Muse。自动遮蔽不一定完全，请不要在对话里输入密码或其他敏感信息。各服务商依据其政策处理数据。'],
    en: ['7-1. AI Assistant', 'Text you enter in the AI Assistant is sent to Meta’s Muse to generate a reply. If Muse does not reply in time, Anthropic’s Claude may answer the same question. Before sending, we remove your device ID and secret and do our best to mask email addresses, phone numbers, passwords and keys. Images you attach are not sent to Muse. Automatic masking is not perfect, so please do not enter passwords or other sensitive information. Providers handle data under their own policies.'],
    ja: ['7-1. AIアシスタント', '「AIアシスタント」に入力した文章は、返信を作成するため Meta の Muse に送信されます。Muse が時間内に返信できない場合は、Anthropic の Claude が同じ質問に回答することがあります。送信前にデバイスIDとシークレットを取り除き、メールアドレス、電話番号、パスワード、キーをできる限り伏せます。添付した画像は Muse に送信されません。自動処理は完全ではないため、パスワードなどの機密情報は入力しないでください。各サービスの方針に従ってデータが処理されます。'],
    ko: ['7-1. AI 어시스턴트', '\'AI 어시스턴트\'에 입력한 글은 답변을 만들기 위해 Meta의 Muse로 전송됩니다. Muse가 제때 답변하지 못하면 Anthropic의 Claude가 같은 질문에 답할 수 있습니다. 전송하기 전에 기기 ID와 비밀 키를 제거하고 이메일, 전화번호, 비밀번호, 키를 최대한 가립니다. 첨부한 이미지는 Muse로 전송되지 않습니다. 자동 가림 처리는 완벽하지 않으므로 비밀번호 등 민감한 정보는 입력하지 마세요. 각 서비스는 자체 정책에 따라 데이터를 처리합니다.'],
    vi: ['7-1. Trợ lý AI', 'Nội dung bạn nhập trong Trợ lý AI được gửi đến Muse của Meta để tạo câu trả lời. Nếu Muse không trả lời kịp, Claude của Anthropic có thể trả lời cùng câu hỏi đó. Trước khi gửi, chúng tôi xóa mã thiết bị và khóa bí mật, đồng thời cố gắng che email, số điện thoại, mật khẩu và khóa. Hình ảnh bạn đính kèm không được gửi đến Muse. Việc che tự động không hoàn hảo, vì vậy vui lòng không nhập mật khẩu hoặc thông tin nhạy cảm khác. Các nhà cung cấp xử lý dữ liệu theo chính sách riêng của họ.'],
    th: ['7-1. ผู้ช่วย AI', 'ข้อความที่คุณพิมพ์ในผู้ช่วย AI จะถูกส่งไปยัง Muse ของ Meta เพื่อสร้างคำตอบ หาก Muse ตอบไม่ทัน Claude ของ Anthropic อาจตอบคำถามเดียวกัน ก่อนส่ง เราจะลบรหัสอุปกรณ์และรหัสลับ และพยายามปิดบังอีเมล หมายเลขโทรศัพท์ รหัสผ่าน และคีย์ รูปภาพที่คุณแนบจะไม่ถูกส่งไปยัง Muse การปิดบังอัตโนมัติอาจไม่สมบูรณ์ โปรดอย่าพิมพ์รหัสผ่านหรือข้อมูลที่ละเอียดอ่อนอื่น ๆ ผู้ให้บริการจัดการข้อมูลตามนโยบายของตน'],
    id: ['7-1. Asisten AI', 'Teks yang Anda ketik di Asisten AI dikirim ke Muse dari Meta untuk membuat balasan. Jika Muse tidak membalas tepat waktu, Claude dari Anthropic dapat menjawab pertanyaan yang sama. Sebelum dikirim, kami menghapus ID dan kunci rahasia perangkat serta berusaha menyamarkan email, nomor telepon, kata sandi, dan kunci. Gambar yang Anda lampirkan tidak dikirim ke Muse. Penyamaran otomatis tidak sempurna, jadi mohon jangan memasukkan kata sandi atau informasi sensitif lainnya. Penyedia memproses data menurut kebijakan mereka sendiri.'],
};

/** Adds the paragraph in front of section 8 of every language block; throws when the page no longer has that shape. */
function addSections(html) {
    const parts = html.split(/(?=<div data-lang=")/);
    const seen = new Set();
    const out = parts.map(part => {
        const lang = (/^<div data-lang="([^"]+)"/.exec(part) || [])[1];
        if (!lang) return part;
        const section = SECTIONS[lang], at = part.indexOf('<h2>8.');
        if (!section || at < 0) throw new Error('privacy page: no place for ' + lang);
        seen.add(lang);
        return part.slice(0, at) + `<h2>${section[0]}</h2>\n        <p>${section[1]}</p>\n\n        ` + part.slice(at);
    }).join('');
    if (seen.size !== Object.keys(SECTIONS).length) throw new Error('privacy page: a language is missing');
    return out;
}
let cached = null;
function pageWhenOn(file, env = process.env) {
    if (modeOf(env) !== 'on' || !isActive(env)) return null;
    cached = cached || addSections(fs.readFileSync(file, 'utf8'));
    return cached;
}
module.exports = { SECTIONS, addSections, pageWhenOn };
