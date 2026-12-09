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
 // Use the exact rounded, purple Discord-style artwork chosen for the launcher.
 // The base64 source is committed in Git so the actual app icon stays reproducible.
 const encoded=(await fs.readFile(path.join(assetDir,'floas-launcher-square.webp.base64'),'utf8')).trim()
 if(!/^[A-Za-z0-9+/]+=*$/.test(encoded))throw Error('Invalid official launcher icon source')
 const originalIcon=Buffer.from(encoded,'base64')
 const iconMetadata=await sharp(originalIcon).metadata()
 if(iconMetadata.width!==128||iconMetadata.height!==128||iconMetadata.format!=='webp')throw Error('Invalid official icon')
 const icon=await sharp(originalIcon).resize(256,256).png().toBuffer()
 await fs.writeFile(path.join(assetDir,'floas-launcher-square.webp'),originalIcon)
 for(const filename of ['build/icon.png','app/lunar/assets/floas-icon.png','app/lunar/assets/floas-mark-2026.png']){
  await fs.writeFile(path.join(root,filename),icon)
 }
 console.log('Official Floas purple logo and rounded-corner app icon generated, no STAFF assets.')
}
main().catch(e=>{console.error(e);process.exitCode=1})
