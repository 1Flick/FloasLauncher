'use strict'
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('lunar', {
    openForum: () => ipcRenderer.invoke('lunar:forum'),
    closeForum: () => ipcRenderer.invoke('lunar:forum-close'),
    onForumState: fn => {if(typeof fn!=='function')return ()=>{};const listen=(_e,value)=>fn(value);ipcRenderer.on('floas:forum-state',listen);return ()=>ipcRenderer.removeListener('floas:forum-state',listen)},
    openCommunity: (tab='friends') => ipcRenderer.invoke('lunar:community', tab),
    communityUnread: () => ipcRenderer.invoke('lunar:community-unread'),
    socialApi: (action,friendId=null,payload=null) => ipcRenderer.invoke('lunar:social-api',action,friendId,payload),
    accountState: () => ipcRenderer.invoke('lunar:account'),
    accountSignIn: (remember=false) => ipcRenderer.invoke('lunar:sign-in',remember===true),
    accountSignOut: () => ipcRenderer.invoke('lunar:sign-out'),
    saveRuntime: values => ipcRenderer.invoke('lunar:save-runtime',values),
    performance: () => ipcRenderer.invoke('lunar:performance'),
    setPerformance: mode => ipcRenderer.invoke('lunar:set-performance',mode),
    chooseJava: reset => ipcRenderer.invoke('lunar:choose-java',reset===true),
    selectJavaRuntime: provider => ipcRenderer.invoke('lunar:select-java-runtime',provider),
    onJavaDownload: fn => {
        if(typeof fn!=='function')return ()=>{}
        const listener=(_e,status)=>fn(status)
        ipcRenderer.on('lunar:java-download',listener)
        return ()=>ipcRenderer.removeListener('lunar:java-download',listener)
    },
    gameStatus: () => ipcRenderer.invoke('lunar:game-status'),
    onGameStatus: fn => {
        if(typeof fn!=='function')return ()=>{}
        const listener=(_e,status)=>fn(status)
        ipcRenderer.on('lunar:game-status',listener)
        return ()=>ipcRenderer.removeListener('lunar:game-status',listener)
    },
    localProfile: (action,payload={}) => ipcRenderer.invoke('lunar:local-profile', action,payload),
    onAccount: fn => {
        if(typeof fn !== 'function') return () => {}
        const listener = (_event, value) => fn(value)
        ipcRenderer.on('lunar:account-changed',listener)
        return () => ipcRenderer.removeListener('lunar:account-changed', listener)
    },
    packNews:()=>ipcRenderer.invoke('lunar:pack-news'),
    markPackNewsRead:ids=>ipcRenderer.invoke('lunar:pack-news-mark-read',ids),
    announcements:()=>ipcRenderer.invoke('lunar:announcements'),
    refreshAnnouncements:()=>ipcRenderer.invoke('lunar:announcements-refresh'),
    markAnnouncementsRead:ids=>ipcRenderer.invoke('lunar:announcements-read',ids),
    onNewsChanged:fn=>{
        if(typeof fn!=='function')return ()=>{}
        const listener=()=>fn()
        ipcRenderer.on('lunar:pack-news-changed',listener)
        ipcRenderer.on('lunar:announcements-changed',listener)
        return ()=>{ipcRenderer.removeListener('lunar:pack-news-changed',listener);ipcRenderer.removeListener('lunar:announcements-changed',listener)}
    },
    gameSettings: () => ipcRenderer.invoke('lunar:game-options'),
    saveGameSettings: values => ipcRenderer.invoke('lunar:save-game-options',values),
    openFolder: kind => ipcRenderer.invoke('lunar:folder',kind),
    runtimeInfo: () => ipcRenderer.invoke('lunar:runtime'),
    copyDiagnostics: () => ipcRenderer.invoke('lunar:diagnostics'),
    onProfileFound: fn => {
        if (typeof fn !== 'function') return () => {}
        const listener = () => fn()
        ipcRenderer.on('lunar:profile-found', listener)
        return () => ipcRenderer.removeListener('lunar:profile-found', listener)
    },
    getPack: () => ipcRenderer.invoke('lunar:pack'),
    cancelPack: () => ipcRenderer.invoke('lunar:cancel'),
    installPack: () => ipcRenderer.invoke('lunar:install'),
    onPack: fn => {
        if (typeof fn !== 'function') return () => {}
        const listener = (_event, status) => fn(status)
        ipcRenderer.on('lunar:pack-status', listener)
        return () => ipcRenderer.removeListener('lunar:pack-status', listener)
    },
    launcherUpdateState: () => ipcRenderer.invoke('lunar:launcher-update-state'),
    checkLauncherUpdate: () => ipcRenderer.invoke('lunar:launcher-update-check'),
    openLauncherDownload: () => ipcRenderer.invoke('lunar:launcher-update-website'),
    onLauncherUpdate: fn => {
        if(typeof fn!=='function')return ()=>{}
        const listen=(_event,status)=>fn(status)
        ipcRenderer.on('lunar:launcher-update',listen)
        return ()=>ipcRenderer.removeListener('lunar:launcher-update',listen)
    },
    getState: () => ipcRenderer.invoke('lunar:state'),
    chooseInstance: () => ipcRenderer.invoke('lunar:choose'),
    toggleMod: (id, enabled) => ipcRenderer.invoke('lunar:toggle', id, enabled),
    play: () => ipcRenderer.invoke('lunar:play'),
    playInstalled: () => ipcRenderer.invoke('lunar:play','installed'),
    windowAction: action => ipcRenderer.invoke('lunar:window', action)
})
