import type {CommentInput, CommentTarget, DiffSide, ReviewComment, ReviewThread} from '../shared/githubChanges';
import {checkSha, RequestError} from './githubApi';
import {type Connection, next, type Pull, variables} from './githubChanges';
import type {GraphQL} from './githubPullRequests';

type Post = (path: string, body: Record<string, string | number>) => Promise<Response>;
interface CommentNode {
  id: string;
  author: {login: string; avatarUrl: string} | null;
  authorAssociation: string;
  body: string;
  bodyText: string;
  createdAt: string;
  url: string;
  state: string;
  originalCommit: {oid: string} | null;
  viewerCanUpdate: boolean;
  viewerCanDelete: boolean;
}
interface ThreadNode {
  id: string;
  path: string;
  isResolved: boolean;
  isOutdated: boolean;
  diffSide: DiffSide;
  startDiffSide: DiffSide | null;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  originalStartLine: number | null;
  subjectType: string;
  viewerCanReply: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  comments: Connection<CommentNode>;
}

const commentFields = `
  pageInfo { hasNextPage endCursor }
  nodes {
    id author { login avatarUrl(size: 40) } authorAssociation createdAt body bodyText url state
    viewerCanUpdate viewerCanDelete originalCommit { oid }
  }`;

function comment(node: CommentNode): ReviewComment {
  const avatar = node.author?.avatarUrl;
  return {
    id: node.id, author: node.author?.login || 'ghost',
    avatar: avatar?.startsWith('https://avatars.githubusercontent.com/') ? avatar : undefined,
    association: node.authorAssociation, date: node.createdAt, body: node.body,
    pending: node.state === 'PENDING', canEdit: node.viewerCanUpdate, canDelete: node.viewerCanDelete
  };
}

// A second connection is only needed for threads with more than the initial batch of replies.
async function comments(graphql: GraphQL, thread: ThreadNode) {
  const items = thread.comments.nodes.map(comment);
  let after = next(thread.comments);
  while (after) {
    const data = await graphql<{node: {comments: Connection<CommentNode>}}>(`query ThreadComments($id: ID!, $after: String!) {
      node(id: $id) {
        ... on PullRequestReviewThread { comments(first: 100, after: $after) { ${commentFields} } }
      }
    }`, {id: thread.id, after});
    const page = data.node.comments;
    items.push(...page.nodes.map(comment));
    after = next(page, after);
  }
  return items;
}

export async function getPullThreads(graphql: GraphQL, repo: string, number: number): Promise<ReviewThread[]> {
  const args = variables(repo, number);
  const threads: ReviewThread[] = [];
  let after: string | undefined;
  do {
    const {repository} = await graphql<Pull<{reviewThreads: Connection<ThreadNode>}>>(`query PullThreads(
      $owner: String!, $name: String!, $number: Int!, $after: String
    ) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          reviewThreads(first: 100, after: $after) {
            nodes {
              id path isResolved isOutdated diffSide startDiffSide line startLine originalLine originalStartLine subjectType
              viewerCanReply viewerCanResolve viewerCanUnresolve
              comments(first: 10) { ${commentFields} }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    }`, {...args, ...(after ? {after} : {})});
    const page = repository.pullRequest.reviewThreads;
    for (const thread of page.nodes) {
      const first = thread.comments.nodes[0];
      if (!first) continue;
      const all = await comments(graphql, thread);
      threads.push({
        id: thread.id, path: thread.path, resolved: thread.isResolved, outdated: thread.isOutdated,
        originalSha: first.originalCommit?.oid, side: thread.diffSide, startSide: thread.startDiffSide ?? undefined,
        line: thread.line ?? undefined, startLine: thread.startLine ?? undefined,
        originalLine: thread.originalLine ?? undefined, originalStartLine: thread.originalStartLine ?? undefined,
        fileLevel: thread.subjectType === 'FILE', canResolve: thread.viewerCanResolve,
        canUnresolve: thread.viewerCanUnresolve, canReply: thread.viewerCanReply,
        comments: all, author: all[0].author, avatar: all[0].avatar, date: first.createdAt, body: first.bodyText,
        url: first.url?.startsWith('https://github.com/') ? first.url : 'https://github.com/' + repo + '/pull/' + number + '/files'
      });
    }
    after = next(page, after);
  } while (after);
  return threads;
}

function validateTarget(target: CommentTarget) {
  const {path, line, side, startLine, startSide} = target;
  if (!path || typeof path !== 'string' || path.includes('\0')) throw new Error('Invalid path.');
  const valid = (n?: number, s?: DiffSide) => n !== undefined && Number.isSafeInteger(n) && n > 0 &&
    n <= 2147483647 && (s === 'LEFT' || s === 'RIGHT');
  if (line === undefined && !side && startLine === undefined && !startSide) return;
  if (!valid(line, side) || ((startLine !== undefined || startSide !== undefined) &&
      (!valid(startLine, startSide) || (side === startSide && startLine! >= line!)))) {
    throw new Error('Invalid comment location.');
  }
}

