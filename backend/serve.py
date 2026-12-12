import os
from pathlib import Path
import sys

import uvicorn
from dotenv import load_dotenv

if __name__ == "__main__":
    root = Path(__file__).resolve().parent
    load_dotenv(root / ".env")
    dev = "--dev" in sys.argv or bool(os.getenv("KPI_DEV"))
    uvicorn.run(
        "fastapi_app:app",
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "4000")),
        app_dir=str(root),
        reload=dev,
        reload_dirs=[str(root)] if dev else None,
        reload_includes=["http_routes.json", "openapi.json"] if dev else None,
    )
