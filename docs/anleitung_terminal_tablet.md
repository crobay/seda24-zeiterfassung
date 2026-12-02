# Stempel-Tablet Lidl Bie2 einrichten

*Für Drazen, Stand 01.12.2026. Gerät: Lenovo Tab 10.1" FHD (MediaTek G85, 4/64 GB, Android 14, nur WLAN) mit Folio-Hülle. Dauer etwa 30 Minuten.*

**Was das Tablet zeigt:**
- Nur wer **heute laut Dienstplan an Lidl Bie2** eingeteilt ist. Zusätzlich bleibt sichtbar, wer dort gerade eingestempelt ist, damit er ausstempeln kann.
- **Datenschutz:** Auf der Startseite stehen **nur Kürzel**, groß (erster Buchstabe Vorname, Punkt, erster und letzter Buchstabe Nachname: Helene Martin = **H.MN**, Ruzica Sertic = R.SC, Lara Hardt-Fabrizius = L.HS). Keine Namen, keine Schichtzeiten, keine Stempelzeiten.
  - **Wer gerade hier eingestempelt ist**, hat auf seiner Karte einen kräftigen blauen Rand und oben rechts einen blauen Kreis mit Häkchen ✓ (Form + Farbe, ohne Text und ohne Uhrzeit). So sieht man bei Schichtbeginn, ob die Kollegin schon da ist, und jede sieht selbst, dass sie noch ausstempeln muss.
  - Bei gleichen Kürzeln kommt der 2. Buchstabe des Vornamens dazu (HE.MN / HA.MN).
  - Jeder sieht sein Kürzel in der App unter **Mehr › Meine Stempeluhr-PIN** („Dein Kürzel am Tablet: H.MN“).
  - Erst nach Tippen auf das Kürzel und der richtigen PIN sieht der Mitarbeiter **seine eigene** Schicht und sein Kommen/Gehen von heute. Nach dem Stempeln ist nach 5 Sekunden wieder die Startseite da.
- Es gibt keine Namenssuche und keine Kürzel von anderen Objekten.
- **Einspringer:** Rosi oder Drazen trägt ihn im Cockpit in den Dienstplan ein. Spätestens nach 15 Sekunden erscheint sein Kürzel auf dem Tablet, ohne Neustart.
- Mit Netz zählt die Uhrzeit des Servers. Danach zeigt das Tablet grün: „Gebucht – am Server angekommen HH:MM“.
- **Ohne Netz** speichert das Tablet den Stempel und zeigt orange: „Gespeichert um HH:MM – wird gesendet, sobald Netz da ist“.
  - Ohne Netz weiß das Tablet nicht, ob jemand eingestempelt ist. Nach der PIN zeigt es deshalb **KOMMEN und GEHEN**, der Mitarbeiter tippt den richtigen.
  - Kommt das Netz zurück, sendet das Tablet von selbst. Dann steht grün „am Server angekommen HH:MM“.
  - Die PIN prüft der Server beim Senden. Ist sie falsch, wird nichts gebucht, und du bekommst eine Telegram-Nachricht.
- Oben steht immer die Netzanzeige (grün „Netz ok“ / rot „Kein Netz“), dazu orange, wie viele Stempel noch warten.
- **Telegram an dich**, wenn:
  - das Tablet während einer geplanten Schicht länger als 10 Min. offline ist,
  - das Tablet **rund um die Uhr** (auch nachts, ohne Schicht) länger als 30 Min. keinen Kontakt zum Server hat: Strom, WLAN oder Diebstahl prüfen. Je Ausfall kommt nur eine Meldung, und eine Entwarnung, sobald es wieder online ist,
  - gespeicherte Stempel länger als 10 Min. nicht ankommen,
  - ein gespeicherter Stempel abgelehnt wird.
- **In der Mitarbeiter-App ist KOMMEN/GEHEN für Lidl Bie2 gesperrt** (seit 02.12.2026). Die App zeigt stattdessen „Für Lidl Bie2 bitte am Tablet im Putzraum stempeln“ und das eigene Kürzel. Der Server lehnt App-Stempel für Objekte mit Tablet ab. Ausgenommen sind Admin und Objektleitung. Andere Objekte sind unverändert.
- Geht gar nichts: Der Mitarbeiter trägt seine Zeit in der eigenen App über „Zeit nachtragen“ nach (Rosi oder Drazen genehmigen), nicht per WhatsApp.

