const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { join } = require('node:path');
const { startTestServer } = require('../support/httpServer');
const { installTestAuth } = require('../support/testAuth');
const service = require('../../dist/services/formBundleService');

test('local Hub: scoped visibility, review, resubmission and immutable decisions', async t => {
  const prior = process.env.DATA_DIR;
  const dir = fs.mkdtempSync(join(__dirname,'hub-test-'));
  process.env.DATA_DIR = dir;
  const server = await startTestServer();
  const auth = installTestAuth();
  const original = service.exportFormBundle;
  const bundle = require('../../../../examples/bundles/trinken/trinken.json');
  service.exportFormBundle = async () => structuredClone(bundle);
  t.after(async () => {
    await server.close(); auth.restore(); service.exportFormBundle = original;
    if (prior === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = prior;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const call = (path='', body) => fetch(server.baseUrl+'/api/hub'+path, body ? {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  } : {});
  const payload = {metadata:require('../../../../examples/bundles/trinken/card.json'),
    items:bundle.manifest.items, formId:bundle.manifest.source.formId};
  auth.asAnonymous();
  assert.equal((await call()).status,401);
  auth.asUser(['form.execute']);
  assert.equal((await call('',payload)).status,403);
  auth.asUser(['form.design']);
  assert.equal((await call('',{...payload,items:[]})).status,409);
  assert.equal((await call('',{...payload,screenshot:'https://example.org'})).status,400);
  const first = await call('',payload);
  assert.equal(first.status,201);
  const {id} = await first.json();
  assert.equal((await call('',payload)).status,409);
  assert.equal((await (await call()).json()).items[0].mine,true);
  auth.asUser(['form.design'],{userId:'other'});
  assert.equal((await (await call()).json()).items.length,0);
  assert.equal((await call('/'+id)).status,403);
  const approve = {status:'approved',reason:''};
  assert.equal((await call('/'+id+'/decision',approve)).status,403);
  auth.asUser(['form.design','system.configure']);
  assert.equal((await call('/'+id+'/decision',{status:'rejected',reason:''})).status,400);
  assert.equal((await call('/'+id+'/decision',{status:'rejected',reason:'Bitte ergänzen'})).status,200);
  assert.equal((await call('/'+id+'/decision',approve)).status,409);
  const second = await (await call('',payload)).json();
  assert.notEqual(second.id,id);
  const decisions = await Promise.all([1,2].map(()=>call('/'+second.id+'/decision',approve)));
  assert.deepEqual(decisions.map(r=>r.status).sort(),[200,409]);
  auth.asUser(['form.design'],{userId:'other'});
  const catalog = await (await call()).json();
  assert.equal(catalog.items.length,1);
  assert.equal(catalog.items[0].status,'approved');
  assert.equal((await (await call('/'+second.id)).json()).bundle.manifest.name,'Trinkprotokoll');
});
