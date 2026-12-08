'use strict'
const fs = require('node:fs/promises')
const {createReadStream, createWriteStream, constants} = require('node:fs')
const path = require('node:path')
const {createHash} = require('node:crypto')
const {crc32} = require('node:zlib')
const {Transform, Writable} = require('node:stream')
const {pipeline} = require('node:stream/promises')
const yauzl = require('yauzl')
const {identifyLunarInstance} = require('./instance.cjs')
const choices = require('./client-choices.cjs')

const ID = 'floas-smp', MC = '1.20.1', LOADER = 'forge-47.4.28'
const MARK = '.floas-smp-managed.json', LOCK = '.floas-smp-update'
const MB = 1024 ** 2, MAX_TOTAL = 8 * 1024 * MB, MAX_FILE = 512 * MB, COUNT = 16000
const roots = new Set(['mods','config','defaultconfigs','resourcepacks','shaderpacks','datapacks'])
const configs = new Set(['ambientsounds-client.json','appleskin-client.toml','betterfpsdist.json',
    'cull-less-leaves.json','dynamic_fps.json','embeddium-options.json','entityculling.json',
    'mousetweaks.cfg','oculus.properties','sodium-extra-options.json','sodiumextras-client.toml'])
const shippedConfig=require('./floas-config-hashes.json')
const shippedHash=rel=>Object.hasOwn(shippedConfig,rel)?shippedConfig[rel]:null
// Ordinary audited text settings remain updateable; nonstandard assets need a new reviewed digest.
function requiresShippedHash(rel){
    if(!shippedHash(rel))return false
    try {declaredConfigs([rel]);return false}catch{return true}
}
const layouts=new Map()
const fail = s => { throw new Error(s) }
const fold = s => s.normalize('NFC').toLowerCase()
const sha = b => createHash('sha256').update(b).digest('hex')
const keyPath = p => process.platform === 'win32' ? p.toLowerCase() : p
const allowedDir = p => roots.has(p) || p === 'config/fancymenu' || p === 'config/fancymenu/assets' || p === 'config/fancymenu/customization'

