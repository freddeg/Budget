// ============================================================================
// 0. KONFIGURATION – DINA KALKYLARKS-ID:N & INSTÄLLNINGAR
// ============================================================================
// Så hittar du ditt Google Sheets-ID:
// Öppna kalkylarket i webbläsaren och kopiera delen mellan /d/ och /edit i URL:en:
// https://docs.google.com/spreadsheets/d/>>>DITT_KALKYLARKS_ID_HÄR<<</edit
// Lägg in ID:t för respektive år här nedan (år med "KLISTRA_IN..." hoppas över automatiskt):
const SPREADSHEET_IDS = {
  "2026": "KLISTRA_IN_DITT_KALKYLARKS_ID_FOR_2026",
  "2027": "KLISTRA_IN_DITT_KALKYLARKS_ID_FOR_2027"
};

const SHEETS = ["Privatekonomi", "Abonnemang", "Bil"];
const LOG_SHEET_NAME = "Logg";
const BUDGET_SHEET_NAME = "Budget";
const RULES_SHEET_NAME = "Regler";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Maj", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dec"];
const PROCESSED_LABEL = "Privatekonomi/Bokförd";
const GMAIL_LOOKBACK_DAYS = 14;
const BUDGET_FOLDER_NAME = "Budget";
const LEGACY_BUDGET_FOLDER_NAME = "buget";
const EUR_TO_SEK_FALLBACK_RATE = 11.47; // Reservkurs om ECB/Frankfurter inte svarar
const DEFAULT_PAYDAY_CUTOFF_DAY = 25;   // Poster fr.o.m. dag 25 bokförs på nästa månad (1 = kalendermånad)
const DEFAULT_EARLY_DEC_PAYDAY = true;  // Tidig brytdag i december (både utgifter och lön → Jan nästa år)
const DEFAULT_DEC_CUTOFF_DAY = 22;      // Dag i december då januaris budgetmånad börjar (t.ex. 22 dec)

const API_TOKEN_PROP_KEY = "PRIVATEKONOMI_API_TOKEN";
const PROCESSED_MSG_IDS_PROP_KEY = "PRIVATEKONOMI_PROCESSED_GMAIL_IDS";
const PAYDAY_CUTOFF_PROP_KEY = "PRIVATEKONOMI_PAYDAY_CUTOFF";
const EARLY_DEC_PAYDAY_PROP_KEY = "PRIVATEKONOMI_EARLY_DEC_PAYDAY";
const DEC_CUTOFF_PROP_KEY = "PRIVATEKONOMI_DEC_CUTOFF_DAY";
const MAX_STORED_MSG_IDS = 500;

// ============================================================================
// 1. SÄKERHET – API-NYCKEL (KÖR setupApiToken() EN GÅNG I APPS SCRIPT)
// ============================================================================

/**
 * Skapar eller sparar en hemlig API-nyckel som krävs för doGet och doPost.
 * Kör funktionen en gång i Apps Script-editorn och kopiera nyckeln till
 * Inställningar i webbappen.
 */
function setupApiToken(customToken) {
  const token = (customToken && String(customToken).trim())
    || (Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "").slice(0, 8));
  PropertiesService.getScriptProperties().setProperty(API_TOKEN_PROP_KEY, token);
  Logger.log("========================================");
  Logger.log("NY API-NYCKEL SKAPAD OCH AKTIVERAD:");
  Logger.log(token);
  Logger.log("Klistra in denna i Inställningar i webbappen.");
  Logger.log("========================================");
  return token;
}

/**
 * Inaktiverar kravet på API-nyckel (använd bara om du vill felsöka).
 */
function clearApiToken() {
  PropertiesService.getScriptProperties().deleteProperty(API_TOKEN_PROP_KEY);
  Logger.log("API-nyckel borttagen. Endpointen kräver inte längre token.");
}

function isAuthEnabled() {
  return Boolean(PropertiesService.getScriptProperties().getProperty(API_TOKEN_PROP_KEY));
}

