# Unified account experiment

Run `npm run account` from `cardo/` after [building the two earlier contracts](../cardano/README.md#earlier-experiments). Open [the local account](http://127.0.0.1:4191/account).

Set a three-month limit for the sample subscription. Advance a month. Inspect the $20 and $12 simulated charges and settle the $32 batch. Both entries should point to the same settlement. Compare the batch with a direct $10 payment. Edit the monthly limit, then inspect the next decision. Names identify illustrative services only. No merchant receives money.

The [unified ledger](../src/unified.js) keeps authorized purchases pending until they can be settled against treasury funds. Compare available, pending and settled amounts before judging the balance. The issuer simulator and the Cardano transaction have independent failure modes. Check the original batch before retrying.

    node --test test/unified.test.js test/unified-limits.test.js

The [local node suite](../cardano/yaci/README.md) also checks settlement. The simulation does not prove a bank purchase or exchange.
