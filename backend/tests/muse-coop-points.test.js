// Fake data only. Eight scenarios from muse-coop spec section 3.
const assert=require('assert');
const {createCoop}=require('../muse-coop/points');
let pass=0,fail=0;
function t(name,fn){try{fn();pass++;console.log('PASS',name)}catch(e){fail++;console.log('FAIL',name,'-',e.message)}}
function seed(c,m,n){for(let i=0;i<n;i++)c.awardFeedback({memberId:m,workId:'seed-'+m+'-'+i,commentId:'c-'+m+'-'+i,authorId:'other-'+i,text:'具體回饋內容，指出第二段節奏與畫面細節，建議調整開頭。'})}
t('1 insufficient points: submission not approved, can still earn by reviewing',()=>{
  const c=createCoop();c.addMember('a');c.addMember('b');
  const s=c.submit({memberId:'a',workId:'w1'});assert.strictEqual(s.status,'rejected_insufficient');
  const r=c.awardFeedback({memberId:'a',workId:'w2',commentId:'x1',authorId:'b',text:'具體指出標題與前三秒畫面的落差，建議換封面文字。'});
  assert.strictEqual(r.ok,true);assert.strictEqual(c.balance('a').available,1);
});
t('2 duplicate feedback / same link other person counted once',()=>{
  const c=createCoop();c.addMember('a');c.addMember('b');
  const f={workId:'w1',commentId:'x1',authorId:'z',text:'具體回饋：音量忽大忽小，建議統一並補字幕。'};
  assert.strictEqual(c.awardFeedback({memberId:'a',...f}).ok,true);
  assert.strictEqual(c.awardFeedback({memberId:'a',...f}).ok,false);
  assert.strictEqual(c.awardFeedback({memberId:'b',...f}).ok,false);
  assert.strictEqual(c.balance('a').available,1);assert.strictEqual(c.balance('b').available,0);
});
t('3 two simultaneous submissions, points for one: only one reserved, never negative',()=>{
  const c=createCoop();c.addMember('a');seed(c,'a',3);
  const r1=c.submit({memberId:'a',workId:'w1'}),r2=c.submit({memberId:'a',workId:'w2'});
  assert.strictEqual([r1,r2].filter(r=>r.status==='queued'||r.status==='approved').length,1);
  const b=c.balance('a');assert.strictEqual(b.available,0);assert.strictEqual(b.reserved,3);assert.ok(b.available>=0);
});
t('4 submission blocked does not affect commenting/reviewing',()=>{
  const c=createCoop();c.addMember('a');
  c.submit({memberId:'a',workId:'w1'});
  assert.strictEqual(c.canReview('a'),true);
  assert.strictEqual(c.awardFeedback({memberId:'a',workId:'w9',commentId:'y1',authorId:'b',text:'具體建議：結尾加上行動呼籲並固定留言。'}).ok,true);
});
t('5 member leaves: reserved released, queued cancelled, completed feedback kept',()=>{
  const c=createCoop();c.addMember('a');seed(c,'a',4);
  c.submit({memberId:'a',workId:'w1'});
  const out=c.leave('a');
  assert.strictEqual(out.reservedReleased,3);assert.strictEqual(out.queuedCancelled,1);
  assert.strictEqual(c.balance('a').available,4);assert.strictEqual(c.balance('a').reserved,0);
  assert.strictEqual(c.ledger().filter(e=>e.type==='feedback').length,4);
  assert.strictEqual(c.submit({memberId:'a',workId:'w2'}).status,'rejected_left');
});
t('6 fewer than 3 reviewers: queued no deduction, filled in order later',()=>{
  const c=createCoop();['a','b','d','e'].forEach(m=>c.addMember(m));seed(c,'a',3);
  const s=c.submit({memberId:'a',workId:'w1'});
  assert.strictEqual(s.status,'queued');assert.strictEqual(c.balance('a').reserved,3);
  assert.strictEqual(c.assignReviewers('w1',['b','d']).status,'queued');
  const done=c.assignReviewers('w1',['b','d','e']);
  assert.strictEqual(done.status,'approved');assert.strictEqual(c.balance('a').available,0);assert.strictEqual(c.balance('a').reserved,0);
});
t('7 reconciliation mismatch detected and approvals stopped',()=>{
  const c=createCoop();c.addMember('a');seed(c,'a',3);
  c._tamperDisplayBalance('a',99);
  const rec=c.reconcile();assert.strictEqual(rec.ok,false);assert.strictEqual(rec.mismatches.length,1);
  assert.strictEqual(c.submit({memberId:'a',workId:'w1'}).status,'rejected_reconcile');
});
t('8 self-review / mutual farming / canned text flagged with reason and appealable',()=>{
  const c=createCoop();c.addMember('a');c.addMember('b');
  const self=c.awardFeedback({memberId:'a',workId:'w1',commentId:'s1',authorId:'a',text:'自己寫得很好，內容完整節奏佳。'});
  assert.strictEqual(self.ok,false);assert.match(self.reason,/self/);
  const canned=c.awardFeedback({memberId:'a',workId:'w2',commentId:'s2',authorId:'b',text:'讚'});
  assert.strictEqual(canned.ok,false);assert.match(canned.reason,/canned/);
  for(let i=0;i<3;i++){c.awardFeedback({memberId:'a',workId:'wb'+i,commentId:'ab'+i,authorId:'b',text:'具體回饋第'+i+'則，指出畫面與字幕的細節問題。'});
    c.awardFeedback({memberId:'b',workId:'wa'+i,commentId:'ba'+i,authorId:'a',text:'具體回饋第'+i+'則，指出節奏與標題的細節問題。'});}
  const flags=c.flags();assert.ok(flags.some(f=>f.kind==='mutual'));
  const ap=c.appeal(flags[0].id,'a','假資料申訴');assert.strictEqual(ap.status,'appeal_pending');
});
t('ledger append-only: no update/delete, correction by reversal',()=>{
  const c=createCoop();c.addMember('a');seed(c,'a',1);
  assert.throws(()=>c.updateEntry(1,{delta:99}));assert.throws(()=>c.deleteEntry(1));
  const before=c.ledger().length;
  c.reverse(1,'fake correction');
  assert.strictEqual(c.ledger().length,before+1);assert.strictEqual(c.balance('a').available,0);
  assert.strictEqual(c.ledger()[0].delta,1);
});
console.log(`\n${pass} passed, ${fail} failed`);process.exit(fail?1:0);
