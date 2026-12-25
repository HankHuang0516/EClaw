'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const script = path.join(__dirname,'select-batch.cjs');
const ids = Array.from({length:50},(_,i)=>'photo_'+i.toString(16).padStart(32,'0'));
function run(input,output) { return spawnSync(process.execPath,[script,input,output],{encoding:'utf8'}); }
test('private selection preserves batch, chooses five distinct members and refuses replacement',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stray-batch-test-'));
 try {
  const input=path.join(dir,'batch.json'),output=path.join(dir,'selection.json');
  fs.writeFileSync(input,JSON.stringify({batchLabel:'synthetic',receiptIds:ids}),{mode:0o600});
  assert.equal(run(input,output).status,0);
  const result=JSON.parse(fs.readFileSync(output,'utf8'));
  assert.deepEqual(result.batchReceiptIds,ids); assert.equal(result.selectedReceiptIds.length,5);
  assert.equal(new Set(result.selectedReceiptIds).size,5); assert.ok(result.selectedReceiptIds.every(x=>ids.includes(x)));
  assert.equal(result.batchProvenanceAndVisibilityVerified,false); assert.equal(fs.statSync(output).mode & 0o077,0);
  const original=fs.readFileSync(output,'utf8'); assert.equal(run(input,output).status,1); assert.equal(fs.readFileSync(output,'utf8'),original);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('incomplete, duplicate and malformed synthetic batches fail without output',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stray-batch-test-'));
 try {const input=path.join(dir,'batch.json'),output=path.join(dir,'out.json');
  for(const receiptIds of [ids.slice(0,49),[...ids.slice(0,49),ids[0]],[...ids.slice(0,49),'private-key']]) {
   fs.writeFileSync(input,JSON.stringify({batchLabel:'synthetic',receiptIds}));
   assert.equal(run(input,output).status,1); assert.equal(fs.existsSync(output),false);
  }
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
