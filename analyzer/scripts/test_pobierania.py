"""Test pobrania z platformazakupowa.pl: python scripts/test_pobierania.py https://platformazakupowa.pl/transakcja/<id>
Pobiera stronę postępowania (z ciasteczkami), wyciąga linki /file/get_new/ i pobiera każdy plik pobieraczem silnika."""
import http.cookiejar, re, sys, urllib.request
from pathlib import Path
sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from tender_explorer.manifest import USER_AGENT, _HostCheckingRedirect, http_fetch, DownloadError  # noqa: E402

url = sys.argv[1]
jar = http.cookiejar.CookieJar()
op = urllib.request.build_opener(_HostCheckingRedirect, urllib.request.HTTPCookieProcessor(jar))
html = op.open(urllib.request.Request(url, headers={"User-Agent": USER_AGENT}), timeout=60).read().decode("utf-8", "replace")
links = sorted(set(re.findall(r'href\s*=\s*["\']((?:https:)?//[^"\']*?/file/get_new/[^"\'?#]+|/file/get_new/[^"\'?#]+)', html)))
print(f"strona: {len(html)} znaków, linków do plików: {len(links)}")
for l in links[:5]:
    full = "https:" + l if l.startswith("//") else ("https://platformazakupowa.pl" + l if l.startswith("/") else l)
    try:
        d = http_fetch({"path": "x", "url": full}, 50 * 1024 * 1024)
        print("OK ", len(d), d[:8], full)
    except DownloadError as e:
        print("BŁĄD", e.note, full)
