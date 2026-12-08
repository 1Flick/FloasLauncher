'use strict'

const fs=require('node:fs/promises'),path=require('node:path')
const exec=require('node:util').promisify(require('node:child_process').execFile)
const {makeManagedJava,javaEnv}=require('./managed-java.cjs')

// From Adoptium's GA metadata. The digest of the expanded tree is also pinned so a
// modified executable, DLL or editable cache receipt can never validate the installation.
const TEMURIN=Object.freeze({
    version:'17.0.21.1+2',sha256:'739d8f2fd286dc2736d55cc8c9260980baefd275ad48cda242335bb0f08e0795',
    treeSha256:'343b7fa60d03eaf56020163908aea8deb370376d260ea2c9f923d9f1770648b3',
    size:43874958,unpacked:131140890,files:316,prefix:'jdk-17.0.21.1+2-jre/',
    url:'https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jre_x64_windows_hotspot_17.0.21.1_2.zip'
})
const managed='temurin-17.0.21.1+2-jre-win-x64'
async function verifyJava(file,signal) {
    signal.throwIfAborted()
    const {stdout,stderr}=await exec(file,['-XshowSettings:properties','-version'],{cwd:path.dirname(file),env:javaEnv(),signal,timeout:12000,windowsHide:true})
    const t=stdout+'\n'+stderr
    if(!/^\s*java\.vendor\s*=\s*Eclipse Adoptium\s*$/m.test(t)||!/^\s*java\.specification\.version\s*=\s*17\s*$/m.test(t)||!/^\s*os\.arch\s*=\s*amd64\s*$/m.test(t)||!/^\s*java\.vm\.name\s*=\s*OpenJDK 64-Bit Server VM\s*$/m.test(t))throw Object.assign(Error('O executável não é Eclipse Temurin 17 x64.'),{code:'TEMURIN_INVALID'})
    return file
}
function versionParts(v) {
    const m=/^17\.0\.(\d+)(?:\.(\d+))?\+(\d+)(?:-LTS)?$/.exec(v)
    return m&&m.slice(1).map(x=>x?Number(x):0)
}
function descending(a,b){return b[0]-a[0]||b[1]-a[1]||b[2]-a[2]}
async function findInstalledTemurin({signal=new AbortController().signal}={}) {
    signal.throwIfAborted()
    if(process.platform!=='win32'||process.arch!=='x64')return null
    const base=path.join(path.parse(process.env.SystemRoot||'C:\\Windows').root,'Program Files','Eclipse Adoptium')
    let entries
    try{if((await fs.realpath(base)).toLowerCase()!==base.toLowerCase())return null;entries=await fs.readdir(base,{withFileTypes:true})}
    catch{return null}
    const candidates=[]
    for(const ent of entries){
        if(!ent.isDirectory()||! /^(?:jre|jdk)-17(?:[.\-]|$)/i.test(ent.name))continue
        const home=path.join(base,ent.name),file=path.join(home,'bin','java.exe'),release=path.join(home,'release')
        try{
            if((await fs.realpath(file)).toLowerCase()!==file.toLowerCase()||(await fs.realpath(release)).toLowerCase()!==release.toLowerCase()||(await fs.stat(release)).size>18000)continue
            const info=await fs.readFile(release,'utf8'), v=/^IMPLEMENTOR_VERSION="Temurin-([^"]+)"/m.exec(info)?.[1],parts=versionParts(v||'')
            if(!parts||descending(parts,versionParts(TEMURIN.version))>0||!/^IMPLEMENTOR="Eclipse Adoptium"/m.test(info)||!/^OS_ARCH="(?:x86_64|amd64)"/m.test(info))continue
            candidates.push({file,parts})
        }catch{signal.throwIfAborted()}
    }
    for(const c of candidates.sort((a,b)=>descending(a.parts,b.parts))){
        try{return await verifyJava(c.file,signal)}catch{signal.throwIfAborted()}
    }
    return null
}
const {ensure:ensureTemurin,javaPath:temurinJavaPath}=makeManagedJava({pin:TEMURIN,managed,label:'Temurin 17',code:'TEMURIN',maxEntries:512,verifyJava})
module.exports={TEMURIN,temurinJavaPath,findInstalledTemurin,ensureTemurin}
