'use strict';
/* 湊十實驗室 #912：無角色、無注音標示；老師配音音檔 voice/<id>.mp3（Mac 老師模型），缺檔只顯示文字、不用合成聲音。 */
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
function say(id,text){$('bubble').textContent=text;try{const a=new Audio('voice/'+id+'.mp3');a.play().catch(()=>{});}catch(e){}}
function show(id){['home','game','result','parent'].forEach(x=>$(x).hidden=x!==id);$('backBtn').hidden=id==='home';}
function refreshHome(){
  $('challengeBtn').disabled=!S.challengeOpen;
  $('challengeBtn').textContent=S.challengeOpen?'限時挑戰（60 秒）':'限時挑戰（學會後打開）';
  $('homeProgress').textContent=`一年級完成 ${S.rounds[1]} 輪・最佳 ${S.best[1]} 星　二年級完成 ${S.rounds[2]} 輪・最佳 ${S.best[2]} 星`;
}
document.querySelectorAll('.level').forEach(b=>b.onclick=()=>{level=+b.dataset.level;document.querySelectorAll('.level').forEach(x=>{x.classList.toggle('selected',x===b);x.setAttribute('aria-checked',x===b)});say(level===1?'level1':'level2',level===1?'一年級，二十以內的湊十加法。':'二年級，兩位數加一位數，滿十要進位。');});
function start(m){
  mode=m;round=makeRound(level);idx=0;correct=0;show('game');
  if(mode==='challenge'){deadline=Date.now()+60000;say('challenge','限時挑戰開始，一分鐘能答對幾題？');timerId=setInterval(tick,250);}
  else say('start','開始玩！');
  renderQ();
}
function tick(){const left=Math.max(0,Math.ceil((deadline-Date.now())/1000));$('timer').textContent='⏱ '+left+' 秒';if(left<=0){clearInterval(timerId);finish(true);}}
function q(){return round[idx];}
function renderQ(){
  const {a,b}=q();placed=0;hints=0;done=false;
  $('qInfo').textContent=mode==='challenge'?`第 ${idx+1} 題`:`第 ${idx+1} / 10 題`;
  $('score').textContent='答對 '+correct;
  if(mode!=='challenge')$('timer').textContent='';
  $('equation').innerHTML=`${a} + ${b} = ?`;
  $('needText').textContent=`先把十格框湊滿，還差 ${10-a%10} 個？`;
  const bars=$('tensBars');bars.innerHTML='';
  for(let i=0;i<Math.floor(a/10);i++){const d=document.createElement('div');d.className='bar';bars.appendChild(d);}
  const frame=$('frame');frame.innerHTML='';
  for(let i=0;i<10;i++){const c=document.createElement('div');c.className='cell';c.dataset.i=i;
    if(i<a%10){const d=document.createElement('button');d.className='dot blue';d.disabled=true;d.setAttribute('aria-label','已有的圓點');c.appendChild(d);}
    frame.appendChild(c);}
  const tray=$('tray');tray.innerHTML='';
  for(let i=0;i<b;i++)tray.appendChild(makeDot());
  $('nextBtn').hidden=true;$('checkBtn').hidden=false;
  say(`q-${a}-${b}`,`${a} 加 ${b}，等於多少？把圓點拖進空格，或點一下圓點。`);
}
function makeDot(){
  const d=document.createElement('button');d.className='dot orange';d.setAttribute('aria-label','圓點，點一下放進十格框');
  d.onclick=()=>{if(d.parentElement.id==='tray')place(d);else unplace(d);};
  d.onpointerdown=e=>{if(d.parentElement.id!=='tray')return;e.preventDefault();d.setPointerCapture(e.pointerId);
    const move=ev=>{d.style.transform=`translate(${ev.clientX-e.clientX}px,${ev.clientY-e.clientY}px)`;};
    const up=ev=>{d.removeEventListener('pointermove',move);d.removeEventListener('pointerup',up);d.style.transform='';
      const r=$('frame').getBoundingClientRect();
      if(ev.clientX>=r.left&&ev.clientX<=r.right&&ev.clientY>=r.top&&ev.clientY<=r.bottom)place(d);};
    d.addEventListener('pointermove',move);d.addEventListener('pointerup',up);};
  return d;
}
function place(d){
  const {a,b}=q(),need=10-a%10;
  if(done||placed>=need){wrong('need');return;}
  const cell=[...$('frame').children].find(c=>!c.firstChild);
  if(!cell)return;cell.appendChild(d);d.classList.add('placed');placed++;
  $('needText').textContent=placed<need?`先把十格框湊滿，還差 ${need-placed} 個？`:'湊滿 10 了！';
  $('equation').innerHTML=`${a} + ${b} = <span class="hot">${a} + ${placed}</span> + ${b-placed}`;
  if(placed===need)synthesize();
}
function unplace(d){if(done)return;d.classList.remove('placed');$('tray').appendChild(d);placed--;const{a,b}=q();$('needText').textContent=`先把十格框湊滿，還差 ${10-a%10-placed} 個？`;}
function synthesize(){
  done=true;const{a,b}=q(),need=10-a%10,rest=b-need,total=a+b;
  $('equation').innerHTML=`${a} + ${b} = ${a}+${need}+${rest} = <span class="hot">${a+need}</span> + ${rest} = ${total}`;
  say('full','湊滿十了！十個一，合成一根十棒。');
  setTimeout(()=>{const bar=document.createElement('div');bar.className='bar fly';$('tensBars').appendChild(bar);
    [...$('frame').querySelectorAll('.dot.orange')].forEach(d=>d.remove());
    say('carry',`十棒飛到十位。答案是 ${total}。`);
    const counted=hints<3;if(counted)correct++;
    S.stats.played++;S.stats.byLevel[level].p++;if(counted){S.stats.correct++;S.stats.byLevel[level].c++;}
    const day=new Date().toISOString().slice(0,10);S.stats.days[day]=(S.stats.days[day]||0)+1;store.save(S);
    $('score').textContent='答對 '+correct;$('checkBtn').hidden=true;$('nextBtn').hidden=false;
    say('correct','答對了，你真棒！');
  },700);
}
function wrong(kind){
  hints++;S.stats.errors[kind]=(S.stats.errors[kind]||0)+1;store.save(S);
  const{a,b}=q(),need=10-a%10;
  if(hints===1){say('again','差一點，先湊滿十，再試一次。');replay();}
  else if(hints===2){[...$('frame').children].filter(c=>!c.firstChild).forEach(c=>c.classList.add('flash'));
    $('equation').innerHTML=`${a} + ${b} = ${a} + ${need} + ?`;say(`need-${need-placed>0?need-placed:need}`,`看看空格，還差 ${need-placed} 個？`);}
  else{say('together','老師陪你做一顆，剩下的換你。');const d=$('tray').firstChild;if(d)setTimeout(()=>place(d),600);}
}
function replay(){ // 慢速重播：空格逐格閃爍示範
  const cells=[...$('frame').children].filter(c=>!c.firstChild);
  cells.forEach((c,i)=>setTimeout(()=>{c.classList.add('flash');setTimeout(()=>c.classList.remove('flash'),500);},i*450));
}
$('checkBtn').onclick=()=>{if(!done)wrong('need');};
$('hintBtn').onclick=()=>wrong('split');
$('listenBtn').onclick=()=>{const{a,b}=q();say(`q-${a}-${b}`,`${a} 加 ${b}，等於多少？`);};
$('nextBtn').onclick=()=>{idx++;if(idx>=round.length){if(mode==='challenge')round=makeRound(level),idx=0,renderQ();else finish(false);}else renderQ();};
function finish(challenge){
  clearInterval(timerId);show('result');
  if(challenge){$('resultTitle').textContent='時間到，挑戰完成！';$('stars').textContent='★';$('resultText').textContent=`60 秒答對 ${correct} 題。`;say('challenge-done','時間到，挑戰完成！');return;}
  const st=starsFor(correct,10);
  S.rounds[level]++;S.best[level]=Math.max(S.best[level],st);
  if(correct>=8)S.challengeOpen=true;store.save(S);
  $('resultTitle').textContent='這一輪完成了！';$('stars').textContent='★'.repeat(st)+'☆'.repeat(3-st);
  $('resultText').textContent=`答對 ${correct} / 10 題，拿到 ${st} 顆星。`+(S.challengeOpen?'限時挑戰打開了！':'');
  say('stars'+st,['','一顆星，完成就是進步！','兩顆星，做得很好！','三顆星，太厲害了！'][st]);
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
refreshHome();
}
