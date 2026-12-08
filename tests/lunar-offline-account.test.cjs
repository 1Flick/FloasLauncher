'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
const {randomBytes}=require('node:crypto')
const {createAccountService}=require('../app/lunar/account.cjs')
const {offlineUuid}=require('../app/lunar/local-identities.cjs')
const endpoint='https://floas-smp.squareweb.app/lunar/api/v1/accounts/'
const password=()=>randomBytes(24).toString('base64url')
const create=(a,name,pass)=>a.localProfile('create',{name,password:pass})
const login=(a,name,pass)=>a.localProfile('login',{name,password:pass})
const unavailable=async()=>{throw Error('offline')}
async function directory(t){const d=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-central-user-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d}
async function client(t,dir,send){const c=createAccountService({dataDir:dir,lunarFetch:send,fetchImpl:async()=>assert.fail('não deve chamar Microsoft')});await c.init();t.after(()=>c.dispose());return c}
function authority(){
 const names=new Map()
 return async(url,options)=>{
    assert([endpoint+'register',endpoint+'login'].includes(url));assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit')
    assert.equal(options.method,'POST');assert.equal(options.cache,'no-store');assert.equal(options.referrerPolicy,'no-referrer')
    const req=JSON.parse(options.body);assert.deepEqual(Object.keys(req).sort(),['password','username']);assert(!('Authorization' in options.headers))
    const id=req.username.toLowerCase(),stored=names.get(id)
    if(url.endsWith('/register')){if(stored)return new Response(null,{status:409});names.set(id,req)}
    else if(!stored||stored.password!==req.password)return new Response(null,{status:401})
    const {username}=names.get(id);return Response.json({username,uuid:offlineUuid(username)},{status:stored?200:201})
 }
}
test('UUID preserva o algoritmo Java e a caixa canônica',()=>{
 assert.equal(offlineUuid('Notch'),'b50ad385-829d-3141-a216-7e7d7539ba7f');assert.equal(offlineUuid('Steve'),'5627dd98-e6be-3c21-b8a8-e92344183641')
 assert.equal(offlineUuid('Alex'),'36532b5e-c442-3dbb-a24c-c7e55d0f979a');assert.notEqual(offlineUuid('Notch'),offlineUuid('notch'))
})
test('PC A registra sem entrar; PC B sem cache só entra com senha correta e usa grafia e UUID canônicos', async t=>{
 const server=authority(),a=await client(t,await directory(t),server),dirB=await directory(t),b=await client(t,dirB,server)
 const key=password();assert((await create(a,'Luna_QA',key)).ok);assert.equal(a.getGameSession(),null)
 assert.deepEqual(b.accountState().localProfiles,[]);assert(!(await create(b,'luna_qa',password())).ok)
 assert(!(await login(b,'LUNA_qa',password())).ok);assert.equal(b.getGameSession(),null)
 const answer=await login(b,'LUNA_qa',key);assert(answer.ok);assert.equal(answer.provider,'lunar');assert.equal(answer.displayName,'Luna_QA')
 const s=b.getGameSession();assert.equal(s.uuid,offlineUuid('Luna_QA'));assert.equal(s.name,'Luna_QA');assert.equal(s.mode,'local')
 assert.equal(b.markGameUse(s),true);assert(!(await b.localProfile('delete',{id:answer.activeLocalId,password:key})).ok)
 for(const exposed of [JSON.stringify(answer),await fs.readFile(path.join(dirB,'lunar-account-history.json'),'utf8')]){
  assert(!exposed.includes(key));assert(!exposed.includes(s.sessionId));assert.doesNotMatch(exposed,/"(?:password|accessToken|verifier|salt|sessionId)":/)
 }
 b.lockLocalSession();assert.equal(b.getGameSession(),null);assert(!b.markGameUse(s));assert.equal((await b.localProfile('login',{id:answer.activeLocalId,password:key})).ok,true)
 assert.notEqual(b.getGameSession().sessionId,s.sessionId)
 const restarted=await client(t,dirB,unavailable);assert.equal(restarted.getGameSession(),null);assert(!(await login(restarted,'Luna_QA',key)).ok)
})
test('arquivo antigo, até com sal e verificador corretos, nunca concede nem cadastra uma conta online',async t=>{
 const dir=await directory(t),name='Antigo',pass=password(),{scryptSync}=require('node:crypto')
 const salt=randomBytes(16).toString('hex'),hash=scryptSync(pass,Buffer.from(salt,'hex'),32,{N:32768,r:8,p:3,maxmem:48*1024*1024}).toString('hex')
 const file=path.join(dir,'local-profiles.json'),id='local-1',date=new Date().toISOString()
 const bytes=JSON.stringify({version:2,nextId:2,activeLocalId:id,lastSelection:{type:'offline',id},profiles:[{id,username:name,uuid:offlineUuid(name),type:'offline',createdAt:date,lastUsed:date,auth:{scheme:'scrypt-32768-8-3',salt,verifier:hash}}]})
 await fs.writeFile(file,bytes);let requests=0
 const s=await client(t,dir,async url=>{requests++;assert.equal(url,endpoint+'login');return new Response(null,{status:401})})
 assert.equal(requests,0);assert.deepEqual(s.accountState().localProfiles,[]);assert.equal(s.getGameSession(),null);assert(!(await login(s,name,pass)).ok)
 assert.equal(requests,1);assert(!(await s.localProfile('restoreBackup')).ok);assert.equal(await fs.readFile(file,'utf8'),bytes)
})
test('histórico local corrompido ou editado não autentica e não impede a recuperação via site',async t=>{
 const d=await directory(t),p=path.join(d,'lunar-account-history.json'),server=authority(),pw=password()
 await fs.writeFile(p,'{bad');const c=await client(t,d,server);assert(!(await login(c,'Perfil_QA',pw)).ok)
 assert((await create(c,'Perfil_QA',pw)).ok);assert((await login(c,'Perfil_QA',pw)).ok)
 await fs.writeFile(p,JSON.stringify({version:1,names:['Perfil_QA'],lastSelection:{type:'lunar',id:'lunar:perfil_qa'}}))
 const s=await client(t,d,unavailable);assert.equal(s.getGameSession(),null);assert(!(await s.localProfile('select',{id:'lunar:perfil_qa'})).ok)
 assert(!(await s.localProfile('login',{id:'lunar:perfil_qa',password:pw})).ok)
})
test('site é a autoridade: indisponível, HTML, UUID/nickname divergentes, resposta grande ou throttling não geram sessão',async t=>{
 const pw=password()
 for(const response of [()=>new Response(null,{status:429}),()=>new Response('<html>'),()=>Response.json({username:'Outro',uuid:offlineUuid('Outro')}),
  ()=>Response.json({username:'NomeQA',uuid:offlineUuid('Outro')}),()=>Response.json({username:'NomeQA',uuid:offlineUuid('NomeQA'),extra:'x'.repeat(6000)}),unavailable]){
  const c=await client(t,await directory(t),response);const r=await login(c,'NomeQA',pw);assert(!r.ok);assert(!r.message.includes(pw));assert.equal(c.getGameSession(),null)
 }
})
test('a credencial só sai depois de validar todos os campos e a ação',async t=>{
 let calls=0;const c=await client(t,await directory(t),()=>{calls++;throw Error()})
 for(const name of ['../file','a','X'.repeat(17),'No me','Moon\n'])assert(!(await create(c,name,password())).ok)
 for(const pass of ['','curta',' '.repeat(12),'a'.repeat(129),'a'.repeat(11)+'\x00'])assert(!(await create(c,'Luna_QA',pass)).ok)
 assert(!(await c.localProfile('login',{name:'Luna_QA',password:password(),url:'https://example.invalid'})).ok);assert.equal(calls,0)
})
test('resposta atrasada a login já cancelado não restaura a sessão e uma ação concorrente nunca a substitui',async t=>{
 let finish;const c=await client(t,await directory(t),()=>new Promise(resolve=>{finish=resolve}));const key=password()
 const job=login(c,'NomeQA',key);assert(!(await login(c,'Outro',key)).ok);c.signOut()
 finish(Response.json({username:'NomeQA',uuid:offlineUuid('NomeQA')}));assert(!(await job).ok);assert.equal(c.getGameSession(),null)
})