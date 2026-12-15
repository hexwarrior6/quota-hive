// QuotaHive PWA —— 零构建，原生 ES Module。
// 数据只来自 GET /api/quotas；token 与 API 地址存 localStorage。
import { pacePercent } from './pace.js'

const STORAGE = {
  token: 'qh.token',
  apiBase: 'qh.apiBase',
}
const REQUEST_TIMEOUT_MS = 20_000

const KIND_LABEL = {
  session: '会话',
  weekly: '本周',
  monthly: '本月',
  period: '周期',
}

const ICON = {
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert:
    '<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
  lock: '<rect x="4" y="10" width="16" height="10" rx="1"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  inbox: '<path d="M4 13h4l2 3h4l2-3h4"/><path d="M4 13 6 5h12l2 8v6H4Z"/>',
  eye:
    '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff:
    '<path d="m3 3 18 18"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.5 10.5 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.9"/><path d="M6.6 6.6C3.6 8.4 2 12 2 12s3.5 7 10 7a10.5 10.5 0 0 0 4.1-.8"/>',
}

const state = {
  token: localStorage.getItem(STORAGE.token) || '',
  apiBase: (localStorage.getItem(STORAGE.apiBase) || '').replace(/\/+$/, ''),
  data: null,
  loading: false,
  error: null,
  unauthorized: false,
  filter: 'all',
  tokenVisible: false,
}
let activeLoad
let activeTest

const els = {
  content: document.getElementById('content'),
  foot: document.getElementById('foot'),
  overview: document.getElementById('overview'),
  statTotal: document.getElementById('statTotal'),
  statOk: document.getElementById('statOk'),
  statBad: document.getElementById('statBad'),
  overviewUpdated: document.getElementById('overviewUpdated'),
  sectionHead: document.getElementById('sectionHead'),
  filters: document.getElementById('filters'),
  refreshBtn: document.getElementById('refreshBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  dialog: document.getElementById('settingsDialog'),
  form: document.getElementById('settingsForm'),
  apiBaseInput: document.getElementById('apiBaseInput'),
  tokenInput: document.getElementById('tokenInput'),
  toggleToken: document.getElementById('toggleToken'),
  testBtn: document.getElementById('testBtn'),
  testResult: document.getElementById('testResult'),
  cancelSettings: document.getElementById('cancelSettings'),
}

/* ---------------- helpers ---------------- */

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'style') node.setAttribute('style', value)
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else if (key.startsWith('on') && typeof value === 'function')
      node.addEventListener(key.slice(2), value)
    else node.setAttribute(key, value)
  }
  for (const child of [].concat(children)) {
    if (child === undefined || child === null) continue
    node.append(child.nodeType ? child : document.createTextNode(String(child)))
  }
  return node
}

function icon(name, size = 16) {
  const wrap = el('span', { class: 'icon' })
  wrap.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name] || ''}</svg>`
  return wrap
}

class QuotaRequestError extends Error {
  constructor(status) {
    super(status === 401 ? '令牌无效（401）' : `服务返回 HTTP ${status}`)
    this.status = status
  }
}

function validDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function optionalText(value) {
  return value == null || typeof value === 'string'
}

function validSnapshot(quota) {
  return quota &&
    typeof quota.id === 'string' &&
    typeof quota.label === 'string' &&
    typeof quota.platform === 'string' &&
    optionalText(quota.platformName) && optionalText(quota.monogram) && optionalText(quota.message) &&
    (quota.status === 'ok' || quota.status === 'error') &&
    validDate(quota.checkedAt) &&
    Array.isArray(quota.windows) &&
    quota.windows.every((window) => window &&
      typeof window.kind === 'string' &&
      optionalText(window.label) &&
      (window.resetsAt == null || validDate(window.resetsAt)) &&
      (window.periodMs == null || Number.isFinite(window.periodMs)) &&
      Number.isFinite(window.usedPercent) &&
      window.usedPercent >= 0 && window.usedPercent <= 100) &&
    (quota.balance == null || (
      Number.isFinite(quota.balance.value) && typeof quota.balance.currency === 'string'
    ))
}

async function fetchQuotas({ base, token, refresh = false, controller }) {
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  let signal = controller.signal
  let timer
  if (typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function') {
    signal = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
  } else {
    timer = setTimeout(() => {
      controller.abort(new DOMException('请求超时', 'TimeoutError'))
    }, REQUEST_TIMEOUT_MS)
  }
  try {
    const response = await fetch(`${base}/api/quotas${refresh ? '?refresh=1' : ''}`, {
      headers,
      cache: 'no-store',
      signal,
    })
    if (!response.ok) throw new QuotaRequestError(response.status)
    const data = await response.json()
    if (!validDate(data?.generatedAt) || !Array.isArray(data.quotas) || !data.quotas.every(validSnapshot)) {
      throw new Error('服务返回的额度数据格式不正确')
    }
    return data
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('服务未返回有效的额度 JSON', { cause: error })
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function requestErrorMessage(error) {
  return error?.name === 'TimeoutError' ? '连接超时，请重试' : error?.message || '无法连接'
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatNumber(n) {
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(n)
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
  if (Number.isNaN(diff) || diff < 0) return '刚刚更新'
  const min = Math.floor(diff / 60000)
  if (min < 1) return '刚刚更新'
  if (min < 60) return `${min} 分钟前更新`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} 小时前更新`
  return `${Math.floor(hours / 24)} 天前更新`
}

