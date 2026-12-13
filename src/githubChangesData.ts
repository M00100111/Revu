import type {ChangeFiles, ChangeResult, FileComparison, GitHubChangesApi, PendingReview, PullFiles,
  ReviewInput, ReviewThread, ViewedState} from '../shared/githubChanges';

type Failure = Extract<ChangeResult<never>, {error: string}>;
export interface ChangeNotice {
  message: string;
  accessDenied?: boolean;
}

export function describe(result: Failure, fallback = 'Unable to load changes for this range. Try refreshing.'): ChangeNotice {
  if (result.error === 'limited') return {message: 'GitHub rate limit reached. Try again later.'};
  if (result.error === 'truncated') return {message: 'GitHub returned incomplete results. Open on GitHub to see more.'};
  return {message: result.message || fallback, accessDenied: result.error === 'inaccessible' && !result.reason};
}

async function request<T>(call: () => Promise<ChangeResult<T>>): Promise<ChangeResult<T>> {
  try {
    return await call();
  } catch {
    return {error: 'offline'};
  }
}

export function comparisonKey(range?: FileComparison) {
  if (!range) return 'all';
  return range.kind === 'commit' ? range.sha : range.base + '...' + range.head;
}

// Scoped to one PR in the active user's in-memory session. Immutable comparisons are keyed by SHA.
export class ChangesData {
  private version = 0;
  private generation = 0;
  private reviewVersion = 0;
  private listeners = new Set<() => void>();
  private comparisons = new Map<string, ChangeFiles>();
  private loading = new Map<string, Promise<ChangeResult<ChangeFiles>>>();
  private written = new Set<string>();
  readonly busyPaths = new Set<string>();
  all?: PullFiles;
  threads?: ReviewThread[];
  pending?: PendingReview | null;
  filesError?: ChangeNotice;
  threadsError?: ChangeNotice;
  pendingError?: ChangeNotice;
  viewedError?: ChangeNotice;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.version;
  private notify() {
    this.version++;
    this.listeners.forEach(listener => listener());
  }

  async refresh(api: GitHubChangesApi, repo: string, number: number) {
    const generation = ++this.generation;
    const reviewVersion = this.reviewVersion;
    this.written.clear();
    this.filesError = this.threadsError = this.pendingError = this.viewedError = undefined;
    this.notify();
    await Promise.all([
      request(() => api.pullFiles(repo, number)).then(result => {
        if (generation !== this.generation) return;
        if ('data' in result) {
          const all = result.data;
          // Refresh can finish after the user's click. Retain writes made since this read began.
          if (this.all?.headSha === all.headSha && (this.busyPaths.size || this.written.size)) {
            const current = new Map(this.all.files.map(file => [file.path, file.viewed]));
            for (const file of all.files) {
              if (this.busyPaths.has(file.path) || this.written.has(file.path)) file.viewed = current.get(file.path);
            }
          }
          this.all = all;
        } else {
          if (result.error === 'inaccessible') this.all = undefined;
          this.filesError = describe(result, 'Unable to load changed files. Try refreshing.');
        }
        this.notify();
      }),
      request(() => api.pullThreads(repo, number)).then(result => {
        if (generation !== this.generation) return;
        if ('data' in result) this.threads = result.data;
        else {
          if (result.error === 'inaccessible') this.threads = undefined;
          this.threadsError = describe(result, 'Unable to load conversations. Try refreshing.');
        }
        this.notify();
      }),
      request(() => api.pendingReview(repo, number)).then(result => {
        if (generation !== this.generation || reviewVersion !== this.reviewVersion) return;
        if ('data' in result) this.pending = result.data;
        else {
          this.pending = undefined;
          this.pendingError = describe(result, 'Unable to check for a pending review. Try refreshing.');
        }
        this.notify();
      })
    ]);
  }

  cached(range: FileComparison) {
    return this.comparisons.get(comparisonKey(range));
  }

  compare(api: GitHubChangesApi, repo: string, range: FileComparison) {
    const key = comparisonKey(range);
    const cached = this.cached(range);
    if (cached) return Promise.resolve<ChangeResult<ChangeFiles>>({data: cached});
    const running = this.loading.get(key);
    if (running) return running;
    const task = request(() => api.changedFiles(repo, range)).then(result => {
      this.loading.delete(key);
      if ('data' in result) {
        if (this.comparisons.size >= 10) this.comparisons.delete(this.comparisons.keys().next().value!);
        this.comparisons.set(key, result.data);
        this.notify();
      }
      return result;
    });
    this.loading.set(key, task);
    return task;
  }

  async toggleViewed(api: GitHubChangesApi, repo: string, path: string) {
    const all = this.all;
    const before = all?.files.find(file => file.path === path)?.viewed;
    if (!all || !before || this.busyPaths.has(path)) return;
    const update = (viewed: ViewedState) => {
      if (this.all?.headSha !== all.headSha) return;
      this.all = {...this.all, files: this.all.files.map(file => file.path === path ? {...file, viewed} : file)};
    };
    this.viewedError = undefined;
    this.busyPaths.add(path);
    const mark = before !== 'VIEWED';
    update(mark ? 'VIEWED' : 'UNVIEWED');
    this.notify();
    const result = await request(() => api.setFileViewed(repo, all.pullId, path, mark));
    this.busyPaths.delete(path);
    if ('error' in result) {
      update(before);
      this.viewedError = describe(result, 'Unable to update viewed status. Try again.');
    } else this.written.add(path);
    this.notify();
  }

  async submit(api: GitHubChangesApi, repo: string, number: number, input: ReviewInput) {
    const result = await request(() => api.submitReview(repo, number, input));
    if ('error' in result) return describe(result, 'Unable to submit review. Refresh and try again.');
    ++this.reviewVersion;
    this.pending = null;
    this.pendingError = undefined;
    this.notify();
  }
}
