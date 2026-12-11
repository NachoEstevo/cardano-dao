import { useCallback, useEffect, useRef, useState } from "react";

import type { CardanoNetwork } from "../chain/config";
import {
  clearSavedWalletId,
  connectCip30Wallet,
  discoverWallets,
  getSavedWalletId,
  readWalletChangeSnapshot,
  saveWalletId,
  type Cip30Extension,
  type ConnectedWalletSession,
} from "./cip30";
import { mapChainError, type MappedError } from "./errors";

export interface UseWalletResult {
  readonly wallets: readonly Cip30Extension[];
  readonly session: ConnectedWalletSession | null;
  readonly status: "idle" | "connecting" | "connected" | "error";
  readonly error: MappedError | null;
  readonly refreshWallets: () => void;
  readonly connect: (walletId: string) => Promise<boolean>;
  readonly disconnect: () => void;
  readonly refreshSession: () => Promise<void>;
  readonly clearError: () => void;
}

const POLL_INTERVAL_MS = 4_000;

export function useWallet(expectedNetwork: CardanoNetwork): UseWalletResult {
  const [wallets, setWallets] = useState<readonly Cip30Extension[]>(() => discoverWallets());
  const [session, setSession] = useState<ConnectedWalletSession | null>(null);
  const [status, setStatus] = useState<"idle" | "connecting" | "connected" | "error">("idle");
  const [error, setError] = useState<MappedError | null>(null);
  const activeWalletRef = useRef<Cip30Extension | null>(null);

  const refreshWallets = useCallback(() => {
    setWallets(discoverWallets());
  }, []);

  const connectExtension = useCallback(
    async (extension: Cip30Extension): Promise<boolean> => {
      setStatus("connecting");
      setError(null);
      try {
        const nextSession = await connectCip30Wallet({ extension, expectedNetwork });
        activeWalletRef.current = extension;
        setSession(nextSession);
        setStatus("connected");
        saveWalletId(extension.id);
        return true;
      } catch (err) {
        setError(mapChainError(err));
        setStatus(session ? "connected" : "error");
        return false;
      }
    },
    [expectedNetwork, session],
  );

  const connect = useCallback(
    async (walletId: string): Promise<boolean> => {
      const latest = discoverWallets();
      setWallets(latest);
      const found = latest.find((w) => w.id === walletId);
      if (!found) {
        setError(mapChainError(new Error("Wallet extension not found.")));
        setStatus("error");
        return false;
      }
      return connectExtension(found);
    },
    [connectExtension],
  );

  const disconnect = useCallback(() => {
    activeWalletRef.current = null;
    clearSavedWalletId();
    setSession(null);
    setStatus("idle");
    setError(null);
  }, []);

  const refreshSession = useCallback(async () => {
    const ext = activeWalletRef.current;
    if (!ext) return;
    try {
      const nextSession = await connectCip30Wallet({ extension: ext, expectedNetwork });
      setSession(nextSession);
      setStatus("connected");
    } catch (err) {
      setError(mapChainError(err));
    }
  }, [expectedNetwork]);

  const clearError = useCallback(() => {
    setError(null);
    setStatus((prev) => (prev === "error" ? (session ? "connected" : "idle") : prev));
  }, [session]);

  // Discover wallets again shortly after load (some extensions inject asynchronously)
  // and silently restore the previous connection if already authorized.
  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      const found = discoverWallets();
      if (cancelled) return;
      setWallets(found);

      const savedId = getSavedWalletId();
      if (!savedId) return;
      const savedExt = found.find((w) => w.id === savedId);
      if (!savedExt || !savedExt.isEnabled) return;

      try {
        const alreadyEnabled = await savedExt.isEnabled();
        if (!alreadyEnabled || cancelled) return;
        const restored = await connectCip30Wallet({ extension: savedExt, expectedNetwork });
        if (cancelled) return;
        activeWalletRef.current = savedExt;
        setSession(restored);
        setStatus("connected");
      } catch {
        // Silent restore failure leaves the user cleanly disconnected.
      }
    };

    const timer = window.setTimeout(() => {
      void hydrate();
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [expectedNetwork]);

  // Poll silent CIP-30 getters while connected to detect account or network changes.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;

    const timer = window.setInterval(async () => {
      const ext = activeWalletRef.current;
      if (!ext || cancelled) return;
      try {
        const snap = await readWalletChangeSnapshot(session.api);
        if (cancelled) return;
        if (
          snap.networkId !== session.networkId ||
          snap.rawChangeAddressHex !== session.rawChangeAddressHex
        ) {
          const updated = await connectCip30Wallet({ extension: ext, expectedNetwork });
          if (!cancelled) {
            setSession(updated);
          }
        }
      } catch {
        // Ignore transient extension polling errors.
      }
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [session, expectedNetwork]);

  return {
    wallets,
    session,
    status,
    error,
    refreshWallets,
    connect,
    disconnect,
    refreshSession,
    clearError,
  };
}
