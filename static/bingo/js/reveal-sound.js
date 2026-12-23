/* カードを開く演出の効果音。音声ファイルは使わず Web Audio で合成する。
 *   BingoSound.zoom()  ズーム中（約1.65秒）: 低いうなり + 上がっていく風切り音 + 速くなる鼓動
 *   BingoSound.open()  カードが開いた瞬間: 衝撃音 + きらきらした和音
 * キー入力やクリックのあとでないとブラウザが音を出させないため、AudioContext は最初に鳴らすときに作る。
 */
(() => {
  const VOLUME = 1.0;           // 全体の音量（1 で最大付近。リミッターで音割れを防ぐ）
  const ZOOM_SEC = 1.65;        // tv.js のズーム時間に合わせる
  let ctx = null, out = null, zoomBus = null;

  const makeOutput = (c) => {
    const master = c.createGain(), limiter = c.createDynamicsCompressor();
    master.gain.value = VOLUME;
    limiter.threshold.value = -8; limiter.ratio.value = 12; limiter.attack.value = 0.002; limiter.release.value = 0.15;
    master.connect(limiter).connect(c.destination);
    return master;
  };
  const noise = (c, sec) => {
    const buffer = c.createBuffer(1, Math.ceil(c.sampleRate * sec), c.sampleRate), d = buffer.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource(); src.buffer = buffer; return src;
  };
  // 減衰する単音
  const tone = (c, dest, { type = "sine", from, to = from, at, sec, gain, attack = 0.004 }) => {
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(from, at);
    if (to !== from) o.frequency.exponentialRampToValueAtTime(to, at + sec * 0.6);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(gain, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + sec);
    o.connect(g).connect(dest); o.start(at); o.stop(at + sec + 0.02);
  };

  const scheduleZoom = (c, dest, t) => {
    const end = t + ZOOM_SEC;
    const rise = c.createOscillator(), riseLow = c.createBiquadFilter(), riseGain = c.createGain();
    rise.type = "sawtooth"; rise.frequency.setValueAtTime(55, t); rise.frequency.exponentialRampToValueAtTime(220, end);
    riseLow.type = "lowpass"; riseLow.Q.value = 4;
    riseLow.frequency.setValueAtTime(140, t); riseLow.frequency.exponentialRampToValueAtTime(1800, end);
    riseGain.gain.setValueAtTime(0.0001, t); riseGain.gain.exponentialRampToValueAtTime(0.3, end - 0.05);
    riseGain.gain.linearRampToValueAtTime(0.0001, end);
    rise.connect(riseLow).connect(riseGain).connect(dest); rise.start(t); rise.stop(end + 0.02);

    const wind = noise(c, ZOOM_SEC), band = c.createBiquadFilter(), windGain = c.createGain();
    band.type = "bandpass"; band.Q.value = 1.4;
    band.frequency.setValueAtTime(300, t); band.frequency.exponentialRampToValueAtTime(5200, end);
    windGain.gain.setValueAtTime(0.0001, t); windGain.gain.exponentialRampToValueAtTime(0.45, end - 0.05);
    windGain.gain.linearRampToValueAtTime(0.0001, end);
    wind.connect(band).connect(windGain).connect(dest); wind.start(t);

    for (let at = 0, gap = 0.36; at < ZOOM_SEC - 0.08; at += gap, gap = Math.max(0.1, gap * 0.8))
      tone(c, dest, { from: 105, to: 48, at: t + at, sec: 0.2, gain: 0.35 + 0.35 * at / ZOOM_SEC });
  };

  const scheduleOpen = (c, dest, t) => {
    tone(c, dest, { from: 150, to: 38, at: t, sec: 0.9, gain: 1 });
    const burst = noise(c, 0.5), high = c.createBiquadFilter(), burstGain = c.createGain();
    high.type = "highpass"; high.frequency.value = 1800;
    burstGain.gain.setValueAtTime(0.4, t); burstGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    burst.connect(high).connect(burstGain).connect(dest); burst.start(t);
    // C メジャーの分散和音 → 鈴のような余韻
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
      tone(c, dest, { type: "triangle", from: f, at: t + 0.03 + i * 0.06, sec: 1.5, gain: 0.26 });
      tone(c, dest, { from: f * 2.76, at: t + 0.03 + i * 0.06, sec: 0.6, gain: 0.06 });
    });
    for (let i = 0; i < 10; i++)
      tone(c, dest, { from: 2093 * Math.pow(2, [0, 4, 7, 12, 16][i % 5] / 12), at: t + 0.35 + i * 0.07, sec: 0.35, gain: 0.05 });
  };

  // 音が出せない環境でもカードの操作は止めない
  const play = async (schedule) => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!ctx) { ctx = new Ctx(); out = makeOutput(ctx); }
      if (ctx.state !== "running") await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 200))]);
      if (ctx.state !== "running") return null;
      const bus = ctx.createGain(); bus.connect(out);
      schedule(ctx, bus, ctx.currentTime + 0.01);
      return bus;
    } catch (error) { console.warn("Reveal sound error:", error); return null; }
  };
  const stopZoom = () => {
    if (!zoomBus) return;
    zoomBus.gain.setTargetAtTime(0, ctx.currentTime, 0.03); zoomBus = null;
  };

  window.BingoSound = {
    async zoom() { stopZoom(); zoomBus = await play(scheduleZoom); },
    open() { stopZoom(); return play(scheduleOpen); },
    stopZoom,
    // 音量やひずみの確認用（OfflineAudioContext に書き出す）
    schedule: { makeOutput, zoom: scheduleZoom, open: scheduleOpen },
  };
})();