function segments(rel) {
    const parts = rel.split('/')
    if (!rel || rel.length > 230 || parts.length > 16 || rel.normalize('NFC') !== rel ||
        parts.some(p => !p || p.length > 150 || /^[. ]|[. ]$/.test(p) || /[~<>:"\\|?*\x00-\x1f\x7f]/.test(p) ||
            /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])([ .]|$)/i.test(p))) fail('Nome de arquivo não permitido no ZIP.')
    return parts
}
function declaredConfigs(value) {
    if (value === undefined) return new Set()
    if (!Array.isArray(value) || value.length > 2048) fail('configFiles deve listar no máximo 2048 caminhos.')
    const out = new Set(), keys = new Set()
    for (const rel of value) {
        if (typeof rel !== 'string') fail('Caminho inválido em configFiles.')
        const parts = segments(rel)
        if (!['config','defaultconfigs'].includes(parts[0]) || parts.length < 2 ||
            !/\.(?:toml|json|json5|cfg|properties)$/i.test(rel) ||
            /(?:credential|password|passwd|secret|tokens?|(?:api|private|access|session)[-_ ]?keys?|auth|accounts?|contas?|oauth|cookie|sessions?|logins?|users?[._/]|usercache|playerdata|playerlist|whitelist|blacklist|allowlist|banned|servers?\.(?:dat|json|properties)|server[-_ ]?(?:list|data|address|ip)|hostname|connection|quer(y|ies)|discord|webhook|backup|defaultoptions|kubejs|crafttweaker|fancymenu|command|scripts?|worldedit|easymsc|keystore|certificat|bootstrap|startup|autorun|\.exe\.|\.jar\.|\.bat\.|\.sh\.)/i.test(rel)) {
            fail('Configuração não permitida em configFiles: '+rel)
        }
        const key=fold(rel)
        if (keys.has(key)) fail('Configuração duplicada em configFiles.')
        keys.add(key);out.add(rel)
    }
    return out
}
function validateConfigContent(buffer, rel) {
    if (shippedHash(rel) && sha(buffer)===shippedHash(rel)) return
    if (requiresShippedHash(rel)) fail('O conteúdo não corresponde à configuração publicada pelo Floas: '+rel)
    if (layouts.has(rel)) {
        if (sha(buffer) !== layouts.get(rel)) fail('Layout FancyMenu não corresponde à versão auditada da temporada.')
        return
    }
    let str
    try { str = new TextDecoder('utf-8',{fatal:true}).decode(buffer) } catch { fail('Configuração não é texto UTF-8: '+rel) }
    if (str.includes('\0')) fail('Configuração contém dados binários: '+rel)
    // Refuse credential/connection fields and autostart directives, even under an innocuous file name.
    const plain = str.replace(/\\u([0-9a-f]{4})/gi,(_,n)=>String.fromCharCode(parseInt(n,16)))
    if (/(?:password|passwd|senha|api[-_ ]?key|secret|private[-_ ]?key|token|session[-_ ]?(?:id|key)|access[-_ ]?key|credential|cookie|user[-_ ]?(?:name|id)|accounts?(?:[-_ ]?(?:id|name))?|servers?[-_ ]?(?:ip|address|list)|hostname|webhook|oauth|rcon|(?:shell[-_ ]?)?command|(?:startup|executable)[-_ ]?(?:file|path)?|script[-_ ]?(?:path|file))\s*["']?\s*[:=]|-----BEGIN[ A-Z]*PRIVATE KEY-----|https?:\/\/[^/\s]+:[^/\s]+@/i.test(plain)) {
        fail('Configuração contém dados privados, conexão ou instrução executável: '+rel)
    }
}
function allowedFile(rel, declared) {
    const [root, file] = segments(rel)
    if (layouts.has(rel) || shippedHash(rel)) return true
    const direct = rel.split('/').length === 2
    if (root === 'mods') return direct && /\.jar$/i.test(file)
    if (root === 'resourcepacks' && !direct) return /^resourcepacks\/[^/]+\/(?:pack\.(?:mcmeta|png)|assets\/.+\.(?:png|mcmeta|json|ogg|ttf|otf|properties|txt|lang|vsh|fsh|glsl|bin|jem|jpm|bbmodel))$/i.test(rel)
    if (['datapacks','resourcepacks','shaderpacks'].includes(root)) return direct && /\.zip$/i.test(file)
    if (root === 'config' || root === 'defaultconfigs') {
        if (declared?.has(rel)) return true
        if (direct) return configs.has(fold(file)) || (root === 'defaultconfigs' && file === 'forge-server.toml')
        return root === 'config' && /^config\/fancymenu\/assets\/[^/]+\.png$/i.test(rel)
    }
    return false
}
async function downloadEntry(zip, entry, dest, max) {
    if (entry.uncompressedSize > max) fail('Um arquivo excede o limite do pacote.')
    let count = 0, crc = 0
    const h = createHash('sha256'), parts = []
    const meter = new Transform({transform(chunk, enc, cb) {
        count += chunk.length
        if (count > max || count > entry.uncompressedSize) return cb(new Error('Expansão inesperada de arquivo do ZIP.'))
        crc = crc32(chunk, crc); h.update(chunk); cb(null, chunk)
    }})
    const source = await zip.openReadStreamPromise(entry)
    const sink = dest ? createWriteStream(dest, {flags:'wx',mode:0o600}) :
        new Writable({write(chunk, enc, cb) { if(dest!==false) parts.push(chunk); cb() }})
    await pipeline(source, meter, sink)
    if (count !== entry.uncompressedSize || crc !== entry.crc32) fail('O ZIP está corrompido (CRC ou tamanho divergente).')
    return dest || dest===false ? h.digest('hex') : Buffer.concat(parts)
}

async function withZip(zipPath, fn) {
    if (typeof zipPath !== 'string' || !path.isAbsolute(zipPath)) fail('Selecione um arquivo ZIP local.')
    const stat = await fs.lstat(zipPath)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_TOTAL) fail('Arquivo ZIP inválido ou maior que 8 GiB.')
    const zip = await yauzl.openPromise(zipPath, {autoClose:false, strictFileNames:true, validateEntrySizes:true})
    try {
        const all = new Map(), tree = new Map(), dirs = [], entries = []
        let expanded = 0, n = 0
        if (zip.entryCount > COUNT) fail('ZIP com mais de 16.000 entradas.')
        for await (const e of zip.eachEntry()) {
            if (++n > COUNT) fail('O pacote excede o limite de entradas.')
            const dir = e.fileName.endsWith('/'), rel = dir ? e.fileName.slice(0,-1) : e.fileName
            const parts = segments(rel), unixKind = (e.externalFileAttributes >>> 16) & 0xf000
            if (unixKind && unixKind !== (dir ? 0x4000 : 0x8000) || (e.externalFileAttributes & 0x400) ||
                e.isEncrypted() || ![0,8].includes(e.compressionMethod) || (dir && e.uncompressedSize !== 0)) {
                fail('Links, dispositivos, criptografia ou formato de compressão não permitidos no ZIP.')
            }
            expanded += e.uncompressedSize
            if (expanded > MAX_TOTAL || e.uncompressedSize > MAX_FILE || e.uncompressedSize > 1000 * Math.max(1,e.compressedSize)) {
                fail('O pacote excede os limites seguros de tamanho ou expansão.')
            }
            if (all.has(fold(rel))) fail('Caminhos duplicados no ZIP.')
            all.set(fold(rel), e)
            for (let i=1;i<=parts.length;i++) {
                const name = parts.slice(0,i).join('/'), key = fold(name)
                const directory = i < parts.length || dir, prev = tree.get(key)
                if (prev && (prev.name !== name || prev.directory !== directory)) fail('Caminho ambíguo no ZIP.')
                tree.set(key, {name, directory})
            }
            if (dir) dirs.push(rel); else entries.push(e)
        }
        const lunar = all.get('floas-pack.json')
        if (!lunar) {
            // This layout has no version metadata: it is a manual T3 pack, not an
            // arbitrary profile backup. The compatible destination is still checked.
            if (dirs.some(d=>!roots.has(d.split('/')[0])) ||
                entries.some(e=>!e.fileName.includes('/') || !roots.has(e.fileName.split('/')[0]))) {
                fail('Pasta compactada inválida: contém itens fora das seis pastas permitidas.')
            }
            const data=[], declared=new Set()
            let skipped=0
            for (const entry of entries) {
                const rel=entry.fileName
                let extra=false
                if (!allowedFile(rel)) {
                    if (!configFile(rel) || declared.size>=2048) {skipped++;continue}
                    try { declaredConfigs([rel]);extra=true } catch {skipped++;continue}
                }
                if (configFile(rel)) {
                    const png=/\.png$/i.test(rel)
                    if (entry.uncompressedSize>(png?16*MB:2*MB)) {skipped++;continue}
                    if (!png) {
                        // CRC errors are fatal; only policy exclusions are skipped.
                        const bytes=await downloadEntry(zip,entry,null,2*MB)
                        try { validateConfigContent(bytes,rel) } catch {skipped++;continue}
                    }
                }
                if (extra) declared.add(rel)
                data.push(entry)
            }
            if (!data.some(e=>e.fileName.startsWith('mods/'))) fail('O ZIP sem manifesto precisa conter pelo menos um mods/*.jar.')
            return await fn(zip,{type:'lunar',layout:'folders',minecraft:MC,loader:LOADER,files:data.length,skipped},data,declared)
        }
        if (lunar.fileName !== 'floas-pack.json') fail('Nome do manifesto Floas inválido.')
        const buf = await downloadEntry(zip,lunar,null,2*MB)
        let j
        try { j = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/,'')) } catch { fail('Manifesto do ZIP não é JSON válido.') }
        if (j?.format !== 1 || j.id !== ID || j.minecraft !== MC || j.loader !== LOADER) fail('O pacote não corresponde ao FloasSMP / Forge 47.4.28.')
        const declared = declaredConfigs(j.configFiles)
        const declaredDirs = new Set()
        for (const rel of declared) {
            if (all.get(fold(rel))?.fileName !== rel) fail('Configuração declarada não encontrada no pacote: '+rel)
            const parts = rel.split('/')
            for (let i=1;i<parts.length;i++) declaredDirs.add(parts.slice(0,i).join('/'))
        }
        if (dirs.some(d => !allowedDir(d) && !declaredDirs.has(d))) fail('O pacote contém uma pasta fora da lista permitida.')
        const data = entries.filter(e => e !== lunar)
        for (const e of data) {
            if (!allowedFile(e.fileName,declared)) fail('Conteúdo não permitido no pacote: ' + e.fileName)
            if (e.fileName.startsWith('config/') || e.fileName.startsWith('defaultconfigs/')) {
                if (e.uncompressedSize > (/\.png$/i.test(e.fileName) ? 16*MB : 2*MB)) fail('Arquivo de configuração muito grande.')
            }
        }
        if (!data.some(e => e.fileName.startsWith('mods/'))) fail('O pacote precisa conter ao menos um mod em mods/.')
        return await fn(zip,{type:'lunar',minecraft:MC,loader:LOADER,files:data.length},data,declared)
    } finally { zip.close() }
}

