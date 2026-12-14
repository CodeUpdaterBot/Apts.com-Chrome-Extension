// chrome-extension/popup.js
//
// REWRITTEN for the 2026 apartments.com Payments redesign.
//
// WHY THIS WAS NECESSARY: apartments.com replaced the Payments page wholesale.
// Every selector the old extractor relied on is gone from the new DOM:
//
//   old selector                              occurrences in new page
//   h2.card__title                                           0
//   div.colored-left-border                                  0
//   span.text-semibold                                       0
//   [data-bind="..."]                                        0
//   ol.list-container                                        0
//   div.card-body                                            0
//   span[data-bind*="summaryRentRequest()..."]               0
//   [data-bind*="displayAmount"]                             0
//
// The single fatal line required a trailing period:
//     span.textContent.trim() !== "Payment is due."
// but the new page renders "Payment is due" with NO period, so it rejected
// every lease and the popup always reported "No outstanding balances found."
//
// The new page (payments.apartments.com/rent-collections/current-and-upcoming)
// is Tailwind-based and exposes stable test hooks instead. This version is built
// on those, so it survives cosmetic restyles:
//
//   section[data-lease-id]                    one per lease
//   [data-testid="ledger-balance-helper"]     "Payment is due" / "No payment is due"
//   [data-testid="recent-payment-status"]     "Completed" / "In Progress"
//   [data-testid="recent-payment-amount"]     ($300.00)
//   h2 (inside the property card)             the address
//   section > a (the lease header)            unit + tenant names + lease period
//
// Verified against the real saved page (Rele-20261209.2, 29 leases) by running
// this exact function in jsdom - see Hermes-Control/tools/apts-extract-test.js.
// Two traps that page sets, both handled below:
//   1. hrefs are ABSOLUTE, so a 'a[href^="/lease/"]' fallback never matches.
//   2. a whole-house lease renders ONE name span and no unit divider, so the
//      old "Unknown Unit" default produced a fake unit.

let scrapedItems = [];

