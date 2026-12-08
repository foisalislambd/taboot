/**
 * Race `work` against a deadline.
 *
 * If the deadline wins, `work` is still running. When it later succeeds,
 * `onLate` runs so the caller can dispose a guest that would otherwise
 * be orphaned (a timed-out boot used to leave the VM up while the server
 * booted a second one). A late failure is ignored.
 */
export async function abandonAfterTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  what: string,
  onLate?: (value: T) => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(`${what} did not finish within ${timeoutMs}ms (TABOOT_BOOT_TIMEOUT_MS)`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    if (timedOut) {
      void work.then(
        (value) => onLate?.(value),
        () => undefined,
      );
    }
  }
}
