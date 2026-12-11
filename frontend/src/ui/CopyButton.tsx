import { useState } from "react";

import { Button, type ButtonProps } from "./Button";
import { Icon, type IconName } from "./Icon";

export interface CopyButtonProps extends Omit<ButtonProps, "children" | "onClick" | "value"> {
  readonly value: string;
  readonly label: string;
  /** Show only the icon; the label becomes the accessible name. */
  readonly iconOnly?: boolean;
  readonly icon?: IconName;
}

type Outcome = "copied" | "blocked";

const OUTCOME_TEXT: Record<Outcome, string> = { copied: "Copied", blocked: "Could not copy" };
const OUTCOME_ICON: Record<Outcome, IconName> = { copied: "check", blocked: "alert" };

export function CopyButton({
  value,
  label,
  iconOnly = false,
  icon = "copy",
  className,
  ...rest
}: CopyButtonProps) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setOutcome("copied");
    } catch {
      setOutcome("blocked");
    }
    window.setTimeout(() => setOutcome(null), 2000);
  };

  const text = outcome ? OUTCOME_TEXT[outcome] : label;
  const classes = [iconOnly ? "btn--icon" : "", className ?? ""].filter(Boolean).join(" ");

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        {...rest}
        className={classes || undefined}
        onClick={() => void handleCopy()}
        aria-label={iconOnly ? text : undefined}
        title={iconOnly ? text : undefined}
      >
        <Icon icon={outcome ? OUTCOME_ICON[outcome] : icon} />
        {iconOnly ? null : <span>{text}</span>}
      </Button>
      <span className="sr-only" role="status">
        {outcome ? OUTCOME_TEXT[outcome] : ""}
      </span>
    </>
  );
}
