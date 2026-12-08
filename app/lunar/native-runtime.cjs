'use strict'

const fs=require('node:fs/promises'), {createReadStream,createWriteStream}=require('node:fs')
const {pipeline}=require('node:stream/promises'), {Readable,Transform}=require('node:stream')
const {createHash,randomUUID}=require('node:crypto'), {execFile,spawn}=require('node:child_process')
const path=require('node:path'), exec=require('node:util').promisify(execFile)
const {Version}=require('@xmcl/core')
const {ensureTemurin,findInstalledTemurin}=require('./temurin.cjs')
const {DEFAULT_JAVA_PROVIDER}=require('./runtime-prefs.cjs')
const useTemurin=process.platform==='win32' && process.arch==='x64'
const MC='1.20.1', FORGE='47.4.28', VERSION=MC+'-forge-'+FORGE
const META='65758d280ac7a6cf0e47bd6439a130e30b357117'
const ART='net/minecraftforge/forge/'+MC+'-'+FORGE+'/forge-'+MC+'-'+FORGE+'-installer.jar'
const FORGE_ORIGIN='https://maven.minecraftforge.net/', FORGE_SHA='d615397a6b2f1e99d4b454e2db2b4ca2e94be91d5e0243c8c7e023d965db39e7'
const HOSTS=new Set(['piston-data.mojang.com','piston-meta.mojang.com','launchermeta.mojang.com','launcher.mojang.com',
    'libraries.minecraft.net','resources.download.minecraft.net','maven.minecraftforge.net'])
