# @taboot/distro-alpine

The Alpine Linux guest image (`alpine.erofs`, ~4 MB) that Taboot boots,
published as an npm **asset package** so the web app can load it from an
npm CDN:

```
https://cdn.jsdelivr.net/npm/@taboot/distro-alpine@0.1.2/alpine.erofs
```

The web app uses this URL only as a fallback, and only by buffering
the file into a blob: jsDelivr does not honor HTTP Range, which the
kernel requires. Prefer serving `distros/alpine.erofs` from the same
origin (see `docs/HOSTING.md`). GitHub Release asset URLs are not a
browser source — they send no `Access-Control-Allow-Origin`.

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

## License

The wrapper in this package (this README and `check-image.mjs`) is
MIT, the same licence as the rest of Taboot (see the repository
`LICENSE` file). The `alpine.erofs` payload is a Linux userland built
by the unkernel project; the programs inside it keep their own
licences and are not relicensed by this package.
