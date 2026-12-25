const ids = ['slo', 'tls', 'auth', 'db', 'upstream']
const labels = {
  tls: 'Edge & TLS',
  auth: 'Auth check',
  db: 'Database',
  upstream: 'Upstream RPC',
}
const presets = {
  fast: { slo: 200, tls: 18, auth: 8, db: 22, upstream: 30 },
  typical: { slo: 250, tls: 28, auth: 18, db: 82, upstream: 74 },
  degraded: { slo: 250, tls: 34, auth: 26, db: 112, upstream: 138 },
}

const inputs = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]))
const outputs = Object.fromEntries(ids.map(id => [id, document.getElementById(id + '-out')]))
const totalEl = document.getElementById('total-ms')
const statusEl = document.getElementById('budget-status')
const fillEl = document.getElementById('meter-fill')
const breakdownEl = document.getElementById('breakdown')

function update() {
  const vals = Object.fromEntries(ids.map(id => [id, Number(inputs[id].value)]))
  for (const id of ids) outputs[id].textContent = `${vals[id]} ms`

  const total = vals.tls + vals.auth + vals.db + vals.upstream
  const diff = vals.slo - total
  const ratio = Math.min(100, Math.round((total / vals.slo) * 100))

  totalEl.textContent = `${total} ms`
  statusEl.textContent = diff >= 0 ? `${diff} ms headroom remaining` : `${Math.abs(diff)} ms over budget`
  statusEl.classList.toggle('over', diff < 0)
  fillEl.style.width = `${ratio}%`
  fillEl.classList.toggle('over', diff < 0)

  breakdownEl.replaceChildren(
    ...Object.entries(labels).map(([key, name]) => {
      const row = document.createElement('div')
      const dt = document.createElement('dt')
      const dd = document.createElement('dd')
      dt.textContent = name
      dd.textContent = `${vals[key]} ms (${Math.round((vals[key] / total) * 100)}%)`
      row.append(dt, dd)
      return row
    }),
  )
}

for (const input of Object.values(inputs)) input.addEventListener('input', update)
for (const btn of document.querySelectorAll('[data-preset]')) {
  btn.addEventListener('click', () => {
    const preset = presets[btn.dataset.preset]
    if (!preset) return
    for (const [key, val] of Object.entries(preset)) inputs[key].value = String(val)
    update()
  })
}

update()
