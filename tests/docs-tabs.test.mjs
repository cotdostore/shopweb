import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {documentSource} from '../portal-assets/docs-source.mjs';
import {handlePortal,updateFromDoc} from '../cloudflare/portal/index.mjs';
import {digest,base64,unseal} from '../cloudflare/portal/crypto.mjs';
import {parseCredentials} from '../cloudflare/portal/parser.mjs';
globalThis.crypto??=webcrypto;
const docId='document_shared';
const url=tab=>'https://docs.google.com/document/d/'+docId+'/edit?tab='+tab;
const script=readFileSync(new URL('../portal-assets/Code.gs',import.meta.url),'utf8');
const rows=n=>[{text:'Tk: fixture'+n+'@example.test'},{text:'Mk: pass-'+n},{text:'Link 2fa: https://example.test/'+n}];
const content=n=>rows(n).map(p=>({paragraph:{elements:[{textRun:{content:p.text+'\n'}}]}}));
const tab=(id,title,n,childTabs=[])=>({tabProperties:{tabId:id,title},documentTab:{body:{content:content(n)}},childTabs});
const doc={tabs:[tab('t.0','GPT riêng 1',1),tab('t.two','GPT riêng 2',2),tab('t.three','GPT chung 3',3)]};
function syncHarness(ids,document=doc){
 const read=[],sent=[];let released=0;
 const context=vm.createContext({console:{error(){}},PropertiesService:{getScriptProperties:()=>({getProperty:key=>key==='PORTAL_SYNC_URL'?'https://worker.example/portal/api/sync':'fixture-sync'})},LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){released++;}})},Docs:{Documents:{get(id){read.push(id);return document;}}},UrlFetchApp:{fetch(url,options){if(options.method==='get')return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({sourceIds:ids})};sent.push(JSON.parse(options.payload));return {getResponseCode:()=>200};}}});
 vm.runInContext(script,context);
 return {run:()=>context.syncPortal(),context,read,sent,released:()=>released};
}
test('Docs source canonicalization preserves actual tab IDs, validates links and opens the same tab',()=>{
 assert.deepEqual(documentSource(url('t.0')+'&usp=sharing'),{sourceId:docId+'?tab=t.0',documentId:docId,tabId:'t.0',url:url('t.0')});
 assert.equal(documentSource(docId+'?tab=t.two').url,url('t.two'));
 assert.equal(documentSource('https://docs.google.com/document/u/6/d/'+docId+'/edit#tab=t.two').sourceId,docId+'?tab=t.two');
 assert.equal(documentSource(docId).sourceId,docId);assert.equal(documentSource(docId).tabId,null);
 for(const input of ['http://docs.google.com/document/d/'+docId+'/edit','https://evil.example/document/d/'+docId+'/edit',url(''),url('t.0')+'&tab=t.two',url('t.0')+'#tab=t.two',docId+'?tab=t/0'])assert.throws(()=>documentSource(input));
});
test('three accounts share a document read while each posts only its configured tab',()=>{
 const ids=['t.0','t.two','t.three'].map(id=>docId+'?tab='+id),h=syncHarness(ids);
 h.run();assert.deepEqual(h.read,[docId]);assert.deepEqual(h.sent.map(p=>p.sourceId),ids);
 h.sent.forEach((p,i)=>assert.equal(parseCredentials(p.paragraphs).username,'fixture'+(i+1)+'@example.test'));
 assert.equal(h.released(),1);
});
test('explicit tabs include nested tabs, ignore ranking, never fall back, and do not include child contents',()=>{
 const first=tab('t.0','OLD',1,[tab('t.child','main',2)]),h=syncHarness([],{tabs:[first,tab('t.three','acc chính',3)]});
 assert.equal(h.context.portalSourceContent_({tabs:[first]},'t.child'),first.childTabs[0].documentTab.body.content);
 assert.equal(h.context.portalSourceContent_({tabs:[first]},'t.0'),first.documentTab.body.content);
 assert.throws(()=>h.context.portalSourceContent_(doc,'t.missing'),/not found/);
 const partial=syncHarness([docId+'?tab=t.missing',docId+'?tab=t.two']);assert.throws(partial.run,/1 document/);
 assert.equal(partial.sent.length,1);assert.equal(partial.sent[0].sourceId,docId+'?tab=t.two');assert.deepEqual(partial.read,[docId]);assert.equal(partial.released(),1);
});
const sqlite=String.raw`import sys,json,sqlite3
request=json.load(sys.stdin)
conn=sqlite3.connect(request['database']);conn.row_factory=sqlite3.Row
try:
 with conn:
  if request.get('schema'):conn.executescript(request['schema'])
  out=[]
  for s in request.get('statements',[]):
   cursor=conn.execute(s['sql'],s.get('params',[]))
   out.append({'success':True,'results':[dict(r) for r in cursor.fetchall()] if cursor.description else []})
 print(json.dumps(out))
finally:conn.close()
`;
function database(){
 const directory=mkdtempSync(path.join(tmpdir(),'cotdo-doc-tabs-')),file=path.join(directory,'test.sqlite');
 function run(statements=[],schema){const r=spawnSync('python',['-c',sqlite],{input:JSON.stringify({database:file,statements,schema}),encoding:'utf8'});if(r.status!==0)throw new Error(r.stderr);return JSON.parse(r.stdout);}
 run([],readFileSync(new URL('../cloudflare/portal/schema.sql',import.meta.url),'utf8'));
 const db={prepare(sql){return {bind(...params){return {sql,params,async all(){return run([{sql,params}])[0];},async run(){return this.all();},async first(){return (await this.all()).results[0]??null;}};}};},async batch(statements){return run(statements);}};
 return {env:{PORTAL_DB:db,PORTAL_KEY:base64(new Uint8Array(32).fill(42))},dispose(){unlinkSync(file);rmdirSync(directory);}};
}
const execute=(env,sql,...params)=>env.PORTAL_DB.prepare(sql).bind(...params);
const admin=(env,method,data)=>handlePortal(new Request('https://worker.example/portal/api/admin/account',{method,headers:{Origin:'https://worker.example',Cookie:'__Host-cotdo_admin=fixture-admin','Content-Type':'application/json'},body:JSON.stringify(data)}),env);
async function authorize(env){await execute(env,'INSERT INTO portal_sessions(token_hash,role,expires_at) VALUES(?,?,?)',await digest('fixture-admin'),'admin',Date.now()+600000).run();await execute(env,'INSERT INTO portal_config(key,value) VALUES(?,?)','sync_token_hash',await digest('fixture-sync')).run();}
test('admin saves multiple tabs of one Doc, uniqueness is per source, sync persists each account separately',async()=>{
 const {env,dispose}=database();
 try{
  await authorize(env);const ids=[];
  for(const [i,tabId] of ['t.0','t.two','t.three'].entries()){
   const response=await admin(env,'POST',{service:'chatgpt-'+i,label:'GPT '+i,sourceId:url(tabId),active:true});assert.equal(response.status,200);ids.push((await response.json()).id);
  }
  assert.equal((await admin(env,'POST',{service:'chatgpt',label:'duplicate',sourceId:url('t.0')+'&usp=sharing'})).status,409);
  let response=await handlePortal(new Request('https://worker.example/portal/api/sync',{headers:{Authorization:'Bearer fixture-sync'}}),env);
  const sources=(await response.json()).sourceIds;assert.equal(sources.length,3);
  const h=syncHarness(sources);h.run();
  for(const payload of h.sent){response=await handlePortal(new Request('https://worker.example/portal/api/sync',{method:'POST',headers:{Authorization:'Bearer fixture-sync','Content-Type':'application/json'},body:JSON.stringify(payload)}),env);assert.equal(response.status,200);}
  for(const [i,id] of ids.entries()){
   const row=await execute(env,'SELECT * FROM portal_accounts WHERE id=?',id).first();
   assert.equal((await unseal(row.secret,env.PORTAL_KEY,'account:'+id)).username,'fixture'+(i+1)+'@example.test');
  }
  // Changing a source clears old credentials; a late payload cannot repopulate them.
  const oldSource=docId+'?tab=t.0';const id=ids[0];
  const original=env.PORTAL_DB;let intercept=true;
  const racing={...env,PORTAL_DB:{prepare(sql){const p=original.prepare(sql);return {bind(...args){const q=p.bind(...args);if(!sql.includes('SELECT * FROM portal_accounts WHERE source_id'))return q;return {...q,async first(){const old=await q.first();if(intercept){intercept=false;assert.equal((await admin(env,'PUT',{id,service:'chatgpt-0',label:'Retargeted',sourceId:url('t.new')})).status,200);}return old;}};}};}}};
  const result=await updateFromDoc(racing,oldSource,rows(99),Date.now()+1);assert.equal(result.ignored,true);
  const row=await execute(env,'SELECT * FROM portal_accounts WHERE id=?',id).first();
  assert.equal(row.source_id,docId+'?tab=t.new');assert.equal(row.secret,null);assert.equal(row.checked_at,null);assert.equal(row.updated_at,null);assert.equal(row.observed_at,0);
  assert.equal((await execute(env,'SELECT COUNT(*) AS n FROM portal_accounts').first()).n,3);
 }finally{dispose();}
});
const adminScript=readFileSync(new URL('../admin/admin.js',import.meta.url),'utf8');
test('admin keeps tab in the saved source and in edit/open links',async()=>{
 const elements=new Map();const element=()=>({value:'',checked:false,hidden:false,textContent:'',children:[],listeners:{},classList:{toggle(){}},addEventListener(type,fn){this.listeners[type]=fn;},replaceChildren(...nodes){this.children=nodes;},append(...nodes){this.children.push(...nodes);},reset(){},scrollIntoView(){},setAttribute(){}});
 const get=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
 const requests=[];
 const context=vm.createContext({documentSource,Intl,URLSearchParams,Date,AbortSignal,location:{hash:'',pathname:'/admin/'},window:{addEventListener(){}},document:{querySelector:()=>({content:'https://worker.example/portal/api'}),getElementById:get,createDocumentFragment:element,createElement:element},fetch:async(url,options)=>{requests.push({url,data:options.body?JSON.parse(options.body):null});return {ok:true,json:async()=>url.endsWith('/admin/state')?{customers:[],accounts:[],grants:[],totpLinks:[],syncConfigured:true}:{ok:true,id:'fixture'}};}});
 vm.runInContext(adminScript.replace(/^import .*;\r?\n/gm,''),context);
 context.openAccount({id:'fixture',source_id:docId+'?tab=t.two',service:'chatgpt',label:'Fixture',active:1});
 assert.equal(get('account-source').value,url('t.two'));
 vm.runInContext('action=fn=>{globalThis.pending=fn();return pending;}',context);
 get('account-form').listeners.submit({preventDefault(){}});await context.pending;
 assert.equal(requests[0].data.sourceId,docId+'?tab=t.two');
 context.fixture={customers:[],accounts:[{id:'fixture',source_id:docId+'?tab=t.two',service:'chatgpt',label:'Fixture',active:1}],grants:[],syncConfigured:true};
 vm.runInContext('state=fixture;render();',context);
 const sourceCell=get('accounts').children[0].children[1];
 assert(sourceCell.children.some(n=>n.href===url('t.two')));
});
