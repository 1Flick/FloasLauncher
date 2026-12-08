'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
const {createRuntimePrefs}=require('../app/lunar/runtime-prefs.cjs')
const {createJavaChoice}=require('../app/lunar/runtime-choice.cjs')
const {preflightJava}=require('../app/lunar/native-runtime.cjs')
const {preparePlaySession}=require('../app/lunar/play.cjs')
const platformDefault = process.platform === 'win32' && process.arch === 'x64' ? 'temurin21' : 'temurin'

async function rig(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-choice-'))
    t.after(()=>fs.rm(root,{force:true,recursive:true}))
    const prefs=createRuntimePrefs(root,{total:32*1024**3})
    return {root,prefs}
}
test('preferências antigas usam o padrão da plataforma e preservam RAM/manual até a troca de Java',async t=>{
    const {root,prefs}=await rig(t),file=path.join(root,'lunar-runtime.json'),manual=path.join(root,'java.exe')
    await fs.writeFile(manual,'fixture não executada');await fs.writeFile(file,JSON.stringify({memoryMiB:10240,javaPath:manual}))
    const migrated=await prefs.read()
    assert.equal(migrated.javaProvider,platformDefault)
    assert.equal(migrated.javaPath,manual)
    assert.equal(migrated.memoryMiB,10240)
    const starts=[],progress=[]
    let fail=true,busy=false
    const choice=createJavaChoice({prefs,runtimeDir:root,isBusy:()=>busy,onProgress:p=>progress.push(p),install:async opt=>{
        starts.push(opt.root);assert.equal(opt.signal.aborted,false)
        if(fail)throw Error('simulado')
        opt.onProgress(100,100);return path.join(root,'managed','java.exe')
    }})
    assert.equal((await choice.select('graalvm')).ok,false)
    assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),{memoryMiB:10240,javaPath:manual})
    fail=false;assert.equal((await choice.select('graalvm')).ok,true)
    const reopened=createRuntimePrefs(root,{total:32*1024**3});assert.equal((await reopened.read()).javaProvider,'graalvm')
    assert.equal((await reopened.read()).javaPath,'');assert.equal((await reopened.read()).memoryMiB,10240)
    assert.deepEqual(progress.at(-1),{provider:'graalvm',downloadedBytes:100,totalBytes:100})
    busy=true;assert.equal((await choice.select('temurin')).ok,false)
    busy=false;assert.equal((await choice.select('https://example.invalid')).ok,false)
    assert.equal((await choice.select('temurin')).ok,true);assert.equal((await reopened.read()).javaProvider,'temurin')
    assert.deepEqual(starts,[root,root])
})
test('dupla seleção e fechamento da janela não gravam uma instalação que foi cancelada',async t=>{
    const {root,prefs}=await rig(t)
    const choice=createJavaChoice({runtimeDir:root,prefs,isBusy:()=>false,install:async({signal})=>{
        signal.throwIfAborted()
        await new Promise((_,rej)=>signal.addEventListener('abort',()=>rej(signal.reason),{once:true}))
    }})
    const first=choice.select('graalvm')
    assert(choice.busy());assert.equal((await choice.select('temurin')).ok,false)
    await choice.cancel();assert.equal((await first).ok,false)
    assert.equal(choice.busy(),false);assert.equal((await prefs.read()).javaProvider,platformDefault)
})
test('preparo sem preferência usa o padrão da plataforma; escolha explícita de Java 21 usa o provedor correto',async t=>{
    const {root}=await rig(t)
    const temurin17=path.join(root,'temurin17','bin','java.exe')
    const temurin21=path.join(root,'temurin21','bin','java.exe')
    const graal21=path.join(root,'graal21','bin','java.exe')
    const providers={
        runtimeDir:root, cacheOnly:true, install:assert.fail, graal:assert.fail, fetchImpl:assert.fail,
        find:async()=>temurin17,
        java21:async opts=>{assert.equal(opts.root,root);assert.equal(opts.cacheOnly,true);return temurin21},
        graal21:async opts=>{assert.equal(opts.root,root);assert.equal(opts.cacheOnly,true);return graal21}
    }
    assert.equal(await preflightJava(providers),platformDefault==='temurin21'?temurin21:temurin17)
    assert.equal(await preflightJava({...providers,javaProvider:'temurin21'}),temurin21)
    assert.equal(await preflightJava({...providers,javaProvider:'graalvm21'}),graal21)
})
test('Jogar com conta Lunar ou Microsoft usa a distribuição escolhida; Graal indisponível não vira Temurin',async t=>{
    const {root}=await rig(t)
    const local={mode:'local',name:'Teste_QA',uuid:require('../app/lunar/local-identities.cjs').offlineUuid('Teste_QA'),sessionId:'a'.repeat(32)}
    const ms={accessToken:'fake-for-test-not-a-real-minecraft-token',uuid:'12345678123442348234123456789abc',name:'Teste_QA'}
    const bin=path.join(root,'graal','bin','java.exe')
    for(const session of [local,ms]){
        const selected=await preparePlaySession({session,getSession:()=>session,preparePack:async()=>({ok:true}),hasDistribution:async()=>true,
            readOptions:async()=>({javaPath:'',javaProvider:'graalvm',memoryMiB:10240}),
            prepareJava:opt=>preflightJava({...opt,runtimeDir:root,cacheOnly:true,find:assert.fail,install:assert.fail,
                graal:async o=>{assert.equal(o.root,root);assert(o.cacheOnly);return bin}})})
        assert.equal(selected.javaPath,bin);assert.equal(selected.javaProvider,'graalvm');assert.equal(selected.memoryMiB,10240)
    }
    await assert.rejects(preflightJava({runtimeDir:root,javaProvider:'graalvm',find:assert.fail,install:assert.fail,
        graal:async()=>{throw Error('Graal indisponível')}}),/Graal indisponível/)
})
