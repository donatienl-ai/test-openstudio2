"""Captures avant/après d'un même écran. Usage : shots.py <site> <sortie> état largeur [état largeur…]"""
import sys, pathlib
site, out = sys.argv[1], pathlib.Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
pairs = list(zip(sys.argv[3::2], sys.argv[4::2]))
sys.argv = ['x', site, str(out)]
src = open(pathlib.Path(__file__).with_name("run.py")).read().split('\ndef main')[0]
exec(src)
from playwright.sync_api import sync_playwright
import os
CHROME = {"executable_path": os.environ["CHROME"]} if os.environ.get("CHROME") else {}
st = dict(STATES)
with sync_playwright() as p:
    br = p.chromium.launch(**CHROME)
    for name, w in pairs:
        w = int(w); touch = w < 1280 and w != 751
        ctx = br.new_context(viewport={"width": w, "height": 900}, has_touch=touch, is_mobile=touch and w < 1000)
        ctx.route("**/*", route)
        ctx.add_init_script("localStorage.setItem('openstudio_client', JSON.stringify({id:'cl-1',token:'cst_audit'}));")
        pg = ctx.new_page(); pg.goto(ORIGIN + "/index.html"); pg.wait_for_timeout(500)
        pg.evaluate("enterRealSpace('OM-1911-MC')"); pg.wait_for_timeout(800)
        pg.evaluate(f"() => {{ S.modal=null; S.mbOpen=false; {st[name]}; }}"); pg.wait_for_timeout(1200)
        sel = "#biblio" if name == "accueil" else None
        if sel: pg.evaluate("document.querySelector('#biblio').scrollIntoView()"); pg.wait_for_timeout(300)
        pg.screenshot(path=str(out / f"{name}-{w}.png"), full_page=not sel)
        ctx.close()
    br.close()