interface PullTarget {
  id: string;
  headRefOid: string;
  reviews: {nodes: {id: string; commit: {oid: string} | null}[]};
}
interface Subject {
  pullRequest: {id: string};
  viewerCanDelete?: boolean;
  viewerCanUpdate?: boolean;
  viewerCanReply?: boolean;
  viewerCanResolve?: boolean;
  viewerCanUnresolve?: boolean;
  comments?: {nodes: {fullDatabaseId: string | number | null}[]};
}

// A renderer-supplied global node ID must belong to this PR. Confirm the head, the
// active user's pending review and operation-specific permissions before any write.
async function checkTarget(graphql: GraphQL, repo: string, number: number, login: string, input: CommentInput) {
  const id = input.kind === 'edit' || input.kind === 'delete' ? input.commentId :
    input.kind === 'new' ? undefined : input.threadId;
  if (input.kind !== 'new' && (!id || typeof id !== 'string')) throw new Error('Invalid comment.');
  const subject = input.kind === 'new' ? '' : `node(id: $id) {
    ... on PullRequestReviewComment { pullRequest { id } viewerCanUpdate viewerCanDelete }
    ... on PullRequestReviewThread {
      pullRequest { id } viewerCanReply viewerCanResolve viewerCanUnresolve comments(first: 1) { nodes { fullDatabaseId } }
    }
  }`;
  const {repository, node} = await graphql<Pull<PullTarget> & {node?: Subject}>(`query CommentTarget(
    $owner: String!, $name: String!, $number: Int!, $login: String!${id ? ', $id: ID!' : ''}
  ) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        id headRefOid
        reviews(author: $login, states: [PENDING], first: 1) { nodes { id commit { oid } } }
      }
    }
    ${subject}
  }`, {...variables(repo, number), login, ...(id ? {id} : {})});
  const pull = repository.pullRequest;
  const draft = pull.reviews.nodes[0];
  const pending = draft?.id;
  if (!pull.id || pull.headRefOid !== input.headSha || (id && node?.pullRequest?.id !== pull.id) ||
      ('mode' in input && (input.mode === 'pending' ? !pending || pending !== input.pendingId : !!pending))) {
    throw new RequestError('offline', 'The pull request or pending review changed. Refresh and try again.');
  }
  if (input.kind === 'new' && pending && (draft.commit?.oid ?? input.headSha) !== (input.commitSha ?? input.headSha)) {
    throw new RequestError('offline', 'Your pending review is for another commit. Finish it before commenting here.');
  }
  const allowed = input.kind === 'edit' ? node?.viewerCanUpdate :
    input.kind === 'delete' ? node?.viewerCanDelete :
    input.kind === 'reply' ? node?.viewerCanReply :
    input.kind === 'resolve' ? (input.resolved ? node?.viewerCanResolve : node?.viewerCanUnresolve) : true;
  if (!allowed) throw new RequestError('inaccessible', 'GitHub does not allow this action.');
  return {pullId: pull.id, pending, rootId: node?.comments?.nodes[0]?.fullDatabaseId};
}

type Create = Extract<CommentInput, {kind: 'new' | 'reply'}>;

async function singleComment(post: Post, number: number, input: Create, rootId?: string | number | null) {
  let path = '/pulls/' + number + '/comments';
  const data: Record<string, string | number> = {body: input.body};
  if (input.kind === 'reply') {
    if (!/^[1-9]\d*$/.test(String(rootId)) || (typeof rootId === 'number' && !Number.isSafeInteger(rootId))) {
      throw new RequestError('offline', 'GitHub did not return a comment to reply to.');
    }
    path += '/' + rootId + '/replies';
  } else {
    const {line, side, startLine, startSide} = input.target;
    data.commit_id = input.commitSha ?? input.headSha;
    data.path = input.target.path;
    if (!line || !side) data.subject_type = 'file';
    else {
      data.side = side;
      data.line = line;
      if (startLine && startSide) {
        data.start_line = startLine;
        data.start_side = startSide;
      }
    }
  }
  const response = await post(path, data);
  return (await response.json())?.id;
}

function coordinates(target: CommentTarget) {
  const {path, line, side, startLine, startSide} = target;
  return {path, ...(line && side ? {line, side} : {}), ...(startLine && startSide ? {startLine, startSide} : {})};
}

const region = 'path: $path, line: $line, side: $side, startLine: $startLine, startSide: $startSide';
const regionArgs = '$path: String!, $line: Int, $side: DiffSide, $startLine: Int, $startSide: DiffSide';

