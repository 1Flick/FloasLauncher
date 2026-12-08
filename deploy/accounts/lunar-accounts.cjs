'use strict'

// Standard Node HTTP/Express request handler. Mount before body parsers or static routes.
const fs = require('node:fs/promises')
const path = require('node:path')
const {createHash, randomBytes, scrypt, timingSafeEqual} = require('node:crypto')
const {promisify} = require('node:util')
const derive = promisify(scrypt)
const ROOT = '/lunar/api/v1/accounts'
const SCHEME = 'scrypt-32768-8-3'
const COST = {N:32768, r:8, p:3, maxmem:48*1024*1024}
const BODY_LIMIT = 4096
const SESSION_LIFETIME = 30 * 24 * 60 * 60 * 1000
const nick = v => typeof v==='string' && v.length>=3 && v.length<=16 && !/[^a-zA-Z0-9_]/.test(v)
const passwordOK = v => typeof v==='string' && v.length<=256 && v.length>=10 &&
    Array.from(v).length>=10 && Array.from(v).length<=128 && Buffer.byteLength(v)<=512 &&
    /\S/u.test(v) && !/[\p{Cc}\p{Cs}]/u.test(v)
const digest = s => createHash('sha256').update(s).digest('hex')
function offlineUUID(username) {
    const b=createHash('md5').update('OfflinePlayer:'+username,'utf8').digest()
    b[6]=(b[6]&15)|48; b[8]=(b[8]&63)|128
    const h=b.toString('hex')
    return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-')
}
const ERRORS = {
    bad_request:[400,'Dados inválidos.'], invalid_credentials:[401,'Nickname ou senha incorretos.'],
    invalid_session:[401,'Sessão inválida ou expirada.'],
    forbidden:[403,'Acesso não permitido.'], not_found:[404,'Rota não encontrada.'],
    method:[405,'Método não permitido.'], timeout:[408,'Tempo de envio esgotado.'],
    nickname_taken:[409,'Este nickname já está cadastrado.'], too_large:[413,'Solicitação muito grande.'],
    media_type:[415,'Envie os dados em JSON.'], rate_limited:[429,'Muitas tentativas. Tente novamente depois.'],
    unavailable:[503,'Serviço de contas temporariamente indisponível.']
}
class HttpError extends Error {constructor(code){super(code);this.code=code}}
function fail(code){throw new HttpError(code)}
function send(res,status,value,extra={}){
    if(res.destroyed || res.writableEnded)return
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff',...extra})
    res.end(JSON.stringify(value))
}
function readBody(req){
    if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'')||
        (req.headers['content-encoding']&&req.headers['content-encoding']!=='identity'))fail('media_type')
    if(Number(req.headers['content-length'])>BODY_LIMIT)fail('too_large')
    return new Promise((resolve,reject)=>{
        let size=0;const chunks=[]
        const end=(e,data)=>{
            clearTimeout(timer);req.off('data',onData);req.off('end',onEnd);req.off('error',onError);req.off('aborted',onError)
            if(e){req.resume();reject(e)}else resolve(data)
        }
        const onData=c=>{size+=c.length;if(size>BODY_LIMIT){end(new HttpError('too_large'));return}chunks.push(c)}
        const onEnd=()=>{try{
            const j=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
            if(!j||typeof j!=='object'||Array.isArray(j))fail('bad_request')
            end(null,j)
        }catch{end(new HttpError('bad_request'))}}
        const onError=()=>end(new HttpError('bad_request'))
        const timer=setTimeout(()=>end(new HttpError('timeout')),8000);timer.unref()
        req.on('data',onData);req.once('end',onEnd);req.once('error',onError);req.once('aborted',onError)
    })
}
function makeLimiter(now){
    // One rolling window per key; maps contain only time buckets, not credentials.
    const map=new Map()
    let lastSweep=-Infinity
    return function take(key,limit,period=60000){
        const t=now()
        if(t-lastSweep>=30000){for(const [id,b] of map)if(b.until<=t)map.delete(id);lastSweep=t}
        let item=map.get(key)
        if(!item||item.until<=t){if(!item&&map.size>=12000)fail('rate_limited');item={until:t+period,n:0};map.set(key,item)}
        if(item.n>=limit)fail('rate_limited')
        item.n++
    }
}
async function syncDirectory(dir){
    if(process.platform==='win32')return // Windows does not offer fsync on directory handles.
    const h=await fs.open(dir,'r');try{await h.sync()}finally{await h.close()}
}
function createAccountsHandler({dataDir,now=Date.now}={}){
    if(!dataDir||!path.isAbsolute(dataDir))throw new Error('dataDir deve ser uma pasta privada e absoluta.')
    const dir=path.join(dataDir,'profiles-v1')
    const take=makeLimiter(now)
    const dummy={salt:randomBytes(16).toString('hex'),hash:randomBytes(32).toString('hex')}
    let activeKdf=0, activeRequests=0
    const keyFor=name=>digest('lunar-account-v1:'+name.toLowerCase())
    async function kdf(password,salt){
        if(activeKdf>=2)fail('rate_limited')
        activeKdf++
        try{return await derive(password,Buffer.from(salt,'hex'),32,COST)}finally{activeKdf--}
    }
    async function readRecord(key){
        let raw
        try{raw=await fs.readFile(path.join(dir,key+'.json'),'utf8')}catch(e){if(e.code==='ENOENT')return null;throw e}
        const a=JSON.parse(raw)
        if(!a||a.version!==1||a.scheme!==SCHEME||!nick(a.username)||keyFor(a.username)!==key||
            a.uuid!==offlineUUID(a.username)||!(/^[0-9a-f]{32}$/.test(a.salt))||!(/^[0-9a-f]{64}$/.test(a.hash)))fail('unavailable')
        return a
    }
    async function register(key,username,password){
        await fs.mkdir(dir,{recursive:true,mode:0o700})
        if(await readRecord(key))fail('nickname_taken')
        const salt=randomBytes(16).toString('hex'), hash=await kdf(password,salt)
        const rec={version:1,username,uuid:offlineUUID(username),scheme:SCHEME,salt,hash:hash.toString('hex'),createdAt:new Date(now()).toISOString()}
        hash.fill(0)
        const tmp=path.join(dir,'.new-'+randomBytes(24).toString('hex'))
        const h=await fs.open(tmp,'wx',0o600)
        try{
            try{await h.writeFile(JSON.stringify(rec),'utf8');await h.sync()}finally{await h.close()}
            try{await fs.link(tmp,path.join(dir,key+'.json'))}catch(e){if(e.code==='EEXIST')fail('nickname_taken');throw e}
            await syncDirectory(dir)
        }finally{await fs.unlink(tmp)}
        return {username:rec.username,uuid:rec.uuid}
    }
    async function login(key,password,remember){
        const rec=await readRecord(key), target=rec||dummy
        const derived=await kdf(password,target.salt), expected=Buffer.from(target.hash,'hex')
        try{if(!timingSafeEqual(derived,expected)||!rec)fail('invalid_credentials')}
        finally{derived.fill(0);expected.fill(0)}
        return {username:rec.username,uuid:rec.uuid,...(remember?await issueSession(rec):{})}
    }
    // The token is a random bearer credential for this launcher only, never a Minecraft session.
    // Each device gets its own record; the raw token is not stored, even in filenames.
    const sessions=path.join(dataDir,'sessions-v1')
    const locator=token=>digest('lunar-session-v1:'+token)
    const recordPath=id=>path.join(sessions,id.slice(0,2),id+'.json')
    const profileVersion=rec=>digest('lunar-profile:'+rec.salt+':'+rec.hash)
    let lastSweep=-Infinity, sweepBucket=randomBytes(1)[0]
    function cleanExpired(){
        // At most one shard per minute, only on account traffic. Expiry is checked synchronously
        // on every use; cleanup is for disk space only. Never open any account records here.
        const t=now();if(t-lastSweep<60000)return;lastSweep=t
        const folder=path.join(sessions,((sweepBucket++)%256).toString(16).padStart(2,'0'))
        ;(async()=>{
            for await(const item of await fs.opendir(folder)){
                if(!item.isFile()||!/^[a-f0-9]{64}\.json$/.test(item.name))continue
                const file=path.join(folder,item.name)
                try{const rec=JSON.parse(await fs.readFile(file,'utf8'))
                    if(Number.isSafeInteger(rec.expiresAt)&&rec.expiresAt<=t)await fs.unlink(file)
                }catch{}
            }
        })().catch(()=>{})
    }
    async function issueSession(rec){
        const token=randomBytes(32).toString('base64url'),id=locator(token),expiresAt=now()+SESSION_LIFETIME
        const file=recordPath(id),folder=path.dirname(file)
        await fs.mkdir(folder,{recursive:true,mode:0o700})
        const h=await fs.open(file,'wx',0o600)
        try{
            try{await h.writeFile(JSON.stringify({version:1,key:keyFor(rec.username),profile:profileVersion(rec),expiresAt}));await h.sync()}
            finally{await h.close()}
            await syncDirectory(folder)
        }catch(e){await fs.unlink(file).catch(()=>{});throw e}
        return {sessionToken:token,expiresAt}
    }
    function sessionPath(req){
        // Credentials are forbidden in query strings, bodies and cookies on these routes.
        if(req.headers['transfer-encoding']||Number(req.headers['content-length']||0)!==0)fail('bad_request')
        const m=/^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization||'')
        if(!m)fail('invalid_session')
        return recordPath(locator(m[1]))
    }
    async function revoke(file){
        try{await fs.unlink(file);await syncDirectory(path.dirname(file))}
        catch(e){if(e.code!=='ENOENT')throw e}
    }
    async function resume(file){
        let s
        try{s=JSON.parse(await fs.readFile(file,'utf8'))}
        catch(e){if(e.code==='ENOENT')fail('invalid_session');throw e}
        if(s?.version!==1||!/^[a-f0-9]{64}$/.test(s.key)||!/^[a-f0-9]{64}$/.test(s.profile)||!Number.isSafeInteger(s.expiresAt))fail('unavailable')
        if(s.expiresAt<=now()){await revoke(file);fail('invalid_session')}
        const rec=await readRecord(s.key)
        if(!rec||s.profile!==profileVersion(rec)){await revoke(file);fail('invalid_session')}
        return {username:rec.username,uuid:rec.uuid,expiresAt:s.expiresAt}
    }
    async function handle(req,res,route){
        if(route==='health' && req.method==='GET'){send(res,200,{service:'lunar-accounts',version:1,remember:true});return}
        if(!['login','register','session','logout'].includes(route))fail('not_found')
        if(req.method!=='POST')fail('method')
        // The native launcher sends no browser Origin. Never accept browser cross-origin credential requests.
        if(req.headers.origin)fail('forbidden')
        take('global',240)
        // Do not accept arbitrary X-Forwarded-For from the public internet.
        const ip=req.socket.remoteAddress||'local'
        take('ip:'+ip,90)
        if(activeRequests>=16)fail('rate_limited')
        activeRequests++
        try{
            cleanExpired()
            if(route==='session'||route==='logout'){
                const file=sessionPath(req)
                if(route==='logout'){await revoke(file);send(res,204);return}
                send(res,200,await resume(file));return
            }
            const body=await readBody(req)
            if(Object.keys(body).some(k=>!['username','password',...(route==='login'?['remember']:[])].includes(k))||
                (Object.hasOwn(body,'remember')&&typeof body.remember!=='boolean')||!nick(body.username)||!passwordOK(body.password))fail('bad_request')
            const name=body.username,key=keyFor(name)
            if(route==='register'){take('reg:global',160,3600000);take('reg:'+ip,35,3600000)}
            take(route+':'+key,route==='login'?12:6)
            const result=route==='register'?await register(key,name,body.password):await login(key,body.password,body.remember===true)
            send(res,route==='register'?201:200,result)
        }finally{activeRequests--}
    }
    return function accounts(req,res){
        const raw=req.url||'', pathname=raw.split('?',1)[0]
        if(pathname!==ROOT&&!pathname.startsWith(ROOT+'/'))return false
        Promise.resolve().then(()=>{
            if(raw.includes('?'))fail('bad_request')
            return handle(req,res,pathname.slice(ROOT.length+1))
        }).catch(e=>{
            const code=e instanceof HttpError?e.code:'unavailable', [status,message]=ERRORS[code]
            const extras = status===429 ? {'Retry-After':'60'} : status===405 ? {Allow:'POST'} : {}
            if(!req.complete){extras.Connection='close';req.resume()}
            send(res,status,{code,message},extras)
        })
        return true
    }
}
module.exports={createAccountsHandler}
