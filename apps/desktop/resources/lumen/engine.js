// Film engine: draws any moment of a film described as data. No state between frames, so every frame can be made alone.
const {hypot,exp,log,min,max,sin,cos,PI,ceil,abs,floor,sqrt}=Math,VW=1920,VH=1080;let F=1300;            // F: the lens, longer = flatter
const cl=(x,a=0,b=1)=>x<a?a:x>b?b:x,io=x=>(x=cl(x))*x*(3-2*x),out=(x,n=3)=>1-(1-cl(x))**n,inn=(x,n=3)=>cl(x)**n,mix=(a,b,u)=>a+(b-a)*u,seg=(t,a,b)=>cl((t-a)/(b-a));
const back=(x,s=1.7)=>{x=cl(x)-1;return 1+x*x*((s+1)*x+s)},spring=(t,f=11,k=5)=>t<=0?0:1-exp(-k*t)*cos(f*t),rnd=i=>{const x=sin(i*127.1+11.7)*43758.5453;return x-floor(x)};
const fall=(t,h=.42)=>{if(t<=0)return 1;if(t<h)return 1-(t/h)**2;let u=t-h,a=.30,p=h*1.1;for(let i=0;i<3;i++){if(u<p)return a*4*(u/p)*(1-u/p);u-=p;a*=.28;p*=.53}return 0}; // height left while falling and bouncing
const mul=(A,B)=>{const C=[];for(let r=0;r<3;r++)for(let c=0;c<3;c++)C.push(A[r*3]*B[c]+A[r*3+1]*B[c+3]+A[r*3+2]*B[c+6]);return C},app=(A,x,y,z)=>[A[0]*x+A[1]*y+A[2]*z,A[3]*x+A[4]*y+A[5]*z,A[6]*x+A[7]*y+A[8]*z];
const rot=(rx=0,ry=0,rz=0,s=1)=>{const a=cos(rx),b=sin(rx),c=cos(ry),d=sin(ry),e=cos(rz),f=sin(rz);return mul(mul([1,0,0,0,a,-b,0,b,a],[c,0,d,0,1,0,-d,0,c]),[e*s,-f*s,0,f*s,e*s,0,0,0,s])};
const shade=(h,k)=>{const n=parseInt(h.slice(1),16),f=v=>cl(k<0?v*(1+k):v+(255-v)*k,0,255)|0;return`rgb(${f(n>>16)},${f(n>>8&255)},${f(n&255)})`};
// ---- words: every letter on its own, in its joined shape, for any font
const mc=document.createElement('canvas').getContext('2d',{willReadFrequently:true}),J='\u200d',EM=200,cache=new Map(),AR=/[\u0600-\u06ff]/,NOJ=/[اأإآٱدذرزوؤةىء\s]/,fnt=f=>`${EM}px "${f}","Noto Kufi Arabic",sans-serif`;
function lay(text,font,join=''){const key=font+'|'+join+'|'+text;let L=cache.get(key);if(L)return L;const ar=AR.test(text),cs=[];
 for(const c of text){const p=cs.at(-1);if(p&&/\p{M}/u.test(c))p.c+=c;else if(p&&/^ل\p{M}*$/u.test(p.c)&&/[اأإآ]/.test(c))p.c+=c;else cs.push({c})}
 mc.font=fnt(font);mc.direction=ar?'rtl':'ltr';const base=c=>c.replace(/\p{M}/gu,''),isL=c=>AR.test(c)&&/^\p{L}/u.test(c),fwd=c=>isL(c)&&!NOJ.test(base(c).at(-1)),bwd=c=>c&&isL(c)&&!/[\sء]/.test(c);
 const W=mc.measureText(text).width;let pre='';cs.forEach((g,i)=>{const p=cs[i-1],n=cs[i+1],a=p&&fwd(p.c)&&bwd(g.c),b=n&&fwd(g.c)&&bwd(n.c),x0=mc.measureText(pre+(a?J:'')).width;pre+=g.c;const x1=mc.measureText(pre+(b?J:'')).width,m=(x0+x1)/2;g.s=ar?(a?J:'')+g.c+(b?J:''):g.c;g.x=ar?W/2-m:m-W/2;g.w=x1-x0;g.font=font;g.ar=ar;g.i=g.i0=i});
 if(join&&ar){const o=[];cs.forEach((g,i)=>{const p=o.at(-1),q=cs[i-1];if(p&&g.c.trim()&&q.c.trim()&&(join=='word'||fwd(q.c)&&bwd(g.c))){p.c+=g.c;p.i=i}else o.push({...g})});for(const g of o){g.s=g.c;const e=mc.measureText(cs.slice(0,g.i+1).map(x=>x.c).join('')).width;g.w=mc.measureText(g.c).width;g.x=W/2-e+g.w/2}cs.splice(0,cs.length,...o)}
 const m=mc.measureText(text);L={W,g:cs.filter(g=>g.c.trim()),up:m.actualBoundingBoxAscent,dn:m.actualBoundingBoxDescent,text};L.cy=(L.up-L.dn)/2;for(const g of L.g)g.y=L.cy;
 for(const g of L.g)g.d=dotsOf(g);cache.set(key,L);return L}
