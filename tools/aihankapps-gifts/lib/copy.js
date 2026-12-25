'use strict';

// Initial announcement and mail copy are composed when drafted and frozen at approval.
// Later display-only lifecycle copy uses the approved dates without editing that campaign
// or its mail (the Typeforge mailbox rejects re-delivery with different mail text).
const { formatTaipei, formatTaipeiDate } = require('./time');

// The 15 languages of the portfolio (coop-leaderboard/coop-i18n.js calls zh-TW "zh-Hant").
const LOCALES = ['zh-TW', 'zh-CN', 'en', 'ja', 'ko', 'th', 'vi', 'id', 'ms', 'es', 'fr', 'de', 'pt', 'hi', 'ar'];

// Holiday names in these languages carry their article ("el Día del Soltero") because the
// preposition in front of them contracts with it.
const ofEs = holiday => `de ${holiday}`.replace(/^de el /, 'del ');
const ofFr = holiday => `de ${holiday}`.replace(/^de le /, 'du ').replace(/^de (?=[AEIOUYHÉ])/, 'd’');
const ofPt = holiday => `de ${holiday}`.replace(/^de ([oa]) /, 'd$1 ');
const forDe = holiday => `zu ${holiday}`.replace(/^zu (?:das|der) /, 'zum ').replace(/^zu die /, 'zur ');

// Thousands separators. Listed here instead of asking Intl, whose answer changes between Node
// versions and would make the generated files look stale.
const GROUPING = { vi: '.', id: '.', es: '.', de: '.', pt: '.', fr: '\u00a0' };

