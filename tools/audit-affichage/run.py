"""Audit d'affichage d'OpenStudio : toutes les pages client, 9 largeurs d'écran, règles R1 à R7 (voir checks.js).
Usage : python3 run.py <dossier du site> <dossier de sortie> [--shots]"""
import json, mimetypes, pathlib, sys, time
from playwright.sync_api import sync_playwright
import os
CHROME = {"executable_path": os.environ["CHROME"]} if os.environ.get("CHROME") else {}
import mock

SITE = pathlib.Path(sys.argv[1]).resolve()
OUT = pathlib.Path(sys.argv[2]); OUT.mkdir(parents=True, exist_ok=True)
SHOTS = "--shots" in sys.argv
ONLY = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--only=")), None)
WIDTHS = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--w=")), None)
HERE = pathlib.Path(__file__).parent
CHECKS = (HERE / "checks.js").read_text()
ORIGIN = "https://studio.openstudio.test"

VIEWPORTS = [  # (nom, largeur, hauteur, tactile)
    ("320-petit-mobile", 320, 568, True), ("360-android", 360, 740, True), ("390-iphone", 390, 844, True),
    ("414-grand-mobile", 414, 896, True), ("751-fenetre-reduite", 751, 1064, False), ("768-tablette", 768, 1024, True), ("1024-tablette-paysage", 1024, 768, True),
    ("1280-portable", 1280, 800, False), ("1440-ecran", 1440, 900, False), ("1920-grand-ecran", 1920, 1080, False),
]
if WIDTHS: VIEWPORTS = [v for v in VIEWPORTS if str(v[1]) in WIDTHS.split(",")]

# États à contrôler : (nom, script exécuté dans la page)
STATES = [
    ("connexion", "S.view='login'; render();"),
    ("accueil", "go('client','dashboard')"),
    ("accueil-menu-mobile", "go('client','dashboard'); S.mbOpen=true; render();"),
    ("accueil-filtre-en-preparation", "go('client','dashboard'); A['home-filter']('prep')"),
    ("creation-capsules-etape1", "go('client','dashboard'); A['flow-go']('capsules|1')"),
    ("creation-capsules-etape2", "go('client','dashboard'); A['flow-go']('capsules|2')"),
    ("creation-capsules-etape3", "go('client','dashboard'); A['flow-go']('capsules|3')"),
    ("creation-capsules-etape4", "go('client','dashboard'); A['flow-go']('capsules|4')"),
    ("creation-teaser-etape3", "go('client','dashboard'); A['flow-go']('teaser|3')"),
    ("creation-sous-titres-etape3", "go('client','dashboard'); A['flow-go']('subtitles|3')"),
    ("creation-sous-titres-etape4", "go('client','dashboard'); A['flow-go']('subtitles|4')"),
    ("commande-en-cours", "A['order-track']('ord-run-0005')"),
    ("livraison-capsules", "go('client','commande','ord-cap-0002')"),
    ("livraison-sous-titres", "go('client','commande','ord-sub-0001')"),
    ("mes-emissions", "go('client','emissions')"),
    ("mes-videos", "go('client','medias')"),
    ("commandes", "go('client','commandes')"),
    ("factures", "go('client','factures')"),
    ("performances", "go('client','performances')"),
    ("mon-acces", "go('client','access')"),
    ("nos-offres", "go('client','offres')"),
    ("fenetre-recharge", "go('client','dashboard'); A['cr-open']('0')"),
    ("fenetre-monteur", "go('client','dashboard'); A['mt-open']()"),
    ("fenetre-publier", "go('client','medias'); A['soc-open']('ord-cap-0002-f0')"),
    ("fenetre-modifier", "go('client','dashboard'); A['flow-go']('capsules|4'); A['flow-mod']()"),
]
if ONLY: STATES = [s for s in STATES if s[0] in ONLY.split(",")]


def route(r):
    url = r.request.url
    if url.startswith(mock.API):
        path = url[len(mock.API):]
        st, body = mock.handle(r.request.method, path)
        return r.fulfill(status=st, content_type="application/json", body=json.dumps(body), headers={"access-control-allow-origin": "*", "access-control-allow-headers": "*"})
    if url.startswith(mock.MEDIA):
        f = HERE / "media" / url.rsplit("/", 1)[-1]
        if f.exists(): return r.fulfill(status=200, content_type="video/mp4", body=f.read_bytes(), headers={"access-control-allow-origin": "*"})
        return r.fulfill(status=200, body="1\n00:00:00,000 --> 00:00:01,000\nTest\n")
    if url.startswith(ORIGIN):
        p = url[len(ORIGIN):].split("?")[0].split("#")[0] or "/"
        f = SITE / (p.lstrip("/") or "index.html")
        if f.is_dir(): f = f / "index.html"
        if f.exists(): return r.fulfill(status=200, content_type=mimetypes.guess_type(str(f))[0] or "text/html", body=f.read_bytes())
        return r.fulfill(status=404, body="")
    return r.abort()  # CDN, polices externes : hors ligne


def main():
    report = []
    with sync_playwright() as p:
        br = p.chromium.launch(**CHROME, args=["--autoplay-policy=no-user-gesture-required"])
        for vname, w, h, touch in VIEWPORTS:
            ctx = br.new_context(viewport={"width": w, "height": h}, has_touch=touch, is_mobile=touch and w < 1000, device_scale_factor=1, locale="fr-FR")
            ctx.route("**/*", route)
            ctx.add_init_script("localStorage.setItem('openstudio_client', JSON.stringify({id:'cl-1',token:'cst_audit'}));")
            page = ctx.new_page()
            errs = []; cur = {"s": "init"}
            page.on("pageerror", lambda e: errs.append(cur["s"] + " : " + str(e)))
            page.goto(ORIGIN + "/index.html", wait_until="domcontentloaded")
            page.wait_for_timeout(600)
            page.evaluate("enterRealSpace('OM-1911-MC')")
            page.wait_for_timeout(900)
            for sname, js in STATES:
                cur["s"] = sname
                page.evaluate(f"() => {{ S.modal=null; S.mbOpen=false; {js}; }}")
                page.wait_for_timeout(700)
                issues = page.evaluate(CHECKS, {"touch": touch})
                rec = {"viewport": vname, "width": w, "state": sname, "issues": issues}
                report.append(rec)
                if SHOTS and issues:
                    page.screenshot(path=str(OUT / f"{sname}__{vname}.png"), full_page=True)
                print(f"{vname:22} {sname:32} {len(issues):3} défauts", flush=True)
            if errs: report.append({"viewport": vname, "state": "_erreurs_js", "issues": [{"type": "JS", "sel": "", "detail": e} for e in errs[:10]]})
            ctx.close()
        br.close()
    (OUT / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    total = sum(len(r["issues"]) for r in report)
    print("TOTAL", total)


main()
