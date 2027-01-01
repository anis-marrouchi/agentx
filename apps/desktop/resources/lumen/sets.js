// The settings behind the words: photographs and museum pieces, when the data folder has them (bg/, none is shipped with the app), chosen by what is being said. A talk never shows the same picture twice in a row; the first one depends on the talk.
const SW=1920,SH=1080,grad=(x,stops,a,b,c,d,e,f)=>{const q=f==null?x.createLinearGradient(a,b,c,d):x.createRadialGradient(a,b,c,d,e,f);for(const [o,k] of stops)q.addColorStop(o,k);return q};
const IMG={},pics=(name,n)=>Array.from({length:n},(_,i)=>{const im=new Image();im.src=`/bg/${name}-${i}.jpg`;return im});let SEED=0;
// shade = the light left on the picture, tone = the colour of the shadow, so letters always win
const photo=(name,n,ink,key,tone,shade)=>{IMG[name]=pics(name,n);const cache=new Map();return{ink,key,draw(c,t,cx,cy,a){if(a?.dua&&hallDraw(c,t,cx,cy,name))return;const k=(SEED+(a?.n||0))%n,im=IMG[name][k];if(!im.complete||!im.naturalWidth){c.fillStyle=tone;c.fillRect(0,0,SW,SH);return}
 const id=a?.dua?'d'+k:k;if(a?.dua&&window.duaBehind)duaBehind(im);let s=cache.get(id);if(!s){s=document.createElement('canvas');s.width=2160;s.height=1215;const x=s.getContext('2d');if(a?.dua){let b=im;for(const v of [2,4,8,5,3,1.8]){const d=document.createElement('canvas');d.width=2160/v;d.height=1215/v;d.getContext('2d').drawImage(b,0,0,d.width,d.height);b=d}x.imageSmoothingQuality='high';x.drawImage(b,0,0,2160,1215)}else x.drawImage(im,0,0,2160,1215);x.globalCompositeOperation='multiply';x.fillStyle=shade;x.fillRect(0,0,2160,1215);x.globalCompositeOperation='source-over';x.fillStyle=grad(x,[[0,tone+'70'],[.55,tone+'48'],[1,tone+'d0']],1080,600,80,1080,600,1250);x.fillRect(0,0,2160,1215);cache.set(id,s)}
 const v=Math.max(0,t-(a?.at>0?a.at:0)),z=1+.10*(1-Math.exp(-v/40)),w=2160*z,h=1215*z;c.drawImage(s,(SW-w)/2-cx,(SH-h)/2-cy*.55,w,h)}}};