function dotsOf(g){const S=520,o=S/2,by=300;mc.canvas.width=mc.canvas.height=S;mc.font=fnt(g.font);mc.direction=g.ar?'rtl':'ltr';mc.textAlign='center';mc.fillText(g.s,o,by);mc.textAlign='start';const d=mc.getImageData(0,0,S,S).data,seen=new Uint8Array(S*S),R=[];
 for(let i=0;i<S*S;i++){if(seen[i]||d[i*4+3]<100)continue;const st=[i];seen[i]=1;let n=0,x0=S,x1=0,y0=S,y1=0;while(st.length){const p=st.pop(),x=p%S,y=p/S|0;n++;x0=min(x0,x);x1=max(x1,x);y0=min(y0,y);y1=max(y1,y);for(const q of[p-1,p+1,p-S,p+S])if(q>=0&&q<S*S&&!seen[q]&&d[q*4+3]>=100){seen[q]=1;st.push(q)}}R.push([n,x0,x1+1,y0,y1+1])}
 if(!g.ar||R.length<2||!/[بتثجخذزشضظغفقنيةپچ]/.test(g.c))return[];R.sort((a,b)=>b[0]-a[0]);return R.slice(1).filter(r=>{const w=r[2]-r[1],h=r[4]-r[3];return w>7&&abs(w/h-1)<.16&&abs(r[0]/(w*h)-.785)<.1}).map(r=>({x:(r[1]+r[2])/2-o,y:(r[3]+r[4])/2-by,r:(r[2]-r[1]+r[4]-r[3])/4}))}
// ---- camera and drawing
let g,C;const cam=(x=0,y=0,z=0,rx=0,ry=0,rz=0)=>{C={x,y,z,R:rot(rx,ry,rz)}},zoomZ=s=>F-F/s;
const view=(P)=>{const q=app(C.R,P[0]-C.x,P[1]-C.y,P[2]);return[q[0],q[1],q[2]+C.z]};
function plane(P,M){const q=view(P),D=F-q[2];if(D<3)return 0;const V=mul(C.R,M),k=F/(D*D),sx=F*q[0]/D,sy=F*q[1]/D;if(abs(sx)>60000||abs(sy)>60000)return 0;
 g.setTransform(...B(k*(V[0]*D+q[0]*V[6]),k*(V[3]*D+q[1]*V[6]),k*(V[1]*D+q[0]*V[7]),k*(V[4]*D+q[1]*V[7]),sx,sy));return F/D}
let BS=1;const B=(a,b,c,d,e,f)=>[a*BS,b*BS,c*BS,d*BS,(e+VW/2)*BS,(f+VH/2)*BS],flat=()=>g.setTransform(BS,0,0,BS,VW/2*BS,VH/2*BS);
const fill=c=>{flat();g.globalAlpha=1;g.fillStyle=c;g.fillRect(-VW/2-2,-VH/2-2,VW+4,VH+4);if(PEND){const p=PEND;PEND=null;things(...p,'back',true)}};
function glyph(l,P,M,col,o={}){const al=o.al??1;if(al<=.003)return;const one=(p,c)=>{if(!plane(p,M))return;g.fillStyle=c;if(o.cut!=null){g.save();g.beginPath();l.ar?g.rect(o.cut,-900,1800,1800):g.rect(o.cut-1800,-900,1800,1800);g.clip();g.fillText(l.s,0,0);g.restore();return}if(o.nodots&&l.d.length){g.save();g.beginPath();g.rect(-900,-900,1800,1800);for(const d of l.d){g.moveTo(d.x+d.r*1.12,d.y);g.arc(d.x,d.y,d.r*1.12,0,7)}g.clip('evenodd');g.fillText(l.s,0,0);g.restore()}else g.fillText(l.s,0,0)};
 g.font=fnt(l.font);g.textAlign='center';g.direction=l.ar?'rtl':'ltr';g.globalAlpha=al;
 if(o.ext){const V=mul(C.R,M),qv=view(P),l3=hypot(V[2],V[5],V[8])||1,away=(-V[2]*qv[0]-V[5]*qv[1]+V[8]*(F-qv[2]))<0,n0=min(150,max(o.steps||26,ceil(o.ext*hypot(V[2],V[5])/l3/1.6)));if(away&&!o.only)one(P,col);for(let j=n0;j>0;j--){const i=away?n0+1-j:j,n=n0,q=app(M,0,0,-o.ext*i/n);if(away&&i==n){one([P[0]+q[0],P[1]+q[1],P[2]+q[2]],col);continue}one([P[0]+q[0],P[1]+q[1],P[2]+q[2]],i>n-2?shade(o.side,-.35):shade(o.side,-.28*i/n))}if(o.only||away)return}one(P,col)}
