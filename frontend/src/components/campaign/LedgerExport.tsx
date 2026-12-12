import { CopyButton } from "../../ui";

export function LedgerExport({ csv, filename, label }: { csv: string; filename: string; label: string }) {
  return (
    <div className="row-actions">
      <a className="link" download={filename} href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`}>{label}</a>
      <CopyButton value={csv} label="Copy CSV" />
      <details className="more">
        <summary>View CSV</summary>
        <textarea aria-label="Ledger in lovelace" rows={6} readOnly value={csv} />
      </details>
    </div>
  );
}
