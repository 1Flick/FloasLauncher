'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto')
const {createAccountService}=require('../app/lunar/account.cjs')
const original='52a394c2-2284-4a97-ad09-3d6b46bdf5e4',registered='https://login.microsoftonline.com/common/oauth2/nativeclient'
test('ID original inicia transporte Microsoft registrado e só cria sessão após código PKCE, licença e perfil confirmados',async()=>{
    assert.equal(require('../app/lunar/microsoft-login.json').clientId,original)
    let auth,step=0
    const events=[]
    const options={clientId:original,onChange:state=>events.push(state),shell:{openExternal:()=>assert.fail('não é um callback localhost')},
        nativeTransport:async({authorizeUrl,redirect,state})=>{
            auth=new URL(authorizeUrl);assert.equal(redirect,registered);assert.equal(auth.origin,'https://login.microsoftonline.com')
            assert.equal(auth.searchParams.get('scope'),'XboxLive.signin');assert.equal(auth.searchParams.get('state'),state);assert.ok(state.length>=32)
            assert.equal(auth.searchParams.get('client_id'),original);assert.equal(auth.searchParams.get('redirect_uri'),registered)
            assert.equal(svc.accountState().signedIn,false);assert.equal(svc.getGameSession(),null)
            return {code:'qa-redemption',redirect}
        },
        fetchImpl:async(url,init)=>{
            step++
            if(url.endsWith('/token')){
                assert.equal(init.body.get('redirect_uri'),registered);assert.equal(init.body.get('client_id'),original);assert.equal(init.body.get('code'),'qa-redemption')
                assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'),auth.searchParams.get('code_challenge'))
                return Response.json({token_type:'Bearer',access_token:'qa-ms'})
            }
            if(url.includes('user.auth.'))return Response.json({Token:'qa-xbox'})
            if(url.includes('xsts.auth.'))return Response.json({Token:'qa-xsts',DisplayClaims:{xui:[{uhs:'100'}]}})
            if(url.endsWith('/login_with_xbox'))return Response.json({access_token:'qa-mc',expires_in:3600})
            if(url.endsWith('/mcstore'))return Response.json({items:[{name:'game_minecraft'}]})
            return Response.json({name:'LunarQA',id:'f'.repeat(32)})
        }}
    const svc=createAccountService(options)
    try{assert.equal(svc.accountState().authMode,'native');assert.ok(!('setClientId' in svc))
        options.clientId='';svc.accountState().clientId=''
        const out=await svc.signIn();assert.equal(out.ok,true);assert.equal(out.account.displayName,'LunarQA');assert.equal(step,6)
        assert.equal(svc.getGameSession().clientId,original)
        const signedOut=svc.signOut();assert.equal(signedOut.authMode,'native')
        for(const state of [out,signedOut,svc.accountState(),...events]){
            assert.doesNotMatch(JSON.stringify(state),/clientId|qa-redemption|qa-ms|qa-xsts|qa-mc/);assert.ok(!JSON.stringify(state).includes(original))
        }
    }finally{svc.dispose()}
})
test('nenhum token é requisitado quando o transporte nativo retorna um callback diferente',async()=>{
    const a=createAccountService({clientId:original,nativeTransport:async()=>({code:'never-use',redirect:'http://localhost:1'}),fetchImpl:async()=>assert.fail('não trocar código')})
    try{assert.equal((await a.signIn()).ok,false);assert.equal(a.getGameSession(),null)}finally{a.dispose()}
})