function ball(x,y,z,r,col,al=1,M=rot()){if(r<=0||al<=0)return;g.globalAlpha=al;if(!plane([x,y,z],M))return;g.fillStyle=col;g.beginPath();g.arc(0,0,r,0,7);g.fill()}
function ring(x,y,z,r,w,col,al=1,M=rot()){if(r<=0||al<=0||w<=0)return;g.globalAlpha=cl(al);if(!plane([x,y,z],M))return;g.strokeStyle=col;g.lineWidth=w;g.beginPath();g.arc(0,0,r,0,7);g.stroke()}
const rings=(x,y,t,col,n=3,R=260,z=0)=>{for(let i=0;i<n;i++){const u=(t-i*.12)/.9;if(u>0&&u<1)ring(x,y,z,20+R*out(u),7*(1-u),col,(1-u)**1.3*.8)}};
// a word: P place, o.{rx,ry,rz,s} turn and size, each(l,i,n) -> {x,y,z,rx,ry,rz,s,al} own move of a letter
function word(L,S,P,o={},each){const M=rot(o.rx,o.ry,o.rz,o.s??1);L.g.forEach((l,i)=>{const e=each?.(l,i,L.g.length)||{};if(e.s===0)return;const q=app(M,l.x+(e.x||0),(e.y||0),e.z||0),m=mul(M,rot(e.rx,e.ry,e.rz,e.s??1)),b=app(m,0,l.y,0);
 glyph(l,[P[0]+q[0]+b[0],P[1]+q[1]+b[1],(P[2]||0)+q[2]+b[2]],m,S.paint?.[L.text]?.[l.i]||o.col||S.fg,{al:(e.al??1)*(o.al??1),ext:o.ext,side:o.side,steps:o.steps,nodots:o.nodots})})}
