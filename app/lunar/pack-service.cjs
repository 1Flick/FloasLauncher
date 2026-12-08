'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { syncRemote, cacheChosenZip, fileHTTP } = require('./pack-remote.cjs')
const { inspectPack, installPack, isManagedProfile } = require('./pack-install.cjs')

function httpsSource(raw) {
    if (typeof raw !== 'string' || raw.length > 4096) throw new Error('Informe um endereço HTTPS válido.')
    const source = raw.trim()
    if (!source) return ''
    let u
    try { u = new URL(source) } catch { throw new Error('Use o link HTTPS direto para o ZIP ou para o JSON da distribuição.') }
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) throw new Error('Use HTTPS sem usuário, senha nem fragmento.')
    if (u.hostname.endsWith('.invalid') || u.hostname === 'example.com' || u.hostname.endsWith('.example')) throw new Error('Esse é um endereço de exemplo. Informe o link real quando estiver disponível.')
    return u.href
}

async function javaBusy() {
    const run = promisify(execFile)
    try {
        if (process.platform === 'win32') {
            const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe')
            const rows = await Promise.all(['java.exe','javaw.exe'].map(name =>
                run(sys, ['/FO','CSV','/NH','/FI','IMAGENAME eq '+name], { windowsHide: true, timeout: 8000 })))
            return rows.some(({stdout}) => /^"javaw?\.exe"/im.test(stdout))
        }
        const { stdout } = await run('ps', ['-A','-o','comm='], {timeout: 8000})
        return /^\s*(?:.*\/)?javaw?\s*$/im.test(stdout)
    } catch { return true } // Se não der para verificar, não troque arquivos do jogo.
}

// Only a connection failure before the first HTTP response can unlock local fallback.
// TLS/policy errors, HTTP responses, interrupted bodies, downloads and writes never do.
const connectionCodes = new Set(['EAI_AGAIN','ENOTFOUND','ENETDOWN','ENETUNREACH','EHOSTDOWN','EHOSTUNREACH',
    'ETIMEDOUT','ECONNREFUSED','ECONNRESET','UND_ERR_CONNECT_TIMEOUT'])
class ChannelUnreachable extends Error {}
function publicChannelFetch(fetcher,source) {
    let first=true
    return async (url,opts)=>{
        if(!first || url!==source)return fetcher(url,opts)
        first=false
        const timeout=new AbortController()
        const timer=setTimeout(()=>timeout.abort(),15000)
        timer.unref()
        const signal=AbortSignal.any([opts.signal,timeout.signal])
        try {return await fetcher(url,{...opts,signal})}
        catch(error){
            opts.signal.throwIfAborted()
            if(timeout.signal.aborted || connectionCodes.has(error?.code) || !error?.code && connectionCodes.has(error?.cause?.code))
                throw new ChannelUnreachable('Não foi possível estabelecer conexão com o canal público.',{cause:error})
            throw error
        }finally{clearTimeout(timer)}
    }
}

