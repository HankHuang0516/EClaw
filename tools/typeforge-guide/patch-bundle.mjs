#!/usr/bin/env node
// 雙城烽火攻略資料庫（backend/public/AiHankApps/guides/typeforge/database/）的打包檔修補。
//
// 線上只有打包好的檔案。原始碼（word-civilization-td/guide-site/src）已經做了一模一樣的修改；
// 這支是在沒有當初那套打包工具的電腦上，只改要改的那幾段，其他位元組保持不變。
// 之後如果用原始碼重新打包，這支就用不到了，直接用新的打包檔；測試照樣適用。
//
// 用法：node patch-bundle.mjs <原本的 assets 資料夾> <輸出的 assets 資料夾>
//   原本的檔案可以從 git 取：git show 0042848b7:<路徑>（css 用 7505f7e17 的）
// 每一段都要剛好找到指定的次數，不對就整個停下來，不會寫出半套。
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 畫面、明細、選單、搜尋共用一份瀏覽紀錄：一層一筆，返回一次退一層。
// 嵌在介紹頁時，有東西打開或關掉會告訴外頁，外頁才能把整個框捲到工具列下面。
const HISTORY_HOOK = `
function guideRoute(){const s=(window.history.state||{}).guide||{};return{view:ld(),layer:s.layer||"",id:s.id||"",wave:s.wave||null}}
function useGuideHistory(){
const[route,setRoute]=il.useState(guideRoute),closing=il.useRef(!1),toTop=il.useRef(!1);
il.useEffect(()=>{const sync=()=>{closing.current=!1;setRoute(guideRoute());toTop.current&&(toTop.current=!1,setTimeout(()=>window.scrollTo({top:0,behavior:"instant"}),0))};window.addEventListener("popstate",sync);window.addEventListener("hashchange",sync);return()=>{window.removeEventListener("popstate",sync);window.removeEventListener("hashchange",sync)}},[]);
const layered=route.layer!=="";
il.useEffect(()=>{window.parent!==window&&window.parent.postMessage({guideLayer:layered},window.location.origin)},[layered]);
const write=(replace,next)=>{const state=next.layer||next.wave?{guide:{layer:next.layer,id:next.id,wave:next.wave}}:null,url=next.view===ld()?void 0:"#"+next.view;replace?window.history.replaceState(state,"",url):window.history.pushState(state,"",url);setRoute(next)};
const close=()=>{if(closing.current||!guideRoute().layer)return;closing.current=!0;window.history.back();setTimeout(()=>{closing.current&&(closing.current=!1,write(!0,{...guideRoute(),layer:"",id:""}))},800)};
const open=(layer,id="")=>{const now=guideRoute();now.layer===layer&&now.id===id||write(!1,{...now,layer,id})};
const navigate=(view,wave=null)=>{const now=guideRoute(),next={view,layer:"",id:"",wave};if(now.layer&&view===now.view&&!wave){toTop.current=!0;close();return}now.layer?write(!0,next):(view!==now.view||wave)&&write(!1,next);window.scrollTo({top:0,behavior:"smooth"})};
const openResult=(view,layer,id)=>{if(!layer){navigate(view);return}const now=guideRoute();if(view===now.view){write(!0,{...now,layer,id});return}window.scrollTo({top:0,behavior:"instant"});write(!0,{view,layer:"",id:"",wave:null});write(!1,{view,layer,id,wave:null})};
return{route,open,close,navigate,openResult}}
`.replace(/\n/g, '');

// 選單沒選時要寫清楚是哪一種「全部」；值照舊是「全部」，篩選程式不用動
const everyOption = (next, label) => [
  `c.jsx("option",{children:"全部"}),c.jsx("option",{children:"${next}"})`,
  `c.jsx("option",{value:"全部",children:"${label}"}),c.jsx("option",{children:"${next}"})`,
];

