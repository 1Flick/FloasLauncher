'use strict'
const {test}=require('node:test'), assert=require('node:assert/strict')
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
const {EventEmitter}=require('node:events'),{createHash}=require('node:crypto')
const {playInstance,memoryMiB,buildLaunchPlan,preparePlaySession}=require('../app/lunar/play.cjs')
const {artifact,VERSION,verifyJava,prepareRuntime,preflightJava}=require('../app/lunar/native-runtime.cjs')
const {limits}=require('../app/lunar/runtime-prefs.cjs')
const {offlineUuid}=require('../app/lunar/local-identities.cjs')
const localSession=()=>({mode:'local',name:'LunarQA',uuid:offlineUuid('LunarQA'),sessionId:require('node:crypto').randomBytes(24).toString('base64url')})
const session={name:'LunarQA',uuid:'12345678123412341234123456789abc',accessToken:'fake-for-test-not-a-real-minecraft-token'}
test('autorização vem antes do canal: rejeita visitante/local/expiração sem sequer chamar o preparador',async()=>{
    let calls=0
    for(const invalid of [null,{provider:'local',name:'Luna'}, {...session,expiresAt:Date.now()-100},
        {mode:'offline',uuid:session.uuid,name:session.name,verifiedUntil:Date.now()-100}]){
        await assert.rejects(preparePlaySession({session:invalid,getSession:()=>invalid,preparePack:()=>{calls++;throw Error()},readOptions:()=>({})}))
    }
    assert.equal(calls,0)
    const local=localSession()
    const publicRequests=[]
    for(const good of [session,local]){
        const result=await preparePlaySession({session:good,getSession:()=>good,preparePack:async o=>{publicRequests.push(o);return {ok:true}},
            readOptions:async()=>({memoryMiB:4096})})
        assert.equal(result.session,good);assert.equal(result.memoryMiB,4096)
    }
    assert.deepEqual(publicRequests,[{signal:undefined},{signal:undefined}])
    const attempt=(getSession,outcome)=>preparePlaySession({session,getSession,preparePack:async()=>outcome,readOptions:()=>({})})
    await assert.rejects(attempt(()=>null,{ok:true}),/conta mudou/i)
    await assert.rejects(attempt(()=>session,{ok:false,message:'Índice indisponível.'}),/Índice indisponível/)
})
async function temp(t){
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'lunar-native-test-')))
    t.after(()=>fs.rm(root,{recursive:true,force:true}))
    return root
}
test('Jogar com Temurin 17 selecionado usa cache ou instalação automática e respeita sessão e cancelamento',async t=>{
    const runtimeDir=await temp(t), present=path.join(runtimeDir,'java-validado'), official=path.join(runtimeDir,'temurin-java')
    async function run({who=session,pack=true,found=null,cancel=false,revoke=false,manual='',invalidManual=false,cacheOnly=false}={}){
        const calls=[],controller=new AbortController();let latest=who
        const op=preparePlaySession({session:who,getSession:()=>latest,signal:controller.signal,readOptions:async()=>({javaProvider:'temurin',javaPath:manual,memoryMiB:4096}),
            hasDistribution:async()=>{calls.push('distribuição');return pack},
            prepareJava:opts=>preflightJava({...opts,runtimeDir,cacheOnly,find:async()=>{calls.push('procurar');if(cancel)controller.abort();if(revoke)latest=null;return found},
                verify:async file=>{calls.push('manual');if(invalidManual)throw Error('Java inválido');return file},
                install:async()=>{calls.push('download');return official}}),
            preparePack:async()=>{calls.push('mods');return {ok:true}}})
        try{return {options:await op,calls}}catch(error){return {error,calls}}
    }
    const none=await run({who:null});assert.ok(none.error);assert.deepEqual(none.calls,[])
    const empty=await run({pack:false});assert.ok(empty.error);assert.deepEqual(empty.calls,['distribuição'])
    const cached=await run({found:present});assert.equal(cached.options.javaPath,present);assert.deepEqual(cached.calls,['distribuição','procurar','mods'])
    const fresh=await run();assert.equal(fresh.options.javaPath,official);assert.deepEqual(fresh.calls,['distribuição','procurar','download','mods'])
    const selected=await run({manual:present});assert.equal(selected.options.javaPath,present);assert.deepEqual(selected.calls,['distribuição','manual','mods'])
    const bad=await run({manual:present,invalidManual:true});assert.ok(bad.error);assert.deepEqual(bad.calls,['distribuição','manual'])
    for(const args of [{cancel:true},{revoke:true},{cacheOnly:true}]){const blocked=await run(args);assert.ok(blocked.error);assert.deepEqual(blocked.calls,['distribuição','procurar'])}
    const lunar=await run({who:localSession()});assert.equal(lunar.options.javaPath,official);assert.deepEqual(lunar.calls,['mods','procurar','download'])
})
test('Jogar com nickname consulta o índice sempre, aplica atualização, não envia identidade e usa só cache íntegro se ficar sem rede',async t=>{
    const {createPackService}=require('../app/lunar/pack-service.cjs')
    const {ensureLunarInstance}=require('../app/lunar/instance.cjs')
    const root=await temp(t),profile=path.join(root,'perfil'),dataDir=path.join(root,'metadados')
    const channel='https://mods.example.org/lunar/canal.json',asset='https://mods.example.org/lunar/files/fixture.bin'
    let bytes=Buffer.from('lunar QA fixture'),release='1.0.0',unreachable=false
    const manifest=()=>({format:2,id:'floas-smp',minecraft:'1.20.1',loader:'forge-47.4.28',version:release,files:[
        {path:'mods/Fixture.jar',url:asset,sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length}]})
    const requested=[],who=localSession()
    const svc=createPackService({getProfile:()=>profile,ensureProfile:async()=>(await ensureLunarInstance(profile)).path,
        dataDir,defaultSource:channel,checkRunning:async()=>false,fetchImpl:async(url,{headers})=>{
            const h=new Headers(headers)
            for(const key of ['authorization','cookie','xuid','uuid','access_token'])assert.equal(h.has(key),false)
            assert.ok(!JSON.stringify([url,headers]).includes(who.uuid))
            assert.ok(!JSON.stringify([url,headers]).includes(who.name))
            requested.push(url)
            if(url===channel){
                if(unreachable)throw Object.assign(Error('QA: sem rede'),{code:'ENETUNREACH'})
                return Response.json(manifest())
            }
            assert.equal(url,asset);return new Response(bytes,{headers:{'content-length':String(bytes.length)}})
        }})
    assert.equal((await svc.init()).phase,'ready')
    const prepare=()=>preparePlaySession({session:who,getSession:()=>who,preparePack:svc.prepareForPlay,readOptions:()=>({}),
        prepareJava:()=>'/fixture/java',hasDistribution:()=>assert.fail()})
    assert.equal((await prepare()).session,who)
    assert.deepEqual(requested,[channel,channel,asset])
    requested.length=0;assert.equal((await prepare()).session,who);assert.deepEqual(requested,[channel])
    bytes=Buffer.from('lunar QA atualizado');release='1.0.1'
    requested.length=0;assert.equal((await prepare()).session,who);assert.deepEqual(requested,[channel,asset])
    assert.deepEqual(await fs.readFile(path.join(profile,'mods','Fixture.jar')),bytes)
    unreachable=true;requested.length=0;assert.equal((await prepare()).session,who);assert.deepEqual(requested,[channel])
    assert.equal(svc.snapshot().stage,'local-verified')
    await fs.unlink(path.join(profile,'mods','Fixture.jar'));requested.length=0
    await assert.rejects(prepare(),/cópia local ausente ou incompleta/i);assert.deepEqual(requested,[channel])
})
function sources(){
    const scope={calls:[],exits:[],stages:[],active:null}
    const opts={session,
        prepare:async({runtimeDir,onStatus})=>{scope.calls.push('prepare');onStatus({phase:'java',message:'fixture',busy:true});return {version:{id:VERSION},runtimeDir}},
        buildPlan:async(prepared,gamePath,who)=>{
            assert.deepEqual(who,session)
            assert.notEqual(gamePath,prepared.runtimeDir)
            scope.calls.push('plan')
            return {javaPath:'java.exe',args:['@static-vm-args','game.class','--accessToken',who.accessToken],argFile:path.join(prepared.runtimeDir,'static-test-file.txt')}
        },
        spawnImpl:(cmd,args,options)=>{
            scope.calls.push('spawn')
            assert.equal(cmd,'java.exe');assert.ok(args.includes(session.accessToken));assert.equal(options.shell,false)
            assert.equal(options.detached,true);assert.equal(options.stdio,'ignore')
            const child=new EventEmitter();child.pid=5678;child.unref=()=>{}
            scope.active=child;process.nextTick(()=>child.emit('spawn'));return child
        },onExit:e=>scope.exits.push(e),onStatus:s=>scope.stages.push(s)}
    return {scope,opts}
}

