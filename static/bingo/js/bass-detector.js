/*
 * BassDetector: detect low-frequency energy from the PC's audio output or a microphone.
 *
 *   const bass = new BassDetector({ onBass: (level, intensity, info) => { ... } });
 *     level:     0..1 amplitude of the low band (下限〜上限 Hz), after 感度 / 自動調整
 *     intensity: 0..1 the same, with the 遊び (dead zone) removed: 0 up to the threshold, 1 at the far right
 *     info:      { amp, centroidHz, hit } raw band amplitude, the "center" frequency of 20-500 Hz (null when silent),
 *                and whether a beat was detected in this frame (自動モード only)
 *   自動モード (settings.beat): the band, gain and threshold are chosen from the music (beat-tracker.js) and
 *   level / intensity become a pulse that jumps on every beat; the manual sliders are ignored.
 *   bass.setBeatMode(true | false);
 *   await bass.start();           // uses bass.selectedSource ("system" by default)
 *   await bass.start("system");   // PC audio via screen share ("システム音声を共有" must be checked)
 *   await bass.start("mic");      // microphone
 *   bass.stop();
 *   bass.openSettings(anchorElement);   // source / low-frequency range / gain panel with spectrum + waveform
 */

import { BeatTracker, BEAT_BANDS } from "./beat-tracker.js?v=20261224-2";

const STORAGE_KEY = "bingo.bassDetector.settings";
const DEFAULTS = { minHz: 20, maxHz: 150, gain: 1, floor: 0.05, auto: true, beat: true };
const LIMITS = { minHz: [10, 400], maxHz: [40, 500], gain: [0.2, 8], floor: [0, 0.8] };

// 自動調整: the loudest recent band amplitude becomes the far right of the meter.
// That reference halves every PEAK_HALF_LIFE_MS of quieter sound, and never drops below AUTO_MIN_PEAK
// so silence or room noise is not blown up to full scale.
const PEAK_HALF_LIFE_MS = 4000;
const AUTO_MIN_PEAK = 0.02;

const SOURCES = ["system", "mic"];
const SCOPE_MIN_HZ = 20;
const SCOPE_MAX_HZ = 500;
const SCOPE_GRID = [30, 50, 100, 200, 300];

const clamp = (value, [lo, hi]) => Math.min(hi, Math.max(lo, value));

export class BassDetector {
  constructor({
    onBass = () => {},
    onStop = () => {},
    onSourceChange = () => {},
    onBeatModeChange = () => {},
    defaultSource = "system",
    storageKey = STORAGE_KEY,
  } = {}) {
    this.onBass = onBass;
    this.onStop = onStop;
    this.onSourceChange = onSourceChange;
    this.onBeatModeChange = onBeatModeChange;
    this.selectedSource = SOURCES.includes(defaultSource) ? defaultSource : "system";
    this.storageKey = storageKey;
    this.settings = this.#loadSettings();
    this.source = null;
    this.level = 0;
    this.intensity = 0;
    this._ctx = null;
    this._analyser = null;
    this._bins = null;
    this._dbs = null;
    this._band = null;
    this._bandWave = null;
    this._filters = [];
    this._beat = new BeatTracker();
    this._beatBands = [];
    this._peak = 0;
    this._scale = 1;
    this._lastTick = 0;
    this._stream = null;
    this._raf = 0;
    this._panel = null;
    this._live = null;
    this._meter = null;
    this._scope = null;
    this._closePanel = null;
  }

  get running() {
    return this._stream !== null;
  }

  get beatMode() {
    return this.settings.beat;
  }

  setBeatMode(on) {
    this.#saveSettings({ ...this.settings, beat: Boolean(on) });
    this._renderPanel?.();
  }

  // The band being listened to: chosen by the beat tracker in 自動モード, otherwise the sliders.
  get range() {
    const { beat, minHz, maxHz } = this.settings;
    return beat ? BEAT_BANDS[this._beat.band] : [minHz, maxHz];
  }

