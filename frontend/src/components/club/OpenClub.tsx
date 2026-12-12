import { useCallback, type FormEvent } from "react";
import type { LiveCampaign } from "cardao-build-off-chain";

import { clubOpeningAccess, clubWalletProblem, readClubOffer } from "../../chain/clubActions";
import { formatAda } from "../../chain/format";
import { useChainRead } from "../../chain/useChainRead";
import { Button, Field } from "../../ui";
import { useClubTransaction, type ClubWalletProps } from "./ClubTransaction";

export function OpenClub(props: ClubWalletProps & { readonly source: LiveCampaign }) {
  const { source, nowMs, wallet, providerPlan, onOpenWalletDialog } = props;
  const { session } = wallet;
  const read = useCallback(() => clubOpeningAccess(source, session), [source, session]);
  const { result } = useChainRead(read);
  const access = result?.status === "ready" ? result.data : null;
  const { locked, prepare, status } = useClubTransaction(props, source);
  const problem = clubWalletProblem(providerPlan, session);
  if (!locked && (!access || access.deadline <= nowMs || (session && !access.developer))) return null;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    prepare(() => ({ action: "open", source, terms: readClubOffer(data) }));
  };

  return (
    <details className="more">
      <summary>Open a backer club</summary>
      <div className="more__body action">
        {access && !locked && problem ? <p role="alert">{problem}</p> : null}
        {access && !locked && !problem && !session && (
          <Button onClick={onOpenWalletDialog}>Connect the developer wallet</Button>
        )}
        {access?.developer && !problem && (
          <form onSubmit={submit} hidden={locked}>
            <fieldset className="stack-md" disabled={locked}>
              <legend className="sr-only">Club terms</legend>
              <p>
                Sell follow-on work and let the original backers vote on one expense.
                You lock {formatAda(access.reserve)} until settlement and pay the network fee.
                The campaign funds stay separate.
              </p>
              <p className="field__hint">All fields are required. Terms are public and cannot be edited after signing.</p>
              <Field name="offer" label="What you’ll deliver" hint="Up to 128 UTF-8 bytes." required />
              <Field name="price" label="Price per sale (tADA)" inputMode="decimal" required />
              <Field name="perSale" label="Club share per sale (tADA)" inputMode="decimal"
                hint="Up to half the price. Each member must receive at least 2 tADA after the maximum grant." required />
              <Field name="proposal" label="What the grant would fund" hint="Up to 160 UTF-8 bytes." required />
              <Field name="beneficiary" label="Beneficiary’s Preprod address"
                hint="Use a payment key distinct from yours and every member’s." spellCheck={false} required />
              <Field name="grant" label="Proposed grant (tADA)" inputMode="decimal"
                hint="At least 2 tADA. Voting requires four times this amount in the treasury." required />
              <Field name="salesClose" label="Sales close (UTC)" type="datetime-local" required />
              <Field name="voteClose" label="Voting closes (UTC)" type="datetime-local"
                hint="Allow at least two minutes after sales close. The round must end within 365 days." required />
              <Button type="submit" variant="primary">Review club and fee</Button>
            </fieldset>
          </form>
        )}
        {status}
      </div>
    </details>
  );
}
