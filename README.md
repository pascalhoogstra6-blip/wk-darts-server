# WK Darts Poule – server

Gratis automatische taak voor https://www.pascalhoogstra.nl/WK-Darts/ .
Elke 5 minuten (GitHub Actions) haalt `sync.mjs` de uitslagen van Wikipedia, werkt de wedstrijden bij
en bundelt de deelnemers, zodat de app maar een paar documenten hoeft te lezen.

- Geheime sleutel: repository-secret `FIREBASE_SA` (Firebase-serviceaccount, nooit in een bestand zetten).
- Handmatig starten: tab **Actions** → **WK Darts sync** → **Run workflow**.
- De rekencode komt live uit de app (`//<srv>`-blokken in app.js), dus app en server rekenen altijd gelijk.
