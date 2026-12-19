// デバイス編集画面：種類に応じた項目の出し分けと、コマンド行の追加
(() => {
  const labels = JSON.parse(document.getElementById('command-labels').textContent)
  const standard = JSON.parse(document.getElementById('standard-commands').textContent)
  const type = document.getElementById('id_device_type')
  const names = document.getElementById('command-names')
  const hint = document.getElementById('command-hint')

  function refresh() {
    document.querySelectorAll('[data-for-type]').forEach((section) => {
      section.hidden = section.dataset.forType !== type.value
    })
    document.querySelector('[data-away]').hidden = ['hub', 'meter', 'PC'].includes(type.value)

    const entries = Object.entries(labels[type.value] || {})
    names.replaceChildren(...entries.map(([name, label]) => new Option(label, name)))

    const automatic = standard[type.value] || []
    if (!entries.length) hint.textContent = 'この種類にはコマンドは不要です。'
    else if (entries.every(([name]) => automatic.includes(name))) {
      hint.textContent = '標準のコマンドが自動で使われるので、通常は登録不要です。変えたいときだけ、同じボタン名で登録してください。'
    } else {
      hint.textContent = '使えるボタン名: ' + entries.map(([name, label]) => `${name}（${label}）`).join('、')
    }
  }

  const total = document.getElementById('id_cmd-TOTAL_FORMS')
  document.getElementById('add-command').addEventListener('click', () => {
    const html = document.getElementById('empty-command').innerHTML.replaceAll('__prefix__', total.value)
    document.querySelector('table.list tbody').insertAdjacentHTML('beforeend', html)
    total.value = Number(total.value) + 1
  })

  type.addEventListener('change', refresh)
  refresh()
})()