  async start(source = this.selectedSource) {
    if (!SOURCES.includes(source)) throw new Error(`Unknown source: ${source}`);
    this.selectedSource = source;
    this.#syncSourceSelect();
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
    // Feed only the audio tracks; nothing is connected to the speakers, so nothing echoes.
    const input = ctx.createMediaStreamSource(new MediaStream(audioTracks));

    // Spectrum for the settings panel and the color (centroid).
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.72;
    input.connect(analyser);

    // Band-pass (2x high-pass at 下限, 2x low-pass at 上限, 24 dB/oct) whose amplitude drives the level.
    const bandPass = (minHz, maxHz) => {
      const filters = ["highpass", "highpass", "lowpass", "lowpass"].map((type) => {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.Q.value = Math.SQRT1_2;
        f.frequency.value = type === "highpass" ? minHz : maxHz;
        return f;
      });
      const output = ctx.createAnalyser();
      output.fftSize = 2048;
      filters.reduce((prev, f) => prev.connect(f), input).connect(output);
      return { filters, output };
    };
    this._beat.reset();
    this._beatBands = BEAT_BANDS.map(([lo, hi]) => bandPass(lo, hi).output);
    const { filters, output: band } = bandPass(...this.range);

    this._ctx = ctx;
    this._analyser = analyser;
    this._bins = new Uint8Array(analyser.frequencyBinCount);
    this._dbs = new Float32Array(analyser.frequencyBinCount);
    this._band = band;
    this._bandWave = new Float32Array(band.fftSize);
    this._filters = filters;
    this._peak = 0;
    this._lastTick = performance.now();
    this.#applyFilters();
    this._stream = stream;
    this.source = source;
    // The user can end sharing from Chrome's "共有を停止" bar; treat that as a stop.
    stream.getTracks().forEach((track) => track.addEventListener("ended", () => this.stop()));
    this.#showRange();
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
    this._dbs = null;
    this._band = null;
    this._bandWave = null;
    this._filters = [];
    this._beatBands = [];
    this._beat.reset();
    this._peak = 0;
    if (this._ctx) this._ctx.close().catch(() => {});
    this._ctx = null;
    this.source = null;
    this.level = 0;
    this.intensity = 0;
    this.#updateMeter();
    this.#showRange();
    this.#drawScope();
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
    panel.setAttribute("aria-label", "低音の設定");
    panel.innerHTML = `
      <div class="bass-settings-title">低音の設定</div>
      <label class="bass-settings-source">取り込み元
        <select data-source>
          <option value="system">PCの音</option>
          <option value="mic">マイク</option>
        </select></label>
      <div class="bass-settings-hint" data-hint></div>
      <label class="bass-settings-check bass-settings-beat"><input type="checkbox" data-key="beat"> 自動モード
        <small>曲の「ドンドン」を自動で探して合わせる。オフにすると下の設定で手動調整</small></label>
      <div class="bass-settings-now" data-now></div>
      <div class="bass-live" data-live>
        <div class="bass-live-head"><b>どこを読んでいるか</b><small>メリハリの強さ・常に計算中</small></div>
        ${BEAT_BANDS.map(([lo, hi]) => `<div class="bass-live-band"><span>${lo}〜${hi} Hz</span><div><i></i></div><em></em></div>`).join("")}
        <div class="bass-live-head"><b>ドンの基準</b><small data-live-state></small></div>
        <div class="bass-live-rise"><i></i><u></u></div>
        <div class="bass-settings-caption">緑（音の急な増え方）が黄色の線を超えると「ドン」。右端は最近いちばん強かったドン</div>
        <dl><dt>いまの増え方</dt><dd data-live-rise></dd><dt>基準（黄色の線）</dt><dd data-live-threshold></dd>
          <dt>最近いちばん強いドン</dt><dd data-live-peak></dd><dt>直近10秒のドン</dt><dd data-live-hits></dd></dl>
      </div>
      <canvas class="bass-settings-scope" aria-label="周波数スペクトルと低音の波形"></canvas>
      <div class="bass-settings-caption">上: 20〜500Hz のスペクトル／下: 低音だけの波形</div>
      <fieldset data-manual>
      <label>下限 <output data-out="minHz"></output>
        <input type="range" data-key="minHz" min="${LIMITS.minHz[0]}" max="${LIMITS.minHz[1]}" step="5"></label>
      <label>上限 <output data-out="maxHz"></output>
        <input type="range" data-key="maxHz" min="${LIMITS.maxHz[0]}" max="${LIMITS.maxHz[1]}" step="5"></label>
      <label>感度 <output data-out="gain"></output>
        <input type="range" data-key="gain" min="${LIMITS.gain[0]}" max="${LIMITS.gain[1]}" step="0.1"></label>
      <label class="bass-settings-check"><input type="checkbox" data-key="auto"> 自動調整
        <small>最近いちばん大きかった低音を右端にする</small></label>
      <label>遊び <output data-out="floor"></output>
        <input type="range" data-key="floor" min="${LIMITS.floor[0]}" max="${LIMITS.floor[1]}" step="0.01"></label>
      </fieldset>
      <div class="bass-settings-meter" aria-hidden="true"><span></span><i></i></div>
      <div class="bass-settings-caption" data-floor-caption>暗い部分は反応しない「遊び」。緑が右端に届くと最大</div>
      <div class="bass-settings-actions"><button type="button" data-action="reset">初期値</button><button type="button" data-action="close">閉じる</button></div>`;

    const render = () => {
      for (const input of panel.querySelectorAll("input[data-key]")) {
        if (input.type === "checkbox") input.checked = this.settings[input.dataset.key];
        else input.value = this.settings[input.dataset.key];
      }
      panel.querySelector('[data-out="minHz"]').textContent = `${this.settings.minHz} Hz`;
      panel.querySelector('[data-out="maxHz"]').textContent = `${this.settings.maxHz} Hz`;
      panel.querySelector('[data-out="gain"]').textContent = `×${Number(this.settings.gain).toFixed(1)}`;
      panel.querySelector('[data-out="floor"]').textContent = `${Math.round(this.settings.floor * 100)}%`;
      panel.querySelector(".bass-settings-meter i").style.width = this.settings.beat ? "0" : `${this.settings.floor * 100}%`;
      panel.querySelector(".bass-settings-meter i").hidden = this.settings.beat;
      panel.querySelector("[data-manual]").hidden = this.settings.beat;
      panel.querySelector("[data-floor-caption]").textContent = this.settings.beat
        ? "ドンのたびに緑が伸びる" : "暗い部分は反応しない「遊び」。緑が右端に届くと最大";
      this.#showRange();
      this.#syncSourceSelect();
      this.#drawScope();
    };
    panel.addEventListener("change", (event) => {
      if (!event.target.matches("[data-source]")) return;
      this.selectedSource = event.target.value;
      this.#syncSourceSelect();
      this.onSourceChange(this.selectedSource);
    });
    panel.addEventListener("input", (event) => {
      const key = event.target.dataset.key;
      if (!key) return;
      const value = event.target.type === "checkbox" ? event.target.checked : Number(event.target.value);
      const next = { ...this.settings, [key]: value };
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
    this._panel = panel;
    this._renderPanel = render;
    this._live = {
      root: panel.querySelector("[data-live]"),
      bands: [...panel.querySelectorAll(".bass-live-band")],
      rise: panel.querySelector(".bass-live-rise i"),
      line: panel.querySelector(".bass-live-rise u"),
      text: Object.fromEntries(["state", "rise", "threshold", "peak", "hits"].map((k) => [k, panel.querySelector(`[data-live-${k}]`)])),
      textAt: 0,
    };
    this._meter = panel.querySelector(".bass-settings-meter span");
    this._scope = panel.querySelector(".bass-settings-scope");
    render();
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
    this._renderPanel = null;
    this._live = null;
    this._meter = null;
    this._scope = null;
  }

  #tick = () => {
    if (!this._analyser) return;
    const now = performance.now();
    const dt = Math.min(250, now - this._lastTick);
    this._lastTick = now;

    // Level = peak-equivalent amplitude (RMS x √2) of the band-passed signal: a full-scale sine reads 1.
    // This is linear, so a kick that is twice as loud really moves the meter twice as far.
    const { floor, beat } = this.settings;
    const gain = beat ? 1 : this.settings.gain;
    const auto = beat || this.settings.auto;
    const bandBefore = this._beat.band;
    const tracked = beat ? this._beat.update(this._beatBands.map((b) => this.#amplitude(b)), dt) : null;
    if (tracked && tracked.band !== bandBefore) {
      this.#applyFilters();
      this.#showRange();
    }
    const amp = this.#amplitude(this._band);   // last: leaves the band's waveform for the scope

    if (auto) {
      this._peak = Math.max(amp, this._peak * 0.5 ** (dt / PEAK_HALF_LIFE_MS));
      this._scale = gain / Math.max(this._peak, AUTO_MIN_PEAK);
    } else {
      this._scale = gain;
    }
    this.level = Math.min(1, amp * this._scale);
    this.intensity = this.level <= floor ? 0 : (this.level - floor) / (1 - floor);
    if (tracked) this.level = this.intensity = tracked.pulse;

    this._analyser.getByteFrequencyData(this._bins);
    const centroidHz = this.#centroid();
    this.#updateMeter();
    this.#updateLive(now);
    this.#drawScope();
    try {
      this.onBass(this.level, this.intensity, { amp, centroidHz, hit: tracked?.hit ?? false });
    } catch (error) {
      console.error("BassDetector onBass error:", error);
    }
    this._raf = requestAnimationFrame(this.#tick);
  };

  #amplitude(analyser) {
    const wave = this._bandWave;
    analyser.getFloatTimeDomainData(wave);
    let sq = 0;
    for (const v of wave) sq += v * v;
    return Math.min(1, Math.sqrt(sq / wave.length) * Math.SQRT2);
  }

  // Power-weighted center of 20-500 Hz on a log-frequency scale: low when kicks / sub-bass dominate,
  // higher when bass lines and low mids do. null when there is (almost) no sound.
  #centroid() {
    this._analyser.getFloatFrequencyData(this._dbs);
    const hzPerBin = this._ctx.sampleRate / this._analyser.fftSize;
    const from = Math.max(1, Math.floor(SCOPE_MIN_HZ / hzPerBin));
    const to = Math.min(this._dbs.length, Math.ceil(SCOPE_MAX_HZ / hzPerBin));
    let total = 0;
    let logSum = 0;
    for (let i = from; i < to; i++) {
      const power = 10 ** (this._dbs[i] / 10);
      total += power;
      logSum += power * Math.log(i * hzPerBin);
    }
    return total > 1e-9 ? Math.exp(logSum / total) : null;
  }

  #applyFilters() {
    const [hp1, hp2, lp1, lp2] = this._filters;
    if (!hp1 || !this._ctx) return;
    const t = this._ctx.currentTime;
    for (const f of [hp1, hp2]) f.frequency.setTargetAtTime(this.range[0], t, 0.02);
    for (const f of [lp1, lp2]) f.frequency.setTargetAtTime(this.range[1], t, 0.02);
  }

  #showRange() {
    const now = this._panel?.querySelector("[data-now]");
    if (!now) return;
    now.hidden = !this.settings.beat;
    this._live.root.hidden = !this.settings.beat || !this.running;
    now.textContent = this.running ? `いま合わせている低音: ${this.range[0]}〜${this.range[1]} Hz` : "BASS ON で検出を始めます";
  }

