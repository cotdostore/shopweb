import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createCustomer,portalCommand} from '../cloudflare/portal/index.mjs';
import {base64} from '../cloudflare/portal/crypto.mjs';
globalThis.crypto??=webcrypto;
const admin='111111111111111';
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
 const directory=mkdtempSync(path.join(tmpdir(),'cotdo-messenger-access-')),file=path.join(directory,'test.sqlite');
 function run(statements=[],schema){const r=spawnSync('python',['-c',sqlite],{input:JSON.stringify({database:file,statements,schema}),encoding:'utf8'});if(r.status!==0)throw new Error(r.stderr);return JSON.parse(r.stdout);}
 run([],readFileSync(new URL('../cloudflare/portal/schema.sql',import.meta.url),'utf8'));
 const db={prepare(sql){return {bind(...params){return {sql,params,async all(){return run([{sql,params}])[0];},async run(){return this.all();},async first(){return (await this.all()).results[0]??null;}};}};},async batch(statements){return run(statements);}};
 return {env:{PORTAL_DB:db,PORTAL_KEY:base64(new Uint8Array(32).fill(42)),PORTAL_ADMIN_PSID:admin},dispose(){unlinkSync(file);rmdirSync(directory);}};
}
const query=(env,sql,...params)=>env.PORTAL_DB.prepare(sql).bind(...params);

test('configured Messenger admin manages IDs from web, other chats and another owner',async()=>{
 const {env,dispose}=database();
 try{
  await query(env,'INSERT INTO portal_accounts(id,service,label,active) VALUES(?,?,?,1)','fixture-gpt','chatgpt','ChatGPT Fixture').run();
  for(const [accessId,owner] of [['chat-id01','customer-one'],['web-id001',null],['otheradmin01','222222222222222'],['own-id001',admin]]){
   const customer=await createCustomer(env,accessId,accessId,owner);
   const accountMessage=await portalCommand('taikhoan',accessId,admin,env);
   assert.match(accountMessage,new RegExp('ID truy cập: '+accessId));assert.match(accountMessage,/https:\/\/cotdostore\.github\.io\/shopweb\/customer-portal\//);
   const granted=await portalCommand('cap',accessId+' gpt 3month',admin,env);
   assert.match(granted,/Đã cấp ChatGPT Fixture/);assert.match(granted,new RegExp('ID truy cập: '+accessId));assert.match(granted,/customer-portal/);
   const grant=await query(env,'SELECT * FROM portal_grants WHERE customer_id=?',customer.id).first();assert(grant.expires_at>Date.now());
   await query(env,'INSERT INTO portal_sessions(token_hash,customer_id,role,expires_at) VALUES(?,?,?,?)','fixture-'+accessId,customer.id,'customer',Date.now()+60000).run();
   assert.match(await portalCommand('block',accessId,admin,env),/Đã khóa/);
   assert.equal((await query(env,'SELECT active FROM portal_customers WHERE id=?',customer.id).first()).active,0);
   assert.equal((await query(env,'SELECT COUNT(*) AS n FROM portal_sessions WHERE customer_id=?',customer.id).first()).n,0);
   assert.match(await portalCommand('unblock',accessId,admin,env),/Đã mở khóa/);
   assert.equal((await query(env,'SELECT active FROM portal_customers WHERE id=?',customer.id).first()).active,1);
   assert.equal((await query(env,'SELECT expires_at FROM portal_grants WHERE customer_id=?',customer.id).first()).expires_at,grant.expires_at);
   assert.match(await portalCommand('xoa',accessId,admin,env),/Đã xóa ID/);
   assert.equal(await query(env,'SELECT id FROM portal_customers WHERE id=?',customer.id).first(),null);
   assert.equal((await query(env,'SELECT COUNT(*) AS n FROM portal_grants WHERE customer_id=?',customer.id).first()).n,0);
  }
  assert.match(await portalCommand('id','newadmin01',admin,env),/Đã tạo ID/);
  assert.match(await portalCommand('id','newadmin01',admin,env),/Đã có ID/);
  assert.equal((await query(env,'SELECT COUNT(*) AS n FROM portal_accounts').first()).n,1);
 }finally{dispose();}
});

test('other Messenger identities keep ownership checks and cannot borrow the configured admin role',async()=>{
 const {env,dispose}=database();
 try{
  const target=await createCustomer(env,'target-id01','Target','target-owner');
  await createCustomer(env,'owner-id01','Caller','caller');
  for(const caller of ['caller','222222222222222',admin+'0'])for(const command of ['taikhoan','block','unblock','xoa']){
   assert.match(await portalCommand(command,'target-id01',caller,env),/cuộc chat khác/);
  }
  for(const value of [undefined,'',' ',admin+' '])for(const command of ['taikhoan','block','unblock','xoa']){
   assert.match(await portalCommand(command,'target-id01',admin,{...env,PORTAL_ADMIN_PSID:value}),/cuộc chat khác/);
  }
  assert.equal((await query(env,'SELECT active FROM portal_customers WHERE id=?',target.id).first()).active,1);
  assert.match(await portalCommand('taikhoan','owner-id01','caller',env),/ID truy cập: owner-id01/);
  assert.match(await portalCommand('taikhoan','missing01',admin,env),/Chưa có ID này/);
 }finally{dispose();}
});
