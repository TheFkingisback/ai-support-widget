import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';

export async function receiver(pix) {
  let calls = 0, notify;
  const committed = new Promise(resolve => { notify = resolve; });
  await pix.unsafe(`create table integration_grants(id text primary key,audience text,merchant_id text,user_id text);
    create table support_identities(subject text primary key,merchant_id text,user_id text);
    create table integration_operations(grant_id text, request_id text,operation text,status integer, primary key(grant_id,request_id));
    insert into integration_grants values ('grant','portal_chat','shop','owner');
    insert into support_identities values ('person','shop','owner')`).simple();
  const server = createServer(async (req,res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      const send = (value) => res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value));
      if (req.url === '/model') {
        const name = payload.tools?.find(t => t.function.name.startsWith('prepare_'))?.function.name;
        const message = name ? { role:'assistant',content:'',tool_calls:[{id:'prepare',type:'function',function:{name,arguments:'{}'}}] }
          : {role:'assistant',content:'Synthetic reply'};
        send({ model:'fixture',choices:[{message}] }); return;
      }
      assert.equal(req.url,'/mcp');
      assert.equal(req.headers.authorization,'Bearer synthetic');
      const rpc = result => send({ jsonrpc:'2.0', id:payload.id, result });
      if (payload.method === 'initialize') rpc({protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}});
      else if (payload.method === 'notifications/initialized') res.writeHead(202).end();
      else if (payload.method === 'tools/list') rpc({tools:[{name:'send_sale_message',description:'Send a synthetic message',inputSchema:{type:'object',properties:{}}}]});
      else if (payload.method === 'tools/call') {
        calls++;
        const id = req.headers['idempotency-key'];
        assert.match(id,/^[0-9a-f-]{36}$/);
        await pix`insert into integration_operations values ('grant',${id},'send_sale_message',202) on conflict do nothing`;
        notify({id, port: Number(req.headers['x-drill-origin'])});
        // The acknowledgement is lost after the durable effect. The drill kills this worker.
      } else res.writeHead(405).end();
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  return { url:'http://127.0.0.1:'+server.address().port, committed, calls: () => calls,
    close() { server.close(); server.closeAllConnections(); } };
}