const SETS={lamp:photo('lamp',3,'#f6ead2','#f0b95a','#140d08','#a08468'),paper:photo('paper',3,'#f7ecd6','#f2c36b','#170b07','#94806c'),night:photo('night',2,'#f1ecdc','#f0cf83','#050814','#98a0b8'),dawn:photo('dawn',3,'#fff6e4','#ffd68a','#1a1014','#b8a49c'),water:photo('water',3,'#eefaf6','#ffe3a1','#04141c','#8ca0a8'),garden:photo('garden',4,'#fbf5e2','#ffd36e','#06131a','#76848c'),dust:photo('dust',1,'#f0e4d2','#f0a070','#2a1c12','#f0dcc4')};
const flatSet=(bg,ink,key)=>({ink,key,draw(c){c.fillStyle=bg;c.fillRect(0,0,SW,SH)}}),PLAIN={light:flatSet('#fafaf9','#2c4ba0','#2c4ba0'),blue:flatSet('#2c4ba0','#fafaf9','#fafaf9'),dark:flatSet('#141d3f','#fafaf9','#fafaf9')},glow=(base,ink,key,A,B,C)=>({ink,key,draw(c,t,cx,cy){c.fillStyle=base;c.fillRect(0,0,SW,SH);c.save();c.globalCompositeOperation='lighter';for(const [x,y,r,h,v] of [[420,260,900,A,.11],[1500,860,980,B,.08],[1250,180,700,C,.13]]){const X=x+160*Math.sin(t*v)-cx*2,Y=y+110*Math.cos(t*v*1.3)-cy*2;c.fillStyle=grad(c,[[0,h+'5c'],[.5,h+'22'],[1,h+'00']],X,Y,0,X,Y,r);c.fillRect(0,0,SW,SH)}c.restore()}}),LAT={paper:'light',garden:'forest',lamp:'gold',water:'ocean',night:'dark',dust:'berry'};
// The moving colours: base, letters, key word, three lights. split.mjs picks one by the feeling of the sentence; Arabic uses the same ones.
for(const [n,...c] of [['aurora','#070a14','#eef4ff','#8be9ff','#1f66e5','#5b45d6','#0fa3c7'],['sunset','#1a0a10','#fff3ea','#ffb27a','#e5533d','#b0307a','#f08a24'],['forest','#04130f','#effbf3','#9df2b0','#12805c','#1c6b8c','#5fae3a'],['berry','#140818','#fdf0fb','#ff9de0','#a12fb8','#5a3ae0','#d63a7c'],['gold','#141006','#fff8e6','#ffd666','#a8741a','#8a4a1c','#d9a520'],['ocean','#03121a','#eafaff','#7df0e0','#0a7f9c','#1d54b8','#14b39a']]){SETS[n]=PLAIN[n]=glow(...c);LAT[n]=n}LAT.dawn='sunset';
// Real gold: a deep warm shadow, folds of rich and pale metal, and a slow sheen that crosses it. Dark enough behind the words to read them.
SETS.gold=PLAIN.gold={ink:'#fffaf0',key:'#ffdf80',draw(c,t,cx,cy){c.fillStyle='#120a02';c.fillRect(0,0,SW,SH);c.save();const w=.5+.5*Math.sin(t*.12),x=-cx*2,y=-cy*2,l=c.createLinearGradient(x,y,x+SW,y+SH);for(const [p,h] of [[0,'#e9bd55'],[.1,'#fff0b8'],[.17,'#c98f22'],[.34,'#4a2c06'],[.5,'#241403'],[.66,'#4a2c06'],[.83,'#b67b18'],[.91,'#ffe9a3'],[1,'#c98f22']])l.addColorStop(p,h);c.globalAlpha=.8;c.fillStyle=l;c.fillRect(0,0,SW,SH);c.globalAlpha=1;c.globalCompositeOperation='lighter';const X=-400+(SW+800)*w,s=c.createLinearGradient(X-320,0,X+320,240);s.addColorStop(0,'#ffe9a300');s.addColorStop(.5,'#ffe9a33c');s.addColorStop(1,'#ffe9a300');c.fillStyle=s;c.fillRect(0,0,SW,SH);c.globalCompositeOperation='source-over';c.fillStyle=grad(c,[[0,'#120a02c8'],[.6,'#120a0290'],[1,'#120a0200']],SW/2,SH/2,0,SW/2,SH/2,950);c.fillRect(0,0,SW,SH);c.restore()}};
// The chalkboard: a green-black board with old wiped chalk on it. FLECK: flecks of the board's own colour laid over the words, so they look like chalk.
const BOARD_C='#1d2b27',CHALK='Chalkboard SE',FLECK=(()=>{const c=document.createElement('canvas');c.width=c.height=512;const x=c.getContext('2d');x.fillStyle=BOARD_C;let n=7;const r=()=>(n=n*16807%2147483647)/2147483647;for(let i=0;i<15000;i++){x.globalAlpha=.25+.6*r();x.fillRect(r()*512,r()*512,1+2.2*r(),1+1.6*r())}return c})();
const boardPic=(()=>{const c=document.createElement('canvas');c.width=SW;c.height=SH;const x=c.getContext('2d');x.fillStyle=BOARD_C;x.fillRect(0,0,SW,SH);let n=11;const r=()=>(n=n*16807%2147483647)/2147483647;x.lineCap='round';x.strokeStyle='#fff';for(let i=0;i<46;i++){x.globalAlpha=.008+.012*r();x.lineWidth=50+110*r();const X=r()*SW,Y=r()*SH;x.beginPath();x.moveTo(X,Y);x.quadraticCurveTo(X+260*r(),Y-150*r(),X+520*r(),Y+90*r());x.stroke()}x.globalAlpha=1;x.fillStyle=grad(x,[[0,'#00000000'],[1,'#00000070']],SW/2,SH/2,420,SW/2,SH/2,1200);x.fillRect(0,0,SW,SH);return c})();
SETS.chalk=PLAIN.chalk={ink:'#f3f1e7',key:'#ffe07a',draw(c){c.drawImage(boardPic,0,0,SW,SH)}};LAT.chalk='chalk';
// Mecca at night: real footage, the Kaaba on the left and people circling it, nothing drawn or generated (World of Travel, Ramadan 2016, CC BY 3.0, Wikimedia Commons). The words stand on the right (side: how far, small: how much smaller), never over the Kaaba.
SETS.mecca=PLAIN.mecca=(()=>{let v,room,rest;const film=()=>{if(!v){v=document.createElement('video');v.muted=v.loop=v.playsInline=true;v.preload='auto';v.src='/media/rplmecca001-1.mp4';v.onloadeddata=()=>{dirty=true}}return v};return{ink:'#f6ecd6',key:'#f0cf83',side:482,small:.5,draw(c,t,cx,cy,a){const f=film();if(f.paused)f.play().catch(e=>console.error('the Mecca film did not start: '+e.message));clearTimeout(rest);rest=setTimeout(()=>f.pause(),600);c.fillStyle='#07080c';c.fillRect(0,0,SW,SH);if(f.readyState<2)return;c.drawImage(f,0,0,SW,SH);
 if(a?.dua&&window.duaBehind){if(!room){room=document.createElement('canvas');room.width=96;room.height=54;room.getContext('2d').drawImage(f,0,0,96,54)}duaBehind(room)}
 c.fillStyle='#05070c3a';c.fillRect(0,0,SW,SH);c.fillStyle=grad(c,[[0,'#05070c00'],[.42,'#05070c00'],[.62,'#05070cb8'],[1,'#05070cd8']],0,0,SW,0);c.fillRect(0,0,SW,SH)}}})();LAT.mecca='mecca';
