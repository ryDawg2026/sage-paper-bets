/* Minute-by-minute pulse strip (PAPER ONLY: no money, no orders, no keys).
   One cell per minute of the 15-minute Kalshi-style window (minutes 1-14; the last minute is left out). At the end of each minute the board makes a paper
   call (UP or DOWN: "how will this 15-minute window finish?") using the board's own indicator logic (indicators.js: PulseIndicators.compute + groupLean) on the
   closed 1-minute Coinbase candles up to that moment. The window's open price stands in for Kalshi's strike (no Kalshi feed is used here).
   Each cell is gray until its minute completes, then green (UP) or red (DOWN). Under it: that minute's HISTORICAL HIT RATE = how often the call made at that
   minute matched how the window actually finished (close of minute 15 vs open of minute 1, Coinbase candles; this is price direction, not Kalshi's settlement).
   History = REAL replays of this same rule over real completed windows: a one-time backfill of recent Coinbase candles (about 24 h), then every new window is added
   once it completes. Counts live in localStorage (opts.key). Until a minute has MIN_N windows it says "collecting" and shows n. Nothing is invented.
   Optional FINAL call: opts.final=true adds one extra call at 12:30 (the old 14:30 "last call", moved earlier so you have time to act). */
(function(){
'use strict';
var Q=900,NC=14,FINAL=750,MIN_N=20,BF_WIN=96,WARM=30,DONE_KEEP=600;
var SAGE_AT=[300,600,780],SAGE_W={momentum:.10,volume:.12,chart:.14,revert:.06,flow:.08,strike:.40};
var WTS={trend:.35,momentum:.2,volume:.1,chart:.15,revert:.05,flow:.05,strike:.35};
var GN={trend:'price trend',momentum:'price momentum',volume:'volume',chart:'chart shape',revert:'bounce-back',flow:'order flow',strike:'distance to the window-open price'};
var O={key:'pulsestrip.v1',final:false,sage:false,sageEl:null,sageAvatar:'',getCandles:null,el:null,listEl:null,finalEl:null};
var C={},ST=null,CALLS={},sel=null,cells=[],root=null,detailEl=null,trackI=null,clockEl=null,noteEl=null,bfEl=null,lastPaint='',feedErr='',feedAt=0,bf={busy:false,done:0,total:0,err:''},started=false;
function now(){return Math.floor((window.__msNow?window.__msNow():Date.now())/1000)}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function mmss(s){s=Math.max(0,Math.round(s));return Math.floor(s/60)+':'+('0'+(s%60)).slice(-2)}
function pct(h,n){return n?Math.round(h/n*100)+'%':'—'}
/* ---------- storage ---------- */
function fresh(){var m=[];for(var i=0;i<NC;i++)m.push({n:0,h:0});return {v:1,m:m,f:{n:0,h:0},sg:[{n:0,h:0},{n:0,h:0},{n:0,h:0}],done:{},sdone:{},since:now(),bfAt:0}}
function load(){if(ST)return ST;try{var s=JSON.parse(localStorage.getItem(O.key)||'null');if(s&&s.v===1&&s.m&&s.m.length===NC){if(!s.f)s.f={n:0,h:0};if(!s.done)s.done={};if(!s.sg)s.sg=[{n:0,h:0},{n:0,h:0},{n:0,h:0}];if(!s.sdone)s.sdone={};ST=s;return ST}}catch(e){}ST=fresh();return ST}
function save(){try{[ST.done,ST.sdone].forEach(function(d){var ks=Object.keys(d);if(ks.length>DONE_KEEP){ks.map(Number).sort(function(a,b){return a-b}).slice(0,ks.length-DONE_KEEP).forEach(function(k){delete d[k]})}});localStorage.setItem(O.key,JSON.stringify(ST))}catch(e){}}
/* ---------- candles ---------- */
function addCandles(arr){(arr||[]).forEach(function(k){if(k&&isFinite(k.t+k.o+k.c)&&k.t%60===0)C[k.t]={t:k.t,o:k.o,h:k.h,l:k.l,c:k.c,v:k.v}})}
function J(u,ms){var c=new AbortController(),to=setTimeout(function(){c.abort()},ms||10000);return fetch(u,{signal:c.signal,cache:'no-store'}).then(function(r){clearTimeout(to);if(!r.ok)throw new Error('HTTP '+r.status);return r.json()},function(e){clearTimeout(to);throw e})}
function conv(d){return d.map(function(k){return {t:k[0],o:k[3],h:k[2],l:k[1],c:k[4],v:k[5]}})}
function pollOwn(){return J('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60').then(function(d){addCandles(conv(d));feedErr='';feedAt=now()},function(e){feedErr=(e&&e.name==='AbortError')?'timeout':'network'})}
function pull(){if(O.getCandles){try{var a=O.getCandles()||[];if(a.length){addCandles(a);feedAt=now();feedErr='';return Promise.resolve()}}catch(e){}}return pollOwn()}
function iso(t){return new Date(t*1000).toISOString().replace(/\.\d+Z$/,'Z')}
function sleep(ms){return new Promise(function(r){setTimeout(r,ms)})}
function backfill(){
  var s=load(),t=now();if(bf.busy||t-(s.bfAt||0)<600)return;
  var W0=Math.floor(t/Q)*Q,enough=Object.keys(s.done).length>=BF_WIN-6&&(!O.sage||Object.keys(s.sdone).length>=BF_WIN-6);if(enough)return;
  bf.busy=true;bf.err='';s.bfAt=t;save();var top=Math.floor(t/60)*60,pages=Math.ceil((BF_WIN*15+WARM+30)/300),p=0;
  function step(){if(p>=pages)return Promise.resolve();var end=top-p*300*60,start=end-300*60;p++;
    return J('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start='+iso(start)+'&end='+iso(end),12000).then(function(d){addCandles(conv(d))}).then(function(){return sleep(450)}).then(step)}
  return step().catch(function(e){bf.err='history feed unavailable ('+((e&&e.message)||'error')+')'}).then(function(){
    var list=[];for(var W=W0-BF_WIN*Q;W<W0;W+=Q)list.push(W);bf.total=list.length;bf.done=0;
    return new Promise(function(res){var i=0;(function nxt(){if(i>=list.length){res();return}recordWindow(list[i],true);i++;bf.done=i;if(i%6===0)paint();setTimeout(nxt,0)})()})
  }).then(function(){bf.busy=false;save();paint()},function(){bf.busy=false})}
/* ---------- the call rule ---------- */
function closedSlice(t){var out=[],n=0;for(var x=Math.floor(t/60)*60-60;n<260&&x>t-60*400;x-=60){var c=C[x];if(c){out.unshift(c);n++}}return out}
/* turn a signal's own description (it quotes the live numbers) into one short plain clause: nothing is added, long tails are trimmed */
function brief(sig){var d=String(sig.desc).replace(/\s*\(my rough estimate\)/,'').replace(/[.\s]+$/,''),m;
  if(sig.k==='strike'&&(m=/^Price is (\$[\d,]+) (above|below) the strike with ([\d:]+) left: that is ([\d.]+)× the typical swing left.*?roughly a (\d+)% chance of finishing (above|below) it/.exec(d)))
    return 'Price is '+m[1]+' '+m[2]+' the round-open price with '+m[3]+' left (about '+m[4]+'× the typical swing left), roughly a '+m[5]+'% chance it finishes '+m[6]+' it';
  d=d.replace(/\bthe strike\b/g,'the round-open price');
  if(d.length>140){var cut=Math.max(d.lastIndexOf(';',140),d.lastIndexOf(' — ',140),d.lastIndexOf(', ',140));d=cut>60?d.slice(0,cut):d.slice(0,d.lastIndexOf(' ',140))}
  return d}
function callAt(W,at,prof){var WT=prof||WTS;
  var o0=C[W],P=window.PulseIndicators;if(!o0||!P)return null;var strike=o0.o,cb=closedSlice(at);if(cb.length<26)return null;
  var v;try{v=P.compute({now:at,W:W,strike:strike,kmid:NaN,cb:cb,bn:[],g:null,ctx:{book:NaN},fut:null})}catch(e){return null}
  if(!v||!v.ok)return null;var L=P.groupLean(v.signals),ws=0,sc=0,g;
  for(g in WT)if(L[g]&&L[g].n>0)ws+=WT[g];if(!ws)return null;
  for(g in WT)if(L[g]&&L[g].n>0)sc+=WT[g]/ws*L[g].lean;
  var dir=sc>0?'UP':sc<0?'DOWN':(v.px>=strike?'UP':'DOWN'),sg=dir==='UP'?1:-1;
  var rows=v.signals.filter(function(s){return !s.na&&WT[s.group]&&L[s.group]&&L[s.group].n>0&&Math.abs(s.vote)>=0.05}).map(function(s){return {s:s,c:WT[s.group]/ws*s.vote/L[s.group].n}});
  function top(same,n){return rows.filter(function(r){return (r.c*sg>0)===same}).sort(function(a,b){return Math.abs(b.c)-Math.abs(a.c)}).slice(0,n).map(function(r){return brief(r.s)})}
  var a=Math.abs(sc),word=a<0.08?'a very slight lean':a<0.2?'a modest lean':a<0.4?'a clear lean':'a strong lean';
  return {dir:dir,sc:+sc.toFixed(3),word:word,px:v.px,strike:strike,why:top(true,2),against:top(false,1),at:at}}
function windowOutcome(W){var a=C[W],b=C[W+Q-60];if(!a||!b)return null;return b.c>a.o?'UP':b.c<a.o?'DOWN':'FLAT'}
function recordWindow(W,quiet){
  var s=load(),needM=!s.done[W],needS=O.sage&&!s.sdone[W];if(!needM&&!needS)return false;var out=windowOutcome(W);if(!out)return false;
  var warm=0;for(var x=W-60;x>=W-WARM*60;x-=60)if(C[x])warm++;if(warm<26)return false;
  if(needM)s.done[W]=1;if(needS)s.sdone[W]=1;if(out==='FLAT'){if(!quiet)save();return true}
  if(needM){for(var k=0;k<NC;k++){var c=callAt(W,W+60*(k+1));if(c){s.m[k].n++;if(c.dir===out)s.m[k].h++}}
    if(O.final){var f=callAt(W,W+FINAL);if(f){s.f.n++;if(f.dir===out)s.f.h++}}}
  if(needS){for(var i=0;i<3;i++){var sc=callAt(W,W+SAGE_AT[i],SAGE_W);if(sc){s.sg[i].n++;if(sc.dir===out)s.sg[i].h++}}}
  if(!quiet)save();return true}
function tryRecord(){var t=now(),W=Math.floor(t/Q)*Q,ch=false;for(var i=1;i<=4;i++){if(recordWindow(W-i*Q,true))ch=true}if(ch)save()}
/* ---------- state for the page ---------- */
function liveCall(W,k,at){var key=W+':'+k;if(!CALLS[key]){var c=callAt(W,at);if(!c)return null;CALLS[key]=c}return CALLS[key]}
function liveSage(W,i){var key=W+':s'+i;if(!CALLS[key]){var c=callAt(W,W+SAGE_AT[i],SAGE_W);if(!c)return null;CALLS[key]=c}return CALLS[key]}
function state(){
  var t=now(),W=Math.floor(t/Q)*Q,el=t-W,s=load(),cs=[],cur=Math.min(NC-1,Math.floor(el/60)),px=NaN,op=C[W]?C[W].o:NaN;
  var last=null;for(var x=Math.floor(t/60)*60;x>t-600;x-=60)if(C[x]){last=C[x];break}if(last)px=last.c;
  for(var k=0;k<NC;k++){var at=W+60*(k+1),done=t>=at;cs.push({k:k,at:at,done:done,cur:!done&&k===cur&&el<NC*60+60,call:done?liveCall(W,k,at):null,n:s.m[k].n,h:s.m[k].h})}
  var fin=null;if(O.final){var fd=t>=W+FINAL;fin={at:W+FINAL,done:fd,call:fd?liveCall(W,'f',W+FINAL):null,n:s.f.n,h:s.f.h}}
  var sage=null;if(O.sage){sage=SAGE_AT.map(function(a,i){var d=t>=W+a;return {i:i,at:W+a,sec:a,done:d,call:d?liveSage(W,i):null,n:s.sg[i].n,h:s.sg[i].h}})}
  var rn=0,rh=0;s.m.forEach(function(m){rn+=m.n;rh+=m.h});
  return {W:W,now:t,elapsed:el,left:W+Q-t,px:px,open:op,cells:cs,final:fin,sage:sage,rec:{n:rn,h:rh,windows:Object.keys(s.done).length,fn:s.f.n,fh:s.f.h},bf:{busy:bf.busy,done:bf.done,total:bf.total,err:bf.err},feedErr:feedErr,feedAt:feedAt,minN:MIN_N,candles:C}}
/* ---------- drawing ---------- */
var CSS='.ms{--msu:var(--up,#2fd18b);--msd:var(--dn,#ff5d73);--msa:var(--acc,#ffa63d);--msl:var(--line,#4d3d31);--msm:var(--mut,#c9b8a8)}'
+'.ms-head{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:baseline;margin-bottom:10px}.ms-head b{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--msm);font-weight:600}.ms-sub{font-size:12.5px;color:var(--msm)}.ms-clock{margin-left:auto;font-variant-numeric:tabular-nums;font-size:13px;color:var(--msa)}'
+'.ms-strip{display:grid;grid-template-columns:repeat(14,minmax(0,1fr));gap:clamp(3px,.7vw,8px);width:100%}'
+'.ms-cell{position:relative;overflow:hidden;font:inherit;color:inherit;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;padding:7px 1px 6px;min-height:92px;border-radius:12px;border:1px solid var(--msl);background:repeating-linear-gradient(135deg,rgba(255,255,255,.035) 0 6px,rgba(255,255,255,.012) 6px 12px);cursor:pointer;transition:transform .18s,border-color .25s,background .4s,box-shadow .4s}'
+'.ms-cell:hover{transform:translateY(-2px)}.ms-cell:focus-visible{outline:2px solid var(--msa);outline-offset:2px}.ms-cell.sel{border-color:#fff8}'
+'.ms-min{font-style:normal;font-size:10.5px;color:var(--msm);letter-spacing:.04em}.ms-arrow{font-size:clamp(17px,2.6vw,27px);line-height:1.05;color:#7c6c60}.ms-hr{font-size:clamp(11px,1.5vw,14px);font-weight:700;font-variant-numeric:tabular-nums}.ms-n{font-size:clamp(8.5px,1.1vw,10.5px);color:var(--msm);font-variant-numeric:tabular-nums;line-height:1.15;text-align:center}'
+'.ms-cell.up{background:linear-gradient(180deg,rgba(47,209,139,.34),rgba(47,209,139,.12));border-color:rgba(47,209,139,.7);box-shadow:0 0 14px rgba(47,209,139,.18)}.ms-cell.up .ms-arrow{color:var(--msu)}'
+'.ms-cell.dn{background:linear-gradient(180deg,rgba(255,93,115,.34),rgba(255,93,115,.12));border-color:rgba(255,93,115,.7);box-shadow:0 0 14px rgba(255,93,115,.18)}.ms-cell.dn .ms-arrow{color:var(--msd)}'
+'.ms-cell.up::after,.ms-cell.dn::after{content:"";position:absolute;top:0;bottom:0;width:40%;left:-60%;background:linear-gradient(100deg,transparent,rgba(255,255,255,.16),transparent);animation:msshine 4.5s ease-in-out infinite}'
+'.ms-cell.cur{border-color:var(--msa);animation:mscur 1.4s ease-in-out infinite}.ms-cell.cur .ms-arrow{animation:msdots 1.2s steps(3,end) infinite}'
+'.ms-cell.pop{animation:mspop .7s cubic-bezier(.2,1.4,.4,1)}.ms-prog{position:absolute;left:0;bottom:0;height:3px;background:var(--msa);width:0;border-radius:0 3px 3px 0;transition:width 1s linear}'
+'@keyframes mspop{0%{transform:scale(.55) rotate(-4deg);opacity:.2}60%{transform:scale(1.1)}100%{transform:none;opacity:1}}@keyframes mscur{0%,100%{box-shadow:0 0 0 0 rgba(255,166,61,.0)}50%{box-shadow:0 0 0 4px rgba(255,166,61,.28)}}@keyframes msshine{0%,55%{left:-60%}100%{left:130%}}@keyframes msdots{0%{opacity:.25}50%{opacity:1}100%{opacity:.25}}'
+'.ms-track{position:relative;height:6px;background:rgba(0,0,0,.3);border-radius:99px;margin:12px 2px 4px}.ms-track i{position:absolute;left:0;top:0;bottom:0;border-radius:99px;background:linear-gradient(90deg,var(--msa),#ffd35e);transition:width 1s linear}.ms-track em{position:absolute;top:-4px;width:2px;height:14px;background:#ffd35e;border-radius:2px}.ms-track em::after{content:"12:30 final call";position:absolute;top:15px;left:-30px;width:62px;text-align:center;font-style:normal;font-size:10px;color:#ffd35e;white-space:nowrap}'
+'.ms-detail{margin-top:12px;padding:10px 12px;border-radius:12px;background:rgba(0,0,0,.2);border:1px solid var(--msl);font-size:14px;min-height:48px}.ms-detail b.up{color:var(--msu)}.ms-detail b.dn{color:var(--msd)}.ms-detail small{color:var(--msm)}'
+'.ms-note{margin-top:8px;font-size:12px;color:var(--msm)}.ms-bf{color:var(--msa)}'
+'.ms-list{display:flex;flex-direction:column;gap:7px}.ms-row{display:grid;grid-template-columns:54px 70px 1fr 96px;gap:10px;align-items:start;padding:9px 11px;border-radius:12px;border:1px solid var(--msl);background:rgba(0,0,0,.14);font-size:14px}.ms-row.pend{opacity:.55}.ms-row.fin{border-color:#ffd35e;background:rgba(255,211,94,.07)}.ms-row .rm{font-weight:700;font-variant-numeric:tabular-nums}.ms-row .rm small{display:block;font-weight:400;color:var(--msm);font-size:11px}'
+'.ms-pill{display:inline-block;padding:2px 9px;border-radius:99px;font-weight:700;font-size:13px;text-align:center}.ms-pill.up{background:rgba(47,209,139,.18);color:var(--msu);border:1px solid rgba(47,209,139,.55)}.ms-pill.dn{background:rgba(255,93,115,.18);color:var(--msd);border:1px solid rgba(255,93,115,.55)}.ms-pill.gr{color:var(--msm);border:1px dashed var(--msl)}'
+'.ms-row .rw{color:#efe2d4;line-height:1.4}.ms-row .rw small{color:var(--msm);display:block;margin-top:3px}.ms-row .rh{text-align:right;font-variant-numeric:tabular-nums}.ms-row .rh b{font-size:15px}.ms-row .rh small{display:block;color:var(--msm);font-size:11px}'
+'@media(max-width:640px){.ms-strip{gap:2px}.ms-cell{min-height:78px;border-radius:7px;padding:6px 0 5px}.ms-mw{display:none}.ms-min{font-size:10px}.ms-hr{font-size:9.5px!important;letter-spacing:-.4px}.ms-n{font-size:7.5px!important;letter-spacing:-.3px}.ms-collect{font-size:7px;letter-spacing:-.3px}.ms-row{grid-template-columns:44px 58px 1fr;}.ms-row .rh{grid-column:1/-1;text-align:left}.ms-row .rh small{display:inline;margin-left:6px}}'
+'.ms-cell.ms-sg::before{content:"S";position:absolute;top:3px;right:4px;width:13px;height:13px;border-radius:50%;background:#c9a3ff;color:#2a1a4a;font-size:9px;font-weight:800;line-height:13px;text-align:center}'
+'.sg-who{display:flex;gap:10px;align-items:center;margin-bottom:10px}.sg-who b{font-size:16px;color:#c9a3ff}.sg-who small{display:block;color:var(--msm);font-size:12.5px}.sg-av svg{width:44px;height:44px;display:block}'
+'.sg-calls{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.sg-call{padding:9px 11px;border-radius:12px;border:1px solid rgba(201,163,255,.45);background:rgba(201,163,255,.06);font-size:13.5px}.sg-call.pend{opacity:.55}.sg-top{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;margin-bottom:5px}.sg-top>b{font-variant-numeric:tabular-nums;font-size:15px}.sg-hr{margin-left:auto;font-size:12px;color:var(--msm);font-variant-numeric:tabular-nums}.sg-hr b{color:var(--tx,#fdf3e8);font-size:14px}.sg-why{color:#efe2d4;line-height:1.4}.sg-why small{color:var(--msm)}'
+'@media(max-width:760px){.sg-calls{grid-template-columns:1fr}}'
+'@media(prefers-reduced-motion:reduce){.ms *,.ms *::after{animation:none!important;transition:none!important}}';
function cellHr(c){return c.n>=MIN_N?'<b class="ms-hr-v">'+pct(c.h,c.n)+'</b>':'<span class="ms-collect">collecting</span>'}
function build(){
  if(!document.getElementById('ms-css')){var st=document.createElement('style');st.id='ms-css';st.textContent=CSS;document.head.appendChild(st)}
  root.classList.add('ms');
  root.innerHTML='<div class="ms-head"><b>⏱ Minute-by-minute pulse</b><span class="ms-sub">one paper call per minute from the board’s indicator signals · gray until the minute is done · green = UP, red = DOWN</span><span class="ms-clock" aria-live="off"></span></div>'
   +'<div class="ms-strip" role="list" aria-label="One-minute pulse strip, minutes 1 to 14"></div><div class="ms-track"><i></i>'+(O.final?'<em style="left:'+(FINAL/Q*100)+'%"></em>':'')+'</div>'
   +'<div class="ms-detail" aria-live="polite"></div><div class="ms-note"></div>';
  var strip=root.querySelector('.ms-strip');cells=[];
  for(var k=0;k<NC;k++){var b=document.createElement('button');b.type='button';b.className='ms-cell';b.setAttribute('role','listitem');b.setAttribute('data-k',k);
    b.innerHTML='<i class="ms-min"><span class="ms-mw">min </span>'+(k+1)+'</i><span class="ms-arrow">·</span><span class="ms-hr"></span><small class="ms-n"></small><u class="ms-prog"></u>';
    b.addEventListener('click',function(){var kk=+this.getAttribute('data-k');sel=sel===kk?null:kk;lastPaint='';paint()});strip.appendChild(b);cells.push({el:b,sig:''})}
  detailEl=root.querySelector('.ms-detail');trackI=root.querySelector('.ms-track i');clockEl=root.querySelector('.ms-clock');noteEl=root.querySelector('.ms-note')}
function whyText(c,withAgainst,short){if(!c)return 'Not enough candle data yet to make this call.';
  var h=(short?'':'<b class="'+(c.dir==='UP'?'up':'dn')+'">'+(c.dir==='UP'?'▲ UP':'▼ DOWN')+'</b> ')+'<small>('+c.word+')</small> — '+(c.why.length?esc(c.why.join('; ')):'the signals were close to even, so I went with the side of the window-open price')+'.';
  if(withAgainst&&c.against.length)h+=' <small>Pulling the other way: '+esc(c.against[0])+'.</small>';return h}
function hrText(n,h){return n>=MIN_N?'<b>'+pct(h,n)+'</b><small>right in '+h+' of '+n+' windows</small>':'<b>collecting</b><small>n = '+n+' of '+MIN_N+' windows needed</small>'}
function paint(){
  if(!root)return;var s=state(),curSel=sel;
  var auto=null;for(var i=NC-1;i>=0;i--)if(s.cells[i].done){auto=i;break}
  var showK=curSel!=null?curSel:auto;
  s.cells.forEach(function(c,i){var ce=cells[i],cl='ms-cell'+(c.done&&c.call?(c.call.dir==='UP'?' up':' dn'):'')+(c.cur?' cur':'')+(showK===i?' sel':'');
    var sig=[c.done,c.call&&c.call.dir,c.cur,showK===i,c.n,c.h].join('|');if(sig!==ce.sig){var was=ce.sig;ce.sig=sig;ce.el.className=cl+((was&&was.split('|')[0]==='false'&&c.done&&c.call)?' pop':'');
      ce.el.querySelector('.ms-arrow').textContent=c.done&&c.call?(c.call.dir==='UP'?'▲':'▼'):(c.cur?'…':'·');
      ce.el.querySelector('.ms-hr').innerHTML=cellHr(c);ce.el.querySelector('.ms-n').textContent=c.n>=MIN_N?'n='+c.n:'n='+c.n;
      ce.el.classList.toggle('ms-sg',O.sage&&(i===4||i===9||i===12));ce.el.title=(O.sage&&(i===4||i===9||i===12)?'Sage also calls here · ':'')+'Minute '+(i+1)+' call (made at '+mmss(60*(i+1))+'): '+(c.done&&c.call?c.call.dir:'not yet')+' · history: '+(c.n>=MIN_N?pct(c.h,c.n)+' right, n='+c.n:'collecting, n='+c.n)}
    ce.el.querySelector('.ms-prog').style.width=c.cur?Math.min(100,((s.elapsed-60*i)/60*100)).toFixed(0)+'%':'0'});
  trackI.style.width=Math.min(100,s.elapsed/Q*100).toFixed(1)+'%';clockEl.textContent='window time '+mmss(Math.min(Q,s.elapsed))+' · ends in '+mmss(s.left);
  var d='';if(showK==null)d='<small>The first call lands at the end of minute 1 ('+mmss(60)+'). Tap any cell to see why it was called.</small>';
  else{var c=s.cells[showK];d='<small>Minute '+(showK+1)+' call, made at '+mmss(60*(showK+1))+':</small> '+whyText(c.call,true)+'<br><small>History for this minute: '+(c.n>=MIN_N?'<b>'+pct(c.h,c.n)+'</b> of its calls matched how the window finished (n = '+c.n+' windows).':'collecting — n = '+c.n+' windows so far; I only show a percentage from '+MIN_N+'.')+'</small>'}
  if(detailEl._h!==d){detailEl.innerHTML=d;detailEl._h=d}
  var note='Hit rate = how often that minute’s call matched the 15-minute window’s final direction (Coinbase price, not Kalshi’s settlement). Real replays of the same rule over recent completed windows, growing each window · paper only, no edge is guaranteed.';
  if(s.bf.busy)note='<span class="ms-bf">Loading recent history to fill the hit rates… '+s.bf.done+' / '+s.bf.total+' windows replayed.</span> '+note;else if(s.bf.err)note='<span class="ms-bf">'+esc(s.bf.err)+'.</span> '+note;
  if(s.feedErr)note='<span class="ms-bf">Price feed hiccup ('+esc(s.feedErr)+'), retrying.</span> '+note;
  if(noteEl._h!==note){noteEl.innerHTML=note;noteEl._h=note}
  if(O.listEl)paintList(s);if(O.finalEl)paintFinal(s);if(O.sage&&O.sageEl)paintSage(s);
  try{window.dispatchEvent(new CustomEvent('minstrip',{detail:s}))}catch(e){}
}
function paintList(s){
  var h='';s.cells.forEach(function(c,i){
    if(O.final&&i===12&&s.final){h+=finRow(s)}
    var st=c.done?(c.call?(c.call.dir==='UP'?'up':'dn'):'gr'):'gr';
    h+='<div class="ms-row'+(c.done?'':' pend')+'" data-k="'+i+'"><div class="rm">min '+(i+1)+'<small>at '+mmss(60*(i+1))+'</small></div><div><span class="ms-pill '+st+'">'+(c.done&&c.call?(c.call.dir==='UP'?'▲ UP':'▼ DOWN'):c.cur?'…':'wait')+'</span></div>'
     +'<div class="rw">'+(c.done?whyText(c.call,true,true):'<small>This call is made at '+mmss(60*(i+1))+' into the window.</small>')+'</div>'
     +'<div class="rh">'+hrText(c.n,c.h)+'</div></div>'});
  if(O.listEl._h!==h){O.listEl.innerHTML=h;O.listEl._h=h}}
function finRow(s){var f=s.final,st=f.done&&f.call?(f.call.dir==='UP'?'up':'dn'):'gr';
  return '<div class="ms-row fin'+(f.done?'':' pend')+'"><div class="rm">12:30<small>final call</small></div><div><span class="ms-pill '+st+'">'+(f.done&&f.call?(f.call.dir==='UP'?'▲ UP':'▼ DOWN'):'wait')+'</span></div>'
   +'<div class="rw">'+(f.done?whyText(f.call,true,true):'<small>The final call is made at 12:30 (it used to be at 14:30; moved earlier so there is time to act on it).</small>')+'</div><div class="rh">'+hrText(f.n,f.h)+'</div></div>'}
function paintFinal(s){var f=s.final;if(!f)return;var st=f.done&&f.call?(f.call.dir==='UP'?'up':'dn'):'gr',h='<div class="ms-row fin" style="border-width:2px"><div class="rm">12:30<small>final call</small></div><div><span class="ms-pill '+st+'">'+(f.done&&f.call?(f.call.dir==='UP'?'▲ UP':'▼ DOWN'):'in '+mmss(f.at-s.now))+'</span></div><div class="rw">'+(f.done?whyText(f.call,true,true):'<small>Waiting for 12:30 into this window. This is the old 14:30 last call, moved earlier so there is time to act on it.</small>')+'</div><div class="rh">'+hrText(f.n,f.h)+'</div></div>';
  if(O.finalEl._h!==h){O.finalEl.innerHTML=h;O.finalEl._h=h}}
function paintSage(s){
  var h='<div class="sg-who"><span class="sg-av">'+O.sageAvatar+'</span><div><b>Sage</b><small>the careful one · I wait for the gap to the round-open price to confirm · calls at minutes 5, 10 and 13</small></div></div><div class="sg-calls">';
  s.sage.forEach(function(c){var st=c.done&&c.call?(c.call.dir==='UP'?'up':'dn'):'gr';
    h+='<div class="sg-call'+(c.done?'':' pend')+'"><div class="sg-top"><b>'+mmss(c.sec)+'</b><span class="ms-pill '+st+'">'+(c.done&&c.call?(c.call.dir==='UP'?'▲ UP':'▼ DOWN'):'in '+mmss(c.at-s.now))+'</span><span class="sg-hr">'+(c.n>=MIN_N?'<b>'+pct(c.h,c.n)+'</b> right <small>n = '+c.n+'</small>':'<b>collecting</b> <small>n = '+c.n+'</small>')+'</span></div>'
     +'<div class="sg-why">'+(c.done?whyText(c.call,true,true):'<small>Sage makes this call at '+mmss(c.sec)+' into the round.</small>')+'</div></div>'});
  h+='</div>';if(O.sageEl._h!==h){O.sageEl.innerHTML=h;O.sageEl._h=h}}
function init(opts){
  if(started)return;started=true;for(var k in opts)O[k]=opts[k];
  root=typeof O.el==='string'?document.querySelector(O.el):O.el;if(!root)return;
  if(typeof O.listEl==='string')O.listEl=document.querySelector(O.listEl);if(typeof O.finalEl==='string')O.finalEl=document.querySelector(O.finalEl);if(typeof O.sageEl==='string')O.sageEl=document.querySelector(O.sageEl);
  load();build();
  var go=function(){pull().then(function(){tryRecord();paint();backfill()})};go();
  setInterval(function(){paint()},1000);setInterval(function(){pull().then(tryRecord)},O.getCandles?5000:10000);
  document.addEventListener('visibilitychange',function(){if(!document.hidden)go()});
}
window.MinStrip={init:init,state:state,callAt:callAt,recordWindow:recordWindow,_C:C,_load:load,_reset:function(){ST=null;try{localStorage.removeItem(O.key)}catch(e){}},CONST:{MIN_N:MIN_N,FINAL:FINAL,NC:NC}};
})();
