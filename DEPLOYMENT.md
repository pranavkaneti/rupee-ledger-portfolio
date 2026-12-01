# Deploy Rupee Ledger on Railway

The website will be public. Its GitHub repository can stay private. The public service creates a separate, empty SQLite database in its own Railway volume.

## Service setup

1. Use a private GitHub repository containing the source files, npm lockfile, and Railway configuration.
2. Create one Railway service and attach a persistent volume at `/data`. Use one replica because SQLite is stored on that volume.
3. Set Railway service variables `NODE_ENV=production` and `PORT=3000`. Generate a Railway domain targeting port 3000. The app uses Railway’s `RAILWAY_PUBLIC_DOMAIN` and `RAILWAY_VOLUME_MOUNT_PATH` automatically. For a custom domain, set `PUBLIC_ORIGIN` to its exact HTTPS origin.
4. Connect the service to the repository’s default branch. `railway.json` selects Railpack, runs `npm start`, and uses `/healthz` to check the process during deploys. Grant Railway’s GitHub app access to this repository only.
5. Verify the HTTPS homepage and health check. Register two synthetic test accounts, confirm their balances and transactions are separate, and check a test record after redeploying with the same volume. Remove synthetic records when the check is complete.

The app refuses to boot in production without a valid HTTPS origin and an existing volume. Authenticated responses use `Cache-Control: no-store`. Session cookies are host-only, secure, HTTP-only, and SameSite Strict. Sign-in attempts and concurrent password hashing are limited. No application secret is required for sessions because the app generates random, revocable tokens and stores their hashes in SQLite.

## Source and data handling

Keep `data/`, local databases and their journal files, local tooling, dependency folders, environment files, private keys, and logs out of both Git and deployment uploads. `.gitignore` and `.railwayignore` cover these. Only `public/` and the installed Chart.js browser asset are served as static files. The volume is internal to the service and should have no public TCP proxy.

Railway Free has a small usage allowance and may pause the app if that allowance runs out. Confirm your plan and backup options before relying on the service for important data. Keep regular platform volume backups where supported and verify that they can be restored. A volume preserves data across deployments. A separate backup protects against loss of the volume itself.

- [Railway Free plan](https://docs.railway.com/pricing/free-plan)
- [Railway volumes](https://docs.railway.com/volumes)
- [Railway public domains and HTTPS](https://docs.railway.com/networking/public-networking)
- [GitHub source and autodeploys](https://docs.railway.com/deployments/github-autodeploys)