function verifyRequestAuth(providedToken) {
  const expected = PropertiesService.getScriptProperties().getProperty(API_TOKEN_PROP_KEY);
  if (!expected) return true; // Bakåtkompatibel tills användaren kör setupApiToken()

  const actual = String(providedToken || "");
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function getConfiguredYears() {
  return Object.keys(SPREADSHEET_IDS)
    .filter(y => SPREADSHEET_IDS[y] && !SPREADSHEET_IDS[y].startsWith("KLISTRA_IN"))
    .sort();
}

function getPaydaySettings() {
  const props = PropertiesService.getScriptProperties();
  const rawCutoff = props.getProperty(PAYDAY_CUTOFF_PROP_KEY);
  const rawEarlyDec = props.getProperty(EARLY_DEC_PAYDAY_PROP_KEY);
  const rawDecCutoff = props.getProperty(DEC_CUTOFF_PROP_KEY);
  const parsedCutoff = Number(rawCutoff);
  const parsedDecCutoff = Number(rawDecCutoff);
  const cutoffDay = (rawCutoff !== null && !isNaN(parsedCutoff) && parsedCutoff >= 1 && parsedCutoff <= 28)
    ? Math.floor(parsedCutoff)
    : DEFAULT_PAYDAY_CUTOFF_DAY;
  const earlyDecPayday = rawEarlyDec === null ? DEFAULT_EARLY_DEC_PAYDAY : (rawEarlyDec === "true");
  const decCutoffDay = (rawDecCutoff !== null && !isNaN(parsedDecCutoff) && parsedDecCutoff >= 1 && parsedDecCutoff <= 28)
    ? Math.floor(parsedDecCutoff)
    : DEFAULT_DEC_CUTOFF_DAY;
  return { cutoffDay, earlyDecPayday, decCutoffDay };
}

function savePaydaySettings(cutoffDay, earlyDecPayday, decCutoffDay) {
  const props = PropertiesService.getScriptProperties();
  const cleanCutoff = Math.min(28, Math.max(1, Math.floor(Number(cutoffDay) || DEFAULT_PAYDAY_CUTOFF_DAY)));
  const cleanEarly = earlyDecPayday !== false;
  const cleanDecCutoff = Math.min(28, Math.max(1, Math.floor(Number(decCutoffDay) || DEFAULT_DEC_CUTOFF_DAY)));
  props.setProperty(PAYDAY_CUTOFF_PROP_KEY, String(cleanCutoff));
  props.setProperty(EARLY_DEC_PAYDAY_PROP_KEY, String(cleanEarly));
  props.setProperty(DEC_CUTOFF_PROP_KEY, String(cleanDecCutoff));
  return { cutoffDay: cleanCutoff, earlyDecPayday: cleanEarly, decCutoffDay: cleanDecCutoff };
}

/**
 * Returnerar effektiv brytdag för en given månad.
 * - December (om tidig decemberbrytning är på): gäller ALLA poster (både utgifter och lön)
 *   från decCutoffDay (t.ex. 22 dec, eller fredagen innan om helg) → Januari nästa år.
 * - Jan–Nov: utgifter bryter på cutoffDay (t.ex. 25), lön tar även hänsyn till helg (fre 23/24).
 */
function getEffectiveCutoffDay(year, monthIndex, settings, isSalary) {
  const cfg = settings || getPaydaySettings();
  if (cfg.cutoffDay <= 1) return 99;

  if (monthIndex === 11 && cfg.earlyDecPayday) {
    let day = Math.min(cfg.cutoffDay, cfg.decCutoffDay || DEFAULT_DEC_CUTOFF_DAY);
    const dow = new Date(year, 11, day).getDay(); // 0=sön, 6=lör
    if (dow === 6) day -= 1;
    else if (dow === 0) day -= 2;
    return day;
  }

  if (!isSalary) return cfg.cutoffDay;

  let day = cfg.cutoffDay;
  const dow = new Date(year, monthIndex, day).getDay();
  if (dow === 6) day -= 1;
  else if (dow === 0) day -= 2;
  return day;
}

function getBudgetPeriodForDate(dateObj, isSalary) {
  const d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
  const settings = getPaydaySettings();
  let y = d.getFullYear();
  let mIdx = d.getMonth();
  const day = d.getDate();

  const cutoff = getEffectiveCutoffDay(y, mIdx, settings, Boolean(isSalary));
  if (day >= cutoff) {
    mIdx += 1;
    if (mIdx >= 12) {
      mIdx = 0;
      y += 1;
    }
  }
  return { year: String(y), monthIndex: mIdx, month: MONTHS[mIdx] };
}

// ============================================================================
// 2. WEBBAPP-API (doGet & doPost)
// ============================================================================

/**
 * Hämtar data för valt år (?year=2026) eller alla konfigurerade år.
 * Returnerar även sektioner, loggposter (med id & radnummer), budgetmål och tillgängliga år.
 */
function doGet(e) {
  try {
    const token = e && e.parameter && e.parameter.token;
    if (!verifyRequestAuth(token)) {
      return jsonResponse({
        status: "error",
        code: "UNAUTHORIZED",
        message: "Ogiltig eller saknad API-nyckel. Kontrollera Inställningar."
      });
    }

    const configuredYears = getConfiguredYears();
    const requestedYear = e && e.parameter && e.parameter.year;
    const years = requestedYear ? [String(requestedYear)] : configuredYears;
    const result = {};

    years.forEach(year => {
      const id = SPREADSHEET_IDS[year];
      if (!id || id.startsWith("KLISTRA_IN")) return;

      const ss = openSpreadsheetSafe(id, year);
      result[year] = {};

      SHEETS.forEach(sheetName => {
        const sheet = ss.getSheetByName(sheetName);
        if (!sheet) return;
        result[year][sheetName] = readSheetData(sheet, sheetName);
      });

      result[year][LOG_SHEET_NAME] = readLogData(ss);
      result[year][BUDGET_SHEET_NAME] = readBudgetData(ss);
    });

    const paydaySettings = getPaydaySettings();
    return jsonResponse({
      status: "ok",
      years: configuredYears,
      authEnabled: isAuthEnabled(),
      eurRate: getEurToSekRate(),
      paydayCutoffDay: paydaySettings.cutoffDay,
      earlyDecPayday: paydaySettings.earlyDecPayday,
      decCutoffDay: paydaySettings.decCutoffDay,
      data: result
    });
  } catch (err) {
    return jsonResponse({ status: "error", message: err.message });
  }
}

/**
 * Hanterar alla skrivoperationer från webbappen med LockService mot samtidiga ändringar.
 * Stöder:
 * - action: "update" (default) – lägger till eller ersätter belopp i en cell + loggar
 * - action: "addRow"           – infogar ny rad i rätt flik/sektion
 * - action: "deleteRow"        – tar bort en rad (skyddar summa-/system-/sektionsrader)
 * - action: "deleteLog"        – tar bort loggrad och reverserar ev. belopp i arket
 * - action: "editLog"          – ändrar loggrad och justerar berörda celler i arket
 * - action: "saveBudgets"      – sparar månatliga budgetmål i fliken "Budget"
 * - action: "copyMonth"        – kopierar fasta poster från en månad till en/flera andra
 * - action: "batchImport"      – importerar flera poster (t.ex. från bank-CSV) i ett svep
 * - action: "importGmail"      – kör Gmail-kvittoimport direkt på begäran
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  let hasLock = false;

  try {
    const payload = JSON.parse(e.postData.contents || "{}");
    const token = payload.token || (e && e.parameter && e.parameter.token);
    if (!verifyRequestAuth(token)) {
      return jsonResponse({
        status: "error",
        code: "UNAUTHORIZED",
        message: "Ogiltig eller saknad API-nyckel. Kontrollera Inställningar."
      });
    }

    hasLock = lock.tryLock(15000);
    if (!hasLock) {
      return jsonResponse({
        status: "error",
        message: "Arket är upptaget med en annan uppdatering just nu. Försök igen om några sekunder."
      });
    }

    const action = payload.action || "update";
    const year = String(payload.year || new Date().getFullYear());
    const sheetName = payload.sheet;
    const category = payload.category || payload.rowName;

    if (action === "addRow") {
      if (!sheetName || !category) {
        throw new Error("Flik och radnamn krävs för att lägga till en rad.");
      }
      const res = addRowToSheet(year, sheetName, category, payload.section || "");
      return jsonResponse({ status: "ok", action: "addRow", result: res });
    }

    if (action === "deleteRow") {
      if (!sheetName || !category) {
        throw new Error("Flik och radnamn krävs för att ta bort en rad.");
      }
      const res = deleteRowFromSheet(year, sheetName, category);
      return jsonResponse({ status: "ok", action: "deleteRow", result: res });
    }

    if (action === "deleteLog") {
      const res = deleteLogEntry(year, payload.logId, payload.rowNumber, payload.revert !== false);
      return jsonResponse({ status: "ok", action: "deleteLog", result: res });
    }

    if (action === "editLog") {
      const res = editLogEntry(year, payload);
      return jsonResponse({ status: "ok", action: "editLog", result: res });
    }

    if (action === "saveBudgets" || action === "saveBudget") {
      const budgets = payload.budgets || (
        sheetName && category
          ? [{ sheet: sheetName, category: category, amount: Number(payload.amount) || 0 }]
          : []
      );
      const res = saveBudgetsToSheet(year, budgets);
      return jsonResponse({ status: "ok", action: "saveBudgets", result: res });
    }

    if (action === "copyMonth") {
      const res = copyMonthEntries(year, payload);
      return jsonResponse({ status: "ok", action: "copyMonth", result: res });
    }

    if (action === "batchImport") {
      const res = batchImportEntries(year, payload.entries || []);
      return jsonResponse({ status: "ok", action: "batchImport", result: res });
    }

    if (action === "importGmail") {
      const res = importExpensesFromGmail({
        sendEmail: Boolean(payload.sendEmail),
        skipLock: true
      });
      return jsonResponse({ status: "ok", action: "importGmail", result: res });
    }

    if (action === "saveSettings") {
      const saved = savePaydaySettings(payload.paydayCutoffDay, payload.earlyDecPayday, payload.decCutoffDay);
      return jsonResponse({ status: "ok", action: "saveSettings", settings: saved });
    }

    // Standard: update
    const month = payload.month || MONTHS[Number(payload.monthIndex)];
    const amount = Number(payload.amount);
    const mode = payload.mode === "set" ? "set" : "add";
    const note = String(payload.note || "").trim();
    const entryDate = payload.date ? new Date(payload.date) : new Date();
    const logId = payload.logId || generateLogId();

    if (!sheetName || !category || !month || isNaN(amount)) {
      throw new Error("Ofullständiga uppgifter skickades till skriptet.");
    }

    const updated = writeExpenseToSheet(year, sheetName, category, month, amount, mode);
    const delta = mode === "set" ? (updated.current - updated.previous) : amount;
    const logEntry = appendLogEntry(year, {
      id: logId,
      date: entryDate,
      vendor: note || (mode === "set" ? "Angivet belopp" : "Manuell post"),
      sheet: sheetName,
      category,
      month,
      amount: delta,
      mode,
      source: "Webapp"
    });

    return jsonResponse({ status: "ok", updated, logEntry });
  } catch (err) {
    return jsonResponse({ status: "error", message: err.message });
  } finally {
    if (hasLock) lock.releaseLock();
  }
}

// ============================================================================
// 3. AUTOMATISK & MANUELL GMAIL-IMPORT (MED MEDDELANDE-ID & REGLER-FLIK)
// ============================================================================

/**
 * Söker igenom de senaste 14 dagarnas mejl efter kvitton, kontrollerar individuella
 * meddelande-ID:n (så nya mejl i samma tråd aldrig missas), tolkar belopp via
 * fliken "Regler" eller inbyggda regler, bokför i rätt år och mejlar sammanfattning.
 */
function importExpensesFromGmail(options) {
  const opts = options || {};
  const shouldSendEmail = opts.sendEmail !== undefined ? opts.sendEmail : true;
  const lock = LockService.getScriptLock();
  let hasLock = false;

  if (!opts.skipLock) {
    hasLock = lock.tryLock(20000);
    if (!hasLock) {
      Logger.log("Gmail-import avbröts: kunde inte få script-lås.");
      return { importedCount: 0, importedItems: [], skippedItems: ["Kunde inte få lås – försök igen."] };
    }
  }

  try {
    const label = getOrCreateLabel(PROCESSED_LABEL);
    const customRules = loadCustomGmailRules();
    const eurRate = getEurToSekRate();

    const defaultSenders = [
      "no-reply@foodora.se",
      "info@wolt.com",
      "fakturautskick@bahnhof.se",
      "googleplay-noreply@google.com",
      "support@nabucasa.com",
      "receipts-sweden@bolt.eu",
      "noreply@uber.com",
      "info@carspect.se",
      "noreply-se@klarna.se",
      "auto-confirm@amazon.se"
    ];

    const senderSet = new Set(defaultSenders);
    customRules.forEach(rule => {
      if (rule.from) senderSet.add(rule.from.trim());
    });

    const fromQuery = Array.from(senderSet).map(s => `from:${s}`).join(" OR ");
    const query = [
      `newer_than:${GMAIL_LOOKBACK_DAYS}d`,
      "-category:promotions",
      `(${fromQuery})`
    ].join(" ");

    const processedIds = loadProcessedMessageIds();
    const existingLogSignatures = loadRecentGmailLogSignatures();
    const existingAllLogs = loadRecentLogEntries();
    const threads = GmailApp.search(query, 0, 80);
    const importedItems = [];
    const skippedItems = [];
    let processedChanged = false;

    threads.forEach(thread => {
      const threadAlreadyLabeled = thread.getLabels().some(l => l.getName() === PROCESSED_LABEL);
      const messages = thread.getMessages();
      let threadHasHandledMessage = false;

      messages.forEach(msg => {
        const msgId = msg.getId();
        if (processedIds.has(msgId)) return;

        try {
          const parsed = parseReceiptEmail(msg, customRules, eurRate);
          if (!parsed) return;

          if (parsed.skipReason) {
            skippedItems.push(parsed.skipReason);
            processedIds.add(msgId);
            processedChanged = true;
            threadHasHandledMessage = true;
            return;
          }

          const isSalary = Boolean(parsed.isSalary);
          const period = getBudgetPeriodForDate(parsed.date, isSalary);
          const year = period.year;
          const month = period.month;
          const dateStr = Utilities.formatDate(parsed.date, Session.getScriptTimeZone(), "yyyy-MM-dd");
          const roundedAmount = Math.round(parsed.amount);

          // Migreringsskydd: undvik dubblett för mejl som redan bokförts före meddelande-ID infördes
          const signature = `${year}|${dateStr}|${parsed.vendor.toLowerCase()}|${roundedAmount}`;
          if (threadAlreadyLabeled && existingLogSignatures.has(signature)) {
            processedIds.add(msgId);
            processedChanged = true;
            return;
          }

          // Dubblettskydd mot redan importerade bank-CSV/manuella poster i loggen
          const existingMatchIdx = findMatchingCrossSourceLog_(existingAllLogs, {
            date: dateStr,
            amount: roundedAmount,
            vendor: parsed.vendor,
            sheet: parsed.sheet,
            category: parsed.category,
            source: "Gmail"
          });
          if (existingMatchIdx !== -1) {
            existingAllLogs[existingMatchIdx].used = true;
            processedIds.add(msgId);
            processedChanged = true;
            threadHasHandledMessage = true;
            skippedItems.push(`${parsed.vendor} (${roundedAmount} kr) – fanns redan i loggen (dubblett borttagen)`);
            return;
          }

          if (!SPREADSHEET_IDS[year] || SPREADSHEET_IDS[year].startsWith("KLISTRA_IN")) {
            skippedItems.push(`${parsed.vendor} (${roundedAmount} kr) – inget ark konfigurerat för år ${year}`);
            return;
          }

          writeExpenseToSheet(year, parsed.sheet, parsed.category, month, roundedAmount, parsed.mode || "add");
          appendLogEntry(year, {
            id: generateLogId(),
            gmailId: msgId,
            date: parsed.date,
            vendor: parsed.vendor,
            sheet: parsed.sheet,
            category: parsed.category,
            month,
            amount: roundedAmount,
            mode: parsed.mode || "add",
            source: "Gmail"
          });

          existingLogSignatures.add(signature);
          existingAllLogs.push({
            date: dateStr,
            amount: roundedAmount,
            vendor: parsed.vendor,
            normVendor: normalizeVendorText_(parsed.vendor),
            sheet: parsed.sheet,
            category: parsed.category,
            source: "Gmail",
            used: true
          });
          processedIds.add(msgId);
          processedChanged = true;
          threadHasHandledMessage = true;

          importedItems.push({
            date: dateStr,
            vendor: parsed.vendor,
            amount: roundedAmount,
            sheet: parsed.sheet,
            category: parsed.category,
            month
          });
        } catch (err) {
          skippedItems.push(`Fel vid tolkning av "${msg.getSubject()}": ${err.message}`);
        }
      });

      if (threadHasHandledMessage && !threadAlreadyLabeled) {
        thread.addLabel(label);
      }
    });

    if (processedChanged) {
      saveProcessedMessageIds(processedIds);
    }

    if (shouldSendEmail && importedItems.length > 0) {
      sendSummaryEmail(importedItems, skippedItems);
    }

    Logger.log(`Gmail-import klar. Bokförda: ${importedItems.length}, Noteringar: ${skippedItems.length}`);
    return {
      importedCount: importedItems.length,
      importedItems,
      skippedItems
    };
  } finally {
    if (hasLock) lock.releaseLock();
  }
}

/**
 * Tolkar ett kvittomejl via egna regler i fliken "Regler" först, sedan inbyggda regler.
 */
function parseReceiptEmail(msg, customRules, eurRate) {
  const from = (msg.getFrom() || "").toLowerCase();
  const subject = msg.getSubject() || "";
  const subjectLower = subject.toLowerCase();
  const rawBody = msg.getPlainBody() || "";
  const body = rawBody
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u200E\u200F\u202A-\u202E]/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ");
  const bodyLower = body.toLowerCase();
  const date = msg.getDate();
  const rate = eurRate || EUR_TO_SEK_FALLBACK_RATE;

  // 0. Egna regler från fliken "Regler"
  if (Array.isArray(customRules)) {
    for (let i = 0; i < customRules.length; i++) {
      const rule = customRules[i];
      if (rule.from && !from.includes(rule.from.toLowerCase())) continue;
      if (rule.subject && !subjectLower.includes(rule.subject.toLowerCase())) continue;
      if (rule.body && !bodyLower.includes(rule.body.toLowerCase())) continue;

      let amount = null;
      if (rule.amountRegex) {
        try {
          amount = extractNumber(body, new RegExp(rule.amountRegex, "i"));
        } catch (regexErr) {
          Logger.log("Ogiltigt regex i Regler-fliken: " + rule.amountRegex);
          continue;
        }
      }
      if (!amount || amount <= 0) continue;

      if (String(rule.currency || "SEK").toUpperCase() === "EUR") {
        amount = amount * rate;
      }

      return {
        vendor: rule.vendor || rule.from || "Mejlregel",
        amount,
        sheet: rule.sheet || "Privatekonomi",
        category: rule.category || "Övriga inköp",
        date,
        mode: rule.mode === "set" ? "set" : "add"
      };
    }
  }

  // 1. Foodora (mat & Foodora PRO)
  if (from.includes("no-reply@foodora.se")) {
    if (subjectLower.includes("kreditkvitto") || subjectLower.includes("avbrutna")) {
      return { skipReason: `Foodora kreditkvitto hoppades över (${subject})` };
    }
    const isPro = bodyLower.includes("foodora pro") || subjectLower.includes("serienummer på kvittot");
    const amount = extractNumber(body, /Total betalning:\s*\*?(-?[\d\s]+[,.]\d{2})\s*SEK/i)
      || extractNumber(body, /Total\s+([\d\s]+[,.]\d{2})/i);
    if (!amount || amount <= 0) return null;

    if (isPro) {
      return { vendor: "Foodora PRO", amount, sheet: "Abonnemang", category: "Foodora PRO", date, mode: "set" };
    }
    return { vendor: "Foodora", amount, sheet: "Privatekonomi", category: "Hämtmat (Foodora / Wolt)", date, mode: "add" };
  }

  // 2. Wolt
  if (from.includes("info@wolt.com") && subjectLower.includes("kvitto")) {
    const amount = extractNumber(body, /Summa\s+SEK\s+[\d\s,.]+\s+([\d\s]+[,.]\d{2})/i)
      || extractNumber(body, /Totalt(?:\s+inkl\.?\s*moms)?\s*:?\s*(?:SEK\s*)?([\d\s]+[,.]\d{2})/i);
    if (!amount || amount <= 0) return null;
    return { vendor: "Wolt", amount, sheet: "Privatekonomi", category: "Hämtmat (Foodora / Wolt)", date, mode: "add" };
  }

  // 3. Bahnhof (Bredband)
  if (from.includes("fakturautskick@bahnhof.se")) {
    const amount = extractNumber(body, /med beloppet\s+([\d\s]+(?:[,.]\d{2})?)\s*kr/i);
    if (!amount || amount <= 0) return null;
    return { vendor: "Bahnhof", amount, sheet: "Abonnemang", category: "Bredband", date, mode: "set" };
  }

  // 4. Google Play (Google One / Gemini Pro)
  if (from.includes("googleplay-noreply@google.com") && subjectLower.includes("kvitto")) {
    const amount = extractNumber(body, /Totalt:\s*([\d\s]+[,.]\d{2})\s*kr/i);
    if (!amount || amount <= 0) return null;
    return { vendor: "Google Play", amount, sheet: "Abonnemang", category: "Gemini Pro", date, mode: "set" };
  }

  // 5. Nabu Casa (Home Assistant Cloud – aktuell EUR→SEK-kurs)
  if (from.includes("support@nabucasa.com") && subjectLower.includes("receipt")) {
    const eur = extractNumber(body, /Amount:?\*?\s*€\s*([\d]+[.,]\d{2})/i);
    if (!eur || eur <= 0) return null;
    return {
      vendor: "Nabu Casa",
      amount: eur * rate,
      sheet: "Abonnemang",
      category: "Home Assistant Link",
      date,
      mode: "set"
    };
  }

  // 6. Bolt (Taxi)
  if (from.includes("receipts-sweden@bolt.eu")) {
    const amount = extractNumber(body, /Totalt debiterat\s*\|?\s*([\d\s]+[,.]\d{2})\s*kr/i)
      || extractNumber(body, /Totalt:\s*([\d\s]+[,.]\d{2})\s*kr/i);
    if (!amount || amount <= 0) return null;
    return { vendor: "Bolt", amount, sheet: "Bil", category: "Kollektivtrafik / taxi", date, mode: "add" };
  }

  // 6b. Uber (Taxi – hoppar över preliminära resesammanfattningar och hanterar prisjusteringar)
  if (from.includes("noreply@uber.com") && subjectLower.includes("resa") && subjectLower.includes("uber")) {
    if (subjectLower.includes("eats") || bodyLower.includes("uber eats")) {
      return null;
    }
    if (bodyLower.includes("detta är inte ett betalningskvitto") || bodyLower.includes("not a payment receipt")) {
      return { skipReason: `Uber resesammanfattning hoppades över (inväntar betalningskvitto: ${subject})` };
    }
    // Prisjustering / återbetalning på tidigare bokförd resa
    if (bodyLower.includes("vi har justerat totalpriset") || bodyLower.includes("fare adjustment")) {
      const refund = extractNumber(body, /Återbetalning\s*[−-]\s*([\d\s]+[,.]\d{2})\s*kr/i);
      if (refund && refund > 0) {
        return { vendor: "Uber (återbetalning)", amount: -refund, sheet: "Bil", category: "Kollektivtrafik / taxi", date, mode: "add" };
      }
      return { skipReason: `Uber prisjustering hoppades över (${subject})` };
    }
    const amount = extractNumber(body, /Totalt\s+([\d\s]+[,.]\d{2})\s*kr/i)
      || extractNumber(body, /Betalningar.*?([\d\s]+[,.]\d{2})\s*kr/i);
    if (!amount || amount <= 0) return null;
    return { vendor: "Uber", amount, sheet: "Bil", category: "Kollektivtrafik / taxi", date, mode: "add" };
  }

  // 7. Carspect (Besiktning)
  if (from.includes("info@carspect.se") && subjectLower.includes("bokningsbekräftelse")) {
    const amount = extractNumber(body, /Besiktning Personbil\s*\|\s*([\d\s]+)\s*kr/i)
      || extractNumber(body, /Efterkontroll personbil\s*\|\s*([\d\s]+)\s*kr/i);
    if (!amount || amount <= 0) return null;
    return { vendor: "Carspect", amount, sheet: "Bil", category: "Besiktning", date, mode: "add" };
  }

  // 8. Klarna (endast genomförda betalningar, exkl. Wolt som redan bokförs via Wolt-kvitto)
  if (from.includes("noreply-se@klarna.se") && subjectLower.includes("tagit emot din betalning")) {
    if (subjectLower.includes("wolt")) {
      return { skipReason: "Klarna-betalning för Wolt hoppades över för att undvika dubblett" };
    }
    const amount = extractNumber(body, /Full betalning på\s+([\d\s]+(?:[,.]\d{2})?)\s*kr/i)
      || extractNumber(body, /Din betalning på\s+([\d\s]+(?:[,.]\d{2})?)\s*kr/i);
    if (!amount || amount <= 0) return null;

    if (subjectLower.includes("vparts")) {
      return { vendor: "Klarna (Vparts)", amount, sheet: "Bil", category: "Service / reparation", date, mode: "add" };
    }
    if (subjectLower.includes("hellofresh")) {
      return { vendor: "Klarna (HelloFresh)", amount, sheet: "Privatekonomi", category: "Hämtmat (Foodora / Wolt)", date, mode: "add" };
    }
    if (/\b(ica|coop|willys|hemköp|hemkop|mathem)\b/i.test(subjectLower)) {
      return {
        vendor: `Klarna (${subject.replace(/^Vi har tagit emot din betalning.*?hos\s*/i, "").trim()})`,
        amount,
        sheet: "Privatekonomi",
        category: "Mat & dagligvaror",
        date,
        mode: "add"
      };
    }
    return {
      vendor: `Klarna (${subject.replace(/^Vi har tagit emot din betalning.*?hos\s*/i, "").trim()})`,
      amount,
      sheet: "Privatekonomi",
      category: "Övriga inköp",
      date,
      mode: "add"
    };
  }

  // 9. Amazon.se
  if (from.includes("auto-confirm@amazon.se")) {
    const amount = extractNumber(body, /Totalt\s+([\d\s]+[.,]\d{2})\s*SEK/i);
    if (!amount || amount <= 0) return null;
    return { vendor: "Amazon.se", amount, sheet: "Privatekonomi", category: "Övriga inköp", date, mode: "add" };
  }

  return null;
}

