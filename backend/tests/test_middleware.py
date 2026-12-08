"""Security check S7: the team's request-limits middleware, copied unchanged into the stand-in app.

Checks that big requests are refused with 413 before reaching any route, that every response
carries the team's protective headers, and that the CORS and size settings use the team's names
and rules (CODEMAFIA_CORS_ORIGINS, CODEMAFIA_MAX_BODY_BYTES).
"""


import pytest
from fastapi.testclient import TestClient

from backend.app import main
from backend.app.main import create_app

TEAM_HEADERS = {"cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"}


@pytest.fixture
def client(engine):
    with TestClient(create_app(engine)) as c:
        yield c


def test_every_response_carries_the_teams_protective_headers(client):
    for response in (client.get("/health"), client.get("/api/sessions/ABC234/challenges")):
        for name, value in TEAM_HEADERS.items():
            assert response.headers[name] == value


def test_a_request_body_over_the_limit_is_refused_with_413_and_never_reaches_the_route(client):
    huge = {"challenge_id": "x", "answer": "A" * 20_000}  # > 16 KB default
    response = client.post("/api/sessions/ABC234/answers", json=huge, headers={"Authorization": "Bearer t"})
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "REQUEST_TOO_LARGE"
    # A normal-sized request still reaches the route (it fails later, for an unknown room).
    small = client.post("/api/sessions/ABC234/answers", json={"challenge_id": "x", "answer": "A"},
                        headers={"Authorization": "Bearer t"})
    assert small.status_code != 413


def test_the_size_limit_and_origins_use_the_teams_settings_and_rules(monkeypatch):
    monkeypatch.delenv("CODEMAFIA_MAX_BODY_BYTES", raising=False)
    monkeypatch.delenv("CODEMAFIA_CORS_ORIGINS", raising=False)
    assert main.max_body_bytes() == 16384
    assert "http://localhost:5173" in main.frontend_origins()
    assert "http://localhost:4173" in main.frontend_origins()  # npm run preview (S2)

    monkeypatch.setenv("CODEMAFIA_CORS_ORIGINS", "http://127.0.0.1:15173")
    assert main.frontend_origins() == ["http://127.0.0.1:15173"]
    monkeypatch.setenv("CODEMAFIA_CORS_ORIGINS", "*")
    with pytest.raises(ValueError):
        main.frontend_origins()
    for bad in ("100", "2000000"):
        monkeypatch.setenv("CODEMAFIA_MAX_BODY_BYTES", bad)
        with pytest.raises(ValueError):
            main.max_body_bytes()


def test_cors_allows_the_configured_frontend_only(client):
    allowed = client.options("/health", headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET"})
    assert allowed.headers.get("access-control-allow-origin") == "http://localhost:5173"
    other = client.options("/health", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in other.headers
