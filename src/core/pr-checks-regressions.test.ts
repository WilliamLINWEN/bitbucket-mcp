// @vitest-environment node
import { URL } from "node:url";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { BitbucketAPI, PullRequest } from "../bitbucket-api.js";
import { getPrChecks } from "./pr-checks.js";
import { getPrStatus } from "./pr-status.js";
const HEAD = "a".repeat(40), OTHER = "b".repeat(40);
const input = { workspace: "workspace", repo_slug: "repo", pr_id: 1 };
const pr = (hash = HEAD) => ({ id: 1, title: "Test PR", created_on: "2026-01-01", author: { display_name: "A", username: "a" }, state: "OPEN", updated_on: "2026-01-01", participants: [],
  links: { html: { href: "pr" } }, source: { commit: { hash }, branch: { name: "feature/test" }, repository: { full_name: "workspace/repo" } },
  destination: { branch: { name: "main" }, repository: { full_name: "workspace/repo" } },
}) as PullRequest;
const pipeline = (id: string, hash: string | undefined, branch = "feature/test", state = "SUCCESSFUL") => ({
  uuid: id, build_number: 1, target: { commit: hash ? { hash } : undefined, ref_name: branch }, state: { result: { name: state } },
});
function mockApi() {
  const api = {
    getPullRequest: vi.fn().mockResolvedValue(pr()),
    getCommit: vi.fn().mockImplementation(async (_w, _r, hash: string) => ({ hash: hash.startsWith("b") ? OTHER : HEAD })),
    getCommitStatuses: vi.fn().mockResolvedValue({ values: [] }),
    getCheckPipelines: vi.fn().mockResolvedValue({ values: [] }),
    listPipelineSteps: vi.fn().mockResolvedValue({ steps: [], hasMore: false }),
    getPullRequestComments: vi.fn().mockResolvedValue({ comments: [], hasMore: false }),
  };
  return api;
}
const asApi = (api: ReturnType<typeof mockApi>) => api as unknown as BitbucketAPI;

describe("canonical head identities (#122)", () => {
  it("resolves abbreviated heads before queries and final comparisons", async () => {
    const api = mockApi();
    api.getPullRequest.mockResolvedValueOnce(pr(HEAD.slice(0, 12))).mockResolvedValueOnce(pr(HEAD));
    api.getCheckPipelines.mockResolvedValue({ values: [pipeline("current", HEAD), pipeline("old", OTHER)] });
    const result = await getPrChecks(asApi(api), input);
    expect(api.getCommit).toHaveBeenCalledWith("workspace", "repo", HEAD.slice(0, 12));
    expect(api.getCommitStatuses).toHaveBeenCalledWith("workspace", "repo", HEAD, undefined);
    expect(result).toMatchObject({ head_sha: HEAD, final_head_sha: HEAD, head_changed: false, completeness: "complete",
      pipelines: { results: [{ id: "current", sha: HEAD }], stale_results: [{ id: "old", sha: OTHER }] } });
    expect(result.pipelines.state).toBeUndefined();
  });
  it("resolves the final short hash and detects a genuinely new commit", async () => {
    const api = mockApi();
    api.getPullRequest.mockResolvedValueOnce(pr()).mockResolvedValueOnce(pr(OTHER.slice(0, 12)));
    expect(await getPrChecks(asApi(api), input)).toMatchObject({ final_head_sha: OTHER, head_changed: true, completeness: "incomplete" });
  });
  it.each(["ambiguous commit prefix", "404 commit not found"])("keeps failed head resolution unavailable: %s", async error => {
    const api = mockApi();
    api.getPullRequest.mockResolvedValue(pr(HEAD.slice(0, 12)));
    api.getCommit.mockRejectedValue(new Error(error));
    const result = await getPrChecks(asApi(api), input);
    expect(result).toMatchObject({ completeness: "incomplete", head_changed: null, pipelines: { completeness: "unavailable", error } });
    expect(result.head_sha).toBeUndefined();
    expect(result.pipelines.state).toBeUndefined();
    expect(api.getCheckPipelines).not.toHaveBeenCalled();
  });
  it("rejects a nonmatching resolution instead of trusting a prefix", async () => {
    const api = mockApi();
    api.getPullRequest.mockResolvedValue(pr(HEAD.slice(0, 12)));
    api.getCommit.mockResolvedValue({ hash: OTHER });
    expect(await getPrChecks(asApi(api), input)).toMatchObject({ completeness: "incomplete", pipelines: { completeness: "unavailable" } });
  });
  it("marks unresolved pipeline identities incomplete, without loading their steps", async () => {
    const api = mockApi();
    api.getCheckPipelines.mockResolvedValue({ values: [pipeline("unresolved", HEAD.slice(0, 12), "feature/test", "FAILED")] });
    api.getCommit.mockRejectedValue(new Error("ambiguous prefix"));
    const result = await getPrChecks(asApi(api), input);
    expect(result).toMatchObject({ pipelines: { completeness: "incomplete" } });
    expect(result.pipelines.state).toBeUndefined();
    expect(api.listPipelineSteps).not.toHaveBeenCalled();
  });
  it("propagates an unknown final observation through combined status", async () => {
    const api = mockApi();
    api.getPullRequest.mockResolvedValueOnce(pr()).mockResolvedValueOnce(pr(OTHER.slice(0, 12))).mockResolvedValueOnce(pr());
    api.getCommit.mockRejectedValue(new Error("unavailable"));
    expect(await getPrStatus(asApi(api), input)).toMatchObject({ completeness: "incomplete", head_changed: null });
  });
  it("normalizes mixed-length reads in combined PR status", async () => {
    const api = mockApi();
    api.getPullRequest.mockResolvedValueOnce(pr(HEAD.slice(0, 12))).mockResolvedValueOnce(pr()).mockResolvedValueOnce(pr(HEAD.slice(0, 12)));
    expect(await getPrStatus(asApi(api), input)).toMatchObject({ completeness: "complete", head_changed: false, final_head_sha: HEAD, pr: { head_sha: HEAD } });
  });
});

