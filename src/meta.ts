// Turns a URL into a title, thumbnail, embed and a guessed type, using oEmbed
// where a site offers it without a key, and OpenGraph tags otherwise.

// The format of a saved item. A trend is a separate flag on the item, since a
// trend can be any format.
export type ItemType = 'long-form' | 'short-form' | 'photo' | 'graphic' | 'post' | 'other'
export const ITEM_TYPES: readonly ItemType[] = ['long-form', 'short-form', 'photo', 'graphic', 'post', 'other']
export const VIDEO_TYPES: readonly ItemType[] = ['long-form', 'short-form']

export interface Meta {
  url: string
  title: string
  description: string
  image: string | null
  site: string
  author: string
  embed: string | null
  type: ItemType
  width: number | null
  height: number | null
}

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
// Meta's own crawler UA: Instagram, Facebook and Threads return OpenGraph tags to it.
const FACEBOOK_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)'

const VIDEO_HOSTS = ['youtube.com', 'youtu.be', 'vimeo.com', 'tiktok.com', 'loom.com', 'twitch.tv', 'dailymotion.com', 'wistia.com', 'streamable.com', 'frame.io']
const PHOTO_HOSTS = ['flickr.com', 'unsplash.com', '500px.com', 'vsco.co', 'glass.photo', 'pexels.com', 'cosmos.so', 'are.na', 'pinterest.com', 'pin.it']
const GRAPHIC_HOSTS = ['behance.net', 'dribbble.com', 'figma.com', 'savee.it', 'fontsinuse.com', 'typewolf.com', 'awwwards.com', 'siteinspire.com', 'land-book.com', 'godly.website', 'mobbin.com']

const SITE_NAMES: Record<string, string> = {
  'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'vimeo.com': 'Vimeo', 'tiktok.com': 'TikTok',
  'instagram.com': 'Instagram', 'pinterest.com': 'Pinterest', 'pin.it': 'Pinterest', 'behance.net': 'Behance',
  'dribbble.com': 'Dribbble', 'flickr.com': 'Flickr', 'unsplash.com': 'Unsplash', 'x.com': 'X', 'twitter.com': 'X',
  'threads.net': 'Threads', 'are.na': 'Are.na', 'cosmos.so': 'Cosmos', 'savee.it': 'Savee', 'figma.com': 'Figma',
}

const hostOf = (url: URL) => url.hostname.replace(/^(www|m|mobile)\./, '')
const onHost = (host: string, list: string[]) => list.some((h) => host === h || host.endsWith('.' + h))
const siteName = (host: string) =>
  Object.entries(SITE_NAMES).find(([h]) => host === h || host.endsWith('.' + h))?.[1] ?? host

export function normalizeUrl(input: string): URL | null {
  let raw = input.trim()
  if (!raw) return null
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = 'https://' + raw
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (!url.hostname.includes('.')) return null
    // Tracking parameters only make duplicates.
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|igsh|igshid|si$|mc_|ref_src)/i.test(key)) url.searchParams.delete(key)
    }
    return url
  } catch {
    return null
  }
}

function youtubeId(url: URL): string | null {
  const host = hostOf(url)
  if (host === 'youtu.be') return url.pathname.slice(1).split('/')[0] || null
  if (!onHost(host, ['youtube.com', 'youtube-nocookie.com'])) return null
  if (url.pathname === '/watch') return url.searchParams.get('v')
  const m = url.pathname.match(/^\/(shorts|embed|live|v)\/([\w-]{6,})/)
  return m ? m[2] : null
}

