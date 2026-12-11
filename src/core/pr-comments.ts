import { filterComments } from "./comment-filters.js";
import { collectPages } from "./pagination.js";
import type { BitbucketAPI } from "../bitbucket-api.js";
import type {
  ListPrCommentsInput, ListPrCommentsResult,
  GetPrCommentInput, GetPrCommentResult,
  CreatePrCommentInput, CreatePrCommentResult,
  UpdatePrCommentInput, UpdatePrCommentResult,
  DeletePrCommentInput,
  ResolvePrCommentInput, ResolvePrCommentResult,
  UnresolvePrCommentInput, UnresolvePrCommentResult,
} from "./types.js";

export async function listPrComments(
  api: BitbucketAPI, input: ListPrCommentsInput,
): Promise<ListPrCommentsResult> {
  const filtered = input.since !== undefined || input.unresolved || input.exclude_authors !== undefined;
  if (filtered) filterComments({ items: [], hasMore: false }, input);
  const result = await collectPages(async (page) => {
    const result = await api.getPullRequestComments(
      input.workspace, input.repo_slug, input.pull_request_id,
      { page: page, pagelen: input.pagelen },
    );
    return {
      items: result.comments,
      page: result.page,
      pagelen: result.pagelen,
      next: result.next,
      hasMore: result.hasMore,
    };
  }, filtered ? { ...input, all: true } : input);
  return filtered ? filterComments(result, input) : result;
}

export async function getPrComment(
  api: BitbucketAPI, input: GetPrCommentInput,
): Promise<GetPrCommentResult> {
  return api.getPullRequestComment(
    input.workspace, input.repo_slug, input.pull_request_id, input.comment_id,
  );
}

export async function createPrComment(
  api: BitbucketAPI, input: CreatePrCommentInput,
): Promise<CreatePrCommentResult> {
  return api.createPullRequestComment(
    input.workspace, input.repo_slug, input.pull_request_id,
    input.content,
    input.inline,
    input.parent_id,
  );
}

export async function updatePrComment(
  api: BitbucketAPI, input: UpdatePrCommentInput,
): Promise<UpdatePrCommentResult> {
  return api.updatePullRequestComment(
    input.workspace, input.repo_slug, input.pull_request_id,
    input.comment_id, input.content,
  );
}

export async function deletePrComment(
  api: BitbucketAPI, input: DeletePrCommentInput,
): Promise<void> {
  await api.deletePullRequestComment(
    input.workspace, input.repo_slug, input.pull_request_id, input.comment_id,
  );
}

export async function resolvePrComment(
  api: BitbucketAPI, input: ResolvePrCommentInput,
): Promise<ResolvePrCommentResult> {
  return api.resolvePullRequestComment(
    input.workspace, input.repo_slug, input.pull_request_id, input.comment_id,
  );
}

export async function unresolvePrComment(
  api: BitbucketAPI, input: UnresolvePrCommentInput,
): Promise<UnresolvePrCommentResult> {
  return api.unresolvePullRequestComment(
    input.workspace, input.repo_slug, input.pull_request_id, input.comment_id,
  );
}
