'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {createHash} = require('node:crypto')
const {execFile, spawn} = require('node:child_process')
const {promisify} = require('node:util')
const {setTimeout: sleep} = require('node:timers/promises')

const run = promisify(execFile)
const source = path.resolve(__dirname, '../app/lunar')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const installed = '42.0.1', offered = '42.0.2'

// Standalone GUI executables model the portable stub. Only the fixture's own
// directory is writable. A launched copy records its version and full path.
async function buildStub(root, version) {
    const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    const cs = path.join(root, 'Stub-'+version+'.cs')
    const exe = path.join(root, 'Stub-'+version+'.exe')
    await fs.writeFile(cs, `using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
[assembly: AssemblyCompany("FloasSMP")]
[assembly: AssemblyProduct("FloasSMP Launcher")]
[assembly: AssemblyInformationalVersion("${version}")]
public class Stub {
    public static void Main(string[] args) {
        string file = Process.GetCurrentProcess().MainModule.FileName;
        if (args.Length == 1 && args[0] == "hold") {
            File.WriteAllText(file + ".holding", "ready");
            for (int i = 0; i < 600 && !File.Exists(file + ".close"); i++) Thread.Sleep(100);
        } else {
            File.WriteAllText(file + ".opened", "${version}\\n" + file);
        }
    }
}`)
    await run(csc, ['/nologo', '/target:winexe', '/platform:x64', '/out:'+exe, cs], {windowsHide:true})
    return fs.readFile(exe)
}

async function waitFor(file) {
    for (let i = 0; i < 150; i++) {
        try {
            const text = await fs.readFile(file, 'utf8')
            if (text) return text
        } catch (err) {
            if (err.code !== 'ENOENT' && err.code !== 'EBUSY') throw err
        }
        await sleep(100)
    }
    assert.fail('Arquivo de teste não apareceu: '+file)
}

test('Windows: aplica o portátil, reabre a versão verificada e volta à anterior se a troca falhar',
    {skip:process.platform !== 'win32' || process.arch !== 'x64', timeout:110000}, async t => {
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'floas-reopen-')))
    t.after(() => fs.rm(tmp, {recursive:true, force:true, maxRetries:12, retryDelay:250}))
    const old = await buildStub(tmp, installed), next = await buildStub(tmp, offered)
    const dir = path.join(tmp, 'Meu launcher & área de teste')
    await fs.mkdir(dir)
    const target = path.join(dir, 'Floas com outro nome.exe')
    const helpers = path.join(tmp, 'cache privado')
    await fs.mkdir(helpers)
    const apply = path.join(helpers, 'apply.exe'), reopen = path.join(helpers, 'reopen.exe')
    await fs.copyFile(path.join(source, 'launcher-update-apply.exe'), apply)
    await fs.copyFile(path.join(source, 'launcher-update-reopen.exe'), reopen)
    const patch = path.join(dir, '.floas-update-qa-'+hash(next)+'.pending')
    const note = path.join(helpers, 'apply-qa.status')
    await fs.writeFile(target, old)
    await fs.writeFile(patch, next)
    const stub = spawn(target, ['hold'], {stdio:'ignore', windowsHide:true})
    const stopped = new Promise((resolve, reject) => {
        stub.once('error', reject)
        stub.once('exit', resolve)
    })
    t.after(() => { if (stub.exitCode === null) stub.kill() })
    await waitFor(target+'.holding')
    const args = (exe, pid, oldSha = hash(old)) => [apply,exe,patch,oldSha,hash(next),installed,offered,String(pid),'0',note]
    const launch = args => run(reopen, args, {windowsHide:true, timeout:50000})
    const swap = launch(args(target, stub.pid))
    // Capture early failure immediately; release the old portable after the check.
    const outcome = swap.then(() => null, error => error)
    await sleep(300)
    assert.equal(hash(await fs.readFile(target)), hash(old))
    await assert.rejects(fs.access(target+'.opened'), {code:'ENOENT'})
    await fs.writeFile(target+'.close', '')
    await stopped
    const failure = await outcome
    if (failure) throw failure
    assert.equal(await waitFor(target+'.opened'), offered+'\n'+target)
    assert.equal(hash(await fs.readFile(target)), hash(next))
    assert.equal(await fs.readFile(note, 'ascii'), 'updated')

    // Incoming files without matching identity are rejected. The preceding
    // success receipt is deliberately stale. The child exit and target hash
    // identify the actual result; only the original portable can reopen.
    const prior = path.join(dir, 'Portátil anterior.exe')
    await fs.writeFile(prior, old)
    await fs.writeFile(patch, old)
    await assert.rejects(launch(args(prior, 2147483647)), {code:1})
    assert.equal(await waitFor(prior+'.opened'), installed+'\n'+prior)
    assert.equal(hash(await fs.readFile(prior)), hash(old))
    // If the original was changed too, do not start anything.
    const changed = path.join(dir, 'Arquivo modificado.exe')
    await fs.writeFile(changed, old)
    await assert.rejects(launch(args(changed, 2147483647, '0'.repeat(64))), {code:2})
    await assert.rejects(fs.access(changed+'.opened'), {code:'ENOENT'})
})
