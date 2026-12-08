'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const {identifyLunarInstance}=require('./instance.cjs')
const { createHash, randomUUID } = require('node:crypto')

const codes = {fullscreen:'fullscreen',renderDistance:'renderDistance',masterVolume:'soundCategory_master'}
const defaults = {fullscreen:false,renderDistance:12,masterVolume:1}
const allowedFolders = {instance:'',mods:'mods',screenshots:'screenshots',logs:'logs'}
const same = (a,b) => process.platform==='win32' ? a.toLowerCase()===b.toLowerCase() : a===b
const fail = message => {throw new Error(message)}
async function safeItem(file,directory) {
    const st=await fs.lstat(file)
    if(st.isSymbolicLink() || !(directory?st.isDirectory():st.isFile()) || !same(await fs.realpath(file),file)) fail('Escolha uma pasta local sem links ou atalhos.')
    return st
}
async function profileRoot(value){
    return (await identifyLunarInstance(value)).path
}
const sum = bytes=>createHash('sha256').update(bytes).digest('hex')
async function load(root) {
    const file=path.join(root,'options.txt')
    let raw=Buffer.alloc(0), exists=false
    try {
        const st=await safeItem(file,false)
        if(st.size>2*1024*1024) fail('options.txt é grande demais para editar com segurança.')
        raw=await fs.readFile(file)
        exists=true
    } catch(e){if(e.code!=='ENOENT')throw e}
    if(raw.includes(0)) fail('O formato de options.txt não é compatível.')
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw)
    return {file,text,revision:exists?sum(raw):'new'}
}
function readValues(text){
    const kv=new Map()
    for (const line of text.replace(/^\uFEFF/,'').split(/\r?\n/)) {
        const i=line.indexOf(':'); if(i>0) kv.set(line.slice(0,i),line.slice(i+1))
    }
    const n=(key,min,max,fallback)=>{
        if(!kv.has(key)||!kv.get(key).trim()) return fallback
        const v=Number(kv.get(key));return Number.isFinite(v)&&v>=min&&v<=max?v:fallback
    }
    return {fullscreen:kv.get(codes.fullscreen)==='true',renderDistance:n(codes.renderDistance,2,32,defaults.renderDistance),
        masterVolume:n(codes.masterVolume,0,1,defaults.masterVolume)}
}
async function gameSettings(profile) {
    try {
        const {text,revision}=await load(await profileRoot(profile))
        return {ok:true,...readValues(text),revision}
    }catch(e){return {ok:false,detail:e.code?'Não foi possível ler as opções do perfil.':e.message}}
}
function merged(text,values) {
    const nl=text.includes('\r\n')?'\r\n':'\n', bom=text.startsWith('\uFEFF')?'\uFEFF':''
    // Split WITH line terminators, retaining all non-target bytes and unknown mod options.
    const parts=text.slice(bom.length).match(/[^\n]*\n|[^\n]+$/g)||[]
    const missing=new Set(Object.values(codes)), valid=new Map(Object.entries(codes).map(([k,code])=>[code,String(values[k])]))
    let out=bom+parts.map(line=>{
        const i=line.indexOf(':'),key=i<0?'':line.slice(0,i)
        if(!valid.has(key))return line
        missing.delete(key)
        const ending=line.endsWith('\r\n')?'\r\n':line.endsWith('\n')?'\n':''
        return key+':'+valid.get(key)+ending
    }).join('')
    if(missing.size&&out.length>bom.length&&!out.endsWith('\n'))out+=nl
    for(const k of missing)out+=k+':'+valid.get(k)+nl
    return out
}
async function saveGameSettings(profile,request,{isBusy=async()=>false}={}) {
    let tmp
    try {
        const {fullscreen,renderDistance,masterVolume,revision}=request||{}
        if(typeof fullscreen!=='boolean'||!Number.isInteger(renderDistance)||renderDistance<2||renderDistance>32||!Number.isFinite(masterVolume)||masterVolume<0||masterVolume>1) fail('Opções inválidas: use 2–32 chunks e volume de 0 a 100%.')
        const root=await profileRoot(profile)
        if(await isBusy()) fail('Feche o Minecraft e os processos Java antes de salvar as opções.')
        const old=await load(root)
        if(revision!=null && revision!==old.revision) fail('O jogo alterou options.txt. Reabra Jogo e confira os valores antes de salvar.')
        const next=Buffer.from(merged(old.text,{fullscreen,renderDistance,masterVolume}))
        if(sum(next)!==old.revision) {
            tmp=path.join(root,'.lunar-options-'+randomUUID()+'.tmp')
            await fs.writeFile(tmp,next,{flag:'wx',mode:0o600})
            if((await load(root)).revision!==old.revision) fail('options.txt mudou durante a gravação. Nenhuma opção foi substituída.')
            await fs.rename(tmp,old.file); tmp=null
        }
        return {ok:true,message:'Opções salvas. Elas valem na próxima abertura do jogo.',revision:sum(next)}
    }catch(e){return {ok:false,message:e.code?'Não foi possível gravar as opções na pasta do perfil.':e.message}}
    finally{if(tmp) await fs.rm(tmp,{force:true}).catch(()=>{})}
}
async function openFolder(profile,kind,shell) {
    try {
        if(!Object.hasOwn(allowedFolders,kind))fail('Atalho de pasta inválido.')
        const root=await profileRoot(profile),dir=path.join(root,allowedFolders[kind])
        await safeItem(dir,true)
        const err=await shell.openPath(dir)
        return err?{ok:false,message:'Não foi possível abrir a pasta.'}:{ok:true,message:'Pasta aberta.'}
    }catch(e){return {ok:false,message:e.code==='ENOENT'?'Essa pasta ainda não foi criada pelo jogo.':e.code?'Não foi possível acessar a pasta.':e.message}}
}

