import { DatabaseSync } from 'node:sqlite';
import { authorize, createPermission, resolveAuthorization, setStatus } from './permissions.js';

// One local SQLite file is the serialization boundary. Keep network I/O outside it.
export function openPermissionStore(filename = ':memory:') {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS permissions (
        card_token TEXT NOT NULL,
        merchant_id TEXT NOT NULL,
        original TEXT NOT NULL,
        snapshot TEXT NOT NULL,
        PRIMARY KEY (card_token, merchant_id)
      ) STRICT;
    `);
    const read = db.prepare('SELECT original, snapshot FROM permissions WHERE card_token = ? AND merchant_id = ?');
    const insert = db.prepare('INSERT INTO permissions (card_token, merchant_id, original, snapshot) VALUES (?, ?, ?, ?)');
    const update = db.prepare('UPDATE permissions SET snapshot = ? WHERE card_token = ? AND merchant_id = ?');

    function transaction(action) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = action();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }

    function restore(row) {
      return JSON.parse(row.snapshot, (_, value) => Object.freeze(value));
    }

    function get(cardToken, merchantId) {
      if (typeof cardToken !== 'string' || typeof merchantId !== 'string')
        throw new TypeError('Card and merchant must be strings');
      const row = read.get(cardToken, merchantId);
      return row ? restore(row) : null;
    }

    function change(cardToken, merchantId, decide) {
      return transaction(() => {
        const previous = get(cardToken, merchantId);
        if (!previous) throw new Error('Permission not found');
        const result = decide(previous);
        if (result.state !== previous)
          update.run(JSON.stringify(result.state), cardToken, merchantId);
        return result;
      });
    }

    return {
      create(input) {
        const state = createPermission(input);
        const { cardToken, merchantId } = state;
        const original = JSON.stringify(state);
        return transaction(() => {
          const row = read.get(cardToken, merchantId);
          if (row) {
            if (row.original !== original) throw new Error('A permission with different terms already exists');
            return restore(row);
          }
          insert.run(cardToken, merchantId, original, original);
          return state;
        });
      },
      get,
      authorize(request) {
        return change(request.cardToken, request.merchantId, state => authorize(state, request));
      },
      resolve(cardToken, merchantId, resolution) {
        return change(cardToken, merchantId, state => ({ state: resolveAuthorization(state, resolution) })).state;
      },
      setStatus(cardToken, merchantId, status) {
        return change(cardToken, merchantId, state => ({ state: setStatus(state, status) })).state;
      },
      close: () => db.close()
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
