'use strict'
const deny=message=>Object.assign(Error(message),{expected:true})
function validatePassword(p){
    if(typeof p!=='string'||p.length>256||p.length<10||Array.from(p).length<10||Array.from(p).length>128||Buffer.byteLength(p)>512||
        !/\S/u.test(p)||/[\p{Cc}\p{Cs}]/u.test(p))throw deny('Use uma senha de 10 a 128 caracteres, sem caracteres de controle e não formada apenas por espaços.')
}
module.exports={validatePassword}
