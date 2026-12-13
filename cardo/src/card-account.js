import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { authorize as decide, createPermission, resolveAuthorization, setStatus } from './permissions.js';

function identifier(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value)
    throw new TypeError('Invalid identifier');
  return value;
}

function cents(value, minimum = 1) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError('Invalid amount');
  return value;
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
    throw new TypeError('A UTC timestamp in ISO format is required');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19))
    throw new RangeError('Invalid date');
  return date.toISOString();
}

function checked(value) {
  if (!Number.isSafeInteger(value)) throw new RangeError('Balance outside the supported range');
  return value;
}

function balances({ bookCents, authorizations }) {
  const heldCents = authorizations.reduce((total, entry) => checked(total + entry.holdCents), 0);
  const net = checked(bookCents - heldCents);
  return { bookCents, heldCents, availableCents: Math.max(0, net), exposureCents: Math.max(0, -net) };
}

function samePayload(previous, incoming) {
  if (JSON.stringify(previous) !== JSON.stringify(incoming))
    throw new Error('This identifier was already used with different data');
}

function permissionFor(account, merchantId) {
  return account.permissions.find(item => item.state.merchantId === merchantId);
}

function resolvePermission(account, entry, outcome) {
  const { id, merchantId } = entry.request;
  const permission = permissionFor(account, merchantId);
  // Only the first clearing or release changes the engine's RESERVED attempt.
  if (permission.state.attempts.find(attempt => attempt.id === id)?.outcome === 'RESERVED')
    permission.state = resolveAuthorization(permission.state, { id, outcome });
}

function applyReconciliation(account, event) {
  const entry = account.authorizations.find(item => item.request.id === event.authorizationId);
  const knownMerchant = entry?.request.merchantId ?? account.events.find(item =>
    item.event.authorizationId === event.authorizationId)?.event.merchantId;
  if (knownMerchant && knownMerchant !== event.merchantId)
    throw new Error('Merchant does not match the authorization');
  const approved = entry?.result.approved ? entry : null;
  const outOfOrder = Boolean(entry && event.at < entry.request.at);

  if (event.kind !== 'CLEARING') {
    const releasedCents = approved && !outOfOrder ? approved.holdCents : 0;
    if (releasedCents) {
      resolvePermission(account, approved, event.kind);
      approved.holdCents = 0;
      approved.release = event.kind;
    }
    return { releasedCents, unmatched: !approved, outOfOrder };
  }

  const hold = approved?.holdCents ?? 0;
  const coveredCents = outOfOrder ? 0 : Math.min(hold, event.amountCents);
  const releasedCents = event.final && !outOfOrder ? hold - coveredCents : 0;
  const previousCleared = approved?.clearedCents ?? 0;
  const clearedCents = checked(previousCleared + event.amountCents);
  const authorizedCents = approved?.request.amountCents ?? 0;
  const overAuthorizedCents = Math.max(0, clearedCents - Math.max(authorizedCents, previousCleared));
  const afterRelease = Boolean(approved?.release);
  account.bookCents = checked(account.bookCents - event.amountCents);
  if (approved) {
    if (!outOfOrder) {
      resolvePermission(account, approved, 'SETTLED');
      approved.holdCents -= coveredCents + releasedCents;
      if (event.final && !approved.release) approved.release = 'SETTLED';
    }
    approved.clearedCents = clearedCents;
  }
  return {
    debitedCents: event.amountCents, coveredCents, releasedCents,
    uncoveredCents: event.amountCents - coveredCents, overAuthorizedCents,
    unmatched: !approved, afterRelease, outOfOrder
  };
}

