import { useCallback } from "react";
import type { LiveClub } from "cardao-build-off-chain";

import { clubVotingAccess, clubWalletProblem } from "../../chain/clubActions";
import { clubPhase } from "../../chain/clubs";
import { formatAda } from "../../chain/format";
import { useChainRead } from "../../chain/useChainRead";
import { Button } from "../../ui";
import { AddressText } from "../campaign/Receipt";
import { useClubTransaction, type ClubWalletProps } from "./ClubTransaction";

export function ClubActions(props: ClubWalletProps & { readonly live: LiveClub }) {
  const { live, wallet, providerPlan, nowMs, onOpenWalletDialog } = props;
  const { terms } = live.club;
  const { session } = wallet;
  const problem = clubWalletProblem(providerPlan, session);
  const { prepare, locked, status } = useClubTransaction(props, live);
  const phase = clubPhase(live.club, nowMs);
  const read = useCallback(() => clubVotingAccess(live, session), [live, session]);
  const { result } = useChainRead(phase === "Voting window" ? read : null);

  function controls() {
    if (problem) return <p role="alert">{problem}</p>;
    if (phase === "Sales open") {
      return (
        <>
          <p>Payment is immediate. You rely on the seller to deliver. Buying gives you no vote or automatic refund.</p>
          <Button variant="primary" onClick={() => prepare(() => ({ action: "buy", live }))}>
            Review purchase · {formatAda(terms.price)}
          </Button>
        </>
      );
    }
    if (phase === "Ready to settle") {
      return (
        <>
          <p>Anyone can settle the club. You only pay the network fee.</p>
          <Button variant="primary" onClick={() => prepare(() => ({ action: "settle", live }))}>
            Review settlement
          </Button>
        </>
      );
    }
    if (!result) return <p role="status">Checking voting eligibility…</p>;
    if (result.status === "error") return <p role="alert">Could not verify the club’s voting keys.</p>;
    if (!result.data.funded) return <p>The treasury needs four times the grant to allow a vote.</p>;
    if (!session) return <Button onClick={onOpenWalletDialog}>Connect a member wallet to vote</Button>;
    if (!result.data.voters.length) return <p>This wallet has no voting key in this club.</p>;
    return (
      <>
        <p>Votes are public. Your latest confirmed vote counts. You pay the network fee.</p>
        {result.data.voters.map(({ key: voter, refundTo, units, ballot: previous }) => (
          <div className="stack-sm" key={voter}>
            <p><AddressText address={refundTo} /> · {units} units</p>
            {previous !== undefined && <p>Your confirmed vote is {previous ? "YES" : "NO"}.</p>}
            <div className="row-actions">
              {[true, false].filter(choice => choice !== previous).map(approve => (
                <Button key={String(approve)} onClick={() => prepare(() => ({ action: "vote", live, voter, approve }))}>
                  {previous === undefined ? "Vote" : "Change vote to"} {approve ? "YES" : "NO"}
                </Button>
              ))}
            </div>
          </div>
        ))}
      </>
    );
  }

  return <div className="action">{!locked && controls()}{status}</div>;
}
