/* 公開版 Agent 動態的字（Hank 2026-12-15）。每個字一列，欄位順序同 LOCALES；同一份也在 /shared/i18n.js（測試確認兩邊一樣）。
   事件句型只放名稱和數字：{who}、{to} 是代號（總指揮、Dot、Muse N、平台、工具），{n}、{m} 是數字。 */
(function (root) {
  'use strict';
  const LOCALES = ['zh-TW', 'en', 'zh-CN', 'ja', 'ko', 'th', 'vi', 'id', 'fr', 'es', 'de', 'ms', 'hi', 'ar'];
  const rows = {
    entry: ['Agent 動態', 'Agent activity', 'Agent 动态', 'エージェントの動き', '에이전트 현황', 'ความเคลื่อนไหวของเอเจนต์', 'Hoạt động của agent', 'Aktivitas agen', 'Activité des agents', 'Actividad de los agentes', 'Agenten-Aktivität', 'Aktiviti ejen', 'एजेंट गतिविधि', 'نشاط الوكلاء'],
    back: ['返回作品集', 'Back to portfolio', '返回作品集', '作品集へ戻る', '포트폴리오로 돌아가기', 'กลับไปที่ผลงาน', 'Về trang tác phẩm', 'Kembali ke portofolio', 'Retour au portfolio', 'Volver al portafolio', 'Zurück zum Portfolio', 'Kembali ke portfolio', 'पोर्टफोलियो पर लौटें', 'العودة إلى المعرض'],
    language: ['語言', 'Language', '语言', '言語', '언어', 'ภาษา', 'Ngôn ngữ', 'Bahasa', 'Langue', 'Idioma', 'Sprache', 'Bahasa', 'भाषा', 'اللغة'],
    kicker: ['AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION', 'AGENT CONSTELLATION'],
    intro: [
      '我用一群 AI agent 經營自己的產品：總指揮派工和核對，Dot 寫程式，Muse 們在各個平台上架二手商品，工具在旁邊幫忙核對。這張圖每分鐘更新一次。',
      'A team of AI agents runs my products: the commander assigns and checks work, Dot writes code, the Muses list second-hand items on each platform, and tools help check the results. The map refreshes every minute.',
      '我用一群 AI agent 经营自己的产品：总指挥派工和核对，Dot 写程序，Muse 们在各个平台上架二手商品，工具在旁边帮忙核对。这张图每分钟更新一次。',
      'AI エージェントのチームが私のプロダクトを運営しています。総指揮が仕事を割り振って確認し、Dot がコードを書き、Muse たちが各プラットフォームに中古品を出品し、ツールが確認を手伝います。この図は 1 分ごとに更新されます。',
      'AI 에이전트 팀이 제 제품을 운영합니다. 총지휘가 작업을 배정하고 확인하며, Dot이 코드를 쓰고, Muse들이 각 플랫폼에 중고 상품을 올리고, 도구가 확인을 돕습니다. 이 지도는 1분마다 갱신됩니다.',
      'ทีมเอเจนต์ AI ช่วยดูแลผลิตภัณฑ์ของผม: ผู้บัญชาการมอบหมายและตรวจงาน Dot เขียนโค้ด เหล่า Muse ลงขายสินค้ามือสองในแต่ละแพลตฟอร์ม และเครื่องมือช่วยตรวจผล แผนภาพนี้อัปเดตทุกนาที',
      'Một nhóm agent AI vận hành các sản phẩm của tôi: chỉ huy giao và kiểm tra việc, Dot viết mã, các Muse đăng bán đồ cũ trên từng nền tảng, và công cụ giúp kiểm tra kết quả. Bản đồ cập nhật mỗi phút.',
      'Tim agen AI menjalankan produk saya: komandan membagi dan memeriksa pekerjaan, Dot menulis kode, para Muse memasang barang bekas di tiap platform, dan alat bantu memeriksa hasilnya. Peta ini diperbarui setiap menit.',
      'Une équipe d’agents IA fait tourner mes produits : le commandant répartit et vérifie le travail, Dot écrit le code, les Muses publient des articles d’occasion sur chaque plateforme et des outils aident à vérifier. La carte se met à jour chaque minute.',
      'Un equipo de agentes de IA hace funcionar mis productos: el comandante reparte y revisa el trabajo, Dot escribe código, las Muses publican artículos de segunda mano en cada plataforma y las herramientas ayudan a revisar. El mapa se actualiza cada minuto.',
      'Ein Team aus KI-Agenten betreibt meine Produkte: Die Leitung verteilt und prüft die Arbeit, Dot schreibt Code, die Muses stellen Gebrauchtwaren auf jeder Plattform ein, und Werkzeuge helfen beim Prüfen. Die Karte wird jede Minute aktualisiert.',
      'Satu pasukan ejen AI menjalankan produk saya: komander mengagih dan menyemak kerja, Dot menulis kod, para Muse menyenaraikan barangan terpakai di setiap platform, dan alat membantu menyemak hasil. Peta ini dikemas kini setiap minit.',
      'AI एजेंटों की एक टीम मेरे प्रोडक्ट चलाती है: कमांडर काम बाँटता और जाँचता है, Dot कोड लिखता है, Muse हर प्लेटफ़ॉर्म पर पुराना सामान लिस्ट करते हैं, और टूल जाँच में मदद करते हैं। यह नक्शा हर मिनट अपडेट होता है।',
      'يدير فريق من وكلاء الذكاء الاصطناعي منتجاتي: القائد يوزّع العمل ويراجعه، وDot يكتب الشيفرة، وتعرض الـ Muse السلع المستعملة على كل منصة، وتساعد الأدوات في المراجعة. تتحدّث الخريطة كل دقيقة.'],
    map_title: ['現在誰在做什麼', 'Who is doing what right now', '现在谁在做什么', '今、誰が何をしているか', '지금 누가 무엇을 하고 있나', 'ตอนนี้ใครกำลังทำอะไร', 'Ai đang làm gì lúc này', 'Siapa sedang mengerjakan apa', 'Qui fait quoi en ce moment', 'Quién hace qué ahora mismo', 'Wer gerade was macht', 'Siapa sedang buat apa sekarang', 'अभी कौन क्या कर रहा है', 'من يفعل ماذا الآن'],
    map_list: ['星圖上的成員', 'Members on the map', '星图上的成员', '図に載っているメンバー', '지도에 있는 구성원', 'สมาชิกบนแผนภาพ', 'Thành viên trên bản đồ', 'Anggota di peta', 'Membres sur la carte', 'Miembros en el mapa', 'Mitglieder auf der Karte', 'Ahli pada peta', 'नक्शे पर सदस्य', 'الأعضاء على الخريطة'],
    feed_title: ['最近動態', 'Latest activity', '最近动态', '最近の動き', '최근 활동', 'ความเคลื่อนไหวล่าสุด', 'Hoạt động gần đây', 'Aktivitas terbaru', 'Activité récente', 'Actividad reciente', 'Neueste Aktivität', 'Aktiviti terkini', 'हाल की गतिविधि', 'آخر النشاطات'],
    loading: ['讀取中…', 'Loading…', '读取中…', '読み込み中…', '불러오는 중…', 'กำลังโหลด…', 'Đang tải…', 'Memuat…', 'Chargement…', 'Cargando…', 'Wird geladen…', 'Memuatkan…', 'लोड हो रहा है…', 'جارٍ التحميل…'],
    error: ['暫時讀不到，一分鐘後會自動再讀一次', 'Could not load just now; it will try again in a minute.', '暂时读不到，一分钟后会自动再读一次', '今は読み込めませんでした。1 分後に自動で再読み込みします。', '지금은 불러올 수 없습니다. 1분 뒤 자동으로 다시 시도합니다.', 'ตอนนี้โหลดไม่ได้ จะลองใหม่อัตโนมัติในอีกหนึ่งนาที', 'Tạm thời chưa tải được, sẽ tự thử lại sau một phút.', 'Belum bisa dimuat; akan dicoba lagi otomatis dalam satu menit.', 'Chargement impossible pour le moment ; nouvel essai automatique dans une minute.', 'No se pudo cargar ahora; se volverá a intentar en un minuto.', 'Gerade nicht ladbar; in einer Minute wird es automatisch erneut versucht.', 'Tidak dapat dimuatkan buat masa ini; akan dicuba semula secara automatik dalam seminit.', 'अभी लोड नहीं हो सका; एक मिनट बाद अपने-आप फिर कोशिश होगी।', 'تعذّر التحميل الآن، وستتم المحاولة تلقائيًا بعد دقيقة.'],
    empty: ['還沒有 Agent 動態', 'No agent activity yet', '还没有 Agent 动态', 'まだエージェントの動きはありません', '아직 에이전트 활동이 없습니다', 'ยังไม่มีความเคลื่อนไหวของเอเจนต์', 'Chưa có hoạt động của agent', 'Belum ada aktivitas agen', 'Pas encore d’activité des agents', 'Todavía no hay actividad de los agentes', 'Noch keine Agenten-Aktivität', 'Belum ada aktiviti ejen', 'अभी कोई एजेंट गतिविधि नहीं', 'لا يوجد نشاط للوكلاء بعد'],
    feed_empty: ['最近沒有新的動態', 'Nothing new lately', '最近没有新的动态', '最近の新しい動きはありません', '최근 새 활동이 없습니다', 'ช่วงนี้ยังไม่มีอะไรใหม่', 'Gần đây chưa có gì mới', 'Belum ada yang baru', 'Rien de nouveau récemment', 'Nada nuevo últimamente', 'Zuletzt nichts Neues', 'Tiada yang baharu kebelakangan ini', 'हाल में कुछ नया नहीं', 'لا جديد مؤخرًا'],
    asof: ['資料時間 {time}', 'Data as of {time}', '数据时间 {time}', 'データ時刻 {time}', '데이터 기준 {time}', 'ข้อมูล ณ {time}', 'Dữ liệu lúc {time}', 'Data per {time}', 'Données de {time}', 'Datos de {time}', 'Stand {time}', 'Data pada {time}', 'डेटा {time} का', 'البيانات حتى {time}'],
    ago_now: ['剛剛', 'just now', '刚刚', 'たった今', '방금', 'เมื่อสักครู่', 'vừa xong', 'baru saja', 'à l’instant', 'ahora mismo', 'gerade eben', 'baru sahaja', 'अभी-अभी', 'الآن'],
    ago_min: ['{n} 分鐘前', '{n} min ago', '{n} 分钟前', '{n} 分前', '{n}분 전', '{n} นาทีที่แล้ว', '{n} phút trước', '{n} menit lalu', 'il y a {n} min', 'hace {n} min', 'vor {n} Min.', '{n} minit lalu', '{n} मिनट पहले', 'قبل {n} دقيقة'],
    ago_hour: ['{n} 小時前', '{n} h ago', '{n} 小时前', '{n} 時間前', '{n}시간 전', '{n} ชั่วโมงที่แล้ว', '{n} giờ trước', '{n} jam lalu', 'il y a {n} h', 'hace {n} h', 'vor {n} Std.', '{n} jam lalu', '{n} घंटे पहले', 'قبل {n} ساعة'],
    commander_sub: ['{n} 個工作中', '{n} working', '{n} 个工作中', '{n} 件作業中', '{n}명 작업 중', 'ทำงานอยู่ {n}', '{n} đang làm', '{n} bekerja', '{n} au travail', '{n} trabajando', '{n} aktiv', '{n} sedang bekerja', '{n} काम पर', '{n} يعمل'],
    per_hour: ['{n}/時', '{n}/h', '{n}/时', '{n}/時', '{n}/시간', '{n}/ชม.', '{n}/giờ', '{n}/jam', '{n}/h', '{n}/h', '{n}/Std.', '{n}/jam', '{n}/घंटा', '{n}/ساعة'],
    legend_flow: ['光條流速＝每小時往來次數', 'Flow speed = exchanges per hour', '光条流速＝每小时往来次数', '光の流れの速さ＝1 時間あたりのやり取り回数', '빛줄기 속도 = 시간당 주고받은 횟수', 'ความเร็วแสง = จำนวนครั้งที่ติดต่อต่อชั่วโมง', 'Tốc độ dòng sáng = số lần trao đổi mỗi giờ', 'Kecepatan aliran = interaksi per jam', 'Vitesse du flux = échanges par heure', 'Velocidad del flujo = intercambios por hora', 'Flussgeschwindigkeit = Austausch pro Stunde', 'Kelajuan aliran = interaksi sejam', 'प्रवाह की गति = प्रति घंटे आदान-प्रदान', 'سرعة التدفق = عدد التبادلات في الساعة'],
    privacy: [
      '這一頁只公開代號、狀態和次數；不含任何對話、帳號、任務內容或用量。',
      'This page shows only code names, states and counts; no conversations, accounts, task content or usage.',
      '这一页只公开代号、状态和次数；不含任何对话、账号、任务内容或用量。',
      'このページで公開しているのはコード名・状態・回数だけです。会話、アカウント、タスクの内容、使用量は含みません。',
      '이 페이지는 코드명, 상태, 횟수만 공개합니다. 대화, 계정, 작업 내용, 사용량은 포함하지 않습니다.',
      'หน้านี้แสดงเพียงชื่อรหัส สถานะ และจำนวนครั้ง ไม่มีบทสนทนา บัญชี เนื้อหางาน หรือปริมาณการใช้',
      'Trang này chỉ công khai bí danh, trạng thái và số lần; không có hội thoại, tài khoản, nội dung công việc hay mức sử dụng.',
      'Halaman ini hanya menampilkan nama kode, status, dan jumlah; tanpa percakapan, akun, isi tugas, atau pemakaian.',
      'Cette page ne montre que des noms de code, des états et des nombres : aucune conversation, aucun compte, aucun contenu de tâche ni consommation.',
      'Esta página solo muestra nombres en clave, estados y recuentos; sin conversaciones, cuentas, contenido de tareas ni uso.',
      'Diese Seite zeigt nur Codenamen, Zustände und Zahlen – keine Gespräche, Konten, Aufgabeninhalte oder Nutzung.',
      'Halaman ini hanya memaparkan nama kod, status dan bilangan; tiada perbualan, akaun, kandungan tugasan atau penggunaan.',
      'यह पेज सिर्फ़ कोड नाम, स्थिति और गिनती दिखाता है; कोई बातचीत, अकाउंट, काम की सामग्री या उपयोग नहीं।',
      'تعرض هذه الصفحة الأسماء الرمزية والحالات والأعداد فقط؛ دون محادثات أو حسابات أو محتوى مهام أو استهلاك.'],
    st_working: ['工作中', 'Working', '工作中', '作業中', '작업 중', 'กำลังทำงาน', 'Đang làm', 'Bekerja', 'Au travail', 'Trabajando', 'Aktiv', 'Sedang bekerja', 'काम पर', 'يعمل'],
    st_idle: ['待命', 'Idle', '待命', '待機', '대기', 'ว่าง', 'Chờ việc', 'Siaga', 'En attente', 'En espera', 'Bereit', 'Sedia', 'खाली', 'متاح'],
    st_waiting: ['等核准', 'Awaiting approval', '等核准', '承認待ち', '승인 대기', 'รออนุมัติ', 'Chờ duyệt', 'Menunggu persetujuan', 'En attente d’accord', 'Esperando aprobación', 'Wartet auf Freigabe', 'Menunggu kelulusan', 'मंज़ूरी का इंतज़ार', 'بانتظار الموافقة'],
    st_stuck: ['卡住', 'Stuck', '卡住', '停滞', '막힘', 'ติดขัด', 'Bị kẹt', 'Tersendat', 'Bloqué', 'Atascado', 'Hängt', 'Tersekat', 'अटका', 'متعثر'],
    st_offline: ['離線', 'Offline', '离线', 'オフライン', '오프라인', 'ออฟไลน์', 'Ngoại tuyến', 'Luring', 'Hors ligne', 'Desconectado', 'Offline', 'Luar talian', 'ऑफ़लाइन', 'غير متصل'],
    st_standby: ['備用待命', 'On standby', '备用待命', '予備待機', '예비 대기', 'สำรอง', 'Dự phòng', 'Cadangan', 'En réserve', 'De reserva', 'In Reserve', 'Simpanan', 'स्टैंडबाय', 'احتياطي'],
    st_resting: ['休息中', 'Resting', '休息中', '休憩中', '휴식 중', 'พักอยู่', 'Đang nghỉ', 'Beristirahat', 'Au repos', 'Descansando', 'Pause', 'Berehat', 'आराम में', 'في استراحة'],
    st_ok: ['正常', 'Normal', '正常', '正常', '정상', 'ปกติ', 'Bình thường', 'Normal', 'Normal', 'Normal', 'Normal', 'Normal', 'सामान्य', 'طبيعي'],
    st_warn: ['要留意', 'Needs attention', '要留意', '要注意', '주의', 'ควรระวัง', 'Cần chú ý', 'Perlu perhatian', 'À surveiller', 'Requiere atención', 'Beachten', 'Perlu perhatian', 'ध्यान दें', 'يحتاج انتباهًا'],
    st_crit: ['異常', 'Problem', '异常', '異常', '이상', 'ผิดปกติ', 'Bất thường', 'Bermasalah', 'Anomalie', 'Anomalía', 'Störung', 'Bermasalah', 'गड़बड़', 'خلل'],
    st_unknown: ['讀不到', 'Unknown', '读不到', '不明', '알 수 없음', 'ไม่ทราบ', 'Không rõ', 'Tidak diketahui', 'Inconnu', 'Desconocido', 'Unbekannt', 'Tidak diketahui', 'अज्ञात', 'غير معروف'],
    name_commander: ['總指揮', 'Commander', '总指挥', '総指揮', '총지휘', 'ผู้บัญชาการ', 'Chỉ huy', 'Komandan', 'Commandant', 'Comandante', 'Leitung', 'Komander', 'कमांडर', 'القائد'],
    name_agent: ['Agent', 'Agent', 'Agent', 'エージェント', '에이전트', 'เอเจนต์', 'Agent', 'Agen', 'Agent', 'Agente', 'Agent', 'Ejen', 'एजेंट', 'وكيل'],
    name_platform: ['上架平台', 'Listing platform', '上架平台', '出品先', '등록 플랫폼', 'แพลตฟอร์มลงขาย', 'Nền tảng đăng bán', 'Platform jualan', 'Plateforme de vente', 'Plataforma de venta', 'Verkaufsplattform', 'Platform jualan', 'लिस्टिंग प्लेटफ़ॉर्म', 'منصة عرض'],
    name_tool: ['工具', 'Tool', '工具', 'ツール', '도구', 'เครื่องมือ', 'Công cụ', 'Alat', 'Outil', 'Herramienta', 'Werkzeug', 'Alat', 'टूल', 'أداة'],
    name_tool_console: ['工作總站', 'Work console', '工作总站', '作業コンソール', '작업 콘솔', 'คอนโซลงาน', 'Bảng điều phối', 'Konsol kerja', 'Console de travail', 'Consola de trabajo', 'Arbeitskonsole', 'Konsol kerja', 'वर्क कंसोल', 'لوحة العمل'],
    name_tool_verifier: ['上架核對', 'Listing check', '上架核对', '出品チェック', '등록 확인', 'ตรวจรายการขาย', 'Kiểm tra đăng bán', 'Pemeriksa listing', 'Contrôle des annonces', 'Verificación de anuncios', 'Angebotsprüfung', 'Semakan senarai', 'लिस्टिंग जाँच', 'تدقيق العروض'],
    name_ruten: ['露天', 'Ruten', '露天', '露天', '루텐', 'Ruten', 'Ruten', 'Ruten', 'Ruten', 'Ruten', 'Ruten', 'Ruten', 'Ruten', 'Ruten'],
    name_shopee: ['蝦皮', 'Shopee', '虾皮', 'Shopee', 'Shopee', 'Shopee', 'Shopee', 'Shopee', 'Shopee', 'Shopee', 'Shopee', 'Shopee', 'Shopee', 'Shopee'],
    name_carousell: ['旋轉拍賣', 'Carousell', '旋转拍卖', 'Carousell', 'Carousell', 'Carousell', 'Carousell', 'Carousell', 'Carousell', 'Carousell', 'Carousell', 'Carousell', 'Carousell', 'Carousell'],
    ev_listed: ['{who}在{to}上架了{n}件', '{who} listed {n} item(s) on {to}', '{who}在{to}上架了{n}件', '{who}が{to}に{n}件出品', '{who}: {to}에 {n}건 등록', '{who} ลงขาย {n} รายการบน {to}', '{who} đã đăng {n} món lên {to}', '{who} memasang {n} barang di {to}', '{who} a publié {n} article(s) sur {to}', '{who} publicó {n} artículo(s) en {to}', '{who} hat {n} Angebot(e) auf {to} eingestellt', '{who} menyenaraikan {n} barang di {to}', '{who} ने {to} पर {n} आइटम लिस्ट किए', '{who}: نُشر {n} عنصرًا على {to}'],
    ev_listed_plain: ['{to}上架了{n}件', '{n} item(s) listed on {to}', '{to}上架了{n}件', '{to}に{n}件出品', '{to}에 {n}건 등록', 'ลงขาย {n} รายการบน {to}', 'Đã đăng {n} món lên {to}', '{n} barang dipasang di {to}', '{n} article(s) publié(s) sur {to}', '{n} artículo(s) publicado(s) en {to}', '{n} Angebot(e) auf {to} eingestellt', '{n} barang disenaraikan di {to}', '{to} पर {n} आइटम लिस्ट हुए', 'نُشر {n} عنصرًا على {to}'],
    ev_skipped: ['{to}這輪跳過', '{to} skipped this round', '{to}这轮跳过', '{to}は今回スキップ', '{to} 이번 회차 건너뜀', '{to} ข้ามรอบนี้', '{to} bỏ qua lượt này', '{to} melewati putaran ini', '{to} : tour sauté', '{to} se saltó esta ronda', '{to}: diese Runde ausgelassen', '{to} melangkau pusingan ini', '{to} ने यह राउंड छोड़ा', 'تخطّت {to} هذه الجولة'],
    ev_verified: ['{who}檢查了{n}件，全部通過', '{who} checked {n} item(s), all passed', '{who}检查了{n}件，全部通过', '{who}が{n}件を確認、すべて合格', '{who}: {n}건 확인, 모두 통과', '{who} ตรวจ {n} รายการ ผ่านทั้งหมด', '{who} đã kiểm tra {n} món, tất cả đạt', '{who} memeriksa {n} barang, semua lolos', '{who} a vérifié {n} article(s), tous conformes', '{who} revisó {n} artículo(s), todos correctos', '{who} hat {n} Angebot(e) geprüft, alle in Ordnung', '{who} menyemak {n} barang, semuanya lulus', '{who} ने {n} आइटम जाँचे, सभी सही', 'فحص {who} {n} عنصرًا، وكلها سليمة'],
    ev_failed: ['{who}檢查了{n}件，{m}件待複查', '{who} checked {n} item(s), {m} to review', '{who}检查了{n}件，{m}件待复查', '{who}が{n}件を確認、{m}件は再確認待ち', '{who}: {n}건 확인, {m}건 재검토 필요', '{who} ตรวจ {n} รายการ รอตรวจซ้ำ {m}', '{who} đã kiểm tra {n} món, {m} món cần xem lại', '{who} memeriksa {n} barang, {m} perlu ditinjau', '{who} a vérifié {n} article(s), {m} à revoir', '{who} revisó {n} artículo(s), {m} por revisar', '{who} hat {n} Angebot(e) geprüft, {m} zur Nachprüfung', '{who} menyemak {n} barang, {m} perlu disemak semula', '{who} ने {n} आइटम जाँचे, {m} दोबारा देखने हैं', 'فحص {who} {n} عنصرًا، و{m} بحاجة إلى مراجعة'],
    ev_merged: ['{who}合併了{n}個 PR', '{who} merged {n} PR', '{who}合并了{n}个 PR', '{who}が PR を{n}件マージ', '{who}: PR {n}건 병합', '{who} รวม PR {n} รายการ', '{who} đã gộp {n} PR', '{who} menggabungkan {n} PR', '{who} a fusionné {n} PR', '{who} fusionó {n} PR', '{who} hat {n} PR zusammengeführt', '{who} menggabungkan {n} PR', '{who} ने {n} PR मर्ज किया', '{who}: دمج {n} PR'],
    ev_dispatch: ['{who}派工給{to}', '{who} assigned work to {to}', '{who}派工给{to}', '{who}が{to}に仕事を割り当て', '{who} → {to} 작업 배정', '{who} มอบงานให้ {to}', '{who} giao việc cho {to}', '{who} memberi tugas ke {to}', '{who} a confié une tâche à {to}', '{who} asignó trabajo a {to}', '{who} hat {to} eine Aufgabe gegeben', '{who} memberi tugasan kepada {to}', '{who} ने {to} को काम सौंपा', 'أسند {who} عملًا إلى {to}'],
    ev_done: ['{who}回報完成', '{who} reported done', '{who}回报完成', '{who}が完了を報告', '{who}: 완료 보고', '{who} รายงานว่าเสร็จแล้ว', '{who} báo đã xong', '{who} melapor selesai', '{who} a signalé avoir terminé', '{who} informó que terminó', '{who} meldet: erledigt', '{who} melaporkan selesai', '{who} ने काम पूरा होने की सूचना दी', 'أبلغ {who} بالانتهاء'],
    ev_stuck: ['{who}回報卡住', '{who} reported being stuck', '{who}回报卡住', '{who}が停滞を報告', '{who}: 막힘 보고', '{who} รายงานว่าติดขัด', '{who} báo bị kẹt', '{who} melapor tersendat', '{who} a signalé un blocage', '{who} informó que está atascado', '{who} meldet: hängt fest', '{who} melaporkan tersekat', '{who} ने अटकने की सूचना दी', 'أبلغ {who} بأنه متعثر'],
    ev_ack: ['{who}收到派工', '{who} acknowledged a task', '{who}收到派工', '{who}が仕事を受領', '{who}: 작업 수신', '{who} รับงานแล้ว', '{who} đã nhận việc', '{who} menerima tugas', '{who} a reçu une tâche', '{who} recibió una tarea', '{who} hat eine Aufgabe erhalten', '{who} menerima tugasan', '{who} को काम मिला', 'استلم {who} مهمة'],
    ev_joined: ['{who}開始入職', '{who} started onboarding', '{who}开始入职', '{who}の受け入れを開始', '{who} 온보딩 시작', '{who} เริ่มเข้าทีม', '{who} bắt đầu nhập đội', '{who} mulai bergabung', '{who} commence son intégration', '{who} comenzó su incorporación', '{who} beginnt das Onboarding', '{who} mula menyertai pasukan', '{who} की ऑनबोर्डिंग शुरू', 'بدأ انضمام {who}'],
    ev_repaired: ['{who}的分頁已自動修復', '{who}’s tab was repaired automatically', '{who}的标签页已自动修复', '{who}のタブを自動で修復', '{who} 탭 자동 복구', 'แท็บของ {who} ซ่อมอัตโนมัติแล้ว', 'Tab của {who} đã được tự sửa', 'Tab {who} diperbaiki otomatis', 'L’onglet de {who} a été réparé automatiquement', 'La pestaña de {who} se reparó automáticamente', 'Tab von {who} automatisch repariert', 'Tab {who} dibaiki secara automatik', '{who} का टैब अपने-आप ठीक हुआ', 'أُصلح تبويب {who} تلقائيًا']
  };
  const dictionaries = Object.fromEntries(LOCALES.map((locale, i) => [locale, Object.fromEntries(Object.entries(rows).map(([key, values]) => ['agents_public_' + key, values[i]]))]));
  let locale = 'zh-TW';
  function t(key, vars) {
    const raw = dictionaries[locale][key] || dictionaries.en[key] || key;
    return vars ? raw.replace(/\{(\w+)\}/g, (all, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : all)) : raw;
  }
  // 中文句子裡，中文和英文字母、數字之間空一格（「Muse 5 在露天上架了 10 件」）
  const spaced = s => s.replace(/([㐀-鿿])(?=[A-Za-z0-9])/g, '$1 ').replace(/([A-Za-z0-9])(?=[㐀-鿿])/g, '$1 ');
  function sentence(key, vars) { const s = t(key, vars); return locale === 'zh-TW' || locale === 'zh-CN' ? spaced(s) : s; }
  function apply(target) {
    const doc = root.document;
    (target || doc).querySelectorAll('[data-i18n]').forEach(node => { node.textContent = t(node.getAttribute('data-i18n')); });
    doc.documentElement.lang = locale === 'zh-TW' ? 'zh-Hant' : locale === 'zh-CN' ? 'zh-Hans' : locale;
    doc.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
    doc.title = t('agents_public_entry') + '｜AiHankApps';
  }
  function setLocale(value) { if (dictionaries[value]) locale = value; return locale; }
  root.AgentsI18n = { LOCALES, dictionaries, t, sentence, spaced, apply, setLocale, get locale() { return locale; } };
})(window);
