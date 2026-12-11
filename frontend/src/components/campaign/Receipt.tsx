import type { ReactNode } from "react";

import { shortenAddress } from "../../chain/format";
import { CopyButton } from "../../ui";

export interface ReceiptRowProps {
  readonly label: ReactNode;
  readonly children: ReactNode;
}

/** What a transaction will do: amounts, recipients and what comes back. */
export function Receipt({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <dl className="receipt" aria-label={label}>
      {children}
    </dl>
  );
}

export function ReceiptRow({ label, children }: ReceiptRowProps) {
  return (
    <div className="receipt__row">
      <dt>{label}</dt>
      <dd className="tabular">{children}</dd>
    </div>
  );
}

/** Shortened address that shows in full on hover and copies in full. */
export function AddressText({ address }: { readonly address: string }) {
  return (
    <span className="address">
      <span className="mono" title={address}>
        {shortenAddress(address, 12, 6)}
      </span>
      <CopyButton value={address} label="Copy address" iconOnly />
    </span>
  );
}
