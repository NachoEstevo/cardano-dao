import { useId, type ReactNode } from "react";

export interface TableColumn<T> {
  readonly key: string;
  readonly header: string;
  readonly numeric?: boolean;
  readonly render: (row: T) => ReactNode;
}

export interface TableProps<T> {
  readonly columns: readonly TableColumn<T>[];
  readonly rows: readonly T[];
  readonly getRowKey: (row: T) => string;
  readonly activeRowKey?: string;
  readonly caption?: string;
  readonly ariaLabel?: string;
}

export function Table<T>({
  columns,
  rows,
  getRowKey,
  activeRowKey,
  caption,
  ariaLabel,
}: TableProps<T>) {
  const captionId = useId();

  return (
    <div className="table-wrap">
      <div className="table-scroll">
        <table
          className="data-table"
          aria-label={ariaLabel}
          aria-describedby={caption ? captionId : undefined}
        >
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.key} scope="col" className={col.numeric ? "is-numeric" : undefined}>
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const key = getRowKey(row);
              return (
                <tr key={key} className={activeRowKey === key ? "is-active" : undefined}>
                  {columns.map((col) => (
                    <td key={col.key} className={col.numeric ? "is-numeric" : undefined}>
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {caption ? (
        <p id={captionId} className="table-caption">
          {caption}
        </p>
      ) : null}
    </div>
  );
}
