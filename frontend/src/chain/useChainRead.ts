import { useCallback, useEffect, useRef, useState } from "react";

import { mapChainError, type MappedError } from "../wallet/errors";

type ReadResult<T> =
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "error"; readonly error: MappedError };

/**
 * Associate each result with the active reader and discard late responses.
 * A refresh keeps the last result on screen until the new one arrives, and
 * `lastData` outlives a refresh that fails.
 */
export function useChainRead<T>(read: (() => Promise<T>) | null) {
  const [snapshot, setSnapshot] = useState<{
    readonly read: () => Promise<T>;
    readonly result: ReadResult<T>;
    readonly lastData: T | null;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    if (read === null) return;
    const id = ++request.current;
    setRefreshing(true);
    try {
      const data = await read();
      if (request.current === id) {
        setSnapshot({ read, result: { status: "ready", data }, lastData: data });
      }
    } catch (error) {
      if (request.current === id) {
        setSnapshot((previous) => ({
          read,
          result: { status: "error", error: mapChainError(error) },
          lastData: previous?.read === read ? previous.lastData : null,
        }));
      }
    } finally {
      if (request.current === id) setRefreshing(false);
    }
  }, [read]);

  useEffect(() => {
    void refresh();
    return () => {
      request.current += 1;
    };
  }, [refresh]);

  const current = snapshot?.read === read ? snapshot : null;
  const active = read !== null;
  return {
    result: current?.result ?? null,
    lastData: current?.lastData ?? null,
    loading: active && current === null,
    refreshing: active && refreshing,
    refresh,
  };
}
