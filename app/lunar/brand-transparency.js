// Floas branding: remove the flat dark-purple backdrop from the official image
// in the browser, preserving the illustrated flower, lettering, moon and orbit.
(() => {
  'use strict';
  const source = document.documentElement.dataset.launcherBrand === '1'
    ? 'assets/floas-logo-2026.webp' : '/media/floas-logo-2026.webp';
  const image = new Image();
  image.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      const w = 850, h = Math.round(w * image.naturalHeight / image.naturalWidth);
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', {willReadFrequently:true});
      ctx.drawImage(image, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h);
      const p = data.data;
      for(let y=0; y<h; y++) for(let x=0; x<w; x++){
        const i = (y*w+x)*4;
        const delta = Math.max(
          Math.abs(p[i]-24), Math.abs(p[i+1]-15), Math.abs(p[i+2]-54)
        );
        // Flat purple background is nearly identical everywhere. Gradual
        // alpha at its edges avoids a harsh white or dark rectangular halo.
        let opacity = Math.max(0, Math.min(1, (delta-10)/30));
        // Mask decorative corner clouds; the emblem remains untouched.
        const nx=(x/w-.5)/.53, ny=(y/h-.49)/.54;
        const radius=nx*nx+ny*ny;
        opacity *= Math.max(0,Math.min(1,(1.08-radius)/.15));
        p[i+3]=Math.round(p[i+3]*opacity);
      }
      ctx.putImageData(data,0,0);
      const output = canvas.toDataURL('image/webp', .93);
      if(document.documentElement.dataset.launcherBrand === '1'){
        document.querySelectorAll('.brand-hero-logo,.welcome-brand-logo').forEach(el=>{
          el.src=output;
          el.classList.add('floas-transparent-ready');
        });
      }else{
        document.documentElement.style.setProperty('--floas-transparent-logo', 'url("'+output+'")');
        document.documentElement.classList.add('floas-transparent-ready');
      }
    }catch(e){console.warn('Não foi possível preparar a transparência da logo.',e)}
  };
  image.onerror=()=>console.warn('Não foi possível carregar a logo Floas.');
  image.src=source;
})();