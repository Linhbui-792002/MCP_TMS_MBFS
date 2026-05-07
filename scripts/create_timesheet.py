#!/usr/bin/env python3
import argparse
import os
import re
from datetime import datetime
from zoneinfo import ZoneInfo


def load_dotenv_file(path: str) -> None:
    """
    Minimal .env loader (KEY=VALUE, no export, no multiline).
    Does not override already-set environment variables.
    """
    if not os.path.exists(path):
        return
    with open(path, "r", encoding="utf-8") as f:
        for raw in f.read().splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip("'").strip('"')
            os.environ.setdefault(k, v)


_CSRF_RE = re.compile(r'name="_token"\s+value="([^"]+)"')


def extract_csrf(html: str) -> str:
    m = _CSRF_RE.search(html)
    if not m:
        raise RuntimeError("Could not extract CSRF token from HTML")
    return m.group(1)


def today_ddmmyyyy(tz: str) -> str:
    now = datetime.now(ZoneInfo(tz))
    return now.strftime("%d/%m/%Y")


def main() -> int:
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    load_dotenv_file(os.path.join(repo_root, ".env"))

    parser = argparse.ArgumentParser(description="Create 1 TMS timesheet row via HTTP form posts.")
    parser.add_argument("--base-url", default=os.environ.get("TMS_BASE_URL", "http://tms.dvcqg.click:8080"))
    parser.add_argument("--tz", default=os.environ.get("TMS_TIME_ZONE", "Asia/Ho_Chi_Minh"))
    parser.add_argument("--date", default="today", help='DD/MM/YYYY or "today" (default)')
    parser.add_argument("--hours", required=True)
    parser.add_argument("--title", required=True)
    parser.add_argument("--content", required=True)
    parser.add_argument("--project-id", default="4")
    parser.add_argument("--stage-id", default="103")
    args = parser.parse_args()

    username = os.environ.get("TMS_USERNAME")
    password = os.environ.get("TMS_PASSWORD")
    if not username or not password:
        raise SystemExit("Missing TMS_USERNAME/TMS_PASSWORD in environment or .env")

    date = today_ddmmyyyy(args.tz) if not args.date or args.date.lower() == "today" else args.date
    base = args.base_url.rstrip("/")

    try:
        import requests  # type: ignore
    except Exception:
        raise SystemExit('Missing dependency "requests". Install: pip install requests')

    s = requests.Session()

    # 1) GET /login (CSRF + cookies)
    r = s.get(f"{base}/login", timeout=20)
    r.raise_for_status()
    login_csrf = extract_csrf(r.text)

    # 2) POST /login
    r = s.post(
        f"{base}/login",
        data={"_token": login_csrf, "username": username, "password": password},
        headers={"Origin": base, "Referer": f"{base}/login"},
        timeout=20,
        allow_redirects=False,
    )
    if r.status_code not in (200, 302, 303):
        raise RuntimeError(f"Login failed: HTTP {r.status_code}\n{r.text[:500]}")

    # 3) GET /tms/create?date=... (CSRF after login, session may regenerate)
    r = s.get(
        f"{base}/tms/create",
        params={"date": date},
        headers={"Referer": f"{base}/tms"},
        timeout=20,
        allow_redirects=False,
    )
    if r.status_code not in (200, 302, 303):
        raise RuntimeError(f"Failed to load /tms/create: HTTP {r.status_code}\n{r.text[:500]}")
    if r.status_code in (302, 303) and "/login" in (r.headers.get("Location") or ""):
        raise RuntimeError(f"Not authenticated (redirected to {r.headers.get('Location')})")

    create_csrf = extract_csrf(r.text)

    # 4) POST /tms/store
    form = {
        "_token": create_csrf,
        "tms_date": date,
        "hours[]": str(args.hours),
        "deadline[]": "",
        "title[]": args.title,
        "project[]": str(args.project_id),
        "stage[]": str(args.stage_id),
        "content[]": args.content,
        "meeting_id[]": "0",
        "redmine_issues_id[]": "0",
        "redmine_logtime_id[]": "0",
        "redmine_type[]": "1",
        "answer_for[]": "0",
        "source_type[]": "0",
    }

    r = s.post(
        f"{base}/tms/store",
        data=form,
        headers={"Origin": base, "Referer": f"{base}/tms/create?date={date}"},
        timeout=20,
        allow_redirects=False,
    )

    # Laravel typically redirects back to /tms/user on success.
    ok = r.status_code in (200, 302, 303)
    loc = r.headers.get("Location")
    if not ok:
        raise RuntimeError(f"Create failed: HTTP {r.status_code}\n{r.text[:1000]}")

    print(f"OK: HTTP {r.status_code}" + (f" Location: {loc}" if loc else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

