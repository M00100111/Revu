import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

export async function runInPiNode(testUrl:string,timeout:number){
  const pinned=resolve('.pi-runtime/node/node.exe');
  if(process.platform!=='win32'||!existsSync(pinned)||resolve(process.execPath).toLowerCase()===pinned.toLowerCase())return false;
  const env={...process.env};delete env.NODE_TEST_CONTEXT;
  try{await promisify(execFile)(pinned,['--import','tsx','--test',fileURLToPath(testUrl)],{env,windowsHide:true,timeout});}
  catch(error){
    const child=error as {message:string;stdout?:string;stderr?:string};
    throw new Error([child.message,child.stdout,child.stderr].filter(Boolean).join('\n'),{cause:error});
  }
  return true;
}
