type FileCheck = "available" | "missing" | "invalid" | "unavailable";

export type EvidenceCheck = {
  readonly text: string;
  readonly scope: string;
  readonly status: "checking" | FileCheck | "manual";
};

export function reviewEvidence(text: string, scope: string, check: EvidenceCheck | null) {
  const current = check?.text === text && check.scope === scope ? check : null;
  const file = githubFile(text);
  const status = file === "invalid" ? "invalid" : current?.status ?? "idle";
  const ready = !file || status === "available" || status === "manual";
  return { ready, text, file, status, current };
}

// Match the original spelling before URL can silently resolve dot segments or backslashes.
function githubFile(text: string) {
  const link = text.trim();
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(blob)\/([^/]+)\/(.+)$/i.exec(link);
  if (!match) return null;
  const [, owner, repo, kind, ref, path] = match;
  const safePart = (part: string) => /^[a-zA-Z0-9._~-]+$/.test(part) && part !== "." && part !== "..";
  if (kind !== "blob" || !owner || !repo || !ref || !path || ![owner, repo, ref, ...path.split("/")].every(safePart)) {
    return "invalid";
  }
  return {
    path,
    identity: `${owner.toLowerCase()}/${repo.toLowerCase()}/${ref}/${path}`,
    url: `https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${ref}`,
  };
}

export async function checkGitHubFile(text: string): Promise<FileCheck> {
  const file = githubFile(text);
  if (!file || file === "invalid") return "invalid";
  try {
    const response = await fetch(file.url, {
      headers: { Accept: "application/vnd.github.object+json" },
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    if (response.status === 404) return "missing";
    if (response.status === 403 || response.status === 429 || response.status >= 500) return "unavailable";
    if (response.status !== 200) return "invalid";
    const data: unknown = await response.json();
    if (
      !data || typeof data !== "object" ||
      !("type" in data) || data.type !== "file" ||
      !("path" in data) || data.path !== file.path ||
      !("html_url" in data) || typeof data.html_url !== "string" ||
      !("sha" in data) || typeof data.sha !== "string" || !/^[a-f0-9]{40}$/.test(data.sha)
    ) {
      return "invalid";
    }
    const found = githubFile(data.html_url);
    return found && found !== "invalid" && found.identity === file.identity ? "available" : "invalid";
  } catch (error) {
    return error instanceof SyntaxError ? "invalid" : "unavailable";
  }
}
