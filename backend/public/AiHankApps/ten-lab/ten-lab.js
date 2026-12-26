'use strict';
/* 湊十實驗室 #912：無角色、無注音標示；老師配音 voice/<id>.mp3（Mac 老師模型），缺檔只顯示文字、不用合成聲音。配音排隊一句一句播，使用者按別的就停掉前一句。 */
function questionPool(level,op){
  const out=[];
  if(op==='sub'){ /* 破十：個位不夠減才拆十，答案不為負；個位 0 不出（沒有先放著的圓點） */
    const tens=level===1?[1]:[2,3,4,5,6,7,8,9];
    for(const t of tens)for(let o=1;o<=8;o++)for(let b=o+1;b<=9;b++)out.push({a:t*10+o,b});
    return out;
  }
  if(level===1){for(let a=6;a<=9;a++)for(let b=2;b<=9;b++)if(a+b>=11&&a+b<=18)out.push({a,b});}
  else{for(let a=16;a<=99;a++){if(a%10<6)continue;for(let b=2;b<=9;b++)if(a%10+b>=11&&a%10+b<=18&&a+b<=99)out.push({a,b});}}
  return out;
}
function answerOf(a,b,op){return op==='sub'?a-b:a+b;}
function targetOf(a,b,op){return op==='sub'?b:10-a%10;} /* 要點走／放進的顆數 */
function makeRound(level,rng,op){
  rng=rng||Math.random;
  const pool=questionPool(level,op).slice();
  for(let i=pool.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]];}
  const round=[],used=new Set();
  for(const q of pool){
    if(round.length>=10)break;
    const key=q.a+(op==='sub'?'-':'+')+q.b,rev=q.b+(op==='sub'?'-':'+')+q.a;
    if(used.has(key)||used.has(rev))continue;
    const prev=round[round.length-1];
    if(prev&&targetOf(prev.a,prev.b,op)===targetOf(q.a,q.b,op))continue;
    round.push(q);used.add(key);
  }
  return round;
}
/* 算式只能在 + − = 前面換行：符號和後面的數字黏在一起（不斷行空格），第二行才不會被看成另一題。 */
function eqText(t){return t.replace(/([+−=]) /g,'$1\u00a0');}
/* 減法的拆法，跟圖一樣是「幾個十＋十格框的 10＋個位」；\n 在手機上換行，寬螢幕接成一行。 */
function subFormula(a,b){
  const tens=Math.floor(a/10)-1,ones=a%10;
  return `${a} − ${b}\n= ${tens?tens*10+' + ':''}10 − ${b}${ones?' + '+ones:''}`;
}
function subFormulaNote(a,b){
  const tens=Math.floor(a/10)-1,ones=a%10,add=[];
  if(ones)add.push(`個位 ${ones}`);
  if(tens)add.push(`${tens} 個十`);
  const say=add.map((x,i)=>`，${i===add.length-1?'再加':'加'}${/^\d/.test(x)?' ':''}${x}`).join('');
  return `從 10 裡拿走 ${b}，剩下 ${10-b}${say}`.replace(/ /g,'\u00a0'); /* 只在逗號後面換行 */
}
/* 湊滿十之後的三個選項：正解、差 1、再一個算法上的錯（少進位、多進位、忘了扣掉拿去湊的那幾個）。順序隨機。 */
function makeChoices(a,b,rng,op){
  rng=rng||Math.random;
  const total=answerOf(a,b,op),taken=10-a%10,any=list=>list[Math.floor(rng()*list.length)];
  const near=any([total-1,total+1].filter(n=>n>0&&n<100));
  const slip=op==='sub'
    ? any([total+10,total-(a%10),total+b].filter(n=>n>0&&n<100&&n!==total&&Math.abs(n-total)!==1)) /* 沒退位、忘了加個位、忘了從十拿走 */
    : any([total-10,total+10,...(taken>1?[total+taken]:[])].filter(n=>n>0&&n<100));
  const out=[total,near,slip];
  for(let i=2;i>0;i--){const j=Math.floor(rng()*(i+1));[out[i],out[j]]=[out[j],out[i]];}
  return out;
}
/* right＝答對：第一次就選對，而且老師沒有陪做（同一題按 3 次提示老師會陪做一顆）。 */
function starsFor(right,total){const r=total?right/total:0;return r>=0.9?3:r>=0.7?2:1;}
/* 玩到一半的那一輪：從瀏覽器存檔讀回來，先確認每一欄都合理才接著玩，不合理就當作沒有。 */
function validCur(c){
  if(!c||typeof c!=='object'||![1,2].includes(c.level)||!['round','challenge'].includes(c.mode))return null;
  if(c.op!==undefined&&!['add','sub'].includes(c.op))return null;
  const op=c.op||'add'; /* 舊存檔沒有 op，就是加法 */
  if(!Array.isArray(c.round)||!c.round.length||c.round.length>10)return null;
  const pool=new Set(questionPool(c.level,op).map(q=>q.a+(op==='sub'?'-':'+')+q.b)),n=v=>Number.isInteger(v)&&v>=0;
  if(!c.round.every(q=>q&&pool.has(q.a+(op==='sub'?'-':'+')+q.b)))return null;
  /* 12/25 以前的半輪沒有這些欄位：前面幾題沒問過答案，接著玩會算不準，當作沒有 */
  if(![c.idx,c.placed,c.hints,c.solved,c.right,c.retry,c.coach,c.used].every(n)||c.idx>=c.round.length)return null;
  const {a,b}=c.round[c.idx],need=targetOf(a,b,op),full=c.placed===need;
  if(c.placed>need||typeof c.answered!=='boolean'||!Array.isArray(c.choices)||!Array.isArray(c.wrong))return null;
  if(full?c.choices.length!==3||new Set(c.choices).size!==3||!c.choices.every(n)||!c.choices.includes(answerOf(a,b,op)):c.answered)return null;
  if(!c.wrong.every(x=>x!==answerOf(a,b,op)&&c.choices.includes(x)))return null;
  if(c.mode==='challenge'&&!(c.left>0&&c.left<=60000))return null;
  return c;
}
const TenLab={questionPool,makeRound,makeChoices,starsFor,validCur,answerOf,targetOf,eqText,subFormula,subFormulaNote};
if(typeof module!=='undefined'&&module.exports)module.exports=TenLab;
if(typeof document!=='undefined'){
const $=id=>document.getElementById(id);
const store={load(){try{return JSON.parse(localStorage.getItem('ten-lab-v1'))||{}}catch(e){return{}}},save(s){try{localStorage.setItem('ten-lab-v1',JSON.stringify(s))}catch(e){}}};
let S=Object.assign({rounds:{1:0,2:0},best:{1:0,2:0},challengeOpen:false,stats:{played:0,correct:0,byLevel:{1:{p:0,c:0},2:{p:0,c:0}},errors:{need:0,split:0,rest:0,carry:0},days:{}},
  answers:{played:0,right:0,retry:0,coach:0,hints:0,byLevel:{1:{played:0,right:0},2:{played:0,right:0}}}},store.load());
/* stats 是還沒問答案時的紀錄，保留不改（只有 days 練習日期繼續記）；answers 從問答案開始算。 */
let level=1,op='add',round=[],idx=0,placed=0,hints=0,mode='round',deadline=0,timerId=null,done=false;
/* 這一輪：solved 選對的題數、right 答對、retry 多試才對、coach 老師陪做、used 按提示的次數 */
let solved=0,right=0,retry=0,coach=0,used=0;
/* 這一題：三個選項、選錯過的、選對了沒；tapFrom 之前的點擊不算（畫面剛換，手還在連點） */
let choices=[],wrong=[],answered=false,tapFrom=0,lastTap=0;
let at='home',homeY=0,turn=0,hasResult=false;/* turn：換題或離開就加一，之前排的動畫和配音不再執行 */
/* 配音佇列：同一時間只播一句，播完（或缺檔）才播下一句；使用者按任何東西先停掉目前這句與佇列。 */
const VOICE_V='1226d';/* 換配音就改這個：檔案還沒上時的 404 會被瀏覽器記 4 小時 */
const voiceQueue=[];let voiceAudio=null,voicePlaying=false,welcomePending=false;
function stopVoice(){voiceQueue.length=0;if(voiceAudio){voiceAudio.pause();voiceAudio.removeAttribute('src');voiceAudio.load();}voicePlaying=false;}
/* 手機橫放時 CSS 會蓋上「請把手機轉直」（條件跟 ten-lab.css 同一句）：停掉原本的配音，念一次這句，按「點我聽」再念；其他句先不念。題目和圓點都不動。 */
const lying=window.matchMedia?window.matchMedia('(orientation:landscape) and (max-height:499px) and (pointer:coarse)'):{matches:false};
function turned(){stopVoice();if(lying.matches)setTimeout(()=>{if(lying.matches)say('turn-phone');},90);}
if(lying.addEventListener)lying.addEventListener('change',turned);
$('rotateSay').onclick=()=>say('turn-phone');
function say(id,text){
  if(text)$($('doneView').hidden?'bubble':'askText').textContent=text;
  if(lying.matches&&id!=='turn-phone'){if(id==='welcome')welcomePending=true;return;}
  voiceQueue.push(id);pumpVoice();
}
function pumpVoice(){
  if(voicePlaying||!voiceQueue.length)return;
  const id=voiceQueue.shift();voicePlaying=true;
  if(!voiceAudio)voiceAudio=new Audio();
  const a=voiceAudio;let advanced=false;
  const next=()=>{if(advanced)return;advanced=true;voicePlaying=false;pumpVoice();};
  a.onended=next;a.onerror=next;
  a.src='voice/'+id+'.mp3?v='+VOICE_V;
  const p=a.play();
  if(p&&p.catch)p.catch(()=>{if(id==='welcome')welcomePending=true;next();});
}
document.addEventListener('pointerdown',()=>{
  lastTap=Date.now();
  stopVoice();
  if(welcomePending&&!lying.matches){welcomePending=false;if(at==='home')say('welcome','歡迎來到湊十實驗室！先選一年級還是二年級。');}
},true);
function show(id){at=id;['home','game','result','parent'].forEach(x=>$(x).hidden=x!==id);window.scrollTo(0,id==='home'?homeY:0);}
/* 返回＝回到上一步：離開選階畫面時多記一筆瀏覽紀錄，手機或瀏覽器的返回會先回到選階，不會直接離開網站；畫面上的返回走同一條路。 */
function enter(id){
  const st={tenLab:id};
  if(at==='home'){homeY=window.scrollY;history.pushState(st,'');}else history.replaceState(st,'');
  show(id);
}
let backAt=0;/* 連點兩下只退一步，不然第二下會離開網站 */
function goBack(){
  if(Date.now()-backAt<700)return;backAt=Date.now();
  if(history.state&&history.state.tenLab)history.back();else toHome();
}
function toHome(){stopVoice();leaveGame();show('home');refreshHome();}
function saveCur(){S.cur={mode,level,op,round,idx,placed,hints,choices,wrong,answered,solved,right,retry,coach,used,left:mode==='challenge'?Math.max(0,deadline-Date.now()):0};store.save(S);}
function leaveGame(){if(at!=='game')return;saveCur();clearInterval(timerId);turn++;}
window.addEventListener('popstate',e=>{
  const id=e.state&&e.state.tenLab;
  if(id==='game'&&validCur(S.cur)){stopVoice();resume();}
  else if(id==='parent'){stopVoice();show('parent');renderParent();}
  else if(id==='result'&&hasResult){stopVoice();show('result');}
  else toHome();
});
window.addEventListener('pagehide',()=>{if(at==='game')saveCur();});
window.addEventListener('pageshow',e=>{if(e.persisted&&at==='game')resume();});
function bead(color){const d=document.createElement('span');d.className='dot '+color;d.setAttribute('aria-hidden','true');return d;}
function buildDemo(){
  const f=$('demoFrame');f.innerHTML='';
  if(op==='sub'){ /* 13-5：拆出的 10 顆藍點，5 顆拿走打叉、5 顆留下 */
    for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell';
      const d=bead('blue');if(i>=5)d.classList.add('removed');c.appendChild(d);f.appendChild(c);}
    return;
  }
  for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell'+(i>=8?' empty':'');
    if(i<8)c.appendChild(bead('blue'));else c.textContent='?';f.appendChild(c);}
}
function setOp(n){
  op=n;
  document.querySelectorAll('.op').forEach(x=>{const on=x.dataset.op===n;x.classList.toggle('selected',on);x.setAttribute('aria-checked',on);});
  const sub=n==='sub';
  $('homeSub').textContent=sub?'拆出 1 個十，再點走圓點！':'把 10 個 1，變成 1 根十棒！';
  $('demoCard').setAttribute('aria-label',sub?'示範：13 減 5 等於 10 減 5 加 3 等於 8':'示範：8 加 5 等於 10 加 3 等於 13');
  $('demoEq').textContent=eqText(sub?'13 − 5 = 10 − 5 + 3 = 8':'8 + 5 = 10 + 3 = 13');
  $('lv1Main').textContent=sub?'20 以內破十':'20 以內湊十';
  $('lv1Sub').textContent=sub?'十幾 − 一位數（退位）':'一位數 + 一位數（進位）';
  $('lv1Ex').textContent=sub?'13−5':'8+5';
  $('lv2Main').textContent=sub?'兩位數 − 一位數':'兩位數 + 一位數';
  $('lv2Sub').textContent=sub?'先拆出十，再拿走':'先湊滿十，再加剩下的';
  $('lv2Ex').textContent=sub?'32−5':'28+5';
  buildDemo();
}
function confetti(el){
  el.innerHTML='';const colors=['#ff8a00','#25b96b','#2f9be8','#f4537c','#7a5fc0','#ffb400'];
  for(let i=0;i<42;i++){const p=document.createElement('i');
    p.style.left=(Math.random()*98)+'%';p.style.top=(-4-Math.random()*8)+'%';
    p.style.background=colors[i%colors.length];p.style.animationDelay=(Math.random()*0.7)+'s';
    el.appendChild(p);}
}
function refreshHome(){
  $('challengeBtn').disabled=!S.challengeOpen;
  $('challengeNote').textContent=S.challengeOpen?'60 秒':'玩一輪、少按提示就打開';
  const c=validCur(S.cur),re=$('resumeBtn'),st=$('startBtn');
  re.hidden=!c;
  if(c)re.textContent=c.mode==='challenge'?`繼續挑戰（還剩 ${Math.ceil(c.left/1000)} 秒）`:`繼續玩（${c.op==='sub'?'減法':'加法'}${c.level===1?'一':'二'}年級第 ${c.idx+1} 題）`;
  st.textContent=c?'玩新的一輪':'開始玩';st.classList.toggle('primary',!c);st.classList.toggle('secondary',!!c);
  $('homeProgress').textContent=`一年級完成 ${S.rounds[1]} 輪・最佳 ${S.best[1]} 星\n二年級完成 ${S.rounds[2]} 輪・最佳 ${S.best[2]} 星`;
}
function setLevel(n){level=n;document.querySelectorAll('.level').forEach(x=>{const on=+x.dataset.level===n;x.classList.toggle('selected',on);x.setAttribute('aria-checked',on)});}
document.querySelectorAll('.level').forEach(b=>b.onclick=()=>{
  setLevel(+b.dataset.level);
  if(op==='sub')say(level===1?'sub-level1':'sub-level2',level===1?'一年級，二十以內的破十減法。':'二年級，兩位數減一位數，不夠減要拆十。');
  else say(level===1?'level1':'level2',level===1?'一年級，二十以內的湊十加法。':'二年級，兩位數加一位數，滿十要進位。');
});
document.querySelectorAll('.op').forEach(b=>b.onclick=()=>{
  setOp(b.dataset.op);
  say(op==='sub'?'op-sub':'op-add',op==='sub'?'減法，破十。先拆出十，再點走圓點。':'加法，湊十。把圓點拖進十格框，湊滿十。');
});
function start(m){
  mode=m;round=makeRound(level,undefined,op);idx=0;solved=right=retry=coach=used=0;enter('game');clearInterval(timerId);
  if(mode==='challenge'){runTimer(60000);say('challenge-go','一分鐘能完成幾題？');}
  else say('start','開始玩！');
  renderQ();
}
/* 接著上次那一題：題目、已放的圓點、三個選項、答對的題數、挑戰剩下的秒數都照離開時的樣子。 */
function resume(){
  const c=validCur(S.cur);if(!c)return;
  if(at!=='game')show('game');
  mode=c.mode;setOp(c.op||'add');setLevel(c.level);round=c.round;idx=c.idx;({solved,right,retry,coach,used}=c);clearInterval(timerId);
  if(mode==='challenge')runTimer(c.left);
  renderQ(c);
}
/* 手機橫放蓋著「請把手機轉直」時，限時挑戰的秒數停住；轉直就接著算。 */
let held=0;
function runTimer(ms){held=0;deadline=Date.now()+ms;clearInterval(timerId);timerId=setInterval(tick,250);}
function tick(){
  if(lying.matches){held=held||deadline-Date.now();deadline=Date.now()+held;return;}
  held=0;
  const left=Math.max(0,Math.ceil((deadline-Date.now())/1000));$('timer').textContent='⏱ '+left+' 秒';if(left<=0){clearInterval(timerId);finish(true);}}