const fit=(L,w,h=9e9)=>min(w/L.W,h/(L.up+L.dn)),T=(S,i=0)=>lay(S.text[i%S.text.length]||' ',S.font);
const shake=(t,hits,a=16)=>{let v=0;for(const h of hits){const u=t-h;if(u>0&&u<.4)v+=exp(-u*11)}return[a*v*sin(t*91),a*v*cos(t*77)]};
// ---- effects. Each: draw(t seconds, d length, S scene) and cues(d,S) for the sound
const FX={
drop:{name:'Falling dot, then dive into it',draw(t,d,S){const A=T(S,0),Bw=T(S,1),e=d-.75,sa=fit(A,1250,230),sb=fit(Bw,1150,430),ya=-215,yb=190;
  let k=0,q={x:0,y:0,r:16};Bw.g.some(l=>l.d.length&&(q=l.d[0],k=l,1));const hx=k?(k.x+q.x)*sb:0,hy=yb+(k?(k.y+q.y)*sb:260),hr=q.r*sb,big=74;
  const u=inn(seg(t,e,d),2),z=exp(log(1400/hr)*u)*(1+.05*seg(t,0,e)),f=io(seg(t,e-.35,e+.35)),sh=shake(t,[.42,2.0],14);cam(hx*f*1.0+sh[0],hy*f+sh[1],zoomZ(z),0,0,-.9*u*(1-0*u)+.03*sin(t*.8));fill(S.bg);
  const h=fall(t,.42),j=seg(t,1.55,2.0),floorY=120;let x=mix(0,hx,io(j)),y=t<1.55?floorY-h*820:mix(floorY,hy,j)-330*4*j*(1-j),r=mix(big,hr,io(j));
  rings(0,floorY+big*.6,t-.42,S.ac,4,520);rings(hx,hy,t-2.0,S.ac,3,240);
  word(A,S,[0,ya,0],{s:sa},(l,i,n)=>{const v=t-.5-i*.07,b=spring(v,10,6);return v<=0?{s:0}:{y:(1-b)*340/sa,x:-l.x*(1-out(v/.35)),s:max(.01,out(v/.3)),rz:(1-b)*(i%2?1.6:-1.6)}});
  word(Bw,S,[0,yb,0],{s:sb,nodots:true},(l,i)=>{const v=t-1.7-i*.07;return v<=0?{s:0}:{y:(1-spring(v,12,7))*260,rx:(1-out(v/.5))*1.5}});
  let n=0;for(const l of Bw.g)for(const D of l.d){n++;if(n==1)continue;const v=t-1.95-n*.1,H=fall(v,.36);if(v>0){const X=(l.x+D.x)*sb,Y=yb+(l.y+D.y)*sb;ball(X,Y-H*760,0,D.r*sb,S.fg);rings(X,Y,v-.36,S.fg,2,110)}}
  if(!k&&t>2.4)r=hr;const im=t<1.55?exp(-abs(t-.42)*16)*.38:exp(-abs(t-2)*18)*.3;g.globalAlpha=1;if(plane([x,y+r*im,0],[1+im,0,0,0,1-im,0,0,0,1])){g.fillStyle=S.ac;g.beginPath();g.arc(0,0,r,0,7);g.fill()}
  if(t>d-.04)fill(S.ac)},cues:d=>[[.42,'drop',1],[.86,'drop',.4],[1.75,'whoosh',.4],[2,'drop',.9],[2.5,'tick',.6],[2.6,'tick',.6],[2.7,'tick',.6],[d-.75,'dive',1]]},
storm:{name:'Storm of words, then swallowed',draw(t,d,S){const e=d-.85,n=S.text.length,N=max(14,n),st=(e-.55)/N,u=inn(seg(t,e,d-.12),2.2),hits=[...Array(N)].map((_,i)=>i*st+.2);
  const sh=shake(t,hits,13);cam(sh[0],sh[1],mix(-380,260,io(t/e))+500*u,.22*sin(t*1.3),.3*sin(t*1.1+1),mix(-.18,.35,(t/d)**2)+u*2.6);fill(S.bg);
  const SL=[[0,-20,0,1.9],[-560,-250,0,1.25],[560,250,0,1.25],[640,-190,1,1.3],[-690,190,-1,1.3],[60,-330,0,1.35],[-90,310,0,1.4],[-455,70,1,.8],[455,-10,-1,.8],[-890,-60,1,1],[900,120,1,1],[340,-440,0,1],[-420,450,0,1],[850,-460,0,1.1]];
  for(let i=0;i<N;i++){const v=t-i*st;if(v<=0)continue;const s=SL[i%14],L=T(S,i),a=out(v/.26,4),from=i%4,c=1-u,far=1-a,sz=s[3]*min(1,520/L.W/1)*1.05,w=u*3.2*(1+rnd(i)),X=s[0]*c,Y=s[1]*c;
   const x=X*cos(w)-Y*sin(w)+(from==0?-1900:from==1?1900:0)*far,y=X*sin(w)+Y*cos(w)+(from==2?-1300:0)*far,z=(from==3?1150*far:0)+(rnd(i+5)-.5)*240*c;
   word(L,S,[x,y,z],{s:max(.01,sz*(1-u*.97)),rz:s[2]*PI/2+(rnd(i+9)-.5)*.12+far*2*(i%2?1:-1)+w,ry:far*2.2,col:i%3==1?S.ac:S.fg,al:cl(v/.08)})}
  const b=seg(t,e+.25,d);if(b>0){flat();ball(0,0,0,0,S.ac);g.globalAlpha=1;flat();g.fillStyle=S.ac;g.beginPath();g.arc(0,0,b<.55?90*back(b/.55,3):90+1100*inn((b-.55)/.45,2),0,7);g.fill()}},
  cues(d,S){const N=max(14,S.text.length),st=(d-1.4)/N;return[...[...Array(N)].map((_,i)=>[i*st+.1,'hit',.45+.25*rnd(i)]),[d-.9,'suck',1],[d-.22,'boom',.9]]}},
build:{name:'Letters built as solid blocks',lens:4200,draw(t,d,S){const L=T(S),s=fit(L,1050,520),e=d-.55,u=inn(seg(t,e,d),2),n=L.g.length,h=[...Array(n)].map((_,i)=>.12+i*.24+.36),sh=shake(t,h,24);
  cam(sh[0],sh[1]-40,mix(60,240,io(t/e)),-.30+.12*io(t/e),mix(-.75,.42,io(t/e)),0);fill(S.bg);
  const fy=L.dn*s*.5+130*s*.5;for(let i=-9;i<=9;i++){g.globalAlpha=.16*out(t/.4)*(1-u);for(const [a,b] of[[[i*220,fy,-1300],[i*220,fy,900]],[[-2000,fy,i*220-200],[2000,fy,i*220-200]]]){const p=view(a),q=view(b),f=v=>[F*v[0]/max(60,F-v[2]),F*v[1]/max(60,F-v[2])];flat();g.strokeStyle=S.fg;g.lineWidth=2;g.beginPath();g.moveTo(...f(p));g.lineTo(...f(q));g.stroke()}}
  h.forEach((x,i)=>{const l=L.g[i],v=(t-x)/.8;if(v>0&&v<1)ring(l.x*s,fy,0,60+420*out(v),9*(1-v),S.ac,1-v,rot(PI/2))});
  const o=[...L.g.keys()].sort((a,b)=>app(C.R,L.g[a].x,0,0)[2]-app(C.R,L.g[b].x,0,0)[2]),G={...L,g:o.map(i=>L.g[i])},dt=l=>t-.12-L.g.indexOf(l)*.24;
  word(G,S,[0,0,-60],{s,ext:120,side:S.ac,nodots:true,ry:u*PI*.72,steps:30},l=>{const v=dt(l);return v<=0?{s:0}:{y:-1000/s*fall(v,.36),rz:v<.36?(1-v/.36)*.5:0}});
  const Mw=rot(0,u*PI*.72,0,s);let k=0;for(const l of L.g)for(const D of l.d){const v=t-1.15-.16*k++;if(v<=0)continue;for(let i=16;i>=0;i--){const q=app(Mw,l.x+D.x,l.y+D.y-900/s*fall(v,.36),-120*i/16);ball(q[0],q[1],q[2]-60,D.r,i?shade(S.ac,-.28*i/16):S.fg,1,Mw)}}
  },cues:(d,S)=>[...T(S).g.map((_,i)=>[.48+i*.24,'boom',.75]),[1.5,'tick',.8],[1.66,'tick',.8],[1.82,'tick',.8],[1.98,'tick',.7],[d-.55,'whoosh',.8]]},
spin:{name:'Spinning wheels of text',draw(t,d,S){const L=T(S),Q=lay(S.text[1]||S.text[0],S.font),s=fit(L,640,300),e=d-.7,u=inn(seg(t,e,d),2.4),a=spring(t-.02,9,5);
  cam(0,0,900*u+60*sin(t),.35*sin(t*1.2)*(1-u),.35*cos(t*1.1)*(1-u),.1*sin(t));fill(S.bg);
  const wheel=(R,sz,w,rx,ry,col,al)=>{const per=(Q.W+90)*sz,n=max(1,floor(2*PI*R/per)),M0=rot(rx,ry,0);for(let i=0;i<n;i++)for(const l of Q.g){const an=i/n*2*PI+l.x*sz/R*((2*PI*R/n)/per)+w,m=mul(M0,rot(0,0,an,sz)),p=app(M0,R*sin(an),-R*cos(an),0),b=app(m,0,l.y,0);glyph(l,[p[0]+b[0],p[1]+b[1],p[2]+b[2]],m,col,{al})}};
  const g0=out(t/.8,4),x=1+u*3.2,k=(1-g0);wheel(1010*x*(1+k),.92,-t*.55-k*3,0,0,shade(S.fg,.72),g0);wheel(790*x*(1+k*1.5),.62,t*.95+k*4,.25*sin(t*1.7),.25*cos(t*1.4),S.ac,g0);wheel(610*x*(1+k*2),.46,-t*1.5-k*5,.45*cos(t*1.9),.4*sin(t*1.6),S.fg,g0);
  for(let i=0;i<3;i++)ring(0,0,0,(470-i*26)*x*g0,3,i==1?S.ac:S.fg,.8,rot(1.1*sin(t*1.3+i),1.1*cos(t*1.1+i*2),0));
  word(L,S,[0,0,40],{s:s*(1+u*1.5),ry:(1-a)*-PI/2-u*PI*.0,rz:t>1.45&&t<2.25?-2*PI*io((t-1.45)/.8):0},(l,i)=>({s:1+.10*max(0,sin((t-.7)*7-i*.7))*(1-u)}));
  if(u>0){flat();g.globalAlpha=1;g.fillStyle=S.next||S.ac;g.beginPath();g.arc(0,0,1150*inn(seg(t,d-.42,d),2),0,7);g.fill()}},cues:d=>[[0,'whoosh',.6],[.25,'boom',.6],[1.4,'whoosh',.9],[2.25,'hit',.7],[d-.7,'dive',.8]]},
ride:{name:'Camera rides along the line',draw(t,d,S){const L=T(S),s=fit(L,1640,300),e=d-.5,m=d*.60,p=io(t/m),q=io(seg(t,m-.35,m+.5)),Z=mix(4.3,1,q),x0=L.W/2*s-150,x=mix(mix(x0,-x0,p),0,q),lead=mix(x0+300,-x0-260,cl(t/m*1.08)),u=inn(seg(t,e,d),2.5);
  cam(x,mix(46*sin(p*9),0,q),zoomZ(Z),mix(.28,0,q),mix(.42*cos(p*PI),0,q),mix(.20*sin(p*PI*3),0,q)+u*.5);fill(S.bg);
  for(let i=0;i<46;i++){const X=(rnd(i)-.5)*2600,Y=(rnd(i+50)-.5)*1300,zz=-120-900*rnd(i+90);ball(X,Y+30*sin(t+i),zz,8+34*rnd(i+7),shade(S.bg,i%2?.13:-.10),1)}
  const last=S.text[0].trim().lastIndexOf(' '),lw=L.g.filter(l=>l.i>last),cx=(max(...lw.map(l=>l.x))+min(...lw.map(l=>l.x)))/2;
  word(L,S,[0,-20*q,0],{s:s*(1+u*7)},l=>{const v=cl((l.x*s-lead)/-1+0)&&0,k=(l.x*s-lead)/260;if(k<=0)return{s:0};const a=back(k,2.2),h=t-m-.65,z=l.i>last&&h>0?exp(-h*3)*sin(h*14)*.22:0;return{s:max(.01,a)*(1+z),x:z?(l.x-cx)*z:0,y:(1-out(k))*(l.i%2?190:-190),rz:(1-out(k))*(l.i%2?2:-2),ry:(1-out(k))*2}});
  const w=out(seg(t,m+.45,m+1.0),4),ls=L.g.filter(l=>l.i>last),xa=max(...ls.map(l=>l.x+l.w/2))*s,xb=min(...ls.map(l=>l.x-l.w/2))*s;if(w>0&&!u){g.globalAlpha=1;plane([0,0,0],rot());g.strokeStyle=S.ac;g.lineCap='round';g.lineWidth=14;g.beginPath();g.moveTo(xa,L.dn*s+44);g.lineTo(mix(xa,xb,w),L.dn*s+44);g.stroke()}
  if(u>0){flat();g.globalAlpha=1;g.fillStyle=S.ac;const hh=VH*io(seg(t,d-.4,d));g.fillRect(-VW/2-2,-VH/2-2,VW+4,hh/2+3);g.fillRect(-VW/2-2,VH/2-hh/2,VW+4,hh/2+4)}},cues:(d,S)=>{const n=T(S).g.length,m=d*.6;return[...T(S).g.map((_,i)=>[.05+i/n*m*.88,'tick',.35]),[m-.35,'whoosh',.8],[m+.5,'boom',.8],[d-.5,'dive',.7]]}},
tunnel:{name:'Words fly through the camera',draw(t,d,S){const n=S.text.length,st=(d-.35)/n;cam(30*sin(t*2),20*cos(t*1.7),0,0,0,.25*sin(t*.9));fill(S.bg);
  for(let i=26;i>=0;i--){const z=F-60-((i*330-t*2300)%8580+8580)%8580,al=cl((z+7300)/5000)*.55;ring(130*sin(z*.0009+t),90*cos(z*.0008+t),z,760,i%4?5:16,i%4?shade(S.bg,.35):S.ac,al)}
  for(let i=n-1;i>=0;i--){const v=t-i*st;if(v<=-.25)continue;const lastw=i==n-1,L=T(S,i),s=fit(L,1250,460),a=out((v+.25)/.55,4),b=inn(seg(v,st*.62,st+.12),3);if(b>=1&&!lastw)continue;const w=[PI/2,-PI/2,PI,-PI,2*PI][i%5];
   word(L,S,[0,0,mix(-7600,0,a)+60*v+b*(F-140)],{s,rz:(1-a)*w*1.2+b*(i%2?.9:-.9),ry:(1-a)*(i%2?1.2:-1.2),col:i%2?S.ac:S.fg,al:min(cl((v+.25)/.12),1-seg(b,.75,1))},null)}
  const c=seg(t,d-.28,d);if(c>0){flat();g.globalAlpha=1;g.strokeStyle=S.bg;fill;g.fillStyle=S.bg;g.globalAlpha=c;g.fillRect(-VW/2,-VH/2,VW,VH);g.globalAlpha=1}},cues(d,S){const n=S.text.length,st=(d-.35)/n;return S.text.flatMap((_,i)=>[[max(0,i*st-.1),'whoosh',.75],[i*st+.22,'hit',.8]])}},
flip:{name:'Page turns in strips',draw(t,d,S){const N=12,face=[[S.bg,S.fg,0],[S.fg,S.bg,1],[S.ac,S.ac,-1]],turn=[d*.36,d*.74];const old=g;
  const mk=k=>{const [b,c,i]=face[k],x=FX.flip['b'+k]??=document.createElement('canvas').getContext('2d');x.canvas.width=VW*BS;x.canvas.height=VH*BS;g=x;cam(0,0,0,0,0,0);fill(b);if(i>=0){const L=T(S,i),s=fit(L,1300,620),u=t-(k?turn[0]+.2:0);
    if(k==0){for(let j=0;j<70;j++)ball((rnd(j)-.5)*1900,(rnd(j+40)-.5)*1060,0,1.5+4*rnd(j+3),c,.3+.6*abs(sin(t*3+j)));ball(620,-300,0,95*back(t/.5),c);ball(660,-325,0,88*back(t/.5),b)}
    else{const R=150*back(u/.5);for(let j=0;j<16;j++){const a=j/16*2*PI+t*.8,M=rot(0,0,a);g.globalAlpha=1;plane([620,-300,0],M);g.fillStyle=S.next3||'#2BAB4A';g.fillRect(R*1.15,-7,R*.42*(1+.3*sin(t*9+j)),14)}ball(620,-300,0,R*.95,'#2BAB4A')}
    word(L,{...S,fg:c},[k?-130:-130,60,0],{s:s*.8},(l,j)=>{const v=spring(u-.05*j,10,6);return{y:(1-v)*300,s:max(.01,v)}})}g=old;return x.canvas};
  const a=mk(0),b=mk(1),c=mk(2);flat();g.globalAlpha=1;g.fillStyle='#0c1024';g.fillRect(-VW/2,-VH/2,VW,VH);const w=VW/N;for(let i=0;i<N;i++){const u=k=>io((t-turn[k]-i*.028)/.42);let p=u(0)+u(1),k=floor(p),f=p-k;const an=f*PI,im=[a,b,c][min(2,f<.5?k:k+1)],sx=abs(cos(an)),bump=1+.10*sin(an);if(!f){flat();g.drawImage(im,i*w*BS,0,w*BS,VH*BS,-VW/2+i*w-.5,-VH/2,w+1,VH);continue}g.setTransform(BS*sx,0,0,BS*bump,(w*(i+.5))*BS,VH/2*BS);g.drawImage(im,i*w*BS,0,w*BS,VH*BS,-w/2-1,-VH/2,w+2,VH);if(sx<.99){g.fillStyle='#000';g.globalAlpha=.4*(1-sx);g.fillRect(-w/2-.5,-VH/2,w+1,VH);g.globalAlpha=1}}},cues:d=>[[.1,'hit',.6],[d*.36,'flip',.9],[d*.36+.35,'hit',.6],[d*.74,'flip',.9]]},
water:{name:'Written in water (this word only)',nomb:true,draw(t,d,S){fill(S.bg);const A=window.WATER;if(!A)return;const D=A.D.find(x=>x.t==S.text[0]);if(!D){FX.pop.draw(t,d,S);return}
  const w=min(D.end+3,t*D.end/(d*.62));A.cv.width=VW*BS;A.cv.height=VH*BS;A.draw(D,w,t);const z=1.5-.5*io(t/(d*.6));flat();g.globalAlpha=1;g.drawImage(A.cv,-VW/2*z+ (1-z)*-520,-VH/2*z-70,VW*z,VH*z);
  cam();const L=T(S,1),v=t-d*.66;if(v>0)word(L,S,[0,400,0],{s:.52},(l,i)=>({s:max(.01,spring(v-i*.05,10,6)),y:(1-out((v-i*.05)/.4))*160}))},cues:(d,S)=>{const D=window.WATER?.D.find(x=>x.t==S.text[0]);return[[.1,'pour',.9],...(D?D.dots.map(e=>[e[5]*d*.62/D.end,'drop',e[6]?.5:.75]):[]),[d*.66,'boom',.7]]}},
pop:{name:'Simple pop, letter by letter',draw(t,d,S){fill(S.bg);cam(0,0,120*t/d);const n=S.text.length,h=880/n;S.text.forEach((x,k)=>{const L=T(S,k),s=fit(L,1450,min(520,h*.75)),e=inn(seg(t,d-.35,d),2);word(L,S,[0,(k-(n-1)/2)*h,0],{s:s*(1-e*.99)},(l,i)=>{const v=t-k*.25-i*.06;return v<=0?{s:0}:{s:max(.01,spring(v,12,6)),rz:(1-out(v/.5))*1.4}})})},cues:(d,S)=>S.text.map((_,i)=>[i*.25+.1,'hit',.6])}
};
// ---- the film
function prep(film){fillIn(film);let a=0;return Object.assign(film.scenes.map((s,i)=>{const n=film.scenes[i+1],S={font:film.font,...s,next:n?.bg,prev:film.scenes[i-1]?.bg,a,from:i&&film.scenes[i-1].go};a+=s.d;S.z=a;if(s.go&&n)a-=s.go.len??1.2;return S}),{logo:film.logo})}
const at=(P,t)=>P.find(s=>t<s.z)||P.at(-1);
function frame(P,t,ctx,scale){scenesAt(P,t,ctx,scale);logoOn(P,t,ctx,scale)}
function scenesAt(P,t,ctx,scale){g=ctx;BS=scale;g.globalCompositeOperation='source-over';const S=at(P,t);const one=(S,c)=>{g=c;g.globalCompositeOperation='source-over';F=FX[S.fx].lens||1300;const a=[S,cl(t-S.a,0,S.d),S.d];PEND=S.things&&!OWNCAM.includes(S.fx)?a:null;FX[S.fx].draw(a[1],a[2],S);PEND=null;if(S.things)things(...a,'front')},N=P[P.indexOf(S)+1];
 if(!S.go||!N||t<N.a){one(S,ctx);return}
 const L=S.go.len??1.2,u=seg(t,N.a,S.z),W=ctx.canvas.width,H=ctx.canvas.height,k=exp(log(S.go.zoom||5)*inn(u,2.2)),[px,py]=[VW/2+S.go.at[0],VH/2+S.go.at[1]].map(v=>v*scale),e=io(u),cx=mix(px,W/2,e*seg(u,.25,1)),cy=mix(py,H/2,e*seg(u,.25,1)),r=(S.go.r||30)*scale*k*io(u/.3)+hypot(W,H)*.62*inn(seg(u,.25,1),2.2);
 if(S.go.out){pullOut(S,N,u,one,ctx,scale,W,H);return}
 for(const c of GO){if(c.canvas.width!=W||c.canvas.height!=H){c.canvas.width=W;c.canvas.height=H}}
 one(S,GO[0]);one(N,GO[1]);ctx.setTransform(1,0,0,1,0,0);ctx.globalAlpha=1;ctx.fillStyle=S.bg;ctx.fillRect(0,0,W,H);ctx.imageSmoothingQuality='high';ctx.setTransform(k,0,0,k,cl(cx-px*k,W-W*k,0),cl(cy-py*k,H-H*k,0));ctx.drawImage(GO[0].canvas,0,0);ctx.setTransform(1,0,0,1,0,0);
 if(r<1)return;ctx.save();ctx.beginPath();ctx.arc(cx,cy,r,0,7);ctx.clip();const q=mix(.55,1,out(u,2));ctx.fillStyle=N.bg;ctx.fillRect(0,0,W,H);ctx.setTransform(q,0,0,q,cx-W/2*q,cy-H/2*q);ctx.drawImage(GO[1].canvas,0,0);ctx.restore();ctx.setTransform(1,0,0,1,0,0);
 const rim=(1-u)*(S.go.rim??1);if(rim>.01){ctx.globalAlpha=min(1,rim*1.6);ctx.strokeStyle=S.ac;ctx.lineWidth=(3+7*k/5)*scale;ctx.beginPath();ctx.arc(cx,cy,r,0,7);ctx.stroke();ctx.globalAlpha=1}}
