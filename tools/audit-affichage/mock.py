"""Faux back-end OpenStudio pour l'audit d'affichage : données réalistes et volontairement « difficiles »
(titres longs, nom d'entreprise long, formats 9:16 / 16:9 / 1:1, commandes en cours / prêtes / en erreur)."""
import json, re

API = "https://openstudio-backend.onrender.com"
MEDIA = "https://media.openstudio.test"

LONG = "Vidéosurveillance IA : détection d'intrusion et intervention rapide sur les chantiers de grande hauteur"


def files(order_id, fmt, n, titles):
    vid = {"9:16": "v916", "16:9": "v169", "1:1": "v11"}[fmt]
    out = []
    for i in range(n):
        out.append({
            "id": f"{order_id}-f{i}", "fileName": f"capsule_{i+1}.mp4", "title": titles[i % len(titles)],
            "kind": "video", "durationMs": 29000 + i * 6000, "sizeBytes": 1200000,
            "expiresAt": "2027-02-28T00:00:00Z",
            "previewUrl": f"{MEDIA}/{vid}.mp4", "downloadUrl": f"{MEDIA}/{vid}.mp4",
        })
    if fmt == "16:9":
        out.append({"id": f"{order_id}-srt", "fileName": "sous-titres.srt", "title": None, "kind": "srt",
                    "durationMs": None, "sizeBytes": 2000, "expiresAt": "2027-02-28T00:00:00Z",
                    "previewUrl": None, "downloadUrl": f"{MEDIA}/sous-titres.srt"})
    return out


ORDERS = [
    {"id": "ord-sub-0001", "type": "subtitles", "status": "ready", "options": {"format": "16:9", "videoTitle": "BFM TV — 19 nov. 2026"}},
    {"id": "ord-cap-0002", "type": "capsules", "status": "ready", "options": {"format": "9:16", "kind": "capsules", "duration": 30, "videoTitle": "AI Surveillance_ Smart Masts Protect Your Site!"}},
    {"id": "ord-sq-0003", "type": "capsules", "status": "ready", "options": {"format": "1:1", "kind": "capsules", "duration": 45, "videoTitle": "Capital — immersion"}},
    {"id": "ord-tz-0004", "type": "capsules", "status": "ready", "options": {"format": "16:9", "kind": "teaser", "duration": 15, "videoTitle": "BFM Business"}},
    {"id": "ord-run-0005", "type": "capsules", "status": "processing", "options": {"format": "9:16", "kind": "capsules", "duration": 60, "videoTitle": "Le Figaro"}},
    {"id": "ord-err-0006", "type": "subtitles", "status": "error", "options": {"format": "16:9", "videoTitle": "Time"}},
]
FILES = {
    "ord-sub-0001": files("ord-sub-0001", "16:9", 1, ["Interview sous-titrée"]),
    "ord-cap-0002": files("ord-cap-0002", "9:16", 3, ["MyBowatch Plus : surveillez votre chantier à distance", LONG, "Mâts intelligents"]),
    "ord-sq-0003": files("ord-sq-0003", "1:1", 3, ["Un chantier protégé 24 h/24", "Anticonstitutionnellementdétectionintrusion", "Réactivité"]),
    "ord-tz-0004": files("ord-tz-0004", "16:9", 1, ["Teaser"])[:1],
}
LABELS = {"ready": "Prête", "processing": "En traitement", "error": "En erreur"}


def order_json(o):
    return {**o, "statusLabel": LABELS[o["status"]], "paymentStatus": "paid",
            "error": "Un problème est survenu, notre équipe a été prévenue." if o["status"] == "error" else None,
            "createdAt": "2026-11-30T12:40:00Z", "readyAt": None, "creditsCost": 300, "creditsCharged": 300,
            "deliverablesCount": len(FILES.get(o["id"], []))}


