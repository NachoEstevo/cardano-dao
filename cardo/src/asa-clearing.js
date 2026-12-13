import { setTimeout as sleep } from 'node:timers/promises';

function exact(amount, cents) {
  return amount?.amount === cents && amount.currency === 'USD';
}

// Single-completion USD debits. The reserve experiment always expects USD 20.
// Lithic reports positive debit events and can sign aggregate amounts as negative.
export function settledEvent(tx, { token, cardToken, merchantId, authorizationToken }, cents = 2000) {
  const auth = tx.events?.find(e => e.type === 'AUTHORIZATION');
  const clearing = tx.events?.find(e => e.type === 'CLEARING');
  const net = tx.amounts?.settlement;
  if (!Number.isSafeInteger(cents) || cents <= 0 ||
      !token || !authorizationToken || !cardToken || !merchantId || tx.token !== token || tx.card_token !== cardToken ||
      tx.merchant?.acceptor_id?.trim() !== merchantId ||
      tx.status !== 'SETTLED' || tx.result !== 'APPROVED' ||
      tx.events?.length !== 2 || auth?.token !== authorizationToken ||
      !clearing?.token || clearing.token === authorizationToken ||
      ![auth, clearing].every(e => e.result === 'APPROVED' && e.effective_polarity === 'DEBIT' &&
        exact(e.amounts?.cardholder, cents) && exact(e.amounts?.merchant, cents)) ||
      !exact(clearing.amounts?.settlement, cents) || net?.currency !== 'USD' ||
      !Number.isSafeInteger(net.amount) || Math.abs(net.amount) !== cents ||
      tx.amounts.hold?.amount !== 0) {
    throw new Error('Settlement lacks unique evidence of the full USD debit');
  }
  return clearing;
}

// Resume after a crash using the saved out-ref and the original SQLite decision.
// Never simulate another clearing or send a transaction here.
export async function recoverClearing(api, store, reference, reserve, now = Date.now) {
  const { token, cardToken, merchantId } = reference;
  if (!reserve?.commitment || reserve.cardToken!==cardToken || reserve.merchantId!==merchantId)
    throw new Error('Missing reserve link');
  const clearing = settledEvent(await api('GET','/v1/transactions/'+token),reference);
  const entry=store.get(cardToken,merchantId)?.attempts.find(a=>a.id===token);
  const { start, authEnd, deadline, depth, checkedAt }=reserve.commitment;
  const at=Date.parse(entry?.at);
  const time=now();
  if (entry?.reason!=='APPROVED' || !['RESERVED','SETTLED'].includes(entry.outcome) ||
      entry.amountCents!==2000 || reserve.amountCents!==2000 || entry.currency!=='USD' ||
      entry.cycle!==reserve.cycle || ![start,authEnd,deadline,depth,checkedAt,time,at].every(Number.isSafeInteger) ||
      !(depth>=3 && start<=checkedAt && checkedAt<=at && at-checkedAt<=120000 &&
        at<authEnd && authEnd<deadline && at<=time && time<deadline))
    throw new Error('Manual reconciliation required');
  store.resolve(cardToken,merchantId,{id:token,outcome:'SETTLED'});
  return {order:{...reserve,id:token},token,clearingToken:clearing.token};
}

export async function simulateClearing(api, reference, delay = sleep) {
  const { token, cardToken } = reference;
  // Every POST can create another clearing. Never retry a write after a timeout.
  let uncertain;
  try {
    await api('POST', '/v1/simulate/clearing', { token, amount: 2000 });
  } catch (error) {
    if (error.status >= 400 && error.status < 500) throw error;
    uncertain = error;
  }
  for (let i = 0; i < 25; i++) {
    if (i) await delay(3000);
    let tx;
    try {
      tx = await api('GET', '/v1/transactions/' + token);
    } catch (error) {
      if (error.status === 401 || error.status === 403) throw error;
      uncertain = error;
      continue;
    }
    if (tx.token === token && tx.card_token === cardToken && tx.status === 'PENDING') continue;
    return tx;
  }
  throw new Error('Unconfirmed settlement. Review the sandbox before taking further action.', { cause: uncertain });
}

export async function clearAndReconcile(api, bridge, reference, clock, delay = sleep) {
  const { token, cardToken, merchantId } = reference;
  const clearing = settledEvent(await simulateClearing(api, reference, delay), reference);
  const { reason, order } = bridge.reconcile({
    cardToken, merchantId, id: token, outcome: 'SETTLED',
    amountCents: clearing.amounts.settlement.amount, currency: clearing.amounts.settlement.currency,
    at: clock()
  });
  if (reason !== 'COLLECT' || order?.id !== token || order.cardToken !== cardToken ||
      order.merchantId !== merchantId || order.amountCents !== 2000)
    throw new Error('No valid collection order for this settlement · ' + reason);
  return { order, token, clearingToken: clearing.token };
}