document.addEventListener("DOMContentLoaded", async () => {
  const listEl      = document.getElementById("list");
  const themeBtn    = document.getElementById("theme-toggle");
  const downloadBtn = document.getElementById("download-csv");
  const shareBtn    = document.getElementById("share-btn");

  /* ---------------------------  THEME TOGGLE  --------------------------- */
  let theme = localStorage.getItem("theme") || "light";
  document.documentElement.setAttribute("data-theme", theme);
  themeBtn.textContent = theme === "light" ? "🌙" : "☀️";

  themeBtn.addEventListener("click", () => {
    theme = theme === "light" ? "dark" : "light";
    localStorage.setItem("theme", theme);
    document.documentElement.setAttribute("data-theme", theme);
    themeBtn.textContent = theme === "light" ? "🌙" : "☀️";
    themeBtn.classList.add("rotating");
    setTimeout(() => themeBtn.classList.remove("rotating"), 120);
  });

  /* ---------------------------  CSV HELPERS  ---------------------------- */
  const buildCsv = (items) => {
    // The original seven columns keep their exact names and order, so anything
    // already consuming this CSV keeps working. Lease Period and Due Day are
    // appended at the END, which is safe for positional parsers.
    const headers = [
      "Property",
      "Unit",
      "Tenants",
      "Total Balance",
      "Months Behind",
      "Monthly Rent",
      "In-Progress Payment",
      "Lease Period",
      "Due Day"
    ];
    const escapeCell = (str) => {
      const s = String(str == null ? "" : str).replace(/"/g, '""');
      return /,|"/.test(s) ? `"${s}"` : s;
    };
    const rows = items.map((item) => [
      item.property,
      item.unit,
      item.tenants,
      item.amount,
      item.monthsBehind,
      item.monthlyRent || "",
      item.inProgressAmount || "",
      item.leasePeriod || "",
      item.dueDay || ""
    ]);
    return [headers, ...rows].map((r) => r.map(escapeCell).join(",")).join("\r\n");
  };

  /* ---------------------------  CSV DOWNLOAD  --------------------------- */
  downloadBtn.addEventListener("click", () => {
    if (!scrapedItems.length) return;

    const csvContent = buildCsv(scrapedItems);
    const blob = new Blob([csvContent], { type: "text/csv" });
    const url  = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = "outstanding-balances.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  /* ---------------------------  SHARE (📧)  ------------------------------ */
  shareBtn.addEventListener("click", async () => {
    if (!scrapedItems.length) return;

    shareBtn.classList.add("rotating");
    setTimeout(() => shareBtn.classList.remove("rotating"), 120);

    const csvContent = buildCsv(scrapedItems);
    const file       = new File([csvContent], "outstanding-balances.csv",
                                { type: "text/csv" });

    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: "Outstanding Balances",
          text : "Outstanding balances report attached.",
          files: [file]
        });
        return;
      }

      if ("share" in navigator) {
        await navigator.share({
          title: "Outstanding Balances",
          text : csvContent
        });
        return;
      }

      const mailto = `mailto:?subject=${encodeURIComponent(
        "Outstanding Balances Report"
      )}&body=${encodeURIComponent(csvContent)}`;
      window.open(mailto, "_blank");
    } catch (err) {
      console.error("Share failed:", err);
    }
  });

  /* ---------------------------  SCRAPE TAB  ----------------------------- */
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    listEl.textContent = "No active tab found.";
    return;
  }

  // Fail loudly and usefully rather than pretending there are no balances.
  if (!/apartments\.com/i.test(tab.url || "")) {
    listEl.innerHTML =
      "This tab isn't Apartments.com.<br><br>" +
      "Open <b>Payments</b> in the Apartments.com rental manager, then click this icon again.";
    return;
  }

  chrome.scripting.executeScript(
    { target: { tabId: tab.id }, func: extractDueBalances },
    ([res]) => {
      if (chrome.runtime.lastError) {
        listEl.textContent = "Injection error: " + chrome.runtime.lastError.message;
        return;
      }

      const report = (res && res.result) ? res.result : { items: [], leases: 0, owing: 0 };
      const items  = report.items || [];
      scrapedItems = items;

      listEl.innerHTML = "";
      if (!items.length) {
        // Distinguish "wrong tab" from "everyone has paid up" - the old build
        // showed the same message for both, which is how this bug hid.
        if (!report.leases) {
          listEl.innerHTML =
            "No leases found on this page.<br><br>" +
            "Make sure you're on the Apartments.com <b>Payments</b> tab " +
            "(<i>Current &amp; Upcoming</i>), then click this icon again.";
        } else if (!report.owing) {
          listEl.textContent =
            `Checked ${report.leases} lease(s) - no outstanding balances.`;
        } else {
          listEl.textContent =
            `${report.owing} lease(s) show a balance but could not be read. Please report this.`;
        }
        return;
      }

      const summary = document.createElement("div");
      summary.className = "scan-summary";
      summary.textContent = `${items.length} outstanding of ${report.leases} lease(s) checked`;
      listEl.appendChild(summary);

      items.forEach((item) => addTile(item, tab.id));
    }
  );

  /* ---------------------------  UI TILES  ------------------------------- */
  function addTile(item, tabId) {
    const tile = document.createElement("div");
    tile.className = "tile";
    tile.innerHTML = `
      <div class="lhs">
        <div class="balance-block">
          ${item.emoji}
          <span class="balance">${item.amount}</span>
        </div>
        <div class="months">${item.monthsBehind} behind</div>
        ${item.monthlyRent ? `<div class="monthly-rent">${item.monthlyRent}/mo</div>` : ""}
      </div>
      <div class="rhs">
        <div class="address">${item.property}</div>
        ${item.unit ? `<div class="unit">${item.unit}</div>` : ""}
        ${item.tenants ? `<div class="tenants">${item.tenants}</div>` : ""}
        ${item.leasePeriod ? `<div class="tenants">${item.leasePeriod}</div>` : ""}
        ${item.inProgressAmount
          ? `<div class="in-progress">
               <span class="in-progress-emoji">💸</span>
               <span class="in-progress-text">In-progress payment: ${item.inProgressAmount}</span>
             </div>`
          : ""}
      </div>`;
    tile.addEventListener("click", () => {
      chrome.scripting.executeScript({
        target: { tabId },
        func : scrollToUnitOnPage,
        args : [item.property, item.unit],
        world: "MAIN"
      });
    });
    listEl.appendChild(tile);
  }
});

