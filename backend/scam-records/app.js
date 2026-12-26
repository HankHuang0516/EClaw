/* global window, document, location, fetch, FileReader, URLSearchParams */
'use strict';
const view = document.querySelector('#view');
const endpoint = '/scam-records/api';
const PLATFORMS=['Threads','Facebook','Instagram','LINE','其他'];
const WARNINGS={
    'prepay-shipping':'要先付運費','move-to-line':'引導加 LINE','copied-post':'同一篇文多個帳號貼',
    'unusually-cheap':'價格低得不合理','pressure':'催你快決定',
};
const statusLabel = () => '疑似詐騙';
const comparisonHeading = hasShared => hasShared ? '同文對照' : '相同手法（摘要，原貼文已無法讀取）';
const labels = { draft:'草稿',public:'公開中',withdrawn:'已下架' };
const actions = {created:'建立草稿',edited:'更新草稿','image-added':'新增遮蔽截圖','image-deleted':'刪除遮蔽截圖',published:'公開',withdrawn:'下架','appeal-resolved':'結束更正申請','appeal-upheld':'更正申請成立','appeal-note':'更正備註'};
const fields = {platform:'平台',title:'標題',firstSeen:'首次發現日期',comparison:'對照摘要',basis:'判斷依據',handling:'處理方式',sourceUrls:'原始證據網址',accountName:'公開帳號名稱',accountUrl:'公開帳號連結',posts:'貼文證據',contacts:'公開聯絡方式',classification:'判斷狀態',lastSeen:'最近出現日期',flags:'警訊標籤',images:'截圖',state:'狀態',appeals:'更正申請'};
const errors = { SEARCH_LIMIT:'搜尋太頻繁，請一分鐘後再查。', REPORT_LIMIT:'這個時段的回報已達上限，請一小時後再試。', ORIGIN:'請從這個網站的頁面操作。', INVALID:'內容有缺漏，或格式不符。', FORBIDDEN:'這個動作只有管理員能做，請先登入管理中樞。', NOT_FOUND:'找不到這筆公開紀錄。', UNAVAILABLE:'目前讀不到資料，沒有確認儲存成功。', PRIVATE_TEXT:'內容含有不應公開的個人資料或密碼，請先遮蔽。', STATE:'紀錄狀態已變更，請重新整理。', REVIEW_REQUIRED:'需要至少兩筆原始來源、一張遮蔽截圖，以及人工逐項確認。', IMAGE_LIMIT:'每筆草稿最多六張遮蔽截圖。', APPEAL_LIMIT:'這個時段的更正申請已達上限。', DUPLICATE:'同樣的更正申請已收到。' };
const topicNames = {mistaken:'紀錄有誤',compromised:'帳號曾被盜用',other:'其他更正'};
const time = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'medium',timeStyle:'short'});
const node = (tag,value,cls) => {
    const element=document.createElement(tag);
    if (value !== undefined) element.textContent=value;
    if (cls) element.className=cls;
    return element;
};
const link = (label,href,cls) => { const a=node('a',label,cls); a.href=href; return a; };
const external = (title,url) => {const a=link(title,url);a.rel='noopener noreferrer nofollow';a.target='_blank';return a;};
const account = t => t.accountUrl && t.accountName ? external(t.accountName,t.accountUrl) : node('span',t.accountName || '舊紀錄未列帳號');
let searchValue='', currentListKey='', pendingScroll=null;
const listScroll=new Map();
window.history.scrollRestoration='manual';
function filterParams(q) {
    const result={};
    for(const [key,allowed] of Object.entries({platform:PLATFORMS,flag:Object.keys(WARNINGS),sort:['first']})){
        if(allowed.includes(q.get(key)))result[key]=q.get(key);
    }
    return result;
}
const queryString = params => new URLSearchParams(params).toString();
const listHash = params => '#'+(queryString(params)?'?'+queryString(params):'');
const jump = (id,params) => '#case/'+encodeURIComponent(id)+(queryString(params)?'?'+queryString(params):'');
const adminJump = id => '#manage/' + encodeURIComponent(id);
function button(label,handler,cls) {
    const el=node('button',label,cls); el.type='button'; el.addEventListener('click',handler); return el;
}
// 連不上或伺服器暫時沒回應：讀取類標成 retry，由畫面自動再試；寫入類不自動重送，填好的內容留在表單上。
function offline(reading) {
    return Object.assign(new Error(reading?'暫時連不上，會自動再試。':'暫時連不上，還不確定有沒有送出。填的內容都還在，請再按一次。'),{retry:reading});
}
async function api(route, method='GET', data) {
    const reading=method==='GET'||route==='/search';
    let r;
    try {
        r=await fetch(endpoint+route,{method,credentials:'same-origin',cache:'no-store',...(data?{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})});
    } catch { throw offline(reading); }
    const body=await r.json().catch(()=>null);
    if (r.status>=500 || (r.ok&&!body)) throw offline(reading);
    if (!r.ok) throw Object.assign(new Error(errors[body?.error]||'目前讀不到資料。'),{code:body?.error});
    retryCount=0;
    return body;
}
let retryTimer=0, retryCount=0, retryNow=null;
// 3、6、12、24 秒，之後每 30 秒再試一次；網路一恢復就馬上試。換到別的畫面就不再試。
function retryLater(run) {
    const turn=sequence;
    window.clearTimeout(retryTimer);
    retryNow=()=>{window.clearTimeout(retryTimer);retryNow=null;if(turn===sequence)run();};
    retryTimer=window.setTimeout(()=>retryNow?.(),Math.min(30000,3000*2**retryCount++));
}
window.addEventListener('online',()=>retryNow?.());
// 舊紀錄裡站方自己寫的用語改成白話；只用在摘要和判斷依據，不動對方的原文，也不改資料庫。
const PLAIN=[
    ['收錄紀錄記載','我們當時記下的是'],['現有收錄紀錄未留完整原話','我們當時沒有存下完整原文'],
    ['貼文欄僅以摘要呈現','所以上面只寫摘要'],['目前未取得對方公開聯絡方式，故該欄留空。','目前沒有對方公開的聯絡方式。'],
    ['（引流範本）','（想把人帶離平台私下聯絡）'],
];
const plain = value => PLAIN.reduce((out,[from,to])=>out.split(from).join(to),String(value??''));
const unreadable = value => /原貼文(?:已|目前)無法(?:公開)?讀取/.test(value||'');
const originalLabel = (label,post) => unreadable(post?.text)?label+'（可能已經打不開）':label;
let fieldId=0;
function field(form,labelText,{tag='input',type,value,options,max,required=true}={}) {
    const label=node('label'), caption=node('span',labelText), e=node(tag);
    caption.id='scam-field-'+(++fieldId);
    label.append(caption);e.setAttribute('aria-labelledby',caption.id);
    if (type) e.type=type;
    if (max) e.maxLength=max;
    if (required) e.required=true;
    if (options) for (const [v,title] of options) { const o=node('option',title);o.value=v;e.append(o); }
    if (value!==undefined) e.value=value;
    label.append(e);form.append(label);return e;
}
function check(form,labelText) {
    const label=node('label',undefined,'check'), input=node('input');
    input.type='checkbox'; input.required=true;
    label.append(input,node('span',labelText));form.append(label);return input;
}
function submit(form,title,run) {
    const message=node('p',undefined,'error'), go=node('button',title); message.setAttribute('role','status');
    form.append(message,go);form.addEventListener('submit',async e=>{
        e.preventDefault();
        if(go.disabled)return;
        go.disabled=true;go.textContent='處理中…';message.textContent='';
        try {await run(message);}catch(error){message.textContent=error.message;}
        finally{go.disabled=false;go.textContent=title;}
    });
}
function box(title){const panel=node('section',undefined,'panel');panel.append(node('h2',title));return panel;}
function tags(tagsToShow) {
    const group=node('ul',undefined,'warning-tags');
    for (const flag of tagsToShow || []) if (WARNINGS[flag]) group.append(node('li',WARNINGS[flag]));
    return group;
}
function card(t,params) {
    const el=node('article',undefined,'card'), name=node('h3');
    name.append(account(t));
    const open=link('查看證據及處理方式',jump(t.id,params),'button secondary');
    open.addEventListener('click',()=>{
        listScroll.set(currentListKey,window.scrollY);
        pendingScroll=0;
    });
    el.append(node('div',undefined,'card-top'),name,node('p',t.title,'case-method'),tags(t.flags));
    el.firstChild.append(node('span',t.platform,'platform'),node('span',statusLabel(t),'tag '+t.classification));
    for(const id of t.lineIds||[])el.append(node('p','LINE ID：'+id,'line-id'));
    el.append(node('p','最近出現 '+t.lastSeen+' · '+t.evidenceCount+' 則相關貼文','meta'),open);
    return el;
}
function reportingButton(){return button('我要回報可疑帳號',()=>showReport(),'secondary');}
function safetyTips() {
    const panel=node('section',undefined,'safety-tips');
    panel.append(node('h3','留意這些常見警訊'),tags(Object.keys(WARNINGS)),node('p','先別轉帳或點開對方傳來的付款連結。'));
    const help=node('p',undefined,'help-links');
    help.append(link('撥打 165','tel:165'),external('165 全民防騙網・檢舉','https://165.npa.gov.tw/'));
    panel.append(help);return panel;
}
// 視窗打開時多記一筆瀏覽紀錄：按返回只關視窗、留在原來的案例；填到一半的文字留著，再打開還在。
const drafts=new Map();
function openDialog(dialog,form,key) {
    const saved=drafts.get(key)||[], inputs=()=>[...form.querySelectorAll('input:not([type=file]),select,textarea')];
    inputs().forEach((el,i)=>{if(saved[i]!==undefined)el.value=saved[i];});
    form.addEventListener('input',()=>drafts.set(key,inputs().map(el=>el.value)));
    const onBack=()=>dialog.close();
    window.addEventListener('popstate',onBack);
    dialog.addEventListener('close',()=>{
        window.removeEventListener('popstate',onBack);dialog.remove();
        if(window.history.state?.scamDialog)window.history.back();
    });
    document.body.append(dialog);
    window.history.pushState({scamDialog:true},'');
    dialog.showModal();
}
function showReport() {
    const dialog=node('dialog'), heading=node('h2','我要回報可疑帳號');
    heading.id='report-title';dialog.setAttribute('aria-labelledby',heading.id);
    const form=node('form');
    form.append(node('p','不要填自己的電話、真名或地址。截圖若有他人的私密資料，請先遮蔽。回報不會直接公開。'));
    const platform=field(form,'平台',{tag:'select',options:PLATFORMS.map(x=>[x,x])});
    const account=field(form,'可疑帳號名稱或個人頁連結',{max:500});account.autocomplete='off';
    const posts=field(form,'貼文連結（選填，每行一個）',{tag:'textarea',max:3100,required:false});
    const description=field(form,'發生了什麼',{tag:'textarea',max:3000});
    const image=field(form,'截圖（選填，太大會自動縮小）',{type:'file',required:false});
    image.accept='image/png,image/jpeg,image/webp';
    submit(form,'送出回報',async ()=>{
        const file=image.files?.[0]&&await fitImage(image.files[0]);
        await api('/reports','POST',{platform:platform.value,account:account.value,posts:splitLines(posts.value),description:description.value,
            ...(file?{image:await fileData(file)}:{})});
        drafts.delete('report');
        form.replaceChildren(node('p','已收到，審核後才會公開。','notice'),button('完成',()=>dialog.close()));
        form.querySelector('button').focus();
    });
    dialog.append(heading,button('關閉',()=>dialog.close(),'secondary'),form);
    openDialog(dialog,form,'report');
}
const splitLines = value => value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
async function list(params) {
    const turn=sequence;
    const panel=box('案例列表');
    const searchForm=node('form',undefined,'lookup');
    const q=field(searchForm,'搜尋帳號、貼文或 LINE ID',{type:'search',max:500,value:searchValue,required:false});
    q.autocomplete='off';q.spellcheck=false;q.placeholder='例如：貼一個 LINE ID 或貼文網址';
    const go=node('button','搜尋');
    searchForm.append(go);searchForm.addEventListener('submit',e=>{
        e.preventDefault();searchValue=q.value.trim();listScroll.set(queryString(params),0);pendingScroll=0;route(true);
    });
    const filter=node('form',undefined,'filter');
    const platform=field(filter,'平台',{tag:'select',options:[['','全部平台'],...PLATFORMS.map(x=>[x,x])],value:params.platform||'',required:false});
    const flag=field(filter,'警訊',{tag:'select',options:[['','全部警訊'],...Object.entries(WARNINGS)],value:params.flag||'',required:false});
    const sort=field(filter,'排序',{tag:'select',options:[['last','最近出現'],['first','首次發現']],value:params.sort||'last',required:false});
    const apply=()=>{
        const next=filterParams(new URLSearchParams({platform:platform.value,flag:flag.value,sort:sort.value}));
        pendingScroll=0;
        if(queryString(next)===queryString(params))route();else location.hash=listHash(next);
    };
    filter.addEventListener('submit',e=>{e.preventDefault();apply();});filter.addEventListener('change',apply);
    const clear=()=>{searchValue='';pendingScroll=0;
        if(queryString(params))location.hash=listHash({});else route(true);};
    const tools=node('div',undefined,'list-tools');
    tools.append(reportingButton());
    const results=node('div');
    panel.append(searchForm,node('p','可貼帳號、個人頁、貼文連結、LINE ID 或 LINE 連結。搜尋字詞不會留在分享網址。','meta'),filter,tools,results);
    // 重試只換結果這一塊，搜尋框裡正在打的字不會被清掉。
    const load=async()=>{
        let cases;
        try {
            const reply=searchValue?await api('/search','POST',{q:searchValue,filters:params}):await api('/cases'+(queryString(params)?'?'+queryString(params):''));
            cases=reply.cases;
        } catch(error) {
            const message=node('p',error.message,'notice');message.setAttribute('role','alert');results.replaceChildren(message);
            if(error.retry&&turn===sequence)retryLater(load);
            return;
        }
        results.replaceChildren(...caseResults(cases,params,tools,clear));
    };
    await load();
    return panel;
}
function caseResults(cases,params,tools,clear) {
    const out=[], result=node('h3',searchValue?'搜尋結果':'公開案例');result.id='case-results';result.tabIndex=-1;
    out.push(result);
    if (!cases.length) {
        const message=searchValue?'查無紀錄，不代表這個帳號安全':queryString(params)?'沒有符合篩選的紀錄':'目前沒有公開案例';
        out.push(node('p',message,'notice'));
        if (searchValue)out.push(safetyTips());
        if (searchValue||queryString(params))out.push(button('清除篩選',clear,'secondary'));
        return out;
    }
    if(searchValue||queryString(params))tools.prepend(button('清除篩選',clear,'secondary'));
    const grid=node('div',undefined,'grid');
    for(const t of cases)grid.append(card(t,params));
    out.push(grid);return out;
}
function showAppeal(t) {
    const dialog=node('dialog'), heading=node('h2','申請更正這筆紀錄');
    heading.id='appeal-title'; dialog.setAttribute('aria-labelledby',heading.id);
    const form=node('form');
    form.append(node('p','請說明哪些內容有誤。不要填真名、電話、私訊帳號或其他可識別資料。申請不會公開。'));
    const topic=field(form,'原因類別',{tag:'select',options:Object.entries(topicNames)});
    const reason=field(form,'要更正的內容',{tag:'textarea',max:1000});
    submit(form,'送出更正申請',async ()=>{
        await api('/cases/'+encodeURIComponent(t.id)+'/appeals','POST',{topic:topic.value,reason:reason.value});
        drafts.delete('appeal/'+t.id);
        form.replaceChildren(node('p','已收到更正申請，等待人工核對。'),button('關閉',()=>dialog.close()));
        form.querySelector('button').focus();
    });
    dialog.append(heading,button('關閉',()=>dialog.close(),'secondary'),form);
    openDialog(dialog,form,'appeal/'+t.id);
}
async function detail(id,params) {
    const {case:t}=await api('/cases/'+encodeURIComponent(id));const panel=box(t.title);
    const back=link('← 回案例列表',listHash(params),'back-link');
    back.addEventListener('click',()=>{pendingScroll=listScroll.get(queryString(params))||0;});
    panel.prepend(back);
    panel.append(reportingButton());
    const accountRow=node('p',undefined,'meta'); accountRow.append(t.platform+' · ',account(t),' · 首次發現 '+t.firstSeen);
    const compare=node('div',undefined,'comparison');
    const posts=t.posts.length ? t.posts : (t.comparison||[]).map((text,i)=>({text,accountName:'舊紀錄摘要 '+(i+1)}));
    const parts=posts.map(post=>post.text.match(/[^。！？!?\r\n]+[。！？!?]*|[。！？!?]+|\r?\n/g)||[]);
    const normalize=fragment=>fragment.trim().replace(/[。！？!?]+$/u,'');
    const sets=parts.map(lines=>new Set(lines.map(normalize).filter(Boolean)));
    const hasShared=sets.some((set,i)=>[...set].some(sentence=>sets.some((other,k)=>k!==i&&other.has(sentence))));
    panel.append(accountRow,node('span',statusLabel(t),'tag '+t.classification),node('h3',comparisonHeading(hasShared)));
    posts.forEach((post,i)=>{
        const pre=node('p',undefined,'sample');
        const summary=/^摘要/.test(post.text);
        parts[i].forEach(fragment=>{
            const sentence=normalize(fragment);
            pre.append(sentence && sets.some((other,k)=>k!==i&&other.has(sentence)) ? node('mark',fragment):document.createTextNode(summary?plain(fragment):fragment));
        });
        const item=node('section'); item.append(node('h4',post.accountName));
        if(post.url)item.append(external(originalLabel('查看原貼文',post),post.url));
        item.append(pre);compare.append(item);
    });
    panel.append(compare);
    if(hasShared)panel.append(node('p','相同句子以黃色標示。原文涉及個人資料的部分會遮蔽。','meta'));
    if(t.images.length){
        const shots=node('div',undefined,'shots');
        for(const image of t.images){
            const figure=node('figure'),img=node('img');img.alt='站方把上面幾則貼文重點整理成的圖，個人資料已遮蔽'; img.loading='lazy';
            img.src=endpoint+'/cases/'+encodeURIComponent(t.id)+'/images/'+encodeURIComponent(image.id);
            const caption=node('figcaption','整理時間：'+time.format(new Date(image.capturedAt))+'（台北時間）');
            const source=t.posts.find(post=>post.url===image.sourceUrl);
            if(image.sourceUrl)caption.append(node('br'),external(originalLabel('看原文'+(source?'：'+source.accountName:''),source),image.sourceUrl));
            figure.append(img,caption);
            shots.append(figure);
        }
        panel.append(node('h3','證據整理（不是原始截圖）'),shots);
    }
    if(t.contacts.length){
        const contacts=node('ul');
        for(const contact of t.contacts){
            const item=node('li');
            item.append(contact.type==='link'?external(contact.value,contact.value):node('span','LINE ID：'+contact.value));
            contacts.append(item);
        }
        panel.append(node('h3','貼文中公開的聯絡方式'),contacts);
    }
    panel.append(node('h3','判斷依據'),node('p',plain(t.basis)),node('p','我們核對的時間：'+time.format(new Date(t.reviewedAt))+'（台北時間）','meta'),
        node('h3','處理方式'),node('p',t.handling),button('如果你被列錯了：申請更正',()=>showAppeal(t),'secondary'));
    return panel;
}
// 手機截圖常超過上限：先在瀏覽器縮到剛好放得下，一次縮一點，短邊不低於 480 點，字還看得清楚。
// 送出上限 1.1 MB；伺服器會轉存成 PNG（上限 2 MB、400 萬點），所以連轉存後的大小一起先算好。
const SEND_BYTES=1_100_000, STORE_BYTES=1_800_000, PIXELS=3_900_000, SHORT_SIDE=480;
const encode=(canvas,type,quality)=>new Promise(resolve=>canvas.toBlob(resolve,type,quality));
async function fitImage(file) {
    let picture;
    try {picture=await window.createImageBitmap(file);}catch{throw new Error('這張圖打不開，請換一張 PNG 或 JPEG 截圖。');}
    const {width,height}=picture, smallest=Math.min(1,SHORT_SIDE/Math.min(width,height));
    const canvas=node('canvas'), pen=canvas.getContext('2d',{alpha:false});
    const paint=async(source,type,quality)=>{
        pen.fillStyle='#fff';pen.fillRect(0,0,canvas.width,canvas.height);
        pen.imageSmoothingQuality='high';pen.drawImage(source,0,0,canvas.width,canvas.height);
        return encode(canvas,type,quality);
    };
    for(let scale=Math.min(1,Math.sqrt(PIXELS/(width*height)));scale>=smallest;scale*=0.9){
        canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
        const png=await paint(picture,'image/png');
        if(!png||png.size>STORE_BYTES)continue;
        if(png.size<=SEND_BYTES)return png;
        const jpeg=await encode(canvas,'image/jpeg',0.9);
        if(!jpeg||jpeg.size>SEND_BYTES)continue;
        // JPEG 還原後的細碎雜點會讓 PNG 變大，要拿還原後的圖再量一次。
        const stored=await paint(await window.createImageBitmap(jpeg),'image/png');
        if(stored&&stored.size<=STORE_BYTES)return jpeg;
    }
    throw new Error('這張圖縮小後還是太大，傳不上去。請裁到只剩要給我們看的部分，再選一次。');
}
function fileData(file) {
    return new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onerror=()=>reject(new Error('讀不到這張圖片。'));
        reader.onload=()=>resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(file);
    });
}
async function reportPanel(id) {
    const {report}=await api('/manage/reports/'+encodeURIComponent(id));
    const panel=box(report.draftId?'回報已整理':'回報待審');
    panel.append(link('回管理首頁','#manage'),node('p','這是尚未公開的原始回報。請查證並遮蔽可識別資料，再另建案例草稿。','notice'),
        node('h3',report.platform+' · '+report.account),
        node('p','回報時間：'+time.format(new Date(report.createdAt))+'（台北時間）','meta'),
        node('h3','發生了什麼'),node('p',report.description,'sample'));
    if(report.posts.length) {
        panel.append(node('h3','貼文來源'));
        for(const url of report.posts){const item=node('p');item.append(external(url,url));panel.append(item);}
    }
    if(report.hasImage){
        const image=node('img');image.alt='回報的原始截圖（僅供管理查閱）';
        image.src=endpoint+'/manage/reports/'+encodeURIComponent(id)+'/image';
        const fig=node('figure');fig.append(image);panel.append(node('h3','私人截圖'),fig);
    }
    panel.append(report.draftId?link('查看整理後的案例',adminJump(report.draftId),'button'):
        link('整理成案例草稿',adminJump('new')+'?report='+encodeURIComponent(id),'button'));
    return panel;
}
async function manage(id, query) {
    const data=await api('/manage');
    const panel=box(id==='new'?'新增草稿':id?'編輯或審核紀錄':'管理反詐紀錄');
    panel.append(link('管理首頁','#manage'));
    if(!id){
        panel.append(link('建立草稿',adminJump('new'),'button'),node('h3','回報待審'));
        const pending=data.reports.filter(r=>!r.draftId);
        if(!pending.length)panel.append(node('p','目前沒有待審回報。'));
        for(const report of pending){
            const item=node('p');
            item.append(link(report.platform+' · '+report.account,'#report/'+encodeURIComponent(report.id)),
                ' · '+time.format(new Date(report.createdAt)));
            panel.append(item);
        }
        panel.append(node('h3','案例草稿與公開紀錄'));
        for(const t of data.cases)panel.append(node('p',labels[t.state]||''),link(t.title,adminJump(t.id)));
        return panel;
    }
    const existing=id==='new'?null:await api('/manage/'+encodeURIComponent(id));
    const reportId=id==='new'?query.get('report'):null;
    const incoming=reportId?(await api('/manage/reports/'+encodeURIComponent(reportId))).report:null;
    if(incoming){
        panel.append(node('p','正在整理一筆待審回報。原始內容與截圖不會複製到公開證據。','notice'),
            link('查看原始回報（管理端）','#report/'+encodeURIComponent(reportId)));
    }
    const values=existing?.case.details || (incoming?{platform:incoming.platform}:{});
    const editable=!existing||existing.case.state==='draft';
    if(existing)panel.append(node('p','狀態：'+labels[existing.case.state],'meta'));
    if(editable){
        const form=node('form');
        const platform=field(form,'平台',{tag:'select',options:PLATFORMS.map(x=>[x,x]),value:values.platform});
        const title=field(form,'標題',{max:100,value:values.title});
        const firstSeen=field(form,'首次發現日期',{type:'date',value:values.firstSeen});
        const lastSeen=field(form,'最近出現日期',{type:'date',value:values.lastSeen||values.firstSeen});
        const flagField=node('fieldset',undefined,'flags-form');flagField.append(node('legend','警訊標籤'));
        const flagInputs=Object.entries(WARNINGS).map(([key,label])=>{
            const input=check(flagField,label);input.required=false;input.checked=(values.flags||[]).includes(key);return [key,input];
        });
        form.append(flagField);
        const accountName=field(form,'公開帳號名稱',{max:100,value:values.accountName});
        const accountUrl=field(form,'公開個人頁連結',{type:'url',max:500,value:values.accountUrl});
        const classification=field(form,'判斷狀態',{tag:'select',options:[['suspected','疑似詐騙（一般）'],['confirmed','疑似詐騙（紅字，公開前要核對證據）']],value:values.classification});
        const postFields=[], postsBox=node('div');
        postsBox.append(node('h3','貼文證據'),node('p','保留貼文全文；請遮蔽姓名、電話、地址、證件號碼，以及受害者或其他無關人士的資料。'));
        form.append(postsBox);
        function addPost(value={}){
            const group=node('fieldset'), index=postFields.length+1;
            group.append(node('legend','貼文 '+index));
            const name=field(group,'發文帳號名稱',{max:100,value:value.accountName});
            const url=field(group,'貼文連結',{type:'url',max:500,value:value.url});
            const text=field(group,'貼文全文（已遮蔽個資）',{tag:'textarea',max:12000,value:value.text});
            const record={name,url,text};postFields.push(record);postsBox.append(group);
            if(index>2) group.append(button('移除這則貼文',()=>{postFields.splice(postFields.indexOf(record),1);group.remove();addMore.disabled=false;},'secondary'));
        }
        const addMore=button('新增一則貼文',()=>{addPost();addMore.disabled=postFields.length>=6;},'secondary');
        for (const value of values.posts || [{text:values.comparison?.[0],url:values.sourceUrls?.[0]},{text:values.comparison?.[1],url:values.sourceUrls?.[1]}]) addPost(value);
        addMore.disabled=postFields.length>=6;
        form.append(addMore);
        const lines=value=>value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
        const contactIds=field(form,'對方公開的 LINE ID（每行一個，可留空）',{tag:'textarea',max:400,required:false,value:values.contacts?.filter(c=>c.type==='lineId').map(c=>c.value).join('\n')});
        const contactLinks=field(form,'對方公開的 LINE 連結（每行一個，可留空）',{tag:'textarea',max:3100,required:false,value:values.contacts?.filter(c=>c.type==='link').map(c=>c.value).join('\n')});
        const basis=field(form,'判斷依據',{tag:'textarea',max:1500,value:values.basis});
        const handling=field(form,'處理方式',{tag:'textarea',max:1000,value:values.handling});
        submit(form,'儲存草稿',async ()=>{
            const payload={platform:platform.value,title:title.value,firstSeen:firstSeen.value,lastSeen:lastSeen.value,flags:flagInputs.filter(([,input])=>input.checked).map(([key])=>key),accountName:accountName.value,accountUrl:accountUrl.value,
                classification:classification.value,posts:postFields.map(p=>({accountName:p.name.value,url:p.url.value,text:p.text.value})),
                contacts:[...lines(contactIds.value).map(value=>({type:'lineId',value})),...lines(contactLinks.value).map(value=>({type:'link',value}))],
                basis:basis.value,handling:handling.value};
            if(reportId)payload.reportId=reportId;
            const result=await api('/manage'+(existing?'/'+encodeURIComponent(id):''),existing?'PUT':'POST',payload);
            if(result.id){location.hash=adminJump(result.id);}else{await route();view.prepend(node('p','草稿已儲存。','notice'));}
        });
        panel.append(form);
    }
    if(!existing)return panel;
    panel.append(node('h3','內部來源'));
    const sourceUrls=values.posts?.map(p=>p.url)||values.sourceUrls||[];
    for(const url of sourceUrls)panel.append(node('p',url));
    panel.append(node('h3','已上傳截圖'));
    for(const image of existing.images){
        panel.append(link(time.format(new Date(image.captured_at))+'（預覽遮蔽圖）',endpoint+'/manage/'+encodeURIComponent(id)+'/images/'+encodeURIComponent(image.id)),node('p',image.source_url,'meta'));
    }
    if(editable && values.posts?.length){
        const form=node('form');const origin=field(form,'對應的原始證據',{tag:'select',options:sourceUrls.map(url=>[url,url])});
        const image=field(form,'選擇已遮蔽截圖',{type:'file'});image.accept='image/png,image/jpeg,image/webp';
        const at=field(form,'擷取時間（台北時間）',{type:'datetime-local'}), ok=check(form,'已遮蔽真名、人臉、電話、地址、證件號碼，以及留言者、受害者、按讚者的姓名和頭像。');
        submit(form,'加入遮蔽截圖',async ()=>{
            const file=await fitImage(image.files[0]);
            await api('/manage/'+encodeURIComponent(id)+'/images','POST',{image:await fileData(file),capturedAt:new Date(at.value+':00+08:00').toISOString(),redacted:ok.checked,sourceUrl:origin.value});
            await route();
        });panel.append(form);
    }
    if(data.canReview && ['draft','public'].includes(existing.case.state)){
        const form=node('form'), publishing=existing.case.state==='draft';
        form.append(node('h3',publishing?'公開前逐項核對':'下架紀錄'));
        const reviewed=publishing?check(form,'我已比對公開原文，確認帳號和聯絡方式是對方自行公開，其他個人資料已在文字和截圖中遮蔽。'):null;
        const confirmed=publishing && values.classification==='confirmed'?check(form,'我已核對足以確認的證據，不是只看貼文相同。'):null;
        const reason=publishing?null:field(form,'下架原因',{tag:'textarea',max:600});
        submit(form,publishing?'核准公開':'確認下架',async ()=>{
            await api('/manage/'+encodeURIComponent(id)+'/review','POST',publishing?{action:'publish',redactionReviewed:reviewed.checked,confirmationReviewed:confirmed?.checked===true}:{action:'withdraw',reason:reason.value});
            await route();
        });panel.append(form);
    }
    panel.append(node('h3','稽核紀錄'));
    for(const event of existing.events)panel.append(node('p',time.format(new Date(event.at))+' · '+event.actor+' · '+(actions[event.action]||'更新')+' · '+event.changed.map(x=>fields[x]||'其他').join('、')+(event.reason?' · '+event.reason:'')));
    if(data.canReview){
        panel.append(node('h3','更正申請'));
        if(!existing.appeals.length)panel.append(node('p','目前沒有更正申請。'));
        for(const appeal of existing.appeals){
            panel.append(node('p',time.format(new Date(appeal.at))+' · '+topicNames[appeal.topic]+'：'+appeal.reason));
            if(appeal.resolved_at){panel.append(node('p','已結案','meta'));continue;}
            const form=node('form'), reason=field(form,'核對結果',{tag:'textarea',max:600});
            const verdict=field(form,'核對結果',{tag:'select',options:[['no','未成立'],['yes','成立並下架（記錄帳號可能被盜用）']]});
            submit(form,'更正申請結案',async ()=>{
                await api('/manage/'+encodeURIComponent(id)+'/appeals/'+encodeURIComponent(appeal.id)+'/resolve','POST',{reason:reason.value,upheld:verdict.value==='yes'});await route();
            });panel.append(form);
        }
    }
    return panel;
}
let sequence=0;
// 訪客點到「管理入口」：說清楚這裡是做什麼的，先給回列表，再給管理員登入。
function adminOnly(params) {
    const panel=box('管理入口'), actions=node('div',undefined,'actions');
    actions.append(link('回案例列表',listHash(params),'button'),link('管理員登入','/AiHankApps/hub/','button secondary'));
    panel.append(node('p','這裡是管理員用的，看案例請回列表。','notice'),actions);
    return panel;
}
async function route(focusResults=false,quiet=false) {
    const n=++sequence,[path,qs]=location.hash.slice(1).split('?'),[mode,id]=path.split('/');
    const query=new URLSearchParams(qs), params=filterParams(query);
    const isList=mode!=='manage'&&mode!=='case'&&mode!=='report';
    currentListKey=queryString(params);
    const scrollTo=pendingScroll??(isList?listScroll.get(currentListKey)||0:0);
    pendingScroll=null;
    if(!quiet)view.replaceChildren(node('p','讀取中…'));
    try {
        const result=mode==='manage'?await manage(id,query):mode==='report'&&id?await reportPanel(id):
            mode==='case'&&id?await detail(id,params):await list(params);
        if(n!==sequence)return;
        view.replaceChildren(result);
        window.requestAnimationFrame(()=>{
            if(n!==sequence)return;
            if(focusResults===true)view.querySelector('#case-results')?.focus({preventScroll:true});
            window.scrollTo(0,scrollTo);
        });
    } catch(error) {
        if(n!==sequence)return;
        if(!isList&&error.code==='FORBIDDEN'){view.replaceChildren(adminOnly(params));return;}
        view.replaceChildren(node('p',error.message,'notice'),link('回案例列表',listHash(params)));
        if(error.retry)retryLater(()=>{pendingScroll=scrollTo;route(focusResults,true);});
    }
}
// 重新整理或按「下一頁」會停在視窗那筆紀錄，但視窗已經不在：自動退回去，免得返回要多按一次。
const skipClosedDialog=()=>{if(window.history.state?.scamDialog&&!document.querySelector('dialog[open]'))window.history.back();};
window.addEventListener('popstate',skipClosedDialog);skipClosedDialog();
window.addEventListener('hashchange',()=>route());route();
