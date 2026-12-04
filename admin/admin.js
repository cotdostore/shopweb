import {grantExpiry} from '../portal-assets/duration.mjs';
import {documentSource} from '../portal-assets/docs-source.mjs';
const $=id=>document.getElementById(id);let state=null,accessToken=null,generation=0,loadVersion=0;
const remoteApi=document.querySelector('meta[name="portal-api"]').content;
const formatter=new Intl.DateTimeFormat('vi-VN',{dateStyle:'short',timeStyle:'short',timeZone:'Asia/Ho_Chi_Minh'});
const date=value=>value?formatter.format(value):'—';
function notice(text,error=false){$('status').textContent=text;$('status').classList.toggle('error',error);$('status').hidden=!text;}
function loggedOut(){generation++;accessToken=null;state=null;$('admin').hidden=true;$('login').hidden=false;$('logout').hidden=true;$('sync-config').textContent='';$('sync-config').hidden=true;$('account-form').reset();$('customers').replaceChildren();$('accounts').replaceChildren();$('totp-form')?.reset();renderTotpLinks([]);}
async function api(path,method='GET',data){const response=await fetch(remoteApi+path,{method,cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(15000),headers:{...(data?{'Content-Type':'application/json'}:{}),...(accessToken?{Authorization:'Bearer '+accessToken}:{})},body:data?JSON.stringify(data):undefined});const result=await response.json();if(!response.ok){if(response.status===401&&accessToken)loggedOut();const error=new Error(result.error||'Kết nối lỗi.');error.status=response.status;throw error;}if(path==='/admin/login'||path==='/admin/bootstrap')accessToken=result.token;return result;}
async function action(fn){try{await fn();}catch(error){notice(error.message,true);}}
function node(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;}
function button(text,fn,cls='secondary'){const el=node('button',text,cls);el.type='button';el.addEventListener('click',()=>action(async()=>{el.disabled=true;try{await fn();}finally{el.disabled=false;}}));return el;}
function options(id,items,label){const select=$(id),previous=select.value;select.replaceChildren();for(const item of items){const option=node('option',label(item));option.value=item.id;select.append(option);}if(items.some(x=>x.id===previous))select.value=previous;}
function renderTotpLinks(links){
 const list=$('totp-links');
 if(!list)return;
 const rows=document.createDocumentFragment();
 for(const link of links){
  const row=node('tr'),name=node('td'),value=node('td'),controls=node('div',null,'copy-row');
  name.append(node('strong',link.label),node('small',date(link.createdAt)));
  const input=node('input');
  input.readOnly=true;input.value=link.url;input.setAttribute('aria-label','Link web '+link.label);
  const copy=button('Sao chép',async()=>{
   try{await navigator.clipboard.writeText(input.value);copy.textContent='Đã chép';}
   catch{input.select();notice('Đã chọn link. Bấm Ctrl+C để sao chép.');}
  });
  const remove=button('Xóa',async()=>{
   if(!confirm('Xóa link 2FA "'+link.label+'"? Link này sẽ ngừng tạo mã ngay. Nếu đã gắn vào tài khoản hoặc Google Docs, hãy thay link ở đó.'))return;
   const version=generation;
   await api('/admin/totp','DELETE',{url:link.url});
   if(version!==generation)return;
   await load();
   if(version===generation)notice('Đã xóa link 2FA "'+link.label+'". Link cũ không còn lấy được mã.');
  },'secondary danger');
  controls.append(input,copy,remove);value.append(controls);row.append(name,value);rows.append(row);
 }
 list.replaceChildren(rows);
 $('totp-empty').hidden=links.length>0;
}
function render(){
 const accountsById=new Map(state.accounts.map(account=>[account.id,account]));
 const grantsByCustomer=new Map();
 for(const grant of state.grants){const list=grantsByCustomer.get(grant.customer_id);if(list)list.push(grant);else grantsByCustomer.set(grant.customer_id,[grant]);}
 $('stats').textContent=state.customers.length+' khách · '+state.accounts.length+' tài khoản dịch vụ';
 options('grant-customer',state.customers.filter(c=>c.active),c=>c.accessId+' · '+c.name);
 options('grant-account',state.accounts.filter(a=>a.active),a=>a.label+' / '+a.service);
 $('sync-state').textContent=state.syncConfigured?'Đã tạo token đồng bộ. Kiểm tra trạng thái từng tài khoản bên trên để xác nhận script đang chạy.':'Chưa tạo token đồng bộ. Hoàn tất các bước dưới để bật tự động.';
 $('customers').replaceChildren();const search=$('search').value.toLowerCase();
 for(const user of state.customers.filter(c=>(c.accessId+' '+c.name).toLowerCase().includes(search))){
  const row=node('tr'),name=node('td');name.append(node('strong',user.accessId),node('small',user.name+(user.messengerId?' · Messenger':'')));row.append(name);
  const status=node('td');status.append(node('span',user.active?'Đang mở':'Đã khóa','tag'+(user.active?'':' blocked')));row.append(status);
  const list=node('td');for(const grant of grantsByCustomer.get(user.id)??[]){
   const account=accountsById.get(grant.account_id),line=node('div');
   const expired=grant.expires_at&&grant.expires_at<=Date.now();line.append(node('span',(account?.label??'Tài khoản')+' · '+(expired?'Hết hạn ':grant.expires_at?'Đến ':'Không giới hạn ')+(grant.expires_at?date(grant.expires_at):'')));
   line.append(button('Thu hồi',async()=>{await api('/admin/grant','DELETE',{customerId:user.id,accountId:grant.account_id});await load();} ,'ghost'));list.append(line);
  }if(!list.childNodes.length)list.textContent='Chưa cấp dịch vụ';row.append(list);
  const tools=node('td'),wrap=node('div',null,'table-actions');
  wrap.append(button(user.active?'Khóa':'Mở lại',async()=>{await api('/admin/customer','PUT',{id:user.id,active:!user.active});await load();notice(user.active?'Đã khóa ID và hủy phiên truy cập.':'Đã mở lại ID. Hạn dùng dịch vụ giữ nguyên.');},user.active?'secondary danger':'secondary'));
  wrap.append(button('Xóa ID',async()=>{
   if(!confirm('Xóa vĩnh viễn ID "'+user.accessId+'"? Các quyền dịch vụ và phiên đăng nhập của ID này cũng sẽ bị xóa.'))return;
   await api('/admin/customer','DELETE',{id:user.id});await load();notice('Đã xóa ID '+user.accessId+', thu hồi quyền và hủy phiên đăng nhập.');
  },'secondary danger'));
  wrap.append(button('Chép tin nhắn',async()=>{await navigator.clipboard.writeText('ID truy cập của bạn: '+user.accessId+'\nhttps://cotdostore.github.io/shopweb/customer-portal/\nNhập ID để xem dịch vụ đã được cấp và thông tin mới nhất.');notice('Đã chép tin nhắn để gửi khách.');}));tools.append(wrap);row.append(tools);$('customers').append(row);
 }
 $('accounts').replaceChildren();
 for(const account of state.accounts){
  const row=node('tr'),name=node('td');name.append(node('strong',account.label),node('small',account.service+(!account.active?' · Đã tắt':'')));row.append(name);
  const source=node('td',account.source_id?'Google Docs':'Thủ công');if(account.source_id){const a=node('a','Mở Docs ↗');const doc=documentSource(account.source_id);a.href=doc.url;if(doc.tabId)source.append(node('small','Tab: '+doc.tabId));a.target='_blank';a.rel='noopener noreferrer';source.append(node('br'),a);}row.append(source);
  const sync=node('td');sync.append(node('span',account.sync_error?'Đồng bộ lỗi':!account.checked_at?'Chưa đồng bộ':Date.now()-account.checked_at>300000?'Chưa xác nhận gần đây':'Đã cập nhật','tag'+(account.sync_error?' blocked':'')),node('small',date(account.checked_at)));if(account.sync_error)sync.append(node('small',account.sync_error));row.append(sync);
  const tools=node('td'),actions=node('div',null,'table-actions');actions.append(button('Chỉnh sửa',()=>openAccount(account)));
  actions.append(button('Xóa',async()=>{
   if(!confirm('Xóa tài khoản dịch vụ "'+account.label+'"? Thông tin đã lưu và toàn bộ quyền cấp cho tài khoản này sẽ bị xóa. Google Docs gốc vẫn giữ nguyên.'))return;
   await api('/admin/account','DELETE',{id:account.id});
   if($('account-id').value===account.id){$('account-form').reset();$('account-form').hidden=true;}
   await load();notice('Đã xóa tài khoản dịch vụ và quyền cấp liên quan. Google Docs gốc vẫn giữ nguyên.');
  },'secondary danger'));tools.append(actions);row.append(tools);$('accounts').append(row);
 }
}
async function load(){const version=generation,request=++loadVersion,data=await api('/admin/state');if(version!==generation||request!==loadVersion)return;state=data;$('login').hidden=true;$('admin').hidden=false;$('logout').hidden=false;render();renderTotpLinks(state.totpLinks??[]);}
function openAccount(account){$('account-form').reset();$('account-form').hidden=false;$('manual-fields').hidden=true;$('account-id').value=account?.id??'';$('account-service').value=account?.service??'chatgpt';$('account-label').value=account?.label??'';$('account-source').value=account?.source_id?documentSource(account.source_id).url:'';$('account-active').checked=account?!!account.active:true;$('account-form-title').textContent=account?'Chỉnh sửa tài khoản':'Thêm tài khoản';$('account-form').scrollIntoView({behavior:'smooth'});}
$('admin-login').addEventListener('submit',event=>{event.preventDefault();const submit=event.submitter;action(async()=>{submit.disabled=true;try{await api('/admin/login','POST',{token:$('github-token').value.trim()});$('github-token').value='';await load();notice('Đã kết nối quản trị.');}finally{submit.disabled=false;}});});
$('customer-form').addEventListener('submit',event=>{event.preventDefault();action(async()=>{await api('/admin/customers','POST',{accessId:$('customer-id').value,name:$('customer-name').value});$('customer-form').reset();await load();notice('Đã tạo ID. Cấp tài khoản dịch vụ cho khách ở phần bên cạnh.');});});
$('grant-duration').addEventListener('change',()=>{$('custom-expiry').hidden=$('grant-duration').value!=='custom';$('grant-expiry').required=$('grant-duration').value==='custom';});
$('grant-form').addEventListener('submit',event=>{event.preventDefault();action(async()=>{const duration=$('grant-duration').value,expiresAt=duration==='custom'?new Date($('grant-expiry').value).getTime():grantExpiry(duration).expiresAt;await api('/admin/grant','POST',{customerId:$('grant-customer').value,accountId:$('grant-account').value,...(duration==='custom'?{expiresAt}:{duration})});await load();notice('Đã cấp quyền đến '+date(expiresAt)+' (giờ VN).');});});
$('account-form').addEventListener('submit',event=>{event.preventDefault();action(async()=>{const source=$('account-source').value.trim(),sourceId=source?documentSource(source).sourceId:'';const id=$('account-id').value,data={id,service:$('account-service').value,label:$('account-label').value,sourceId,active:$('account-active').checked};if($('manual-toggle').checked)data.credentials={username:$('account-user').value,password:$('account-password').value,twoFactorUrl:$('account-2fa').value};await api('/admin/account',id?'PUT':'POST',data);$('account-form').reset();$('account-form').hidden=true;await load();notice('Đã lưu tài khoản. Docs đang bật sẽ được script tự lấy trong lượt đồng bộ tiếp theo (khoảng 5 phút).');});});
$('manual-toggle').addEventListener('change',()=>{$('manual-fields').hidden=!$('manual-toggle').checked;for(const id of ['account-user','account-password','account-2fa'])$(id).required=$('manual-toggle').checked;});
$('totp-form')?.addEventListener('submit',event=>{
 event.preventDefault();
 const form=event.currentTarget,submit=event.submitter,version=generation;
 action(async()=>{
  submit.disabled=true;
  try{
   const link=await api('/admin/totp','POST',{label:$('totp-label').value,setupKey:$('totp-key').value});
   if(version!==generation)return;
   form.reset();
   state.totpLinks=[link,...(state.totpLinks??[]).filter(item=>item.url!==link.url)];
   renderTotpLinks(state.totpLinks);
   await load();
   if(version===generation)notice('Đã tạo link 2FA. Bấm Sao chép ở mục Tạo link 2FA.');
  }finally{submit.disabled=false;}
 });
});
$('sync-token').addEventListener('click',()=>action(async()=>{if(state.syncConfigured&&!confirm('Thay token sẽ ngắt script đang dùng token cũ. Tiếp tục?'))return;const data=await api('/admin/sync-token','POST',{});$('sync-config').textContent='PORTAL_SYNC_URL = '+data.endpoint+'\nPORTAL_SYNC_TOKEN = '+data.token+'\n\nLưu các giá trị này vào Script properties. Token chỉ hiển thị ở lần tạo này.';$('sync-config').hidden=false;await load();notice('Đã tạo token mới. Cập nhật Script properties rồi chạy installSync.');}));
$('new-account').addEventListener('click',()=>openAccount(null));$('cancel-account').addEventListener('click',()=>{$('account-form').reset();$('account-form').hidden=true;});$('search').addEventListener('input',()=>state&&render());$('reload').addEventListener('click',()=>action(load));
$('logout').addEventListener('click',()=>action(async()=>{try{await api('/logout','POST',{admin:true});notice('Đã đăng xuất.');}finally{loggedOut();}}));
const setup=new URLSearchParams(location.hash.slice(1)).get('setup');
if(setup){history.replaceState(null,'',location.pathname);action(async()=>{await api('/admin/bootstrap','POST',{token:setup});await load();notice('Đã mở phiên quản trị riêng. Link khởi tạo đã được sử dụng.');});}
else loggedOut();
window.addEventListener('pagehide',loggedOut);
