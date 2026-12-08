'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')

const choices=require('./client-choices.cjs')
function rules(policy) {
    const map=new Map(),keys=new Set()
    if(policy?.format!==1 || !Array.isArray(policy.mods))return map
    for(const r of policy.mods){
        if(typeof r?.filename!=='string' || !/^[^/\\:\x00-\x1f]+\.jar$/i.test(r.filename) ||
            !/^[a-f0-9]{64}$/.test(r.sha256) || typeof r.optional!=='boolean' ||
            !['name','category','classification','reason'].every(k=>typeof r[k]==='string' && r[k].trim()))return new Map()
        const key=r.filename.toLowerCase()
        if(keys.has(key))return new Map()
        keys.add(key);map.set(r.filename,Object.freeze({...r}))
    }
    return map
}
const UPDATE_LOCK='.floas-smp-update'
const MARKER='floas-instance.json'
const PROFILE=Object.freeze({format:1,id:'floas-smp',name:'FloasSMP',minecraft:'1.20.1',loader:'forge-47.4.28'})
async function installedInventory(root, explicitRules) {
    try {
        // Read one committed receipt for both the hashes and the classifications.
        const {files,policies}=await require('./pack-install.cjs').filePack.ledger(root)
        if (explicitRules) return {managed:files,builds:explicitRules}
        const builds=new Map()
        for(const [rel,sha256] of files) {
            if(!rel.startsWith('mods/')) continue
            const filename=rel.slice(5), policy=policies.get(rel), optional=policy?.optional===true
            builds.set(filename,{filename,sha256,modId:policy?.modId,
                name:policy?.name || displayName(filename),category:policy?.clientOnly ? 'Só no cliente' : 'FloasSMP',
                clientOnly:policy?.clientOnly===true, optional,
                classification:optional ? 'Opcional' : 'Obrigatório',
                reason:policy?.reason || (optional ? 'O modpack permite desativar este mod.' :
                    (policy ? 'O modpack requer este mod.' : 'Atualize o modpack para consultar as opções publicadas.'))})
        }
        return {managed:files,builds}
    } catch {
        return {managed:new Map(),builds:explicitRules || new Map()}
    }
}
const fingerprint=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join('/')
async function matches(file,expected,cache,force=false) {
    const stat=await fs.lstat(file,{bigint:true})
    if(!stat.isFile()||stat.nlink!==1n||stat.size>512n*1024n*1024n)return false
    const key=pathKey(file),finger=fingerprint(stat),hit=cache.get(key)
    if(!force && hit?.finger===finger)return hit.digest===expected
    const h=createHash('sha256'),fd=await fs.open(file,'r')
    try {
        if(fingerprint(await fd.stat({bigint:true}))!==finger)return false
        for await(const chunk of fd.createReadStream({autoClose:false}))h.update(chunk)
        if(fingerprint(await fd.stat({bigint:true}))!==finger || fingerprint(await fs.lstat(file,{bigint:true}))!==finger)return false
    }finally{await fd.close()}
    const digest=h.digest('hex')
    if(cache.size>=512)cache.delete(cache.keys().next().value)
    cache.set(key,{finger,digest})
    return digest===expected
}

const pending = new Map()
const rulesError = message => Object.assign(new Error(message), { expected: true })
const safeMessage = e => e.expected ? e.message : 'Não foi possível acessar o perfil. Verifique a pasta e as permissões.'
const text = value => typeof value === 'string' ? value.trim().slice(0, 180) : ''
const pathKey = p => process.platform === 'win32' ? p.toLowerCase() : p

async function checkEntry(p, directory) {
    const stat = await fs.lstat(p)
    if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile()) ||
        pathKey(await fs.realpath(p)) !== pathKey(p)) {
        throw rulesError('Por segurança, escolha arquivos e pastas locais, sem atalhos ou links simbólicos.')
    }
    return stat
}

function baseName(filename) {
    return filename.replace(/\.disabled$/i, '')
}

function displayName(filename) {
    return filename.replace(/\.jar$/i, '').replace(/[-_ ](?:forge|neoforge|fabric|(?:mc|v)?\d).*$/i, '')
        .replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/^./, c => c.toUpperCase()) || filename
}

