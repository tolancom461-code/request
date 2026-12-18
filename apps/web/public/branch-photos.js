// Only synthetic image requests can read this cache. Never intercept API calls.
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || request.destination !== "image") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith("/_rom_photo/")) return;
  event.respondWith(caches.open("rom-branch-photos-v1")
    .then(cache => cache.match(request, { ignoreVary: true })).then(photo => photo || Response.error()));
});
