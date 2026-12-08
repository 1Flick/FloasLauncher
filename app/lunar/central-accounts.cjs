'use strict'

const fs=require('node:fs'),path=require('node:path'),{randomBytes}=require('node:crypto')
const {validName,offlineUuid}=require('./local-identities.cjs')
const {validatePassword}=require('./local-credentials.cjs')
const {lunarToken}=require('./session-vault.cjs')
const base='https://floas-smp.squareweb.app/lunar/api/v1/accounts/'
const fail=message=>Object.assign(Error(message),{expected:true})
const idFor=name=>'lunar:'+name.toLowerCase()

async function readResponse(res){
    const limit=4096
    if(!/^application\/json\b/i.test(res.headers.get('content-type')||'')||Number(res.headers.get('content-length'))>limit||!res.body)throw Error('response')
    const reader=res.body.getReader(), chunks=[]
    let length=0
    try{for(;;){const {done,value}=await reader.read();if(done)break
        length+=value.length;if(length>limit){await reader.cancel();throw Error('length')}chunks.push(Buffer.from(value))}}
    finally{reader.releaseLock()}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
function checkedIdentity(data,username){
    if(!validName(data?.username)||!validName(username)||username.toLowerCase()!==data.username.toLowerCase()||data.uuid!==offlineUuid(data.username))throw fail('O serviço retornou uma identidade de jogador inválida.')
    return {username:data.username,uuid:data.uuid,id:idFor(data.username)}
}
async function centralAccount(action,username,password,signal,send=fetch,remember=false){
    if(!['register','login'].includes(action)||!validName(username))throw fail('Use de 3 a 16 letras, números ou sublinhado.')
    validatePassword(password)
    let res
    try{res=await send(base+action,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify({username,password,...(action==='login'&&remember?{remember:true}:{})}),credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
        signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])})}catch{throw fail('Não foi possível acessar as contas Lunar. Confira a conexão e tente novamente.')}
    if(res.status!==(action==='register'?201:200)){
        try{await res.body?.cancel()}catch{}
        throw fail(({400:'Dados de cadastro inválidos.',401:'Nickname ou senha incorretos.',403:'Não foi possível autorizar esta conta.',409:'Este nickname já está reservado.',429:'Muitas tentativas. Aguarde um pouco antes de tentar novamente.'})[res.status]||'O serviço de contas Lunar está indisponível. Tente novamente.')
    }
    let data
    try{data=await readResponse(res)}catch{throw fail('Resposta inválida do serviço de contas Lunar.')}
    const verified=checkedIdentity(data,username)
    if(action==='login'&&remember&&lunarToken(data.sessionToken)&&Number.isSafeInteger(data.expiresAt)){
        verified.token=data.sessionToken;verified.expiresAt=data.expiresAt
    }
    return verified
}
async function centralSession(action,saved,signal,send=fetch){
    if(!['session','logout'].includes(action)||!lunarToken(saved?.token))throw Error('Invalid session')
    const res=await send(base+action,{method:'POST',headers:{Authorization:'Bearer '+saved.token,Accept:'application/json'},
        credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
        signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])})
    if(action==='logout'&&res.status===204)return
    if(action==='logout'||res.status!==200){
        try{await res.body?.cancel()}catch{}
        throw Object.assign(fail('Não foi possível validar a sessão Lunar.'),{invalidSession:[401,403].includes(res.status)})
    }
    const data=await readResponse(res),verified=checkedIdentity(data,saved.username)
    if(verified.uuid!==saved.uuid||!Number.isSafeInteger(data.expiresAt))throw Object.assign(fail('Sessão Lunar inválida.'),{invalidSession:true})
    return {...verified,expiresAt:Math.min(saved.expiresAt,data.expiresAt)}
}

// Cosmetic history only: it is never consulted as proof of identity and cannot grant access.
function historyStore(dir){
    const file=dir&&path.join(dir,'lunar-account-history.json'),blank=()=>({names:[],lastSelection:null})
    let state=blank()
    if(file){try{const st=fs.lstatSync(file);if(!st.isFile()||st.size>16384)throw Error()
        const raw=JSON.parse(fs.readFileSync(file,'utf8'))
        if(raw.version!==1||!Array.isArray(raw.names)||raw.names.length>16||!raw.names.every(validName))throw Error()
        const names=[...new Map(raw.names.map(n=>[idFor(n),n])).values()],last=raw.lastSelection
        state={names,lastSelection:last?.type==='microsoft'?{type:'microsoft'}:last?.type==='lunar'&&names.some(n=>idFor(n)===last.id)?{type:'lunar',id:last.id}:null}
    }catch{ /* Missing or invalid hints must not prevent online authentication. */ }}
    function remember(name){
        state=name?{names:[name,...state.names.filter(n=>idFor(n)!==idFor(name))].slice(0,16),lastSelection:{type:'lunar',id:idFor(name)}}:
            {...state,lastSelection:{type:'microsoft'}}
        if(file){const tmp=file+'.'+randomBytes(12).toString('hex')+'.tmp'
            try{fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(tmp,JSON.stringify({version:1,...state}),{flag:'wx',mode:0o600});fs.renameSync(tmp,file)}
            catch{try{fs.unlinkSync(tmp)}catch{}}}
    }
    return {remember,names:()=>state.names.slice(),last:()=>state.lastSelection?{...state.lastSelection}:null}
}
module.exports={centralAccount,centralSession,historyStore,idFor}