const TEXT = {
  'zh-TW': {
    title: holiday => `${holiday}禮包`,
    intro: holiday => `${holiday}禮包會寄進遊戲內信箱，打開信箱就能領取。`,
    game: (name, contents) => `《${name}》：${contents}。`,
    value: twd => `商品標價換算約 NT$${twd}，非現金價值。`,
    eligibility: (from, to) => `${from} 至 ${to}（台北時間）之間已有帳號或新加入的玩家，每帳號一封；新帳號通常在加入後一天內收到。`,
    starts: at => `開始寄送：${at}（台北時間）。`,
    deadline: at => `領取截止：${at}（台北時間），到期後無法領取。`,
    pending: '寄送數量核對後會更新在這裡。',
    eligibilityEnded: at => `公告收件帳號資格期已於 ${at}（台北時間）截止，之後新加入或首次建立收件帳號不在本次公告資格期內。`,
    stillClaimable: '截止前已符合資格者的權益與已寄出的信件不變；已收到的禮包仍可在領取期限前於遊戲內信箱領取。',
    receipt: (name, count, at) => `《${name}》已寄出 ${count} 封（${at} 核對）；這是寄送數，不代表領取數。`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `共寄出 ${count} 封`,
    joiner: '、',
    gap: ''
  },
  'zh-CN': {
    title: holiday => `${holiday}礼包`,
    intro: holiday => `${holiday}礼包会寄进游戏内信箱，打开信箱就能领取。`,
    game: (name, contents) => `《${name}》：${contents}。`,
    value: twd => `商品标价换算约 NT$${twd}，非现金价值。`,
    eligibility: (from, to) => `${from} 至 ${to}（台北时间）之间已有账号或新加入的玩家，每账号一封；新账号通常在加入后一天内收到。`,
    starts: at => `开始寄送：${at}（台北时间）。`,
    deadline: at => `领取截止：${at}（台北时间），到期后无法领取。`,
    pending: '寄送数量核对后会更新在这里。',
    eligibilityEnded: at => `公告收件账号资格期已于 ${at}（台北时间）截止，之后新加入或首次建立收件账号不在本次公告资格期内。`,
    stillClaimable: '截止前已符合资格者的权益与已寄出的信件不变；已收到的礼包仍可在领取期限前于游戏内信箱领取。',
    receipt: (name, count, at) => `《${name}》已寄出 ${count} 封（${at} 核对）；这是寄送数，不代表领取数。`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `共寄出 ${count} 封`,
    joiner: '、',
    gap: ''
  },
  en: {
    title: holiday => `${holiday} gift`,
    intro: holiday => `The ${holiday} gift is delivered to your in-game mailbox. Open the mailbox to claim it.`,
    game: (name, contents) => `${name}: ${contents}.`,
    value: twd => `Approximate listed item value: NT$${twd}. No cash value.`,
    eligibility: (from, to) => `Every account that exists or joins between ${from} and ${to} (Taipei time) receives one mail. New accounts usually receive it within a day of joining.`,
    starts: at => `Delivery starts ${at} (Taipei time).`,
    deadline: at => `Claim by ${at} (Taipei time). Unclaimed gifts expire after that.`,
    pending: 'The delivery count will appear here once it has been verified.',
    eligibilityEnded: at => `The announced recipient eligibility window closed at ${at} (Taipei time). Accounts joining or first setting up a mailbox after this cutoff are outside that window.`,
    stillClaimable: 'Eligibility established before the cutoff and mail already sent remain unchanged. Gifts already received can still be claimed from the in-game mailbox before the claim deadline.',
    receipt: (name, count, at) => `${name}: ${count} mails delivered (verified ${at}). This is a delivery count, not a claim count.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `${count} mails delivered`,
    joiner: ', ',
    gap: ' '
  },
  ja: {
    title: holiday => `${holiday}ギフト`,
    intro: holiday => `${holiday}ギフトをゲーム内メールにお届けします。メールを開いて受け取ってください。`,
    game: (name, contents) => `「${name}」：${contents}。`,
    value: twd => `商品表示価格換算で約NT$${twd}。現金価値はありません。`,
    eligibility: (from, to) => `${from}から${to}（台北時間）までに存在する、または新しく参加したアカウントに1通ずつ配布します。新規アカウントには通常、参加から1日以内に届きます。`,
    starts: at => `配布開始：${at}（台北時間）。`,
    deadline: at => `受取期限：${at}（台北時間）。期限後は受け取れません。`,
    pending: '配布数は確認後にここへ掲載します。',
    eligibilityEnded: at => `告知された受取アカウントの対象期間は${at}（台北時間）に終了しました。それ以降に参加、または初めて受取用アカウントを作成した場合は対象期間外です。`,
    stillClaimable: '期限前に成立した対象資格と配布済みメールは変わりません。届いているギフトは、受取期限までゲーム内メールから受け取れます。',
    receipt: (name, count, at) => `「${name}」：${count}通を配布済み（${at}確認）。受取数ではなく配布数です。`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `配布数 ${count}通`,
    joiner: '、',
    gap: ''
  },
  ko: {
    title: holiday => `${holiday} 선물`,
    intro: holiday => `${holiday} 선물이 게임 내 우편함으로 발송됩니다. 우편함을 열어 받으세요.`,
    game: (name, contents) => `「${name}」: ${contents}.`,
    value: twd => `표시 상품 가격 기준 약 NT$${twd}. 현금 가치가 아닙니다.`,
    eligibility: (from, to) => `${from}부터 ${to}(타이베이 시간)까지 이미 있거나 새로 가입한 계정에 우편 1통씩 발송됩니다. 신규 계정은 보통 가입 후 하루 안에 받습니다.`,
    starts: at => `발송 시작: ${at}(타이베이 시간).`,
    deadline: at => `수령 마감: ${at}(타이베이 시간). 마감 후에는 받을 수 없습니다.`,
    pending: '발송 수는 확인 후 여기에 표시됩니다.',
    eligibilityEnded: at => `공지된 수령 계정 자격 기간은 ${at}(타이베이 시간)에 종료되었습니다. 이후 가입하거나 수령 계정을 처음 만든 경우는 해당 기간에 포함되지 않습니다.`,
    stillClaimable: '마감 전에 충족한 자격과 이미 발송된 우편은 그대로 유지됩니다. 이미 받은 선물은 수령 기한 전까지 게임 내 우편함에서 받을 수 있습니다.',
    receipt: (name, count, at) => `「${name}」: 우편 ${count}통 발송 완료(${at} 확인). 수령 수가 아닌 발송 수입니다.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `우편 ${count}통 발송`,
    joiner: ', ',
    gap: ' '
  },
  th: {
    title: holiday => `ของขวัญ${holiday}`,
    intro: holiday => `ของขวัญ${holiday}จะส่งไปที่กล่องจดหมายในเกม เปิดกล่องจดหมายแล้วรับได้เลย`,
    game: (name, contents) => `${name}: ${contents}`,
    eligibility: (from, to) => `ทุกบัญชีที่มีอยู่แล้วหรือเข้าร่วมใหม่ระหว่าง ${from} ถึง ${to} (เวลาไทเป) จะได้รับจดหมายบัญชีละ 1 ฉบับ บัญชีใหม่มักจะได้รับภายในหนึ่งวันหลังเข้าร่วม`,
    starts: at => `เริ่มส่ง: ${at} (เวลาไทเป)`,
    deadline: at => `รับได้ถึง: ${at} (เวลาไทเป) หลังจากนั้นจะรับไม่ได้`,
    pending: 'จำนวนที่ส่งจะแสดงที่นี่หลังจากตรวจสอบแล้ว',
    eligibilityEnded: at => `ช่วงเวลามีสิทธิ์ของบัญชีผู้รับตามประกาศสิ้นสุดแล้วเมื่อ ${at} (เวลาไทเป) บัญชีที่เข้าร่วมหรือสร้างบัญชีรับของครั้งแรกหลังจากนั้นไม่อยู่ในช่วงดังกล่าว`,
    stillClaimable: 'สิทธิ์ที่ได้ก่อนสิ้นสุดช่วงเวลาและจดหมายที่ส่งไปแล้วไม่เปลี่ยนแปลง ของขวัญที่มาถึงแล้วยังรับได้จากกล่องจดหมายในเกมก่อนหมดเขตรับ',
    receipt: (name, count, at) => `${name}: ส่งแล้ว ${count} ฉบับ (ตรวจสอบเมื่อ ${at}) นี่คือจำนวนที่ส่ง ไม่ใช่จำนวนที่รับแล้ว`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `ส่งแล้ว ${count} ฉบับ`,
    joiner: ', ',
    gap: ' '
  },
  vi: {
    title: holiday => `Quà ${holiday}`,
    intro: holiday => `Quà ${holiday} sẽ được gửi vào hộp thư trong game. Mở hộp thư để nhận quà.`,
    game: (name, contents) => `${name}: ${contents}.`,
    eligibility: (from, to) => `Mỗi tài khoản đã có sẵn hoặc mới tham gia trong khoảng từ ${from} đến ${to} (giờ Đài Bắc) nhận được một thư. Tài khoản mới thường nhận được trong vòng một ngày sau khi tham gia.`,
    starts: at => `Bắt đầu gửi: ${at} (giờ Đài Bắc).`,
    deadline: at => `Hạn nhận: ${at} (giờ Đài Bắc). Quá hạn sẽ không nhận được nữa.`,
    pending: 'Số thư đã gửi sẽ hiển thị ở đây sau khi được kiểm tra.',
    eligibilityEnded: at => `Thời gian xét tài khoản nhận quà theo thông báo đã kết thúc lúc ${at} (giờ Đài Bắc). Tài khoản tham gia hoặc tạo tài khoản nhận quà lần đầu sau thời điểm này không thuộc đợt này.`,
    stillClaimable: 'Quyền nhận quà có được trước thời hạn và các thư đã gửi không thay đổi. Quà đã đến vẫn có thể nhận trong hộp thư của game trước hạn nhận.',
    receipt: (name, count, at) => `${name}: đã gửi ${count} thư (kiểm tra lúc ${at}). Đây là số thư đã gửi, không phải số quà đã nhận.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `Đã gửi ${count} thư`,
    joiner: ', ',
    gap: ' '
  },
  id: {
    title: holiday => `Hadiah ${holiday}`,
    intro: holiday => `Hadiah ${holiday} dikirim ke kotak surat dalam game. Buka kotak surat untuk mengambilnya.`,
    game: (name, contents) => `${name}: ${contents}.`,
    eligibility: (from, to) => `Setiap akun yang sudah ada atau baru bergabung antara ${from} dan ${to} (waktu Taipei) menerima satu surat. Akun baru biasanya menerimanya dalam sehari setelah bergabung.`,
    starts: at => `Mulai dikirim: ${at} (waktu Taipei).`,
    deadline: at => `Ambil paling lambat: ${at} (waktu Taipei). Setelah itu hadiah tidak dapat diambil lagi.`,
    pending: 'Jumlah surat yang dikirim akan muncul di sini setelah diperiksa.',
    eligibilityEnded: at => `Periode kelayakan akun penerima yang diumumkan telah berakhir pada ${at} (waktu Taipei). Akun yang bergabung atau pertama kali membuat akun penerima setelah itu tidak termasuk dalam periode ini.`,
    stillClaimable: 'Hak yang sudah diperoleh sebelum batas waktu dan surat yang sudah dikirim tidak berubah. Hadiah yang sudah tiba masih dapat diambil dari kotak surat dalam game sebelum batas pengambilan.',
    receipt: (name, count, at) => `${name}: ${count} surat terkirim (diperiksa ${at}). Ini jumlah yang dikirim, bukan jumlah yang sudah diambil.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `${count} surat terkirim`,
    joiner: ', ',
    gap: ' '
  },
  ms: {
    title: holiday => `Hadiah ${holiday}`,
    intro: holiday => `Hadiah ${holiday} dihantar ke peti mel dalam permainan. Buka peti mel untuk menuntutnya.`,
    game: (name, contents) => `${name}: ${contents}.`,
    eligibility: (from, to) => `Setiap akaun yang sedia ada atau baru menyertai antara ${from} hingga ${to} (waktu Taipei) menerima satu mel. Akaun baharu biasanya menerimanya dalam masa sehari selepas menyertai.`,
    starts: at => `Mula dihantar: ${at} (waktu Taipei).`,
    deadline: at => `Tuntut sebelum: ${at} (waktu Taipei). Selepas itu hadiah tidak boleh dituntut lagi.`,
    pending: 'Jumlah mel yang dihantar akan dipaparkan di sini selepas disemak.',
    eligibilityEnded: at => `Tempoh kelayakan akaun penerima yang diumumkan telah tamat pada ${at} (waktu Taipei). Akaun yang menyertai atau kali pertama mewujudkan akaun penerima selepas itu tidak termasuk dalam tempoh ini.`,
    stillClaimable: 'Kelayakan yang diperoleh sebelum tarikh tutup dan mel yang telah dihantar tidak berubah. Hadiah yang sudah tiba masih boleh dituntut daripada peti mel dalam permainan sebelum tarikh akhir tuntutan.',
    receipt: (name, count, at) => `${name}: ${count} mel telah dihantar (disemak ${at}). Ini jumlah yang dihantar, bukan jumlah yang telah dituntut.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `${count} mel telah dihantar`,
    joiner: ', ',
    gap: ' '
  },
  es: {
    title: holiday => `Regalo ${ofEs(holiday)}`,
    intro: holiday => `El regalo ${ofEs(holiday)} llega al buzón del juego. Abre el buzón para recogerlo.`,
    game: (name, contents) => `${name}: ${contents}.`,
    eligibility: (from, to) => `Cada cuenta que ya exista o se una entre el ${from} y el ${to} (hora de Taipéi) recibe un mensaje. Las cuentas nuevas suelen recibirlo en el plazo de un día tras unirse.`,
    starts: at => `Inicio del envío: ${at} (hora de Taipéi).`,
    deadline: at => `Fecha límite para recogerlo: ${at} (hora de Taipéi). Después ya no se podrá recoger.`,
    pending: 'El número de mensajes enviados aparecerá aquí cuando se haya verificado.',
    eligibilityEnded: at => `El periodo anunciado para las cuentas con derecho al regalo terminó el ${at} (hora de Taipéi). Las cuentas que se unan o creen su cuenta de recepción por primera vez después quedan fuera de ese periodo.`,
    stillClaimable: 'El derecho adquirido antes del cierre y los mensajes ya enviados no cambian. Los regalos que ya han llegado se pueden recoger en el buzón del juego antes de la fecha límite.',
    receipt: (name, count, at) => `${name}: ${count} mensajes enviados (verificado el ${at}). Es el número de envíos, no de regalos recogidos.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `${count} mensajes enviados`,
    joiner: ', ',
    gap: ' '
  },
  fr: {
    title: holiday => `Cadeau ${ofFr(holiday)}`,
    intro: holiday => `Le cadeau ${ofFr(holiday)} est envoyé dans la boîte aux lettres du jeu. Ouvrez-la pour le récupérer.`,
    game: (name, contents) => `${name} : ${contents}.`,
    eligibility: (from, to) => `Chaque compte existant ou créé entre le ${from} et le ${to} (heure de Taipei) reçoit un message. Les nouveaux comptes le reçoivent généralement dans la journée qui suit leur arrivée.`,
    starts: at => `Début de l’envoi : ${at} (heure de Taipei).`,
    deadline: at => `À récupérer avant le ${at} (heure de Taipei). Passé ce délai, le cadeau ne peut plus être récupéré.`,
    pending: 'Le nombre de messages envoyés s’affichera ici après vérification.',
    eligibilityEnded: at => `La période d’éligibilité annoncée pour les comptes destinataires s’est terminée le ${at} (heure de Taipei). Les comptes arrivés ou configurés pour la première fois après cette date n’en font pas partie.`,
    stillClaimable: 'Les droits acquis avant la clôture et les messages déjà envoyés restent inchangés. Les cadeaux déjà reçus peuvent encore être récupérés dans la boîte aux lettres du jeu avant la date limite.',
    receipt: (name, count, at) => `${name} : ${count} messages envoyés (vérifié le ${at}). Il s’agit du nombre d’envois, pas du nombre de cadeaux récupérés.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `${count} messages envoyés`,
    joiner: ', ',
    gap: ' '
  },
  de: {
    title: holiday => `Geschenk ${forDe(holiday)}`,
    intro: holiday => `Das Geschenk ${forDe(holiday)} kommt in deinen Posteingang im Spiel. Öffne den Posteingang, um es abzuholen.`,
    game: (name, contents) => `${name}: ${contents}.`,
    eligibility: (from, to) => `Jedes Konto, das zwischen ${from} und ${to} (Taipeh-Zeit) bereits besteht oder neu dazukommt, erhält eine Nachricht. Neue Konten erhalten sie in der Regel innerhalb eines Tages nach dem Beitritt.`,
    starts: at => `Versand ab: ${at} (Taipeh-Zeit).`,
    deadline: at => `Abholbar bis: ${at} (Taipeh-Zeit). Danach kann das Geschenk nicht mehr abgeholt werden.`,
    pending: 'Die Zahl der versendeten Nachrichten erscheint hier, sobald sie geprüft ist.',
    eligibilityEnded: at => `Der angekündigte Zeitraum für empfangsberechtigte Konten ist am ${at} (Taipeh-Zeit) abgelaufen. Konten, die danach beitreten oder ihr Empfangskonto erstmals anlegen, gehören nicht mehr dazu.`,
    stillClaimable: 'Vor Ablauf erworbene Ansprüche und bereits versendete Nachrichten bleiben unverändert. Bereits angekommene Geschenke können bis zum Ende der Abholfrist im Posteingang des Spiels abgeholt werden.',
    receipt: (name, count, at) => `${name}: ${count} Nachrichten versendet (geprüft am ${at}). Das ist die Zahl der Sendungen, nicht der abgeholten Geschenke.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `${count} Nachrichten versendet`,
    joiner: ', ',
    gap: ' '
  },
  pt: {
    title: holiday => `Presente ${ofPt(holiday)}`,
    intro: holiday => `O presente ${ofPt(holiday)} é enviado para a caixa de correio do jogo. Abra a caixa de correio para resgatar.`,
    game: (name, contents) => `${name}: ${contents}.`,
    eligibility: (from, to) => `Cada conta que já exista ou entre no jogo entre ${from} e ${to} (horário de Taipei) recebe uma mensagem. Contas novas costumam receber em até um dia depois de entrar.`,
    starts: at => `Início do envio: ${at} (horário de Taipei).`,
    deadline: at => `Resgate até: ${at} (horário de Taipei). Depois disso, não será mais possível resgatar.`,
    pending: 'O número de mensagens enviadas aparecerá aqui depois de conferido.',
    eligibilityEnded: at => `O período anunciado para as contas com direito ao presente terminou em ${at} (horário de Taipei). Contas que entrarem ou criarem a conta de recebimento pela primeira vez depois disso ficam fora desse período.`,
    stillClaimable: 'O direito garantido antes do encerramento e as mensagens já enviadas não mudam. Os presentes que já chegaram ainda podem ser resgatados na caixa de correio do jogo antes do prazo final.',
    receipt: (name, count, at) => `${name}: ${count} mensagens enviadas (conferido em ${at}). Este é o número de envios, não de presentes resgatados.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `${count} mensagens enviadas`,
    joiner: ', ',
    gap: ' '
  },
  hi: {
    title: holiday => `${holiday} उपहार`,
    intro: holiday => `${holiday} उपहार गेम के मेलबॉक्स में भेजा जाएगा। उसे पाने के लिए मेलबॉक्स खोलें।`,
    game: (name, contents) => `${name}: ${contents}।`,
    eligibility: (from, to) => `${from} से ${to} (ताइपे समय) के बीच पहले से मौजूद या नए जुड़ने वाले हर खाते को एक मेल मिलेगा। नए खातों को यह आम तौर पर जुड़ने के एक दिन के भीतर मिल जाता है।`,
    starts: at => `भेजना शुरू: ${at} (ताइपे समय)।`,
    deadline: at => `पाने की अंतिम तिथि: ${at} (ताइपे समय)। इसके बाद उपहार नहीं लिया जा सकेगा।`,
    pending: 'भेजे गए मेल की संख्या जाँच के बाद यहाँ दिखाई जाएगी।',
    eligibilityEnded: at => `घोषित प्राप्तकर्ता खातों की पात्रता अवधि ${at} (ताइपे समय) पर समाप्त हो गई। इसके बाद जुड़ने वाले या पहली बार प्राप्तकर्ता खाता बनाने वाले इस अवधि में शामिल नहीं हैं।`,
    stillClaimable: 'अवधि समाप्त होने से पहले मिली पात्रता और भेजे जा चुके मेल नहीं बदलते। जो उपहार पहुँच चुके हैं, उन्हें अंतिम तिथि से पहले गेम के मेलबॉक्स से लिया जा सकता है।',
    receipt: (name, count, at) => `${name}: ${count} मेल भेजे गए (${at} को जाँचा गया)। यह भेजे गए मेल की संख्या है, लिए गए उपहारों की नहीं।`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `${count} मेल भेजे गए`,
    joiner: ', ',
    gap: ' '
  },
  ar: {
    title: holiday => `هدية ${holiday}`,
    intro: holiday => `تُرسَل هدية ${holiday} إلى صندوق البريد داخل اللعبة. افتح صندوق البريد لاستلامها.`,
    // The right-to-left mark keeps the amount from being drawn as part of the Latin game name.
    game: (name, contents) => `${name}:\u200f ${contents}.`,
    eligibility: (from, to) => `يحصل كل حساب موجود مسبقًا أو ينضم حديثًا بين ${from} و${to} (بتوقيت تايبيه) على رسالة واحدة. وتصل الرسالة إلى الحسابات الجديدة عادةً خلال يوم من الانضمام.`,
    starts: at => `بدء الإرسال: ${at} (بتوقيت تايبيه).`,
    deadline: at => `آخر موعد للاستلام: ${at} (بتوقيت تايبيه). لا يمكن الاستلام بعد ذلك.`,
    pending: 'سيظهر عدد الرسائل المرسلة هنا بعد التحقق منه.',
    eligibilityEnded: at => `انتهت فترة أهلية الحسابات المستلِمة المعلنة في ${at} (بتوقيت تايبيه). الحسابات التي تنضم أو تنشئ حساب الاستلام لأول مرة بعد ذلك لا تشملها هذه الفترة.`,
    stillClaimable: 'لا تتغير الأهلية المكتسبة قبل انتهاء الفترة ولا الرسائل المرسلة بالفعل. ويمكن استلام الهدايا التي وصلت من صندوق البريد داخل اللعبة قبل آخر موعد للاستلام.',
    receipt: (name, count, at) => `${name}: عدد الرسائل المرسلة ${count} (تم التحقق في ${at}). هذا عدد الرسائل المرسلة وليس عدد الهدايا المستلمة.`,
    period: (from, to) => `${from} – ${to}`,
    total: count => `عدد الرسائل المرسلة: ${count}`,
    joiner: '، ',
    gap: ' '
  }
};

function number(value, locale) {
  const text = Number(value).toLocaleString('en-US');
  return GROUPING[locale] ? text.replace(/,/g, GROUPING[locale]) : text;
}

// A missing translation stops the campaign instead of publishing "undefined".
function translated(names, locale, what) {
  const value = names && names[locale];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`missing_translation:${locale}:${what}`);
  return value;
}

// { sparks: 3000, revive_card: 1 } -> "火花 3,000 點、戰機復活卡 1 張" in reward-catalogue order
function rewardContents(game, reward, locale) {
  return Object.keys(game.rewardItems)
    .filter(key => reward[key] > 0)
    .map(key => translated(game.rewardItems[key].labels, locale, `${game.id}:${key}`).replace('{n}', number(reward[key], locale)))
    .join(TEXT[locale].joiner);
}

// Listed-price estimate for the public "約 NT$…" line; null when any item has no listed price.
function listedTwd(game, reward) {
  let total = 0;
  for (const [key, amount] of Object.entries(reward)) {
    const perUnit = game.rewardItems[key] && game.rewardItems[key].listedTwdPerUnit;
    if (typeof perUnit !== 'number') return null;
    total += perUnit * amount;
  }
  return Math.round(total);
}

// Public announcement copy for one locale. `gameEntries` is [{ game, reward }].
// The listed-price line is written in the first five languages only (TEXT[locale].value).
function publicCopy(locale, holidayNames, gameEntries, times) {
  const text = TEXT[locale];
  const holidayName = translated(holidayNames, locale, 'holiday');
  return {
    title: text.title(holidayName),
    intro: text.intro(holidayName),
    games: gameEntries.map(({ game, reward }) => {
      const twd = listedTwd(game, reward);
      return {
        gameId: game.id,
        name: translated(game.names, locale, `${game.id}:name`),
        line: text.game(game.names[locale], rewardContents(game, reward, locale)),
        ...(twd === null || !text.value ? {} : { value: text.value(number(twd, locale)) }),
        // What a player of this game has to do to receive mail, when it is not automatic.
        ...(game.receiveNotes ? { note: translated(game.receiveNotes, locale, `${game.id}:receiveNotes`) } : {})
      };
    }),
    eligibility: text.eligibility(formatTaipei(times.startsAt), formatTaipei(times.deliveryEndsAt)),
    starts: text.starts(formatTaipei(times.startsAt)),
    deadline: text.deadline(formatTaipei(times.claimEndsAt))
  };
}

// The in-game mail is one string for every player, so it carries Traditional Chinese and
// English together. No emoji: the games' fonts are not guaranteed to have the glyphs.
function mailText(holidayNames, game, reward, times) {
  const deadline = formatTaipei(times.claimEndsAt);
  return {
    subject: `${TEXT['zh-TW'].title(holidayNames['zh-TW'])}｜${TEXT.en.title(holidayNames.en)}`,
    body: `${holidayNames['zh-TW']}禮包已送達：${rewardContents(game, reward, 'zh-TW')}。` +
      `請在 ${deadline}（台北時間）前領取，到期後無法領取。\n\n` +
      `Your ${holidayNames.en} gift has arrived: ${rewardContents(game, reward, 'en')}. ` +
      `Claim it by ${deadline} (Taipei time, UTC+8). Unclaimed gifts expire after that.`
  };
}

// Receipt and history lines are composed at build time from the receipts recorded so far.
function receiptLine(locale, gameName, receipt) {
  return TEXT[locale].receipt(gameName, number(receipt.mails, locale), formatTaipei(receipt.verifiedAt));
}

function pendingLine(locale) {
  return TEXT[locale].pending;
}

function endedLine(locale, times, totalMails) {
  const text = TEXT[locale];
  const period = text.period(formatTaipeiDate(times.startsAt), formatTaipeiDate(times.claimEndsAt));
  return totalMails === null ? period : `${period}｜${text.total(number(totalMails, locale))}`;
}

module.exports = {
  LOCALES, TEXT, number, rewardContents, listedTwd, publicCopy, mailText, receiptLine, pendingLine, endedLine
};
