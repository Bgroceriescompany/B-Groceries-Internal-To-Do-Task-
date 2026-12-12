"""ASGI application for local servers and the Vercel Python function."""
if __package__:
    from .src.routes.api import app
else:
    from src.routes.api import app
