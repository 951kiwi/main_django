(() => {
 const $ = s => document.querySelector(s);
 const expandedCards = new Set();
 const selectedCards = new Map();
 let refreshBusy = false;
 const csrf = () => document.querySelector("input[name=csrfmiddlewaretoken]")?.value || document.cookie.split("; ").find(x => x.startsWith("csrftoken="))?.split("=")[1] || "";
 const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 async function api(url, body) {
   const r = await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","X-CSRFToken":csrf()},body:JSON.stringify(body||{})});
   const d=await r.json(); if(!r.ok) throw Error(d.error||"通信エラー"); return d;
 }
 function drawCard(card) {
   const nums=card.numbers||[],marked=card.marked||[];
   const opened=expandedCards.has(String(card.id));
   const punched=marked.filter(Boolean).length;
   return '<div class="participant-card-status" data-card-status="'+card.id+'"><span>穴あき <b>'+punched+'/25</b></span><span>リーチ <b>'+card.reach+'</b></span><span>BINGO <b>'+card.bingo+'</b></span><button type="button" class="action-button secondary card-detail" data-id="'+card.id+'" aria-expanded="'+opened+'">'+(opened?"詳細を閉じる":"詳細")+'</button></div>'+
     '<div class="participant-bingo-grid '+(opened?"is-open":"")+'">'+nums.map((n,i)=>'<span class="participant-cell '+(marked[i]?"is-marked":"")+' '+(n===0?"is-free":"")+'">'+(n===0?"FREE":n)+'</span>').join("")+'</div>';
 }
 function render(data) {
   const catalog=data.card_catalog||{cards:[],error:""};
   $("#participant-file-status").textContent=catalog.error || (catalog.cards.length ? catalog.cards.length+"枚のカードを読み込みました。" : "カードデータがありません。");
   const used=new Set((data.participant_data||[]).flatMap(p=>p.cards.map(c=>c.card_number)));
   $("#participant-list").innerHTML=(data.participant_data||[]).map(p=>{
     const available=catalog.cards.filter(c=>!used.has(c.card_number));
     const personKey=String(p.id),saved=selectedCards.get(personKey);
     if(saved && !available.some(c=>String(c.card_number)===String(saved))) selectedCards.delete(personKey);
     const current=selectedCards.get(personKey)||"";
     const options=available.map(c=>'<button type="button" class="card-picker-option" data-person="'+p.id+'" data-card="'+c.card_number+'">'+c.card_number+'</button>').join("");
     return '<article class="participant-card"><header><div><strong>'+esc(p.name)+'</strong><span class="participant-summary" data-participant-summary="'+p.id+'">BINGO '+p.bingo+' / REACH '+p.reach+'</span></div><button type="button" class="action-button danger participant-delete" data-id="'+p.id+'">参加者削除</button></header>'+
       '<div class="participant-cards">'+p.cards.map(c=>'<section class="assigned-card"><div class="assigned-card-head"><strong>カード No. '+c.card_number+'</strong><label><input type="checkbox" class="tv-toggle" data-id="'+c.id+'" '+(c.show_on_tv?"checked":"")+'> テレビに表示</label><button type="button" class="action-button secondary card-delete" data-id="'+c.id+'">解除</button></div>'+drawCard(c)+'</section>').join("")+'</div>'+
       (p.cards.length<3?'<div class="participant-add-row"><div class="card-picker"><button type="button" class="card-picker-trigger" data-person="'+p.id+'" aria-expanded="false">'+(current?'カード No. '+esc(current):'カード番号を選択')+' <span>▾</span></button><div class="card-picker-menu" hidden>'+(options||'<span class="card-picker-empty">選択できるカードがありません</span>')+'</div></div><button type="button" class="action-button add-person-card" data-person="'+p.id+'">カード追加</button></div>':'<p class="help">登録上限の3枚です。</p>')+'</article>';
   }).join("") || '<p class="help">参加者はまだ登録されていません。</p>';
 }
 function updateLiveStatuses(data) {
   (data.participant_data||[]).forEach(p=>{
     const summary=document.querySelector('[data-participant-summary="'+p.id+'"]');
     if(summary) summary.textContent="BINGO "+p.bingo+" / REACH "+p.reach;
     (p.cards||[]).forEach(card=>{
       const status=document.querySelector('[data-card-status="'+card.id+'"]');
       if(!status) return;
       const punched=(card.marked||[]).filter(Boolean).length;
       const spans=status.querySelectorAll(":scope > span");
       if(spans[0]) spans[0].innerHTML="穴あき <b>"+punched+"/25</b>";
       if(spans[1]) spans[1].innerHTML="リーチ <b>"+card.reach+"</b>";
       if(spans[2]) spans[2].innerHTML="BINGO <b>"+card.bingo+"</b>";
     });
   });
 }
 async function refresh() {
   if(refreshBusy) return;
   refreshBusy=true;
   try {
     const r=await fetch("/bingo/api/admin/state/",{cache:"no-store",credentials:"same-origin"});
     const data=await r.json();
     if(!r.ok) throw Error(data.error||("HTTP "+r.status));
     const pickerOpen=!!document.querySelector("#participant-list .card-picker-menu:not([hidden])");
     if(pickerOpen) updateLiveStatuses(data);
     else render(data);
   } catch(e) {
     console.error(e);
     const status=$("#participant-file-status");
     if(status) status.textContent="管理データの読み込みに失敗しました: "+e.message;
   } finally { refreshBusy=false; }
 }
 $("#participant-add").onclick=async()=>{try{const name=$("#participant-name").value.trim();if(!name)return;await api("/bingo/api/admin/participants/add/",{name});$("#participant-name").value="";await refresh()}catch(e){alert(e.message)}};
 $("#participant-list").addEventListener("click",async e=>{
   const trigger=e.target.closest(".card-picker-trigger");
   if(trigger){const menu=trigger.parentElement.querySelector(".card-picker-menu"),open=menu.hidden;document.querySelectorAll("#participant-list .card-picker-menu").forEach(m=>{m.hidden=true;m.closest(".card-picker").querySelector(".card-picker-trigger")?.setAttribute("aria-expanded","false")});menu.hidden=!open;trigger.setAttribute("aria-expanded",String(open));return;}
   const option=e.target.closest(".card-picker-option");
   if(option){const id=String(option.dataset.person),number=String(option.dataset.card);selectedCards.set(id,number);const picker=option.closest(".card-picker"),button=picker.querySelector(".card-picker-trigger");button.innerHTML='カード No. '+esc(number)+' <span>▾</span>';button.setAttribute("aria-expanded","false");picker.querySelector(".card-picker-menu").hidden=true;picker.querySelectorAll(".card-picker-option").forEach(x=>x.classList.toggle("is-selected",x===option));return;}
   const detail=e.target.closest(".card-detail");
   if(detail){const id=String(detail.dataset.id);if(expandedCards.has(id))expandedCards.delete(id);else expandedCards.add(id);refresh();return;}
   const del=e.target.closest(".participant-delete"),add=e.target.closest(".add-person-card"),cardDel=e.target.closest(".card-delete");
   try{
     if(del&&confirm("この参加者と割り当てカードを削除しますか？")){await api("/bingo/api/admin/participants/"+del.dataset.id+"/delete/");}
     if(add){const id=String(add.dataset.person),number=selectedCards.get(id);if(!number)throw Error("カード番号を選択してください。");await api("/bingo/api/admin/participants/"+id+"/cards/add/",{card_number:Number(number)});selectedCards.delete(id);}
     if(cardDel&&confirm("このカードの割り当てを解除しますか？")){await api("/bingo/api/admin/participant-cards/"+cardDel.dataset.id+"/delete/");}
     await refresh();
   }catch(err){alert(err.message)}
 });
 document.addEventListener("click",e=>{
   if(!e.target.closest(".card-picker"))document.querySelectorAll("#participant-list .card-picker-menu").forEach(m=>{m.hidden=true;m.closest(".card-picker").querySelector(".card-picker-trigger")?.setAttribute("aria-expanded","false")});
 });
 $("#participant-list").addEventListener("change",async e=>{
   const toggle=e.target.closest(".tv-toggle");if(!toggle)return;
   try{await api("/bingo/api/admin/participant-cards/"+toggle.dataset.id+"/update/",{show_on_tv:toggle.checked});await refresh()}catch(err){alert(err.message);toggle.checked=!toggle.checked}
 });
 refresh();
 setInterval(refresh,5000);
})();