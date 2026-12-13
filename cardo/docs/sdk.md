# Subscription SDK

Start [the local lab](../cardano/lab/README.md) on port 4184. The original module path and export remain available for earlier clients. New clients can use `createCardo`. With Node 22.13 or later, run `node --input-type=module` from `cardo/` and supply the following source on standard input, or save it as an ES module in that folder.

```js
import { createCardo } from './web/kado-sdk.js'

const client = createCardo({ baseUrl: 'http://127.0.0.1:4184' })
const { id } = await client.start()
await client.act('fund')
await client.act('cancel')
const state = await client.act('collect')
console.log(state.stage, state.cycles.map(cycle => cycle.status))
// finished [ 'paid', 'cancelled' ]
```

A same-origin browser module can import `createCardo` from `/kado-sdk.js` and omit `baseUrl`. Keep the session ID private. One client handles one operation at a time.

| Method | Result |
| --- | --- |
| `start()` | Start a new session with disposable test accounts. |
| `resume(id)` | Read the current snapshot and revision of an existing session. |
| `act(action)` | Use the latest revision to request one of the available actions. |

Amounts are in lovelace. Use the returned `actions` and `stage` to update the UI. After a network failure, call `resume(id)` to inspect the existing state before choosing any action. Retrying a command with stale data can conflict with a confirmed spend. Run `node --test cardano/lab/sdk.test.mjs` after the [lab build](../cardano/README.md#earlier-experiments).
