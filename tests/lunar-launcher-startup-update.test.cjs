'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {createHash,generateKeyPairSync,sign}=require('node:crypto')
const {makeUpdater}=require('../app/lunar/launcher-update.cjs')._forTests

const feed='https://floas-smp.squareweb.app/downloads/launcher-update.json'
const binary='https://floas-smp.squareweb.app/downloads/FloasSMP-Launcher.exe'
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')

async function fixture(t) {
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'floas-auto-update-')))
    t.after(()=>fs.rm(root,{force:true,recursive:true,maxRetries:5}))
    const target=path.join(root,'Meu Floas.exe'), source=path.join(root,'app'), userDir=path.join(root,'perfil')
    await fs.mkdir(source)
    const {publicKey,privateKey}=generateKeyPairSync('ed25519')
    const installed=Buffer.from('fixture - versão instalada')
    const update=Buffer.from('fixture - versão seguinte')
    const helper=Buffer.from('aplicador de teste'),reopener=Buffer.from('reinício de teste')
    await Promise.all([
        fs.writeFile(target,installed),
        fs.writeFile(path.join(source,'launcher-update-public.pem'),publicKey.export({type:'spki',format:'pem'})),
        fs.writeFile(path.join(source,'launcher-update-apply.exe'),helper),
        fs.writeFile(path.join(source,'launcher-update-reopen.exe'),reopener)
    ])
    const manifest={schema:1,product:'FloasSMP Launcher',channel:'stable',platform:'win32',arch:'x64',
        version:'3.8.0',url:binary,sha256:hash(update),size:update.length}
    const envelope=()=>{
        const data=Buffer.from(JSON.stringify(manifest))
        return {payload:data.toString('base64'),signature:sign(null,data,privateKey).toString('base64')}
    }
    const requests=[],spawns=[],states=[]
    const deps={platform:'win32',arch:'x64',source,env:{PORTABLE_EXECUTABLE_FILE:target,PORTABLE_EXECUTABLE_DIR:root},
        helperDigest:hash(helper),reopenerDigest:hash(reopener),rate:0,
        fetchImpl:async url=>{
            requests.push(url)
            if(url===feed)return Response.json(envelope())
            assert.equal(url,binary)
            return new Response(update)
        },
        detach:async(file,args)=>{spawns.push({file,args})}}
    const create=(override={})=>makeUpdater({app:{isPackaged:true,getVersion:()=>'3.7.6'},userDir,onState:s=>states.push(s.phase)}, {...deps,...override})
    return {root,target,installed,update,userDir,create,manifest,envelope,deps,requests,spawns,states}
}

test('ao abrir, baixa o alvo assinado uma vez e só confirma o reinício quando o helper inicia',async t=>{
    const f=await fixture(t)
    let started, spawned
    const starting=new Promise(resolve=>{started=resolve})
    const launched=new Promise(resolve=>{spawned=resolve})
    const updater=f.create({detach:(file,args)=>{f.spawns.push({file,args});started();return launched}})
    const a=updater.check(),b=updater.check()
    assert.strictEqual(a,b)
    assert.equal((await a).phase,'ready')
    assert.deepEqual(f.requests,[feed,binary])
    const applying=updater.applyAndRestart()
    assert.equal(updater.state().phase,'applying')
    assert.equal(await updater.applyAndRestart(),false)
    await starting
    updater.close()
    assert.equal(f.spawns.length,1)
    const [{file,args}]=f.spawns
    assert.match(path.basename(file),/^floas-reopen-/)
    const [swapper,target,candidate,oldHash,newHash,from,to,pid,ppid,status]=args
    assert.match(path.basename(swapper),/^floas-apply-/)
    assert.equal(target,f.target);assert.equal(hash(await fs.readFile(candidate)),newHash)
    assert.equal(oldHash,hash(f.installed));assert.equal(from,'3.7.6');assert.equal(to,'3.8.0')
    assert.equal(pid,String(process.pid));assert.equal(ppid,String(process.ppid))
    assert.equal(path.dirname(status),path.join(f.userDir,'launcher-updates'))
    spawned();assert.equal(await applying,true)
    assert.equal(f.spawns.length,1)
})

