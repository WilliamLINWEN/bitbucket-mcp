import type { BitbucketAPI } from "../bitbucket-api.js";
import type { GetPullRequestInput } from "./types.js";
import { getPrChecks, resolvePrHead, type Completeness, type PrChecksResult } from "./pr-checks.js";
import { listPrComments } from "./pr-comments.js";

export interface PrStatusResult {
  observed_at: string;
  completed_at: string;
  completeness: Completeness;
  head_changed: boolean | null;
  final_head_sha?: string;
  observation_error?: string;
  pr: { completeness: Completeness; id: number; state: string; url: string; source: string; destination: string; head_sha?: string };
  checks: PrChecksResult;
  approvals: { completeness: Completeness; recorded?: NonNullable<Awaited<ReturnType<BitbucketAPI["getPullRequest"]>>["participants"]>; merge_requirements: "not_evaluated" };
  comments: { completeness: Completeness; unresolved_threads?: number; observed_unresolved_threads?: number; error?: string };
}

export async function getPrStatus(api: BitbucketAPI, input: GetPullRequestInput): Promise<PrStatusResult> {
  const observed_at = new Date().toISOString();
  const pr = await api.getPullRequest(input.workspace, input.repo_slug, input.pr_id);
  const [checks, comments] = await Promise.all([
    getPrChecks(api, input, pr),
    listPrComments(api, { workspace: input.workspace, repo_slug: input.repo_slug, pull_request_id: input.pr_id, all: true, unresolved: true })
      .then(result => {
        const unresolved = result.items.filter(c => !c.parent && !c.deleted && !c.resolution).length;
        return { completeness: result.complete ? "complete" : "incomplete", observed_unresolved_threads: unresolved,
          ...(result.complete && { unresolved_threads: unresolved }), error: result.error ?? result.reason } as PrStatusResult["comments"];
      }).catch(error => ({ completeness: "unavailable", error: error instanceof Error ? error.message : String(error) }) as PrStatusResult["comments"]),
  ]);
  const result: PrStatusResult = {
    observed_at, completed_at: new Date().toISOString(), completeness: "incomplete", head_changed: null,
    pr: { completeness: checks.head_sha ? "complete" : "incomplete", id: pr.id, state: pr.state, url: pr.links.html.href,
      source: pr.source.branch.name, destination: pr.destination.branch.name, head_sha: checks.head_sha },
    checks,
    approvals: { completeness: Array.isArray(pr.participants) ? "complete" : "unavailable", merge_requirements: "not_evaluated",
      ...(Array.isArray(pr.participants) && { recorded: pr.participants.filter(p => p.approved) }) },
    comments,
  };
  try {
    const final = await api.getPullRequest(input.workspace, input.repo_slug, input.pr_id);
    result.final_head_sha = await resolvePrHead(api, final);
    if (result.pr.head_sha) {
      const changed = result.final_head_sha !== result.pr.head_sha || checks.head_changed === true;
      result.head_changed = changed ? true : checks.head_changed === false ? false : null;
    }
    if (final.updated_on !== pr.updated_on && result.final_head_sha === result.pr.head_sha) {
      result.observation_error = "PR changed during collection; approvals and PR metadata require a fresh observation";
    }
  } catch (error) { result.observation_error = error instanceof Error ? error.message : String(error); }
  result.completed_at = new Date().toISOString();
  if (result.head_changed === false && !result.observation_error && [result.pr, checks, result.approvals, comments].every(s => s.completeness === "complete")) result.completeness = "complete";
  return result;
}
