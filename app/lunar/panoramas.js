/* Local Minecraft cubemaps; no WebGL, network, background timer or privileged API. */
(() => {
    'use strict'
    const root = './assets/panoramas/'
    const catalog = [
        {id:'portal-floas',name:'Portal do Tempo',description:'O vale e o relógio do Floas',credit:'FloasSMP',image:'./assets/portal-floas.webp'},
        {id:'via-lactea',name:'Via Láctea',description:'Céu noturno • centro galáctico',credit:'wurmstein · CC0 1.0',yaw:20,pitch:6},
        {id:'spruce',name:'Bosque de pinheiros',description:'Vale de coníferas • superfície',yaw:22,pitch:-3},
        {id:'deep-dark',name:'Abismo de sculk',description:'Deep Dark • cavernas',yaw:205,pitch:-1},
        {id:'jardim',name:'Jardim japonês',description:'Arquitetura japonesa • superfície',credit:'GAMING_SHORTS(RAMA) · CC0 1.0',yaw:18,pitch:-3},
        {id:'gruta-doce',name:'Gruta de doces',description:'Candy Cavity • gruta de cristais e doces',credit:'kweefina · CC0 1.0',yaw:12,pitch:0},
        {id:'alpha',name:'Vale Alpha',description:'Minecraft Alpha • paisagem clássica',credit:'exaptations · CC0 1.0',yaw:22,pitch:-2}
    ]
    const scenes = Object.freeze(catalog.map(s => Object.freeze({
        id:s.id,name:s.name,description:s.description,kind:s.image?'art':'cube',credit:s.credit||'darikzenzen · CC0 1.0',
        thumb:s.image||root+s.id+'/thumb.webp'
    })))
    const faces = ['rotateY(0deg)','rotateY(-90deg)','rotateY(180deg)','rotateY(90deg)','rotateX(-90deg)','rotateX(90deg)']
    const find = id => catalog.find(s=>s.id===id)
    const style = (el,props) => Object.assign(el.style,props)
    const block = props => {const e=document.createElement('div');style(e,props);return e}
    function mount(host,requested) {
        if (!(host instanceof Element)) throw new TypeError('O panorama precisa de um elemento de destino.')
        const reduced = matchMedia('(prefers-reduced-motion: reduce)')
        const viewport = block({position:'absolute',inset:'0',overflow:'hidden',pointerEvents:'none',backgroundColor:'#131a22',perspectiveOrigin:'50% 50%'})
        viewport.className='lunar-panorama-viewport';viewport.setAttribute('aria-hidden','true')
        // CSS perspective places the eye at z=perspective. Move the camera rig
        // to that same point so every face rotates around a true common origin.
        const camera=block({position:'absolute',top:'50%',left:'50%',width:'0',height:'0',transformStyle:'preserve-3d',transformOrigin:'0 0'})
        const world=block({position:'absolute',width:'0',height:'0',transformStyle:'preserve-3d',transformOrigin:'0 0'})
        world.className='lunar-panorama-world'
        camera.append(world);viewport.append(camera);host.append(viewport)
        let scene, generation=0,track=null,allowMotion=true,inView=true,disposed=false
        function refreshMotion(){
            if (!track) return
            if (allowMotion && !reduced.matches && inView && !document.hidden) track.play()
            else track.pause()
        }
        function resize(){
            const w=viewport.clientWidth,h=viewport.clientHeight
            if (!w || !h) return
            const p=Math.max(w/(2*1.04),h*.64)
            viewport.style.perspective=p+'px';camera.style.transform='translateZ('+p+'px)'
        }
        const ro=new ResizeObserver(resize);ro.observe(viewport)
        const io=new IntersectionObserver(([entry])=>{inView=entry.isIntersecting;refreshMotion()});io.observe(viewport)
        document.addEventListener('visibilitychange',refreshMotion);reduced.addEventListener('change',refreshMotion)
        function select(id) {
            if (disposed) return false
            const next=find(id)
            if (!next) return false
            if (scene===next) return true
            scene=next;const ticket=++generation
            try {localStorage.setItem('floas.panorama',id)} catch {}
            viewport.dataset.scene=id;viewport.dataset.mode='loading'
            if(next.image){
                track?.cancel();track=null;world.replaceChildren();camera.hidden=true;
                viewport.dataset.mode='art';viewport.classList.add('floas-panorama');
                viewport.style.backgroundImage='url("'+next.image+'")';return true
            }
            camera.hidden=false;viewport.classList.remove('floas-panorama');viewport.style.backgroundImage='';
            const dir=root+id+'/'
            const texture=faces.map((turn,i)=>{
                const face=new Image()
                face.alt='';face.draggable=false;face.decoding='async'
                // Subpixel overscan avoids hairline cracks between rasterized layers.
                style(face,{position:'absolute',left:'-560.5px',top:'-560.5px',width:'1121px',height:'1121px',
                    minWidth:'0',maxWidth:'none',maxHeight:'none',margin:'0',padding:'0',border:'0',
                    transformOrigin:'center',backfaceVisibility:'hidden',transform:turn+' translateZ(-560px)'})
                face.src=dir+'face-'+i+'.webp'
                return face
            })
            Promise.all(texture.map(face=>face.decode())).then(()=>{
                if(disposed || generation!==ticket)return
                track?.cancel();track=null
                world.replaceChildren(...texture);resize()
                const rotate=y=>'rotateX('+scene.pitch+'deg) rotateY('+y+'deg)'
                world.style.transform=rotate(scene.yaw)
                track=world.animate([{transform:rotate(scene.yaw)},{transform:rotate(scene.yaw+360)}],{duration:108000,iterations:Infinity,easing:'linear'})
                track.pause();track.currentTime=0;refreshMotion()
                viewport.dataset.mode='cube'
            }).catch(()=>{if(!disposed && ticket===generation)viewport.dataset.mode='unavailable'})
            return true
        }
        let saved
        try {saved=localStorage.getItem('floas.panorama')} catch {}
        select((find(requested)||find(saved)||catalog[0]).id)
        return Object.freeze({
            select,get id(){return scene.id},
            setMotion(enabled){allowMotion=Boolean(enabled);viewport.classList.toggle('floas-still',!allowMotion);refreshMotion()},
            destroy(){if(disposed)return;disposed=true;generation++;track?.cancel();ro.disconnect();io.disconnect()
                document.removeEventListener('visibilitychange',refreshMotion);reduced.removeEventListener('change',refreshMotion);viewport.remove()}
        })
    }
    window.LunarPanoramas=Object.freeze({scenes,mount})
})()
