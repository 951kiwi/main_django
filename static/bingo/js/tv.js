(() => {
 const $=s=>document.querySelector(s), board=$("#number-board");
 let state=null,busy=false,pinballBusy=false,pinballResultNumber=null;
 const digitSegments={0:"abcdef",1:"bc",2:"abged",3:"abgcd",4:"fgbc",5:"afgcd",6:"afgecd",7:"abc",8:"abcdefg",9:"abfgcd"};
 const digitMarkup=active=>'<i class="seg-digit">'+"abcdefg".split("").map(seg=>'<b class="seg '+(active.includes(seg)?seg+" on":seg)+'"></b>').join("")+'<b class="seg dp"></b></i>';
 const renderFullNumber=value=>String(value).split("").map(d=>digitMarkup(digitSegments[d]||"")).join("");
 const csrf=()=>document.cookie.split("; ").find(x=>x.startsWith("csrftoken="))?.split("=")[1]||"";
 const toast=m=>{const e=$("#toast");e.textContent=m;e.classList.add("show");setTimeout(()=>e.classList.remove("show"),2200)};
 async function api(url,opt={}){const token=csrf()||document.querySelector("[name=csrfmiddlewaretoken]")?.value||"";const r=await fetch(url,{...opt,headers:{"Content-Type":"application/json","X-CSRFToken":token,...(opt.headers||{})}});const raw=await r.text();let d={};try{d=raw?JSON.parse(raw):{}}catch(_){d={error:raw.slice(0,160)}}if(!r.ok)throw Error(d.error||("通信エラー（HTTP "+r.status+"）"));return d}
 // Six softly glowing, randomly drifting orbs for special-mode backgrounds.
 const orbCanvas=document.createElement("canvas");orbCanvas.id="mode-orbs";
 document.body.insertBefore(orbCanvas,document.body.firstChild);
 const orbCtx=orbCanvas.getContext("2d");let orbFrame=0,orbMode="default",orbs=[];
 const orbPalettes={
  pinball:["#a855f7","#7c3aed","#c084fc","#9333ea","#d946ef","#6d28d9"],
  half:["#22c55e","#14b8a6","#86efac","#0d9488","#a3e635","#2dd4bf"],
  peek:["#0ea5e9","#2563eb","#38bdf8","#06b6d4","#60a5fa","#22d3ee"],
  third:["#ec4899","#a855f7","#fb7185","#c026d3","#f472b6","#8b5cf6"]
 };
 function resizeOrbs(){
  const dpr=Math.min(window.devicePixelRatio||1,2);
  orbCanvas.width=Math.round(innerWidth*dpr);orbCanvas.height=Math.round(innerHeight*dpr);
  orbCanvas.style.width=innerWidth+"px";orbCanvas.style.height=innerHeight+"px";
  orbCtx.setTransform(dpr,0,0,dpr,0,0);
 }
 function setOrbMode(mode){
  orbMode=mode||"default";
  if(orbMode==="default"){orbCanvas.style.opacity="0";orbs=[];return}
  const colors=orbPalettes[orbMode]||orbPalettes.third;
  orbs=colors.map(color=>({x:Math.random()*innerWidth,y:Math.random()*innerHeight,
   r:75+Math.random()*115,vx:(Math.random()-.5)*3.2,vy:(Math.random()-.5)*2.8,
   color,phase:Math.random()*6.28}));
  orbCanvas.style.opacity=".9";
  if(!orbFrame)drawOrbs();
 }
 function drawOrbs(){
  orbFrame=requestAnimationFrame(drawOrbs);
  if(orbMode==="default"){orbCtx.clearRect(0,0,innerWidth,innerHeight);return}
  orbCtx.clearRect(0,0,innerWidth,innerHeight);
  for(const o of orbs){
   o.x+=o.vx+Math.sin(o.phase)*.12;o.y+=o.vy+Math.cos(o.phase)*.1;o.phase+=.035;
   if(o.x<-o.r)o.x=innerWidth+o.r;if(o.x>innerWidth+o.r)o.x=-o.r;
   if(o.y<-o.r)o.y=innerHeight+o.r;if(o.y>innerHeight+o.r)o.y=-o.r;
   const g=orbCtx.createRadialGradient(o.x,o.y,0,o.x,o.y,o.r);
   g.addColorStop(0,o.color+"66");g.addColorStop(.48,o.color+"2c");g.addColorStop(1,o.color+"00");
   orbCtx.fillStyle=g;orbCtx.beginPath();orbCtx.arc(o.x,o.y,o.r,0,Math.PI*2);orbCtx.fill();
  }
 }
 window.addEventListener("resize",resizeOrbs);resizeOrbs();
 // Special-mode celebration overlay. Lightweight canvas particles; no external assets.
 const fx=document.createElement("canvas");fx.id="fireworks-layer";document.body.appendChild(fx);
 const fxctx=fx.getContext("2d");let particles=[],fxFrame=0;
 function resizeFx(){fx.width=window.innerWidth*devicePixelRatio;fx.height=window.innerHeight*devicePixelRatio;fx.style.width="100vw";fx.style.height="100vh";fxctx.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0)}
 window.addEventListener("resize",resizeFx);resizeFx();
 function fireworks(mode){
  if(mode==="default")return;
  const palettes={pinball:["#ffd166","#ff6b6b","#70e1ff"],half:["#7cf7c5","#65a7ff","#fff08a"],peek:["#b8ff7a","#8bf5ff","#ffffff"],third:["#ff9de2","#ffd166","#a9a0ff"]};
  const colors=palettes[mode]||palettes.third;
  const w=window.innerWidth,h=window.innerHeight;
  for(let burst=0;burst<4;burst++){
   const ox=w*(.18+Math.random()*.64),oy=h*(.12+Math.random()*.34);
   for(let i=0;i<42;i++){const a=Math.PI*2*i/42+Math.random()*.12,s=1.4+Math.random()*4.2;particles.push({x:ox,y:oy,vx:Math.cos(a)*s,vy:Math.sin(a)*s,life:55+Math.random()*25,max:80,color:colors[Math.floor(Math.random()*colors.length)],size:1.5+Math.random()*2.8})}
  }
  if(!fxFrame)animateFx();
 }
 function animateFx(){
  fxFrame=requestAnimationFrame(animateFx);fxctx.clearRect(0,0,window.innerWidth,window.innerHeight);
  particles=particles.filter(p=>p.life>0);
  for(const p of particles){p.x+=p.vx;p.y+=p.vy;p.vy+=.035;p.vx*=.992;p.life--;fxctx.globalAlpha=Math.max(0,p.life/p.max);fxctx.fillStyle=p.color;fxctx.beginPath();fxctx.arc(p.x,p.y,p.size,0,Math.PI*2);fxctx.fill()}
  fxctx.globalAlpha=1;if(!particles.length){cancelAnimationFrame(fxFrame);fxFrame=0;fxctx.clearRect(0,0,window.innerWidth,window.innerHeight)}
 }
 function render(d){
  state=d;
  document.body.dataset.mode=d.mode||"default";
  if(orbMode!==(d.mode||"default"))setOrbMode(d.mode||"default");
  const reloadCount=$("#reload-count");
  if(reloadCount)reloadCount.textContent=d.mode==="default"?"∞":String(d.reloads_remaining??0);
  const nextButton=$("#next-cards");
  if(nextButton){const revealedNow=(d.cards||[]).some(c=>c.revealed);nextButton.disabled=!revealedNow&&!d.drawn_this_set&&pinballResultNumber===null&&d.mode!=="default"&&Number(d.reloads_remaining||0)<=0;nextButton.title=nextButton.disabled?"リロード回数がありません":(revealedNow||d.drawn_this_set?"次のカードセットへ":"カードを再配置");}
  $("#mode-label").textContent=({default:"DEFAULT",pinball:"MODE 1 · PINBALL",half:"MODE 2 · HALF & HALF",peek:"MODE 3 · PEEK CARD",third:"MODE 4 · 1/3 GAME"})[d.mode]||d.mode;
  $("#pinball-panel").classList.toggle("hidden",d.mode!=="pinball");
  $("#half-panel").classList.toggle("hidden",d.mode!=="half");
  $("#pinball-range").textContent=(d.pinball_range||"1-15").replace("-"," – ");
  $("#half-range-label").textContent=(d.half_range||"1-35").replace("-"," – ");
  const revealed=(d.cards||[]).some(c=>c.revealed);
  document.querySelectorAll(".playing-card").forEach(el=>{
   const slot=+el.dataset.slot,card=d.cards.find(x=>x.slot===slot);
   el.classList.toggle("revealed",!!card?.revealed);
   el.classList.toggle("locked",revealed&&!card?.revealed);
   el.querySelector(".card-number").innerHTML=card?.revealed?renderFullNumber(card.number):"?";
   const peekEl=el.querySelector(".peek-number");
   peekEl.innerHTML=(d.mode==="peek"&&!card?.revealed&&Array.isArray(card?.peek))?card.peek.map(digitMarkup).join(""):"";
   el.querySelector(".card-back small").textContent=card?.revealed?"OPEN":(revealed?"WAIT":"PRESS "+slot);
   peekEl.classList.toggle("peek-digit",d.mode==="peek"&&!card?.revealed);
   const candidates=el.querySelector(".candidate-numbers");
   if(candidates){
    const list=d.mode==="third"&&!card?.revealed&&Array.isArray(card?.candidates)?card.candidates:null;
    candidates.textContent=list&&list.length?"候補 "+list.join(" · "):"";
    candidates.classList.remove("is-overflowing");
   }
  });
  requestAnimationFrame(()=>{
   document.querySelectorAll(".candidate-numbers").forEach(el=>{
    const hasText=!!el.textContent.trim();
    const overflow=hasText&&(el.scrollHeight>el.clientHeight+1||el.scrollWidth>el.clientWidth+1);
    el.classList.toggle("is-overflowing",overflow);
   });
  });
  const drawn=new Set(d.drawn_numbers||[]);board.innerHTML="";
  for(let n=1;n<=75;n++){const e=document.createElement("div");e.className="number-cell"+(drawn.has(n)?" drawn":"");e.textContent=n;board.appendChild(e)}
  const slots=$("#pinball-slots");
  if(slots){
   slots.innerHTML="";
   const low=Number((d.pinball_range||"1-15").split("-")[0])||1;
   const drawnSet=new Set(d.drawn_numbers||[]);
   for(let n=low;n<low+15;n++){
    const cell=document.createElement("div");
    cell.className="pinball-slot"+(drawnSet.has(n)?" is-filled":"")+(d.pinball_candidates?.includes(n)?" is-available":"");
    cell.textContent=drawnSet.has(n)?"✓":n;
    cell.dataset.number=n;
    slots.appendChild(cell);
   }
  }
  $("#last-number").textContent=d.drawn_numbers?.at(-1)??"--";
  if(d.mode==="pinball"){if(pinballResultNumber!==null){showPinballResult(pinballResultNumber)}else{ensurePinball()}}else if(pinballEngine){pinballEngine.stop();pinballEngine=null;pinballBusy=false;window.pinballDrop=null}
  $("#draw-count").textContent=drawn.size+" / 75";
  $("#remaining").textContent=(75-drawn.size)+" NUMBERS LEFT";
 }
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 updateClock();setInterval(updateClock,1000);
 async function refresh(){try{render(await api("/bingo/api/tv/state/"))}catch(e){console.error(e)}}
 function cardElement(slot){return document.querySelector("[data-slot=\'"+slot+"\'].playing-card")}
 function clearOpening(card){
  card.classList.remove("opening","opening-zoom");
  document.body.classList.remove("is-opening");
  document.querySelector(".tv-shell")?.classList.remove("scene-zoom");
 }
 function updateClock(){
  const el=$("#tv-clock");if(!el)return;
  const now=new Date();
  el.textContent=now.toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});
 }
 async function boot(){
  const started=performance.now(),terminal=$("#startup-terminal"),log=$("#startup-log"),status=$("#startup-status");
  const line=(command,result="",success=false)=>{
   const el=document.createElement("div");el.className="terminal-line";
   const prompt=document.createElement("span");prompt.className="terminal-prompt";prompt.textContent="root@christmax-bingo:~#";
   const cmd=document.createElement("span");cmd.textContent=" "+command;
   const out=document.createElement("span");out.className="terminal-result"+(success?" terminal-success":"");out.textContent=result;
   el.append(prompt,cmd,out);log.appendChild(el);log.scrollTop=log.scrollHeight;
  };
  terminal.classList.remove("hidden","terminal-finish");
  terminal.classList.add("waiting");
  log.innerHTML="";
  status.textContent="root@christmax-bingo:~#";
  // Two ways to run the boot commands:
  //  - the admin presses 次のゲーム開始 (round number goes up) -> they run automatically
  //  - numpad 6 (or the 6 key) on the TV -> they run right away with the current game state
  let goPressed=false,waitingForGo=true;
  const onGoKey=e=>{
   if(!waitingForGo||e.repeat||e.ctrlKey||e.altKey||e.metaKey)return;
   if(e.code==="Numpad6"||e.key==="6"||e.keyCode===102){e.preventDefault();e.stopImmediatePropagation();goPressed=true}
  };
  window.addEventListener("keydown",onGoKey,true);
  try{
   const initial=await api("/bingo/api/tv/state/");
   const initialRound=Number(initial.round_number||0);
   let data=null,trigger="";
   while(!data){
    for(let waited=0;waited<800&&!goPressed;waited+=50)await sleep(50);
    const latest=await api("/bingo/api/tv/state/");
    if(latest.is_started&&Number(latest.round_number||0)>initialRound){data=latest;trigger="[ADMIN START]"}
    else if(goPressed){data=latest;trigger="[KEY 6 START]"}
   }
   waitingForGo=false;
   window.removeEventListener("keydown",onGoKey,true);
   terminal.classList.remove("waiting");
   status.textContent="";
   line("python manage.py start_bingo --round "+data.round_number+" --mode "+data.mode,trigger,true);
   await sleep(180);
   // These are presentation checks: a browser cannot directly verify physical HDMI,
   // Wi-Fi radio or speaker hardware, so report the browser-visible environment as loaded.
   const checks=[
    ["SOUND","Sound output interface"],
    ["DISPLAY","Display resolution "+window.screen.width+"x"+window.screen.height],
    ["HDMI","External display session"],
    ["WIFI","Browser network connection"],
    ["NETWORK","nginx reverse proxy / Django API"],
    ["SERVER","Ubuntu Linux · nginx · gunicorn · Django"]
   ];
   const spinner=["|","/","-","\\","|"];
   for(const [name,detail] of checks){
    const row=document.createElement("div");row.className="terminal-line";
    const prompt=document.createElement("span");prompt.className="terminal-prompt";prompt.textContent="root@christmax-bingo:~#";
    const cmd=document.createElement("span");cmd.textContent=" Loading "+name+" ";
    const spin=document.createElement("span");spin.className="terminal-spinner";
    row.append(prompt,cmd,spin);log.appendChild(row);
    for(let tick=0;tick<10;tick++){
     spin.textContent=spinner[tick%spinner.length];
     log.scrollTop=log.scrollHeight;
     await sleep(50);
    }
    const result=document.createElement("span");result.className="terminal-result terminal-success";result.textContent=" SUCCESS  "+detail;
    row.appendChild(result);log.scrollTop=log.scrollHeight;
   }
   const phases=["SYSTEM CHECK","DISPLAY CHECK","NETWORK CHECK","DJANGO CHECK","DATABASE CHECK","GAME CONFIG","CARD MANAGER","NUMBER MANAGER","DRAW HISTORY","INPUT DEVICE","KEYBOARD MAP","ANIMATION ENGINE","SOUND ENGINE","FIREWORKS ENGINE","LAYOUT ENGINE","FONT LOADER","ASSET LOADER","CACHE CHECK","FINAL CHECK","GAME START"];
   const actions=[["echo Initializing subsystem","OK"],["ls -1","FILES FOUND"],["export STATUS=READY",""],["echo Checking module","PASS"],["python manage.py check","System check identified no issues"],["ping -c 1 127.0.0.1","1 packets transmitted, 1 received"],["echo Loading configuration","DONE"],["echo Verifying resources","OK"],["cat config/system.ini","[VALID]"],["echo Module completed",""]];
   const commands=[];
   for(let p=0;p<phases.length;p++){
    commands.push(["echo ===== "+phases[p]+" =====",""]);
    for(let n=0;n<9;n++){
     const a=actions[(p*3+n)%actions.length];
     commands.push([a[0]+" "+String(p+1).padStart(2,"0")+"-"+String(n+1).padStart(2,"0"),a[1]]);
    }
   }
   commands.splice(68,0,["echo Connecting to Django application...",""],["curl -s /bingo/api/tv/state/",""]);
   for(let i=0;i<commands.length;i++){line(commands[i][0],commands[i][1]);await sleep(8)}
   line("cat game_state.json","[DB OK] game / cards / draw history loaded",true);
   line("systemctl status gunicorn --no-pager","SYSTEM READY · nginx / gunicorn / Django",true);
   await sleep(Math.max(0,3300-(performance.now()-started)));
   render(data);
   status.textContent="root@christmax-bingo:~#";
   terminal.classList.add("terminal-finish");await sleep(220);terminal.classList.add("hidden");
   terminal.classList.remove("waiting","terminal-finish");
   setInterval(refresh,1800);
  }catch(e){
   window.removeEventListener("keydown",onGoKey,true);
   terminal.classList.remove("waiting");
   line("ERROR: "+e.message,"[FAILED]");
   status.textContent="root@christmax-bingo:~#";
   await sleep(2200);
   terminal.classList.add("waiting");
  }
 }
 async function reveal(slot){
  if(busy||!state)return;
  if((state.cards||[]).some(c=>c.revealed)){toast("1枚開いています。テンキー5で次へ進んでください");return}
  const card=state.cards.find(x=>x.slot===slot);
  if(!card||card.revealed){toast("このカードは開けられません");return}
  busy=true;const modeAtReveal=state.mode,target=cardElement(slot);
  target.classList.add("opening");document.body.classList.add("is-opening");
  document.querySelector(".tv-shell")?.classList.add("scene-zoom");
  try{await sleep(1650);clearOpening(target);await api("/bingo/api/tv/reveal/"+slot+"/",{method:"POST",body:"{}"});await refresh();fireworks(modeAtReveal);toast("カード "+slot+" を開きました")}
  catch(e){clearOpening(target);toast(e.message);await refresh()}finally{busy=false}
 }
 async function nextCards(){
  if(busy||!state)return;
  const fromPinball=state.mode==="pinball"&&pinballResultNumber!==null;
  // Once a number was drawn from this set (card opened / pinball dropped), going on to DEFAULT needs no reload.
  const hasRevealed=(state.cards||[]).some(c=>c.revealed)||!!state.drawn_this_set||fromPinball;
  if(!hasRevealed&&state.mode!=="default"&&Number(state.reloads_remaining||0)<=0){
   toast("リロード回数がありません");return;
  }
  busy=true;
  const cards=$("#cards");
  try{
   cards?.classList.remove("is-shuffling","is-dealing","is-dealt");
   const result=await api("/bingo/api/tv/reroll/",{method:"POST",body:JSON.stringify({from_pinball:fromPinball})});
   if(fromPinball)pinballResultNumber=null;
   await refresh();
   if(cards){void cards.offsetWidth;cards.classList.add("is-dealing");}
   // Swap is-dealing for is-dealt (animation:none) so the cards do not fall back to card-arrive and play a second time.
   setTimeout(()=>{cards?.classList.add("is-dealt");cards?.classList.remove("is-dealing")},950);
   toast(result.advanced?"次のカードセットへ進みました":"カードを再配置しました");
  }catch(e){
   cards?.classList.remove("is-shuffling","is-dealing");
   toast(e.message);await refresh();
  }finally{busy=false}
 }
 document.querySelectorAll(".playing-card").forEach(e=>e.addEventListener("click",()=>reveal(+e.dataset.slot)));
 window.addEventListener("keydown",e=>{
  if(e.repeat||e.ctrlKey||e.altKey||e.metaKey)return;
  const k=e.code.startsWith("Numpad")?e.code.slice(6):e.key;
  if(state?.mode==="pinball"&&["1","2","3","4","5"].includes(k)){e.preventDefault();if(pinballResultNumber!==null||state.drawn_this_set){if(k==="5")nextCards()}else{window.pinballDrop?.()}}
  else if(["1","2","3","4"].includes(k)){e.preventDefault();reveal(+k)}
  else if(e.code==="Numpad5"||k==="5"||e.keyCode===101){e.preventDefault();nextCards()}
 },true);
 let pinballEngine=null;
 function showPinballResult(number){
  const overlay=$("#pinball-result-overlay");if(overlay){overlay.classList.remove("hidden");$("#pinball-result-number").textContent=String(number)}
  const hint=$("#pinball-result");if(hint)hint.textContent="抽選結果："+number+" · テンキー5で次のカードへ";
 }
 function ensurePinball(){
  if(!state||state.mode!=="pinball"||pinballEngine)return;
  const canvas=$("#pinball-canvas");if(!canvas)return;
  const ctx=canvas.getContext("2d"),w=canvas.width,h=canvas.height;
  const low=Number((state.pinball_range||"1-15").split("-")[0])||1;
  const drawn=new Set(state.drawn_numbers||[]);
  const available=(state.pinball_candidates||[]).filter(n=>!drawn.has(n));
  if(!available.length){$("#pinball-result").textContent="ALL POCKETS CLEARED";return}
  const rand=(a,b)=>a+Math.random()*(b-a);
  // Build the entire cabinet once, before the ball is released.
  const layout={
   bumpers:Array.from({length:54},(_,i)=>({
    x:rand(38,w-38),y:105+Math.floor(i/6)*78+rand(-20,20),
    r:rand(5.5,8.5),phase:rand(0,Math.PI*2),strength:rand(1.1,2.2)
   })),
   mills:Array.from({length:6},(_,i)=>({
    x:rand(75,w-75),y:165+i*112+rand(-24,24),arm:rand(27,43),
    angle:rand(0,Math.PI*2),speed:rand(.018,.045)*(Math.random()<.5?-1:1),
    arms:i%2?3:4
   })),
   gates:Array.from({length:14},(_,i)=>({
    x:rand(35,w-165),y:215+i*43,w:rand(65,145),phase:rand(0,6.28),
    amp:rand(25,95),speed:rand(.018,.045),tilt:rand(-.24,.24)
   })),
   rails:Array.from({length:12},(_,i)=>({
    x:rand(25,w-145),y:145+i*57+rand(-15,15),len:rand(45,125),
    slope:rand(-.32,.32),phase:rand(0,6.28),speed:rand(.015,.035)
   })),
   platforms:Array.from({length:5},(_,i)=>({
    x:rand(35,w-160),y:330+i*95+rand(-15,15),width:rand(65,130),
    phase:rand(0,6.28),speed:rand(.018,.035),amp:rand(35,90)
   }))
  };
  let x=w/2,y=48,vx=0,vy=0,t=0,dropping=false,settling=false,raf=0,finished=false;
  const ballR=6,pocketY=h-88,pocketW=(w-42)/15;
  const line=(x1,y1,x2,y2,color,width)=>{
   ctx.strokeStyle=color;ctx.lineWidth=width;ctx.lineCap="round";ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
  };
  const segmentHit=(x1,y1,x2,y2,r)=>{
   const dx=x2-x1,dy=y2-y1,l2=dx*dx+dy*dy;
   const u=Math.max(0,Math.min(1,((x-x1)*dx+(y-y1)*dy)/(l2||1)));
   const qx=x1+u*dx,qy=y1+u*dy,dd=Math.hypot(x-qx,y-qy);
   if(dd<r){const nx=(x-qx)/(dd||1),ny=(y-qy)/(dd||1);x=qx+nx*r;y=qy+ny*r;
    const dot=vx*nx+vy*ny;vx=(vx-2*dot*nx)*.78+nx*.8;vy=(vy-2*dot*ny)*.78+ny*.8;
   }
  };
  function draw(){
   ctx.clearRect(0,0,w,h);
   const bg=ctx.createLinearGradient(0,0,0,h);bg.addColorStop(0,"#182748");bg.addColorStop(.55,"#101a31");bg.addColorStop(1,"#070c18");ctx.fillStyle=bg;ctx.fillRect(0,0,w,h);
   ctx.strokeStyle="#9bc8ff77";ctx.lineWidth=6;ctx.strokeRect(12,10,w-24,h-20);
   // Side rails and decorative lane lights
   line(27,35,27,h-105,"#607ca4",5);line(w-27,35,w-27,h-105,"#607ca4",5);
   for(let i=0;i<18;i++){ctx.fillStyle=i%2?"#f6c96b":"#70e5ff";ctx.globalAlpha=.45+.35*Math.sin(t*.08+i);ctx.beginPath();ctx.arc(27,55+i*43,2.5,0,Math.PI*2);ctx.fill();ctx.beginPath();ctx.arc(w-27,55+i*43,2.5,0,Math.PI*2);ctx.fill()}ctx.globalAlpha=1;
   // Small dense bumper field
   for(const p of layout.bumpers){
    const pulse=1+Math.sin(t*.08+p.phase)*.12;
    ctx.shadowBlur=8;ctx.shadowColor="#54dfff";ctx.fillStyle="#216b91";ctx.beginPath();ctx.arc(p.x,p.y,p.r*pulse,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;
    ctx.strokeStyle="#b8f5ff";ctx.lineWidth=1.5;ctx.stroke();
   }
   // Six rotating multi-arm spinners
   for(const m of layout.mills){
    m.angle+=m.speed;
    for(let a=0;a<m.arms;a++){const ang=m.angle+a*Math.PI*2/m.arms;
     line(m.x,m.y,m.x+Math.cos(ang)*m.arm,m.y+Math.sin(ang)*m.arm,"#e6a0ff",5);
     ctx.fillStyle="#fff0ff";ctx.beginPath();ctx.arc(m.x+Math.cos(ang)*m.arm,m.y+Math.sin(ang)*m.arm,4,0,Math.PI*2);ctx.fill();
    }
    ctx.fillStyle="#ffd166";ctx.beginPath();ctx.arc(m.x,m.y,5,0,Math.PI*2);ctx.fill();
   }
   // Fourteen sliding gates and twelve angled deflectors
   for(const g of layout.gates){const gx=g.x+Math.sin(t*g.speed+g.phase)*g.amp;
    line(gx,g.y,gx+g.w,g.y+g.w*g.tilt,"#ff927c",4);
    ctx.fillStyle="#ffd2a8";ctx.beginPath();ctx.arc(gx,g.y,3,0,Math.PI*2);ctx.fill();
   }
   for(const r of layout.rails){const rx=r.x+Math.sin(t*r.speed+r.phase)*16;
    line(rx,r.y,rx+r.len,r.y+r.len*r.slope,"#83e2c3",3);
   }
   for(const p of layout.platforms){const px=p.x+Math.sin(t*p.speed+p.phase)*p.amp;
    line(px,p.y,px+p.width,p.y-4,"#7cf7c5",6);
   }
   // Pocket bank
   ctx.fillStyle="#080f20";ctx.fillRect(20,pocketY,w-40,68);
   for(let i=0;i<=15;i++){const xx=21+i*pocketW;line(xx,pocketY,xx,pocketY+68,"#9ab4d8",2)}
   for(let i=0;i<15;i++){const n=low+i,filled=drawn.has(n);
    ctx.fillStyle=filled?"#4c5a6c":"#1b3853";ctx.fillRect(22+i*pocketW,pocketY+3,pocketW-3,62);
    ctx.fillStyle=filled?"#aeb9c7":"#f7d77e";ctx.font="bold 17px sans-serif";ctx.textAlign="center";ctx.fillText(filled?"✓":String(n),22+i*pocketW+pocketW/2,pocketY+40);
   }
   // Ball launcher indicator and ball
   ctx.fillStyle="#f6d879";ctx.font="bold 12px sans-serif";ctx.textAlign="center";ctx.fillText("DROP",x,27);
   ctx.shadowBlur=18;ctx.shadowColor="#fff2a8";ctx.fillStyle="#fff7cf";ctx.beginPath();ctx.arc(x,y,ballR,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;
  }
  async function animate(){
   if(finished)return;
   if(!dropping){
    x=w/2+Math.sin(t*.035)*(w*.39);y=48;
   }else{
    // Gravity, drag and edge rebounds
    vy=Math.min(vy+.105,7.5);x+=vx;y+=vy;
    if(x<31){x=31;vx=Math.abs(vx)*.8}if(x>w-31){x=w-31;vx=-Math.abs(vx)*.8}
    for(const p of layout.bumpers){
     const dx=x-p.x,dy=y-p.y,dist=Math.hypot(dx,dy),min=ballR+p.r+1;
     if(dist<min){const nx=dx/(dist||1),ny=dy/(dist||1);x=p.x+nx*min;y=p.y+ny*min;const dot=vx*nx+vy*ny;vx=(vx-2*dot*nx)*.82+nx*p.strength;vy=(vy-2*dot*ny)*.82+ny*p.strength}
    }
    for(const m of layout.mills)for(let a=0;a<m.arms;a++){const ang=m.angle+a*Math.PI*2/m.arms;
     segmentHit(m.x,m.y,m.x+Math.cos(ang)*m.arm,m.y+Math.sin(ang)*m.arm,ballR+3);
    }
    for(const g of layout.gates){const gx=g.x+Math.sin(t*g.speed+g.phase)*g.amp;
     segmentHit(gx,g.y,gx+g.w,g.y+g.w*g.tilt,ballR+2);
    }
    for(const r of layout.rails){const rx=r.x+Math.sin(t*r.speed+r.phase)*16;
     segmentHit(rx,r.y,rx+r.len,r.y+r.len*r.slope,ballR+2);
    }
    for(const p of layout.platforms){const px=p.x+Math.sin(t*p.speed+p.phase)*p.amp;
     if(vy>0&&y<p.y&&y+vy>=p.y&&x>px-5&&x<px+p.width+5){y=p.y-ballR;vy=-Math.max(1.2,vy*.72);vx+=(Math.random()-.5)*1.6}
    }
    if(y>=pocketY-8){
     const lane=Math.max(0,Math.min(14,Math.floor((x-21)/pocketW))),n=low+lane;
     if(drawn.has(n)||!available.includes(n)){y=pocketY-18;vy=-Math.max(1.8,Math.abs(vy)*.55);vx+=(Math.random()-.5)*1.8}
     else{
      finished=true;cancelAnimationFrame(raf);pinballResultNumber=n;showPinballResult(n);
      try{await api("/bingo/api/tv/pinball/drop/",{method:"POST",body:JSON.stringify({number:n})});await refresh();toast("ピンボール抽選："+n)}
      catch(e){pinballResultNumber=null;pinballEngine=null;pinballBusy=false;toast(e.message);await refresh()}
      return;
     }
    }
   }
   t++;draw();raf=requestAnimationFrame(animate);
  }
  draw();
  raf=requestAnimationFrame(animate);
  pinballEngine={drop(){
   if(dropping||finished)return;
   dropping=true;pinballBusy=true;
   // Preserve the exact horizontal position occupied at the key press.
   vx=rand(-.65,.65);vy=.8;$("#pinball-result").textContent="BALL DROPPING…";
  },stop(){finished=true;cancelAnimationFrame(raf)}};
  window.pinballDrop=()=>{if(pinballEngine&&!pinballBusy)pinballEngine.drop()};
  pinballBusy=false;
 }
 $("#pinball-start")?.addEventListener("click",()=>window.pinballDrop?.());
 $("#next-cards")?.addEventListener("click",nextCards);
 boot();
})();