/* ---------------- rendering ---------------- */

function renderWindow(w) {
  const used = w.usedPercent
  const remaining = 100 - used
  const remainingPct = Math.round(remaining)
  const usedPct = 100 - remainingPct

  const pace = pacePercent(w)

  // 彩色柱 = 剩余额度，锚定左侧；右侧灰色（.bar 底色）= 已消耗，
  // 消耗时彩色柱从右往左变短，缩向左边缘。
  const fill = el('div', {
    class: `bar-fill${used >= 85 ? ' is-high' : ''}`,
    style: `width:${remaining}%`,
  })

  const bar = el('div', { class: 'bar' }, [fill])
  if (pace !== null) {
    const paceUsedPct = Math.round(pace)
    // 基准线标在「匀速消耗到此刻本应到达的边界」：从右边缘量 pace%。
    bar.append(
      el('span', {
        class: 'bar-pace',
        style: `right:${pace}%`,
        title: `匀速基准剩余 ${100 - paceUsedPct}%（已用 ${paceUsedPct}%）`,
      }),
    )
  }

  const reset = w.resetsAt
    ? el('span', { class: 'reset' }, [
        icon('clock', 12),
        el('span', { dataset: { resetsAt: w.resetsAt }, text: formatCountdown(w.resetsAt) }),
      ])
    : null

  return el('div', { class: 'window' }, [
    el('div', { class: 'window-head' }, [
      el('span', { class: 'window-kind', text: w.label || KIND_LABEL[w.kind] || w.kind }),
      el('span', { class: 'window-pct', 'aria-label': `剩余 ${remainingPct}%` }, [
        String(remainingPct),
        el('span', { class: 'unit', text: '%' }),
      ]),
    ]),
    bar,
    el('div', { class: 'window-meta' }, [
      el('span', { text: `已用 ${usedPct}%` }),
      reset,
    ]),
  ])
}

function renderCard(q, index) {
  const isError = q.status === 'error'
  const platform = String(q.platform || 'unknown').toLowerCase()
  const platformLabel = q.platformName || q.platform || 'unknown'
  const monogram = q.monogram || platformLabel.slice(0, 1).toUpperCase()

  const head = el('div', { class: 'card-head' }, [
    el('span', {
      class: 'platform',
      dataset: { platform },
      text: monogram,
    }),
    el('div', { class: 'card-heading' }, [
      el('h3', { class: 'card-title', text: q.label || q.id, title: q.label || q.id }),
      el('span', {
        class: 'card-sub',
        text: platformLabel,
      }),
    ]),
    el('span', { class: `status ${isError ? 'is-bad' : 'is-ok'}` }, [
      el('i'),
      isError ? '异常' : '正常',
    ]),
  ])

  const body = []

  if (isError) {
    body.push(
      el('div', { class: 'message' }, [
        icon('alert', 16),
        el('span', { text: q.message || '采集失败，暂无数据' }),
      ]),
    )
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
      body.push(el('div', { class: 'window-meta' }, [el('span', { text: '暂无额度窗口' })]))
    }
  }

  const foot = el('div', { class: 'card-foot' }, [
    el('span', { dataset: { ago: q.checkedAt }, text: formatAgo(q.checkedAt) }),
    isError
      ? el('button', {
          class: 'text-btn',
          type: 'button',
          text: '重试',
          onclick: () => load({ refresh: true }),
        })
      : el('span', { class: 'card-id', text: q.id }),
  ])

  return el(
    'article',
    {
      class: `card${isError ? ' is-error' : ''}`,
      dataset: { status: q.status },
      style: `--i:${index}`,
    },
    [head, ...body, foot],
  )
}

function renderState({ iconName, title, hint, action }) {
  return el('div', { class: 'state' }, [
    el('div', { class: 'state-icon' }, [icon(iconName, 22)]),
    el('h2', { class: 'state-title', text: title }),
    hint ? el('p', { class: 'state-hint', text: hint }) : null,
    action ? el('div', { class: 'state-action' }, [action]) : null,
  ])
}

