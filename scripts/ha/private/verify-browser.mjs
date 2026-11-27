// Real widget against a private SSH-forwarded origin. Supply only a short-lived rehearsal user JWT on stdin.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const config = JSON.parse(Buffer.concat(chunks));
assert.ok(Number.isInteger(config.port) && config.port > 0 && config.port < 65536);
assert.match(config.spki,/^[A-Za-z0-9+/]{43}=$/);
assert.match(config.tenant,/^private_browser_[a-f0-9]{32}$/);
const profile = await mkdtemp(join(tmpdir(),'support-private-chrome-'));
const chrome = spawn(process.env.CHROMIUM_BIN, [
  '--headless=new','--disable-extensions','--disable-background-networking','--no-first-run','--no-proxy-server',
  '--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,
  '--host-resolver-rules=MAP support-ai.pontes.uk:443 127.0.0.1:'+config.port,
  '--ignore-certificate-errors-spki-list='+config.spki, 'about:blank',
],{windowsHide:true,stdio:['ignore','ignore','pipe']});
let browser,tab;
const exited = once(chrome,'exit');
async function connect(url) {
  const ws = new WebSocket(url);
  await once(ws,'open');
  let id=0;
  const pending=new Map();
  ws.addEventListener('message',event=>{
    const msg=JSON.parse(event.data);
    if (!pending.has(msg.id)) return;
    const {resolve,reject}=pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(Error(msg.error.message)); else resolve(msg.result);
  });
  return {close:()=>ws.close(), send(method,params={}) {
    const seq=++id;
    return new Promise((resolve,reject)=>{
      pending.set(seq,{resolve,reject}); ws.send(JSON.stringify({method,params,id:seq}));
    });
  }};
}
try {
  const debug=await Promise.race([new Promise(resolve=>{
    let buffer='';
    chrome.stderr.on('data',part=>{
      buffer=(buffer+part).slice(-2000);
      const match=buffer.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/);
      if(match) resolve(match[1]);
    });
  }),exited.then(()=>{throw Error('Chromium exited at startup');}), delay(20000,null,{ref:false})]);
  assert.ok(debug);
  browser=await connect(debug);
  const targets=await fetch('http://'+new URL(debug).host+'/json/list').then(r=>r.json());
  tab=await connect(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
  async function evaluate(expression) {
    const out=await tab.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(out.exceptionDetails) throw Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
    return out.result.value;
  }
  async function prepare() {
    for(let i=0;i<100;i++){
      if(await evaluate("location.origin === 'https://support-ai.pontes.uk' && document.readyState === 'complete'").catch(()=>false)) break;
      await delay(200);
    }
    assert.equal(await evaluate("(async()=>{const r=await fetch('/api/ready',{cache:'no-store'});return r.ok&&r.headers.get('x-support-rehearsal')==='private'})()"),true);
    const setup=async({ctx,jwt,tenant,asset,sri})=>{
      const s=document.createElement('script'); s.src='/'+asset; s.integrity=sri; s.crossOrigin='anonymous';
      const loaded=new Promise((ok,fail)=>{s.onload=ok;s.onerror=()=>fail(Error('SDK integrity check failed'));});
      document.head.append(s); await loaded;
      const w=globalThis.AISupportWidget.init({apiUrl:location.origin,tenantKey:tenant,jwt,context:ctx,locale:'pt-BR'});
      await w.open();
      return Boolean(document.querySelector('#ai-support-widget').shadowRoot);
    };
    assert.equal(await evaluate('('+setup.toString()+')('+JSON.stringify(config)+')'),true);
  }
  await tab.send('Page.navigate',{url:'https://support-ai.pontes.uk/'});
  await prepare();
  assert.equal(await evaluate(`(async()=>{
    const p=document.querySelector('#ai-support-widget').shadowRoot;
    p.querySelector('input').value='Teste pelo navegador privado';
    p.querySelector('.ai-widget-input button').click();
    for(let n=0;n<200;n++){if(p.textContent.includes('Resposta de homologação'))return true;await new Promise(r=>setTimeout(r,100));}
    return false;
  })()`),true);
  await tab.send('Page.reload',{ignoreCache:true}); await delay(500);
  await prepare();
  assert.equal(await evaluate("document.querySelector('#ai-support-widget').shadowRoot.textContent.includes('Resposta de homologação')"),true);
  console.log('Chromium verified the private origin marker, pinned SDK, authenticated chat and history after reload.');
} finally {
  if(browser) await Promise.race([browser.send('Browser.close').catch(()=>{}),delay(2000,null,{ref:false})]);
  tab?.close(); browser?.close();
  if(chrome.exitCode===null && chrome.signalCode===null) {
    await Promise.race([exited,delay(2500,null,{ref:false})]);
    if(chrome.exitCode===null && chrome.signalCode===null) chrome.kill();
  }
  if(dirname(resolve(profile))===resolve(tmpdir())) await rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:300});
}
