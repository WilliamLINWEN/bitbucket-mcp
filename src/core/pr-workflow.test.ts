import { describe, expect, it, vi } from "vitest";
import type { BitbucketAPI, PullRequest } from "../bitbucket-api.js";
import { getPrChecks } from "./pr-checks.js";
import { getPrStatus } from "./pr-status.js";
import { listPrComments } from "./pr-comments.js";

const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);
const input = { workspace: "w", repo_slug: "r", pr_id: 7 };
const pr = (sha = HEAD): PullRequest => ({
  id: 7, title: "PR", state: "OPEN", created_on: "2026-01-01", updated_on: "2026-01-01",
  author: { display_name: "A", username: "a" }, participants: [],
  source: { branch: { name: "feature/a" }, commit: { hash: sha }, repository: { full_name: "fork/repo" } },
  destination: { branch: { name: "main" }, repository: { full_name: "w/r" } },
  links: { html: { href: "https://example/pr/7" } },
});
function makeApi() {
  return {
    getPullRequest: vi.fn().mockResolvedValue(pr()),
    getCommitStatuses: vi.fn().mockResolvedValue({ values: [] }),
    getCheckPipelines: vi.fn().mockResolvedValue({ values: [] }),
    listPipelineSteps: vi.fn().mockResolvedValue({ steps: [], hasMore: false }),
    getPullRequestComments: vi.fn().mockResolvedValue({ comments: [], hasMore: false }),
  };
}
const asApi = (api: ReturnType<typeof makeApi>) => api as unknown as BitbucketAPI;
const comment = (id: number, extra = {}) => ({ id, user: { uuid: `u${id}`, account_id: `a${id}` },
  created_on: "2026-01-01T00:00:00Z", updated_on: "2026-01-01T00:00:00Z", ...extra });

describe("PR checks", () => {
  it("uses the source repository and distinguishes absent results", async () => {
    const api = makeApi();
    const result = await getPrChecks(asApi(api), input);
    expect(api.getCommitStatuses).toHaveBeenCalledWith("fork", "repo", HEAD, undefined);
    expect(result).toMatchObject({ completeness: "complete", head_changed: false,
      commit_statuses: { state: "absent", completeness: "complete" }, pipelines: { state: "absent" } });
  });
  it("keeps stale success separate from current failures and includes failed steps", async () => {
    const api = makeApi();
    api.getCheckPipelines.mockResolvedValue({ values: [
      { uuid: "c".repeat(40), target: { ref_name: "feature/a", commit: { hash: "c".repeat(40) } }, state: { result: { name: "SUCCESSFUL" } } },
      { uuid: "new", target: { ref_name: "feature/a", commit: { hash: HEAD } }, state: { result: { name: "FAILED" } } },
      { uuid: "parallel", target: { ref_name: "feature/a", commit: { hash: HEAD } }, state: { name: "IN_PROGRESS" } },
    ] });
    api.listPipelineSteps.mockResolvedValue({ steps: [{ uuid: "step", name: "unit tests", state: { result: { name: "FAILED" } } }], hasMore: false });
    const result = await getPrChecks(asApi(api), input);
    expect(result.pipelines.results).toHaveLength(2);
    expect(result.pipelines.results[0]).toMatchObject({ state: "failed", failed_steps: [{ uuid: "step", pipeline_uuid: "new" }] });
    expect(result.pipelines.stale_results).toMatchObject([{ id: "c".repeat(40), sha: "c".repeat(40), state: "passed" }]);
  });
  it("preserves statuses when pipeline access fails", async () => {
    const api = makeApi();
    api.getCommitStatuses.mockResolvedValue({ values: [{ key: "lint", state: "SUCCESSFUL" }] });
    api.getCheckPipelines.mockRejectedValue(new Error("403 forbidden"));
    const result = await getPrChecks(asApi(api), input);
    expect(result).toMatchObject({ completeness: "incomplete", commit_statuses: { results: [{ id: "lint", state: "passed" }] },
      pipelines: { completeness: "unavailable", error: expect.stringContaining("403 forbidden") } });
    expect(result.pipelines.state).toBeUndefined();
  });
  it("detects a push during observation", async () => {
    const api = makeApi();
    api.getPullRequest.mockResolvedValueOnce(pr()).mockResolvedValueOnce(pr(NEXT));
    expect(await getPrChecks(asApi(api), input)).toMatchObject({ head_changed: true, final_head_sha: NEXT, completeness: "incomplete" });
  });
  it("retains partial status pages and marks incomplete", async () => {
    const api = makeApi();
    api.getCommitStatuses.mockResolvedValueOnce({ values: [{ key: "lint", state: "SUCCESSFUL" }], next: "next" }).mockRejectedValueOnce(new Error("timeout"));
    expect(await getPrChecks(asApi(api), input)).toMatchObject({ commit_statuses: { completeness: "incomplete", results: [{ id: "lint" }], next: "next" } });
  });
  it("marks unknown SHA and failed step lookup as incomplete", async () => {
    const api = makeApi();
    api.getCheckPipelines.mockResolvedValue({ values: [{ uuid: "p", state: { result: { name: "FAILED" } } }] });
    api.listPipelineSteps.mockRejectedValue(new Error("403"));
    expect(await getPrChecks(asApi(api), input)).toMatchObject({ completeness: "incomplete", pipelines: { completeness: "incomplete", stale_results: [] } });
  });
});

