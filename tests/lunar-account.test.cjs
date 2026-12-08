'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const {createHash,randomUUID} = require('node:crypto')
const {createAccountService} = require('../app/lunar/account.cjs')

const make = extra => createAccountService({clientId:randomUUID(),...extra})
const scope='XboxLive.signin'
const mc='https://api.minecraftservices.com/'
async function temp(t) {
    const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-auth-'))
    t.after(()=>fs.rm(dataDir,{recursive:true,force:true}))
    return dataDir
}
function browser() {
    const got=Promise.withResolvers()
    return {got:got.promise, shell:{openExternal:async url=>got.resolve(new URL(url))}}
}
function back(authorize,state,query) {
    const dest=new URL(authorize.searchParams.get('redirect_uri'))
    return new Promise((resolve,reject)=>{
        const req=http.get({hostname:'127.0.0.1',port:dest.port,path:'/?'+new URLSearchParams({state,...query}),
            headers:{Host:dest.host},agent:false},res=>{res.resume();res.once('end',()=>resolve(res.statusCode))})
        req.on('error',reject)
    })
}

test('PKCE real via loopback, Xbox → XSTS → token Minecraft, licença e perfil; sem token no renderer ou em disco',async t=>{
    const dataDir=await temp(t), b=browser(), clientId=randomUUID()
    const changes=[], reads=[]
    let auth
    const svc=make({clientId,dataDir,shell:b.shell,onChange:s=>changes.push(s),fetchImpl:async (url,init)=>{
        reads.push(url)
        assert.equal(init.redirect,'error')
        if (url.endsWith('/token')) {
            const p=init.body
            assert.equal(url,'https://login.microsoftonline.com/consumers/oauth2/v2.0/token')
            assert.equal(init.method,'POST'); assert.equal(p.get('client_id'),clientId)
            assert.equal(p.get('scope'),scope); assert.equal(p.get('code'),'fixture-single-use')
            assert.equal(p.get('redirect_uri'),auth.searchParams.get('redirect_uri')); assert.equal(p.has('client_secret'),false)
            assert.equal(createHash('sha256').update(p.get('code_verifier')).digest('base64url'),auth.searchParams.get('code_challenge'))
            return Response.json({token_type:'Bearer',access_token:'test-token-no-real-identity',refresh_token:'never-saved'})
        }
        if(url==='https://user.auth.xboxlive.com/user/authenticate'){
            assert.equal(JSON.parse(init.body).Properties.RpsTicket,'d=test-token-no-real-identity')
            return Response.json({Token:'test-xbox'})
        }
        if(url==='https://xsts.auth.xboxlive.com/xsts/authorize'){
            const b=JSON.parse(init.body);assert.deepEqual(b.Properties.UserTokens,['test-xbox']);assert.equal(b.RelyingParty,'rp://api.minecraftservices.com/')
            return Response.json({Token:'test-xsts',DisplayClaims:{xui:[{uhs:'1234',xid:'5678'}]}})
        }
        if(url===mc+'authentication/login_with_xbox'){
            assert.equal(JSON.parse(init.body).identityToken,'XBL3.0 x=1234;test-xsts')
            return Response.json({access_token:'test-minecraft-token',expires_in:3600})
        }
        assert.equal(init.headers.Authorization,'Bearer test-minecraft-token')
        if(url===mc+'entitlements/mcstore')return Response.json({items:[{name:'game_minecraft'}]})
        assert.equal(url,mc+'minecraft/profile');return Response.json({id:'0'.repeat(32),name:'LunaQA'})
    }})
    t.after(()=>svc.dispose())
    const job=svc.signIn()
    assert.equal(svc.accountState().status,'waiting')
    assert.equal((await svc.signIn()).ok,false)
    auth=await b.got
    assert.equal(auth.origin,'https://login.microsoftonline.com')
    assert.equal(auth.pathname,'/consumers/oauth2/v2.0/authorize')
    assert.equal(auth.searchParams.get('scope'),scope); assert.equal(auth.searchParams.get('code_challenge_method'),'S256')
    assert.equal(auth.searchParams.get('client_id'),clientId)
    assert.equal(await back(auth,'wrong',{code:'never-exchanged'}),400)
    assert.deepEqual(reads,[])
    assert.equal(await back(auth,auth.searchParams.get('state'),{code:'fixture-single-use'}),200)
    const ok=await job
    assert.equal(ok.ok,true); assert.equal(ok.account.provider,'microsoft')
    assert.equal(ok.account.displayName,'LunaQA'); assert.equal(ok.account.signedIn,true)
    assert.deepEqual(changes.map(s=>s.status),['waiting','signedIn'])
    assert.doesNotMatch(JSON.stringify(ok),/test-token|never-saved|id-not-saved|test-minecraft-token|test-xsts/)
    assert.deepEqual(await fs.readdir(dataDir),['lunar-account-history.json'])
    const disk=JSON.parse(await fs.readFile(path.join(dataDir,'lunar-account-history.json'),'utf8'))
    assert.deepEqual(disk.lastSelection,{type:'microsoft'});assert.deepEqual(disk.names,[])
    assert.doesNotMatch(JSON.stringify(disk),/LunaQA|test-token|never-saved|test-minecraft-token|test-xsts/)
    assert.equal(svc.getGameSession().accessToken,'test-minecraft-token');assert.equal(svc.getGameSession().name,'LunaQA'); assert.equal(reads.length,6)
    assert.equal(svc.signOut().account.status,'signedOut');assert.equal(svc.getGameSession(),null)
})

