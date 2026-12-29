import asyncio
import base64
import hmac
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Header, HTTPException, UploadFile

from argus_recognizer.config import config
from argus_recognizer.engine import FaceEngine, PhotoRejected, embed_photo
from argus_recognizer.service import Recognizer

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

state: dict = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    engine = FaceEngine(config)
    recognizer = Recognizer(config, engine)
    recognizer.start()
    state.update(engine=engine, recognizer=recognizer)
    yield


app = FastAPI(title="Argus recognizer", lifespan=lifespan)


@app.get("/health")
async def health():
    return {"status": "ok", **state["recognizer"].status()}


def token_ok(given: str | None, expected: str) -> bool:
    """The backend's shared service token; the recognizer may sit on another server."""
    return bool(given) and hmac.compare_digest(given.encode(), expected.encode())


@app.post("/embed")
async def embed(image: UploadFile, x_service_token: str | None = Header(None)):
    """Checks an employee photo and returns its face embedding."""
    if not token_ok(x_service_token, config.service_token):
        raise HTTPException(401, "invalid_service_token")
    data = await image.read()
    try:
        vec = await asyncio.to_thread(embed_photo, state["engine"], data)
    except PhotoRejected as exc:
        raise HTTPException(422, exc.code) from exc
    return {"embedding": base64.b64encode(vec.tobytes()).decode()}
