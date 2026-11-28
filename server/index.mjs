import http from 'node:http';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SQLiteStore } from './sqlite-store.mjs';
import { handleSyncRequest } from '../lib/server-sync.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cookieName = 'manxia_session';
const sessionSeconds = 30 * 24 * 3600;
const hash = value => createHash('sha256').update(value).digest('hex');
const equal = (a,b) => a.length === b.length && timingSafeEqual(Buffer.from(a),Buffer.from(b));
const mime = { '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml' };
const assets = new Set(['app.js','core.js','icon.svg','sync-client.js','permissions.js','styles.css','favicon.svg']);
const csp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function standaloneText(text) {
  return text.replaceAll('/signin-with-chatgpt?return_to=/', '/login')
    .replaceAll('请登录同一个 ChatGPT 账号以同步。','请使用同一个访问密钥登录以同步。')
    .replaceAll('请登录 ChatGPT 后同步','请使用访问密钥登录后同步')
    .replaceAll('同一个账号、同一个书库','同一个访问密钥、同一个书库')
    .replaceAll('使用同一个 ChatGPT 账号','使用同一个站点访问密钥')
    .replaceAll('当前 ChatGPT 账号','当前私有站点')
    .replaceAll('同账号绑定同一书库','使用同一密钥并绑定同一书库')
    .replaceAll('登录 ChatGPT','使用访问密钥登录');
}