describe("comment filtering", () => {
  it("includes an old root for a new reply, edits, and excludes resolved threads and explicit authors", async () => {
    const api = makeApi();
    api.getPullRequestComments.mockResolvedValueOnce({ comments: [comment(1), comment(2, { resolution: { created_on: "2026-01-02" } })], hasMore: true, next: "next" })
      .mockResolvedValueOnce({ comments: [comment(3, { parent: { id: 1 }, created_on: "2026-12-01T00:00:00Z" }),
        comment(4, { parent: { id: 2 }, created_on: "2026-12-01T00:00:00Z" }),
        comment(5, { updated_on: "2026-12-01T00:00:00Z" }), comment(6, { updated_on: "2026-12-01T00:00:00Z" })], hasMore: false });
    const result = await listPrComments(asApi(api), { workspace: "w", repo_slug: "r", pull_request_id: 7,
      since: "2026-11-01T00:00:00Z", unresolved: true, exclude_authors: ["a6"] });
    expect(result.items.map(c => c.id)).toEqual([1, 3, 5]);
    expect(result).toMatchObject({ matched_comment_ids: [3, 5], context_comment_ids: [1], complete: true });
    expect(api.getPullRequestComments).toHaveBeenNthCalledWith(2, "w", "r", 7, { page: "next", pagelen: undefined });
  });
  it("rejects invalid dates before reading the API", async () => {
    const api = makeApi();
    await expect(listPrComments(asApi(api), { workspace: "w", repo_slug: "r", pull_request_id: 7, since: "yesterday" })).rejects.toThrow("invalid since");
    expect(api.getPullRequestComments).not.toHaveBeenCalled();
  });
  it("does not classify an orphan reply as unresolved", async () => {
    const api = makeApi();
    api.getPullRequestComments.mockResolvedValue({ comments: [comment(3, { parent: { id: 1 } })], hasMore: false });
    expect(await listPrComments(asApi(api), { workspace: "w", repo_slug: "r", pull_request_id: 7, unresolved: true }))
      .toMatchObject({ items: [], complete: false, reason: "missing_thread_context" });
  });
});

describe("combined PR status", () => {
  it("keeps unavailable comments distinct from zero unresolved threads", async () => {
    const api = makeApi();
    api.getPullRequestComments.mockRejectedValue(new Error("403"));
    const result = await getPrStatus(asApi(api), input);
    expect(result).toMatchObject({ completeness: "incomplete", pr: { head_sha: HEAD, source: "feature/a" },
      comments: { completeness: "unavailable" }, approvals: { recorded: [], merge_requirements: "not_evaluated" } });
    expect(result.comments.unresolved_threads).toBeUndefined();
  });
  it("distinguishes recorded approvals and counts roots once", async () => {
    const api = makeApi();
    api.getPullRequest.mockResolvedValue({ ...pr(), participants: [{ user: { uuid: "u" }, approved: true }, { user: { uuid: "v" }, approved: false }] });
    api.getPullRequestComments.mockResolvedValue({ comments: [comment(1), comment(2, { parent: { id: 1 } }), comment(3, { resolution: {} })], hasMore: false });
    expect(await getPrStatus(asApi(api), input)).toMatchObject({ completeness: "complete", head_changed: false,
      comments: { unresolved_threads: 1 }, approvals: { recorded: [{ user: { uuid: "u" } }], merge_requirements: "not_evaluated" } });
  });
  it("detects a push after checks finish but before comments finish", async () => {
    const api = makeApi();
    api.getPullRequest.mockResolvedValueOnce(pr()).mockResolvedValueOnce(pr()).mockResolvedValueOnce(pr(NEXT));
    expect(await getPrStatus(asApi(api), input)).toMatchObject({ head_changed: true, completeness: "incomplete" });
  });
});
