// デバイス管理画面：現在の状態の表示と、SwitchBotからの取り込み
(() => {
  function describe(res) {
    if (!res || res.statusCode !== 100) return `⚠ ${res?.message || '取得できません'}`
    const s = res.body || {}
    const parts = []
    if (s.power) parts.push(s.power.toUpperCase())
    if (s.weight !== undefined) parts.push(`${s.weight}W`)
    if (s.brightness !== undefined) parts.push(`明るさ${s.brightness}%`)
    if (s.temperature !== undefined) parts.push(`${s.temperature}°C`)
    if (s.humidity !== undefined) parts.push(`湿度${s.humidity}%`)
    return parts.join(' / ') || '接続中'
  }

  async function loadStatuses() {
    const cells = document.querySelectorAll('[data-status-id]')
    if (!cells.length) return
    let devices = {}
    try {
      devices = (await (await fetch(STATUS_URL)).json()).devices || {}
    } catch (error) {
      console.error('状態の取得に失敗:', error)
    }
    cells.forEach((cell) => { cell.textContent = describe(devices[cell.dataset.statusId]) })
  }

  const button = document.getElementById('scan')
  const result = document.getElementById('scan-result')

  button.addEventListener('click', async () => {
    button.disabled = true
    result.textContent = '探しています…'
    try {
      const data = await (await fetch(SCAN_URL)).json()
      if (data.status !== 'success') throw new Error(data.message)
      if (!data.devices.length) {
        result.textContent = '未登録の機器はありません。'
        return
      }
      result.replaceChildren(...data.devices.map((device) => {
        const row = document.createElement('div')
        row.className = 'scan-row'
        const name = document.createElement('span')
        name.textContent = `${device.name}（${device.kind}）`
        const link = document.createElement('a')
        link.className = 'button'
        link.textContent = '追加'
        link.href = `${ADD_URL}?${new URLSearchParams({
          name: device.name, device_id: device.device_id, device_type: device.device_type
        })}`
        row.append(name, link)
        return row
      }))
    } catch (error) {
      result.textContent = `⚠ 取得できませんでした: ${error.message}`
    } finally {
      button.disabled = false
    }
  })

  loadStatuses()
})()
