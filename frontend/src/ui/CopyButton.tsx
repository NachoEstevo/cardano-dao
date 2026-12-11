import { useState } from "react";

import { Button, type ButtonProps } from "./Button";
import { Icon } from "./Icon";

export interface CopyButtonProps extends Omit<ButtonProps, "children" | "onClick" | "value"> {
  readonly value: string;
  readonly label: string;
  /** Show only the icon; the label becomes the accessible name. */
  readonly iconOnly?: boolean;
}

export function CopyButton({ value, label, iconOnly = false, className, ...rest }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // The browser can block the clipboard. The text stays on the page to copy by hand.
    }
  };

  const text = copied ? "Copied" : label;
  const classes = [iconOnly ? "btn--icon" : "", className ?? ""].filter(Boolean).join(" ");

  return (
    <Button
      variant="ghost"
      size="sm"
      {...rest}
      className={classes || undefined}
      onClick={() => void handleCopy()}
      aria-label={iconOnly ? text : undefined}
      title={iconOnly ? text : undefined}
    >
      <Icon icon={copied ? "check" : "copy"} size={16} />
      {iconOnly ? null : <span>{text}</span>}
    </Button>
  );
}