const fail=m=>Object.assign(new Error(m),{publicMessage:m})
const incompleteCache=()=>fail('O cache local está incompleto ou corrompido. Conecte-se para preparar ou reparar os arquivos.')
const signalOf=s=>s||new AbortController().signal
function safeUrl(value){
    const u=new URL(value)
    if(u.protocol!=='https:' || !HOSTS.has(u.hostname) || u.port || u.username || u.password) throw fail('Origem de download inesperada no runtime.')
    return u.href
}
function beneath(root,rel){
    if(!rel || rel.includes('\\') || rel.startsWith('/') || rel.split('/').some(s=>!s || s==='.' || s==='..' || s.includes(':'))) throw fail('Caminho inválido no manifesto oficial.')
    return path.join(root,...rel.split('/'))
}
function cleanEnv(){
    const env={...process.env}
    for(const k of Object.keys(env))if(['_JAVA_OPTIONS','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','CLASSPATH','ELECTRON_RUN_AS_NODE','NODE_OPTIONS'].includes(k.toUpperCase()))delete env[k]
    return env
}
async function checksum(file,alg,signal){
    const h=createHash(alg);for await(const p of createReadStream(file,{signal}))h.update(p);return h.digest('hex')
}
async function artifact(file,info,{signal,fetchImpl=fetch,cacheOnly=false}){
    signal=signalOf(signal);signal.throwIfAborted()
    const alg=info.sha256?'sha256':'sha1',sum=info[alg]
    if(!(alg==='sha256'?/^[0-9a-f]{64}$/:/^[0-9a-f]{40}$/).test(sum)) throw fail('Manifesto sem checksum válido.')
    const url=safeUrl(info.url)
    try {
        const st=await fs.lstat(file)
        if(!st.isFile()) throw fail('O cache contém um arquivo inválido.')
        if((!info.size||st.size===info.size) && await checksum(file,alg,signal)===sum)return
    } catch(e){if(e.code!=='ENOENT')throw e}
    if(cacheOnly)throw incompleteCache()
    await fs.mkdir(path.dirname(file),{recursive:true})
    for(let i=0;i<3;i++){
        const tmp=file+'.'+randomUUID()+'.part'
        try{
            const abort=AbortSignal.any([signal,AbortSignal.timeout(120000)])
            const r=await fetchImpl(url,{signal:abort,redirect:'error',headers:{'accept-encoding':'identity'}})
            if(r.status!==200||!r.body){await r.body?.cancel();throw Error('HTTP '+r.status)}
            const h=createHash(alg);let size=0
            await pipeline(Readable.fromWeb(r.body),new Transform({transform(chunk,enc,cb){
                size+=chunk.length
                if(size>(info.size||512*1024*1024))return cb(fail('Tamanho do download não confere.'))
                h.update(chunk);cb(null,chunk)
            }}),createWriteStream(tmp,{flags:'wx',mode:0o600}),{signal:abort})
            if(h.digest('hex')!==sum || (info.size&&info.size!==size))throw fail('Checksum do arquivo oficial não confere.')
            await fs.rename(tmp,file);return
        }catch(e){signal.throwIfAborted();if(i===2)throw e}
        finally{await fs.rm(tmp,{force:true}).catch(()=>{})}
    }
}
async function pool(rows,run,signal,limit=14){
    let next=0,error
    await Promise.all(Array.from({length:Math.min(limit,rows.length)},async()=>{
        while(!error && next<rows.length){const row=rows[next++];try{signal.throwIfAborted();await run(row)}catch(e){error=e}}
    }))
    if(error)throw error
}
async function verifyJava(file,signal){
    if(!path.isAbsolute(file))throw fail('Informe o caminho absoluto do executável Java.')
    const {stderr,stdout}=await exec(file,['-XshowSettings:properties','-version'],{env:cleanEnv(),windowsHide:true,timeout:15000,signal})
    const text=stderr+'\n'+stdout
    if(!/^\s*java\.specification\.version\s*=\s*(?:17|21)\s*$/m.test(text) || !/^\s*sun\.arch\.data\.model\s*=\s*64\s*$/m.test(text))throw fail('O launcher aceita Java 17 ou 21 de 64 bits.')
    return file
}
const JVM={
    'win32-arm64':'53058a37f481848f1654d26f9df73980501e0c73',
    'linux-x64':'71651340afda9fe593026fa7c56b1d9e2dbc1292','darwin-x64':'b330c3b6040b6693ab2d39b3122fa397ebd2cf69',
    'darwin-arm64':'e0c8d5ccfe8cfb38075ff1b7f6352d7b03fd7868'
}
async function javaFor(root,override,download){
    const {signal}=download
    if(override)return verifyJava(override,signal)
    const platform=process.platform+'-'+process.arch, sum=JVM[platform]
    if(!sum)throw fail('Não há Java Mojang compatível. Configure um Java 17 de 64 bits para esta plataforma.')
    const dir=path.join(root,'java-17',platform), manifest=path.join(dir,'manifest.json')
    await artifact(manifest,{sha1:sum,url:'https://piston-meta.mojang.com/v1/packages/'+sum+'/manifest.json'},download)
    const {files}=JSON.parse(await fs.readFile(manifest,'utf8')),entries=Object.entries(files)
    await pool(entries.filter(([,v])=>v.type==='file'),async ([name,entry])=>{
        const dest=beneath(dir,name);await artifact(dest,entry.downloads.raw,download);if(entry.executable && process.platform!=='win32')await fs.chmod(dest,0o755)
    },signal)
    if(process.platform!=='win32'){
        for(const [name,entry] of entries.filter(([,v])=>v.type==='directory'))await fs.mkdir(beneath(dir,name),{recursive:true})
        for(const [name,entry] of entries.filter(([,v])=>v.type==='link')){
            const dest=beneath(dir,name),target=path.resolve(path.dirname(dest),entry.target)
            if(path.isAbsolute(entry.target)||!target.startsWith(dir+path.sep))throw fail('Link fora do diretório do Java.')
            try{await fs.symlink(entry.target,dest)}catch(e){if(e.code!=='EEXIST'||await fs.readlink(dest)!==entry.target)throw e}
        }
    }
    const exe=entries.find(([k,v])=>v.type==='file' && /(?:^|\/)bin\/java(?:\.exe)?$/.test(k))
    if(!exe)throw fail('O Java instalado não contém executável.')
    return verifyJava(beneath(dir,exe[0]),signal)
}

