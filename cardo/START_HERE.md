# Start with Cardo

A cardholder can see the cost of adding money, load a test card and check what remains after a purchase. A finance team can ask for a second approval, set limits and match a funding order to a Cardano release.

[See every personal and business screen](docs/screens.md) on GitHub. The guide also explains how to open the interactive trial and switch accounts on a phone.

Run one command from the repository root with Node 22.13+, Aiken 1.1.24, just and Docker in Linux mode.

    just -f cardo/justfile present

Open [Cardo](http://127.0.0.1:4301/) and choose **Open Cardo → Try Cardo**. Follow the [90-second walkthrough](docs/rehearsal.md). Try the $700 and $701 company checks on the same budget. Keep the trial running as you reload the page. Type **stop** to discard it.

## Review the evidence

| Question | Where to look |
| --- | --- |
| What does the script enforce? | [Funding contract and independent tests](docs/validator-proof.md) |
| Can I verify a payment in a local block? | [Disposable Yaci chain](cardano/yaci/README.md) |
| What can I check without a card account? | [Read Preprod and replay issuer responses](docs/personal-card.md) |
| How do approval and recovery work? | [Roles, confirmations and receipts](platform/README.md) |
| Which parts were already available? | [Team and scope](../docs/cardo-credits.md) |
| Where is the previous public application? | [Cardao Build](../README.md#cardao-build) |

[All commands](README.md) · [Independent earlier examples](cardano/README.md)
