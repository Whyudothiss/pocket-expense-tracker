/**
 * Pocket Gmail adapter — install once in EACH user's own Apps Script project.
 * All examples below are configuration instructions, not verified bank formats.
 * Set Script Properties before running install():
 *   INTAKE_URL  https://YOUR-HOST/api/ingest
 *   INTAKE_TOKEN  (private bank_email token from Connections)
 *   BANK_SENDERS  {"EXACT-REAL-ALERT-SENDER@dbs.com":"dbs"}
 *   ALERT_LABEL  ExpenseTracker/BankAlerts
 * Create a Gmail filter for those exact confirmed bank alert senders and label it.
 * Do not label OTP or other security messages. This script never forwards mail.
 */
function pocketConfig_() {
  var p = PropertiesService.getScriptProperties();
  var url = p.getProperty("INTAKE_URL") || "";
  var token = p.getProperty("INTAKE_TOKEN") || "";
  var configuredSenders = JSON.parse(p.getProperty("BANK_SENDERS") || "{}");
  var senders = {};
  Object.keys(configuredSenders).forEach(function (sender) {
    var address = sender.trim().toLowerCase();
    if (senders[address] && senders[address] !== configuredSenders[sender]) {
      throw new Error(
        "The same bank sender has conflicting provider mappings.",
      );
    }
    senders[address] = configuredSenders[sender];
  });
  if (
    !/^https:\/\/[^/?#]+\/api\/ingest$/.test(url) ||
    !/^[a-f0-9]{64}$/.test(token) ||
    !Object.keys(senders).length
  )
    throw new Error(
      "Configure an HTTPS intake URL, bank-email token and exact real bank senders first.",
    );
  Object.keys(senders).forEach(function (sender) {
    if (
      !/^[^@<>\s]+@(?:dbs\.com|dbs\.com\.sg|posb\.com|posb\.com\.sg|ocbc\.com)$/.test(
        sender,
      ) ||
      ["dbs", "posb", "ocbc"].indexOf(senders[sender]) < 0
    )
      throw new Error(
        "Only exact DBS/POSB/OCBC senders with a dbs/posb/ocbc provider are supported.",
      );
  });
  return {
    properties: p,
    url: url,
    token: token,
    senders: senders,
    label: p.getProperty("ALERT_LABEL") || "ExpenseTracker/BankAlerts",
  };
}

function install() {
  var c = pocketConfig_();
  if (!GmailApp.getUserLabelByName(c.label)) GmailApp.createLabel(c.label);
  // Default to future activity. Set START_AT explicitly for a desired backfill.
  if (!c.properties.getProperty("START_AT"))
    c.properties.setProperty("START_AT", new Date().toISOString());
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "pollBankAlerts") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("pollBankAlerts").timeBased().everyMinutes(1).create();
  pollBankAlerts();
}

function uninstall() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "pollBankAlerts") ScriptApp.deleteTrigger(t);
  });
}

function pocketAuthenticated_(message, sender) {
  var domain = sender.split("@")[1];
  var header = message.getHeader("Authentication-Results") || "";
  // Require Gmail's authentication result and aligned DMARC. Do not treat a
  // matching From display name, SPF alone or a forwarded message as sufficient.
  if (!/^\s*mx\.google\.com;/i.test(header)) return false;
  var escaped = domain.replace(/\./g, "\\.");
  return new RegExp(
    "dmarc=pass[^;]*header\\.from=" + escaped + "(?:[;\\s]|$)",
    "i",
  ).test(header);
}