/**
 * Hämtar aktuell EUR → SEK-kurs via ECB/Frankfurter (cachad 6 timmar).
 */
function getEurToSekRate() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get("EUR_TO_SEK_RATE");
  if (cached) {
    const n = Number(cached);
    if (n > 0) return n;
  }

  try {
    const resp = UrlFetchApp.fetch("https://api.frankfurter.app/latest?from=EUR&to=SEK", {
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() === 200) {
      const json = JSON.parse(resp.getContentText());
      const sek = json && json.rates && Number(json.rates.SEK);
      if (sek && sek > 0) {
        cache.put("EUR_TO_SEK_RATE", String(sek), 21600);
        return sek;
      }
    }
  } catch (err) {
    Logger.log("Kunde inte hämta EUR-kurs, använder reservkurs: " + err.message);
  }
  return EUR_TO_SEK_FALLBACK_RATE;
}

function loadProcessedMessageIds() {
  const set = new Set();
  try {
    const raw = PropertiesService.getScriptProperties().getProperty(PROCESSED_MSG_IDS_PROP_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) arr.forEach(id => set.add(String(id)));
    }
  } catch (err) {
    Logger.log("Kunde inte läsa sparade Gmail-ID:n: " + err.message);
  }

  getConfiguredYears().forEach(year => {
    try {
      const ss = openSpreadsheetSafe(SPREADSHEET_IDS[year], year);
      const sheet = ss.getSheetByName(LOG_SHEET_NAME);
      if (!sheet) return;
      const values = sheet.getDataRange().getValues();
      for (let r = 1; r < values.length; r++) {
        const gmailId = String(values[r][9] || "").trim();
        if (gmailId) set.add(gmailId);
      }
    } catch (_) {}
  });

  return set;
}

