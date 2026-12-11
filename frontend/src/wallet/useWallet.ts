import { useCallback, useEffect, useRef, useState } from "react";

import type { CardanoNetwork, ProviderPlan } from "../chain/config";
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

export function useWallet(
  expectedNetwork: CardanoNetwork,
  providerPlan?: ProviderPlan,
): UseWalletResult {
  const [wallets, setWallets] = useState<readonly Cip30Extension[]>(() => discoverWallets());
  const [session, setSession] = useState<ConnectedWalletSession | null>(null);
  const [status, setStatus] = useState<"idle" | "connecting" | "connected" | "error">("idle");
  const [error, setError] = useState<MappedError | null>(null);
  const activeWalletRef = useRef<Cip30Extension | null>(null);
  const sessionGenRef = useRef(0);

  const refreshWallets = useCallback(() => {
    setWallets(discoverWallets());
  }, []);

  const connectExtension = useCallback(
    async (extension: Cip30Extension): Promise<boolean> => {
      const gen = ++sessionGenRef.current;
      setStatus("connecting");
      setError(null);
      try {
        const nextSession = await connectCip30Wallet({
          extension,
          expectedNetwork,
          providerPlan,
        });
        if (sessionGenRef.current !== gen) return false;
        activeWalletRef.current = extension;
        setSession(nextSession);
        setStatus("connected");
        saveWalletId(extension.id);
        return true;
      } catch (err) {
        if (sessionGenRef.current !== gen) return false;
        setError(mapChainError(err));
        setStatus(activeWalletRef.current ? "connected" : "error");
        return false;
      }
    },
    [expectedNetwork, providerPlan],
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
    sessionGenRef.current += 1;
    activeWalletRef.current = null;
    clearSavedWalletId();
    setSession(null);
    setStatus("idle");
    setError(null);
  }, []);

  const refreshSession = useCallback(async () => {
    const ext = activeWalletRef.current;
    if (!ext) return;
    const gen = ++sessionGenRef.current;
    try {
      const nextSession = await connectCip30Wallet({
        extension: ext,
        expectedNetwork,
        providerPlan,
      });
      if (sessionGenRef.current !== gen) return;
      setSession(nextSession);
      setStatus("connected");
      setError(null);
    } catch (err) {
      if (sessionGenRef.current !== gen) return;
      setError(mapChainError(err));
    }
  }, [expectedNetwork, providerPlan]);

  const clearError = useCallback(() => {
    setError(null);
    setStatus((prev) => (prev === "error" ? (session ? "connected" : "idle") : prev));
  }, [session]);

  // Discover wallets again shortly after load (some extensions inject asynchronously)
  // and silently restore the previous connection if already authorized.
  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      const gen = sessionGenRef.current;
      const found = discoverWallets();
      if (cancelled || sessionGenRef.current !== gen) return;
      setWallets(found);

      const savedId = getSavedWalletId();
      if (!savedId) return;
      const savedExt = found.find((w) => w.id === savedId);
      if (!savedExt || !savedExt.isEnabled) return;

      try {
        const alreadyEnabled = await savedExt.isEnabled();
        if (!alreadyEnabled || cancelled || sessionGenRef.current !== gen) return;
        const restored = await connectCip30Wallet({
          extension: savedExt,
          expectedNetwork,
          providerPlan,
        });
        if (cancelled || sessionGenRef.current !== gen) return;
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
  }, [expectedNetwork, providerPlan]);

  // Poll silent CIP-30 getters while connected to detect account or network changes.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;

    const timer = window.setInterval(async () => {
      const ext = activeWalletRef.current;
      const gen = sessionGenRef.current;
      if (!ext || cancelled) return;
      try {
        const snap = await readWalletChangeSnapshot(session.api);
        if (cancelled || sessionGenRef.current !== gen) return;
        const magicChanged =
          snap.networkMagic !== undefined &&
          snap.networkMagic !== (session.networkMagic ?? undefined);
        if (
          snap.networkId !== session.networkId ||
          snap.rawChangeAddressHex !== session.rawChangeAddressHex ||
          magicChanged
        ) {
          const updated = await connectCip30Wallet({
            extension: ext,
            expectedNetwork,
            providerPlan,
          });
          if (!cancelled && sessionGenRef.current === gen) {
            setSession(updated);
          }
        }
      } catch (err) {
        if (cancelled || sessionGenRef.current !== gen) return;
        const mapped = mapChainError(err);
        if (mapped.kind === "account-changed") {
          try {
            const refreshed = await connectCip30Wallet({
              extension: ext,
              expectedNetwork,
              providerPlan,
            });
            if (!cancelled && sessionGenRef.current === gen) {
              setSession(refreshed);
              setError(null);
            }
          } catch (reconnectErr) {
            if (!cancelled && sessionGenRef.current === gen) {
              activeWalletRef.current = null;
              setSession(null);
              setStatus("error");
              setError(mapChainError(reconnectErr));
            }
          }
        }
      }
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [session, expectedNetwork, providerPlan]);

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
