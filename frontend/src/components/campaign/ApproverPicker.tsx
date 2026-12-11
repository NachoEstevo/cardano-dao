import { shortenHash } from "../../chain/format";
import { Icon } from "../../ui";
import { Avatar } from "../Avatar";

export interface ApproverPickerProps {
  readonly approvers: readonly string[];
  readonly quorum: number;
  readonly selected: readonly string[];
  readonly myKeyHashes: ReadonlySet<string>;
  readonly disabled?: boolean;
  readonly onChange: (next: string[]) => void;
}

/** Start from the connected approver, then fill the quorum in campaign order. */
export function initialApprovers(
  approvers: readonly string[],
  quorum: number,
  myKeyHash: string | null,
): string[] {
  const all = approvers.map((hash) => hash.toLowerCase());
  const mine = myKeyHash?.toLowerCase() ?? "";
  const ordered = all.includes(mine) ? [mine, ...all.filter((hash) => hash !== mine)] : all;
  return ordered.slice(0, quorum);
}

/** Choose exactly the approvers who will sign. Picking one too many drops the oldest pick. */
export function ApproverPicker({
  approvers,
  quorum,
  selected,
  myKeyHashes,
  disabled = false,
  onChange,
}: ApproverPickerProps) {
  const toggle = (hash: string) => {
    if (selected.includes(hash)) onChange(selected.filter((item) => item !== hash));
    else onChange([...selected, hash].slice(-quorum));
  };

  return (
    <fieldset className="picker" disabled={disabled}>
      <legend className="field__label">
        {quorum === 1 ? "Who signs?" : `Which ${quorum} approvers sign?`}
      </legend>
      <div className="picker__people">
        {approvers.map((approver, index) => {
          const hash = approver.toLowerCase();
          return (
            <label key={hash} className="picker__person">
              <input
                type="checkbox"
                className="sr-only"
                checked={selected.includes(hash)}
                onChange={() => toggle(hash)}
              />
              <span className="picker__face">
                <Avatar seed={hash} size={52} />
                <span className="picker__check">
                  <Icon icon="check" size={14} strokeWidth={3.5} />
                </span>
              </span>
              <span>{myKeyHashes.has(hash) ? "You" : `Approver ${index + 1}`}</span>
              <span className="mono text-muted" title={hash}>
                {shortenHash(hash, 4, 4)}
              </span>
            </label>
          );
        })}
      </div>
      {selected.length !== quorum ? (
        <p className="field__error" role="alert">
          Choose {quorum} (now {selected.length}).
        </p>
      ) : null}
    </fieldset>
  );
}
