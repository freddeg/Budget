# Privatekonomi – Budget & Dashboard

En lättviktig privatekonomi- och budgetapp med **Google Sheets** som databas, **Google Apps Script** som API och automatisk **Gmail-kvittoimport**.

## Filer i projektet

- `index.html` – Självständig webbapp (öppna lokalt i webbläsaren eller hosta t.ex. på GitHub Pages / Netlify).
- `Code.gs` – Backend-skript att klistra in i Google Apps Script.
- `manifest.json` – PWA-manifest så appen kan läggas på hemskärmen i mobilen.

---

## Kom igång / Uppdatera Apps Script

1. Öppna ditt Google Apps Script-projekt och ersätt koden med innehållet i `Code.gs`.
2. Kontrollera dina kalkylarks-ID:n i `SPREADSHEET_IDS` högst upp i `Code.gs`.
3. **(Rekommenderat för säkerhet)** Kör funktionen **`setupApiToken`** en gång i Apps Script-editorn:
   - Öppna körningsloggen och kopiera API-nyckeln som skrivs ut.
   - Klistra in nyckeln i **Inställningar** (kugghjulet) i `index.html`.
4. Klicka på **Distribuera → Hantera distributioner → Redigera → Ny version → Distribuera** så att webbappens `/exec`-URL får den nya koden.
5. *(Valfritt)* Kör **`setupWeeklyTrigger`** om du vill skapa/uppdatera söndagstriggern samt automatiskt lägga till fliken **`Regler`** i senaste årets ark.

---

## Nya funktioner

### Ekonomi & budget
- **Budgetmål (Budget vs Utfall):** Sätt månatliga maxbelopp per kategori via *Hantera budgetmål* i Översikten eller direkt i detaljvyn för en rad. Sparas i fliken `Budget` i Google Sheets och visas med färgade progressbars.
- **Sparande & sparkvot:** Eget KPI-kort på Översikten med sparkvot (%) samt val att inkludera sparande i cirkeldiagrammet.
- **Jämförelser:** Månad-mot-månad-delta på KPI-korten + stapeldiagram med tre lägen (*Utgifter*, *Kassaflöde*, *Jämför år*).
- **12-månadersöversikt:** Klicka på valfri kategori för att se hela året (Jan–Dec) med miniatyrstaplar och klicka direkt på en månad för att redigera den.
- **Kopiera fasta poster:** Kopiera lön, hyra, abonnemang och sparande från t.ex. förra månaden till aktuell månad eller resten av året (med skydd för att inte skriva över redan ifyllda celler).

### Logg, Gmail & Bank-CSV
- **Redigera & ta bort loggposter:** Ändra eller ångra poster i *Logg*-fliken eller detaljvyn – beloppet justeras automatiskt i motsvarande månadscell i Sheets.
- **Sök & filter i Logg:** Filtrera på fritext, flik och källa (`Webapp`, `Gmail`, `CSV`, `Sheets`).
- **Manuell Gmail-import:** Klicka på **Hämta Gmail-kvitton** i *Logg*-fliken för att importera direkt utan att vänta till söndag kl. 20:00.
- **Säkrare Gmail-import:** Använder meddelande-ID (så nya mejl i samma tråd aldrig missas), hämtar aktuell EUR→SEK-kurs från ECB/Frankfurter och stöder egna regler i fliken **`Regler`** i Google Sheets.
- **Bank-CSV-import:** Ladda upp kontoutdrag (CSV) från svenska banker, granska auto-kategorisering och importera i ett svep.

### Robusthet & säkerhet
- **API-nyckel (`setupApiToken`)** skyddar din publika `/exec`-URL.
- **Offline-kö:** Om en sparning misslyckas (t.ex. dålig täckning) köas ändringen lokalt och skickas upp automatiskt före nästa synk så inget skrivs över.
- **`LockService`** i `Code.gs` förhindrar krockar vid samtidiga uppdateringar.
- **Sektionsdetektering från Sheets:** Nya rader du lägger till under *Inkomster*, *Boende*, *Vardag* eller *Sparande* behåller sin riktiga sektion och räknas rätt i alla KPI:er.
- **JSON- och CSV-export** i Inställningar för enkel lokal backup.
