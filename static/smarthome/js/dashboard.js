// ============================================================
// SmartHome ホーム画面：デバイス操作・状態同期・外出モード・電力
// ============================================================

// ─────────────────────────────────────────
// 1. 通知
// ─────────────────────────────────────────

let toastTimer = null

function showToast(message, ok = true) {
  const toast = document.getElementById('toast')
  if (!toast || !message) return
  toast.textContent = (ok ? '✓ ' : '⚠ ') + message
  toast.className = `toast show ${ok ? 'ok' : 'ng'}`
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toast.classList.remove('show'), ok ? 1800 : 6000)
}

// ─────────────────────────────────────────
// 2. 通信
// ─────────────────────────────────────────

async function readJson(response) {
  if (response.status === 401) {
    // ログインが切れていたらログイン画面へ
    location.reload()
    throw new Error('ログインが必要です')
  }
  try {
    return await response.json()
  } catch {
    throw new Error(`サーバーエラー (${response.status})`)
  }
}

async function postForm(url, values) {
  const body = new FormData()
  Object.entries(values).forEach(([key, value]) => {
    if (value !== null && value !== undefined) body.append(key, value)
  })
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'X-CSRFToken': document.querySelector('[name=csrfmiddlewaretoken]').value },
    body
  })
  return readJson(response)
}

// 操作直後のデバイスは、クラウドに反映されるまで同期で上書きしない
const PROTECT_MS = 4500
const protectedUntil = new Map()

function protectDeviceUI(deviceId) {
  protectedUntil.set(deviceId, Date.now() + PROTECT_MS)
}

function isDeviceProtected(deviceId) {
  return Date.now() < (protectedUntil.get(deviceId) || 0)
}

let resyncTimer = null

function scheduleResync() {
  clearTimeout(resyncTimer)
  resyncTimer = setTimeout(syncAllDevices, PROTECT_MS + 500)
}

/** 1操作を送信する。成功なら true。結果は必ず画面に通知する */
async function sendDeviceAction(card, commandName, parameter = null) {
  const deviceId = card.dataset.deviceId
  protectDeviceUI(deviceId)
  try {
    const data = await postForm('', { device_id: deviceId, command_name: commandName, parameter })
    const ok = data.status === 'success'
    showToast(ok ? data.message || '送信しました' : data.message || '送信に失敗しました', ok)
    if (data.away_mode !== undefined) renderAway(data.away_mode)
    return ok
  } catch (error) {
    showToast(`送信できませんでした: ${error.message}`, false)
    return false
  } finally {
    protectDeviceUI(deviceId)
    scheduleResync()
  }
}

// ─────────────────────────────────────────
// 3. 共通の表示部品
// ─────────────────────────────────────────

function setSwitch(card, isOn) {
  const powerSwitch = card.querySelector('.power-switch')
  if (powerSwitch) {
    powerSwitch.classList.toggle('on', isOn)
    powerSwitch.classList.toggle('off', !isOn)
    powerSwitch.querySelector('.power-label').textContent = isOn ? 'ON' : 'OFF'
  }
  card.querySelector('.plug-socket-icon')?.classList.toggle('active', isOn)
}

function isSwitchOn(card) {
  return Boolean(card.querySelector('.power-switch')?.classList.contains('on'))
}

function setValue(element, value, unit) {
  if (!element) return
  const span = document.createElement('span')
  span.textContent = unit
  element.replaceChildren(String(value), span)
}

// ─────────────────────────────────────────
// 4. エアコン
// ─────────────────────────────────────────

const AIRCON_MODES = [
  { number: 2, label: '冷房', icon: '❄' },
  { number: 5, label: '暖房', icon: '☀️' },
  { number: 3, label: '除湿', icon: '💧' },
  { number: 4, label: '送風', icon: '🍃' },
  { number: 1, label: '自動', icon: '🌡️' }
]
const AIRCON_FANS = [
  { number: 1, label: '自動' },
  { number: 2, label: '弱' },
  { number: 3, label: '中' },
  { number: 4, label: '強' }
]