function profilePath(selected) {
    if (typeof selected!=='string'||!path.isAbsolute(selected)) throw rulesError('A pasta do Floas precisa ser absoluta.')
    const root=path.resolve(selected)
    if (root===path.parse(root).root) throw rulesError('A raiz do volume não é uma instância do Floas.')
    return root
}
async function identifyLunarInstance(selected) {
    const root=profilePath(selected), marker=path.join(root,MARKER)
    await checkEntry(root,true)
    let j
    try {
        if ((await checkEntry(marker,false)).size>16*1024) throw rulesError('Marcador de instância inválido.')
        j=JSON.parse((await fs.readFile(marker,'utf8')).replace(/^\uFEFF/,''))
    } catch(e) {if(e.expected)throw e; throw rulesError('Não foi possível validar floas-instance.json na pasta da instância.') }
    if (j?.format!==1 || j.id!==PROFILE.id || j.minecraft!==PROFILE.minecraft || j.loader!==PROFILE.loader)
        throw rulesError('A instância precisa ser FloasSMP, Minecraft 1.20.1 e Forge 47.4.28.')
    return {name:text(j.name)||PROFILE.name,path:root,minecraft:PROFILE.minecraft,loader:'Forge 47.4.28'}
}
async function ensureDir(dir) {
    try { await checkEntry(dir,true); return } catch(e) {if(e.code!=='ENOENT')throw e}
    const parent=path.dirname(dir)
    if (dir===parent) throw rulesError('Não foi possível criar a pasta do jogo.')
    await ensureDir(parent)
    try { await fs.mkdir(dir) } catch(e) {if(e.code!=='EEXIST')throw e}
    await checkEntry(dir,true)
}
async function ensureLunarInstance(selected) {
    const root=profilePath(selected)
    await ensureDir(root)
    const marker=path.join(root,MARKER)
    try { await fs.lstat(marker) } catch(e) {
        if (e.code!=='ENOENT')throw e
        if ((await fs.readdir(root)).length)throw rulesError('A pasta já contém arquivos e não pertence ao FloasSMP. Nenhum arquivo alterado.')
        try { await fs.writeFile(marker,JSON.stringify(PROFILE,null,2)+'\n',{flag:'wx',mode:0o600}) } catch(err){if(err.code!=='EEXIST')throw err}
    }
    const info=await identifyLunarInstance(root)
    for (const folder of ['mods','config','resourcepacks']) await ensureDir(path.join(root,folder))
    return info
}
const family=id=>id.toLowerCase().replace(/\.jar$/i,'').split(/[-_ +](?=(?:(?:mc|v)?\d|forge(?:[-_+.]|$)|neoforge(?:[-_+.]|$)|fabric(?:[-_+.]|$)))/i)[0]
async function locked(root){
    try{await fs.lstat(path.join(root,UPDATE_LOCK));return true}
    catch(e){if(e.code==='ENOENT')return false;throw e}
}
async function inspect(selected,explicitRules,cache,{target,ignoreOwnLock=false}={}) {
    const instance=await identifyLunarInstance(selected),root=instance.path,dir=path.join(root,'mods')
    await checkEntry(dir,true)
    const entries=await fs.readdir(dir,{withFileTypes:true}),familyMembers=new Map(),names=new Map()
    for(const e of entries.filter(e=>/\.jar(?:\.disabled)?$/i.test(e.name))){
        const k=baseName(e.name).toLowerCase(),fk=family(k)
        names.set(k,(names.get(k)||0)+1);if(!familyMembers.has(fk))familyMembers.set(fk,[]);familyMembers.get(fk).push(baseName(e.name))
    }
    const updating=!ignoreOwnLock && await locked(root)
    const {managed,builds}=await installedInventory(root,explicitRules),groups=new Map()
    function confirmed(filename) {
        const rule=builds.get(filename)
        return rule && managed.get('mods/'+filename)===rule.sha256 ? rule : null
    }
    for(const e of entries){
        if(!e.isFile()||!/\.jar(?:\.disabled)?$/i.test(e.name))continue
        const id=baseName(e.name),k=id.toLowerCase(),rule=builds.get(id)
        if(target!==undefined && target!==id)continue
        const enabled=id===e.name,category=rule?.category||'Não catalogado'
        let guard=''
        if(!rule)guard='Arquivo fora do catálogo do Floas. Não foi autorizado para desativação.'
        else if(names.get(k)>1 || familyMembers.get(family(k)).some(peer=>peer!==id && !(names.get(peer.toLowerCase())===1 && choices.canCoexist(confirmed(id),confirmed(peer)))))guard='Há arquivos conflitantes para este mod. Confira as versões na pasta mods.'
        else if(updating)guard='Há uma atualização em andamento ou interrompida. Aguarde antes de alterar os mods.'
        else if(managed.get('mods/'+id)!==rule.sha256)guard='O recibo de instalação não confirma esta versão do arquivo.'
        else if(rule.optional) {
            try{if(!await matches(path.join(dir,e.name),rule.sha256,cache,target!==undefined))guard='O arquivo local não corresponde ao build auditado ou possui links adicionais.'}
            catch{guard='Não foi possível verificar o arquivo local com segurança.'}
        }
        const mod={id,filename:e.name,name:rule?.name||displayName(id),category,
            classification:rule?.classification||'Fora do catálogo',reason:rule?.reason||guard,
            guard:rule?guard:'',enabled,optional:!!rule?.optional&&!guard,
            clientOnly:!!rule?.clientOnly,optionalBuild:!!rule?.optional}
        const prev=groups.get(k)
        if(!prev || (enabled&&!prev.enabled))groups.set(k,mod)
    }
    return {instance,...(target!==undefined?{rule:builds.get(target)}:{}),mods:[...groups.values()].sort((a,b)=>Number(b.optional)-Number(a.optional)||a.name.localeCompare(b.name,'pt-BR')||a.id.localeCompare(b.id))}
}

