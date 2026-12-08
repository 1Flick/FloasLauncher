'use strict'

const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
const {randomUUID,createHash}=require('node:crypto'),{spawn}=require('node:child_process')
const {MinecraftFolder,LaunchPrecheck,generateArguments}=require('@xmcl/core')
const {prepareRuntime,cleanEnv,VERSION}=require('./native-runtime.cjs')
const {limits}=require('./runtime-prefs.cjs')
const {offlineUuid}=require('./local-identities.cjs')
const yauzl=require('yauzl')
const fail=message=>Object.assign(new Error(message),{publicMessage:message})
const active=new Set()
async function gameDirectory(selected){
    if(typeof selected!=='string'||!path.isAbsolute(selected))throw fail('Escolha uma instância do FloasSMP.')
    const st=await fs.lstat(selected)
    if(!st.isDirectory()||st.isSymbolicLink())throw fail('A pasta da instância não é válida.')
    return fs.realpath(selected)
}
function sessionFor(s){
    const id=s?.uuid
    if(typeof id!=='string'||!/^([a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(id)||
        typeof s.name!=='string'||!/^\w{1,16}$/.test(s.name))throw fail('Entre no seu perfil local ou com a Microsoft para jogar.')
    if(s.mode==='local'){
        if(Object.keys(s).some(key=>!['mode','uuid','name','sessionId'].includes(key))||
            typeof s.sessionId!=='string'||!/^[\w-]{32}$/.test(s.sessionId)||
            id!==offlineUuid(s.name))throw fail('Entre novamente no seu perfil local para jogar.')
        // A non-empty, non-authenticating placeholder prevents xmcl from generating
        // a random access token. Online-mode servers still require a real session.
        return {id:id.replaceAll('-',''),name:s.name,local:true,token:'0',xuid:null,clientId:null}
    }
    if(s.mode!=null&&s.mode!=='microsoft'||s.provider!=null&&s.provider!=='microsoft')throw fail('Selecione um perfil de jogo válido.')
    if(typeof s.accessToken!=='string'||!/^[a-zA-Z0-9._~+/=-]{16,65536}$/.test(s.accessToken))throw fail('Entre com uma conta Microsoft que possua Minecraft Java para jogar.')
    if(s.expiresAt!=null && (!Number.isFinite(s.expiresAt)||s.expiresAt<=Date.now()+5000))throw fail('A sessão do Minecraft expirou. Entre novamente.')
    return {id:id.replaceAll('-',''),name:s.name,token:s.accessToken,xuid:/^\d{1,20}$/.test(s.xuid||'')?String(s.xuid):null,
        clientId:/^[a-f\d-]{36}$/i.test(s.clientId||'')?s.clientId:null}
}
function assertCurrentGameSession(expected,getSession){
    const latest=typeof getSession==='function'?getSession():(expected?.mode==='local'?null:expected)
    if(!latest||!expected||latest.mode!==expected.mode||latest.uuid!==expected.uuid||latest.name!==expected.name||
        (expected.mode==='local'&&latest.sessionId!==expected.sessionId)||
        (expected.mode!=='local'&&latest.accessToken!==expected.accessToken))throw fail('A conta mudou ou expirou. Entre novamente antes de jogar.')
    sessionFor(latest);sessionFor(expected)
    return latest
}
function memoryMiB(request){
    const {minMemoryMiB,maxMemoryMiB}=limits()
    const target=Number.isFinite(request)?Math.trunc(request):Math.min(6144,Math.floor(os.totalmem()/1048576/2/256)*256)
    return Math.max(minMemoryMiB,Math.min(maxMemoryMiB,target))
}
async function extractNatives(prepared,signal,workDir,installed=false){
    const platform=({win32:'windows',darwin:'macos',linux:'linux'})[process.platform]
    const classifier='natives-'+platform+(process.arch==='arm64'?'-arm64':'')
    const key=createHash('sha256').update(prepared.version.id).digest('hex').slice(0,24)
    const dir=path.join(workDir,'natives',key,process.platform+'-'+process.arch)
    const ext=process.platform==='win32'?/\.dll$/i:process.platform==='darwin'?/\.(?:dylib|jnilib)$/i:/\.so(?:\.\d+)*$/
    await fs.mkdir(dir,{recursive:true})
    let count=0
    const libs=prepared.version.libraries.filter(lib=>lib.isNative||lib.classifier===classifier||process.platform==='darwin'&&lib.classifier==='natives-osx')
    for(const lib of libs){
        signal?.throwIfAborted()
        const file=path.join(prepared.runtimeDir,'libraries',lib.download.path)
        const zip=await yauzl.openPromise(file,{autoClose:false,strictFileNames:true})
        try{for await(const e of zip.eachEntry()){
            if(e.fileName.startsWith('META-INF/')||lib.extractExclude?.some(x=>e.fileName.startsWith(x))||!ext.test(e.fileName))continue
            const name=path.posix.basename(e.fileName)
            if(!/^[\w.+-]+$/.test(name)||e.uncompressedSize>32*1024*1024)throw fail('Biblioteca nativa inválida.')
            const src=await zip.openReadStreamPromise(e), chunks=[]
            let n=0;for await(const p of src){signal?.throwIfAborted();n+=p.length;if(n>e.uncompressedSize)throw fail('Biblioteca nativa incompleta.');chunks.push(p)}
            if(n!==e.uncompressedSize)throw fail('Biblioteca nativa incompleta.')
            const body=Buffer.concat(chunks),dest=path.join(dir,name),existing=await fs.readFile(dest).catch(err=>{if(err.code!=='ENOENT')throw err})
            if(!existing?.equals(body)){
                const tmp=dest+'.'+randomUUID()+'.tmp'
                try{await fs.writeFile(tmp,body,{flag:'wx',mode:0o755});await fs.rename(tmp,dest)}finally{await fs.rm(tmp,{force:true})}
            }
            count++
        }}finally{zip.close()}
    }
    if(!count && (!installed||libs.length))throw fail('Não há bibliotecas nativas compatíveis com a arquitetura deste computador.')
    return dir
}
// Static JVM args can exceed CreateProcess's command length on Windows. Nothing
// after the main class (Microsoft identity, session token, etc.) is persisted.
const quoted=x=>'"'+x.replaceAll('\\','\\\\').replaceAll('"','\\"')+'"'
function launchVersion(version,local){
    // Some pre-1.7 manifests use a session ID instead of the later access-token
    // field. Leave all other version/loader arguments and Mojang rules in place.
    const legacy=local?'-':'token:${auth_access_token}:${auth_uuid}'
    const convert=x=>typeof x==='string'?x.replaceAll('${auth_session}',legacy):Array.isArray(x)?x.map(convert):{...x,value:convert(x.value)}
    return {...version,arguments:{...version.arguments,game:version.arguments.game.map(convert)}}
}
async function buildLaunchPlan(prepared,gamePath,session,opts={}){
    const who=sessionFor(session), max=memoryMiB(opts.memoryMiB)
    const workDir=opts.installed?opts.workDir:prepared.runtimeDir
    if(typeof workDir!=='string'||!path.isAbsolute(workDir))throw fail('Pasta de trabalho inválida.')
    const option={version:launchVersion(prepared.version,who.local),javaPath:prepared.javaPath,gamePath,resourcePath:prepared.runtimeDir,
        gameProfile:{id:who.id,name:who.name},accessToken:who.token,userType:who.local?'legacy':'msa',launcherName:'FloasSMP',launcherBrand:'3',
        minMemory:Math.min(1024,max),maxMemory:max,demo:false}
    const mc=MinecraftFolder.from(prepared.runtimeDir)
    option.nativeRoot=opts.installed&&prepared.nativeRoot?await gameDirectory(prepared.nativeRoot):await extractNatives(prepared,opts.signal,workDir,opts.installed)
    for(const check of [LaunchPrecheck.checkVersion,LaunchPrecheck.checkLibraries]){opts.signal?.throwIfAborted(); await check(mc,option.version,option)}
    const cmd=await generateArguments(option),index=cmd.indexOf(prepared.version.mainClass)
    if(index<2||!opts.installed&&!cmd.includes('--accessToken')||cmd.includes('--demo'))throw fail('Os argumentos de inicialização do Minecraft são inválidos.')
    const jvmArgs=cmd.slice(1,index),gameArgs=cmd.slice(index)
    for(const part of jvmArgs)if((!who.local && part.includes(who.token))||/[\r\n\0]/.test(part))throw fail('Argumento de Java inválido.')
    for(const [flag,value] of [['--xuid',who.xuid],['--clientId',who.clientId]]){
        const pos=gameArgs.indexOf(flag)
        if(pos!==-1){if(value)gameArgs[pos+1]=value;else gameArgs.splice(pos,2)}
    }
    if([...jvmArgs,...gameArgs].some(a=>a.includes('${')))throw fail('O manifesto deixou um argumento do Minecraft sem valor.')
    if(opts.installed && prepared.javaMajor<9){
        const args=[...jvmArgs,...gameArgs]
        if(process.platform==='win32'&&args.reduce((sum,s)=>sum+s.length+3,prepared.javaPath.length)>32000)throw fail('Os argumentos excedem o limite do Windows para Java 8. Use uma instalação em um caminho mais curto.')
        return {javaPath:prepared.javaPath,args,argFile:null}
    }
    const argDir=path.join(workDir,'launch-args')
    await fs.mkdir(argDir,{recursive:true})
    const argFile=path.join(argDir,randomUUID()+'.txt')
    await fs.writeFile(argFile,jvmArgs.map(quoted).join('\n')+'\n',{flag:'wx',mode:0o600})
    return {javaPath:prepared.javaPath,args:['@'+argFile,...gameArgs],argFile}
}
// All inputs come from the main process; no IPC caller can supply a session or a download URL here.
async function preparePlaySession({session,getSession,preparePack,readOptions,hasDistribution,prepareJava,signal}){
    const who=sessionFor(session)
    signal?.throwIfAborted()
    function authorized(){
        signal?.throwIfAborted()
        return assertCurrentGameSession(session,getSession)
    }
    authorized()
    const options={...await readOptions()}
    if(!who.local && prepareJava){
        if(!await hasDistribution())throw fail('A distribuição do modpack não está disponível. Conecte-se e use Baixar modpack antes de preparar o Java.')
        authorized()
        options.javaPath=await prepareJava({javaPath:options.javaPath,javaProvider:options.javaProvider,signal,assertAuthorized:authorized})
    }
    authorized()
    // Licensing controls the game, not the public modpack. The pack service decides
    // whether to use the channel or an intact local copy and receives no identity.
    const pack=await preparePack({signal})
    authorized()
    if(!pack.ok)throw fail(pack.message)
    if(who.local && prepareJava)options.javaPath=await prepareJava({javaPath:options.javaPath,javaProvider:options.javaProvider,signal,assertAuthorized:authorized})
    return {...options,session:authorized()}
}
async function playInstance(selected,opts={}){
    let key,plan,child,spawned=false,claimed=false
    const status=(phase,message,busy=true)=>{try{opts.onStatus?.({phase,message,busy})}catch{}}
    let phase='auth'
    try{
        const who=sessionFor(opts.session)
        const checkAccount=()=>{opts.signal?.throwIfAborted();return assertCurrentGameSession(opts.session,opts.getSession)}
        checkAccount()
        opts.signal?.throwIfAborted()
        const gamePath=await gameDirectory(selected)
        key=process.platform==='win32'?gamePath.toLowerCase():gamePath
        if(active.has(key))throw fail('Esta instância já está iniciando ou em execução.')
        active.add(key);claimed=true
        const prep=opts.prepare||prepareRuntime
        checkAccount()
        const prepared=await prep({runtimeDir:opts.runtimeDir,javaPath:opts.javaPath,javaProvider:opts.javaProvider,signal:opts.signal,
            onStatus:s=>{phase=s.phase;status(s.phase,s.message,s.busy)}})
        if(opts.installed!==true&&prepared.version.id!==VERSION)throw fail('Runtime incompatível com o modpack FloasSMP.')
        checkAccount()
        phase='launch';status('launch','Abrindo Minecraft Java…')
        plan=await (opts.buildPlan||buildLaunchPlan)(prepared,gamePath,opts.session,opts)
        opts.signal?.throwIfAborted();checkAccount()
        child=(opts.spawnImpl||spawn)(plan.javaPath,plan.args,{cwd:gamePath,env:cleanEnv(),shell:false,detached:true,windowsHide:true,stdio:'ignore'})
        await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)})
        spawned=true
        child.once('exit',(code,signal)=>{
            active.delete(key);if(plan.argFile)void fs.rm(plan.argFile,{force:true}).catch(()=>{})
            const message=code===0?'Minecraft encerrado.':'O processo do Minecraft encerrou. Consulte os logs da instância.'
            status('exited',message,false);try{opts.onExit?.({code,signal})}catch{}
        })
        child.unref()
        status('running',who.local?'Minecraft em execução com perfil local.':'Processo do Minecraft em execução.',true)
        return {ok:true,pid:child.pid,message:who.local?'Minecraft iniciou com perfil local, sem autenticação Microsoft.':'O processo do Minecraft foi iniciado pelo FloasSMP.'}
    }catch(e){
        const messages={java:'Não foi possível preparar o Java escolhido.',minecraft:'Não foi possível baixar o Minecraft.',
            forge:'Não foi possível instalar o Forge.',assets:'Não foi possível sincronizar os recursos do jogo.',
            libraries:'Não foi possível verificar as bibliotecas.',launch:'Não foi possível iniciar o processo do Minecraft.'}
        const reason=e.publicMessage||((messages[phase]||'Não foi possível preparar a instância.')+' Confira a conexão, o espaço em disco e as permissões.')
        const message=opts.signal?.aborted?'Preparação cancelada.':reason
        status('error',message,false);return {ok:false,message}
    }finally{
        if(!spawned){if(claimed)active.delete(key);if(plan?.argFile)await fs.rm(plan.argFile,{force:true}).catch(()=>{})}
    }
}
module.exports={playInstance,prepareRuntime,buildLaunchPlan,memoryMiB,preparePlaySession,assertCurrentGameSession}