function q(){return round[idx];}
function renderQ(from){
  const {a,b}=q(),need=targetOf(a,b,op),rest=op==='sub'?a%10:b-need;placed=0;hints=from?from.hints:0;done=false;turn++;
  choices=from?from.choices:[];wrong=from?from.wrong:[];answered=!!from&&from.answered;
  $('playView').hidden=false;$('doneView').hidden=true;
  $('qInfo').textContent=mode==='challenge'?`第 ${idx+1} 題`:`第 ${idx+1} / 10 題`;
  stars();
  if(mode!=='challenge')$('timer').textContent='';
  const frame=$('frame'),tray=$('tray');frame.innerHTML='';tray.innerHTML='';
  if(op==='sub'){
    const ones=a%10,tens=Math.floor(a/10)-1; /* 拆出一個十：剩下 tens 根十棒＋十格框 10 顆＋個位 ones 顆 */
    $('equation').textContent=eqText(`${a} − ${b} = ?`);
    $('needText').textContent=`還要拿走 ${need} 個`;
    $('trayHint').textContent=`個位 ${ones} 個先放著`;
    $('formulaMain').textContent=eqText(subFormula(a,b));
    $('formulaSub').textContent=subFormulaNote(a,b);
    for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell';c.dataset.i=i;
      const d=document.createElement('button');d.className='dot blue';d.setAttribute('aria-label','藍色圓點，點一下拿走');
      d.onclick=()=>toggleRemove(d);c.appendChild(d);frame.appendChild(c);}
    $('numRow').classList.toggle('withTens',tens>0);
    ['tensNow','tensLabel','onesLabel'].forEach(id=>{$(id).hidden=!tens;});
    $('tensNow').innerHTML='';addBars($('tensNow'),tens);
    $('tensLabel').textContent=`${tens} 個十`;$('onesLabel').textContent='拆出的 10';
    for(let i=0;i<ones;i++){const d=bead('orange');d.classList.add('stay');tray.appendChild(d);}
    const back=from?from.placed:0;
    [...frame.querySelectorAll('.dot')].slice(0,back).forEach(d=>{d.classList.add('removed');placed++;});
    if(back&&placed<need)$('needText').textContent=`還要拿走 ${need-placed} 個`;
    if(placed>=need){done=true;showDone();if(answered)say(sumId(answerOf(a,b,op)));else say('sub-ask',SUB_ASK);return;}
    saveCur();
    say(`sub-q-${a}-${b}`,`先拆出 10，點走 ${b} 個圓點！`);
    return;
  }
  $('equation').textContent=eqText(`${a} + ${b} = ?`);
  $('needText').textContent=`還差 ${need} 個`;
  $('trayHint').textContent=`拖 ${need} 個上去，或點一下`;
  $('formulaMain').textContent=eqText(`${a} + ${need} + ${rest}`);
  $('formulaSub').textContent=`先拿 ${need} 個湊十，剩下 ${rest} 個`;
  for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell'+(i>=a%10?' empty':'');c.dataset.i=i;
    if(i<a%10)c.appendChild(bead('blue'));else c.textContent='?';frame.appendChild(c);}
  /* 二年級：原本就有的幾個十先擺在十格框旁邊，孩子才看得出 49 是 4 個十和 9 個一 */
  const tens=Math.floor(a/10);
  $('numRow').classList.toggle('withTens',tens>0);
  ['tensNow','tensLabel','onesLabel'].forEach(id=>{$(id).hidden=!tens;});
  $('tensNow').innerHTML='';addBars($('tensNow'),tens);
  $('tensLabel').textContent=`${tens} 個十`;$('onesLabel').textContent=`${a%10} 個一`;
  for(let i=0;i<b;i++)tray.appendChild(makeDot());
  const back=from?from.placed:0;
  for(let i=0;i<back;i++)drop(tray.firstChild);
  if(back)$('needText').textContent=`還差 ${need-placed} 個`;
  if(placed>=need){done=true;showDone();if(answered)say(`sum-${a+b}`);else say('ask',ASK);return;}
  saveCur();
  say(`q-${a}-${b}`,'把圓點拖進十格框，湊滿 10！');
  if(idx===0)say('drag');   // 只念出來：「或點一下」畫面上已經寫在圓點旁邊，不再重複
}
function sumId(n){return n>=11&&n%10>=1&&n%10<=8?`sum-${n}`:`sub-sum-${n}`;} /* 已有老師錄音的答案沿用，缺的列清單交 Mac */
function toggleRemove(d){
  if(done)return;
  stopFlash();
  const need=q().b;
  if(d.classList.contains('removed')){d.classList.remove('removed');placed--;
    $('needText').textContent=`還要拿走 ${need-placed} 個`;
    say(`sub-need-${need-placed}`,`還要拿走 ${need-placed} 個。`);saveCur();return;}
  if(placed>=need)return;
  d.classList.add('removed');placed++;
  if(placed<need){$('needText').textContent=`還要拿走 ${need-placed} 個`;say(`sub-need-${need-placed}`,`還要拿走 ${need-placed} 個。`);}
  else synthesize();
  saveCur();
}
function addBars(el,n){for(let i=0;i<n;i++){const bar=document.createElement('div');bar.className='bar';el.appendChild(bar);}}
function makeDot(){
  const d=document.createElement('button');d.className='dot orange';d.setAttribute('aria-label','圓點，點一下放進十格框');
  let dragged=false;
  d.onclick=()=>{if(dragged){dragged=false;return;}if(d.parentElement.id==='tray')place(d);else unplace(d);};
  d.onpointerdown=e=>{dragged=false;if(d.parentElement.id!=='tray'||done)return;e.preventDefault();d.setPointerCapture(e.pointerId);
    const move=ev=>{if(Math.abs(ev.clientX-e.clientX)+Math.abs(ev.clientY-e.clientY)>8)dragged=true;
      d.style.transform=`translate(${ev.clientX-e.clientX}px,${ev.clientY-e.clientY}px)`;d.style.zIndex=5;};
    const up=ev=>{d.removeEventListener('pointermove',move);d.removeEventListener('pointerup',up);d.style.transform='';d.style.zIndex='';
      if(!dragged)return;
      const r=$('frame').getBoundingClientRect();
      if(ev.clientX>=r.left&&ev.clientX<=r.right&&ev.clientY>=r.top&&ev.clientY<=r.bottom)place(d);
      else say('again','差一點，先湊滿十，再試一次。');};
    d.addEventListener('pointermove',move);d.addEventListener('pointerup',up);};
  return d;
}
function drop(d){
  const cell=[...$('frame').children].find(c=>c.classList.contains('empty'));
  if(!cell)return false;
  cell.classList.remove('empty');cell.textContent='';cell.appendChild(d);d.classList.add('placed');placed++;return true;
}
function place(d){
  const need=10-q().a%10;
  if(done||placed>=need)return;
  stopFlash();
  if(!drop(d))return;
  if(placed<need){$('needText').textContent=`還差 ${need-placed} 個`;say(`need-${need-placed}`,`還差 ${need-placed} 個。`);}
  else synthesize();
  saveCur();
}
function unplace(d){if(done)return;const cell=d.parentElement;d.classList.remove('placed');$('tray').appendChild(d);placed--;
  const{a}=q(),need=10-a%10;
  if(cell&&cell.classList.contains('cell')){cell.classList.add('empty');cell.textContent='?';}
  $('needText').textContent=`還差 ${need-placed} 個`;
  /* 自己拿回來不是答錯，只說還差幾個 */
  say(`need-${need-placed}`,`還差 ${need-placed} 個。`);replay();saveCur();}
