import { normalizeSmb } from './core.js';

export function normalizeSyncName(name) {
  const clean = String(name ?? '').trim().replace(/\s+/g, ' ').normalize('NFC');
  if (!clean || clean.length > 200 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(clean)) {
    throw new Error('请输入有效的同步名称（1–200 个字符），例如漫画名或书库名');
  }
  return clean;
}
export async function nameAliasKey(name) {
  const normalized = `name:${normalizeSyncName(name).toLowerCase()}`;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function smbAliasKey(address,rootName='') {
  const url=new URL(normalizeSmb(address));
  // Host aliases can be linked explicitly; relative paths preserve case.
  const normalized=`smb://${url.host.toLowerCase()}${decodeURIComponent(url.pathname).normalize('NFC').replace(/\/+$/,'')}\nroot:${rootName.normalize('NFC')}`;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(normalized));
  return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
export const progressFingerprint = p => JSON.stringify([p.chapterPath,p.pageName,p.page,Math.round((p.offset||0)*50)]);
export const syncKey = (libraryId,bookKey) => JSON.stringify([libraryId,bookKey.normalize('NFC')]);
const newer = (a,b) => a.readAt>b.readAt || (a.readAt===b.readAt && a.eventId>b.eventId);

export function createSyncClient({ state, save, onRemote, onLibraries=()=>{}, onStatus=()=>{}, fetcher=fetch, now=Date.now }) {
  state.sync ||= {pending:{},clockOffset:0}; state.sync.pending ||= {};
  let libraries=[], known=new Map(), phase='connecting', running=null, timer, interval;
  const status = value => {phase=value;onStatus(value);};
  async function request(body) {
    const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),10000);
    try {
      const res=await fetcher('/api/sync',{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',signal:controller.signal,...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
      if(!res.headers.get('content-type')?.includes('application/json'))throw Object.assign(new Error('请登录 ChatGPT 后同步'),{status:401});
      const data=await res.json();if(!res.ok)throw Object.assign(new Error(data.error||'同步暂时不可用'),{status:res.status});
      state.sync.clockOffset=data.serverTime-now();return data;
    } finally {clearTimeout(timeout);}
  }
  function accept(records) {
    for(const remote of records){
      const key=syncKey(remote.libraryId,remote.bookKey), pending=state.sync.pending[key];
      if(pending && !pending.seed && pending.eventId!==remote.eventId && newer(pending,remote))continue;
      if(pending)delete state.sync.pending[key];
      const previous=known.get(key);known.set(key,remote);
      if(previous?.eventId!==remote.eventId)onRemote(remote);
    }
  }
  async function sync() {
    if(running)return running;
    running=(async()=>{
      status('connecting');
      try {
        const snapshot=await request();
        if(JSON.stringify(libraries)!==JSON.stringify(snapshot.libraries)){libraries=snapshot.libraries;onLibraries(libraries);}
        accept(snapshot.progress);
        const batch=Object.values(state.sync.pending).slice(0,50);
        if(batch.length){const result=await request({action:'progress',entries:batch});accept(result.progress);}
        save();status(Object.keys(state.sync.pending).length?'pending':'synced');
      } catch(error){status(error.status===401?'login':'offline');}
      finally {running=null;}
    })();return running;
  }
  function mark(libraryId,bookKey,record,seed=false) {
    const key=syncKey(libraryId,bookKey), pending=state.sync.pending[key];
    if(seed && pending && !pending.seed)return;
    const readAt=Math.max(Math.round((seed?record.time:now())+(state.sync.clockOffset||0)),(pending?.readAt||0)+1,seed?0:(known.get(key)?.readAt||0)+1);
    state.sync.pending[key]={libraryId,bookKey:bookKey.normalize('NFC'),record:{...record},eventId:crypto.randomUUID(),readAt,seed};
    status('pending');save();clearTimeout(timer);timer=setTimeout(sync,1500);
  }
  async function bind(source,syncName,libraryId=null) {
    const cleanName=normalizeSyncName(syncName || source?.name || '');
    const aliasKey=await nameAliasKey(cleanName);
    const result=await request({action:'bind',aliasKey,name:cleanName,grouping:source.grouping||'auto',libraryId});
    accept(result.progress||[]);
    await sync();return result.library;
  }
  return {
    sync,mark,bind,remote:(libraryId,bookKey)=>known.get(syncKey(libraryId,bookKey)),
    get libraries(){return libraries;},get phase(){return phase;},
    start(){sync();interval=setInterval(sync,20000);},
    stop(){clearInterval(interval);clearTimeout(timer);},
  };
}