function makeInstanceTools(policy) {
    const builds=policy===undefined ? null : rules(policy),cache=new Map()
    async function readState(selected) {
        try {return await inspect(selected,builds,cache)}
        catch(e){return {instance:null,mods:[],error:safeMessage(e)}}
    }
    // Serialize with both installation paths using their existing on-disk lock.
    async function mutate(selected,id,enabled,isBusy){
        if(typeof enabled!=='boolean'||typeof id!=='string'||id.length>220||!/^[^/\\:\x00-\x1f]+\.jar$/i.test(id))throw rulesError('Este mod não está autorizado para alteração.')
        if(await isBusy())throw rulesError('Feche o jogo ou aguarde a operação atual antes de alterar os mods.')
        const {path:root}=await identifyLunarInstance(selected),lock=path.join(root,UPDATE_LOCK)
        try {await fs.mkdir(lock)}catch(e){if(e.code==='EEXIST')throw rulesError('Atualização em andamento ou interrompida. Nenhum mod foi alterado.');throw e}
        try {
            const {mods,rule}=await inspect(root,builds,cache,{target:id,ignoreOwnLock:true})
            const m=mods.find(v=>v.id===id)
            if(!m?.optional)throw rulesError(m?.guard || m?.reason || 'Mod não encontrado ou protegido.')
            if(m.enabled===enabled){
                if(rule.modId){const pref=await choices.stage(root,rule,enabled);if(pref)try{await pref.commit()}finally{await pref.discard()}}
                return
            }
            const dir=path.join(root,'mods'),src=path.join(dir,m.filename),dst=path.join(dir,enabled?id:id+'.disabled')
            await checkEntry(src,false)
            const before=await fs.lstat(src,{bigint:true})
            if(cache.get(pathKey(src))?.finger!==fingerprint(before))throw rulesError('O arquivo mudou depois da verificação. Tente novamente.')
            if(await isBusy())throw rulesError('O perfil está em uso. Nenhum mod foi alterado.')
            const pref=rule.modId?await choices.stage(root,rule,enabled):null
            try {
            // link/unlink is no-clobber on Windows and POSIX; never delete/unpack JAR contents.
            try{await fs.link(src,dst)}catch(e){
                if(e.code==='EEXIST')throw rulesError('O destino já existe; nenhum arquivo foi substituído.')
                throw rulesError('O volume não permite a troca de extensão com segurança. O arquivo original foi mantido.')
            }
            const [a,b]=await Promise.all([fs.lstat(src,{bigint:true}),fs.lstat(dst,{bigint:true})])
            if(!a.isFile()||!b.isFile()||a.dev!==before.dev||a.ino!==before.ino||b.dev!==a.dev||b.ino!==a.ino||a.size!==before.size||a.mtimeNs!==before.mtimeNs)
                throw rulesError('O arquivo mudou durante a operação. As cópias foram mantidas para conferência.')
            try{await fs.unlink(src)}catch{throw rulesError('Troca de extensão incompleta. Confira as duas versões na pasta mods.')}
            if(pref){try{await pref.commit()}catch(e){
                // The change is not acknowledged unless both the JAR name and choice are durable.
                try{await fs.link(dst,src);await fs.unlink(dst)}catch{throw rulesError('Escolha não salva. Confira as duas versões na pasta mods.')}
                throw rulesError('Não foi possível salvar a escolha; o mod voltou ao estado anterior.')
            }}
            }finally{if(pref)await pref.discard()}
        }finally{await fs.rmdir(lock)}
    }
    async function toggleMod(selected,id,enabled,isBusy=()=>false){
        const k=typeof selected==='string'?pathKey(path.resolve(selected)):''
        const task=(pending.get(k)||Promise.resolve()).catch(()=>{}).then(async()=>{
            let error
            try{await mutate(selected,id,enabled,isBusy)}catch(e){error=safeMessage(e)}
            const state=await readState(selected)
            return error?{...state,error}:state
        })
        pending.set(k,task)
        try{return await task}finally{if(pending.get(k)===task)pending.delete(k)}
    }
    return {readState,toggleMod}
}
module.exports={...makeInstanceTools(),makeInstanceTools,identifyLunarInstance,ensureLunarInstance}
