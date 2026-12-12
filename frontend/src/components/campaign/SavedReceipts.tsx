import { useEffect, useState } from "react";
import { Button } from "../../ui";
import { readSavedReceipts, setReceiptSaved } from "./receiptStorage";

function useReceipts(policy: string) {
  const [receipts, setReceipts] = useState(() => readSavedReceipts(policy));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const refresh = () => setReceipts(readSavedReceipts(policy));
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [policy]);
  function update(id: string, title: string | null) {
    const ok = setReceiptSaved(policy, id, title);
    setFailed(!ok);
    if (ok) setReceipts(readSavedReceipts(policy));
  }
  return { receipts, update, failed };
}

export function SaveReceipt({ policy, id, title }: { policy: string; id: string; title: string }) {
  const { receipts, update, failed } = useReceipts(policy);
  const saved = receipts.some(r => r.id === id);
  return (
    <div className="stack-xs">
      <Button size="sm" onClick={() => update(id, saved ? null : title)}>
        {saved ? "Remove saved receipt" : "Save receipt"}
      </Button>
      <p role="status">
        {failed ? "Browser storage is unavailable. Copy the receipt link instead."
          : saved ? <>Saved in this browser. <a className="link" href="#/dashboard">View saved receipts</a></>
          : "Anyone using this browser profile can see saved receipts, even with the wallet disconnected."}
      </p>
    </div>
  );
}

export function SavedReceipts({ policy }: { policy: string }) {
  const { receipts, update, failed } = useReceipts(policy);
  if (!receipts.length) return null;
  return (
    <section className="stack-md" aria-labelledby="saved-title">
      <h2 id="saved-title" className="section-title">Saved Preprod receipts</h2>
      <p>Saved in this browser only. Removing a link leaves the public receipt intact.</p>
      <ul>{receipts.map(({ id, title }) => (
        <li className="saved-receipt" key={id}>
          <a className="stack-xs" href={`#/campaign/${id}`}>
            <bdi className="task__title receipt-address">{title}</bdi>
            <span className="mono">{id.slice(0, 8)}…{id.slice(-6)}</span>
          </a>
          <Button size="sm" aria-label={`Remove ${title} from saved receipts`} onClick={() => update(id, null)}>Remove</Button>
        </li>
      ))}</ul>
      {failed && <p role="alert">Could not remove this link. Check your browser storage settings.</p>}
    </section>
  );
}
