import net from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Keep HTTP-01 certificate validation and HTTPS on an already-open port.
// TLS remains end-to-end between the browser and Caddy; this only routes bytes.
export function createIngress({httpPort=8080,tlsPort=8443,host='127.0.0.1'}={}) {
  const server=net.createServer({allowHalfOpen:true},socket=>{
    let upstream;
    const close=()=>{socket.destroy();upstream?.destroy();};
    socket.setNoDelay(true);socket.setTimeout(60000,close);socket.on('error',close);
    socket.once('data',first=>{
      socket.pause();
      upstream=net.createConnection({host,port:first[0]===0x16?tlsPort:httpPort,allowHalfOpen:true});
      upstream.setNoDelay(true);upstream.setTimeout(60000,close);upstream.on('error',close);
      upstream.once('connect',()=>{
        upstream.write(first);socket.pipe(upstream).pipe(socket);socket.resume();
      });
      upstream.on('close',()=>socket.destroy());
    });
    socket.on('close',()=>upstream?.destroy());
  });
  server.maxConnections=256;
  return server;
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const server=createIngress();
  server.listen(80,'0.0.0.0',()=>console.log('Manga ingress is listening on port 80'));
  for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>server.close(()=>process.exit(0)));
}