async function runtimeInfo(profile,version) {
    const info={memoryGiB:Math.round(os.totalmem()/1024**3*10)/10,platform:({win32:'Windows',darwin:'macOS',linux:'Linux'})[process.platform]+' '+process.arch,
        version,javaVersion:null,javaDetail:'Java do sistema não identificado; o launcher prepara o runtime do jogo.',memoryProfile:'Não identificado'}
    const dirs=new Set([process.env.JAVA_HOME,...(process.env.PATH||'').split(path.delimiter)
        .filter(d=>path.basename(d).toLowerCase()==='bin'&&/java|jdk|adoptium|temurin|openjdk/i.test(d)).map(d=>path.dirname(d))].filter(Boolean))
    for(const home of dirs) {
        try{
            const release=path.join(home,'release'),st=await fs.stat(release);if(!st.isFile()||st.size>64*1024)continue
            const v=(await fs.readFile(release,'utf8')).match(/^JAVA_VERSION="([\w.+_-]{1,60})"/m)?.[1]
            if(v){info.javaVersion=v;info.javaDetail='Java detectado no sistema; o runtime usado para jogar é gerenciado pelo launcher.';break}
        }catch{}
    }
    try{
        await profileRoot(profile)
        info.memoryProfile='Gerenciada pelo launcher'
    }catch{}
    return info
}

// Apply only graphics-related vanilla keys. Never replace the player's keybinds,
// controls, resource packs, language, audio or mod settings.
async function applyPerformanceOptions(profile,preset) {
    const root=await profileRoot(profile),old=await load(root)
    const changes={
        renderDistance:preset.renderDistance,
        simulationDistance:preset.simulationDistance,
        particles:preset.particles,
        graphicsMode:preset.graphicsMode==='fast'?0:1,
        entityDistanceScaling:preset.entityDistanceScaling
    }
    if(!Number.isInteger(changes.renderDistance)||changes.renderDistance<2||changes.renderDistance>32||
       !Number.isInteger(changes.simulationDistance)||changes.simulationDistance<2||changes.simulationDistance>32||
       ![0,1,2].includes(changes.particles)||!Number.isFinite(changes.entityDistanceScaling)||
       changes.entityDistanceScaling<0.5||changes.entityDistanceScaling>5)fail('Preset de vídeo inválido.')
    const nl=old.text.includes('\r\n')?'\r\n':'\n',bom=old.text.startsWith('\uFEFF')?'\uFEFF':''
    const parts=old.text.slice(bom.length).match(/[^\n]*\n|[^\n]+$/g)||[]
    const keys=new Map(Object.entries(changes).map(([key,value])=>[key,String(value)]))
    let out=bom+parts.map(line=>{
        const colon=line.indexOf(':'),key=colon<0?'':line.slice(0,colon)
        if(!keys.has(key))return line
        const ending=line.endsWith('\r\n')?'\r\n':line.endsWith('\n')?'\n':''
        const value=keys.get(key);keys.delete(key)
        return key+':'+value+ending
    }).join('')
    if(keys.size&&out.length>bom.length&&!out.endsWith('\n'))out+=nl
    for(const [key,value] of keys)out+=key+':'+value+nl
    const next=Buffer.from(out)
    if(sum(next)===old.revision)return {changed:false}
    const tmp=path.join(root,'.floas-performance-'+randomUUID()+'.tmp')
    try{
        await fs.writeFile(tmp,next,{flag:'wx',mode:0o600})
        if((await load(root)).revision!==old.revision)fail('options.txt mudou durante a otimização.')
        await fs.rename(tmp,old.file)
    }finally{await fs.rm(tmp,{force:true}).catch(()=>{})}
    return {changed:true}
}

module.exports={gameSettings,saveGameSettings,applyPerformanceOptions,openFolder,runtimeInfo}
