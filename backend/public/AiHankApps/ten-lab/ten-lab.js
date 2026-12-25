'use strict';
/* 湊十實驗室 #912：無角色、無注音標示；老師配音 voice/<id>.mp3（Mac 老師模型），缺檔只顯示文字、不用合成聲音。配音排隊一句一句播，使用者按別的就停掉前一句。 */
function questionPool(level){
  const out=[];
  if(level===1){for(let a=6;a<=9;a++)for(let b=2;b<=9;b++)if(a+b>=11&&a+b<=18)out.push({a,b});}
  else{for(let a=16;a<=99;a++){if(a%10<6)continue;for(let b=2;b<=9;b++)if(a%10+b>=11&&a%10+b<=18&&a+b<=99)out.push({a,b});}}
  return out;
}
function makeRound(level,rng){
  rng=rng||Math.random;
  const pool=questionPool(level).slice();
  for(let i=pool.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]];}
  const round=[],used=new Set();
  for(const q of pool){
    if(round.length>=10)break;
    const key=q.a+'+'+q.b,rev=q.b+'+'+q.a;
    if(used.has(key)||used.has(rev))continue;
    const prev=round[round.length-1];
    if(prev&&(10-prev.a%10)===(10-q.a%10))continue;
    round.push(q);used.add(key);
  }
  return round;
}
/* 這個遊戲沒有問孩子答案：圓點湊滿十，答案就自己出現。數得到的只有「完成幾題、按幾次提示、老師陪做幾題」（同一題按 3 次提示老師會陪做一顆），
   畫面和配音都不可以寫成答對。程式和存檔裡的 correct／c＝不用老師陪做就湊滿的題數，只拿來給星星；errors.split＝按提示的次數（舊存檔的欄位名稱，沿用）。 */
