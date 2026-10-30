import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreAuthorizedSources } from '../public/permissions.js';

test('重开网页时自动载入仍获授权的本地与 SMB 目录，不弹出新授权', async () => {
  const sources = [{id:'local'}, {id:'smb',smb:'smb://nas/Comics'}, {id:'demo',demo:true}];
  let prompts=0;
  const handle = {queryPermission:async mode=>{assert.deepEqual(mode,{mode:'read'});return 'granted';},requestPermission:async()=>{prompts++;}};
  const loaded=[];
  const result=await restoreAuthorizedSources({sources,handles:new Map([['local',handle],['smb',handle]]),isConnected:()=>false,load:async source=>{loaded.push(source.id);return true;}});
  assert.deepEqual(loaded,['local','smb']);assert.deepEqual(result.restored,['local','smb']);assert.equal(prompts,0);
});
test('待确认、拒绝及 Safari 缺少句柄时不读取目录且保留重连状态', async () => {
  const statuses=[];let reads=0;
  const result=await restoreAuthorizedSources({sources:[{id:'prompt'},{id:'denied'},{id:'safari'}],handles:new Map(['prompt','denied'].map(id=>[id,{queryPermission:async()=>id}])),isConnected:()=>false,load:async()=>{reads++;},onStatus:(id,status)=>statuses.push([id,status])});
  assert.equal(reads,0);assert.deepEqual(result.pending,['prompt','denied','safari']);
  assert.ok(statuses.some(([id,s])=>id==='safari'&&s==='reselect'));
  assert.ok(statuses.some(([id,s])=>id==='denied'&&s==='denied'));
});
test('离线 SMB 或失效句柄不会阻止其他漫画库自动恢复', async () => {
  const handles=new Map([['broken',{queryPermission:async()=>{throw new Error('stale handle');}}],['offline',{queryPermission:async()=> 'granted'}],['good',{queryPermission:async()=> 'granted'}]]);
  const result=await restoreAuthorizedSources({sources:[...handles.keys()].map(id=>({id})),handles,isConnected:()=>false,load:async source=>{if(source.id==='offline')throw new Error('SMB disconnected');return true;}});
  assert.deepEqual(result.failed,['broken','offline']);assert.deepEqual(result.restored,['good']);
});
test('已经打开的书库不重复扫描，空目录恢复失败不会被当作成功', async () => {
  const h={queryPermission:async()=> 'granted'};const reads=[];
  const result=await restoreAuthorizedSources({sources:[{id:'open'},{id:'empty'}],handles:new Map([['open',h],['empty',h]]),isConnected:id=>id==='open',load:async source=>{reads.push(source.id);return false;}});
  assert.deepEqual(reads,['empty']);assert.deepEqual(result.failed,['empty']);assert.deepEqual(result.restored,[]);
});
