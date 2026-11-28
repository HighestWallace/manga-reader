import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { createIngress } from '../server/ingress.mjs';

test('开放端口按首字节分别转发 HTTP 验证与 TLS，并保留后续字节',async()=>{
  const received={http:[],tls:[]},servers=[];
  async function receiver(kind) {
    const server=net.createServer(socket=>socket.on('data',data=>{received[kind].push(data);socket.write(data);}));
    server.listen(0,'127.0.0.1');await once(server,'listening');servers.push(server);return server.address().port;
  }
  const httpPort=await receiver('http'),tlsPort=await receiver('tls');
  const ingress=createIngress({httpPort,tlsPort});ingress.listen(0,'127.0.0.1');await once(ingress,'listening');servers.push(ingress);
  try {
    for(const [kind,prefix] of [['http',Buffer.from('GET /')],['tls',Buffer.from([0x16,0x03,0x03,0,8])]]) {
      const socket=net.createConnection(ingress.address().port,'127.0.0.1');await once(socket,'connect');
      socket.write(prefix);assert.deepEqual((await once(socket,'data'))[0],prefix);
      const tail=Buffer.from('later-payload');socket.write(tail);assert.deepEqual((await once(socket,'data'))[0],tail);
      socket.destroy();await once(socket,'close');
      assert.deepEqual(Buffer.concat(received[kind]),Buffer.concat([prefix,tail]));
    }
  } finally {await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));}
});
