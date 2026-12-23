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
 // 管理画面で有効にした番号（mode "manual"）を大きく見せる。最初に読み込んだ分は演出しない
 let manualSeen=null;const bonusQueue=[];let bonusShowing=false;const bonusCells=new Set();
 function checkManualDraws(d){
  const manual=(d.draws||[]).filter(x=>x.mode==="manual").map(x=>x.number);
  if(manualSeen===null){manualSeen=new Set(manual);return}
  const drawn=new Set(d.drawn_numbers||[]);
  for(const n of manualSeen)if(!drawn.has(n))manualSeen.delete(n);  // 取り消された番号は、もう一度有効にしたらまた演出する
  for(const n of manual)if(!manualSeen.has(n)){manualSeen.add(n);bonusQueue.push(n)}
  if(!bonusShowing&&bonusQueue.length)showBonus();
 }
 async function showBonus(){
  bonusShowing=true;const overlay=$("#bonus-overlay");
  while(bonusQueue.length){
   const n=bonusQueue.shift();$("#bonus-number").textContent=n;
   overlay.classList.remove("hidden","leaving");
   const card=overlay.querySelector(".bonus-card");card.style.animation="none";void card.offsetWidth;card.style.animation="";
   fireworks("pinball");setTimeout(()=>fireworks("third"),900);
   await sleep(4200);
   overlay.classList.add("leaving");await sleep(500);overlay.classList.add("hidden");
   // 表の再描画で消えないよう、光らせる番号を覚えておく
   bonusCells.add(n);board.children[n-1]?.classList.add("bonus-new");setTimeout(()=>{bonusCells.delete(n);board.children[n-1]?.classList.remove("bonus-new")},3200);
   await sleep(300);
  }
  bonusShowing=false;
 }
 function render(d){
  state=d;
  checkManualDraws(d);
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
  const pinballLabel=document.querySelector(".pinball-heading small");if(pinballLabel)pinballLabel.textContent="PINBALL DROP · "+(d.pinball_range||"1-15").replace("-","–");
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
  for(let n=1;n<=75;n++){const e=document.createElement("div");e.className="number-cell"+(drawn.has(n)?" drawn":"")+(bonusCells.has(n)?" bonus-new":"");e.textContent=n;board.appendChild(e)}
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
  if(d.mode==="pinball"){if(pinballResultNumber!==null){showPinballResult(pinballResultNumber)}else{
   // The admin changed the range (or the free pockets changed) while the ball is still waiting at the top: rebuild the board.
   if(pinballEngine?.idle()&&pinballEngine.key!==pinballKey(d)){pinballEngine.stop();pinballEngine=null}
   hidePinballResult();ensurePinball()}}else{if(pinballEngine){pinballEngine.stop();pinballEngine=null;pinballBusy=false;window.pinballDrop=null}pinballResultNumber=null;hidePinballResult()}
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
 // Numpad input only reaches the page while this window is focused: show it as a lamp in the top-right corner.
 function updateFocusLamp(){
  const lamp=$("#focus-lamp");if(!lamp)return;
  const on=document.hasFocus();
  if(lamp.classList.contains("is-on")===on&&lamp.dataset.ready)return;
  lamp.dataset.ready="1";
  lamp.classList.toggle("is-on",on);lamp.classList.toggle("is-off",!on);
  lamp.querySelector("span").textContent=on?"KEY ON":"KEY OFF";
  lamp.title=on?"テンキー入力を受け付けています":"TV画面をクリックするとテンキーが効きます";
 }
 ["focus","blur"].forEach(t=>window.addEventListener(t,updateFocusLamp));
 document.addEventListener("visibilitychange",updateFocusLamp);
 setInterval(updateFocusLamp,500);   // focus can move to another app without a blur we can catch in every browser
 updateFocusLamp();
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
  // Numpad 6 is a real key press, so it may open the screen-share picker: turn BASS ON (PC audio) with it.
  // The console waits on this promise until sharing starts or the picker is closed.
  let bassPromise=null;
  const startBassFromKey=()=>{if(window.bingoBassStart)bassPromise=window.bingoBassStart()};
  const onGoKey=e=>{
   if(!waitingForGo||e.repeat||e.ctrlKey||e.altKey||e.metaKey)return;
   if(e.code==="Numpad6"||e.key==="6"||e.keyCode===102){e.preventDefault();e.stopImmediatePropagation();goPressed=true;startBassFromKey()}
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
   if(bassPromise){
    // Wait here until the screen-share picker is answered, then show what happened.
    const row=document.createElement("div");row.className="terminal-line";
    const prompt=document.createElement("span");prompt.className="terminal-prompt";prompt.textContent="root@christmax-bingo:~#";
    const cmd=document.createElement("span");cmd.textContent=" bass-sync --share-audio system ";
    const spin=document.createElement("span");spin.className="terminal-spinner";
    const wait=document.createElement("span");wait.className="terminal-result";wait.textContent="画面共有を選んで「共有」を押してください（システム音声も共有）… 閉じるとスキップ";
    row.append(prompt,cmd,spin,wait);log.appendChild(row);log.scrollTop=log.scrollHeight;
    status.textContent="WAITING FOR SCREEN SHARE…";
    let settled=null;bassPromise.then(r=>{settled=r||{ok:false,label:"BASS ERROR"}},()=>{settled={ok:false,label:"BASS ERROR"}});
    const spinChars=["|","/","-","\\"];
    for(let tick=0;!settled;tick++){spin.textContent=spinChars[tick%spinChars.length];await sleep(90)}
    spin.textContent="";wait.remove();
    const result=document.createElement("span");
    result.className="terminal-result"+(settled.ok?" terminal-success":" terminal-error");
    result.textContent=settled.ok?" SHARED  PC audio capture started · BASS ON":" "+settled.label+"  share closed · BASS OFF (BASSボタンで後から開始できます)";
    row.appendChild(result);log.scrollTop=log.scrollHeight;
    status.textContent="";
    await sleep(500);
   }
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
  document.querySelector(".tv-shell")?.classList.add("scene-zoom");window.BingoSound?.zoom();
  try{await sleep(1650);clearOpening(target);await api("/bingo/api/tv/reveal/"+slot+"/",{method:"POST",body:"{}"});await refresh();window.BingoSound?.open();fireworks(modeAtReveal);toast("カード "+slot+" を開きました")}
  catch(e){window.BingoSound?.stopZoom();clearOpening(target);toast(e.message);await refresh()}finally{busy=false}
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
 function hidePinballResult(){
  $("#pinball-result-overlay")?.classList.add("hidden");
  if(!pinballEngine){const hint=$("#pinball-result");if(hint)hint.textContent="玉を落とすキー 1〜5"}
 }
 function showPinballResult(number){
  const overlay=$("#pinball-result-overlay");if(overlay){overlay.classList.remove("hidden");$("#pinball-result-number").textContent=String(number)}
  const hint=$("#pinball-result");if(hint)hint.textContent="抽選結果："+number+" · テンキー5で次のカードへ";
 }
 const pinballKey=d=>(d.pinball_range||"1-15")+"|"+(d.pinball_candidates||[]).filter(n=>!(d.drawn_numbers||[]).includes(n)).join(",");
 function ensurePinball(){
  if(!state||state.mode!=="pinball"||pinballEngine)return;
  const canvas=$("#pinball-canvas");if(!canvas)return;
  const low=Number((state.pinball_range||"1-15").split("-")[0])||1;
  const drawn=new Set(state.drawn_numbers||[]);
  const available=(state.pinball_candidates||[]).filter(n=>!drawn.has(n));
  if(!available.length){$("#pinball-result").textContent="ALL POCKETS CLEARED";return}
  // Draw at the canvas's real on-screen size (no stretching), sharp on high-DPI screens.
  const box=canvas.getBoundingClientRect(),dpr=Math.min(2,window.devicePixelRatio||1);
  const w=Math.max(320,Math.round(box.width||600)),h=Math.max(420,Math.round(box.height||900));
  canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
  const ctx=canvas.getContext("2d");ctx.setTransform(dpr,0,0,dpr,0,0);
  const rand=(a,b)=>a+Math.random()*(b-a),TAU=Math.PI*2;
  const ballR=7,wall=22,pocketH=Math.min(64,Math.max(46,h*.075)),pocketY=h-pocketH-8,pocketW=(w-wall*2)/15;
  const top=70,bottom=pocketY-34;
  const PEG_COLORS=["#ff5d73","#ffd166","#3ee6a0","#7cc8ff"];   // red / gold / green / ice
  // Layout: a staggered peg field (light random jitter), four spinners and three sliding bars.
  const spinners=[[.27,.3],[.73,.3],[.5,.55],[.25,.78],[.75,.78]].map(([fx,fy],i)=>({
   x:wall+fx*(w-wall*2),y:top+fy*(bottom-top),arm:Math.min(44,w*.065),angle:rand(0,TAU),
   speed:rand(.022,.04)*(i%2?-1:1),arms:i===2?4:3
  }));
  const bars=[.18,.45,.66].map((fy,i)=>({y:top+fy*(bottom-top),len:Math.min(120,w*.17),
   phase:rand(0,TAU),speed:rand(.014,.026),amp:(w-wall*2)*.32,tilt:i%2?.12:-.12}));
  const pegs=[];const gapX=Math.max(48,w/13),gapY=Math.max(46,(bottom-top)/13);
  for(let row=0,y=top+20;y<bottom;row++,y+=gapY){
   for(let x=wall+gapX*(row%2?.5:1);x<w-wall-10;x+=gapX){
    const px=x+rand(-5,5),py=y+rand(-4,4);
    if(spinners.some(s=>Math.hypot(px-s.x,py-s.y)<s.arm+18))continue;
    if(bars.some(b=>Math.abs(py-b.y)<16))continue;
    pegs.push({x:px,y:py,r:7,color:PEG_COLORS[row%PEG_COLORS.length],hit:-99,strength:rand(1.1,1.8)});
   }
  }
  // Static cabinet (background, walls, pocket frames) is painted once into an offscreen canvas.
  const bgCanvas=document.createElement("canvas");bgCanvas.width=canvas.width;bgCanvas.height=canvas.height;
  {const b=bgCanvas.getContext("2d");b.setTransform(dpr,0,0,dpr,0,0);
   const g=b.createRadialGradient(w/2,h*.28,20,w/2,h*.45,h*.85);g.addColorStop(0,"#23305e");g.addColorStop(.55,"#121a3a");g.addColorStop(1,"#070b1a");
   b.fillStyle=g;b.fillRect(0,0,w,h);
   b.strokeStyle="#ffffff08";b.lineWidth=1;   // faint diamond grid
   for(let i=-h;i<w+h;i+=34){b.beginPath();b.moveTo(i,0);b.lineTo(i+h,h);b.stroke();b.beginPath();b.moveTo(i,0);b.lineTo(i-h,h);b.stroke()}
   const rail=(x)=>{const rg=b.createLinearGradient(x-5,0,x+5,0);rg.addColorStop(0,"#6d5a9c");rg.addColorStop(.5,"#d9c7ff");rg.addColorStop(1,"#6d5a9c");
    b.fillStyle=rg;b.beginPath();b.roundRect(x-4,40,8,pocketY-40,4);b.fill()};
   rail(wall-6);rail(w-wall+6);
   // launcher lane
   b.fillStyle="#ffffff0d";b.beginPath();b.roundRect(wall,24,w-wall*2,36,18);b.fill();
   b.strokeStyle="#ffd16655";b.lineWidth=1.5;b.stroke();
   // pockets
   b.fillStyle="#050813";b.fillRect(wall-4,pocketY-6,w-wall*2+8,pocketH+12);
   for(let i=0;i<15;i++){const n=low+i,filled=drawn.has(n),px=wall+i*pocketW;
    const pg=b.createLinearGradient(0,pocketY,0,pocketY+pocketH);
    if(filled){pg.addColorStop(0,"#2a3140");pg.addColorStop(1,"#1a1f2a")}else{pg.addColorStop(0,"#2b2357");pg.addColorStop(1,"#120f2c")}
    b.fillStyle=pg;b.beginPath();b.roundRect(px+2,pocketY,pocketW-4,pocketH,[4,4,9,9]);b.fill();
    b.strokeStyle=filled?"#4a5466":"#c9a24f";b.lineWidth=1.5;b.stroke();
    b.textAlign="center";b.textBaseline="middle";
    b.font="900 "+Math.round(Math.min(pocketW*.48,pocketH*.42))+"px system-ui,sans-serif";
    b.fillStyle=filled?"#6b7689":"#ffe9a6";b.shadowColor=filled?"transparent":"#ffb84d";b.shadowBlur=filled?0:8;
    b.fillText(filled?"✓":String(n),px+pocketW/2,pocketY+pocketH*.55);b.shadowBlur=0;
   }
   // pocket divider pins
   for(let i=0;i<=15;i++){const px=wall+i*pocketW;b.fillStyle="#e9edf7";b.beginPath();b.arc(px,pocketY-4,3,0,TAU);b.fill()}
  }
  // A few slow snowflakes for the Christmas feel.
  const snow=Array.from({length:26},()=>({x:rand(0,w),y:rand(0,h),r:rand(.8,2.2),v:rand(.15,.45),p:rand(0,TAU)}));
  let x=w/2,y=42,vx=0,vy=0,t=0,dropping=false,raf=0,finished=false,landed=-1;
  const trail=[];
  const FAST_AFTER_MS=5000,FAST_SPEED=5,lowZoneY=top+(bottom-top)*.7;
  let lowMs=0,lastFrame=null,fast=false;
  const segmentHit=(x1,y1,x2,y2,r)=>{
   const dx=x2-x1,dy=y2-y1,l2=dx*dx+dy*dy;
   const u=Math.max(0,Math.min(1,((x-x1)*dx+(y-y1)*dy)/(l2||1)));
   const qx=x1+u*dx,qy=y1+u*dy,dd=Math.hypot(x-qx,y-qy);
   if(dd<r){const nx=(x-qx)/(dd||1),ny=(y-qy)/(dd||1);x=qx+nx*r;y=qy+ny*r;
    const dot=vx*nx+vy*ny;vx=(vx-2*dot*nx)*.78+nx*.8;vy=(vy-2*dot*ny)*.78+ny*.8;
   }
  };
  const capsule=(x1,y1,x2,y2,width,c1,c2)=>{
   const g=ctx.createLinearGradient(x1,y1,x2,y2);g.addColorStop(0,c1);g.addColorStop(1,c2);
   ctx.strokeStyle=g;ctx.lineWidth=width;ctx.lineCap="round";ctx.shadowColor=c1;ctx.shadowBlur=12;
   ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();ctx.shadowBlur=0;
  };
  const barAt=b=>{const cx=w/2+Math.sin(t*b.speed+b.phase)*b.amp,dx=b.len/2,dy=dx*b.tilt;return [cx-dx,b.y-dy,cx+dx,b.y+dy]};
  const armEnd=(m,a)=>{const ang=m.angle+a*TAU/m.arms;return [m.x+Math.cos(ang)*m.arm,m.y+Math.sin(ang)*m.arm]};
  function draw(){
   ctx.clearRect(0,0,w,h);ctx.drawImage(bgCanvas,0,0,w,h);
   ctx.fillStyle="#ffffff";
   for(const s of snow){s.y+=s.v;s.x+=Math.sin(t*.01+s.p)*.2;if(s.y>pocketY){s.y=-4;s.x=rand(0,w)}ctx.globalAlpha=.25+.2*Math.sin(t*.03+s.p);ctx.beginPath();ctx.arc(s.x,s.y,s.r,0,TAU);ctx.fill()}
   ctx.globalAlpha=1;
   // pegs: glow brighter for a moment after the ball hits them
   for(const p of pegs){const flash=Math.max(0,1-(t-p.hit)/18);
    ctx.shadowColor=p.color;ctx.shadowBlur=6+flash*22;
    ctx.fillStyle=p.color;ctx.globalAlpha=.8+flash*.2;ctx.beginPath();ctx.arc(p.x,p.y,p.r+flash*2.5,0,TAU);ctx.fill();
    ctx.globalAlpha=1;ctx.shadowBlur=0;ctx.fillStyle="#ffffffcc";ctx.beginPath();ctx.arc(p.x-1.6,p.y-1.8,1.8,0,TAU);ctx.fill();
   }
   for(const b of bars){const [x1,y1,x2,y2]=barAt(b);capsule(x1,y1,x2,y2,8,"#ff7a59","#ffd166")}
   for(const m of spinners){m.angle+=m.speed;
    for(let a=0;a<m.arms;a++){const [ex,ey]=armEnd(m,a);capsule(m.x,m.y,ex,ey,6,"#c58bff","#7cc8ff")}
    const hub=ctx.createRadialGradient(m.x-2,m.y-2,1,m.x,m.y,9);hub.addColorStop(0,"#fff6d0");hub.addColorStop(1,"#d99a2b");
    ctx.fillStyle=hub;ctx.beginPath();ctx.arc(m.x,m.y,8,0,TAU);ctx.fill();
   }
   // landed pocket highlight
   if(landed>=0){const px=wall+landed*pocketW,a=.5+.5*Math.sin(t*.25);
    ctx.fillStyle="rgba(255,214,102,"+(.25+.35*a)+")";ctx.beginPath();ctx.roundRect(px+2,pocketY,pocketW-4,pocketH,[4,4,9,9]);ctx.fill()}
   // launcher hint
   if(!dropping&&landed<0){ctx.fillStyle="#ffd166";ctx.font="800 12px system-ui,sans-serif";ctx.textAlign="center";ctx.textBaseline="alphabetic";ctx.fillText("▼ DROP",x,22)}
   // ball trail and ball
   for(let i=0;i<trail.length;i++){const [tx,ty]=trail[i],k=(i+1)/trail.length;
    ctx.fillStyle="rgba(255,236,170,"+(k*.35)+")";ctx.beginPath();ctx.arc(tx,ty,ballR*k*.9,0,TAU);ctx.fill()}
   const bg=ctx.createRadialGradient(x-2.5,y-2.5,1,x,y,ballR);bg.addColorStop(0,"#ffffff");bg.addColorStop(.45,"#fff1b8");bg.addColorStop(1,"#d8a63a");
   ctx.shadowColor="#ffe08a";ctx.shadowBlur=18;ctx.fillStyle=bg;ctx.beginPath();ctx.arc(x,y,ballR,0,TAU);ctx.fill();ctx.shadowBlur=0;
  }
  async function animate(){
   if(finished)return;
   if(!dropping){
    x=w/2+Math.sin(t*.035)*(w/2-wall-ballR-6);y=42;
   }else{
    // Hovering low on the board (bouncing above full pockets) for 5 s in total -> run the physics 5x per frame until it lands.
    const now=performance.now();
    if(y>=lowZoneY&&lastFrame!==null)lowMs+=Math.min(100,now-lastFrame);
    lastFrame=now;
    if(!fast&&lowMs>=FAST_AFTER_MS){fast=true;$("#pinball-result").textContent="BALL DROPPING… ×"+FAST_SPEED}
    for(let step=0,steps=fast?FAST_SPEED:1;step<steps;step++){
    if(step>0){t++;for(const m of spinners)m.angle+=m.speed}
    trail.push([x,y]);if(trail.length>9)trail.shift();
    vy=Math.min(vy+.105,7.5);x+=vx;y+=vy;
    const minX=wall+ballR,maxX=w-wall-ballR;
    if(x<minX){x=minX;vx=Math.abs(vx)*.8}if(x>maxX){x=maxX;vx=-Math.abs(vx)*.8}
    for(const p of pegs){
     const dx=x-p.x,dy=y-p.y,dist=Math.hypot(dx,dy),min=ballR+p.r+1;
     if(dist<min){const nx=dx/(dist||1),ny=dy/(dist||1);x=p.x+nx*min;y=p.y+ny*min;const dot=vx*nx+vy*ny;
      vx=(vx-2*dot*nx)*.8+nx*p.strength+rand(-.25,.25);vy=(vy-2*dot*ny)*.8+ny*p.strength;p.hit=t}
    }
    for(const m of spinners)for(let a=0;a<m.arms;a++){const [ex,ey]=armEnd(m,a);segmentHit(m.x,m.y,ex,ey,ballR+3)}
    for(const b of bars){const [x1,y1,x2,y2]=barAt(b);segmentHit(x1,y1,x2,y2,ballR+4)}
    if(y>=pocketY-ballR){
     const lane=Math.max(0,Math.min(14,Math.floor((x-wall)/pocketW))),n=low+lane;
     if(drawn.has(n)||!available.includes(n)){y=pocketY-ballR-10;vy=-Math.max(1.8,Math.abs(vy)*.55);vx+=(Math.random()-.5)*1.8}
     else{
      landed=lane;x=wall+lane*pocketW+pocketW/2;y=pocketY+pocketH*.25;trail.length=0;
      dropping=false;finished=true;cancelAnimationFrame(raf);
      // keep the landed pocket pulsing under the result overlay
      const glow=()=>{if(pinballEngine?.landedLoop!==glow)return;t++;draw();requestAnimationFrame(glow)};
      if(pinballEngine)pinballEngine.landedLoop=glow;requestAnimationFrame(glow);
      pinballResultNumber=n;showPinballResult(n);
      try{await api("/bingo/api/tv/pinball/drop/",{method:"POST",body:JSON.stringify({number:n})});await refresh();toast("ピンボール抽選："+n)}
      catch(e){pinballResultNumber=null;pinballEngine=null;pinballBusy=false;toast(e.message);await refresh()}
      return;
     }
    }
    }
   }
   t++;draw();raf=requestAnimationFrame(animate);
  }
  draw();
  raf=requestAnimationFrame(animate);
  pinballEngine={landedLoop:null,key:pinballKey(state),idle:()=>!dropping&&!finished,drop(){
   if(dropping||finished)return;
   dropping=true;pinballBusy=true;
   // Preserve the exact horizontal position occupied at the key press.
   vx=rand(-.65,.65);vy=.8;$("#pinball-result").textContent="BALL DROPPING…";
  },stop(){finished=true;this.landedLoop=null;cancelAnimationFrame(raf)}};
  window.pinballDrop=()=>{if(pinballEngine&&!pinballBusy)pinballEngine.drop()};
  pinballBusy=false;
 }
 $("#pinball-start")?.addEventListener("click",()=>window.pinballDrop?.());
 $("#next-cards")?.addEventListener("click",nextCards);
 boot();
})();