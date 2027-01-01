// The Reed letters as pen routes: a word is written stroke by stroke by the same flat pen that made the font, dots last.
let REED;const penCache=new Map(),SINGLE=/[اأإآدذرزوؤةىء]/,hex=c=>c.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0');
function hull(P){P.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);const h=Q=>{const r=[];for(const p of Q){while(r.length>1&&(r.at(-1)[0]-r.at(-2)[0])*(p[1]-r.at(-2)[1])-(r.at(-1)[1]-r.at(-2)[1])*(p[0]-r.at(-2)[0])<=0)r.pop();r.push(p)}r.pop();return r};return[...h(P),...h([...P].reverse())]}
const poly=(p,h)=>{h.forEach((q,i)=>p[i?'lineTo':'moveTo'](q[0],q[1]));p.closePath()};
function penWord(t){t=t.replace(/[\u064b-\u0652\u0670\u0640]/g,'');let W=penCache.get(t);if(W!==undefined)return W;const U=[];for(let i=0;i<t.length;i++){const la=t[i]=='ل'&&/[اأإآ]/.test(t[i+1]||'');U.push({k:la?'la'+hex(t[++i]):'uni'+hex(t[i]),end:la||SINGLE.test(t[i]),la})}
 const N=U.map((u,i)=>{const r=i&&!U[i-1].end&&u.k!='uni0621',l=!u.end&&i<U.length-1&&U[i+1].k!='uni0621';return u.k+(u.la?(r?'.fina':''):r&&l?'.medi':r?'.fina':l?'.init':'')});
 if(!N.length||N.some(n=>!REED.g[n])){penCache.set(t,null);return null}
 const reh=n=>/^uni063[12]/.test(n),waw=n=>/^uni06(48|24)/.test(n),adv=N.map((n,i)=>REED.g[n].w+(N[i+1]&&reh(n)&&N[i+1]=='uni064A.init'?175:0)),tot=adv.reduce((a,b)=>a+b,0),[nw,nt,an]=REED.nib,ca=Math.cos(an*Math.PI/180),sa=Math.sin(an*Math.PI/180);
 let x=tot,len=0;const S=[],D=[];N.forEach((n,i)=>{x-=REED.g[n].w;const G=REED.g[n],own=[];for(const [f,k] of G.s){let c=[];for(let j=0;j<f.length;j+=2)c.push([f[j]+x,f[j+1]]);const join=c.at(-1)[1]==c[0][1]&&c.at(-1)[0]>c[0][0]&&c.every(q=>q[1]==c[0][1])&&k==1;if(join)c.reverse();own[join?'unshift':'push']({c,k})}
  for(const o of own){const a=nw*o.k/2,b=nt*o.k/2;o.n=[[-a,-b],[a,-b],[a,b],[-a,b]].map(([p,q])=>[p*ca-q*sa,p*sa+q*ca]);o.l=[];o.h=[];for(let j=1;j<o.c.length;j++){const p=o.c[j-1],q=o.c[j],d=Math.hypot(q[0]-p[0],q[1]-p[1]);if(d<.01)continue;o.l.push([d,p,q]);len+=d;o.h.push(hull([p,q].flatMap(e=>o.n.map(v=>[e[0]+v[0],e[1]+v[1]]))))}S.push(o)}
  for(const d of G.d)D.push([d[0]+x,d[1],d[2]]);x-=adv[i]-G.w});
 const full=new Path2D();for(const o of S)for(const h of o.h)poly(full,h);const dot=(p,[X,Y,r],s=1)=>poly(p,hull([[X-r*s,Y+r*.139*s],[X+r*.128*s,Y+r*.911*s],[X+r*s,Y-r*.139*s],[X-r*.128*s,Y-r*.911*s]]));for(const d of D)dot(full,d);
 W={w:tot,len,S,D,full,dot};penCache.set(t,W);return W}
// how much of the word is written at u (0..1); the last fifth belongs to the dots
function penPath(W,u){if(u>=1)return W.full;const p=new Path2D(),nd=W.D.length,e=nd?.8:1;let left=W.len*Math.min(1,u/e);for(const o of W.S){for(let i=0;i<o.l.length&&left>0;i++){const [d,a,b]=o.l[i];if(d<=left)poly(p,o.h[i]);else{const f=left/d,q=[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];poly(p,hull([a,q].flatMap(c=>o.n.map(v=>[c[0]+v[0],c[1]+v[1]]))))}left-=d}if(left<=0)break}
 W.D.forEach((d,i)=>{const v=(u-e)/(1-e);if(v>0)W.dot(p,d,Math.min(1,.3+v))});return p}
