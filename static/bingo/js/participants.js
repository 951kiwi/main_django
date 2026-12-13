(() => {
 const $ = s => document.querySelector(s);
 const expandedCards = new Set();
 let selectorInteraction = false;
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
   return '<div class="participant-card-status"><span>穴あき <b>'+punched+'/25</b></span><span>リーチ <b>'+card.reach+'</b></span><span>BINGO <b>'+card.bingo+'</b></span><button type="button" class="action-button secondary card-detail" data-id="'+card.id+'" aria-expanded="'+opened+'">'+(opened?"詳細を閉じる":"詳細")+'</button></div>'+
     '<div class="participant-bingo-grid '+(opened?"is-open":"")+'">'+nums.map((n,i)=>'<span class="participant-cell '+(marked[i]?"is-marked":"")+' '+(n===0?"is-free":"")+'">'+(n===0?"FREE":n)+'</span>').join("")+'</div>';
 }
 function render(data) {
   const catalog=data.card_catalog||{cards:[],error:""};
   $("#participant-file-status").textContent=catalog.error || (catalog.cards.length ? catalog.cards.length+"枚のカードを読み込みました。" : "カードデータがありません。");
   // 5秒ごとの自動更新で選択中のカード番号が消えないように保持する
   const activeSelect=document.activeElement?.classList?.contains("card-select") ? document.activeElement : null;
   const activePerson=activeSelect?.dataset.person || null;
   const selectedValues=new Map(
     Array.from(document.querySelectorAll("#participant-list .card-select"))
       .map(el=>[el.dataset.person,el.value])
   );
   const used=new Set((data.participant_data||[]).flatMap(p=>p.cards.map(c=>c.card_number)));
   $("#participant-list").innerHTML=(data.participant_data||[]).map(p=>{
     const options=catalog.cards.filter(c=>!used.has(c.card_number)).map(c=>'<option value="'+c.card_number+'">'+c.card_number+'</option>').join("");
     return '<article class="participant-card"><header><div><strong>'+esc(p.name)+'</strong><span class="participant-summary">BINGO '+p.bingo+' / REACH '+p.reach+'</span></div><button class="action-button danger participant-delete" data-id="'+p.id+'">参加者削除</button></header>'+
       '<div class="participant-cards">'+p.cards.map(c=>'<section class="assigned-card"><div class="assigned-card-head"><strong>カード No. '+c.card_number+'</strong><label><input type="checkbox" class="tv-toggle" data-id="'+c.id+'" '+(c.show_on_tv?"checked":"")+'> テレビに表示</label><button class="action-button secondary card-delete" data-id="'+c.id+'">解除</button></div>'+drawCard(c)+'</section>').join("")+'</div>'+
       (p.cards.length<3?'<div class="participant-add-row"><select class="card-select" data-person="'+p.id+'"><option value="">カード番号を選択</option>'+options+'</select><button class="action-button add-person-card" data-person="'+p.id+'">カード追加</button></div>':'<p class="help">登録上限の3枚です。</p>')+'</article>';
   }).join("") || '<p class="help">参加者はまだ登録されていません。</p>';
   // 同じ参加者の選択値を復元。カードが他で登録済みになった場合は復元しない
   document.querySelectorAll("#participant-list .card-select").forEach(el=>{
     const previous=selectedValues.get(el.dataset.person);
     if(previous && Array.from(el.options).some(option=>option.value===previous)) el.value=previous;
   });
   if(activePerson){
     const restored=document.querySelector('#participant-list .card-select[data-person="'+activePerson+'"]');
     if(restored) restored.focus({preventScroll:true});
   }
 }
 async function refresh(force=false){if(!force && (selectorInteraction || document.activeElement?.classList?.contains("card-select"))) return;try{const r=await fetch("/bingo/api/admin/state/",{cache:"no-store",credentials:"same-origin"});const data=await r.json();if(!r.ok)throw Error(data.error||("HTTP "+r.status));if(!force && (selectorInteraction || document.activeElement?.classList?.contains("card-select"))) return;render(data)}catch(e){console.error(e);const status=$("#participant-file-status");if(status)status.textContent="管理データの読み込みに失敗しました: "+e.message}}
 document.addEventListener("pointerdown",e=>{selectorInteraction=!!e.target.closest("#participant-list .card-select");},true);
 $("#participant-list").addEventListener("change",e=>{if(e.target.matches(".card-select")) selectorInteraction=false;});
 $("#participant-add").onclick=async()=>{try{const name=$("#participant-name").value.trim();if(!name)return;await api("/bingo/api/admin/participants/add/",{name});$("#participant-name").value="";await refresh(true)}catch(e){alert(e.message)}};
 $("#participant-list").addEventListener("click",async e=>{
   const detail=e.target.closest(".card-detail");
   if(detail){const id=String(detail.dataset.id);if(expandedCards.has(id))expandedCards.delete(id);else expandedCards.add(id);refresh(true);return;}
   const del=e.target.closest(".participant-delete"),add=e.target.closest(".add-person-card"),cardDel=e.target.closest(".card-delete");
   try{
     if(del&&confirm("この参加者と割り当てカードを削除しますか？")) await api("/bingo/api/admin/participants/"+del.dataset.id+"/delete/");
     if(add){const id=add.dataset.person,select=$('.card-select[data-person="'+id+'"]');if(!select.value)throw Error("カード番号を選択してください。");await api("/bingo/api/admin/participants/"+id+"/cards/add/",{card_number:Number(select.value)});}
     if(cardDel&&confirm("このカードの割り当てを解除しますか？")) await api("/bingo/api/admin/participant-cards/"+cardDel.dataset.id+"/delete/");
     await refresh(true);
   }catch(err){alert(err.message)}
 });
 $("#participant-list").addEventListener("change",async e=>{
   const toggle=e.target.closest(".tv-toggle");if(!toggle)return;
   try{await api("/bingo/api/admin/participant-cards/"+toggle.dataset.id+"/update/",{show_on_tv:toggle.checked});await refresh(true)}catch(err){alert(err.message);toggle.checked=!toggle.checked}
 });
 // 参加者一覧を定期的に再描画すると、ネイティブselectの選択ポップアップが閉じるため自動ポーリングしない。
 // 初回表示と、追加・削除・カード操作などの完了時だけ再取得する。
 refresh();
})();