// A test ledger. One SQLite transaction covers all merchants of the account.
export function openCardAccountStore(filename = ':memory:') {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS card_accounts (
        account_id TEXT PRIMARY KEY,
        card_token TEXT NOT NULL UNIQUE,
        snapshot TEXT NOT NULL
      ) STRICT;
    `);
    const byAccount = db.prepare('SELECT snapshot FROM card_accounts WHERE account_id = ?');
    const byCard = db.prepare('SELECT snapshot FROM card_accounts WHERE card_token = ?');
    const insert = db.prepare('INSERT INTO card_accounts VALUES (?, ?, ?)');
    const update = db.prepare('UPDATE card_accounts SET snapshot = ? WHERE account_id = ?');

    function transaction(operation) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = operation();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    function find(statement, id) {
      const row = statement.get(identifier(id));
      return row ? JSON.parse(row.snapshot) : null;
    }

    function change(statement, id, operation) {
      return transaction(() => {
        const account = find(statement, id);
        if (!account) throw new Error('Account not found');
        const result = operation(account);
        balances(account);
        update.run(JSON.stringify(account), account.accountId);
        return result;
      });
    }

    function record(accountId, event, apply) {
      return change(byAccount, accountId, account => {
        const prior = account.events.find(item => item.event.id === event.id);
        if (prior) {
          // A verified provider event keeps its first observation time.
          const retry = event.sourceEventId === undefined ? event : { ...event, at: prior.event.at };
          samePayload(prior.event, retry);
          return prior.result;
        }
        if (event.sourceEventId !== undefined && account.events.some(({ event: previous }) =>
          previous.sourceEventId === event.sourceEventId ||
          (previous.kind === 'CLEARING' && previous.id === event.sourceEventId)))
          throw new Error('Settlement reference already used');
        const result = apply(account, event);
        account.events.push({ event, result });
        return result;
      });
    }

    return {
      createAccount({ accountId, cardToken, openingCents }) {
        identifier(accountId);
        identifier(cardToken);
        cents(openingCents, 0);
        return transaction(() => {
          const existing = find(byAccount, accountId);
          if (existing) {
            samePayload([existing.cardToken, existing.openingCents], [cardToken, openingCents]);
            return balances(existing);
          }
          if (find(byCard, cardToken)) throw new Error('The card belongs to another account');
          const account = { accountId, cardToken, openingCents, bookCents: openingCents,
            permissions: [], authorizations: [], events: [] };
          insert.run(accountId, cardToken, JSON.stringify(account));
          return balances(account);
        });
      },
      getAccount(accountId) {
        const account = find(byAccount, accountId);
        return account && {
          ...balances(account),
          permissions: account.permissions.map(item => ({ ...item.state, version: item.version })),
          authorizations: account.authorizations,
          events: account.events
        };
      },
      createPermission(input) {
        const state = createPermission(input);
        return change(byCard, state.cardToken, account => {
          const prior = permissionFor(account, state.merchantId);
          if (prior) {
            samePayload(prior.original, state);
            return { ...prior.state, version: prior.version };
          }
          account.permissions.push({ original: state, state, version: 1 });
          return { ...state, version: 1 };
        });
      },
      updateLimits(cardToken, merchantId, totalMonths, maxCents) {
        return change(byCard, cardToken, account => {
          const permission = permissionFor(account, merchantId);
          if (!permission || permission.state.status === 'REVOKED') throw Error('Permission unavailable');
          const { firstPaidAt, status, attempts } = permission.state;
          const plan = createPermission({ cardToken, merchantId, firstPaidAt, totalMonths, maxCents });
          permission.state = { ...plan, status, attempts };
          permission.version++;
          return { ...permission.state, version: permission.version };
        });
      },
      setPermissionStatus(cardToken, merchantId, status) {
        identifier(merchantId);
        return change(byCard, cardToken, account => {
          const permission = permissionFor(account, merchantId);
          if (!permission) throw new Error('Permission not found');
          const updated = setStatus(permission.state, status);
          if (updated !== permission.state) permission.version++;
          permission.state = updated;
          return { ...updated, version: permission.version };
        });
      },
      moveFunds({ accountId, id, kind, amountCents }) {
        if (kind !== 'CREDIT' && kind !== 'DEBIT') throw new TypeError('Invalid movement');
        const event = { id: identifier(id), kind, amountCents: cents(amountCents) };
        return record(accountId, event, account => {
          if (kind === 'DEBIT' && amountCents > balances(account).availableCents)
            return { applied: false, reason: 'INSUFFICIENT_FUNDS' };
          account.bookCents = checked(account.bookCents + (kind === 'CREDIT' ? amountCents : -amountCents));
          return { applied: true, reason: kind };
        });
      },
      authorize({ id, cardToken, merchantId, at, amountCents, currency }) {
        const request = { id: identifier(id), cardToken: identifier(cardToken), merchantId: identifier(merchantId),
          at: timestamp(at), amountCents: cents(amountCents), currency: identifier(currency) };
        return change(byCard, cardToken, account => {
          const previous = account.authorizations.find(item => item.request.id === id);
          if (previous) {
            samePayload(previous.request, request);
            return previous.result;
          }
          const permission = permissionFor(account, merchantId);
          const wasResolved = account.events.some(item => item.event.authorizationId === id);
          const candidate = permission && !wasResolved ? decide(permission.state, request) : null;
          let reason = candidate?.reason ?? (wasResolved ? 'ALREADY_RESOLVED' : 'NO_PERMISSION');
          const cycle = candidate?.state.attempts.at(-1).cycle ?? null;
          if (candidate?.approved) {
            const history = account.authorizations.filter(item => item.request.merchantId === merchantId);
            if (history.some(item => item.request.at > request.at)) reason = 'OUT_OF_ORDER';
            else if (history.some(item => item.result.approved && item.result.cycle === cycle)) reason = 'CYCLE_USED';
            else if (amountCents > balances(account).availableCents) reason = 'INSUFFICIENT_FUNDS';
          }
          const approved = reason === 'APPROVED';
          if (candidate && (approved || !candidate.approved)) permission.state = candidate.state;
          const result = { approved, reason, cycle, policyVersion: permission?.version ?? null };
          account.authorizations.push({ request, result, holdCents: approved ? amountCents : 0,
            clearedCents: 0, release: null });
          return result;
        });
      },
      reconcile({ accountId, id, authorizationId, merchantId, at, kind, amountCents, currency = 'USD', final, sourceEventId }) {
        if (!['CLEARING', 'REVERSED', 'EXPIRED'].includes(kind) || currency !== 'USD')
          throw new TypeError('Invalid event or non-USD currency');
        const event = { id: identifier(id), authorizationId: identifier(authorizationId),
          merchantId: identifier(merchantId), at: timestamp(at), kind, currency };
        if (kind === 'CLEARING') {
          if (final !== undefined && typeof final !== 'boolean') throw new TypeError('Invalid closure');
          event.amountCents = cents(amountCents);
          event.final = final ?? true;
          if (sourceEventId !== undefined) event.sourceEventId = identifier(sourceEventId);
        } else if (amountCents !== undefined || final !== undefined || sourceEventId !== undefined) {
          throw new TypeError('Reversal or expiry releases the entire hold');
        }
        return record(accountId, event, applyReconciliation);
      },
      close: () => db.close()
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

function demo() {
  const account = openCardAccountStore();
  const accountId = 'demo';
  const cardToken = 'tarjeta-demo';
  const at = '2026-02-01T12:00:00Z';
  const attempt = (id, merchantId) => account.authorize({ id, cardToken, merchantId, at,
    amountCents: 2000, currency: 'USD' });
  const move = (id, kind, amountCents) => account.moveFunds({ accountId, id, kind, amountCents });
  const event = (id, kind, extra) => account.reconcile({ accountId, id, authorizationId: 'editor-2',
    merchantId: 'editor', at: '2026-02-02T12:00:00Z', kind, ...extra });
  const report = (step, result) => console.log(JSON.stringify({ step, result, ...balances(account.getAccount(accountId)) }));
  try {
    account.createAccount({ accountId, cardToken, openingCents: 8000 });
    for (const merchantId of ['editor', 'musica'])
      account.createPermission({ cardToken, merchantId, firstPaidAt: '2026-01-01T12:00:00Z',
        totalMonths: 3, maxCents: 2000 });
    report('two permissions after first payments');
    report('ordinary purchase', move('gasto', 'DEBIT', 6500));
    report('insufficient balance', attempt('editor-1', 'editor'));
    report('recarga manual', move('recarga', 'CREDIT', 1000));
    report('editor hold', attempt('editor-2', 'editor'));
    report('music uses the same balance', attempt('musica-1', 'musica'));
    account.setPermissionStatus(cardToken, 'editor', 'REVOKED');
    report('editor revoked with an outstanding hold');
    report('vencimiento', event('vencimiento', 'EXPIRED'));
    report('another ordinary purchase', move('otro-gasto', 'DEBIT', 1000));
    report('larger late clearing', event('liquidacion', 'CLEARING', { amountCents: 2300,
      at: '2026-02-03T12:00:00Z' }));
  } finally {
    account.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) demo();
