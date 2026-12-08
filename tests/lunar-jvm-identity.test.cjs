'use strict'
const {test}=require('node:test'), assert=require('node:assert/strict'),os=require('node:os'),path=require('node:path')
const fs=require('node:fs/promises'),exists=require('node:fs').existsSync,exec=require('node:util').promisify(require('node:child_process').execFile)
const {randomBytes}=require('node:crypto')
const {resolveInstalled}=require('../app/lunar/installed-versions.cjs'),{playInstance}=require('../app/lunar/play.cjs'),{createAccountService}=require('../app/lunar/account.cjs')
const {offlineUuid}=require('../app/lunar/local-identities.cjs')
const bin=x=>path.join(process.env.JAVA_HOME||'', 'bin',x+(process.platform==='win32'?'.exe':''))
test('JVM real: UUID idêntico ao Java e entrega dos argumentos ao processo filho, sem rede nem credenciais', {skip:!process.env.JAVA_HOME||!['java','javac','jar'].every(x=>exists(bin(x))),timeout:90000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'lunar jvm local '));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}))
 const id='qa-identity',runtime=path.join(root,'runtime'),vdir=path.join(runtime,'versions',id),game=path.join(root,'game'),work=path.join(root,'work')
 for(const p of [vdir,game])await fs.mkdir(p,{recursive:true})
 // A real JVM main class can observe exactly what a game main class receives.
 const program='import java.nio.file.*;import java.util.*;import java.nio.charset.StandardCharsets;public class LunarProbe {public static void main(String[] a)throws Exception{String name=a[1]; List<String> result=new ArrayList<>(Arrays.asList(a));result.add(UUID.nameUUIDFromBytes(("OfflinePlayer:"+name).getBytes(StandardCharsets.UTF_8)).toString());Files.write(Paths.get("resultado.txt"),result,StandardCharsets.UTF_8);}}'
 await fs.writeFile(path.join(root,'LunarProbe.java'),program);await exec(bin('javac'),['--release','8',path.join(root,'LunarProbe.java')],{cwd:root,windowsHide:true})
 const jar=path.join(vdir,id+'.jar');await exec(bin('jar'),['cf',jar,'-C',root,'LunarProbe.class'],{cwd:root,windowsHide:true})
 const args=['--username','${auth_player_name}','--uuid','${auth_uuid}','--accessToken','${auth_access_token}','--userType','${user_type}','--session','${auth_session}']
 const file=path.join(vdir,id+'.json');await fs.writeFile(file,JSON.stringify({id,type:'release',mainClass:'LunarProbe',libraries:[],javaVersion:{majorVersion:17},arguments:{jvm:['-cp','${classpath}'],game:args}}))
 const prepared={...await resolveInstalled(file),javaPath:bin('java'),gamePath:game}
 let network=0;const a=createAccountService({dataDir:path.join(root,'data'),fetchImpl:async()=>{network++;throw Error('sem rede')},lunarFetch:async(url,o)=>{const {username}=JSON.parse(o.body);return Response.json({username,uuid:offlineUuid(username)},{status:url.endsWith('/login')?200:201})}});t.after(()=>a.dispose())
 await a.init()
 for(const nickname of ['Notch','notch_QA']){
    const password=randomBytes(18).toString('base64url')
    assert((await a.localProfile('create',{name:nickname,password})).ok)
    assert.equal(a.getGameSession(),null)
    assert((await a.localProfile('login',{name:nickname,password})).ok)
    const session=a.getGameSession();let finished;const end=new Promise(resolve=>{finished=resolve})
    const r=await playInstance(game,{session,getSession:a.getGameSession,installed:true,workDir:work,runtimeDir:runtime,memoryMiB:2048,prepare:async()=>prepared,onExit:finished})
    assert(r.ok,r.message);const outcome=await end;assert.equal(outcome.code,0)
    const out=(await fs.readFile(path.join(game,'resultado.txt'),'utf8')).trim().split(/\r?\n/),value=k=>out[out.indexOf(k)+1]
    assert.equal(value('--username'),nickname);assert.equal(out.at(-1),session.uuid)
    assert.equal(value('--uuid').replaceAll('-',''),session.uuid.replaceAll('-',''))
    assert.equal(value('--userType'),'legacy');assert.equal(value('--accessToken'),'0');assert.equal(value('--session'),'-')
    for(const privateValue of [password,session.sessionId]){
        assert(typeof privateValue==='string'&&privateValue.length>7);assert(!out.join(' ').includes(privateValue))
    }
    assert(!out.some(q=>q.includes('${')||q==='--disableMultiplayer'))
    a.signOut()
 }
 assert.equal(network,0)
})
