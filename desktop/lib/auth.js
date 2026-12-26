"use strict";
// Desktop session only. Login itself is direct Firebase in the app window;
// no postman, no PKCE code exchange anywhere.

async function refresh(apiKey, refreshToken) {
  const j = await post(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`, { grant_type: "refresh_token", refresh_token: refreshToken }, false);
  return { idToken: j.id_token, refreshToken: j.refresh_token || refreshToken, expiresAt: Date.now() + Number(j.expires_in || 3600) * 1000 };
}

/** Keeps a fresh ID token; the refresh token is saved by the caller (encrypted). */
class Session {
  constructor(apiKey, save) { this.apiKey = apiKey; this.save = save; this.t = null; }
  get signedIn() { return Boolean(this.t && this.t.refreshToken); }
  set(t) { this.t = t; this.save(t.refreshToken); }
  restore(refreshToken) { this.t = { idToken: "", refreshToken, expiresAt: 0 }; }
  clear() { this.t = null; this.save(null); }
  async idToken() {
    if (!this.t) throw new Error("Not signed in.");
    if (this.t.expiresAt - Date.now() < 5 * 60_000) { this.t = await refresh(this.apiKey, this.t.refreshToken); this.save(this.t.refreshToken); }
    return this.t.idToken;
  }
}

module.exports = { refresh, Session };