/* 照裝置當地日期記；用 toISOString 會變成格林威治時間，台灣早上 8 點前玩會算成前一天 */
function localDay(d){return[d.getFullYear(),d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,'0')).join('-');}
function synthesize(){
  done=true;const mine=turn;choices=makeChoices(q().a,q().b,undefined,op);
  if(op==='sub'){
    const {a,b}=q();
    $('needText').textContent='拿完了！';
    say(`sub-done-${b}`,`拿完了！十減${'一二三四五六七八九'[b-1]}，剩下${'一二三四五六七八九'[10-b-1]}。`);
    setTimeout(()=>{
      if(mine!==turn||at!=='game')return;
      showDone();
      say('sub-ask',SUB_ASK);
    },950);
    return;
  }
  $('needText').textContent='湊滿 10 了！';
  [...$('frame').querySelectorAll('.dot')].forEach(d=>{d.classList.remove('blue','orange');d.classList.add('green');});
  say('full','湊滿十了！十個一，合成一根十棒。');
  setTimeout(()=>{
    if(mine!==turn||at!=='game')return;
    showDone();
    say('carry','十棒飛到十位。');
    say('ask',ASK);
  },950);
}
const ASK='合起來是多少？選一個答案。';
const SUB_ASK='剩下多少？選一個答案。';
/* 三個答案按鈕，一出現就能按（不用等配音念完；只有手還在連點時，擋掉剛換畫面的那一下）。選錯的留在原位變淡，不能再選 */
function drawChoices(){
  const box=$('choices'),now=Date.now();box.innerHTML='';tapFrom=now-lastTap<400?now+400:0;
  choices.forEach(n=>{const c=document.createElement('button');c.className='choice';c.textContent=n;c.disabled=wrong.includes(n);c.onclick=()=>pick(c,n);box.appendChild(c);});
}
function pick(c,n){
  if(answered||Date.now()<tapFrom)return;
  const total=answerOf(q().a,q().b,op),first=!wrong.length,coached=hints>=3;
  if(n!==total){
    wrong.push(n);c.disabled=true;c.classList.add('miss');
    ['tensBox','onesBox'].forEach(id=>{const e=$(id);e.classList.remove('blink');void e.offsetWidth;e.classList.add('blink');});
    if(op==='sub')say('sub-wrong','差一點，看看剩下的十位和個位，再選一次。');else say('wrong','差一點，看看十位和個位，再選一次。');saveCur();return;
  }
  answered=true;
  const ok=first&&!coached,A=S.answers,L=A.byLevel[level],day=localDay(new Date());
  solved++;A.played++;L.played++;
  if(ok){right++;A.right++;L.right++;}
  if(!first){retry++;A.retry++;}
  if(coached){coach++;A.coach++;}
  S.stats.days[day]=(S.stats.days[day]||0)+1;
  saveCur();reveal();confetti($('confetti'));
  say('right','答對了，你真棒！');say(op==='sub'?sumId(total):`sum-${total}`);
}
/* 選對之後：等式寫完整、換成「下一題」 */
function reveal(){
  const{a,b}=q(),need=10-a%10;
  $('doneEq').textContent=eqText(op==='sub'?`${subFormula(a,b)} = ${a-b}`:`${a} + ${b} = ${a+need} + ${b-need} = ${a+b}`);
  $('doneEq').classList.remove('asking');
  $('choices').hidden=true;$('nextBtn').hidden=false;tapFrom=Date.now()+400;stars();
}
/* 亮著的星星就是已經拿到的，不會到結算時變少；挑戰玩完固定 1 顆 */
function stars(){const n=!right?0:mode==='challenge'?1:starsFor(right,round.length);$('score').textContent='★'.repeat(n)+'☆'.repeat(3-n);}
function showDone(){
    const{a,b}=q();
    $('playView').hidden=true;$('doneView').hidden=false;
    const df=$('doneFrame');df.innerHTML='';
    const bars=$('tensBars');bars.innerHTML='';
    const ones=$('onesRest');ones.innerHTML='';
    $('arrowRow').hidden=op==='sub';/* 十個一飛到十位是加法的動作，減法沒有 */
    if(op==='sub'){
      $('doneTitle').textContent='破十成功！';
      for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell';
        const d=bead('blue');if(i>=10-b)d.classList.add('removed');c.appendChild(d);df.appendChild(c);}
      $('tenOnes').textContent=`10 − ${b} = ${10-b}`;
      $('doneSub').textContent=Math.floor(a/10)>1?`還有 ${Math.floor(a/10)-1} 個十，再加個位 ${a%10} 個！`:`再加個位 ${a%10} 個！`;
      addBars(bars,Math.floor(a/10)-1);
      /* 個位＝十格框剩下的（藍）＋本來就有的（橘），分兩排、中間空一點，看得出是哪兩堆合起來 */
      [[10-b,'blue','剩下'],[a%10,'orange','原本']].forEach(([n,color,from])=>{
        const pile=document.createElement('div');pile.className='pile';pile.setAttribute('role','img');pile.setAttribute('aria-label',`${from} ${n} 個`);
        for(let i=0;i<n;i++)pile.appendChild(bead(color));ones.appendChild(pile);});
      $('doneEq').textContent=eqText(`${a} − ${b} = ?`);
    }else{
      const rest=b-(10-a%10);
      $('doneTitle').textContent='湊滿 10 了！';
      for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell';c.appendChild(bead('green'));df.appendChild(c);}
      $('tenOnes').textContent='10 個 1';
      $('doneSub').textContent='合成 1 根十棒，飛到十位！';
      addBars(bars,Math.floor(a/10));
      const nb=document.createElement('div');nb.className='bar new';nb.setAttribute('aria-label','新合成的十棒，十格');bars.appendChild(nb);
      for(let i=0;i<rest;i++)ones.appendChild(bead('orange'));
      $('doneEq').textContent=eqText(`${a} + ${b} = ?`);
    }
    ['tensBox','onesBox'].forEach(id=>$(id).classList.remove('blink'));$('confetti').innerHTML='';
    $('doneEq').classList.add('asking');$('askText').textContent='';
    $('choices').hidden=false;$('nextBtn').hidden=true;drawChoices();stars();
    if(answered)reveal();
}
function hint(){
  if(done)return;hints++;used++;S.answers.hints++;saveCur();
  const{a,b}=q(),need=targetOf(a,b,op),rest=op==='sub'?a%10:b-need;
  if(op==='sub'){
    if(hints===1){say('sub-hint','看看十格框，還要拿走幾個？');
      say(`sub-need-${need-placed}`);   // 只念出來：「還要拿走幾個」十格框右上角已經寫著，問題留在畫面上；要拿的那幾格一格一格亮
      replay();}
    else if(hints===2){stopFlash();[...$('frame').querySelectorAll('.dot:not(.removed)')].forEach(d=>d.parentElement.classList.add('flash'));
      say(`sub-split-${a}-${b}`,`${a} 減 ${b}，先拆出 10，從 10 裡拿走 ${b}，再加 ${a-10}。`);}
    else{say('together','老師陪你做一顆，剩下的換你。');
      const d=[...$('frame').querySelectorAll('.dot:not(.removed)')][0];const mine=turn;
      if(d)setTimeout(()=>{if(mine===turn&&at==='game')toggleRemove(d);},700);}
    return;
  }
  if(hints===1){say('hint','看看空格，還差幾個？');say('need','先把十格框湊滿，還差幾個？');
    say(`need-${need-placed}`);   // 只念出來：「還差幾個」十格框右上角已經寫著，問題留在畫面上；空格一格一格亮
    replay();}
  else if(hints===2){stopFlash();[...$('frame').children].filter(c=>c.classList.contains('empty')).forEach(c=>c.classList.add('flash'));
    say(`split-${a}-${b}`,`${a} 加 ${b}，先把 ${b} 分成 ${need} 跟 ${rest}。`);}
  else{say('together','老師陪你做一顆，剩下的換你。');const d=$('tray').firstChild;const mine=turn;if(d)setTimeout(()=>{if(mine===turn&&at==='game'&&d.parentElement&&d.parentElement.id==='tray')place(d);},700);}
}
/* 一格一格亮：加法亮空格；減法亮還要拿走的那幾格（從後面算，跟答完的圖一樣） */
let flashRun=0;/* 換下一種亮法或孩子動手了，前面排的就不再亮 */
function stopFlash(){flashRun++;[...$('frame').children].forEach(c=>c.classList.remove('flash'));}
function replay(){
  stopFlash();
  const run=flashRun,all=[...$('frame').children];
  const cells=op==='sub'?all.filter(c=>!c.firstChild.classList.contains('removed')).slice(placed-q().b):all.filter(c=>c.classList.contains('empty'));
  cells.forEach((c,i)=>setTimeout(()=>{if(run!==flashRun)return;c.classList.add('flash');setTimeout(()=>{if(run===flashRun)c.classList.remove('flash');},520);},i*450));
}
$('hintBtn').onclick=hint;
$('listenBtn').onclick=()=>{const{a,b}=q();say('listen','請聽題目。');if(op==='sub')say(`sub-q-${a}-${b}`,`先拆出 10，點走 ${b} 個圓點！`);else say(`q-${a}-${b}`,'把圓點拖進十格框，湊滿 10！');};
$('nextBtn').onclick=()=>{if(Date.now()<tapFrom)return;say('next','下一題。');idx++;
  if(idx>=round.length){if(mode==='challenge'){round=makeRound(level,undefined,op);idx=0;renderQ();}else finish(false);}
  else renderQ();};
