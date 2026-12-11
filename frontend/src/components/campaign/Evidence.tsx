import { sanitizeOnChainText } from "../../chain/format";

/** Evidence is text that anyone on chain could have written, so only a plain web address becomes a link. */
export function Evidence({ text }: { readonly text: string }) {
  const shown = sanitizeOnChainText(text);
  const isLink = URL.canParse(shown) && new URL(shown).protocol === "https:";
  return isLink ? (
    <a className="milestone__evidence" href={shown} target="_blank" rel="noreferrer noopener nofollow ugc">
      <bdi>{shown}</bdi>
    </a>
  ) : (
    <span className="milestone__evidence">
      <bdi>{shown}</bdi>
    </span>
  );
}
