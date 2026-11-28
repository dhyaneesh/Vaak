"""Generate one interview question using the trainer's Sarvam provider."""

import asyncio
import base64
import os
import sys
from pathlib import Path

import httpx

from providers import sarvam


async def main() -> None:
    key = os.getenv("SARVAM_API_KEY")
    if not key:
        sys.exit("Set SARVAM_API_KEY before running this check.")

    try:
        async with sarvam.client(key) as client:
            audio = await sarvam.synthesize(
                client, "What is a hash map, and when would you use one?"
            )
    except httpx.HTTPStatusError as exc:
        sys.exit(f"Sarvam text-to-speech returned HTTP {exc.response.status_code}.")
    except httpx.RequestError as exc:
        sys.exit(f"Could not reach Sarvam ({type(exc).__name__}).")

    output = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("sarvam-question.mp3")
    data = base64.b64decode(audio, validate=True)
    output.write_bytes(data)
    print(f"Saved {output} ({len(data):,} bytes).")


if __name__ == "__main__":
    asyncio.run(main())
