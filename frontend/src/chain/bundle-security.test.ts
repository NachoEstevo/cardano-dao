import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import viteConfigFactory from "../../vite.config";

const frontendDir = resolve(fileURLToPath(new URL("../..", import.meta.url)));

describe("frontend bundle secret isolation", () => {
  it("never injects server-side DEMETER_API_KEY, BLOCKFROST_API_KEY, or MNEMONIC into client defines or envPrefix", async () => {
    const dmtrVal = ["sentinel", "demeter", "proxy", "only"].join("-");
    const bfVal = ["preprod", "Sentinel", "BfKey", "0123456789"].join("");
    const phraseVal = ["word1", "word2", "word3", "sentinel"].join(" ");

    const prevDemeter = process.env.DEMETER_API_KEY;
    const prevBlockfrost = process.env.BLOCKFROST_API_KEY;
    const prevMnemonic = process.env.MNEMONIC;
    process.env.DEMETER_API_KEY = dmtrVal;
    process.env.BLOCKFROST_API_KEY = bfVal;
    process.env.MNEMONIC = phraseVal;

    try {
      const configWithDemeter =
        typeof viteConfigFactory === "function"
          ? await viteConfigFactory({ command: "build", mode: "production" })
          : viteConfigFactory;

      expect(configWithDemeter.envPrefix).toBe("VITE_");

      const serializedDemeterDefines = JSON.stringify(configWithDemeter.define ?? {});
      expect(serializedDemeterDefines).not.toContain(dmtrVal);
      expect(serializedDemeterDefines).not.toContain(bfVal);
      expect(serializedDemeterDefines).not.toContain(phraseVal);
      expect(serializedDemeterDefines).not.toContain("MNEMONIC");

      const demeterTarget = String(
        (configWithDemeter.server?.proxy?.["/chain"] as { target?: string } | undefined)?.target ??
          "",
      );
      expect(demeterTarget).toContain(dmtrVal);

      // Now test server-side BLOCKFROST_API_KEY alone (no DEMETER_API_KEY).
      delete process.env.DEMETER_API_KEY;
      const configWithBlockfrost =
        typeof viteConfigFactory === "function"
          ? await viteConfigFactory({ command: "build", mode: "production" })
          : viteConfigFactory;

      const serializedBfDefines = JSON.stringify(configWithBlockfrost.define ?? {});
      expect(serializedBfDefines).not.toContain(bfVal);
      expect(serializedBfDefines).toContain("blockfrostProxy");

      const bfProxy = configWithBlockfrost.server?.proxy?.["/chain"] as
        | { target?: string; configure?: (server: { on: (e: string, cb: (req: unknown) => void) => void }) => void }
        | undefined;
      expect(bfProxy?.target).toBe("https://cardano-preprod.blockfrost.io/api/v0");

      // Confirm proxy injects project_id header server-side.
      const setHeaders = new Map<string, string>();
      bfProxy?.configure?.({
        on: (_event, cb) => {
          cb({
            removeHeader: () => {},
            setHeader: (name: string, val: string) => setHeaders.set(name, val),
          });
        },
      });
      expect(setHeaders.get("project_id")).toBe(bfVal);
    } finally {
      if (prevDemeter === undefined) delete process.env.DEMETER_API_KEY;
      else process.env.DEMETER_API_KEY = prevDemeter;

      if (prevBlockfrost === undefined) delete process.env.BLOCKFROST_API_KEY;
      else process.env.BLOCKFROST_API_KEY = prevBlockfrost;

      if (prevMnemonic === undefined) delete process.env.MNEMONIC;
      else process.env.MNEMONIC = prevMnemonic;
    }
  });

  it("ensures built dist/ assets contain no secrets, env names, or seed material", () => {
    const distDir = resolve(frontendDir, "dist");
    if (!existsSync(distDir)) {
      // Allow running vitest standalone before a build; npm run build + test verifies dist/.
      return;
    }

    const filesToCheck: string[] = [];
    const indexPath = resolve(distDir, "index.html");
    if (existsSync(indexPath)) filesToCheck.push(indexPath);

    const assetsDir = resolve(distDir, "assets");
    if (existsSync(assetsDir)) {
      for (const entry of readdirSync(assetsDir)) {
        if (entry.endsWith(".js") || entry.endsWith(".css")) {
          filesToCheck.push(resolve(assetsDir, entry));
        }
      }
    }

    expect(filesToCheck.length).toBeGreaterThan(0);

    const forbiddenPatterns = [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      /\bDMTR_PRIVATE_SECRET\b/,
      /\bdmtr_[A-Za-z0-9_-]{8,}\b/,
      /https:\/\/[A-Za-z0-9_-]{8,}\.cardano-(?:preprod|preview|mainnet)\.blockfrost-m1\.demeter\.run/i,
      /\b(preprod|preview|mainnet)[A-Za-z0-9]{32}\b/,
      /process\.env\.MNEMONIC/,
      /process\.env\.DEMETER_API_KEY/,
      /process\.env\.BLOCKFROST_API_KEY/,
    ];

    for (const filePath of filesToCheck) {
      const content = readFileSync(filePath, "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(content, `Unexpected secret pattern ${pattern} in ${filePath}`).not.toMatch(
          pattern,
        );
      }
    }
  });

  it("keeps MeshJS and Scalus lazy-loaded out of the initial index entry chunk", () => {
    const distAssetsDir = resolve(frontendDir, "dist", "assets");
    if (!existsSync(distAssetsDir)) {
      return;
    }

    const entries = readdirSync(distAssetsDir);
    const indexJs = entries.find((f) => /^index-.*\.js$/.test(f));
    expect(indexJs).toBeDefined();

    const indexContent = readFileSync(resolve(distAssetsDir, indexJs!), "utf8");
    // Entry chunk must remain lightweight (React + UI shell) without eagerly bundling MeshJS/Scalus.
    expect(Buffer.byteLength(indexContent, "utf8")).toBeLessThan(450_000);
    expect(indexContent).not.toContain("TransactionWitnessSet");
    expect(indexContent).not.toContain("UplcProgram");
    expect(indexContent).not.toContain("scalus");

    // Heavy MeshJS / Cardano crypto code stays in separate dynamic chunks.
    const lazyChunks = entries.filter((f) => f.endsWith(".js") && f !== indexJs);
    expect(lazyChunks.length).toBeGreaterThan(0);
  });
});
