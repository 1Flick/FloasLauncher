'use strict'
const os=require('node:os')
const path=require('node:path')
const fs=require('node:fs/promises')
const {randomUUID}=require('node:crypto')

const MODES=new Set(['auto','economy','balanced','high'])
// Only cosmetic, known-to-be-client-side optional mods may be disabled.
// Unknown, server-required or dependency mods are NEVER touched.
const COSMETIC=new Set(['visuality','fallingleaves','falling_leaves','particular','ambientsounds','effective','notenoughanimations','betterthirdperson','entity_model_features','entity_texture_features','3dskinlayers','skinlayers3d','presencefootsteps','dynamiclights','dynamic_lights','sound_physics_remastered'])
const PRESETS={
 economy:{name:'Econômico',ramMiB:5120,renderDistance:6,simulationDistance:5,particles:2,graphicsMode:'fast',entityDistanceScaling:0.75},
 balanced:{name:'Equilibrado',ramMiB:8192,renderDistance:10,simulationDistance:6,particles:1,graphicsMode:'fancy',entityDistanceScaling:1},
 high:{name:'Alto',ramMiB:10240,renderDistance:16,simulationDistance:8,particles:0,graphicsMode:'fancy',entityDistanceScaling:1}
}
function recommend({totalMem=os.totalmem(),cpus=os.cpus(),gpuName=''}={}){
 const gib=totalMem/1024**3,cores=Array.isArray(cpus)?cpus.length:4
 const lowGPU=/\b(?:intel (?:hd|uhd) graphics|radeon (?:r[345]|vega [368]))\b/i.test(gpuName)
 if(gib<14||cores<=4||lowGPU)return 'economy'
 if(gib<24||cores<=8)return 'balanced'
 return 'high'
}
function preset(mode,totalMem=os.totalmem()){
 const gib=totalMem/1024**3,base={...PRESETS[mode]}
 // A 12 GiB system needs different heap than 8 GiB, even in Economy.
 if(mode==='economy'&&gib>=11)base.ramMiB=6144
 if(mode==='balanced'&&gib<17)base.ramMiB=8192
 const keepFree=gib<=9?3072:Math.max(3072,Math.min(4096,Math.floor(gib*0.2)*1024))
 base.ramMiB=Math.min(base.ramMiB,Math.max(2048,Math.floor(((totalMem/1048576)-keepFree)/256)*256))
 return base
}
function createPerformanceProfile(dir,{hardware=()=>({totalMem:os.totalmem(),cpus:os.cpus()})}={}){
 const file=path.join(dir,'floas-performance.json')
 async function readRaw(){
  try{
   const st=await fs.lstat(file)
   if(!st.isFile()||st.isSymbolicLink()||st.size>32768)throw Error('Preferências de desempenho inválidas.')
   const d=JSON.parse(await fs.readFile(file,'utf8'))
   if(!MODES.has(d.mode))throw Error('Perfil inválido.')
   return {mode:d.mode,applied:d.applied&&typeof d.applied==='object'&&!Array.isArray(d.applied)?d.applied:{},lastAutoMemoryMiB:Number.isInteger(d.lastAutoMemoryMiB)?d.lastAutoMemoryMiB:null}
  }catch(e){if(e.code==='ENOENT')return {mode:'auto',applied:{},lastAutoMemoryMiB:null};throw e}
 }
 async function saveRaw(d){
  await fs.mkdir(dir,{recursive:true})
  const temp=file+'.'+randomUUID()+'.tmp'
  try{await fs.writeFile(temp,JSON.stringify(d)+'\n',{flag:'wx',mode:0o600});await fs.rename(temp,file)}
  finally{await fs.rm(temp,{force:true}).catch(()=>{})}
 }
 async function read(){
  const p=await readRaw(), hw=hardware(), suggested=recommend(hw),effective=p.mode==='auto'?suggested:p.mode
  return {mode:p.mode,recommended:suggested,effective,settings:preset(effective,hw.totalMem),totalGiB:Math.round(hw.totalMem/1024**3*10)/10,logicalCores:hw.cpus?.length||0,gpuName:hw.gpuName||'Não identificada',lastAutoMemoryMiB:p.lastAutoMemoryMiB}
 }
 async function set(mode){
  if(!MODES.has(mode))throw Error('Perfil desconhecido.')
  const p=await readRaw()
  // Switching profiles schedules a one-time application; it does not change mods immediately.
  if(p.mode!==mode){p.mode=mode;p.applied={};await saveRaw(p)}
  return read()
 }
 async function apply(instance,{gameOptions,readRuntime,saveRuntime,readMods,toggleMod}){
  const p=await readRaw(),hw=hardware(),effective=p.mode==='auto'?recommend(hw):p.mode,settings=preset(effective,hw.totalMem)
  const key=path.resolve(instance)
  if(p.applied[key]===effective)return {applied:false,profile:effective}
  const notes=[]
  const runtime=await readRuntime()
  // Preserve explicit RAM edits, but allow a later profile change to update a previous automatic value.
  if(runtime.memoryMiB===p.lastAutoMemoryMiB || p.lastAutoMemoryMiB===null && !(await fs.stat(path.join(dir,'lunar-runtime.json')).catch(()=>null))){
   if(runtime.memoryMiB!==settings.ramMiB)await saveRuntime({memoryMiB:settings.ramMiB})
   p.lastAutoMemoryMiB=settings.ramMiB
  }else notes.push('RAM definida manualmente preservada')
  await gameOptions(instance,settings)
  const current=await readMods(instance)
  let remotelyTagged=new Map()
  try{remotelyTagged=(await require('./pack-install.cjs').filePack.ledger(instance)).policies}catch{}
  if(Array.isArray(current?.mods)){
   for(const mod of current.mods){
    const modId=typeof mod.modId==='string'?mod.modId.toLowerCase():String(mod.filename||'').toLowerCase().split(/[-_ +](?=(?:mc|v)?\d|forge|fabric)/)[0].replace(/[-+]/g,'_')
    const policy=remotelyTagged.get('mods/'+mod.filename)
    const approvedBySite=policy?.performanceClass==='cosmetic'&&policy?.performanceCost==='high'
    const safe=mod.optional===true&&mod.clientOnly===true&&(approvedBySite||COSMETIC.has(modId)||[...COSMETIC].some(id=>String(mod.filename||'').toLowerCase().startsWith(id.replaceAll('_','-')+'-')))
    if(!safe)continue
    // Economy removes optional eye candy. Other profiles leave manual choices alone.
    if(effective==='economy'&&mod.enabled){
     const result=await toggleMod(instance,mod.id,false,async()=>false)
     if(result?.error)notes.push('Não foi possível desativar '+mod.name)
    }
   }
  }
  p.applied[key]=effective
  await saveRaw(p)
  return {applied:true,profile:effective,notes}
 }
 return {read,set,apply}
}
module.exports={createPerformanceProfile,recommend,preset,PRESETS,COSMETIC}