test('sem sessão Minecraft, sem perfil elegível ou sessão vencida não prepara nem inicia processo',async t=>{
    const root=await temp(t),{scope,opts}=sources()
    for(const invalid of [null,{...session,accessToken:''},{...session,uuid:'invalid'},{...session,expiresAt:Date.now()-100},
        {provider:'local',name:'Luna'}]){
        const r=await playInstance(root,{...opts,session:invalid})
        assert.equal(r.ok,false);assert.ok(!r.message.includes(session.accessToken))
    }
    assert.equal((await playInstance('relative',opts)).ok,false)
    assert.deepEqual(scope.calls,[])
})
test('spawn nativo sem shell/Web/CurseForge, retorno com PID e bloqueio até a saída do processo',async t=>{
    const root=await temp(t),{opts,scope}=sources()
    opts.runtimeDir=path.join(root,'runtime');const game=path.join(root,'gamedir')
    await fs.mkdir(game)
    const start=await playInstance(game,opts)
    assert.equal(start.ok,true,start.message);assert.equal(start.pid,5678)
    assert.ok(!JSON.stringify([start,scope.stages]).includes(session.accessToken))
    assert.equal((await playInstance(game,opts)).ok,false)
    assert.deepEqual(scope.calls,['prepare','plan','spawn'])
    scope.active.emit('exit',0,null)
    assert.deepEqual(scope.exits,[{code:0,signal:null}])
    assert.equal((await playInstance(game,opts)).ok,true)
    scope.active.emit('exit',0,null)
})
test('cancelar, falha na preparação ou expiração antes do spawn não disparam Java nem vazam a credencial',async t=>{
    const game=await temp(t),{scope,opts}=sources()
    opts.runtimeDir=path.join(game,'cache')
    assert.equal((await playInstance(game,{...opts,signal:AbortSignal.abort()})).ok,false)
    const failed=await playInstance(game,{...opts,prepare:async()=>{throw Error(session.accessToken)}})
    assert.equal(failed.ok,false);assert.ok(!JSON.stringify(failed).includes(session.accessToken))
    const who={...session,expiresAt:Date.now()+60000}
    const expired=await playInstance(game,{...opts,session:who,buildPlan:async()=>{who.expiresAt=Date.now()-1;return {argFile:path.join(game,'no-args-file')}}})
    assert.equal(expired.ok,false);assert.match(expired.message,/expirou/)
    assert.ok(!scope.calls.includes('spawn'))
})
test('cache com hash válido não refaz download; conteúdo incorreto não substitui arquivo anterior',async t=>{
    const root=await temp(t),file=path.join(root,'assets','object'),bytes=Buffer.from('conteúdo verificado')
    const info={url:'https://resources.download.minecraft.net/fixture',size:bytes.length,sha1:createHash('sha1').update(bytes).digest('hex')}
    let network=0;const options={fetchImpl:async()=>{network++;return new Response(bytes)}}
    await artifact(file,info,options);await artifact(file,info,options)
    assert.equal(network,1);assert.deepEqual(await fs.readFile(file),bytes)
    await assert.rejects(artifact(file,{...info,sha1:'0'.repeat(40)},options),/Checksum/)
    assert.deepEqual(await fs.readFile(file),bytes)
    assert.deepEqual(await fs.readdir(path.dirname(file)),['object'])
    await assert.rejects(artifact(file,{...info,url:'http://downloads.example.org/injection'},options),/Origem/)
})
test('limites de RAM correspondem à configuração do launcher e executável Java precisa ser absoluto',async()=>{
    const {minMemoryMiB,maxMemoryMiB}=limits()
    assert.equal(memoryMiB(-100),minMemoryMiB)
    assert.equal(memoryMiB(maxMemoryMiB),maxMemoryMiB)
    assert.equal(memoryMiB(maxMemoryMiB+20000),maxMemoryMiB)
    await assert.rejects(verifyJava('java'),/absoluto/)
})