test('tentativa interrompida libera a versão atual sem laço; tentar de novo usa cópia validada',async t=>{
    const f=await fixture(t)
    const failed=f.create({detach:async()=>{throw Error('helper indisponível')}})
    assert.equal((await failed.check()).phase,'ready')
    assert.equal(await failed.applyAndRestart(),false)
    assert.equal(failed.state().phase,'error')
    failed.close()
    const recovered=f.create()
    assert.equal((await recovered.check()).phase,'error')
    assert.equal(await recovered.applyAndRestart(),false)
    assert.deepEqual(f.requests,[feed,binary,feed])
    assert.equal((await recovered.check({manual:true})).phase,'ready')
    assert.equal(await recovered.applyAndRestart(),true)
    assert.deepEqual(f.requests,[feed,binary,feed,feed])
    recovered.close();assert.equal(f.spawns.length,1)
})

test('fechar normalmente aplica sem reabrir e a versão já atual não dispara um helper',async t=>{
    const f=await fixture(t), updater=f.create()
    await updater.check();updater.close();updater.close()
    assert.equal(f.spawns.length,1)
    assert.match(path.basename(f.spawns[0].file),/^floas-apply-/)
    assert.equal(f.spawns[0].args[0],f.target)
    for(const version of ['3.7.6','3.7.5']){
        f.manifest.version=version
        const current=f.create()
        assert.equal((await current.check()).phase,'current')
        assert.equal(await current.applyAndRestart(),false)
        current.close()
    }
    assert.equal(f.spawns.length,1)
    assert.deepEqual(f.requests,[feed,binary,feed,feed])
})

test('pacote corrompido, assinatura estranha e falha de rede preservam a instalação',async t=>{
    const f=await fixture(t)
    for(const bad of ['sha','signature','offline']){
        const checked=f.create({fetchImpl:async (url,options)=>{
            if(bad==='offline') throw Error('offline')
            if(url===feed&&bad==='signature')return Response.json({...f.envelope(),signature:Buffer.alloc(64).toString('base64')})
            return url===binary?new Response(Buffer.alloc(f.update.length)):f.deps.fetchImpl(url,options)
        }})
        assert.equal((await checked.check()).phase,'error',bad)
        assert.equal(await checked.applyAndRestart(),false)
        checked.close()
        assert.deepEqual(await fs.readFile(f.target),f.installed)
        assert.deepEqual((await fs.readdir(f.root)).filter(name=>/\.(?:part|pending)$/.test(name)),[])
    }
    assert.equal(f.spawns.length,0)
})

test('verificação lenta tem prazo e fechar durante a verificação cancela a transferência',async t=>{
    const f=await fixture(t)
    const waitForAbort=(_url,{signal})=>new Promise((resolve,reject)=>{
        signal.throwIfAborted()
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
    })
    // Ref the harness while the updater intentionally uses an unref'ed timeout.
    const keepAlive=setTimeout(()=>{},2000)
    t.after(()=>clearTimeout(keepAlive))
    const slow=f.create({feedTimeoutMs:20,fetchImpl:waitForAbort})
    assert.equal((await slow.check()).phase,'error')
    const cancelled=f.create({fetchImpl:waitForAbort}),result=cancelled.check()
    cancelled.close()
    await result
    assert.equal(await cancelled.applyAndRestart(),false)
    assert.equal(f.spawns.length,0)
})

test('candidato alterado após o download impede o encerramento automático da cópia aberta',async t=>{
    const f=await fixture(t),updater=f.create()
    assert.equal((await updater.check()).phase,'ready')
    const candidate=(await fs.readdir(f.root)).find(file=>file.endsWith('.pending'))
    assert.ok(candidate)
    await fs.writeFile(path.join(f.root,candidate),Buffer.alloc(f.update.length))
    assert.equal(await updater.applyAndRestart(),false)
    assert.equal(updater.state().phase,'error')
    assert.equal(f.spawns.length,0)
    assert.deepEqual(await fs.readFile(f.target),f.installed)
})

test('fechar ou cancelar enquanto os arquivos são revalidados nunca entrega um reinício ao Windows',async t=>{
    for (const useSignal of [false,true]) {
        const f=await fixture(t),updater=f.create()
        await updater.check()
        const controller=new AbortController()
        const pending=updater.applyAndRestart({signal:controller.signal})
        assert.equal(updater.state().phase,'applying')
        if (useSignal) controller.abort()
        else updater.close()
        assert.equal(await pending,false)
        assert.equal(f.spawns.length,0)
        const notes=await fs.readdir(path.join(f.userDir,'launcher-updates'))
        assert.equal(notes.some(file=>file.endsWith('.attempt')),false)
        if (useSignal) {
            updater.close()
            assert.match(path.basename(f.spawns[0].file),/^floas-apply-/)
        }
    }
})
