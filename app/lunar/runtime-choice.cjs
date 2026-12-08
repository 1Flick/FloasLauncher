'use strict'

// A failed or cancelled installation must not change the JVM used for the next launch.
function createJavaChoice({runtimeDir,prefs,isBusy,install,install21=opts=>require('./temurin21.cjs').ensure21(opts),
    installGraal21=opts=>require('./graalvm21.cjs').ensureGraalVM21(opts),onProgress=()=>{}}){
    let active=null
    function select(provider){
        if(!['temurin','graalvm','temurin21','graalvm21'].includes(provider))return Promise.resolve({ok:false,message:'Distribuição de Java desconhecida.'})
        if(active || isBusy())return Promise.resolve({ok:false,message:'Aguarde o preparo do Java ou feche o jogo antes de trocar.'})
        const ctrl=new AbortController(),{signal}=ctrl
        const op=Promise.resolve().then(async()=>{
            if(provider!=='temurin'){
                const installProvider=provider==='graalvm21'?installGraal21:provider==='temurin21'?install21:install
                let last=0
                await installProvider({root:runtimeDir,signal,onProgress:(downloadedBytes,totalBytes)=>{
                    if(signal.aborted || !Number.isFinite(totalBytes) || totalBytes<=0)return
                    if(downloadedBytes!==totalBytes && Date.now()-last<250)return
                    last=Date.now();onProgress({provider,downloadedBytes,totalBytes})
                }})
            }
            signal.throwIfAborted()
            if(isBusy())throw Error('O jogo está em execução.')
            await prefs.save({javaProvider:provider,javaPath:''})
            return {ok:true,message:provider==='graalvm21'?'GraalVM Community 21 pronto para a próxima partida.':provider==='temurin21'?'Java 21 leve pronto para a próxima partida.':provider==='graalvm'?'GraalVM 17 pronto para a próxima partida.':'Temurin 17 selecionado para a próxima partida.'}
        }).catch(e=>({ok:false,message:signal.aborted?'Troca de Java cancelada.':
            e.publicMessage || 'Não foi possível preparar o Java. Confira a conexão e o espaço em disco. A escolha anterior foi mantida.'}))
            .finally(()=>{if(active?.ctrl===ctrl)active=null})
        active={ctrl,op}
        return op
    }
    return {select,busy:()=>!!active,cancel:()=>{if(active){active.ctrl.abort();return active.op}return Promise.resolve()}}
}
module.exports={createJavaChoice}