// Black silk with a woven gold band: the colours of the Kaaba's cover, as cloth that breathes slowly. No picture, no writing on it.
const SILK_FS=`#version 300 es
precision highp float; uniform float t; in vec2 p; out vec4 o;
float hash(vec2 a){ a = fract(a * vec2(123.34, 456.21)); a += dot(a, a + 45.32); return fract(a.x * a.y); }
float soft(vec2 a){ vec2 i = floor(a), f = fract(a); f = f * f * f * (f * (f * 6. - 15.) + 10.); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
// cloth hanging from above: long folds, narrow at the top, that lean and open towards the hem
float cloth(vec2 q){
  float s = t * .05, x = q.x * (1.15 - .16 * q.y) + .22 * sin(q.y * 1.3 + s * 2.) + .5 * (soft(vec2(q.x * .8 + s, q.y * .5 - s)) - .5);
  float a = soft(vec2(x * 2.3 + 4., q.y * .22 + s)), b = soft(vec2(x * 5.1 + 9., q.y * .35 - s * 1.4));
  return .62 * a * a + .17 * b + .03 * soft(vec2(x * 13., q.y * .9 + s));
}
void main(){
  vec2 q = (p - .5) * vec2(3.5556, 2.); float e = .006, h = cloth(q);
  vec3 N = normalize(vec3((h - cloth(q + vec2(e, 0))) / e, (h - cloth(q + vec2(0, e))) / e, .85));
  vec2 th = vec2(q.x + h * .35, q.y + h * .22) * 210.;
  float weave = .5 + .5 * sin(th.x + th.y) * sin(th.x - th.y);
  vec3 L = normalize(vec3(-.75, .55, .62)), L2 = normalize(vec3(.9, .1, .35)), V = vec3(0, 0, 1);
  float d = max(dot(N, L), 0.), s = pow(max(dot(N, normalize(L + V)), 0.), 26.), s2 = pow(max(dot(N, normalize(L2 + V)), 0.), 14.);
  vec3 c = vec3(.0035, .0032, .0038) + vec3(.011, .0098, .0092) * d + vec3(1., .88, .70) * .062 * s * (.6 + .4 * weave) + vec3(.55, .62, .80) * .012 * s2;
  // the band goes over the folds with the cloth
  float y = q.y + .84 + (h - .3) * .16, band = smoothstep(.108, .104, abs(y)), line = smoothstep(.006, .003, abs(abs(y) - .135));
  float cell = .5 + .5 * sin((q.x + h * .35) * 95. + 3.14 * step(0., sin(y * 95.))) * sin(y * 95.);
  float gold = max(band * (.35 + .65 * cell), line);
  c = mix(c, vec3(.62, .39, .11) * (.05 + .42 * d) + vec3(1., .80, .42) * (.55 * s + .05 * s2) * (.5 + .5 * weave), gold * .9);
  c *= mix(1., .34, smoothstep(.5, 1.9, length(q * vec2(.85, 1.))));
  c = pow(c, vec3(1. / 2.2)) + (hash(gl_FragCoord.xy + fract(t)) - .5) * .012; o = vec4(c, 1);
}`;
// what the gold letters reflect: warm lamps over pale marble, as in the courtyard
SETS.silk=PLAIN.silk=(()=>{let G;const room=Object.assign(document.createElement('canvas'),{width:96,height:54}),rx=room.getContext('2d');rx.fillStyle=grad(rx,[[0,'#f3d9a4'],[.4,'#d9b678'],[.62,'#6b4a22'],[1,'#c9c0ae']],0,0,0,54);rx.fillRect(0,0,96,54);return{ink:'#f6ecd6',key:'#f0cf83',small:.86,draw(c,t,cx,cy,a){if(G===undefined){const cv=Object.assign(document.createElement('canvas'),{width:1280,height:720}),gl=cv.getContext('webgl2',{preserveDrawingBuffer:true});G=gl?{cv,gl,u:duaProgram(gl,SILK_FS,'silk',['t'])}:null}
 if(!G||G.gl.isContextLost()){G=undefined;c.fillStyle='#0b0a0b';c.fillRect(0,0,SW,SH);return}
 if(G.t===undefined||Math.abs(t-G.t)>.045){G.gl.uniform1f(G.u.t,t);G.gl.viewport(0,0,1280,720);G.gl.drawArrays(G.gl.TRIANGLE_STRIP,0,4);G.t=t}if(a?.dua&&window.duaBehind)duaBehind(room);c.drawImage(G.cv,0,0,SW,SH)}}})();LAT.silk='silk';