  // 自動モードの詳細。棒は毎フレーム、読む数字は 0.2 秒ごとに更新する
  #updateLive(now) {
    const live = this._live;
    if (!live || !this.settings.beat) return;
    const d = this._beat.details();
    live.bands.forEach((row, i) => {
      row.classList.toggle("is-active", i === d.band);
      row.querySelector("i").style.width = `${d.scores[i] * 100}%`;
    });
    const full = Math.max(d.peak, 1e-9);
    live.rise.style.width = `${Math.min(1, d.rise / full) * 100}%`;
    live.line.style.left = `${Math.min(1, d.threshold / full) * 100}%`;
    live.root.classList.toggle("is-hit", d.sinceHit < 120);
    if (now - live.textAt < 200) return;
    live.textAt = now;
    const percent = (v) => `${(v * 100).toFixed(1)}%`;
    live.bands.forEach((row, i) => {
      row.querySelector("em").textContent = i === d.band ? "使用中" : `${Math.round(d.scores[i] * 100)}`;
    });
    const seconds = (ms) => `${(ms / 1000).toFixed(1)}秒前`;
    live.text.state.textContent = d.silent && d.sinceHit > 1000 ? "無音" : Number.isFinite(d.sinceHit) ? `最後のドン ${seconds(d.sinceHit)}` : "ドンを待っています";
    live.text.rise.textContent = percent(d.rise);
    live.text.threshold.textContent = percent(d.threshold);
    live.text.peak.textContent = percent(d.peak);
    live.text.hits.textContent = `${d.hits}回`;
  }

  #updateMeter() {
    if (this._meter) this._meter.style.width = `${Math.round(this.level * 100)}%`;
  }

  #syncSourceSelect() {
    const panel = this._panel;
    if (!panel) return;
    panel.querySelector("[data-source]").value = this.selectedSource;
    panel.querySelector("[data-hint]").textContent = this.selectedSource === "system"
      ? "共有ダイアログで「画面全体」を選び「システム音声を共有」をオン"
      : "PCのマイクで拾った音を使います";
  }

  // 20-500 Hz spectrum (log frequency axis, low band highlighted) above the time-domain waveform.
  #drawScope() {
    const canvas = this._scope;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const specH = Math.round(h * 0.66);
    const waveTop = specH + 4;
    const waveH = h - waveTop;
    const fMax = this._ctx ? Math.min(SCOPE_MAX_HZ, this._ctx.sampleRate / 2) : SCOPE_MAX_HZ;
    const span = Math.log(fMax / SCOPE_MIN_HZ);
    const xOf = (f) => (Math.log(Math.max(f, SCOPE_MIN_HZ) / SCOPE_MIN_HZ) / span) * w;
    const fOf = (x) => SCOPE_MIN_HZ * Math.exp((x / w) * span);
    const [minHz, maxHz] = this.range;

    g.fillStyle = "rgba(30,215,96,.15)";
    g.fillRect(xOf(minHz), 0, xOf(maxHz) - xOf(minHz), specH);

    g.font = "9px sans-serif";
    g.textBaseline = "top";
    for (const f of SCOPE_GRID) {
      if (f >= fMax) continue;
      const x = Math.round(xOf(f)) + 0.5;
      g.fillStyle = "rgba(184,213,235,.12)";
      g.fillRect(x, 0, 1, specH);
      g.fillStyle = "rgba(184,213,235,.55)";
      g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x + 2, 1);
    }
    g.fillStyle = "rgba(184,213,235,.12)";
    g.fillRect(0, waveTop + waveH / 2, w, 1);

    if (!this._analyser) {
      g.fillStyle = "rgba(217,236,250,.7)";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.font = "11px sans-serif";
      g.fillText("BASS ON で波形を表示", w / 2, h / 2);
      g.textAlign = "start";
      return;
    }

    const bins = this._bins;
    const hzPerBin = this._ctx.sampleRate / this._analyser.fftSize;
    const step = 2;
    for (let x = 0; x < w; x += step) {
      const f0 = fOf(x);
      const f1 = fOf(x + step);
      const i0 = Math.max(1, Math.floor(f0 / hzPerBin));
      const i1 = Math.min(bins.length, Math.max(i0 + 1, Math.ceil(f1 / hzPerBin)));
      let peak = 0;
      for (let i = i0; i < i1; i++) if (bins[i] > peak) peak = bins[i];
      const barH = (peak / 255) * specH;
      g.fillStyle = f1 > minHz && f0 < maxHz ? "#1ed760" : "#4f7896";
      g.fillRect(x, specH - barH, step - 0.5, barH);
    }

    // Band-passed (bass only) waveform at the same scale as the meter: touching the edges = meter full.
    const wave = this._bandWave;
    const scale = this._scale;
    g.strokeStyle = "#b8d5eb";
    g.lineWidth = 1;
    g.beginPath();
    for (let x = 0; x < w; x++) {
      const v = Math.max(-1, Math.min(1, wave[Math.floor((x / w) * wave.length)] * scale));
      const y = waveTop + waveH / 2 - v * (waveH / 2);
      if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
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
    const wasBeat = this.settings.beat;
    this.settings = this.#normalize(next);
    if (this.settings.beat !== wasBeat) {
      this._beat.reset();
      this.onBeatModeChange(this.settings.beat);
    }
    this.#applyFilters();
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.settings));
    } catch {
      /* storage unavailable: keep settings for this page only */
    }
  }

  #normalize(s) {
    const out = {};
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof DEFAULTS[key] === "boolean") {
        out[key] = typeof s[key] === "boolean" ? s[key] : DEFAULTS[key];
        continue;
      }
      const value = Number(s[key]);
      out[key] = clamp(Number.isFinite(value) ? value : DEFAULTS[key], LIMITS[key]);
    }
    if (out.maxHz <= out.minHz) out.maxHz = clamp(out.minHz + 10, LIMITS.maxHz);
    return out;
  }
}

export default BassDetector;
