'use strict'
const fs=require('node:fs/promises'),path=require('node:path'),{createHash}=require('node:crypto')
const exec=require('node:util').promisify(require('node:child_process').execFile)
const {Version,getPlatform}=require('@xmcl/core')
const {cleanEnv}=require('./native-runtime.cjs')
const problem=message=>Object.assign(new Error(message),{publicMessage:message})
const idOK=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._+ -]{0,159}$/.test(s) && !s.endsWith('.') && !s.endsWith(' ')
const within=(base,p)=>{const rel=path.relative(base,p);return rel!== '..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel)}
async function localFile(base,p){
    const found=await fs.realpath(p).catch(()=>{throw problem('Arquivo ausente na instalação: '+path.basename(p))})
    if(!within(base,found)||!(await fs.stat(found)).isFile())throw problem('Arquivo fora da instalação: '+path.basename(p))
    return found
}
async function readSmall(base,p,max){
    const file=await localFile(base,p)
    if((await fs.stat(file)).size>max)throw problem('Índice ou manifesto excede o limite de tamanho.')
    return fs.readFile(file)
}
const parse=(bytes,label)=>{try{return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''))}catch{throw problem(label+' contém JSON inválido.')}}
async function resolveInstalled(file,{signal}={}){
    if(!path.isAbsolute(file))throw problem('Escolha um manifesto local de uma versão instalada.')
    const chosen=await fs.realpath(file),dir=path.dirname(chosen),versions=path.dirname(dir),root=path.dirname(versions)
    const id=path.basename(dir)
    if(path.basename(versions).toLowerCase()!=='versions'||!idOK(id)||path.basename(chosen)!==id+'.json')
        throw problem('Escolha versions/<versão>/<versão>.json, dentro de uma instalação de Minecraft.')
    let next=id;const stack=[],seen=new Set()
    while(next!==undefined){
        signal?.throwIfAborted()
        if(!idOK(next)||seen.has(next)||stack.length>=24)throw problem('Herança de versões circular ou inválida.')
        const raw=await readSmall(root,path.join(versions,next,next+'.json'),4*1024*1024),j=parse(raw,'O manifesto')
        if(j?.id!==next||!Array.isArray(j.libraries??[])||[j.clientVersion,j._minecraftVersion,j.jar,j.assets,j.assetIndex?.id,j.logging?.client?.file?.id].some(v=>v!==undefined&&!idOK(v)))
            throw problem('Identificador ou campos inválidos no manifesto instalado.')
        seen.add(next)
        try{stack.push(Version.normalizeVersionJson(JSON.stringify({...j,libraries:j.libraries??[]}),root,getPlatform()))}
        catch{throw problem('O formato do manifesto local não foi reconhecido.')}
        next=j.inheritsFrom
    }
    const base=stack[stack.length-1], baseJar=base.jar
    let version;try{version=Version.resolve(root,stack)}catch{throw problem('Não foi possível resolver a versão e seus manifestos-pai.')}
    if(baseJar)version.minecraftVersion=baseJar
    if(!idOK(version.minecraftVersion)||!/^[$a-zA-Z_][\w$]*(?:\.[$a-zA-Z_][\w$]*)*$/.test(version.mainClass))throw problem('Classe de entrada ou versão base inválida.')
    await localFile(root,path.join(versions,version.minecraftVersion,version.minecraftVersion+'.jar'))
    for(const l of version.libraries){
        const rel=l.download?.path
        if(typeof rel!=='string'||/[\\:\x00-\x1f]/.test(rel)||rel.split('/').some(s=>!s||s==='.'||s==='..'))throw problem('Caminho inválido em uma biblioteca da versão.')
        await localFile(root,path.join(root,'libraries',rel))
    }
    const assets=version.assetIndex
    if(assets?.id){
        const raw=await readSmall(root,path.join(root,'assets','indexes',assets.id+'.json'),48*1024*1024)
        if(assets.sha1 && createHash('sha1').update(raw).digest('hex')!==assets.sha1)throw problem('Índice de recursos da versão não passou na verificação.')
        const doc=parse(raw,'O índice de recursos'),objects=doc?.objects
        if(!objects||typeof objects!=='object'||Array.isArray(objects))throw problem('Índice de recursos local inválido.')
        const rows=Object.values(objects);let i=0
        await Promise.all(Array.from({length:Math.min(rows.length,16)},async()=>{
            while(i<rows.length){
                signal?.throwIfAborted()
                const e=rows[i++]
                if(!/^[a-f0-9]{40}$/.test(e?.hash)||!Number.isSafeInteger(e.size)||e.size<0)throw problem('Entrada no índice de recursos inválida.')
                const p=await localFile(root,path.join(root,'assets','objects',e.hash.slice(0,2),e.hash))
                if((await fs.stat(p)).size!==e.size)throw problem('Recurso do jogo incompleto; repare a instalação antes de jogar.')
            }
        }))
    }
    const major=version.javaVersion?.majorVersion??8
    if(!Number.isInteger(major)||major<8||major>99)throw problem('O manifesto pede uma versão Java não suportada.')
    return {runtimeDir:root,version,javaMajor:major}
}
async function correctJava(file,major,signal){
    if(typeof file!=='string'||!path.isAbsolute(file)||!/^javaw?(?:\.exe)?$/i.test(path.basename(file)))return null
    const java=process.platform==='win32'&&/javaw\.exe$/i.test(file)?path.join(path.dirname(file),'java.exe'):file
    try{
        const {stderr,stdout}=await exec(java,['-XshowSettings:properties','-version'],{windowsHide:true,timeout:12000,env:cleanEnv(),signal,maxBuffer:196608})
        const out=stdout+'\n'+stderr,ver=/^\s*java\.specification\.version\s*=\s*(?:1\.)?(\d+)\s*$/m.exec(out)
        return Number(ver?.[1])===major && /^\s*sun\.arch\.data\.model\s*=\s*64\s*$/m.test(out)?java:null
    }catch{signal?.throwIfAborted();return null}
}
async function chooseInstalled({dialog,parent,settings,userDir,signal}){
    const pick=async(options)=>{signal.throwIfAborted();const r=await dialog.showOpenDialog(parent,options);signal.throwIfAborted();return r.canceled?null:r.filePaths[0]||null}
    const file=await pick({title:'1 de 2 · Selecione o manifesto de uma versão instalada e confiável',defaultPath:path.join(userDir,'runtime','versions'),properties:['openFile'],filters:[{name:'Manifesto de versão (.json)',extensions:['json']}]})
    if(!file)return null
    const prepared=await resolveInstalled(file,{signal})
    const game=await pick({title:'2 de 2 · Escolha a pasta do jogo ou do modpack (mods, config, saves)',properties:['openDirectory']})
    if(!game)return null
    const gamePath=await fs.realpath(game)
    if(!(await fs.stat(gamePath)).isDirectory()||gamePath===path.parse(gamePath).root)throw problem('Escolha a pasta da instância, não um disco inteiro.')
    let java=await correctJava(settings?.javaPath,prepared.javaMajor,signal)
    if(!java){
        const title='Escolha o Java '+prepared.javaMajor+' de 64 bits desta instalação'
        const file=await pick({title,defaultPath:process.env.JAVA_HOME?path.join(process.env.JAVA_HOME,'bin'):undefined,properties:['openFile'],...(process.platform==='win32'?{filters:[{name:'Executável Java',extensions:['exe']}]}:{})})
        if(!file)return null
        java=await correctJava(file,prepared.javaMajor,signal)
        if(!java)throw problem('Esta versão requer Java '+prepared.javaMajor+' de 64 bits. Selecione o java correto.')
    }
    const key=createHash('sha256').update(prepared.runtimeDir+'\0'+prepared.version.id).digest('hex').slice(0,32)
    return {...prepared,gamePath,javaPath:java,workDir:path.join(userDir,'runtime-instancias',key)}
}
module.exports={resolveInstalled,chooseInstalled,correctJava}
