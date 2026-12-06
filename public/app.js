// Inspo Board web app: hash-routed, no build step.

const $app = document.getElementById('app')
const state = { user: null, apiUrl: '', boards: [], route: null }

// ---------- helpers ----------

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  })
  if (res.status === 401 || (res.redirected && !res.url.includes('/api/'))) {
    // Reload once to let Cloudflare Access sign the person in again; never loop.
    let last = 0
    try { last = Number(sessionStorage.getItem('reauth-at')) || 0 } catch {}
    if (Date.now() - last > 30_000) {
      try { sessionStorage.setItem('reauth-at', String(Date.now())) } catch {}
      location.reload()
    }
    throw Object.assign(new Error('Your sign-in did not reach the app.'), { signedOut: true })
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { data, status: res.status })
  return data
}

let toastTimer
function toast(msg, err = false) {
  const el = document.getElementById('toast')
  el.textContent = msg
  el.className = 'show' + (err ? ' err' : '')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (el.className = ''), err ? 4200 : 2400)
}

const PALETTE = ['#e8b04a', '#7aa7ff', '#c48cf0', '#8fc9a8', '#f08c7a', '#e6d36a', '#7fd3e0', '#f0a3c8']
const colorFor = (id) => PALETTE[[...String(id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % PALETTE.length]
const initials = (name) =>
  String(name || '?')
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
const avatar = (u) => `<span class="avatar" style="background:${colorFor(u.id)}" title="${esc(u.name)}">${esc(initials(u.name))}</span>`

function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

async function copy(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text)
    toast(label)
  } catch {
    toast('Copy failed: select and copy by hand', true)
  }
}

const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"><path d="M5 7h14M5 12h14M5 17h9"/></svg>',
  ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>',
  aperture:
    '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2"><circle cx="32" cy="32" r="24"/><path d="M32 8l9 22M56 32l-22 9M32 56l-9-22M8 32l22-9M49 15L35 33M49 49L31 35M15 49l14-18M15 15l18 14"/></svg>',
}

const TYPES = ['long-form', 'short-form', 'photo', 'graphic', 'post', 'other']
const LABEL = { 'long-form': 'Long-form', 'short-form': 'Short-form', photo: 'Photo', graphic: 'Graphic', post: 'Post', other: 'Other' }
const isVideo = (i) => i.type === 'long-form' || i.type === 'short-form'
const typeOptions = (selected = '') => TYPES.map((t) => `<option value="${t}" ${t === selected ? 'selected' : ''}>${LABEL[t]}</option>`).join('')

// Reads a picked or pasted image file as a data: URL for the API.
const fileToDataUrl = (file) =>
  new Promise((resolve, reject) => {
    if (file.size > 8_000_000) return reject(new Error('Image is too large (max 8 MB)'))
    const r = new FileReader()
    r.onload = () => resolve(r.result)
    r.onerror = () => reject(new Error('Could not read that image'))
    r.readAsDataURL(file)
  })

function modal(html, onMount) {
  const back = document.createElement('div')
  back.className = 'modal-back'
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`
  const close = () => {
    back.remove()
    document.removeEventListener('keydown', onKey)
  }
  const onKey = (e) => e.key === 'Escape' && close()
  back.addEventListener('mousedown', (e) => e.target === back && close())
  document.addEventListener('keydown', onKey)
  document.body.appendChild(back)
  onMount?.(back.querySelector('.modal'), close)
  back.querySelector('input, textarea')?.focus()
  return close
}

function confirmModal(title, text, action = 'Delete') {
  return new Promise((resolve) => {
    modal(
      `<h2>${esc(title)}</h2><p class="muted" style="margin:0">${esc(text)}</p>
       <div class="row"><button class="btn ghost" data-no>Cancel</button><button class="btn primary" data-yes>${esc(action)}</button></div>`,
      (el, close) => {
        el.querySelector('[data-no]').onclick = () => (close(), resolve(false))
        el.querySelector('[data-yes]').onclick = () => (close(), resolve(true))
      },
    )
  })
}

// ---------- routing ----------

function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent)
  if (parts[0] === 'b' && parts[1]) return { name: 'board', slug: parts[1] }
  if (parts[0] === 'keys') return { name: 'keys' }
  if (parts[0] === 'invite' && parts[1]) return { name: 'invite', token: parts[1] }
  if (parts[0] === 'connect' && parts[1]) return { name: 'connect', code: parts[1] }
  if (parts[0] === 'search') return { name: 'search', q: parts.slice(1).join('/') }
  return { name: 'boards' }
}

async function render() {
  const route = (state.route = parseRoute())
  closeLightbox()
  document.querySelectorAll('.modal-back').forEach((m) => m.remove())
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === route.name))
  if (route.name !== 'search') {
    window.scrollTo(0, 0)
    const box = document.querySelector('#topsearch input')
    if (box) box.value = ''
  }
  try {
    if (route.name === 'board') await renderBoard(route.slug)
    else if (route.name === 'keys') await renderKeys()
    else if (route.name === 'invite') await renderInvite(route.token)
    else if (route.name === 'connect') await renderConnect(route.code)
    else if (route.name === 'search') await renderSearch(route.q)
    else await renderBoards()
  } catch (err) {
    $app.innerHTML = `<div class="empty"><h1 class="display">Hmm.</h1><p>${esc(err.message)}</p><p><a class="btn" href="#/">Back to boards</a></p></div>`
  }
}

// ---------- boards index ----------

async function renderBoards() {
  const { boards } = await api('/boards')
  state.boards = boards
  document.title = 'Inspo Board'
  const first = state.user.name.split(' ')[0]
  $app.innerHTML = `
    <section class="hero">
      <div>
        <div class="eyebrow">${esc(first)}'s studio</div>
        <h1 class="display">Things worth <em>stealing</em> from.</h1>
      </div>
      <button class="btn primary" data-new>New board</button>
    </section>
    <section class="boards">
      ${boards
        .map(
          (b) => `
        <a class="board-card" href="#/b/${encodeURIComponent(b.slug)}">
          ${b.cover ? `<img src="${esc(b.cover)}" alt="" loading="lazy" onerror="this.remove()">` : `<div class="empty-cover">${ICON.aperture}</div>`}
          <div class="shade"></div>
          <div class="meta">
            <h3>${esc(b.name)}</h3>
            <div class="sub"><span>${b.item_count} ${b.item_count === 1 ? 'item' : 'items'}</span><span>·</span><span>${b.member_count} ${b.member_count === 1 ? 'person' : 'people'}</span>${b.role === 'owner' ? '' : '<span>·</span><span>shared with you</span>'}</div>
          </div>
        </a>`,
        )
        .join('')}
      <button class="new-board" data-new><div><div class="plus">+</div><div>${boards.length ? 'New board' : 'Create your first board'}</div></div></button>
    </section>`
  $app.querySelectorAll('[data-new]').forEach((b) => (b.onclick = newBoardModal))
}

function newBoardModal() {
  modal(
    `<h2>New board</h2>
     <form class="grid" style="display:grid;gap:14px">
       <label class="field">Name<input class="input" name="name" placeholder="Music video references" required maxlength="80"></label>
       <label class="field">Description <span class="faint">(optional)</span><input class="input" name="description" placeholder="What goes here" maxlength="500"></label>
       <div class="row"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary">Create board</button></div>
     </form>`,
    (el, close) => {
      el.querySelector('[data-cancel]').onclick = close
      el.querySelector('form').onsubmit = async (e) => {
        e.preventDefault()
        const f = new FormData(e.target)
        try {
          const { board } = await api('/boards', { method: 'POST', body: { name: f.get('name'), description: f.get('description') } })
          close()
          location.hash = `#/b/${board.slug}`
        } catch (err) {
          toast(err.message, true)
        }
      }
    },
  )
}

