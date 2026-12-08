'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),os=require('node:os'),path=require('node:path'),fs=require('node:fs/promises')
const {createRuntimePrefs}=require('../app/lunar/runtime-prefs.cjs')
const {toMemoryMiB}=require('../app/lunar/ram-input.js')
test('RAM: atalhos em milhares, GiB exatos, arredondamento e o teto físico',()=>{
 const range={minMemoryMiB:2048,maxMemoryMiB:30208}
 for(const [input,expected] of [[2000,2048],[10000,10240],[24000,24576],[9215,9216],[8192,8192],[10500,10240],[30208,29696],[30000,29696]])assert.equal(toMemoryMiB(input,range),expected)
 for(const bad of ['10000',NaN,Infinity,10000.5,0,-1,1999,2047,30209])assert.equal(toMemoryMiB(bad,range),null)
})
test('Salvar RAM converte para o valor persistido; mudar apenas Java não regrava uma preferência antiga',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-ram-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const pref=()=>createRuntimePrefs(root,{total:32*1024**3}),file=path.join(root,'lunar-runtime.json')
 await fs.writeFile(file,JSON.stringify({memoryMiB:10000,javaPath:''}))
 assert.equal((await pref().save({javaPath:''})).memoryMiB,10000)
 assert.equal((await pref().save({memoryMiB:10000})).memoryMiB,10240)
 assert.equal(JSON.parse(await fs.readFile(file,'utf8')).memoryMiB,10240)
 assert.equal((await pref().read()).memoryMiB,10240)
})
test('RAM própria persiste na reabertura, recusa valores inválidos e seletor de Java não aceita outro programa',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-prefs-'));t.after(()=>fs.rm(root,{recursive:true,force:true}))
 const make=()=>createRuntimePrefs(root,{total:8*1024**3});assert.equal((await make().read()).memoryMiB,4096)
 await make().save({memoryMiB:5120});assert.equal((await make().read()).memoryMiB,5120)
 await assert.rejects(make().save({memoryMiB:8192}));await assert.rejects(make().save({memoryMiB:-1}))
 await assert.rejects(make().save({javaPath:path.join(root,'random.exe')}));assert.equal((await make().read()).javaPath,'')
 const java=path.join(root,'javaw.exe');await fs.writeFile(java,'fixture');await make().save({javaPath:java})
 assert.equal((await make().read()).javaPath,java);await make().save({javaPath:''});assert.equal((await make().read()).memoryMiB,5120)
})
