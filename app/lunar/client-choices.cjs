'use strict'
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto')
const PREF='.floas-client-mods.json'
const validID=s=>typeof s==='string' && /^[a-z][a-z0-9_]{1,63}$/.test(s)
const validFile=s=>typeof s==='string' && /^[^/\\:\x00-\x1f]{1,220}\.jar$/i.test(s)
const fail=m=>{throw Object.assign(new Error(m),{expected:true})}

// Only the embedded side audit can grant switches; the remote channel supplies files, not permissions.
function combine(pack,side){
    if(pack?.format!==1||!Array.isArray(pack.mods))return {format:1,mods:[]}
    const rows=Array.isArray(side?.mods)&&side.format===1?side.mods:[],audited=new Map()
    for(const row of rows){
        if(!validFile(row?.filename)||!validID(row.modId)||!/^[0-9a-f]{64}$/.test(row.sha256)||
          typeof row.optional!=='boolean'||(row.clientOnly!==undefined && typeof row.clientOnly!=='boolean')||
          typeof row.reason!=='string'||audited.has(row.filename)){
            audited.clear();break
        }
        audited.set(row.filename,row)
    }
    return {format:1,mods:pack.mods.map(base=>{
        const a=audited.get(base.filename)
        if(!a||base.sha256!==a.sha256)return {...base,optional:false}
        // Rows in the original side audit are exclusively client mods.
        const clientOnly=a.clientOnly!==false
        return {...base,name:a.name||base.name,category:clientOnly?'Só no cliente':base.category,modId:a.modId,clientOnly,
          classification:a.optional?'Opcional':'Dependência protegida',optional:a.optional,reason:a.reason}
    })}
}
let lockedPack=null,side=null
try{lockedPack=require('./floas-mods.json');side=require('./floas-client-mods.json')}catch{}
const policy=combine(lockedPack,side),catalog=new Map(policy.mods.map(r=>[r.filename,r]))
const exact=(filename,hash)=>{const r=catalog.get(filename);return r&&r.sha256===hash?r:null}
function canCoexist(a,ah,b,bh){
    if(a===b)return false
    const left=exact(a,ah),right=exact(b,bh)
    return !!(left&&right&&(!left.modId||!right.modId||left.modId!==right.modId))
}
async function read(root){
    const p=path.join(root,PREF)
    let stat
    try{stat=await fs.lstat(p)}catch(e){if(e.code==='ENOENT')return new Map();throw e}
    if(!stat.isFile()||stat.nlink!==1||stat.size>150000)fail('Preferências de mods inválidas. O arquivo original foi preservado.')
    const doc=JSON.parse(await fs.readFile(p,'utf8')),m=new Map()
    if(doc?.format!==1||!Array.isArray(doc.disabled)||doc.disabled.length>512)fail('Preferências de mods inválidas.')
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
    const dst=path.join(root,PREF),tmp=path.join(root,'.floas-prefs-'+randomUUID()+'.tmp')
    await fs.writeFile(tmp,JSON.stringify({format:1,disabled:[...data].sort(([a],[b])=>a.localeCompare(b)).map(([modId,filename])=>({modId,filename}))})+'\n',{flag:'wx',mode:0o600})
    return {commit:()=>fs.rename(tmp,dst),discard:()=>fs.rm(tmp,{force:true})}
}
function desired(disabled,filename,sha256,defaultOff,family,lookup=exact){
    const r=lookup(filename,sha256)
    if(r?.optional && disabled.has(r.modId))return true
    // A newer build not approved for switching is kept active; retain the preference
    // for the next audited build of the same modId. Never infer an opt-in from a filename.
    if([...disabled.values()].some(f=>family(f)===family(filename)))return false
    return defaultOff
}
module.exports={combine,policy,read,stage,desired,exact,canCoexist}