function createPackService({ dataDir, defaultSource = '', getProfile, ensureProfile, onChange = () => {},
    fetchImpl, checkRunning = javaBusy, sync = syncRemote, probe, files, verify, inspect = inspectPack, install = installPack, managed = isManagedProfile, activateTextures = require("./floas-textures.cjs").activate, onApplied=async()=>{} }) {
    const stateFile = path.join(dataDir,'pack-channel.json'), cacheDir = path.join(dataDir,'downloads')
    // Lazy resolution also allows offline/manual ZIP installations independent of the channel transport.
    const catalog = probe || (args => require('./pack-files.cjs').probeIndex(args))
    const installFiles = files || ((...args) => require('./pack-files.cjs').installFiles(...args))
    const verifyLocal = verify || ((...args) => require('./pack-files.cjs').verifyInstalled(...args))
    let disk = {}, task = null, kind = null, controller = null, hasPrevious = false, source = '', configFault = ''
    let status = {phase:'unconfigured',message:'Preparando a distribuição do modpack.',hasSource:false,canInstall:false}
    const snapshot = () => ({...status})
    function publicText(value,fallback) {
        if(typeof value!=='string')return fallback
        // Network errors (DNS, certificates, redirects) and arbitrary version
        // labels may repeat the endpoint. Never surface them in IPC/results.
        const hostname=source&&new URL(source).hostname.toLowerCase()
        return /(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/i.test(value)||hostname&&value.toLowerCase().includes(hostname)?fallback:value
    }
    function emit(phase,message,extra={}) {
        status={phase,message:publicText(message,'Não foi possível consultar a distribuição do modpack. Confira sua conexão e tente novamente.'),
            hasSource:!!source,hasPrevious,canInstall:false,...extra,
            version:publicText(Object.hasOwn(extra,'version')?extra.version:disk.applied?.version,null)}
        onChange(snapshot());return snapshot()
    }
    async function save(next) {
        await fs.mkdir(dataDir,{recursive:true})
        const tmp=stateFile+'.'+randomUUID()+'.tmp'
        try {await fs.writeFile(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});await fs.rename(tmp,stateFile);disk=next}
        finally {await fs.rm(tmp,{force:true}).catch(()=>{})}
    }
    const failure=e=>emit('error',e instanceof Error?e.message:'Falha ao verificar o modpack.')
    function job(type,fn,external) {
        if(task) return task
        controller=new AbortController();kind=type
        const signal=external?AbortSignal.any([controller.signal,external]):controller.signal
        task=Promise.resolve().then(()=>{signal.throwIfAborted();return fn(signal)}).catch(e=>
            failure(signal.aborted ? new Error('Operação do modpack cancelada.') : e))
            .finally(()=>{task=null;kind=null;controller=null})
        return task
    }
    const previous=()=>disk.record?.source===source ? disk.record : null
    const installedHere=(profile,hash)=>!!hash && hasPrevious && disk.applied?.profile===profile && disk.applied?.sha256===hash
    function noChannel() {
        return hasPrevious?emit('current','Modpack disponível neste computador. Canal de atualização não configurado.'):
            emit('unconfigured','Distribuição do modpack indisponível.')
    }
    async function preview(signal) {
        const profile=getProfile()
        hasPrevious=!!profile && await managed(profile)
        signal.throwIfAborted()
        if(configFault)throw Error(configFault)
        if(!source)return noChannel()
        emit('checking','Consultando o índice do modpack…',{stage:'index'})
        const info=await catalog({source,previous:previous(),signal,fetchImpl})
        signal.throwIfAborted()
        if(info.kind==='zip')return emit('ready','Canal ZIP: o arquivo será conferido ao jogar.',{canInstall:true})
        const same=installedHere(profile,info.sha256) && (!info.policySha256 || disk.applied?.policySha256===info.policySha256)
        return emit(same?'current':'ready',same?'Versão instalada. A integridade será conferida ao jogar.':'Distribuição disponível. O modpack será preparado ao jogar.',
            {canInstall:true,version:info.version||null,stage:'index'})
    }
    function init() {
        return job('index',async signal=>{
            try {
                try {disk=JSON.parse(await fs.readFile(stateFile,'utf8'));if(!disk||typeof disk!=='object'||Array.isArray(disk))throw Error()}
                catch(e){if(e.code!=='ENOENT')throw Error('Não foi possível ler o histórico local de atualizações.');disk={}}
                // Older player builds persisted an empty/custom URL. Preserve
                // their history, but never select an endpoint from userData.
                source=httpsSource(defaultSource);configFault=''
            }catch(e){disk={};source='';configFault=e.message;throw e}
            return preview(signal)
        })
    }
    const check=()=>job('index',preview)
    function reportProgress() {
        let last=0,prior
        return p=>{
            const end=p.total>0&&p.done===p.total || p.bytesTotal>0&&p.received===p.bytesTotal
            if(prior===p.phase && !end && Date.now()-last<180)return
            prior=p.phase;last=Date.now()
            const stage=p.phase, downloading=stage==='downloading', installing=stage==='staging'||stage==='applying'
            const done=p.done,total=p.done===undefined?undefined:p.total,received=p.received,bytesTotal=p.bytesTotal??(p.done===undefined?p.total:undefined)
            const fraction=downloading&&bytesTotal>0?received/bytesTotal:total>0?done/total:null
            emit(downloading?'downloading':installing?'installing':'checking',downloading?'Baixando os arquivos necessários…':installing?'Aplicando a distribuição na instância…':'Verificando os arquivos do modpack…',
                {stage,done,total,received,bytesTotal,progress:Number.isFinite(fraction)?Math.min(100,Math.round(100*fraction)):null})
        }
    }
    async function resolveProfile(forPlay) {
        const profile=forPlay && ensureProfile ? await ensureProfile() : getProfile()
        if(!profile)throw Error('Não foi possível preparar a pasta do FloasSMP. Escolha uma instância válida nas configurações.')
        return profile
    }
    async function guard(signal,forPlay) {
        signal.throwIfAborted()
        if(await checkRunning({forPlay}))throw Error('Feche o Minecraft antes de preparar o modpack.')
        signal.throwIfAborted()
    }
    async function applyPrepared(prepared,profile,{signal,forPlay,local=false}) {
        const record=prepared.record
        await guard(signal,forPlay)
        const previouslyInstalled=disk.applied?.profile===profile?disk.applied?.version:null
        let beforeFiles=new Map()
        if(prepared.kind==='files'&&previouslyInstalled){
            try{beforeFiles=(await require('./pack-install.cjs').filePack.ledger(profile)).files}catch{}
        }
        let outcome
        if(prepared.kind==='files'){
            const onProgress=reportProgress()
            onProgress({phase:'verifying',done:0,total:prepared.manifest.files.length})
            outcome=await installFiles(prepared.manifest,profile,{fetchImpl,signal,onProgress})
        }else{
            const meta=prepared.meta||await inspect(prepared.filePath)
            if(meta.type!=='lunar')throw Error('Esta distribuição exige um ZIP completo do FloasSMP.')
            const same=installedHere(profile,record.sha256)
            if(!same || !await verifyLocal(profile,{signal})){
                await guard(signal,forPlay)
                emit('installing','Instalando os arquivos do modpack…',{stage:'applying'})
                const progress=reportProgress()
                outcome=await install(prepared.filePath,profile,p=>progress({...p,phase:'applying'}))
            }
        }
        if(outcome && outcome.type!=='lunar')throw Error('Formato do pacote alterado. Verifique novamente.')
        if(!(hasPrevious=await managed(profile)))throw Error('A instalação do modpack não pôde ser confirmada.')
        const skipped=outcome?.skipped??(installedHere(profile,record.sha256)?disk.applied?.skipped:0)??0
        const textureSources=prepared.kind==='files'?(prepared.manifest?.files??[]).map(f=>f.path):[...(await require('./pack-install.cjs').filePack.ledger(profile)).files.keys()]
        const textureDefaults=await activateTextures(profile,textureSources,disk.applied?.profile===profile?disk.applied.textureDefaults:[])
        await save({...disk,...(local?{}:{record}),applied:{profile,textureDefaults,sha256:record.sha256,...(record.policySha256?{policySha256:record.policySha256}:{}),version:record.version||null,origin:local?'local':'channel',skipped}})
        // A changelog is committed only after installation verification succeeds.
        // News failure must not block playing an otherwise valid modpack.
        if(!local&&record.version&&record.version!==previouslyInstalled){
            try{
                await onApplied({previousVersion:previouslyInstalled,version:record.version,
                    before:beforeFiles,after:prepared.kind==='files'?prepared.manifest.files:[],source:'channel'})
            }catch(e){console.warn('Changelog não pôde ser salvo:',e?.message)}
        }
        signal.throwIfAborted()
        const suffix=skipped?' '+skipped+' itens opcionais de configuração ou recursos não foram importados.':''
        return emit('current',(outcome?'Modpack verificado e instalado.':'Modpack verificado.')+suffix,{version:record.version||null})
    }
    async function checkedCopy(profile,signal,message,missing) {
        const valid=profile && await verifyLocal(profile,{signal,onProgress:reportProgress()})
        signal.throwIfAborted()
        if(!valid)throw Error(missing)
        hasPrevious=true
        return emit('current',message,{stage:'local-verified'})
    }
    async function prepare(signal,{forPlay,cacheOnly=false}) {
        await guard(signal,forPlay)
        const profile=cacheOnly?getProfile():await resolveProfile(forPlay)
        if(configFault&&!cacheOnly)throw Error(configFault)
        if(cacheOnly || !source)return checkedCopy(profile,signal,cacheOnly?'Cópia local verificada, sem consultar a rede.':
            'Cópia local verificada. Nenhum canal configurado.',cacheOnly?
            'O modpack não está instalado ou está incompleto. Conecte-se para preparar ou reparar os arquivos.':
            'Não há uma cópia íntegra para jogar. Conecte-se e use Baixar modpack.')
        emit('checking','Consultando o índice antes de preparar o modpack…',{stage:'index'})
        const onProgress=reportProgress()
        let prepared
        try{
            prepared=await sync({source,cacheDir,previous:previous(),signal,
                fetchImpl:forPlay?publicChannelFetch(fetchImpl||fileHTTP.publicFetch,source):fetchImpl,
                onProgress:p=>{if(p.phase==='downloading')onProgress(p)}})
        }catch(error){
            signal.throwIfAborted()
            if(!forPlay || !(error instanceof ChannelUnreachable))throw error
            return checkedCopy(profile,signal,'Canal público inacessível. Usando a cópia local verificada; não foi possível consultar atualizações.',
                'Canal público inacessível e cópia local ausente ou incompleta. Reconecte-se para instalar ou reparar o modpack.')
        }
        return applyPrepared(prepared,profile,{signal,forPlay})
    }
    async function prepareForPlay({cacheOnly=false,signal}={}) {
        if(task&&kind==='index'){
            if(cacheOnly)controller?.abort()
            await task
        }
        if(task)return {ok:false,message:'Aguarde a operação do modpack em andamento.'}
        const result=await job('play',s=>prepare(s,{forPlay:true,cacheOnly}),signal)
        return {ok:result.phase==='current',message:result.message}
    }
    async function apply() {
        if(task)return {ok:false,message:'Aguarde a verificação ou instalação em andamento.'}
        const result=await job('manual',signal=>prepare(signal,{forPlay:false}))
        return {ok:result.phase==='current',message:result.message}
    }
    async function installLocal(file) {
        if(task)return {ok:false,message:'Aguarde o término da operação atual.'}
        const result=await job('local',async signal=>{
            const profile=await resolveProfile(false)
            await guard(signal,false)
            emit('checking','Conferindo o ZIP escolhido…')
            const progress=reportProgress()
            const prepared=await cacheChosenZip({sourceFile:file,cacheDir,inspect,signal,onProgress:p=>progress({...p,phase:'verifying'})})
            return applyPrepared(prepared,profile,{local:true,signal,forPlay:false})
        })
        return {ok:result.phase==='current',message:result.message}
    }
    return {init,snapshot,check,apply,installLocal,prepareForPlay,busy:()=>!!task,
        settled:()=>task||Promise.resolve(snapshot()),cancel:()=>controller?.abort()}
}
module.exports = {createPackService,httpsSource,javaBusy}
