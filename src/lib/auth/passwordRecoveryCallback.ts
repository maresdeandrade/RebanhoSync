export interface PasswordRecoveryCallback {
  accessToken: string | null;
  refreshToken: string | null;
  type: string | null;
  errorCode: string | null;
}

let pendingCallback: PasswordRecoveryCallback | null = null;

/** Capture only Supabase Auth callback material and scrub it from browser history. */
export function capturePasswordRecoveryCallback(): void {
  if (typeof window === "undefined" || window.location.pathname !== "/reset-password") {
    return;
  }

  const query = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const read = (key: string) => query.get(key) ?? fragment.get(key);
  const accessToken = read("access_token");
  const refreshToken = read("refresh_token");
  const type = read("type");
  const errorCode = read("error_code") ?? read("error");
  const hasCallback = Boolean(
    accessToken ||
      refreshToken ||
      type === "recovery" ||
      errorCode ||
      read("error_description"),
  );

  if (!hasCallback) return;

  pendingCallback = {
    accessToken: accessToken && accessToken.length <= 8192 ? accessToken : null,
    refreshToken: refreshToken && refreshToken.length <= 8192 ? refreshToken : null,
    type: type && type.length <= 64 ? type : null,
    errorCode: errorCode && errorCode.length <= 128 ? errorCode : null,
  };

  window.history.replaceState(window.history.state, "", window.location.pathname);
}

export function consumePasswordRecoveryCallback(): PasswordRecoveryCallback | null {
  const callback = pendingCallback;
  pendingCallback = null;
  return callback;
}
