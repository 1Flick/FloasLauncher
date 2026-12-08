'use strict'
const fs=require('node:fs'),path=require('node:path'),{randomBytes}=require('node:crypto')
const {validName,offlineUuid}=require('./local-identities.cjs')
const MONTH=30*24*60*60*1000
const validRefresh=s=>typeof s==='string'&&s.length>0&&s.length<=65536&&!/[^\x21-\x7e]/.test(s)
const lunarToken=s=>typeof s==='string'&&/^[\w-]{43}$/.test(s)&&s.length===43
function valid(r){
    if(!r||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=0)return false
    const keys=Object.keys(r).sort().join()
    if(r.provider==='lunar')return keys==='expiresAt,provider,token,username,uuid'&&lunarToken(r.token)&&validName(r.username)&&r.uuid===offlineUuid(r.username)
    return r.provider==='microsoft'&&keys==='clientId,expiresAt,provider,token,uuid'&&validRefresh(r.token)&&
        /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(r.clientId)&&typeof r.uuid==='string'&&r.uuid.length===32&&/^[\da-f]+$/i.test(r.uuid)
}
function sessionVault(dir,storage){
    const file=dir&&path.join(dir,'lunar-remember-v1.bin')
    let ready=false
    async function prepare(){
        try{ready=!!file&&!!(await storage?.isAsyncEncryptionAvailable())&&
            (process.platform!=='linux'||['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(storage.getSelectedStorageBackend()))}
        catch{ready=false}
        return ready
    }
    function clear(){
        if(file)try{fs.unlinkSync(file)}catch(e){if(e.code!=='ENOENT')throw e}
    }
    async function read(){
        if(!ready)return null
        let st
        try{st=fs.lstatSync(file)}catch(e){if(e.code==='ENOENT')return null;throw e}
        if(!st.isFile()||st.size===0||st.size>256*1024)throw Error('Invalid vault')
        const {result}=await storage.decryptStringAsync(fs.readFileSync(file))
        const v=JSON.parse(result)
        if(!valid(v))throw Error('Invalid session')
        return v
    }
    async function write(record,signal){
        if(!ready||!valid(record))throw Error('Invalid vault')
        const bytes=await storage.encryptStringAsync(JSON.stringify(record))
        if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>256*1024)throw Error('Invalid ciphertext')
        // From abort check to rename there is no await: logout cannot race a late key-store operation.
        signal.throwIfAborted()
        fs.mkdirSync(dir,{recursive:true,mode:0o700})
        const tmp=file+'.'+randomBytes(16).toString('hex')+'.tmp'
        let fd
        try{
            fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined
            fs.renameSync(tmp,file)
        }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp)}catch{}}
    }
    return {prepare,available:()=>ready,read,write,clear}
}
module.exports={sessionVault,validRefresh,lunarToken,MONTH}
