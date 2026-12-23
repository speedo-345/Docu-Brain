import requests
import asyncio
from contextlib import aclosing
from google import genai
from google.genai import types
from app.core.config import config


def transient_provider_error(error):
    """A small bounded retry for upstream outages, never quota exhaustion."""
    return getattr(error, "code", None) in (500, 502, 503, 504) or isinstance(error, TimeoutError)


class GeminiChat:
    def __init__(self):
        if not config.GEMINI_API_KEY:
            raise ValueError("Set GEMINI_API_KEY for Gemini chat.")
        self.client = genai.Client(api_key=config.GEMINI_API_KEY)
        self.options = types.GenerateContentConfig(temperature=0, max_output_tokens=2048)

    async def ainvoke(self, prompt):
        for attempt in range(2):
            try:
                response = await self.client.aio.models.generate_content(
                    model=config.GEMINI_MODEL, contents=prompt, config=self.options
                )
                return response.text or ""
            except Exception as error:
                if attempt or not transient_provider_error(error):
                    raise
                await asyncio.sleep(0.5)

    async def astream(self, prompt):
        emitted = False
        for attempt in range(2):
            try:
                stream = await self.client.aio.models.generate_content_stream(
                    model=config.GEMINI_MODEL, contents=prompt, config=self.options
                )
                async with aclosing(stream) as responses:
                    async for response in responses:
                        if response.text:
                            emitted = True
                            yield response.text
                return
            except Exception as error:
                # Once visible text is emitted, retrying would duplicate or
                # mix two answers. Let the existing retry-turn UI recover.
                if emitted or attempt or not transient_provider_error(error):
                    raise
                await asyncio.sleep(0.5)


class LLMManager:
    _instance = None

    @classmethod
    def get_llm(cls):
        if cls._instance is None:
            if config.MODEL_PROVIDER == "ollama":
                # ── OLLAMA (local) ──
                # Requires: pip install langchain-ollama
                # Requires: Ollama installed and running (ollama serve)
                # Requires: Model pulled (ollama pull llama3.2)
                from langchain_ollama import ChatOllama
                print(f"[*] Loading LOCAL model via Ollama: {config.OLLAMA_MODEL}")
                cls._instance = ChatOllama(
                    model=config.OLLAMA_MODEL,
                    base_url=config.OLLAMA_BASE_URL,
                    temperature=0,
                    num_ctx=4096,
                    keep_alive="5m"
                )
            elif config.MODEL_PROVIDER == "groq":
                # ── GROQ (cloud API — extremely fast) ──
                from langchain_groq import ChatGroq
                print(f"[*] Loading CLOUD model via Groq API: {config.GROQ_MODEL}")
                cls._instance = ChatGroq(
                    model=config.GROQ_MODEL,
                    api_key=config.GROQ_API_KEY,
                    temperature=0,
                    max_tokens=2048,
                )
            else:
                # ── GEMINI (cloud API — recommended) ──
                cls._instance = GeminiChat()

        return cls._instance

    @classmethod
    def unload_model(cls):
        """
        Unload the model from memory (only relevant for Ollama).
        For Gemini API, this is a no-op — there's nothing to unload.
        """
        if config.MODEL_PROVIDER == "ollama":
            print(f"[*] Sending Unload signal for {config.OLLAMA_MODEL}...")
            try:
                url = f"{config.OLLAMA_BASE_URL}/api/generate"
                payload = {
                    "model": config.OLLAMA_MODEL,
                    "keep_alive": 0
                }
                requests.post(url, json=payload)
                cls._instance = None
                print("✅ Model unloaded. RAM is now free.")
            except Exception as e:
                print(f"❌ Failed to unload model: {e}")
        else:
            # Gemini is cloud-based — no RAM to free
            cls._instance = None
            print("[*] Gemini API session cleared (no RAM to free).")
