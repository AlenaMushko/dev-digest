import { toReviewPayload } from '@devdigest/reviewer-core';
import type {
  CiFailOn,
  CiPostAs,
  CiPublishStatus,
  CiVerdict,
  GitHubClient,
  GitHubReviewPayload,
  RepoRef,
  Review,
  UnifiedDiff,
  Verdict,
} from '@devdigest/shared';

export interface PublishResult {
  publish_status: CiPublishStatus;
  publish_error: string | null;
  review_event: Verdict | null;
  review_event_fallback: boolean;
}

const EVENT: Record<GitHubReviewPayload['event'], Verdict> = {
  APPROVE: 'approve',
  REQUEST_CHANGES: 'request_changes',
  COMMENT: 'comment',
};
const verdictLine = (v: CiVerdict) => `DevDigest verdict: ${v === 'pass' ? 'PASS' : 'FAIL'}`;

const statusOf = (e: unknown): number | null => {
  const s = (e as { status?: unknown })?.status;
  return typeof s === 'number' ? s : null;
};
const messagesOf = (e: unknown): string[] => {
  const data = (e as { response?: { data?: { errors?: unknown; message?: unknown } } })?.response?.data;
  const errs = Array.isArray(data?.errors)
    ? data.errors.map((x) => (typeof x === 'string' ? x : (x as { message?: unknown })?.message))
    : [];
  return [...errs, data?.message].filter((m): m is string => typeof m === 'string');
};
const describe = (e: unknown, mask: (s: string) => string): string => {
  const status = statusOf(e);
  const msg = e instanceof Error ? e.message : String(e);
  return mask(`${status ?? 'network'}: ${msg}`).slice(0, 500);
};

/**
 * R7 publish policy. Independent of execution: a failure here only sets `publish_status` /
 * `publish_error`. The only fallback is the classified "native event unavailable" 422 (exact
 * allowlist match, APPROVE / REQUEST_CHANGES only); everything else is `failed`, no re-post.
 */
export async function publish(input: {
  github: GitHubClient;
  repo: RepoRef;
  prNumber: number;
  headSha: string;
  postAs: CiPostAs;
  failOn: CiFailOn;
  review: Review;
  diff: UnifiedDiff;
  verdict: CiVerdict;
  allowlist: readonly string[];
  mask: (s: string) => string;
}): Promise<PublishResult> {
  const { github, repo, mask } = input;
  if (input.postAs === 'none') {
    return { publish_status: 'not_posted', publish_error: null, review_event: null, review_event_fallback: false };
  }
  const payload = toReviewPayload(input.review, { failOn: input.failOn, diff: input.diff });
  const body = mask(payload.body);
  if (input.postAs === 'pr_comment') {
    try {
      await github.createIssueComment(repo, input.prNumber, `${verdictLine(input.verdict)}\n\n${body}`);
      return { publish_status: 'posted', publish_error: null, review_event: EVENT[payload.event], review_event_fallback: false };
    } catch (e) {
      return { publish_status: 'failed', publish_error: describe(e, mask), review_event: null, review_event_fallback: false };
    }
  }
  const native: GitHubReviewPayload = {
    ...payload,
    body,
    comments: payload.comments?.map((c) => ({ ...c, body: mask(c.body) })),
    commit_id: input.headSha,
  };
  try {
    await github.postReview(repo, input.prNumber, native);
    return { publish_status: 'posted', publish_error: null, review_event: EVENT[native.event], review_event_fallback: false };
  } catch (e) {
    const nativeEvent = native.event === 'APPROVE' || native.event === 'REQUEST_CHANGES';
    const classified =
      statusOf(e) === 422 && nativeEvent && messagesOf(e).some((m) => input.allowlist.includes(m));
    if (!classified) {
      return { publish_status: 'failed', publish_error: describe(e, mask), review_event: null, review_event_fallback: false };
    }
    const reason = messagesOf(e).find((m) => input.allowlist.includes(m)) ?? '';
    try {
      await github.postReview(repo, input.prNumber, {
        body: mask(`${verdictLine(input.verdict)} (native review event unavailable: ${reason})\n\n${payload.body}`),
        event: 'COMMENT',
        commit_id: input.headSha,
      });
      return { publish_status: 'fallback_comment', publish_error: null, review_event: 'comment', review_event_fallback: true };
    } catch (e2) {
      return { publish_status: 'failed', publish_error: describe(e2, mask), review_event: null, review_event_fallback: false };
    }
  }
}