test('recibos antigos, perfis locais com UUID adulterado ou tokens nunca chegam ao Java',async t=>{
    const game=await temp(t),{scope,opts}=sources()
    const old={mode:'offline',name:session.name,uuid:session.uuid,verifiedUntil:Date.now()+600000}
    for(const invalid of [old,{...old,accessToken:session.accessToken},{...localSession(),accessToken:session.accessToken},{...localSession(),uuid:session.uuid}]){
        assert.equal((await playInstance(game,{...opts,session:invalid})).ok,false)
    }
    assert.deepEqual(scope.calls,[])
})
test('checagem interna de cache não baixa arquivos; cache íntegro é aceito',async t=>{
    const root=await temp(t),file=path.join(root,'resource'),bytes=Buffer.from('cache real de teste')
    const info={url:'https://resources.download.minecraft.net/test',size:bytes.length,sha1:createHash('sha1').update(bytes).digest('hex')}
    let connections=0
    const noNetwork={cacheOnly:true,fetchImpl:async()=>{connections++;throw Error('no internet')}}
    await assert.rejects(prepareRuntime({...noNetwork,runtimeDir:path.join(root,'new')}),/cache local está incompleto/)
    await assert.rejects(artifact(file,info,noNetwork),/cache local está incompleto/)
    await fs.writeFile(file,'danificado');await assert.rejects(artifact(file,info,noNetwork),/cache local está incompleto/)
    assert.equal(await fs.readFile(file,'utf8'),'danificado')
    await fs.writeFile(file,bytes);await artifact(file,info,noNetwork)
    assert.equal(connections,0)
})
test('instalações existentes: os manifestos moderno e antigo comandam argv das duas identidades; Java 8 não recebe @argfile',async t=>{
    const {Version}=require('@xmcl/core'),root=await temp(t),external=path.join(root,'instalação com espaços'),game=path.join(root,'mundo'),workDir=path.join(root,'dados do Lunar')
    await fs.mkdir(game);const marker=Buffer.from('fixture de JAR local; não executada')
    const placeholders=['--username','${auth_player_name}','--uuid','${auth_uuid}','--userType','${user_type}']
    for(const legacy of [false,true]){
        const id=legacy?'1.6.4':'1.20.1',dir=path.join(external,'versions',id)
        await fs.mkdir(dir,{recursive:true})
        await fs.writeFile(path.join(dir,id+'.jar'),marker)
        const raw={id,mainClass:'qa.Example',assets:'legacy',type:'release',libraries:[],downloads:{client:{sha1:createHash('sha1').update(marker).digest('hex'),size:marker.length}},
            ...(legacy?{minecraftArguments:[...placeholders,'--session','${auth_session}'].join(' ')}:
                {arguments:{jvm:['-Djava.library.path=${natives_directory}','-cp','${classpath}'],game:[...placeholders,'--accessToken','${auth_access_token}']}})}
        await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify(raw))
        const version=await Version.parse(external,id)
        for(const identity of [localSession(),session]){
            const local=identity.mode==='local',uuid=identity.uuid.replaceAll('-','')
            const p=await buildLaunchPlan({version,javaPath:'/fixture/java',runtimeDir:external,javaMajor:legacy?8:17},game,identity,{installed:true,workDir})
            const at=flag=>p.args[p.args.indexOf(flag)+1]
            assert.equal(at('--username'),identity.name);assert.equal(at('--userType'),local?'legacy':'msa');assert.equal(at('--uuid'),uuid)
            assert.equal(legacy?at('--session'):at('--accessToken'),legacy?(local?'-':'token:'+session.accessToken+':'+uuid):(local?'0':session.accessToken))
            assert.ok(!p.args.includes('--disableMultiplayer'));assert.ok(!p.args.includes('--disableChat'));assert.ok(!p.args.includes('--demo'))
            if(legacy){assert.equal(p.argFile,null);assert.ok(!p.args[0].startsWith('@'));assert.ok(!p.args.includes('--accessToken'))}
            else {assert.ok(p.argFile.startsWith(workDir+path.sep));assert.ok(!(await fs.readFile(p.argFile,'utf8')).includes(session.accessToken))}
            assert.ok(!p.args.some(x=>x.includes('${')))
        }
        assert.deepEqual(await fs.readdir(external),['versions'])
    }
})
test('trocar de conta ou entrar novamente no mesmo nickname cancela a preparação anterior',async t=>{
    const root=await temp(t),{opts,scope}=sources(),who=localSession()
    for(const replacement of [null,session,localSession()]){
        let active=who
        const outcome=await playInstance(root,{...opts,session:who,getSession:()=>active,prepare:async()=>{
            active=replacement;return {version:{id:VERSION},runtimeDir:root}
        }})
        assert.equal(outcome.ok,false);assert.match(outcome.message,/conta mudou/i);assert.deepEqual(scope.calls,[])
    }
})
test('somente a sessão local atual, verificada pela conta principal, pode preparar T3 ou uma instalação externa',async t=>{
    const root=await temp(t),signed=localSession(),{sessionId:unused,...publicIdentity}=signed
    for(const installed of [false,true])for(const [snapshot,getSession] of [
        [signed,undefined],[signed,()=>null],[signed,localSession],
        [publicIdentity,()=>publicIdentity],[{...signed,password:'test-only'},()=>signed]
    ]){
        let calls=0
        const wrong=()=>{calls++;throw Error('não deve chamar')}
        const r=await playInstance(root,{installed,session:snapshot,getSession,prepare:wrong,buildPlan:wrong,spawnImpl:wrong})
        assert.equal(r.ok,false)
        await assert.rejects(preparePlaySession({session:snapshot,getSession,readOptions:wrong,preparePack:wrong,prepareJava:wrong}))
        assert.equal(calls,0)
    }
})
test('cache oficial real (opt-in): perfil de nickname e JVM --dry-run, sem rede ou credenciais', {
    skip: !process.env.LUNAR_TEST_RUNTIME
},async t=>{
    const game=await temp(t)
    let connections=0
    const runtime=await prepareRuntime({runtimeDir:process.env.LUNAR_TEST_RUNTIME,javaPath:process.env.LUNAR_E2E_JAVA17,cacheOnly:true,fetchImpl:async()=>{connections++;throw Error('network unexpected')}})
    const plan=await buildLaunchPlan(runtime,game,localSession())
    t.after(()=>fs.rm(plan.argFile,{force:true}))
    assert.deepEqual(plan.args.filter(x=>['--disableChat','--disableMultiplayer'].includes(x)),[])
    assert.equal(plan.args[plan.args.indexOf('--accessToken')+1],'0') // Required non-secret CLI placeholder.
    for(const arg of ['--xuid','--clientId','--quickPlayMultiplayer','--quickPlayRealms','--server'])assert.ok(!plan.args.includes(arg))
    assert.ok(!JSON.stringify(plan.args).includes(session.accessToken))
    const exec=require('node:util').promisify(require('node:child_process').execFile)
    await exec(plan.javaPath,[plan.args[0],'--dry-run',...plan.args.slice(1)],{cwd:game,windowsHide:true,timeout:20000})
    assert.equal(connections,0)
})
