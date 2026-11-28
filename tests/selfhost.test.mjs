import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createStandaloneServer } from '../server/index.mjs';
import { SQLiteStore } from '../server/sqlite-store.mjs';

const accessKey='test-only-access-key-never-used-on-a-real-server';
const configFor = store => ({store,publicOrigin:'http://127.0.0.1',accessKeyHash:createHash('sha256').update(accessKey).digest('hex'),sessionSecret:'test-only-session-secret-over-32-characters',secureCookies:false});
async function start(t,store=new SQLiteStore(':memory:')) {
  const config=configFor(store),server=createStandaloneServer(config);server.listen(0,'127.0.0.1');await once(server,'listening');
  config.publicOrigin=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));store.close();});
  return {url:config.publicOrigin,config};
}
async function login(url,key=accessKey,origin=url) {
  return fetch(url+'/api/auth',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify({key})});
}
test('自托管登录保护同步数据，不接受伪造的 Sites 身份头',async t=>{
  const {url}=await start(t);
  const page=await fetch(url+'/');assert.match(await page.text(),/访问密钥/);
  assert.equal((await fetch(url+'/api/sync',{headers:{'oai-authenticated-user-id':'selfhost-owner'}})).status,401);
  assert.equal((await login(url,'wrong-key')).status,401);
  assert.equal((await login(url,accessKey,'https://attacker.example')).status,403);
  const auth=await login(url);assert.equal(auth.status,200);
  const setCookie=auth.headers.get('set-cookie');assert.match(setCookie,/HttpOnly/);assert.match(setCookie,/SameSite=Lax/);
  const cookie=setCookie.split(';')[0];
  const home=await (await fetch(url+'/',{headers:{cookie}})).text();assert.match(home,/id="bookGrid"/);assert.doesNotMatch(home,/登录 ChatGPT/);
  const api=await fetch(url+'/api/sync',{headers:{cookie}});assert.equal(api.status,200);assert.deepEqual((await api.json()).libraries,[]);
  const altered=cookie.slice(0,-1)+(cookie.endsWith('0')?'1':'0');assert.equal((await fetch(url+'/api/sync',{headers:{cookie:altered}})).status,401);
});
test('持久 SQLite 数据库重开后保留书库和阅读进度，迁移不重复执行',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'manxia-db-')),filename=join(dir,'manga.sqlite');
  let store=new SQLiteStore(filename);
  try {
    await store.prepare('INSERT INTO sync_libraries(user_id,id,name,grouping,created_at) VALUES(?,?,?,?,?)').bind('owner','library','漫画','single',1).run();
    await store.prepare('INSERT INTO sync_progress(user_id,library_id,book_key,payload,read_at,event_id,revision,updated_at) VALUES(?,?,?,?,?,?,?,?)').bind('owner','library','网球王子',JSON.stringify({page:7,pageName:'8.jpg',chapterPath:'2'}),123,'persisted-event',1,123).run();
    store.close();store=new SQLiteStore(filename);
    assert.equal((await store.prepare('SELECT name FROM sync_libraries WHERE user_id=?').bind('owner').first()).name,'漫画');
    const saved=await store.prepare('SELECT payload FROM sync_progress WHERE user_id=? AND library_id=?').bind('owner','library').first();
    assert.deepEqual(JSON.parse(saved.payload),{page:7,pageName:'8.jpg',chapterPath:'2'});
    assert.equal((await store.prepare('SELECT COUNT(*) AS n FROM selfhost_migrations').bind().first()).n,1);
  } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});
test('两个已登录客户端可通过真实 HTTP 接续同一书库',async t=>{
  const {url}=await start(t);
  const cookies=await Promise.all([login(url),login(url)]).then(res=>res.map(r=>r.headers.get('set-cookie').split(';')[0]));
  const post=async(cookie,body)=>{const r=await fetch(url+'/api/sync',{method:'POST',headers:{cookie,origin:url,'content-type':'application/json'},body:JSON.stringify(body)});assert.equal(r.status,200);return r.json();};
  const binding={action:'bind',aliasKey:'a'.repeat(64),name:'共享目录',grouping:'single'};
  const a=await post(cookies[0],binding),b=await post(cookies[1],binding);assert.equal(a.library.id,b.library.id);
  await post(cookies[0],{action:'progress',entries:[{libraryId:a.library.id,bookKey:'.',eventId:'http-test',readAt:Date.now(),record:{title:'漫画',chapterPath:'1',chapterTitle:'1',chapterIndex:0,page:4,pageName:'5.jpg',totalPages:10,percent:50,offset:0}}]});
  const remote=await (await fetch(url+'/api/sync',{headers:{cookie:cookies[1]}})).json();assert.equal(remote.progress[0].record.page,4);
});
