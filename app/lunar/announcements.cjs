'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const URL='https://floas-smp.squareweb.app/api/launcher/announcements'
function validate(doc){
 if(doc?.format!==1||!Array.isArray(doc.announcements)||doc.announcements.length>500)throw Error('Índice de anúncios inválido')
 return doc.announcements.filter(item=>
   item&&typeof item.id==='string'&&/^[0-9a-f-]{36}$/i.test(item.id)&&
   typeof item.title==='string'&&item.title.length<=100&&
   typeof item.content==='string'&&item.content.length<=4000&&
   typeof item.author==='string'&&item.author.length<=120&&
   Number.isFinite(Date.parse(item.createdAt))&&Number.isFinite(Date.parse(item.bannerUntil))
 ).map(x=>({id:x.id,title:x.title,content:x.content,author:x.author,createdAt:x.createdAt,bannerUntil:x.bannerUntil,color:typeof x.color==='string'&&/^#[0-9a-fA-F]{6}$/.test(x.color)?x.color.toLowerCase():'#b9a0ef'}))
}
function createAnnouncementClient(dir,{fetchImpl=fetch,now=Date.now}={}){
 const file=path.join(dir,'launcher-announcements-cache.json'),readFile=path.join(dir,'launcher-announcements-read.json')
 let memory=[]
 async function readLocal(){
  try{
   const st=await fs.lstat(file)
   if(!st.isFile()||st.isSymbolicLink()||st.size>512*1024)throw Error()
   const d=JSON.parse(await fs.readFile(file,'utf8'))
   return validate(d)
  }catch{return []}
 }
 async function readIds(){
  try{
   const st=await fs.lstat(readFile)
   if(!st.isFile()||st.isSymbolicLink()||st.size>16384)throw Error()
   const d=JSON.parse(await fs.readFile(readFile,'utf8'))
   return Array.isArray(d.ids)?d.ids.filter(x=>typeof x==='string'&&/^[a-f0-9-]{36}$/i.test(x)).slice(-500):[]
  }catch{return []}
 }
 async function write(file,data){
  await fs.mkdir(dir,{recursive:true})
  const tmp=file+'.'+randomUUID()+'.tmp'
  try{await fs.writeFile(tmp,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600});await fs.rename(tmp,file)}
  finally{await fs.rm(tmp,{force:true}).catch(()=>{})}
 }
 async function get(){
  if(!memory.length)memory=await readLocal()
  const ids=new Set(await readIds())
  return {announcements:memory.map(a=>({...a,bannerActive:Date.parse(a.bannerUntil)>now(),unread:!ids.has(a.id)}))}
 }
 async function refresh(){
  try{
   const response=await fetchImpl(URL,{method:'GET',redirect:'error',cache:'no-store',
    headers:{accept:'application/json'},signal:AbortSignal.timeout(9000)})
   if(!response.ok||Number(response.headers.get('content-length'))>512*1024)throw Error('Canal de anúncios indisponível')
   const text=await response.text()
   if(text.length>512*1024)throw Error('Índice de anúncios muito grande')
   const incoming=validate(JSON.parse(text))
   // Server always returns newest first; local cache also retains older announcements
   // beyond the latest server page. They never disappear from history.
   const byId=new Map([...await readLocal(),...memory,...incoming].map(a=>[a.id,a]))
   memory=[...byId.values()].sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,500)
   await write(file,{format:1,announcements:memory})
  }catch{/* Remain useful offline. */}
  return get()
 }
 async function markRead(ids){
  if(!Array.isArray(ids)||ids.length>200)return get()
  const allowed=new Set((await get()).announcements.map(x=>x.id))
  const set=new Set(await readIds())
  for(const id of ids)if(allowed.has(id))set.add(id)
  await write(readFile,{ids:[...set].slice(-500)})
  return get()
 }
 return {get,refresh,markRead}
}
module.exports={createAnnouncementClient,validate}
