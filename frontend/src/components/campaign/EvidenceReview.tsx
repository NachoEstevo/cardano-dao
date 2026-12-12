import { useState } from "react";
import { checkGitHubFile, reviewEvidence, type EvidenceCheck } from "../../chain/evidenceReview";
import { Button } from "../../ui";
import { Evidence } from "./Evidence";

export function useEvidenceReview(text: string, scope: string) {
  const [check, setCheck] = useState<EvidenceCheck | null>(null);
  const review = reviewEvidence(text, scope, check);
  if (check && !review.current) setCheck(null);

  const verify = async () => {
    const pending: EvidenceCheck = { text, scope, status: "checking" };
    setCheck(pending);
    const result = await checkGitHubFile(text);
    // Editing a link and then pasting it back must not revive the old request.
    setCheck(active => active === pending ? { ...pending, status: result } : active);
  };
  const confirm = (accepted: boolean) => {
    if (review.status === "unavailable" || review.status === "manual") {
      setCheck({ text, scope, status: accepted ? "manual" : "unavailable" });
    }
  };
  return { ...review, verify, confirm };
}

export function EvidenceReview({ review, disabled, cosigner = false }: {
  readonly review: ReturnType<typeof useEvidenceReview>;
  readonly disabled: boolean;
  readonly cosigner?: boolean;
}) {
  const { file, text, status, verify, confirm } = review;
  if (!file) return null;
  const unavailable = status === "unavailable" || status === "manual";
  const blocked = status === "missing" || status === "invalid";
  return (
    <div className="stack-xs">
      {!cosigner && file !== "invalid" ? <Evidence text={text} /> : null}
      <p role="status" className={blocked ? "field__error" : "field__hint"}>
        {blocked ? (
          <>
            {status === "missing" ? "GitHub couldn’t find a public file at this version." : "This link doesn’t identify a matching GitHub file."}{" "}
            {cosigner ? "Ask for a new payment with the correct link." : "Paste the public file link from the commit that contains it."}
          </>
        ) : unavailable ? (
          "GitHub’s check is unavailable. Try again or open the link and review the file yourself."
        ) : status === "available" ? (
          "The file is available. Open it and compare the delivery with the brief before signing."
        ) : (
          "Check the public file before signing. GitHub receives the repository, version and file path."
        )}
      </p>
      {!blocked && status !== "available" ? (
        <div className="row-actions">
          <Button size="sm" disabled={disabled} loading={status === "checking"} onClick={() => void verify()}>
            {status === "checking" ? "Checking GitHub…" : unavailable ? "Try again" : "Check file on GitHub"}
          </Button>
        </div>
      ) : null}
      {unavailable ? (
        <label className="field__label">
          <input type="checkbox" disabled={disabled} checked={status === "manual"} onChange={event => confirm(event.target.checked)} />{" "}
          I opened the file at this version and reviewed the delivery myself.
        </label>
      ) : null}
    </div>
  );
}