// An empty page of indigo parchment, grown from the bare margins of the Blue Qur'an folio (Tunisia, 9th to 10th century; Met 2004.88, CC0). It lies still; the light falls from the upper left.
const pageShade=(()=>{let c;return()=>{if(c)return c;c=Object.assign(document.createElement('canvas'),{width:480,height:270});const x=c.getContext('2d');x.fillStyle=grad(x,[[0,'#fff6e6'],[.42,'#b4b4bc'],[1,'#23273a']],230,120,10,240,135,300);x.fillRect(0,0,480,270);return c}})();
function ground(c,t,im,s){const z=.9*(s.z*.86)**.75,w=3400,h=1912,R=1110/z,m=(n,k)=>((n%k)+k)%k;c.save();c.translate(SW/2,SH/2);c.scale(z,z);c.rotate(-s.r);c.translate(-s.X,-s.Y);c.imageSmoothingQuality='medium';
 for(let j=Math.round((s.Y-R*.62)/h);(j-.5)*h<s.Y+R*.62;j++)for(let i=Math.round((s.X-R)/w);(i-.5)*w<s.X+R;i++){c.save();c.translate(i*w,j*h);c.scale(m(i,2)?-1:1,m(j,2)?-1:1);c.drawImage(im,-w/2-1,-h/2-1,w+2,h+2);c.restore()}c.restore();
 c.save();c.globalCompositeOperation='multiply';c.drawImage(pageShade(),0,0,SW,SH);
 // the beam that polishes the gold, faint on the page (same path as BEAM in dua.js)
 const p=duaBeam(t),L=1/Math.hypot(.86,.5),d=p*L*960,X=SW/2+d*.86*L,Y=SH/2+d*.5*L,q=300;c.globalCompositeOperation='lighter';c.fillStyle=grad(c,[[0,'rgba(255,214,140,0)'],[.5,'rgba(255,214,140,.10)'],[1,'rgba(255,214,140,0)']],X-q*.86*L,Y-q*.5*L,X+q*.86*L,Y+q*.5*L);c.fillRect(0,0,SW,SH);c.restore()}
