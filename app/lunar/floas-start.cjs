'use strict'
// One metadata check on startup. New installations and updates run in the managed profile,
// without waiting for sign-in or modifying an installation of the original launcher.
async function atStartup(packs, canInstall) {
    const status = await packs.init()
    if (status?.phase === 'ready' && canInstall() && !packs.busy()) return packs.apply()
    return status
}
module.exports = { atStartup }
