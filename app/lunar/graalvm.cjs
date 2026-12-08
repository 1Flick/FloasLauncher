'use strict'
const exec=require('node:util').promisify(require('node:child_process').execFile)
const path=require('node:path')
const {makeManagedJava,javaEnv}=require('./managed-java.cjs')

// Public BellSoft release, GraalVM Community compiler with the current Java 17 CPU.
// All licensing notices in the original ZIP are kept in the private extraction.
const GRAALVM=Object.freeze({
    "version": "17.0.21.1+6",
    "build": "23.0.14.1+1",
    "sha256": "05a9e6e2ce8a66f10fac6727204f7ef03698f39d2053daadbf849874f009a43f",
    "treeSha256": "efeeb26ea6e8ebe72cae3d0b45b52d85ce4b76361635ef17471190fbb233850f",
    "size": 278972342,
    "unpacked": 570498984,
    "files": 611,
    "entries": 721,
    "prefix": "bellsoft-liberica-vm-core-openjdk17-23.0.14.1/",
    "url": "https://github.com/bell-sw/LibericaNIK/releases/download/23.0.14.1%2B1-17.0.21.1%2B6/bellsoft-liberica-vm-core-openjdk17.0.21.1%2B6-23.0.14.1%2B1-windows-amd64.zip"
})
const GRAAL_VM_ARGS=Object.freeze([]) // This distribution enables Graal for ordinary JVM bytecode by default.
async function verifyJava(file,signal){
    const {stdout,stderr}=await exec(file,['-Xbatch','-XX:+EagerJVMCI','-Dgraal.ShowConfiguration=info','-XshowSettings:properties','-version'],
        {cwd:path.dirname(file),env:javaEnv(),signal,windowsHide:true,timeout:30000})
    const text=stdout+'\n'+stderr
    if(!/^\s*java\.vendor\s*=\s*BellSoft\s*$/m.test(text)||
       !/^\s*java\.specification\.version\s*=\s*17\s*$/m.test(text)||!/^\s*os\.arch\s*=\s*amd64\s*$/m.test(text)||
       !text.includes('Liberica-NIK-23.0.14.1-1')||!text.includes('Using "Graal Community compiler')){
        const m='A JVM não confirmou o compilador Graal de 64 bits previsto.'
        throw Object.assign(new Error(m),{code:'GRAALVM_INVALID',publicMessage:m})
    }
    return file
}
const {ensure:ensureGraalVM,javaPath:graalJavaPath}=makeManagedJava({pin:GRAALVM,
    managed:'graalvm-liberica-23.0.14.1-java17-win-x64',label:'GraalVM 17 (Liberica NIK)',code:'GRAALVM',maxEntries:1024,verifyJava})
module.exports={GRAALVM,GRAAL_VM_ARGS,ensureGraalVM,graalJavaPath}
