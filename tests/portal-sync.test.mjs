import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {handlePortal} from '../cloudflare/portal/index.mjs';
import {digest} from '../cloudflare/portal/crypto.mjs';
import {parseCredentials,fromGoogleDocument} from '../cloudflare/portal/parser.mjs';
globalThis.crypto ??= webcrypto;

test('Docs credentials accept labeled fields and preserve the original hyperlink format',()=>{
 const expected={username:'fixture@example.test',password:'fixture-password',twoFactorUrl:'https://example.test/verify'};
 assert.deepEqual(parseCredentials([
  {text:'Tk: fixture@example.test'},{text:'Mk: fixture-password'},{text:'Link 2fa: https://example.test/verify'}
 ]),expected);
 assert.deepEqual(parseCredentials([
  {text:'fixture@example.test'},{text:'fixture-password'},{text:'LẤY MÃ XÁC MINH: BẤM VÀO ĐÂY',links:[{url:'https://example.test/verify'}]}
 ]),expected);
});
test('Docs credentials accept Shift+Enter and Unicode line separators without mixing accounts',()=>{
 const expected={username:'fixture@example.test',password:'fixture-password@@',twoFactorUrl:'https://example.test/verify'};
 for(const separator of ['\v','\n','\r\n','\r','\u2028','\u2029']){
  assert.deepEqual(parseCredentials([{text:['Tk: fixture@example.test','Mk: fixture-password@@','Link 2fa: https://example.test/verify'].join(separator)+'\n'}]),expected);
  assert.deepEqual(parseCredentials([{text:['Tk: fixture@example.test','Mk: fixture-password@@','LẤY MÃ XÁC MINH: BẤM VÀO ĐÂY'].join(separator),links:[{url:'mailto:fixture@example.test'},{url:'https://example.test/verify'}]}]),expected);
 }
 const first=['Tk: first@example.test','Mk: first-password'];
 const second=['Tk: second@example.test','Mk: second-password','Link 2fa: https://example.test/second'];
 assert.throws(()=>parseCredentials([{text:[...first,...second].join('\v')}]),/link HTTPS/);
 assert.throws(()=>parseCredentials([{text:[...first,'2FA: Bấm vào đây',...second].join('\v'),links:[{url:'https://example.test/second'}]}]),/link HTTPS/);
 assert.deepEqual(parseCredentials([{text:[...first,'Link 2fa: https://example.test/first',...second].join('\v')}]),{username:'first@example.test',password:'first-password',twoFactorUrl:'https://example.test/first'});
});

test('Docs credentials reject ambiguous fields and unsafe verification links',()=>{
 assert.throws(()=>parseCredentials([{text:'Tk: fixture@example.test'},{text:'Link 2fa: https://example.test/verify'}]),/dòng mật khẩu/);
 assert.throws(()=>parseCredentials([{text:'Tk: first@example.test'},{text:'second@example.test'},{text:'Mk: fixture'}]),/dòng mật khẩu/);
 assert.throws(()=>parseCredentials([{text:'Tk: fixture@example.test'},{text:'Mk: fixture'},{text:'Link 2fa: https://example.test/a'},{text:'2FA: https://example.test/b'}]),/đúng một link HTTPS/);
 assert.throws(()=>parseCredentials([{text:'Tk: fixture@example.test'},{text:'Mk: fixture'},{text:'Link 2fa: https://user:password@example.test/verify'}]),/đúng một link HTTPS/);
});
test('first account keeps its own password and 2FA, without borrowing later credentials',()=>{
 const first=[{text:'Tk: first@example.test'},{text:'Mk: first-pass'},{text:'2FA: https://example.test/first'}];
 const second=[{text:'Tk: second@example.test'},{text:'Mk: second-pass'},{text:'2FA: https://example.test/second'}];
 assert.deepEqual(parseCredentials([...first,...second]),{username:'first@example.test',password:'first-pass',twoFactorUrl:'https://example.test/first'});
 assert.throws(()=>parseCredentials([...first.slice(0,2),...second]),/link HTTPS/);
 assert.throws(()=>parseCredentials([{text:'2FA: https://example.test/unrelated'},...first.slice(0,2),...second]),/link HTTPS/);
 assert.throws(()=>parseCredentials([]),/Không tìm thấy/);
});

