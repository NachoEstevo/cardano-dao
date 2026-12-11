/**
 * Lazy loaders for MeshJS and the shared off-chain library.
 * Dynamic imports keep the initial page bundle light until a user triggers
 * wallet or chain actions.
 */
export async function loadMeshCore() {
  return import("@meshsdk/core");
}

export async function loadOffChainLibrary() {
  return import("cardao-build-off-chain");
}

export async function inspectOffChainReadiness(): Promise<{
  readonly exportCount: number;
  readonly loaded: boolean;
}> {
  const mod = await loadOffChainLibrary();
  const keys = Object.keys(mod);
  return {
    exportCount: keys.length,
    loaded: keys.length > 0,
  };
}
