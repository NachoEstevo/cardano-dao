import { openPermissionStore } from './permission-store.js';
import { permissionAt } from './permissions.js';

const store = openPermissionStore();
const scope = { cardToken: 'demo', merchantId: 'Editor' };
const dates = ['01-31', '02-28', '03-31', '04-30'].map(day => '2026-' + day + 'T12:00:00Z');
const rows = [];

function charge(month, id, amountCents, outcome) {
  const at = dates[month - 1];
  const decision = store.authorize({ ...scope, id, at, amountCents, currency: 'USD' });
  const state = decision.approved && outcome
    ? store.resolve(scope.cardToken, scope.merchantId, { id, outcome })
    : decision.state;
  rows.push({
    date: at.slice(0, 10), USD: (amountCents / 100).toFixed(2),
    result: decision.approved ? outcome : decision.reason,
    renewals: permissionAt(state, at).remaining
  });
}

try {
  console.log('Local simulation · Editor · first month paid on January 31 · 3 months total · up to USD 20');
  store.create({ ...scope, firstPaidAt: dates[0], totalMonths: 3, maxCents: 2000 });
  charge(2, 'aumento', 2001);
  charge(2, 'anulada', 2000, 'REVERSED');
  charge(2, 'segunda', 2000, 'SETTLED');
  charge(2, 'duplicada', 2000);
  charge(3, 'tercera', 2000, 'SETTLED');
  charge(4, 'vencida', 2000);
  console.table(rows);
} finally {
  store.close();
}
