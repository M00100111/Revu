import { build } from 'vite';
import { getApiProviders } from '@earendil-works/pi-ai/compat';
import { existsSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';

async function bundle(entry,file,emptyOutDir){
  await build({configFile:false,logLevel:'info',define:{__PI_CHAT_APIS__:JSON.stringify(getApiProviders().map(item=>item.api))},
    build:{ssr:entry,target:'node22',outDir:'dist-electron',
    emptyOutDir,minify:false,rollupOptions:{external:['electron'],output:{format:'cjs',entryFileNames:file}}}});
}
await bundle('electron/main.ts','main.cjs',true);
await bundle('electron/preload.ts','preload.cjs',false);

// A local Electron build can reuse an already prepared Pi installation.
if(existsSync('.pi-runtime/app/bundle/cli.js')){
  const target='.pi-runtime/app/revu-cite.mjs';
  const source=await readFile(new URL('./pi-cite-runtime.mjs',import.meta.url));
  if(!existsSync(target)||!source.equals(await readFile(target))){
    const temporary=target+'.'+process.pid+'.tmp';
    try{await writeFile(temporary,source);await rename(temporary,target);}
    finally{await rm(temporary,{force:true});}
  }
}
