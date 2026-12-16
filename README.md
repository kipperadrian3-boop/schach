# SchachOnline – 1v1 Multiplayer Schach (Vercel-ready)

Eine vollständige Next.js-Schach-Web-App mit serverseitigem Matchmaking („Gegner suchen“) und Live-Multiplayer-Partien.

## Features

- **Gegner suchen (Matchmaking)**: Drücke auf **Gegner suchen** und warte, bis ein zweiter Spieler ebenfalls drückt – beide werden automatisch zusammengebracht und das Brett startet sofort.
- **Zeitmodi**: 3+2 Blitz, 5 Min Blitz, 10 Min Rapid und Ohne Zeitlimit.
- **Volle Schachregeln (Client & Server)**: Zugvalidierung über `chess.js` inkl. Rochade, En Passant, Bauernumwandlung, Schach, Schachmatt, Patt, Remis-Regeln, Aufgeben, Remis-Angebot und Revanche.
- **Drag & Drop + Klick-Steuerung**: Funktioniert auf Desktop und Smartphone.

## Lokal starten

```bash
npm install
npm run dev
```

Öffne `http://localhost:3000` in zwei verschiedenen Browser-Tabs (jeder Tab erhält automatisch eine eigene Spieler-Session) und klicke in beiden Tabs auf **Gegner suchen**.

## Deployment auf Vercel

1. Repository auf [Vercel](https://vercel.com) importieren und deployen (Next.js wird automatisch erkannt).
2. **Empfohlen für Online-Multiplayer über mehrere Server-Instanzen:**
   Im Vercel-Projekt unter **Storage → Marketplace → Upstash Redis** eine kostenlose Redis-Datenbank verbinden. Dadurch werden `KV_REST_API_URL` / `KV_REST_API_TOKEN` (oder `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`) automatisch gesetzt und Matchmaking + Partien laufen global synchron über alle Serverless-Instanzen.
   Ohne Redis fällt der Server automatisch auf einen In-Memory-Speicher zurück (ideal für lokale Entwicklung).
