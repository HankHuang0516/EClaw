'use strict';
// Privacy policy paragraph for the AI assistant. It is only true while AI_HELPER_MUSE=on and an agent is set up, so it is put into the page at
// that moment and the published file itself stays as it is. How long things are kept: ai-support.js (24 hours), ai-helper-muse.js and
// notifications.js (7 days); device-telemetry.js keeps no words of these chats. One entry per language block of public/privacy-policy.html.
const fs = require('fs');
const { modeOf, isActive, fallbackOn } = require('./ai-helper-muse');

const SECTIONS = {
    'zh-TW': ['7-1. AI 助理', '你在「AI 助理」輸入的文字會傳給 Meta 的 Muse 產生回覆。{spare}送出前，我們會移除裝置編號與密鑰，並盡量遮掉電子郵件、電話、密碼和金鑰；你附的圖片不會傳給 Muse。自動遮蔽不一定完全，請不要在對話裡輸入密碼或其他敏感資料。各供應商依其政策處理資料。從 2026 年 12 月 26 日起，你的問題和回答在顯示後約一天內從我們的伺服器刪除，也不會留在活動紀錄裡；還沒看到的回答最多保留約 7 天，讓你下次打開時看得到，附有回答的通知也一樣。'],
    'zh-CN': ['7-1. AI 助理', '你在「AI 助理」输入的文字会传给 Meta 的 Muse 生成回复。{spare}发送前，我们会移除设备编号与密钥，并尽量遮掉电子邮件、电话、密码和密钥；你附的图片不会传给 Muse。自动遮蔽不一定完全，请不要在对话里输入密码或其他敏感信息。各服务商依据其政策处理数据。从 2026 年 12 月 26 日起，你的问题和回答在显示后约一天内从我们的服务器删除，也不会留在活动记录里；还没看到的回答最多保留约 7 天，让你下次打开时看得到，附有回答的通知也一样。'],
    en: ['7-1. AI Assistant', 'Text you enter in the AI Assistant is sent to Meta’s Muse to generate a reply.{spare} Before sending, we remove your device ID and secret and do our best to mask email addresses, phone numbers, passwords and keys. Images you attach are not sent to Muse. Automatic masking is not perfect, so please do not enter passwords or other sensitive information. Providers handle data under their own policies. From December 26, 2026, your questions and the replies are deleted from our servers about one day after they are shown and are not kept in the activity log. A reply you have not seen yet is kept for up to about 7 days so that you can find it the next time you open the chat, and so is a notification that contains a reply.'],
    ja: ['7-1. AIアシスタント', '「AIアシスタント」に入力した文章は、返信を作成するため Meta の Muse に送信されます。{spare}送信前にデバイスIDとシークレットを取り除き、メールアドレス、電話番号、パスワード、キーをできる限り伏せます。添付した画像は Muse に送信されません。自動処理は完全ではないため、パスワードなどの機密情報は入力しないでください。各サービスの方針に従ってデータが処理されます。2026年12月26日以降の質問と返信は、表示されてから約1日以内に当社のサーバーから削除され、アクティビティログにも残りません。まだ見ていない返信は、次に開いたときに確認できるよう最長で約7日間保存されます。返信を含む通知も同じです。'],
    ko: ['7-1. AI 어시스턴트', '\'AI 어시스턴트\'에 입력한 글은 답변을 만들기 위해 Meta의 Muse로 전송됩니다.{spare} 전송하기 전에 기기 ID와 비밀 키를 제거하고 이메일, 전화번호, 비밀번호, 키를 최대한 가립니다. 첨부한 이미지는 Muse로 전송되지 않습니다. 자동 가림 처리는 완벽하지 않으므로 비밀번호 등 민감한 정보는 입력하지 마세요. 각 서비스는 자체 정책에 따라 데이터를 처리합니다. 2026년 12월 26일부터 질문과 답변은 표시된 후 약 하루 안에 당사 서버에서 삭제되며 활동 기록에도 남지 않습니다. 아직 보지 않은 답변은 다음에 열 때 볼 수 있도록 최대 약 7일간 보관되며, 답변이 담긴 알림도 마찬가지입니다.'],
    vi: ['7-1. Trợ lý AI', 'Nội dung bạn nhập trong Trợ lý AI được gửi đến Muse của Meta để tạo câu trả lời.{spare} Trước khi gửi, chúng tôi xóa mã thiết bị và khóa bí mật, đồng thời cố gắng che email, số điện thoại, mật khẩu và khóa. Hình ảnh bạn đính kèm không được gửi đến Muse. Việc che tự động không hoàn hảo, vì vậy vui lòng không nhập mật khẩu hoặc thông tin nhạy cảm khác. Các nhà cung cấp xử lý dữ liệu theo chính sách riêng của họ. Từ ngày 26 tháng 12 năm 2026, câu hỏi và câu trả lời của bạn được xóa khỏi máy chủ của chúng tôi khoảng một ngày sau khi hiển thị và không được lưu trong nhật ký hoạt động. Câu trả lời bạn chưa xem được giữ tối đa khoảng 7 ngày để bạn thấy khi mở lại, và thông báo có chứa câu trả lời cũng vậy.'],
    th: ['7-1. ผู้ช่วย AI', 'ข้อความที่คุณพิมพ์ในผู้ช่วย AI จะถูกส่งไปยัง Muse ของ Meta เพื่อสร้างคำตอบ{spare} ก่อนส่ง เราจะลบรหัสอุปกรณ์และรหัสลับ และพยายามปิดบังอีเมล หมายเลขโทรศัพท์ รหัสผ่าน และคีย์ รูปภาพที่คุณแนบจะไม่ถูกส่งไปยัง Muse การปิดบังอัตโนมัติอาจไม่สมบูรณ์ โปรดอย่าพิมพ์รหัสผ่านหรือข้อมูลที่ละเอียดอ่อนอื่น ๆ ผู้ให้บริการจัดการข้อมูลตามนโยบายของตน ตั้งแต่วันที่ 26 ธันวาคม 2026 คำถามและคำตอบของคุณจะถูกลบออกจากเซิร์ฟเวอร์ของเราประมาณหนึ่งวันหลังจากแสดงแล้ว และจะไม่ถูกเก็บไว้ในบันทึกกิจกรรม คำตอบที่คุณยังไม่ได้ดูจะเก็บไว้ไม่เกินประมาณ 7 วัน เพื่อให้คุณเห็นเมื่อเปิดครั้งถัดไป การแจ้งเตือนที่มีคำตอบก็เช่นกัน'],
    id: ['7-1. Asisten AI', 'Teks yang Anda ketik di Asisten AI dikirim ke Muse dari Meta untuk membuat balasan.{spare} Sebelum dikirim, kami menghapus ID dan kunci rahasia perangkat serta berusaha menyamarkan email, nomor telepon, kata sandi, dan kunci. Gambar yang Anda lampirkan tidak dikirim ke Muse. Penyamaran otomatis tidak sempurna, jadi mohon jangan memasukkan kata sandi atau informasi sensitif lainnya. Penyedia memproses data menurut kebijakan mereka sendiri. Mulai 26 Desember 2026, pertanyaan dan balasan dihapus dari server kami sekitar satu hari setelah ditampilkan dan tidak disimpan di log aktivitas. Balasan yang belum Anda lihat disimpan paling lama sekitar 7 hari agar Anda dapat melihatnya saat membuka lagi, begitu pula notifikasi yang memuat balasan.'],
};

