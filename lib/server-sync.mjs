const response = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control':'no-store', 'vary':'Cookie', 'x-content-type-options':'nosniff' } });
const fail = (message, status = 400) => { const error = new Error(message); error.status = status; throw error; };
const text = (value, max, required = true) => {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) fail('无效的同步数据');
  return value;
};
const key = value => text(value, 1000).normalize('NFC');
const aliasKey = value => { if (!/^[a-f0-9]{64}$/.test(value)) fail('无效的同步名称标识'); return value; };
const rows = async statement => (await statement.all()).results || [];
function cleanProgress(p) {
  if (!p || typeof p !== 'object') fail('缺少阅读记录');
  const result = {};
  for (const k of ['title','chapterPath','chapterTitle','pageName']) result[k] = text(p[k], 1000, false);
  for (const k of ['page','chapterIndex','totalPages','percent']) {
    if (!Number.isSafeInteger(p[k]) || p[k] < 0 || p[k] > 1000000) fail('无效的页码');
    result[k] = p[k];
  }
  if (result.percent > 100 || result.totalPages < 1 || result.page >= result.totalPages) fail('无效的阅读进度');
  result.offset = Number.isFinite(p.offset) ? Math.max(0,Math.min(.99,p.offset)) : 0;
  return result;
}
const unpack = row => ({ libraryId:row.library_id, bookKey:row.book_key, record:JSON.parse(row.payload), readAt:row.read_at, eventId:row.event_id, revision:row.revision });

