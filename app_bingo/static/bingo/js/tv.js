(() => {
 const $=s=>document.querySelector(s), board=$("#number-board");
 let state=null,busy=false,pinballBusy=false;
 const digitSegments={0:"abcdef",1:"bc",2:"abged",3:"abgcd",4:"fgbc",5:"afgcd",6:"afgecd",7:"abc",8:"abcdefg",9:"abfgcd"};
 const digitMarkup=active=>'<i class="seg-digit">'+"abcdefg".split("").map(seg=>'<b class="seg '+(active.includes(seg)?seg+" on":seg)+'"></b>').join("")+'<b class="seg dp"></b></i>';
 const renderFullNumber=value=>String(value).split("").map(d=>digitMarkup(digitSegments[d]||"")).join("");
 const csrf=()=>document.cookie.split("; ").find(x=>x.startsWith("csrftoken="))?.split("=")[1]||"";
 const toast=m=>{const e=$("#toast");e.textContent=m;e.classList.add("show");setTimeout(()=>e.classList.remove("show"),2200)};
 async function api(url,opt={}){const token=csrf()||document.querySelector("[name=csrfmiddlewaretoken]")?.value||"";const r=await fetch(url,{...opt,headers:{"Content-Type":"application/json","X-CSRFToken":token,...(opt.headers||{})}});const raw=await r.text();let d={};try{d=raw?JSON.parse(raw):{}}catch(_){d={error:raw.slice(0,160)}}if(!r.ok)throw Error(d.error||("通信エラー（HTTP "+r.status+"）"));return d}
 function render(d){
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
   }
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
 }
 async function refresh(){try{render(await api("/bingo/api/tv/state/"))}catch(e){console.error(e)}}
 async function reveal(slot){
  if(busy||!state)return;
  if((state.cards||[]).some(c=>c.revealed)){toast("1枚開いています。テンキー5で次へ進んでください");return}
  const card=state.cards.find(x=>x.slot===slot);
  if(!card||card.revealed){toast("このカードは開けられません");return}
  busy=true;
  try{await api("/bingo/api/tv/reveal/"+slot+"/",{method:"POST",body:"{}"});await refresh();toast("カード "+slot+" を開きました")}
  catch(e){toast(e.message);await refresh()}finally{busy=false}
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
 refresh();setInterval(refresh,1800);
})();