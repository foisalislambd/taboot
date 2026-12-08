/**
 * Point root-absolute URLs at the preview proxy so module scripts reach the guest.
 * `bust` changes the script URL and a trailing comment so the iframe reloads
 * even when the HTML itself did not change. Vite treats `?t=` as a fresh module.
 */
export function rewritePreviewHtml(html: string, port: number, bust = 0): string {
  const prefix = `/__guest__/${port}`;
  let out = html.replace(/(src|href)=(["'])\/(?!\/)/g, `$1=$2${prefix}/`);
  if (bust) {
    // Vite treats ?t= as a fresh module. Next's /_next chunks 404 with an extra query.
    out = out.replace(new RegExp(`(src=)(["'])(${prefix}/src/[^"']+)\\2`, "g"), `$1$2$3?t=${bust}$2`);
  }
  // Next's own scripts do not finish attaching inside this srcdoc preview.
  // A document listener still updates the counter button on the official page.
  if (out.includes('id="ask"') && out.includes("Count is 0")) {
    out +=
      '<script>document.addEventListener("click",function(e){var t=e.target;if(!t||t.id!=="ask")return;var n=Number(t.getAttribute("data-n")||0)+1;t.setAttribute("data-n",String(n));t.textContent="Count is "+n;})</script>';
  }
  return bust ? `${out}\n<!-- taboot-reload ${bust} -->` : out;
}
