import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
const fetch = vi.hoisted(() => vi.fn());
vi.mock("node-fetch", () => ({ default: fetch }));
import { BitbucketAPI } from "./bitbucket-api.js";
import { register } from "./tools/pull-requests.js";

describe("PR API contracts", () => {
  beforeEach(() => {
    fetch.mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({ values: [] }) });
  });
  it("escapes query values and retains filters across opaque pages", async () => {
    const api = new BitbucketAPI();
    const filters = { source: 'feature/a" OR state="MERGED', destination: "release/b", author: "account-id" };
    await api.getPullRequests("w", "r", "OPEN", undefined, 50, filters);
    await api.getPullRequests("w", "r", "OPEN", "https://api.bitbucket.org/2.0/repositories/w/r/pullrequests?state=OPEN&page=opaque", 50, filters);
    for (const call of fetch.mock.calls) {
      const url = new URL(call[0]);
      expect(url.searchParams.get("q")).toBe(`source.branch.name = ${JSON.stringify(filters.source)} AND destination.branch.name = "release/b" AND author.account_id = "account-id"`);
      expect(url.searchParams.get("state")).toBe("OPEN");
    }
    expect(new URL(fetch.mock.calls[1][0]).searchParams.get("page")).toBe("opaque");
  });
  it("sends a minimal destination patch, including a no-op update", async () => {
    const api = new BitbucketAPI();
    await api.updatePullRequest("w", "r", 7, { destination_branch: "integration/a" });
    await api.updatePullRequest("w", "r", 7, { destination_branch: "integration/a" });
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const call of fetch.mock.calls) {
      expect(call[1].method).toBe("PUT");
      expect(JSON.parse(call[1].body)).toEqual({ destination: { branch: { name: "integration/a" } } });
    }
  });
  it("rejects foreign continuation URLs for checks before sending credentials", async () => {
    const api = new BitbucketAPI();
    await expect(api.getCommitStatuses("w", "r", "sha", "https://evil.example/statuses")).rejects.toThrow("Invalid pagination URL");
    await expect(api.getCheckPipelines("w", "r", "sha", "feature/a", "https://api.bitbucket.org/2.0/other")).rejects.toThrow("Invalid pagination URL");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("exposes PR limits, filters, and destination updates through MCP", async () => {
    const tools = new Map<string, { schema: Record<string, z.ZodTypeAny>; handler: (input: any) => Promise<any> }>();
    const server = { registerTool(name: string, config: any, handler: any) { tools.set(name, { schema: config.inputSchema, handler }); } };
    const pr = { id: 7, title: "T", state: "OPEN", author: { display_name: "A", username: "a" }, source: { branch: { name: "feature/a" } }, destination: { branch: { name: "release/a" } }, links: { html: { href: "url" } } };
    const api = { updatePullRequest: vi.fn().mockResolvedValue(pr), getPullRequests: vi.fn().mockResolvedValue({ pullRequests: [], hasMore: false }) };
    register(server as any, api as any);
    const list = tools.get("pull-requests")!;
    expect(z.object(list.schema).safeParse({ repo_slug: "r", pagelen: 100 }).success).toBe(false);
    await list.handler(z.object(list.schema).parse({ workspace: "w", repo_slug: "r", pagelen: 50, source: "feature/a", destination: "release/a", author: "id" }));
    expect(api.getPullRequests).toHaveBeenCalledWith("w", "r", undefined, undefined, 50, { source: "feature/a", destination: "release/a", author: "id" });
    const edit = tools.get("update-pr-description")!;
    const response = await edit.handler(z.object(edit.schema).parse({ workspace: "w", repo_slug: "r", pull_request_id: 7, destination_branch: "release/a" }));
    expect(api.updatePullRequest).toHaveBeenCalledWith("w", "r", 7, { destination_branch: "release/a" });
    expect(response.content[0].text).toContain("Destination: release/a");
  });
});
