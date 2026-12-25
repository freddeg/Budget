# Privatekonomi – Budget & Dashboard

En lättviktig privatekonomi- och budgetapp med **Google Sheets** som databas, **Google Apps Script** som API och automatisk **Gmail-kvittoimport**.

## Filer i projektet

- `index.html` – Självständig webbapp (öppna lokalt i webbläsaren eller hosta på t.ex. GitHub Pages / Netlify).
- `Code.gs` – Backend-skript att klistra in i Google Apps Script *(rensad mall utan privata kalkylarks-ID:n)*.
- `manifest.json` – PWA-manifest så appen kan läggas på hemskärmen i mobilen.

---

## Så hittar du dina Google Sheets-ID:n

Varje kalkylark i Google Sheets har ett unikt ID direkt i webbadressen (URL:en):

1. Öppna ditt kalkylark i [Google Sheets](https://sheets.google.com).
2. Titta i webbläsarens adressfält – adressen ser ut så här:
   ```text
   https://docs.google.com/spreadsheets/d/1aBcDeFgHiJkLmNoPqRsTuVwXyZ1234567890/edit#gid=0
                                          └─────────────── DITT ID ──────────────┘
   ```
3. Kopiera textsträngen som ligger **mellan `/d/` och `/edit`** (utan snedstrecken).
   - **Tips:** Se till att filen är ett riktigt *Google Kalkylark* och inte en uppladdad `.xlsx`-fil (välj i så fall *Arkiv → Spara som Google Kalkylark*).

---

## Här lägger du in dina ID:n i `Code.gs`

Högst upp i `Code.gs` (under `0. KONFIGURATION`) hittar du objektet `SPREADSHEET_IDS`:

```javascript
const SPREADSHEET_IDS = {
  "2026": "KLISTRA_IN_DITT_KALKYLARKS_ID_FOR_2026",
  "2027": "KLISTRA_IN_DITT_KALKYLARKS_ID_FOR_2027"
};
```

1. Ersätt `"KLISTRA_IN_DITT_KALKYLARKS_ID_FOR_2026"` med ID:t för ditt 2026-kalkylark och `"KLISTRA_IN_DITT_KALKYLARKS_ID_FOR_2027"` med ID:t för ditt 2027-kalkylark.
2. Vill du lägga till fler år framöver (t.ex. `2028`) lägger du bara till en ny rad i `SPREADSHEET_IDS` – årsmenyn i webbappen uppdateras automatiskt.
3. Har du bara ett år kan du ta bort den andra raden eller lämna platshållaren (`"KLISTRA_IN..."`) – skriptet hoppar automatiskt över år vars ID börjar på `"KLISTRA_IN"`.

---

## Kom igång med Google Apps Script

1. Gå till [script.google.com](https://script.google.com) och skapa ett nytt projekt (eller öppna ditt befintliga).
2. Klistra in hela innehållet från `Code.gs` och fyll i dina kalkylarks-ID:n i `SPREADSHEET_IDS`.
3. **(Rekommenderat för säkerhet)** Kör funktionen **`setupApiToken`** en gång i Apps Script-editorn:
   - Öppna körningsloggen och kopiera API-nyckeln som skrivs ut.
   - Klistra in nyckeln i **Inställningar** (kugghjulet) i webbappen.
4. Klicka på **Distribuera → Ny distribution** (eller **Hantera distributioner → Redigera → Ny version**) som **Webbapp**:
   - *Kör som:* **Jag**
   - *Vem har åtkomst:* **Alla** *(skyddas av din API-nyckel från steg 3)*
5. Kopiera den genererade `/exec`-URL:en och klistra in den under **Inställningar** i `index.html`, klicka **Spara & synka**.
6. *(Valfritt)* Kör **`setupWeeklyTrigger`** en gång för att aktivera automatisk veckovis Gmail-import (söndagar kl. 20:00) och skapa fliken **`Regler`**.

---

## Funktioner

### Ekonomi, budget & grafer
- **Budgetmål (Budget vs Utfall):** Sätt månatliga maxbelopp per kategori via *Hantera budgetmål* på Översikten eller i detaljvyn. Sparas i fliken `Budget` i Sheets, sorteras efter högsta budgetmålet och visas med färgade progressbars.
- **Lönemånad & brytdag (25:e + tidig decemberlön):** Inställningsbar brytdag (standard `25`) så utgifter efter den 24:e bokförs på nästa månad – med automatisk hantering av helglönedagar och tidigarelagd decemberlön (senast 23 dec → Januari nästa år).
- **Enhetliga klickbara tårtgrafer på alla flikar:** *Översikt*, *Privatekonomi*, *Abonnemang* och *Bil* har likadana interaktiva ring-/tårtgrafer – klicka på *Översikt* för att hoppa direkt till rätt kategori/sektion, och klicka på detaljflikarna för att öppna radens detaljvy.
- **Sparande & sparkvot:** Eget KPI-kort på Översikten med sparkvot (%) samt val att inkludera sparande i cirkeldiagrammet.
- **Jämförelser & 12-månadersvy:** Månad-mot-månad-delta på KPI-korten, stapeldiagram med tre lägen (*Utgifter*, *Flöde*, *Jämför år*) samt 12-månadersöversikt (Jan–Dec) i varje kategoris detaljvy.
- **Kopiera fasta poster:** Kopiera lön, hyra, abonnemang och sparande till nästa månad eller resten av året (med skydd för att bara fylla tomma `0 kr`-celler).
- **Flytande `+`-knapp (Material Design FAB):** Snabbknapp längst ner på sidan för att lägga till en utgift på några sekunder med snabbvalschips.

### Logg, Gmail-kvitton & Bank-CSV
- **Redigera & ta bort loggposter:** Ändra eller ångra poster i *Logg*-fliken eller detaljvyn – beloppet justeras automatiskt i motsvarande månadscell i Sheets.
- **Sök & filter i Logg:** Filtrera på fritext, flik och källa (`Webapp`, `Gmail`, `CSV`, `Sheets`).
- **Automatisk & manuell Gmail-import:** Stöder bl.a. **Foodora, Wolt, Uber (taxi), Bolt, Bahnhof, Google Play, Nabu Casa, Carspect, Klarna, Amazon.se** samt egna regler i fliken **`Regler`**. Deduplicerar via meddelande-ID, hämtar aktuell EUR→SEK-kurs och kan även köras direkt via knappen **Hämta Gmail-kvitton**.
- **Swish-flik & mottagaröversikt:** Egen flik och kategori (`Swish`) som automatiskt grupperar alla Swish-betalningar per mottagare med ringdiagram, sökfunktion och mottagarfilter.
- **Bankimport (Excel & CSV):** Ladda upp kontoutdrag (`.xlsx`, `.xls`, `.csv`) eller klistra in rader direkt från svenska banker (bl.a. Skandiabanken, Swedbank, SEB, Handelsbanken, Nordea m.fl.), granska auto-kategorisering och importera i en batch – dubbletter mot befintliga loggposter (både tidigare bankimporter, manuella poster och Gmail-kvitton) tas bort automatiskt.

### Robusthet & säkerhet
- **API-nyckel (`setupApiToken`)** skyddar din publika `/exec`-URL.
- **Offline-kö:** Misslyckade sparningar köas lokalt och skickas upp före nästa synk så inget skrivs över.
- **`LockService`** i `Code.gs` förhindrar krockar vid samtidiga uppdateringar.
- **JSON-backup & Logg-CSV-export** i Inställningar.
