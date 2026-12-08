'use strict'
const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path')
const {TEMURIN,ensureTemurin,temurinJavaPath}=require('../app/lunar/temurin.cjs')
async function rig(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-temurin-case-'))
    t.after(()=>fs.rm(root,{recursive:true,force:true}));return root
}
const supported=process.platform==='win32'&&process.arch==='x64'
test('Temurin: consulta offline não cria o cache e não faz requisições',async t=>{
    const root=path.join(await rig(t),'inexistente');let network=false
    await assert.rejects(ensureTemurin({root,cacheOnly:true,fetchImpl:async()=>{network=true}}),{code:supported?'TEMURIN_CACHE_MISS':'TEMURIN_PLATFORM'})
    assert.equal(network,false);await assert.rejects(fs.stat(root),{code:'ENOENT'})
})
test('Temurin: abortar antes de preparar o runtime não toca o disco',async t=>{
    const root=path.join(await rig(t),'inexistente'),cancel=new AbortController();cancel.abort()
    await assert.rejects(ensureTemurin({root,signal:cancel.signal}),{name:'AbortError'})
    await assert.rejects(fs.stat(root),{code:'ENOENT'})
})
test('Temurin: o cache incompleto nunca é executado, independentemente de um recibo local',async t=>{
    const root=await rig(t),fake=temurinJavaPath(root)
    await fs.mkdir(path.dirname(fake),{recursive:true});await fs.writeFile(fake,'fixture: not an executable')
    await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify({ok:true,installed:true,sha256:TEMURIN.sha256}))
    await assert.rejects(ensureTemurin({root,cacheOnly:true}),{code:supported?'TEMURIN_CACHE_MISS':'TEMURIN_PLATFORM'})
})
test('Temurin: download nunca segue redirect fora do GitHub oficial e limpa a preparação',async t=>{
    const root=await rig(t);let calls=0
    const fetchImpl=async u=>{calls++;assert.equal(u,TEMURIN.url);return new Response(null,{status:302,headers:{Location:'https://example.invalid/archive.zip'}})}
    await assert.rejects(ensureTemurin({root,fetchImpl}),{code:supported?'TEMURIN_INVALID':'TEMURIN_PLATFORM'})
    assert.equal(calls,supported?1:0);assert.deepEqual(await fs.readdir(root),[])
})
test('Temurin: ZIP truncado ou alterado com o tamanho oficial é recusado sem substituir a instalação anterior',async t=>{
    const root=await rig(t),exe=temurinJavaPath(root);await fs.mkdir(path.dirname(exe),{recursive:true})
    await fs.writeFile(exe,'arquivo que não será executado')
    for(const length of [7,TEMURIN.size]){
        const fetchImpl=async()=>new Response(Buffer.alloc(length),{headers:{'content-length':String(length)}})
        await assert.rejects(ensureTemurin({root,fetchImpl}),{code:supported?'TEMURIN_INVALID':'TEMURIN_PLATFORM'})
        assert.equal(await fs.readFile(exe,'utf8'),'arquivo que não será executado')
        assert.deepEqual(await fs.readdir(root),[path.basename(path.dirname(path.dirname(exe)))])
    }
})
