// Work in progress
const { LoggerUtil } = require('hasta-core')

const logger = LoggerUtil.getLogger('DiscordWrapper')

const { Client } = require('discord-rpc-patch')

const Lang = require('./langloader')

let client
let activity

function startClient(genSettings) {
    client = new Client({ transport: 'ipc' })
    client.on('ready', () => {
        logger.info('Discord RPC Connected')
        client.setActivity(activity)
    })
    client.login({ clientId: genSettings.clientId }).catch(error => {
        if (error.message.includes('ENOENT')) {
            logger.info('Unable to initialize Discord Rich Presence, no client detected.')
        } else {
            logger.info('Unable to initialize Discord Rich Presence: ' + error.message, error)
        }
    })
}

exports.initRPC = function(genSettings, servSettings, initialDetails = Lang.queryJS('discord.waiting')){
    exports.shutdownRPC()
    activity = {
        details: initialDetails,
        state: Lang.queryJS('discord.state', { shortId: servSettings.shortId }),
        largeImageKey: servSettings.largeImageKey,
        largeImageText: servSettings.largeImageText,
        smallImageKey: genSettings.smallImageKey,
        smallImageText: genSettings.smallImageText,
        startTimestamp: new Date().getTime(),
        instance: false
    }
    startClient(genSettings)
}

exports.initLauncherRPC = function(genSettings, initialDetails = 'Tak Launcher'){
    exports.shutdownRPC()
    activity = {
        details: initialDetails,
        largeImageKey: genSettings.smallImageKey,
        largeImageText: genSettings.smallImageText,
        startTimestamp: new Date().getTime(),
        instance: false
    }
    startClient(genSettings)
}

exports.updateDetails = function(details){
    if (!client || !activity) {
        return
    }
    activity.details = details
    client.setActivity(activity)
}

exports.shutdownRPC = function(){
    if (!client) return
    client.clearActivity()
    client.destroy()
    client = null
    activity = null
}
