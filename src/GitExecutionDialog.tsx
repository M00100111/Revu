import {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import type {GitCommandRecord, GitCommandStatus} from '../shared/gitPage';
import {CommandStatus, GitOutput} from './GitCommandHistory';
import GitDialog, {gitErrorText} from './GitDialog';
import './GitExecutionDialog.css';

interface Preview {
  command: string;
  item?: string;
}
interface Outcome {
  item?: string;
  status: Exclude<GitCommandStatus, 'Running'>;
  error?: string;
  record?: GitCommandRecord;
}
interface Entry extends Preview {
  record?: GitCommandRecord;
  outcome?: Outcome;
}
interface Execution {
  id: string;
  title: string;
  startedAt: number;
  entries: Entry[];
  openStatus?: () => void;
  dismissPending?: () => void;
}
interface ExecutionHandle {
  id: string;
  projectIsOpen: () => boolean;
  finish: (outcomes: Outcome[], openStatus?: () => void) => void;
  fail: (error: unknown) => Outcome[];
}
interface ExecutionControls {
  start: (title: string, preview: string | Preview[], dismissPending?: () => void) => ExecutionHandle;
  visibleId?: string;
}
const ExecutionContext = createContext<ExecutionControls | null>(null);

export function useGitExecution() {
  const controls = useContext(ExecutionContext);
  if (!controls) throw new Error('Git execution controls are unavailable.');
  return controls;
}

function ExecutionDialog({execution, close}: {execution: Execution; close: () => void}) {
  return <GitDialog title={execution.title + ' output'} size="wide" onClose={close}>
    <div className="git-execution-list" aria-busy={execution.entries.some(entry => !entry.outcome)} data-panel-scroll>
      {execution.entries.map(entry => {
        const {record, outcome} = entry;
        const status = outcome?.status ?? record?.status ?? 'Waiting';
        const date = new Date(record?.startedAt ?? execution.startedAt);
        const error = outcome?.error;
        return <section className="git-execution-entry" key={entry.item ?? entry.command}>
          <header className="git-command-heading">
            <code>{record?.command ?? entry.command}</code>
            {status !== 'Waiting' && <time dateTime={date.toISOString()} title={date.toLocaleString()}>
              {date.toLocaleTimeString([], {hour12: false})}
            </time>}
            <CommandStatus status={status}/>
          </header>
          {record ? <GitOutput record={record}/> : <div className="git-command-output" data-panel-scroll>
            {error ?? (status === 'Waiting' ? 'Waiting to run…' : 'No output')}
          </div>}
          {record && error && !record.output.includes(error) && !(record.output.trim() && error.endsWith(record.output.trim())) &&
            <div className="git-execution-error" role="alert">{error}</div>}
        </section>;
      })}
    </div>
    {execution.openStatus && <footer><button className="agent-primary" onClick={() => {
      close();
      execution.openStatus?.();
    }}>Open Status</button></footer>}
  </GitDialog>;
}

export function GitExecutionProvider({children}: {children: ReactNode}) {
  const [execution, setExecution] = useState<Execution | null>(null);
  // IPC can finish between React renders. Keep the last received command result
  // available to the form deciding which commands can safely be retried.
  const current = useRef<Execution | null>(null);
  const show = useCallback((next: Execution | null) => {
    current.current = next;
    setExecution(next);
  }, []);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = window.revu.git.onCommand(record => {
      const active = current.current;
      if (!active || record.source !== 'manual' ||
          (record.executionId !== active.id && !record.joinedExecutionIds?.includes(active.id))) return;
      show({...active, entries: active.entries.map(entry => entry.item === record.executionItem ? {...entry, record} : entry)});
    });
    return () => {mounted.current = false; current.current = null; unsubscribe();};
  }, [show]);
  const start = useCallback<ExecutionControls['start']>((title, preview, dismissPending) => {
    const id = crypto.randomUUID();
    show({id, title, startedAt: Date.now(), entries: typeof preview === 'string' ? [{command: preview}] : preview, dismissPending});
    return {
      id,
      projectIsOpen: () => mounted.current,
      finish(outcomes, openStatus) {
        const active = current.current;
        if (active?.id !== id) return;
        const byItem = new Map(outcomes.map(outcome => [outcome.item, outcome]));
        show({...active, openStatus, dismissPending: undefined, entries: active.entries.map(entry => {
          const outcome = byItem.get(entry.item);
          return {...entry, outcome, record: outcome?.record ?? entry.record};
        })});
      },
      fail(error) {
        const active = current.current;
        if (active?.id !== id) return [];
        const message = gitErrorText(error);
        const entries = active.entries.map(entry => {
          const status = entry.record?.status;
          const outcome: Outcome = {item: entry.item, status: status === 'Succeeded' || status === 'Conflict' ? status : 'Failed', error: message};
          return {...entry, outcome};
        });
        show({...active, dismissPending: undefined, entries});
        return entries.map(entry => entry.outcome);
      },
    };
  }, [show]);
  const visibleId = execution?.id;
  const controls = useMemo(() => ({start, visibleId}), [start, visibleId]);
  return <ExecutionContext.Provider value={controls}>
    {children}
    {execution && <ExecutionDialog execution={execution} close={() => {
      show(null);
      // A failed Push keeps its original form available for review and retry.
      if (!execution.entries.some(entry => entry.record?.status === 'Failed')) execution.dismissPending?.();
    }}/>}
  </ExecutionContext.Provider>;
}
