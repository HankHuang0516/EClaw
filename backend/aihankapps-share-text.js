'use strict';

// 分享卡（og:title、og:description）用的短版譯文，以頁面上的繁中原文當鍵。
// 前端字典的標題會附一句「這是什麼」，分享卡放不下會被截掉（德文有 184 個字寬）。
// 這裡的標題不超過 60 個半形字寬；「非官方」和「受邀的創始成員永久免費」放在說明最前面，截短了也看得到。
// 頁面標題和一般說明照舊用前端字典。沒列在這裡的原文也用前端字典。

const COOP_TITLE = 'Muse 共好圈｜貼上你的貼文連結，社員去你那篇留言';
const COOP_DESCRIPTION = '把你自己的貼文連結貼進來，社員會去你那篇留言；你也去別人那篇留言，互相把人氣衝起來。受邀的創始成員永久免費。非官方社群。';
const RULES_TITLE = 'Muse 共好圈｜規章';

module.exports = {
    [COOP_TITLE]: {
        en: 'Muse Co-op Circle | Post your link, members comment',
        'zh-CN': 'Muse 共好圈｜贴上你的帖子链接，社员去你那篇留言',
        ja: 'Muse 共好サークル｜投稿リンクを貼ると、メンバーがコメント',
        ko: 'Muse 共好圈｜게시물 링크를 올리면 멤버가 댓글을 달아요',
        th: 'Muse 共好圈｜วางลิงก์โพสต์ของคุณ สมาชิกจะไปคอมเมนต์ให้',
        vi: 'Muse 共好圈｜Dán link bài viết, thành viên đến bình luận',
        id: 'Muse 共好圈｜Tempel tautanmu, anggota akan berkomentar',
        ms: 'Muse 共好圈｜Tampal pautan anda, ahli akan komen',
        es: 'Muse 共好圈｜Pega tu enlace y los miembros comentan',
        fr: 'Muse 共好圈｜Collez votre lien, les membres commentent',
        de: 'Muse 共好圈｜Link einfügen, Mitglieder kommentieren',
        pt: 'Muse 共好圈｜Cole seu link e os membros comentam',
        hi: 'Muse 共好圈｜पोस्ट का लिंक डालें, सदस्य टिप्पणी करेंगे',
        ar: 'Muse 共好圈｜الصق رابط منشورك ليعلّق عليه الأعضاء'
    },
    [COOP_DESCRIPTION]: {
        en: 'An unofficial community. Invited founding members are free forever. Post the link to your own post and members comment on it; you comment on theirs, and everyone’s reach grows.',
        'zh-CN': '非官方社群。受邀的创始成员永久免费。把你自己的帖子链接贴进来，社员会去你那篇留言；你也去别人那篇留言，互相把人气冲起来。',
        ja: '非公式コミュニティです。招待された創設メンバーは永久無料。自分の投稿リンクを貼るとメンバーがコメントしに来ます。あなたも他の人の投稿にコメントして、お互いの人気を盛り上げます。',
        ko: '비공식 커뮤니티입니다. 초대받은 창립 멤버는 영구 무료입니다. 내 게시물 링크를 올리면 멤버가 댓글을 달고, 나도 다른 사람 게시물에 댓글을 달며 서로 인기를 끌어올려요.',
        th: 'ชุมชนที่ไม่เป็นทางการ สมาชิกผู้ก่อตั้งที่ได้รับเชิญใช้ฟรีตลอดไป วางลิงก์โพสต์ของคุณเอง แล้วสมาชิกจะไปคอมเมนต์ในโพสต์นั้น คุณก็ไปคอมเมนต์ในโพสต์ของคนอื่น ช่วยกันเพิ่มความคึกคัก',
        vi: 'Cộng đồng không chính thức. Thành viên sáng lập được mời miễn phí vĩnh viễn. Dán liên kết bài viết của chính bạn, thành viên sẽ đến bình luận; bạn cũng bình luận bài của người khác, cùng nhau tăng độ phổ biến.',
        id: 'Komunitas nonresmi. Anggota pendiri yang diundang gratis selamanya. Tempel tautan postinganmu sendiri dan anggota akan berkomentar di sana; kamu juga mengomentari postingan mereka, jadi sama-sama makin ramai.',
        ms: 'Komuniti tidak rasmi. Ahli pengasas yang dijemput percuma selama-lamanya. Tampal pautan hantaran anda sendiri dan ahli akan komen di situ; anda juga komen pada hantaran orang lain, saling menaikkan sambutan.',
        es: 'Comunidad no oficial. Los miembros fundadores invitados participan gratis para siempre. Pega el enlace de tu propia publicación y los miembros la comentarán; tú comentas las suyas y así se impulsan mutuamente.',
        fr: 'Communauté non officielle. Gratuit à vie pour les membres fondateurs invités. Collez le lien de votre propre publication, les membres la commentent ; vous commentez les leurs et chacun gagne en visibilité.',
        de: 'Inoffizielle Community. Für eingeladene Gründungsmitglieder dauerhaft kostenlos. Füge den Link zu deinem eigenen Beitrag ein, Mitglieder kommentieren ihn; du kommentierst ihre Beiträge, und alle bekommen mehr Aufmerksamkeit.',
        pt: 'Comunidade não oficial. Membros fundadores convidados participam de graça para sempre. Cole o link da sua própria publicação e os membros comentam nela; você comenta nas deles, e todos ganham mais alcance.',
        hi: 'गैर-आधिकारिक समुदाय। आमंत्रित संस्थापक सदस्यों के लिए हमेशा मुफ़्त। अपनी पोस्ट का लिंक डालें, सदस्य उस पर टिप्पणी करेंगे; आप भी उनकी पोस्ट पर टिप्पणी करें और एक-दूसरे की पहुँच बढ़ाएँ।',
        ar: 'مجتمع غير رسمي. العضوية مجانية إلى الأبد للأعضاء المؤسسين المدعوين. الصق رابط منشورك أنت فيعلّق عليه الأعضاء، وتعلّق أنت على منشوراتهم، فترفعون شعبية بعضكم بعضًا.'
    },
    [RULES_TITLE]: {
        en: 'Muse Co-op Circle | Rules',
        'zh-CN': 'Muse 共好圈｜规章',
        ja: 'Muse 共好サークル｜ルール',
        ko: 'Muse 共好圈｜규칙',
        th: 'Muse 共好圈｜กฎระเบียบ',
        vi: 'Muse 共好圈｜Quy tắc',
        id: 'Muse 共好圈｜Peraturan',
        ms: 'Muse 共好圈｜Peraturan',
        es: 'Muse 共好圈｜Reglamento',
        fr: 'Muse 共好圈｜Règlement',
        de: 'Muse 共好圈｜Regeln',
        pt: 'Muse 共好圈｜Regras',
        hi: 'Muse 共好圈｜नियम',
        ar: 'Muse 共好圈｜القواعد'
    }
};
