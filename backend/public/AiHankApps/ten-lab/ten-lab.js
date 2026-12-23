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
function starsFor(correct,total){const r=total?correct/total:0;return r>=0.9?3:r>=0.7?2:1;}
const TenLab={questionPool,makeRound,starsFor};
if(typeof module!=='undefined'&&module.exports)module.exports=TenLab;
if(typeof document!=='undefined'){
const $=id=>document.getElementById(id);
const store={load(){try{return JSON.parse(localStorage.getItem('ten-lab-v1'))||{}}catch(e){return{}}},save(s){try{localStorage.setItem('ten-lab-v1',JSON.stringify(s))}catch(e){}}};
let S=Object.assign({rounds:{1:0,2:0},best:{1:0,2:0},challengeOpen:false,stats:{played:0,correct:0,byLevel:{1:{p:0,c:0},2:{p:0,c:0}},errors:{need:0,split:0,rest:0,carry:0},days:{}}},store.load());
let level=1,round=[],idx=0,placed=0,hints=0,correct=0,mode='round',deadline=0,timerId=null,done=false;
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
function show(id){['home','game','result','parent'].forEach(x=>$(x).hidden=x!==id);}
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
  $('challengeNote').textContent=S.challengeOpen?'60 秒':'學會後打開';
  $('homeProgress').textContent=`一年級完成 ${S.rounds[1]} 輪・最佳 ${S.best[1]} 星　二年級完成 ${S.rounds[2]} 輪・最佳 ${S.best[2]} 星`;
}
document.querySelectorAll('.level').forEach(b=>b.onclick=()=>{level=+b.dataset.level;document.querySelectorAll('.level').forEach(x=>{x.classList.toggle('selected',x===b);x.setAttribute('aria-checked',x===b)});say(level===1?'level1':'level2',level===1?'一年級，二十以內的湊十加法。':'二年級，兩位數加一位數，滿十要進位。');});
function start(m){
  mode=m;round=makeRound(level);idx=0;correct=0;show('game');
  if(mode==='challenge'){deadline=Date.now()+60000;say('challenge','限時挑戰開始，一分鐘能答對幾題？');clearInterval(timerId);timerId=setInterval(tick,250);}
  else say('start','開始玩！');
  renderQ();
}
function tick(){const left=Math.max(0,Math.ceil((deadline-Date.now())/1000));$('timer').textContent='⏱ '+left+' 秒';if(left<=0){clearInterval(timerId);finish(true);}}
function q(){return round[idx];}
function renderQ(){
  const {a,b}=q(),need=10-a%10,rest=b-need;placed=0;hints=0;done=false;
  $('playView').hidden=false;$('doneView').hidden=true;
  $('qInfo').textContent=mode==='challenge'?`第 ${idx+1} 題`:`第 ${idx+1} / 10 題`;
  $('score').textContent='★'.repeat(Math.min(3,correct))+'☆'.repeat(3-Math.min(3,correct));
  if(mode!=='challenge')$('timer').textContent='';
  $('equation').textContent=`${a} + ${b} = ?`;
  $('needText').textContent=`還差 ${need} 個`;
  $('trayHint').textContent=`拖 ${need} 個上去，或點一下`;
  $('formulaMain').textContent=`${a} + ${need} + ${rest}`;
  $('formulaSub').textContent=`先拿 ${need} 個湊十，剩下 ${rest} 個`;
  const frame=$('frame');frame.innerHTML='';
  for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell'+(i>=a%10?' empty':'');c.dataset.i=i;
    if(i<a%10)c.appendChild(bead('blue'));else c.textContent='?';frame.appendChild(c);}
  const tray=$('tray');tray.innerHTML='';
  for(let i=0;i<b;i++)tray.appendChild(makeDot());
  say(`q-${a}-${b}`,'把圓點拖進十格框，湊滿 10！');
  if(idx===0)say('drag','把圓點拖進空格，或點一下圓點。');
}
function makeDot(){
  const d=document.createElement('button');d.className='dot orange';d.setAttribute('aria-label','圓點，點一下放進十格框');
  let dragged=false;
  d.onclick=()=>{if(dragged){dragged=false;return;}if(d.parentElement.id==='tray')place(d);else unplace(d);};
  d.onpointerdown=e=>{if(d.parentElement.id!=='tray'||done)return;e.preventDefault();d.setPointerCapture(e.pointerId);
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
function place(d){
  const {a,b}=q(),need=10-a%10;
  if(done||placed>=need)return;
  const cell=[...$('frame').children].find(c=>c.classList.contains('empty'));
  if(!cell)return;cell.classList.remove('empty');cell.textContent='';cell.appendChild(d);d.classList.add('placed');placed++;
  if(placed<need){$('needText').textContent=`還差 ${need-placed} 個`;say(`need-${need-placed}`,`還差 ${need-placed} 個。`);}
  else synthesize();
}
function unplace(d){if(done)return;const cell=d.parentElement;d.classList.remove('placed');$('tray').appendChild(d);placed--;
  const{a}=q(),need=10-a%10;
  if(cell&&cell.classList.contains('cell')){cell.classList.add('empty');cell.textContent='?';}
  $('needText').textContent=`還差 ${need-placed} 個`;
  say('again','差一點，先湊滿十，再試一次。');replay();}
function synthesize(){
  done=true;const{a,b}=q(),need=10-a%10,rest=b-need,total=a+b;
  $('needText').textContent='湊滿 10 了！';
  [...$('frame').querySelectorAll('.dot')].forEach(d=>{d.classList.remove('blue','orange');d.classList.add('green');});
  say('full','湊滿十了！十個一，合成一根十棒。');
  setTimeout(()=>{
    $('playView').hidden=true;$('doneView').hidden=false;
    const df=$('doneFrame');df.innerHTML='';
    for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell';c.appendChild(bead('green'));df.appendChild(c);}
    const bars=$('tensBars');bars.innerHTML='';
    for(let i=0;i<Math.floor(a/10);i++){const bar=document.createElement('div');bar.className='bar';bars.appendChild(bar);}
    const nb=document.createElement('div');nb.className='bar new';nb.setAttribute('aria-label','新合成的十棒，十格');bars.appendChild(nb);
    const ones=$('onesRest');ones.innerHTML='';
    for(let i=0;i<rest;i++)ones.appendChild(bead('orange'));
    $('doneEq').textContent=`${a} + ${b} = ${a+need} + ${rest} = ${total}`;
    confetti($('confetti'));
    say('carry','十棒飛到十位。');
    say(`sum-${total}`,`答案是 ${total}。`);
    const counted=hints<3;if(counted)correct++;
    S.stats.played++;S.stats.byLevel[level].p++;if(counted){S.stats.correct++;S.stats.byLevel[level].c++;}
    const day=new Date().toISOString().slice(0,10);S.stats.days[day]=(S.stats.days[day]||0)+1;store.save(S);
    $('score').textContent='★'.repeat(Math.min(3,correct))+'☆'.repeat(3-Math.min(3,correct));
    say('correct','答對了，你真棒！');
  },950);
}
function hint(){
  if(done)return;hints++;S.stats.errors.split=(S.stats.errors.split||0)+1;store.save(S);
  const{a,b}=q(),need=10-a%10,rest=b-need;
  if(hints===1){say('hint','看看空格，還差幾個？');say('need','先把十格框湊滿，還差幾個？');
    if(need-placed>0)say(`need-${need-placed}`,`還差 ${need-placed} 個。`);replay();}
  else if(hints===2){[...$('frame').children].filter(c=>c.classList.contains('empty')).forEach(c=>c.classList.add('flash'));
    say(`split-${a}-${b}`,`${a} 加 ${b}，先把 ${b} 分成 ${need} 跟 ${rest}。`);}
  else{say('together','老師陪你做一顆，剩下的換你。');const d=$('tray').firstChild;if(d)setTimeout(()=>place(d),700);}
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
  clearInterval(timerId);show('result');confetti($('confetti2'));
  if(challenge){$('resultTitle').textContent='時間到，挑戰完成！';$('stars').textContent='★';$('resultText').textContent=`60 秒答對 ${correct} 題。`;say('challenge-done','時間到，挑戰完成！');return;}
  const st=starsFor(correct,10);
  S.rounds[level]++;S.best[level]=Math.max(S.best[level],st);
  if(correct>=8)S.challengeOpen=true;store.save(S);
  $('resultTitle').textContent='這一輪完成了！';$('stars').textContent='★'.repeat(st)+'☆'.repeat(3-st);
  $('resultText').textContent=`答對 ${correct} / 10 題，拿到 ${st} 顆星。`+(S.challengeOpen?'限時挑戰打開了！':'');
  say('round-done','這一輪完成了，看看你拿到幾顆星星！');
  say('stars'+st,['','一顆星星，完成就是進步！','兩顆星，做得很好！','三顆星，太厲害了！'][st]);
}
$('startBtn').onclick=()=>start('round');
$('challengeBtn').onclick=()=>start('challenge');
$('againBtn').onclick=()=>start(mode);
$('homeBtn').onclick=()=>{show('home');refreshHome();};
$('backBtn').onclick=()=>{clearInterval(timerId);show('home');refreshHome();};
$('parentBtn').onclick=()=>{show('parent');renderParent();say('parent','家長紀錄。');};
$('parentBackBtn').onclick=()=>{show('home');refreshHome();};
function renderParent(){
  const s=S.stats,acc=s.played?Math.round(100*s.correct/s.played):0;
  const days=Object.keys(s.days).filter(d=>Date.now()-new Date(d)<7*864e5);
  $('parentStats').innerHTML=`玩了 ${s.played} 題，答對 ${s.correct} 題（${acc}%）<br>一年級：${s.byLevel[1].c}/${s.byLevel[1].p}　二年級：${s.byLevel[2].c}/${s.byLevel[2].p}<br>完成輪數：一年級 ${S.rounds[1]} 輪、二年級 ${S.rounds[2]} 輪<br>常錯：還差幾 ${s.errors.need||0} 次、分成 ${s.errors.split||0} 次<br>最近 7 天練習 ${days.length} 天`;
}
let clearTimer=null;
$('clearBtn').addEventListener('pointerdown',()=>{clearTimer=setTimeout(()=>{localStorage.removeItem('ten-lab-v1');location.reload();},1200);});
$('clearBtn').addEventListener('pointerup',()=>clearTimeout(clearTimer));
buildDemo();refreshHome();
say('welcome','歡迎來到湊十實驗室！先選一年級還是二年級。');
}
