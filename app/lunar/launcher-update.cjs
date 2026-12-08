'use strict'
// Only the packaged main process uses this module. No renderer-provided URL, path or key.
const fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawn}=require('node:child_process')
const {Readable,Transform}=require('node:stream'),{pipeline}=require('node:stream/promises')
const FEED='https://floas-smp.squareweb.app/downloads/launcher-update.json', BINARY='https://floas-smp.squareweb.app/downloads/FloasSMP-Launcher.exe'
const HELPER='launcher-update-apply.exe',HELPER_SHA='01a3e97ba85d5229967134a115e04d6873d5d35f3cf040dc59cfa5692188ab92',LIMIT=256*1024*1024,MAX_FEED=8192,RATE=1536*1024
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
async function fileHash(p){const hash=crypto.createHash('sha256');for await(const b of fs.createReadStream(p))hash.update(b);return hash.digest('hex')}
function opts(signal){return {method:'GET',redirect:'error',credentials:'omit',cache:'no-store',headers:{'Cache-Control':'no-cache','Accept-Encoding':'identity'},signal}}
async function getResponse(fetchImpl,url,signal){const r=await fetchImpl(url,opts(signal));if(!r.body||r.status!==200||r.redirected||(r.url&&r.url!==url)||!['identity',null].includes(r.headers.get('content-encoding'))){await r.body?.cancel().catch(()=>{});throw Error('download recusado')}return r}
async function getFeed(fetchImpl,signal){
  const r=await getResponse(fetchImpl,FEED,signal),chunks=[];let n=0
  if(Number(r.headers.get('content-length'))>MAX_FEED){await r.body.cancel().catch(()=>{});throw Error('manifesto excede limite')}
  for await(const b of Readable.fromWeb(r.body)){n+=b.length;check(n<=MAX_FEED);chunks.push(b)}return Buffer.concat(chunks)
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
async function privateHelper(dir,bytes,expected){
  check(digest(bytes)===expected);const dest=path.join(dir,'floas-apply-'+expected.slice(0,18)+'.exe')
  try{await fsp.writeFile(dest,bytes,{flag:'wx',mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
  const st=await clean(dest);check(st.size===bytes.length&&await fileHash(dest)===expected);return dest
}
function createLauncherUpdater(options){return makeUpdater(options,{platform:process.platform,arch:process.arch,env:process.env,source:__dirname,fetchImpl:fetch,rate:RATE,helperDigest:HELPER_SHA,detach:(helper,args)=>{const p=spawn(helper,args,{cwd:os.tmpdir(),windowsHide:true,detached:true,stdio:'ignore',shell:false});p.on('error',()=>{});p.unref()}})}
function makeUpdater({app,userDir,onState=()=>{}},deps){
  const env=deps.env,target=env.PORTABLE_EXECUTABLE_FILE,folder=env.PORTABLE_EXECUTABLE_DIR,installed=app.getVersion(),token=target?digest(path.resolve(target).toLowerCase()).slice(0,20):''
  let eligible=!!(app.isPackaged&&deps.platform==='win32'&&deps.arch==='x64'&&target&&folder&&path.isAbsolute(target)&&path.extname(target).toLowerCase()==='.exe'&&!target.startsWith('\\\\')&&same(path.dirname(target),folder)&&!same(target,process.execPath))
  let state={phase:eligible?'idle':'unavailable',version:null,percent:null,message:eligible?'Atualizações automáticas ativadas.':'Atualização automática disponível no launcher portátil para Windows 64 bits.'},active=null,closed=false,controller,ready=null,previous=0
  const say=(phase,message,v=null,percent=null)=>{state={phase,version:v,percent,message};try{onState({...state})}catch{}return {...state}}
  async function run(signal){
    let tmp=null;try{
      say('checking','Procurando uma nova versão do launcher.');const key=await fsp.readFile(path.join(deps.source,'launcher-update-public.pem'))
      const envelope=await getFeed(deps.fetchImpl,AbortSignal.any([signal,AbortSignal.timeout(18000)])),m=verifyEnvelope(envelope,key)
      if(compare(m.version,installed)<=0)return say('current','Você já está com a versão atual.',installed)
      const old=await clean(target),dir=path.dirname(target);check(old.size>0&&old.size<=LIMIT)
      const privateDir=path.join(userDir,'launcher-updates');await fsp.mkdir(privateDir,{recursive:true,mode:0o700});await clean(privateDir,true)
      const partialPrefix='.floas-transfer-'+token+'-'
      // A hard power-off can interrupt the write stream. Only expire this portable's own old partial files.
      try{const it=await fsp.opendir(dir);let inspected=0,deleted=0;for await(const f of it){if(++inspected>1024||deleted>=8)break;if(!f.isFile()||!f.name.startsWith(partialPrefix)||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.part$/.test(f.name.slice(partialPrefix.length)))continue;const full=path.join(dir,f.name);const st=await clean(full);if(Date.now()-st.mtimeMs>48*3600000){await fsp.unlink(full);deleted++}}}catch{}
      const note=path.join(privateDir,'apply-'+token+'-'+m.version+'.status')
      // A receipt carries no executable data; start each attempt with a new one.
      let lastFailed=false;try{const nr=await clean(note);if(nr.size<32)lastFailed=(await fsp.readFile(note,'utf8')).trim()==='not-applied';await fsp.unlink(note)}catch(e){if(e.code!=='ENOENT')throw e}
      const file=path.join(dir,'.floas-update-'+token+'-'+m.sha256+'.pending')
      let cached=false;try{const st=await clean(file);cached=st.size===m.size&&await fileHash(file)===m.sha256;if(!cached)await fsp.unlink(file)}catch(e){if(e.code!=='ENOENT')throw e}
      if(!cached){
        say('downloading','Baixando a atualização do launcher em segundo plano.',m.version,0);tmp=path.join(dir,'.floas-transfer-'+token+'-'+crypto.randomUUID()+'.part')
        await transfer(deps.fetchImpl,tmp,m,AbortSignal.any([signal,AbortSignal.timeout(12*60*1000)]),pct=>say('downloading','Baixando em segundo plano: '+pct+'%.',m.version,pct),deps.rate)
        signal.throwIfAborted();await fsp.rename(tmp,file);tmp=null
      }
      signal.throwIfAborted();const helper=await privateHelper(privateDir,await fsp.readFile(path.join(deps.source,HELPER)),deps.helperDigest),oldSha=await fileHash(target)
      check((await clean(target)).size===old.size);signal.throwIfAborted()
      ready={envelope,key,m,helper,target,oldSha,file,note};return say('ready',lastFailed?'A última troca não foi concluída. Vamos tentar de novo quando você fechar. Se persistir, baixe a versão pelo site.':'Versão '+m.version+' pronta. Ela será aplicada quando você fechar o launcher.',m.version,100)
    }catch(e){if(closed)return {...state};const msg=['EPERM','EACCES','EROFS'].includes(e.code)?'A pasta do launcher não permite a atualização. Mova o .exe para uma pasta sua ou baixe a versão pelo site.':'Não foi possível atualizar agora. A sua versão continua disponível.';return say('error',msg)}
    finally{if(tmp)await fsp.unlink(tmp).catch(()=>{})}
  }
  function close(){if(closed)return;closed=true;controller?.abort();if(!ready)return
    try{const r=ready,m=verifyEnvelope(r.envelope,r.key);check(m.sha256===r.m.sha256&&compare(m.version,installed)>0&&digest(fs.readFileSync(r.helper))===deps.helperDigest)
        deps.detach(r.helper,[r.target,r.file,r.oldSha,m.sha256,installed,m.version,String(process.pid),String(process.ppid||0),r.note])
    }catch{}}
  function scan(){if(!eligible||closed||ready)return Promise.resolve({...state});if(active)return active;if(Date.now()-previous<30000)return Promise.resolve({...state});previous=Date.now();controller=new AbortController();active=run(controller.signal).finally(()=>{active=null;controller=null});return active}
  return {state:()=>({...state}),check:scan,close}
}
module.exports={createLauncherUpdater,verifyEnvelope,compare,_forTests:{makeUpdater,transfer,fileHash,privateHelper}}
