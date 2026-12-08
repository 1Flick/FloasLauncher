'use strict'
const path=require('node:path'),exec=require('node:util').promisify(require('node:child_process').execFile);
const {makeManagedJava,javaEnv}=require('./managed-java.cjs');
const pin=Object.freeze({
  "version": "21.0.13.1+2",
  "sha256": "e15ee1e54a5a3b38027a09cedfa87bc3348d7dd3ce50866dd3d9671d7fffc6c1",
  "treeSha256": "ed5a99a899ae12cbdf66651ccef72772cc6e53b860599754586e723b19120985",
  "size": 49108427,
  "unpacked": 151851243,
  "files": 315,
  "prefix": "jdk-21.0.13.1+2-jre/",
  "url": "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_windows_hotspot_21.0.13.1_2.zip"
});
async function verifyJava(file,signal) {
    signal.throwIfAborted()
    const {stdout,stderr}=await exec(file,['-XshowSettings:properties','-version'],{cwd:path.dirname(file),env:javaEnv(),signal,timeout:12000,windowsHide:true})
    const t=stdout+'\n'+stderr
    if(!/^\s*java\.vendor\s*=\s*Eclipse Adoptium\s*$/m.test(t)||!/^\s*java\.specification\.version\s*=\s*21\s*$/m.test(t)||!/^\s*os\.arch\s*=\s*amd64\s*$/m.test(t)||!/^\s*java\.vm\.name\s*=\s*OpenJDK 64-Bit Server VM\s*$/m.test(t))throw Object.assign(Error('O executável não é Eclipse Temurin 21 x64.'),{code:'TEMURIN_INVALID'})
    return file
}
const {ensure:ensure21}=makeManagedJava({pin,managed:'temurin-21.0.13.1-jre-win-x64',label:'Temurin 21 JRE',code:'TEMURIN21',maxEntries:700,verifyJava});
module.exports={pin,ensure21};
