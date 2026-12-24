import {readFile,stat} from 'node:fs/promises';
import {resolve,dirname,join,relative} from 'node:path';
import vm from 'node:vm';
const root=resolve(process.argv[2]||'backend/public/AiHankApps');
const catalog=JSON.parse(await readFile(join(root,'app-catalog.json'),'utf8'));
const coverage=JSON.parse(await readFile(join(root,'portfolio-coverage.json'),'utf8'));
const errors=[];const ids=new Set();const seen=new Set();let resources=0;
const script=await readFile(join(root,'app-catalog.js'),'utf8');
const scriptCatalog=JSON.parse(script.slice(script.indexOf('=')+1).trim().replace(/;$/,''));
if(JSON.stringify(scriptCatalog)!==JSON.stringify(catalog))errors.push('Catalog JSON/JS drift');
const home=await readFile(join(root,'index.html'),'utf8');
const match=home.match(/const appList = (\[[\s\S]*?\n\s*\]);/);
const inline=match?vm.runInNewContext('('+match[1]+')',{}, {timeout:1000}):[];
const community=await readFile(join(root,'community-v6.js'),'utf8');
const communityApps=vm.runInNewContext('('+community.match(/const apps = (\{[\s\S]*?\n  \});/)[1]+')',{}, {timeout:1000});
const guideFor=app=>{const value=Object.values(communityApps).find(x=>x.id===app.communityId)?.guide||app.guide||app.projectUrl;return value?new URL(value,'https://eclawbot.com/AiHankApps/').href:null;};
const identity=apps=>apps.map(a=>({id:a.communityId,name:a.name,guide:a.guide||null,officialUrl:a.officialUrl||null,webUrl:a.webUrl||null,publicGoogle:a.publicGoogle===true,publicApple:a.publicApple===true,publicWeb:a.publicWeb===true,publicWebsite:a.publicWebsite===true})).sort((a,b)=>a.id.localeCompare(b.id));
if(JSON.stringify(identity(inline))!==JSON.stringify(identity(catalog.apps)))errors.push('Homepage/catalog identity or entry drift');
if(new Set(coverage.apps.map(a=>a.id)).size!==coverage.apps.length)errors.push('Duplicate coverage APP ID');
async function exists(file,label){try{await stat(file);return true;}catch{errors.push('Missing '+label+': '+relative(root,file));return false;}}
// 12/24：介紹頁的版本資訊寫著「Google Play production 正式發布記錄：標籤 1.2.7 (34)，版本代碼 34，狀態 completed」，客人看不懂。
// 這些字是每日維護從商店後台抄進來的，擋在這裡才不會明天又寫回去。版本寫「Android 最新版 1.2.7」就好，不寫哪天查的、哪天改介紹（那是給自己看的）。
const INTERNAL_WORDING=/production track|Google Play production|正式發布記錄|版本代碼|狀態 completed|Developer API|由後端|公開介紹核對|介紹更新[：:]|\d{4}-\d{2}-\d{2} 查看/i;
const visibleText=html=>html.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
async function checkHtml(file){
 if(seen.has(file)||!await exists(file,'introduction'))return;seen.add(file);
 const html=await readFile(file,'utf8');
 if(!html.includes('data-intro-toolbar')&&!file.includes('/tools/')&&!file.includes('/projects/'))errors.push('Missing persistent actions: '+relative(root,file));
 const internal=visibleText(html).match(INTERNAL_WORDING);if(internal)errors.push('Internal store wording in '+relative(root,file)+': '+internal[0]);
 for(const match of html.matchAll(/<(img|script|link|iframe)\b[^>]*?\b(?:src|href)=["']([^"']+)["'][^>]*>/gi)){
  const url=match[2];if(/^(?:https?:|data:|#|\/\/)/i.test(url))continue;
  const path=decodeURIComponent(url.split(/[?#]/)[0]);if(!path)continue;
  let target=path.startsWith('/AiHankApps/')?join(root,path.slice('/AiHankApps/'.length)):path.startsWith('/')?join(root,'..',path):resolve(dirname(file),path);
  if(path.endsWith('/'))target=join(target,'index.html');
  resources++;await exists(target,'introduction asset');
 }
}
for(const app of catalog.apps){
 if(!app.communityId||ids.has(app.communityId))errors.push('Missing/duplicate stable APP ID');ids.add(app.communityId);
 const row=coverage.apps.find(row=>row.id===app.communityId);
 if(!row){errors.push('APP has no audited coverage row: '+app.communityId);continue;}
 if(row.name!==app.name||Boolean(row.publicGoogle)!==Boolean(app.publicGoogle)||Boolean(row.publicApple)!==Boolean(app.publicApple))errors.push('Stale identity/platform coverage: '+app.communityId);
 for(const [key,expected] of [['introUrl',guideFor(app)],['officialUrl',app.publicWebsite===true?app.officialUrl:null],['webUrl',app.publicWeb===true?app.webUrl:null]])if((row[key]||null)!==(expected||null))errors.push('Stale '+key+' coverage: '+app.communityId);
 if((app.publicGoogle||app.publicApple)&&!row.introUrl)errors.push('Public APP has no introduction: '+app.communityId);
 if(app.publicWeb===true&&!/^https:\/\//.test(app.webUrl||''))errors.push('Public Web entry missing HTTPS: '+app.communityId);
 if(app.publicWebsite===true&&!/^https:\/\//.test(app.officialUrl||''))errors.push('Official website missing HTTPS: '+app.communityId);
 // 12/24 需求方：「沒圖又介紹的好爛 真的該檢討」（Muse 共好圈那張沒圖示、介紹塞一長串網址）→ 上作品集的每張卡都要有圖示；介紹是給人看的，不放網址、不超過 100 字
 if(!app.icon)errors.push('APP has no icon: '+app.communityId);
 if(/https?:\/\//i.test(app.desc||''))errors.push('Description contains a raw URL: '+app.communityId);
 if(!app.desc||[...app.desc].length>100)errors.push('Description missing or longer than 100 characters: '+app.communityId);
 for(const key of ['icon','promo'])if(app[key]&&!/^https?:/.test(app[key]))await exists(join(root,app[key]),'catalog '+key);
 if(row.introUrl){const u=new URL(row.introUrl);if(u.origin==='https://eclawbot.com'&&u.pathname.toLowerCase().startsWith('/aihankapps/'))await checkHtml(join(root,u.pathname.slice('/AiHankApps/'.length),'index.html'));}
}
for(const row of coverage.apps)if(!ids.has(row.id))errors.push('Coverage contains removed/unknown APP: '+row.id);
const result={apps:ids.size,introductions:seen.size,resources,issues:errors};console.log(JSON.stringify(result,null,2));if(errors.length)process.exitCode=1;