describe("local pipeline relevance and bounded queries (#121)", () => {
  it("discards unrelated targets even if the endpoint ignores filtering, and fetches only current failed steps", async () => {
    const api = mockApi();
    api.getCheckPipelines.mockResolvedValue({ values: [pipeline("unrelated", OTHER, "master", "FAILED"),
      pipeline("current", HEAD, "feature/test", "FAILED"), pipeline("stale", OTHER, "feature/test", "FAILED")] });
    const result = await getPrChecks(asApi(api), input);
    expect(result.pipelines.results.map(p => p.id)).toEqual(["current"]);
    expect(result.pipelines.stale_results.map(p => p.id)).toEqual(["stale"]);
    expect(api.listPipelineSteps).toHaveBeenCalledTimes(1);
    expect(api.listPipelineSteps).toHaveBeenCalledWith("workspace", "repo", "current", undefined);
  });
  it("finds current results independently of a large branch history and exposes the bound", async () => {
    const api = mockApi();
    api.getCheckPipelines.mockImplementation(async (_w, _r, _head, _branch, page, scope) => {
      if (scope === "commit") return { values: [pipeline("current", HEAD)] };
      const offset = page ? Number(page) : 0;
      return { values: Array.from({ length: 100 }, (_, i) => pipeline(`old-${offset + i}`, OTHER)), next: String(offset + 100) };
    });
    const result = await getPrChecks(asApi(api), input);
    expect(result.pipelines).toMatchObject({ completeness: "incomplete", results: [{ id: "current" }],
      searches: [{ scope: "commit", completeness: "complete" }, { scope: "branch", completeness: "incomplete", next: "1000", error: "max_items" }] });
    expect(result.pipelines.state).toBeUndefined();
    expect(api.getCheckPipelines).toHaveBeenCalledTimes(11);
    expect(api.listPipelineSteps).not.toHaveBeenCalled();
  });
  it("preserves current results when branch history fails", async () => {
    const api = mockApi();
    api.getCheckPipelines.mockImplementation(async (_w, _r, _head, _branch, _page, scope) => {
      if (scope === "branch") throw new Error("403 branch history");
      return { values: [pipeline("current", HEAD)] };
    });
    expect(await getPrChecks(asApi(api), input)).toMatchObject({ pipelines: { completeness: "incomplete", results: [{ id: "current" }], error: expect.stringContaining("403 branch history") } });
  });
  it("retains partial data and the failed continuation by query", async () => {
    const api = mockApi();
    api.getCheckPipelines.mockImplementation(async (_w, _r, _head, _branch, page, scope) => {
      if (scope === "branch") return { values: [] };
      if (page) throw new Error("503 continuation failure");
      return { values: [pipeline("current", HEAD)], next: "continuation" };
    });
    expect(await getPrChecks(asApi(api), input)).toMatchObject({ pipelines: { completeness: "incomplete", results: [{ id: "current" }],
      searches: [{ scope: "commit", completeness: "incomplete", next: "continuation", error: "503 continuation failure" }, { scope: "branch", completeness: "complete" }] } });
  });
});


describe("recorded Bitbucket pipeline target shapes", () => {
  it("classifies real pull-request targets and discards the recorded unfiltered history", async () => {
    const fixture = JSON.parse(readFileSync(new URL("../fixtures/pipeline-filter-responses.json", import.meta.url), "utf8"));
    const api = mockApi();
    api.getCheckPipelines.mockImplementation(async (_w, _r, _head, _branch, page, scope) => {
      if (page) return { values: [] };
      return { values: scope === "commit" ? [...fixture.responses.ignored_q.values, ...fixture.responses.commit.values] : fixture.responses.branch.values };
    });
    const result = await getPrChecks(asApi(api), input);
    expect(result.pipelines.completeness).toBe("complete");
    expect(result.pipelines.results.map(p => p.id)).toEqual(["pipeline-122491"]);
    expect(result.pipelines.stale_results).toHaveLength(5);
    expect(result.pipelines.stale_results.every(p => p.id !== "pipeline-1")).toBe(true);
    expect(result.pipelines.state).toBeUndefined();
    expect(api.listPipelineSteps).not.toHaveBeenCalled();
  });
});
