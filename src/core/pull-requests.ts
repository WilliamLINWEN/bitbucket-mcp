import { collectPages } from "./pagination.js";
import type { BitbucketAPI } from "../bitbucket-api.js";
import type {
  ListPullRequestsInput, ListPullRequestsResult,
  GetPullRequestInput, GetPullRequestResult,
  CreatePullRequestInput, CreatePullRequestResult,
  UpdatePullRequestInput, UpdatePullRequestResult,
  GetPullRequestDiffInput, GetPullRequestDiffResult,
} from "./types.js";

export async function listPullRequests(
  api: BitbucketAPI, input: ListPullRequestsInput,
): Promise<ListPullRequestsResult> {
  return collectPages(async (page) => {
    const result = await api.getPullRequests(
      input.workspace, input.repo_slug, input.state, page, input.pagelen,
      ...(input.source !== undefined || input.destination !== undefined || input.author !== undefined
        ? [{ source: input.source, destination: input.destination, author: input.author }] : []),
    );
    return {
      items: result.pullRequests,
      page: result.page,
      pagelen: result.pagelen,
      next: result.next,
      hasMore: result.hasMore,
    };
  }, input);
}

export async function getPullRequest(
  api: BitbucketAPI, input: GetPullRequestInput,
): Promise<GetPullRequestResult> {
  return api.getPullRequest(input.workspace, input.repo_slug, input.pr_id);
}

export async function createPullRequest(
  api: BitbucketAPI, input: CreatePullRequestInput,
): Promise<CreatePullRequestResult> {
  return api.createPullRequest(input.workspace, input.repo_slug, {
    title: input.title,
    source_branch: input.source_branch,
    destination_branch: input.destination_branch,
    description: input.description,
    close_source_branch: input.close_source_branch,
    reviewers: input.reviewers,
  });
}

export async function updatePullRequest(
  api: BitbucketAPI, input: UpdatePullRequestInput,
): Promise<UpdatePullRequestResult> {
  const patch: { title?: string; description?: string; destination_branch?: string } = {};
  if (input.destination_branch !== undefined) {
    if (!input.destination_branch.trim()) throw new Error("invalid destination branch: cannot be empty");
    patch.destination_branch = input.destination_branch;
  }
  if (input.title !== undefined) patch.title = input.title;
  if (input.description !== undefined) patch.description = input.description;
  if (Object.keys(patch).length === 0) {
    throw new Error("updatePullRequest requires at least one of `title` or `description` or `destination_branch`");
  }
  if (patch.title === "") {
    throw new Error("updatePullRequest: `title` cannot be empty; provide a non-empty title or omit the field");
  }
  return api.updatePullRequest(input.workspace, input.repo_slug, input.pull_request_id, patch);
}

export async function getPullRequestDiff(
  api: BitbucketAPI, input: GetPullRequestDiffInput,
): Promise<GetPullRequestDiffResult> {
  const diff = await api.getPullRequestDiff(input.workspace, input.repo_slug, input.pull_request_id);
  return { diff };
}
