'use strict'
// Official purple Floas branding. The yellow STAFF version must never be used here.
// Fetch design-approved website assets only during build, then bundle them locally.
const fs=require('node:fs/promises')
const path=require('node:path')
const sharp=require('sharp')
const root=path.resolve(__dirname,'..')
const assetDir=path.join(root,'app','lunar','assets')
const base='https://floas-smp.squareweb.app/media/'
async function download(file){
 const url=base+file
 const response=await fetch(url,{signal:AbortSignal.timeout(16000),redirect:'error',headers:{'Cache-Control':'no-cache'}})
 if(!response.ok||!response.headers.get('content-type')?.startsWith('image/'))throw Error('Floas asset unavailable: '+file+' '+response.status)
 const data=Buffer.from(await response.arrayBuffer())
 if(data.length<100||data.length>800000)throw Error('Invalid Floas asset size: '+file)
 const metadata=await sharp(data).metadata()
 if(metadata.width<64||metadata.height<64)throw Error('Invalid Floas asset dimensions: '+file)
 return data
}
async function main(){
 const [logo,flower]=await Promise.all([download('floas-logo-final.webp'),download('floas-flor-final.webp')])
 await fs.writeFile(path.join(assetDir,'floas-logo-final.webp'),logo)
 await fs.writeFile(path.join(assetDir,'floas-flor-final.webp'),flower)
 const bg=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
 <defs><radialGradient id="bg"><stop stop-color="#291044"/><stop offset="1" stop-color="#100723"/></radialGradient></defs>
 <rect x="4" y="4" width="248" height="248" rx="45" fill="url(#bg)" stroke="#a25de0" stroke-width="7"/>
 <rect x="11" y="11" width="234" height="234" rx="39" fill="none" stroke="#d7a6ff" stroke-opacity=".46" stroke-width="2"/>
 </svg>`)
 const scaled=await sharp(logo).resize({width:228,height:190,fit:'inside',withoutEnlargement:true}).png().toBuffer()
 const metadata=await sharp(scaled).metadata()
 const icon=await sharp(bg).composite([{input:scaled,left:Math.round((256-metadata.width)/2),top:Math.round((256-metadata.height)/2)}]).png().toBuffer()
 for(const filename of ['build/icon.png','app/lunar/assets/floas-icon.png','app/lunar/assets/floas-mark-2026.png']){
  await fs.writeFile(path.join(root,filename),icon)
 }
 console.log('Official Floas purple logo and rounded-corner app icon generated, no STAFF assets.')
}
main().catch(e=>{console.error(e);process.exitCode=1})