function finish(challenge){
  const detail=`多試才對 ${retry} 題、按提示 ${used} 次。`+(coach?`\n老師陪做 ${coach} 題。`:'');
  clearInterval(timerId);turn++;S.cur=null;hasResult=true;enter('result');confetti($('confetti2'));store.save(S);
  if(challenge){$('resultTitle').textContent='時間到，挑戰完成！';$('stars').textContent='★';$('resultText').textContent=`60 秒答對 ${right} 題。\n${detail}\n玩完挑戰就有 1 顆星。`;say('challenge-done','時間到，挑戰完成！');return;}
  const st=starsFor(right,solved);
  S.rounds[level]++;S.best[level]=Math.max(S.best[level],st);
  const opened=!S.challengeOpen&&solved-coach>=8;if(opened)S.challengeOpen=true;store.save(S);
  $('resultTitle').textContent='這一輪完成了！';$('stars').textContent='★'.repeat(st)+'☆'.repeat(3-st);
  $('resultText').textContent=`答對 ${right} / ${solved} 題，拿到 ${st} 顆星。\n${detail}`+(opened?'\n限時挑戰打開了！':'');
  say('round-done','這一輪完成了，看看你拿到幾顆星星！');
  say('stars'+st,['','一顆星星，完成就是進步！','兩顆星，做得很好！','三顆星，太厲害了！'][st]);
}
$('startBtn').onclick=()=>start('round');
$('challengeBtn').onclick=()=>start('challenge');
$('againBtn').onclick=()=>start(mode);
$('resumeBtn').onclick=()=>{enter('game');resume();};
$('homeBtn').onclick=$('backBtn').onclick=$('parentBackBtn').onclick=goBack;
$('parentBtn').onclick=()=>{enter('parent');renderParent();say('parent','家長紀錄。');};
function renderParent(){
  const s=S.stats,A=S.answers;
  const days=Object.keys(s.days).filter(d=>Date.now()-new Date(d+'T00:00')<7*864e5);
  $('parentStats').innerHTML=`答對 ${A.right} / ${A.played} 題<br>一年級 ${A.byLevel[1].right} / ${A.byLevel[1].played} 題、二年級 ${A.byLevel[2].right} / ${A.byLevel[2].played} 題<br>多試才對 ${A.retry} 題、老師陪做 ${A.coach} 題<br>按提示 ${A.hints} 次<br>完成輪數：一年級 ${S.rounds[1]} 輪、二年級 ${S.rounds[2]} 輪<br>最近 7 天練習 ${days.length} 天`+(s.played?`<br>以前完成的 ${s.played} 題沒有問答案，不算在上面`:'');
}
let clearTimer=null;
$('clearBtn').addEventListener('pointerdown',()=>{clearTimer=setTimeout(()=>{localStorage.removeItem('ten-lab-v1');location.reload();},1200);});
$('clearBtn').addEventListener('pointerup',()=>clearTimeout(clearTimer));
setOp(validCur(S.cur)?(S.cur.op||'add'):'add');if(validCur(S.cur))setLevel(S.cur.level);refreshHome();
/* 重新整理時留在原來的畫面；結果頁沒有留資料，退回選階。 */
const opened=history.state&&history.state.tenLab;
if(opened==='game'&&validCur(S.cur))resume();
else if(opened==='parent'){show('parent');renderParent();}
else{if(opened)history.back();say('welcome','歡迎來到湊十實驗室！先選一年級還是二年級。');}
if(lying.matches)turned();
}
