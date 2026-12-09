# Passer le stockage sur Cloudflare R2

R2 ne facture pas les téléchargements (Backblaze bloquait au-delà de 1 Go par jour). Le serveur parle déjà
le protocole S3 : la bascule se fait par les réglages Render, sans changer le code.

## 1. Cloudflare
1. **R2 → Create bucket** : nom `openstudio-om` (par exemple), **Location : Jurisdiction → European Union**.
2. **R2 → Manage API tokens → Create API token** : permission **Object Read & Write**, limitée à ce bucket.
   Noter l'**Access Key ID**, la **Secret Access Key** et l'adresse **S3 API** affichée (avec l'ID du compte).
3. **Bucket → Settings → CORS policy** (la clé « Object Read & Write » ne peut pas la poser elle-même) :

```json
[
  {
    "AllowedOrigins": ["https://test-openstudio3.onrender.com", "<adresse du back-office, = ADMIN_ORIGIN sur Render>"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

## 2. Render (service `openstudio-backend` → Environment)
| Variable | Valeur |
|---|---|
| `STORAGE_BUCKET` | nom du bucket R2 |
| `STORAGE_ENDPOINT` | `https://<ID_COMPTE>.eu.r2.cloudflarestorage.com` (bucket UE) |
| `STORAGE_REGION` | `auto` |
| `STORAGE_ACCESS_KEY` | Access Key ID R2 |
| `STORAGE_SECRET_KEY` | Secret Access Key R2 |

Après le redémarrage, `/health` doit afficher `"storage":"cloudflare r2"` et `"storageCors":"ok …"`.

## 3. Les fichiers existants
Les fichiers déjà sur Backblaze (vidéos de test, logos, capsules livrées) ne sont pas copiés automatiquement.
En phase de test, le plus simple est de **redéposer** : vidéo du client test, logo ou visuel d'ouverture (fiche
client), logos des émissions (page Émissions, y compris BFM Business), logo OpenMedias s'il avait été changé.
Un logo d'émission absent ne bloque pas une capsule (elle sort sans) ; un logo client absent, si.
Pour tout copier : `rclone copy b2:openstudio-tests-om r2:openstudio-om` (attention, la copie compte dans le
plafond de téléchargement Backblaze).
