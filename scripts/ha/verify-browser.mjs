import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const binary = process.env.CHROMIUM_BIN;
if (!binary) throw new Error('Set CHROMIUM_BIN to a Chromium executable');
const artifacts = new URL('../../web/public/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('widget.manifest.json', artifacts),'utf8'));
const sdk = await readFile(new URL(manifest.file, artifacts));
assert.equal(createHash('sha256').update(sdk).digest('hex'), manifest.sha256);
const token = 'fixture.'+Buffer.from(JSON.stringify({tenantId:'test',userId:'person'})).toString('base64url')+'.fixture';
let posts = 0, reads = 0, statusChecks = 0, postsAtReload = 0, saved, resolveResult;
const identities = new Set();
const result = new Promise(resolve => { resolveResult = resolve; });
const page = `<!doctype html><html lang="en"><body><script src="/sdk.js"></script><script>
(async () => {
  const reload = sessionStorage.getItem('drill') === 'sent';
  const widget = AISupportWidget.init({ apiUrl: location.origin, tenantKey: 'test', jwt: '${token}', locale:'en-US' });
  await widget.open();
  const panel = document.querySelector('#ai-support-widget').shadowRoot;
  if (reload) {
    if (!panel.textContent.includes('The saved reply is here')) throw Error('History was not restored');
    await fetch('/pass'); return;
  }
  panel.querySelector('input').value = 'Test first request';
  panel.querySelector('.ai-widget-input button').click();
  while (!panel.querySelector('[data-send-error]')) await new Promise(r => setTimeout(r,30));
  sessionStorage.setItem('drill','sent'); location.reload();
})().catch(() => fetch('/fail'));
</script></body></html>`;
const server = createServer(async (req,res) => {
  if (req.url === '/') { postsAtReload = posts; res.writeHead(200,{'content-type':'text/html','cache-control':'no-store'}).end(page); return; }
  if (req.url === '/sdk.js') { res.writeHead(200,{'content-type':'text/javascript'}).end(sdk); return; }
  if (req.url === '/api/cases' && req.method === 'POST') {
    const parts = [];
    for await (const part of req) parts.push(part);
    posts++;
    const body = JSON.parse(Buffer.concat(parts).toString());
    identities.add(body.clientTurnId);
    const key = createHash('sha256').update(JSON.stringify(['test','person',body.clientTurnId])).digest('hex');
    const caseId = 'cas_'+key;
    saved ??= {case:{id:caseId,status:'active'},messages:['user','assistant'].map(role => ({
      id:'msg_'+role+'_'+key,caseId,role,content:role === 'user' ? body.message : 'The saved reply is here',
      actions:[],evidence:[],confidence:null,createdAt:new Date().toISOString(),
    }))};
    req.socket.destroy(); return;
  }
  // A lost response triggers a status lookup. Simulate an ambiguous receipt
  // so the SDK must recover the saved reply from history after reload.
  if (saved && req.method === 'GET' && req.url === '/api/turns/'+[...identities][0]+'/status') {
    statusChecks++;
    res.writeHead(409,{'content-type':'application/json','cache-control':'no-store'})
      .end(JSON.stringify({ error:'TURN_OUTCOME_UNKNOWN' }));
    return;
  }
  if (saved && req.url === '/api/cases/'+saved.case.id) {
    reads++; res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(saved)); return;
  }
  if (req.url === '/pass' || req.url === '/fail') resolveResult(req.url);
  res.writeHead(204).end();
});
const parent = resolve(tmpdir());
const profile = await mkdtemp(join(parent,'support-ha-browser-'));
let chrome;
let devtools;
try {
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  chrome = spawn(binary,['--headless=new','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--disable-gpu','--disable-extensions','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--user-data-dir='+profile,'http://127.0.0.1:'+server.address().port],
    {stdio:['ignore','ignore','pipe'],windowsHide:true});
  let diagnostic = '';
  chrome.stderr.on('data',chunk => {
    diagnostic = (diagnostic+chunk).slice(-700);
    devtools ??= diagnostic.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:[0-9]+\/devtools\/browser\/[\w-]+)/)?.[1];
  });
  const outcome = await Promise.race([result,delay(60000,'timeout',{ref:false}),once(chrome,'exit')]);
  assert.equal(outcome,'/pass','Chromium outcome '+JSON.stringify(outcome)+', posts='+posts+', reads='+reads+' '+diagnostic);
  assert.equal(statusChecks,1);
  assert.equal(identities.size,1); assert.ok(posts >= 1); assert.equal(posts,postsAtReload); assert.equal(reads,1);
  process.stdout.write('Chromium restored the reply after reload: '+posts+' initial HTTP attempt(s), one turn UUID and no new POST after reload.\n');
} finally {
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    const end = once(chrome,'exit');
    if (devtools) {
      const socket = new WebSocket(devtools);
      socket.onopen = () => socket.send(JSON.stringify({id:1,method:'Browser.close'}));
      await Promise.race([end,delay(3000,null,{ref:false})]);
      socket.close();
    }
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill();
    await end;
  }
  chrome?.stderr.destroy();
  server.closeAllConnections(); server.close();
  if (dirname(resolve(profile)) === parent && profile.startsWith(join(parent,'support-ha-browser-')))
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
}
