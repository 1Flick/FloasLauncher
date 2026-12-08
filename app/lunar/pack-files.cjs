'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {fileHTTP:H}=require('./pack-remote.cjs')
const {filePack:P}=require('./pack-install.cjs')
const choices=require('./client-choices.cjs')
const MB=1024**2
const fail=s=>{throw Error(s)}
const compare=(a,b)=>a<b?-1:a>b?1:0
const timed=(signal,ms)=>signal?AbortSignal.any([signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms)

function validateManifest(raw,baseURL) {
    if(raw?.format!==2||raw.id!==P.ID||raw.minecraft!==P.MC||raw.loader!==P.LOADER)
        fail('Índice incompatível com FloasSMP, Minecraft 1.20.1 e Forge 47.4.28.')
    if (raw.manual?.length || raw.missing?.length) fail('Distribuição incompleta: há arquivos sem origem automática. A equipe precisa completar o canal.')
    if(typeof raw.version!=='string'||!raw.version.trim()||raw.version.length>100||/[\x00-\x1f\x7f]/.test(raw.version))
        fail('Versão inválida no índice do Floas.')
    if(!Array.isArray(raw.files)||raw.files.length<1||raw.files.length>P.COUNT)fail('Quantidade de arquivos inválida no índice do Floas.')
    const base=baseURL?H.remoteURL(String(baseURL)):undefined
    const declared=P.declaredConfigs(raw.configFiles), tree=new Map(),modIds=new Set(),files=[]
    let total=0,jars=0
    for(const item of raw.files){
        const rel=item?.path
        if(typeof rel!=='string'||!P.allowedFile(rel,declared))fail('Caminho não permitido no índice do Floas.')
        const bits=P.segments(rel)
        for(let i=1;i<=bits.length;i++){
            const name=bits.slice(0,i).join('/'),key=P.fold(name),dir=i<bits.length,old=tree.get(key)
            if(old && (old.name!==name || !old.dir || !dir))fail('Caminhos duplicados ou ambíguos no índice do Floas.')
            tree.set(key,{name,dir})
        }
        const max=P.configFile(rel)?(/\.png$/i.test(rel)?16*MB:2*MB):P.MAX_FILE
        if(!Number.isSafeInteger(item.size)||item.size<0||item.size>max||(!item.size && !P.configFile(rel))||
            (total+=item.size)>P.MAX_TOTAL)fail('Tamanho inválido ou limite de 8 GiB excedido no índice do Floas.')
        if(typeof item.sha256!=='string'||!/^[a-f0-9]{64}$/i.test(item.sha256))fail('SHA-256 inválido no índice do Floas.')
        if(P.requiresShippedHash(rel) && P.shippedHash(rel)!==item.sha256.toLowerCase())fail('Configuração fora da versão publicada do Floas: '+rel)
        if(P.auditedHash(rel) && P.auditedHash(rel)!==item.sha256.toLowerCase())fail('O índice não contém a versão auditada do layout FancyMenu.')
        const url=H.remoteURL(item.url,base).href
        const policy=choices.metadata(item)
        if(policy.modId && modIds.has(policy.modId))fail('modId repetido no índice de mods: '+policy.modId)
        if(policy.modId)modIds.add(policy.modId)
        files.push({path:rel,size:item.size,sha256:item.sha256.toLowerCase(),url,...policy})
        if(rel.startsWith('mods/'))jars++
    }
    if(!jars)fail('O índice precisa conter pelo menos um mod em mods/.')
    for(const rel of declared)if(tree.get(P.fold(rel))?.name!==rel||tree.get(P.fold(rel)).dir)fail('Configuração declarada ausente no índice.')
    return {format:2,id:P.ID,minecraft:P.MC,loader:P.LOADER,version:raw.version.trim(),
        configFiles:[...declared].sort(compare),files:files.sort((a,b)=>compare(a.path,b.path))}
}

function manifestResult(raw,base,source,previous) {
    const manifest=validateManifest(raw,base)
    // A CDN hostname, signed URL or ordering can rotate without changing the release.
    const {version}=manifest
    const sha256=createHash('sha256').update(JSON.stringify({...manifest,files:manifest.files.map(({path,size,sha256})=>[path,size,sha256])})).digest('hex')
    // Keep the content digest readable by older launchers sharing this installation.
    // A legacy history can acquire a policy digest once without requiring a new release.
    const rows=manifest.files.filter(f=>f.path.startsWith('mods/')).map(f=>[f.path,{optional:false,...choices.metadata(f)}])
    const policySha256=createHash('sha256').update(JSON.stringify(rows)).digest('hex')
    const record={kind:'files',source:String(source),version,sha256,policySha256,size:manifest.files.reduce((sum,f)=>sum+f.size,0),etag:null,lastModified:null}
    const prev=previous?.source===record.source?previous:null
    H.checkVersion(prev,record)
    if(prev?.version===version && prev.policySha256 && prev.policySha256!==policySha256)
        fail('A política de mods desta versão mudou. Publique o modpack com uma nova versão.')
    return {kind:'files',manifest,record,changed:prev?.sha256!==sha256 || prev?.policySha256!==policySha256,version,sha256,policySha256}
}

// Startup is metadata only. A ZIP (or opaque endpoint not positively identified as JSON)
// is deferred until Play; explicitly named JSON need not have a correct MIME type.
async function probeIndex({source,fetchImpl=H.publicFetch,signal:external,previous}){
    const url=H.remoteURL(source),signal=timed(external,45000)
    signal.throwIfAborted()
    if(/\.zip$/i.test(url.pathname))return {kind:'zip'}
    let req
    try{
        if(!/\.json$/i.test(url.pathname)){
            req=await H.get(url,{},fetchImpl,signal,'HEAD')
            const mime=req.res.headers.get('content-type')?.split(';')[0].trim()||''
            if(req.res.status!==200 || !/^(?:application\/(?:json|[\w.-]+\+json)|text\/json)$/i.test(mime))return {kind:'zip'}
            await H.abortBody(req.res)
        }
        req=await H.get(url,{accept:'application/json'},fetchImpl,signal)
        H.checkHttp(req.res)
        const raw=await H.readJSON(req.res.body,H.lengthOf(req.res))
        if(raw?.format===2)return manifestResult(raw,req.current,url,previous)
        const desc=H.legacyDescriptor(raw,req.current)
        H.checkVersion(previous?.source===url.href?previous:null,desc)
        return {kind:'legacy',version:desc.version,sha256:desc.sha256}
    }finally{await H.abortBody(req?.res)}
}

async function writeDownload(item,dest,fetcher,signal,advance,stop) {
    let req,handle,reader,cancelled
    const cancel=()=>{if(reader && !cancelled)cancelled=reader.cancel().catch(()=>{})}
    try{
        req=await H.get(H.remoteURL(item.url),{},fetcher,signal)
        H.checkHttp(req.res)
        const announced=H.lengthOf(req.res)
        if(announced!==null&&announced!==item.size)fail('Tamanho anunciado diferente do índice: '+item.path)
        handle=await fs.open(dest,'wx',0o600)
        const h=createHash('sha256')
        let n=0
        reader=req.res.body.getReader()
        signal.addEventListener('abort',cancel,{once:true})
        for(;;){
            signal.throwIfAborted()
            const {value:chunk,done}=await reader.read()
            signal.throwIfAborted()
            if(done)break
            n+=chunk.length
            if(n>item.size)fail('Download excedeu o tamanho declarado: '+item.path)
            h.update(chunk);await handle.writeFile(chunk);await advance(chunk.length)
        }
        if(n!==item.size || h.digest('hex')!==item.sha256)fail('Tamanho ou SHA-256 incorreto: '+item.path)
        await handle.sync();await handle.close();handle=null
        if(P.configFile(item.path)&&!/\.png$/i.test(item.path))P.validateConfigContent(await fs.readFile(dest),item.path)
    }catch(e){stop(e);throw e}
    finally{
        signal.removeEventListener('abort',cancel)
        try{if(reader){cancel();await cancelled;reader.releaseLock()}}
        finally{try{await handle?.close()}finally{await H.abortBody(req?.res)}}
    }
}

async function installFiles(raw,selected,{fetchImpl=H.publicFetch,signal:external,onProgress=()=>{}}={}) {
    const manifest=validateManifest(raw),signal=timed(external,30*60*1000)
    signal.throwIfAborted()
    const incoming=new Map(manifest.files.map(item=>[item.path,{item,hash:item.sha256}]))
    const report=async p=>{signal.throwIfAborted();await onProgress(p)}
    return P.applyPack(selected,report,{layout:'files'},new Set(manifest.configFiles),async()=>incoming,async(stage,items)=>{
        const bytesTotal=items.reduce((n,e)=>n+e.item.size,0)
        const group=new AbortController(),shared=AbortSignal.any([signal,group.signal])
        const stop=e=>{if(!group.signal.aborted)group.abort(e)}
        let next=0,received=0,done=0,last=0,events=Promise.resolve()
        const progress=()=>{
            const event={phase:'downloading',done,total:items.length,received,bytesTotal}
            events=events.then(()=>{shared.throwIfAborted();return report(event)})
            return events
        }
        if(items.length)await progress()
        async function worker(){
            try{
                while(next<items.length){
                    shared.throwIfAborted()
                    const i=next++,entry=items[i]
                    entry.file=path.join(stage,String(i))
                    await writeDownload(entry.item,entry.file,fetchImpl,shared,async n=>{
                        shared.throwIfAborted();received+=n
                        if(Date.now()-last>=150){last=Date.now();await progress()}
                    },stop)
                    shared.throwIfAborted();done++;await progress()
                }
            }catch(e){stop(e)}
        }
        // applyPack may remove staging as soon as this callback rejects. Drain every handle/reader first.
        await Promise.all(Array.from({length:Math.min(4,items.length)},worker))
        shared.throwIfAborted()
        return {downloadedFiles:done,downloadedBytes:received}
    },signal)
}

// Offline: verify shipped binaries against the last committed local receipt; user
// settings may be edited/deleted. Never infer an installed profile from mods/ alone.
async function verifyInstalled(selected,{signal,onProgress=()=>{}}={}) {
    try{
        signal?.throwIfAborted()
        const root=await P.rootFor(selected),lock=path.join(root,P.LOCK)
        if(await P.exists(lock))return false
        const {hash,files,policies}=await P.ledger(root)
        if(!hash||![...files.keys()].some(rel=>rel.startsWith('mods/')))return false
        const critical=[...files].filter(([rel])=>!P.editableConfig(rel))
        let done=0
        for(const [rel,expected] of critical){
            signal?.throwIfAborted()
            if(P.auditedHash(rel)&&P.auditedHash(rel)!==expected)return false
            const current=await P.current(root,rel,signal)
            if(current.hash!==expected || policies.get(rel)?.optional===false && current.rel!==rel)return false
            await onProgress({phase:'verifying',done:++done,total:critical.length})
        }
        return !(await P.exists(lock)) && (await P.ledger(root)).hash===hash
    }catch(e){if(signal?.aborted)throw e;return false}
}
module.exports={probeIndex,validateManifest,manifestResult,installFiles,verifyInstalled}
