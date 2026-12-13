(() => {
 const root=document.getElementById("participant-tv"),list=document.getElementById("participant-tv-list");
 if(!root||!list)return;
 const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
 function render(people){
  if(!Array.isArray(people)||!people.length){root.classList.add("hidden");return}
  list.innerHTML=people.map(p=>'<article class="participant-tv-person"><header><strong>'+esc(p.name)+'</strong><span>BINGO '+p.bingo+'　/　REACH '+p.reach+'</span></header><div class="participant-tv-cards">'+p.cards.map(c=>'<section class="participant-tv-card"><div class="participant-tv-card-title">CARD '+c.card_number+' <b>BINGO '+c.bingo+'</b><b>REACH '+c.reach+'</b></div><div class="participant-tv-grid">'+c.numbers.map((n,i)=>'<span class="'+(c.marked[i]?"marked ":"")+(n===0?"free":"")+'">'+(n===0?"FREE":n)+'</span>').join("")+'</div></section>').join("")+'</div></article>').join("");
  root.classList.remove("hidden");
 }
 async function refresh(){try{const r=await fetch("/bingo/api/tv/state/",{cache:"no-store"});if(!r.ok)return;const d=await r.json();render(d.participant_display||[])}catch(e){console.warn("participant display",e)}}
 refresh();setInterval(refresh,2500);
})();