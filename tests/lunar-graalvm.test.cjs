'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
const {GRAALVM,GRAAL_VM_ARGS,ensureGraalVM,graalJavaPath}=require('../app/lunar/graalvm.cjs')
const {temurinJavaPath}=require('../app/lunar/temurin.cjs')
const supported=process.platform==='win32'&&process.arch==='x64'
async function rig(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-graal-test-'))
    t.after(()=>fs.rm(root,{recursive:true,force:true}));return root
}
test('GraalVM: Windows x64 publicado pela BellSoft, cache e binários separados do Temurin',async t=>{
    const root=await rig(t)
    assert.equal(new URL(GRAALVM.url).hostname,'github.com')
    assert.match(new URL(GRAALVM.url).pathname,/^\/bell-sw\/LibericaNIK\/releases\//)
    assert.notEqual(graalJavaPath(root),temurinJavaPath(root))
    assert.deepEqual(GRAAL_VM_ARGS,[],'O compilador Graal é nativo da distribuição, sem flags especiais do jogador')
    assert.match(GRAALVM.sha256,/^[0-9a-f]{64}$/);assert.match(GRAALVM.treeSha256,/^[0-9a-f]{64}$/)
    assert.equal(GRAALVM.size,278972342)
    await assert.rejects(ensureGraalVM({root,cacheOnly:true,fetchImpl:()=>assert.fail('rede offline')}),{code:supported?'GRAALVM_CACHE_MISS':'GRAALVM_PLATFORM'})
    assert.deepEqual(await fs.readdir(root),[])
})
test('GraalVM: cancelamento falha fechado; não executa cache adulterado nem troca de Java',async t=>{
    const root=await rig(t),exe=graalJavaPath(root),other=temurinJavaPath(root)
    for(const file of [exe,other]){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,'QA: não é um executável')}
    await assert.rejects(ensureGraalVM({root,signal:AbortSignal.abort()}),{name:'AbortError'})
    await assert.rejects(ensureGraalVM({root,cacheOnly:true}),{code:supported?'GRAALVM_CACHE_MISS':'GRAALVM_PLATFORM'})
    assert.equal(await fs.readFile(other,'utf8'),'QA: não é um executável')
    assert.equal(await fs.readFile(exe,'utf8'),'QA: não é um executável')
})
test('GraalVM: download truncado ou redirecionado para host não oficial não altera o cache',async t=>{
    const root=await rig(t)
    for(const bad of [()=>new Response(null,{status:302,headers:{location:'https://example.invalid/file.zip'}}),()=>new Response(Buffer.from('QA'),{status:200})]){
        let calls=0
        await assert.rejects(ensureGraalVM({root,fetchImpl:async(u,opts)=>{
            calls++;assert.equal(u,GRAALVM.url);assert.equal(opts.redirect,'manual');assert.equal(opts.credentials,'omit');return bad()
        }}),{code:supported?'GRAALVM_INVALID':'GRAALVM_PLATFORM'})
        assert.equal(calls,supported?1:0);assert.deepEqual(await fs.readdir(root),[])
    }
})
