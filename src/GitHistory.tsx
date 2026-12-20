import {useCallback, useEffect, useRef, useState} from 'react';
import type {GitBranches} from '../shared/gitBranches';
import {commitActionLabels} from '../shared/gitCommitActions';
import type {GitCommitChanges as ChangeList, GitCommitFilePreview} from '../shared/gitCommitPreview';
import type {GitGraphCommit} from '../shared/gitGraph';
import {formatGitCommand} from '../shared/gitPage';
import type {GitIntegrationDialogAction, GitIntegrationResult} from '../shared/gitIntegration';
import {showContextMenu, type RevuContextMenuItem} from './ContextMenu';
import GitCommitActionDialog from './GitCommitActionDialog';
import GitCommitChanges from './GitCommitChanges';
import {gitErrorText} from './GitDialog';
import GitHistoryGraph from './GitHistoryGraph';
import './GitHistory.css';

type CommitAction = 'checkout' | 'reset' | 'revert' | 'cherry-pick';
type MenuAction = CommitAction | 'worktree' | 'merge' | 'rebase' | 'short' | 'full';
function commitMenu({sha, parents}: GitGraphCommit): RevuContextMenuItem<MenuAction>[] {
  const mainline = parents.length > 1 ? ['-m','1'] : [];
  return [
    {id:'checkout', label:commitActionLabels.checkout, title:formatGitCommand(['checkout','-b','<new branch name>',sha])},
    {id:'worktree', label:'Worktree from this commit', title:formatGitCommand(['worktree','add','--detach','<directory>',sha])},
    {id:'reset', label:commitActionLabels.reset, title:formatGitCommand(['reset','--soft',sha])},
    {id:'revert', label:commitActionLabels.revert, title:formatGitCommand(['revert','-n',...mainline,sha])},
    {id:'cherry-pick', label:commitActionLabels['cherry-pick'], title:formatGitCommand(['cherry-pick','-n',...mainline,sha])},
    {id:'merge', label:commitActionLabels.merge, title:formatGitCommand(['merge',sha])},
    {id:'rebase', label:commitActionLabels.rebase, title:formatGitCommand(['rebase',sha])},
    {id:'short', label:'Copy short SHA', separatorBefore:true},
    {id:'full', label:'Copy full SHA'},
  ];
}

interface HistoryProps {
  root: string;
  projectId: string;
  selectedSha: string | null;
  refreshKey: number;
  branches?: GitBranches;
  onSelect: (sha: string | null) => void;
  onWorktree: (commit: Pick<GitGraphCommit,'sha'|'shortSha'>) => void;
  onIntegration: (action: GitIntegrationDialogAction) => void;
  onResult: (result: GitIntegrationResult) => void;
  onOpenPreview: (file: GitCommitFilePreview) => void;
  notify: (level:'info'|'warning'|'error', message:string) => void;
}

export default function GitHistory({projectId, root, selectedSha, refreshKey, branches, onSelect, onWorktree, onIntegration, onResult, onOpenPreview, notify}: HistoryProps) {
  const [selected, setSelected] = useState<GitGraphCommit | null>(null);
  const [dialog, setDialog] = useState<{type:CommitAction; sha:string; parents:ChangeList['parents']; branches:GitBranches} | null>(null);
  const menuId = useRef(0);
  useEffect(() => () => {menuId.current++;}, []);
  const select = useCallback((commit:GitGraphCommit | null) => {
    setSelected(commit);
    onSelect(commit?.sha ?? null);
  }, [onSelect]);

  async function openMenu(event: React.MouseEvent, commit: GitGraphCommit) {
    const request = ++menuId.current;
    const action = await showContextMenu(event, commitMenu(commit), commit.shortSha);
    if (!action || request !== menuId.current) return;
    try {
      if (action === 'short' || action === 'full') {
        if (!await window.revu.copyText(action === 'short' ? commit.shortSha : commit.sha))
          throw new Error('Could not copy the commit SHA.');
      } else if (action === 'worktree') {
        onWorktree({sha:commit.sha, shortSha:commit.shortSha});
      } else if (action === 'merge' || action === 'rebase') {
        onIntegration({type:action, target:commit.sha, targetKind:'commit'});
      } else {
        const needsParents = (action === 'revert' || action === 'cherry-pick') && commit.parents.length > 1;
        const [details, snapshot] = await Promise.all([
          needsParents ? window.revu.git.commitChanges(projectId, commit.sha, 1) : null,
          branches ?? window.revu.git.branches(projectId),
        ]);
        if (request === menuId.current) setDialog({type:action, sha:commit.sha, parents:details?.parents ?? [], branches:snapshot});
      }
    } catch (error) {
      if (request === menuId.current) notify('error', gitErrorText(error));
    }
  }

  return <div className="git-commit-history" aria-label="Commit history">
    <GitHistoryGraph key={root} root={root} projectId={projectId} selectedSha={selectedSha} refreshKey={refreshKey}
      onSelect={select} onContextMenu={openMenu}/>
    {selected && <GitCommitChanges key={selected.sha} projectId={projectId} sha={selected.sha} onOpenPreview={onOpenPreview}/>}
    {dialog && <GitCommitActionDialog {...dialog} projectId={projectId}
      onClose={() => setDialog(null)} onResult={onResult} notify={notify}/>}
  </div>;
}