async function selectedJava(file,signal) {
    if(typeof file!=='string'||!path.isAbsolute(file)||!/^javaw?(?:\.exe)?$/i.test(path.basename(file)))
        throw fail('Selecione o executável do Java 17 ou 21 de 64 bits.')
    // javaw does not reliably expose version output; its console sibling is the same installation.
    const candidate=process.platform==='win32'&&/^javaw\.exe$/i.test(path.basename(file))?path.join(path.dirname(file),'java.exe'):file
    if(!(await fs.stat(candidate)).isFile())throw fail('Executável Java inválido.')
    return verifyJava(candidate,signal)
}
async function trustedHomeJava(home=process.env.JAVA_HOME){
    if(!home||!path.isAbsolute(home))return null
    const win=process.platform==='win32', drive=path.parse(process.env.SystemRoot||'C:\\Windows').root
    const roots=win?[path.join(drive,'Program Files'),path.join(drive,'Program Files (x86)')]:
        process.platform==='darwin'?['/Library/Java/JavaVirtualMachines','/System/Library/Java/JavaVirtualMachines']:
        ['/usr/lib/jvm','/usr/local/lib/jvm']
    const file=await fs.realpath(path.join(home,'bin',win?'java.exe':'java')).catch(()=>null)
    if(!file || win&&!/^[A-Z]:\\/i.test(file))return null
    for(const dir of roots){
        const base=await fs.realpath(dir).catch(()=>null)
        if(!base)continue
        const rel=path.relative(base,file)
        if(!rel||rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel))continue
        if(!win){
            let p=file, trusted=true
            for(;;){const st=await fs.stat(p);if(st.uid!==0 || (st.mode&0o022)){trusted=false;break}
                if(path.dirname(p)===p)break;p=path.dirname(p)}
            if(!trusted)continue
        }
        return file
    }
    return null
}
async function findAutomaticJava({runtimeDir,signal}){
    const tryCached=async fn=>{try{return await fn()}catch(error){signal.throwIfAborted();return null}}
    if(useTemurin){
        const cached=await tryCached(()=>ensureTemurin({root:runtimeDir,signal,cacheOnly:true}))
        return cached || await findInstalledTemurin({signal})
    }
    const cached=await tryCached(()=>javaFor(runtimeDir,'',{signal,cacheOnly:true}))
    if(cached)return cached
    const home=await trustedHomeJava()
    return home ? tryCached(()=>selectedJava(home,signal)) : null
}
async function installAutomaticJava({runtimeDir,signal,fetchImpl}){
    await fs.mkdir(runtimeDir,{recursive:true})
    const root=await fs.realpath(runtimeDir)
    return useTemurin ? ensureTemurin({root,signal,fetchImpl}) : javaFor(root,'',{signal,fetchImpl,cacheOnly:false})
}
async function preflightJava({runtimeDir,javaPath,javaProvider=DEFAULT_JAVA_PROVIDER,signal:input,onStatus=()=>{},assertAuthorized=()=>{},
    find=findAutomaticJava,verify=selectedJava,install=installAutomaticJava,graal=opts=>require('./graalvm.cjs').ensureGraalVM(opts),java21=opts=>require('./temurin21.cjs').ensure21(opts),
    graal21=opts=>require('./graalvm21.cjs').ensureGraalVM21(opts),fetchImpl=fetch,cacheOnly=false}){
    const signal=signalOf(input)
    if(typeof runtimeDir!=='string'||!path.isAbsolute(runtimeDir))throw fail('Pasta do runtime inválida.')
    const check=()=>{signal.throwIfAborted();assertAuthorized()}
    check()
    if(javaPath){
        onStatus({phase:'java',message:'Verificando o Java escolhido…',busy:true})
        const file=await verify(javaPath,signal)
        check();return file
    }
    if(javaProvider==='temurin21'){
        onStatus({phase:'java',message:'Verificando o Temurin 21 JRE do Floas…',busy:true});const java=await java21({root:runtimeDir,signal,cacheOnly,fetchImpl});check();return java
    }
    if(javaProvider==='graalvm21'){
        onStatus({phase:'java',message:'Verificando o GraalVM Community 21 do Floas…',busy:true})
        const file=await graal21({root:runtimeDir,signal,cacheOnly,fetchImpl})
        check();return file
    }
    if(javaProvider==='graalvm'){
        onStatus({phase:'java',message:'Verificando o GraalVM 17 do Floas…',busy:true})
        const file=await graal({root:runtimeDir,signal,cacheOnly,fetchImpl})
        check();return file
    }
    if(javaProvider!=='temurin')throw fail('Distribuição de Java desconhecida.')
    const label=useTemurin?'Eclipse Temurin 17':'Java 17'
    onStatus({phase:'java',message:'Procurando '+label+' de 64 bits…',busy:true})
    const local=await find({runtimeDir,signal})
    check()
    if(local)return local
    if(cacheOnly)throw incompleteCache()
    onStatus({phase:'java',message:'Baixando e verificando o '+label+' para o Floas…',busy:true})
    const file=await install({runtimeDir,signal,fetchImpl})
    check();return file
}
function libraryHost(lib){
    const rel=lib.download.path,url=lib.download.url
    const forge=new URL(rel,FORGE_ORIGIN).href, mc=new URL(rel,'https://libraries.minecraft.net/').href
    const official=[]
    if(url){try{official.push(safeUrl(url))}catch{/* Old Forge profiles may use a legacy HTTP mirror. */}}
    return [...new Set([...official,safeUrl(forge),safeUrl(mc)])]
}
// Expected client outputs from the pinned Forge install_profile.json and version.json.
const forgeOutputs=[
    ['versions/'+VERSION+'/'+VERSION+'.json','c8e1b6eb02f0d72e5be8c55ace50bc10aa2c20f082e41b0d32e7d16cc28b7b56'],
    ['libraries/net/minecraft/client/1.20.1-20230612.114412/client-1.20.1-20230612.114412-extra.jar','8c5a95cbce940cfdb304376ae9fea47968d02587'],
    ...[['forge','-client','6b7afd53defb7b518a53a39f4ac8bffe6545fa0b'],['forge','-universal','1c2208dc1db2a61ddb6d5dcbe8eae4fd44629e9d'],
        ['fmlcore','','99808794b6f9f27ca527ad9db1203409fb8552f8'],['javafmllanguage','','2f0765ea31561e9dfaf8eb8b54ac0548cd857559'],
        ['lowcodelanguage','','4e54a5f415a61888bd9c5d61b140ae5f86bf665f'],['mclanguage','','4d3efb7da0466927cc5b1e4487c3d3c33ba842d0']]
        .map(([lib,suffix,sum])=>['libraries/net/minecraftforge/'+lib+'/'+MC+'-'+FORGE+'/'+lib+'-'+MC+'-'+FORGE+suffix+'.jar',sum])
]
async function forgeReady(root,signal){
    try{for(const [name,sum] of forgeOutputs)if(await checksum(beneath(root,name),sum.length===64?'sha256':'sha1',signal)!==sum)return false;return true}
    catch(e){if(e.code==='ENOENT')return false;throw e}
}
async function ensureForge(root,java,installer,signal){
    if(await forgeReady(root,signal))return
    // The official CLI requires a profile index in its installation root. This is
    // a private metadata file, never an installed launcher's profile or credential store.
    await fs.writeFile(path.join(root,'launcher_profiles.json'),'{"profiles":{},"version":3}',{flag:'wx'}).catch(e=>{if(e.code!=='EEXIST')throw e})
    const cancel=AbortSignal.any([signal,AbortSignal.timeout(20*60*1000)])
    await new Promise((resolve,reject)=>{
        const child=spawn(java,['-Djava.awt.headless=true','-jar',installer,'--installClient',root],
            {cwd:root,windowsHide:true,env:cleanEnv(),stdio:'ignore',signal:cancel})
        child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(fail('O instalador oficial do Forge não terminou. Confira a conexão e tente novamente.')))
    })
    if(!await forgeReady(root,signal))throw fail('Os arquivos gerados pelo Forge não passaram na verificação.')
}
async function prepareRuntime({runtimeDir,javaPath,javaProvider,signal:input,onStatus=()=>{},cacheOnly=false,fetchImpl=fetch}){
    const signal=signalOf(input)
    const download={signal,fetchImpl,cacheOnly}
    if(typeof runtimeDir!=='string'||!path.isAbsolute(runtimeDir))throw fail('Pasta do runtime inválida.')
    if(!cacheOnly)await fs.mkdir(runtimeDir,{recursive:true})
    const root=await fs.realpath(runtimeDir).catch(e=>{if(cacheOnly&&e.code==='ENOENT')throw incompleteCache();throw e})
    const stage=(phase,message)=>{signal.throwIfAborted();onStatus({phase,message,busy:true})}
    stage('java','Verificando o Java do modpack…')
    const java=await preflightJava({runtimeDir:root,javaPath,javaProvider,signal,cacheOnly,fetchImpl,onStatus})
    stage('minecraft','Preparando Minecraft 1.20.1…')
    const vdir=path.join(root,'versions',MC),json=path.join(vdir,MC+'.json'), jar=path.join(vdir,MC+'.jar')
    await artifact(json,{sha1:META,url:'https://piston-meta.mojang.com/v1/packages/'+META+'/'+MC+'.json'},download)
    const base=JSON.parse(await fs.readFile(json,'utf8'))
    await artifact(jar,base.downloads.client,download)
    stage('forge','Preparando o Forge 47.4.28…')
    if(!await forgeReady(root,signal)){
        if(cacheOnly)throw incompleteCache()
        const stamp='1.20.1-20230612.114412',installer=beneath(path.join(root,'libraries'),ART)
        await artifact(path.join(root,'libraries','net','minecraft','client',stamp,'client-'+stamp+'-mappings.txt'),base.downloads.client_mappings,download)
        await artifact(installer,{sha256:FORGE_SHA,url:FORGE_ORIGIN+ART},download)
        await ensureForge(root,java,installer,signal)
    }
    const version=await Version.parse(root,VERSION)
    stage('libraries','Conferindo bibliotecas e módulos nativos…')
    await pool(version.libraries,async lib=>{
        const d=lib.download,f=beneath(path.join(root,'libraries'),d.path),urls=libraryHost(lib)
        if(!d.sha1){const s=await fs.stat(f);if(!s.isFile()||!s.size)throw fail('Biblioteca gerada pelo Forge ausente.');return}
        let last
        for(const url of urls){
            try{await artifact(f,{sha1:d.sha1,size:d.size>0?d.size:undefined,url},download);return}catch(e){signal.throwIfAborted();if(cacheOnly)throw e;last=e}
        }
        throw last
    },signal)
    stage('assets',cacheOnly?'Conferindo os recursos no cache local…':'Sincronizando os recursos do Minecraft…')
    const idx=path.join(root,'assets','indexes',base.assetIndex.id+'.json')
    await artifact(idx,base.assetIndex,download)
    const entries=JSON.parse(await fs.readFile(idx,'utf8')).objects
    const all=[...new Map(Object.values(entries).map(a=>[a.hash,a])).values()];let count=0
    await pool(all,async ({hash,size})=>{
        if(!/^[a-f\d]{40}$/.test(hash))throw fail('Hash de recurso inválido.')
        const rel=hash.slice(0,2)+'/'+hash
        await artifact(beneath(path.join(root,'assets','objects'),rel),{sha1:hash,size,url:'https://resources.download.minecraft.net/'+rel},download)
        if(++count%200===0)stage('assets',`Recursos do Minecraft: ${count} de ${all.length}…`)
    },signal)
    if(base.logging?.client?.file){const log=base.logging.client.file;await artifact(beneath(path.join(root,'assets','log_configs'),log.id),log,download)}
    return {javaPath:java,version,runtimeDir:root}
}
module.exports={prepareRuntime,verifyJava,preflightJava,artifact,cleanEnv,MC,FORGE,VERSION}