function renderSkeleton() {
  const grid = el('div', { class: 'cards' })
  for (let i = 0; i < 3; i += 1) {
    grid.append(
      el('article', { class: 'card skeleton', style: `--i:${i}` }, [
        el('div', { class: 'sk-top' }, [
          el('div', { class: 'sk-badge' }),
          el('div', { class: 'sk-head' }, [
            el('div', { class: 'sk-line w60' }),
            el('div', { class: 'sk-line w30 sm' }),
          ]),
        ]),
        el('div', { class: 'sk-window' }, [
          el('div', { class: 'sk-line w40' }),
          el('div', { class: 'sk-bar' }),
          el('div', { class: 'sk-line w60 sm' }),
        ]),
        el('div', { class: 'sk-window' }, [
          el('div', { class: 'sk-line w35' }),
          el('div', { class: 'sk-bar' }),
          el('div', { class: 'sk-line w60 sm' }),
        ]),
      ]),
    )
  }
  els.content.append(grid)
}

function updateOverview(quotas) {
  const ok = quotas.filter((q) => q.status === 'ok').length
  const bad = quotas.filter((q) => q.status === 'error').length
  els.statTotal.textContent = pad2(quotas.length)
  els.statOk.textContent = String(ok)
  els.statBad.textContent = String(bad)

  if (state.data?.generatedAt) {
    els.overviewUpdated.dataset.ago = state.data.generatedAt
    els.overviewUpdated.textContent = formatAgo(state.data.generatedAt)
  }
}

function updateChips(quotas) {
  const counts = { all: quotas.length, ok: 0, error: 0 }
  for (const q of quotas) {
    if (q.status === 'ok' || q.status === 'error') counts[q.status] += 1
  }
  els.filters.querySelectorAll('.tab').forEach((tab) => {
    const target = tab.querySelector('.tab-count')
    if (target) target.textContent = String(counts[tab.dataset.filter] ?? 0)
  })
}

function applyFilter() {
  const cards = [...els.content.querySelectorAll('.card[data-status]')]
  for (const card of cards) {
    card.hidden = state.filter !== 'all' && card.dataset.status !== state.filter
  }

  const existing = els.content.querySelector('.filter-empty')
  if (existing) existing.remove()

  const visible = cards.filter((card) => !card.hidden).length
  if (cards.length > 0 && visible === 0) {
    els.content.append(el('div', { class: 'filter-empty', text: '没有符合当前筛选的账号。' }))
  }
}

function updateLiveTimes() {
  els.content.querySelectorAll('[data-resets-at]').forEach((node) => {
    node.textContent = formatCountdown(node.dataset.resetsAt)
  })
  els.content.querySelectorAll('[data-ago]').forEach((node) => {
    node.textContent = formatAgo(node.dataset.ago)
  })
  if (els.overviewUpdated.dataset.ago) {
    els.overviewUpdated.textContent = formatAgo(els.overviewUpdated.dataset.ago)
  }
  updateFoot()
}

function updateFoot() {
  const parts = []
  if (state.data?.generatedAt) parts.push(`更新于 ${formatAgo(state.data.generatedAt)}`)
  parts.push('每 5 分钟自动刷新')
  if (state.error && state.data) parts.push('刷新失败 · 显示上次结果')
  els.foot.textContent = parts.join(' · ')
}

function render() {
  els.content.replaceChildren()

  if (state.unauthorized) {
    els.overview.hidden = true
    els.sectionHead.hidden = true
    els.content.append(
      renderState({
        iconName: 'lock',
        title: '需要访问令牌',
        hint: '服务端启用了 API_TOKEN。填写令牌后即可读取额度。',
        action: el('button', {
          class: 'btn primary',
          type: 'button',
          text: '填写令牌',
          onclick: openSettings,
        }),
      }),
    )
    updateFoot()
    return
  }

  if (!state.data && state.loading) {
    els.overview.hidden = true
    els.sectionHead.hidden = true
    renderSkeleton()
    updateFoot()
    return
  }

  if (state.error && !state.data) {
    els.overview.hidden = true
    els.sectionHead.hidden = true
    els.content.append(
      renderState({
        iconName: 'alert',
        title: '读取失败',
        hint: state.error,
        action: el('button', {
          class: 'btn primary',
          type: 'button',
          text: '重试',
          onclick: () => load({ refresh: false }),
        }),
      }),
    )
    updateFoot()
    return
  }

  const quotas = state.data?.quotas || []

  if (quotas.length === 0) {
    els.overview.hidden = true
    els.sectionHead.hidden = true
    els.content.append(
      renderState({
        iconName: 'inbox',
        title: '还没有账号',
        hint: '在 config.yaml 里添加账号后刷新。',
      }),
    )
    updateFoot()
    return
  }

  updateOverview(quotas)
  els.overview.hidden = false
  els.sectionHead.hidden = false
  els.content.append(el('div', { class: 'cards' }, quotas.map((q, i) => renderCard(q, i))))
  updateChips(quotas)
  applyFilter()
  updateLiveTimes()
}

