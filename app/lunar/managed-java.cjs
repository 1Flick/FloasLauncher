'use strict'

const fs=require('node:fs/promises'),{createReadStream,createWriteStream}=require('node:fs')
const path=require('node:path'),{createHash,randomUUID}=require('node:crypto')
const {Transform,Readable}=require('node:stream'),{pipeline}=require('node:stream/promises')
const yauzl=require('yauzl')

function javaEnv(){
    const env={...process.env}
    for(const k of Object.keys(env))if(['_JAVA_OPTIONS','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','CLASSPATH','JDK_ALTERNATE_VM'].includes(k.toUpperCase()))delete env[k]
    return env
}
function makeManagedJava({pin,managed,label,code,maxEntries,verifyJava}) {
    const allowed=new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'])
    const err=(message,reason=code+'_INVALID')=>Object.assign(Error(message),{code:reason,publicMessage:message})
    const invalid=()=>err('O Java '+label+' não passou na verificação de integridade.')
    const absent=()=>err(label+' não está instalado ou está incompleto. Conecte-se para prepará-lo.',code+'_CACHE_MISS')
    const javaPath=root=>path.join(root,managed,'bin','java.exe')
    function safeURL(raw) {
        const u=new URL(raw)
        if(u.protocol!=='https:'||!allowed.has(u.hostname)||u.username||u.password||u.port||u.hash)throw invalid()
        return u
    }
    function safePath(name) {
        if(!name||name.length>300||name.split('/').some(s=>!s||s==='.'||s==='..'||/[. ]$/.test(s)||/[\x00-\x1f<>:"|?*\\]/.test(s)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s)))throw invalid()
        return name
    }
    function bound(limit,onData) {
        let bytes=0
        return new Transform({transform(b,_,cb){bytes+=b.length;if(bytes>limit)return cb(invalid());onData?.(b);cb(null,b)},flush(cb){cb(bytes===limit?null:invalid())}})
    }
    async function download(file,signal,fetchImpl,onProgress) {
        let url=safeURL(pin.url)
        signal=AbortSignal.any([signal,AbortSignal.timeout(10*60*1000)])
        for(let i=0;i<=5;i++) {
            signal.throwIfAborted()
            const res=await fetchImpl(url.href,{signal,redirect:'manual',credentials:'omit',headers:{'Accept-Encoding':'identity','User-Agent':'Lunar-SMP-Launcher/3'}})
            if([301,302,303,307,308].includes(res.status)) {
                const to=res.headers.get('location');await res.body?.cancel()
                if(!to)throw invalid()
                url=safeURL(new URL(to,url).href);continue
            }
            const advertised=res.headers.get('content-length')
            if(res.status!==200||!res.body||advertised!==null&&Number(advertised)!==pin.size){await res.body?.cancel();throw err('Não foi possível baixar '+label+' do fornecedor oficial. Tente novamente.')}
            const h=createHash('sha256');let received=0
            await pipeline(Readable.fromWeb(res.body),bound(pin.size,b=>{h.update(b);received+=b.length;onProgress?.(received,pin.size)}),createWriteStream(file,{flags:'wx',mode:0o600}),{signal})
            if(h.digest('hex')!==pin.sha256)throw invalid()
            return
        }
        throw invalid()
    }
    async function unpack(archive,out,signal) {
        const zip=await yauzl.openPromise(archive,{autoClose:true,strictFileNames:true,validateEntrySizes:true})
        let size=0,files=0,entries=0;const seen=new Set()
        try {
            for await(const e of zip.eachEntry()){
                signal.throwIfAborted()
                if(++entries>maxEntries||!e.fileName.startsWith(pin.prefix)||(e.generalPurposeBitFlag&1))throw invalid()
                const isDir=e.fileName.endsWith('/'),kind=(e.externalFileAttributes>>>16)&0xf000
                if(kind&&kind!==(isDir?0x4000:0x8000))throw invalid()
                if(e.fileName===pin.prefix)continue
                const rel=safePath(e.fileName.slice(pin.prefix.length,isDir?-1:undefined)),key=rel.toLowerCase()
                if(seen.has(key))throw invalid()
                seen.add(key)
                const dest=path.join(out,...rel.split('/'))
                if(isDir){await fs.mkdir(dest,{recursive:true});continue}
                if(++files>pin.files||(size+=e.uncompressedSize)>pin.unpacked)throw invalid()
                await fs.mkdir(path.dirname(dest),{recursive:true})
                await pipeline(await zip.openReadStreamPromise(e),bound(e.uncompressedSize),createWriteStream(dest,{flags:'wx',mode:0o600}),{signal})
            }
            if(files!==pin.files||size!==pin.unpacked)throw invalid()
        } finally {zip.close()}
    }
    async function validTree(home,signal) {
        try{
            const start=await fs.lstat(home)
            if(!start.isDirectory()||start.isSymbolicLink())return false
            const rows=[];let total=0,count=0,entries=0
            async function visit(dir,stem){
                for(const entry of await fs.readdir(dir,{withFileTypes:true})){
                    signal.throwIfAborted()
                    if(++entries>maxEntries)throw invalid()
                    const rel=safePath(stem+entry.name),file=path.join(dir,entry.name),st=await fs.lstat(file)
                    if(st.isSymbolicLink())throw invalid()
                    if(st.isDirectory()){await visit(file,rel+'/');continue}
                    if(!st.isFile()||++count>pin.files||(total+=st.size)>pin.unpacked)throw invalid()
                    const h=createHash('sha256')
                    for await(const b of createReadStream(file,{signal}))h.update(b)
                    rows.push([rel,st.size,h.digest('hex')])
                }
            }
            await visit(home,'')
            rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)
            const fingerprint=createHash('sha256').update(rows.map(([p,s,h])=>p+'\t'+s+'\t'+h+'\n').join('')).digest('hex')
            return total===pin.unpacked&&count===pin.files&&fingerprint===pin.treeSha256
        }catch(e){signal.throwIfAborted();if(['ENOENT','ENOTDIR',code+'_INVALID'].includes(e.code))return false;throw e}
    }
    async function materialize({root,signal=new AbortController().signal,cacheOnly=false,fetchImpl=fetch,onProgress}={}) {
        signal.throwIfAborted()
        if(process.platform!=='win32'||process.arch!=='x64')throw err(label+' requer Windows x64.',code+'_PLATFORM')
        if(typeof root!=='string'||!path.isAbsolute(root))throw invalid()
        if(!cacheOnly)await fs.mkdir(root,{recursive:true})
        try{root=await fs.realpath(root)}catch(e){if(cacheOnly&&e.code==='ENOENT')throw absent();throw e}
        const dir=path.join(root,managed),binary=javaPath(root)
        if(await validTree(dir,signal))return verifyJava(binary,signal)
        if(cacheOnly)throw absent()
        // Only a versioned subdirectory of the launcher's private runtime is published.
        // Fresh downloads and extraction never touch an existing installation on failure.
        const stage=await fs.mkdtemp(path.join(root,'.'+code.toLowerCase()+'-part-')),zip=path.join(stage,'archive.zip'),home=path.join(stage,'image')
        try{
            await fs.mkdir(home);await download(zip,signal,fetchImpl,onProgress);await unpack(zip,home,signal)
            if(!await validTree(home,signal))throw invalid()
            signal.throwIfAborted()
            const prev=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT')throw e;return null})
            if(prev){
                if(!prev.isDirectory()||prev.isSymbolicLink()||(await fs.realpath(dir)).toLowerCase()!==dir.toLowerCase())throw invalid()
                if(await validTree(dir,signal))return verifyJava(binary,signal)
                await fs.rename(dir,path.join(root,'.'+code.toLowerCase()+'-danificado-'+randomUUID()))
            }
            await fs.rename(home,dir)
            return verifyJava(binary,signal)
        } finally {await fs.rm(stage,{recursive:true,force:true})}
    }
    const pending = new Map()
    async function ensure(opts={}){
        opts.signal?.throwIfAborted()
        if(opts.cacheOnly || typeof opts.root!=='string')return materialize(opts)
        const key=path.resolve(opts.root).toLowerCase()
        // Queue repair/publish by target. A canceled waiter cannot cancel another request.
        const prev=pending.get(key)||Promise.resolve()
        const work=prev.catch(()=>{}).then(()=>materialize(opts));pending.set(key,work)
        try{return await work}finally{if(pending.get(key)===work)pending.delete(key)}
    }
    return {ensure,javaPath}
}
module.exports={makeManagedJava,javaEnv}
