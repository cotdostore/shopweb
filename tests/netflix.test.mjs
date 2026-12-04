import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {parseCredentials,fromGoogleDocument,validateNetflixCredentials} from '../cloudflare/portal/parser.mjs';
import {updateFromDoc,handlePortal} from '../cloudflare/portal/index.mjs';
import {base64,seal,unseal} from '../cloudflare/portal/crypto.mjs';
import {serviceBrand} from '../portal-assets/service-brand.mjs';
globalThis.crypto??=webcrypto;
const expected={email:'fixture@example.test',accessKey:'fixture-key',profileName:'Khách 01',pin:'0123',twoFactorUrl:'https://example.test/netflix-verify'};
const lines=['Email: fixture@example.test','Access key: fixture-key','Tên profile: Khách 01','Mã PIN: 0123','Link 2fa: https://example.test/netflix-verify'];
const paragraphs=lines.map(text=>({text}));
const legacy=[{text:'Tk: legacy@example.test'},{text:'Mk: fixture-password'},{text:'2FA: https://example.test/verify'}];
const legacyExpected={username:'legacy@example.test',password:'fixture-password',twoFactorUrl:'https://example.test/verify'};
test('Netflix uses five fields, supports soft line breaks and preserves leading zero PIN',()=>{
 for(const service of ['netflix','netflix-4k','netflix1','netflixf1','netflixfam5'])assert.deepEqual(parseCredentials(paragraphs,service),expected);
 assert.deepEqual(parseCredentials(paragraphs,'nf-slot5','Netflix - Slot fam 5'),expected);
 assert.deepEqual(parseCredentials([{text:lines.join('\n')}],'netflix'),expected);
 assert.deepEqual(parseCredentials([{text:lines.join('\v')}],'netflix'),expected);
 assert.deepEqual(parseCredentials(paragraphs.map(p=>({text:p.text.replace('Access key:', 'Access code:')})),'netflix'),expected);
 assert.deepEqual(parseCredentials([...paragraphs.slice(0,4),{text:'2FA: '+expected.twoFactorUrl,links:[{url:'https://example.test/old-target'}]}],'netflix'),expected);
 assert.deepEqual(parseCredentials([{text:'fixture@example.test'},{text:'Access_key:'},{text:'fixture-key'},{text:'Profile: Khách 01'},{text:'PIN: 0123'},{text:'2FA: https://example.test/netflix-verify'}],'netflix'),expected);
 for(const service of ['chatgpt','google','spotify',''])assert.deepEqual(parseCredentials(legacy,service),legacyExpected);
});
test('Netflix rejects incomplete, duplicate and invalid fields without borrowing from another email',()=>{
 const second=[{text:'Email: second@example.test'},{text:'Access key: second-key'},{text:'Profile: Second'},{text:'PIN: 9999'}];
 assert.deepEqual(parseCredentials([...paragraphs,...second],'netflix'),expected);
 assert.throws(()=>parseCredentials([...paragraphs.slice(0,3),...second],'netflix'),/link HTTPS|Netflix cần/);
 assert.throws(()=>parseCredentials([...paragraphs,{text:'PIN: 4567'}],'netflix'),/trùng trường/);
 for(const pin of ['123','12345','12ab',1234])assert.throws(()=>validateNetflixCredentials({...expected,pin}),/4 chữ số/);
 assert.throws(()=>parseCredentials(legacy,'netflix'),/Netflix cần/);
 assert.throws(()=>parseCredentials(paragraphs.slice(0,4),'netflix'),/link HTTPS/);
 assert.throws(()=>validateNetflixCredentials({...expected,twoFactorUrl:'http://example.test/code'}),/link HTTPS/);
 assert.throws(()=>validateNetflixCredentials({...expected,twoFactorUrl:'https://user:pass@example.test/code'}),/link HTTPS/);
 assert.deepEqual(parseCredentials([...paragraphs.slice(0,4),{text:'LẤY MÃ XÁC MINH: BẤM VÀO ĐÂY',links:[{url:expected.twoFactorUrl}]}],'netflix'),expected);
 assert.throws(()=>parseCredentials([{text:lines.slice(0,4).concat(['2FA: Bấm vào đây','Email: second@example.test','2FA: Bấm vào đây']).join('\n'),links:[{url:'https://example.test/second'}]}],'netflix'),/link HTTPS/);
});
const script=await readFile(new URL('../portal-assets/Code.gs',import.meta.url),'utf8');
test('Apps Script selects Netflix multiline account tab and posts all five fields from tables',()=>{
 const content=[{table:{tableRows:[{tableCells:[{content:lines.map(text=>({paragraph:{elements:[{textRun:{content:text+'\n'}}]}}))}]}]}}];
 const doc={tabs:[{tabProperties:{title:'acc chính'},documentTab:{body:{content:[{paragraph:{elements:[{textRun:{content:'Help only'}}]}}]}}},{tabProperties:{title:'Current'},documentTab:{body:{content}}}]};
 const multiline=[{paragraph:{elements:[{textRun:{content:lines.join('\n')}}]}}];
 const sent=[];
 const context=vm.createContext({console,PropertiesService:{getScriptProperties:()=>({getProperty:key=>key==='PORTAL_SYNC_URL'?'https://example.test/portal/api/sync':'fixture-token'})},LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},Docs:{Documents:{get:()=>doc}},UrlFetchApp:{fetch(url,options){if(options.method==='get')return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({sourceIds:['document_netflix']})};sent.push(JSON.parse(options.payload));return {getResponseCode:()=>200};}}});
 vm.runInContext(script,context);
 assert.equal(context.portalSourceContent_({tabs:[doc.tabs[0],{tabProperties:{title:'Current'},documentTab:{body:{content:multiline}}}]}),multiline);
 context.syncPortal();
 assert.deepEqual(parseCredentials(sent[0].paragraphs,'netflix'),expected);
 assert.deepEqual(parseCredentials(fromGoogleDocument({body:{content}}),'netflix'),expected);
});
test('sync encrypts Netflix and legacy shapes separately, serves customer fields, retains last valid data on failure',async()=>{
 const accounts=[{id:'netflix-account',source_id:'document_netflix',service:'netflixf1',label:'Netflix - Slot fam 5',active:1,observed_at:0},{id:'legacy-account',source_id:'document_legacy',service:'chatgpt',label:'ChatGPT',active:1,observed_at:0}];
 const env={PORTAL_KEY:base64(new Uint8Array(32).fill(42)),PORTAL_DB:{prepare(sql){return {bind(...args){return {
 async first(){
  if(sql.includes('SELECT * FROM portal_accounts'))return accounts.find(a=>a.source_id===args[0]);
  if(sql.includes('SET secret=')){const row=accounts.find(a=>a.id===args[4]);Object.assign(row,{secret:args[0],checked_at:args[1],updated_at:args[2],observed_at:args[3],sync_error:null});return {id:row.id};}
  throw new Error('Unexpected SQL: '+sql);
 },async run(){assert.match(sql,/SET sync_error=/);const row=accounts.find(a=>a.id===args[2]);row.sync_error=args[0];row.observed_at=args[1];},
 async all(){assert.match(sql,/FROM portal_sessions/);return {results:accounts.map(a=>({...a,display_name:'Fixture',expires_at:Date.now()+60000}))};}
 };}};}}};
 // Existing Netflix rows can have the old secret shape before their first new sync.
 accounts[0].secret=await seal(legacyExpected,env.PORTAL_KEY,'account:netflix-account');
 for(const [index,rows] of [[0,paragraphs],[1,legacy]])assert.equal((await updateFromDoc(env,accounts[index].source_id,rows,Date.now())).changed,true);
 assert.deepEqual(await unseal(accounts[0].secret,env.PORTAL_KEY,'account:netflix-account'),expected);
 assert.deepEqual(await unseal(accounts[1].secret,env.PORTAL_KEY,'account:legacy-account'),legacyExpected);
 const before=accounts[0].secret;
 await assert.rejects(updateFromDoc(env,'document_netflix',paragraphs.slice(0,3),accounts[0].observed_at+1),/link HTTPS|Netflix cần/);
 assert.equal(accounts[0].secret,before);assert(accounts[0].sync_error);
 for(const [id,fields] of [['netflix-account',expected],['legacy-account',legacyExpected]]){
  const response=await handlePortal(new Request('https://example.test/portal/api/snapshot?account='+id,{headers:{Cookie:'__Host-cotdo_customer=fixture'}}),env);
  assert.equal(response.status,200);const result=await response.json();
  for(const [key,value] of Object.entries(fields))assert.equal(result.details[key],value);
  assert(result.accounts.every(a=>!('secret' in a)&&!('accessKey' in a)&&!('password' in a)));
 }
});
const customerScript=await readFile(new URL('../customer-portal/customer.js',import.meta.url),'utf8');
const html=await readFile(new URL('../customer-portal/index.html',import.meta.url),'utf8');
function customer(){
 const element=()=>({value:'',type:'password',hidden:false,textContent:'',children:[],dataset:{},attributes:{},classList:{toggle(){}},setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];if(k==='href')delete this.href;},addEventListener(type,listener){this[type]=listener;},append(...nodes){this.children.push(...nodes);},replaceChildren(fragment){this.children=fragment?.children??[];},scrollIntoView(){}});
 const elements=new Map([...html.matchAll(/id="([^"]+)"/g)].map(match=>[match[1],element()]));
 const context=vm.createContext({serviceBrand,URL,Intl,AbortController,clearTimeout,setTimeout,history:{replaceState(){}},location:{href:'https://example.test/customer-portal/'},document:{readyState:'loading',querySelector:()=>({content:'https://example.test/portal/api'}),getElementById:id=>elements.get(id),addEventListener(){},createElement:element,createDocumentFragment:element},window:{addEventListener(){}},navigator:{clipboard:{writeText:async value=>{context.copied=value;}}}});
 vm.runInContext(customerScript.replace(/^import .*;\r?\n/gm,''),context);
 return {context,el:id=>elements.get(id)};
}
test('customer switches Netflix to standard accounts, masks secrets, copies fields and clears on logout',async()=>{
 const {context,el}=customer();
 context.renderDetails({id:'n',service:'netflix',label:'Netflix',...expected});
 assert.equal(el('user-label').textContent,'Email');assert.equal(el('password-label').textContent,'Access key');
 assert.equal(el('username').value,expected.email);assert.equal(el('password').value,expected.accessKey);
 assert.equal(el('profile-name').value,expected.profileName);assert.equal(el('profile-pin').value,'0123');
 assert.equal(el('two-factor').hidden,false);assert.equal(el('two-factor').href,expected.twoFactorUrl);assert.equal(el('netflix-fields').hidden,false);
 assert.equal(el('sync-warning').hidden,true);
 assert.equal(el('password').type,'password');assert.equal(el('profile-pin').type,'password');
 el('show-pin').click();assert.equal(el('profile-pin').type,'text');
 await el('copy-pin').click({currentTarget:el('copy-pin')});assert.equal(context.copied,'0123');
 context.renderDetails({id:'c',service:'chatgpt',label:'ChatGPT',...legacyExpected});
 assert.equal(el('user-label').textContent,'Tài khoản');assert.equal(el('password-label').textContent,'Mật khẩu');
 assert.equal(el('username').value,legacyExpected.username);assert.equal(el('password').value,legacyExpected.password);
 assert.equal(el('two-factor').hidden,false);assert.equal(el('two-factor').href,legacyExpected.twoFactorUrl);
 assert.equal(el('netflix-fields').hidden,true);assert.equal(el('profile-pin').value,'');
 context.renderDetails({id:'n',service:'netflix',label:'Netflix',...expected});assert.equal(el('profile-pin').type,'password');
 context.clearDetails();for(const id of ['username','password','profile-name','profile-pin'])assert.equal(el(id).value,'');
 assert.equal(el('details').hidden,true);assert.equal(el('two-factor').href,undefined);
 context.renderDetails({id:'n',service:'netflix',label:'Netflix',...legacyExpected});
 assert.equal(el('sync-warning').hidden,false);assert.equal(el('password').value,'');assert.equal(el('two-factor').href,legacyExpected.twoFactorUrl);
});

