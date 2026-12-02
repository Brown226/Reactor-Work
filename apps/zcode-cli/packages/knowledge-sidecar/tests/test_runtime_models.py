from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SIDECAR = Path(__file__).resolve().parents[1] / "sidecar"
sys.path.insert(0, str(SIDECAR))

from knowledge_sidecar import httpx as kb_httpx  # noqa: E402
from knowledge_sidecar.evoflow.config.app_config import reset_app_config_for_tests  # noqa: E402
from knowledge_sidecar.models import (  # noqa: E402
    ModelServiceClient,
    ModelServiceConfig,
    get_active_model_client,
    set_runtime_model_client,
)
from knowledge_sidecar.owned import owned_api  # noqa: E402


class RuntimeModelTests(unittest.TestCase):
    def setUp(self) -> None:
        self.saved = {
            key: os.environ.get(key)
            for key in (
                "ZCODE_KNOWLEDGE_MODEL_BASE_URL",
                "ZCODE_KNOWLEDGE_MODEL_API_KEY",
                "ZCODE_KNOWLEDGE_EMBEDDING_MODEL",
                "ZCODE_KNOWLEDGE_RERANK_MODEL",
            )
        }
        os.environ["ZCODE_KNOWLEDGE_MODEL_BASE_URL"] = "https://env.example/v1"
        os.environ["ZCODE_KNOWLEDGE_MODEL_API_KEY"] = "env-key"
        os.environ["ZCODE_KNOWLEDGE_EMBEDDING_MODEL"] = "env-embedding"
        os.environ["ZCODE_KNOWLEDGE_RERANK_MODEL"] = "env-reranker"
        reset_app_config_for_tests()
        set_runtime_model_client(None)

    def tearDown(self) -> None:
        set_runtime_model_client(None)
        reset_app_config_for_tests()
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def test_server_models_override_env_and_are_listed(self) -> None:
        result = owned_api.set_models(
            {
                "baseUrl": "https://server.example/v1",
                "apiKey": "server-key",
                "embeddingModels": [
                    {
                        "name": "custom-vector",
                        "model": "custom-vector@model-id",
                        "displayName": "Custom Vector",
                        "dimension": 1536,
                    }
                ],
                "rerankModels": [
                    {
                        "name": "custom-reranker",
                        "model": "custom-reranker@model-id",
                        "displayName": "Custom Reranker",
                    }
                ],
            }
        )

        self.assertEqual(result["source"], "server")
        self.assertEqual(result["embeddingCount"], 2)
        self.assertEqual(result["rerankCount"], 2)
        self.assertEqual(result["models"][0]["model"], "custom-vector@model-id")
        self.assertEqual(result["models"][0]["dimension"], 1536)
        client = get_active_model_client()
        self.assertIsNotNone(client)
        assert client is not None
        self.assertTrue(client.has_rerank)
        self.assertEqual(client.embedding_model, "custom-vector@model-id")

    def test_clear_runtime_models_falls_back_to_env(self) -> None:
        owned_api.set_models(
            {
                "baseUrl": "https://server.example/v1",
                "apiKey": "server-key",
                "embeddingModels": [
                    {"name": "server-embedding", "model": "server-embedding", "dimension": 768}
                ],
                "rerankModels": [],
            }
        )
        result = owned_api.set_models(
            {"baseUrl": "", "apiKey": "", "embeddingModels": [], "rerankModels": []}
        )

        self.assertEqual(result["source"], "env")
        self.assertEqual(result["embeddingCount"], 1)
        self.assertEqual(result["models"][0]["model"], "env-embedding")
        client = get_active_model_client()
        self.assertIsNotNone(client)
        assert client is not None
        self.assertTrue(client.has_rerank)
        self.assertEqual(client.embedding_model, "env-embedding")


class _UserAgentHandler(BaseHTTPRequestHandler):
    user_agents: list[str] = []

    def do_POST(self) -> None:  # noqa: N802 - http.server 固定接口
        length = int(self.headers.get("Content-Length") or "0")
        self.rfile.read(length)
        type(self).user_agents.append(self.headers.get("User-Agent", ""))
        body = json.dumps(
            {
                "object": "list",
                "data": [{"object": "embedding", "index": 0, "embedding": [0.1, 0.2]}],
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            }
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args: object) -> None:
        return None


class ModelServiceUserAgentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        _UserAgentHandler.user_agents = []
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), _UserAgentHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.server.server_address[1]}/v1"

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def setUp(self) -> None:
        _UserAgentHandler.user_agents = []

    def test_model_service_sends_gateway_user_agent(self) -> None:
        client = ModelServiceClient(
            ModelServiceConfig(
                base_url=self.base_url,
                api_key="test-key",
                embedding_model="test-embedding",
            )
        )
        self.assertEqual(client.embed(["ping"]), [[0.1, 0.2]])
        self.assertEqual(_UserAgentHandler.user_agents, ["ZCode"])

    def test_embedding_http_layer_sends_gateway_user_agent(self) -> None:
        async def call() -> None:
            async with kb_httpx.AsyncClient(timeout=5) as client:
                await client.post(
                    f"{self.base_url}/embeddings",
                    json={"model": "test-embedding", "input": "ping"},
                    headers={"Authorization": "Bearer test-key"},
                )

        asyncio.run(call())
        self.assertEqual(_UserAgentHandler.user_agents, ["ZCode"])


if __name__ == "__main__":
    unittest.main()
