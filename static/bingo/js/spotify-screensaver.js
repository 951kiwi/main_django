(() => {
  const $ = (id) => document.getElementById(id);
  const clock = $("music-clock");
  const track = $("music-track");
  const artist = $("music-artist");
  const album = $("music-album");
  const state = $("music-state");
  const message = $("music-message");
  const art = $("music-art");
  const placeholder = $("music-art-placeholder");
  const open = $("music-open");
  const updated = $("music-updated");
  const authStatus = $("spotify-auth-status");
  const connectLink = $("spotify-connect");
  const endpoint = window.SPOTIFY_NOW_PLAYING_URL;

  function setAuthStatus(connected, detail) {
    if (!authStatus) return;
    authStatus.textContent = connected ? "Spotify 認証済み" : "Spotify 未認証";
    authStatus.classList.toggle("is-connected", connected);
    authStatus.classList.toggle("is-disconnected", !connected);
    if (connectLink) connectLink.textContent = connected ? "Spotifyを再認証" : "Spotifyを接続";
    if (detail && message) message.textContent = detail;
  }
  function tickClock() {
    if (clock) clock.textContent = new Intl.DateTimeFormat("ja-JP", {hour:"2-digit", minute:"2-digit", second:"2-digit"}).format(new Date());
  }
  function showIdle(text) {
    state.textContent = "NOT PLAYING";
    track.textContent = "現在再生中の曲はありません";
    artist.textContent = "Windows PCのSpotifyで音楽を再生してください";
    album.textContent = "";
    message.textContent = text || "再生を検知すると自動で表示します";
    art.hidden = true;
    placeholder.hidden = false;
    open.href = "https://open.spotify.com/";
  }
  async function refresh() {
    try {
      const response = await fetch(endpoint, {cache:"no-store", credentials:"same-origin"});
      const data = await response.json();
      if (!data.connected) {
        setAuthStatus(false);
        showIdle(data.error || "Spotify未認証です。Spotifyを接続してください。");
        return;
      }
      setAuthStatus(true);
      if (!data.playing || !data.track) {
        showIdle("Spotifyは認証済みです。Windows PCで再生を開始してください。");
        return;
      }
      state.textContent = "NOW PLAYING";
      track.textContent = data.track;
      artist.textContent = data.artist || "アーティスト情報なし";
      album.textContent = data.album || "";
      message.textContent = "Windows PCのSpotifyと連動中";
      if (data.image) {
        if (art.src !== data.image) art.src = data.image;
        art.hidden = false;
        placeholder.hidden = true;
      } else {
        art.hidden = true;
        placeholder.hidden = false;
      }
      open.href = data.url || "https://open.spotify.com/";
      if (updated) updated.textContent = "自動更新 10秒";
    } catch (_) {
      message.textContent = "Spotifyとの通信に失敗しました。接続を確認してください。";
    }
  }
  tickClock();
  refresh();
  window.setInterval(tickClock, 1000);
  window.setInterval(refresh, 10000);
})();
