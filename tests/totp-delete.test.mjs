import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {handlePortal} from '../cloudflare/portal/index.mjs';
import {digest,randomToken,seal} from '../cloudflare/portal/crypto.mjs';

globalThis.crypto = webcrypto;
const origin='https://cotdostore.github.io';
const url=origin+'/shopweb/two-factor/';
const api='https://worker.example/portal/api';

test('admin can revoke one 2FA link without changing another',async()=>{
 const admin=randomToken(),first=randomToken(),second=randomToken();
 const secret=btoa(String.fromCharCode(...webcrypto.getRandomValues(new Uint8Array(32))));
 const sessions=new Map([[await digest(admin),{role:'admin',expires_at:Date.now()+60_000}]]);
 const entries=new Map();
 for(const token of [first,second]){
  const key='totp:'+await digest(token);
  entries.set(key,await seal({token,setupKey:'JBSWY3DPEHPK3PXP'},secret,key));
 }
 const env={PORTAL_KEY:secret,PORTAL_DB:{prepare(sql){return {bind(...args){return {
  async first(){
   if(sql.startsWith('SELECT * FROM portal_sessions'))return sessions.get(args[0])??null;
   if(sql.startsWith('DELETE FROM portal_config'))return entries.delete(args[0])?{key:args[0]}:null;
   if(sql.startsWith('SELECT value FROM portal_config'))return entries.has(args[0])?{value:entries.get(args[0])}:null;
   throw new Error('Unexpected SQL: '+sql);
  }
 };}};}}};
 const request=(path,method,token,body)=>new Request(api+path,{method,headers:{Origin:origin,Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
 const firstUrl=url+'#'+first,secondUrl=url+'#'+second;
 assert.equal((await handlePortal(request('/admin/totp','DELETE',randomToken(),{url:firstUrl}),env)).status,401);
 assert.equal(entries.size,2);
 assert.equal((await handlePortal(request('/admin/totp','DELETE',admin,{url:'https://evil.example/#'+first}),env)).status,400);
 assert.equal((await handlePortal(request('/admin/totp','DELETE',admin,{url:firstUrl}),env)).status,200);
 assert.equal((await handlePortal(request('/admin/totp','DELETE',admin,{url:firstUrl}),env)).status,404);
 assert.equal((await handlePortal(request('/totp','GET',first),env)).status,401);
 assert.equal((await handlePortal(request('/totp','GET',second),env)).status,200);
 assert.equal(entries.size,1);
 assert.equal(secondUrl.startsWith(url),true);
});

