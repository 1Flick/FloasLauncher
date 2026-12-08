'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const yauzl=require('yauzl')
const {filePack:P}=require('./pack-install.cjs')

const FORMAT=15, MC_DATA_VERSION=3465, MAX_META=256*1024
// Only these public pack identifiers come from the original instance; no options.txt is shipped.
const builtins=['vanilla','mod_resources','builtin/create_repair_asset_overrides','Moonlight Mods Dynamic Assets','fabric']
const originalPriority=['file/Fluid & Foolish 1.0.1.zip']
const die=message=>{throw Error(message)}
const unique=xs=>[...new Set(xs)]
function descriptors(files){
    const packs=new Map()
    for(const rel of files){
        if(typeof rel!=='string'||!rel.startsWith('resourcepacks/'))continue
        const parts=P.segments(rel)
        const name=parts[1]
        if(parts.length===2 && /\.zip$/i.test(name)||parts.length===3&&parts[2]==='pack.mcmeta')
            packs.set('file/'+name,{id:'file/'+name,rel,zip:parts.length===2})
    }
    return [...packs.values()].sort((a,b)=>(originalPriority.indexOf(a.id)-originalPriority.indexOf(b.id)) || (a.id<b.id?-1:1))
}
async function metadata(root,entry){
    const {p,stat}=await P.target(root,entry.rel)
    if(!stat)die('Textura não encontrada após instalar: '+entry.id)
    let bytes=null
    if(entry.zip){
        const z=await yauzl.openPromise(p,{autoClose:false,validateEntrySizes:true,strictFileNames:true})
        try{
            if(z.entryCount>100000)die('A textura contém entradas demais: '+entry.id)
            for await(const e of z.eachEntry()){
                if(e.fileName!=='pack.mcmeta')continue
                if(e.uncompressedSize>MAX_META||e.isEncrypted())die('Metadados de textura inválidos: '+entry.id)
                const stream=await z.openReadStreamPromise(e),chunks=[]
                let size=0
                for await(const c of stream){size+=c.length;if(size>MAX_META)die('Metadados de textura muito grandes.');chunks.push(c)}
                bytes=Buffer.concat(chunks);break
            }
        }finally{z.close()}
    }else{
        if(stat.size>MAX_META)die('Metadados de textura muito grandes.')
        bytes=await fs.readFile(p)
    }
    if(!bytes)die('O pacote de textura precisa conter pack.mcmeta na raiz: '+entry.id)
    let format
    try{format=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')).pack.pack_format}catch{}
    if(!Number.isInteger(format)||format<1)die('Formato de textura inválido: '+entry.id)
    return {id:entry.id,incompatible:format!==FORMAT}
}
function merge(text,valid){
    const bom=text.startsWith('\uFEFF')?'\uFEFF':'',lines=text.slice(bom.length).match(/[^\n]*\n|[^\n]+$/g)||[], nl=text.includes('\r\n')?'\r\n':'\n'
    const keys=['resourcePacks','incompatibleResourcePacks'],values=new Map()
    for(const line of lines){
        const i=line.indexOf(':'),key=line.slice(0,i)
        if(i<0||!keys.includes(key))continue
        let a;try{a=JSON.parse(line.slice(i+1).trim())}catch{}
        if(!Array.isArray(a)||!a.every(x=>typeof x==='string'))die('A lista '+key+' em options.txt não é válida; o arquivo foi preservado.')
        if(values.has(key))die('A opção '+key+' está duplicada em options.txt; nada foi sobrescrito.')
        values.set(key,a)
    }
    const selected=values.get(keys[0])??[...builtins], incompatible=values.get(keys[1])??[]
    // Prepend unselected server textures before player-managed overrides; existing order is untouched.
    const fresh=valid.map(p=>p.id).filter(id=>!selected.includes(id)), pos=selected.findIndex(id=>id.startsWith('file/'))
    const cut=pos<0?selected.length:pos
    const updates=new Map([[keys[0],JSON.stringify([...selected.slice(0,cut),...fresh,...selected.slice(cut)])],
        [keys[1],JSON.stringify(unique([...incompatible,...valid.filter(p=>p.incompatible).map(p=>p.id)]))]])
    const present=new Set()
    let out=bom+lines.map(line=>{
        const i=line.indexOf(':'),key=line.slice(0,i)
        if(i<0||!updates.has(key))return line
        present.add(key);return key+':'+updates.get(key)+(line.endsWith('\r\n')?'\r\n':line.endsWith('\n')?'\n':'')
    }).join('')
    if(out===bom)out+='version:'+MC_DATA_VERSION+nl
    for(const [key,val] of updates)if(!present.has(key)){if(!out.endsWith('\n'))out+=nl;out+=key+':'+val+nl}
    return out
}
async function options(root){
    const {p,stat}=await P.target(root,'options.txt')
    if(!stat)return {p,bytes:null,text:''}
    if(stat.size>2*1024*1024||stat.nlink>1)die('options.txt fora dos limites de edição segura.')
    const bytes=await fs.readFile(p)
    if(bytes.includes(0))die('options.txt contém dados binários; nada foi alterado.')
    return {p,bytes,text:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}
}
async function activate(profile,files,previous=[]){
    const entries=descriptors(files)
    if(!entries.length)return []
    const root=await P.rootFor(profile),old=await options(root)
    const known=new Set(old.bytes && Array.isArray(previous)?previous:[]), todo=entries.filter(x=>!known.has(x.id))
    if(!todo.length)return entries.map(x=>x.id)
    const valid=[];for(const e of todo)valid.push(await metadata(root,e))
    const next=Buffer.from(merge(old.text,valid))
    if(!old.bytes?.equals(next)){
        const tmp=path.join(root,'.floas-texturas-'+randomUUID()+'.tmp')
        try{
            await fs.writeFile(tmp,next,{flag:'wx',mode:0o600})
            const curr=await options(root)
            if(old.bytes?!curr.bytes?.equals(old.bytes):curr.bytes!==null)die('O Minecraft alterou options.txt durante a instalação. Tente novamente com o jogo fechado.')
            await fs.rename(tmp,old.p)
        }finally{await fs.rm(tmp,{force:true}).catch(()=>{})}
    }
    return entries.map(e=>e.id)
}
module.exports={activate,descriptors,merge,metadata}

