import type {GitCommandRecord} from './gitPage';

/** Records are ordered newest first. Each source has its own retention allowance. */
export function limitGitCommandHistory(records: GitCommandRecord[], limit: number) {
  const counts = {manual: 0, auto: 0};
  return records.filter(record => ++counts[record.source] <= limit);
}
