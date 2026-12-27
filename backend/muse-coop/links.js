'use strict';
// 作品連結的比對用寫法：同一篇貼文，手機版、短網址、帶追蹤參數的都變成同一串。
// 只用來認「是不是同一篇」，不拿來開連結。
const HOST_ALIAS = Object.freeze({ 'threads.com': 'threads.net', 'youtu.be': 'youtube.com', 'fb.com': 'facebook.com' });
// 只留認得出是哪一篇的參數，其他（分享來源、追蹤）都拿掉。
const KEEP = Object.freeze({ 'youtube.com': ['v'], 'facebook.com': ['fbid', 'id', 'story_fbid', 'v'] });
const TRACKING = /^(utm_|fbclid$|gclid$|igsh|si$|xmt$|slof$|mibextid$|ref$|feature$|share|_[a-z]$|is_from_webapp$|sender_device$)/i;

function normalizeWorkUrl(value) {
  let url;
  try { url = new URL(String(value == null ? '' : value).trim()); } catch (_) { return null; }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return null;
  const raw = url.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
  const host = HOST_ALIAS[raw] || raw;
  let path = url.pathname.replace(/\/+$/, '');
  const params = [...url.searchParams].filter(([k]) => (KEEP[host] ? KEEP[host].includes(k) : !TRACKING.test(k)));
  if (host === 'youtube.com') {
    const id = raw === 'youtu.be' ? path.slice(1) : (/^\/(?:shorts|live|embed)\/([^/]+)/.exec(path) || [])[1];
    if (id) { path = '/watch'; params.splice(0, params.length, ['v', id]); }
  }
  const query = params.map(([k, v]) => `${k}=${v}`).sort().join('&');
  return `${host}${path}${query ? `?${query}` : ''}`;
}

// 收 normalizeWorkUrl 的結果。這個社團裡的貼文不能當作品（要另外一篇公開貼文）；
// 別的社團、臉書分享短網址看網址分不出來，提醒記帳的人先打開看。
const COOP_GROUP = /^facebook\.com\/groups\/1147946308037610(?=[/?]|$)/;
const isCoopGroupPost = (link) => COOP_GROUP.test(link || '');
// 這個社團裡「某一篇」的連結（社團首頁、成員頁都不算）
const isCoopPostLink = (link) => isCoopGroupPost(link) && /^facebook\.com\/groups\/\d+\/(posts|permalink)\/[^/?]+$/.test(link);
const needsLook = (link) => /^facebook\.com\/(groups|share)\//.test(link || '');

module.exports = { normalizeWorkUrl, isCoopGroupPost, isCoopPostLink, needsLook };