// ---------- board view ----------

const view = { board: null, items: [], tags: [], members: [], type: '', tag: '', q: '', pending: [], next: null }

async function renderBoard(slug) {
  Object.assign(view, { type: '', tag: '', q: '', pending: [], items: [], next: null })
  const [{ board, items, next_before }, { tags }, { members }, { boards }] = await Promise.all([
    api(`/boards/${encodeURIComponent(slug)}/items?limit=300`),
    api(`/boards/${encodeURIComponent(slug)}/tags`),
    api(`/boards/${encodeURIComponent(slug)}/members`),
    api('/boards'),
  ])
  state.boards = boards
  Object.assign(view, { board, items, tags, members, next: next_before })
  document.title = `${board.name} · Inspo Board`
  $app.innerHTML = `
    <section class="board-head">
      <div>
        <div class="eyebrow"><a href="#/" style="text-decoration:none">Boards</a> / ${board.role === 'owner' ? 'Yours' : 'Shared'}</div>
        <h1 class="display">${esc(board.name)}</h1>
        ${board.description ? `<div class="desc">${esc(board.description)}</div>` : ''}
      </div>
      <div class="board-actions">
        <div class="avatars">${members.slice(0, 6).map(avatar).join('')}</div>
        <button class="btn" data-people>${board.role === 'owner' ? 'Invite' : 'People'}</button>
        ${board.role === 'owner' ? '<button class="btn ghost" data-settings>Edit</button>' : ''}
      </div>
    </section>
    <form class="addbar" autocomplete="off">
      <input class="input" name="url" placeholder="Paste a link — YouTube, Vimeo, Instagram, Pinterest, Behance, an image…" inputmode="url" required>
      <button class="btn primary">Add</button>
      <div class="extra">
        <input class="input" name="note" placeholder="Note: what's good about it (optional)">
        <input class="input" name="tags" placeholder="tags, comma separated">
        <select class="input" name="type" style="width:auto"><option value="">Auto type</option>${typeOptions()}</select>
        <label class="check"><input type="checkbox" name="trend"> Trend</label>
        <label class="btn small ghost filepick" title="Optional thumbnail: a screenshot or image">Thumbnail<input type="file" name="image" accept="image/*" hidden></label>
      </div>
    </form>
    <section class="filters" id="filters"></section>
    <section id="grid"></section>
    <div id="more" style="text-align:center;margin:30px 0"></div>`

  const form = $app.querySelector('.addbar')
  form.url.addEventListener('focus', () => form.classList.add('expanded'))
  form.image.onchange = () => form.querySelector('.filepick').classList.toggle('on', !!form.image.files[0])
  form.onsubmit = async (e) => {
    e.preventDefault()
    const url = form.url.value.trim()
    if (!url) return
    const input = { url, note: form.note.value, tags: form.tags.value, type: form.type.value || undefined, trend: form.trend.checked || undefined }
    try {
      if (form.image.files[0]) input.image = await fileToDataUrl(form.image.files[0])
    } catch (err) {
      return toast(err.message, true)
    }
    addLink(input)
    form.reset()
    form.querySelector('.filepick').classList.remove('on')
    form.url.focus()
  }
  $app.querySelector('[data-people]').onclick = peopleModal
  $app.querySelector('[data-settings]')?.addEventListener('click', boardSettingsModal)
  renderFilters()
  renderGrid()
}

// ---------- search across boards ----------

// Server-side keyword search; type words (short-form, trend…) narrow it too.
async function renderSearch(q) {
  const box = document.querySelector('#topsearch input')
  if (box && document.activeElement !== box) box.value = q
  Object.assign(view, { board: null, type: '', tag: '', q: '', pending: [], tags: [], next: null })
  document.title = `${q || 'Search'} · Inspo Board`
  const params = new URLSearchParams({ limit: '300' })
  const typeWords = { trend: 'trend', trends: 'trend', video: 'video', videos: 'video', ...Object.fromEntries(TYPES.map((t) => [t, t])), 'long form': 'long-form', 'short form': 'short-form', shorts: 'short-form', reels: 'short-form' }
  let text = q.toLowerCase().trim()
  for (const [word, type] of Object.entries(typeWords)) {
    const re = new RegExp(`(^|\\s)${word.replace('-', '\\-')}(?=\\s|$)`)
    if (re.test(text)) {
      view.type = type
      text = text.replace(re, ' ').trim()
      break
    }
  }
  if (text) params.set('q', text)
  if (view.type) params.set('type', view.type)
  const { items, next_before } = q.trim() ? await api(`/items?${params}`) : { items: [], next_before: null }
  view.items = items
  view.next = null
  const tagCounts = {}
  for (const i of items) for (const t of i.tags) tagCounts[t] = (tagCounts[t] || 0) + 1
  view.tags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }))
  $app.innerHTML = `
    <section class="board-head"><div>
      <div class="eyebrow">Search all boards</div>
      <h1 class="display">${q.trim() ? `“${esc(q.trim())}”` : 'Search'}</h1>
      <div class="desc">${q.trim() ? `${items.length}${next_before ? '+' : ''} ${items.length === 1 ? 'match' : 'matches'} across your boards` : 'Type keywords above: words from titles, notes, tags, sites or people. Add a type (long-form, short-form, photo, graphic, post) or “trend” to narrow it.'}</div>
    </div></section>
    <section class="filters" id="filters"></section>
    <section id="grid"></section>
    <div id="more"></div>`
  if (items.length) renderFilters()
  if (q.trim()) renderGrid()
}

