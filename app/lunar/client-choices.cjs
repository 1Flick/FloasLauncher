'use strict'
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto')
const PREF='.floas-client-mods.json'
const MAX_CHOICES=16000
const validID=s=>typeof s==='string' && /^[a-z][a-z0-9_]{1,63}$/.test(s)
const validFile=s=>typeof s==='string' && /^[^/\\:\x00-\x1f]{1,220}\.jar$/i.test(s)
const fail=m=>{throw Object.assign(new Error(m),{expected:true})}

// The installed receipt stores the policy alongside the hash of each managed JAR.
const fields = ['optional', 'modId', 'name', 'clientOnly', 'reason', 'performanceClass', 'performanceCost']
function metadata(row) {
    if (!fields.some(key => Object.hasOwn(row, key))) return {}
    if (!row.path.startsWith('mods/') || !validFile(row.path.slice(5))) fail('Política de opcionais só é válida para mods.')
    if (typeof row.optional !== 'boolean') fail('O campo optional do mod deve ser booleano.')
    if ((row.optional || row.modId !== undefined) && !validID(row.modId)) fail('modId inválido no índice de mods.')
    if (row.clientOnly !== undefined && typeof row.clientOnly !== 'boolean') fail('clientOnly inválido no índice de mods.')
    if (row.performanceClass !== undefined && !['cosmetic', 'utility'].includes(row.performanceClass)) fail('Classe de desempenho inválida.')
    if (row.performanceCost !== undefined && !['low', 'medium', 'high'].includes(row.performanceCost)) fail('Custo de desempenho inválido.')
    if ((row.performanceClass !== undefined || row.performanceCost !== undefined) && !(row.optional === true && row.clientOnly === true)) fail('Otimização automática só é permitida para mods opcionais de cliente.')
    for (const [key, limit] of [['name', 160], ['reason', 512]]) {
        if (row[key] !== undefined && (typeof row[key] !== 'string' || !row[key].trim() ||
            row[key].length > limit || /[\x00-\x1f\x7f]/.test(row[key]))) fail('Texto inválido na política de mods.')
    }
    return Object.fromEntries(fields.filter(key => row[key] !== undefined).map(key => [key, row[key]]))
}
function canCoexist(left, right) {
    return !!(left && right && left.filename !== right.filename &&
        (!left.modId || !right.modId || left.modId !== right.modId))
}
async function read(root){
    const p=path.join(root,PREF)
    let stat
    try{stat=await fs.lstat(p)}catch(e){if(e.code==='ENOENT')return new Map();throw e}
    if(!stat.isFile()||stat.nlink!==1||stat.size>8*1024*1024)fail('Preferências de mods inválidas. O arquivo original foi preservado.')
    const doc=JSON.parse(await fs.readFile(p,'utf8')),m=new Map()
    if(doc?.format!==1||!Array.isArray(doc.disabled)||doc.disabled.length>MAX_CHOICES)fail('Preferências de mods inválidas.')
    for(const row of doc.disabled){
        if(!validID(row?.modId)||!validFile(row.filename)||m.has(row.modId))fail('Preferências de mods inválidas.')
        m.set(row.modId,row.filename)
    }
    return m
}
async function stage(root,mod,enabled){
    const data=await read(root)
    if(enabled?!data.has(mod.modId):data.get(mod.modId)===mod.filename)return null
    if(enabled)data.delete(mod.modId);else data.set(mod.modId,mod.filename)
    if(data.size>MAX_CHOICES)fail('Limite de preferências de mods atingido.')
    const dst=path.join(root,PREF),tmp=path.join(root,'.floas-prefs-'+randomUUID()+'.tmp')
    await fs.writeFile(tmp,JSON.stringify({format:1,disabled:[...data].sort(([a],[b])=>a.localeCompare(b)).map(([modId,filename])=>({modId,filename}))})+'\n',{flag:'wx',mode:0o600})
    return {commit:()=>fs.rename(tmp,dst),discard:()=>fs.rm(tmp,{force:true})}
}
module.exports = {metadata, canCoexist, read, stage}
