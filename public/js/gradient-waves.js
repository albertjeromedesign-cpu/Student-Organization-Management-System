(()=>{var Ge="gradient-waves-container",Ve="gradient-waves-canvas",D=4,pe=3.2,Xe=2.8,ve=8,Ye=2.6,ye=30,ge={low:56,medium:84,high:120},Ue=`#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`,Ze=`#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform float uTime;
uniform float uClock;
uniform float uAmplitude;
uniform float uWaveScale;
uniform float uWaveRatio;
uniform float uSwell;
uniform float uTurbulence;
uniform float uHeight;
uniform float uTilt;
uniform float uZoom;
uniform vec2 uLook;
uniform float uFogDepth;
uniform float uBrightness;
uniform float uOpacity;
uniform float uGrain;
uniform vec3 uHorizon;
uniform vec3 uWave;
uniform vec3 uCrest;
uniform vec3 uBackground;
uniform float uOpaque;
uniform float uLight;
uniform vec3 uSun;
uniform float uRelief;
uniform float uSheen;
uniform float uSteps;
uniform float uStride;
uniform vec3 uIntro;
uniform vec3 uSwells[${D}];
uniform float uSwellWidth;
out vec4 outColor;

const float FAR = 4000.0;

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 surface(vec2 xy) {
  vec2 freq = vec2(uWaveScale / 7.0, (uWaveScale * uWaveRatio) / 3.0);
  vec4 tc = vec4(uTime / 0.130, uTime / 0.810, uTime / 0.200, uTime / 0.710);
  float a = xy.x + tc.x;
  float swellPhase = (xy.y + a) / 20.0 + tc.y;
  float bend = uSwell * cos(swellPhase) / 20.0;
  float mx = a + uSwell * sin(swellPhase);
  float crossPhase = xy.x / 23.0 + tc.w;
  float my = xy.y - tc.z + uTurbulence * cos(crossPhase);
  float twist = -uTurbulence * sin(crossPhase) / 23.0;
  float cx = cos(mx * freq.x);
  float cy = cos(my * freq.y);
  float rise = 1.0;
  if (uIntro.z > 0.0) rise = mix(1.0, smoothstep(uIntro.y * 0.45, uIntro.y * 1.6, xy.x), uIntro.z);
  float amp = uAmplitude * rise;
  float h = (sin(mx * freq.x) + sin(my * freq.y)) * amp + uHeight;
  float dx = amp * (freq.x * cx * (1.0 + bend) + freq.y * cy * twist);
  float dy = amp * (freq.x * cx * bend + freq.y * cy);
  for (int k = 0; k < ${D}; k++) {
    vec3 sw = uSwells[k];
    if (sw.z <= 0.0) continue;
    float u = (xy.x - sw.x) / uSwellWidth;
    float v = (xy.y - sw.y) / (uSwellWidth * 3.5);
    float bump = sw.z * exp(-u * u - v * v);
    h += bump;
    dx += bump * (-2.0 * u / uSwellWidth);
    dy += bump * (-2.0 * v / (uSwellWidth * 3.5));
  }
  return vec3(h, dx, dy);
}

float march(vec3 origin, vec3 dir) {
  float dist = 0.0;
  for (int i = 0; i < 128; i++) {
    if (float(i) >= uSteps) break;
    float gap = origin.z + dist * dir.z - surface(origin.xy + dist * dir.xy).x;
    if (abs(gap) < 0.002 * dist + 0.01) break;
    dist += uStride * gap;
    if (!(abs(dist) < FAR)) return FAR;
  }
  return dist;
}

void main() {
  float c;
  float s;
  float vfov = (3.14159 / 2.3) / max(uZoom, 0.05);
  vec3 cam = vec3(0.0, 0.0, ${ye.toFixed(1)});
  vec2 uv = gl_FragCoord.xy / uResolution - 0.5;
  uv.x *= uResolution.x / uResolution.y;
  uv.y *= -1.0;

  vec3 dir = vec3(0.0, 0.0, -1.0);
  float ulen = length(uv);
  float xrot = vfov * ulen;
  c = cos(xrot);
  s = sin(xrot);
  dir = mat3(1.0, 0.0, 0.0, 0.0, c, -s, 0.0, s, c) * dir;
  vec2 nuv = ulen > 1e-5 ? uv / ulen : vec2(1.0, 0.0);
  dir = mat3(nuv.x, -nuv.y, 0.0, nuv.y, nuv.x, 0.0, 0.0, 0.0, 1.0) * dir;
  c = cos(uTilt + uLook.y);
  s = sin(uTilt + uLook.y);
  dir = mat3(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c) * dir;
  c = cos(uLook.x);
  s = sin(uLook.x);
  dir = mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0) * dir;

  float dist = march(cam, dir);
  vec3 pos = cam + dist * dir;
  vec3 field = surface(pos.xy);
  vec3 view = -dir;

  float crest = clamp((field.x - uHeight) / max(2.0 * uAmplitude, 0.001) * 0.5 + 0.5, 0.0, 1.0);
  vec3 body = mix(uWave, uCrest, smoothstep(0.45, 1.0, crest) * 0.5);
  vec3 normal = normalize(vec3(-field.yz * (1.0 + 1.5 * uRelief), 1.0));
  float diffuse = clamp(dot(normal, uSun) * 0.5 + 0.5, 0.0, 1.0);
  float lightness = mix(1.0, diffuse * diffuse * (3.0 - 2.0 * diffuse), uRelief);
  float sheen = pow(clamp(dot(normal, normalize(uSun + view)), 0.0, 1.0), 14.0) * uSheen * (0.4 + 0.6 * uRelief);
  float rim = pow(1.0 - clamp(dot(normal, view), 0.0, 1.0), 3.0);

  vec3 col;
  float alpha;
  float haze = 1.0 - exp(-dist / (uFogDepth * 5.0));
  float fade = 1.0 - smoothstep(0.35, 1.0, haze);
  if (uLight < 0.5) {
    vec3 lit = mix(uHorizon * 0.18, body, lightness) + uCrest * sheen;
    lit = mix(lit, uHorizon, rim * 0.15 * uRelief);
    col = mix(lit, uHorizon, smoothstep(0.0, 1.0, haze)) * 0.85 * uBrightness;
    alpha = fade;
  } else {
    vec3 hue = mix(uHorizon, body, 0.35 + 0.65 * lightness);
    float density = mix(0.16, 0.9, 1.0 - lightness);
    density *= 1.0 - clamp(sheen, 0.0, 1.0) * 0.85;
    density *= 1.0 - 0.5 * smoothstep(0.0, 1.0, haze);
    col = hue;
    alpha = fade * clamp(density * uBrightness, 0.0, 1.0);
  }

  float reveal = uIntro.x;
  col = clamp(col, 0.0, 1.0);
  float grain = (hash(gl_FragCoord.xy + fract(uClock) * 64.0) - 0.5) * uGrain;
  alpha = clamp(alpha * (1.0 + grain), 0.0, 1.0) * reveal * uOpacity;
  if (uOpaque > 0.5) {
    outColor = vec4(mix(uBackground, col, alpha), 1.0);
  } else {
    outColor = vec4(col * alpha, alpha);
  }
}`,E=(n,u,c)=>Math.min(c,Math.max(u,n)),$e=n=>n<.5?2*n*n:1-Math.pow(-2*n+2,2)/2,C=null,q=new WeakMap,_=(n,u)=>{if(n==="transparent")return null;if(typeof document>"u"||(C||(C=document.createElement("canvas").getContext("2d")),!C))return u;C.fillStyle="#000000",C.fillStyle=n;let c=C.fillStyle;if(c.startsWith("#")){let m=parseInt(c.slice(1),16);return[(m>>16&255)/255,(m>>8&255)/255,(m&255)/255]}let a=/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(c);return a?a[4]!==void 0&&Number(a[4])===0?null:[Number(a[1])/255,Number(a[2])/255,Number(a[3])/255]:u},xe=(n,u,c)=>{let a=n.createShader(u);return a?(n.shaderSource(a,c),n.compileShader(a),n.getShaderParameter(a,n.COMPILE_STATUS)?a:(console.error(n.getShaderInfoLog(a)),n.deleteShader(a),null)):null},Ke=(n,u,c,a)=>{let m=(n[0]-.5)*u,p=n[1]-.5,N=Math.PI/2.3/Math.max(c.zoom,.05),v=Math.hypot(m,p),F=N*v,s=[0,-Math.sin(F),-Math.cos(F)],W=v>1e-5?m/v:1,T=v>1e-5?p/v:0;s=[W*s[0]+T*s[1],-T*s[0]+W*s[1],s[2]];let z=c.tilt+a[1],I=Math.cos(z),P=Math.sin(z);s=[I*s[0]-P*s[2],s[1],P*s[0]+I*s[2]];let B=Math.cos(a[0]),H=Math.sin(a[0]);return s=[B*s[0]-H*s[1],H*s[0]+B*s[1],s[2]],s},Qe=(n,u,c,a)=>{let m=Ke(n,u,c,a);if(m[2]>-.02)return null;let p=(ye-c.height)/-m[2];return[m[0]*p,m[1]*p]},we=()=>typeof window<"u"&&(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches??!1);function j(n,u={}){if(!n)return()=>{};q.get(n)?.();let{horizonColor:c="#5227FF",waveColor:a="#FF9FFC",crestColor:m="#FFFFFF",backgroundColor:p="transparent",lightMode:N=!1,speed:v=.4,amplitude:F=2.5,waveScale:s=.6,waveRatio:W=.9,swell:T=35,turbulence:z=20,tilt:I=64,zoom:P=1,height:B=5.5,fogDepth:H=15,relief:be=1,lightAngle:Me=120,sheen:Ae=0,brightness:Re=1,opacity:ke=1,grain:G=.2,quality:Ee="medium",intro:Ce=!0,mouseInteraction:Le=!0,parallaxStrength:Fe=.5,mouseStrength:We=.6,swellOnClick:Te=!0,paused:ze=!1,dpr:Ie=2,className:Pe=""}=u,Be=_(c,[.32,.15,1])??[.32,.15,1],He=_(a,[1,.62,.99])??[1,.62,.99],Oe=_(m,[1,1,1])??[1,1,1],qe=_(p,null),w={current:{horizon:Be,wave:He,crest:Oe,paper:qe,lightMode:N,speed:v,amplitude:Math.max(0,F),waveScale:Math.max(.01,s),waveRatio:Math.max(.01,W),swell:T,turbulence:z,tilt:E(I,10,85)*Math.PI/180,zoom:Math.max(.05,P),height:B,fogDepth:Math.max(.5,H),relief:E(be,0,1),lightAngle:Me*Math.PI/180,sheen:Math.max(0,Ae),brightness:Math.max(0,Re),opacity:E(ke,0,1),grain:typeof G=="number"?Math.max(0,G):G?.05:0,steps:ge[Ee]??ge.medium,intro:Ce,mouseInteraction:Le,parallaxStrength:Math.max(0,Fe),mouseStrength:E(We,0,1),swellOnClick:Te,paused:ze,dpr:Math.max(.5,Ie)}},J={current:null};n.classList.add(Ge,...Pe.split(/\s+/).filter(Boolean));let _e=(g=>{if(!g)return()=>{};let h=document.createElement("canvas");h.className=Ve,g.appendChild(h);let o=h.getContext("webgl2",{alpha:!0,antialias:!1,depth:!1,stencil:!1,premultipliedAlpha:!0,powerPreference:"high-performance"});if(!o)return h.remove(),()=>{};let X=xe(o,o.VERTEX_SHADER,Ue),Y=xe(o,o.FRAGMENT_SHADER,Ze),d=o.createProgram();if(!X||!Y||!d)return h.remove(),()=>{};if(o.attachShader(d,X),o.attachShader(d,Y),o.bindAttribLocation(d,0,"aPosition"),o.linkProgram(d),o.deleteShader(X),o.deleteShader(Y),!o.getProgramParameter(d,o.LINK_STATUS))return o.deleteProgram(d),h.remove(),()=>{};let De=["uResolution","uTime","uClock","uAmplitude","uWaveScale","uWaveRatio","uSwell","uTurbulence","uHeight","uTilt","uZoom","uLook","uFogDepth","uBrightness","uOpacity","uGrain","uHorizon","uWave","uCrest","uBackground","uOpaque","uLight","uSun","uRelief","uSheen","uSteps","uStride","uIntro","uSwells","uSwellWidth"],i={};De.forEach(r=>{i[r]=o.getUniformLocation(d,r)});let te=o.createVertexArray();o.bindVertexArray(te);let oe=o.createBuffer();o.bindBuffer(o.ARRAY_BUFFER,oe),o.bufferData(o.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),o.STATIC_DRAW),o.enableVertexAttribArray(0),o.vertexAttribPointer(0,2,o.FLOAT,!1,0,0),o.useProgram(d);let U=new Float32Array(D*3),e={width:1,height:1,cssWidth:0,cssHeight:0,pixelRatio:0,time:0,clock:0,last:0,raf:0,visible:!1,introAt:-1,pointer:[.5,.5],inside:!1,look:[0,0],steer:[0,0],swells:[],quiet:0,seen:null},ne=()=>{if(e.cssWidth<1||e.cssHeight<1)return!1;let r=w.current,t=Math.min(window.devicePixelRatio||1,r.dpr),l=Math.max(1,Math.round(e.cssWidth*t)),f=Math.max(1,Math.round(e.cssHeight*t));return(l!==e.width||f!==e.height||t!==e.pixelRatio)&&(e.quiet=0,e.width=l,e.height=f,e.pixelRatio=t,h.width=l,h.height=f),!0},ie=()=>{let r=g.clientWidth,t=g.clientHeight,l=Math.min(window.devicePixelRatio||1,w.current.dpr);r===e.cssWidth&&t===e.cssHeight&&l===e.pixelRatio||(e.cssWidth=r,e.cssHeight=t,ne()&&x())},re=(r,t)=>!r.intro||t||e.introAt<0?1:E((e.clock-e.introAt)/Ye,0,1),Ne=r=>{let t=w.current;o.viewport(0,0,e.width,e.height),o.uniform2f(i.uResolution,e.width,e.height),o.uniform1f(i.uTime,e.time),o.uniform1f(i.uClock,e.clock),o.uniform1f(i.uAmplitude,t.amplitude),o.uniform1f(i.uWaveScale,t.waveScale),o.uniform1f(i.uWaveRatio,t.waveRatio),o.uniform1f(i.uSwell,t.swell),o.uniform1f(i.uTurbulence,t.turbulence),o.uniform1f(i.uHeight,t.height),o.uniform1f(i.uTilt,t.tilt),o.uniform1f(i.uZoom,t.zoom),o.uniform2f(i.uLook,e.look[0],e.look[1]),o.uniform1f(i.uFogDepth,t.fogDepth),o.uniform1f(i.uBrightness,t.brightness),o.uniform1f(i.uOpacity,t.opacity),o.uniform1f(i.uGrain,t.grain),o.uniform3fv(i.uHorizon,t.horizon),o.uniform3fv(i.uWave,t.wave),o.uniform3fv(i.uCrest,t.crest);let l=t.paper??[0,0,0];o.uniform3f(i.uBackground,l[0],l[1],l[2]),o.uniform1f(i.uOpaque,t.paper?1:0),o.uniform1f(i.uLight,t.lightMode?1:0);let f=.52,y=t.lightAngle+e.steer[0]*t.mouseStrength*2,S=f-e.steer[1]*t.mouseStrength*.7;o.uniform3f(i.uSun,Math.cos(S)*Math.cos(y),Math.cos(S)*Math.sin(y),Math.sin(S)),o.uniform1f(i.uRelief,t.relief),o.uniform1f(i.uSheen,t.sheen),o.uniform1f(i.uSteps,t.steps);let O=t.amplitude*(t.waveScale/7*(1+Math.abs(t.swell)/20)+t.waveScale*t.waveRatio/3*(1+Math.abs(t.turbulence)/23)),b=re(t,r),M=Math.min(1,b/.22),Z=160*Math.pow(3/160,$e(Math.max(0,(b-.1)/.9))),A=E((b-.75)/.25,0,1);o.uniform3f(i.uIntro,M*M*(3-2*M),Z,1-A*A*(3-2*A)),U.fill(0);let R=0;e.swells.forEach((k,$)=>{let L=e.clock-k.at,K=L/pe,Q=(1-Math.exp(-L/.25))*Math.pow(1-K,1.6),he=t.amplitude*Xe*Q;U.set([k.x-L*12,k.y,he],$*3),R=Math.max(R,he)}),o.uniform3fv(i.uSwells,U),o.uniform1f(i.uSwellWidth,ve),o.uniform1f(i.uStride,.9/Math.max(1,(O+R*.86/ve)/1.5)),o.clearColor(0,0,0,0),o.clear(o.COLOR_BUFFER_BIT),o.drawArrays(o.TRIANGLES,0,3)},ae=r=>{if(e.raf=0,!e.visible||document.hidden)return;let t=w.current,l=e.last?Math.min((r-e.last)/1e3,.1):0;e.last=r;let f=we();e.clock+=l,e.introAt<0&&(e.introAt=e.clock),!t.paused&&!f&&(e.time+=l*t.speed);let y=t.mouseInteraction&&e.inside&&!f,S=y?e.pointer:[.5,.5],O=1-Math.exp(-l/.45),b=(S[0]-.5)*t.parallaxStrength*.35,M=(S[1]-.5)*t.parallaxStrength*.18;e.look[0]+=(b-e.look[0])*O,e.look[1]+=(M-e.look[1])*O;let Z=Math.abs(b-e.look[0])+Math.abs(M-e.look[1])>2e-4,A=1-Math.exp(-l/.6),R=y?e.pointer[0]-.5:0,k=y?.5-e.pointer[1]:0;e.steer[0]+=(R-e.steer[0])*A,e.steer[1]+=(k-e.steer[1])*A;let $=Math.abs(R-e.steer[0])+Math.abs(k-e.steer[1])>5e-4;e.swells=e.swells.filter(Q=>e.clock-Q.at<pe);let L=t.paused||f,K=Z||$||e.swells.length>0||re(t,f)<1;e.seen!==t||K||!L?e.quiet=0:e.quiet+=1,e.seen=t,!(e.quiet>3)&&ne()&&(Ne(f),e.raf=requestAnimationFrame(ae))},x=()=>{e.raf||!e.visible||document.hidden||(e.last=0,e.raf=requestAnimationFrame(ae))};J.current=x;let se=r=>{let t=g.getBoundingClientRect();return{x:(r.clientX-t.left)/Math.max(t.width,1),y:(r.clientY-t.top)/Math.max(t.height,1),inside:r.clientX>=t.left&&r.clientX<=t.right&&r.clientY>=t.top&&r.clientY<=t.bottom}},ue=r=>{let t=se(r),l=e.inside;e.inside=t.inside,t.inside&&(e.pointer=[t.x,t.y]),(t.inside||l)&&w.current.mouseInteraction&&x()},le=()=>{e.inside=!1,x()},ce=r=>{let t=w.current;if(!t.swellOnClick||r.button!==0||we()||r.target instanceof Element&&r.target.closest('a, button, input, textarea, select, label, [role="button"]'))return;let l=se(r);if(!l.inside)return;let f=Qe([l.x,l.y],e.width/Math.max(e.height,1),t,e.look);f&&(e.swells.push({x:f[0],y:f[1],at:e.clock}),e.swells.length>D&&e.swells.shift(),x())},fe=new IntersectionObserver(r=>{if(e.visible=r.some(t=>t.isIntersecting),!e.visible){cancelAnimationFrame(e.raf),e.raf=0,e.last=0;return}x()});fe.observe(g);let me=new ResizeObserver(ie);me.observe(g),ie();let de=()=>{if(document.hidden){cancelAnimationFrame(e.raf),e.raf=0,e.last=0;return}x()};return document.addEventListener("visibilitychange",de),window.addEventListener("pointermove",ue,{passive:!0}),window.addEventListener("pointerdown",ce),document.documentElement.addEventListener("pointerleave",le),()=>{cancelAnimationFrame(e.raf),J.current=null,document.removeEventListener("visibilitychange",de),fe.disconnect(),me.disconnect(),window.removeEventListener("pointermove",ue),window.removeEventListener("pointerdown",ce),document.documentElement.removeEventListener("pointerleave",le),o.deleteProgram(d),o.deleteBuffer(oe),o.deleteVertexArray(te),o.getExtension("WEBGL_lose_context")?.loseContext(),h.remove()}})(n),ee=!1,V=()=>{ee||(ee=!0,_e(),q.get(n)===V&&q.delete(n))};return q.set(n,V),V}var Se=document.getElementById("gradientwaves-root");if(Se){let n=window.matchMedia("(max-width: 760px)"),u=null,c=()=>{if(n.matches){u?.(),u=null;return}u||(u=j(Se,{horizonColor:"#1B3157",waveColor:"#427CE0",crestColor:"#BBD5FF",backgroundColor:"transparent",lightMode:!1,speed:.24,amplitude:2.2,brightness:.95,opacity:.78,grain:.04,dpr:1.5}))},a=()=>{n.removeEventListener("change",c),u?.(),u=null};c(),n.addEventListener("change",c),window.addEventListener("pagehide",a,{once:!0})}})();