function embedFor(url: URL): string | null {
  const host = hostOf(url)
  const yt = youtubeId(url)
  if (yt) return `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0`
  if (host === 'vimeo.com') {
    const m = url.pathname.match(/\/(\d{5,})(?:\/(\w+))?/)
    if (m) return `https://player.vimeo.com/video/${m[1]}?autoplay=1${m[2] && /^[0-9a-f]+$/.test(m[2]) ? `&h=${m[2]}` : ''}`
  }
  if (host === 'tiktok.com') {
    const m = url.pathname.match(/\/video\/(\d+)/)
    if (m) return `https://www.tiktok.com/player/v1/${m[1]}?autoplay=1&description=1`
  }
  if (host === 'loom.com') {
    const m = url.pathname.match(/\/share\/([0-9a-f]+)/)
    if (m) return `https://www.loom.com/embed/${m[1]}?autoplay=1`
  }
  if (host === 'behance.net') {
    const m = url.pathname.match(/^\/gallery\/(\d+)/)
    if (m) return `https://www.behance.net/embed/project/${m[1]}?ilo0=1`
  }
  if (host === 'instagram.com') {
    const m = url.pathname.match(/^\/(?:[\w.]+\/)?(p|reel|reels|tv)\/([\w-]+)/)
    if (m) return `https://www.instagram.com/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}/embed`
  }
  return null
}

const POST_HOSTS = ['x.com', 'twitter.com', 'threads.net', 'bsky.app', 'linkedin.com', 'facebook.com', 'reddit.com', 'tumblr.com', 'mastodon.social']
const SHORT_HOSTS = ['tiktok.com', 'vm.tiktok.com']

export function guessType(
  url: URL,
  og: { type?: string; contentType?: string; hasVideo?: boolean; width?: number | null; height?: number | null },
): ItemType {
  const host = hostOf(url)
  const path = url.pathname
  const vertical = !!(og.width && og.height && og.height > og.width)
  if (og.contentType?.startsWith('image/')) return 'photo'
  if (og.contentType?.startsWith('video/')) return vertical ? 'short-form' : 'long-form'
  if (onHost(host, SHORT_HOSTS)) return 'short-form'
  if (onHost(host, ['youtube.com', 'youtu.be']) && path.startsWith('/shorts/')) return 'short-form'
  if (host === 'instagram.com') return /\/(reel|reels)\//.test(path) ? 'short-form' : /\/tv\//.test(path) ? 'long-form' : 'post'
  if (host === 'facebook.com' && /\/reel\//.test(path)) return 'short-form'
  if (onHost(host, VIDEO_HOSTS)) return vertical ? 'short-form' : 'long-form'
  if (onHost(host, GRAPHIC_HOSTS)) return 'graphic'
  if (onHost(host, PHOTO_HOSTS)) return 'photo'
  if (onHost(host, POST_HOSTS)) return 'post'
  if (og.type?.startsWith('video') || og.hasVideo) return vertical ? 'short-form' : 'long-form'
  if (/\.(jpe?g|png|webp|avif|gif|heic|tiff?)$/i.test(path)) return 'photo'
  if (/\.(svg|ai|psd|pdf)$/i.test(path)) return 'graphic'
  if (/\.(mp4|mov|webm|m4v)$/i.test(path)) return 'long-form'
  return 'other'
}

async function timedFetch(url: string, init: RequestInit & { ms?: number } = {}): Promise<Response | null> {
  try {
    return await fetch(url, { redirect: 'follow', ...init, signal: AbortSignal.timeout(init.ms ?? 7000) })
  } catch {
    return null
  }
}

interface OEmbed {
  title?: string
  author_name?: string
  provider_name?: string
  thumbnail_url?: string
  thumbnail_width?: number
  thumbnail_height?: number
  width?: number
  height?: number
}

function oembedEndpoint(url: URL): string | null {
  const host = hostOf(url)
  const u = encodeURIComponent(url.toString())
  if (youtubeId(url)) return `https://www.youtube.com/oembed?format=json&url=${u}`
  if (host === 'vimeo.com') return `https://vimeo.com/api/oembed.json?width=1280&url=${u}`
  if (host === 'tiktok.com') return `https://www.tiktok.com/oembed?url=${u}`
  if (host === 'flickr.com' || host === 'flic.kr') return `https://www.flickr.com/services/oembed/?format=json&maxwidth=1600&url=${u}`
  if (host === 'loom.com') return `https://www.loom.com/v1/oembed?url=${u}`
  if (host === 'behance.net' && /^\/gallery\/\d+/.test(url.pathname)) return `https://www.behance.net/services/oembed?url=${u}`
  return null
}

interface PageTags {
  meta: Record<string, string>
  title: string
  canonicalImage: string | null
}

async function readPage(res: Response): Promise<PageTags> {
  const tags: PageTags = { meta: {}, title: '', canonicalImage: null }
  let inTitle = false
  const rewriter = new HTMLRewriter()
    .on('meta', {
      element(el) {
        const key = (el.getAttribute('property') ?? el.getAttribute('name') ?? el.getAttribute('itemprop'))?.toLowerCase()
        const content = el.getAttribute('content')
        if (key && content && !(key in tags.meta)) tags.meta[key] = content
      },
    })
    .on('title', {
      element(el) {
        inTitle = true
        el.onEndTag(() => { inTitle = false })
      },
      text(t) {
        if (inTitle && tags.title.length < 300) tags.title += t.text
      },
    })
    .on('link[rel="image_src"]', {
      element(el) {
        tags.canonicalImage ??= el.getAttribute('href')
      },
    })
  // Only the first 1.5 MB matters: the tags live in <head>.
  const limited = res.body?.pipeThrough(limitStream(1_500_000))
  await rewriter.transform(new Response(limited, { headers: res.headers })).arrayBuffer().catch(() => undefined)
  return tags
}

function limitStream(max: number): TransformStream<Uint8Array, Uint8Array> {
  let seen = 0
  return new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength
      if (seen > max) return controller.terminate()
      controller.enqueue(chunk)
    },
  })
}