// go.out: the opposite of the dive. The scene shrinks into the point go.at of the next scene, while the camera pulls back out of that point.
function pullOut(S,N,u,one,ctx,scale,W,H){for(const c of GO){if(c.canvas.width!=W||c.canvas.height!=H){c.canvas.width=W;c.canvas.height=H}}one(S,GO[0]);one(N,GO[1]);
 const K=S.go.zoom||14,v=io(u),k=exp(log(K)*(1-v)),px=W/2+S.go.at[0]*scale,py=H/2+S.go.at[1]*scale,cx=mix(W/2,px,v),cy=mix(H/2,py,v),r0=hypot(W,H)*.52,r=r0*k/K*(1-inn(seg(u,.8,1),2)),q=r/r0;
 ctx.setTransform(1,0,0,1,0,0);ctx.globalAlpha=1;ctx.fillStyle=N.bg;ctx.fillRect(0,0,W,H);ctx.imageSmoothingQuality='high';ctx.setTransform(k,0,0,k,cl(cx-px*k,W-W*k,0),cl(cy-py*k,H-H*k,0));ctx.drawImage(GO[1].canvas,0,0);ctx.setTransform(1,0,0,1,0,0);
 if(r<1)return;ctx.save();ctx.beginPath();ctx.arc(cx,cy,r,0,7);ctx.clip();ctx.fillStyle=S.bg;ctx.fillRect(0,0,W,H);ctx.setTransform(q,0,0,q,cx-W/2*q,cy-H/2*q);ctx.drawImage(GO[0].canvas,0,0);ctx.restore();ctx.setTransform(1,0,0,1,0,0);
 ctx.globalAlpha=min(1,u*5);ctx.strokeStyle=S.ac;ctx.lineWidth=4*scale;ctx.beginPath();ctx.arc(cx,cy,r,0,7);ctx.stroke();ctx.globalAlpha=1}
const GO=[0,1].map(()=>document.createElement('canvas').getContext('2d'));
const cues=P=>P.flatMap(S=>[...FX[S.fx].cues(S.d,S),...(S.go?[[S.d-(S.go.len??1.2),'whoosh',.55]]:[])].map(([t,k,v])=>[+(S.a+t).toFixed(3),k,v])).sort((a,b)=>a[0]-b[0]);
