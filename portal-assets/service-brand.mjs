const brands=[
 ['chatgpt','ChatGPT','chatgpt.png',['chatgpt','openai','gpt']],
 ['netflix','Netflix','netflix.png',['netflix']],
 ['google-drive','Google Drive','google-drive.png',['googledrive','ggdrive']],
 ['google-photos','Google Photos','google-photos.png',['googlephotos','ggphotos']],
 ['google-one','Google One','ggone.png',['googleone','ggone']],
 ['gemini','Gemini','gemini.png',['googlegemini','gggemini','gemini']],
 ['google','Google','google.svg',['google','gg']],
 ['youtube','YouTube','youtube.png',['youtube','ytb','yt']],
 ['apple-arcade','Apple Arcade','apple-arcade.png',['applearcade']],
 ['apple-music','Apple Music','apple-music.png',['applemusic']],
 ['apple-tv','Apple TV','apple-tv.png',['appletv']],
 ...['icloud','canva','capcut','duolingo','meitu','quizlet','scribd','soundcloud','spotify','studocu']
  .map(id=>[id,id[0].toUpperCase()+id.slice(1),id+'.png',[id]])
];
const aliases=brands.flatMap(([id,name,logo,aliases])=>aliases.map(alias=>({alias,id,name,logo})))
 .sort((a,b)=>b.alias.length-a.alias.length);
export function serviceBrand(service,label='') {
 for(const value of [label,service]){
  const words=String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/gi,'d').toLowerCase().match(/[a-z0-9]+/g)??[];
  const candidates=words.map((_,i)=>words.slice(i).join(''));
  // Prefer the displayed app name and specific brands before parent brands.
  const match=aliases.find(({alias})=>candidates.some(value=>value.startsWith(alias)));
  if(match)return match;
 }
}
