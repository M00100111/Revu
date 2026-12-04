import { join, relative } from 'node:path';
import type { GitPageService } from '../server/gitPage';
import type { Workspace } from '../server/workspace';
import { projectRelativePath } from '../shared/citations';
import type { WorktreeProjectChanges } from '../shared/gitPage';
import type { GitWorktreeAction } from '../shared/gitWorktrees';

/** Keep the manager attached to the repository while its originating File project closes or moves. */
export class WorktreeProjects {
  constructor(readonly mainRoot:string, private currentRoot:string|null,
    private readonly git:GitPageService, private readonly workspace:Workspace,
    private readonly closeProject:(id:string)=>Promise<void>,
    private readonly persist:()=>Promise<void>) {}

  get historyRoot(){return this.currentRoot??this.mainRoot;}

  async list(currentRoot=this.currentRoot) {
    const entries=await this.git.worktrees(this.mainRoot);
    return entries.map(entry=>({...entry,current:!!currentRoot && relative(entry.path,currentRoot)===''}));
  }

  async open(path:string) {
    const tree=(await this.list()).find(entry=>relative(entry.path,path)==='');
    if(!tree || tree.bare || !tree.accessible)throw new Error('This worktree is unavailable.');
    return this.workspace.add(tree.path);
  }

  async execute(action:GitWorktreeAction):Promise<WorktreeProjectChanges> {
    const result:WorktreeProjectChanges={closed:[],restored:[]};
    const closed:{id:string;subpath:string}[]=[];
    let succeeded=false;
    try {
      await this.git.worktreeAction(this.mainRoot,action,async()=>{
        if(action.type!=='remove' && action.type!=='move')return;
        for(const project of [...this.workspace.projects.values()]){
          const subpath=projectRelativePath(action.path,project.root);
          if(subpath===undefined)continue;
          await this.closeProject(project.id);
          closed.push({id:project.id,subpath});
          result.closed.push(project.id);
        }
      },this.historyRoot);
      succeeded=true;
      if((action.type==='move'||action.type==='remove') && this.currentRoot && relative(action.path,this.currentRoot)==='')
        this.currentRoot=action.type==='move'?action.destination:null;
    } catch(error) {
      result.error=error instanceof Error?error.message:String(error);
    }
    if(action.type==='move'){
      const base=succeeded?action.destination:action.path;
      for(const {id,subpath} of closed){
        const root=join(base,subpath);
        try {
          result.restored.push({previousId:id,project:await this.workspace.add(root)});
        } catch(error) {
          result.error=[result.error,`Could not reopen ${root}: ${error instanceof Error?error.message:String(error)}`]
            .filter(Boolean).join('\n');
        }
      }
    }
    if(closed.length){
      result.mainRoot=this.mainRoot;
      await this.persist();
    }
    return result;
  }
}