SETS.folio=PLAIN.folio=(()=>{const im=Object.assign(new Image(),{src:'/bg/folio-0.jpg'});let page;return{ink:'#e6cd86',key:'#e6cd86',small:.86,leaf:true,draw(c,t,cx,cy,a,s){if(!im.complete||!im.naturalWidth){c.fillStyle='#1d2f48';c.fillRect(0,0,SW,SH);return}
 if(s)return ground(c,t,im,s);
 if(!page){page=Object.assign(document.createElement('canvas'),{width:2400,height:1350});const x=page.getContext('2d');x.drawImage(im,0,0);x.globalCompositeOperation='multiply';x.fillStyle=grad(x,[[0,'#fff6e6'],[.45,'#c2c2c8'],[1,'#474b5c']],850,430,60,1100,620,1500);x.fillRect(0,0,2400,1350);x.globalCompositeOperation='source-over'}
 const lim=(v,m)=>Math.max(-m,Math.min(m,v));c.drawImage(page,(SW-2160)/2-lim(cx*.5,110),(SH-1215)/2-lim(cy*.5,60),2160,1215)}}})();LAT.folio='folio';
// The night sky: thousands of single stars at different depths, turning together round a point above the page, with the Milky Way behind. Round points only, no spikes. The camera's own movement gives the depth.
const SKY_R=3.5,SKY_NOISE=`float hash(vec2 a){ a = fract(a * vec2(123.34, 456.21)); a += dot(a, a + 45.32); return fract(a.x * a.y); }
float soft(vec2 a){ vec2 i = floor(a), f = fract(a); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }`;
const SKY_CLOUD=`#version 300 es
precision highp float; in vec2 p; out vec4 o; ${SKY_NOISE}
float fbm(vec2 a){ float s = 0., k = .5; for (int i = 0; i < 7; i++) { s += k * soft(a); a = mat2(1.6, 1.2, -1.2, 1.6) * a + 17.3; k *= .52; } return s; }
void main(){
  vec2 q = (p * 2. - 1.) * ${SKY_R}, w = q + .35 * (vec2(fbm(q * 1.3 + 40.), fbm(q * 1.3 + 90.)) - .5);
  // the band crosses the page under the turning point
  float y = dot(w - vec2(0, -1.45), normalize(vec2(-.42, .9))), band = exp(-y * y / .11), heart = exp(-y * y / .022);
  float n = fbm(w * 2.6 + 11.), n2 = fbm(w * 6. + 50.), dust = smoothstep(.42, .68, fbm(w * vec2(3.2, 3.6) + 130.)) * exp(-(y + .03) * (y + .03) / .03);
  float glow = band * (.25 + 1.1 * n * n) + heart * (.35 + 1.1 * n2 * n);
  vec3 c = vec3(.0022, .0040, .0105) + vec3(.004, .008, .020) * fbm(q * .7 + 5.);
  c += glow * mix(vec3(.034, .048, .092), vec3(.125, .100, .092), clamp(heart * n * 1.7, 0., 1.)) * (1. - .86 * dust);
  c += vec3(.013, .006, .011) * band * pow(smoothstep(.55, .85, fbm(w * 3.6 + 210.)), 2.);
  o = vec4(sqrt(c), 1);
}`;
const SKY_VS=`#version 300 es
in vec4 s; in vec2 k; uniform vec4 eye; uniform vec2 pole; uniform float t, px, quiet; out vec3 col; out float core;
void main(){
  float d = s.z, a = eye.w, z = pow(eye.z, .05 + .30 * d); vec2 q = mat2(cos(a), sin(a), -sin(a), cos(a)) * s.xy + pole; q = (q - eye.xy * (.25 + d)) * z;
  float sw = mix(s.w, min(s.w, .5) * .6, quiet), tw = 1. + .42 * sin(t * (1.2 + 3. * k.y) + k.y * 900.) * sin(t * (.7 + 1.9 * fract(k.y * 7.)) + k.y * 300.), m = sw * tw;
  col = mix(mix(vec3(1., .70, .46), vec3(1., .95, .88), smoothstep(0., .45, k.x)), vec3(.62, .76, 1.), smoothstep(.5, 1., k.x)) * min(m, 1.6);
  float r = 1.5 + 2.1 * sqrt(sw) + 9. * smoothstep(.75, 1.6, sw); core = r; gl_PointSize = r * 2. * px; gl_Position = vec4(q * vec2(1., 1.7778), 0, 1);
}`;
const SKY_FS=`#version 300 es
precision highp float; in vec3 col; in float core; out vec4 o;
void main(){ float r = length(gl_PointCoord * 2. - 1.); if (r > 1.) discard; float e = r * core; o = vec4(col * (exp(-e * e / 1.5) + .20 * exp(-e / 2.6) * (1. - r)), 1); }`;
const SKY_BACK=`#version 300 es
precision highp float; uniform sampler2D cloud; uniform vec4 eye; uniform vec2 pole; uniform float t; in vec2 p; out vec4 o; ${SKY_NOISE}
void main(){
  vec2 q = (p * 2. - 1.) * vec2(1., .5625), v = q; float a = eye.w; q = q / pow(eye.z, .05) + eye.xy * .25 - pole; q = mat2(cos(a), -sin(a), sin(a), cos(a)) * q;
  vec3 c = texture(cloud, q / ${(SKY_R*2).toFixed(1)} + .5).rgb; c *= 1. - .30 * dot(v, v);
  // a falling star, seldom and short
  float n = floor(t / 11.), f = (t - n * 11. - 6.5) / .9; if (f > 0. && f < 1.) { vec2 from = vec2(mix(-.75, .55, hash(vec2(n, 3.))), .5), dir = normalize(vec2(mix(-.9, .9, hash(vec2(n, 9.))), -.5)), at = from + dir * f * .62, w = v - at; float along = -dot(w, dir), off = abs(dot(w, vec2(-dir.y, dir.x))); c += vec3(.85, .92, 1.) * step(0., along) * exp(-along * 9.) * exp(-off * off * 900000.) * sin(f * 3.1416) * .75; }
  o = vec4(c + (hash(gl_FragCoord.xy + fract(t)) - .5) * .010, 1);
}`;
function skyMake(){const cv=Object.assign(document.createElement('canvas'),{width:1920,height:1080}),gl=cv.getContext('webgl2',{antialias:false,alpha:false,preserveDrawingBuffer:true});if(!gl)return null;
 // the clouds are made once, then only turned
 const N=3072,tex=gl.createTexture(),fb=gl.createFramebuffer();duaProgram(gl,SKY_CLOUD,'sky cloud',[]);gl.bindTexture(gl.TEXTURE_2D,tex);gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGB10_A2,N,N);for(const k of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,k,gl.LINEAR);gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);gl.viewport(0,0,N,N);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);gl.bindFramebuffer(gl.FRAMEBUFFER,null);
 const back=duaProgram(gl,SKY_BACK,'sky',['eye','pole','t']),backP=gl.getParameter(gl.CURRENT_PROGRAM),quad=gl.getParameter(gl.ARRAY_BUFFER_BINDING);
 const P=gl.createProgram();for(const [k,src] of [[gl.VERTEX_SHADER,SKY_VS],[gl.FRAGMENT_SHADER,SKY_FS]]){const s=gl.createShader(k);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error('stars: '+gl.getShaderInfoLog(s));gl.attachShader(P,s)}gl.bindAttribLocation(P,0,'s');gl.bindAttribLocation(P,1,'k');gl.linkProgram(P);if(!gl.getProgramParameter(P,gl.LINK_STATUS))throw new Error('stars: '+gl.getProgramInfoLog(P));gl.useProgram(P);
 let seed=20112;const rn=()=>(seed=seed*48271%2147483647)/2147483647,S=[],n=46000;while(S.length<n*6){const r=SKY_R*Math.sqrt(rn()),b=rn()*2*Math.PI,x=r*Math.cos(b),y=r*Math.sin(b),e=(-.42*x+.9*(y+1.45))/.993,mw=Math.exp(-e*e/.07);if(rn()>.34+.66*mw)continue;const m=Math.min(1.7,.085*Math.pow(rn()+.0006,-.52));S.push(x,y,Math.min(1,m*.55+rn()*.35),m,rn(),rn())}
 const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(S),gl.STATIC_DRAW);
 return{cv,gl,back,backP,quad,P,buf,n,at:Object.fromEntries(['eye','pole','t','px','quiet'].map(k=>[k,gl.getUniformLocation(P,k)]))}}
