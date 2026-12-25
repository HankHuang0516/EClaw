// 打錯 /AiHankApps/ 底下的網址時，原本只看到英文「Cannot GET /AiHankApps/…」。
// 用瀏覽器看網頁的人給「找不到這一頁」和回作品集的按鈕（狀態仍是 404），文字跟著裝置語言走 15 種語言（#1069，繁中為原文）；程式、圖片、樣式照舊交給預設的 404。
const path = require('path');

const PAGE = `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>找不到這一頁｜我的APP作品集</title>
<link rel="icon" type="image/png" href="/AiHankApps/favicon.png">
<style>
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;box-sizing:border-box;background:linear-gradient(140deg,#fbf6ea,#eadfc9);color:#2b2a26;font-family:"Noto Sans TC","PingFang TC",sans-serif;line-height:1.7}
main{width:min(100%,440px);box-sizing:border-box;padding:40px 28px;border:1px solid rgba(67,93,75,.2);border-radius:28px;background:rgba(255,255,255,.78);text-align:center;box-shadow:0 18px 50px rgba(54,45,31,.12)}
h1{margin:0 0 12px;font:700 1.9rem/1.3 "Noto Serif TC","Songti TC",serif}p{margin:0;color:#5b5348}
a{display:inline-flex;align-items:center;justify-content:center;min-height:48px;margin-top:28px;padding:0 26px;border-radius:999px;background:#2f5d45;color:#fff;font-weight:700;text-decoration:none}a:focus-visible{outline:3px solid #b1843f;outline-offset:4px}
</style>
</head>
<body><main><h1>找不到這一頁</h1><p>網址可能打錯了，或是這一頁已經拿掉。</p><a href="/AiHankApps/">回到我的 APP 作品集</a></main>
<script>
/* #1069: the 404 page follows the device language like the rest of the
   portfolio (15 languages; zh-Hant is the source text above). ?lang= wins,
   then the remembered coop-lang choice, then the browser language;
   anything outside the 15 falls back to English. */
(function () {
  var T = {"en": ["Page not found", "The address may be mistyped, or this page has been removed.", "Back to My App Portfolio", "Page not found｜My App Portfolio"], "zh-CN": ["找不到这一页", "网址可能打错了，或是这一页已经拿掉。", "回到我的 APP 作品集", "找不到这一页｜我的APP作品集"], "ja": ["このページは見つかりません", "URL が間違っているか、このページは削除された可能性があります。", "私のアプリ作品集に戻る", "このページは見つかりません｜私のアプリ作品集"], "ko": ["이 페이지를 찾을 수 없습니다", "주소가 잘못 입력되었거나 이 페이지가 삭제되었을 수 있습니다.", "내 앱 작품집으로 돌아가기", "이 페이지를 찾을 수 없습니다｜내 앱 작품집"], "th": ["ไม่พบหน้านี้", "ที่อยู่อาจพิมพ์ผิด หรือหน้านี้ถูกลบไปแล้ว", "กลับไปยังผลงานรวมแอปของฉัน", "ไม่พบหน้านี้｜ผลงานรวมแอปของฉัน"], "vi": ["Không tìm thấy trang này", "Địa chỉ có thể đã nhập sai, hoặc trang này đã bị gỡ bỏ.", "Quay lại Bộ sưu tập ứng dụng của tôi", "Không tìm thấy trang này｜Bộ sưu tập ứng dụng của tôi"], "id": ["Halaman ini tidak ditemukan", "Alamatnya mungkin salah ketik, atau halaman ini sudah dihapus.", "Kembali ke Portofolio Aplikasi Saya", "Halaman ini tidak ditemukan｜Portofolio Aplikasi Saya"], "ms": ["Halaman ini tidak ditemui", "Alamat mungkin tersalah taip, atau halaman ini telah dialih keluar.", "Kembali ke Portfolio APP Saya", "Halaman ini tidak ditemui｜Portfolio APP Saya"], "es": ["No se encontró esta página", "Es posible que la dirección esté mal escrita o que esta página se haya eliminado.", "Volver a Mi portafolio de apps", "No se encontró esta página｜Mi portafolio de apps"], "fr": ["Page introuvable", "L'adresse est peut-être mal saisie, ou cette page a été supprimée.", "Retour à Mon portfolio d’applications", "Page introuvable｜Mon portfolio d’applications"], "de": ["Diese Seite wurde nicht gefunden", "Die Adresse ist möglicherweise falsch geschrieben, oder diese Seite wurde entfernt.", "Zurück zu „Mein App-Portfolio“", "Diese Seite wurde nicht gefunden｜Mein App-Portfolio"], "pt": ["Página não encontrada", "O endereço pode estar digitado errado ou esta página foi removida.", "Voltar para Meu portfólio de apps", "Página não encontrada｜Meu portfólio de apps"], "hi": ["यह पेज नहीं मिला", "पता गलत टाइप हुआ हो सकता है, या यह पेज हटा दिया गया है।", "मेरा ऐप पोर्टफ़ोलियो पर वापस जाएं", "यह पेज नहीं मिला｜मेरा ऐप पोर्टफ़ोलियो"], "ar": ["لم يتم العثور على هذه الصفحة", "ربما كُتب العنوان خطأ، أو أُزيلت هذه الصفحة.", "العودة إلى معرض أعمال تطبيقاتي", "لم يتم العثور على هذه الصفحة｜معرض أعمال تطبيقاتي"]};
  function map(tag) {
    if (!tag) return null;
    var t = String(tag).toLowerCase().replace(/_/g, '-');
    var parts = t.split('-');
    /* Same rule as coop-i18n.js mapTag: script/region subtags decide
       Chinese variants even with extensions, e.g. zh-CN-u-nu-hanidec
       is Simplified and zh-TW-u-... is Traditional. */
    if (parts[0] === 'zh') {
      if (parts.indexOf('hans') !== -1) return 'zh-CN';
      if (parts.indexOf('hant') !== -1) return 'zh-Hant';
      if (parts.indexOf('cn') !== -1 || parts.indexOf('sg') !== -1) return 'zh-CN';
      return 'zh-Hant';
    }
    var p = parts[0];
    if (p === 'in') p = 'id';
    return T[p] ? p : null;
  }
  var lang = null;
  try { lang = map(new URLSearchParams(location.search).get('lang')); } catch (e) {}
  if (!lang) { try { lang = map(localStorage.getItem('coop-lang')); } catch (e) {} }
  if (!lang) {
    var nav = navigator.languages || [navigator.language];
    for (var i = 0; i < nav.length && !lang; i++) lang = map(nav[i]);
  }
  if (!lang) lang = 'en';
  /* Back to the portfolio in the same language. */
  document.querySelector('a').setAttribute('href', '/AiHankApps/?lang=' + lang);
  if (lang === 'zh-Hant') return;
  var s = T[lang];
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  document.title = s[3];
  document.querySelector('h1').textContent = s[0];
  document.querySelector('p').textContent = s[1];
  document.querySelector('a').textContent = s[2];
})();
</script>
</body>
</html>
`;

function aihankappsNotFound(req, res, next) {
    const extension = path.extname(req.path).toLowerCase();
    if (!['GET', 'HEAD'].includes(req.method) || (extension && extension !== '.html' && extension !== '.htm')) return next();
    if (!String(req.headers.accept || '').includes('text/html')) return next();
    res.set('Cache-Control', 'no-store');
    return res.status(404).type('html').send(PAGE);
}

module.exports = { aihankappsNotFound, PAGE };
