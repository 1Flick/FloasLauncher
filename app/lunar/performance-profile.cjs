'use strict'
const os=require('node:os')
const path=require('node:path')
const fs=require('node:fs/promises')
const {randomUUID}=require('node:crypto')

const MODES=new Set(['auto','economy','balanced','high'])
// Only cosmetic, known-to-be-client-side optional mods may be disabled.
// Unknown, server-required or dependency mods are NEVER touched.
// Preserve performance mods. Other optional, client-only add-ons are removed
// in Economy mode, unless the online manifest explicitly tags an optimization.
const ALWAYS_KEEP=new Set(['arcane_anvil_fixer','controlling','emotefix','justzoom','mousetweaks','overflowingbars'])
const PROFILE_RULES_REVISION=2
function modIdentifier(mod,policy){
 const known=String(policy?.modId||mod?.modId||'').toLowerCase()
 if(known)return known
 const filename=String(mod?.filename||'').toLowerCase()
 return [...ALWAYS_KEEP].find(id=>filename===id+'.jar'||filename.startsWith(id+'-')||filename.startsWith(id+'_'))||''
}
const OPTIMIZATION=new Set([
 'asyncparticles','badoptimizations','culllessleaves','ultraoptimizer',
 'immediatelyfast','asynclogger','bocchium','createbetterfps','entityculling',
 'fastipping','fastjei','fism','flerovium','flickerfix','floasanimram',
 'gbf','gnetum','jeioptimizer','kerria','ixeris','legendaryblockentities',
 'lightercitadel','lightspeed','packetfixer','rrls','smart_particles',
 'sodiumextras','stop_rendering'
])
function shouldDisable(mod,policy){
 if(mod?.optional!==true || mod.clientOnly!==true)return false
 const id=modIdentifier(mod,policy)
 if(ALWAYS_KEEP.has(id))return false
 if(policy?.performanceClass==='optimization'||policy?.performanceClass==='utility')return false
 if(policy?.performanceClass==='cosmetic')return true
 return !OPTIMIZATION.has(id)
}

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
  const key=path.resolve(instance),prior=p.applied[key]
  const saved=prior&&typeof prior==='object'&&!Array.isArray(prior)?prior:{profile:null,considered:[]}
  const first=saved.profile!==effective,seen=new Set(Array.isArray(saved.considered)?saved.considered:[])
 const migrate=effective==='economy'&&saved.revision!==PROFILE_RULES_REVISION
  const notes=[]
  if(first){
   const runtime=await readRuntime()
   // Never overwrite manually chosen RAM.
   if(runtime.memoryMiB===p.lastAutoMemoryMiB ||
      p.lastAutoMemoryMiB===null && !(await fs.stat(path.join(dir,'lunar-runtime.json')).catch(()=>null))){
    if(runtime.memoryMiB!==settings.ramMiB)await saveRuntime({memoryMiB:settings.ramMiB})
    p.lastAutoMemoryMiB=settings.ramMiB
   }else notes.push('RAM manual preservada')
   await gameOptions(instance,settings)
  }
  const current=await readMods(instance)
  if(current?.error)throw Error('Não foi possível validar os mods antes de otimizar.')
  let policies=new Map()
  try{policies=(await require('./pack-install.cjs').filePack.ledger(instance)).policies}catch{}
  let changed=0
  if(Array.isArray(current?.mods)&&effective==='economy'){
   for(const mod of current.mods){
    const policy=policies.get('mods/'+mod.filename)
    const id=modIdentifier(mod,policy)
    const identity=mod.id
    // Migration: reactivate light utilities previously disabled by Economy.
    // Never reactivate manually disabled utilities again on future startups.
    if(migrate&&ALWAYS_KEEP.has(id)&&seen.has(identity)&&mod.optional&&mod.clientOnly&&!mod.enabled){
     const result=await toggleMod(instance,identity,true,async()=>false)
     if(result?.error)notes.push('Não foi possível reativar '+mod.name+': '+result.error)
     else changed++
     seen.delete(identity)
     continue
    }
    if(!shouldDisable(mod,policy))continue
    if(!first&&seen.has(identity))continue // manual overrides win after first pass
    seen.add(identity)
    if(mod.enabled){
     const result=await toggleMod(instance,identity,false,async()=>false)
     if(result?.error)notes.push('Não foi possível desativar '+mod.name+': '+result.error)
     else changed++
    }
   }
  }
  const next={profile:effective,revision:PROFILE_RULES_REVISION,considered:effective==='economy'?[...seen]:[]}
  if(first||changed||JSON.stringify(next)!==JSON.stringify(saved)){
   p.applied[key]=next
   await saveRaw(p)
  }
  return {applied:first||changed>0,changedMods:changed,profile:effective,notes}
 }

 return {read,set,apply}
}
module.exports={createPerformanceProfile,recommend,preset,PRESETS,OPTIMIZATION,ALWAYS_KEEP,shouldDisable}