export async function handleSyncRequest(request, db, siteOrigin = null) {
  const user = request.headers.get('oai-authenticated-user-id');
  if (!user) return response({error:'请登录同一个 ChatGPT 账号后同步',code:'LOGIN_REQUIRED'},401);
  if (!db) return response({error:'同步存储暂不可用'},503);
  try {
    if (request.method === 'GET') {
      const libraries = await rows(db.prepare('SELECT id,name,grouping,created_at FROM sync_libraries WHERE user_id=? ORDER BY created_at DESC LIMIT 100').bind(user));
      const aliases = await rows(db.prepare('SELECT alias_key,library_id FROM sync_aliases WHERE user_id=? LIMIT 500').bind(user));
      const progress = await rows(db.prepare('SELECT * FROM sync_progress WHERE user_id=? ORDER BY updated_at DESC LIMIT 5000').bind(user));
      return response({serverTime:Date.now(),libraries:libraries.map(l=>({...l,aliases:aliases.filter(a=>a.library_id===l.id).map(a=>a.alias_key)})),progress:progress.map(unpack)});
    }
    if (request.method !== 'POST') return response({error:'Method not allowed'},405);
    // Hosted dispatch authenticates visitors. Additionally reject cross-origin mutations.
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin && origin !== siteOrigin) fail('不允许跨站写入',403);
    if (request.headers.get('sec-fetch-site') === 'cross-site') fail('不允许跨站写入',403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) fail('需要 JSON 请求');
    if (Number(request.headers.get('content-length') || 0) > 200000) fail('请求过大',413);
    const raw = await request.text();
    if (raw.length > 200000) fail('请求过大',413);
    let body; try { body=JSON.parse(raw); } catch { fail('JSON 格式错误'); }
    if (body.action === 'bind') {
      const alias = aliasKey(body.aliasKey), name=text(body.name,200).trim().replace(/\s+/g,' ').normalize('NFC');
      const target = body.libraryId ? text(body.libraryId,80) : null;
      const existing = await db.prepare('SELECT library_id FROM sync_aliases WHERE user_id=? AND alias_key=?').bind(user,alias).first();
      if (existing && target && target !== existing.library_id) fail('这个同步名称已绑定其他书库，请直接使用同名书库或更换名称',409);
      let id = existing?.library_id || target;
      if (!id) {
        const ownedLibraries = await rows(db.prepare('SELECT id,name FROM sync_libraries WHERE user_id=?').bind(user));
        const sameName = ownedLibraries.find(l => l.name.trim().replace(/\s+/g,' ').normalize('NFC').toLowerCase() === name.toLowerCase());
        if (sameName) id = sameName.id;
      }
      if (id && !await db.prepare('SELECT id FROM sync_libraries WHERE user_id=? AND id=?').bind(user,id).first()) fail('找不到此账号的书库',404);
      if (!id) {
        const count=await db.prepare('SELECT COUNT(*) AS n FROM sync_libraries WHERE user_id=?').bind(user).first();
        if(count.n>=100)fail('书库数量已达上限');
        if(!['auto','single','multiple'].includes(body.grouping))fail('无效的目录识别方式');
        id=crypto.randomUUID();
        try {
          await db.batch([
            db.prepare('INSERT INTO sync_libraries(user_id,id,name,grouping,created_at) VALUES(?,?,?,?,?)').bind(user,id,name,body.grouping,Date.now()),
            db.prepare('INSERT INTO sync_aliases(user_id,alias_key,library_id) VALUES(?,?,?)').bind(user,alias,id)
          ]);
        } catch (error) {
          const winner=await db.prepare('SELECT library_id FROM sync_aliases WHERE user_id=? AND alias_key=?').bind(user,alias).first();
          if(!winner)throw error;
          id=winner.library_id;
        }
      } else if(!existing) {
        await db.prepare('INSERT INTO sync_aliases(user_id,alias_key,library_id) VALUES(?,?,?) ON CONFLICT(user_id,alias_key) DO NOTHING').bind(user,alias,id).run();
        const actual=await db.prepare('SELECT library_id FROM sync_aliases WHERE user_id=? AND alias_key=?').bind(user,alias).first();
        if(actual.library_id!==id)fail('此同步名称已由另一台设备绑定其他书库',409);
      }
      const library=await db.prepare('SELECT id,name,grouping FROM sync_libraries WHERE user_id=? AND id=?').bind(user,id).first();
      const progress=await rows(db.prepare('SELECT * FROM sync_progress WHERE user_id=? AND library_id=?').bind(user,id));
      return response({serverTime:Date.now(),library,progress:progress.map(unpack)});
    }
    if (body.action === 'progress') {
      if(!Array.isArray(body.entries) || body.entries.length<1 || body.entries.length>50)fail('每次可同步 1 至 50 条记录');
      const statements=[], pairs=[]; const now=Date.now();
      const owned=new Set((await rows(db.prepare('SELECT id FROM sync_libraries WHERE user_id=?').bind(user))).map(x=>x.id));
      for (const entry of body.entries) {
        const libraryId=text(entry.libraryId,80), bookKey=key(entry.bookKey), eventId=text(entry.eventId,100);
        if(!owned.has(libraryId))fail('此书库不属于当前账号',403);
        if(!Number.isSafeInteger(entry.readAt) || entry.readAt<1)fail('无效的阅读时间');
        const record=cleanProgress(entry.record),readAt=Math.min(entry.readAt,now+1000);
        statements.push(db.prepare(`INSERT INTO sync_progress(user_id,library_id,book_key,payload,read_at,event_id,revision,updated_at) VALUES(?,?,?,?,?,?,1,?)
          ON CONFLICT(user_id,library_id,book_key) DO UPDATE SET payload=excluded.payload,read_at=excluded.read_at,event_id=excluded.event_id,revision=sync_progress.revision+1,updated_at=excluded.updated_at
          WHERE ?=0 AND excluded.event_id<>sync_progress.event_id AND (excluded.read_at>sync_progress.read_at OR (excluded.read_at=sync_progress.read_at AND excluded.event_id>sync_progress.event_id))`).bind(user,libraryId,bookKey,JSON.stringify(record),readAt,eventId,now,entry.seed===true?1:0));
        pairs.push([libraryId,bookKey]);
      }
      await db.batch(statements);
      const current=[];
      for(const [libraryId,bookKey] of pairs) current.push(unpack(await db.prepare('SELECT * FROM sync_progress WHERE user_id=? AND library_id=? AND book_key=?').bind(user,libraryId,bookKey).first()));
      return response({serverTime:now,progress:current});
    }
    fail('未知同步操作');
  } catch (error) {
    return response({error:error.status?error.message:'同步暂时失败，请稍后重试'},error.status||500);
  }
}
