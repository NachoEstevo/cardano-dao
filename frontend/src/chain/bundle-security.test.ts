import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import viteConfigFactory from "../../vite.config";

const frontendDir = resolve(fileURLToPath(new URL("../..", import.meta.url)));

describe("frontend bundle secret isolation", () => {
  it("never injects server-side DEMETER_API_KEY or MNEMONIC into client defines or envPrefix", async () => {
    const sentinelKey = ["sentinel", "demeter", "proxy", "only"].join("-");
    const sentinelPhrase = ["word1", "word2", "word3", "sentinel"].join(" ");

    const prevDemeter = process.env.DEMETER_API_KEY;
    const prevMnemonic = process.env.MNEMONIC;
    process.env.DEMETER_API_KEY = sentinelKey;
    process.env.MNEMONIC = sentinelPhrase;

    try {
      const config =
        typeof viteConfigFactory === "function"
          ? await viteConfigFactory({ command: "build", mode: "production" })
          : viteConfigFactory;

      expect(config.envPrefix).toBe("VITE_");

      const serializedDefines = JSON.stringify(config.define ?? {});
      expect(serializedDefines).not.toContain(sentinelKey);
      expect(serializedDefines).not.toContain(sentinelPhrase);
      expect(serializedDefines).not.toContain("MNEMONIC");

      // Proxy stays server-side only and configures the Demeter target without exposing it in define.
      const proxyTarget = String(
        (config.server?.proxy?.["/chain"] as { target?: string } | undefined)?.target ?? "",
      );
      expect(proxyTarget).toContain(sentinelKey);
    } finally {
      if (prevDemeter === undefined) delete process.env.DEMETER_API_KEY;
      else process.env.DEMETER_API_KEY = prevDemeter;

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
      /process\.env\.MNEMONIC/,
      /process\.env\.DEMETER_API_KEY/,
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
});
