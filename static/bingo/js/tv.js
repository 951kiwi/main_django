(() => {
 const $=s=>document.querySelector(s), board=$("#number-board");
 let state=null,busy=false,pinballBusy=false;
 const digitSegments={0:"abcdef",1:"bc",2:"abged",3:"abgcd",4:"fgbc",5:"afgcd",6:"afgecd",7:"abc",8:"abcdefg",9:"abfgcd"};
 const digitMarkup=active=>'<i class="seg-digit">'+"abcdefg".split("").map(seg=>'<b class="seg '+(active.includes(seg)?seg+" on":seg)+'"></b>').join("")+'<b class="seg dp"></b></i>';
 const renderFullNumber=value=>String(value).split("").map(d=>digitMarkup(digitSegments[d]||"")).join("");
 const csrf=()=>document.cookie.split("; ").find(x=>x.startsWith("csrftoken="))?.split("=")[1]||"";
 const toast=m=>{const e=$("#toast");e.textContent=m;e.classList.add("show");setTimeout(()=>e.classList.remove("show"),2200)};
 async function api(url,opt={}){const token=csrf()||document.querySelector("[name=csrfmiddlewaretoken]")?.value||"";const r=await fetch(url,{...opt,headers:{"Content-Type":"application/json","X-CSRFToken":token,...(opt.headers||{})}});const raw=await r.text();let d={};try{d=raw?JSON.parse(raw):{}}catch(_){d={error:raw.slice(0,160)}}if(!r.ok)throw Error(d.error||("通信エラー（HTTP "+r.status+"）"));return d}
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
   const prompt=document.createElement("span");prompt.className="terminal-prompt";prompt.textContent="C:\\CHRISTMAX>";
   const cmd=document.createElement("span");cmd.textContent=" "+command;
   const out=document.createElement("span");out.className="terminal-result"+(success?" terminal-success":"");out.textContent=result;
   el.append(prompt,cmd,out);log.appendChild(el);log.scrollTop=log.scrollHeight;
  };
  terminal.classList.remove("hidden","terminal-finish");
  terminal.classList.add("waiting");
  log.innerHTML="";
  status.textContent="C:\\CHRISTMAX>";
  try{
   const initial=await api("/bingo/api/tv/state/");
   const initialRound=Number(initial.round_number||0);
   let data=null;
   while(!data){
    await sleep(800);
    const latest=await api("/bingo/api/tv/state/");
    if(latest.is_started&&Number(latest.round_number||0)>initialRound)data=latest;
   }
   terminal.classList.remove("waiting");
   status.textContent="";
   line("start christmax_bingo.exe --round "+data.round_number+" --mode "+data.mode,"[ADMIN START]",true);
   await sleep(180);
   // These are presentation checks: a browser cannot directly verify physical HDMI,
   // Wi-Fi radio or speaker hardware, so report the browser-visible environment as loaded.
   const checks=[
    ["SOUND","Sound output interface"],
    ["DISPLAY","Display resolution "+window.screen.width+"x"+window.screen.height],
    ["HDMI","External display session"],
    ["WIFI","Browser network connection"],
    ["NETWORK","Online connection / Django API"],
    ["PC INFO",(navigator.platform||"PC")+" / "+(navigator.userAgentData?.platform||navigator.platform||"Browser")]
   ];
   const spinner=["|","/","-","\\","|"];
   for(const [name,detail] of checks){
    const row=document.createElement("div");row.className="terminal-line";
    const prompt=document.createElement("span");prompt.className="terminal-prompt";prompt.textContent="C:\\CHRISTMAX>";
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
   const actions=[["echo Initializing subsystem","OK"],["dir /b","FILES FOUND"],["set STATUS=READY",""],["echo Checking module","PASS"],["call scripts\\check_module.bat","0"],["ping 127.0.0.1 -n 1","Reply: time<1ms TTL=128"],["echo Loading configuration","DONE"],["echo Verifying resources","OK"],["type config\\system.ini","[VALID]"],["echo Module completed",""]];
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
   line("type game_state.json","[DB OK] game / cards / draw history loaded",true);
   line("start christmax_bingo.exe","SYSTEM READY",true);
   await sleep(Math.max(0,3300-(performance.now()-started)));
   render(data);
   status.textContent="C:\\CHRISTMAX>";
   terminal.classList.add("terminal-finish");await sleep(220);terminal.classList.add("hidden");
   terminal.classList.remove("waiting","terminal-finish");
   setInterval(refresh,1800);
  }catch(e){
   terminal.classList.remove("waiting");
   line("ERROR: "+e.message,"[FAILED]");
   status.textContent="C:\\CHRISTMAX>";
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
  if(!(state.cards||[]).some(c=>c.revealed)){toast("先にカードを1枚開いてください");return}
  busy=true;
  try{await api("/bingo/api/tv/reroll/",{method:"POST",body:"{}"});await refresh();toast("次のカードを準備しました")}
  catch(e){toast(e.message);await refresh()}finally{busy=false}
 }
 document.querySelectorAll(".playing-card").forEach(e=>e.addEventListener("click",()=>reveal(+e.dataset.slot)));
 window.addEventListener("keydown",e=>{
  if(e.repeat||e.ctrlKey||e.altKey||e.metaKey)return;
  const k=e.code.startsWith("Numpad")?e.code.slice(6):e.key;
  if(state?.mode==="pinball"&&["1","2","3","4","5"].includes(k)){e.preventDefault();if(!pinballBusy){pinball();requestAnimationFrame(()=>window.pinballDrop?.())}else window.pinballDrop?.()}
  else if(["1","2","3","4"].includes(k)){e.preventDefault();reveal(+k)}
  else if(e.code==="Numpad5"||k==="5"||e.keyCode===101){e.preventDefault();nextCards()}
 },true);
 function pinball(){
  if(pinballBusy||!state||state.mode!=="pinball")return;
  const available=(state.pinball_candidates||[]).filter(n=>!new Set(state.drawn_numbers||[]).has(n));
  if(!available.length){toast("この範囲のポケットはすべて抽選済みです");return}
  pinballBusy=true;
  const canvas=$("#pinball-canvas"),ctx=canvas.getContext("2d"),w=canvas.width,h=canvas.height;
  const low=Number((state.pinball_range||"1-15").split("-")[0])||1;
  const drawn=new Set(state.drawn_numbers||[]);
  const lanes=Array.from({length:15},(_,i)=>low+i).filter(n=>!drawn.has(n));
  const layout={
   bumpers:Array.from({length:13},(_,i)=>({x:65+Math.random()*(w-130),y:170+i*43+Math.random()*28,r:12+Math.random()*9,phase:Math.random()*Math.PI*2})),
   mills:Array.from({length:3},(_,i)=>({x:90+Math.random()*(w-180),y:260+i*185,arm:55+Math.random()*24,angle:Math.random()*Math.PI*2,speed:(Math.random()>.5?1:-1)*(.025+Math.random()*.025)})),
   platform:{x:100+Math.random()*200,y:650+Math.random()*60,width:150+Math.random()*90,phase:Math.random()*Math.PI*2,speed:.025+Math.random()*.02},
   gates:[{x:90+Math.random()*130,y:490,w:100+Math.random()*80},{x:330+Math.random()*100,y:560,w:90+Math.random()*90}]
  };
  let x=90+Math.random()*(w-180),y=48,vx=2.2,vy=0,t=0,dropping=false,raf=0;
  const ballR=10;
  const drawSegment=(x1,y1,x2,y2,color="#ffcf67",width=8)=>{
   ctx.strokeStyle=color;ctx.lineWidth=width;ctx.lineCap="round";ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
  };
  async function frame(){
   ctx.clearRect(0,0,w,h);
   const bg=ctx.createLinearGradient(0,0,0,h);bg.addColorStop(0,"#17223f");bg.addColorStop(1,"#080d1b");ctx.fillStyle=bg;ctx.fillRect(0,0,w,h);
   ctx.strokeStyle="#9bc8ff55";ctx.lineWidth=7;ctx.strokeRect(14,12,w-28,h-24);
   // randomized bumpers
   for(const p of layout.bumpers){
    const pulse=1+Math.sin(t*.08+p.phase)*.12;
    ctx.shadowBlur=15;ctx.shadowColor="#54dfff";ctx.fillStyle="#247a9e";ctx.beginPath();ctx.arc(p.x,p.y,p.r*pulse,0,Math.PI*2);ctx.fill();
    ctx.shadowBlur=0;ctx.strokeStyle="#b8f5ff";ctx.lineWidth=3;ctx.stroke();
   }
   // rotating windmills
   for(const m of layout.mills){
    m.angle+=m.speed;
    for(let arm=0;arm<4;arm++){
     const a=m.angle+arm*Math.PI/2;
     drawSegment(m.x,m.y,m.x+Math.cos(a)*m.arm,m.y+Math.sin(a)*m.arm,"#e9a7ff",10);
     ctx.fillStyle="#fff0ff";ctx.beginPath();ctx.arc(m.x+Math.cos(a)*m.arm,m.y+Math.sin(a)*m.arm,7,0,Math.PI*2);ctx.fill();
    }
    ctx.fillStyle="#ffd166";ctx.beginPath();ctx.arc(m.x,m.y,10,0,Math.PI*2);ctx.fill();
   }
   // moving floor and sliding gates
   const px=layout.platform.x+Math.sin(t*layout.platform.speed+layout.platform.phase)*125;
   drawSegment(px,layout.platform.y,px+layout.platform.width,layout.platform.y,"#7cf7c5",13);
   for(const g of layout.gates){const gx=g.x+Math.sin(t*.035+g.y)*80;drawSegment(gx,g.y,gx+g.w,g.y-12,"#ff8e72",9)}
   // lower funnels and numbered pockets
   const pocketY=h-105,pocketW=(w-42)/15;
   ctx.fillStyle="#0b1425";ctx.fillRect(20,pocketY,w-40,78);
   ctx.strokeStyle="#9ab4d8";ctx.lineWidth=3;
   for(let i=0;i<=15;i++){const xx=21+i*pocketW;ctx.beginPath();ctx.moveTo(xx,pocketY);ctx.lineTo(xx,pocketY+76);ctx.stroke()}
   ctx.beginPath();ctx.moveTo(20,pocketY);ctx.lineTo(w-20,pocketY);ctx.stroke();
   for(let i=0;i<15;i++){
    const n=low+i,filled=drawn.has(n);
    ctx.fillStyle=filled?"#526173":"#1b3853";ctx.fillRect(22+i*pocketW,pocketY+3,pocketW-3,70);
    ctx.fillStyle=filled?"#aeb9c7":"#f7d77e";ctx.font="bold 20px sans-serif";ctx.textAlign="center";ctx.fillText(filled?"✓":String(n),22+i*pocketW+pocketW/2,pocketY+44);
   }
   if(dropping){
    // Gravity and wall rebounds
    vy=Math.min(vy+.17,8.5);x+=vx;y+=vy;
    if(x<28){x=28;vx=Math.abs(vx)*.86}if(x>w-28){x=w-28;vx=-Math.abs(vx)*.86}
    // bumper collisions
    for(const p of layout.bumpers){
     const dx=x-p.x,dy=y-p.y,dist=Math.hypot(dx,dy),min=ballR+p.r+2;
     if(dist<min){const nx=dx/(dist||1),ny=dy/(dist||1);x=p.x+nx*min;y=p.y+ny*min;const dot=vx*nx+vy*ny;vx=(vx-2*dot*nx)*.92+nx*1.5;vy=(vy-2*dot*ny)*.92+ny*1.5}
    }
    // windmill arm collision
    for(const m of layout.mills){for(let arm=0;arm<4;arm++){
     const a=m.angle+arm*Math.PI/2,ex=m.x+Math.cos(a)*m.arm,ey=m.y+Math.sin(a)*m.arm;
     const dx=ex-m.x,dy=ey-m.y,len2=dx*dx+dy*dy,u=Math.max(0,Math.min(1,((x-m.x)*dx+(y-m.y)*dy)/len2));
     const qx=m.x+u*dx,qy=m.y+u*dy,dd=Math.hypot(x-qx,y-qy);
     if(dd<ballR+7){const nx=(x-qx)/(dd||1),ny=(y-qy)/(dd||1);x=qx+nx*(ballR+8);y=qy+ny*(ballR+8);vx+=nx*2.4;vy+=ny*2.4}
    }}
    // moving platform bounce
    if(vy>0&&y<layout.platform.y&&y+vy>=layout.platform.y&&x>px-5&&x<px+layout.platform.width+5){y=layout.platform.y-ballR;vy=-Math.abs(vy)*.82;vx+=(Math.random()-.5)*2}
    // gate deflections
    for(const g of layout.gates){const gx=g.x+Math.sin(t*.035+g.y)*80;if(vy>0&&y<g.y&&y+vy>=g.y&&x>gx-4&&x<gx+g.w+4){vy=-Math.abs(vy)*.72;vx+=(Math.random()-.5)*3}}
    if(y>=pocketY-10){
     const lane=Math.max(0,Math.min(14,Math.floor((x-21)/pocketW)));
     let n=low+lane;
     if(drawn.has(n)||!available.includes(n)){
      // A previously drawn pocket is physically blocked: bounce the ball back into play.
      y=pocketY-18;vy=-Math.max(2.2,Math.abs(vy)*.62);vx+=(Math.random()-.5)*2.4;
      t++;raf=requestAnimationFrame(frame);return;
     }
     dropping=false;cancelAnimationFrame(raf);
     ctx.fillStyle="#fff";ctx.font="900 52px sans-serif";ctx.textAlign="center";ctx.fillText(String(n),w/2,pocketY-22);
     $("#pinball-result").textContent="POCKET "+n+" · BINGO!";
     try{
      await api("/bingo/api/tv/pinball/drop/",{method:"POST",body:JSON.stringify({number:n})});
      await refresh();toast("ピンボール抽選："+n);
     }catch(e){toast(e.message);await refresh()}
     pinballBusy=false;return;
    }
   }
   // ball glow
   ctx.shadowBlur=24;ctx.shadowColor="#fff2a8";ctx.fillStyle="#fff7cf";ctx.beginPath();ctx.arc(x,y,ballR,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;
   t++;raf=requestAnimationFrame(frame);
  }
  // Each drop gets a fresh machine layout; before the key press the ball sweeps left/right.
  const idle=()=>{
   if(dropping)return;
   x+=vx*.85;if(x<34||x>w-34)vx*=-1;
   frameIdle();
  };
  const frameIdle=()=>{
   if(pinballBusy&&!dropping){t++;raf=requestAnimationFrame(idle);return}
   if(!pinballBusy)return;
   // Draw the same machine without advancing the ball physics.
   drawIdleBoard();
  };
  const drawIdleBoard=()=>{
   ctx.clearRect(0,0,w,h);const bg=ctx.createLinearGradient(0,0,0,h);bg.addColorStop(0,"#17223f");bg.addColorStop(1,"#080d1b");ctx.fillStyle=bg;ctx.fillRect(0,0,w,h);
   ctx.strokeStyle="#9bc8ff55";ctx.lineWidth=7;ctx.strokeRect(14,12,w-28,h-24);
   for(const p of layout.bumpers){ctx.fillStyle="#247a9e";ctx.beginPath();ctx.arc(p.x,p.y,p.r,0,Math.PI*2);ctx.fill();ctx.strokeStyle="#b8f5ff";ctx.lineWidth=3;ctx.stroke()}
   for(const m of layout.mills){m.angle+=m.speed;for(let a=0;a<4;a++){const ang=m.angle+a*Math.PI/2;drawSegment(m.x,m.y,m.x+Math.cos(ang)*m.arm,m.y+Math.sin(ang)*m.arm,"#e9a7ff",10)}}
   const px=layout.platform.x+Math.sin(t*layout.platform.speed+layout.platform.phase)*125;drawSegment(px,layout.platform.y,px+layout.platform.width,layout.platform.y,"#7cf7c5",13);
   for(const g of layout.gates){const gx=g.x+Math.sin(t*.035+g.y)*80;drawSegment(gx,g.y,gx+g.w,g.y-12,"#ff8e72",9)}
   const pocketY=h-105,pocketW=(w-42)/15;ctx.fillStyle="#0b1425";ctx.fillRect(20,pocketY,w-40,78);
   for(let i=0;i<15;i++){const n=low+i;ctx.fillStyle=drawn.has(n)?"#526173":"#1b3853";ctx.fillRect(22+i*pocketW,pocketY+3,pocketW-3,70);ctx.fillStyle=drawn.has(n)?"#aeb9c7":"#f7d77e";ctx.font="bold 20px sans-serif";ctx.textAlign="center";ctx.fillText(drawn.has(n)?"✓":String(n),22+i*pocketW+pocketW/2,pocketY+44)}
   ctx.shadowBlur=24;ctx.shadowColor="#fff2a8";ctx.fillStyle="#fff7cf";ctx.beginPath();ctx.arc(x,y,ballR,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;
   t++;raf=requestAnimationFrame(idle);
  };
  // Start the idle animation and let keyboard input trigger the physical drop.
  dropping=false;frameIdle();
  window.pinballDrop=()=>{
   if(!pinballBusy||dropping)return;
   dropping=true;vy=1.5;vx+=(Math.random()-.5)*1.2;$("#pinball-result").textContent="BALL DROPPING…";frame();
  };
 } $("#pinball-start")?.addEventListener("click",()=>window.pinballDrop?.());
 $("#next-cards")?.addEventListener("click",nextCards);
 boot();
})();