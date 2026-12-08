'use strict'

const exec=require('node:util').promisify(require('node:child_process').execFile)
const path=require('node:path')
const {makeManagedJava,javaEnv}=require('./managed-java.cjs')

// BellSoft's Windows x64 build of the GraalVM Community compiler for JDK 21.
// Install the unmodified distribution only on request. Retain all its license notices.
const pin=Object.freeze({
    "version": "21.0.13.1+6",
    "build": "23.1.13.1+1",
    "sha256": "fe067f74fa4548a23077c2208683580fbcce168b83678f62b676bb9f49a1b8c6",
    "treeSha256": "56495792612677642df9b4b1e0b5a67a3c3653e8185326725521f4fb595bf7d4",
    "size": 272622822,
    "unpacked": 548882393,
    "files": 606,
    "entries": 718,
    "prefix": "bellsoft-liberica-vm-core-openjdk21-23.1.13.1/",
    "url": "https://github.com/bell-sw/LibericaNIK/releases/download/23.1.13.1%2B1-21.0.13.1%2B6/bellsoft-liberica-vm-core-openjdk21.0.13.1%2B6-23.1.13.1%2B1-windows-amd64.zip"
})
async function verifyJava(file,signal){
    signal.throwIfAborted()
    const {stdout,stderr}=await exec(file,['-Xbatch','-XX:+EagerJVMCI','-Dgraal.ShowConfiguration=info','-XshowSettings:properties','-version'],
        {cwd:path.dirname(file),env:javaEnv(),signal,windowsHide:true,timeout:30000})
    const text=stdout+'\n'+stderr
    if(!/^\s*java\.vendor\s*=\s*BellSoft\s*$/m.test(text)||
       !/^\s*java\.runtime\.version\s*=\s*21\.0\.13\.1\+6-LTS\s*$/m.test(text)||
       !/^\s*java\.specification\.version\s*=\s*21\s*$/m.test(text)||
       !/^\s*java\.vm\.name\s*=\s*OpenJDK 64-Bit Server VM\s*$/m.test(text)||
       !/^\s*os\.arch\s*=\s*amd64\s*$/m.test(text)||!/^\s*sun\.arch\.data\.model\s*=\s*64\s*$/m.test(text)||
       !text.includes('Liberica-NIK-23.1.13.1-1')||!text.includes('Using "Graal Community compiler')){
        const m='O Java não confirmou o compilador GraalVM Community 21 de 64 bits esperado.'
        throw Object.assign(new Error(m),{code:'GRAALVM21_INVALID',publicMessage:m})
    }
    return file
}

const {ensure:ensureGraalVM21,javaPath:graal21Path}=makeManagedJava({pin,
    managed:'graalvm-liberica-23.1.13.1-java21-win-x64',label:'GraalVM Community 21 (Liberica NIK)',code:'GRAALVM21',
    maxEntries:1024,verifyJava})
module.exports={pin,ensureGraalVM21,graal21Path}