async function inspectPack(zipPath,{verifyContent=false}={}) {
    return withZip(zipPath,async (zip,info,entries)=>{
        if(verifyContent) for(const entry of entries) {
            const rel=entry.fileName
            if(configFile(rel) && !/\.png$/i.test(rel))
                validateConfigContent(await downloadEntry(zip,entry,null,2*MB),rel)
            else await downloadEntry(zip,entry,false,MAX_FILE) // stream CRC/size check without retaining large jars
        }
        return info
    })
}
async function exists(p) {
    try { return await fs.lstat(p) } catch (e) { if (e.code === 'ENOENT') return null; throw e }
}
async function checked(p, kind) {
    const st = await exists(p)
    if (!st) return null
    if (st.isSymbolicLink() || (kind === 'dir' ? !st.isDirectory() : !st.isFile()) ||
        keyPath(await fs.realpath(p)) !== keyPath(p)) fail('Link ou tipo de arquivo inseguro no perfil: ' + path.basename(p))
    return st
}
async function rootFor(selected) {
    return (await identifyLunarInstance(selected)).path
}
async function ledger(root) {
    const p = path.join(root,MARK), st = await checked(p,'file')
    const files = new Map(), policies = new Map(), modIds = new Set()
    if (!st) return {files,policies,hash:null}
    if (st.size > 8*MB) fail('Registro de instalação inválido.')
    const raw = await fs.readFile(p), j = JSON.parse(raw.toString('utf8'))
    if (j?.format !== 1 || j.id !== ID || !Array.isArray(j.files) || j.files.length > COUNT) fail('Registro de instalação incompatível.')
    const keys = new Set(), declared = declaredConfigs(j.configFiles)
    for (const entry of j.files) {
        if (!entry || typeof entry.path !== 'string' || !allowedFile(entry.path,declared) ||
            !/^[a-f0-9]{64}$/.test(entry.sha256) || keys.has(fold(entry.path))) fail('Registro de instalação corrompido.')
        const policy = choices.metadata(entry)
        if (policy.optional !== undefined) policies.set(entry.path,policy)
        if (policy.modId && modIds.has(policy.modId)) fail('modId duplicado no registro de instalação.')
        if (policy.modId) modIds.add(policy.modId)
        keys.add(fold(entry.path)); files.set(entry.path,entry.sha256)
    }
    return {files,policies,hash:sha(raw)}
}
async function isManagedProfile(selected) {
    try {
        const root=await rootFor(selected)
        if (await exists(path.join(root,LOCK))) return false
        const {files,hash}=await ledger(root)
        const jars=[...files.keys()].filter(rel=>rel.startsWith('mods/'))
        if(!hash || !jars.length) return false
        for (const rel of jars) {
            const active=(await target(root,rel)).stat, disabled=(await target(root,rel+'.disabled')).stat
            if (!!active===!!disabled || !(active||disabled).size) return false
        }
        return true
    } catch { return false }
}
async function fileHash(p,signal) {
    const h = createHash('sha256')
    if((await fs.stat(p)).size>MAX_FILE)fail('Arquivo local excede o limite de verificação.')
    let size=0
    for await (const c of createReadStream(p,{signal})) {
        if((size+=c.length)>MAX_FILE)fail('Arquivo local excede o limite de verificação.')
        h.update(c)
    }
    return h.digest('hex')
}
async function target(root, rel, makeDirs) {
    let dir = root
    const bits = rel.split('/')
    for (const bit of bits.slice(0,-1)) {
        dir = path.join(dir,bit)
        if (!(await checked(dir,'dir')) && makeDirs) {
            await fs.mkdir(dir); makeDirs.push(dir)
        }
    }
    const p = path.join(root,...bits)
    const stat = await checked(p,'file')
    return {p,stat}
}
async function current(root,rel,signal) {
    const active = await target(root,rel)
    if (rel.startsWith('mods/')) {
        const off = await target(root,rel+'.disabled')
        if (active.stat && off.stat) fail('Mod com arquivos ativado e desativado ao mesmo tempo: ' + rel)
        if (off.stat) return {rel:rel+'.disabled',hash:await fileHash(off.p,signal)}
    }
    return {rel,hash:active.stat ? await fileHash(active.p,signal) : null}
}
const family = rel => fold(path.posix.basename(rel).replace(/\.jar(?:\.disabled)?$/i,'').split(/[-_ +](?=(?:(?:mc|v)?\d|forge(?:[-_+.]|$)|neoforge(?:[-_+.]|$)|fabric(?:[-_+.]|$)))/i)[0])
const configFile = rel => rel.startsWith('config/') || rel.startsWith('defaultconfigs/')
const auditedHash=rel=>layouts.get(rel)
const editableConfig=rel=>configFile(rel)&&!auditedHash(rel)&&!/\.png$/i.test(rel)

