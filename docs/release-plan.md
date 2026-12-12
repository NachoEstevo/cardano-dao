# Cardao Build release plan

Two teams need the same piece of software. They fund it once, pay for each
accepted delivery and recover their unused shares if work stops.

Start with [the public receipt](https://rally-cardano-preprod.vercel.app/#/campaign/27e0ee0b3a624aaf5e6fdda354f032205b0788a7f66220b127c8061fdc6cb258)
and [the wallet guide](using-the-app.md). All amounts in the demo are test ada.
This is a Preprod prototype. No paying customer, audit or Mainnet deployment is claimed.

The [completed project and two club settlements](club-preprod.md) now cover
the successful path as well. Open [the comparison](https://rally-cardano-preprod.vercel.app/#/clubs)
to see why a 75% backer could not authorize a grant alone. The seller set
the terms before any customer paid. The original campaign and club reserves
are separate. This is one scoped community decision, with no standing
investment mandate.

The [service treasury](treasury-preprod.md) gives these teams a reason to
keep working together. They can pool a new budget, charge for a service and
approve more than one invoice. A club can supply a suggested member list.
Each member must opt in again. [Open the signed record](https://rally-cardano-preprod.vercel.app/#/treasury/d210499ab8f33bd766fb4c9d5509ba5f12aa99629add933b84ed415ec6ed73b6)
to see a payment, a rejection and a distribution in one group.

Use **Compare member payouts** on that record. Keeping the same 10 tADA invoice
but setting sales to zero leaves 90 for members, split 22.5 and 67.5. One sale at
20 leaves 110, split 27.5 and 82.5. These figures exclude the founder’s 15 tADA
reserve and each sender’s network fees. Only the second case actually happened.
Both buyers and members used team-controlled test wallets. Demand is unproven.

**Can the group back another project?** Today its invoices pay external key
addresses. The campaign requires a signing payment key for the refund address
and both contracts exclude a second script spend. Paying a custodian would give
that person control of the refund. Before enabling a DAO contribution, demonstrate
a budget and destination bound to the vote, then a refund to the original treasury
even when its own term ends first. See the [treasury rules](../spec/treasury.md).

## Decisions before submission

The [official rules](https://alwaystrue.io/terms-hackathon) set the deadline at
**13 December 2026, 18:00 UTC (15:00 Buenos Aires)**. Only the submitted commit
is judged. Use the times below as team targets. Keep registration receipts and
personal details private.

| When | Owner | Exit check | If it fails |
| --- | --- | --- | --- |
| Now | Team lead | Match the original kickoff receipt to the public repository and roster. Confirm each member registered. Check any repository rename with the organizers. | Escalate immediately. Current public visibility and the scaffold commit alone cannot prove timely entry or continuous visibility. |
| Before freeze | Protocol | Check Settings and match campaign, club and treasury policies to the compiled blueprint. Replay the milestone payment, independent refund, [four-wallet refund](four-wallet-preprod.md), [both club settlements](club-preprod.md) and [two treasury outcomes](treasury-preprod.md). Verify inclusion, signatures, amounts and token burns. | Block release on a mismatch. Keep the last verified receipt available. |
| Before freeze | App | Start from a clean checkout with the [README](../README.md) command. Open the project, club and treasury receipts in a fresh browser without a wallet. Verify links, amounts, mobile wrapping and keyboard access. Check that the app distinguishes archived receipts from live data. | Use the last working deployment. Do not present a local simulation as a chain payment. |
| 13 Dec, 12:00 ART | Release lead | Freeze a candidate. Record the full SHA. Require a green [CI run](https://github.com/NachoEstevo/cardano-dao/actions/workflows/ci.yml) on that SHA including build, frontend startup, validator tests and mandatory Yaci integration. Re-check the public app against that revision. | Revert or fix only blocking issues and repeat on the replacement SHA. |
| 13 Dec, 14:00 ART | Team lead | Submit the registered repo, tested full SHA and optional public app URL through the [event form](https://alwaystrue.io/hackathon). Save confirmation privately. | Use the remaining hour to resolve delivery problems. Pushing to GitHub does not submit the entry. |
| 14–15 Dec | Presenters | Check the shortlist on the 14th. Rehearse a recorded interview for the 15th. Keep [pitch.pdf](../pitch.pdf) in the submitted tree. | If no interview is requested, verify the PDF is in the repository by 15 Dec at 18:00 UTC. |

## Two-minute walkthrough

| Time | Show | Say |
| --- | --- | --- |
| 0–15 s | A shared receipt viewer for two teams | “Two teams need the same tool. Neither wants to pay the whole bill up front.” |
| 15–35 s | Follow the money, milestone 2 missed | “One puts in 250. The other puts in 750. The first delivery costs 300. The rest stays locked.” |
| 35–65 s | Open the Preprod receipt and expand the first payment | “Two of the three keys signed after checking the brief and the delivery. The builder got 294. The protocol got six.” |
| 65–85 s | Refund transaction and addresses | “The export never shipped. After the deadline another wallet paid the network fee. The contract returned 175 and 525. The sender couldn't pick the recipients.” |
| 85–110 s | Member treasury → Follow two invoices | “What if the teams want to run the service together? In this second test they put in 100 and sold a setup for 20. They paid one invoice together. Could the 75 percent member pay another one alone? Zero went out. They got 110 back.” |
| 110–120 s | Customer and fee slide | “Start with teams already paying for a shared integration. We earn a fee only when a milestone is paid.” |

Use the existing receipt during the pitch. Live transactions depend on block
production, wallet prompts and indexer latency. Rehearse with the network provider
unavailable after loading the app. Keep the PDF and transaction links ready.
The optional short demo is separate from the official submission.

For a governance question, open the club comparison and allow 20 seconds.
“Both sales brought in 100. Each time the builder got 60. In one club the
member with 75 percent wanted to spend 10. That took a second key. Here
are the two settlements.” Keep the commercial question visible. Ask a real
maintainer whether they would route a follow-on sale through these terms and
ask the customer what would make them comfortable paying upfront.

## Product validation

The initial buyer is an ecosystem team with a budget and a shared dependency.
Ask two prospective users for the same missing integration, what each would
pay today, who approves acceptance and what evidence proves delivery. Ask a
maintainer for a quote split into two independently useful deliverables.
A grant, a social follow or a wallet connection is insufficient evidence of demand.

1. **Discovery.** Interview five budget owners and three maintainers. Record the
   last comparable invoice, how it was accepted, delays, disputes and cycle time
   with permission. Stop if nobody can name a funded problem.
2. **Pilot.** Obtain one written brief, two funding commitments, one builder,
   an agreed quorum and named reviewers. Rehearse in Preprod. A useful result
   is two teams accepting the same release against tests they chose beforehand.
3. **Economics.** Count gross paid milestones, fees actually collected,
   delivery rate, time to refund and support hours per campaign. At 2%, an
   eligible 300 ADA payment yields 6 ADA. A 90 ADA payment yields zero because
   the calculated fee is below 2 ADA. At 2%, 1,000 ADA in costs needs at
   least 50,000 ADA of eligible paid volume to break even before other costs.
   This is a sensitivity example. Model exempt tranches and failed campaigns
   separately. Reassess the fee if customers will not renew at that price.

## Release gates after the demonstration

| Priority | Owner | Work and acceptance test |
| --- | --- | --- |
| P0 | Wallet QA | Repeat the two-approval payment across actual Lace and Eternl sessions, including a non-approver fee payer. Verify rejected signing, wrong network, changed account, insufficient collateral, expired links, duplicate signatures, altered outputs and stale campaign inputs. Never request a seed. |
| P0 | Protocol | Exercise goal shortfall, early quorum refund, final payment and late third-party refund at both sides of each deadline. Race two contributions and race pay against refund. Re-read the winning output before rebuilding a losing transaction. Never resubmit after an ambiguous timeout without looking up the original hash. |
| P0 | QA and operations | Keep the recorded receipts readable during provider failure. Simulate a stale tip, unavailable reference input, provider rate limit and a rollback. Distinguish submitted, confirmed, stale and unavailable states. Notify active users when a refund is due. Explicitly assign a fee payer and track time to completion. |
| P1 | App | Retest opt-in bookmarks on a shared device and with storage disabled. The dashboard now lists saved Preprod receipts separately from active campaigns. Check that removing one bookmark leaves other links intact and never implies deleting chain data. |
| P1 | Protocol and reviewers | Publish reviewer identities and conflicts before funding. Rehearse a compromised or absent reviewer. A quorum of colluding keys can accept bad work. Test key independence with actual participants and use small first milestones. No validator can inspect the quality of delivered software. |
| P1 | Treasury | Design a ContractsLibrary Smart Wallet adapter for an existing DAO treasury. Demonstrate treasury approval of a capped contribution, rejection of a changed destination and a refund back to that same treasury. Check the current address restrictions and model script witnesses, fees, size and quorum before changing the validator. |

## Mainnet stays disabled

Require all of the following before any real funds. A Preprod success does
not satisfy these gates.

- **Contracts.** Freeze the specification, audit validator and transaction
  builders independently, resolve findings and rerun the largest permitted
  contribution, payment and refund fixtures against current protocol parameters.
  Check bytes, memory, CPU, collateral, minimum output values and long evidence.
- **Governance.** Replace the test Settings owner with reviewed multisignature
  control, delayed changes, transparent fee recipients and a published change
  process. Existing campaigns retain their terms. Prove recovery with one key
  unavailable.
- **Operations.** Isolate Mainnet configuration and keys. Rebuild and compare
  script hashes independently. Verify explorer links, provider failover,
  alerting, signed release artifacts and incident response. Stop new creation
  during incidents while preserving permissionless refunds and an alternate CLI.
- **Launch.** Complete legal and accounting review, set explicit exposure caps
  and agree on a monitored first campaign. Rehearse a full refund before
  increasing limits. Token sales, pooled trading, yield promises and open-ended
  investment mandates stay outside this release.
