import { settledEvent } from './asa-clearing.js';

// One explicitly provisioned sandbox account. The issuer's transaction token
// identifies the decision even if the signed callback is delivered after restart.
export function cardAuthorizer(ledger, accountId) {
  const account = () => ledger.getAccount(accountId);
  function get(cardToken, merchantId) {
    return account()?.permissions.find(p => p.cardToken === cardToken && p.merchantId === merchantId);
  }
  return {
    get,
    authorize(request) {
      if (!get(request.cardToken, request.merchantId)) throw Error('Card or merchant outside the trial');
      const original = account().authorizations.find(a => a.request.id === request.id);
      return ledger.authorize({ ...request, at: original?.request.at ?? request.at });
    },
    settle(tx, reference, at) {
      const snapshot = account();
      const original = snapshot?.authorizations.find(a => a.request.id === reference.token);
      if (!original?.result.approved || original.request.cardToken !== reference.cardToken ||
          original.request.merchantId !== reference.merchantId) throw Error('Original authorization missing');
      const event = settledEvent(tx, reference, original.request.amountCents);
      // This adapter handles one full presentment per issuer transaction.
      // The ledger compares the provider event ID as part of its atomic write.
      const id = 'asa-clearing:' + reference.token;
      const previous = snapshot.events.find(item => item.event.kind === 'CLEARING' &&
        item.event.authorizationId === reference.token)?.event;
      const legacy = previous && previous.id !== id;
      if (legacy && previous.id !== event.token) throw Error('The original settlement has a different reference');
      return ledger.reconcile({ accountId, id: legacy ? previous.id : id, authorizationId: reference.token,
        merchantId: reference.merchantId, amountCents: event.amounts.settlement.amount,
        at: previous?.at ?? at, kind: 'CLEARING', sourceEventId: legacy ? undefined : event.token });
    }
  };
}
