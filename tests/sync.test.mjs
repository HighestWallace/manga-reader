import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { handleSyncRequest } from '../lib/server-sync.mjs';
import { createSyncClient, nameAliasKey, normalizeSyncName, smbAliasKey, progressFingerprint } from '../public/sync-client.js';

class LocalD1 {
  constructor(){this.db=new DatabaseSync(':memory:');this.db.exec('PRAGMA foreign_keys=ON');for(const name of readdirSync(new URL('../drizzle/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())this.db.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));}
  prepare(sql){const stmt=this.db.prepare(sql);return {bind(...args){return {async first(){return stmt.get(...args)||null;},async all(){return {results:stmt.all(...args)};},async run(){return stmt.run(...args);}};}};}
  async batch(statements){this.db.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());this.db.exec('COMMIT');return out;}catch(e){this.db.exec('ROLLBACK');throw e;}}
}
const record=(page=1)=>({title:'漫画',chapterPath:'第1话',chapterTitle:'第1话',chapterIndex:0,page,pageName:`${page+1}.jpg`,totalPages:20,percent:Math.round((page+1)/20*100),offset:0,time:Date.now()-10000});
function api(db,user='owner'){
  return async(body,extra={})=>{
    const headers={'oai-authenticated-user-id':user,...(body?{'content-type':'application/json',origin:'https://reader.test'}:{}),...extra};
    const res=await handleSyncRequest(new Request('https://reader.test/api/sync',{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})}),db);
    return {status:res.status,...await res.json()};
  };
}
const bind = (call,alias='a'.repeat(64),libraryId=null)=>call({action:'bind',aliasKey:alias,name:'共同书库',grouping:'single',libraryId});

