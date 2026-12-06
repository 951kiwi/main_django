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

  function setAuthStatus(connected) {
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
    open.href = "https://open.spotify.com/";
    if (message) message.textContent = text || "";
  }
  async function refresh() {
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
      message.textContent = "";
      if (data.image) {
        if (art.src !== data.image) art.src = data.image;
        art.hidden = false;
        placeholder.hidden = true;
      } else {
        art.hidden = true;
        placeholder.hidden = false;
      }
      open.href = data.url || "https://open.spotify.com/";
    } catch (error) {
      if (message) message.textContent = "Spotify情報を取得できません";
      console.error("Spotify now-playing error:", error);
    }
  }
  refresh();
  window.setInterval(refresh, 10000);
  window.setInterval(renderProgress, 250);
  window.addEventListener("resize", () => {
    if (currentTrack) {
      const parts = currentTrack.split("|");
      setMarquee("music-track-wrap", parts[0]);
      setMarquee("music-artist-wrap", parts[1]);
    }
  });
})();

/* Bass-reactive bounce: analyze low frequencies picked up by the display PC microphone. */
(() => {
  const button = document.getElementById("bass-sync");
  const card = document.querySelector(".spotify-mini-widget");
  if (!button || !card) return;
  let audioContext = null, analyser = null, source = null, stream = null, raf = 0, smooth = 0;
  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (stream) stream.getTracks().forEach(track => track.stop());
    stream = null; source = null; analyser = null;
    if (audioContext) audioContext.close().catch(() => {});
    audioContext = null;
    card.style.setProperty("--bass-pulse", "1");
    card.style.boxShadow = "";
    button.textContent = "BASS OFF";
    button.classList.remove("is-on");
    button.setAttribute("aria-pressed", "false");
  };
  const animate = () => {
    if (!analyser) return;
    const bins = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(bins);
    const nyquist = audioContext.sampleRate / 2;
    const lowEnd = Math.max(2, Math.ceil(150 / nyquist * bins.length));
    let sum = 0;
    for (let i = 0; i < lowEnd; i++) sum += bins[i] / 255;
    const bass = sum / lowEnd;
    smooth = Math.max(bass, smooth * 0.84);
    const pulse = 1 + Math.min(0.105, Math.max(0, smooth - 0.035) * 0.24);
    card.style.setProperty("--bass-pulse", pulse.toFixed(3));
    card.style.boxShadow = "0 0 " + Math.round(smooth * 38) + "px rgba(30,215,96," + Math.min(.5, smooth).toFixed(2) + ")";
    raf = requestAnimationFrame(animate);
  };
  button.addEventListener("click", async () => {
    if (stream) { stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia) {
      button.textContent = "MIC N/A";
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
      audioContext = new (window.AudioContext || window.webkitAudioContext)();
      await audioContext.resume();
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.72;
      source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);
      button.textContent = "BASS ON";
      button.classList.add("is-on");
      button.setAttribute("aria-pressed", "true");
      animate();
    } catch (error) {
      stop();
      button.textContent = error.name === "NotAllowedError" ? "MIC BLOCKED" : "MIC ERROR";
      console.warn("Bass microphone permission/audio error:", error);
    }
  });
  window.addEventListener("pagehide", stop);
})();