{
  const form = document.getElementById('topsearch')
  let timer
  const go = () => {
    const q = form.q.value.trim()
    const target = `#/search/${encodeURIComponent(q)}`
    if (location.hash !== target) location.hash = target
  }
  form.onsubmit = (e) => (e.preventDefault(), clearTimeout(timer), go())
  form.q.oninput = () => {
    clearTimeout(timer)
    if (state.route?.name === 'search' || form.q.value.trim().length > 2) timer = setTimeout(go, 350)
  }
  // "/" focuses search, like most sites.
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.target.closest('input, textarea, select, [contenteditable]') && !lightboxEl) {
      e.preventDefault()
      form.q.focus()
    }
  })
}

async function addLink(input) {
  const pending = { id: 'p' + Math.random(), url: input.url }
  view.pending.unshift(pending)
  renderGrid()
  try {
    const { item, duplicate } = await api(`/boards/${encodeURIComponent(view.board.slug)}/items`, { method: 'POST', body: input })
    view.pending = view.pending.filter((p) => p !== pending)
    if (duplicate) {
      view.items = view.items.map((i) => (i.id === item.id ? item : i))
      toast('Already on this board — merged tags and note')
    } else {
      view.items.unshift(item)
      toast(`Added “${item.title.slice(0, 40)}”`)
    }
    await refreshTags()
  } catch (err) {
    view.pending = view.pending.filter((p) => p !== pending)
    toast(err.message, true)
  }
  renderGrid()
}

async function refreshTags() {
  view.tags = (await api(`/boards/${encodeURIComponent(view.board.slug)}/tags`)).tags
  renderFilters()
}

function renderFilters() {
  const el = document.getElementById('filters')
  if (!el) return
  const counts = Object.fromEntries(TYPES.map((t) => [t, view.items.filter((i) => i.type === t).length]))
  const trends = view.items.filter((i) => i.trend).length
  const seg = (key, label, n, cls = '') =>
    `<button class="seg ${cls} ${view.type === key ? 'on' : ''}" data-type="${key}">${cls ? '<span class="dot"></span>' : ''}${label}<span class="count">${n}</span></button>`
  const tagOpen = el.querySelector('.tagpop')?.classList.contains('open')
  el.innerHTML = `
    <div class="segs">
      ${seg('', 'All', view.items.length)}
      ${counts['long-form'] && counts['short-form'] ? seg('video', 'Videos', counts['long-form'] + counts['short-form'], 't-video') : ''}
      ${TYPES.filter((t) => counts[t]).map((t) => seg(t, LABEL[t], counts[t], `t-${t}`)).join('')}
      ${trends ? seg('trend', 'Trends', trends, 't-trend') : ''}
    </div>
    ${
      view.tags.length
        ? `<div class="tagmenu">
      <button class="fbtn ${view.tag ? 'on' : ''}" data-tagbtn type="button">${view.tag ? `<span class="lbl">#${esc(view.tag)}</span><span class="x" data-clear-tag title="Clear tag">×</span>` : 'Tags'}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>
      <div class="tagpop ${tagOpen ? 'open' : ''}">${view.tags
        .slice(0, 80)
        .map((t) => `<button class="chip ${view.tag === t.tag ? 'on' : ''}" data-tag="${esc(t.tag)}">#${esc(t.tag)}${t.count ? `<span class="count">${t.count}</span>` : ''}</button>`)
        .join('')}</div>
    </div>`
        : ''
    }
    <label class="fsearch"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><input class="search" type="search" placeholder="${view.board ? 'Filter' : 'Filter results'}" value="${esc(view.q)}" aria-label="Filter"></label>`
  el.querySelectorAll('[data-type]').forEach((b) => (b.onclick = () => ((view.type = b.dataset.type), renderFilters(), renderGrid())))
  const pop = el.querySelector('.tagpop')
  const tagBtn = el.querySelector('[data-tagbtn]')
  if (tagBtn)
    tagBtn.onclick = (e) => {
      if (e.target.closest('[data-clear-tag]')) {
        view.tag = ''
        pop.classList.remove('open')
        renderFilters()
        renderGrid()
        return
      }
      pop.classList.toggle('open')
    }
  el.querySelectorAll('[data-tag]').forEach(
    (b) =>
      (b.onclick = () => {
        view.tag = view.tag === b.dataset.tag ? '' : b.dataset.tag
        pop.classList.remove('open')
        renderFilters()
        renderGrid()
      }),
  )
  const search = el.querySelector('.search')
  search.oninput = () => {
    view.q = search.value
    renderGrid()
  }
}

// Close the tag menu on an outside click or Escape.
document.addEventListener('click', (e) => {
  if (!e.target.closest('.tagmenu')) document.querySelector('.tagpop.open')?.classList.remove('open')
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.querySelector('.tagpop.open')?.classList.remove('open')
})

function visibleItems() {
  const words = view.q.toLowerCase().split(/\s+/).filter(Boolean)
  return view.items.filter((i) => {
    if (view.type === 'trend' ? !i.trend : view.type === 'video' ? !isVideo(i) : view.type && i.type !== view.type) return false
    if (view.tag && !i.tags.includes(view.tag)) return false
    if (words.length) {
      const hay = [i.title, i.note, i.site, i.author, i.url, i.description, i.added_by.name, i.type, i.trend ? 'trend' : '', i.board.name, ...i.tags].join(' ').toLowerCase()
      return words.every((w) => hay.includes(w))
    }
    return true
  })
}

const aspect = (i) => previewEmbed(i)?.ratio ?? (i.width && i.height ? i.height / i.width : i.type === 'short-form' ? 16 / 9 : i.type === 'long-form' ? 9 / 16 : i.thumbnail ? 1.25 : 0.7)

// Sites that block our server still embed fine in the viewer's browser, so
// cards without a thumbnail show the site's own embed as the preview.
function previewEmbed(i) {
  if (i.thumbnail || !i.embed) return null
  if (/instagram\.com/.test(i.embed)) return { src: i.embed, ratio: 1.6 }
  if (/behance\.net/.test(i.embed)) return { src: i.embed, ratio: 316 / 404 }
  return null
}