**Empfehlung: Fully Kiosk Browser PLUS.** Die App gibt es im Play Store. Die Lizenz kostet einmalig 8,90 € je Gerät zzgl. MwSt. Die App ist seit Jahren für Kiosk-Tablets verbreitet. Sie startet nach dem Einschalten von selbst, lässt den Bildschirm an und sperrt alles außer der Stempelseite (raus kommt man nur mit einer Geheim-PIN).

Die kostenlose Alternative ist die Android-**App-Fixierung** (Abschnitt 6). Sie übersteht aber keinen Neustart: Nach jedem Stromausfall oder Update muss jemand vor Ort die Seite neu öffnen und neu fixieren. Für ein Tablet, das allein im Laden hängt, ist das zu wackelig.

---

## 1. Tablet vorbereiten (einmalig)

1. Tablet einschalten und die Einrichtung durchgehen: Sprache Deutsch, **mit dem Lidl-WLAN verbinden** (siehe Abschnitt 5), Google-Konto **SEDA-Firmenkonto** (kein privates).
2. Updates einspielen: **Einstellungen › System › Systemaktualisierung**. Danach neu starten.
3. **Display:**
   - Einstellungen › Display › **Bildschirm-Timeout**: 30 Minuten. Das „immer an“ übernimmt später Fully.
   - Einstellungen › Display › **Automatisch drehen**: aus.
   - Helligkeit etwa 70 %, **Adaptive Helligkeit** aus.
4. **Displaysperre aus**, sonst bleibt das Tablet nach einem Neustart am Sperrbildschirm stehen: Einstellungen › Sicherheit und Datenschutz › Displaysperre › **Keine**.
5. **Akku schonen**, weil das Tablet dauernd am Ladekabel hängt: Einstellungen › Akku. Falls vorhanden „Akkuschutz“ bzw. „Ladeschutz“ (Ladung bis 80 %) **einschalten**.
6. **Bildschirm an beim Laden** (Sicherung, falls Fully einmal nicht läuft):
   1. Einstellungen › Über das Tablet › **Build-Nummer 7× antippen**. Die Entwickleroptionen sind dann frei.
   2. Einstellungen › System › Entwickleroptionen › **„Aktiv lassen“** (Bildschirm bleibt beim Laden an) einschalten.
7. **Störendes aus:**
   - Einstellungen › Benachrichtigungen: alle Apps aus.
   - **Bitte nicht stören** dauerhaft an.
   - Lenovo-Extras wie Kids Space oder Entertainment Space nicht einrichten.
8. Ton leise stellen, Medienlautstärke auf 0.

## 2. Fully Kiosk Browser installieren

1. Im Play Store **„Fully Kiosk Browser & App Lockdown“** (Hersteller: fully-kiosk.com) installieren und öffnen. Alle Berechtigungen, die die App erfragt, erlauben (Overlay, Benachrichtigungen, „Als Startbildschirm“).
2. **Start-URL:** Einstellungen (von links wischen) › Web Content Settings › Start URL: `https://app.seda.de/terminal`
3. **PLUS-Lizenz kaufen:** Einstellungen › Fully PLUS License › Kauf über Google Play (8,90 €). Ohne Lizenz zeigt die App ein Wasserzeichen, und der Kiosk-Modus geht nicht.

## 3. Terminal im Cockpit anmelden (Aktivierung)

Einen Aktivierungscode oder Link gibt es nicht. Das Tablet meldet sich **einmal mit einem Admin- oder Objektleitungs-Login** an. Danach merkt es sich einen eigenen Geräte-Schlüssel, nicht dein Login.

1. In Fully erscheint `app.seda.de/terminal` mit „Terminal einrichten“.
2. **E-Mail und Passwort von Drazen oder Rosi** eintippen. Nur selbst eintippen, nirgends notieren.
3. Objekt **Lidl Bie2** wählen, Gerätename z. B. `Lidl Bie2 Tablet`, dann **Registrieren**.
4. Es erscheint der Startbildschirm mit „Lidl Bie2“, der Uhrzeit und den Kürzeln der heute Eingeplanten.
5. Kontrolle am PC: **Cockpit › Terminal**. Dort steht das Gerät mit „zuletzt gesehen“. Dort kannst du es auch **widerrufen** (bei Verlust oder Diebstahl). Danach zeigt das Tablet wieder „Terminal einrichten“.

