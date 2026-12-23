/*
 * BeatTracker: 自動モードの「ドン」検出。音の入力には依存せず、帯域ごとの振幅を毎フレーム渡すだけで動く。
 *
 *   const beat = new BeatTracker();
 *   const { pulse, hit, band } = beat.update([amp0, amp1, amp2, amp3], dtMs);
 *     pulse: 0..1  ドンの瞬間に跳ね上がり、次のドンまでに 0 へ戻る
 *     hit:   ドンと判定したフレームだけ true
 *     band:  いま合わせている帯域（BEAT_BANDS の番号）
 *
 * 大きさではなく「急に大きくなったこと」を見るので、ずっと鳴り続けるベースでは張り付かない。
 */

export const BEAT_BANDS = [[30, 65], [55, 110], [100, 180], [170, 300]];

const BAND_WEIGHT = [1, 1, 0.7, 0.45];   // 迷ったら低いほうに合わせる
const RISE_MS = 90;             // この間のいちばん小さい音からの増え方を「立ち上がり」とする
const PEAK_HALF_LIFE_MS = 2000; // 立ち上がりの基準。静かな場面に変わると数秒で合わせ直す
const SCORE_HALF_LIFE_MS = 4000;
const SWITCH_RATIO = 1.5;       // 別の帯域がこれだけ上回ったら乗り換える
const LOST_MS = 1500;           // いまの帯域でドンがこれだけ途切れたら…
const RECENT_HALF_LIFE_MS = 700; // …直近の得点だけで選び直す（曲が変わったとき）
const MIN_AMP = 0.004;          // これより小さい音は無音とみなす
const HIT_RISE = 0.4;           // 基準に対する立ち上がりの割合
const HIT_CONTRAST = 0.35;      // いまの振幅に対する立ち上がりの割合
const MIN_GAP_MS = 170;         // 連続するドンの最短間隔（16分音符の細かい揺れを拾わない）
const PULSE_HALF_LIFE_MS = 85;
const MIN_STRENGTH = 0.7;       // 弱めのドンでもはっきり動かす

const HITS_WINDOW_MS = 10000;   // 詳細表示の「直近のドン」を数える長さ

const half = (dt, life) => 0.5 ** (dt / life);

export class BeatTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.band = 1;
    this.pulse = 0;
    this._time = 0;
    this._lastHit = -Infinity;
    this._hits = [];
    this._switchedAt = 0;
    this._bands = BEAT_BANDS.map(() => ({ history: [], rise: 0, peak: 0, score: 0, recent: 0, armed: true }));
  }

  update(amps, dtMs) {
    const now = (this._time += dtMs);
    this._bands.forEach((b, i) => {
      const amp = amps[i];
      b.history.push([now, amp]);
      while (b.history[0][0] < now - RISE_MS) b.history.shift();
      let low = amp;
      for (const [, v] of b.history) if (v < low) low = v;
      b.amp = amp;
      b.rise = amp - low;
      b.peak = Math.max(b.rise, b.peak * half(dtMs, PEAK_HALF_LIFE_MS));
      // 大きく、かつメリハリのある帯域ほど高得点
      const punch = amp > MIN_AMP ? (b.rise * b.rise) / amp : 0;
      const keep = half(dtMs, SCORE_HALF_LIFE_MS);
      b.score = b.score * keep + punch * BAND_WEIGHT[i] * (1 - keep);
      const keepRecent = half(dtMs, RECENT_HALF_LIFE_MS);
      b.recent = b.recent * keepRecent + punch * BAND_WEIGHT[i] * (1 - keepRecent);
    });

    const lost = now - Math.max(this._lastHit, this._switchedAt) > LOST_MS;
    const key = lost ? "recent" : "score";
    let best = this.band;
    this._bands.forEach((b, i) => { if (b[key] > this._bands[best][key]) best = i; });
    if (best !== this.band && this._bands[best][key] > this._bands[this.band][key] * SWITCH_RATIO) {
      if (lost) this._bands.forEach((b) => { b.score = b.recent; });   // 前の曲の得点は忘れる
      this.band = best;
      this._switchedAt = now;
    }

    const b = this._bands[this.band];
    const ratio = b.peak > 0 ? b.rise / b.peak : 0;
    let hit = false;
    if (!b.armed && ratio < HIT_RISE * 0.6) b.armed = true;
    if (b.armed && b.amp > MIN_AMP && ratio >= HIT_RISE && b.rise >= b.amp * HIT_CONTRAST && now - this._lastHit >= MIN_GAP_MS) {
      hit = true;
      b.armed = false;
      this._lastHit = now;
      this._hits.push(now);
    }
    while (this._hits[0] < now - HITS_WINDOW_MS) this._hits.shift();
    this.pulse *= half(dtMs, PULSE_HALF_LIFE_MS);
    if (this.pulse < 0.01) this.pulse = 0;
    if (hit) this._strength = 0;
    // 立ち上がりの途中で判定するので、そのあと少しの間は伸びた分だけ強くする
    if (now - this._lastHit <= 60) {
      const strength = MIN_STRENGTH + (1 - MIN_STRENGTH) * Math.min(1, ratio);
      if (strength > this._strength) {
        this._strength = strength;
        this.pulse = Math.max(this.pulse, strength);
      }
    }
    return { pulse: this.pulse, hit, band: this.band };
  }

  // 詳細表示用。判定に使っている値をそのまま返す
  details() {
    const b = this._bands[this.band];
    const top = Math.max(...this._bands.map((x) => x.score));
    const amp = b.amp ?? 0;
    return {
      band: this.band,
      scores: this._bands.map((x) => (top > 1e-9 ? x.score / top : 0)),   // 帯域ごとの得点（1位を1とする）
      amp,
      rise: b.rise,
      peak: b.peak,                                                       // 最近いちばん強かった立ち上がり
      threshold: Math.max(b.peak * HIT_RISE, amp * HIT_CONTRAST),         // これを超えたらドン
      silent: amp <= MIN_AMP,
      hits: this._hits.length,
      sinceHit: this._time - this._lastHit,
      sinceSwitch: this._time - this._switchedAt,
    };
  }
}

export default BeatTracker;
