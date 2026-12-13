/*
 * BassDetector: detect low-frequency energy from the PC's audio output or a microphone.
 *
 *   const bass = new BassDetector({ onBass: (level) => { ... } });   // level: 0..1
 *   await bass.start("system");   // PC audio via screen share ("システム音声を共有" must be checked)
 *   await bass.start("mic");      // microphone
 *   bass.stop();
 *   bass.openSettings(anchorElement);   // low-frequency range / gain panel
 */

const STORAGE_KEY = "bingo.bassDetector.settings";
const DEFAULTS = { minHz: 20, maxHz: 150, gain: 1 };
const LIMITS = { minHz: [10, 400], maxHz: [40, 600], gain: [0.2, 4] };

const clamp = (value, [lo, hi]) => Math.min(hi, Math.max(lo, value));

export class BassDetector {
  constructor({ onBass = () => {}, onStop = () => {}, storageKey = STORAGE_KEY } = {}) {
    this.onBass = onBass;
    this.onStop = onStop;
    this.storageKey = storageKey;
    this.settings = this.#loadSettings();
    this.source = null;
    this.level = 0;
    this._ctx = null;
    this._analyser = null;
    this._bins = null;
    this._stream = null;
    this._raf = 0;
    this._panel = null;
    this._meter = null;
    this._closePanel = null;
  }

  get running() {
    return this._stream !== null;
  }

  async start(source = "mic") {
    if (source !== "mic" && source !== "system") throw new Error(`Unknown source: ${source}`);
    this.stop({ silent: true });
    const stream = source === "system" ? await this.#getSystemStream() : await this.#getMicStream();
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      stream.getTracks().forEach((track) => track.stop());
      const error = new Error("画面共有で「システム音声を共有」がオンになっていません");
      error.name = "NoAudioTrackError";
      throw error;
    }

    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    await ctx.resume();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.72;
    // Feed only the audio tracks; the analyser is not connected to the speakers, so nothing echoes.
    ctx.createMediaStreamSource(new MediaStream(audioTracks)).connect(analyser);

