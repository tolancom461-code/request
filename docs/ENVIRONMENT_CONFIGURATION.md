# Environment Configuration

| Variable / service | Boundary | Validation |
|---|---|---|
| `DATABASE_URL` | Server only | TiDB MySQL-compatible URL normalized for strict TLS by backend configuration. |
| `SESSION_SECRET` | Server only | Required high-entropy secret; not exposed to client. |
| Redis | Server only | Readiness check and Redis session round-trip test. |
| S3-compatible storage configuration | Server only | Configuration abstraction and input validation; no Phase 2A object transaction required. |
| `PUBLIC_APP_ORIGIN` | API configuration | Exact origin for credentialed CORS and CSRF checks on writes, including logout. |

### Railway domain changes

For the combined web and API service, set this [Railway variable reference](https://docs.railway.com/variables#referencing-variables-in-the-same-service) on the service itself.

```dotenv
PUBLIC_APP_ORIGIN=https://${{RAILWAY_PUBLIC_DOMAIN}}
```

Keep the reference when renaming the public domain. The app reads the resolved URL at process startup. If Railway changes routing without replacing the running deployment, redeploy the same version to refresh its environment. Use the primary public domain. Additional aliases do not automatically become trusted origins.

Verify that the resolved value matches the HTTPS origin without a path, fragment or trailing slash. Sign out on that domain and reload. The sign-in screen should remain visible. A successful login or health check alone does not exercise the CSRF check.

No database, Redis, S3, or session secret is bundled into the Vite client. The TiDB database is the approved production target. The temporary local Redis service is used for development acceptance tests; external S3 transaction testing is outside Phase 2A.
