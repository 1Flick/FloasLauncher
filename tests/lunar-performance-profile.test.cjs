'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {createPerformanceProfile,recommend,preset}=require('../app/lunar/performance-profile.cjs')
const {applyPerformanceOptions}=require('../app/lunar/game-options.cjs')
const {ensureLunarInstance}=require('../app/lunar/instance.cjs')
const GiB=1024**3
async function fixture(t){
 const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'floas-performance-')))
 t.after(()=>fs.rm(dir,{recursive:true,force:true}))
 const instance=path.join(dir,'instance')
 await ensureLunarInstance(instance)
 return {dir,instance}
}
test('8 GiB RAM defaults to economical profile with 5 GiB for Minecraft',()=>{
 assert.equal(recommend({totalMem:8*GiB,cpus:Array(8)}),'economy')
 assert.equal(preset('economy',8*GiB).ramMiB,5120)
 assert.equal(recommend({totalMem:16*GiB,cpus:Array(12)}),'balanced')
 assert.equal(recommend({totalMem:32*GiB,cpus:Array(16)}),'high')
})
test('selecting mode persists; auto remains the default',async t=>{
 const {dir}=await fixture(t)
 const service=createPerformanceProfile(dir,{hardware:()=>({totalMem:8*GiB,cpus:Array(8)})})
 assert.equal((await service.read()).mode,'auto')
 assert.equal((await service.read()).effective,'economy')
 await service.set('high')
 assert.equal((await service.read()).effective,'high')
 const service2=createPerformanceProfile(dir,{hardware:()=>({totalMem:8*GiB,cpus:Array(8)})})
 assert.equal((await service2.read()).mode,'high')
 await assert.rejects(service.set('invalid'),/desconhecido/)
})
test('video optimization preserves keyboard bindings, volume and unknown mod options',async t=>{
 const {instance}=await fixture(t)
 const file=path.join(instance,'options.txt')
 await fs.writeFile(file,'key_key.attack:key.mouse.left\r\nsoundCategory_master:0.41\r\nrenderDistance:18\r\nforgeOption:keep\r\n')
 await applyPerformanceOptions(instance,preset('economy',8*GiB))
 const updated=await fs.readFile(file,'utf8')
 assert.match(updated,/key_key.attack:key.mouse.left/)
 assert.match(updated,/soundCategory_master:0.41/)
 assert.match(updated,/forgeOption:keep/)
 assert.match(updated,/renderDistance:6/)
 assert.match(updated,/simulationDistance:5/)
})
test('safe mod opt-out only touches recognized optional cosmetics once',async t=>{
 const {dir,instance}=await fixture(t)
 const service=createPerformanceProfile(dir,{hardware:()=>({totalMem:8*GiB,cpus:Array(8)})})
 let ram=4096,settings=0,modToggles=[]
 const deps={
 gameOptions:async()=>{settings++},
 readRuntime:async()=>({memoryMiB:ram}),
 saveRuntime:async({memoryMiB})=>{ram=memoryMiB},
 readMods:async()=>({mods:[
 {id:'Visuality-1.0.jar',filename:'Visuality-1.0.jar',optional:true,clientOnly:true,enabled:true},
 {id:'AlexMobs.jar',filename:'AlexMobs.jar',optional:false,clientOnly:false,enabled:true},
 {id:'Create.jar',filename:'Create.jar',optional:true,clientOnly:false,enabled:true}]}),
 toggleMod:async(_instance,id,enabled)=>{modToggles.push([id,enabled]);return {}}
 }
 assert.equal((await service.apply(instance,deps)).applied,true)
 assert.equal(ram,5120)
 assert.deepEqual(modToggles,[['Visuality-1.0.jar',false]])
 assert.equal((await service.apply(instance,deps)).applied,false)
 assert.equal(settings,1)
})
test('manually saved runtime memory is preserved by auto-configuration',async t=>{
 const {dir,instance}=await fixture(t)
 await fs.writeFile(path.join(dir,'lunar-runtime.json'),'{"memoryMiB":6144}')
 const service=createPerformanceProfile(dir,{hardware:()=>({totalMem:8*GiB,cpus:Array(8)})})
 let saved=false
 const r=await service.apply(instance,{
 gameOptions:async()=>{},
 readRuntime:async()=>({memoryMiB:6144}),
 saveRuntime:async()=>{saved=true},
 readMods:async()=>({mods:[]}),
 toggleMod:async()=>({})
 })
 assert.equal(saved,false)
 assert.match(r.notes.join(' '),/manual/)
})


