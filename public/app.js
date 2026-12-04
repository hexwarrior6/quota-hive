// QuotaHive PWA —— 纯前端，无构建步骤。
// 数据只来自 GET /api/quotas；token 与 API 地址存 localStorage。

const STORAGE = {
  token: 'qh.token',
  apiBase: 'qh.apiBase',
}

const KIND_LABEL = {
  session: '会话',
  weekly: '本周',
  monthly: '本月',
  period: '周期',
}

const state = {
  token: localStorage.getItem(STORAGE.token) || '',
  apiBase: (localStorage.getItem(STORAGE.apiBase) || '').replace(/\/+$/, ''),
  data: null,
  loading: false,
  error: null,
  unauthorized: false,
}

const els = {
  main: document.getElementById('main'),
  foot: document.getElementById('foot'),
  refreshBtn: document.getElementById('refreshBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  dialog: document.getElementById('settingsDialog'),
  form: document.getElementById('settingsForm'),
  apiBaseInput: document.getElementById('apiBaseInput'),
  tokenInput: document.getElementById('tokenInput'),
  cancelSettings: document.getElementById('cancelSettings'),
}

/* ---------------- helpers ---------------- */

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v
    else if (k === 'text') node.textContent = v
    else if (k === 'style') node.setAttribute('style', v)
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v)
    else if (v !== undefined && v !== null) node.setAttribute(k, v)
  }
  for (const child of [].concat(children)) {
    if (child == null) continue
    node.append(child.nodeType ? child : document.createTextNode(String(child)))
  }
  return node
}

function apiUrl(path) {
  return state.apiBase ? state.apiBase + path : path
}

function headers() {
  const h = { Accept: 'application/json' }
  if (state.token) h.Authorization = `Bearer ${state.token}`
  return h
}

function formatCountdown(iso) {
  if (!iso) return ''
  const diff = new Date(iso).getTime() - Date.now()
  if (Number.isNaN(diff)) return ''
  if (diff <= 0) return '已到重置时间'
  const min = Math.floor(diff / 60000)
  if (min < 1) return '即将重置'
  if (min < 60) return `${min} 分钟后重置`
  const hours = Math.floor(min / 60)
  if (hours < 24) {
    const m = min % 60
    return m ? `${hours} 小时 ${m} 分后重置` : `${hours} 小时后重置`
  }
  const days = Math.floor(hours / 24)
  const h = hours % 24
  return h ? `${days} 天 ${h} 小时后重置` : `${days} 天后重置`
}

