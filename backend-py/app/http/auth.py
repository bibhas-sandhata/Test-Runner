"""API authentication.

AUTH_MODE:
  none   -- no auth (local development only)
  oidc   -- `Authorization: Bearer <JWT>` verified against the OIDC issuer's JWKS (signature,
            issuer, audience, expiry). For SPAs/CLIs that obtain tokens from the corporate IdP.
  proxy  -- trust the user header set by an authenticating reverse proxy in front of BOTH the UI
            and the API (oauth2-proxy, an ALB with OIDC auth, ...). Only safe when the API is
            reachable solely through that proxy (internal load balancer, network policy).

In every mode, service callers (CI) may send `X-API-Key: <key>` with a key from API_KEYS
("name:key,name2:key2"). /healthz is always open.
"""

from __future__ import annotations

import hmac
import logging
from typing import Any

import httpx
import jwt
from fastapi import Request

from ..config import AuthConfig
from ..services.runs import HttpError

log = logging.getLogger(__name__)
OPEN_PATHS = {"/healthz"}


class Authenticator:
    def __init__(self, cfg: AuthConfig):
        self.cfg = cfg
        self._jwks: jwt.PyJWKClient | None = None
        if cfg.mode == "oidc" and not cfg.oidc_issuer:
            raise RuntimeError("AUTH_MODE=oidc requires AUTH_OIDC_ISSUER (and AUTH_OIDC_AUDIENCE)")

    def _jwks_client(self) -> jwt.PyJWKClient:
        if self._jwks is None:
            url = self.cfg.oidc_jwks_url
            if not url:
                discovery = httpx.get(f"{self.cfg.oidc_issuer}/.well-known/openid-configuration", timeout=10).json()
                url = discovery["jwks_uri"]
            self._jwks = jwt.PyJWKClient(url, cache_keys=True, lifespan=3600)
        return self._jwks

    def _api_key_user(self, request: Request) -> str | None:
        key = request.headers.get("x-api-key")
        if not key:
            return None
        for known, name in self.cfg.api_keys.items():
            if hmac.compare_digest(known, key):
                return f"service:{name}"
        raise HttpError(401, "invalid API key")

    def _verify_jwt(self, token: str) -> dict[str, Any]:
        try:
            signing_key = self._jwks_client().get_signing_key_from_jwt(token)
            return jwt.decode(
                token,
                signing_key.key,
                algorithms=["RS256", "RS384", "RS512", "ES256", "ES384", "PS256"],
                audience=self.cfg.oidc_audience or None,
                issuer=self.cfg.oidc_issuer,
                options={"verify_aud": bool(self.cfg.oidc_audience), "require": ["exp", "iss"]},
                leeway=30,
            )
        except jwt.PyJWTError as err:
            raise HttpError(401, f"invalid token: {err}") from None

    def authenticate(self, request: Request) -> str | None:
        """Returns the caller's identity (None in mode 'none'); raises HttpError(401)."""
        if request.url.path in OPEN_PATHS or request.method == "OPTIONS":
            return None
        service = self._api_key_user(request)
        if service:
            return service
        mode = self.cfg.mode
        if mode == "none":
            return None
        if mode == "proxy":
            user = request.headers.get(self.cfg.proxy_user_header)
            if not user:
                raise HttpError(401, "not authenticated")
            return user
        auth = request.headers.get("authorization", "")
        if not auth.lower().startswith("bearer "):
            raise HttpError(401, "not authenticated")
        claims = self._verify_jwt(auth[7:].strip())
        return str(claims.get("email") or claims.get("preferred_username") or claims.get("sub"))
