import { useCallback, useEffect, useRef, useState } from "react";

import { mapChainError, type MappedError } from "../wallet/errors";

type ReadResult<T> =
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "error"; readonly error: MappedError };

/** Associate each result with the active reader and discard late responses. */
export function useChainRead<T>(read: (() => Promise<T>) | null) {
  const [snapshot, setSnapshot] = useState<{
    readonly read: () => Promise<T>;
    readonly result: ReadResult<T>;
  } | null>(null);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    if (read === null) return;
    const id = ++request.current;
    setSnapshot(null);
    try {
      const data = await read();
      if (request.current === id) setSnapshot({ read, result: { status: "ready", data } });
    } catch (error) {
      if (request.current === id) {
        setSnapshot({ read, result: { status: "error", error: mapChainError(error) } });
      }
    }
  }, [read]);

  useEffect(() => {
    void refresh();
    return () => {
      request.current += 1;
    };
  }, [refresh]);

  const result = snapshot?.read === read ? snapshot.result : null;
  return { result, loading: read !== null && result === null, refresh };
}
