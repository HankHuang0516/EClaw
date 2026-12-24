'use strict';
/* 只夠跑靜態頁行為測試的小型瀏覽器：元素樹、事件、瀏覽紀錄。要真的看畫面請開瀏覽器。 */
const vm=require('node:vm');

class El {
    constructor(tag,text='') { Object.assign(this,{tagName:tag.toUpperCase(),children:[],parentElement:null,own:text,style:{},dataset:{},attrs:{},handlers:{},hidden:false,disabled:false,value:'',className:'',id:''}); }
    get textContent() { return this.own+this.children.map(c=>c.textContent).join(''); }
    set textContent(v) { this.children=[]; this.own=String(v); }
    get innerHTML() { return this.textContent; }
    set innerHTML(v) { this.textContent=v; }
    get firstChild() { return this.children[0]||null; }
    get isConnected() { return true; }
    get classList() {
        const all=()=>new Set(this.className.split(/\s+/).filter(Boolean)), save=s=>{this.className=[...s].join(' ');};
        return {contains:c=>all().has(c),add:(...n)=>{const s=all();n.forEach(c=>s.add(c));save(s);},remove:(...n)=>{const s=all();n.forEach(c=>s.delete(c));save(s);},
            toggle:(c,on=!all().has(c))=>{const s=all();if(on)s.add(c);else s.delete(c);save(s);}};
    }
    put(items,front) {
        const list=items.map(x=>typeof x==='string'?new El('#text',x):x);
        for(const x of list){x.remove();x.parentElement=this;}
        this.children=front?[...list,...this.children]:[...this.children,...list];
    }
    append(...x) { this.put(x); }
    prepend(...x) { this.put(x,true); }
    appendChild(x) { this.put([x]); return x; }
    replaceChildren(...x) { this.children=[];this.own='';this.put(x); }
    remove() { if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(c=>c!==this);this.parentElement=null; }
    setAttribute(k,v) { this.attrs[k]=String(v); }
    addEventListener(type,fn) { (this.handlers[type]||=[]).push(fn); }
    fire(type,event={}) { const e={preventDefault(){},target:this,...event};this['on'+type]?.(e);for(const fn of this.handlers[type]||[])fn(e); }
    click() { if(!this.disabled)this.fire('click'); }
    focus() {}
    showModal() { this.open=true; }
    close() { if(!this.open)return;this.open=false;this.fire('close'); }
    all() { return this.children.flatMap(c=>[c,...c.all()]); }
    matches(sel) {
        const [,tag,rest]=/^([a-z0-9]*)(.*)$/i.exec(sel.replace(/:not\([^)]*\)|\[[^\]]*\]/g,''));
        if(sel.includes('[open]')&&!this.open)return false;
        if(tag&&this.tagName!==tag.toUpperCase())return false;
        return (rest.match(/[.#][\w-]+/g)||[]).every(p=>p[0]==='#'?this.id===p.slice(1):this.classList.contains(p.slice(1)));
    }
    querySelectorAll(sel) { return this.all().filter(e=>e.tagName!=='#TEXT'&&sel.split(',').some(s=>e.matches(s.trim()))); }
    querySelector(sel) { return this.querySelectorAll(sel)[0]||null; }
}
/** 開一個分頁：entries 是這個分頁的瀏覽紀錄，left 代表已經離開網站。canvas(畫布,格式) 回傳轉出來的檔；globals 補上頁面會用到的其他東西。 */
function openTab({ids=[],stored={},fetch,now,canvas,globals={}}={}) {
    const tab={left:false,storage:{...stored},timers:[],spoken:[]};
    let entries=[{hash:'',state:null}], pos=0;
    tab.load=(code,setup=()=>{})=>{
        const document=new El('document'), listeners={};
        const make=(tag,id)=>{const e=new El(tag);e.id=id;document.append(e);return e;};
        ids.forEach(id=>make('div',id));
        document.body=make('body','');document.createElement=t=>Object.assign(new El(t),t==='canvas'&&{getContext:()=>({fillRect(){},drawImage(){}}),toBlob(done,type){done(canvas(this,type));}});document.createTextNode=t=>new El('#text',t);
        document.getElementById=id=>document.all().find(e=>e.id===id)||null;
        setup(document,El);
        const emit=(type,e={})=>{for(const fn of [...listeners[type]||[]])fn({preventDefault(){},...e});};
        const go=to=>{
            const from=entries[pos];
            if(to<0){tab.left=true;emit('pagehide');return;}
            if(to>=entries.length)return;
            pos=to;emit('popstate',{state:entries[pos].state});
            if(entries[pos].hash!==from.hash)emit('hashchange');
        };
        const push=(hash,state)=>{entries=[...entries.slice(0,pos+1),{hash,state}];pos++;};
        const history={get state(){return entries[pos].state;},pushState:s=>push(entries[pos].hash,structuredClone(s)),
            replaceState:s=>{entries[pos]={...entries[pos],state:structuredClone(s)};},back:()=>go(pos-1),forward:()=>go(pos+1)};
        const location={get hash(){return entries[pos].hash;},set hash(v){const h=v==='#'?'':v;if(h===entries[pos].hash)return;push(h,null);emit('hashchange');},reload(){}};
        const setTimeout=(fn,ms)=>{const t={fn,ms};tab.timers.push(t);return t;}, clearTimeout=t=>{tab.timers=tab.timers.filter(x=>x!==t);};
        const localStorage={getItem:k=>tab.storage[k]??null,setItem:(k,v)=>{tab.storage[k]=String(v);},removeItem:k=>{delete tab.storage[k];}};
        class Audio extends El{constructor(){super('audio');}play(){tab.spoken.push(/voice\/(.+)\.mp3/.exec(this.src)[1]);const end=this.onended;tab.timers.push({fn:()=>end(),ms:0});return Promise.resolve();}pause(){}load(){}removeAttribute(){}}
        const window={document,history,location,localStorage,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},scrollY:0,
            scrollTo(_x,y){window.scrollY=y;},requestAnimationFrame:fn=>fn(),addEventListener:(t,fn)=>{(listeners[t]||=[]).push(fn);},removeEventListener:(t,fn)=>{listeners[t]=(listeners[t]||[]).filter(x=>x!==fn);}};
        class Clock extends Date{constructor(...a){super(...(a.length?a:[now?now():Date.now()]));}static now(){return now?now():Date.now();}}
        Object.assign(window,globals);
        vm.runInNewContext(code,{...window,window,Audio,fetch,URLSearchParams,URL,Intl,FileReader:globals.FileReader,Date:Clock,console,Promise,structuredClone});
        Object.assign(tab,{document,window,emit,back:()=>history.back(),forward:()=>history.forward(),get:id=>document.getElementById(id)});
        return tab;
    };
    /** 執行目前排隊的計時器（只跑一輪）。 */
    tab.tick=()=>{const due=tab.timers;tab.timers=[];due.forEach(t=>t.fn());};
    return tab;
}
module.exports={El,openTab};