const JS = [
  // 1. 返回：明細、搜尋、手機選單各自是一筆瀏覽紀錄
  ['function zh(){const[f,x]=il.useState(ld),[p,r]=il.useState(!1),[z,E]=il.useState(!1),[K,R]=il.useState(""),[D,y]=il.useState(null),[k,U]=il.useState(null),[ll,sl]=il.useState(null),G=Y=>{window.location.hash=Y,x(Y),r(!1),window.scrollTo({top:0,behavior:"smooth"})};il.useEffect(()=>{const Y=()=>x(ld());return window.addEventListener("hashchange",Y),()=>window.removeEventListener("hashchange",Y)},[]),il.useEffect(',
    HISTORY_HOOK + 'function zh(){const{route:gr,open:go,close:gc,navigate:G,openResult:gs}=useGuideHistory(),f=gr.view,p=gr.layer==="menu",r=Y=>Y?go("menu"):gc(),z=gr.layer==="search",E=Y=>Y?go("search"):gc(),[K,R]=il.useState(""),gd1=(Y,L)=>gr.layer===Y&&L.find(Ul=>Ul.id===gr.id)||null,D=gd1("hero",Ii),y=Y=>Y?go("hero",Y.id):gc(),k=gd1("unit",_s),U=Y=>Y?go("unit",Y.id):gc(),ll=gd1("item",Os),sl=Y=>Y?go("item",Y.id):gc();il.useEffect('],
  ['L.key==="Escape"&&(E(!1),y(null),U(null),sl(null))', 'L.key==="Escape"&&gc()'],
  ['Yl=Y=>{G(Y.view),E(!1),R(""),Y.type==="英雄"&&y(Y.record),Y.type==="兵種"&&U(Y.record),Y.type==="道具"&&sl(Y.record)}',
    'Yl=Y=>{gs(Y.view,{英雄:"hero",兵種:"unit",道具:"item"}[Y.type],Y.record.id),R("")}'],
  // 2. 點哪一波、哪個玩法，就帶過去
  ['onOpenWaves:()=>G("waves")', 'onOpenWaves:Y=>G("waves",{mode:Y,number:17})'],
  ['f==="waves"&&c.jsx(Dh,{})', 'f==="waves"&&c.jsx(Dh,{initial:gr.wave})'],
  ['c.jsx(yd,{records:p,compact:!0,onSelect:()=>f("waves")})', 'c.jsx(yd,{records:p,compact:!0,onSelect:x=>f("waves",{mode:"infinite",number:x.number})})'],
  ['className:"secondary-button",onClick:f,children:["查波次 "', 'className:"secondary-button",onClick:()=>f(x.id),children:["查波次 "'],
  ['function Dh(){const[f,x]=il.useState("infinite"),[p,r]=il.useState(17)', 'function Dh({initial:gi}){const[f,x]=il.useState(gi?.mode??"infinite"),[p,r]=il.useState(gi?.number??17)'],
  // 3. 總覽整張表都用無限模式；玩法叫法統一成「競爭」
  ['Dt(31,"competitive")', 'Dt(31,"infinite")'],
  ['shortName:"競技"', 'shortName:"競爭"'],
  ['奪字鉤等競技干擾道具', '奪字鉤等競爭模式干擾道具'],
  ['"競技干擾道具在合作模式不可使用"', '"競爭模式干擾道具在合作模式不可使用"'],
  // 4. 圖：縮小、webp、滑到才載；拿掉對不上的版本號
  ['f.id==="Quickstring"?"./assets/items/quickstring.png":`./assets/items/${f.id}.png`', '`./assets/items/${f.id}.webp`'],
  ['c.jsx("img",{src:od(D),alt:"",onError:', 'c.jsx("img",{src:od(D),alt:"",width:100,height:100,loading:"lazy",decoding:"async",onError:'],
  // 英雄卡片只放靜態圖，動圖等點開明細才載；載好之前先墊著同一張靜態圖
  ['function md(f){', 'function heroStill(f){return md(f).replace(/gif$/,"webp")}function md(f){'],
  ['src:md(y),alt:`${y.name}待機、行走與攻擊動畫`,loading:"lazy"', 'src:heroStill(y),alt:y.name,width:256,height:256,loading:"lazy",decoding:"async"'],
  ['src:md(f),alt:`${f.name}待機、行走與攻擊動畫`', 'src:md(f),style:{background:`#fff url(${heroStill(f)}) center/contain no-repeat`},alt:`${f.name}待機、行走與攻擊動畫`'],
  ['`./assets/units/${f.id}.png`', '`./assets/units/${f.id}.webp`'],
  ['./assets/app-icon.png', './assets/app-icon-192.png', 3],
  // 戰場圖先留好高度，返回總覽時才不會因為圖還沒到而捲錯位置
  ['src:"./assets/battle-gameplay.png"', 'src:"./assets/battle-gameplay.webp",width:1080,height:1920'],
  ['c.jsx("span",{children:"遊戲版本 1.2.14"}),', ''],
  // 5. 篩選選單：並排的兩個「全部」分不出在選什麼
  everyOption('東方', '全部陣營'),
  ['children:R.map(y=>c.jsx("option",{children:y},y))', 'children:R.map(y=>c.jsx("option",{value:y,children:y==="全部"?"全部兵種":y},y))'],
  everyOption('戰鬥', '全部分類'),
  everyOption('陸地', '全部目標'),
  everyOption('主動', '全部類型'),
  everyOption('一般', '全部品質'),
  everyOption('基礎', '全部配方'),
];
const CSS = [
  // 兵種圖只留原本就只會看到的第一格，所以不用再放大 6×4 倍
  ['background-position:0 0;background-size:600% 400%', 'background-position:0 0;background-size:100% 100%'],
];

export function patch(text, edits) {
  for (const [from, to, times = 1] of edits) {
    const found = text.split(from).length - 1;
    if (found !== times) throw new Error(`要找到 ${times} 次，實際 ${found} 次：${from.slice(0, 60)}`);
    text = text.split(from).join(to);
  }
  return text;
}
export const patchJs = text => patch(text, JS);
export const patchCss = text => patch(text, CSS);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) { console.error('用法：node patch-bundle.mjs <原本的 assets 資料夾> <輸出的 assets 資料夾>'); process.exit(2); }
  const js = patchJs(readFileSync(join(input, 'index-CglZncbv.js'), 'utf8'));
  const css = patchCss(readFileSync(join(input, 'index-Dpfimgg9.css'), 'utf8'));
  mkdirSync(output, { recursive: true });
  for (const [text, extension] of [[js, 'js'], [css, 'css']]) {
    const name = `index-${createHash('sha256').update(text).digest('hex').slice(0, 8)}.${extension}`;
    writeFileSync(join(output, name), text);
    console.log(name);
  }
}
