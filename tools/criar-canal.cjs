'use strict'
// Build a small release descriptor; this command does not upload anything.
const fs = require('node:fs/promises')
const {inspectPack}=require('../app/lunar/pack-install.cjs')
const { createReadStream } = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
async function main() {
    const [zip, version, output] = process.argv.slice(2)
    if (!zip || !/^\d+(?:\.\d+){0,3}$/.test(version || '') || !output || !/\.json$/i.test(output))
        throw new Error('Uso: npm run canal -- "<modpack.zip>" <versão numérica> "<canal.json>"')
    if (!/\.zip$/i.test(zip) || (await fs.stat(zip)).size > 2*1024**3) throw new Error('Informe um ZIP de até 2 GiB.')
    const info=await inspectPack(path.resolve(zip))
    console.log('Pacote Lunar: '+info.files+' arquivos aceitos, '+(info.skipped||0)+' opcionais ignorados.')
    const sum = createHash('sha256')
    for await (const chunk of createReadStream(zip)) sum.update(chunk)
    const doc = {version, url:encodeURIComponent(path.basename(zip)), sha256:sum.digest('hex')}
    await fs.writeFile(output, JSON.stringify(doc,null,2)+'\n',{flag:'wx'})
    console.log('Criado '+path.resolve(output)+'\nHospede o JSON e o ZIP na mesma pasta HTTPS.\nSHA-256: '+doc.sha256)
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
