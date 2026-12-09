/** Shared ceilings for GitHub, folder, and zip import. node_modules is never included. */
export const MAX_IMPORT_FILES = 400;
export const MAX_IMPORT_FILE_BYTES = 512_000;
export const MAX_IMPORT_TOTAL_BYTES = 4_000_000;
export const MAX_ZIP_BYTES = 12_000_000;

export const IMPORT_LIMIT_NOTE =
  "Limits: 400 files, 512 KB each, about 4 MB total. node_modules, .git, dist, and .next are skipped. " +
  "GitHub's unauthenticated API allows about 60 requests an hour, so a larger tree needs a token. " +
  "The token stays in this form and is sent only to api.github.com.";
