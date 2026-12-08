'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const {createHash, randomUUID} = require('node:crypto')
const {publicationZip, filePack} = require('../app/lunar/pack-install.cjs')
const {validateManifest} = require('../app/lunar/pack-files.cjs')
const {metadata} = require('../app/lunar/client-choices.cjs')

const maxFile = 512 * 1024 ** 2
const maxIndex = 4 * 1024 ** 2
const versionOK = v => typeof v === 'string' && /^\d+(\.\d+){0,3}$/.test(v) && v.length <= 32
const order = (a,b) => a < b ? -1 : a > b ? 1 : 0
const indexBase = 'https://pack.exemplo.com/canal.json'

async function readPreviousPolicy(out, previousIndex) {
    const filename = previousIndex ? path.resolve(previousIndex) : path.join(path.dirname(out),'canal.json')
    let stat
    try { stat = await fs.stat(filename) }
    catch (e) {
        if (!previousIndex && e.code === 'ENOENT') return new Map()
        throw e
    }
    if (!stat.isFile() || stat.size > maxIndex) throw Error('Arquivo canal.json anterior inválido: '+filename)
    const raw = JSON.parse((await fs.readFile(filename,'utf8')).replace(/^\uFEFF/, ''))
    validateManifest(raw,indexBase)
    return new Map(raw.files.filter(item=>item.path.startsWith('mods/'))
        .map(item=>[item.path,metadata(item)]))
}

async function preparePublication(input, version, dest, previousIndex) {
    if (!versionOK(version)) throw Error('Informe uma versão numérica como 1.0.0.')
    if (!input || !dest) throw Error('Escolha o ZIP e uma pasta de saída nova.')
    const out = path.resolve(dest), zipFile = path.resolve(input)
    if (!/\.zip$/i.test(zipFile)) throw Error('Selecione o ZIP do modpack, não um ZIP do código-fonte.')
    const policies = await readPreviousPolicy(out,previousIndex)
    return publicationZip.withZip(zipFile, async (zip, info, entries, declared) => {
        // Never mix a new index with data left over from a previous run.
        try { await fs.mkdir(out) }
        catch(e) { if(e.code==='EEXIST') throw Error('A pasta de saída já existe. Escolha uma pasta nova.'); throw e }
        const owned = new Set(), objects = new Set(), files = []
        try {
            for (const e of entries) {
                const key = e.fileName, partial = path.join(out, randomUUID()+'.part')
                owned.add(partial)
                const digest = await publicationZip.downloadEntry(zip,e,partial,maxFile)
                if (/^(config|defaultconfigs)\//.test(key) && !/\.png$/i.test(key)) {
                    publicationZip.validateConfigContent(await fs.readFile(partial),key)
                }
                const url = digest+'.bin', final = path.join(out,url)
                if (objects.has(url)) await fs.unlink(partial)
                else {
                    // COPYFILE_EXCL: do not overwrite a file added externally while generating.
                    await fs.link(partial,final).catch(async e => {
                        if (!['ENOTSUP','EOPNOTSUPP','EPERM','EXDEV','ENOSYS','EINVAL'].includes(e.code)) throw e
                        await fs.copyFile(partial,final,require('node:fs').constants.COPYFILE_EXCL)
                    })
                    objects.add(url); owned.add(final)
                    await fs.unlink(partial)
                }
                owned.delete(partial)
                const item = {path:key,size:e.uncompressedSize,sha256:digest,url}
                if (key.startsWith('mods/')) Object.assign(item,{optional:false},policies.get(key))
                files.push(item)
            }
            files.sort((a,b)=>order(a.path,b.path))
            const included = new Set(files.map(f=>f.path))
            const configFiles = Array.from(declared || []).filter(p=>included.has(p)).sort(order)
            const manifest = {format:2,id:filePack.ID,version,minecraft:filePack.MC,loader:filePack.LOADER,
                ...(configFiles.length?{configFiles}:{}),files}
            validateManifest(manifest,indexBase)
            const text = JSON.stringify(manifest)+'\n'
            if (Buffer.byteLength(text)>maxIndex) throw Error('A lista ultrapassa 4 MiB; reduza o tamanho do pacote.')
            const index = path.join(out,'canal.json')
            const fd = await fs.open(index,'wx')
            owned.add(index)
            try { await fd.writeFile(text,'utf8') } finally { await fd.close() }
            return {out,index,files:files.length,objects:objects.size,optionalMods:files.filter(f=>f.optional).length,skipped:info.skipped||0,
                bytes:files.reduce((n,f)=>n+f.size,0),manifestSHA256:createHash('sha256').update(text).digest('hex')}
        } catch (error) {
            for (const file of owned) await fs.unlink(file).catch(()=>{})
            await fs.rmdir(out).catch(()=>{}) // Only removes an empty directory created above.
            throw error
        }
    })
}
async function promptInput() {
    if(process.platform!=='win32') throw Error('Use npm run publicar -- "<pack.zip>" 1.0.0 "<pasta-nova>".')
    const {execFile} = require('node:child_process')
    const picker = `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $d=New-Object Windows.Forms.OpenFileDialog; $d.Title='Selecione o ZIP do Lunar SMP'; $d.Filter='Modpack ZIP (*.zip)|*.zip'; if ($d.ShowDialog() -eq 'OK'){[Console]::Write($d.FileName)}; $d.Dispose()`
    const {stdout} = await require('node:util').promisify(execFile)('powershell.exe',['-NoProfile','-STA','-Command',picker],{windowsHide:true})
    if (!stdout) return null
    const r = require('node:readline/promises').createInterface({input:process.stdin,output:process.stdout})
    try {
        const v = (await r.question('Versão do modpack (ex.: 1.0.0): ')).trim()
        if (!versionOK(v)) throw Error('Versão inválida. Use, por exemplo, 1.0.0.')
        return [stdout,v,path.join(path.dirname(stdout),'Lunar-Hospedagem-'+v)]
    } finally {r.close()}
}
async function main() {
    const args = process.argv.slice(2)
    const input = args.length===1 && args[0]==='--assistente' ? await promptInput() : args
    if(!input) { console.log('Seleção cancelada; nada foi criado.'); return }
    if(input.length<3 || input.length>4) throw Error('Uso: npm run publicar -- "<pack.zip>" 1.0.0 "<pasta-nova>" ["<canal.json anterior>"]')
    const r = await preparePublication(...input)
    console.log('Pasta pronta para hospedar: '+r.out)
    console.log(r.files+' arquivos do pack; '+r.objects+' objetos .bin únicos; '+r.bytes+' bytes. Itens excluídos pela política do pack: '+r.skipped+'.')
    console.log(r.optionalMods+' mods opcionais em canal.json. Revise também os mods novos ou renomeados antes de publicar.')
    if(r.skipped) console.log('Revise os caminhos em canal.json antes de publicar; configurações não aceitas foram omitidas.')
    console.log('Envie primeiro os .bin, depois canal.json, todos na mesma pasta HTTPS. Nada foi enviado à internet.')
}
if(require.main===module) main().catch(e=>{console.error(e.message);process.exitCode=1})
module.exports = {preparePublication}
