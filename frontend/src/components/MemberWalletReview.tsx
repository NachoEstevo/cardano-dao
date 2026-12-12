import { formatAda, formatUtcDateTime } from "../chain/format";
import type { MemberWalletAmounts } from "../chain/memberWallet";
import { ReceiptRow } from "./campaign/Receipt";

export function MemberWalletReview({ amounts }: { amounts: MemberWalletAmounts }) {
  const { change, collateral, gross, incoming, otherRecipients, fee, validUntil } = amounts;
  const net = incoming - gross - fee;
  return (
    <>
      {change.map(({ address, value }, index) => (
        <ReceiptRow key={index} label={`Wallet change · ${formatAda(value.lovelace)}`}>
          {address}
          {Object.entries(value).filter(([unit]) => unit !== "lovelace").map(([unit, amount]) => (
            <p key={unit}>{String(amount)} × {unit}</p>
          ))}
        </ReceiptRow>
      ))}
      {collateral !== undefined && (
        <ReceiptRow label="Collateral at risk if the script fails">{formatAda(collateral)}</ReceiptRow>
      )}
      <ReceiptRow label="Valid until">{formatUtcDateTime(validUntil)}</ReceiptRow>
      {gross > 0n && <ReceiptRow label="You pay before fees">{formatAda(gross)}</ReceiptRow>}
      {(incoming > 0n || otherRecipients) && (
        <ReceiptRow label={otherRecipients ? "Payouts to known wallet keys" : "Payouts to your wallet"}>
          {formatAda(incoming)}
        </ReceiptRow>
      )}
      <ReceiptRow label="Network fee you pay">{formatAda(fee)}</ReceiptRow>
      <ReceiptRow label={otherRecipients ? "Net for known wallet keys" : "Net wallet change"}>
        <strong>{net > 0n ? "+" : ""}{formatAda(net)}</strong>
        {otherRecipients && <p>Check the other addresses above. Your wallet may own keys it didn’t report.</p>}
      </ReceiptRow>
    </>
  );
}