test('Economy leaves performance mods enabled and disables cosmetic optional client mods',async t=>{
 const {dir,instance}=await fixture(t)
 const service=createPerformanceProfile(dir,{hardware:()=>({totalMem:8*GiB,cpus:Array(8)})})
 const toggled=[]
 const rows=[
 {id:'Punchy.jar',filename:'Punchy.jar',optional:true,clientOnly:true,enabled:true},
 {id:'Touch.jar',filename:'Touch.jar',optional:true,clientOnly:true,enabled:true},
 {id:'ImmediatelyFast.jar',filename:'ImmediatelyFast.jar',modId:'immediatelyfast',optional:true,clientOnly:true,enabled:true},
 {id:'ForgeLib.jar',filename:'ForgeLib.jar',optional:false,clientOnly:true,enabled:true},
 {id:'ModServer.jar',filename:'ModServer.jar',optional:true,clientOnly:false,enabled:true}
 ]
 const ops={gameOptions:async()=>{},readRuntime:async()=>({memoryMiB:4096}),saveRuntime:async()=>{},
   readMods:async()=>({mods:rows}),toggleMod:async(_instance,id,enabled)=>{
     toggled.push(id);rows.find(x=>x.id===id).enabled=enabled;return {}
   }}
 const first=await service.apply(instance,ops)
 assert.equal(first.changedMods,2)
 assert.deepEqual(toggled,['Punchy.jar','Touch.jar'])
 // A user's manual re-enable must survive future startup scans.
 rows[0].enabled=true
 assert.equal((await service.apply(instance,ops)).changedMods,0)
 assert.deepEqual(toggled,['Punchy.jar','Touch.jar'])
 // A later newly published cosmetic mod is still detected.
 rows.push({id:'NewVisual.jar',filename:'NewVisual.jar',optional:true,clientOnly:true,enabled:true})
 assert.equal((await service.apply(instance,ops)).changedMods,1)
 assert.deepEqual(toggled,['Punchy.jar','Touch.jar','NewVisual.jar'])
})


test('Econômico preserva utilitários leves e Arcane; migração reativa apenas uma vez',async t=>{
 const {dir,instance}=await fixture(t)
 const {shouldDisable}=require('../app/lunar/performance-profile.cjs')
 const keep=['arcane_anvil_fixer','controlling','emotefix','justzoom','mousetweaks','overflowingbars']
 for(const id of keep)assert.equal(shouldDisable({optional:true,clientOnly:true},{modId:id}),false)
 assert.equal(shouldDisable({optional:true,clientOnly:true},{modId:'stellarview',performanceClass:'cosmetic'}),true)
 assert.equal(shouldDisable({optional:true,clientOnly:true},{modId:'dummy',performanceClass:'utility'}),false)
 const rows=keep.map(id=>({id:id+'.jar',filename:id+'.jar',optional:true,clientOnly:true,enabled:false}))
 let toggled=[]
 const service=createPerformanceProfile(dir,{hardware:()=>({totalMem:8*GiB,cpus:Array(8)})})
 // Simulate 3.7.8 having disabled these optional mods.
 await fs.writeFile(path.join(dir,'floas-performance.json'),JSON.stringify({
  mode:'economy',applied:{[path.resolve(instance)]:{profile:'economy',considered:rows.map(r=>r.id)}}
 }))
 const ops={gameOptions:async()=>{},readRuntime:async()=>({memoryMiB:5120}),
 saveRuntime:async()=>{},readMods:async()=>({mods:rows}),
 toggleMod:async(_instance,id,enabled)=>{toggled.push([id,enabled]);rows.find(x=>x.id===id).enabled=enabled;return {}}}
 const migrated=await service.apply(instance,ops)
 assert.equal(migrated.changedMods,6)
 assert.deepEqual(toggled.map(x=>x[1]),Array(6).fill(true))
 rows[0].enabled=false // user intentionally disables Arcane after migration
 assert.equal((await service.apply(instance,ops)).changedMods,0)
 assert.equal(rows[0].enabled,false)
})
