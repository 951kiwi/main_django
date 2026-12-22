(() => {
  const $ = (id) => document.getElementById(id);
  const track = $("music-track");
  const artist = $("music-artist");
  const state = $("music-state");
  const message = $("music-message");
  const art = $("music-art");
  const placeholder = $("music-art-placeholder");
  const open = $("music-open");
  const authStatus = $("spotify-auth-status");
  const connectLink = $("spotify-connect");
  const time = $("music-time");
  const progressFill = $("music-progress-fill");
  const endpoint = window.SPOTIFY_NOW_PLAYING_URL;
  let currentTrack = null;
  let progressMs = 0;
  let durationMs = 0;
  let lastProgressAt = 0;
  let isPlaying = false;
  let inFlight = false;
  let trackEndTimer = 0;
  const POLL_MS = 5000;          // 手動スキップなどはこの間隔で拾う
  const TRACK_END_GRACE_MS = 700; // 曲の終わり予定時刻から少し待って Spotify 側の切り替えを待つ

  // ESP32 TCP Host はタイトルのこの印で、Spotifyの認証が済んだかを知る（済んでいればPCでSpotifyを裏で開く）
  const SPOTIFY_TITLE_MARK = " | Spotify接続中";
  const baseTitle = document.title.replace(SPOTIFY_TITLE_MARK, "");
  function setAuthStatus(connected) {
    if (document.title.startsWith(baseTitle)) document.title = connected ? baseTitle + SPOTIFY_TITLE_MARK : baseTitle;
    if (!authStatus) return;
    authStatus.textContent = connected ? "SPOTIFY 接続中" : "SPOTIFY 未認証";
    authStatus.classList.toggle("is-connected", connected);
    authStatus.classList.toggle("is-disconnected", !connected);
    if (connectLink) connectLink.textContent = connected ? "再認証" : "Spotifyを接続";
  }
  function formatTime(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }
  function setMarquee(id, value) {
    const wrap = $(id);
    if (!wrap) return;
    const span = wrap.querySelector("span");
    span.textContent = value || "";
    wrap.classList.remove("is-overflowing");
    span.style.removeProperty("--marquee-distance");
    span.style.removeProperty("--marquee-duration");
    requestAnimationFrame(() => {
      const distance = span.scrollWidth - wrap.clientWidth;
      if (distance > 2) {
        span.style.setProperty("--marquee-distance", "-" + distance + "px");
        span.style.setProperty("--marquee-duration", Math.max(5, Math.min(14, distance / 12)) + "s");
        wrap.classList.add("is-overflowing");
      }
    });
  }
  function renderProgress() {
    const current = isPlaying ? Math.min(progressMs + (Date.now() - lastProgressAt), durationMs) : progressMs;
    if (time) time.textContent = formatTime(current) + " / " + formatTime(durationMs);
    if (progressFill) progressFill.style.width = (durationMs > 0 ? Math.min(100, current / durationMs * 100) : 0) + "%";
  }
  function showIdle(text) {
    currentTrack = null;
    isPlaying = false;
    state.textContent = "NOT PLAYING";
    setMarquee("music-track-wrap", "現在再生中の曲はありません");
    setMarquee("music-artist-wrap", "Spotifyで音楽を再生してください");
    progressMs = 0;
    durationMs = 0;
    renderProgress();
    art.hidden = true;
    placeholder.hidden = false;
    if (open) open.href = "https://open.spotify.com/";
    if (message) message.textContent = text || "";
  }
  // 曲が終わる予定の時刻にもう一度読み込み、次の曲をポーリングを待たずにすぐ表示する
  function scheduleTrackEnd() {
    clearTimeout(trackEndTimer);
    if (!isPlaying || durationMs <= 0) return;
    const remaining = Math.max(0, durationMs - progressMs);
    trackEndTimer = setTimeout(refresh, remaining + TRACK_END_GRACE_MS);
  }
  async function refresh() {
    if (inFlight) return;
    inFlight = true;
    try {
      const response = await fetch(endpoint, {cache:"no-store", credentials:"same-origin"});
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      setAuthStatus(!!data.connected);
      if (!data.connected) {
        showIdle(data.error || "Spotifyを接続してください");
        return;
      }
      if (!data.playing || !data.track) {
        showIdle("再生待機中");
        state.textContent = "PAUSED";
        return;
      }
      const key = data.track + "|" + data.artist + "|" + data.url;
      if (key !== currentTrack) {
        currentTrack = key;
        setMarquee("music-track-wrap", data.track);
        setMarquee("music-artist-wrap", data.artist || "アーティスト情報なし");
      }
      state.textContent = "NOW PLAYING";
      progressMs = Number(data.progress_ms || 0);
      durationMs = Number(data.duration_ms || 0);
      lastProgressAt = Date.now();
      isPlaying = true;
      renderProgress();
      scheduleTrackEnd();
      if (message) message.textContent = "";
      if (data.image) {
        if (art.src !== data.image) art.src = data.image;
        art.hidden = false;
        placeholder.hidden = true;
      } else {
        art.hidden = true;
        placeholder.hidden = false;
      }
      if (open) open.href = data.url || "https://open.spotify.com/";
    } catch (error) {
      if (message) message.textContent = "Spotify情報を取得できません";
      console.error("Spotify now-playing error:", error);
    } finally {
      inFlight = false;
    }
  }
  refresh();
  window.setInterval(refresh, POLL_MS);
  // タブが前面に戻ったときもすぐ更新する
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  window.setInterval(renderProgress, 250);
  window.addEventListener("resize", () => {
    if (currentTrack) {
      const parts = currentTrack.split("|");
      setMarquee("music-track-wrap", parts[0]);
      setMarquee("music-artist-wrap", parts[1]);
    }
  });
})();
