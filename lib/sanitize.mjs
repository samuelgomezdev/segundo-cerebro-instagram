// Tudo que vem do Instagram é tratado como dado não confiável.
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v) => (Number.isFinite(v) ? v : null);

export function isMediaUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && /(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(u.hostname);
  } catch { return false; }
}
const media = (v) => (isMediaUrl(v) ? v : null);

export function cleanItem(raw) {
  if (!raw || !/^[\w-]{5,40}$/.test(raw.code ?? '')) return null;
  const loc = raw.location;
  return {
    code: raw.code,
    mediaType: num(raw.mediaType),
    caption: str(raw.caption, 5000),
    username: str(raw.username, 60),
    fullName: str(raw.fullName, 120),
    duration: num(raw.duration),
    takenAt: num(raw.takenAt),
    location: loc?.name ? { name: str(loc.name, 150), city: str(loc.city, 100), lat: num(loc.lat), lng: num(loc.lng) } : null,
    thumb: media(raw.thumb),
    video: media(raw.video),
    subtitles: media(raw.subtitles),
    // Fotos do post. Ausente quando a extensão é antiga; o app então pede uma leitura completa.
    ...(Array.isArray(raw.images) && { images: raw.images.filter(isMediaUrl).slice(0, 20) }),
    collections: (Array.isArray(raw.collections) ? raw.collections : []).map((c) => str(String(c), 40)).slice(0, 30),
  };
}

export function cleanCollections(list) {
  return (Array.isArray(list) ? list : [])
    .filter((c) => /^\d{1,30}$/.test(c?.id ?? '') && str(c.name, 100).trim())
    .slice(0, 500)
    .map((c) => ({ id: c.id, name: str(c.name, 100).trim() }));
}
