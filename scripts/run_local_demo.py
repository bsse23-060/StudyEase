"""Start the actual LMS locally using isolated synthetic demo data."""
import argparse
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import time
from urllib.parse import quote
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
HOST = "127.0.0.1"


def check_port(port):
    with socket.socket() as sock:
        try:
            sock.bind((HOST, port))
        except OSError as exc:
            raise SystemExit(f"Port {port} is already in use; choose another port.") from exc


def wait_for_http(process, url, timeout=90):
    deadline = time.monotonic() + timeout
    opener = build_opener(ProxyHandler({}))
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Server exited before it was ready: {url}")
        try:
            with opener.open(url, timeout=2) as response:
                if response.status == 200:
                    return
        except OSError:
            pass
        time.sleep(0.5)
    raise RuntimeError(f"Server did not become ready: {url}")


def demo_environment(data, api_port):
    """Build isolated demo settings, regardless of exported production defaults."""
    return {
        **os.environ,
        "DJANGO_ENV": "development",
        "DJANGO_SETTINGS_MODULE": "config.settings.development",
        "DJANGO_DEBUG": "true",
        "DJANGO_SECRET_KEY": secrets.token_urlsafe(48),
        "DJANGO_ALLOWED_HOSTS": "localhost,127.0.0.1",
        "DATABASE_URL": "sqlite:///" + quote((data / "demo.sqlite3").as_posix(), safe="/:"),
        "DJANGO_MEDIA_ROOT": str(data / "media"),
        "CELERY_TASK_ALWAYS_EAGER": "true",
        "CELERY_BROKER_URL": "memory://",
        "CELERY_RESULT_BACKEND": "cache+memory://",
        "CACHE_URL": "",
        "HEALTH_REQUIRE_REDIS": "false",
        "AWS_STORAGE_BUCKET_NAME": "",
        "RAG_EMBEDDING_PROVIDER": "fake",
        "RAG_LANGUAGE_MODEL_PROVIDER": "fake",
        "RAG_VECTOR_BACKEND": "database",
        "RAG_VECTOR_DIMENSIONS": "64",
        "MALWARE_SCANNER": "fake",
        "OPENAI_API_KEY": "",
        "EMAIL_BACKEND": "django.core.mail.backends.console.EmailBackend",
        "SENTRY_DSN": "",
        "DJANGO_API_BASE_URL": f"http://{HOST}:{api_port}/api/v1",
        "AUTH_COOKIE_SECURE": "false",
        "NEXT_TELEMETRY_DISABLED": "1",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api-port", type=int, default=8000)
    parser.add_argument("--web-port", type=int, default=3000)
    args = parser.parse_args()
    if args.api_port == args.web_port:
        parser.error("Choose different API and web ports.")
    for port in (args.api_port, args.web_port):
        if not 1024 <= port <= 65535:
            parser.error("Ports must be between 1024 and 65535.")
        check_port(port)

    node = shutil.which("node")
    next_cli = FRONTEND / "node_modules" / "next" / "dist" / "bin" / "next"
    if not node or not next_cli.is_file():
        raise SystemExit("Install Node 22+, then run npm ci in frontend first.")
    try:
        import django  # noqa: F401
    except ImportError:
        raise SystemExit("Activate the Python virtual environment and install requirements first.")

    # Never use the user's existing database, uploads, real AI providers, or
    # cloud services when running this synthetic local demo.
    data = ROOT / "data" / "local-demo"
    data.mkdir(parents=True, exist_ok=True)
    env = demo_environment(data, args.api_port)
    for command in ("migrate", "seed_demo"):
        subprocess.run(
            [sys.executable, "manage.py", command],
            cwd=ROOT,
            env=env,
            check=True,
        )

    processes = []
    try:
        api = subprocess.Popen(
            [sys.executable, "manage.py", "runserver", "--noreload", f"{HOST}:{args.api_port}"],
            cwd=ROOT,
            env=env,
        )
        processes.append(api)
        wait_for_http(api, f"http://{HOST}:{args.api_port}/health/live/")
        web = subprocess.Popen(
            [node, str(next_cli), "dev", "--hostname", HOST, "--port", str(args.web_port)],
            cwd=FRONTEND,
            env=env,
        )
        processes.append(web)
        wait_for_http(web, f"http://{HOST}:{args.web_port}/api/health")
        print(f"StudyEase is ready: http://{HOST}:{args.web_port}", flush=True)
        print("Synthetic demo only. Sign in with a README seed account. Ctrl+C stops both servers.", flush=True)
        while all(process.poll() is None for process in processes):
            time.sleep(0.5)
        raise RuntimeError("A demo server stopped unexpectedly.")
    except KeyboardInterrupt:
        pass
    finally:
        for process in reversed(processes):
            if process.poll() is None:
                process.terminate()
        for process in processes:
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    main()
