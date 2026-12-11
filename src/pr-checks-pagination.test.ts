import { beforeEach, describe, expect, it, vi } from "vitest";
const fetch = vi.hoisted(() => vi.fn());
vi.mock("node-fetch", () => ({ default: fetch }));
import { BitbucketAPI } from "./bitbucket-api.js";
const W = "{11111111-1111-1111-1111-111111111111}";
const R = "{22222222-2222-2222-2222-222222222222}";
const base = "https://api.bitbucket.org/2.0/repositories";
const encoded = `${encodeURIComponent(W)}/${encodeURIComponent(R)}`;
const repository = { uuid: R, slug: "repo", workspace: { uuid: W, slug: "workspace" } };
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

describe("verified repository aliases (#120)", () => {
  beforeEach(() => fetch.mockReset());
  it.each([`${encoded}/pipelines/`, `${W}/${R}/pipelines`, `workspace/${encodeURIComponent(R)}/pipelines/`])("follows the verified alias %s", async path => {
    fetch.mockResolvedValueOnce(ok(repository)).mockResolvedValueOnce(ok({ values: [] }));
    const api = new BitbucketAPI();
    await api.getCheckPipelines("workspace", "repo", "a".repeat(40), "feature/a", `${base}/${path}?page=2`);
    expect(fetch).toHaveBeenNthCalledWith(1, `${base}/workspace/repo`, expect.anything());
    const url = new URL(fetch.mock.calls[1][0]);
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("target.commit.hash")).toBe("a".repeat(40));
  });
  it("caches verified metadata across pages and supports commit status aliases", async () => {
    fetch.mockResolvedValueOnce(ok(repository)).mockResolvedValue(ok({ values: [] }));
    const api = new BitbucketAPI();
    await api.getCheckPipelines("workspace", "repo", "a".repeat(40), "feature/a", `${base}/${encoded}/pipelines/?page=2`);
    await api.getCheckPipelines("workspace", "repo", "a".repeat(40), "feature/a", `${base}/${encoded}/pipelines/?page=3`);
    await api.getCommitStatuses("workspace", "repo", "a".repeat(40), `${base}/${encoded}/commit/${"a".repeat(40)}/statuses?page=2`);
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it.each([
    "https://evil.example/2.0/repositories/workspace/repo/pipelines/",
    `${base}/workspace/repo/commits/`,
    `${base}/workspace/repo/pipelines/other`,
    `${base}/workspace/repo/pipelines/#fragment`,
    "https://user:secret@api.bitbucket.org/2.0/repositories/workspace/repo/pipelines/",
  ])("rejects a foreign origin or endpoint before any metadata lookup: %s", async page => {
    await expect(new BitbucketAPI().getCheckPipelines("workspace", "repo", "a".repeat(40), "feature/a", page)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([`${encodeURIComponent(W)}/%7B33333333-3333-3333-3333-333333333333%7D`, `other/repo`, `${encodeURIComponent(R)}/${encodeURIComponent(W)}`])("rejects an unverified repository alias %s", async path => {
    fetch.mockResolvedValue(ok(repository));
    await expect(new BitbucketAPI().getCheckPipelines("workspace", "repo", "a".repeat(40), "feature/a", `${base}/${path}/pipelines/`)).rejects.toThrow("Invalid pagination URL");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("leaves slug continuation independent of metadata access", async () => {
    fetch.mockResolvedValue(ok({ values: [] }));
    await new BitbucketAPI().getCheckPipelines("workspace", "repo", "a".repeat(40), "feature/a", `${base}/workspace/repo/pipelines?page=2`);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("endpoint-specific pipeline parameters (#121)", () => {
  beforeEach(() => fetch.mockReset().mockResolvedValue(ok({ values: [] })));
  it.each(["commit", "branch"] as const)("sends a supported %s filter and recent-first sort on every page", async scope => {
    const api = new BitbucketAPI();
    const head = "a".repeat(40);
    for (const page of [undefined, `${base}/workspace/repo/pipelines/?page=2&q=ignored`]) {
      await api.getCheckPipelines("workspace", "repo", head, "feature/a", page, scope);
    }
    for (const call of fetch.mock.calls) {
      const query = new URL(call[0]).searchParams;
      expect(query.has("q")).toBe(false);
      expect(query.get("sort")).toBe("-created_on");
      expect(query.get("pagelen")).toBe("100");
      expect(query.get(scope === "commit" ? "target.commit.hash" : "target.branch")).toBe(scope === "commit" ? head : "feature/a");
      expect(query.has(scope === "commit" ? "target.branch" : "target.commit.hash")).toBe(false);
    }
  });
});