function nextOption(options, number) {
  const index = options.findIndex((option) => option.number === number)
  return options[(index + 1) % options.length].number
}

function setupAircon(card) {
  let saved = JSON.parse(card.dataset.airconState)
  let state = { ...saved }
  let timer = null
  let sending = false

  function render() {
    const mode = AIRCON_MODES.find((option) => option.number === state.mode)
    setValue(card.querySelector('.temperature'), state.temp, '°C')
    card.querySelector('[data-aircon="mode"] .status-value').textContent = mode.label
    card.querySelector('[data-aircon="mode"] .status-icon').textContent = mode.icon
    card.querySelector('[data-aircon="fan"] .status-value').textContent =
      AIRCON_FANS.find((option) => option.number === state.fan).label
    setSwitch(card, state.power === 'on')
  }

  async function send() {
    timer = null
    if (sending) return
    sending = true
    const target = { ...state }
    const ok = await sendDeviceAction(
      card,
      'AirC_set_all',
      `${target.temp},${target.mode},${target.fan},${target.power}`
    )
    sending = false
    if (ok) saved = target

    const changedMeanwhile = JSON.stringify(state) !== JSON.stringify(target)
    if (changedMeanwhile) {
      // 送信中に押された分を続けて送る
      if (!timer) timer = setTimeout(send, 100)
    } else if (!ok) {
      state = { ...saved }
      render()
    }
  }

  // ＋を連打しても、最後の設定を1回だけ送る
  function change(values, delay = 700) {
    state = { ...state, ...values }
    render()
    clearTimeout(timer)
    timer = setTimeout(send, delay)
  }

  card.addEventListener('click', (event) => {
    const button = event.target.closest('[data-aircon]')
    if (button) {
      const action = button.dataset.aircon
      if (action === 'minus' && state.temp > 16) change({ temp: state.temp - 1 })
      if (action === 'plus' && state.temp < 30) change({ temp: state.temp + 1 })
      if (action === 'mode') change({ mode: nextOption(AIRCON_MODES, state.mode) })
      if (action === 'fan') change({ fan: nextOption(AIRCON_FANS, state.fan) })
    } else if (event.target.closest('.power-switch')) {
      change({ power: state.power === 'on' ? 'off' : 'on' }, 0)
    }
  })

  // 外出モードでOFFになったとき
  card.setAirconOff = () => {
    saved = { ...saved, power: 'off' }
    state = { ...state, power: 'off' }
    render()
  }

  render()
}

// ─────────────────────────────────────────
// 5. 詳細ライト
// ─────────────────────────────────────────

