'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const {randomUUID}=require('node:crypto')
const DEFAULT_JAVA_PROVIDER=process.platform==='win32'&&process.arch==='x64'?'temurin21':'temurin'
const {toMemoryMiB}=require('./ram-input.js')

function limits(total=os.totalmem()){
    const minMemoryMiB=2048
    const maxMemoryMiB=Math.max(minMemoryMiB,Math.min(32768,Math.floor((total/1048576-1536)/256)*256))
    return {minMemoryMiB,maxMemoryMiB}
}
function createRuntimePrefs(dir,{total=os.totalmem()}={}){
    const file=path.join(dir,'lunar-runtime.json'), lim=limits(total)
    const validProvider=p=>['temurin','graalvm','temurin21','graalvm21'].includes(p)
    const defaults=()=>({...lim,memoryMiB:Math.min(6144,Math.max(2048,Math.floor(total/1024**3/2)*1024),Math.floor(lim.maxMemoryMiB/1024)*1024),javaPath:'',javaProvider:DEFAULT_JAVA_PROVIDER})
    const valid=n=>Number.isInteger(n)&&n>=lim.minMemoryMiB&&n<=lim.maxMemoryMiB
    async function read(){
        const d=defaults()
        try{const stat=await fs.lstat(file); if(!stat.isFile()||stat.size>16384)return d
            const p=JSON.parse(await fs.readFile(file,'utf8'))
            return {...d,memoryMiB:valid(p.memoryMiB)?p.memoryMiB:d.memoryMiB,javaPath:typeof p.javaPath==='string'&&path.isAbsolute(p.javaPath)?p.javaPath:'',
                javaProvider:validProvider(p.javaProvider)?p.javaProvider:DEFAULT_JAVA_PROVIDER}
        }catch{return d}
    }
    async function save(patch){
        const next={...await read(),...patch}
        if(Object.hasOwn(patch,'memoryMiB'))next.memoryMiB=toMemoryMiB(patch.memoryMiB,lim)
        if(!valid(next.memoryMiB))throw new Error('A memória precisa estar entre '+lim.minMemoryMiB+' e '+lim.maxMemoryMiB+' MiB.')
        if(!validProvider(next.javaProvider))throw new Error('Distribuição de Java desconhecida.')
        if(next.javaPath){
            if(typeof next.javaPath!=='string'||!path.isAbsolute(next.javaPath)||!/^javaw?(?:\.exe)?$/i.test(path.basename(next.javaPath)))throw new Error('Selecione o executável Java.')
            const s=await fs.stat(next.javaPath); if(!s.isFile())throw new Error('Executável Java inválido.')
        }
        await fs.mkdir(dir,{recursive:true})
        const tmp=file+'.'+randomUUID()+'.tmp'
        try{await fs.writeFile(tmp,JSON.stringify({memoryMiB:next.memoryMiB,javaPath:next.javaPath,javaProvider:next.javaProvider}),{flag:'wx',mode:0o600});await fs.rename(tmp,file)}
        finally{await fs.rm(tmp,{force:true}).catch(()=>{})}
        return next
    }
    return {read,save}
}
module.exports={createRuntimePrefs,limits,DEFAULT_JAVA_PROVIDER}