function saveProcessedMessageIds(idSet) {
  const arr = Array.from(idSet);
  const trimmed = arr.length > MAX_STORED_MSG_IDS ? arr.slice(arr.length - MAX_STORED_MSG_IDS) : arr;
  PropertiesService.getScriptProperties().setProperty(PROCESSED_MSG_IDS_PROP_KEY, JSON.stringify(trimmed));
}

function loadRecentGmailLogSignatures() {
  const sigs = new Set();
  getConfiguredYears().forEach(year => {
    try {
      const ss = openSpreadsheetSafe(SPREADSHEET_IDS[year], year);
      const logs = readLogData(ss);
      logs.forEach(item => {
        if (item.source === "Gmail") {
          sigs.add(`${year}|${item.date}|${item.vendor.toLowerCase()}|${Math.round(item.amount)}`);
        }
      });
    } catch (_) {}
  });
  return sigs;
}

const VENDOR_STOP_WORDS_ = {
  ab: 1, se: 1, as: 1, oy: 1, ltd: 1, inc: 1, gmbh: 1, sweden: 1, sverige: 1,
  kortkop: 1, "kortköp": 1, betalning: 1, autogiro: 1, swish: 1, overforing: 1,
  "överföring": 1, stockholm: 1, goteborg: 1, "göteborg": 1, malmo: 1, "malmö": 1,
  uppsala: 1, mktp: 1, payments: 1, payment: 1, store: 1, shop: 1, online: 1,
  com: 1, bank: 1, card: 1, visa: 1, mastercard: 1, kredit: 1, faktura: 1
};