/* ---------------- data ---------------- */

async function load({ refresh, replace = false }) {
  if (activeLoad && !replace) return
  activeLoad?.abort()
  const controller = new AbortController()
  activeLoad = controller
  state.loading = true
  state.error = null
  els.refreshBtn.classList.add('is-spinning')
  if (!state.data) render()

  try {
    const data = await fetchQuotas({
      base: state.apiBase, token: state.token, refresh, controller,
    })
    if (activeLoad !== controller) return
    state.data = data
    state.unauthorized = false
  } catch (err) {
    if (activeLoad !== controller) return
    if (err instanceof QuotaRequestError && err.status === 401) {
      state.unauthorized = true
      state.data = null
    } else {
      state.unauthorized = false
      state.error = requestErrorMessage(err)
    }
  } finally {
    if (activeLoad === controller) {
      activeLoad = undefined
      state.loading = false
      els.refreshBtn.classList.remove('is-spinning')
      render()
    }
  }
}

/* ---------------- settings ---------------- */

function setEye(visible) {
  state.tokenVisible = visible
  els.tokenInput.type = visible ? 'text' : 'password'
  els.toggleToken.setAttribute('aria-label', visible ? '隐藏令牌' : '显示令牌')
  els.toggleToken.replaceChildren(icon(visible ? 'eyeOff' : 'eye', 18))
}

function setTest(text, tone = 'info') {
  els.testResult.dataset.tone = tone
  els.testResult.textContent = text
}

async function testConnection() {
  const base = els.apiBaseInput.value.trim().replace(/\/+$/, '')
  const token = els.tokenInput.value.trim()

  activeTest?.abort()
  const controller = new AbortController()
  activeTest = controller
  setTest('测试中…')

  try {
    const data = await fetchQuotas({ base, token, controller })
    if (activeTest === controller) {
      setTest(`连接成功 · ${data.quotas.length} 个账号`, 'success')
    }
  } catch (err) {
    if (activeTest === controller) setTest(requestErrorMessage(err), 'error')
  } finally {
    if (activeTest === controller) activeTest = undefined
  }
}

function clearConnectionTest() {
  activeTest?.abort()
  activeTest = undefined
  setTest('')
}

function openSettings() {
  els.apiBaseInput.value = state.apiBase
  els.tokenInput.value = state.token
  setEye(false)
  clearConnectionTest()
  if (typeof els.dialog.showModal === 'function') els.dialog.showModal()
  else els.dialog.setAttribute('open', '')
}

/* ---------------- events ---------------- */

els.form.addEventListener('submit', (event) => {
  event.preventDefault()

  state.apiBase = els.apiBaseInput.value.trim().replace(/\/+$/, '')
  state.token = els.tokenInput.value.trim()

  if (state.apiBase) localStorage.setItem(STORAGE.apiBase, state.apiBase)
  else localStorage.removeItem(STORAGE.apiBase)

  if (state.token) localStorage.setItem(STORAGE.token, state.token)
  else localStorage.removeItem(STORAGE.token)

  state.unauthorized = false
  state.data = null
  els.dialog.close()
  load({ refresh: false, replace: true })
})

els.dialog.addEventListener('close', clearConnectionTest)
els.form.addEventListener('input', clearConnectionTest)
els.cancelSettings.addEventListener('click', () => els.dialog.close())
els.settingsBtn.addEventListener('click', openSettings)
els.refreshBtn.addEventListener('click', () => load({ refresh: true }))
els.toggleToken.addEventListener('click', () => setEye(!state.tokenVisible))
els.testBtn.addEventListener('click', testConnection)

els.filters.addEventListener('click', (event) => {
  const tab = event.target.closest('.tab')
  if (!tab) return
  state.filter = tab.dataset.filter
  els.filters.querySelectorAll('.tab').forEach((item) => {
    item.classList.toggle('is-active', item === tab)
  })
  applyFilter()
})

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return
  const at = state.data?.generatedAt
  if (!at || Date.now() - new Date(at).getTime() > 60_000) load({ refresh: false })
})

// 实时更新相对时间与倒计时（用缓存数据，不发请求）
setInterval(() => {
  if (state.data && !state.loading) updateLiveTimes()
}, 30_000)

// 每 5 分钟静默刷新一次
setInterval(() => {
  if (document.visibilityState === 'visible') load({ refresh: false })
}, 5 * 60_000)

/* ---------------- boot ---------------- */

load({ refresh: false })

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
