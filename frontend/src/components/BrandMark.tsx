/** Two blocks, one on top of the other: a building on its way up. */
export function BrandMark({ size = 30 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <path d="M3 18.5 16 25v6L3 24.5z" fill="#e0a800" />
      <path d="M29 18.5 16 25v6l13-6.5z" fill="#b98700" />
      <path d="m16 12 13 6.5L16 25 3 18.5z" fill="#ffd21f" />
      <path d="m8 6 8 4v8l-8-4z" fill="#ff8a5c" />
      <path d="m24 6-8 4v8l8-4z" fill="#d9572f" />
      <path d="m16 2 8 4-8 4-8-4z" fill="#ffb391" />
    </svg>
  );
}