function setupDetailLight(card) {
  const brightness = card.querySelector('.brightness-slider')
  const temp = card.querySelector('.temp-slider')
  const glow = card.querySelector('.bulb-halo')
  const palette = card.querySelector('.rgb-palette-overlay')
  const picker = card.querySelector('input[type="color"]')
  const hex = card.querySelector('.hex-input-wrap input')

  function showBrightness(value) {
    brightness.value = value
    card.querySelector('[data-value="brightness"]').textContent = `${value}%`
    glow.style.opacity = Math.max(value / 100, 0.2)
  }

  function showTemp(value) {
    temp.value = value
    card.querySelector('[data-value="temp"]').textContent = `${value}K`
  }

  function showColor(color) {
    card.querySelector('.color-indicator').style.backgroundColor = color
    picker.value = color
    hex.value = color.toUpperCase()
    glow.style.boxShadow = `0 0 20px ${color}`
    glow.style.background = `radial-gradient(circle, ${color}55 0%, rgba(17, 29, 45, 0) 70%)`
  }

  function pickColor(color) {
    showColor(color)
    sendDeviceAction(card, 'color-set', color)
  }

  // 動かしている間は表示だけ、指を離したら(change)送信
  brightness.addEventListener('input', () => showBrightness(brightness.value))
  temp.addEventListener('input', () => showTemp(temp.value))
  brightness.addEventListener('change', () => sendDeviceAction(card, 'bright-set', brightness.value))
  temp.addEventListener('change', () => sendDeviceAction(card, 'temperature-set', temp.value))

  card.querySelector('.color-detail-btn').addEventListener('click', () => palette.classList.remove('hidden'))
  card.querySelector('.close-palette').addEventListener('click', () => palette.classList.add('hidden'))
  card.querySelectorAll('.palette-cell').forEach((cell) => {
    cell.addEventListener('click', () => pickColor(cell.dataset.color))
  })
  picker.addEventListener('input', () => showColor(picker.value))
  picker.addEventListener('change', () => pickColor(picker.value))
  hex.addEventListener('change', () => {
    const value = hex.value.trim().replace(/^#?/, '#')
    if (/^#[0-9A-Fa-f]{6}$/.test(value)) pickColor(value)
    else showToast('色は #FFBE53 のように入力してください', false)
  })

  card.querySelector('.reset-btn').addEventListener('click', () => {
    const initial = JSON.parse(card.dataset.lightDefault)
    showBrightness(initial.brightness)
    if (initial.mode === 'color') showColor(initial.color)
    else showTemp(initial.temp)
    sendDeviceAction(card, 'light-reset')
  })

  // SwitchBotから取得した実際の状態を反映
  card.showLightStatus = (status) => {
    if (status.brightness !== undefined) showBrightness(status.brightness)
    // カラー表示中は colorTemperature が 0 で返る
    if (status.colorTemperature) showTemp(status.colorTemperature)
    const rgb = String(status.color || '').split(':').map(Number)
    if (rgb.length === 3 && rgb.every((n) => n >= 0 && n <= 255) && rgb.some((n) => n > 0)) {
      showColor('#' + rgb.map((n) => n.toString(16).padStart(2, '0')).join(''))
    }
  }
}

// ─────────────────────────────────────────
// 6. ボタン・電源スイッチ（エアコン以外）
// ─────────────────────────────────────────

document.addEventListener('click', async (event) => {
  const card = event.target.closest('.device-card')
  if (!card || card.dataset.deviceType === 'aircon') return

  if (event.target.closest('.power-switch')) {
    const turnOn = !isSwitchOn(card)
    setSwitch(card, turnOn)
    const ok = await sendDeviceAction(card, turnOn ? 'ON' : 'OFF')
    if (!ok) setSwitch(card, !turnOn)
    return
  }

  const button = event.target.closest('[data-command-name]')
  if (!button) return
  sendDeviceAction(card, button.dataset.commandName)
  button.closest('.channel-overlay')?.classList.add('hidden')
})

// ─────────────────────────────────────────
// 7. 状態の同期
// ─────────────────────────────────────────

function updateUIFromStatusData(devices) {
  Object.entries(devices).forEach(([deviceId, res]) => {
    const card = [...document.querySelectorAll('.device-card')].find((c) => c.dataset.deviceId === deviceId)
    if (!card || isDeviceProtected(deviceId)) return

    // 1台取得できなくても、残りのデバイスは続けて更新する
    const failed = !res || res.statusCode !== 100 || !res.body
    card.classList.toggle('status-error', failed)
    if (failed) {
      console.warn(`[${deviceId}] 状態取得エラー:`, res?.message)
      return
    }

    const status = res.body
    if (status.power) setSwitch(card, status.power.toUpperCase() === 'ON')
    if (status.weight !== undefined) {
      setValue(card.querySelector('.power-stat-val'), Math.round(status.weight * 10) / 10, 'W')
    }
    card.showLightStatus?.(status)
  })
}

function renderClimate(climate) {
  const has = (value) => value !== null && value !== undefined
  const parts = []
  if (has(climate?.temperature)) parts.push(`${climate.temperature}°C`)
  if (has(climate?.humidity)) parts.push(`${climate.humidity}%`)
  document.querySelectorAll('[data-climate]').forEach((element) => {
    element.textContent = parts.join(' / ') || '--'
  })
}

function renderPower(power) {
  if (!power) return
  document.querySelector('[data-power="today"]').textContent = power.today.toFixed(2)
  document.querySelector('[data-power="month"]').textContent = power.month.toFixed(2)

  const max = Math.max(...power.hourly)
  document.querySelectorAll('.energy-chart .bar').forEach((bar, hour) => {
    const kwh = power.hourly[hour]
    bar.style.height = max > 0 ? `${(kwh / max) * 100}%` : '0'
    bar.title = `${hour}時: ${(kwh * 1000).toFixed(0)}Wh`
  })

  const target = document.querySelector('.target-value')
  if (target) {
    const ratio = (power.month / Number(target.dataset.target)) * 100
    target.style.width = `${Math.min(ratio, 100)}%`
    target.classList.toggle('over', ratio > 100)
  }

  document.querySelectorAll('.concent-card').forEach((card) => {
    const usage = power.devices[card.dataset.deviceId] || { today: 0, hourly: Array(24).fill(0) }
    setValue(card.querySelector('.usage-val'), `${usage.today.toFixed(2)} `, 'kWh')

    // 今日の0時から現在の時間までの折れ線（viewBox 120×40）
    const hours = usage.hourly.slice(0, new Date().getHours() + 1)
    const peak = Math.max(...hours) || 1
    const points = hours.map((v, i) => `${(i * 120) / 23} ${38 - (v / peak) * 34}`)
    const line = `M ${points.join(' L ')}`
    card.querySelector('.wave-line').setAttribute('d', line)
    card.querySelector('.wave-area').setAttribute('d', `${line} L ${((hours.length - 1) * 120) / 23} 40 L 0 40 Z`)
  })
}

let isDeviceSyncing = false

async function syncAllDevices() {
  if (isDeviceSyncing) return
  isDeviceSyncing = true
  try {
    const data = await readJson(await fetch('/smarthome/api/devices/status/all/'))
    updateUIFromStatusData(data.devices || {})
    renderClimate(data.climate)
    renderPower(data.power)
  } catch (error) {
    console.error('状態の取得に失敗:', error)
  } finally {
    isDeviceSyncing = false
  }
}

// ─────────────────────────────────────────
// 8. 外出モード
// ─────────────────────────────────────────

function renderAway(isAway) {
  const button = document.getElementById('away-button')
  if (!button) return
  const count = Number(button.dataset.count)
  button.classList.toggle('active', isAway)
  button.setAttribute('aria-pressed', String(isAway))
  button.querySelector('[data-away="label"]').textContent = isAway ? 'ON' : 'OFF'
  button.querySelector('.away-description').textContent = isAway
    ? '外出中です。もう一度押すと解除します'
    : count
      ? `押すと${count}台をまとめてOFFにします`
      : '対象が未設定です（デバイス画面で選択）'
}

function setupAway() {
  const button = document.getElementById('away-button')
  if (!button) return
  renderAway(button.classList.contains('active'))

  button.addEventListener('click', async () => {
    const turnOn = !button.classList.contains('active')
    button.disabled = true
    try {
      const data = await postForm(button.dataset.url, { on: turnOn ? '1' : '0' })
      renderAway(data.away_mode)
      showToast(data.message, data.status === 'success')
      const offDevices = data.off_devices || []
      document.querySelectorAll('.device-card').forEach((card) => {
        if (!offDevices.includes(card.dataset.deviceId)) return
        protectDeviceUI(card.dataset.deviceId)
        if (card.setAirconOff) card.setAirconOff()
        else setSwitch(card, false)
      })
      if (offDevices.length) scheduleResync()
    } catch (error) {
      showToast(`外出モードを切り替えられませんでした: ${error.message}`, false)
    } finally {
      button.disabled = false
    }
  })
}

// ─────────────────────────────────────────
// 9. 初期化
// ─────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.aircon-card').forEach(setupAircon)
  document.querySelectorAll('.light_detail-card').forEach(setupDetailLight)
  setupAway()
  renderPower(JSON.parse(document.getElementById('power-data').textContent))

  // 電力は計測の積み重ねなので、動きが無くても5分ごとに取得する
  syncAllDevices()
  setInterval(syncAllDevices, 5 * 60 * 1000)
})