ME = {
    "client": {"id": "cl-1", "name": "Marie-Charlotte de La Rochefoucauld-Montbazon", "company": "Groupe Industriel de Surveillance des Chantiers Européens SAS",
               "email": "marie-charlotte.delarochefoucauld@groupe-surveillance-chantiers.fr", "sector": "BTP", "hasLogo": True,
               "packageLabel": "Package BFM TV + immersion", "firstSeenAt": "2026-11-20T10:00:00Z", "broadcastDate": "2026-11-19",
               "marketing": True, "accessCode": "OM-1911-MC", "billing": None},
    "videos": [
        {"id": "vid-1", "title": "BFM TV — 19 nov. 2026", "programmeId": "bfmtv", "programme": "BFM TV", "broadcastDate": "2026-11-19", "durationSec": 644},
        {"id": "vid-2", "title": "Capital — immersion sur les chantiers de grande hauteur", "programmeId": "capital", "programme": "Capital", "broadcastDate": "2026-11-23", "durationSec": 412},
    ],
    "clientUploads": True,
}
CREDITS = {
    "balance": 1000, "expiresAt": "2026-12-30T00:00:00Z", "validityDays": 30,
    "prices": {"capsules": 300, "teaser": 300, "subtitles": 300, "translation": 300},
    "packs": [
        {"id": "demarrage", "label": "Complément de démarrage", "credits": 200, "priceHT": 59, "once": True, "priceTTC": 70.8, "productions": 0.7, "available": True},
        {"id": "pack-1", "label": "Pack 1 production", "credits": 300, "priceHT": 69, "priceTTC": 82.8, "productions": 1, "available": True},
        {"id": "pack-3", "label": "Pack 3 productions", "credits": 900, "priceHT": 179, "priceTTC": 214.8, "productions": 3, "available": True},
        {"id": "pack-5", "label": "Pack 5 productions", "credits": 1500, "priceHT": 279, "priceTTC": 334.8, "productions": 5, "available": True},
        {"id": "pack-10", "label": "Pack 10 productions", "credits": 3000, "priceHT": 499, "priceTTC": 598.8, "productions": 10, "available": True},
    ],
    "paymentMode": "simulation",
    "purchases": [{"id": "pu-1", "packId": "pack-3", "label": "Pack 3 productions", "credits": 900, "amountHT": 179, "amountTTC": 214.8,
                   "status": "paid", "paidAt": "2026-11-25T09:00:00Z", "createdAt": "2026-11-25T09:00:00Z", "hasInvoice": True}],
}
OFFERS = {"vatRate": 0.2, "paymentMode": "simulation", "offers": [
    {"id": "capsules", "title": "Capsules vidéo tirées de la vidéo finale", "priceHT": 780, "priceTTC": 936, "desc": "Les meilleurs moments de votre vidéo, montés par nos monteurs pour vos réseaux."},
    {"id": "teaser", "title": "Teaser vidéo de 30 à 40 secondes", "priceHT": 680, "priceTTC": 816, "desc": "Un teaser rythmé pour annoncer votre passage ou le relancer."},
    {"id": "sous-titres-fr", "title": "Sous-titres en français", "priceHT": 420, "priceTTC": 504, "desc": "Sous-titres réalisés et relus par nos équipes, intégrés à votre vidéo."},
    {"id": "sous-titres-langue", "title": "Sous-titres dans une autre langue", "priceHT": 420, "priceTTC": 504, "desc": "Votre vidéo sous-titrée dans la langue de votre choix."},
    {"id": "rushes", "title": "Rushes", "priceHT": 480, "priceTTC": 576, "desc": "Toutes les images brutes du tournage, pour vos propres montages."},
    {"id": "media-training", "title": "Media training avec une présentatrice", "priceHT": None, "priceTTC": None, "desc": "Une séance de préparation à la prise de parole face caméra."},
]}
PLAT = ["youtube", "instagram", "tiktok", "linkedin", "facebook"]
SOCIAL = {"enabled": True, "facebookPage": {"id": "p1", "name": "Groupe Surveillance Chantiers"},
          "platforms": {p: ({"connected": True, "reauthRequired": False, "handle": "groupe-surveillance", "displayName": "Groupe Surveillance", "avatar": None}
                            if p in ("linkedin", "instagram") else {"connected": False, "reauthRequired": False}) for p in PLAT}}
