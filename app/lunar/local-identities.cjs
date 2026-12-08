'use strict'
const {createHash}=require('node:crypto')
const NAME=/^[a-zA-Z0-9_]{3,16}$/
const problem=message=>Object.assign(Error(message),{expected:true})
const validName=name=>typeof name==='string'&&name.length<=16&&NAME.test(name)&&!/[\r\n]/.test(name)
const offlineUuid=name=>{
    if(!validName(name))throw problem('Use de 3 a 16 letras de A a Z, números ou sublinhado.')
    const b=createHash('md5').update('OfflinePlayer:'+name,'utf8').digest()
    b[6]=(b[6]&15)|48; b[8]=(b[8]&63)|128
    const hex=b.toString('hex')
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-')
}
module.exports={validName,offlineUuid}
