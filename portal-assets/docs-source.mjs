// Store one canonical reference per Docs/tab pair in source_id.
// Keeping bare IDs unchanged preserves existing connections and sync payloads.
export function documentSource(value) {
 if(typeof value!=='string'||value.length>2000)throw new Error('Link hoặc ID Google Docs không hợp lệ.');
 const input=value.trim();
 let documentId,tabId=null;
 if(input.startsWith('https://')){
  let url;try{url=new URL(input);}catch{throw new Error('Link Google Docs không hợp lệ.');}
  const match=url.pathname.match(/^\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,200})(?:\/|$)/);
  if(url.hostname!=='docs.google.com'||url.username||url.password||url.port||!match)throw new Error('Cần link Google Docs hợp lệ.');
  documentId=match[1];
  const tabs=[...url.searchParams.getAll('tab'),...new URLSearchParams(url.hash.slice(1)).getAll('tab')];
  if(tabs.length>1)throw new Error('Link Docs chỉ được chọn một tab.');
  if(tabs.length)tabId=tabs[0];
 }else{
  const match=input.match(/^([A-Za-z0-9_-]{10,200})(?:\?tab=([A-Za-z0-9._-]{1,200}))?$/);
  if(!match)throw new Error('Link hoặc ID Google Docs không hợp lệ.');
  documentId=match[1];tabId=match[2]??null;
 }
 if(tabId!==null&&!/^[A-Za-z0-9._-]{1,200}$/.test(tabId))throw new Error('ID tab Google Docs không hợp lệ.');
 const sourceId=documentId+(tabId===null?'':'?tab='+tabId);
 return {sourceId,documentId,tabId,url:'https://docs.google.com/document/d/'+documentId+'/edit'+(tabId===null?'':'?tab='+tabId)};
}