export function createStandaloneServer(config) {
  if (!/^[a-f0-9]{64}$/.test(config.accessKeyHash || '') || typeof config.sessionSecret!=='string' || config.sessionSecret.length < 32) throw new Error('Configure ACCESS_KEY_SHA256 and SESSION_SECRET');
  if (!/^https?:\/\//.test(config.publicOrigin || '')) throw new Error('Configure PUBLIC_ORIGIN');
  const store = config.store;
  const attempts = new Map();
  const sign = payload => createHmac('sha256',config.sessionSecret).update(payload).digest('hex');
  const authenticated = request => {
    const value = (request.headers.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);
    if (!value) return false;
    const [version,expiry,nonce,signature,...extra] = value.split('.');
    const payload = [version,expiry,nonce].join('.');
    return !extra.length && version==='v1' && /^\d+$/.test(expiry||'') && Number(expiry)>Date.now()/1000 && /^[a-f0-9]{32}$/.test(nonce||'') && /^[a-f0-9]{64}$/.test(signature||'') && equal(signature,sign(payload));
  };
  const server = http.createServer({maxHeaderSize:16384}, async (request,response) => {
    const headers = { 'cache-control':'no-store', 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer', 'content-security-policy':csp };
    const send = (status,body,type='application/json; charset=utf-8',extra={}) => {
      response.writeHead(status,{...headers,'content-type':type,...extra});response.end(type.startsWith('application/json')?JSON.stringify(body):body);
    };
    const redirect = path => { response.writeHead(303,{...headers,location:path});response.end(); };
    const validOrigin = () => (!request.headers.origin || request.headers.origin===config.publicOrigin) && request.headers['sec-fetch-site']!=='cross-site';
    async function body() {
      const chunks=[];let size=0;
      for await (const chunk of request) {size+=chunk.length;if(size>200000)throw Object.assign(new Error('请求过大'),{status:413});chunks.push(chunk);}
      return Buffer.concat(chunks);
    }
    try {
      const url = new URL(request.url,config.publicOrigin);
      if(url.pathname==='/healthz')return send(200,{status:'ok'});
      if(url.pathname==='/api/auth') {
        if(request.method!=='POST')return send(405,{error:'Method not allowed'});
        if(!validOrigin())return send(403,{error:'不允许跨站登录'});
        if(!request.headers['content-type']?.startsWith('application/json'))return send(400,{error:'需要 JSON 请求'});
        const ip = request.headers['x-real-ip'] || request.socket.remoteAddress;
        let bucket=attempts.get(ip);if(!bucket || bucket.until<Date.now())bucket={count:0,until:Date.now()+900000};
        if(bucket.count>=20)return send(429,{error:'尝试过于频繁，请稍后重试'});
        let data;try{data=JSON.parse(await body());}catch{return send(400,{error:'请求格式错误'});}
        if(typeof data.key!=='string' || data.key.length>300 || !equal(hash(data.key),config.accessKeyHash)) {
          bucket.count++;attempts.set(ip,bucket);return send(401,{error:'访问密钥不正确'});
        }
        attempts.delete(ip);
        const payload=`v1.${Math.floor(Date.now()/1000)+sessionSeconds}.${randomBytes(16).toString('hex')}`;
        const cookie=`${cookieName}=${payload}.${sign(payload)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionSeconds}${config.secureCookies===false?'':'; Secure'}`;
        return send(200,{ok:true},undefined,{'set-cookie':cookie});
      }
      if(url.pathname==='/login' || url.pathname==='/signin-with-chatgpt') {
        if(authenticated(request))return redirect('/');
        return send(200,await readFile(new URL('./login.html',import.meta.url),'utf8'),'text/html; charset=utf-8');
      }
      if(url.pathname==='/login.js' || url.pathname==='/login.css') {
        const name=url.pathname.slice(1);return send(200,await readFile(new URL('./'+name,import.meta.url),'utf8'),name.endsWith('.js')?mime['.js']:mime['.css']);
      }
      if(url.pathname==='/icon.svg')return send(200,await readFile(resolve(root,'public/icon.svg'),'utf8'),mime['.svg']);
      if(!authenticated(request)) {
        if(url.pathname.startsWith('/api/'))return send(401,{error:'请使用访问密钥登录',code:'LOGIN_REQUIRED'});
        return send(200,await readFile(new URL('./login.html',import.meta.url),'utf8'),'text/html; charset=utf-8');
      }
      if(url.pathname==='/api/sync') {
        const apiHeaders=new Headers();
        for(const [name,value] of Object.entries(request.headers))if(!name.startsWith('oai-') && value!==undefined)apiHeaders.set(name,Array.isArray(value)?value.join(','):value);
        apiHeaders.set('oai-authenticated-user-id','selfhost-owner');
        const data=['GET','HEAD'].includes(request.method)?undefined:await body();
        const result=await handleSyncRequest(new Request(config.publicOrigin+'/api/sync',{method:request.method,headers:apiHeaders,...(data?{body:data}:{})}),store,config.publicOrigin);
        response.writeHead(result.status,{...headers,...Object.fromEntries(result.headers)});response.end(Buffer.from(await result.arrayBuffer()));return;
      }
      if(request.method!=='GET' && request.method!=='HEAD')return send(405,{error:'Method not allowed'});
      if(url.pathname==='/') {
        const html=standaloneText(await readFile(resolve(root,'app/reader.html'),'utf8')).replace('</head>','<script type="module" src="/login.js"></script></head>');
        return send(200,html,'text/html; charset=utf-8');
      }
      const name=url.pathname.slice(1);
      if(assets.has(name)) {
        const type=mime[name.slice(name.lastIndexOf('.'))];
        return send(200,standaloneText(await readFile(resolve(root,'public',name),'utf8')),type,{'cache-control':'private, no-cache'});
      }
      send(404,{error:'Not found'});
    } catch(error) {if(!response.headersSent)send(error.status||500,{error:error.status?error.message:'服务暂不可用'});else response.end();}
  });
  server.requestTimeout=15000;server.headersTimeout=10000;
  return server;
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const dataDir=process.env.DATA_DIR || resolve(root,'.selfhost-data');
  await mkdir(dataDir,{recursive:true,mode:0o700});
  const store=new SQLiteStore(resolve(dataDir,'manga.sqlite'));
  const server=createStandaloneServer({store,publicOrigin:process.env.PUBLIC_ORIGIN,accessKeyHash:process.env.ACCESS_KEY_SHA256,sessionSecret:process.env.SESSION_SECRET,secureCookies:process.env.ALLOW_HTTP!=='1'});
  server.listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1',()=>console.log('Manga reader is listening on loopback'));
  for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>server.close(()=>{store.close();process.exit(0);}));
}