async function pendingComment(graphql: GraphQL, input: Create, pullId: string, reviewId?: string) {
  const {body} = input;
  if (!reviewId) {
    // A line thread can start a draft atomically. GitHub's draft thread input has
    // no subjectType or reply field, so file comments and replies need its ID first.
    const line = input.kind === 'new' && input.target.line ? input.target : undefined;
    const sha = input.kind === 'new' ? input.commitSha ?? input.headSha : input.headSha;
    const {result} = await graphql<{result: {pullRequestReview: {id: string; state: string}}}>(`mutation StartReview(
      $id: ID!, $sha: GitObjectID!${line ? ', $body: String!, ' + regionArgs : ''}
    ) {
      result: addPullRequestReview(input: {
        pullRequestId: $id, commitOID: $sha${line ? ', threads: [{body: $body, ' + region + '}]' : ''}
      }) { pullRequestReview { id state } }
    }`, {id: pullId, sha, ...(line ? {body, ...coordinates(line)} : {})});
    const review = result.pullRequestReview;
    if (!review?.id || review.state !== 'PENDING') throw new Error('Pending review was not created.');
    if (line) return review.id;
    reviewId = review.id;
  }
  if (input.kind === 'reply') {
    const {result} = await graphql<{result: {comment: {id: string}}}>(`mutation DraftReply(
      $id: ID!, $reviewId: ID!, $body: String!
    ) {
      result: addPullRequestReviewThreadReply(input: {
        pullRequestReviewThreadId: $id, pullRequestReviewId: $reviewId, body: $body
      }) { comment { id } }
    }`, {id: input.threadId, reviewId, body});
    return result.comment?.id;
  }
  const {result} = await graphql<{result: {thread: {id: string}}}>(`mutation DraftThread(
    $reviewId: ID!, $body: String!, ${regionArgs}
  ) {
    result: addPullRequestReviewThread(input: {
      pullRequestReviewId: $reviewId, body: $body, subjectType: ${input.target.line ? 'LINE' : 'FILE'}, ${region}
    }) { thread { id } }
  }`, {reviewId, body, ...coordinates(input.target)});
  return result.thread?.id;
}

export async function postComment(graphql: GraphQL, post: Post, repo: string, number: number,
  login: string | undefined, input: CommentInput) {
  if (!login || !['new', 'reply', 'edit', 'delete', 'resolve'].includes(input?.kind)) throw new Error('Invalid action.');
  checkSha(input.headSha);
  if (input.kind === 'new') {
    validateTarget(input.target);
    if (input.commitSha !== undefined) checkSha(input.commitSha);
  }
  if (input.kind === 'new' || input.kind === 'reply') {
    if (!['single', 'start', 'pending'].includes(input.mode)) throw new Error('Invalid mode.');
  }
  if (input.kind === 'resolve' && typeof input.resolved !== 'boolean') throw new Error('Invalid resolution.');
  if (input.kind !== 'resolve' && input.kind !== 'delete' && (typeof input.body !== 'string' || !input.body.trim())) {
    throw new RequestError('offline', 'Enter a comment.');
  }
  const {pullId, pending, rootId} = await checkTarget(graphql, repo, number, login, input);
  let success: boolean;
  switch (input.kind) {
    case 'new':
    case 'reply':
      success = !!(input.mode === 'single' ? await singleComment(post, number, input, rootId)
        : await pendingComment(graphql, input, pullId, pending));
      break;
    case 'edit': {
      const {result} = await graphql<{result: {pullRequestReviewComment: {id: string}}}>(`mutation EditComment($id: ID!, $body: String!) {
        result: updatePullRequestReviewComment(input: {pullRequestReviewCommentId: $id, body: $body}) {
          pullRequestReviewComment { id }
        }
      }`, {id: input.commentId, body: input.body});
      success = result.pullRequestReviewComment?.id === input.commentId;
      break;
    }
    case 'delete': {
      const {result} = await graphql<{result: {clientMutationId: string}}>(`mutation DeleteComment($id: ID!, $clientId: String!) {
        result: deletePullRequestReviewComment(input: {id: $id, clientMutationId: $clientId}) { clientMutationId }
      }`, {id: input.commentId, clientId: input.commentId});
      success = result.clientMutationId === input.commentId;
      break;
    }
    case 'resolve': {
      const mutation = input.resolved ? 'resolveReviewThread' : 'unresolveReviewThread';
      const {result} = await graphql<{result: {thread: {id: string; isResolved: boolean}}}>(`mutation ResolveThread($id: ID!) {
        result: ${mutation}(input: {threadId: $id}) { thread { id isResolved } }
      }`, {id: input.threadId});
      success = result.thread?.id === input.threadId && result.thread.isResolved === input.resolved;
      break;
    }
  }
  if (!success) throw new RequestError('offline', 'Could not confirm this change. Refresh before trying again.');
  return true;
}
