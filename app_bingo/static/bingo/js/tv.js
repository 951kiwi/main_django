(() => {
 const $=s=>document.querySelector(s), board=$("#number-board");
 let state=null,busy=false,pinballBusy=false,lastRoundNumber=null,roundConsoleActive=false;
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
  const previousRound=lastRoundNumber;
  lastRoundNumber=Number(d.round_number||0);
  state=d;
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
    const list=(d.mode==="third"||d.mode==="peek")&&!card?.revealed&&Array.isArray(card?.candidates)?card.candidates:null;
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
   (d.pinball_candidates||[]).forEach(n=>{
    const cell=document.createElement("div");cell.className="pinball-slot";cell.textContent=n;slots.appendChild(cell);
   });
  }
  $("#last-number").textContent=d.drawn_numbers?.at(-1)??"--";
  $("#draw-count").textContent=drawn.size+" / 75";
  $("#remaining").textContent=(75-drawn.size)+" NUMBERS LEFT";
  if(previousRound!==null&&lastRoundNumber>previousRound)showRoundStartConsole(d);
 }
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 updateClock();setInterval(updateClock,1000);
 async function refresh(){try{render(await api("/bingo/api/tv/state/"))}catch(e){console.error(e)}}
 function cardElement(slot){return document.querySelector("[data-slot=\'"+slot+"\'].playing-card")}
 function clearOpening(card){
  card.classList.remove("opening","opening-zoom");
  ["position","left","top","width","height","margin","transition","z-index","transform","transform-origin"].forEach(k=>card.style.removeProperty(k));
  const placeholder=card._openingPlaceholder;
  if(placeholder&&placeholder.parentNode){placeholder.replaceWith(card);delete card._openingPlaceholder;}
  document.body.classList.remove("is-opening");
 }
 function updateClock(){
  const el=$("#tv-clock");if(!el)return;
  const now=new Date();
  el.textContent=now.toLocaleTimeString("ja-JP",{hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});
 }
 async function showRoundStartConsole(data){
  if(roundConsoleActive)return;
  roundConsoleActive=true;
  const terminal=$("#startup-terminal"),log=$("#startup-log"),status=$("#startup-status");
  const line=(command,result="")=>{
   const el=document.createElement("div");el.className="terminal-line";
   const prompt=document.createElement("span");prompt.className="terminal-prompt";prompt.textContent="C:\\CHRISTMAX>";
   const cmd=document.createElement("span");cmd.textContent=" "+command;
   const out=document.createElement("span");out.className="terminal-result";out.textContent=result;
   el.append(prompt,cmd,out);log.appendChild(el);log.scrollTop=log.scrollHeight;
  };
  const modeNames={default:"DEFAULT",pinball:"PINBALL",half:"HALF",peek:"PEEK",third:"THIRD"};
  terminal.classList.remove("hidden","terminal-finish");
  log.innerHTML="";
  status.textContent="EXECUTING COMMAND...";
  const commands=[
   ["cls",""],
   ["cd /d C:\\CHRISTMAX",""],
   ["echo CHRISTMAX BINGO GAME",""],
   ["set GAME_MODE="+(modeNames[data.mode]||String(data.mode||"DEFAULT")),"[OK]"],
   ["set ROUND="+data.round_number,"[OK]"],
   ["taskkill /IM christmax_bingo.exe /F","[PROCESS CHECKED]"],
   ["start christmax_bingo.exe --round "+data.round_number+" --mode "+(data.mode||"default"),""],
   ["echo Loading game configuration...","[OK]"],
   ["echo Assigning four bingo cards...","[OK]"],
   ["echo Preparing number board 1-75...","[OK]"],
   ["echo Connecting display controller...","[CONNECTED]"],
   ["echo CHRISTMAX BINGO GAME READY","[SUCCESS]"]
  ];
  try{
   for(let i=0;i<commands.length;i++){line(commands[i][0],commands[i][1]);await sleep(65)}
   status.textContent="C:\\CHRISTMAX> _";
   await sleep(900);
  }finally{
   terminal.classList.add("terminal-finish");await sleep(220);terminal.classList.add("hidden");
   roundConsoleActive=false;
  }
 }
 async function boot(){
  const started=performance.now(),terminal=$("#startup-terminal"),log=$("#startup-log"),status=$("#startup-status");
  const line=(command,result="")=>{
   const el=document.createElement("div");el.className="terminal-line";
   const prompt=document.createElement("span");prompt.className="terminal-prompt";prompt.textContent="C:\\CHRISTMAX>";
   const cmd=document.createElement("span");cmd.textContent=" "+command;
   const out=document.createElement("span");out.className="terminal-result";out.textContent=result;
   el.append(prompt,cmd,out);log.appendChild(el);log.scrollTop=log.scrollHeight;
  };
  terminal.classList.remove("hidden");
  log.innerHTML="";
  const phases=[
   "SYSTEM CHECK","DISPLAY CHECK","NETWORK CHECK","DJANGO CHECK","DATABASE CHECK",
   "GAME CONFIG","CARD MANAGER","NUMBER MANAGER","DRAW HISTORY","INPUT DEVICE",
   "KEYBOARD MAP","ANIMATION ENGINE","SOUND ENGINE","FIREWORKS ENGINE","LAYOUT ENGINE",
   "FONT LOADER","ASSET LOADER","CACHE CHECK","FINAL CHECK","GAME START"
  ];
  const actions=[
   ["echo Initializing subsystem","OK"],["dir /b","FILES FOUND"],["set STATUS=READY",""],
   ["echo Checking module","PASS"],["call scripts\\check_module.bat","0"],["ping 127.0.0.1 -n 1","Reply: time<1ms TTL=128"],
   ["echo Loading configuration","DONE"],["echo Verifying resources","OK"],["type config\\system.ini","[VALID]"],["echo Module completed",""]
  ];
  const commands=[];
  for(let p=0;p<phases.length;p++){
   commands.push(["echo ===== "+phases[p]+" =====",""]);
   for(let n=0;n<9;n++){
    const action=actions[(p*3+n)%actions.length];
    commands.push([action[0]+" "+String(p+1).padStart(2,"0")+"-"+String(n+1).padStart(2,"0"),action[1]]);
   }
  }
  // 20 phase headers + 180 task lines = 200 command-prompt lines.
  commands.splice(68,0,
   ["echo Connecting to Django application...",""],
   ["curl -s http://localhost/bingo/api/tv/state/",""]
  );
  try{
   let loaded=false;
   for(let i=0;i<commands.length;i++){
    line(commands[i][0],commands[i][1]);
    if(!loaded&&i>=69){
     const data=await api("/bingo/api/tv/state/");
     line("type game_state.json","[DB OK] game / cards / draw history loaded");
     render(data);loaded=true;
     line("echo Drawn numbers: "+(data.drawn_numbers?.length||0),"");
    }
    await sleep(8);
   }
   if(!loaded){
    const data=await api("/bingo/api/tv/state/");render(data);
    line("type game_state.json","[DB OK] game / cards / draw history loaded");
   }
   line("start christmax_bingo.exe","SYSTEM READY");
   await sleep(Math.max(0,2900-(performance.now()-started)));
   status.textContent="C:\\CHRISTMAX> _";
   terminal.classList.add("terminal-finish");await sleep(220);terminal.classList.add("hidden");
   setInterval(refresh,1800);
  }catch(e){
   line("ERROR: "+e.message,"[FAILED]");status.textContent="BOOT FAILED";
   await sleep(2200);terminal.classList.add("hidden");
   toast("初期読み込みに失敗しました。画面を再読み込みしてください");
  }
 }
 async function reveal(slot){
  if(busy||!state)return;
  if((state.cards||[]).some(c=>c.revealed)){toast("1枚開いています。テンキー5で次へ進んでください");return}
  const card=state.cards.find(x=>x.slot===slot);
  if(!card||card.revealed){toast("このカードは開けられません");return}
  busy=true;const modeAtReveal=state.mode,target=cardElement(slot),rect=target.getBoundingClientRect();
  const placeholder=document.createElement("div");placeholder.className="playing-card-placeholder";placeholder.style.width=rect.width+"px";placeholder.style.height=rect.height+"px";
  target.parentNode.insertBefore(placeholder,target);target._openingPlaceholder=placeholder;
  document.body.appendChild(target);
  target.style.position="fixed";target.style.left=rect.left+"px";target.style.top=rect.top+"px";target.style.width=rect.width+"px";target.style.height=rect.height+"px";target.style.margin="0";target.style.zIndex="60";target.style.transform="none";target.style.transformOrigin="center";target.style.transition="left 1.65s cubic-bezier(.12,.72,.18,1),top 1.65s cubic-bezier(.12,.72,.18,1),width 1.65s cubic-bezier(.12,.72,.18,1),height 1.65s cubic-bezier(.12,.72,.18,1)";target.classList.add("opening");document.body.classList.add("is-opening");
  requestAnimationFrame(()=>requestAnimationFrame(()=>{target.classList.add("opening-zoom");target.style.left="12vw";target.style.top="7vh";target.style.width="76vw";target.style.height="86vh"}));
  try{await sleep(1850);clearOpening(target);await api("/bingo/api/tv/reveal/"+slot+"/",{method:"POST",body:"{}"});await refresh();fireworks(modeAtReveal);toast("カード "+slot+" を開きました")}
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
  if(["1","2","3","4"].includes(k)){e.preventDefault();reveal(+k)}
  else if(e.code==="Numpad5"||k==="5"||e.keyCode===101){e.preventDefault();nextCards()}
 },true);
 function pinball(){
  if(pinballBusy||!state)return;
  if((state.cards||[]).some(c=>c.revealed)){toast("テンキー5で次のカードに進んでください");return}
  pinballBusy=true;
  const canvas=$("#pinball-canvas"),ctx=canvas.getContext("2d"),w=canvas.width,h=canvas.height;
  let x=w/2,y=15,vx=(Math.random()-.5)*5,vy=2,t=0;
  const pegs=Array.from({length:7},(_,i)=>({x:75+i*125,y:75+(i%2)*35}));
  const available=(state.cards||[]).filter(c=>!c.revealed).map(c=>c.slot);
  const chosen=available[Math.floor(Math.random()*available.length)]||1;
  const targetX=80+(chosen-1)*(w-160)/3;
  function frame(){
   ctx.clearRect(0,0,w,h);ctx.fillStyle="#101d30";ctx.fillRect(0,0,w,h);
   ctx.fillStyle="#f4c75e";pegs.forEach(p=>{ctx.beginPath();ctx.arc(p.x,p.y,9,0,Math.PI*2);ctx.fill()});
   ctx.fillStyle="#fff";ctx.beginPath();ctx.arc(x,y,14,0,Math.PI*2);ctx.fill();
   x+=vx;y+=vy;vy+=.14;vx+=Math.sin(t*.2)*.07;
   if(x<20||x>w-20)vx*=-.8;
   pegs.forEach(p=>{const dx=x-p.x,dy=y-p.y,dist=Math.hypot(dx,dy);if(dist<23){const nx=dx/(dist||1),ny=dy/(dist||1);vx+=nx*3;vy+=ny*3;x=p.x+nx*24;y=p.y+ny*24}});
   if(y>h-48){
    $("#pinball-result").textContent="CARD "+chosen+" に入りました";
    pinballBusy=false;setTimeout(()=>reveal(chosen),650);return;
   }
   t++;requestAnimationFrame(frame);
  }
  frame();
 }
 $("#pinball-start").addEventListener("click",pinball);
 $("#next-cards")?.addEventListener("click",nextCards);
 boot();
})();