function cardHtml(i) {
  // Mosaic tiles stay clean: the type label shows on hover, trends keep a mark.
  const badge = `<span class="badge t-${i.type}"><span class="dot"></span>${LABEL[i.type] ?? i.type}</span>${i.trend ? '<span class="trend-mark" title="Trend">Trend</span>' : ''}`
  const flag = i.note ? `<span class="note-flag" title="Has a note">${ICON.note}</span>` : ''
  const where = view.board ? '' : `${esc(i.board.name)}<span>·</span>`
  const pe = previewEmbed(i)
  if (pe) {
    return `<article class="card embed-card" tabindex="0" data-id="${i.id}">
      <div class="embed-box" style="padding-top:${(pe.ratio * 100).toFixed(2)}%"><iframe src="${esc(pe.src)}" loading="lazy" tabindex="-1" scrolling="no" referrerpolicy="strict-origin-when-cross-origin"></iframe></div>
      ${badge}${flag}<div class="overlay"><div class="title">${esc(i.title)}</div>
      <div class="byline">${where}${esc(i.site)}<span>·</span>${esc(i.added_by.name)}<span>·</span>${ago(i.created_at)}</div></div></article>`
  }
  if (!i.thumbnail) {
    return `<article class="card textual t-${i.type}" tabindex="0" data-id="${i.id}">${badge}${flag}
      <div class="t-title">${esc(i.title)}</div>
      <div class="t-site">${esc(i.site)} · added by ${esc(i.added_by.name)}</div></article>`
  }
  return `<article class="card" tabindex="0" data-id="${i.id}">
    <img src="${esc(i.thumbnail)}" alt="${esc(i.title)}" loading="lazy" decoding="async" ${i.width && i.height ? `width="${i.width}" height="${i.height}"` : ''} onerror="this.closest('.card').dataset.broken=1;this.style.minHeight='160px';this.style.opacity=0">
    ${isVideo(i) ? `<span class="play">${ICON.play}</span>` : ''}${badge}${flag}
    <div class="overlay"><div class="title">${esc(i.title)}</div>
      <div class="byline">${where}${esc(i.site)}<span>·</span>${esc(i.added_by.name)}<span>·</span>${ago(i.created_at)}</div></div>
  </article>`
}

function columnCount() {
  const w = document.getElementById('grid')?.clientWidth || window.innerWidth
  return Math.max(2, Math.min(9, Math.floor(w / 210)))
}

let lastCols = 0
function renderGrid() {
  const grid = document.getElementById('grid')
  if (!grid) return
  const items = visibleItems()
  lastCols = columnCount()
  if (!items.length && !view.pending.length) {
    const filtered = view.type || view.tag || view.q
    grid.innerHTML = filtered
      ? `<div class="empty"><p>Nothing matches these filters.</p></div>`
      : `<div class="empty"><h2 class="display">An empty wall.</h2>
         <p>Paste a link above, or press <code>⌘V</code> anywhere on this page.<br>Agents can add here too — make a key under <a href="#/keys">Agents &amp; keys</a>.</p></div>`
    renderMore()
    return
  }
  // Greedy masonry: each card goes in the currently shortest column, so the
  // newest items read left to right across the top.
  const cols = Array.from({ length: lastCols }, () => ({ h: 0, html: [] }))
  for (const p of view.pending) {
    const c = cols.reduce((a, b) => (b.h < a.h ? b : a))
    c.html.push(`<div class="card pending"><span class="spinner"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Fetching ${esc(p.url)}</span></div>`)
    c.h += 0.3
  }
  for (const i of items) {
    const c = cols.reduce((a, b) => (b.h < a.h ? b : a))
    c.html.push(cardHtml(i))
    c.h += aspect(i) + 0.02
  }
  grid.innerHTML = `<div class="masonry">${cols.map((c) => `<div class="col">${c.html.join('')}</div>`).join('')}</div>`
  grid.querySelectorAll('.card[data-id]').forEach((card) => {
    const open = () => openLightbox(card.dataset.id)
    card.onclick = open
    card.onkeydown = (e) => e.key === 'Enter' && open()
  })
  renderMore()
}

function renderMore() {
  const el = document.getElementById('more')
  if (!el) return
  el.innerHTML = view.next ? '<button class="btn">Load older</button>' : ''
  const btn = el.querySelector('button')
  if (btn)
    btn.onclick = async () => {
      btn.disabled = true
      const res = await api(`/boards/${encodeURIComponent(view.board.slug)}/items?limit=300&before=${encodeURIComponent(view.next)}`)
      view.items.push(...res.items)
      view.next = res.next_before
      renderFilters()
      renderGrid()
    }
}

window.addEventListener('resize', () => {
  if (state.route?.name === 'board' && columnCount() !== lastCols) renderGrid()
})

// Paste a screenshot while an item is open to make it the thumbnail.
document.addEventListener('paste', async (e) => {
  const open = lightboxEl?.dataset.id
  const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'))
  if (!open || !file || e.target.closest('input[type=url], input[name=title], textarea')) return
  e.preventDefault()
  try {
    const { item } = await api(`/items/${open}`, { method: 'PATCH', body: { image: await fileToDataUrl(file) } })
    view.items = view.items.map((x) => (x.id === item.id ? item : x))
    renderGrid()
    openLightbox(item.id)
    toast('Thumbnail updated')
  } catch (err) {
    toast(err.message, true)
  }
})

// Paste a link anywhere on a board to add it.
document.addEventListener('paste', (e) => {
  if (state.route?.name !== 'board' || !view.board) return
  if (e.target.closest('input, textarea, [contenteditable]') || document.querySelector('.modal-back, .lightbox')) return
  const text = e.clipboardData?.getData('text')?.trim()
  if (text && /^https?:\/\/\S+$/i.test(text)) {
    e.preventDefault()
    addLink({ url: text })
  }
})

// ---------- lightbox ----------

let lightboxEl = null
let lightboxKey = null

function closeLightbox() {
  lightboxEl?.remove()
  lightboxEl = null
  if (lightboxKey) document.removeEventListener('keydown', lightboxKey)
  lightboxKey = null
  document.body.style.overflow = ''
}

function frameClass(i) {
  if (!i.embed) return ''
  if (/instagram\.com|behance\.net/.test(i.embed)) return 'tall'
  if (/tiktok\.com/.test(i.embed) || (i.width && i.height && i.height > i.width)) return 'vertical'
  return ''
}