async function installPack(zipPath,selected,onProgress = () => {}) {
    return withZip(zipPath, (zip,info,data,declared) => applyPack(selected,onProgress,info,declared,async stage=>{
        const incoming = new Map()
        for (const [i,e] of data.entries()) {
            const file = path.join(stage,String(i))
            const hash = await downloadEntry(zip,e,file,MAX_FILE)
            if (configFile(e.fileName) && !/\.png$/i.test(e.fileName)) validateConfigContent(await fs.readFile(file),e.fileName)
            incoming.set(e.fileName,{file,hash})
            await onProgress({phase:'staging',done:i+1,total:data.length})
        }
        return incoming
    }))
}

// A single journal, lock, conflict policy and commit/undo path for both source formats.
// The file index supplies checksums up front; fetch only planned writes, before committing.
async function applyPack(selected,onProgress,info,declared,prepare,stageWrites,signal) {
        const root = await rootFor(selected), lock = path.join(root,LOCK), before = await ledger(root)
        try { await fs.mkdir(lock) } catch (e) {
            if (e.code === 'EEXIST') fail('Instalação em andamento ou interrompida. Feche o jogo e verifique '+lock+'; preserve os backups e consulte journal.json antes de tentar novamente.')
            throw e
        }
        const stage = path.join(lock,'stage'), backup = path.join(lock,'backup')
        const applied = [], builtDirs = []
        let preserveLock = false, committed = false
        try {
            const fresh = await ledger(root)
            if (fresh.hash !== before.hash) fail('O perfil mudou. Tente novamente.')
            await fs.mkdir(stage); await fs.mkdir(backup)
            signal?.throwIfAborted()
            const incoming = await prepare(stage), disabledChoices=await choices.read(root)
            const mods = path.join(root,'mods'), local = (await checked(mods,'dir')) ? await fs.readdir(mods) : []
            const byFamily = new Map(), previouslyOff = new Set()
            for (const f of local.filter(n=>/\.jar(?:\.disabled)?$/i.test(n))) {
                const canonical = 'mods/'+f.replace(/\.disabled$/i,'')
                const k=family(canonical)
                if (!byFamily.has(k)) byFamily.set(k,[])
                const off=/\.disabled$/i.test(f)
                byFamily.get(k).push({canonical,off})
                const oldId = before.policies.get(canonical)?.modId
                if (off && oldId) previouslyOff.add(oldId)
            }
            const plans = [], next = [], seen = new Map(), releaseRules = new Map()
            for (const [rel, add] of incoming) {
                if (!rel.startsWith('mods/')) continue
                // A ZIP may inherit a previously installed site rule only for identical bytes.
                const policy = add.item ? {optional:false,...choices.metadata(add.item)} :
                    (before.files.get(rel)===add.hash ? before.policies.get(rel) : undefined)
                releaseRules.set(rel,{filename:rel.slice(5),...policy})
            }
            const incomingFamilies = new Set([...incoming.keys()].filter(k=>k.startsWith('mods/')).map(family))
            const result = {type:'lunar',installed:0,updated:0,removed:0,preserved:0}
            if (info.layout==='folders') Object.assign(result,{layout:'folders',skipped:info.skipped})
            const candidates=new Set([...before.files.keys(), ...incoming.keys()])
            let verified=0
            for (const rel of candidates) {
                signal?.throwIfAborted()
                if (seen.has(fold(rel)) && seen.get(fold(rel)) !== rel) fail('Mudança ambígua de maiúsculas no caminho: '+rel)
                seen.set(fold(rel),rel)
                const was = before.files.get(rel), add = incoming.get(rel), now = await current(root,rel,signal)
                if(stageWrites) await onProgress({phase:'verifying',done:++verified,total:candidates.size})
                if (!add) {
                    if (!now.hash) continue
                    if (now.hash !== was) {
                        const replacingMod=rel.startsWith('mods/') && incomingFamilies.has(family(rel))
                        if(stageWrites && (replacingMod || auditedHash(rel))) {
                            plans.push({rel:now.rel,expected:now.hash,add:null}); result.removed++; continue
                        }
                        if(replacingMod)fail('Mod gerenciado editado localmente; remova o conflito antes de atualizar: '+rel)
                        result.preserved++; continue
                    }
                    plans.push({rel:now.rel,expected:was,add:null}); result.removed++; continue
                }
                if (now.hash && !was) {
                    if (now.hash !== add.hash && !(stageWrites ? editableConfig(rel) : configFile(rel))) fail('Conflito com arquivo local nunca gerenciado: '+rel)
                    if (!rel.startsWith('mods/')) {
                        if (stageWrites && auditedHash(rel) && now.hash === add.hash) next.push({path:rel,sha256:add.hash})
                        result.preserved++; continue // Never adopt user settings or personal packs.
                    }
                    // Identical distributed JAR. Continue so a newly adopted required mod is enabled.
                }
                if (now.hash && was && now.hash !== was && (!stageWrites || editableConfig(rel))) {
                    if (!configFile(rel)) fail('Arquivo gerenciado editado localmente: '+rel)
                    result.preserved++; continue
                }
                const rule=releaseRules.get(rel)
                let actual = now.rel
                if (rel.startsWith('mods/') && !now.hash) {
                    // Distinct projects can have the same filename prefix (main mod and shader addon).
                    // Only ignore peers present together with verified builds in BOTH the release and receipt.
                    const peers = (byFamily.get(family(rel)) || []).filter(x => {
                        if(x.canonical===rel)return false
                        const p=incoming.get(x.canonical)
                        return !(p && p.hash===before.files.get(x.canonical) &&
                            choices.canCoexist(releaseRules.get(rel),releaseRules.get(x.canonical)))
                    })
                    if (peers.some(x=>!before.files.has(x.canonical) || incoming.has(x.canonical))) fail('Conflito com outra versão local do mod: '+rel)
                    const inheritOff=peers.some(peer=>{
                        const oldId=before.policies.get(peer.canonical)?.modId
                        return peer.off && (!rule?.modId || !oldId || oldId===rule.modId)
                    })
                    if(inheritOff) actual = rel+'.disabled'
                }
                const receipt={path:rel,sha256:add.hash}
                if (rule && rule.optional !== undefined) {
                    const {filename,...policy}=rule
                    Object.assign(receipt,policy)
                    const off=policy.optional && (actual.endsWith('.disabled') ||
                        disabledChoices.has(policy.modId) || previouslyOff.has(policy.modId))
                    actual=off ? rel+'.disabled' : rel
                }
                const reposition=!!now.hash && now.rel!==actual
                if(reposition) {
                    if(stageWrites && now.hash===add.hash) {
                        // Moving a valid local JAR between states needs no network transfer.
                        add.file=path.join(stage,'reused-'+plans.length)
                        await fs.copyFile((await target(root,now.rel)).p,add.file,constants.COPYFILE_EXCL)
                        if(await fileHash(add.file,signal)!==add.hash) fail('O arquivo mudou durante a atualização: '+rel)
                    }
                    plans.push({rel:now.rel,expected:now.hash,add:null})
                }
                next.push(receipt)
                if (!reposition && now.hash === add.hash) { result.preserved++; continue }
                plans.push({rel:actual,expected:reposition?null:now.hash,add})
                if (now.hash) result.updated++; else result.installed++
            }
            if(stageWrites) Object.assign(result,await stageWrites(stage,plans.filter(p=>p.add && !p.add.file).map(p=>p.add)),{layout:'files'})
            signal?.throwIfAborted()
            const nextBytes = Buffer.from(JSON.stringify({format:1,id:ID,configFiles:next.filter(e=>declared.has(e.path)).map(e=>e.path),files:next},null,2)+'\n','utf8')
            if(!plans.length && sha(nextBytes)===before.hash) return result
            const marker = path.join(stage,'new-marker')
            await fs.writeFile(marker,nextBytes,{flag:'wx'})
            plans.push({rel:MARK,expected:before.hash,add:{file:marker,hash:sha(nextBytes)}})
            await fs.writeFile(path.join(lock,'journal.json'),JSON.stringify({
                format:1,id:ID,root,steps:plans.map((p,i)=>({path:p.rel,old:p.expected,new:p.add?.hash||null,backup:'backup/'+i})),
                recovery:'Se o app encerrou durante a gravação, preserve esta pasta, o marcador e os arquivos. Compare SHA-256 antes de restaurar cada backup na ordem inversa; não substitua arquivos locais divergentes.'
            },null,2),{flag:'wx'})
            for (const [i,p] of plans.entries()) {
                signal?.throwIfAborted()
                // Never publish over an unverified destination, including on a race.
                const dst = await target(root,p.rel,builtDirs)
                if ((dst.stat ? await fileHash(dst.p) : null) !== p.expected) fail('Arquivo mudou durante a instalação: '+p.rel)
                const undo = {rel:p.rel,back:path.join(backup,String(i)),saved:false,newHash:null}
                applied.push(undo)
                if (dst.stat) {
                    await fs.rename(dst.p,undo.back); undo.saved=true
                    if (await fileHash(undo.back) !== p.expected) fail('Arquivo alterado durante a atualização: '+p.rel)
                }
                if (p.add) {
                    await fs.copyFile(p.add.file,dst.p,constants.COPYFILE_EXCL); undo.newHash=p.add.hash
                }
                if (p.rel !== MARK) await onProgress({phase:'applying',done:i+1,total:plans.length-1})
            }
            committed=true
            return result
        } catch (error) {
            try {
                for (const undo of applied.reverse()) {
                    const dst = await target(root,undo.rel)
                    if (undo.newHash) {
                        if (!dst.stat || await fileHash(dst.p) !== undo.newHash) fail('Arquivo local mudou durante a reversão.')
                        await fs.unlink(dst.p)
                    }
                    if (undo.saved) {
                        await fs.copyFile(undo.back,dst.p,constants.COPYFILE_EXCL)
                    }
                }
                for (const dir of builtDirs.reverse()) {
                    try { await fs.rmdir(dir) } catch (e) { if (e.code !== 'ENOTEMPTY' && e.code !== 'ENOENT') throw e }
                }
            } catch (undoError) {
                preserveLock=true
                throw new Error('Reversão interrompida. Backups e journal preservados em '+lock+'. '+undoError.message,{cause:error})
            }
            throw error
        } finally {
            if (!preserveLock) {
                try { await fs.rm(lock,{recursive:true,force:true}) }
                catch (e) { if (committed) fail('Pacote aplicado; confira a pasta temporária antes de continuar: '+lock); throw e }
            }
        }
}
module.exports = {inspectPack,installPack,isManagedProfile,publicationZip:{withZip,downloadEntry,validateConfigContent},
    filePack:{ID,MC,LOADER,MAX_TOTAL,MAX_FILE,COUNT,fold,shippedHash,requiresShippedHash,segments,declaredConfigs,allowedFile,validateConfigContent,configFile,editableConfig,auditedHash,applyPack,
        rootFor,ledger,LOCK,exists,current,target}}