/* ------------------------------------------------------------------------
   The functions below run inside the PAGE. They must be self-contained:
   chrome.scripting serialises them, so they cannot close over anything
   defined outside their own body.
------------------------------------------------------------------------- */

function extractDueBalances() {
  const clean = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const moneyOf = (s) => {
    const m = String(s || "").match(/-?\$[\d,]+\.\d{2}/);
    return m ? m[0] : null;
  };
  const numOf = (s) => {
    const m = String(s == null ? "" : s).match(/-?\$?\s*([\d,]+(?:\.\d{2})?)/);
    if (!m) return NaN;
    return parseFloat(m[1].replace(/,/g, ""));
  };
  const titleCase = (full) =>
    full.split(" ")
        .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w))
        .join(" ");

  const items = [];

  // One section[data-lease-id] per lease - the new page's stable anchor.
  const sections = Array.from(document.querySelectorAll("section[data-lease-id]"));
  const leaseCount = sections.length;
  let owingCount = 0;

  sections.forEach((sec) => {
    // The new page's stable per-lease identifier - carried through to the
    // report so every row is traceable back to
    // https://payments.apartments.com/lease/<id>
    const leaseId = sec.getAttribute("data-lease-id") || "";

    /* ---- does this lease owe anything? --------------------------------- */
    const helper = sec.querySelector('[data-testid="ledger-balance-helper"]');
    if (!helper) return;

    const helperText = clean(helper.textContent);        // "Payment is due"
    if (!/^(no\s+)?payment is due/i.test(helperText)) return;

    const owes = !/^no\s+payment is due/i.test(helperText);
    if (!owes) return;                                   // outstanding only
    owingCount++;

    /* ---- the balance figure -------------------------------------------- */
    const amountP = helper.closest("p") || helper.parentElement;
    let amount = null;
    if (amountP) {
      const spanWithMoney = Array.from(amountP.querySelectorAll("span"))
        .find((s) => /-?\$[\d,]+\.\d{2}/.test(s.textContent));
      amount = moneyOf(spanWithMoney ? spanWithMoney.textContent : amountP.textContent);
    }
    if (!amount) return;
    const numericBalance = numOf(amount);

    /* ---- lease header: unit, tenants, lease period --------------------- */
    // The header anchor is a DIRECT CHILD of the section. Transaction rows
    // also link to /lease/<id>, so ":scope > a" is what disambiguates them;
    // the fallback therefore has to skip anything inside a [role="row"].
    // NOTE: the live page emits ABSOLUTE hrefs
    // (https://payments.apartments.com/lease/4083185), so match the path
    // fragment and never a leading "/".
    const header = sec.querySelector(":scope > a") ||
                   Array.from(sec.querySelectorAll("a"))
                     .find((a) => /\/lease\/\d+/.test(a.getAttribute("href") || "") &&
                                   !a.closest('[role="row"]'));

    let unit = "";
    let tenants = "";
    let leasePeriod = "";

    if (header) {
      const nameDiv = header.querySelector("div.font-medium") || header;
      const nameSpans = Array.from(nameDiv.querySelectorAll("span"))
        .filter((s) => !/px-badge/.test(s.className));

      // The page separates "Unit 101" from the tenant names with a <span>
      // carrying a border-r divider class - that class is the reliable
      // discriminator, and span count is only the fallback. A lease for a
      // whole house genuinely renders ONE span (just the tenant names), so
      // never invent a unit that the page doesn't show.
      const unitSpan = nameSpans.find((s) => /\bborder-r\b/.test(s.className));

      if (unitSpan) {
        unit    = clean(unitSpan.textContent);
        tenants = clean(nameSpans.filter((s) => s !== unitSpan)
                                 .map((s) => s.textContent).join(", "));
      } else if (nameSpans.length >= 2) {
        unit    = clean(nameSpans[0].textContent);
        tenants = clean(nameSpans.slice(1).map((s) => s.textContent).join(", "));
      } else if (nameSpans.length === 1) {
        tenants = clean(nameSpans[0].textContent);       // lease has no unit
      }

      // e.g. "May 1, 2021 - ongoing (month-to-month)"
      leasePeriod = Array.from(header.querySelectorAll("span"))
        .map((s) => clean(s.textContent))
        .find((t) => /\d{4}\s*[-\u2013]/.test(t)) || "";
    }

    tenants = tenants
      .replace(/\(Invited\)/gi, "")
      .split(",")
      .map((t) => clean(t))
      .filter(Boolean)
      .map(titleCase)
      .join(", ");

    /* ---- property address (the <h2> of the enclosing card) ------------- */
    const card = sec.closest("li") || sec;
    const h2 = card.querySelector("h2");
    const property = h2 ? clean(h2.textContent) : "Unknown Property";

    /* ---- monthly rent, months behind, due day -------------------------- */
    let monthlyRent = null;
    let monthsBehind = "?";
    let behindRatio = null;
    let dueDay = "";

    const rentLabel = Array.from(sec.querySelectorAll("span"))
      .find((s) => /^monthly rent/i.test(clean(s.textContent)));

    if (rentLabel) {
      const rentP = rentLabel.closest("p") || rentLabel.parentElement;
      const rentText = moneyOf(rentP.textContent);
      const rentNum = numOf(rentText);

      if (rentNum) {
        monthlyRent = rentText;
        behindRatio = numericBalance / rentNum;
        let mFmt = behindRatio.toFixed(1);
        if (mFmt.endsWith(".0")) mFmt = mFmt.slice(0, -2);
        monthsBehind = mFmt + " months";
      }

      const dueMatch = clean(rentP.textContent).match(/due on the ([^,]+)/i);
      if (dueMatch) dueDay = clean(dueMatch[1]);
    }

    /* ---- in-progress payments ------------------------------------------ */
    let inProgressAmount = null;
    const table = sec.querySelector('[role="table"]');
    if (table) {
      let total = 0;
      Array.from(table.querySelectorAll('[role="row"]')).forEach((row) => {
        const st = row.querySelector('[data-testid="recent-payment-status"]');
        if (!st || !/in progress/i.test(clean(st.textContent))) return;
        const am = row.querySelector('[data-testid="recent-payment-amount"]');
        if (!am) return;
        const v = numOf(am.textContent);
        if (!isNaN(v)) total += Math.abs(v);
      });
      if (total > 0) inProgressAmount = "$" + Math.round(total).toLocaleString();
    }

    const emoji = (behindRatio !== null && behindRatio > 1) ? "🔴" : "🟢";

    items.push({
      leaseId,
      amount,
      numeric: numericBalance,
      emoji,
      property,
      // "" (not "Unknown Unit") when the page shows no unit - the CSV cell
      // goes empty and the tile just omits the line, which is truthful.
      unit,
      tenants,
      monthsBehind,
      monthlyRent,
      inProgressAmount,
      leasePeriod,
      dueDay
    });
  });

  // De-duplicate defensively, then largest balance first.
  const seen = new Set();
  const unique = items.filter((i) => {
    const k = [i.leaseId, i.property, i.unit, i.tenants, i.amount].join("|");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  unique.sort((a, b) => b.numeric - a.numeric);

  return { items: unique, leases: leaseCount, owing: owingCount };
}

function scrollToUnitOnPage(propertyText, unitText) {
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const propNorm = norm(propertyText);
  const unitNorm = norm(unitText);

  const flash = (el) => {
    if (!el) return;
    el.classList.add("flash-scroll-target");
    setTimeout(() => el.classList.remove("flash-scroll-target"), 1500);
  };

  /* 1. match on the unit inside a lease header -------------------------- */
  const sections = Array.from(document.querySelectorAll("section[data-lease-id]"));
  if (unitNorm && unitNorm !== "unknown unit") {
    // ("" for a whole-house lease - falls through to the address match)
    for (const sec of sections) {
      const header = sec.querySelector(":scope > a");
      if (header && norm(header.textContent).includes(unitNorm)) {
        const card = sec.closest("li") || sec;
        card.scrollIntoView({ behavior: "smooth", block: "center" });
        flash(card);
        return;
      }
    }
  }

  /* 2. fall back to the property address ------------------------------- */
  for (const li of Array.from(document.querySelectorAll("li"))) {
    const h2 = li.querySelector("h2");
    if (h2 && norm(h2.textContent) === propNorm) {
      li.scrollIntoView({ behavior: "smooth", block: "center" });
      flash(li);
      return;
    }
  }
}