function openLightbox(id, editing = false) {
  const list = visibleItems()
  const idx = list.findIndex((i) => i.id === id)
  const i = list[idx]
  if (!i) return
  closeLightbox()
  document.body.style.overflow = 'hidden'
  const stage = i.embed
    ? `<div class="frame ${frameClass(i)}"><iframe src="${esc(i.embed)}" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`
    : i.thumbnail
      ? `<a href="${esc(i.url)}" target="_blank" rel="noopener"><img src="${esc(i.thumbnail)}" alt="${esc(i.title)}"></a>`
      : `<div class="card textual t-${i.type}" style="max-width:520px;cursor:default"><div class="t-title" style="font-size:42px">${esc(i.title)}</div><div class="t-site">${esc(i.site)}</div></div>`
  const side = editing
    ? `<form class="edit" style="display:grid;gap:14px">
        <div class="eyebrow">Edit item</div>
        <label class="field">Title<input class="input" name="title" value="${esc(i.title)}" maxlength="300"></label>
        <label class="field">Note<textarea class="input" name="note" rows="5" placeholder="What's good about it">${esc(i.note)}</textarea></label>
        <label class="field">Tags<input class="input" name="tags" value="${esc(i.tags.join(', '))}" placeholder="comma separated"></label>
        <div class="field">Thumbnail <span class="faint">(optional: replaces the picture; you can also paste a screenshot while viewing)</span>
          <div style="display:flex;gap:8px"><input class="input" name="image" type="url" placeholder="Image URL"><label class="btn filepick">Upload<input type="file" name="imagefile" accept="image/*" hidden></label></div></div>
        <div style="display:flex;gap:12px;align-items:end">
          <label class="field" style="flex:1">Type<select class="input" name="type">${typeOptions(i.type)}</select></label>
          <label class="check" style="height:42px"><input type="checkbox" name="trend" ${i.trend ? 'checked' : ''}> Trend</label>
        </div>
        ${state.boards.length > 1 ? `<label class="field">Board<select class="input" name="board">${state.boards.map((b) => `<option value="${esc(b.slug)}" ${b.slug === i.board.slug ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>` : ''}
        <div class="side-actions"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary">Save</button></div>
      </form>`
    : `<div><div class="eyebrow" style="display:flex;gap:8px;align-items:center"><span class="dot t-${i.type}"></span>${esc(LABEL[i.type] ?? i.type)}${i.trend ? ' · <span class="trend-text">Trend</span>' : ''} · ${esc(i.site)}</div></div>
       <h2>${esc(i.title)}</h2>
       ${i.note ? `<div class="note">${esc(i.note)}</div>` : ''}
       ${i.tags.length ? `<div class="tags">${i.tags.map((t) => `<button class="tag" data-tag="${esc(t)}">#${esc(t)}</button>`).join('')}</div>` : ''}
       ${i.description ? `<div class="desc-text">${esc(i.description)}</div>` : ''}
       <dl class="kv">
         ${i.author ? `<dt>By</dt><dd>${esc(i.author)}</dd>` : ''}
         ${view.board ? '' : `<dt>Board</dt><dd><a href="#/b/${encodeURIComponent(i.board.slug)}">${esc(i.board.name)}</a></dd>`}
         <dt>Added</dt><dd>${esc(i.added_by.name)}${i.added_via ? ` via <span title="API key">${esc(i.added_via.key_name || 'agent')}</span>` : ''} · ${ago(i.created_at)}</dd>
         <dt>Link</dt><dd><a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60))}</a></dd>
       </dl>
       <div class="side-actions">
         <a class="btn primary" href="${esc(i.url)}" target="_blank" rel="noopener">${ICON.ext} Open</a>
         <button class="btn" data-edit>Edit</button>
         <button class="btn ghost" data-copy>Copy link</button>
         <button class="btn ghost danger" data-delete>Delete</button>
       </div>`
  lightboxEl = document.createElement('div')
  lightboxEl.className = 'lightbox'
  lightboxEl.dataset.id = i.id
  lightboxEl.innerHTML = `
    <div class="stage">
      <button class="btn close ghost" aria-label="Close">${ICON.x}</button>
      ${idx > 0 ? `<button class="btn nav prev" aria-label="Previous">${ICON.left}</button>` : ''}
      ${stage}
      ${idx < list.length - 1 ? `<button class="btn nav next" aria-label="Next">${ICON.right}</button>` : ''}
    </div>
    <aside class="side">${side}</aside>`
  document.body.appendChild(lightboxEl)
  const go = (d) => list[idx + d] && openLightbox(list[idx + d].id)
  lightboxEl.querySelector('.close').onclick = closeLightbox
  lightboxEl.querySelector('.stage').addEventListener('click', (e) => e.target.classList.contains('stage') && closeLightbox())
  lightboxEl.querySelector('.prev')?.addEventListener('click', () => go(-1))
  lightboxEl.querySelector('.next')?.addEventListener('click', () => go(1))
  lightboxKey = (e) => {
    if (e.target.closest('input, textarea, select')) return
    if (e.key === 'Escape') closeLightbox()
    if (e.key === 'ArrowLeft') go(-1)
    if (e.key === 'ArrowRight') go(1)
    if (e.key === 'e' && !editing) openLightbox(i.id, true)
  }
  document.addEventListener('keydown', lightboxKey)

  lightboxEl.querySelectorAll('[data-tag]').forEach(
    (b) =>
      (b.onclick = () => {
        view.tag = b.dataset.tag
        closeLightbox()
        renderFilters()
        renderGrid()
      }),
  )
  lightboxEl.querySelector('[data-edit]')?.addEventListener('click', () => openLightbox(i.id, true))
  lightboxEl.querySelector('[data-copy]')?.addEventListener('click', () => copy(i.url, 'Link copied'))
  lightboxEl.querySelector('[data-cancel]')?.addEventListener('click', () => openLightbox(i.id))
  lightboxEl.querySelector('[data-delete]')?.addEventListener('click', async () => {
    if (!(await confirmModal('Delete this item?', `“${i.title}” will be removed from ${i.board.name} for everyone.`))) return
    try {
      await api(`/items/${i.id}`, { method: 'DELETE' })
      view.items = view.items.filter((x) => x.id !== i.id)
      closeLightbox()
      renderFilters()
      renderGrid()
      if (view.board) refreshTags()
      toast('Deleted')
    } catch (err) {
      toast(err.message, true)
    }
  })
  const form = lightboxEl.querySelector('form.edit')
  if (form) {
    form.imagefile.onchange = () => form.querySelector('.filepick').classList.toggle('on', !!form.imagefile.files[0])
    form.title.focus()
    form.onsubmit = async (e) => {
      e.preventDefault()
      const body = { title: form.title.value, note: form.note.value, tags: form.tags.value, type: form.type.value, trend: form.trend.checked }
      if (form.board) body.board = form.board.value
      try {
        if (form.imagefile.files[0]) body.image = await fileToDataUrl(form.imagefile.files[0])
        else if (form.image.value.trim()) body.image = form.image.value.trim()
        const { item } = await api(`/items/${i.id}`, { method: 'PATCH', body })
        if (view.board && item.board.slug !== view.board.slug) {
          view.items = view.items.filter((x) => x.id !== i.id)
          closeLightbox()
          toast(`Moved to ${item.board.name}`)
        } else {
          view.items = view.items.map((x) => (x.id === i.id ? item : x))
          toast('Saved')
        }
        renderFilters()
        renderGrid()
        if (view.board) refreshTags()
        if (!view.board || item.board.slug === view.board.slug) openLightbox(i.id)
      } catch (err) {
        toast(err.message, true)
      }
    }
  }
}

// ---------- people / invites ----------

async function peopleModal() {
  const slug = view.board.slug
  const data = await api(`/boards/${encodeURIComponent(slug)}/members`)
  const owner = view.board.role === 'owner'
  modal(
    `<h2>People</h2>
     ${owner ? `<div style="display:grid;gap:10px">
        <div class="muted">Invite friends with a link. They sign in with their email and join as editors (they can add, edit and delete items). Links work for 14 days.</div>
        <div id="invite-out"></div>
        <div><button class="btn primary" data-invite>Create invite link</button></div>
      </div>` : ''}
     <div class="list">${data.members
       .map(
         (m) => `<div class="list-row">${avatar(m)}<div class="grow"><div class="name">${esc(m.name)}${m.id === state.user.id ? ' <span class="faint">(you)</span>' : ''}</div><div class="sub">${esc(m.email)} · ${m.items_added} added</div></div>
           <span class="role">${m.role}</span>
           ${owner && m.id !== state.user.id ? `<button class="btn small ghost" data-role="${m.id}" data-to="${m.role === 'owner' ? 'editor' : 'owner'}">${m.role === 'owner' ? 'Make editor' : 'Make owner'}</button><button class="btn small ghost danger" data-remove="${m.id}">Remove</button>` : ''}
           ${!owner && m.id === state.user.id ? `<button class="btn small ghost danger" data-remove="${m.id}">Leave</button>` : ''}
         </div>`,
       )
       .join('')}</div>
     ${owner && data.invites.length ? `<div><div class="eyebrow" style="margin-bottom:6px">Active invite links</div><div class="list">${data.invites
       .map((iv) => `<div class="list-row"><div class="grow"><div class="name">Created ${ago(iv.created_at)}</div><div class="sub">used ${iv.uses}× · expires ${new Date(iv.expires_at).toLocaleDateString()}</div></div><button class="btn small ghost danger" data-revoke="${iv.id}">Revoke</button></div>`)
       .join('')}</div></div>` : ''}
     <div class="row"><button class="btn ghost" data-close>Done</button></div>`,
    (el, close) => {
      el.querySelector('[data-close]').onclick = close
      el.querySelector('[data-invite]')?.addEventListener('click', async (e) => {
        e.target.disabled = true
        try {
          const inv = await api(`/boards/${encodeURIComponent(slug)}/invites`, { method: 'POST', body: {} })
          el.querySelector('#invite-out').innerHTML = `<div class="copybox"><code>${esc(inv.url)}</code><button class="btn small primary">Copy</button></div>
            <div class="faint" style="font-size:12px;margin-top:6px">Shown once. Send it to the people you want on this board.</div>`
          el.querySelector('#invite-out button').onclick = () => copy(inv.url, 'Invite link copied')
          copy(inv.url, 'Invite link copied')
        } catch (err) {
          toast(err.message, true)
        } finally {
          e.target.disabled = false
        }
      })
      el.querySelectorAll('[data-remove]').forEach(
        (b) =>
          (b.onclick = async () => {
            const leaving = b.dataset.remove === state.user.id
            if (!(await confirmModal(leaving ? 'Leave this board?' : 'Remove this person?', leaving ? 'You will lose access until someone invites you again.' : 'They will lose access to this board. Items they added stay.', leaving ? 'Leave' : 'Remove'))) return
            try {
              await api(`/boards/${encodeURIComponent(slug)}/members/${b.dataset.remove}`, { method: 'DELETE' })
              close()
              if (leaving) location.hash = '#/'
              else peopleModal()
            } catch (err) {
              toast(err.message, true)
            }
          }),
      )
      el.querySelectorAll('[data-role]').forEach(
        (b) =>
          (b.onclick = async () => {
            try {
              await api(`/boards/${encodeURIComponent(slug)}/members/${b.dataset.role}`, { method: 'PATCH', body: { role: b.dataset.to } })
              close()
              peopleModal()
            } catch (err) {
              toast(err.message, true)
            }
          }),
      )
      el.querySelectorAll('[data-revoke]').forEach(
        (b) =>
          (b.onclick = async () => {
            await api(`/boards/${encodeURIComponent(slug)}/invites/${b.dataset.revoke}`, { method: 'DELETE' })
            b.closest('.list-row').remove()
            toast('Invite revoked')
          }),
      )
    },
  )
}

function boardSettingsModal() {
  const b = view.board
  modal(
    `<h2>Edit board</h2>
     <form style="display:grid;gap:14px">
       <label class="field">Name<input class="input" name="name" value="${esc(b.name)}" required maxlength="80"></label>
       <label class="field">Description<input class="input" name="description" value="${esc(b.description)}" maxlength="500"></label>
       <div class="row" style="justify-content:space-between">
         <button type="button" class="btn ghost danger" data-delete>Delete board</button>
         <span style="display:flex;gap:8px"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary">Save</button></span>
       </div>
     </form>`,
    (el, close) => {
      el.querySelector('[data-cancel]').onclick = close
      el.querySelector('form').onsubmit = async (e) => {
        e.preventDefault()
        const f = new FormData(e.target)
        try {
          await api(`/boards/${encodeURIComponent(b.slug)}`, { method: 'PATCH', body: { name: f.get('name'), description: f.get('description') } })
          close()
          render()
        } catch (err) {
          toast(err.message, true)
        }
      }
      el.querySelector('[data-delete]').onclick = async () => {
        close()
        if (!(await confirmModal(`Delete “${b.name}”?`, `All ${view.items.length} items are deleted for every member. This cannot be undone.`, 'Delete board'))) return
        await api(`/boards/${encodeURIComponent(b.slug)}`, { method: 'DELETE' })
        toast('Board deleted')
        location.hash = '#/'
      }
    },
  )
}

// ---------- invite landing ----------

async function renderInvite(token) {
  let info
  try {
    info = await api(`/invites/${encodeURIComponent(token)}`)
  } catch (err) {
    $app.innerHTML = `<div class="invite-card"><h1 class="display">Link expired.</h1><p class="muted">${esc(err.message)}</p><div><a class="btn" href="#/">Go to your boards</a></div></div>`
    return
  }
  if (info.already_member) {
    location.replace(`#/b/${info.board.slug}`)
    return
  }
  $app.innerHTML = `<div class="invite-card">
    <div class="eyebrow">${esc(info.inviter)} invited you</div>
    <h1 class="display">Join <em>${esc(info.board.name)}</em></h1>
    <p class="muted">You'll be able to add, edit and organise references on this board, and your agents can too. You're signed in as ${esc(state.user.email)}.</p>
    <div><button class="btn primary" data-join>Join board</button></div></div>`
  $app.querySelector('[data-join]').onclick = async () => {
    try {
      const res = await api(`/invites/${encodeURIComponent(token)}`, { method: 'POST' })
      toast(`Joined ${res.board.name}`)
      location.replace(`#/b/${res.board.slug}`)
    } catch (err) {
      toast(err.message, true)
    }
  }
}

