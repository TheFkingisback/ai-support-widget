import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import postgres from 'postgres';

// Run with a read-only Pix connection separate from the Support-AI runtime.
const { DATABASE_URL, PIX_RECEIPTS_DATABASE_URL, PIX_SUPPORT_TENANT } = process.env;
const [command] = process.argv.slice(2);
if (!DATABASE_URL || !PIX_RECEIPTS_DATABASE_URL || !PIX_SUPPORT_TENANT ||
    !(command === '--watch' || command === '--pending' || /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(command ?? '')))
  throw new Error('Supply an action UUID, --pending or --watch and the two scoped database connections and tenant');
const support = postgres(DATABASE_URL, { max: 1 });
const pix = postgres(PIX_RECEIPTS_DATABASE_URL, { max: 1, connection: { default_transaction_read_only: 'on' } });
async function reconcile(actionId) {
  const [action] = await support`select user_id,case_id,state,confirmation_message_id,proposal->>'operation' as operation
    from action_proposals where tenant_id=${PIX_SUPPORT_TENANT} and id=${actionId}
    and proposal->>'serverId'='pixlojista' and proposal->>'actionId'=${actionId} and confirmation_message_id is not null`;
  if (!action) throw new Error('Confirmed Pix proposal not found for this tenant');
  if (!['executing','unknown','completed'].includes(action.state)) throw new Error('Proposal is not awaiting a receipt');
  const receipts = await pix`select o.status from integration_operations o
    join integration_grants g on g.id=o.grant_id and g.audience='portal_chat'
    join support_identities i on i.merchant_id=g.merchant_id and i.user_id=g.user_id
    where i.subject=${action.user_id} and o.request_id=${actionId} and o.operation=${action.operation}
    limit 2`;
  if (receipts.length !== 1 || !(receipts[0].status >= 200 && receipts[0].status < 300)) {
    return false;
  }
  await support.begin(async tx => {
    const updated = await tx`update action_proposals set state='completed',updated_at=now()
      where tenant_id=${PIX_SUPPORT_TENANT} and user_id=${action.user_id} and case_id=${action.case_id}
      and id=${actionId} and (state in ('executing','unknown') or (state='completed'
        and left(confirmation_message_id,9)='msg_user_' and not exists (select from messages m
          where m.case_id=action_proposals.case_id and m.id=replace(confirmation_message_id,'msg_user_','msg_assistant_'))))
      returning id`;
    if (!updated.length) return;
    const details = { proposalId: actionId, serverId: 'pixlojista', operation: action.operation, httpStatus: receipts[0].status };
    const audit = await tx`insert into audit_log(id,tenant_id,user_id,case_id,action,details)
      values (${'aud_receipt_' + actionId},${PIX_SUPPORT_TENANT},${action.user_id},${action.case_id},'action_receipt_verified',${tx.json(details)})
      on conflict do nothing returning id`;
    if (!audit.length) return;
    const message = 'Pix Lojista registrou a solicitação ' + action.operation + ' (HTTP ' + receipts[0].status + '). Referência: ' + actionId + '. Consulte o status da operação no portal.';
    // Attach the receipt to the original confirmed turn, including a lease held by a dead API.
    const turns = await tx`select client_id from widget_turn_requests where case_id=${action.case_id}
      and tenant_id=${PIX_SUPPORT_TENANT} and user_id=${action.user_id}`;
    const turn = turns.find(row => {
      const hash = createHash('sha256').update(JSON.stringify([PIX_SUPPORT_TENANT,action.user_id,row.client_id])).digest('hex');
      return 'msg_user_' + hash === action.confirmation_message_id;
    });
    const id = turn ? action.confirmation_message_id.replace('msg_user_', 'msg_assistant_') : 'msg_receipt_' + actionId;
    const inserted = await tx`insert into messages(id,case_id,role,content) values (${id},${action.case_id},'assistant',${message})
      on conflict do nothing returning id`;
    const [saved] = await tx`update messages set content=${message}
      where id=${id} and case_id=${action.case_id} and role='assistant' returning created_at`;
    if (!saved) throw new Error('Receipt message did not match the confirmed conversation');
    await tx`update cases set message_count=message_count+${inserted.length},updated_at=now()
      where tenant_id=${PIX_SUPPORT_TENANT} and user_id=${action.user_id} and id=${action.case_id}`;
    if (turn) {
      const reply = { id,caseId:action.case_id,role:'assistant',content:message,actions:[],evidence:[],confidence:null,createdAt:saved.created_at.toISOString() };
      await tx`update widget_turn_requests set result=${tx.json({ value:{message:reply} })},completed_at=now(),lease_owner=null,lease_until=now()
        where tenant_id=${PIX_SUPPORT_TENANT} and user_id=${action.user_id} and case_id=${action.case_id} and client_id=${turn.client_id}`;
    }
  });
  return true;
}

async function sweep() {
  let after = 0;
  for (;;) {
    const actions = await support`select id,sequence from action_proposals a where tenant_id=${PIX_SUPPORT_TENANT}
      and sequence>${after} and proposal->>'serverId'='pixlojista' and confirmation_message_id is not null
      and (state='unknown' or (updated_at < now()-interval '90 seconds' and (state='executing' or
        (state='completed' and left(confirmation_message_id,9)='msg_user_' and not exists(select from messages m
          where m.case_id=a.case_id and m.id=replace(confirmation_message_id,'msg_user_','msg_assistant_'))))))
      order by sequence limit 64`;
    if (!actions.length) return;
    for (const row of actions) await reconcile(row.id);
    after = actions.at(-1).sequence;
  }
}
try {
  if (command === '--watch') {
    for (;;) {
      try { await sweep(); } catch { process.stderr.write('Pix receipt sweep unavailable.\n'); }
      await delay(30000);
    }
  } else if (command === '--pending') await sweep();
  else if (await reconcile(command)) process.stdout.write('Provider receipt verified.\n');
  else { process.stderr.write('Unresolved. No verified successful receipt.\n'); process.exitCode = 2; }
} finally { await Promise.all([support.end(), pix.end()]); }
