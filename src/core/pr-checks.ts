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
  searches?: Array<{ scope: "commit" | "branch"; completeness: Completeness; error?: string; next?: string; continuation?: { page?: string; offset: number } }>;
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

export async function resolveCommitHash(api: BitbucketAPI, workspace: string, repo: string, hash?: string): Promise<string> {
  if (!hash || !/^[a-f0-9]{7,40}$/i.test(hash)) throw new Error("PR commit hash is missing or invalid");
  if (hash.length === 40) return hash.toLowerCase();
  const commit = await api.getCommit(workspace, repo, hash);
  if (!/^[a-f0-9]{40}$/i.test(commit.hash) || !commit.hash.toLowerCase().startsWith(hash.toLowerCase())) {
    throw new Error("Commit lookup did not resolve the abbreviated hash to a matching full SHA");
  }
  return commit.hash.toLowerCase();
}

export async function resolvePrHead(api: BitbucketAPI, pr: PullRequest): Promise<string> {
  const [workspace, repo] = pr.source.repository.full_name.split("/");
  if (!workspace || !repo) throw new Error("PR source repository is unavailable");
  return resolveCommitHash(api, workspace, repo, pr.source.commit?.hash);
}

export async function getPrChecks(api: BitbucketAPI, input: GetPullRequestInput, initialPr?: PullRequest): Promise<PrChecksResult> {
  const observed_at = new Date().toISOString();
  const pr = initialPr ?? await api.getPullRequest(input.workspace, input.repo_slug, input.pr_id);
  const [workspace, repo] = pr.source.repository.full_name.split("/");
  const result: PrChecksResult = {
    observed_at, completed_at: observed_at, head_changed: null, completeness: "incomplete",
    commit_statuses: unavailable("PR source head SHA is unavailable"),
    pipelines: unavailable("PR source head SHA is unavailable"),
  };
  let head: string | undefined;
  try { head = await resolvePrHead(api, pr); result.head_sha = head; }
  catch (error) { result.commit_statuses = unavailable(error); result.pipelines = unavailable(error); }
  if (head) {
    const canonicalHead = head;
    const queries = ["commit", "branch"] as const;
    const statusQuery = fetchAll<CommitStatus>(page => api.getCommitStatuses(workspace, repo, canonicalHead, page))
      .then(page => section(page, page.items.map(s => ({
        kind: "commit_status", id: s.key, name: s.name, sha: canonicalHead, state: normalizeCheckState(s.state), url: s.url,
      })), canonicalHead))
      .catch(unavailable);
    const [statusSection, pipelines] = await Promise.all([
      statusQuery,
      Promise.allSettled(queries.map(scope => fetchAll<Pipeline>(page =>
        api.getCheckPipelines(workspace, repo, canonicalHead, pr.source.branch.name, page, scope)))),
    ]);
    result.commit_statuses = statusSection;
    const searches: NonNullable<CheckSection["searches"]> = pipelines.map((query, index) => ({
      scope: queries[index],
      completeness: query.status === "rejected" ? "unavailable" : query.value.complete ? "complete" : "incomplete",
      ...(query.status === "rejected" ? { error: query.reason instanceof Error ? query.reason.message : String(query.reason) } : {
        error: query.value.error ?? query.value.reason, next: query.value.next, continuation: query.value.continuation,
      }),
    }));
    const checks: CheckResult[] = [];
    const seen = new Set<string>();
    let unresolvedTargets = false;
    for (const query of pipelines) {
      if (query.status === "rejected") continue;
      for (const pipeline of query.value.items) {
        if (seen.has(pipeline.uuid)) continue;
        seen.add(pipeline.uuid);
        const rawHash = pipeline.target?.commit?.hash;
        const sameBranch = (pipeline.target?.source ?? pipeline.target?.branch ??
          (pipeline.target?.ref_type?.toLowerCase() !== "tag" ? pipeline.target?.ref_name : undefined)) === pr.source.branch.name;
        const possibleHead = rawHash && /^[a-f0-9]{7,40}$/i.test(rawHash) && canonicalHead.startsWith(rawHash.toLowerCase());
        if (!sameBranch && !possibleHead) {
          if (!rawHash) unresolvedTargets = true;
          continue;
        }
        let sha: string | undefined;
        let hashError: string | undefined;
        try { sha = await resolveCommitHash(api, workspace, repo, rawHash); }
        catch (error) { hashError = error instanceof Error ? error.message : String(error); unresolvedTargets = true; }
        if (!sameBranch && sha && sha !== canonicalHead) continue;
        const check: CheckResult = {
          kind: "pipeline", id: pipeline.uuid, name: `#${pipeline.build_number}`, sha,
          state: normalizeCheckState(pipeline.state?.result?.name ?? pipeline.state?.name), url: pipeline.links?.html?.href,
        };
        if (hashError) { check.steps_error = hashError; }
        if (check.state === "failed" && sha === canonicalHead) {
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
    }
    const errors = searches.filter(s => s.completeness !== "complete").map(s => `${s.scope}: ${s.error ?? s.completeness}`);
    if (unresolvedTargets) errors.push("Some pipeline commit identities are unavailable");
    const combined: CollectedResult<Pipeline> = {
      items: [], hasMore: searches.some(s => s.completeness !== "complete"),
      complete: searches.every(s => s.completeness === "complete") && !unresolvedTargets,
      ...(errors.length > 0 && { error: errors.join("; ") }),
    };
    result.pipelines = { ...section(combined, checks, canonicalHead), searches };
    if (searches.every(s => s.completeness === "unavailable")) result.pipelines.completeness = "unavailable";
  }
  try {
    const final = await api.getPullRequest(input.workspace, input.repo_slug, input.pr_id);
    result.final_head_sha = await resolvePrHead(api, final);
    result.head_changed = head ? head !== result.final_head_sha : null;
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