// ---------- agent connect approval ----------

async function renderConnect(code) {
  document.title = 'Connect an agent · Inspo Board'
  let info
  try {
    info = await api(`/connect/${encodeURIComponent(code)}`)
  } catch (err) {
    $app.innerHTML = `<div class="invite-card"><h1 class="display">Code expired.</h1><p class="muted">${esc(err.message)}</p><div><a class="btn" href="#/keys">Agents &amp; keys</a></div></div>`
    return
  }
  if (info.status !== 'pending') {
    $app.innerHTML = `<div class="invite-card"><h1 class="display">Already ${esc(info.status)}.</h1><p class="muted">This request for <strong>${esc(info.agent_name)}</strong> was already handled.</p><div><a class="btn" href="#/keys">Agents &amp; keys</a></div></div>`
    return
  }
  $app.innerHTML = `<div class="invite-card">
    <div class="eyebrow">Connect an agent</div>
    <h1 class="display"><em>${esc(info.agent_name)}</em> wants to save to your boards</h1>
    <p class="muted">Check that your agent shows this code:</p>
    <div class="serif" style="font-size:44px;letter-spacing:.08em">${esc(info.user_code)}</div>
    <p class="muted">It will be able to add, edit and search items on the boards you're a member of, as ${esc(state.user.name)}. It gets its own key, which you can revoke any time.</p>
    <form style="display:grid;gap:14px;text-align:left" data-connect>
      <label class="field">Key name<input class="input" name="name" value="${esc(info.agent_name)}" maxlength="60"></label>
      <div style="display:flex;gap:8px;justify-content:center"><button type="button" class="btn ghost" data-deny>Deny</button><button class="btn primary">Approve</button></div>
    </form></div>`
  const decide = async (approve) => {
    try {
      await api(`/connect/${encodeURIComponent(code)}`, { method: 'POST', body: { approve, name: $app.querySelector('[name=name]').value } })
      $app.innerHTML = approve
        ? `<div class="invite-card"><h1 class="display">Connected.</h1><p class="muted">Your agent picks up its key within a few seconds. You can close this page, or see it under <a href="#/keys">Agents &amp; keys</a>.</p></div>`
        : `<div class="invite-card"><h1 class="display">Denied.</h1><p class="muted">The agent got nothing.</p></div>`
    } catch (err) {
      toast(err.message, true)
    }
  }
  $app.querySelector('[data-connect]').onsubmit = (e) => (e.preventDefault(), decide(true))
  $app.querySelector('[data-deny]').onclick = () => decide(false)
}

