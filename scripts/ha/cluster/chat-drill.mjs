// Client for the private Docker drill. A lost POST reaches the real SDK recovery path.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createApiClient } from './drill-api.mjs';

const [mode, preferred, turn] = process.argv.slice(2);
const peers = JSON.parse(process.env.DRILL_APIS);
const origins = [preferred, ...peers.filter(ip => ip !== preferred)].map(ip => 'http://' + ip + ':3005');
const direct = globalThis.fetch;
const domain = 'https://support.test';
let first = true;
globalThis.fetch = async (url, options) => {
  const path = new URL(url).pathname;
  if (first) {
    first = false;
    return direct(origins[0] + path, options);
  }
  for (const origin of origins) {
    const ready = await direct(origin + '/api/ready', {signal: AbortSignal.timeout(4500)}).catch(() => null);
    if (ready?.ok) return direct(origin + path, options);
  }
  throw new TypeError('Origins are recovering');
};
async function context() {
  const value = JSON.parse(await readFile('/tmp/drill-context.json','utf8'));
  Object.assign(value.userState,{userId:'drill-user',tenantId:'drill'});
  return value;
}
if (mode === 'open') {
  const session = await fetch(domain + '/api/widget/sessions', { method: 'POST', headers: {
    'content-type': 'application/json', authorization: 'Bearer ' + process.env.DRILL_CREDENTIAL
  }, body: JSON.stringify({userId:'drill-user'}) });
  assert.equal(session.status, 200);
  const {jwt} = await session.json();
  const client = createApiClient({apiUrl:domain,getJwt:()=>jwt});
  const result = await client.createCase('Abrir conversa de teste',await context(),randomUUID());
  assert.ok(result.aiMessage?.id);
  await writeFile('/tmp/drill-session.json',JSON.stringify({jwt,caseId:result.case.id}),{mode:0o600});
} else {
  const {jwt,caseId} = JSON.parse(await readFile('/tmp/drill-session.json','utf8'));
  const client = createApiClient({apiUrl:domain,getJwt:()=>jwt});
  const text = 'Mensagem do ensaio ' + turn;
  const before = await client.getCase(caseId);
  const priorIds = new Set(before.messages.map(message => message.id));
  // Exercise both first-message recovery and an existing conversation under concurrent traffic.
  const snapshot = await context();
  async function additionalCase() {
    const body = 'Conversa simultânea ' + randomUUID();
    const created = await client.createCase(body,snapshot,randomUUID());
    const history = await client.getCase(created.case.id);
    assert.ok(created.aiMessage?.id);
    assert.equal(history.messages.filter(m => m.id === created.aiMessage.id).length,1);
    assert.equal(history.messages.filter(m => m.role === 'assistant').length,1);
    assert.equal(history.messages.filter(m => m.role==='user' && m.content===body).length,1);
  }
  const [reply] = await Promise.all([client.sendMessage(caseId,text,undefined,turn),additionalCase(),additionalCase()]);
  const history = await client.getCase(caseId);
  assert.equal(history.messages.filter(m => m.id === reply.id).length,1);
  assert.equal(history.messages.filter(m => m.role === 'assistant' && !priorIds.has(m.id)).length,1);
  assert.equal(history.messages.filter(m => m.role==='user' && m.content === text).length,1);
}
