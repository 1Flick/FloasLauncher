'use strict'
// Only the packaged main process uses this module. No renderer-provided URL, path or key.
const fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawn}=require('node:child_process')
const {Readable,Transform}=require('node:stream'),{pipeline}=require('node:stream/promises')
const FEED='https://floas-smp.squareweb.app/downloads/launcher-update.json', BINARY='https://floas-smp.squareweb.app/downloads/FloasSMP-Launcher.exe'
const HELPER='launcher-update-apply.exe',HELPER_SHA='01a3e97ba85d5229967134a115e04d6873d5d35f3cf040dc59cfa5692188ab92',LIMIT=256*1024*1024,MAX_FEED=8192,RATE=1536*1024
const REOPENER='launcher-update-reopen.exe'
// Digest of the companion bundled with this version. The original swap helper stays pinned separately.
const REOPENER_SHA='e6c5b75e68a60362484a3bd24c201189138eed55bb85ec51d900c4304db4fb08'
const FEED_TIMEOUT_MS=10000
const digest=b=>crypto.createHash('sha256').update(b).digest('hex'),same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase()
function check(b){if(!b)throw Error('invalid update')}
function version(s){check(typeof s==='string'&&/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(s));const v=s.split('.').map(Number);check(v.every(x=>x<=65535));return v}
function compare(a,b){const x=version(a),y=version(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return Math.sign(x[i]-y[i]);return 0}
function b64(s,cap){check(typeof s==='string'&&s.length>0&&s.length<=cap&&/^[a-zA-Z0-9+/]+={0,2}$/.test(s));const b=Buffer.from(s,'base64');check(b.toString('base64')===s);return b}
function verifyEnvelope(raw,key){
  check(raw.length<=MAX_FEED);const e=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)),payload=b64(e.payload,5500),sig=b64(e.signature,88)
  check(sig.length===64&&crypto.verify(null,payload,key,sig));const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload))
  check(m.schema===1&&m.product==='FloasSMP Launcher'&&m.channel==='stable'&&m.platform==='win32'&&m.arch==='x64'&&m.url===BINARY)
  version(m.version);check(Number.isSafeInteger(m.size)&&m.size>0&&m.size<=LIMIT&&typeof m.sha256==='string'&&/^[a-f0-9]{64}$/.test(m.sha256));return m
}
async function clean(p,dir=false){
  const s=await fsp.lstat(p);check(!s.isSymbolicLink()&&(dir?s.isDirectory():s.isFile())&&same(await fsp.realpath(p),p))
  for(let q=path.dirname(p);;q=path.dirname(q)){const st=await fsp.lstat(q);check(st.isDirectory()&&!st.isSymbolicLink());if(q===path.dirname(q))break}return s
}
async function fileHash(p,signal){const hash=crypto.createHash('sha256');for await(const b of fs.createReadStream(p,{signal}))hash.update(b);return hash.digest('hex')}
function opts(signal){return {method:'GET',redirect:'error',credentials:'omit',cache:'no-store',headers:{'Cache-Control':'no-cache','Accept-Encoding':'identity'},signal}}
async function getResponse(fetchImpl,url,signal){const r=await fetchImpl(url,opts(signal));if(!r.body||r.status!==200||r.redirected||(r.url&&r.url!==url)||!['identity',null].includes(r.headers.get('content-encoding'))){await r.body?.cancel().catch(()=>{});throw Error('download recusado')}return r}
async function getFeed(fetchImpl,signal){
  const r=await getResponse(fetchImpl,FEED,signal),chunks=[];let n=0
  if(Number(r.headers.get('content-length'))>MAX_FEED){await r.body.cancel().catch(()=>{});throw Error('manifesto excede limite')}
  for await(const b of Readable.fromWeb(r.body,{signal})){n+=b.length;check(n<=MAX_FEED);chunks.push(b)}return Buffer.concat(chunks)
}
async function transfer(fetchImpl,file,m,signal,onProgress,rate=RATE){
  // Reserve a new regular file before transferring any game player's bandwidth.
  const f=await fsp.open(file,'wx',0o600);let ok=false
  try{
    const r=await getResponse(fetchImpl,BINARY,signal),size=r.headers.get('content-length')
    if(size!==null&&Number(size)!==m.size){await r.body.cancel().catch(()=>{});throw Error('tamanho inesperado')}
    const h=crypto.createHash('sha256'),t0=performance.now();let count=0,last=-1
    const guard=new Transform({transform(chunk,enc,callback){count+=chunk.length;if(count>m.size)return callback(Error('tamanho inesperado'));h.update(chunk)
      const pct=Math.min(99,Math.floor(100*count/m.size));if(pct!==last){last=pct;onProgress(pct)}
      const delta=rate?Math.ceil(count*1000/rate-(performance.now()-t0)):0
      if(delta>1){const timer=setTimeout(done,delta);const cancel=()=>{clearTimeout(timer);done()};function done(){signal.removeEventListener('abort',cancel);callback(signal.aborted?Error('cancelado'):null,chunk)};if(signal.aborted)cancel();else signal.addEventListener('abort',cancel,{once:true})}else callback(null,chunk)
    }})
    await pipeline(Readable.fromWeb(r.body),guard,f.createWriteStream(),{signal});check(count===m.size&&h.digest('hex')===m.sha256);ok=true
  }finally{await f.close().catch(()=>{});if(!ok)await fsp.unlink(file).catch(()=>{})}
}
async function privateHelper(dir,bytes,expected,prefix='floas-apply-'){
  check(digest(bytes)===expected);const dest=path.join(dir,prefix+expected.slice(0,18)+'.exe')
  try{await fsp.writeFile(dest,bytes,{flag:'wx',mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
  const st=await clean(dest);check(st.size===bytes.length&&await fileHash(dest)===expected);return dest
}
function startDetached(helper, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(helper, args, {cwd:os.tmpdir(), windowsHide:true, detached:true, stdio:'ignore', shell:false})
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

function createLauncherUpdater(options) {
  return makeUpdater(options, {platform:process.platform,arch:process.arch,env:process.env,source:__dirname,
    fetchImpl:fetch,rate:RATE,helperDigest:HELPER_SHA,reopenerDigest:REOPENER_SHA,detach:startDetached})
}
function makeUpdater({app,userDir,onState=()=>{}},deps){
  const env=deps.env,target=env.PORTABLE_EXECUTABLE_FILE,folder=env.PORTABLE_EXECUTABLE_DIR,installed=app.getVersion(),token=target?digest(path.resolve(target).toLowerCase()).slice(0,20):''
  let eligible=!!(app.isPackaged&&deps.platform==='win32'&&deps.arch==='x64'&&target&&folder&&path.isAbsolute(target)&&path.extname(target).toLowerCase()==='.exe'&&!target.startsWith('\\\\')&&same(path.dirname(target),folder)&&!same(target,process.execPath))
  let state={phase:eligible?'idle':'unavailable',version:null,percent:null,message:eligible?'Atualizações automáticas ativadas.':'Atualização automática disponível no launcher portátil para Windows 64 bits.'},active=null,closed=false,controller,ready=null,previous=0
  const say=(phase,message,v=null,percent=null)=>{state={phase,version:v,percent,message};try{onState({...state})}catch{}return {...state}}
  async function run(signal,manual){
    let tmp=null;try{
      say('checking','Procurando uma nova versão do launcher.');const key=await fsp.readFile(path.join(deps.source,'launcher-update-public.pem'))
      const envelope=await getFeed(deps.fetchImpl,AbortSignal.any([signal,AbortSignal.timeout(deps.feedTimeoutMs ?? FEED_TIMEOUT_MS)])),m=verifyEnvelope(envelope,key)
      if(compare(m.version,installed)<=0)return say('current','Você já está com a versão atual.',installed)
      const old=await clean(target),dir=path.dirname(target);check(old.size>0&&old.size<=LIMIT)
      const privateDir=path.join(userDir,'launcher-updates');await fsp.mkdir(privateDir,{recursive:true,mode:0o700});await clean(privateDir,true)
      const partialPrefix='.floas-transfer-'+token+'-'
      // A hard power-off can interrupt the write stream. Only expire this portable's own old partial files.
      try{const it=await fsp.opendir(dir);let inspected=0,deleted=0;for await(const f of it){if(++inspected>1024||deleted>=8)break;if(!f.isFile()||!f.name.startsWith(partialPrefix)||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.part$/.test(f.name.slice(partialPrefix.length)))continue;const full=path.join(dir,f.name);const st=await clean(full);if(Date.now()-st.mtimeMs>48*3600000){await fsp.unlink(full);deleted++}}}catch{}
      const note=path.join(privateDir,'apply-'+token+'-'+m.version+'.status')
      // A crashed helper, power interruption, or restored old version must never loop on startup.
      // Bind the guard to the executable path, installed version and signed target digest.
      const attempt=path.join(privateDir,'restart-'+token+'-'+installed+'-'+m.sha256+'.attempt')
      try {
        await clean(attempt)
        if (!manual) return say('error','A atualização anterior não foi concluída. Você pode usar esta versão e tentar novamente em Configurações.',m.version)
        await fsp.unlink(attempt)
      } catch(e) { if(e.code!=='ENOENT')throw e }
      try{await clean(note);await fsp.unlink(note)}catch(e){if(e.code!=='ENOENT')throw e}
      const file=path.join(dir,'.floas-update-'+token+'-'+m.sha256+'.pending')
      let cached=false;try{const st=await clean(file);cached=st.size===m.size&&await fileHash(file)===m.sha256;if(!cached)await fsp.unlink(file)}catch(e){if(e.code!=='ENOENT')throw e}
      if(!cached){
        say('downloading','Baixando a atualização do launcher em segundo plano.',m.version,0);tmp=path.join(dir,'.floas-transfer-'+token+'-'+crypto.randomUUID()+'.part')
        await transfer(deps.fetchImpl,tmp,m,AbortSignal.any([signal,AbortSignal.timeout(12*60*1000)]),pct=>say('downloading','Baixando em segundo plano: '+pct+'%.',m.version,pct),deps.rate)
        signal.throwIfAborted();await fsp.rename(tmp,file);tmp=null
      }
      signal.throwIfAborted()
      const helper=await privateHelper(privateDir,await fsp.readFile(path.join(deps.source,HELPER)),deps.helperDigest)
      const reopeningHelper=await privateHelper(privateDir,await fsp.readFile(path.join(deps.source,REOPENER)),deps.reopenerDigest,'floas-reopen-')
      const oldSha=await fileHash(target)
      check((await clean(target)).size===old.size);signal.throwIfAborted()
      ready={envelope,key,m,helper,reopeningHelper,target,oldSha,file,note,attempt}
      return say('ready','Versão '+m.version+' pronta para instalar.',m.version,100)
    }catch(e){if(closed)return {...state};const msg=['EPERM','EACCES','EROFS'].includes(e.code)?'A pasta do launcher não permite a atualização. Mova o .exe para uma pasta sua ou baixe a versão pelo site.':'Não foi possível atualizar agora. A sua versão continua disponível.';return say('error',msg)}
    finally{if(tmp)await fsp.unlink(tmp).catch(()=>{})}
  }
  let applying=false, preflight
  function handoff(relaunch) {
    const r=ready, m=verifyEnvelope(r.envelope,r.key)
    check(m.sha256===r.m.sha256 && compare(m.version,installed)>0)
    check(digest(fs.readFileSync(r.helper))===deps.helperDigest)
    const args=[r.target,r.file,r.oldSha,m.sha256,installed,m.version,String(process.pid),String(process.ppid||0),r.note]
    if (!relaunch) return deps.detach(r.helper,args)
    check(digest(fs.readFileSync(r.reopeningHelper))===deps.reopenerDigest)
    // Persist before spawning: the helper may restore this version or fail without writing a receipt.
    fs.writeFileSync(r.attempt, m.sha256, {flag:'wx', mode:0o600, flush:true})
    return deps.detach(r.reopeningHelper,[r.helper,...args])
  }
  async function applyAndRestart({signal:external}={}) {
    if (!ready || applying || closed || external?.aborted) return false
    applying=true
    preflight=new AbortController()
    const signal=external?AbortSignal.any([external,preflight.signal]):preflight.signal
    const r=ready, nextVersion=r.m.version
    say('applying','Instalando a atualização. O launcher será reaberto.',nextVersion,100)
    try {
      // Keep the current window if a previously verified file was moved or modified since preparation.
      check((await clean(r.file)).size===r.m.size)
      const targetStat=await clean(r.target)
      check(targetStat.size>0 && targetStat.size<=LIMIT)
      const hashes=await Promise.all([fileHash(r.file,signal),fileHash(r.target,signal)])
      check(hashes[0]===r.m.sha256 && hashes[1]===r.oldSha)
      signal.throwIfAborted()
      if(closed)return false
      await handoff(true)
      ready=null
      return true
    } catch {
      applying=false
      if (signal.aborted || closed) {
        if (!closed) say('ready','A atualização está pronta.',nextVersion,100)
      } else {
        ready=null
        say('error','A atualização não pôde ser iniciada. Você pode continuar usando esta versão ou tentar de novo em Configurações.',nextVersion)
      }
      return false
    } finally { preflight=null }
  }
  function close(){
    if(closed)return
    closed=true
    controller?.abort()
    preflight?.abort()
    if(!ready || applying)return
    try{Promise.resolve(handoff(false)).catch(()=>{})}catch{}
    ready=null
  }
  function scan({manual=false}={}) {
    if(!eligible||closed||ready||applying)return Promise.resolve({...state})
    if(active)return active
    if(!manual && Date.now()-previous<30000)return Promise.resolve({...state})
    previous=Date.now()
    controller=new AbortController()
    active=run(controller.signal,manual===true).finally(()=>{active=null;controller=null})
    return active
  }
  return {state:()=>({...state}),check:scan,applyAndRestart,close}
}
module.exports={createLauncherUpdater,verifyEnvelope,compare,_forTests:{makeUpdater,transfer,fileHash,privateHelper}}
