# PWA Cache Policy

Workbox precaches the application shell and static build assets. It uses prompt-style updates and does not cache arbitrary API responses. The application manages [scoped offline pages and supported writes](offline-workspaces-ar.md) separately.

[Photo storage](../apps/web/src/photo-library.ts) uses Cache Storage for image copies and IndexedDB for scoped inventories. The service worker serves synthetic local image paths. The client checks the local copy before fetching missing versions. Financial attachments are excluded. See the [role policy](ACCESS_AR.md) and [photo tests](../apps/web/src/photo-cache.dom.harness.tsx).