test('sync discovery requires a token and returns current active sources only',async()=>{
 const hash=await digest('test-sync-token');
 let accounts=[{source_id:'document_first',active:1},{source_id:'document_disabled',active:0},{source_id:null,active:1}];
 const env={PORTAL_KEY:'test',PORTAL_DB:{prepare(sql){return {bind(...args){return {
  async first(){assert.match(sql,/sync_token_hash/);return args[0]===hash?{value:hash}:null;},
  async all(){assert.match(sql,/active=1 AND source_id IS NOT NULL/);return {results:accounts.filter(a=>a.active&&a.source_id).map(a=>({source_id:a.source_id}))};}
 };}};}}};
 const request=token=>new Request('https://worker.example/portal/api/sync',{headers:token?{Authorization:'Bearer '+token}:{}});
 assert.equal((await handlePortal(request(),env)).status,401);
 assert.equal((await handlePortal(request('wrong'),env)).status,401);
 let response=await handlePortal(request('test-sync-token'),env);
 assert.match(response.headers.get('Cache-Control'),/no-store/);
 assert.deepEqual(await response.json(),{sourceIds:['document_first']});
 const legacy=new Request('https://worker.example/portal/api/sync/sources',{headers:{Authorization:'Bearer test-sync-token',Origin:'https://script.google.com'}});
 assert.deepEqual(await (await handlePortal(legacy,env)).json(),{sourceIds:['document_first']});
 accounts=[{source_id:'document_new',active:1}];
 assert.deepEqual(await (await handlePortal(request('test-sync-token'),env)).json(),{sourceIds:['document_new']});
 accounts=[];
 assert.deepEqual(await (await handlePortal(request('test-sync-token'),env)).json(),{sourceIds:[]});
 accounts=Array.from({length:1001},(_,i)=>({source_id:'document_'+i,active:1}));
 assert.equal((await handlePortal(request('test-sync-token'),env)).status,503);
});