const decodeEntities = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|#39);/gi, (m, e: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    if (e.toLowerCase() in named) return named[e.toLowerCase()]
    const code = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return Number.isFinite(code) ? String.fromCodePoint(code) : m
  })
const clean = (s: string | undefined, max = 500) => decodeEntities((s ?? '').replace(/\s+/g, ' ').trim()).slice(0, max)

function absolute(href: string | null | undefined, base: string): string | null {
  if (!href) return null
  try {
    const u = new URL(decodeEntities(href), base)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}

const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : parseInt(String(v ?? ''), 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

export async function fetchMeta(input: URL): Promise<Meta> {
  const url = input.toString()
  const host = hostOf(input)
  const meta: Meta = {
    url,
    title: '',
    description: '',
    image: null,
    site: siteName(host),
    author: '',
    embed: embedFor(input),
    type: 'other',
    width: null,
    height: null,
  }

  const endpoint = oembedEndpoint(input)
  const [oembedRes, pageRes] = await Promise.all([
    endpoint ? timedFetch(endpoint, { headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA } }) : null,
    // YouTube's page adds nothing over oEmbed; TikTok's is client-rendered
    // with no tags. Skip both.
    youtubeId(input) || host === 'tiktok.com'
      ? null
      : timedFetch(url, {
          headers: {
            'User-Agent': onHost(host, ['instagram.com', 'facebook.com', 'threads.net']) ? FACEBOOK_UA : BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        }),
  ])

  let og: PageTags | null = null
  let contentType = ''
  if (pageRes?.ok) {
    contentType = pageRes.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
    if (contentType.startsWith('image/')) {
      meta.image = pageRes.url || url
      meta.title = decodeURIComponent(input.pathname.split('/').pop() ?? '').replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ')
      await pageRes.body?.cancel()
    } else if (contentType.includes('html')) {
      og = await readPage(pageRes)
    } else {
      await pageRes.body?.cancel()
    }
  }

  if (og) {
    const m = og.meta
    meta.title = clean(m['og:title'] ?? m['twitter:title'] ?? og.title, 300)
    meta.description = clean(m['og:description'] ?? m['twitter:description'] ?? m['description'], 600)
    const base = pageRes?.url || url
    meta.image = absolute(m['og:image:secure_url'] ?? m['og:image'] ?? m['og:image:url'] ?? m['twitter:image'] ?? m['twitter:image:src'] ?? og.canonicalImage ?? m['image'] ?? m['thumbnailurl'], base)
    meta.width = num(m['og:image:width'])
    meta.height = num(m['og:image:height'])
    if (m['og:site_name']) meta.site = clean(m['og:site_name'], 80)
    meta.author = clean(m['author'] ?? m['article:author'] ?? m['twitter:creator'], 120)
  }

  if (oembedRes?.ok) {
    const o = (await oembedRes.json().catch(() => null)) as OEmbed | null
    if (o) {
      if (o.title) meta.title = clean(o.title, 300)
      if (o.author_name) meta.author = clean(o.author_name, 120)
      if (o.thumbnail_url) {
        meta.image = o.thumbnail_url
        meta.width = num(o.thumbnail_width)
        meta.height = num(o.thumbnail_height)
      }
    }
  }

  // Behance blocks page fetches, but its embed page lists the cover image.
  const behance = host === 'behance.net' ? input.pathname.match(/^\/gallery\/(\d+)/) : null
  if (behance && !meta.image) {
    const res = await timedFetch(`https://www.behance.net/embed/project/${behance[1]}`, { headers: { 'User-Agent': BROWSER_UA } })
    const html = res?.ok ? await res.text() : ''
    const cover = html.match(/https:\/\/mir-s3-cdn-cf\.behance\.net\/projects\/max_808[^\s"']*/) ?? html.match(/https:\/\/mir-s3-cdn-cf\.behance\.net\/projects\/404[^\s"']*/)
    if (cover) meta.image = cover[0]
  }

  const yt = youtubeId(input)
  if (yt) {
    // The oEmbed thumbnail is letterboxed 4:3; maxresdefault is clean 16:9
    // (fetchImage falls back to hqdefault for old videos without one).
    if (input.pathname.startsWith('/shorts/')) {
      meta.image = `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`
      meta.width = 9
      meta.height = 16
    } else {
      meta.image = `https://i.ytimg.com/vi/${yt}/maxresdefault.jpg`
      meta.width = 1280
      meta.height = 720
    }
  }

  // Instagram titles look like 'Name on Instagram: "caption…"'.
  if (host === 'instagram.com' && meta.title) {
    const m = meta.title.match(/^(.*?) on Instagram: ["“](.*)["”]?$/s)
    if (m) {
      meta.author ||= m[1]
      meta.title = m[2].replace(/["”]$/, '').slice(0, 200)
    }
  }

  meta.type = guessType(input, {
    type: og?.meta['og:type'],
    contentType,
    hasVideo: !!(og?.meta['og:video'] || og?.meta['og:video:url'] || og?.meta['twitter:player']),
    width: meta.width,
    height: meta.height,
  })
  if (!meta.title || /^(tiktok - make your day|instagram|pinterest|dribbble|behance)$/i.test(meta.title)) meta.title = fallbackTitle(input, meta.site)
  return meta
}

// A readable title from the URL alone, for pages we cannot read.
function fallbackTitle(url: URL, site: string): string {
  const segments = decodeURIComponent(url.pathname).split('/').filter(Boolean)
  const handle = segments.find((s) => s.startsWith('@'))
  if (handle) return `${handle} on ${site}`
  const words = [...segments]
    .reverse()
    .find((s) => /[a-z]{3,}/i.test(s) && !/^(p|reel|reels|shots|gallery|pin|photos|video|watch)$/i.test(s))
  if (!words) return site
  const title = words.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/^\d+-/, '').replace(/[-_+]+/g, ' ').trim()
  return title ? `${title[0].toUpperCase()}${title.slice(1)} · ${site}` : site
}

// Fetches a thumbnail so it can be cached in R2; remote ones (Instagram,
// TikTok) expire after a few days.
export async function fetchImage(src: string): Promise<{ body: ArrayBuffer; type: string } | null> {
  const got = await fetchImageOnce(src)
  if (got || !src.includes('/maxresdefault.jpg')) return got
  return fetchImageOnce(src.replace('/maxresdefault.jpg', '/hqdefault.jpg'))
}

async function fetchImageOnce(src: string): Promise<{ body: ArrayBuffer; type: string } | null> {
  const res = await timedFetch(src, { headers: { 'User-Agent': BROWSER_UA, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' }, ms: 8000 })
  if (!res?.ok) return null
  const type = res.headers.get('content-type')?.split(';')[0].trim() ?? ''
  if (!type.startsWith('image/') || type === 'image/svg+xml') {
    await res.body?.cancel()
    return null
  }
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > 10_000_000) {
    await res.body?.cancel()
    return null
  }
  const body = await res.arrayBuffer().catch(() => null)
  if (!body || body.byteLength > 10_000_000 || body.byteLength < 200) return null
  return { body, type }
}