// ---------- keys / agent setup ----------

function agentSnippet(key, boards) {
  const k = key || 'ib_YOUR_KEY'
  const boardList = boards.length ? boards.map((b) => `"${b.slug}" (${b.name})`).join(', ') : 'none yet; create one first'
  return `## Inspo Board
When I send you a link to save as inspiration (video, photo, graphic, anything), add it to my Inspo Board:

curl -s -X POST ${state.apiUrl}/api/items \\
  -H "Authorization: Bearer ${k}" -H "Content-Type: application/json" \\
  -d '{"url": "<link>", "board": "<board slug>", "note": "<why, if I said>", "tags": ["<optional>"]}'

Only "url" is required; the server fetches the title and thumbnail. My boards: ${boardList}.
If I don't name a board, pick the closest match (GET ${state.apiUrl}/api/boards lists them).
Reply with the saved title and board. Full docs: ${state.apiUrl}/llms.txt`
}

async function renderKeys() {
  const [{ keys }, { boards }] = await Promise.all([api('/keys'), api('/boards')])
  state.boards = boards
  document.title = 'Agents & keys · Inspo Board'
  const active = keys.filter((k) => !k.revoked_at)
  $app.innerHTML = `
    <div class="page">
      <div class="eyebrow">Agents &amp; keys</div>
      <h1 class="display">Let your agents <em>collect</em>.</h1>
      <p class="lead">Make one key per agent. Send it a link and it saves to your boards as you, labelled with the key's name. Keys only work through the API, and you can revoke one at any time.</p>

      <div class="panel">
        <h2>Your keys</h2>
        <p class="hint">Name it after the agent that will use it.</p>
        <form class="inline-form" data-create>
          <input class="input" name="name" placeholder="e.g. Claude on my phone, OpenClaw, Nova" required maxlength="60">
          <button class="btn primary">Create key</button>
        </form>
        <div id="newkey"></div>
        <div class="list" style="margin-top:14px">${
          keys.length
            ? keys
                .map(
                  (k) => `<div class="list-row ${k.revoked_at ? 'revoked' : ''}">
              <div class="grow"><div class="name">${esc(k.name)}</div>
              <div class="sub"><code>${esc(k.prefix)}…</code> · created ${ago(k.created_at)} · ${k.last_used_at ? `last used ${ago(k.last_used_at)}` : 'never used'} · ${k.items_added} added${k.revoked_at ? ` · revoked ${ago(k.revoked_at)}` : ''}</div></div>
              ${k.revoked_at ? '' : `<button class="btn small ghost danger" data-revoke="${k.id}">Revoke</button>`}
            </div>`,
                )
                .join('')
            : '<div class="faint" style="padding:10px 0">No keys yet.</div>'
        }</div>
      </div>

      <div class="panel">
        <h2>Connect an agent</h2>
        <p class="hint">Easiest: give your agent the one-line prompt or the skill. It connects itself and sends you a link to approve; no key to copy. MCP apps with sign-in support only need the URL. The tabs marked “key” use a key you create above.</p>
        <div class="tabs">
          <button class="chip on" data-tab="self">One-line prompt</button>
          <button class="chip" data-tab="skill">Skill</button>
          <button class="chip" data-tab="oauth">MCP (sign in)</button>
          <button class="chip" data-tab="prompt">Instructions + key</button>
          <button class="chip" data-tab="mcp">MCP + key</button>
          <button class="chip" data-tab="json">MCP JSON + key</button>
          <button class="chip" data-tab="curl">curl + key</button>
        </div>
        <div class="code-wrap"><pre class="code" id="snippet"></pre><button class="btn small" data-copy-snippet>Copy</button></div>
        <p class="faint" style="margin:12px 0 0;font-size:12.5px">API: <code>${esc(state.apiUrl)}</code> · Docs for agents: <a href="${esc(state.apiUrl)}/llms.txt" target="_blank" rel="noopener">${esc(state.apiUrl)}/llms.txt</a></p>
      </div>

      <div class="panel">
        <h2>Approve a code</h2>
        <p class="hint">Your agent gave you a code instead of a link? Enter it here.</p>
        <form class="inline-form" data-code><input class="input" name="code" placeholder="ABCD-EFGH" required maxlength="9" style="text-transform:uppercase;letter-spacing:.1em"><button class="btn">Continue</button></form>
      </div>

      <div class="panel">
        <h2>Your name</h2>
        <p class="hint">Shown on items you add. Signed in as ${esc(state.user.email)} · <a href="/logout">Sign out</a></p>
        <form class="inline-form" data-rename><input class="input" name="name" value="${esc(state.user.name)}" required maxlength="60"><button class="btn">Save</button></form>
      </div>
    </div>`

  // Right after creating a key, the "+ key" snippets include it.
  const currentKey = state.freshKey || null
  state.freshKey = null
  let tab = currentKey ? 'prompt' : 'self'
  $app.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('on', x.dataset.tab === tab))
  const showSnippet = () => {
    const k = currentKey || 'ib_YOUR_KEY'
    const text = {
      self: `Connect yourself to my Inspo Board by following ${state.apiUrl}/skill.md (it gives you a link for me to approve). From then on, whenever I send you a link to save as inspiration, add it there.`,
      skill: `# Claude Code (or any agent that loads skills from ~/.claude/skills)\nmkdir -p ~/.claude/skills/inspo-board && curl -s ${state.apiUrl}/skill.md -o ~/.claude/skills/inspo-board/SKILL.md\n\n# Other agents: point them at the same file\n${state.apiUrl}/skill.md`,
      oauth: `# Claude Code: add, then run /mcp and choose Authenticate\nclaude mcp add --transport http inspo-board ${state.apiUrl}/mcp\n\n# Claude.ai / Claude Desktop: Settings → Connectors → Add custom connector\n# ChatGPT, Cursor and others: add a remote MCP server with this URL\n${state.apiUrl}/mcp`,
      prompt: agentSnippet(currentKey, boards),
      mcp: `claude mcp add --transport http inspo-board ${state.apiUrl}/mcp --header "Authorization: Bearer ${k}"`,
      json: JSON.stringify({ mcpServers: { 'inspo-board': { url: `${state.apiUrl}/mcp`, headers: { Authorization: `Bearer ${k}` } } } }, null, 2),
      curl: `curl -X POST ${state.apiUrl}/api/items \\\n  -H "Authorization: Bearer ${k}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"url": "https://vimeo.com/76979871"${boards[0] ? `, "board": "${boards[0].slug}"` : ''}}'`,
    }[tab]
    document.getElementById('snippet').textContent = text
  }
  showSnippet()
  $app.querySelectorAll('[data-tab]').forEach(
    (b) =>
      (b.onclick = () => {
        tab = b.dataset.tab
        $app.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('on', x === b))
        showSnippet()
      }),
  )
  $app.querySelector('[data-code]').onsubmit = (e) => {
    e.preventDefault()
    location.hash = `#/connect/${encodeURIComponent(e.target.code.value.trim().toUpperCase())}`
  }
  $app.querySelector('[data-copy-snippet]').onclick = () => copy(document.getElementById('snippet').textContent)

  $app.querySelector('[data-create]').onsubmit = async (e) => {
    e.preventDefault()
    try {
      const res = await api('/keys', { method: 'POST', body: { name: e.target.name.value } })
      state.freshKey = res.key
      await renderKeys()
      document.getElementById('newkey').innerHTML = `<div class="newkey">
        <div><strong>${esc(res.name)}</strong> <span class="muted">— copy it now; it won't be shown again. The snippets below include it.</span></div>
        <div class="copybox"><code>${esc(res.key)}</code><button class="btn small primary">Copy key</button></div></div>`
      document.querySelector('#newkey button').onclick = () => copy(res.key, 'Key copied')
    } catch (err) {
      toast(err.message, true)
    }
  }
  $app.querySelectorAll('[data-revoke]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (!(await confirmModal('Revoke this key?', 'Any agent using it stops working immediately. Items it added stay.', 'Revoke'))) return
        await api(`/keys/${b.dataset.revoke}`, { method: 'DELETE' })
        toast('Key revoked')
        renderKeys()
      }),
  )
  $app.querySelector('[data-rename]').onsubmit = async (e) => {
    e.preventDefault()
    try {
      const { user } = await api('/me', { method: 'PATCH', body: { name: e.target.name.value } })
      state.user = user
      paintMe()
      toast('Saved')
    } catch (err) {
      toast(err.message, true)
    }
  }
}

// ---------- boot ----------

function paintMe() {
  const me = document.getElementById('me-button')
  me.textContent = initials(state.user.name)
  me.style.background = colorFor(state.user.id)
  me.style.color = '#111'
  me.title = `${state.user.name} (${state.user.email})`
  me.onclick = () => (location.hash = '#/keys')
}

async function boot() {
  try {
    const cfg = await api('/config')
    state.user = cfg.user
    state.apiUrl = cfg.apiUrl.replace(/\/$/, '')
  } catch (err) {
    $app.innerHTML = `<div class="empty"><h1 class="display">Can't load.</h1><p>${esc(err.message)}</p>
      ${err.signedOut ? '<p><a class="btn primary" href="/logout">Sign in again</a></p>' : ''}</div>`
    return
  }
  paintMe()
  window.addEventListener('hashchange', render)
  render()
}

boot()
