import type { BitbucketAPI, CommitStatus, Pipeline, PaginatedResponse, PullRequest } from "../bitbucket-api.js";
import { collectPages } from "./pagination.js";
import type { CollectedResult, GetPullRequestInput } from "./types.js";

export type Completeness = "complete" | "incomplete" | "unavailable" | "not_applicable";
export type CheckState = "pending" | "running" | "passed" | "failed" | "cancelled" | "absent" | "unknown";
export interface CheckResult {
  kind: "commit_status" | "pipeline";
  id: string;
  name?: string;
  sha?: string;
  state: CheckState;
  url?: string;
  failed_steps?: Array<{ uuid: string; name?: string; pipeline_uuid: string; url?: string }>;
  steps_completeness?: Completeness;
  steps_error?: string;
}
export interface CheckSection {
  completeness: Completeness;
  results: CheckResult[];
  stale_results: CheckResult[];
  state?: "absent";
  error?: string;
  next?: string;
  continuation?: { page?: string; offset: number };
}
export interface PrChecksResult {
  head_sha?: string;
  observed_at: string;
  completed_at: string;
  head_changed: boolean | null;
  final_head_sha?: string;
  completeness: Completeness;
  commit_statuses: CheckSection;
  pipelines: CheckSection;
  observation_error?: string;
}

export function normalizeCheckState(state?: string): CheckState {
  switch (state?.toUpperCase()) {
    case "PENDING": return "pending";
    case "INPROGRESS": case "IN_PROGRESS": case "RUNNING": return "running";
    case "SUCCESSFUL": case "SUCCESS": case "PASSED": return "passed";
    case "FAILED": case "ERROR": case "EXPIRED": return "failed";
    case "STOPPED": case "CANCELLED": case "CANCELED": return "cancelled";
    default: return "unknown";
  }
}

async function fetchAll<T>(fetch: (page?: string) => Promise<PaginatedResponse<T>>): Promise<CollectedResult<T>> {
  return collectPages(async (page) => {
    const result = await fetch(page);
    return { items: result.values, hasMore: !!result.next, next: result.next };
  }, { all: true });
}

function section<T>(page: CollectedResult<T>, results: CheckResult[], head: string): CheckSection {
  const current = results.filter(r => r.sha === head);
  const completeness = page.complete && results.every(r => r.sha && r.state !== "unknown" && r.steps_completeness !== "incomplete" && r.steps_completeness !== "unavailable") ? "complete" : "incomplete";
  return {
    completeness,
    results: current,
    stale_results: results.filter(r => r.sha !== head),
    ...(completeness === "complete" && current.length === 0 && { state: "absent" as const }),
    ...(page.error && { error: page.error }),
    ...(page.reason && { error: page.error ?? page.reason }),
    ...(page.next && { next: page.next }),
    ...(page.continuation && { continuation: page.continuation }),
  };
}

function unavailable(error: unknown): CheckSection {
  return { completeness: "unavailable", results: [], stale_results: [], error: error instanceof Error ? error.message : String(error) };
}

export async function getPrChecks(api: BitbucketAPI, input: GetPullRequestInput, initialPr?: PullRequest): Promise<PrChecksResult> {
  const observed_at = new Date().toISOString();
  const pr = initialPr ?? await api.getPullRequest(input.workspace, input.repo_slug, input.pr_id);
  const head = pr.source.commit?.hash;
  const sourceRepo = pr.source.repository.full_name.split("/");
  const [workspace, repo] = sourceRepo.length === 2 ? sourceRepo : [input.workspace, input.repo_slug];
  const result: PrChecksResult = {
    head_sha: head, observed_at, completed_at: observed_at, head_changed: null,
    completeness: "incomplete",
    commit_statuses: unavailable("PR source head SHA is unavailable"),
    pipelines: unavailable("PR source head SHA is unavailable"),
  };
  if (head) {
    const [statuses, pipelines] = await Promise.allSettled([
      fetchAll<CommitStatus>(page => api.getCommitStatuses(workspace, repo, head, page)),
      fetchAll<Pipeline>(page => api.getCheckPipelines(workspace, repo, head, pr.source.branch.name, page)),
    ]);
    result.commit_statuses = statuses.status === "rejected" ? unavailable(statuses.reason) : section(statuses.value,
      statuses.value.items.map(s => ({ kind: "commit_status", id: s.key, name: s.name, sha: head, state: normalizeCheckState(s.state), url: s.url })), head);
    if (pipelines.status === "rejected") result.pipelines = unavailable(pipelines.reason);
    else {
      const checks: CheckResult[] = [];
      for (const pipeline of pipelines.value.items) {
        const check: CheckResult = {
          kind: "pipeline", id: pipeline.uuid, name: `#${pipeline.build_number}`,
          sha: pipeline.target?.commit?.hash,
          state: normalizeCheckState(pipeline.state?.result?.name ?? pipeline.state?.name),
          url: pipeline.links?.html?.href,
        };
        if (check.state === "failed") {
          try {
            const steps = await collectPages(async page => {
              const response = await api.listPipelineSteps(workspace, repo, pipeline.uuid, page);
              return { ...response, items: response.steps };
            }, { all: true });
            check.steps_completeness = steps.complete ? "complete" : "incomplete";
            check.steps_error = steps.error ?? steps.reason;
            check.failed_steps = steps.items.filter(s => normalizeCheckState(s.state?.result?.name ?? s.state?.name) === "failed")
              .map(s => ({ uuid: s.uuid, name: s.name, pipeline_uuid: pipeline.uuid, url: s.links?.html?.href }));
          } catch (error) {
            check.steps_completeness = "unavailable";
            check.steps_error = error instanceof Error ? error.message : String(error);
          }
        }
        checks.push(check);
      }
      result.pipelines = section(pipelines.value, checks, head);
    }
  }
  try {
    const final = await api.getPullRequest(input.workspace, input.repo_slug, input.pr_id);
    result.final_head_sha = final.source.commit?.hash;
    result.head_changed = head && result.final_head_sha ? head !== result.final_head_sha : null;
  } catch (error) { result.observation_error = error instanceof Error ? error.message : String(error); }
  result.completed_at = new Date().toISOString();
  if (result.head_changed === false && result.commit_statuses.completeness === "complete" && result.pipelines.completeness === "complete") result.completeness = "complete";
  return result;
}

export function formatPrChecks(result: PrChecksResult): string {
  const lines = [`head: ${result.head_sha ?? "unavailable"}`, `completeness: ${result.completeness}`, `head changed: ${result.head_changed ?? "unknown"}`];
  for (const [name, section] of [["commit statuses", result.commit_statuses], ["pipelines", result.pipelines]] as const) {
    lines.push(`${name}: ${section.completeness}${section.state ? ` (${section.state})` : ""}${section.error ? `: ${section.error}` : ""}`);
    for (const check of section.results) {
      lines.push(`${check.id}\t${check.state}\t${check.sha ?? "unknown SHA"}\t${check.url ?? ""}`);
      for (const step of check.failed_steps ?? []) lines.push(`  failed step: ${step.name ?? step.uuid}\t${step.pipeline_uuid}\t${step.uuid}`);
      if (check.steps_completeness && check.steps_completeness !== "complete") lines.push(`  steps: ${check.steps_completeness}: ${check.steps_error ?? "incomplete"}`);
    }
    for (const check of section.stale_results) lines.push(`stale/unmatched: ${check.id}\t${check.state}\t${check.sha ?? "unknown SHA"}`);
  }
  if (result.observation_error) lines.push(`observation error: ${result.observation_error}`);
  return lines.join("\n");
}