// Said only while the fallback (AI_HELPER_FALLBACK) is switched on: the same condition decides whether a question may go there.
const SPARE = {
    'zh-TW': 'Muse 沒有及時回覆時，可能改由 Anthropic 的 Claude 回答同一則問題。',
    'zh-CN': 'Muse 没有及时回复时，可能改由 Anthropic 的 Claude 回答同一个问题。',
    en: ' If Muse does not reply in time, Anthropic’s Claude may answer the same question.',
    ja: 'Muse が時間内に返信できない場合は、Anthropic の Claude が同じ質問に回答することがあります。',
    ko: ' Muse가 제때 답변하지 못하면 Anthropic의 Claude가 같은 질문에 답할 수 있습니다.',
    vi: ' Nếu Muse không trả lời kịp, Claude của Anthropic có thể trả lời cùng câu hỏi đó.',
    th: ' หาก Muse ตอบไม่ทัน Claude ของ Anthropic อาจตอบคำถามเดียวกัน',
    id: ' Jika Muse tidak membalas tepat waktu, Claude dari Anthropic dapat menjawab pertanyaan yang sama.',
};

// Section 3 points at the services by section number, so it names the added paragraph too.
const REFERENCES = {
    'zh-TW': ['第 7 節列的服務', '第 7 節和第 7-1 節列的服務'],
    'zh-CN': ['第 7 节列出的服务', '第 7 节和第 7-1 节列出的服务'],
    en: ['the services listed in section 7', 'the services listed in sections 7 and 7-1'],
    ja: ['第7節に記載のサービス', '第7節および第7-1節に記載のサービス'],
    ko: ['7항에 나온 서비스', '7항 및 7-1항에 나온 서비스'],
    vi: ['các dịch vụ nêu ở mục 7', 'các dịch vụ nêu ở mục 7 và mục 7-1'],
    th: ['บริการที่ระบุในข้อ 7', 'บริการที่ระบุในข้อ 7 และข้อ 7-1'],
    id: ['layanan yang tercantum di bagian 7', 'layanan yang tercantum di bagian 7 dan 7-1'],
};

/** Adds the paragraph in front of section 8 of every language block; throws when the page no longer has that shape. */
function addSections(html, spare = false) {
    const parts = html.split(/(?=<div data-lang=")/);
    const seen = new Set();
    const out = parts.map(part => {
        const lang = (/^<div data-lang="([^"]+)"/.exec(part) || [])[1];
        if (!lang) return part;
        const section = SECTIONS[lang], at = part.indexOf('<h2>8.');
        const [without, withIt] = REFERENCES[lang] || [];
        if (!section || at < 0 || part.split(without).length !== 2) throw new Error('privacy page: no place for ' + lang);
        seen.add(lang);
        return part.slice(0, at).replace(without, withIt) + `<h2>${section[0]}</h2>\n        <p>${section[1].replace('{spare}', spare ? SPARE[lang] : '')}</p>\n\n        ` + part.slice(at);
    }).join('');
    if (seen.size !== Object.keys(SECTIONS).length) throw new Error('privacy page: a language is missing');
    return out;
}
const cached = {};
function pageWhenOn(file, env = process.env) {
    if (modeOf(env) !== 'on' || !isActive(env)) return null;
    const spare = fallbackOn(env);
    return (cached[spare] = cached[spare] || addSections(fs.readFileSync(file, 'utf8'), spare));
}
module.exports = { SECTIONS, SPARE, REFERENCES, addSections, pageWhenOn };