function skyDraw(G,t,s){const quiet=s?.still?1:0;if(quiet)t=0;const {gl}=G,eye=[(s?.X||0)*.00006,-(s?.Y||0)*.00010,s?.z||1,.2-(s?.still?0:t*.016)+(s?.r||0)],pole=[.1,1.35];gl.viewport(0,0,1920,1080);
 gl.useProgram(G.backP);gl.bindBuffer(gl.ARRAY_BUFFER,G.quad);gl.enableVertexAttribArray(0);gl.disableVertexAttribArray(1);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);gl.uniform4fv(G.back.eye,eye);gl.uniform2fv(G.back.pole,pole);gl.uniform1f(G.back.t,t);gl.disable(gl.BLEND);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
 gl.useProgram(G.P);gl.bindBuffer(gl.ARRAY_BUFFER,G.buf);gl.enableVertexAttribArray(1);gl.vertexAttribPointer(0,4,gl.FLOAT,false,24,0);gl.vertexAttribPointer(1,2,gl.FLOAT,false,24,16);gl.uniform4fv(G.at.eye,eye);gl.uniform2fv(G.at.pole,pole);gl.uniform1f(G.at.t,t);gl.uniform1f(G.at.px,1);gl.uniform1f(G.at.quiet,quiet);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);gl.drawArrays(gl.POINTS,0,G.n)}
SETS.heaven=PLAIN.heaven=(()=>{let G;return{ink:'#f3e3b4',key:'#e6cd86',small:.86,leaf:true,draw(c,t,cx,cy,a,s){if(G===undefined||G&&G.gl.isContextLost())G=skyMake();if(!G){c.fillStyle='#050914';c.fillRect(0,0,SW,SH);return}if(G.t!==t){skyDraw(G,t,s);G.t=t}c.drawImage(G.cv,0,0,SW,SH)}}})();LAT.heaven='heaven';