function formatAgo(iso) {
  if (!iso) return ''
  const diff = Date.now() - new Date(iso).getTime()
  if (Number.isNaN(diff) || diff < 0) return '刚刚'
  const min = Math.floor(diff / 60000)
  if (min < 1) return '刚刚更新'
  if (min < 60) return `${min} 分钟前更新`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} 小时前更新`
  return `${Math.floor(hours / 24)} 天前更新`
}

function tone(percent) {
  if (percent >= 85) return 'danger'
  if (percent >= 60) return 'warn'
  return ''
}

/* ---------------- rendering ---------------- */

function renderWindow(w) {
  const used = Math.max(0, Math.min(100, Number(w.usedPercent) || 0))
  const remaining = Math.max(0, 100 - used)
  const fill = el('div', { class: `bar-fill ${tone(used)}`.trim() })
  // 下一帧再设宽度，触发过渡动画
  requestAnimationFrame(() => {
    fill.style.width = `${used}%`
  })

  return el('div', { class: 'window' }, [
    el('div', { class: 'window-head' }, [
      el('span', { class: 'window-kind', text: KIND_LABEL[w.kind] || w.kind }),
      el('span', { class: 'window-pct', text: `已用 ${used.toFixed(0)}%` }),
    ]),
    el('div', { class: 'bar' }, [fill]),
    el('div', { class: 'window-foot' }, [
      el('span', { text: `剩余 ${remaining.toFixed(0)}%` }),
      el('span', { text: formatCountdown(w.resetsAt) }),
    ]),
  ])
}

function renderCard(q) {
  const isError = q.status === 'error'
  const head = el('div', { class: 'card-head' }, [
    el('span', { class: 'card-title', text: q.label || q.id }),
    q.platform ? el('span', { class: 'badge', text: q.platform }) : null,
    el('span', { class: 'status-dot', title: isError ? '采集失败' : '正常' }),
  ])

  const body = []

  if (isError) {
    body.push(el('div', { class: 'message', text: q.message || '采集失败，暂无数据' }))
  } else {
    if (q.balance && typeof q.balance.value === 'number') {
      body.push(
        el('div', { class: 'balance' }, [
          el('span', { class: 'balance-value', text: formatNumber(q.balance.value) }),
          el('span', { class: 'balance-cur', text: q.balance.currency || '' }),
        ]),
      )
    }
    const windows = Array.isArray(q.windows) ? q.windows : []
    if (windows.length) {
      body.push(el('div', { class: 'windows' }, windows.map(renderWindow)))
    } else if (!q.balance) {
      body.push(el('div', { class: 'window-foot', text: '暂无额度窗口' }))
    }
  }

  const foot = el('div', { class: 'card-foot' }, [
    el('span', { text: isError ? '采集失败' : '正常' }),
    el('span', { text: formatAgo(q.checkedAt) }),
  ])

  return el('div', { class: `card${isError ? ' error' : ''}` }, [head, ...body, foot])
}

function formatNumber(n) {
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(n)
}

function renderState({ title, hint, action }) {
  return el('div', { class: 'state-screen' }, [
    el('div', { class: 'title', text: title }),
    hint ? el('p', { class: 'hint', text: hint }) : null,
    action || null,
  ])
}

function render() {
  els.main.replaceChildren()

  if (state.unauthorized) {
    els.main.append(
      renderState({
        title: '需要访问令牌',
        hint: '服务端启用了 API_TOKEN。点下面按钮填写令牌后重试。',
        action: el('button', {
          class: 'btn primary',
          text: '填写令牌',
          onclick: openSettings,
        }),
      }),
    )
    els.foot.textContent = ''
    return
  }

  if (!state.data && state.loading) {
    els.main.append(
      el('div', { class: 'state-screen', id: 'loadingState' }, [
        el('div', { class: 'spinner' }),
        el('p', { text: '正在读取额度…' }),
      ]),
    )
    els.foot.textContent = ''
    return
  }

  if (state.error && !state.data) {
    els.main.append(
      renderState({
        title: '读取失败',
        hint: state.error,
        action: el('button', {
          class: 'btn primary',
          text: '重试',
          onclick: () => load({ refresh: false }),
        }),
      }),
    )
    els.foot.textContent = ''
    return
  }

  const quotas = state.data?.quotas || []
  if (!quotas.length) {
    els.main.append(
      renderState({
        title: '还没有账号',
        hint: '在 config.yaml 里添加账号后刷新。',
      }),
    )
  } else {
    els.main.append(el('div', { class: 'cards' }, quotas.map(renderCard)))
  }

  const parts = []
  if (state.data?.generatedAt) parts.push(formatAgo(state.data.generatedAt))
  if (state.error) parts.push('刷新失败，显示上次结果')
  els.foot.textContent = parts.join(' · ')
}

/* ---------------- data ---------------- */

async function load({ refresh }) {
  if (state.loading) return
  state.loading = true
  state.error = null
  els.refreshBtn.classList.add('spinning')
  if (!state.data) render()

  try {
    const url = apiUrl(`/api/quotas${refresh ? '?refresh=1' : ''}`)
    const res = await fetch(url, { headers: headers(), cache: 'no-store' })

    if (res.status === 401) {
      state.unauthorized = true
      state.data = null
      render()
      return
    }
    if (!res.ok) {
      throw new Error(`服务返回 HTTP ${res.status}`)
    }
    const json = await res.json()
    state.unauthorized = false
    state.data = json
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err)
    if (!state.data) state.data = null
  } finally {
    state.loading = false
    els.refreshBtn.classList.remove('spinning')
    render()
  }
}

/* ---------------- settings ---------------- */

function openSettings() {
  els.apiBaseInput.value = state.apiBase
  els.tokenInput.value = state.token
  if (typeof els.dialog.showModal === 'function') els.dialog.showModal()
  else els.dialog.setAttribute('open', '')
}

els.form.addEventListener('submit', (e) => {
  e.preventDefault()
  state.apiBase = els.apiBaseInput.value.trim().replace(/\/+$/, '')
  state.token = els.tokenInput.value.trim()

  if (state.apiBase) localStorage.setItem(STORAGE.apiBase, state.apiBase)
  else localStorage.removeItem(STORAGE.apiBase)

  if (state.token) localStorage.setItem(STORAGE.token, state.token)
  else localStorage.removeItem(STORAGE.token)

  state.unauthorized = false
  state.data = null
  els.dialog.close()
  load({ refresh: false })
})

els.cancelSettings.addEventListener('click', () => els.dialog.close())

els.settingsBtn.addEventListener('click', openSettings)
els.refreshBtn.addEventListener('click', () => load({ refresh: true }))

// 回到前台且数据超过 60s，静默刷新一次
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return
  const at = state.data?.generatedAt
  if (!at || Date.now() - new Date(at).getTime() > 60_000) load({ refresh: false })
})

// 每 30s 重渲染相对时间 / 倒计时（用缓存数据，不发请求）
setInterval(() => {
  if (state.data && !state.loading) render()
}, 30_000)

/* ---------------- boot ---------------- */

load({ refresh: false })

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
