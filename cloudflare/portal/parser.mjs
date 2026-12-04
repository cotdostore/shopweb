import {serviceBrand} from '../../portal-assets/service-brand.mjs';

export function normalizeId(value) {
 if (typeof value !== 'string') throw new Error('ID không hợp lệ.');
 const id=value.trim().toLowerCase();
 if (!/^[a-z0-9][a-z0-9_-]{5,63}$/.test(id)) throw new Error('ID cần 6–64 ký tự: chữ không dấu, số, _ hoặc -.');
 return id;
}
export function safeUrl(value) {
 try { const url=new URL(value); return url.protocol==='https:'&&!url.username&&!url.password ? url.href : null; } catch { return null; }
}
// Source paragraphs are data only. No source text is evaluated or used as commands.
export const isNetflixService=(service,label='')=>serviceBrand(service,label)?.id==='netflix';
export function validateNetflixCredentials(value) {
 if(typeof value?.email!=='string'||value.email.length>500||!(/^[^\s@]+@[^\s@]+\.[^\s@]+$/).test(value.email.trim())||
  typeof value.accessKey!=='string'||!value.accessKey.trim()||value.accessKey.length>1000||
  typeof value.profileName!=='string'||!value.profileName.trim()||value.profileName.length>500||
  typeof value.pin!=='string'||!/^\d{4}$/.test(value.pin.trim()))
  throw new Error('Netflix cần email, access key, tên profile và mã PIN gồm 4 chữ số.');
 const twoFactorUrl=safeUrl(value.twoFactorUrl);
 if(!twoFactorUrl)throw new Error('Netflix cần đúng một link HTTPS lấy mã 2FA trong Docs.');
 return {email:value.email.trim(),accessKey:value.accessKey.trim(),profileName:value.profileName.trim(),pin:value.pin.trim(),twoFactorUrl};
}
function parseNetflix(rows) {
 const emailValue=text=>text.replace(/^(?:tk|tài khoản|tai khoan|email)\s*:\s*/i,'');
 const splitRows=rows.filter(p=>p.text);
 const lines=splitRows.map(p=>p.text);
 const emails=lines.flatMap((text,i)=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue(text))?[i]:[]);
 if(!emails.length)throw new Error('Không tìm thấy dòng email tài khoản trong Docs.');
 const fields={email:emailValue(lines[emails[0]])};
 const labels=/^(access[\s_-]*(?:key|code)|tên\s+profile|ten\s+profile|profile(?:\s+name)?|(?:mã\s+|ma\s+)?pin)\s*:\s*(.*)$/i;
 const account=lines.slice(emails[0]+1,emails[1]??lines.length);
 for(let i=0;i<account.length;i++){
  const match=account[i].match(labels);if(!match)continue;
  const key=/^access/i.test(match[1])?'accessKey':/pin$/i.test(match[1])?'pin':'profileName';
  if(Object.hasOwn(fields,key))throw new Error('Thông tin Netflix bị trùng trường trong Docs.');
  const value=match[2]||(!labels.test(account[i+1]??'')?account[++i]:'');
  fields[key]=value??'';
 }
 fields.twoFactorUrl=verificationUrl(splitRows.slice(emails[0]+1,emails[1]??lines.length),true);
 return validateNetflixCredentials(fields);
}
function verificationUrl(accountRows,preferExplicit=false) {
 const candidates=accountRows.filter(p=>/xác minh|xac minh|2fa|bấm vào đây|bam vao day/i.test(p.text))
 .flatMap(p=>{
  const explicit=p.text.match(/^(?:link\s*)?(?:2fa|lấy mã(?:\s+xác minh)?|lay ma(?:\s+xac minh)?|xác minh|xac minh)\s*:\s*(https:\/\/\S+)$/i);
  // Pasting a new Netflix URL can leave the old Docs hyperlink target behind.
  // An explicitly labeled URL is the value shown to the account owner.
  if(preferExplicit&&explicit)return [safeUrl(explicit[1])].filter(Boolean);
  return [...p.links.map(l=>safeUrl(l.url)),explicit?safeUrl(explicit[1]):null].filter(Boolean);
 });
 const urls=[...new Set(candidates)];
 if(urls.length!==1) throw new Error('Cần đúng một link HTTPS lấy mã 2FA trong Docs.');
 return urls[0];
}
export function parseCredentials(paragraphs,service='',label='') {
 if (!Array.isArray(paragraphs)||paragraphs.length>5000) throw new Error('Cấu trúc tài liệu không hợp lệ.');
 const rows=paragraphs.flatMap(p=>{
  // Docs represents Shift+Enter as a vertical tab (U+000B), not a paragraph.
  const lines=(typeof p?.text==='string'?p.text:'').split(/\r\n|[\n\r\v\u2028\u2029]/).map(text=>text.trim());
  const emailCount=lines.filter(text=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.replace(/^(?:tk|tài khoản|tai khoan|email)\s*:\s*/i,''))).length;
  // Without character offsets, hyperlinks spanning multiple accounts are ambiguous.
  // Explicit 2FA URLs on each account's own line remain supported.
  const links=emailCount>1?[]:Array.isArray(p?.links)?p.links:[];
  return lines.map(text=>({text,links}));
 });
 if(isNetflixService(service,label))return parseNetflix(rows);
 const emails=rows.flatMap((p,i)=>{
  const value=p.text.replace(/^(?:tk|tài khoản|tai khoan|email)\s*:\s*/i,'');
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)?[{i,value}]:[];
 });
 if(!emails.length) throw new Error('Không tìm thấy dòng email tài khoản trong Docs.');
 const email=emails[0];
 // Keep the first account's password and 2FA together; never borrow from the next account.
 const accountRows=rows.slice(email.i+1,emails[1]?.i??rows.length);
 const password=accountRows.find(p=>p.text)?.text.replace(/^(?:mk|mật khẩu|mat khau)\s*:\s*/i,'');
 if(!password||password.length>1000||/^(?:\(|lấy mã|lay ma|https?:|(?:link\s*)?2fa\s*:)/i.test(password)) throw new Error('Chưa xác định được dòng mật khẩu ngay sau email.');
 return {username:email.value,password,twoFactorUrl:verificationUrl(accountRows)};
}
export function fromGoogleDocument(doc) {
 const paragraphs=[];
 function content(items) {
  for(const item of items??[]) {
   if(item.paragraph) { const runs=(item.paragraph.elements??[]).map(e=>e.textRun).filter(Boolean);
    paragraphs.push({text:runs.map(r=>r.content??'').join(''),links:runs.filter(r=>r.textStyle?.link?.url).map(r=>({url:r.textStyle.link.url}))}); }
   for(const row of item.table?.tableRows??[]) for(const cell of row.tableCells??[]) content(cell.content);
  }
 }
 function tabs(items) {for(const tab of items??[]){content(tab.documentTab?.body?.content??tab.body?.content);tabs(tab.childTabs);}}
 if(doc.tabs?.length) tabs(doc.tabs); else content(doc.body?.content);
 return paragraphs;
}