function starsFor(correct,total){const r=total?correct/total:0;return r>=0.9?3:r>=0.7?2:1;}
/* 玩到一半的那一輪：從瀏覽器存檔讀回來，先確認每一欄都合理才接著玩，不合理就當作沒有。 */
function validCur(c){
  if(!c||typeof c!=='object'||![1,2].includes(c.level)||!['round','challenge'].includes(c.mode))return null;
  if(!Array.isArray(c.round)||!c.round.length||c.round.length>10)return null;
  const pool=new Set(questionPool(c.level).map(q=>q.a+'+'+q.b)),n=v=>Number.isInteger(v)&&v>=0;
  if(!c.round.every(q=>q&&pool.has(q.a+'+'+q.b)))return null;
  if(!n(c.idx)||c.idx>=c.round.length||!n(c.correct)||!n(c.hints)||!n(c.placed)||c.placed>10-c.round[c.idx].a%10)return null;
  if(![c.solved,c.used].every(v=>v===undefined||n(v)))return null;
  if(c.mode==='challenge'&&!(c.left>0&&c.left<=60000))return null;
  return c;
}
const TenLab={questionPool,makeRound,starsFor,validCur};
if(typeof module!=='undefined'&&module.exports)module.exports=TenLab;
if(typeof document!=='undefined'){
const $=id=>document.getElementById(id);
const store={load(){try{return JSON.parse(localStorage.getItem('ten-lab-v1'))||{}}catch(e){return{}}},save(s){try{localStorage.setItem('ten-lab-v1',JSON.stringify(s))}catch(e){}}};
let S=Object.assign({rounds:{1:0,2:0},best:{1:0,2:0},challengeOpen:false,stats:{played:0,correct:0,byLevel:{1:{p:0,c:0},2:{p:0,c:0}},errors:{need:0,split:0,rest:0,carry:0},days:{}}},store.load());
let level=1,round=[],idx=0,placed=0,hints=0,correct=0,solved=0,used=0,mode='round',deadline=0,timerId=null,done=false;
/* solved、used：這一輪完成的題數、按提示的次數 */
let at='home',homeY=0,turn=0,hasResult=false;/* turn：換題或離開就加一，之前排的動畫和配音不再執行 */
/* 配音佇列：同一時間只播一句，播完（或缺檔）才播下一句；使用者按任何東西先停掉目前這句與佇列。 */
const VOICE_V='1224';/* 換配音就改這個：檔案還沒上時的 404 會被瀏覽器記 4 小時 */
const voiceQueue=[];let voiceAudio=null,voicePlaying=false,welcomePending=false;
function stopVoice(){voiceQueue.length=0;if(voiceAudio){voiceAudio.pause();voiceAudio.removeAttribute('src');voiceAudio.load();}voicePlaying=false;}
function say(id,text){if(text)$('bubble').textContent=text;voiceQueue.push(id);pumpVoice();}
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
  stopVoice();
  if(welcomePending){welcomePending=false;say('welcome','歡迎來到湊十實驗室！先選一年級還是二年級。');}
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
function saveCur(){S.cur={mode,level,round,idx,correct,solved,used,placed,hints,left:mode==='challenge'?Math.max(0,deadline-Date.now()):0};store.save(S);}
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
  for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell'+(i>=8?' empty':'');
    if(i<8)c.appendChild(bead('blue'));else c.textContent='?';f.appendChild(c);}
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
  if(c)re.textContent=c.mode==='challenge'?`繼續挑戰（還剩 ${Math.ceil(c.left/1000)} 秒）`:`繼續玩（${c.level===1?'一':'二'}年級第 ${c.idx+1} 題）`;
  st.textContent=c?'玩新的一輪':'開始玩';st.classList.toggle('primary',!c);st.classList.toggle('secondary',!!c);
  $('homeProgress').textContent=`一年級完成 ${S.rounds[1]} 輪・最佳 ${S.best[1]} 星　二年級完成 ${S.rounds[2]} 輪・最佳 ${S.best[2]} 星`;
}
function setLevel(n){level=n;document.querySelectorAll('.level').forEach(x=>{const on=+x.dataset.level===n;x.classList.toggle('selected',on);x.setAttribute('aria-checked',on)});}
document.querySelectorAll('.level').forEach(b=>b.onclick=()=>{setLevel(+b.dataset.level);say(level===1?'level1':'level2',level===1?'一年級，二十以內的湊十加法。':'二年級，兩位數加一位數，滿十要進位。');});
function start(m){
  mode=m;round=makeRound(level);idx=0;correct=0;solved=0;used=0;enter('game');clearInterval(timerId);
  if(mode==='challenge'){runTimer(60000);say('challenge-go','一分鐘能完成幾題？');}
  else say('start','開始玩！');
  renderQ();
}
/* 接著上次那一題：題目、已放的圓點、完成的題數、挑戰剩下的秒數都照離開時的樣子。 */
function resume(){
  const c=validCur(S.cur);if(!c)return;
  if(at!=='game')show('game');
  mode=c.mode;setLevel(c.level);round=c.round;idx=c.idx;correct=c.correct;clearInterval(timerId);
  /* 12/25 以前的存檔沒有這兩欄，用題號和這一題的提示次數補 */
  solved=c.solved??Math.max(correct,idx+(c.placed===10-q().a%10?1:0));used=c.used??c.hints;
  if(mode==='challenge')runTimer(c.left);
  renderQ(c);
}
function runTimer(ms){deadline=Date.now()+ms;clearInterval(timerId);timerId=setInterval(tick,250);}
function tick(){const left=Math.max(0,Math.ceil((deadline-Date.now())/1000));$('timer').textContent='⏱ '+left+' 秒';if(left<=0){clearInterval(timerId);finish(true);}}
function q(){return round[idx];}
function renderQ(from){
  const {a,b}=q(),need=10-a%10,rest=b-need;placed=0;hints=from?from.hints:0;done=false;turn++;
  $('playView').hidden=false;$('doneView').hidden=true;
  $('qInfo').textContent=mode==='challenge'?`第 ${idx+1} 題`:`第 ${idx+1} / 10 題`;
  stars();
  if(mode!=='challenge')$('timer').textContent='';
  $('equation').textContent=`${a} + ${b} = ?`;
  $('needText').textContent=`還差 ${need} 個`;
  $('trayHint').textContent=`拖 ${need} 個上去，或點一下`;
  $('formulaMain').textContent=`${a} + ${need} + ${rest}`;
  $('formulaSub').textContent=`先拿 ${need} 個湊十，剩下 ${rest} 個`;
  const frame=$('frame');frame.innerHTML='';
  for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell'+(i>=a%10?' empty':'');c.dataset.i=i;
    if(i<a%10)c.appendChild(bead('blue'));else c.textContent='?';frame.appendChild(c);}
  /* 二年級：原本就有的幾個十先擺在十格框旁邊，孩子才看得出 49 是 4 個十和 9 個一 */
  const tens=Math.floor(a/10);
  $('numRow').classList.toggle('withTens',tens>0);
  ['tensNow','tensLabel','onesLabel'].forEach(id=>{$(id).hidden=!tens;});
  $('tensNow').innerHTML='';addBars($('tensNow'),tens);
  $('tensLabel').textContent=`${tens} 個十`;$('onesLabel').textContent=`${a%10} 個一`;
  const tray=$('tray');tray.innerHTML='';
  for(let i=0;i<b;i++)tray.appendChild(makeDot());
  const back=from?from.placed:0;
  for(let i=0;i<back;i++)drop(tray.firstChild);
  if(back)$('needText').textContent=`還差 ${need-placed} 個`;
  if(placed>=need){done=true;showDone();say(`sum-${a+b}`,`答案是 ${a+b}。`);return;}
  saveCur();
  say(`q-${a}-${b}`,'把圓點拖進十格框，湊滿 10！');
  if(idx===0)say('drag');   // 只念出來：「或點一下」畫面上已經寫在圓點旁邊，不再重複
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
  if(done||placed>=need||!drop(d))return;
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
  done=true;const total=q().a+q().b,mine=turn;
  $('needText').textContent='湊滿 10 了！';
  [...$('frame').querySelectorAll('.dot')].forEach(d=>{d.classList.remove('blue','orange');d.classList.add('green');});
  const counted=hints<3;solved++;if(counted)correct++;
  S.stats.played++;S.stats.byLevel[level].p++;if(counted){S.stats.correct++;S.stats.byLevel[level].c++;}
  const day=localDay(new Date());S.stats.days[day]=(S.stats.days[day]||0)+1;
  say('full','湊滿十了！十個一，合成一根十棒。');
  setTimeout(()=>{
    if(mine!==turn||at!=='game')return;
    showDone();
    say('carry','十棒飛到十位。');
    say(`sum-${total}`,`答案是 ${total}。`);
    say('praise');   // 只念出來「完成了，你真棒！」，泡泡留著答案
  },950);
}
function stars(){$('score').textContent='★'.repeat(Math.min(3,correct))+'☆'.repeat(3-Math.min(3,correct));}
function showDone(){
    const{a,b}=q(),need=10-a%10,rest=b-need,total=a+b;
    $('playView').hidden=true;$('doneView').hidden=false;
    const df=$('doneFrame');df.innerHTML='';
    for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell';c.appendChild(bead('green'));df.appendChild(c);}
    const bars=$('tensBars');bars.innerHTML='';
    addBars(bars,Math.floor(a/10));
    const nb=document.createElement('div');nb.className='bar new';nb.setAttribute('aria-label','新合成的十棒，十格');bars.appendChild(nb);
    const ones=$('onesRest');ones.innerHTML='';
    for(let i=0;i<rest;i++)ones.appendChild(bead('orange'));
    $('doneEq').textContent=`${a} + ${b} = ${a+need} + ${rest} = ${total}`;
    confetti($('confetti'));stars();
}
function hint(){
  if(done)return;hints++;used++;S.stats.errors.split=(S.stats.errors.split||0)+1;saveCur();
  const{a,b}=q(),need=10-a%10,rest=b-need;
  if(hints===1){say('hint','看看空格，還差幾個？');say('need','先把十格框湊滿，還差幾個？');
    if(need-placed>0)say(`need-${need-placed}`,`還差 ${need-placed} 個。`);replay();}
  else if(hints===2){[...$('frame').children].filter(c=>c.classList.contains('empty')).forEach(c=>c.classList.add('flash'));
    say(`split-${a}-${b}`,`${a} 加 ${b}，先把 ${b} 分成 ${need} 跟 ${rest}。`);}
  else{say('together','老師陪你做一顆，剩下的換你。');const d=$('tray').firstChild;const mine=turn;if(d)setTimeout(()=>{if(mine===turn&&at==='game'&&d.parentElement&&d.parentElement.id==='tray')place(d);},700);}
}
function replay(){
  const cells=[...$('frame').children].filter(c=>c.classList.contains('empty'));
  cells.forEach((c,i)=>setTimeout(()=>{c.classList.add('flash');setTimeout(()=>c.classList.remove('flash'),520);},i*450));
}
$('hintBtn').onclick=hint;
$('listenBtn').onclick=()=>{const{a,b}=q();say('listen','請聽題目。');say(`q-${a}-${b}`,'把圓點拖進十格框，湊滿 10！');};
$('nextBtn').onclick=()=>{say('next','下一題。');idx++;
  if(idx>=round.length){if(mode==='challenge'){round=makeRound(level);idx=0;renderQ();}else finish(false);}
  else renderQ();};
