/* 舊版 App 連不上說明（看板 1569）：作品集頁最上方一條，點開完整說明。
   15 種語言與 coop-i18n.js 的 LOCALES 一致；受影響 App 名單在
   update-notice-apps.json，名單未到（空陣列）時不顯示任何 App 名稱。 */
(function () {
  'use strict';
  var DISCORD_INVITE = 'https://discord.gg/NsWTjBVSkf';
  var TEXT = {
    'zh-Hant': { title: '舊版 App 連不上？請更新到最新版', body: '我們在 2027 年 1 月把伺服器搬到新主機，舊版 App 用的網址已經停用。請到 App Store 或 Google Play 更新到最新版，更新後就能正常使用。更新後還是連不上，請到 Discord 的問題回報告訴我們。', apps: '受影響的 App', discord: '到 Discord 問題回報', community: 'Discord 社群' },
    'en': { title: "Old app version can't connect? Please update to the latest version", body: 'In January 2027 we moved our server to a new host, and the address used by old app versions has been retired. Please update to the latest version on the App Store or Google Play; after updating, everything should work again. If it still cannot connect after updating, please tell us in the Discord problem-report channel.', apps: 'Affected apps', discord: 'Report a problem on Discord', community: 'Discord community' },
    'zh-CN': { title: '旧版 App 连不上？请更新到最新版', body: '我们在 2027 年 1 月把服务器搬到新主机，旧版 App 用的网址已经停用。请到 App Store 或 Google Play 更新到最新版，更新后就能正常使用。更新后还是连不上，请到 Discord 的问题回报告诉我们。', apps: '受影响的 App', discord: '到 Discord 问题回报', community: 'Discord 社群' },
    'ja': { title: '旧バージョンのアプリが接続できませんか？最新版に更新してください', body: '2027年1月にサーバーを新しいホストへ移転し、旧バージョンのアプリが使うアドレスはすでに停止しました。App Store または Google Play で最新版に更新してください。更新後は通常どおり使えます。更新しても接続できない場合は、Discord の問題報告チャンネルでお知らせください。', apps: '影響を受けるアプリ', discord: 'Discord で問題を報告', community: 'Discord コミュニティ' },
    'ko': { title: '구버전 앱이 연결되지 않나요? 최신 버전으로 업데이트해 주세요', body: '2027년 1월에 서버를 새 호스트로 이전했고, 구버전 앱이 사용하는 주소는 이미 중단되었습니다. App Store 또는 Google Play에서 최신 버전으로 업데이트해 주세요. 업데이트 후에는 정상적으로 사용할 수 있습니다. 업데이트 후에도 연결되지 않으면 Discord 문제 신고 채널에 알려 주세요.', apps: '영향을 받는 앱', discord: 'Discord에서 문제 신고', community: 'Discord 커뮤니티' },
    'th': { title: 'แอปเวอร์ชันเก่าเชื่อมต่อไม่ได้? โปรดอัปเดตเป็นเวอร์ชันล่าสุด', body: 'ในเดือนมกราคม 2027 เราย้ายเซิร์ฟเวอร์ไปยังโฮสต์ใหม่ และที่อยู่เดิมที่แอปเวอร์ชันเก่าใช้ถูกปิดแล้ว โปรดอัปเดตเป็นเวอร์ชันล่าสุดใน App Store หรือ Google Play หลังอัปเดตจะใช้งานได้ตามปกติ หากอัปเดตแล้วยังเชื่อมต่อไม่ได้ โปรดแจ้งเราในช่องรายงานปัญหาบน Discord', apps: 'แอปที่ได้รับผลกระทบ', discord: 'รายงานปัญหาบน Discord', community: 'ชุมชน Discord' },
    'vi': { title: 'Ứng dụng phiên bản cũ không kết nối được? Hãy cập nhật lên phiên bản mới nhất', body: 'Vào tháng 1 năm 2027, chúng tôi đã chuyển máy chủ sang máy chủ mới và địa chỉ mà các phiên bản ứng dụng cũ sử dụng đã ngừng hoạt động. Hãy cập nhật lên phiên bản mới nhất trên App Store hoặc Google Play; sau khi cập nhật, ứng dụng sẽ hoạt động bình thường. Nếu sau khi cập nhật vẫn không kết nối được, hãy cho chúng tôi biết trong kênh báo cáo sự cố trên Discord.', apps: 'Ứng dụng bị ảnh hưởng', discord: 'Báo cáo sự cố trên Discord', community: 'Cộng đồng Discord' },
    'id': { title: 'Versi aplikasi lama tidak bisa terhubung? Perbarui ke versi terbaru', body: 'Pada Januari 2027 kami memindahkan server ke host baru, dan alamat yang dipakai versi aplikasi lama telah dihentikan. Perbarui ke versi terbaru di App Store atau Google Play; setelah diperbarui, aplikasi dapat digunakan seperti biasa. Jika setelah diperbarui tetap tidak bisa terhubung, beri tahu kami di saluran laporan masalah Discord.', apps: 'Aplikasi yang terdampak', discord: 'Laporkan masalah di Discord', community: 'Komunitas Discord' },
    'ms': { title: 'Versi aplikasi lama tidak dapat disambungkan? Sila kemas kini ke versi terkini', body: 'Pada Januari 2027 kami memindahkan pelayan ke hos baharu, dan alamat yang digunakan oleh versi aplikasi lama telah dihentikan. Sila kemas kini ke versi terkini di App Store atau Google Play; selepas dikemas kini, aplikasi boleh digunakan seperti biasa. Jika selepas dikemas kini masih tidak dapat disambungkan, sila maklumkan kepada kami di saluran laporan masalah Discord.', apps: 'Aplikasi yang terjejas', discord: 'Laporkan masalah di Discord', community: 'Komuniti Discord' },
    'es': { title: '¿La versión antigua de la app no se conecta? Actualiza a la versión más reciente', body: 'En enero de 2027 trasladamos nuestro servidor a un nuevo alojamiento y la dirección que usan las versiones antiguas de la app ya dejó de funcionar. Actualiza a la versión más reciente en App Store o Google Play; después de actualizar, todo debería funcionar de nuevo. Si tras actualizar sigue sin conectarse, cuéntanoslo en el canal de informes de problemas de Discord.', apps: 'Apps afectadas', discord: 'Informar de un problema en Discord', community: 'Comunidad de Discord' },
    'fr': { title: "L'ancienne version de l'app ne se connecte plus ? Mettez à jour vers la dernière version", body: "En janvier 2027, nous avons déplacé notre serveur vers un nouvel hébergeur et l'adresse utilisée par les anciennes versions de l'app a été retirée. Mettez à jour vers la dernière version sur l'App Store ou Google Play ; après la mise à jour, tout devrait fonctionner à nouveau. Si la connexion échoue toujours après la mise à jour, dites-le-nous dans le canal de signalement de problèmes sur Discord.", apps: 'Apps concernées', discord: 'Signaler un problème sur Discord', community: 'Communauté Discord' },
    'de': { title: 'Alte App-Version verbindet sich nicht? Bitte auf die neueste Version aktualisieren', body: 'Im Januar 2027 haben wir unseren Server auf einen neuen Host umgezogen, und die Adresse, die alte App-Versionen verwenden, wurde abgeschaltet. Bitte aktualisieren Sie auf die neueste Version im App Store oder bei Google Play; nach dem Update sollte alles wieder funktionieren. Wenn die Verbindung nach dem Update immer noch nicht klappt, melden Sie es uns bitte im Discord-Kanal für Problemberichte.', apps: 'Betroffene Apps', discord: 'Problem auf Discord melden', community: 'Discord-Community' },
    'pt': { title: 'A versão antiga do app não conecta? Atualize para a versão mais recente', body: 'Em janeiro de 2027, movemos nosso servidor para um novo host e o endereço usado pelas versões antigas do app foi desativado. Atualize para a versão mais recente na App Store ou no Google Play; depois de atualizar, tudo deve voltar a funcionar. Se mesmo após atualizar não conectar, conte para nós no canal de relatos de problemas do Discord.', apps: 'Apps afetados', discord: 'Relatar um problema no Discord', community: 'Comunidade do Discord' },
    'hi': { title: 'पुराना ऐप संस्करण कनेक्ट नहीं हो रहा? कृपया नवीनतम संस्करण में अपडेट करें', body: 'जनवरी 2027 में हमने अपना सर्वर एक नए होस्ट पर स्थानांतरित किया, और पुराने ऐप संस्करणों द्वारा उपयोग किया जाने वाला पता बंद कर दिया गया है। कृपया App Store या Google Play पर नवीनतम संस्करण में अपडेट करें; अपडेट के बाद सब कुछ फिर से काम करना चाहिए। यदि अपडेट के बाद भी कनेक्ट न हो, तो कृपया Discord के समस्या-रिपोर्ट चैनल में हमें बताएं।', apps: 'प्रभावित ऐप्स', discord: 'Discord पर समस्या बताएं', community: 'Discord समुदाय' },
    'ar': { title: 'إصدار التطبيق القديم لا يتصل؟ يرجى التحديث إلى أحدث إصدار', body: 'في يناير 2027 نقلنا خادمنا إلى مضيف جديد، وقد توقف العنوان الذي تستخدمه إصدارات التطبيق القديمة. يرجى التحديث إلى أحدث إصدار من App Store أو Google Play؛ وبعد التحديث يجب أن يعمل كل شيء كالمعتاد. إذا ظل الاتصال متعذرًا بعد التحديث، فأخبرنا في قناة الإبلاغ عن المشكلات على Discord.', apps: 'التطبيقات المتأثرة', discord: 'الإبلاغ عن مشكلة على Discord', community: 'مجتمع Discord' }
  };

  function pickLang() {
    var q = null, stored = null;
    try { q = new URLSearchParams(location.search).get('lang'); } catch (e) {}
    try { stored = localStorage.getItem('coop-lang'); } catch (e) {}
    var nav = (navigator.languages && navigator.languages[0]) || navigator.language || 'en';
    var raw = String(q || stored || nav);
    if (TEXT[raw]) return raw;
    var lower = raw.toLowerCase();
    for (var code in TEXT) if (code.toLowerCase() === lower) return code;
    var base = lower.split('-')[0];
    if (base === 'zh') return /hans|cn|sg/.test(lower) ? 'zh-CN' : 'zh-Hant';
    return TEXT[base] ? base : 'en';
  }

  function render(apps) {
    var host = document.getElementById('updateNotice');
    if (!host) return;
    var lang = pickLang();
    var t = TEXT[lang];
    host.setAttribute('lang', lang);
    var entry=document.querySelector('.portfolio-discord-entry'); if(entry){entry.textContent=t.community; entry.setAttribute('lang',lang);}
    host.dir = lang === 'ar' ? 'rtl' : 'ltr';
    var list = '';
    if (apps && apps.length) {
      list = '<p class="update-notice-apps-title">' + t.apps + '</p><ul class="update-notice-apps">' +
        apps.map(function (a) {
          var links = [];
          if (a.appStoreUrl) links.push('<a href="' + a.appStoreUrl + '" target="_blank" rel="noopener">App Store</a>');
          if (a.googlePlayUrl) links.push('<a href="' + a.googlePlayUrl + '" target="_blank" rel="noopener">Google Play</a>');
          return '<li><span>' + a.name + '</span>' + (links.length ? ' ' + links.join(' · ') : '') + '</li>';
        }).join('') + '</ul>';
    }
    host.innerHTML =
      '<details class="update-notice-box">' +
      '<summary class="update-notice-title">' + t.title + '</summary>' +
      '<p class="update-notice-body">' + t.body + '</p>' + list +
      '<p class="update-notice-discord"><a href="' + DISCORD_INVITE + '" target="_blank" rel="noopener">' + t.discord + '</a></p>' +
      '</details>';
  }

  var appsCache = null;
  function load() {
    if (appsCache) { render(appsCache); return; }
    render([]);
    fetch('update-notice-apps.json').then(function (r) { return r.ok ? r.json() : []; })
      .then(function (apps) { appsCache = Array.isArray(apps) ? apps : []; render(appsCache); })
      .catch(function () { appsCache = []; });
  }
  document.addEventListener('coop-lang-change', load);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
  window.UpdateNotice = { TEXT: TEXT, DISCORD_INVITE: DISCORD_INVITE };
})();
