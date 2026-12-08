'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const http=require('node:http')
const fs=require('node:fs/promises')
const os=require('node:os')
const path=require('node:path')
const {randomBytes}=require('node:crypto')
const {spawn}=require('node:child_process')
const {createAccountsHandler}=require('./lunar-accounts.cjs')
const P='/lunar/api/v1/accounts/'
const secret=()=>randomBytes(20).toString('base64url')
async function dir(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-api-test-'))
    t.after(()=>fs.rm(root,{recursive:true,force:true}));return root
}
async function server(t,dataDir,options={}){
    const handler=createAccountsHandler({dataDir,...options})
    const s=http.createServer((req,res)=>{if(handler(req,res))return;res.writeHead(404);res.end('site original')})
    await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve))
    let stopped=false
    const stop=async()=>{if(!stopped){stopped=true;await new Promise(resolve=>{s.close(resolve);s.closeAllConnections()})}}
    t.after(stop)
    const base='http://127.0.0.1:'+s.address().port
    return {base,stop,async post(route,body,headers={}){
        return fetch(base+P+route,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)})
    }}
}
test('API: cadastros são únicos entre computadores, senha funciona após reiniciar, nicks e UUIDs canônicos',async t=>{
    const directory=await dir(t), a=await server(t,directory),password=secret(),wrongPassword=secret(),username='Notch'
    const expected={username,uuid:'b50ad385-829d-3141-a216-7e7d7539ba7f'}
    let r=await a.post('register',{username,password});assert.equal(r.status,201);assert.deepEqual(await r.json(),expected)
    r=await a.post('register',{username:'NOTCH',password:wrongPassword});assert.equal(r.status,409);assert.equal((await r.json()).code,'nickname_taken')
    await a.stop()
    const b=await server(t,directory)
    r=await b.post('login',{username:'nOtCh',password:wrongPassword});assert.equal(r.status,401);const denied=await r.json()
    r=await b.post('login',{username:'NotThere',password:wrongPassword});assert.equal(r.status,401);assert.deepEqual(await r.json(),denied)
    r=await b.post('login',{username:'notch',password});assert.equal(r.status,200);assert.deepEqual(await r.json(),expected)
    assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('set-cookie'),null)
    const v=path.join(directory,'profiles-v1'),files=await fs.readdir(v)
    assert.equal(files.length,1);assert.match(files[0],/^[0-9a-f]{64}\.json$/)
    const raw=await fs.readFile(path.join(v,files[0]),'utf8'),rec=JSON.parse(raw)
    assert(!raw.includes(password));assert(!raw.includes(wrongPassword));assert.equal(rec.scheme,'scrypt-32768-8-3')
    assert.match(rec.salt,/^[0-9a-f]{32}$/);assert.match(rec.hash,/^[0-9a-f]{64}$/)
})
test('API: duas instâncias de serviço compartilham reserva atômica mesmo em concorrência',async t=>{
    const d=await dir(t), a=await server(t,d), b=await server(t,d)
    const cases=[[a,'Luna123',secret()],[b,'lUna123',secret()]]
    const regs=await Promise.all(cases.map(([s,username,password])=>s.post('register',{username,password})))
    assert.deepEqual(regs.map(r=>r.status).sort(),[201,409])
    const win=regs.findIndex(r=>r.status===201),other=1-win
    const yes=await cases[other][0].post('login',{username:cases[other][1],password:cases[win][2]})
    assert.equal(yes.status,200);assert.equal((await yes.json()).username,cases[win][1])
    assert.equal((await cases[win][0].post('login',{username:cases[win][1],password:cases[other][2]})).status,401)
})
test('API: sal exclusivo e registros danificados não são sobrescritos nem expostos',async t=>{
    const d=await dir(t),a=await server(t,d),password=secret(),acc={username:'Alice_Lunar',password}
    for(const username of [acc.username,'Bob_Lunar'])assert.equal((await a.post('register',{username,password})).status,201)
    const v=path.join(d,'profiles-v1'), f=await fs.readdir(v)
    const data=await Promise.all(f.map(n=>fs.readFile(path.join(v,n),'utf8').then(JSON.parse)))
    assert.notEqual(data[0].salt,data[1].salt);assert.notEqual(data[0].hash,data[1].hash)
    const target=path.join(v,f[data.findIndex(a=>a.username===acc.username)])
    await fs.writeFile(target,'{registro-incompleto')
    for(const action of ['register','login']){
        const r=await a.post(action,acc);assert.equal(r.status,503);assert.deepEqual(await r.json(),{code:'unavailable',message:'Serviço de contas temporariamente indisponível.'})
    }
    assert.equal(await fs.readFile(target,'utf8'),'{registro-incompleto')
    const privateRes=await fetch(a.base+'/data/lunar-private-accounts/profiles-v1/'+path.basename(target))
    assert.equal(privateRes.status,404);assert.equal(await privateRes.text(),'site original')
})
test('API: validação, limite de corpo, método, origin, serviço de contas não afeta outras rotas',async t=>{
    const r=await server(t,await dir(t)),password=secret()
    const results=await Promise.all([
        r.post('register',{username:'../aa',password}),r.post('register',{username:'Nick\n',password}),
        r.post('register',{username:'Fernanda',password:'curta'}),r.post('register',{username:'Testing',password,extra:true})
    ]);assert(results.every(x=>x.status===400))
    assert.equal((await r.post('register',{username:'Testing',password:'x'.repeat(5000)})).status,413)
    assert.equal((await r.post('login',{username:'Testing',password},{'Content-Type':'text/plain'})).status,415)
    assert.equal((await r.post('login',{username:'Testing',password},{Origin:'https://other.invalid'})).status,403)
    assert.equal((await fetch(r.base+P+'login')).status,405)
    assert.equal((await fetch(r.base+P+'login?password=ignored')).status,400)
    assert.equal((await fetch(r.base+P+'health')).status,200)
    assert.equal(await (await fetch(r.base+'/')).text(),'site original')
})
test('API: contenção não confia em IP enviado por header e expira sem bloquear permanentemente',async t=>{
    let now=1000
    const a=await server(t,await dir(t),{now:()=>now}),password=secret()
    const junk={username:'!!',password}
    for(let i=0;i<90;i++)assert.equal((await a.post('login',junk,{'X-Forwarded-For':'192.0.2.'+i})).status,400)
    assert.equal((await a.post('login',junk,{'X-Forwarded-For':'192.0.2.250'})).status,429)
    now+=61000;assert.equal((await a.post('login',junk)).status,400)
})
test('API: indisponibilidade do armazenamento privado falha fechada',async t=>{
    const d=await dir(t),bad=path.join(d,'arquivo');await fs.writeFile(bad,'não é pasta')
    const a=await server(t,bad), r=await a.post('register',{username:'Char_Lunar',password:secret()})
    assert.equal(r.status,503);assert(!JSON.stringify(await r.json()).includes(bad));assert.equal(await fs.readFile(bad,'utf8'),'não é pasta')
})
test('API: dois processos Node reais atendem a mesma conta, sem compartilhar memória',async t=>{
    const d=await dir(t)
    async function start(){
        const code="const handler=require(process.argv[1]).createAccountsHandler({dataDir:process.argv[2]});const s=require('node:http').createServer((q,r)=>{if(!handler(q,r)){r.writeHead(404);r.end()}});s.listen(0,'127.0.0.1',()=>process.send(s.address().port));process.on('disconnect',()=>{s.close();s.closeAllConnections()})"
        const child=spawn(process.execPath,['-e',code,require.resolve('./lunar-accounts.cjs'),d],{stdio:['ignore','ignore','ignore','ipc'],windowsHide:true})
        const exit=new Promise(resolve=>child.once('exit',resolve))
        let stopped=false
        const stop=async()=>{if(stopped)return;stopped=true;if(child.connected)child.disconnect();await exit}
        t.after(stop)
        const port=await new Promise((yes,no)=>{child.once('message',yes);child.once('error',no);child.once('exit',()=>no(Error('Filho não iniciou')))})
        return {pid:child.pid,stop,post:(op,username,password)=>fetch('http://127.0.0.1:'+port+P+op,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})})}
    }
    const a=await start(),password=secret()
    assert.equal((await a.post('register','Quadro',password)).status,201)
    await a.stop()
    const b=await start()
    assert.notEqual(a.pid,b.pid)
    assert.equal((await b.post('register','quadRO',secret())).status,409)
    assert.equal((await b.post('login','QuAdRo',secret())).status,401)
    const yes=await b.post('login','QUADRO',password)
    assert.equal(yes.status,200);assert.deepEqual(Object.keys(await yes.json()).sort(),['username','uuid'])
})
const bearer=(site,route,token,extra={})=>fetch(site.base+P+route,{method:'POST',headers:{Authorization:'Bearer '+token,...extra}})
test('Lembrar de mim é opcional, privado e independente por dispositivo; reiniciar o servidor conserva a sessão',async t=>{
    const d=await dir(t),a=await server(t,d),cred={username:'Lua_02',password:secret()}
    const expected=await (await a.post('register',cred)).json()
    for(const input of [cred,{...cred,remember:false}]){
        const r=await a.post('login',input);assert.equal(r.status,200);assert.deepEqual(await r.json(),expected)
    }
    assert.equal((await a.post('login',{...cred,remember:'true'})).status,400)
    assert.equal((await a.post('register',{...cred,remember:true})).status,400)
    assert.equal((await a.post('login',{...cred,password:secret(),remember:true})).status,401)
    await assert.rejects(fs.stat(path.join(d,'sessions-v1')),{code:'ENOENT'})
    const tokens=[]
    for(let i=0;i<2;i++){
        const r=await a.post('login',{...cred,remember:true});assert.equal(r.status,200)
        assert.equal(r.headers.get('cache-control'),'no-store')
        const s=await r.json();assert.match(s.sessionToken,/^[A-Za-z0-9_-]{43}$/);assert(Number.isSafeInteger(s.expiresAt));tokens.push(s)
    }
    assert.notEqual(tokens[0].sessionToken,tokens[1].sessionToken)
    const privateFiles=[]
    async function walk(p){for(const e of await fs.readdir(p,{withFileTypes:true})){
        const f=path.join(p,e.name);if(e.isDirectory())await walk(f);else privateFiles.push(f+'\n'+await fs.readFile(f,'utf8'))
    }}
    await walk(d)
    for(const s of tokens)assert(!privateFiles.join('').includes(s.sessionToken))
    assert(!privateFiles.join('').includes(cred.password))
    await a.stop()
    const b=await server(t,d)
    for(const s of tokens){
        const r=await bearer(b,'session',s.sessionToken);assert.equal(r.status,200)
        assert.deepEqual(await r.json(),{...expected,expiresAt:s.expiresAt})
    }
    for(let twice=0;twice<2;twice++)assert.equal((await bearer(b,'logout',tokens[0].sessionToken)).status,204)
    assert.equal((await bearer(b,'session',tokens[0].sessionToken)).status,401)
    assert.equal((await bearer(b,'session',tokens[1].sessionToken)).status,200)
})
test('Sessão Lunar tem prazo absoluto de 30 dias e nunca aceita nickname, cookie ou corpo como prova',async t=>{
    let now=1700000000000
    const a=await server(t,await dir(t),{now:()=>now}),cred={username:'Luar',password:secret()}
    await a.post('register',cred)
    const s=await (await a.post('login',{...cred,remember:true})).json()
    assert.equal(s.expiresAt,now+30*24*3600*1000)
    assert.equal((await fetch(a.base+P+'session',{method:'POST',headers:{Cookie:'session='+s.sessionToken}})).status,401)
    assert.equal((await a.post('session',{username:cred.username,sessionToken:s.sessionToken})).status,400)
    assert.equal((await bearer(a,'session',s.sessionToken,{Origin:'https://example.invalid'})).status,403)
    assert.equal((await bearer(a,'session',randomBytes(32).toString('base64url'))).status,401)
    now=s.expiresAt-1
    assert.equal((await (await bearer(a,'session',s.sessionToken)).json()).expiresAt,s.expiresAt)
    now++
    assert.equal((await bearer(a,'session',s.sessionToken)).status,401)
})
test('Remover o cadastro ou trocar seu verificador invalida o token sem aceitar identidade local',async t=>{
    const d=await dir(t),a=await server(t,d),cred={username:'Estrela',password:secret()}
    await a.post('register',cred)
    const ep=path.join(d,'profiles-v1'),file=path.join(ep,(await fs.readdir(ep))[0])
    const profile=await fs.readFile(file,'utf8')
    for(const action of ['change','remove']){
        const {sessionToken}=await (await a.post('login',{...cred,remember:true})).json()
        if(action==='remove')await fs.unlink(file)
        else await fs.writeFile(file,JSON.stringify({...JSON.parse(profile),hash:randomBytes(32).toString('hex')}))
        assert.equal((await bearer(a,'session',sessionToken)).status,401)
        await fs.writeFile(file,profile)
        assert.equal((await bearer(a,'session',sessionToken)).status,401)
    }
})
