"""SP-F Unit 4 — cross-port API contract conformance against the GENERATED router.

The generated-server lane (peer to the TS `api-contract-generated.test.ts`):
runs the REAL `router_generator` output for `Author` over HTTP via FastAPI
`TestClient`, with a minimal in-memory repo behind the generated consumer seam
(see `generated_router_app.py`). Drives the same 20 scenarios + the same
`expect.body.*` vocabulary as the hand-rolled reference lane
(`test_api_contract.py`, which is retained).

No Testcontainers — the generated router is the artifact, and its persistence
seam is filled in-memory. Real DB behavior stays owned by persistence-conformance.

Run on-demand:

    cd server/python
    uv run --extra dev pytest tests/integration/test_api_contract_generated.py -v
"""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import threading
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient

from metaobjects.codegen.generators.router_generator import SORT_DECLARED

from . import api_contract_assertions
from .generated_router_app import build_generated_app
from tests.proof import prove_scenario


def _find_corpus_root(start: Path | None = None) -> Path:
    cur = (start or Path.cwd()).resolve()
    while cur != cur.parent:
        candidate = cur / "fixtures" / "api-contract-conformance"
        if candidate.is_dir():
            return candidate
        cur = cur.parent
    raise RuntimeError(
        f"Could not find fixtures/api-contract-conformance from {Path.cwd().resolve()}"
    )


_CORPUS = _find_corpus_root()


def _load_scenarios(subdir: Path) -> list[tuple[str, dict[str, Any]]]:
    out: list[tuple[str, dict[str, Any]]] = []
    for path in sorted(subdir.glob("*.yaml")):
        raw = yaml.safe_load(path.read_text())
        out.append((raw["name"], raw))
    return out


def _load_seed_rows() -> list[dict[str, Any]]:
    parsed = json.loads((_CORPUS / "seed.json").read_text())
    rows = parsed.get("rows")
    if not isinstance(rows, list):
        raise RuntimeError("seed.json: missing 'rows' array")
    return rows


_SEED_ROWS = _load_seed_rows()
_SCENARIOS = _load_scenarios(_CORPUS / "scenarios")
_DECLARED_SORT_SCENARIOS = _load_scenarios(_CORPUS / "declared-sort" / "scenarios")

# Build the generated app + repo once; reset/seed the in-memory repo per scenario.
_APP, _REPO = build_generated_app(_CORPUS)
_CLIENT = TestClient(_APP)
_DECLARED_APP, _DECLARED_REPO = build_generated_app(_CORPUS, sort=SORT_DECLARED)
_DECLARED_CLIENT = TestClient(_DECLARED_APP)


@pytest.mark.parametrize(
    "scenario_name,scenario",
    _SCENARIOS,
    ids=[name for name, _ in _SCENARIOS],
)
def test_api_contract_generated_scenario(scenario_name: str, scenario: dict[str, Any]) -> None:
    """Run one api-contract scenario against the GENERATED router."""
    _REPO.reset()
    setup = scenario.get("setup") or {}
    if not setup.get("truncate"):
        _REPO.seed(_SEED_ROWS)
    for req in scenario.get("requests", []):
        _run_request(_CLIENT, scenario_name, req)
    prove_scenario(scenario_name, _CORPUS / "scenarios")


@pytest.mark.parametrize(
    "scenario_name,scenario",
    _DECLARED_SORT_SCENARIOS,
    ids=[name for name, _ in _DECLARED_SORT_SCENARIOS],
)
def test_api_contract_declared_sort_scenario(scenario_name: str, scenario: dict[str, Any]) -> None:
    """Run one declared-sort scenario against the GENERATED router with sort='declared'."""
    _DECLARED_REPO.reset()
    setup = scenario.get("setup") or {}
    if not setup.get("truncate"):
        _DECLARED_REPO.seed(_SEED_ROWS)
    for req in scenario.get("requests", []):
        _run_request(_DECLARED_CLIENT, scenario_name, req)
    prove_scenario(scenario_name, _CORPUS / "declared-sort" / "scenarios")


def _run_request(client: TestClient, scenario_name: str, req: dict[str, Any]) -> None:
    method = str(req["method"]).upper()
    path = str(req["path"])
    body = req.get("body")
    expect = req["expect"]
    expect_status = int(expect["status"])
    expect_body = expect.get("body")

    kwargs: dict[str, Any] = {}
    if body is not None:
        kwargs["json"] = body
    response = client.request(method, path, **kwargs)
    parsed = _parse_response_body(response.text)
    api_contract_assertions.assert_response(
        scenario_name=scenario_name,
        request_id=str(req.get("id", "?")),
        expect_status=expect_status,
        expect_body=expect_body,
        status=response.status_code,
        body=parsed,
    )


def _parse_response_body(text: str | None) -> Any:
    if text is None or text == "":
        return None
    try:
        return api_contract_assertions.parse_body(text)
    except json.JSONDecodeError:
        return text


def test_runtime_screen_against_live_generated_server() -> None:
    """Prove the browser runtime screens against Python's live generated Author server over HTTP."""
    bun = shutil.which("bun")
    if bun is None:
        if os.environ.get("MO_RUNTIME_SCREEN_EXPECT") == "1":
            pytest.fail("MO_RUNTIME_SCREEN_EXPECT=1 but `bun` is not on PATH")
        pytest.skip("`bun` not installed; set MO_RUNTIME_SCREEN_EXPECT=1 in CI")

    repo_root = _CORPUS.parent.parent
    script = repo_root / "examples" / "dynamic-grid" / "scripts" / "prove-runtime-screen.tsx"
    assert script.is_file(), f"missing browser proof script: {script}"

    _REPO.reset()
    _REPO.seed(_SEED_ROWS)

    class _BridgeHandler(BaseHTTPRequestHandler):
        def _forward(self) -> None:
            length = int(self.headers.get("Content-Length", "0") or "0")
            body = self.rfile.read(length) if length > 0 else None
            headers = {
                k: v for k, v in self.headers.items()
                if k.lower() not in ("host", "content-length", "connection")
            }
            resp = _CLIENT.request(self.command, self.path, content=body, headers=headers)
            self.send_response(resp.status_code)
            for k, v in resp.headers.items():
                if k.lower() not in ("content-length", "transfer-encoding", "connection"):
                    self.send_header(k, v)
            payload = resp.content
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self) -> None:
            self._forward()

        def do_POST(self) -> None:
            self._forward()

        def do_PATCH(self) -> None:
            self._forward()

        def do_PUT(self) -> None:
            self._forward()

        def do_DELETE(self) -> None:
            self._forward()

        def log_message(self, format: str, *args: Any) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), _BridgeHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        base_url = f"http://127.0.0.1:{port}/api"
        env = {**os.environ, "MO_LIVE_BASE_URL": base_url, "MO_LIVE_BACKEND": "python"}
        proc = subprocess.run(
            [bun, "run", str(script)],
            cwd=str(repo_root),
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        if proc.stdout:
            print(proc.stdout.strip())
        assert proc.returncode == 0, f"runtime screen proof failed:\nstdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
        assert "[runtime-screen] backend=python " in proc.stdout, f"missing proof summary line:\n{proc.stdout}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
