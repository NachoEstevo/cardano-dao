# Cardo business case

[Read the pitch PDF](cardo-pitch.pdf) · [Try the two card flows](../START_HERE.md) · [Team and scope](../../docs/cardo-credits.md)

**Proposed buyer.** A finance lead at a small team with a Cardano treasury and ten people who use cards for project expenses. The lead wants to know who approved a load, whether it fit the budget and which purchase used it. A wallet transaction on its own cannot answer all three questions.

## What the buyer can test

A second person approves a $60 employee request. In the trial, $58.40 reaches the card. The order, the approval, the release and the card entry are separate records. The employee submits the expense and a reviewer checks it. A personal card has its own history. A lost top-up reply goes back to the same order for reconciliation.

The [funding validator](../cardano/treasury/validators/treasury.ak) calls ContractsLibrary to check signer authority. In the local emulator, $300 of a $1,000 budget has been used. The same state allows $700 and blocks $701. The [node rehearsal](../cardano/yaci/README.md) checks Cardano test payments against a disposable chain. On [public Preprod](../../README.md#cardo-on-preprod), a personal treasury locked 8 tADA and released 2 tADA to the test wallet. The proof covers the funding policy. It does not demonstrate live conversion or an issuer purchase. The [earlier contracts](validator-proof.md) have separate evidence.

## What we would charge

Start with a subscription for businesses. A personal trial helps a prospective user understand the flow and contributes no revenue to the model. Proposed prices in USD are $79 per team per month plus $5 per active cardholder. At ten users, that is **$129 per month**. The proposal assumes no interchange, float income, conversion spread or issuer markup.

[Ramp publishes](https://ramp.com/pricing) a free plan and a Plus plan at $15 per user per month plus a team-based platform fee. Its product and coverage differ. A price comparison cannot establish demand for Cardo. At an assumed $30 per hour, a buyer needs to save 4.3 hours a month to cover $129 through time savings alone, before any additional provider costs.

## Monthly model in USD

These are planning assumptions for a hypothetical paid service. The team has no contracted issuer terms or verified customer revenue in this model. Each modeled team has ten active cardholders. Treat costs as targets to test.

| Variable cost per team | Basis | Monthly amount |
| --- | --- | ---: |
| Support | 24 minutes at $30 per hour | $12 |
| Storage, receipts and network reads | 10 users at $1 | $10 |
| Identity and risk checks | 10 users at $1.50 | $15 |
| Subscription collection | Allowance per invoice | $4 |
| Acquisition and onboarding | $96 spread over 12 paid months | $8 |
| **Total** | | **$49** |

Each team contributes $129 minus $49, or **$80 per month**. Fixed monthly costs assume two loaded staff budgets at $4,000 each, $1,500 for security and legal review, $1,500 for partner minimums and $1,000 for base infrastructure and tools. These $12,000 are separate from incremental usage and support. Obtain actual quotes and staffing costs before a launch decision.

| Paying teams | Revenue | Variable costs | Fixed costs | Monthly result before tax |
| ---: | ---: | ---: | ---: | ---: |
| 100 | $12,900 | $4,900 | $12,000 | -$4,000 |
| 150 | $19,350 | $7,350 | $12,000 | $0 |
| 200 | $25,800 | $9,800 | $12,000 | $4,000 |

Break-even equals fixed costs divided by contribution per team, rounded up. At $80 this is **150 teams**. The model describes a steady month. It excludes startup investment, financing, taxes and any loss or licensing cost above those allowances. It cannot forecast runway.

### Who pays the funding costs?

The model assumes an authorized issuer partner quotes issuance, network, exchange and top-up costs separately to the customer. The holder sees those costs before confirming. Cardo counts none of the funds loaded onto cards as revenue. If Cardo absorbs one percentage point of $2,000 in monthly loads per team, contribution falls to $60 and break-even rises to 200 teams. At four points, the entire $80 is consumed. No number of additional teams would then cover fixed costs. These are hypothetical sensitivities.

[IZIPAY pricing](https://izipay.me/api-docs/) depends on the account. An authorized operator must read `GET /balance`. In the [earlier sandbox exercise](personal-card.md#what-the-prior-rehearsal-proved), $10.00 issuance and a $10.42 gross load used $20.42 of separately funded test money. The card received $10.01. The example establishes neither a production price nor a relationship with the provider.

## What would justify a pilot?

Recruit five treasury teams for a six-week simulation. Time their current approval and reconciliation work first. Ask them to try the same expenses in Cardo, including an over-limit request and a lost response. Record elapsed time, support minutes, unresolved exceptions and willingness to pay with the full cost of funding disclosed.

Proceed to partner diligence only if at least three of the five would pay the proposed price and every simulated credit reconciles exactly once. Confirm the issuer agreement, jurisdiction, identity checks, security review and funding path before considering real funds. If pass-through pricing makes the service unattractive, test a software-only reconciliation service first.