function finish(challenge){
  clearInterval(timerId);turn++;S.cur=null;hasResult=true;enter('result');confetti($('confetti2'));store.save(S);
  if(challenge){$('resultTitle').textContent='時間到，挑戰完成！';$('stars').textContent='★';$('resultText').textContent=`60 秒完成 ${solved} 題，按提示 ${used} 次。\n玩完挑戰就有 1 顆星。`;say('challenge-done','時間到，挑戰完成！');return;}
  const st=starsFor(correct,solved);
  S.rounds[level]++;S.best[level]=Math.max(S.best[level],st);
  if(correct>=8)S.challengeOpen=true;store.save(S);
  $('resultTitle').textContent='這一輪完成了！';$('stars').textContent='★'.repeat(st)+'☆'.repeat(3-st);
  $('resultText').textContent=`完成 ${solved} 題，按提示 ${used} 次。\n老師陪做 ${solved-correct} 題，拿到 ${st} 顆星。`+(S.challengeOpen?'\n限時挑戰打開了！':'');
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
  const s=S.stats;
  const days=Object.keys(s.days).filter(d=>Date.now()-new Date(d+'T00:00')<7*864e5);
  $('parentStats').innerHTML=`完成 ${s.played} 題<br>一年級 ${s.byLevel[1].p} 題、二年級 ${s.byLevel[2].p} 題<br>完成輪數：一年級 ${S.rounds[1]} 輪、二年級 ${S.rounds[2]} 輪<br>按提示 ${s.errors.split||0} 次，老師陪做 ${s.played-s.correct} 題<br>最近 7 天練習 ${days.length} 天`;
}
let clearTimer=null;
$('clearBtn').addEventListener('pointerdown',()=>{clearTimer=setTimeout(()=>{localStorage.removeItem('ten-lab-v1');location.reload();},1200);});
$('clearBtn').addEventListener('pointerup',()=>clearTimeout(clearTimer));
buildDemo();if(validCur(S.cur))setLevel(S.cur.level);refreshHome();
/* 重新整理時留在原來的畫面；結果頁沒有留資料，退回選階。 */
const opened=history.state&&history.state.tenLab;
if(opened==='game'&&validCur(S.cur))resume();
else if(opened==='parent'){show('parent');renderParent();}
else{if(opened)history.back();say('welcome','歡迎來到湊十實驗室！先選一年級還是二年級。');}
}
