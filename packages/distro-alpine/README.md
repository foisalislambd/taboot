# @taboot/distro-alpine

The Alpine Linux guest image (`alpine.erofs`, ~4 MB) that Taboot boots,
published as an npm **asset package** so the web app can load it from an
npm CDN:

```
https://cdn.jsdelivr.net/npm/@taboot/distro-alpine@0.1.0/alpine.erofs
```

(Point the app at it with `VITE_DISTRO_URL` — see the repo's
`docs/HOSTING.md` for all three distro sources: self-hosted, GitHub
Release assets, npm CDN.)

Notes:

- The image binary is **not in git**. The release workflow fetches it
  into this folder (`scripts/fetch-distro.mjs --dir packages/distro-alpine`)
  immediately before `npm publish`.
- jsDelivr (and unpkg) will not serve individual files larger than
  ~20 MB. Alpine fits; the ~78 MB Debian image does not, which is why
  there is no `@taboot/distro-debian` — Debian stays on GitHub
  Releases / self-hosting.
- The image is the Alpine distribution as packaged by the unkernel
  project; the software inside it keeps its own licences (see the
  repo's THIRD-PARTY.md). This package's own wrapper content is MIT.
