# Publishing & releases

Taboot's whole release flow is driven by one file: **`VERSION.md`** at
the repo root. Its first line that is exactly a version (`X.Y.Z`,
optionally with a prerelease suffix like `1.2.3-rc.1`) is the current
version.

## The flow

```
 bump VERSION.md ──► push to main ──► .github/workflows/release.yml
                                        │
              highest version tag among GitHub Releases
              (non-version tags like distros-v1 are ignored)
                                        │
              scripts/check-release.mjs compares (semver)
                    ┌───────────────────┴───────────────────┐
              version <= latest                     version > latest
                    │                                     │
              log + skip (success)          sync version into root +
                                            apps/web + packages/kernel +
                                            packages/cli +
                                            packages/distro-alpine +
                                            packages/mcp +
                                            services/wisp package.json
                                            files AND package-lock.json,
                                            commit + push the sync
                                                  │
                                            npm ci, typecheck, test, build
                                                  │
                                            npm publish (Trusted Publishing)
                                            GitHub Packages publish
                                            (per-registry existence checks:
                                            already-published versions skip)
                                                  │
                                            tag vX.Y.Z + GitHub Release
                                            with generated notes
                                            assets: web app zip, npm tarballs
```

- **Same or lower version = no release.** The workflow finishes green
  and logs why.
- **Re-runs converge.** The GitHub Release is created *last*, so if a
  run fails during publishing, a re-run still decides "release", and
  the per-registry existence checks publish only what is missing. Once
  the release exists, the decision returns "skip".
- The semver comparison lives in `scripts/check-release.mjs` and is
  unit-tested (`node --test scripts/check-release.test.mjs`, also run
  in CI).

## What gets published where

| Package | npmjs.com | GitHub Packages |
|---|---|---|
| `@taboot/kernel` | `@taboot/kernel` | `@<owner>/kernel` |
| `@taboot/wisp` | `@taboot/wisp` | `@<owner>/wisp` |
| `@taboot/cli` | `@taboot/cli` | `@<owner>/cli` |
| `@taboot/distro-alpine` | `@taboot/distro-alpine` | `@<owner>/distro-alpine` |
| `@taboot/mcp` | `@taboot/mcp` | `@<owner>/mcp` |
| `@taboot/web` | — (private; it is the deployed site) | — |

Two release-time details: the CLI's tarball contains the built web app
(`packages/cli/app/`, copied from `apps/web/dist` by its build) but
**not** the distro image or the guest runtimes — the `taboot` server
downloads those once into its cache (or takes `--distro` / a local
`runtimes/` tree), so the tarball stays small and each file has one
canonical source. The distro package's tarball does contain
`alpine.erofs`, fetched into `packages/distro-alpine/` by
`scripts/fetch-distro.mjs` in the pack step — the image is never in
git.

GitHub Packages requires the package scope to match the repository
owner, so the GitHub Packages copies are published from temporary
copies with the name rewritten to `@<owner>/…` — including intra-repo
dependency names, so `@<owner>/mcp` depends on `@<owner>/kernel`,
not on the npmjs scope. The owner is read from
`${{ github.repository_owner }}` at run time and lowercased (npm
scopes are lowercase) — if the repo moves to an organization, the
scope follows automatically. Bin entries are kept on both registries:
`@<owner>/cli` still installs the `taboot` command. The npmjs scope
stays `@taboot` regardless.

Facts checked 2026-12-08: the unscoped npm name `taboot` is **taken**
(an unrelated Phish.net wrapper) — hence the `@taboot` scope
everywhere on npm. All five `@taboot/*` packages exist on npm:
0.1.0 was published manually (see the staged-publishing note above),
0.1.1 via this workflow's Trusted Publishing.

## One-time setup only the owner can do

CI cannot create npm scopes or trust relationships. Before the first
automated publish, William must:

1. **Own the `@taboot` scope on npmjs.com.** Create an npm
   organization named `taboot` (npmjs.com → Add Organization), or use a
   user account named `taboot`. The scope must exist and the publishing
   identity must have access to it.
2. **Configure Trusted Publishing for each package** (`@taboot/kernel`,
   `@taboot/wisp`, `@taboot/cli`, `@taboot/distro-alpine`, `@taboot/mcp`): on npmjs.com, open the package's Settings →
   Trusted Publisher → GitHub Actions, and enter:
   - Organization/user: the GitHub repo owner
   - Repository: `taboot`
   - Workflow filename: `release.yml`
   - Environment: *(leave empty)*

   A package must **exist** before a Trusted Publisher can be
   attached to it — npm offers no pre-registration for unpublished
   packages. So the **first** publish of each package is manual, from
   a logged-in machine (`npm publish --access public` in each package
   after `npm run build`; for `@taboot/distro-alpine`, first run
   `node scripts/fetch-distro.mjs --dir packages/distro-alpine`);
   then add the Trusted Publisher — every release after that is fully
   automated. (This is exactly how 0.1.0 shipped: npm's token policy
   blocks first publishes by automation tokens, so the maintainer
   published the tarballs by hand, added Trusted Publishers, and
   0.1.1 became the first fully automated release.)
   There is **no `NPM_TOKEN`** anywhere: the workflow uses OIDC
   (`id-token: write` in its permissions).

   One operational quirk, observed on the 0.1.1 release: an OIDC
   publish can sit in npm's **staged** state for several minutes
   (longer for the multi-MB tarballs). While staged, `npm view`
   404s and a re-run that tries to publish over it gets a 409 — wait
   for the staged publish to be promoted, then re-run; the workflow
   converges.
3. **GitHub Packages needs no setup.** The workflow's built-in
   `GITHUB_TOKEN` with `packages: write` does it.
4. **GitHub organization note:** the GitHub *user* name `taboot` is
   already taken by an unrelated account, so if Taboot gets a GitHub
   organization it will need a variant name (e.g. `taboot-dev`). That
   does not affect the npm `@taboot` scope — the two namespaces are
   independent, and the workflows derive every GitHub-side name from
   the repository context.

## Doing a release

1. Edit `VERSION.md`: set the version to the next release (e.g.
   `0.2.0`).
2. Push to `main`.
3. Watch the **Release** workflow. On success there is a `vX.Y.Z` tag,
   a GitHub Release with the web zip + tarballs, and new versions on
   npm and GitHub Packages.

To release the distro images (separate from app versions), see
`docs/HOSTING.md` and `scripts/fetch-distro.mjs --upload` (tag
`distros-v1`).
