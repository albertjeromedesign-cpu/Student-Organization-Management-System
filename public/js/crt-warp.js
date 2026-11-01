(function () {
  const ROOT = 'crt-warp-container';
  const CANVAS = 'crt-warp-canvas';
  const MASKS = { none: 0, aperture: 1, shadow: 2, slot: 3 };
  const CELL_ASPECT = 0.56;
  const INTRO_SECONDS = 1.6;
  const FLIP_SECONDS = 0.8;
  const TAU = Math.PI * 2;
  const mounted = new WeakMap();

  const VERTEX = `#version 300 es
in vec2 aPosition;
void main(){ gl_Position = vec4(aPosition,0.0,1.0); }`;

  const CONTENT = `#version 300 es
precision highp float;
uniform vec2 uGrid; uniform float uTime; uniform float uAmplitude; uniform float uFrequency; uniform float uLevels; uniform float uDecay; uniform float uReveal; uniform float uRise; uniform vec4 uSeed; uniform sampler2D uPrevious; out vec4 outColor;
float field(vec2 uv,float t){ uv=(uv-0.5)*uFrequency+0.5; float f=0.0; f+=0.7*sin(0.5*uv.x+t/5.0+uSeed.x); f+=3.0*sin(1.6*uv.y+t/5.0+uSeed.y); f+=sin(10.0*(uv.y*sin(t/2.0+uSeed.z)+uv.x*cos(t/5.0))+t/2.0); float cx=uv.x+0.5*sin(t/2.0+uSeed.w); float cy=uv.y+0.5*cos(t/4.0+uSeed.x*0.7); f+=0.4*sin(sqrt(100.0*cx*cx+100.0*cy*cy+1.0)+t); f+=0.9*sin(sqrt(75.0*cx*cx+25.0*cy*cy+1.0)+t); f-=1.4*sin(sqrt(256.0*cx*cx+25.0*cy*cy+1.0)+t); f+=0.3*sin(0.5*uv.y+uv.x+sin(t)); return f; }
void main(){ vec2 cell=floor(gl_FragCoord.xy); vec2 uv=(cell+0.5)/uGrid; float s=(0.5+0.499*sin(field(uv,uTime)*uAmplitude))*mix(1.0/uLevels,1.0,uReveal); float level=floor(s*uLevels)/max(uLevels-1.0,1.0); float previous=texelFetch(uPrevious,ivec2(cell),0).r; float lifted=min(level,previous+uRise); outColor=vec4(max(lifted,previous*uDecay-0.004),level,0.0,1.0); }`;

  const GLOW = `#version 300 es
precision highp float; uniform sampler2D uContent; uniform vec2 uSize; out vec4 outColor;
void main(){ float v=texture(uContent,gl_FragCoord.xy/uSize).r; outColor=vec4(v*v,0.0,0.0,1.0); }`;

  const BLUR = `#version 300 es
precision highp float; uniform sampler2D uSource; uniform vec2 uSize; uniform vec2 uDirection; uniform float uSigma; out vec4 outColor;
void main(){ vec2 uv=gl_FragCoord.xy/uSize; float stride=max(uSigma*0.55,0.5); float total=0.0; float sum=0.0; for(int i=-7;i<=7;i++){ float x=float(i)*stride; float w=exp(-0.5*x*x/(uSigma*uSigma)); sum+=texture(uSource,uv+uDirection*x/uSize).r*w; total+=w; } outColor=vec4(sum/total,0.0,0.0,1.0); }`;

  const DISPLAY = `#version 300 es
precision highp float;
uniform sampler2D uContent; uniform sampler2D uGlow; uniform vec2 uGrid; uniform vec2 uResolution; uniform float uPixel; uniform float uTime; uniform vec3 uColor; uniform vec3 uBackground; uniform float uOpaque; uniform float uLight; uniform float uLines; uniform float uScanline; uniform float uCurve; uniform float uCorners; uniform int uMaskType; uniform float uMask; uniform float uBloom; uniform float uBrightness; uniform float uNoise; uniform float uFlicker; uniform float uInterference; uniform float uVignette; uniform float uShift; uniform float uWarm; uniform float uFocus; uniform float uStatic; uniform float uRoll; uniform float uTear; uniform float uGain; uniform vec4 uMagnet; uniform float uPurity; out vec4 outColor;
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
vec2 curve(vec2 uv){ if(uCurve<=0.0)return uv; vec2 p=(uv-0.5)*2.0; float corner=uCurve/sqrt(max(uCurve*uCurve-2.0,0.001)); p=uCurve*p/sqrt(max(uCurve*uCurve-dot(p,p),0.001)); p/=corner; return p*0.5+0.5; }
float lineValue(float x,float y){ if(x<0.0||x>1.0||y<0.0||y>1.0)return 0.0; float cx=x*uGrid.x-0.5; float c0=floor(cx); int row=int(clamp(floor(y*uGrid.y),0.0,uGrid.y-1.0)); float a=texelFetch(uContent,ivec2(int(clamp(c0,0.0,uGrid.x-1.0)),row),0).r; float b=texelFetch(uContent,ivec2(int(clamp(c0+1.0,0.0,uGrid.x-1.0)),row),0).r; float soft=mix(0.5,0.14,uFocus); return pow(mix(a,b,smoothstep(0.5-soft,0.5+soft,cx-c0)),1.25); }
float beam(vec2 uv){ float ly=uv.y*uLines-0.5; float r0=floor(ly); float f=ly-r0; float a=lineValue(uv.x,(r0+0.5)/uLines); float b=lineValue(uv.x,(r0+1.5)/uLines); float nearest=f<0.5?a:b; float sa=mix(0.16,0.34,sqrt(a)); float sb=mix(0.16,0.34,sqrt(b)); float lit=a*exp(-0.5*f*f/(sa*sa))+b*exp(-0.5*(1.0-f)*(1.0-f)/(sb*sb)); return mix(nearest,lit*1.18,uScanline*mix(0.3,1.0,uFocus)); }
vec3 maskAt(vec2 px){ if(uMaskType==0||uMask<=0.0)return vec3(1.0); float size=max(1.0,floor(uPixel+0.5)); vec2 q=floor(px/size); float low=1.0-uMask; vec3 m=vec3(low); float column=q.x; if(uMaskType==2)column+=mod(floor(q.y/2.0),2.0)*1.5; int stripe=int(mod(floor(column),3.0)); if(stripe==0)m.r=1.0; else if(stripe==1)m.g=1.0; else m.b=1.0; if(uMaskType==2&&mod(q.y,2.0)>0.5)m*=mix(1.0,0.72,uMask); if(uMaskType==3){ float slot=mod(q.y+mod(floor(q.x/3.0),2.0)*2.0,4.0); if(slot<1.0)m*=mix(1.0,0.45,uMask); } return m/sqrt((1.0+2.0*low)/3.0); }
vec3 phosphor(vec3 cov){ float peak=max(max(uColor.r,uColor.g),max(uColor.b,0.001)); vec3 weight=1.0-uColor/peak; return uColor*cov*pow(max(cov,vec3(0.0001)),0.7*weight); }
void main(){ vec2 frag=gl_FragCoord.xy/uResolution; float aspect=uResolution.x/uResolution.y; vec2 uv=curve(frag); float shape=1.0; if(uCorners>0.0){ float margin=uCorners*0.035; float radius=uCorners*0.1; vec2 p=(uv-0.5)*vec2(aspect,1.0); vec2 box=(0.5-margin)*vec2(aspect,1.0); vec2 q=abs(p)-box+radius; float sd=length(max(q,0.0))+min(max(q.x,q.y),0.0)-radius; float aa=max(fwidth(sd),0.0005); shape=(1.0-smoothstep(-aa,aa,sd))*mix(1.0,smoothstep(0.0,0.06,-sd),0.35); uv=(uv-0.5)/(1.0-2.0*margin)+0.5; } float rolling=step(0.0001,abs(uRoll)); uv.y+=uRoll; float wrapped=fract(uv.y); uv.y=mix(uv.y,wrapped,rolling); float offset=fract(uRoll); float reach=smoothstep(0.0,0.08,min(offset,1.0-offset)); float blank=mix(1.0,smoothstep(0.0,0.05,wrapped)*smoothstep(1.0,0.95,wrapped),rolling*reach);
float line=floor(uv.y*uLines); float tick=floor(uTime*30.0); uv.x+=uTear*(sin(uv.y*21.0+uTime*37.0)*0.6+hash(vec2(line,tick))-0.5)*0.05; uv.x+=uInterference*0.003*(hash(vec2(line*0.37,floor(uTime*24.0)))-0.5);
vec2 dp=(frag-uMagnet.xy)*vec2(aspect,1.0); float fall=exp(-dot(dp,dp)/max(uMagnet.w*uMagnet.w,0.0001)); vec2 swirl=vec2(-dp.y,dp.x)/vec2(aspect,1.0)*fall*uMagnet.z*0.5; vec3 spread=mix(vec3(0.85),vec3(1.0,0.6,0.2),uPurity);
vec3 level=vec3(beam(uv+swirl*spread.r+vec2(uShift,0.0)),beam(uv+swirl*spread.g),beam(uv+swirl*spread.b-vec2(uShift,0.0)));
float turn=uTime*0.35; vec2 axis=vec2(cos(turn),sin(turn)); float lobe=dot(dp,axis)/max(uMagnet.w,0.0001); float side=dot(dp,vec2(-axis.y,axis.x))/max(uMagnet.w,0.0001); vec3 purity=vec3(lobe,-0.35*lobe+0.6*side,-lobe); level*=1.0+uPurity*fall*uMagnet.z*0.9*purity;
float glow=texture(uGlow,uv).r*uBloom; float hum=1.0-uInterference*0.24*smoothstep(0.2,1.0,0.5+0.5*sin((frag.y-uTime*0.09)*6.2831853)); float flick=1.0+uFlicker*0.1*(hash(vec2(floor(uTime*60.0),7.3))-0.5); float grain=hash(gl_FragCoord.xy+fract(uTime)*173.0)-0.5; vec2 v=frag-0.5; float vignette=mix(1.0,smoothstep(0.0,1.0,clamp(1.0-dot(v,v)*2.0,0.0,1.0)),uVignette); float gain=uBrightness*hum*flick*vignette*blank*uGain*uWarm;
float noise=hash(floor(gl_FragCoord.xy/(uPixel*1.5))+fract(uTime*13.7)*91.0); level=mix(level,vec3(noise*noise*1.15),uStatic); level*=gain*(1.0+grain*uNoise*2.0); level*=maskAt(gl_FragCoord.xy); glow*=gain*shape*(1.0+0.6*(1.0-uFocus)); level*=shape;
vec3 color; float alpha; if(uLight<0.5){ vec3 cov=clamp(level,0.0,1.0); vec3 light=phosphor(cov)+uColor*glow*0.5*(1.0-cov); vec3 excess=max(level-1.1,0.0); light+=(1.0-light)*(1.0-exp(-excess*0.6)); light=clamp(light,0.0,1.0); color=uBackground+light*(1.0-uBackground); alpha=max(max(light.r,light.g),light.b); if(uOpaque<0.5)color=light; } else { vec3 cov=clamp(level*0.86,0.0,0.88); cov+=clamp(glow*0.12,0.0,0.2)*(1.0-cov); color=mix(uBackground,uColor,cov); alpha=max(max(cov.r,cov.g),cov.b); if(uOpaque<0.5)color=uColor*cov; } outColor=uOpaque>0.5?vec4(color,1.0):vec4(color,alpha); }`;

  function clamp(v,min,max){return Math.min(max,Math.max(min,v));}
  function smooth(t){return t*t*(3-2*t);}
  function easeInOut(t){return t<0.5?4*t*t*t:1-(-2*t+2)**3/2;}
  let probe=null;
  function parseColor(value,fallback){
    if(value==='transparent')return null;
    if(typeof document==='undefined')return fallback;
    if(!probe)probe=document.createElement('canvas').getContext('2d');
    if(!probe)return fallback;
    probe.fillStyle='#000000';
    probe.fillStyle=value;
    const text=probe.fillStyle;
    if(text.startsWith('#')){const hex=parseInt(text.slice(1),16);return [((hex>>16)&255)/255,((hex>>8)&255)/255,(hex&255)/255];}
    const m=/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(text);
    if(!m)return fallback;
    if(m[4]!==undefined&&Number(m[4])===0)return null;
    return [Number(m[1])/255,Number(m[2])/255,Number(m[3])/255];
  }

  function seedFor(channel){
    const f=v=>(v-Math.floor(v))*TAU;
    if(channel===0)return [0,0,0,0];
    const a=Math.sin(channel*12.9898+1.7)*43758.5453;
    const b=Math.sin(channel*78.233+4.1)*24634.6345;
    const c=Math.sin(channel*37.719+2.9)*17431.7731;
    const d=Math.sin(channel*91.113+0.3)*31337.1337;
    return [f(a),f(b),f(c),f(d)];
  }
  function introAt(t){
    if(t>=INTRO_SECONDS)return [1,1,1];
    const reveal=smooth(clamp(t/INTRO_SECONDS,0,1));
    const warm=smooth(clamp(t/0.6,0,1));
    const focus=smooth(clamp((t-0.15)/(INTRO_SECONDS-0.15),0,1));
    return [reveal,warm,focus];
  }
  function compile(gl,type,source){const s=gl.createShader(type);if(!s)return null;gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)){gl.deleteShader(s);return null;}return s;}
  function createProgram(gl,fragment,names){const v=compile(gl,gl.VERTEX_SHADER,VERTEX);const f=compile(gl,gl.FRAGMENT_SHADER,fragment);if(!v||!f){if(v)gl.deleteShader(v);if(f)gl.deleteShader(f);return null;}const p=gl.createProgram();if(!p){gl.deleteShader(v);gl.deleteShader(f);return null;}gl.attachShader(p,v);gl.attachShader(p,f);gl.bindAttribLocation(p,0,'aPosition');gl.linkProgram(p);gl.deleteShader(v);gl.deleteShader(f);if(!gl.getProgramParameter(p,gl.LINK_STATUS)){gl.deleteProgram(p);return null;}const u={};names.forEach(n=>{u[n]=gl.getUniformLocation(p,n);});return {program:p,uniforms:u};}
  function createTarget(gl,w,h){const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);const fb=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t,0);gl.clearColor(0,0,0,1);gl.clear(gl.COLOR_BUFFER_BIT);return {texture:t,framebuffer:fb,width:w,height:h};}
  function deleteTarget(gl,t){if(!t)return;gl.deleteTexture(t.texture);gl.deleteFramebuffer(t.framebuffer);}
  function prefersReduced(){return typeof window!=='undefined'&&(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false);}

  /* -----------------------------------------------------------------------
     Theme detection — determines whether we are in light or dark mode
     and returns appropriate ink (foreground) / paper (background) colors
     plus theme-specific brightness, bloom, and scanline tuning.
     ----------------------------------------------------------------------- */
  function detectLightMode() {
    const explicit = document.documentElement.dataset.theme;
    if (explicit === 'dark') return false;
    if (explicit === 'light') return true;
    // No explicit theme — follow system preference
    return !(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function init(container){
    if(!container||!container.isConnected||container.clientWidth<1||container.clientHeight<1)return function(){};
    container.classList.remove('crt-fallback');
    const canvas=document.createElement('canvas');
    canvas.className=CANVAS;
    container.appendChild(canvas);
    const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:false,stencil:false,premultipliedAlpha:true,powerPreference:'high-performance'});
    if(!gl){canvas.remove();container.classList.add('crt-fallback');return function(){container.classList.remove('crt-fallback');};}
    // programs
    const content=createProgram(gl,CONTENT,['uGrid','uTime','uAmplitude','uFrequency','uLevels','uDecay','uReveal','uRise','uSeed','uPrevious']);
    const glowSource=createProgram(gl,GLOW,['uContent','uSize']);
    const blur=createProgram(gl,BLUR,['uSource','uSize','uDirection','uSigma']);
    const display=createProgram(gl,DISPLAY,['uContent','uGlow','uGrid','uResolution','uPixel','uTime','uColor','uBackground','uOpaque','uLight','uLines','uScanline','uCurve','uCorners','uMaskType','uMask','uBloom','uBrightness','uNoise','uFlicker','uInterference','uVignette','uShift','uWarm','uFocus','uStatic','uRoll','uTear','uGain','uMagnet','uPurity']);
    if(!content||!glowSource||!blur||!display){
      [content,glowSource,blur,display].forEach(item=>{if(item)gl.deleteProgram(item.program);});
      canvas.remove();container.classList.add('crt-fallback');
      return function(){container.classList.remove('crt-fallback');};
    }

    const vao=gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buffer=gl.createBuffer();
    if(!vao||!buffer){
      [content,glowSource,blur,display].forEach(item=>gl.deleteProgram(item.program));
      gl.deleteVertexArray(vao);gl.deleteBuffer(buffer);canvas.remove();container.classList.add('crt-fallback');
      return function(){container.classList.remove('crt-fallback');};
    }
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);

    const readTheme=()=>{
      const rootStyle=getComputedStyle(document.documentElement);
      const lightMode=detectLightMode();

      // Read the brand color from CSS custom properties
      const brandRaw = rootStyle.getPropertyValue('--color-brand').trim();

      if (lightMode) {
        // Light theme: use a slightly brightened, more saturated version of the
        // brand color so the blue waves are clearly visible against the pale
        // background gradient of the right panel.
        const ink = parseColor(brandRaw || '#2457c5', [0.14, 0.34, 0.77]);
        // Boost saturation/brightness for visibility on light backgrounds
        const boostedInk = [
          clamp(ink[0] * 0.85, 0, 1),
          clamp(ink[1] * 1.05, 0, 1),
          clamp(ink[2] * 1.15, 0, 1)
        ];
        const paper = parseColor(
          rootStyle.getPropertyValue('--color-surface-secondary').trim() || '#f7f7f9',
          [0.97, 0.97, 0.98]
        );
        return {
          ink: boostedInk,
          paper: paper,
          lightMode: true,
          // Light theme tuning: push brightness higher so the blue pattern
          // stands out against the pale surface.  Increased bloom gives the
          // characteristic CRT glow even on a bright background.
          brightness: 1.10,
          bloom: 1.05,
          scanline: 0.28
        };
      } else {
        // Dark theme: use the brand color directly but at higher brightness
        // so the phosphor-glow effect is rich and luminous.
        const ink = parseColor(brandRaw || '#60a5fa', [0.376, 0.647, 0.98]);
        return {
          ink: ink,
          paper: null,
          lightMode: false,
          brightness: 1.05,
          bloom: 0.95,
          scanline: 0.34
        };
      }
    };

    const baseSettings = {
      speed:0.34, variation:0, amplitude:0.22/0.28, frequency:2.5/2.2,
      levels:4, columns:96, persistence:0.24, curve:1.1+0.42/0.25,
      corners:0, lines:220, mask:1, maskStrength:0.16,
      bloomRadius:0.8, rgbShift:0.001, noise:0.025, flicker:0.03,
      interference:0.06, vignette:0.18, intro:true, mouseReact:true,
      mouseStrength:0.25, changeOnClick:true, dpr:1.5, fps:45, paused:false
    };

    const themeValues = readTheme();
    const settings = {
      ...baseSettings,
      ...themeValues,
      brightness: themeValues.brightness,
      bloom: themeValues.bloom,
      scanline: themeValues.scanline
    };
    const settingsRef={current:settings};

    const state={width:1,height:1,pixel:1,grid:[0,0],cells:[null,null],glows:[null,null],flip:0,time:0,clock:0,last:0,frame:0,raf:0,visible:false,introAt:-1,flipAt:-1,flipped:true,channel:0,pointer:[0.5,0.5],magnet:[0.5,0.5,0,0,0],magnetGoal:0,lost:false,quiet:0,seen:null};

    function ensureTargets(){
      const s=settingsRef.current;
      const cols=s.columns;
      const rows=clamp(Math.round((cols*CELL_ASPECT*state.height)/Math.max(state.width,1)),4,300);
      if(cols!==state.grid[0]||rows!==state.grid[1]){
        state.cells.forEach(t=>deleteTarget(gl,t));
        state.cells=[createTarget(gl,cols,rows),createTarget(gl,cols,rows)];
        state.grid=[cols,rows];
      }
      const gw=Math.max(1,Math.round(state.width/4));
      const gh=Math.max(1,Math.round(state.height/4));
      const glow=state.glows[0];
      if(!glow||glow.width!==gw||glow.height!==gh){
        state.glows.forEach(t=>deleteTarget(gl,t));
        state.glows=[createTarget(gl,gw,gh),createTarget(gl,gw,gh)];
      }
    }
    function resize(){
      const s=settingsRef.current;
      const cssWidth=container.clientWidth;
      const cssHeight=container.clientHeight;
      if(cssWidth<1||cssHeight<1)return false;
      const ratio=Math.min(window.devicePixelRatio||1,s.dpr);
      const width=Math.max(1,Math.round(cssWidth*ratio));
      const height=Math.max(1,Math.round(cssHeight*ratio));
      state.pixel=ratio;
      if(width===state.width&&height===state.height)return false;
      state.quiet=0;state.width=width;state.height=height;canvas.width=width;canvas.height=height;
      return true;
    }
    function draw(target,w,h){gl.bindFramebuffer(gl.FRAMEBUFFER,target?target.framebuffer:null);gl.viewport(0,0,w,h);gl.drawArrays(gl.TRIANGLES,0,3);}
    function bindTexture(unit,texture,loc){gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,texture);gl.uniform1i(loc,unit);}
    function render(dt,reduced){
      const s=settingsRef.current;
      ensureTargets();
      const [cols,rows]=state.grid;
      const seed=seedFor(s.variation+state.channel);
      const introClock=state.introAt<0?0:state.clock-state.introAt;
      const [reveal,warm,focus]=s.intro&&!reduced?introAt(introClock):[1,1,1];
      const previous=state.cells[state.flip];
      const next=state.cells[1-state.flip];
      const [glowA,glowB]=state.glows;
      if(!previous||!next||!glowA||!glowB)return;
      gl.useProgram(content.program);
      gl.uniform2f(content.uniforms.uGrid,cols,rows);
      gl.uniform1f(content.uniforms.uTime,state.time);
      gl.uniform1f(content.uniforms.uAmplitude,s.amplitude);
      gl.uniform1f(content.uniforms.uFrequency,s.frequency);
      gl.uniform1f(content.uniforms.uLevels,s.levels);
      gl.uniform1f(content.uniforms.uDecay,reduced?0:s.persistence**(dt*60));
      gl.uniform1f(content.uniforms.uReveal,reveal);
      gl.uniform1f(content.uniforms.uRise,reveal<1?dt/0.22:1);
      gl.uniform4f(content.uniforms.uSeed,seed[0],seed[1],seed[2],seed[3]);
      bindTexture(0,previous.texture,content.uniforms.uPrevious);
      draw(next,cols,rows);
      state.flip=1-state.flip;
      gl.useProgram(glowSource.program);
      gl.uniform2f(glowSource.uniforms.uSize,glowA.width,glowA.height);
      bindTexture(0,next.texture,glowSource.uniforms.uContent);
      draw(glowA,glowA.width,glowA.height);
      const sigma=Math.max(0.6,(glowA.height/48)*s.bloomRadius);
      gl.useProgram(blur.program);
      gl.uniform2f(blur.uniforms.uSize,glowA.width,glowA.height);
      gl.uniform1f(blur.uniforms.uSigma,sigma);
      gl.uniform2f(blur.uniforms.uDirection,1,0);
      bindTexture(0,glowA.texture,blur.uniforms.uSource);
      draw(glowB,glowB.width,glowB.height);
      gl.uniform2f(blur.uniforms.uDirection,0,1);
      bindTexture(0,glowB.texture,blur.uniforms.uSource);
      draw(glowA,glowA.width,glowA.height);
      let roll=0,tear=0,staticNoise=0,gain=1;
      if(state.flipAt>=0){
        const t=state.clock-state.flipAt;
        if(!state.flipped&&t>=0.22){state.flipped=true;state.channel+=1;}
        if(t>=FLIP_SECONDS){state.flipAt=-1;}
        else{const p=t/FLIP_SECONDS;roll=easeInOut(p);tear=Math.sin(Math.PI*clamp(t/0.5,0,1))*0.6;staticNoise=Math.sin(Math.PI*clamp(t/0.55,0,1))*0.75;gain=1-0.3*Math.sin(Math.PI*p);}
      }
      gl.useProgram(display.program);
      const u=display.uniforms;
      bindTexture(0,next.texture,u.uContent);
      bindTexture(1,glowA.texture,u.uGlow);
      gl.uniform2f(u.uGrid,cols,rows);
      gl.uniform2f(u.uResolution,state.width,state.height);
      gl.uniform1f(u.uPixel,state.pixel);
      gl.uniform1f(u.uTime,reduced?0:state.clock);
      gl.uniform3f(u.uColor,s.ink[0],s.ink[1],s.ink[2]);
      const paperColor=s.paper||[0.07,0.06,0.09];
      gl.uniform3f(u.uBackground,paperColor[0],paperColor[1],paperColor[2]);
      gl.uniform1f(u.uOpaque,s.paper?1:0);
      gl.uniform1f(u.uLight,s.lightMode?1:0);
      gl.uniform1f(u.uLines,s.lines);
      gl.uniform1f(u.uScanline,s.scanline);
      gl.uniform1f(u.uCurve,s.curve);
      gl.uniform1f(u.uCorners,s.corners);
      gl.uniform1i(u.uMaskType,s.mask);
      gl.uniform1f(u.uMask,s.maskStrength);
      gl.uniform1f(u.uBloom,s.bloom);
      gl.uniform1f(u.uBrightness,s.brightness);
      gl.uniform1f(u.uNoise,s.noise);
      gl.uniform1f(u.uFlicker,reduced?0:s.flicker);
      gl.uniform1f(u.uInterference,s.interference);
      gl.uniform1f(u.uVignette,s.vignette);
      gl.uniform1f(u.uShift,s.rgbShift);
      gl.uniform1f(u.uWarm,warm);
      gl.uniform1f(u.uFocus,focus);
      gl.uniform1f(u.uStatic,staticNoise);
      gl.uniform1f(u.uRoll,roll);
      gl.uniform1f(u.uTear,tear);
      gl.uniform1f(u.uGain,gain);
      gl.uniform4f(u.uMagnet,state.magnet[0],1-state.magnet[1],state.magnet[4]*s.mouseStrength*2,0.24);
      gl.uniform1f(u.uPurity,s.mask>0?1:0);
      draw(null,state.width,state.height);
    }
    function tick(now){
      state.raf=0;
      if(!state.visible||document.hidden||state.lost)return;
      const s=settingsRef.current;
      const interval=1000/s.fps;
      if(state.last&&now-state.last<interval-1){state.raf=requestAnimationFrame(tick);return;}
      const dt=state.last?Math.min((now-state.last)/1000,0.1):1/60;
      state.last=now;
      const reduced=prefersReduced();
      state.clock+=dt;
      if(state.introAt<0)state.introAt=state.clock;
      if(!s.paused&&!reduced)state.time+=dt*s.speed;
      const m=state.magnet;const omega=TAU/0.3;
      for(let i=0;i<2;i++){const accel=-omega*omega*(m[i]-state.pointer[i])-2*omega*m[2+i];m[2+i]+=accel*dt;m[i]+=m[2+i]*dt;}
      const goal=s.mouseReact&&!reduced?state.magnetGoal:0;
      m[4]+=(goal-m[4])*(1-Math.exp(-dt/0.18));
      const still=s.paused||reduced;
      const settling=Math.abs(m[4]-goal)>0.002||(m[4]>0.002&&(Math.abs(m[2])+Math.abs(m[3])>0.0005||Math.abs(m[0]-state.pointer[0])>0.0005));
      const transient=state.flipAt>=0||(s.intro&&!reduced&&state.clock-state.introAt<INTRO_SECONDS)||settling;
      if(state.seen!==s||transient||!still)state.quiet=0;else state.quiet+=1;
      state.seen=s;
      if(state.quiet>90)return;
      if(container.clientWidth<1||container.clientHeight<1)return;
      resize();
      render(dt,reduced);
      if(!reduced)state.raf=requestAnimationFrame(tick);
    }
    function wake(){
      if(state.raf||!state.visible||document.hidden||state.lost)return;
      state.last=0;
      state.raf=requestAnimationFrame(tick);
    }
    function local(e){const r=container.getBoundingClientRect();return {x:(e.clientX-r.left)/Math.max(r.width,1),y:(e.clientY-r.top)/Math.max(r.height,1),inside:e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom};}
    function onMove(e){const p=local(e);const wasInside=state.magnetGoal>0.5;if(p.inside){if(state.magnetGoal===0&&state.magnet[4]<0.02){state.magnet[0]=p.x;state.magnet[1]=p.y;state.magnet[2]=0;state.magnet[3]=0;}state.pointer=[p.x,p.y];}state.magnetGoal=p.inside?1:0;if(p.inside||wasInside)wake();}
    function onLeave(){state.magnetGoal=0;wake();}
    function onDown(e){const s=settingsRef.current;if(!s.changeOnClick||e.button!==0)return;if(e.target instanceof Element&&e.target.closest('a,button,input,textarea,select,label,[role="button"]'))return;const p=local(e);if(!p.inside)return;if(prefersReduced()){state.channel+=1;state.quiet=0;wake();return;}if(state.flipAt>=0)return;state.flipAt=state.clock;state.flipped=false;wake();}
    function onLost(e){e.preventDefault();state.lost=true;cancelAnimationFrame(state.raf);state.raf=0;container.classList.add('crt-fallback');canvas.remove();}
    const visibility=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{state.visible=entries.some(e=>e.isIntersecting);if(!state.visible){cancelAnimationFrame(state.raf);state.raf=0;state.last=0;return;}wake();}):null;
    visibility?.observe(container);
    if(!visibility)state.visible=true;
    const sizes=typeof ResizeObserver==='function'?new ResizeObserver(()=>{if(resize()){state.quiet=0;wake();}}):null;
    sizes?.observe(container);
    resize();
    const onVisibilityChange=()=>{if(document.hidden){cancelAnimationFrame(state.raf);state.raf=0;state.last=0;return;}wake();};
    const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
    const onMotionChange=()=>{state.quiet=0;wake();};
    const onThemeChange=()=>{
      const themeValues = readTheme();
      settingsRef.current = {
        ...settingsRef.current,
        ink: themeValues.ink,
        paper: themeValues.paper,
        lightMode: themeValues.lightMode,
        brightness: themeValues.brightness,
        bloom: themeValues.bloom,
        scanline: themeValues.scanline
      };
      state.seen=null;state.quiet=0;wake();
    };
    const themeObserver=new MutationObserver(onThemeChange);
    themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});

    // Also listen for system color-scheme changes when no explicit theme is set
    const systemScheme = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemSchemeChange = () => {
      if (!document.documentElement.dataset.theme) {
        onThemeChange();
      }
    };
    systemScheme.addEventListener?.('change', onSystemSchemeChange);
    if (!systemScheme.addEventListener) systemScheme.addListener?.(onSystemSchemeChange);

    document.addEventListener('visibilitychange',onVisibilityChange);
    motion.addEventListener?.('change',onMotionChange);
    if(!motion.addEventListener)motion.addListener?.(onMotionChange);
    window.addEventListener('pointermove',onMove,{passive:true});
    window.addEventListener('pointerdown',onDown);
    document.documentElement.addEventListener('pointerleave',onLeave);
    canvas.addEventListener('webglcontextlost',onLost);
    const cleanup=()=>{
      cancelAnimationFrame(state.raf);
      visibility?.disconnect();sizes?.disconnect();themeObserver.disconnect();
      document.removeEventListener('visibilitychange',onVisibilityChange);
      motion.removeEventListener?.('change',onMotionChange);
      if(!motion.removeEventListener)motion.removeListener?.(onMotionChange);
      systemScheme.removeEventListener?.('change',onSystemSchemeChange);
      if(!systemScheme.removeEventListener)systemScheme.removeListener?.(onSystemSchemeChange);
      window.removeEventListener('pointermove',onMove);
      window.removeEventListener('pointerdown',onDown);
      document.documentElement.removeEventListener('pointerleave',onLeave);
      canvas.removeEventListener('webglcontextlost',onLost);
      state.cells.forEach(t=>deleteTarget(gl,t));
      state.glows.forEach(t=>deleteTarget(gl,t));
      [content,glowSource,blur,display].forEach(i=>gl.deleteProgram(i.program));
      gl.deleteBuffer(buffer);gl.deleteVertexArray(vao);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.remove();container.classList.remove('crt-fallback');
    };
    if(prefersReduced()&&state.visible&&container.clientWidth>0&&container.clientHeight>0){resize();render(0,true);}
    else wake();
    return cleanup;
  }

  function mount(container){
    if(!container)return function(){};
    mounted.get(container)?.();
    let cleanup=null;
    let stopped=false;
    let sizeObserver=null;
    let removalObserver=null;
    const start=()=>{
      if(stopped||cleanup||!container.isConnected||container.clientWidth<1||container.clientHeight<1)return;
      cleanup=init(container);
      sizeObserver?.disconnect();
      sizeObserver=null;
    };
    const dispose=()=>{
      if(stopped)return;
      stopped=true;
      sizeObserver?.disconnect();
      removalObserver?.disconnect();
      window.removeEventListener('resize',start);
      window.removeEventListener('pagehide',dispose);
      cleanup?.();
      cleanup=null;
      if(mounted.get(container)===dispose)mounted.delete(container);
    };
    if(typeof ResizeObserver==='function'){
      sizeObserver=new ResizeObserver(start);
      sizeObserver.observe(container);
    }else window.addEventListener('resize',start);
    if(typeof MutationObserver==='function'){
      removalObserver=new MutationObserver(()=>{if(!container.isConnected)dispose();});
      removalObserver.observe(document.documentElement,{childList:true,subtree:true});
    }
    mounted.set(container,dispose);
    window.addEventListener('pagehide',dispose,{once:true});
    start();
    return dispose;
  }
  function boot(){document.querySelectorAll('.'+ROOT).forEach(mount);}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
  window.CRTWarp={init:mount,destroy:container=>mounted.get(container)?.()};
})();
