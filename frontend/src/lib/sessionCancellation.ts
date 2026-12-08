const storageKey = (sessionId: string) => `printsafe_cancel_${sessionId.toLowerCase()}`;

export function captureCancellationGrant() {
  const sessionId = /^\/session\/([0-9a-f-]{36})\/?$/i.exec(window.location.pathname)?.[1];
  const grant = /^#cancel=([0-9a-f]{64})$/.exec(window.location.hash)?.[1];
  if (!sessionId || !grant) return;

  try {
    sessionStorage.setItem(storageKey(sessionId), grant);
  } catch {
    // Browsers that disable session storage leave cancellation to an operator.
  } finally {
    const { pathname, search } = window.location;
    window.history.replaceState(window.history.state, "", pathname + search);
  }
}

export function readCancellationGrant(sessionId: string) {
  try {
    return sessionStorage.getItem(storageKey(sessionId));
  } catch {
    return null;
  }
}

export function clearCancellationGrant(sessionId: string) {
  try {
    sessionStorage.removeItem(storageKey(sessionId));
  } catch {
    // The session is already closed even if the storage operation failed.
  }
}