    this._ctx = ctx;
    this._analyser = analyser;
    this._bins = new Uint8Array(analyser.frequencyBinCount);
    this._stream = stream;
    this.source = source;
    // The user can end sharing from Chrome's "共有を停止" bar; treat that as a stop.
    stream.getTracks().forEach((track) => track.addEventListener("ended", () => this.stop()));
    this.#tick();
  }

  stop({ silent = false } = {}) {
    const wasRunning = this.running;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    if (this._stream) this._stream.getTracks().forEach((track) => track.stop());
    this._stream = null;
    this._analyser = null;
    this._bins = null;
    if (this._ctx) this._ctx.close().catch(() => {});
    this._ctx = null;
    this.source = null;
    this.level = 0;
    this.#updateMeter();
    if (wasRunning && !silent) this.onStop();
  }

  openSettings(anchor) {
    if (this._panel) {
      this.closeSettings();
      return;
    }
    const panel = document.createElement("div");
    panel.className = "bass-settings";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "低音範囲の設定");
    panel.innerHTML = `
      <div class="bass-settings-title">低音範囲</div>
      <label>下限 <output data-out="minHz"></output>
        <input type="range" data-key="minHz" min="${LIMITS.minHz[0]}" max="${LIMITS.minHz[1]}" step="5"></label>
      <label>上限 <output data-out="maxHz"></output>
        <input type="range" data-key="maxHz" min="${LIMITS.maxHz[0]}" max="${LIMITS.maxHz[1]}" step="5"></label>
      <label>感度 <output data-out="gain"></output>
        <input type="range" data-key="gain" min="${LIMITS.gain[0]}" max="${LIMITS.gain[1]}" step="0.1"></label>
      <div class="bass-settings-meter" aria-hidden="true"><span></span></div>
      <div class="bass-settings-actions"><button type="button" data-action="reset">初期値</button><button type="button" data-action="close">閉じる</button></div>`;

    const render = () => {
      for (const input of panel.querySelectorAll("input[data-key]")) input.value = this.settings[input.dataset.key];
      panel.querySelector('[data-out="minHz"]').textContent = `${this.settings.minHz} Hz`;
      panel.querySelector('[data-out="maxHz"]').textContent = `${this.settings.maxHz} Hz`;
      panel.querySelector('[data-out="gain"]').textContent = `×${Number(this.settings.gain).toFixed(1)}`;
    };
    panel.addEventListener("input", (event) => {
      const key = event.target.dataset.key;
      if (!key) return;
      const next = { ...this.settings, [key]: Number(event.target.value) };
      // Keep at least 10 Hz between the bounds by pushing the other one.
      if (key === "minHz" && next.maxHz < next.minHz + 10) next.maxHz = clamp(next.minHz + 10, LIMITS.maxHz);
      if (key === "maxHz" && next.minHz > next.maxHz - 10) next.minHz = clamp(next.maxHz - 10, LIMITS.minHz);
      this.#saveSettings(next);
      render();
    });
    panel.addEventListener("click", (event) => {
      const action = event.target.dataset?.action;
      if (action === "reset") { this.#saveSettings({ ...DEFAULTS }); render(); }
      if (action === "close") this.closeSettings();
    });

    document.body.appendChild(panel);
    render();
    this._panel = panel;
    this._meter = panel.querySelector(".bass-settings-meter span");
    this.#updateMeter();
    this.#positionPanel(anchor);

    const onPointerDown = (event) => {
      if (!panel.contains(event.target) && !anchor?.contains(event.target)) this.closeSettings();
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") { event.stopPropagation(); this.closeSettings(); }
    };
    const onResize = () => this.#positionPanel(anchor);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    this._closePanel = () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
    panel.querySelector("input")?.focus();
  }

  closeSettings() {
    this._closePanel?.();
    this._closePanel = null;
    this._panel?.remove();
    this._panel = null;
    this._meter = null;
  }

  #tick = () => {
    if (!this._analyser) return;
    this._analyser.getByteFrequencyData(this._bins);
    const hzPerBin = this._ctx.sampleRate / this._analyser.fftSize;
    const from = Math.max(1, Math.floor(this.settings.minHz / hzPerBin));
    const to = Math.max(from + 1, Math.ceil(this.settings.maxHz / hzPerBin));
    let sum = 0;
    for (let i = from; i < to; i++) sum += this._bins[i];
    const raw = sum / ((to - from) * 255);
    this.level = Math.min(1, raw * this.settings.gain);
    this.#updateMeter();
    try {
      this.onBass(this.level);
    } catch (error) {
      console.error("BassDetector onBass error:", error);
    }
    this._raf = requestAnimationFrame(this.#tick);
  };

  #updateMeter() {
    if (this._meter) this._meter.style.width = `${Math.round(this.level * 100)}%`;
  }

  #positionPanel(anchor) {
    const panel = this._panel;
    if (!panel) return;
    const rect = anchor?.getBoundingClientRect?.() ?? { left: 16, bottom: 16 };
    const width = panel.offsetWidth;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    panel.style.left = `${left}px`;
    panel.style.top = `${rect.bottom + 6}px`;
  }

  async #getMicStream() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error("getUserMedia unavailable"), { name: "NotSupportedError" });
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  }

  async #getSystemStream() {
    if (!navigator.mediaDevices?.getDisplayMedia) throw Object.assign(new Error("getDisplayMedia unavailable"), { name: "NotSupportedError" });
    // Chrome on Windows only captures system audio when sharing the entire screen
    // (a tab share would only carry that tab's audio), so steer the picker to "画面全体".
    return navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 1, displaySurface: "monitor" },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: "include",
      selfBrowserSurface: "exclude",
      surfaceSwitching: "exclude",
      monitorTypeSurfaces: "include",
      preferCurrentTab: false,
    });
  }

  #loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(this.storageKey) || "{}");
      return this.#normalize({ ...DEFAULTS, ...saved });
    } catch {
      return { ...DEFAULTS };
    }
  }

  #saveSettings(next) {
    this.settings = this.#normalize(next);
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.settings));
    } catch {
      /* storage unavailable: keep settings for this page only */
    }
  }

  #normalize(s) {
    const out = {};
    for (const key of Object.keys(DEFAULTS)) {
      const value = Number(s[key]);
      out[key] = clamp(Number.isFinite(value) ? value : DEFAULTS[key], LIMITS[key]);
    }
    if (out.maxHz <= out.minHz) out.maxHz = clamp(out.minHz + 10, LIMITS.maxHz);
    return out;
  }
}

export default BassDetector;
