(() => {
 const $=s=>document.querySelector(s),csrf=()=>document.cookie.split("; ").find(x=>x.startsWith("csrftoken="))?.split("=")[1]||"";let state=null;const dirtySettings=new Set();
 function message(s){const e=$("#admin-message");e.textContent=s;e.classList.add("show");setTimeout(()=>e.classList.remove("show"),2600)}
 async function api(url,body=null){const r=await fetch(url,{method:body===null?"GET":"POST",headers:{"Content-Type":"application/json","X-CSRFToken":csrf()},body:body===null?undefined:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Error(d.error||"エラー");return d}
 async function action(url,body,msg){try{await api(url,body);await refresh();message(msg)}catch(e){message(e.message)}}
 function render(s){state=s;const drawn=new Set(s.drawn_numbers||[]);$("#stat-drawn").textContent=drawn.size;$("#stat-remaining").textContent=75-drawn.size;$("#stat-round").textContent=s.round_number;$("#stat-reloads").textContent=s.mode==="default"?"∞":s.reloads_remaining;if(!dirtySettings.has("mode")&&document.activeElement!==$("#next-mode"))$("#next-mode").value=s.next_mode||"default";if(!dirtySettings.has("pinball")&&document.activeElement!==$("#pinball-range"))$("#pinball-range").value=s.pinball_range||"1-15";if(!dirtySettings.has("half")&&document.activeElement!==$("#half-range"))$("#half-range").value=s.half_range||"1-35";
 $("#admin-cards").innerHTML=s.cards.map(c=>'<div class="admin-card"><small>CARD '+c.slot+'</small><strong>'+c.number+'</strong>'+(c.candidates?.length?'<small>'+c.candidates.join(" / ")+'</small>':"")+'</div>').join("");
 $("#admin-history").innerHTML=s.draws.length?s.draws.map(d=>'<span class="history-chip">'+d.number+'</span>').join(""):"まだ抽選されていません。";
 $("#admin-number-board").innerHTML=s.numbers.map(n=>{const isDrawn=drawn.has(n.number);return '<button class="admin-number '+(isDrawn?"drawn ":"")+(!n.enabled?"off":"")+'" data-number="'+n.number+'" '+(isDrawn?"disabled":"")+'>'+n.number+'</button>'}).join("")}
 async function refresh(){try{render(await api("/bingo/api/admin/state/"))}catch(e){console.error(e)}}
 async function saveMode(){dirtySettings.add("mode");try{await api("/bingo/api/admin/mode/",{mode:$("#next-mode").value});dirtySettings.delete("mode");message("次のゲームモードを保存しました。");return true}catch(e){message(e.message);return false}}
 async function saveRanges(){dirtySettings.add("pinball");dirtySettings.add("half");try{await api("/bingo/api/admin/ranges/",{pinball_range:$("#pinball-range").value,half_range:$("#half-range").value});dirtySettings.delete("pinball");dirtySettings.delete("half");message("範囲設定を保存しました。");return true}catch(e){message(e.message);return false}}
 $("#next-mode").addEventListener("change",saveMode);
 $("#pinball-range").addEventListener("change",saveRanges);
 $("#half-range").addEventListener("change",saveRanges);
 $("#save-settings").onclick=async()=>{try{await api("/bingo/api/admin/mode/",{mode:$("#next-mode").value});await api("/bingo/api/admin/ranges/",{pinball_range:$("#pinball-range").value,half_range:$("#half-range").value});message("設定を保存しました。");await refresh()}catch(e){message(e.message)}};
 $("#start-round").onclick=async()=>{const ok=await Promise.all([saveMode(),saveRanges()]);if(ok.every(Boolean))await action("/bingo/api/admin/round/start/",{},"新しいラウンドを開始しました。")};
 $("#reroll").onclick=()=>action("/bingo/api/admin/reroll/",{},"カードを再配置しました。");
 $("#reset").onclick=()=>{if(confirm("抽選履歴を含めてゲームをリセットしますか？"))action("/bingo/api/admin/reset/",{},"ゲームをリセットしました。")};
 $("#add-number-btn").onclick=()=>action("/bingo/api/admin/number/add/",{number:Number($("#add-number").value)},"番号を抽選対象にしました。");
 $("#admin-number-board").onclick=e=>{const b=e.target.closest("button[data-number]");if(!b)return;const n=+b.dataset.number,obj=state.numbers.find(x=>x.number===n);action("/bingo/api/admin/number/state/",{number:n,enabled:!obj.enabled},n+"番の設定を変更しました。")};
 refresh();setInterval(refresh,2200);
})();