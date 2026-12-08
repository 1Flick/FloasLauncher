'use strict'
const {test}=require('node:test'), assert=require('node:assert/strict')
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path')
const {createHash}=require('node:crypto')
const {resolveInstalled,chooseInstalled}=require('../app/lunar/installed-versions.cjs')
async function tree(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-manifesto-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root}
async function manifest(root,id,doc){
 const dir=path.join(root,'versions',id);await fs.mkdir(dir,{recursive:true})
 const json=path.join(dir,id+'.json');await fs.writeFile(json,JSON.stringify({id,libraries:[],...doc}));return json
}
test('interpreta manifesto Vanilla, heranças de Forge, NeoForge, Fabric e Quilt e argumentos legados',async t=>{
 const root=await tree(t)
 const base=await manifest(root,'1.20.1',{mainClass:'net.minecraft.client.main.Main',javaVersion:{majorVersion:17},
  arguments:{game:['--username','${auth_player_name}','--uuid','${auth_uuid}','--accessToken','${auth_access_token}'],jvm:['-cp','${classpath}']}})
 await fs.writeFile(base.replace(/\.json$/,'.jar'),'fixture')
 assert.equal((await resolveInstalled(base)).version.minecraftVersion,'1.20.1')
 for(const [id,mainClass] of [['forge','cpw.mods.bootstraplauncher.BootstrapLauncher'],['neoforge','net.neoforged.bootstraplauncher.BootstrapLauncher'],['fabric','net.fabricmc.loader.impl.launch.knot.KnotClient'],['quilt','org.quiltmc.loader.impl.launch.knot.KnotClient']]){
  const file=await manifest(root,id,{inheritsFrom:'1.20.1',mainClass,arguments:{game:['--qa-loader',id]}})
  const p=await resolveInstalled(file)
  assert.deepEqual(p.version.inheritances,[id,'1.20.1']);assert.equal(p.javaMajor,17);assert.equal(p.version.mainClass,mainClass)
  assert(p.version.arguments.game.includes('${auth_player_name}'));assert(p.version.arguments.game.includes(id))
 }
 const legacy=await manifest(root,'1.6.4',{mainClass:'net.minecraft.client.main.Main',minecraftArguments:'--username ${auth_player_name} --session ${auth_session}'})
 await fs.writeFile(legacy.replace(/\.json$/,'.jar'),'fixture');const prepared=await resolveInstalled(legacy)
 assert.equal(prepared.javaMajor,8);assert(prepared.version.arguments.game.includes('${auth_session}'))
})
test('recusa versão corrompida, herança fora da pasta, ciclos e recursos incompletos',async t=>{
 const root=await tree(t),common={mainClass:'test.Main'}
 for(const parent of ['../fora','C:/outra','loop']){
  const f=await manifest(root,'loop',{...common,inheritsFrom:parent});await assert.rejects(resolveInstalled(f),/circular ou inválida/)
 }
 const index=Buffer.from(JSON.stringify({objects:{test:{hash:'f'.repeat(40),size:22}}}))
 const f=await manifest(root,'b',{...common,assetIndex:{id:'assets',sha1:createHash('sha1').update(index).digest('hex')}})
 await fs.writeFile(f.replace(/\.json$/,'.jar'),'fixture')
 await fs.mkdir(path.join(root,'assets','indexes'),{recursive:true});await fs.writeFile(path.join(root,'assets','indexes','assets.json'),index)
 await assert.rejects(resolveInstalled(f),/ausente/);await fs.writeFile(f,'{!');await assert.rejects(resolveInstalled(f),/JSON inválido/)
})
test('cancelar seleção não grava nem dispara a partida',async()=>{
 const result=await chooseInstalled({dialog:{showOpenDialog:async()=>({canceled:true})},settings:{},userDir:os.tmpdir(),signal:new AbortController().signal})
 assert.equal(result,null)
})