test('同账号相同 SMB 书库匹配，IP/域名别名可手动关联；其他账号隔离',async()=>{
  const db=new LocalD1(),call=api(db),one=await bind(call),two=await bind(call);
  assert.equal(one.library.id,two.library.id);
  const alias=await bind(call,'b'.repeat(64),one.library.id);assert.equal(alias.library.id,one.library.id);
  const snapshot=await call();assert.equal(snapshot.libraries.length,1);assert.equal(snapshot.libraries[0].aliases.length,2);
  assert.equal((await api(db,'other')()).libraries.length,0);
  assert.equal((await bind(api(db,'other'),'b'.repeat(64),one.library.id)).status,404);
});
test('较新阅读位置覆盖旧位置；离线旧事件、重复重试不会覆盖较新页码',async()=>{
  const db=new LocalD1(),call=api(db),{library}=await bind(call),at=Date.now()-3000;
  const write=(page,eventId,readAt,seed=false)=>call({action:'progress',entries:[{libraryId:library.id,bookKey:'.',record:record(page),eventId,readAt,seed}]});
  await write(4,'device-a',at);
  let result=await write(9,'device-b',at+1000);assert.equal(result.progress[0].record.page,9);assert.equal(result.progress[0].revision,2);
  result=await write(2,'offline-old',at+500);assert.equal(result.progress[0].record.page,9);assert.equal(result.progress[0].revision,2);
  result=await write(9,'device-b',at+2000);assert.equal(result.progress[0].revision,2);
  result=await write(0,'legacy-seed',Date.now()+999999,true);assert.equal(result.progress[0].record.page,9);
  result=await write(1,'intentional-backwards',at+2000);assert.equal(result.progress[0].record.page,1);
});
test('新设备绑定时获取云端章节，旧本机记录只能填补空记录',async()=>{
  const db=new LocalD1(),call=api(db),{library}=await bind(call);
  await call({action:'progress',entries:[{libraryId:library.id,bookKey:'作品/卷1',record:record(12),eventId:'newest',readAt:Date.now()-1000}]});
  const second=await bind(call);assert.equal(second.progress[0].record.page,12);assert.equal(second.progress[0].bookKey,'作品/卷1');
});
test('未登录、跨站写入、非法页码、越权书库均被拒绝',async()=>{
  const db=new LocalD1(),call=api(db),{library}=await bind(call);
  assert.equal((await api(db,'')()).status,401);
  assert.equal((await bind(async b=>call(b,{origin:'https://attacker.test'}))).status,403);
  const entry={libraryId:library.id,bookKey:'.',record:record(),eventId:'event',readAt:Date.now()};
  assert.equal((await api(db,'other')({action:'progress',entries:[entry]})).status,403);
  assert.equal((await call({action:'progress',entries:[{...entry,record:{...record(),page:20}}]})).status,400);
  assert.equal((await call()).progress.length,0);
});
test('同步名称规范化大小写、空格与 Unicode，不同名称不会误匹配',async()=>{
  assert.equal(normalizeSyncName('  海贼王  '), '海贼王');
  assert.equal(await nameAliasKey('One  Piece'), await nameAliasKey('one piece'));
  assert.equal(await nameAliasKey('ガ'), await nameAliasKey('カ\u3099'));
  assert.notEqual(await nameAliasKey('作品A'), await nameAliasKey('作品B'));
  assert.throws(() => normalizeSyncName('   '));
  assert.equal(await smbAliasKey('smb://NAS/Comics/','ガ'),await smbAliasKey('smb://nas/Comics','カ\u3099'));
  assert.notEqual(await smbAliasKey('smb://nas/Comics','作品A'),await smbAliasKey('smb://nas/Comics','作品B'));
  assert.equal(progressFingerprint(record(2)),progressFingerprint({...record(2),time:999999}));
});
test('两个设备本地文件夹名不同，只要绑定同名即可匹配并接续统一进度',async()=>{
  const db=new LocalD1();let time=Date.now()-5000;
  const fetcher=async(_url,options={})=>handleSyncRequest(new Request('https://reader.test/api/sync',{...options,headers:{...options.headers,'oai-authenticated-user-id':'owner',origin:'https://reader.test'}}),db);
  const receivedA=[],receivedB=[];
  const a=createSyncClient({state:{},save(){},onRemote:r=>receivedA.push(r),fetcher,now:()=>time});
  const b=createSyncClient({state:{},save(){},onRemote:r=>receivedB.push(r),fetcher,now:()=>time});
  const library=await a.bind({name:'Mac_Local_Folder',grouping:'single'},'网球王子');
  const same=await b.bind({name:'iPad_SMB_Folder',grouping:'single'},'  网球王子 ');assert.equal(same.id,library.id);assert.equal(same.name,'网球王子');
  a.mark(library.id,'.',record(5));await a.sync();await b.sync();assert.equal(receivedB.at(-1).record.page,5);
  b.mark(library.id,'.',record(13));await b.sync();await a.sync();assert.equal(receivedA.at(-1).record.page,13);
  a.mark(library.id,'.',record(0),true);await a.sync();assert.equal((await api(db)()).progress[0].record.page,13);
  a.stop();b.stop();
});
test('断网队列跨页面重开保留，重连后接收另一设备的新进度',async()=>{
  const db=new LocalD1(),call=api(db),{library}=await bind(call);let offline=true;
  const state={},received=[];
  const fetcher=async(_url,options={})=>{if(offline)throw new TypeError('offline');return handleSyncRequest(new Request('https://reader.test/api/sync',{...options,headers:{...options.headers,'oai-authenticated-user-id':'owner',origin:'https://reader.test'}}),db);};
  const first=createSyncClient({state,save(){},onRemote(){},fetcher});first.mark(library.id,'.',record(2));await first.sync();
  assert.equal(first.phase,'offline');assert.equal(Object.keys(state.sync.pending).length,1);first.stop();
  await call({action:'progress',entries:[{libraryId:library.id,bookKey:'.',record:record(11),eventId:'other-device-newer',readAt:Date.now()+500}]});
  offline=false;
  const reopened=createSyncClient({state,save(){},onRemote:r=>received.push(r),fetcher});await reopened.sync();
  assert.equal(received.at(-1).record.page,11);assert.equal(Object.keys(state.sync.pending).length,0);reopened.stop();
});
test('服务器已保存但响应中断时，重试确认同一事件，不重复递增版本',async()=>{
  const db=new LocalD1(),call=api(db),{library}=await bind(call),state={};let drop=true;
  const fetcher=async(_url,options={})=>{
    const res=await handleSyncRequest(new Request('https://reader.test/api/sync',{...options,headers:{...options.headers,'oai-authenticated-user-id':'owner',origin:'https://reader.test'}}),db);
    if(options.method==='POST' && drop){drop=false;throw new TypeError('connection lost after commit');}return res;
  };
  const client=createSyncClient({state,save(){},onRemote(){},fetcher});client.mark(library.id,'.',record(7));await client.sync();
  assert.equal(Object.keys(state.sync.pending).length,1);await client.sync();
  assert.equal(Object.keys(state.sync.pending).length,0);assert.equal((await call()).progress[0].revision,1);client.stop();
});