function parseIsoDateUtcMs_(dateStr) {
  const m = String(dateStr || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function daysBetweenIsoDates_(d1, d2) {
  const ms1 = parseIsoDateUtcMs_(d1);
  const ms2 = parseIsoDateUtcMs_(d2);
  if (isNaN(ms1) || isNaN(ms2)) return Infinity;
  return Math.round(Math.abs(ms1 - ms2) / 86400000);
}

function normalizeVendorText_(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[*\/._,\-()]+/g, " ")
    .replace(/\bamzn\b/g, "amazon")
    .replace(/\bmcd\b/g, "mcdonalds")
    .replace(/\s+/g, " ")
    .trim();
}

function extractVendorTokens_(str) {
  const norm = normalizeVendorText_(str);
  if (!norm) return [];
  return norm.split(" ").filter(t => t.length >= 3 && !VENDOR_STOP_WORDS_[t]);
}

function vendorsLookSimilar_(v1, v2) {
  const n1 = normalizeVendorText_(v1);
  const n2 = normalizeVendorText_(v2);
  if (!n1 || !n2) return false;
  if (n1 === n2) return true;
  const t1 = extractVendorTokens_(n1);
  const t2 = extractVendorTokens_(n2);
  if (!t1.length || !t2.length) return false;
  return t1.some(a => t2.some(b => a === b || (a.length >= 4 && b.length >= 4 && (a.indexOf(b) !== -1 || b.indexOf(a) !== -1))));
}

function buildLogDedupPool_(logs) {
  const pool = [];
  (logs || []).forEach(item => {
    const amt = Math.round(Math.abs(Number(item.amount) || 0));
    const date = String(item.date || "").trim().slice(0, 10);
    if (!amt || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    pool.push({
      date,
      amount: amt,
      vendor: String(item.vendor || ""),
      normVendor: normalizeVendorText_(item.vendor),
      sheet: String(item.sheet || ""),
      category: String(item.category || ""),
      source: String(item.source || ""),
      used: false
    });
  });
  return pool;
}

function loadRecentLogEntries() {
  let pool = [];
  getConfiguredYears().forEach(year => {
    try {
      const ss = openSpreadsheetSafe(SPREADSHEET_IDS[year], year);
      pool = pool.concat(buildLogDedupPool_(readLogData(ss)));
    } catch (_) {}
  });
  return pool;
}

function findMatchingCrossSourceLog_(pool, candidate) {
  const candAmt = Math.round(Math.abs(Number(candidate.amount) || 0));
  const candDate = String(candidate.date || "").trim().slice(0, 10);
  if (!candAmt || !/^\d{4}-\d{2}-\d{2}$/.test(candDate)) return -1;

  let bestIdx = -1;
  let bestDiff = Infinity;
  for (let i = 0; i < pool.length; i++) {
    const p = pool[i];
    if (p.used || p.amount !== candAmt) continue;
    if (p.source === candidate.source) continue;
    const diff = daysBetweenIsoDates_(p.date, candDate);
    if (diff > 3) continue;
    const sameVendor = vendorsLookSimilar_(p.vendor, candidate.vendor);
    const sameDayAndCategory = diff === 0 && p.sheet === candidate.sheet && p.category === candidate.category;
    if ((sameVendor || sameDayAndCategory) && diff < bestDiff) {
      bestIdx = i;
      bestDiff = diff;
    }
  }
  return bestIdx;
}

function filterOutDuplicateEntries_(existingLogs, entries) {
  const pool = buildLogDedupPool_(existingLogs);
  const normalized = entries.map(entry => ({
    entry,
    date: String(entry.date || "").trim().slice(0, 10),
    amount: Math.round(Math.abs(Number(entry.amount) || 0)),
    vendor: String(entry.vendor || "Bankimport").trim(),
    normVendor: normalizeVendorText_(entry.vendor || "Bankimport"),
    sheet: String(entry.sheet || "").trim(),
    category: String(entry.category || "").trim(),
    source: String(entry.source || "CSV").trim()
  }));

  const isDup = new Array(normalized.length).fill(false);

  // Pass 1: Exakt träff (samma datum, samma belopp, samma normaliserade beskrivning;
  // eller identisk datumstämplad korttext inom ±5 dagar för äldre Skandia-importer)
  normalized.forEach((c, i) => {
    if (!c.amount || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) return;
    const hasDatePrefix = /^\d{4} \d{2} \d{2}\b/.test(c.normVendor);
    const idx = pool.findIndex(p =>
      !p.used &&
      p.amount === c.amount &&
      p.normVendor === c.normVendor &&
      (p.date === c.date || (hasDatePrefix && daysBetweenIsoDates_(p.date, c.date) <= 5))
    );
    if (idx !== -1) {
      pool[idx].used = true;
      isDup[i] = true;
    }
  });

  // Pass 2: Källöverskridande träff (t.ex. Gmail/Webapp mot CSV inom ±3 dagar)
  normalized.forEach((c, i) => {
    if (isDup[i]) return;
    const idx = findMatchingCrossSourceLog_(pool, c);
    if (idx !== -1) {
      pool[idx].used = true;
      isDup[i] = true;
    }
  });

  const kept = [];
  let skippedDuplicates = 0;
  normalized.forEach((c, i) => {
    if (isDup[i]) skippedDuplicates++;
    else kept.push(c.entry);
  });

  return { kept, skippedDuplicates };
}

/**
 * Skapar fliken "Regler" i senaste kalkylarket så att nya Gmail-leverantörer kan
 * läggas till direkt i Sheets utan att ändra kod.
 */
function setupRulesSheet() {
  const years = getConfiguredYears();
  if (!years.length) throw new Error("Inga kalkylark konfigurerade.");
  const latestYear = years[years.length - 1];
  const ss = openSpreadsheetSafe(SPREADSHEET_IDS[latestYear], latestYear);
  const sheet = getOrCreateRulesSheet(ss);
  Logger.log(`Fliken "${RULES_SHEET_NAME}" är redo i ${latestYear}-arket (${sheet.getLastRow()} rader).`);
}

function getOrCreateRulesSheet(ss) {
  let sheet = ss.getSheetByName(RULES_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(RULES_SHEET_NAME);
    sheet.appendRow([
      "Avsändare",
      "Ämne innehåller",
      "Text innehåller",
      "Belopps-regex",
      "Valuta",
      "Leverantör",
      "Flik",
      "Kategori",
      "Läge",
      "Aktiv"
    ]);
    sheet.appendRow([
      "noreply@exempel.se",
      "kvitto",
      "",
      "Totalt:\\s*([\\d\\s]+[,.]\\d{2})\\s*kr",
      "SEK",
      "Exempelbutik",
      "Privatekonomi",
      "Övriga inköp",
      "add",
      false
    ]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function loadCustomGmailRules() {
  const rules = [];
  const years = getConfiguredYears().slice().reverse();
  for (let i = 0; i < years.length; i++) {
    try {
      const ss = openSpreadsheetSafe(SPREADSHEET_IDS[years[i]], years[i]);
      const sheet = ss.getSheetByName(RULES_SHEET_NAME);
      if (!sheet) continue;
      const values = sheet.getDataRange().getValues();
      for (let r = 1; r < values.length; r++) {
        const row = values[r];
        const activeRaw = row[9];
        const isActive = activeRaw === true || String(activeRaw).trim().toUpperCase() === "TRUE" || String(activeRaw).trim().toUpperCase() === "JA";
        if (!isActive) continue;
        rules.push({
          from: String(row[0] || "").trim(),
          subject: String(row[1] || "").trim(),
          body: String(row[2] || "").trim(),
          amountRegex: String(row[3] || "").trim(),
          currency: String(row[4] || "SEK").trim(),
          vendor: String(row[5] || "").trim(),
          sheet: String(row[6] || "Privatekonomi").trim(),
          category: String(row[7] || "Övriga inköp").trim(),
          mode: String(row[8] || "add").trim().toLowerCase()
        });
      }
      if (rules.length > 0) break;
    } catch (_) {}
  }
  return rules;
}

// ============================================================================
// 4. AKTIVERA VECKOTRIGGER, FÖRBERED 2027-ARKET & FLYTTA TILL MAPP
// ============================================================================

/**
 * Skapar en automatisk trigger som kör importExpensesFromGmail varje söndag kl. 20:00.
 * Förbereder även 2027-arket, skapar Regler-fliken och flyttar arken till Drive-mappen.
 */
function setupWeeklyTrigger() {
  prepare2027Sheet();
  setupRulesSheet();
  moveSheetsToBudgetFolder();

  const existing = ScriptApp.getProjectTriggers();
  existing.forEach(trigger => {
    if (trigger.getHandlerFunction() === "importExpensesFromGmail") {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  ScriptApp.newTrigger("importExpensesFromGmail")
    .timeBased()
    .onWeekDay(ScriptApp.WeekDay.SUNDAY)
    .atHour(20)
    .create();

  Logger.log("Veckotrigger skapad: importExpensesFromGmail körs nu varje söndag kl. 20:00.");
}

function prepare2027Sheet() {
  const id2027 = SPREADSHEET_IDS["2027"];
  if (!id2027 || id2027.startsWith("KLISTRA_IN")) {
    throw new Error("Kalkylarks-ID saknas för 2027.");
  }

  const ss = openSpreadsheetSafe(id2027, "2027");

  const privSheet = ss.getSheetByName("Privatekonomi");
  if (privSheet) {
    const res1 = ensureRowInSheet(privSheet, "Hämtmat (Foodora / Wolt)", "Mat & dagligvaror");
    Logger.log("2027 Privatekonomi - Hämtmat (Foodora / Wolt): " + res1.status);
  }

  const aboSheet = ss.getSheetByName("Abonnemang");
  if (aboSheet) {
    const res2 = ensureRowInSheet(aboSheet, "Foodora PRO", "Amazon Prime");
    Logger.log("2027 Abonnemang - Foodora PRO: " + res2.status);
  }
}

function ensureRowInSheet(sheet, newRowName, anchorRowName) {
  const values = sheet.getDataRange().getValues();
  const lastCol = sheet.getLastColumn();

  for (let r = 0; r < values.length; r++) {
    if (String(values[r][0]).trim().toLowerCase() === newRowName.toLowerCase()) {
      return { added: false, status: "fanns redan" };
    }
  }

  const monthCols = [];
  for (let r = 0; r < values.length; r++) {
    if (values[r].some(c => String(c).trim() === "Jan")) {
      MONTHS.forEach(m => {
        const idx = values[r].findIndex(c => String(c).trim() === m);
        if (idx !== -1) monthCols.push(idx + 1);
      });
      break;
    }
  }

  let anchorRowIndex = -1;
  for (let r = 0; r < values.length; r++) {
    if (String(values[r][0]).trim().toLowerCase() === anchorRowName.toLowerCase()) {
      anchorRowIndex = r;
      break;
    }
  }
  if (anchorRowIndex === -1) {
    for (let r = 1; r < values.length; r++) {
      if (String(values[r][0]).trim().toUpperCase().startsWith("SUMMA")) {
        anchorRowIndex = r - 1;
        break;
      }
    }
  }
  if (anchorRowIndex === -1) {
    return { added: false, status: 'hittade inte ankar-raden "' + anchorRowName + '"' };
  }

  const anchorRowNum = anchorRowIndex + 1;
  sheet.insertRowAfter(anchorRowNum);
  const newRowNum = anchorRowNum + 1;

  const sourceRange = sheet.getRange(anchorRowNum, 1, 1, lastCol);
  const targetRange = sheet.getRange(newRowNum, 1, 1, lastCol);
  sourceRange.copyTo(targetRange, SpreadsheetApp.CopyPasteType.PASTE_NORMAL, false);

  sheet.getRange(newRowNum, 1).setValue(newRowName);
  monthCols.forEach(col => sheet.getRange(newRowNum, col).clearContent());

  const updatedValues = sheet.getDataRange().getValues();
  for (let r = newRowNum; r < Math.min(updatedValues.length, newRowNum + 15); r++) {
    const label = String(updatedValues[r][0]).trim().toUpperCase();
    if (label.startsWith("SUMMA")) {
      const sumRowNum = r + 1;
      const endRefRegex = new RegExp("(:[A-Z]+)" + anchorRowNum + "\\b", "g");
      for (let col = 2; col <= lastCol; col++) {
        const cell = sheet.getRange(sumRowNum, col);
        const formula = cell.getFormula();
        if (formula) {
          const newFormula = formula.replace(endRefRegex, "$1" + newRowNum);
          if (newFormula !== formula) {
            cell.setFormula(newFormula);
          }
        }
      }
      break;
    }
  }

  return { added: true, status: "infogad på rad " + newRowNum };
}

function moveSheetsToBudgetFolder() {
  let targetFolder = null;
  const preferred = DriveApp.getFoldersByName(BUDGET_FOLDER_NAME);
  if (preferred.hasNext()) {
    targetFolder = preferred.next();
  } else {
    const legacy = DriveApp.getFoldersByName(LEGACY_BUDGET_FOLDER_NAME);
    targetFolder = legacy.hasNext() ? legacy.next() : DriveApp.createFolder(BUDGET_FOLDER_NAME);
  }

  getConfiguredYears().forEach(year => {
    const id = SPREADSHEET_IDS[year];
    try {
      const file = DriveApp.getFileById(id);
      file.moveTo(targetFolder);
      Logger.log("Flyttade " + year + '-arket ("' + file.getName() + '") till mappen "' + targetFolder.getName() + '".');
    } catch (err) {
      Logger.log("Kunde inte flytta " + year + "-arket (" + id + "): " + err.message);
    }
  });
}

// ============================================================================
// 5. SHEETS-OPERATIONER (RADER, BELOPP, LOGG, BUDGET, KOPIERING & BATCH)
// ============================================================================

function isProtectedRowName(name) {
  const upper = String(name || "").trim().toUpperCase();
  return (
    upper.startsWith("SUMMA") ||
    upper.startsWith("TOTALA") ||
    upper.startsWith("KVAR") ||
    upper.startsWith("SPARANDEGRAD") ||
    upper.startsWith("SAMMANFATTNING") ||
    upper === "INKOMSTER" ||
    upper === "BOENDE & RÄKNINGAR" ||
    upper === "VARDAGSUTGIFTER" ||
    upper === "SPARANDE" ||
    upper.indexOf("(FRÅN BIL)") !== -1 ||
    upper.indexOf("(FRÅN ABONNEMANG)") !== -1
  );
}

function addRowToSheet(year, sheetName, newRowName, sectionId) {
  const id = SPREADSHEET_IDS[String(year)];
  if (!id || id.startsWith("KLISTRA_IN")) {
    throw new Error("Kalkylarks-ID saknas för år " + year);
  }

  const ss = openSpreadsheetSafe(id, year);
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error("Hittade inte fliken: " + sheetName);

  const cleanName = String(newRowName).trim();
  if (!cleanName) throw new Error("Radnamnet kan inte vara tomt.");

  const sectionSumMap = {
    "inkomster": "SUMMA INKOMSTER",
    "boende": "SUMMA BOENDE",
    "vardag": "SUMMA VARDAG",
    "sparande": "SUMMA SPARANDE"
  };

  let targetSumPrefix = "SUMMA";
  if (sheetName === "Privatekonomi" && sectionSumMap[sectionId]) {
    targetSumPrefix = sectionSumMap[sectionId];
  } else if (sheetName === "Abonnemang") {
    targetSumPrefix = "SUMMA ABONNEMANG";
  } else if (sheetName === "Bil") {
    targetSumPrefix = "SUMMA BIL";
  }

  const values = sheet.getDataRange().getValues();
  let anchorRowName = "";

  for (let r = 1; r < values.length; r++) {
    const label = String(values[r][0]).trim().toUpperCase();
    if (label.startsWith(targetSumPrefix)) {
      anchorRowName = String(values[r - 1][0]).trim();
      break;
    }
  }

  return ensureRowInSheet(sheet, cleanName, anchorRowName || cleanName);
}

function deleteRowFromSheet(year, sheetName, rowName) {
  const id = SPREADSHEET_IDS[String(year)];
  if (!id || id.startsWith("KLISTRA_IN")) {
    throw new Error("Kalkylarks-ID saknas för år " + year);
  }

  const ss = openSpreadsheetSafe(id, year);
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error("Hittade inte fliken: " + sheetName);

  const cleanName = String(rowName).trim();
  if (isProtectedRowName(cleanName)) {
    throw new Error('Raden "' + cleanName + '" är skyddad och kan inte tas bort.');
  }

  const values = sheet.getDataRange().getValues();
  let headerRowIndex = -1;
  for (let r = 0; r < values.length; r++) {
    if (values[r].some(c => String(c).trim() === "Jan")) {
      headerRowIndex = r;
      break;
    }
  }

  const targetNorm = cleanName.toLowerCase().replace(/\s+/g, " ");
  let targetRowIndex = -1;
  for (let r = Math.max(headerRowIndex + 1, 0); r < values.length; r++) {
    const cell0 = String(values[r][0] || "").trim().toLowerCase().replace(/\s+/g, " ");
    const cell1 = String(values[r][1] || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (cell0 === targetNorm || (!cell0 && cell1 === targetNorm)) {
      targetRowIndex = r;
      break;
    }
  }

  if (targetRowIndex === -1) {
    throw new Error('Hittade inte raden "' + cleanName + '" i fliken "' + sheetName + '" (' + year + ').');
  }

  try {
    sheet.deleteRow(targetRowIndex + 1);
  } catch (err) {
    throw new Error('Kunde inte ta bort raden "' + cleanName + '" i ' + sheetName + ' (' + year + '): ' + err.message);
  }
  return { deleted: true, year, sheet: sheetName, category: cleanName };
}

function writeExpenseToSheet(year, sheetName, category, month, amount, mode) {
  const id = SPREADSHEET_IDS[String(year)];
  if (!id || id.startsWith("KLISTRA_IN")) {
    throw new Error("Kalkylarks-ID saknas för år " + year);
  }

  const ss = openSpreadsheetSafe(id, year);
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) throw new Error("Hittade inte fliken: " + sheetName);

  const values = sheet.getDataRange().getValues();
  let headerRowIndex = -1;
  let monthColIndex = -1;

  for (let r = 0; r < values.length; r++) {
    const idx = values[r].findIndex(cell => String(cell).trim() === month);
    if (idx !== -1) {
      headerRowIndex = r;
      monthColIndex = idx;
      break;
    }
  }
  if (monthColIndex === -1) throw new Error("Hittade inte månadskolumnen: " + month);

  const targetNorm = String(category).trim().toLowerCase();
  let targetRowIndex = -1;
  for (let r = headerRowIndex + 1; r < values.length; r++) {
    if (String(values[r][0]).trim().toLowerCase() === targetNorm) {
      targetRowIndex = r;
      break;
    }
  }
  if (targetRowIndex === -1) throw new Error(`Hittade inte raden "${category}" i fliken "${sheetName}" (${year})`);

  const cell = sheet.getRange(targetRowIndex + 1, monthColIndex + 1);
  const currentVal = Number(cell.getValue()) || 0;
  const newVal = mode === "add" ? currentVal + Number(amount) : Number(amount);
  cell.setValue(Math.round(newVal * 100) / 100);

  return { year, sheet: sheetName, category, month, previous: currentVal, current: newVal };
}

/**
 * Kopierar fasta poster från källmånad till en eller flera målmånader i en operation.
 */
function copyMonthEntries(year, payload) {
  const sourceYear = String(payload.sourceYear || year);
  const sourceMonth = payload.sourceMonth;
  const targetMonths = Array.isArray(payload.targetMonths) ? payload.targetMonths : [];
  const items = Array.isArray(payload.items) ? payload.items : [];
  const onlyIfEmpty = payload.onlyIfEmpty !== false;

  if (!sourceMonth || !MONTHS.includes(sourceMonth) || !targetMonths.length) {
    throw new Error("Källmånad och minst en målmånad krävs.");
  }

  const sourceSs = openSpreadsheetSafe(SPREADSHEET_IDS[sourceYear], sourceYear);
  const targetSs = sourceYear === String(year) ? sourceSs : openSpreadsheetSafe(SPREADSHEET_IDS[String(year)], year);

  const bySheet = {};
  items.forEach(it => {
    if (!it.sheet || !it.category) return;
    bySheet[it.sheet] = bySheet[it.sheet] || new Set();
    bySheet[it.sheet].add(it.category.trim().toLowerCase());
  });

  let copiedCells = 0;

  Object.keys(bySheet).forEach(sheetName => {
    const srcSheet = sourceSs.getSheetByName(sheetName);
    const dstSheet = targetSs.getSheetByName(sheetName);
    if (!srcSheet || !dstSheet) return;

    const srcValues = srcSheet.getDataRange().getValues();
    const dstValues = dstSheet.getDataRange().getValues();

    const srcMap = buildMonthColMap(srcValues);
    const dstMap = buildMonthColMap(dstValues);
    if (srcMap.headerRow === -1 || dstMap.headerRow === -1) return;

    const srcMonthCol = srcMap.monthCols[sourceMonth];
    if (srcMonthCol === undefined) return;

    const srcRowLookup = {};
    for (let r = srcMap.headerRow + 1; r < srcValues.length; r++) {
      const label = String(srcValues[r][0] || "").trim().toLowerCase();
      if (label) srcRowLookup[label] = Number(srcValues[r][srcMonthCol]) || 0;
    }

    for (let r = dstMap.headerRow + 1; r < dstValues.length; r++) {
      const label = String(dstValues[r][0] || "").trim();
      const norm = label.toLowerCase();
      if (!bySheet[sheetName].has(norm)) continue;

      const srcVal = srcRowLookup[norm] || 0;
      if (srcVal === 0) continue;

      targetMonths.forEach(tm => {
        const dstCol = dstMap.monthCols[tm];
        if (dstCol === undefined) return;
        const currentVal = Number(dstValues[r][dstCol]) || 0;
        if (onlyIfEmpty && currentVal !== 0) return;

        dstSheet.getRange(r + 1, dstCol + 1).setValue(srcVal);
        copiedCells++;
      });
    }
  });

  if (copiedCells > 0) {
    appendLogEntry(year, {
      id: generateLogId(),
      date: new Date(),
      vendor: `Kopierade ${copiedCells} fasta poster (${sourceMonth} → ${targetMonths.join(", ")})`,
      sheet: "Privatekonomi",
      category: "Kopiering",
      month: targetMonths[0],
      amount: 0,
      mode: "set",
      source: "Webapp"
    });
  }

  return { copiedCells, sourceMonth, targetMonths };
}

function shouldIgnoreBankTransaction_(vendor, amount) {
  const d = String(vendor || "").toLowerCase();
  const absAmt = Math.round(Math.abs(Number(amount) || 0));
  if (!d.includes("swish")) return false;
  if (d.includes("fredrik") && (absAmt === 569 || absAmt === 669)) return true;
  if (d.includes("felicia") && absAmt > 2000) return true;
  return false;
}

/**
 * Importerar en batch med transaktioner (t.ex. från bank-CSV) i ett svep.
 * Tar automatiskt bort dubbletter mot befintliga poster i Logg (både CSV och Gmail/Webapp)
 * samt ignorerade Swish-regler.
 */
function batchImportEntries(year, entries) {
  if (!Array.isArray(entries) || !entries.length) {
    throw new Error("Inga transaktioner att importera.");
  }

  const id = SPREADSHEET_IDS[String(year)];
  if (!id || id.startsWith("KLISTRA_IN")) {
    throw new Error("Kalkylarks-ID saknas för år " + year);
  }

  const ss = openSpreadsheetSafe(id, year);
  const existingLogs = readLogData(ss);
  const allowedEntries = entries.filter(e => !shouldIgnoreBankTransaction_(e.vendor, e.amount));
  const ignoredCount = entries.length - allowedEntries.length;
  const deduped = filterOutDuplicateEntries_(existingLogs, allowedEntries);

  const aggregated = {};
  const logRows = [];

  deduped.kept.forEach(entry => {
    const sheetName = String(entry.sheet || "").trim();
    const category = String(entry.category || "").trim();
    const month = String(entry.month || "").trim();
    const amount = Number(entry.amount);
    if (!sheetName || !category || !MONTHS.includes(month) || isNaN(amount) || amount === 0) return;

    const key = `${sheetName}|||${category}|||${month}`;
    aggregated[key] = (aggregated[key] || 0) + amount;

    logRows.push([
      entry.date || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd"),
      String(entry.vendor || "Bankimport").trim(),
      sheetName,
      category,
      month,
      Math.round(amount),
      "add",
      entry.source || "CSV",
      entry.id || generateLogId(),
      ""
    ]);
  });

  const errors = [];
  Object.keys(aggregated).forEach(key => {
    const parts = key.split("|||");
    try {
      writeExpenseToSheet(year, parts[0], parts[1], parts[2], aggregated[key], "add");
    } catch (err) {
      errors.push(`${parts[0]}/${parts[1]} (${parts[2]}): ${err.message}`);
    }
  });

  if (logRows.length > 0) {
    const logSheet = getOrCreateLogSheet(ss);
    const startRow = logSheet.getLastRow() + 1;
    logSheet.getRange(startRow, 1, logRows.length, 10).setValues(logRows);
  }

  return {
    importedCount: logRows.length,
    skippedDuplicates: deduped.skippedDuplicates,
    errors
  };
}

// ============================================================================
// 6. LOGG-HANTERING (LÄSA, LÄGGA TILL, REDIGERA, TA BORT)
// ============================================================================

function generateLogId() {
  return "log_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
}

function getOrCreateLogSheet(ss) {
  let sheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(LOG_SHEET_NAME);
    sheet.appendRow(["Datum", "Beskrivning / Leverantör", "Flik", "Kategori", "Månad", "Belopp (kr)", "Läge", "Källa", "ID", "GmailID"]);
    sheet.setFrozenRows(1);
  } else {
    // Uppgradera äldre Logg-flikar mjukt med ID- och GmailID-kolumner
    if (sheet.getLastColumn() < 9 || !sheet.getRange(1, 9).getValue()) {
      sheet.getRange(1, 9).setValue("ID");
    }
    if (sheet.getLastColumn() < 10 || !sheet.getRange(1, 10).getValue()) {
      sheet.getRange(1, 10).setValue("GmailID");
    }
  }
  return sheet;
}

function appendLogEntry(year, entry) {
  const id = SPREADSHEET_IDS[String(year)];
  if (!id || id.startsWith("KLISTRA_IN")) return null;

  const ss = openSpreadsheetSafe(id, year);
  const sheet = getOrCreateLogSheet(ss);
  const formattedDate = entry.date instanceof Date && !isNaN(entry.date.getTime())
    ? Utilities.formatDate(entry.date, Session.getScriptTimeZone(), "yyyy-MM-dd")
    : String(entry.date || "");

  const logId = entry.id || generateLogId();
  sheet.appendRow([
    formattedDate,
    entry.vendor || "",
    entry.sheet || "",
    entry.category || "",
    entry.month || "",
    Math.round(Number(entry.amount) || 0),
    entry.mode || "add",
    entry.source || "Webapp",
    logId,
    entry.gmailId || ""
  ]);

  return {
    id: logId,
    rowNumber: sheet.getLastRow(),
    date: formattedDate,
    vendor: entry.vendor || "",
    sheet: entry.sheet || "",
    category: entry.category || "",
    month: entry.month || "",
    amount: Math.round(Number(entry.amount) || 0),
    mode: entry.mode || "add",
    source: entry.source || "Webapp"
  };
}

function findLogRowIndex(values, logId, rowNumber) {
  if (logId && !String(logId).startsWith("row-")) {
    for (let r = 1; r < values.length; r++) {
      if (String(values[r][8] || "").trim() === String(logId).trim()) {
        return r;
      }
    }
  }
  const rn = Number(rowNumber);
  if (rn >= 2 && rn <= values.length) {
    return rn - 1;
  }
  return -1;
}

function deleteLogEntry(year, logId, rowNumber, revert) {
  const ss = openSpreadsheetSafe(SPREADSHEET_IDS[String(year)], year);
  const sheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!sheet) throw new Error("Logg-fliken finns inte.");

  const values = sheet.getDataRange().getValues();
  const idx = findLogRowIndex(values, logId, rowNumber);
  if (idx === -1) throw new Error("Hittade inte loggposten som skulle tas bort.");

  const row = values[idx];
  const entrySheet = String(row[2] || "").trim();
  const entryCat = String(row[3] || "").trim();
  const entryMonth = String(row[4] || "").trim();
  const entryAmount = Number(row[5]) || 0;

  let reverted = false;
  if (revert && entrySheet && entryCat && MONTHS.includes(entryMonth) && entryAmount !== 0) {
    try {
      writeExpenseToSheet(year, entrySheet, entryCat, entryMonth, -entryAmount, "add");
      reverted = true;
    } catch (err) {
      Logger.log("Kunde inte reversera belopp vid radering av loggpost: " + err.message);
    }
  }

  sheet.deleteRow(idx + 1);
  return { deleted: true, reverted, sheet: entrySheet, category: entryCat, month: entryMonth, amount: entryAmount };
}

function editLogEntry(year, payload) {
  const ss = openSpreadsheetSafe(SPREADSHEET_IDS[String(year)], year);
  const sheet = getOrCreateLogSheet(ss);
  if (!sheet || sheet.getLastRow() <= 1) throw new Error("Logg-fliken är tom.");

  const values = sheet.getDataRange().getValues();
  const idx = findLogRowIndex(values, payload.logId, payload.rowNumber);
  if (idx === -1) throw new Error("Hittade inte loggposten som skulle redigeras.");

  const oldRow = values[idx];
  const oldSheet = String(oldRow[2] || "").trim();
  const oldCat = String(oldRow[3] || "").trim();
  const oldMonth = String(oldRow[4] || "").trim();
  const oldAmount = Number(oldRow[5]) || 0;

  const newDate = String(payload.date || "").trim() || formatDateCell(oldRow[0]);
  const newVendor = String(payload.vendor !== undefined ? payload.vendor : oldRow[1]).trim();
  const newSheet = String(payload.sheet || oldSheet).trim();
  const newCat = String(payload.category || oldCat).trim();
  const newMonth = String(payload.month || oldMonth).trim();
  const newAmount = Math.round(Number(payload.amount));

  if (isNaN(newAmount)) throw new Error("Ogiltigt belopp.");

  // Justera belopp i kalkylarket
  const sameCell = oldSheet === newSheet && oldCat === newCat && oldMonth === newMonth;
  if (sameCell) {
    const diff = newAmount - oldAmount;
    if (diff !== 0 && newSheet && newCat && MONTHS.includes(newMonth)) {
      writeExpenseToSheet(year, newSheet, newCat, newMonth, diff, "add");
    }
  } else {
    if (oldSheet && oldCat && MONTHS.includes(oldMonth) && oldAmount !== 0) {
      try {
        writeExpenseToSheet(year, oldSheet, oldCat, oldMonth, -oldAmount, "add");
      } catch (err) {
        Logger.log("Kunde inte subtrahera gammalt belopp: " + err.message);
      }
    }
    if (newSheet && newCat && MONTHS.includes(newMonth) && newAmount !== 0) {
      writeExpenseToSheet(year, newSheet, newCat, newMonth, newAmount, "add");
    }
  }

  const rowNum = idx + 1;
  const existingId = String(oldRow[8] || "").trim() || generateLogId();
  const existingGmailId = String(oldRow[9] || "").trim();
  sheet.getRange(rowNum, 1, 1, 10).setValues([[
    newDate,
    newVendor,
    newSheet,
    newCat,
    newMonth,
    newAmount,
    String(oldRow[6] || "add"),
    String(oldRow[7] || "Webapp"),
    existingId,
    existingGmailId
  ]]);

  return {
    updated: true,
    logEntry: {
      id: existingId,
      rowNumber: rowNum,
      date: newDate,
      vendor: newVendor,
      sheet: newSheet,
      category: newCat,
      month: newMonth,
      amount: newAmount,
      mode: String(oldRow[6] || "add"),
      source: String(oldRow[7] || "Webapp")
    }
  };
}

function readLogData(ss) {
  const sheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!sheet) return [];

  const values = sheet.getDataRange().getValues();
  if (values.length <= 1) return [];

  const items = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    if (!row[1] && !row[3] && !row[5]) continue;

    items.push({
      id: String(row[8] || "").trim() || ("row-" + (r + 1)),
      rowNumber: r + 1,
      date: formatDateCell(row[0]),
      vendor: String(row[1] || "").trim(),
      sheet: String(row[2] || "").trim(),
      category: String(row[3] || "").trim(),
      month: String(row[4] || "").trim(),
      amount: Number(row[5]) || 0,
      mode: String(row[6] || "add").trim(),
      source: String(row[7] || "Sheets").trim()
    });
  }
  return items;
}

// ============================================================================
// 7. BUDGETMÅL (FLIKEN "Budget")
// ============================================================================

function getOrCreateBudgetSheet(ss) {
  let sheet = ss.getSheetByName(BUDGET_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(BUDGET_SHEET_NAME);
    sheet.appendRow(["Flik", "Kategori", "Månadsbudget (kr)"]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readBudgetData(ss) {
  const sheet = ss.getSheetByName(BUDGET_SHEET_NAME);
  if (!sheet) return null;
  const map = { Privatekonomi: {}, Abonnemang: {}, Bil: {} };

  const values = sheet.getDataRange().getValues();
  for (let r = 1; r < values.length; r++) {
    const sh = String(values[r][0] || "").trim();
    const cat = String(values[r][1] || "").trim();
    const limit = Number(values[r][2]) || 0;
    if (!sh || !cat || limit <= 0) continue;
    map[sh] = map[sh] || {};
    map[sh][cat] = limit;
  }
  return map;
}

function saveBudgetsToSheet(year, budgets) {
  const ss = openSpreadsheetSafe(SPREADSHEET_IDS[String(year)], year);
  const sheet = getOrCreateBudgetSheet(ss);
  const existing = readBudgetData(ss) || { Privatekonomi: {}, Abonnemang: {}, Bil: {} };

  budgets.forEach(item => {
    const sh = String(item.sheet || "").trim();
    const cat = String(item.category || "").trim();
    const amount = Math.round(Number(item.amount) || 0);
    if (!sh || !cat) return;
    existing[sh] = existing[sh] || {};
    if (amount > 0) {
      existing[sh][cat] = amount;
    } else {
      delete existing[sh][cat];
    }
  });

  const rows = [["Flik", "Kategori", "Månadsbudget (kr)"]];
  Object.keys(existing).forEach(sh => {
    Object.keys(existing[sh]).forEach(cat => {
      rows.push([sh, cat, existing[sh][cat]]);
    });
  });

  sheet.clearContents();
  sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  return { saved: true, count: rows.length - 1, budgets: existing };
}

// ============================================================================
// 8. LÄSA FLIKDATA MED SEKTIONSDETEKTERING & HJÄLPFUNKTIONER
// ============================================================================

function buildMonthColMap(values) {
  let headerRow = -1;
  const monthCols = {};
  for (let r = 0; r < values.length; r++) {
    if (values[r].some(c => String(c).trim() === "Jan")) {
      headerRow = r;
      MONTHS.forEach(m => {
        const idx = values[r].findIndex(c => String(c).trim() === m);
        if (idx !== -1) monthCols[m] = idx;
      });
      break;
    }
  }
  return { headerRow, monthCols };
}

function detectSectionFromHeading(label) {
  const u = String(label || "").trim().toUpperCase();
  if (u === "INKOMSTER" || u.startsWith("SUMMA INKOMSTER")) return "inkomster";
  if (u.startsWith("BOENDE") || u.startsWith("SUMMA BOENDE")) return "boende";
  if (u.startsWith("VARDAG") || u.startsWith("SUMMA VARDAG")) return "vardag";
  if (u === "SPARANDE" || u.startsWith("SUMMA SPARANDE")) return "sparande";
  if (u.startsWith("SAMMANFATTNING") || u.startsWith("RESULTAT")) return "summary";
  return null;
}

/**
 * Läser ut alla rader med månadsbelopp (Jan–Dec) och inkluderar sektionstillhörighet
 * för fliken Privatekonomi, baserat på sektionsrubriker och SUMMA-rader i arket.
 */
function readSheetData(sheet, sheetName) {
  const values = sheet.getDataRange().getValues();
  const rows = [];
  const { headerRow, monthCols } = buildMonthColMap(values);
  if (headerRow === -1) return rows;

  const isPrivate = (sheetName || sheet.getName()) === "Privatekonomi";

  // Steg 1: För Privatekonomi, mappa varje rad till närmaste efterföljande SUMMA-sektion
  const rowSectionBySum = {};
  if (isPrivate) {
    let pendingRows = [];
    for (let r = headerRow + 1; r < values.length; r++) {
      const label = String(values[r][0] || "").trim();
      const upper = label.toUpperCase();
      if (!label) continue;

      if (upper.startsWith("SUMMA")) {
        const sec = detectSectionFromHeading(upper);
        if (sec) {
          pendingRows.forEach(pr => { rowSectionBySum[pr] = sec; });
        }
        pendingRows = [];
      } else if (detectSectionFromHeading(upper) === "summary") {
        pendingRows = [];
      } else {
        pendingRows.push(r);
      }
    }
  }

  // Steg 2: Läs rader och hoppa över rena tomma sektionsrubriker
  let currentHeadingSection = null;
  for (let r = headerRow + 1; r < values.length; r++) {
    const label = String(values[r][0] || "").trim();
    if (!label) continue;

    const monthly = {};
    let hasAnyMonthCellValue = false;
    MONTHS.forEach(m => {
      const colIdx = monthCols[m];
      const raw = colIdx !== undefined ? values[r][colIdx] : "";
      if (raw !== "" && raw !== null && raw !== undefined) hasAnyMonthCellValue = true;
      monthly[m] = typeof raw === "number" ? raw : (parseFloat(String(raw).replace(/[^\d.-]/g, "")) || 0);
    });

    const headingSec = isPrivate ? detectSectionFromHeading(label) : null;
    const upperLabel = label.toUpperCase();
    if (isPrivate && upperLabel.startsWith("SUMMA")) {
      currentHeadingSection = null;
    }
    if (isPrivate && (upperLabel.startsWith("TRANSPORTER OCH ABONNEMANG") || upperLabel.startsWith("FYLL I BLÅ CELLER"))) {
      continue;
    }
    if (isPrivate && headingSec && !upperLabel.startsWith("SUMMA") && !hasAnyMonthCellValue) {
      currentHeadingSection = headingSec;
      continue; // Hoppa över ren sektionsrubrik (t.ex. "INKOMSTER", "BOENDE & RÄKNINGAR")
    }

    const rowObj = { category: label, values: monthly };
    if (isPrivate) {
      rowObj.section = rowSectionBySum[r] || currentHeadingSection || "";
    }
    rows.push(rowObj);
  }

  return rows;
}

function openSpreadsheetSafe(id, year) {
  if (!id || id.startsWith("KLISTRA_IN")) {
    throw new Error("Kalkylarks-ID saknas för år " + year);
  }
  try {
    return SpreadsheetApp.openById(id);
  } catch (err) {
    throw new Error("Kunde inte öppna kalkylarket för " + year + " (" + id + "). Kontrollera att det är ett Google Kalkylark (inte .xlsx) och att kontot har behörighet.");
  }
}

function formatDateCell(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  return String(val || "").trim();
}

function extractNumber(text, regex) {
  const match = text.match(regex);
  return match ? parseSwedishNumber(match[1]) : null;
}

function parseSwedishNumber(raw) {
  if (!raw) return null;
  const cleaned = String(raw).replace(/\s+/g, "").replace(/\u00A0/g, "").replace(",", ".");
  const num = parseFloat(cleaned);
  return isNaN(num) ? null : num;
}

function getOrCreateLabel(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function sendSummaryEmail(importedItems, skippedItems) {
  const recipient = Session.getActiveUser().getEmail();
  if (!recipient) return;

  const total = importedItems.reduce((sum, item) => sum + item.amount, 0);
  const lines = [
    `Hej! Din Gmail-import har bokfört ${importedItems.length} nya utgifter (totalt ${total} kr):`,
    ""
  ];

  importedItems.forEach(item => {
    lines.push(`• ${item.date} – ${item.vendor}: ${item.amount} kr → ${item.sheet} / ${item.category} (${item.month})`);
  });

  if (skippedItems.length > 0) {
    lines.push("", "Noteringar / hoppade över:");
    skippedItems.forEach(s => lines.push(`• ${s}`));
  }

  MailApp.sendEmail({
    to: recipient,
    subject: `Privatekonomi: ${importedItems.length} nya utgifter bokförda (${total} kr)`,
    body: lines.join("\n")
  });
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