test('cancelamento da interação e recusa Microsoft não conectam o launcher',async t=>{
    for (const mode of ['cancel','deny','timeout']) {
        const b=browser()
        const svc=make({shell:b.shell,timeoutMs: mode==='timeout'?130:2500,fetchImpl:async()=>assert.fail('unexpected token exchange')})
        t.after(()=>svc.dispose())
        const job=svc.signIn(), auth=await b.got
        if(mode==='cancel') assert.equal(svc.signOut().account.signedIn,false)
        if(mode==='deny') await back(auth,auth.searchParams.get('state'),{error:'access_denied'})
        const stop=await job
        assert.equal(stop.ok,false)
        assert.equal(stop.account.status,'signedOut')
        assert.match(stop.message,mode==='timeout'?/expirou/:/cancelada/)
    }
})

test('sem clientId não abre aplicativos nem inventa sessão, visitante não recebe credencial',async()=>{
    const svc=make({clientId:'',shell:{openExternal:async()=>assert.fail('no navigation'),openPath:async()=>assert.fail('no app')},
        fetchImpl:async()=>assert.fail('no network')})
    const r=await svc.signIn()
    assert.equal(r.ok,false); assert.equal(r.account.configured,false); assert.equal(r.account.signedIn,false)
    assert.match(r.message,/administrador/);assert.equal(svc.getGameSession(),null)
})
test('conta sem licença ou sem perfil não pode iniciar o Minecraft',async t=>{
    for(const no of ['licença','perfil']){
        const b=browser(),svc=make({shell:b.shell,fetchImpl:async url=>{
            if(url.endsWith('/token'))return Response.json({access_token:'m',token_type:'Bearer'})
            if(url.includes('user.auth.'))return Response.json({Token:'xbl'})
            if(url.includes('xsts.auth.'))return Response.json({Token:'xsts',DisplayClaims:{xui:[{uhs:'123'}]}})
            if(url.endsWith('/login_with_xbox'))return Response.json({access_token:'mc',expires_in:3600})
            if(url.endsWith('/mcstore'))return Response.json({items:no==='licença'?[]:[{name:'game_minecraft'}]})
            return no==='perfil'?new Response(null,{status:404}):Response.json({id:'a'.repeat(32),name:'Lunar_Test'})
        }})
        t.after(()=>svc.dispose())
        const job=svc.signIn(), auth=await b.got;await back(auth,auth.searchParams.get('state'),{code:'test'})
        const r=await job;assert.equal(r.ok,false);assert.equal(svc.getGameSession(),null);assert.ok(r.message.includes(no))
    }
})