> Wichtig: In Fully **nicht** „Clear Cache/Cookies on Reload“ oder „Clear Web Storage“ einschalten. Auch nie in den Android-Einstellungen „Daten löschen“ für Fully tippen. Sonst vergisst das Tablet den Geräte-Schlüssel und noch nicht gesendete Stempel.

## 4. Fully: Kiosk, Bildschirm an, Autostart

Alles unter den Fully-Einstellungen:

| Bereich | Einstellung | Wert |
|---|---|---|
| Device Management | **Keep Screen On** | an |
| Device Management | Screen Brightness | 180 (von 255) |
| Device Management | **Launch on Boot** | an |
| Device Management | Screen Off Timer / Sleep Schedule | leer lassen (aus) |
| Web Content Settings | Autoreload on Network Reconnect | an |
| Web Content Settings | Enable Zoom / Text Selection | aus |
| Web Browsing Settings | Enable Pull to Refresh | aus |
| Toolbars & Appearance | Show Address Bar / Show Navigation Bar / Show Action Bar | aus |
| Toolbars & Appearance | Fullscreen Mode / Hide Status Bar | an |
| Toolbars & Appearance | Screen Orientation | **Landscape** (quer). Die Stempelseite geht auch hochkant, quer passt aber besser zur Folio-Hülle. |
| Kiosk Mode (PLUS) | **Enable Kiosk Mode** | an |
| Kiosk Mode | **Kiosk Exit PIN** | eigene 4–6-stellige Geheimzahl, nur du und Rosi. Nicht dieselbe wie eine Stempel-PIN. |
| Kiosk Mode | Disable Status Bar, Disable Home Button, Disable Power Button, Disable Volume Buttons | an |
| Kiosk Mode | Lock Safe Mode | an |
| Remote Administration | Enable Remote Admin | **aus** |

Beim Einschalten des Kiosk-Modus fragt Android, welche App der **Startbildschirm** sein soll: **Fully Kiosk Browser** und **„Immer“** wählen. Damit startet Fully nach jedem Neustart von selbst.

**Raus aus dem Kiosk** (nur Drazen oder Rosi): oben links in die Ecke tippen bzw. von links wischen, dann Exit-PIN eingeben.

## 5. WLAN Lidl

- Laut Drazens Test ist das Lidl-Gäste-WLAN **offen, ohne Passwort und ohne Anmeldeseite**. Das reicht.
- Fällt das WLAN aus, speichert das Tablet die Stempel und sendet sie später (siehe oben).
- Einstellungen › WLAN › Netz › Zahnrad:
  - „Automatisch verbinden“ an.
  - Datenschutz: **„Geräte-MAC verwenden“**, falls Lidl das Gerät freischalten muss.
- Gibt es kein brauchbares Lidl-WLAN, geht auch ein kleiner LTE-Router oder Hotspot mit Daten-SIM (das Tablet hat selbst kein LTE).

## 6. Kostenlose Notlösung ohne Fully: App-Fixierung

1. Chrome öffnen, `https://app.seda.de/terminal`, ⋮ › **Zum Startbildschirm hinzufügen** › Installieren. Das Terminal läuft dann ohne Adressleiste.
2. Einstellungen › Sicherheit und Datenschutz › Weitere Sicherheitseinstellungen › **App-Fixierung** an, und „Vor dem Loslösen nach PIN fragen“ an. Dafür braucht es eine Displaysperre mit PIN.
3. Terminal öffnen › Übersicht (Quadrat bzw. von unten wischen und halten) › App-Symbol oben › **Fixieren**.
4. Bildschirm an: Entwickleroptionen › „Aktiv lassen“ (Abschnitt 1, Punkt 6).

Nachteil: **Nach jedem Neustart** ist die Fixierung weg und der Sperrbildschirm mit PIN da. Dann muss jemand vor Ort entsperren, das Terminal öffnen und neu fixieren.

## 7. Vor dem ersten Einsatz prüfen

- Im Cockpit-Dienstplan steht für heute jemand an Lidl Bie2. Dessen Kürzel erscheint auf dem Tablet, sonst nicht.
- Jeder Mitarbeiter hat in seiner App unter **Mehr › Meine Stempeluhr-PIN** seine Start-PIN. Beim ersten Stempeln legt er am Tablet seine eigene PIN fest.
- Tablet aus- und wieder einschalten. Ohne dass jemand etwas tippt, muss die Stempelseite wieder kommen.
- Stecker 10 Minuten dranlassen. Der Bildschirm bleibt an.
- Home-Knopf und Wischen von unten bzw. oben führen nicht aus der Seite.