function pollBankAlerts() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var c = pocketConfig_();
    var started = Date.now();
    var earliest = Date.parse(c.properties.getProperty("START_AT"));
    if (!isFinite(earliest))
      throw new Error("START_AT must be a valid ISO timestamp.");
    var known = c.properties.getProperties();
    var sent = 0;
    var blocked = 0;
    // Recheck a 15-minute overlap without rereading a month's history every
    // minute. A failed/incomplete scan never advances the checkpoint.
    var checkpoint = Date.parse(
      known.LAST_SUCCESSFUL_SCAN_AT || known.START_AT,
    );
    if (!isFinite(checkpoint))
      throw new Error("LAST_SUCCESSFUL_SCAN_AT must be a valid ISO timestamp.");
    var scanFrom = Math.max(earliest, checkpoint - 15 * 60000);
    var query =
      'label:"' +
      c.label.replace(/["\\]/g, "") +
      '" newer_than:30d after:' +
      Math.floor(scanFrom / 1000);
    var complete = false;
    for (
      var offset = 0;
      offset < 1000 && Date.now() - started < 240000;
      offset += 50
    ) {
      var threads = GmailApp.search(query, offset, 50);
      if (!threads.length) {
        complete = true;
        break;
      }
      for (
        var ti = 0;
        ti < threads.length && Date.now() - started < 240000;
        ti++
      ) {
        var messages = threads[ti].getMessages();
        for (var mi = 0; mi < messages.length; mi++) {
          var message = messages[mi];
          var id = message.getId();
          if (known["done:" + id] || message.getDate().getTime() < earliest)
            continue;
          var from = message.getFrom().toLowerCase();
          var match = from.match(/<?([^<>\s]+@[^<>\s]+)>?$/);
          var sender = match ? match[1] : "";
          if (!c.senders[sender] || !pocketAuthenticated_(message, sender)) {
            blocked++;
            continue;
          }
          var subject = message.getSubject();
          var content = message.getPlainBody();
          // Do not send authentication secrets, even to your own tracker.
          if (
            /\b(?:OTP|one[- ]time password|verification code|security code|login code)\b/i.test(
              subject,
            ) ||
            /(?:^|\n)\s*(?:your\s+)?(?:OTP|one[- ]time password|verification code|security code|login code)\s*(?:is\b|:|=)/i.test(
              content,
            ) ||
            /\b(?:OTP|one[- ]time password|verification code|login code)\b.{0,20}\b\d{4,8}\b/i.test(
              content,
            )
          ) {
            c.properties.setProperty("done:" + id, String(Date.now()));
            continue;
          }
          if (subject.length > 240 || content.length > 14000) {
            blocked++;
            continue;
          }
          var payload = {
            version: 1,
            source: "bank_email",
            eventId: "gmail:" + id,
            provider: c.senders[sender],
            sender: sender,
            authenticationPassed: true,
            subject: subject,
            body: content,
            emailReceivedAt: message.getDate().toISOString(),
          };
          // Count UTF-8 bytes, not UTF-16 characters (e.g. Chinese alert text).
          if (
            encodeURIComponent(JSON.stringify(payload)).replace(
              /%[0-9A-F]{2}/g,
              "x",
            ).length > 20000
          ) {
            blocked++;
            continue;
          }
          var response = UrlFetchApp.fetch(c.url, {
            method: "post",
            contentType: "application/json",
            headers: { Authorization: "Bearer " + c.token },
            payload: JSON.stringify(payload),
            muteHttpExceptions: true,
            followRedirects: false,
          });
          var status = response.getResponseCode();
          if (status !== 200 && status !== 201)
            throw new Error(
              "Intake rejected an event (HTTP " +
                status +
                "). Check token, sender checks and app health.",
            );
          var result = JSON.parse(response.getContentText());
          if (["parsed", "review", "excluded"].indexOf(result.outcome) < 0)
            throw new Error(
              "No durable intake acknowledgement. The event will be retried.",
            );
          // A review acknowledgement means the evidence is stored, not that a
          // transaction was invented. Its parser failure is visible in the app.
          c.properties.setProperty("done:" + id, String(Date.now()));
          known["done:" + id] = String(Date.now());
          sent++;
        }
      }
      if (ti < threads.length) break;
      if (threads.length < 50) {
        complete = true;
        break;
      }
    }
    Object.keys(known).forEach(function (key) {
      if (
        key.indexOf("done:") === 0 &&
        Number(known[key]) < Date.now() - 35 * 86400000
      )
        c.properties.deleteProperty(key);
    });
    c.properties.setProperty("LAST_POLL_AT", new Date().toISOString());
    if (complete)
      c.properties.setProperty(
        "LAST_SUCCESSFUL_SCAN_AT",
        new Date(started).toISOString(),
      );
    c.properties.setProperty(
      "LAST_POLL_RESULT",
      "Delivered: " +
        sent +
        "; skipped by sender/authentication/size checks: " +
        blocked +
        (complete ? "" : "; incomplete scan: checkpoint retained"),
    );
  } finally {
    lock.releaseLock();
  }
}
