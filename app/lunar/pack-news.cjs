'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID}=require('node:crypto')

const MAX_HISTORY=35,MAX_ITEMS=120,MAX_FILE=512*1024
const safeVersion=value=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,'').slice(0,100):''
function category(file){
 if(file.startsWith('mods/'))return 'mods'
 if(file.startsWith('resourcepacks/')||file.startsWith('texturepacks/'))return 'textures'
 if(file.startsWith('shaderpacks/'))return 'shaders'
 if(file.startsWith('config/')||file.startsWith('defaultconfigs/'))return 'configs'
 return 'other'
}
function normalize(source){
 const rows=source instanceof Map?[...source.entries()].map(([path,sha256])=>({path,sha256})):
  Array.isArray(source)?source:source?.files instanceof Map?[...source.files].map(([path,sha256])=>({path,sha256})):
  Array.isArray(source?.files)?source.files:[]
 const map=new Map()
 for(const row of rows){
  const rel=row?.path,hash=row?.sha256
  if(typeof rel==='string'&&rel.length<=240&&/^(?:mods|resourcepacks|texturepacks|shaderpacks|config|defaultconfigs)\/[a-z0-9_ +.()\-\/]+$/i.test(rel)&&
     typeof hash==='string'&&/^[0-9a-f]{64}$/i.test(hash))map.set(rel,hash.toLowerCase())
 }
 return map
}
function diff(before,after){
 const old=normalize(before),next=normalize(after),counts={},items=[]
 for(const type of ['mods','textures','shaders','configs','other'])counts[type]={added:0,removed:0,updated:0}
 const add=(rel,action)=>{
  const type=category(rel)
  counts[type][action]++
  if(items.length<MAX_ITEMS)items.push({path:rel.replace(/[^\x20-\x7eÀ-ÿ]/g,''),action,type})
 }
 for(const [rel,hash] of next){
  if(!old.has(rel))add(rel,'added')
  else if(old.get(rel)!==hash)add(rel,'updated')
 }
 for(const rel of old.keys())if(!next.has(rel))add(rel,'removed')
 items.sort((a,b)=>['removed','added','updated'].indexOf(a.action)-['removed','added','updated'].indexOf(b.action)||a.path.localeCompare(b.path))
 const total=Object.values(counts).reduce((n,x)=>n+x.added+x.removed+x.updated,0)
 return {counts,items,total,truncated:total>items.length}
}
function blank(){return {format:1,history:[],readIds:[]}}
function createPackNews(directory){
 const file=path.join(directory,'pack-news.json')
 async function load(){
  try{
   const st=await fs.lstat(file)
   if(!st.isFile()||st.isSymbolicLink()||st.size>MAX_FILE)throw Error('Histórico de versões inválido.')
   const d=JSON.parse(await fs.readFile(file,'utf8'))
   if(d.format!==1||!Array.isArray(d.history)||!Array.isArray(d.readIds))throw Error('Histórico de versões inválido.')
   return {format:1,history:d.history.slice(0,MAX_HISTORY),readIds:d.readIds.slice(0,200)}
  }catch(e){if(e.code==='ENOENT')return blank();throw e}
 }
 async function save(data){
  await fs.mkdir(directory,{recursive:true})
  const temp=file+'.'+randomUUID()+'.tmp'
  try{await fs.writeFile(temp,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600});await fs.rename(temp,file)}
  finally{await fs.rm(temp,{force:true}).catch(()=>{})}
 }
 async function record({previousVersion,version,before,after,source='channel'}){
  const v=safeVersion(version),old=safeVersion(previousVersion)
  if(!v||source!=='channel')return null
  const changes=diff(before,after),state=await load()
  const id='pack:'+v
  if(state.history.some(row=>row.id===id))return null
  // Existing installation and same version / policy-only verification is not a new release.
  if(old===v)return null
  const first=!old
  const item={id,kind:'pack',version:v,previousVersion:old,date:new Date().toISOString(),
   firstInstall:first,changes}
  state.history.unshift(item)
  state.history=state.history.slice(0,MAX_HISTORY)
  await save(state)
  return item
 }
 async function read(){
  const state=await load()
  return {history:state.history,notifications:state.history.map(x=>({
   id:x.id,kind:x.kind,version:x.version,date:x.date,firstInstall:x.firstInstall,
   unread:!state.readIds.includes(x.id),total:x.changes?.total||0
  }))}
 }
 async function markRead(ids){
  if(!Array.isArray(ids)||ids.length>100)return {ok:false}
  const state=await load(),known=new Set(state.history.map(x=>x.id))
  for(const id of ids)if(typeof id==='string'&&known.has(id)&&!state.readIds.includes(id))state.readIds.push(id)
  state.readIds=state.readIds.slice(-200)
  await save(state)
  return {ok:true,...await read()}
 }
 return {read,record,markRead}
}
module.exports={createPackNews,diff,category}