test('app logos follow display names and accept custom service suffixes',()=>{
 const {context,el}=customer();
 for(const [code,label,logo] of [['netflixf1','Netflix - Slot fam 5','netflix.png'],['nf-slot5','Netflix - Slot fam 5','netflix.png'],['custom-01','Tài khoản Google Drive 2TB','google-drive.png'],['google-photos2','Google Photos','google-photos.png'],['gptindividual1','GPT Riêng 1','chatgpt.png'],['capcutpro','CapCut Pro','capcut.png'],['custom','Spotify Premium','spotify.png']]){
  assert.equal(context.serviceLogo(code,label),logo);
 }
 context.renderServices([{id:'netflix-account',service:'netflixf1',label:'Netflix - Slot fam 5'}]);
 assert.equal(el('services').children[0].children[0].children[0].src,'../assets/netflix.png');
});

test('a single Netflix service shows pending details, then its five synced fields',async()=>{
 const {context,el}=customer();
 const account={id:'netflix-account',service:'netflixf1',label:'Netflix - Slot fam 5',sync_error:'fixture sync failure'};
 let snapshot={accounts:[account],details:null};
 context.fetch=async()=>({ok:true,json:async()=>snapshot});
 await context.refresh();context.cancelRefresh();
 assert.equal(el('details').hidden,false);assert.equal(el('credential-fields').hidden,true);assert.equal(el('details-pending').hidden,false);
 assert.match(el('details-pending').textContent,/chưa đồng bộ/);assert.equal(el('account-label').textContent,account.label);
 snapshot={accounts:[account],details:{...account,...expected}};
 await context.refresh();context.cancelRefresh();
 assert.equal(el('details').hidden,false);assert.equal(el('credential-fields').hidden,false);assert.equal(el('details-pending').hidden,true);
 assert.equal(el('password-label').textContent,'Access key');assert.equal(el('profile-name').value,expected.profileName);assert.equal(el('profile-pin').value,expected.pin);
 assert.equal(el('two-factor').href,expected.twoFactorUrl);
});