CAPTIONS = {"videoId": None, "source": "ai", "texts": {
    "linkedin": {"caption": "Nos mâts intelligents protègent vos chantiers 24 h/24. " * 4},
    "instagram": {"caption": "Chantier sous surveillance 🛡️ #BTP #sécurité #IA"},
    "youtube": {"title": "Vidéosurveillance IA sur chantier", "description": "Démonstration. " * 6},
    "tiktok": {"caption": "La surveillance de chantier qui ne dort jamais"},
    "facebook": {"caption": "Découvrez notre passage sur BFM TV."}}}
PERF = {"totals": {"views": 128400, "likes": 4120, "comments": 371, "shares": 586, "publications": 3},
        "videos": [
          {"id": "pub1", "videoId": "ord-cap-0002-f1", "title": LONG, "kind": "capsules", "programme": "BFM TV", "publishedAt": "2026-11-26T10:00:00Z", "views": 98000,
           "networks": [{"platform": "linkedin", "url": "https://linkedin.com/x", "views": 80000, "likes": 3000, "comments": 300, "shares": 500, "unavailable": None},
                        {"platform": "instagram", "url": "https://instagram.com/x", "views": 18000, "likes": 900, "comments": 60, "shares": 80, "unavailable": None}]},
          {"id": "pub2", "videoId": "ord-cap-0002-f0", "title": "MyBowatch Plus : surveillez votre chantier à distance", "kind": "capsules", "programme": "BFM TV", "publishedAt": "2026-11-27T10:00:00Z", "views": 30400,
           "networks": [{"platform": "linkedin", "url": "https://linkedin.com/y", "views": 30400, "likes": 220, "comments": 11, "shares": 6, "unavailable": None},
                        {"platform": "tiktok", "url": None, "views": None, "likes": None, "comments": None, "shares": None, "unavailable": "Statistiques indisponibles"}]}],
        "lastUpdate": "2026-11-30T10:00:00Z", "manualRefreshAvailableAt": None,
        "programmes": [{"id": "bfmtv", "title": "BFM TV"}, {"id": "capital", "title": "Capital"}]}


def handle(method, path):
    """Renvoie (status, objet JSON) pour une requête vers l'API."""
    p = re.sub(r"\?.*$", "", path)
    if p == "/api/me": return 200, ME
    if p == "/api/client/login": return 200, {"client": ME["client"], "token": "cst_audit"}
    if p == "/api/me/orders": return 200, {"orders": [order_json(o) for o in ORDERS]}
    m = re.match(r"^/api/orders/([^/]+)/downloads$", p)
    if m: return 200, {"files": FILES.get(m.group(1), []), "linkTtlSec": 3600}
    m = re.match(r"^/api/orders/([^/]+)$", p)
    if m:
        o = next((x for x in ORDERS if x["id"] == m.group(1)), None)
        return (200, {"order": order_json(o)}) if o else (404, {"error": "introuvable"})
    m = re.match(r"^/api/me/videos/([^/]+)/stream$", p)
    if m: return 200, {"url": f"{MEDIA}/v169.mp4"}
    if p == "/api/me/credits": return 200, CREDITS
    if p == "/api/catalog": return 200, {"clientUploads": True, "programmes": [{"id": "bfmtv", "title": "BFM TV"}, {"id": "capital", "title": "Capital"}],
                                         "capsules": {"durations": ["15 s", "30 s", "45 s", "60 s"], "formats": ["9:16", "1:1", "16:9"]},
                                         "subtitles": {"languages": ["fr", "en", "es", "de"], "translationEnabled": True, "sizes": ["s", "m", "l"], "outlines": ["none"]}}
    if p == "/api/montage/offers": return 200, OFFERS
    if p == "/api/social/accounts": return 200, SOCIAL
    if re.match(r"^/api/social/videos/[^/]+/captions", p): return 200, CAPTIONS
    if p == "/api/social/publications": return 200, {"publications": []}
    if p.startswith("/api/social/performance"): return 200, PERF
    if p == "/api/me/marketing": return 200, {"ok": True}
    return 200, {}