const script=await readFile(new URL('../portal-assets/Code.gs',import.meta.url),'utf8');
test('Apps Script ranks account tabs, penalizes archives and resolves ties in document order',()=>{
 const context=vm.createContext({});vm.runInContext(script,context);
 const content=text=>[{paragraph:{elements:[{textRun:{content:text}}]}}];
 const live=content('live@example.test'),archive=content('expired@example.test');
 const tab=(title,body,childTabs=[])=>({tabProperties:{title},documentTab:{body:{content:body}},childTabs});
 const select=doc=>context.portalSourceContent_(doc);
 assert.equal(select({body:{content:live}}),live);
 assert.equal(select({tabs:[tab('Tab 1',live)]}),live);
 assert.equal(select({tabs:[tab('acc hết hạn',archive),tab(' ACC CHÍNH ',live,[tab('old',archive)])]}),live);
 assert.equal(select({tabs:[tab('one',live),tab('two',archive)]}),live);
 assert.equal(select({tabs:[tab('acc chính',live),tab('acc chinh',archive)]}),live);
 assert.equal(select({tabs:[tab('old',archive),tab('ĐANG DÙNG',live)]}),live);
 assert.equal(select({tabs:[tab('acc chính',content('Instructions only')),tab('Tab 2',live)]}),live);
 assert.equal(select({tabs:[tab('Archive',archive,[tab('acc chinh',archive)]),tab('Tab 2',live)]}),live);
 assert.equal(select({tabs:[tab('Inactive',archive),tab('Active',live)]}),live);
 const table=[{table:{tableRows:[{tableCells:[{content:live}]}]}}];
 assert.equal(select({tabs:[tab('Help',content('Guide')),tab('Account',table)]}),table);
 const accounts=content('first@example.test\n').concat(content('first-pass\n'),content('2FA: https://example.test/first\n'),content('second@example.test\n'),content('second-pass\n'),content('2FA: https://example.test/second\n'));
 const chosen=select({tabs:[tab('expired',archive),tab('current',accounts)]});
 assert.deepEqual(parseCredentials(fromGoogleDocument({body:{content:chosen}})),{username:'first@example.test',password:'first-pass',twoFactorUrl:'https://example.test/first'});
});
function harness(){
 let ids=['document_first'],read=[],sent=[],released=0,status=200;
 const context=vm.createContext({console:{error(){}},PropertiesService:{getScriptProperties:()=>({getProperty:key=>({PORTAL_SYNC_URL:'https://worker.example/portal/api/sync',PORTAL_SYNC_TOKEN:'test-token',PORTAL_DOC_IDS:'invalid old value'})[key]})},
  LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){released++;}})},
  Docs:{Documents:{get(id){read.push(id);if(id==='document_broken')throw new Error('no access');return {body:{content:[{paragraph:{elements:[{textRun:{content:'test'}}]}}]}};}}},
  UrlFetchApp:{fetch(url,options){assert.equal(options.headers.Authorization,'Bearer test-token');assert.equal(options.followRedirects,false);if(options.method==='get')return {getResponseCode:()=>status,getContentText:()=>JSON.stringify({sourceIds:ids})};sent.push(JSON.parse(options.payload));return {getResponseCode:()=>200};}}});
 vm.runInContext(script,context);
 return {run:()=>context.syncPortal(),setIds:value=>ids=value,setStatus:value=>status=value,read,sent,released:()=>released};
}
test('Apps Script discovers added/changed Docs on each run and supports an empty list',()=>{
 const h=harness();h.run();h.setIds(['document_new']);h.run();h.setIds([]);h.run();
 assert.deepEqual(h.read,['document_first','document_new']);
 assert.deepEqual(h.sent.map(p=>p.sourceId),h.read);assert.equal(h.released(),3);
});
test('discovery failure releases lock without using stale local IDs',()=>{
 const h=harness();h.setStatus(401);assert.throws(h.run,/Cannot load portal documents/);
 assert.deepEqual(h.read,[]);assert.equal(h.released(),1);
});
test('an inaccessible Doc does not prevent the remaining Docs from syncing',()=>{
 const h=harness();h.setIds(['document_broken','document_new']);assert.throws(h.run,/1 document/);
 assert.deepEqual(h.sent.map(p=>p.sourceId),['document_new']);assert.equal(h.released(),1);
});

test('sync logs identify a rejected source and tab without including credentials or response bodies',()=>{
 const errors=[];
 const context=vm.createContext({console:{error:value=>errors.push(value)},PropertiesService:{getScriptProperties:()=>({getProperty:key=>key==='PORTAL_SYNC_URL'?'https://worker.example/portal/api/sync':'fixture-sync-token'})},LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},Docs:{Documents:{get:()=>({tabs:[{tabProperties:{tabId:'t.fixture'},documentTab:{body:{content:[]}}}]})}},UrlFetchApp:{fetch(url,options){return options.method==='get'?{getResponseCode:()=>200,getContentText:()=>JSON.stringify({sourceIds:['document_fixture?tab=t.fixture']})}:{getResponseCode:()=>422,getContentText:()=>'{"error":"fixture-sensitive-response"}'};}}});
 vm.runInContext(script,context);assert.throws(()=>context.syncPortal(),/1 document/);
 assert.equal(errors.length,1);assert.match(errors[0],/document_fixture\?tab=t.fixture/);assert.match(errors[0],/portal_sync/);assert.match(errors[0],/422/);
 assert.doesNotMatch(errors[0],/fixture-sync-token|fixture-sensitive-response/);
 const body=text=>[{paragraph:{elements:[{textRun:{content:text}}]}}];
 const live=body('Tk: fixture@example.test\vMk: fixture-password\v2FA: https://example.test/verify\n');
 assert.equal(context.portalSourceContent_({tabs:[{tabProperties:{title:'main'},documentTab:{body:{content:body('Help only')}}},{tabProperties:{title:'Other'},documentTab:{body:{content:live}}}]}),live);
});
