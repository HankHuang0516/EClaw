/* global window, document, location, fetch, FileReader */
'use strict';
const view = document.querySelector('#view');
const endpoint = '/scam-records/api';
const labels = { draft:'草稿',public:'公開中',withdrawn:'已下架' };
const actions = {created:'建立草稿',edited:'更新草稿','image-added':'新增遮蔽截圖',published:'公開',withdrawn:'下架','appeal-resolved':'結束更正申請'};
const fields = {platform:'平台',title:'標題',firstSeen:'首次發現日期',comparison:'對照摘要',basis:'判斷依據',handling:'處理方式',sourceUrls:'原始證據網址',images:'截圖',state:'狀態',appeals:'更正申請'};
const errors = { ORIGIN:'請從這個網站的頁面操作。', INVALID:'內容有缺漏，或格式不符。', FORBIDDEN:'請先登入管理中樞，並確認有相應權限。', NOT_FOUND:'找不到這筆公開紀錄。', UNAVAILABLE:'目前讀不到資料，沒有確認儲存成功。', PRIVATE_TEXT:'內容含有連結、聯絡方式或可能識別個人的資料，請移除後再送。', STATE:'紀錄狀態已變更，請重新整理。', REVIEW_REQUIRED:'需要至少兩筆原始來源、一張遮蔽截圖，以及人工逐項確認。', IMAGE_LIMIT:'每筆草稿最多六張遮蔽截圖。', APPEAL_LIMIT:'這個時段的更正申請已達上限。', DUPLICATE:'同樣的更正申請已收到。' };
const topicNames = {mistaken:'紀錄有誤',compromised:'帳號曾被盜用',other:'其他更正'};
const time = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'medium',timeStyle:'short'});
const node = (tag,value,cls) => {
    const element=document.createElement(tag);
    if (value !== undefined) element.textContent=value;
    if (cls) element.className=cls;
    return element;
};
const link = (label,href,cls) => { const a=node('a',label,cls); a.href=href; return a; };
const jump = id => '#case/' + encodeURIComponent(id);
const adminJump = id => '#manage/' + encodeURIComponent(id);
function button(label,handler,cls) {
    const el=node('button',label,cls); el.type='button'; el.addEventListener('click',handler); return el;
}
async function api(route, method='GET', data) {
    const r=await fetch(endpoint+route,{method,credentials:'same-origin',cache:'no-store',...(data?{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})});
    const body=await r.json().catch(()=>({}));
    if (!r.ok) throw new Error(errors[body.error]||'目前讀不到資料。');
    return body;
}
function field(form,labelText,{tag='input',type,value,options,max,required=true}={}) {
    const label=node('label',labelText), e=node(tag);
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
        go.disabled=true;message.textContent='';
        try {await run(message);}catch(error){message.textContent=error.message;}
        finally{go.disabled=false;}
    });
}
function box(title){const panel=node('section',undefined,'panel');panel.append(node('h2',title));return panel;}
function card(t) {
    const el=node('article',undefined,'card');
    el.append(node('span','疑似手法・待查證','tag'),node('p',t.platform+' · 首次發現 '+t.firstSeen,'meta'),node('h3',t.title),
        node('p',t.evidenceCount+' 則對照摘要','meta'),link('查看證據及處理方式',jump(t.id),'button secondary'));
    return el;
}
async function list() {
    const {cases}=await api('/cases');const panel=box('案例列表');
    if (!cases.length) panel.append(node('p','目前沒有經審核公開的案例。'));
    const grid=node('div',undefined,'grid');
    for(const t of cases)grid.append(card(t));
    panel.append(grid);return panel;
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
        form.replaceChildren(node('p','已收到更正申請，等待人工核對。'),button('關閉',()=>dialog.close()));
        form.querySelector('button').focus();
    });
    dialog.append(heading,button('關閉',()=>dialog.close(),'secondary'),form);
    dialog.addEventListener('close',()=>dialog.remove());
    document.body.append(dialog);dialog.showModal();
}
async function detail(id) {
    const {case:t}=await api('/cases/'+encodeURIComponent(id));const panel=box(t.title);
    panel.prepend(link('← 回案例列表','#'));
    panel.append(node('p',t.platform+' · 首次發現 '+t.firstSeen,'meta'),node('span','疑似手法・待查證','tag'),node('h3','證據對照'));
    const compare=node('div',undefined,'comparison');
    const excerpts=t.comparison.map(x=>x.split(/\r?\n/).map(s=>s.trim()).filter(Boolean));
    excerpts.forEach((lines,i)=>{
        const pre=node('p',undefined,'sample');
        lines.forEach((line,j)=>{
            if(j)pre.append(document.createTextNode('\n'));
            pre.append(excerpts.some((other,k)=>k!==i&&other.includes(line)) ? node('mark',line):document.createTextNode(line));
        });
        const item=node('section'); item.append(node('h3','貼文摘要 '+(i+1)),pre);compare.append(item);
    });
    panel.append(compare,node('p','相同句子以黃色標示。文字經遮蔽或改寫，同文不是定案。','meta'));
    if(t.images.length){
        const shots=node('div',undefined,'shots');
        for(const image of t.images){
            const figure=node('figure'),img=node('img');img.alt='已遮蔽的證據畫面'; img.loading='lazy';
            img.src=endpoint+'/cases/'+encodeURIComponent(t.id)+'/images/'+encodeURIComponent(image.id);
            figure.append(img,node('figcaption','擷取：'+time.format(new Date(image.capturedAt))+'（台北時間）'));
            shots.append(figure);
        }
        panel.append(node('h3','證據截圖'),shots);
    }
    panel.append(node('h3','判斷依據'),node('p',t.basis),node('p','審核：'+t.reviewer+' · '+time.format(new Date(t.reviewedAt))+'（台北時間）','meta'),
        node('h3','處理方式'),node('p',t.handling),button('如果你被列錯了：申請更正',()=>showAppeal(t),'secondary'));
    return panel;
}
function fileData(file) {
    return new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onerror=()=>reject(new Error('讀不到這張圖片。'));
        reader.onload=()=>resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(file);
    });
}
async function manage(id) {
    const data=await api('/manage');
    const panel=box(id==='new'?'新增草稿':id?'編輯或審核紀錄':'管理反詐紀錄');
    panel.append(link('管理首頁','#manage'),node('p','公開文章不含可識別帳號或聯絡方式。原始來源只留在管理端。','notice'));
    if(!id){
        panel.append(link('建立草稿',adminJump('new'),'button'));
        for(const t of data.cases)panel.append(node('p',labels[t.state]||''),link(t.title,adminJump(t.id)));
        return panel;
    }
    const existing=id==='new'?null:await api('/manage/'+encodeURIComponent(id));
    const values=existing?.case.details || {};
    const editable=!existing||existing.case.state==='draft';
    if(existing)panel.append(node('p','狀態：'+labels[existing.case.state],'meta'));
    if(editable){
        const form=node('form');
        const platform=field(form,'平台',{tag:'select',options:['Threads','Facebook','Instagram','其他'].map(x=>[x,x]),value:values.platform});
        const title=field(form,'標題',{max:100,value:values.title});
        const firstSeen=field(form,'首次發現日期',{type:'date',value:values.firstSeen});
        const first=field(form,'對照摘要 A（不要填帳號）',{tag:'textarea',max:1200,value:values.comparison?.[0]});
        const second=field(form,'對照摘要 B（不要填帳號）',{tag:'textarea',max:1200,value:values.comparison?.[1]});
        const others=field(form,'其他對照摘要（每則以空白行分開，選填）',{tag:'textarea',max:5000,required:false,value:values.comparison?.slice(2).join('\n\n')});
        const basis=field(form,'判斷依據',{tag:'textarea',max:1500,value:values.basis});
        const handling=field(form,'處理方式',{tag:'textarea',max:1000,value:values.handling});
        const sources=field(form,'原始證據網址（每行一個，僅管理端）',{tag:'textarea',max:3100,required:false,value:values.sourceUrls?.join('\n')});
        submit(form,'儲存草稿',async ()=>{
            const payload={platform:platform.value,title:title.value,firstSeen:firstSeen.value,comparison:[first.value,second.value,...others.value.trim().split(/\n\s*\n/).filter(Boolean)],basis:basis.value,handling:handling.value,sourceUrls:sources.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean)};
            const result=await api('/manage'+(existing?'/'+encodeURIComponent(id):''),existing?'PUT':'POST',payload);
            if(result.id){location.hash=adminJump(result.id);}else{await route();view.prepend(node('p','草稿已儲存。','notice'));}
        });
        panel.append(form);
    }
    if(!existing)return panel;
    panel.append(node('h3','內部來源'));
    for(const url of values.sourceUrls)panel.append(node('p',url));
    panel.append(node('h3','已上傳截圖'));
    for(const image of existing.images){
        panel.append(link(time.format(new Date(image.captured_at))+'（預覽遮蔽圖）',endpoint+'/manage/'+encodeURIComponent(id)+'/images/'+encodeURIComponent(image.id)),node('p',image.source_url,'meta'));
    }
    if(editable && values.sourceUrls.length){
        const form=node('form');const origin=field(form,'對應的原始證據',{tag:'select',options:values.sourceUrls.map(url=>[url,url])});
        const image=field(form,'選擇已遮蔽截圖',{type:'file'});image.accept='image/png,image/jpeg,image/webp';
        const at=field(form,'擷取時間（台北時間）',{type:'datetime-local'}), ok=check(form,'已先遮蔽姓名、頭像、人臉、聯絡資料和其他可識別內容。');
        submit(form,'加入遮蔽截圖',async ()=>{
            const file=image.files?.[0];if(!file||file.size>1_100_000)throw new Error('請選擇小於 1.1 MB 的遮蔽圖片。');
            await api('/manage/'+encodeURIComponent(id)+'/images','POST',{image:await fileData(file),capturedAt:new Date(at.value+':00+08:00').toISOString(),redacted:ok.checked,sourceUrl:origin.value});
            await route();
        });panel.append(form);
    }
    if(data.canReview && ['draft','public'].includes(existing.case.state)){
        const form=node('form'), publishing=existing.case.state==='draft';
        form.append(node('h3',publishing?'公開前逐項核對':'下架紀錄'));
        const reviewed=publishing?check(form,'我已比對原始來源並逐張確認：公開文字、截圖及網址均不會暴露可識別資訊。'):null;
        const reason=publishing?null:field(form,'下架原因',{tag:'textarea',max:600});
        submit(form,publishing?'核准公開':'確認下架',async ()=>{
            await api('/manage/'+encodeURIComponent(id)+'/review','POST',publishing?{action:'publish',redactionReviewed:reviewed.checked}:{action:'withdraw',reason:reason.value});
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
            submit(form,'更正申請結案',async ()=>{
                await api('/manage/'+encodeURIComponent(id)+'/appeals/'+encodeURIComponent(appeal.id)+'/resolve','POST',{reason:reason.value});await route();
            });panel.append(form);
        }
    }
    return panel;
}
let sequence=0;
async function route(){
    const n=++sequence,[mode,id]=location.hash.slice(1).split('/');
    view.replaceChildren(node('p','讀取中…'));
    try{
        const result=mode==='manage'?await manage(id):mode==='case'&&id?await detail(id):await list();
        if(n===sequence)view.replaceChildren(result);
    }catch(error){
        if(n===sequence)view.replaceChildren(node('p',error.message,'notice'),link('回案例列表','#'));
    }
}
window.addEventListener('hashchange',route);route();
