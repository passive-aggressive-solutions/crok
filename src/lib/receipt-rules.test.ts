import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AMOUNT_DUE_RECEIPT,
  AMOUNT_PAID_RECEIPT,
  AMT_PAID_MASKED_RECEIPT,
  GROK_XAI_RECEIPT,
  LABELED_TOTAL_RECEIPT,
  MULTI_AMOUNT_RECEIPT,
} from "./receipt-fixtures.ts";
import {
  cleanVendor,
  compareReads,
  expenseFieldSuggestions,
  gateModalixRead,
  hasGrandTotal,
  modalixReceiptMode,
  normalizeModalixFacts,
  modalixServesReceipts,
  payableEvidence,
  paymentLineAmounts,
  readReceiptSlip,
  receiptMoneyConflict,
  receiptTotalBlocked,
  reconcileSubtotal,
  reviewVendor,
  stripReceiptVendor,
  suggestionHint,
  taxEvidence,
  toIsoDate,
  trustReceiptRead,
  TOTAL_CONFLICT_REASON,
  TOTAL_REVIEW_REASON,
  TOTAL_REVIEW_SUMMARY,
  TOTAL_SUGGESTED_REASON,
  vendorLegible,
  vendorNeedsPick,
  vendorProblem,
  VENDOR_REVIEW_REASON,
} from "./receipt-rules.ts";

const ACE = `ACE HARDWARE #441
2026-10-0214:18
REG 3CASHIER 14
2in Pvc coupling  6.98
Teflon tape  1.29
Hoseclamp  5.67
SUBTOTAL  13.94
TAX  0.84
TOTAL  14.78
CARD`;

const LUMBER = `2026-10-01
soldtojob26-7164
12 2x4 8ft $54.00
1 Deck screws $9.80
total $63.80 cash
received Mike`;

describe("modalixReceiptMode", () => {
  it("defaults to shadow", () => {
    assert.equal(modalixReceiptMode(undefined), "shadow");
    assert.equal(modalixReceiptMode(""), "shadow");
    assert.equal(modalixReceiptMode("bogus"), "shadow");
  });
  it("reads off and live", () => {
    assert.equal(modalixReceiptMode("off"), "off");
    assert.equal(modalixReceiptMode(" LIVE "), "live");
  });
  it("does not serve receipts on the Modalix in any mode", () => {
    assert.equal(modalixServesReceipts(), false);
  });
});

describe("payableEvidence", () => {
  it("rejects SUBTOTAL when the slip prints a TOTAL", () => {
    assert.equal(hasGrandTotal(ACE), true);
    assert.equal(payableEvidence(13.94, "SUBTOTAL  13.94", ACE), false);
    assert.equal(payableEvidence(14.78, "TOTAL  14.78", ACE), true);
  });
  it("still takes a SUBTOTAL when it is the only total line", () => {
    const raw = "SHOP\nWidget 5.00\nSUBTOTAL 5.00\nCASH";
    assert.equal(hasGrandTotal(raw), false);
    assert.equal(payableEvidence(5, "SUBTOTAL 5.00", raw), true);
  });
  it("keeps the echo and loop guard", () => {
    assert.equal(
      payableEvidence(14.78, "TOTAL 14.78", "Copy every printed line. Do not invent a number."),
      false,
    );
    assert.equal(
      payableEvidence(
        14.78,
        "TOTAL 14.78",
        "Copy every printed line, starting with the shop name, the date, the subtotal, the tax, the total, and how it was paid. Then copy the remaining lines. Keep the words and the amount on the same line. No introduction. Do not invent a number.",
      ),
      false,
    );
    assert.equal(payableEvidence(1, "TOTAL 1.00", "11111111111 TOTAL 1.00"), false);
    assert.equal(payableEvidence(1, "TOTAL 1.00", "AAAAAAAA TOTAL 1.00"), false);
  });
  it("accepts a masked card and rule lines on a clean receipt", () => {
    const masked = `${ACE}\nVISA XXXXXXXXXXXX1234`;
    assert.equal(payableEvidence(14.78, "TOTAL  14.78", masked), true);
    const dashed = "SHELL\nFUEL 40.00\n----------------\nTOTAL 42.40\nCARD";
    assert.equal(payableEvidence(42.4, "TOTAL 42.40", dashed), true);
    const equals = "SHELL\nFUEL 40.00\n================\nTOTAL 42.40\nCARD";
    assert.equal(payableEvidence(42.4, "TOTAL 42.40", equals), true);
    const ruled = `SHOP\n${"─".repeat(16)}\n${".".repeat(12)}\n${"_".repeat(10)}\nTOTAL 9.00\nCASH`;
    assert.equal(payableEvidence(9, "TOTAL 9.00", ruled), true);
  });
  it("does not treat an ordinary line with those words as a prompt echo", () => {
    const raw = "ACE HARDWARE\nprinted line tape 3.50\nDo not invent a number of nails 2.00\nmerchant line VISA\nTOTAL 14.78\nCARD";
    assert.equal(payableEvidence(14.78, "TOTAL 14.78", raw), true);
    const echoed = "ACE HARDWARE #441\nCopy every printed line. Do not invent a number.\nTOTAL 14.78\nCARD";
    assert.equal(payableEvidence(14.78, "TOTAL 14.78", echoed), true);
  });
  it("keeps a long receipt that ends in TOTAL", () => {
    const items = Array.from({ length: 40 }, (_, i) => `Board ${i + 1}  1.25`);
    const raw = [
      "HARBOR LUMBER",
      "2026-10-02",
      ...items,
      "----------------",
      "================",
      "VISA XXXXXXXXXXXX1234",
      "SUBTOTAL  50.00",
      "TAX  3.00",
      "TOTAL  53.00",
    ].join("\n");
    assert.equal(payableEvidence(53, "TOTAL  53.00", raw), true);
    assert.equal(payableEvidence(50, "SUBTOTAL  50.00", raw), false);
  });
  it("handwritten total line", () => {
    assert.equal(payableEvidence(63.8, "total $63.80 cash", LUMBER), true);
  });
  it("accepts a shaded-slip total with a masked AmEx", () => {
    const raw = [
      "THORNTONS #95",
      "09/25/26",
      "2x FIREWOOD 8.99",
      "SUBTOTAL 17.98",
      "TAX 1.08",
      "TOTAL 19.06",
      "AMEX XXXXXXXXXXX5735",
    ].join("\n");
    assert.equal(payableEvidence(19.06, "TOTAL 19.06", raw), true);
    assert.equal(payableEvidence(17.98, "SUBTOTAL 17.98", raw), false);
  });
  it("rejects an item price when the slip prints a different TOTAL", () => {
    const raw = ["MARKET", "MILK 4.29", "BREAD 12.99", "TAX 0.96", "TOTAL 16.95", "VISA"].join("\n");
    assert.equal(payableEvidence(12.99, "TOTAL 12.99", raw), false);
    assert.equal(payableEvidence(12.99, "BREAD 12.99", raw), false);
    assert.equal(payableEvidence(16.95, "TOTAL 16.95", raw), true);
    const read = trustReceiptRead(
      {
        vendor: "Market",
        amount: 12.99,
        date: "2026-10-04",
        subtotal: 12.99,
        tax: 0,
        pay: "card",
        evidence: "TOTAL 12.99",
      },
      raw,
    );
    assert.equal(read.amount, 0);
    assert.equal(read.tax, 0);
    assert.equal(read.subtotal, 12.99);
    assert.equal(read.vendor, "Market");
    assert.equal(read.pay, "card");
    assert.equal(read.needsReview, true);
    assert.equal(read.reviewReason, TOTAL_REVIEW_REASON);
    assert.equal(read.summary, TOTAL_REVIEW_SUMMARY);
    const bigger = ["SHOP", "SPECIAL ORDER 18.50", "MILK 3.00", "NUT 1.50", "TOTAL 16.95"].join("\n");
    assert.equal(payableEvidence(18.5, "SPECIAL ORDER 18.50", bigger), false);
    assert.equal(payableEvidence(16.95, "TOTAL 16.95", bigger), true);
    const due = "SHOP\nBOLT 4.50\nAMOUNT DUE 9.25";
    assert.equal(payableEvidence(4.5, "TOTAL 4.50", due), false);
    assert.equal(payableEvidence(9.25, "AMOUNT DUE 9.25", due), true);
    const balance = "SHOP\nBOLT 4.50\nBALANCE DUE 9.25";
    assert.equal(payableEvidence(4.5, "TOTAL 4.50", balance), false);
    assert.equal(payableEvidence(9.25, "BALANCE DUE 9.25", balance), true);
  });
  it("does not treat tendered, items, savings, discount, change, subtotal, or tax as the total", () => {
    const raw = [
      "MARKET",
      "BREAD 12.99",
      "MILK 3.00",
      "SUBTOTAL 15.99",
      "TAX 0.96",
      "TOTAL SAVINGS 1.00",
      "TOTAL DISCOUNT 0.50",
      "TOTAL ITEMS 2.00",
      "TOTAL QTY 3.00",
      "TOTAL TENDERED 20.00",
      "TOTAL CASH 20.00",
      "CHANGE 3.05",
      "TOTAL 16.95",
    ].join("\n");
    assert.equal(hasGrandTotal(raw), true);
    assert.equal(hasGrandTotal("SHOP\nTOTAL TENDERED 20.00\nTOTAL ITEMS 2.00\nTOTAL CASH 20.00\nTOTAL QTY 3.00"), false);
    assert.equal(payableEvidence(20, "TOTAL TENDERED 20.00", raw), false);
    assert.equal(payableEvidence(20, "TOTAL CASH 20.00", raw), false);
    assert.equal(payableEvidence(3, "TOTAL QTY 3.00", raw), false);
    assert.equal(payableEvidence(2, "TOTAL ITEMS 2.00", raw), false);
    assert.equal(payableEvidence(1, "TOTAL SAVINGS 1.00", raw), false);
    assert.equal(payableEvidence(0.5, "TOTAL DISCOUNT 0.50", raw), false);
    assert.equal(payableEvidence(3.05, "CHANGE 3.05", raw), false);
    assert.equal(payableEvidence(0.96, "TAX 0.96", raw), false);
    assert.equal(payableEvidence(15.99, "SUBTOTAL 15.99", raw), false);
    assert.equal(payableEvidence(16.95, "TOTAL 16.95", raw), true);
    assert.equal(payableEvidence(16.95, "TOTAL: 16.95", raw), true);
    assert.equal(payableEvidence(16.95, "TOTAL $16.95", raw), true);
    assert.equal(payableEvidence(16.95, "GRAND TOTAL 16.95", "SHOP\nBREAD 12.99\nGRAND TOTAL 16.95"), true);
    assert.equal(payableEvidence(16.95, "grand total: $16.95", "SHOP\nBREAD 12.99\ngrand total: $16.95"), true);
    const tenderedOnly = "MARKET\nBREAD 12.99\nMILK 3.00\nTOTAL ITEMS 2.00\nTOTAL TENDERED 20.00\nCHANGE 3.05";
    assert.equal(payableEvidence(20, "TOTAL TENDERED 20.00", tenderedOnly), false);
    assert.equal(payableEvidence(20, "TOTAL 20.00", tenderedOnly), false);
    assert.equal(payableEvidence(2, "TOTAL ITEMS 2.00", tenderedOnly), false);
    const read = trustReceiptRead(
      {
        vendor: "Market",
        amount: 20,
        date: "2026-10-04",
        pay: "cash",
        evidence: "TOTAL CASH 20.00",
      },
      raw,
    );
    assert.equal(read.amount, 0);
    assert.equal(read.vendor, "Market");
    assert.equal(read.pay, "cash");
    assert.equal(read.needsReview, true);
    assert.equal(read.reviewReason, TOTAL_REVIEW_REASON);
    assert.equal(read.summary, TOTAL_REVIEW_SUMMARY);
  });
  it("accepts TOTAL DUE and sends TOTAL PAID to review", () => {
    const raw = ["MARKET", "BREAD 12.99", "TOTAL PAID 20.00", "TOTAL DUE 16.95"].join("\n");
    assert.equal(hasGrandTotal(raw), true);
    assert.equal(hasGrandTotal("SHOP\nTOTAL PAID 20.00"), false);
    assert.equal(payableEvidence(20, "TOTAL PAID 20.00", raw), false);
    assert.equal(payableEvidence(16.95, "TOTAL DUE 16.95", raw), true);
    assert.equal(payableEvidence(16.95, "TOTAL DUE: $16.95", "SHOP\nBREAD 12.99\nTOTAL DUE: $16.95"), true);
    assert.equal(payableEvidence(16.95, "total due 16.95", "SHOP\ntotal due 16.95"), true);
    const paid = trustReceiptRead(
      {
        vendor: "Market",
        amount: 20,
        date: "2026-10-04",
        pay: "cash",
        evidence: "TOTAL PAID 20.00",
      },
      raw,
    );
    assert.equal(paid.amount, 0);
    assert.equal(paid.vendor, "Market");
    assert.equal(paid.pay, "cash");
    assert.equal(paid.needsReview, true);
    assert.equal(paid.reviewReason, TOTAL_REVIEW_REASON);
    assert.equal(paid.summary, TOTAL_REVIEW_SUMMARY);
    const due = trustReceiptRead(
      {
        vendor: "Market",
        amount: 16.95,
        date: "2026-10-04",
        pay: "card",
        evidence: "TOTAL DUE 16.95",
      },
      raw,
    );
    assert.equal(due.amount, 16.95);
    assert.equal(due.vendor, "Market");
    assert.equal(due.pay, "card");
    assert.equal(due.needsReview, undefined);
    assert.equal(due.summary, "TOTAL DUE 16.95");
  });
  it("does not confirm a quoted total that is missing from the OCR text", () => {
    const raw = "THORNTONS #95\nFIREWOOD 8.99\nSUBTOTAL 8.99\nTAX 1.08";
    assert.equal(payableEvidence(19.06, "TOTAL 19.06", raw), false);
    assert.equal(payableEvidence(19.06, "TOTAL 19.06", ""), false);
    assert.equal(payableEvidence(19.06, "TOTAL 19.06 TAX 1.08", raw), false);
    assert.equal(payableEvidence(8.99, "TOTAL 8.99", raw), true);
    const read = trustReceiptRead(
      {
        vendor: "Thorntons #95",
        amount: 19.06,
        date: "2026-09-25",
        subtotal: 8.99,
        tax: 1.08,
        pay: "card",
        evidence: "TOTAL 19.06",
      },
      raw,
    );
    assert.equal(read.amount, 0);
    assert.equal(read.tax, 1.08);
    assert.equal(read.subtotal, 8.99);
    assert.equal(read.vendor, "Thorntons #95");
    assert.equal(read.needsReview, true);
    assert.equal(read.reviewReason, TOTAL_REVIEW_REASON);
  });
  it("keeps the date when a footer-only read has no total", () => {
    const read = trustReceiptRead(
      {
        vendor: "Guest Copy",
        amount: 0,
        date: "09/25/26",
        evidence: "",
      },
      "Guest Copy\nSign Up Today\n09/25/26",
    );
    assert.equal(read.amount, 0);
    assert.equal(read.vendor, "Guest Copy");
    assert.equal(read.spentOn, "09/25/26");
    assert.equal(read.needsReview, true);
    assert.equal(read.reviewReason, TOTAL_REVIEW_REASON);
    assert.equal(read.summary, TOTAL_REVIEW_SUMMARY);
  });
  it("keeps a clean receipt", () => {
    const read = trustReceiptRead(
      {
        vendor: "ACE HARDWARE #441",
        amount: 14.78,
        date: "2026-10-02",
        subtotal: 13.94,
        tax: 0.84,
        pay: "card",
        evidence: "TOTAL  14.78",
      },
      ACE,
    );
    assert.equal(read.amount, 14.78);
    assert.equal(read.vendor, "ACE HARDWARE #441");
    assert.equal(read.spentOn, "2026-10-02");
    assert.equal(read.tax, 0.84);
    assert.equal(read.subtotal, 13.94);
    assert.equal(read.pay, "card");
    assert.equal(read.needsReview, undefined);
    assert.equal(read.summary, "TOTAL  14.78");
  });
  it("clears only the amount when the total cannot be trusted", () => {
    const read = trustReceiptRead(
      {
        vendor: "ACE HARDWARE",
        amount: 1,
        date: "2026-10-02",
        subtotal: 13.94,
        tax: 0.84,
        pay: "card",
        evidence: "TOTAL 1.00",
        needsReview: true,
        reviewReason: "handwritten",
      },
      "11111111111 TOTAL 1.00",
    );
    assert.equal(read.amount, 0);
    assert.equal(read.vendor, "ACE HARDWARE");
    assert.equal(read.spentOn, "2026-10-02");
    assert.equal(read.pay, "card");
    assert.equal(read.tax, 0.84);
    assert.equal(read.subtotal, 13.94);
    assert.equal(read.needsReview, true);
    assert.equal(read.reviewReason, `handwritten; ${TOTAL_REVIEW_REASON}`);
    assert.equal(read.summary, TOTAL_REVIEW_SUMMARY);
    assert.equal(read.summary.includes("No printed total"), false);
  });
  it("does not keep a total that subtotal and tax do not add up to", () => {
    const raw = [
      "THORNTONS #95",
      "09/25/26",
      "FIREWOOD 8.99",
      "SUBTOTAL 8.99",
      "TAX 1.08",
      "TOTAL 19.06",
      "AMEX XXXXXXXXXXX5735",
    ].join("\n");
    const read = trustReceiptRead(
      {
        vendor: "Thorntons #95",
        amount: 19.06,
        date: "2026-09-25",
        subtotal: 8.99,
        tax: 1.08,
        pay: "card",
        evidence: "TOTAL 19.06",
      },
      raw,
    );
    assert.equal(read.amount, 0);
    assert.equal(read.tax, 1.08);
    assert.equal(read.subtotal, 8.99);
    assert.equal(read.vendor, "Thorntons #95");
    assert.equal(read.pay, "card");
    assert.equal(read.needsReview, true);
    assert.match(read.reviewReason || "", /totals do not match/);
    assert.match(read.reviewReason || "", /19\.06/);
    assert.match(read.reviewReason || "", /10\.07/);
    assert.equal(read.summary.includes("19.06"), true);
    assert.equal(receiptTotalBlocked(read), true);
    assert.equal(taxEvidence(1.08, raw), true);
    assert.deepEqual(reconcileSubtotal(19.06, 8.99, 1.08, raw, true), { subtotal: 17.98, derived: true });
  });
  it("keeps the read subtotal when the tax is not printed on its own line", () => {
    const raw = "THORNTONS #95\nSUBTOTAL 8.99\nTOTAL 19.06\nVISA";
    const read = trustReceiptRead(
      {
        vendor: "Thorntons #95",
        amount: 19.06,
        date: "2026-09-25",
        subtotal: 8.99,
        tax: 1.08,
        pay: "card",
        evidence: "TOTAL 19.06",
      },
      raw,
    );
    assert.equal(read.amount, 19.06);
    assert.equal(read.tax, 1.08);
    assert.equal(read.subtotal, 8.99);
    assert.equal(read.needsReview, undefined);
    assert.equal(reconcileSubtotal(19.06, 8.99, 1.08, raw, false).derived, false);
  });
  it("flags a 5 read as a 6 instead of storing the wrong total", () => {
    // Synthetic slip. The total's 5s were read as 6s (58.65 -> 68.66).
    // The card line and subtotal + tax still say 58.65.
    const misread = [
      "RIVER DRUG",
      "2026-10-29",
      "Vitamin 12.00",
      "Tissue 42.12",
      "SUBTOTAL 54.12",
      "TAX 4.53",
      "TOTAL 68.66",
      "58.65",
      "*1001",
      "US Debit",
      "APPROVED# 100001",
      "TRAN TYPE: SALE",
      "PIN VERIFIED",
      "CHANGE",
    ].join("\n");
    assert.deepEqual(paymentLineAmounts(misread), [58.65]);
    const conflict = receiptMoneyConflict({
      raw: misread,
      amount: 68.66,
      subtotal: 54.12,
      tax: 4.53,
      evidence: "TOTAL 68.66",
    });
    assert.match(conflict || "", /68\.66/);
    assert.match(conflict || "", /58\.65/);
    assert.match(conflict || "", /subtotal\+tax 58\.65/);
    const read = trustReceiptRead(
      {
        vendor: "River Drug",
        amount: 68.66,
        date: "2026-10-29",
        subtotal: 54.12,
        tax: 4.53,
        pay: "debit",
        evidence: "TOTAL 68.66",
      },
      misread,
    );
    assert.equal(read.amount, 0);
    assert.equal(read.subtotal, 54.12);
    assert.equal(read.tax, 4.53);
    assert.equal(read.vendor, "River Drug");
    assert.equal(read.pay, "debit");
    assert.equal(read.needsReview, true);
    assert.match(read.reviewReason || "", new RegExp(TOTAL_CONFLICT_REASON));
    assert.match(read.reviewReason || "", /total 68\.66/);
    assert.match(read.reviewReason || "", /card 58\.65/);
    assert.equal(read.summary.includes("68.66"), true);
    assert.equal(receiptTotalBlocked(read), true);
    assert.equal(read.summary.includes("68.66") && read.amount === 0, true);

    const shifted = misread
      .replace("SUBTOTAL 54.12", "SUBTOTAL 64.13")
      .replace("TAX 4.53", "TAX 4.53");
    // Sum was rewritten to match the misread total; the card line still says 58.65.
    const cardOnly = trustReceiptRead(
      {
        vendor: "River Drug",
        amount: 68.66,
        date: "2026-10-29",
        subtotal: 64.13,
        tax: 4.53,
        pay: "debit",
        evidence: "TOTAL 68.66",
      },
      shifted,
    );
    assert.equal(64.13 + 4.53, 68.66);
    assert.equal(cardOnly.amount, 0);
    assert.match(cardOnly.reviewReason || "", /card 58\.65/);
    assert.equal(receiptTotalBlocked(cardOnly), true);

    const clean = misread.replace("TOTAL 68.66", "TOTAL 58.65");
    const kept = trustReceiptRead(
      {
        vendor: "River Drug",
        amount: 58.65,
        date: "2026-10-29",
        subtotal: 54.12,
        tax: 4.53,
        pay: "debit",
        evidence: "TOTAL 58.65",
      },
      clean,
    );
    assert.equal(kept.amount, 58.65);
    assert.equal(kept.subtotal, 54.12);
    assert.equal(kept.tax, 4.53);
    assert.equal(kept.needsReview, undefined);
    assert.equal(receiptTotalBlocked(kept), false);
  });
  it("allows one cent between subtotal, tax, and total", () => {
    const raw = "RIVER DRUG\nSUBTOTAL 10.00\nTAX 0.83\nTOTAL 10.84\nVISA 10.84";
    assert.equal(
      receiptMoneyConflict({ raw, amount: 10.84, subtotal: 10, tax: 0.83, evidence: "TOTAL 10.84" }),
      null,
    );
    const off = "RIVER DRUG\nSUBTOTAL 10.00\nTAX 0.83\nTOTAL 10.86\nVISA 10.86";
    assert.match(
      receiptMoneyConflict({ raw: off, amount: 10.86, subtotal: 10, tax: 0.83, evidence: "TOTAL 10.86" }) || "",
      /subtotal\+tax 10\.83/,
    );
  });
  it("does not derive a subtotal when the total itself failed", () => {
    const raw = "THORNTONS #95\nSUBTOTAL 8.99\nTAX 1.08\nTOTAL 19.06";
    const read = trustReceiptRead(
      {
        vendor: "Thorntons #95",
        amount: 8.99,
        subtotal: 8.99,
        tax: 1.08,
        evidence: "SUBTOTAL 8.99",
      },
      raw,
    );
    assert.equal(read.amount, 0);
    assert.equal(read.tax, 1.08);
    assert.equal(read.subtotal, 8.99);
    assert.equal(read.reviewReason, TOTAL_REVIEW_REASON);
    assert.equal(read.summary, TOTAL_REVIEW_SUMMARY);
  });
});

describe("toIsoDate", () => {
  it("parses ISO, glued time, and US dates", () => {
    assert.equal(toIsoDate("2026-10-02"), "2026-10-02");
    assert.equal(toIsoDate("2026-10-0214:18"), "2026-10-02");
    assert.equal(toIsoDate("on 10/4/26 at noon"), "2026-10-04");
    assert.equal(toIsoDate("10/04/2026"), "2026-10-04");
  });
  it("parses Paid month-name dates", () => {
    assert.equal(toIsoDate("Paid September 9, 2026"), "2026-09-09");
    assert.equal(toIsoDate("Paid Sept. 9, 2026"), "2026-09-09");
    assert.equal(toIsoDate("9 September 2026"), "2026-09-09");
    assert.equal(toIsoDate("September 31, 2026"), "");
  });
  it("rejects impossible dates", () => {
    assert.equal(toIsoDate("2026-02-30"), "");
    assert.equal(toIsoDate("no date"), "");
  });
});

describe("cleanVendor", () => {
  it("fixes spacing and O/0 inside words", () => {
    assert.equal(cleanVendor("OFFICEDEP0T #2201"), "OFFICEDEPOT #2201");
    assert.equal(cleanVendor("SHELL  4182BARDSTOWN"), "SHELL 4182 BARDSTOWN");
    assert.equal(cleanVendor("KROGER  J-482"), "KROGER J-482");
    assert.equal(cleanVendor("THE UPS STORE 4417"), "THE UPS STORE 4417");
  });
  it("flags illegible vendors", () => {
    assert.equal(vendorLegible("ACE HARDWARE #441"), true);
    assert.equal(vendorLegible(""), false);
    assert.equal(vendorLegible("soldtojob26-7164"), false);
    assert.equal(vendorLegible("1 2 $ 4"), false);
  });
});

describe("gateModalixRead", () => {
  it("passes a clean printed read", () => {
    const f = normalizeModalixFacts({
      vendor: "ACE HARDWARE #441",
      date: "2026-10-02",
      subtotal: 13.94,
      tax: 0.84,
      total: 14.78,
      pay: "card",
    });
    assert.deepEqual(gateModalixRead(f, ACE), { pass: true, why: [] });
  });
  it("fails when the money does not add up", () => {
    const f = normalizeModalixFacts({
      vendor: "ACE HARDWARE",
      date: "2026-10-02",
      subtotal: 13.94,
      tax: 0.84,
      total: 15.78,
      pay: "card",
    });
    const g = gateModalixRead(f, ACE.replace("14.78", "15.78"));
    assert.equal(g.pass, false);
    assert.ok(g.why.includes("subtotal+tax!=total"));
  });
  it("fails a total that is not in the text", () => {
    const f = normalizeModalixFacts({
      vendor: "ACE HARDWARE",
      date: "2026-10-02",
      subtotal: 99,
      tax: 0,
      total: 99,
      pay: "card",
    });
    assert.ok(gateModalixRead(f, ACE).why.includes("total not in the text"));
  });
  it("sends a handwritten slip with no vendor to the 4090", () => {
    const f = normalizeModalixFacts({
      vendor: "",
      date: "2026-10-01",
      subtotal: 63.8,
      tax: 0,
      total: 63.8,
      pay: "cash",
    });
    const g = gateModalixRead(f, LUMBER);
    assert.equal(g.pass, false);
    assert.deepEqual(g.why, ["vendor illegible"]);
  });
  it("normalizes pay and drops unknown methods", () => {
    assert.equal(normalizeModalixFacts({ pay: "CARD" }).pay, "card");
    assert.equal(normalizeModalixFacts({ pay: "bitcoin" }).pay, "");
  });
});

describe("compareReads", () => {
  it("compares amount, date, vendor", () => {
    const m = normalizeModalixFacts({
      vendor: "OFFICEDEP0T #2201",
      date: "2026-10-05",
      total: 68.65,
    });
    assert.deepEqual(
      compareReads({ vendor: "Office Depot #2201", amount: 64.76, spentOn: "10/5/2026" }, m),
      {
        amount: false,
        date: true,
        vendor: true,
      },
    );
    assert.deepEqual(compareReads({}, m), { amount: null, date: null, vendor: null });
  });
});

// Same slips and vendors as the crok-gpu-receipt.py self-test (PR #26) and /workspace truth.csv.
const SLIPS = [
  "2026-10-01\nsold to job 26-7164\n12 2x4 8ft $54.00\n1 Deck screws $9.80\ntotal $63.80 cash\nreceived Mike",
  "2026-10-04\nsold to job 26-7164\n1 Cab wash $25.00\n1 Vacuum $5.00\ntotal $30.00 cash\nreceived Frank",
  "2026-10-06\nsold to job 26-7164\n1 Napa oil filter $12.00\n1 5 qt 15w40 $28.00\ntotal $40.00 check\nreceived Dana",
  "2026-10-08\nsold to job 26-7164\n4 Box lunches $44.00\n4 Tea $6.00\ntotal $50.00 cash\nreceived Pat",
];
const PRINTED = [
  ["ACE HARDWARE #441", ACE],
  ["RIVER CITY DINER", "RIVER CITY DINER\n2026-10-03\nBurger 11.50\nSUBTOTAL 23.70\nTAX 1.42\nTOTAL 25.12\nVISA"],
  ["SHELL 4182 BARDSTOWN", "SHELL 4182 BARDSTOWN\n10/04/2026 07:12\nUNLEADED 10.214 GAL\nTOTAL 34.62\nCREDIT"],
  ["OFFICE DEPOT #2201", "OFFICE DEPOT #2201\nCopy paper 2 @ 24.99\nSUBTOTAL 64.76\nTAX 3.89\nTOTAL 68.65"],
  ["KROGER J-482", "KROGER J-482\nBANANAS 1.29\nTOTAL 12.35\nDEBIT"],
  ["THE UPS STORE 4417", "THE UPS STORE 4417\nGround 1 lb 18.40\nTOTAL 24.01\nCARD"],
  ["McCOY LUMBER", "McCOY LUMBER\n12 2x4 8ft $54.00\nTOTAL 54.00"],
] as const;

describe("vendor rules (server safety net)", () => {
  it("keeps the printed vendors", () => {
    for (const [name, text] of PRINTED) {
      assert.equal(vendorProblem(name, text), null, name);
      assert.deepEqual(reviewVendor(name, text), { vendor: name, needsReview: false });
    }
  });
  it("rejects the line item 1 Deck screws $9.80", () => {
    assert.ok(vendorProblem("1 Deck screws $9.80", SLIPS[0]));
    const r = reviewVendor("1 Deck screws $9.80", SLIPS[0]);
    assert.equal(r.vendor, "");
    assert.equal(r.needsReview, true);
    assert.equal(r.reviewReason, VENDOR_REVIEW_REASON);
    assert.equal(r.vendorRejected, "1 Deck screws $9.80");
  });
  it("rejects header noise, prices, quantity lines, item names and dates", () => {
    for (const bad of [
      "sold to job 26-7164",
      "soldtojob26-7164",
      "received Mike",
      "total $63.80 cash",
      "2026-10-01",
      "10/04/26",
      "$12.00",
      "2 x Gloves",
      "12 2x4 8ft",
    ]) {
      assert.ok(vendorProblem(bad, SLIPS[0]), bad);
    }
    assert.ok(vendorProblem("Deck screws", SLIPS[0]), "item name on its own line");
  });
  it("an empty vendor on a handwritten slip stays empty and needs review (never 'sold to job ...')", () => {
    for (const slip of SLIPS) {
      const r = reviewVendor("", slip);
      assert.equal(r.vendor, "");
      assert.equal(r.needsReview, true);
      assert.equal(r.reviewReason, "vendor unreadable");
      assert.ok(!/sold/i.test(r.vendor));
      assert.equal(vendorNeedsPick({ vendor: "" }, slip), true);
      assert.equal(vendorNeedsPick({ vendor: "sold to job 26-7164" }, slip), true);
    }
  });
  it("a worker flag or a good vendor decides whether a pick is needed", () => {
    assert.equal(vendorNeedsPick({ vendor: "ACE HARDWARE #441" }, ACE), false);
    assert.equal(vendorNeedsPick({ vendor: "ACE HARDWARE #441", needsReview: true }, ACE), true);
    assert.equal(vendorNeedsPick(null), true);
  });
  it("keeps real names that contain noise words (whole-word matching, #30)", () => {
    for (const name of ["Modern Supply", "Cardinal Hardware", "Total Wine", "Rite Aid", "TOTAL WINE & MORE #1205"]) {
      const text = `${name}\n2026-10-05 14:02\nItem 1 9.99\nTOTAL 9.99\nCARD`;
      assert.equal(vendorProblem(name, text), null, name);
    }
  });
  it("drops lines that are only noise, including OCR-glued headers", () => {
    for (const noise of [
      "TOTAL",
      "CARD TYPE: VISA",
      "ENTRY MODE CHIP",
      "AID A0000000031010",
      "REG 3 CASHIER 14",
      "2026-10-07 11:03",
      "Sold to job 26-7164",
      "received Mike",
      "Thank you for shopping",
      "ITEM COUNT 3",
      "soldto job26-7164",
      "sold tojob26-7164",
      "receivedDana",
      "received Sherry!",
      "SOLD TO: Pat Sample",
      "Sold to job 26-7164 Sample Construction",
      "CASHIER: MIKE",
      "Received by Mike Jones Sr",
      "Rec'd from Dana Lee Smith",
      "REG#3 CASHIER14",
      "ITEMCOUNT 3",
      "Thankyou for shopping",
      "PLEASE COME AGAIN",
      "Paid September 9, 2026",
      "Download invoice Download receipt",
      "Receipt number 2338-3362",
      "Invoice number KTACVS5A-0002",
      "Payment method AMERICAN EXPRESS - 5735",
    ]) {
      assert.ok(vendorProblem(noise, ""), noise);
    }
    assert.equal(vendorProblem("Grok xAI", GROK_XAI_RECEIPT), null);
    assert.equal(stripReceiptVendor("Receipt from Grok xAI"), "Grok xAI");
    assert.equal(stripReceiptVendor("Receipt from: Harbor Supply"), "Harbor Supply");
    assert.equal(reviewVendor("Receipt from Grok xAI", GROK_XAI_RECEIPT).vendor, "Grok xAI");
  });
  it("a glued handwritten slip has no vendor line", () => {
    const glued = "2026-10-01\nsoldtojob26-7164\n12 2x4 8ft $54.00\ntotal $63.80 cash\nreceivedMike";
    for (const line of glued.split("\n")) assert.ok(vendorProblem(line, glued), line);
  });
  it("known trade-off: a name led by a number goes to review", () => {
    assert.ok(vendorProblem("84 Lumber", ""));
  });
});

describe("receipt slip fields", () => {
  it("suggests the lone $300.00 on the Grok xAI receipt", () => {
    const slip = readReceiptSlip(GROK_XAI_RECEIPT);
    assert.equal(slip.vendor, "Grok xAI");
    assert.equal(slip.amount, 300);
    assert.equal(slip.confidence, "suggested");
    assert.equal(slip.amountCount, 1);
    assert.equal(slip.spentOn, "2026-09-09");
    assert.equal(slip.pay, "card");
    assert.equal(slip.payLast4, "5735");
    assert.equal(slip.payLabel, "American Express ····5735");
    assert.match(suggestionHint(slip), /300\.00/);
    assert.match(suggestionHint(slip), /September 9, 2026/);
    assert.match(suggestionHint(slip), /5735/);
    assert.match(suggestionHint(slip), /Confirm, then accept/);

    const read = trustReceiptRead(
      { vendor: "Receipt from Grok xAI", amount: 0, evidence: "", pay: "" },
      GROK_XAI_RECEIPT,
    );
    assert.equal(read.vendor, "Grok xAI");
    assert.equal(read.amount, 300);
    assert.equal(read.spentOn, "2026-09-09");
    assert.equal(read.pay, "card");
    assert.equal(read.payLast4, "5735");
    assert.equal(read.suggested, true);
    assert.equal(read.needsReview, true);
    assert.equal(read.reviewReason, TOTAL_SUGGESTED_REASON);

    const shown = expenseFieldSuggestions(GROK_XAI_RECEIPT, {
      vendor: "Receipt from Grok xAI",
      amount: 0,
      needsReview: true,
      reviewReason: TOTAL_REVIEW_REASON,
    });
    assert.equal(shown.blocked, false);
    assert.equal(shown.suggested, true);
    assert.equal(shown.vendor, "Grok xAI");
    assert.equal(shown.amount, 300);
    assert.equal(shown.spentOn, "2026-09-09");
    assert.equal(shown.payLabel, "American Express ····5735");
    assert.match(shown.hint, /did not print a Total line/);
  });

  it("keeps a printed Total ahead of tax, subtotal, and item prices", () => {
    const slip = readReceiptSlip(LABELED_TOTAL_RECEIPT);
    assert.equal(slip.amount, 16.95);
    assert.equal(slip.confidence, "labeled");
    assert.equal(slip.vendor, "MARKET");
    assert.equal(slip.pay, "card");
    assert.equal(suggestionHint(slip), "");
    const read = trustReceiptRead(
      { vendor: "MARKET", amount: 16.95, evidence: "TOTAL 16.95", pay: "card" },
      LABELED_TOTAL_RECEIPT,
    );
    assert.equal(read.amount, 16.95);
    assert.equal(read.suggested, undefined);
    assert.equal(read.needsReview, undefined);
  });

  it("uses Amount paid and Amount due when those are the payable labels", () => {
    const paid = readReceiptSlip(AMOUNT_PAID_RECEIPT);
    assert.equal(paid.amount, 48.1);
    assert.equal(paid.confidence, "labeled");
    assert.equal(paid.vendor, "ONLINE DESK");
    const due = readReceiptSlip(AMOUNT_DUE_RECEIPT);
    assert.equal(due.amount, 42);
    assert.equal(due.confidence, "labeled");
    assert.equal(due.vendor, "HARBOR SUPPLY");
    const masked = readReceiptSlip(AMT_PAID_MASKED_RECEIPT);
    assert.equal(masked.amount, 12);
    assert.equal(masked.confidence, "labeled");
    assert.equal(masked.pay, "card");
    assert.equal(masked.payLast4, "1234");
    assert.equal(masked.payLabel, "Visa ····1234");
    const read = trustReceiptRead(
      { vendor: "River Parts", amount: 12, evidence: "Amt. Paid 12.00", pay: "card" },
      AMT_PAID_MASKED_RECEIPT,
    );
    assert.equal(read.amount, 12);
    assert.equal(read.payLast4, "1234");
    assert.equal(read.suggested, undefined);
  });

  it("suggests the largest unlabeled amount when several are printed", () => {
    const slip = readReceiptSlip(MULTI_AMOUNT_RECEIPT);
    assert.equal(slip.amount, 18.75);
    assert.equal(slip.confidence, "suggested");
    assert.equal(slip.amountCount, 3);
    assert.match(suggestionHint(slip), /largest of 3/);
    const shown = expenseFieldSuggestions(MULTI_AMOUNT_RECEIPT, { amount: 0, vendor: "PARTS COUNTER" });
    assert.equal(shown.amount, 18.75);
    assert.equal(shown.suggested, true);
    assert.equal(shown.vendor, "PARTS COUNTER");
  });

  it("does not suggest a total the slip and the card line disagree on", () => {
    const raw = ["RIVER DRUG", "Vitamin 12.00", "SUBTOTAL 10.00", "TAX 0.80", "TOTAL 68.66", "58.65", "US Debit"].join(
      "\n",
    );
    const read = trustReceiptRead(
      { vendor: "River Drug", amount: 68.66, evidence: "TOTAL 68.66", subtotal: 10, tax: 0.8, pay: "debit" },
      raw,
    );
    assert.equal(read.amount, 0);
    assert.equal(read.suggested, undefined);
    assert.equal(receiptTotalBlocked(read), true);
    const shown = expenseFieldSuggestions(raw, read);
    assert.equal(shown.blocked, true);
    assert.equal(shown.amount, 0);
    assert.equal(shown.suggested, false);
  });
});

describe("receipt routing", () => {
  const root = join(import.meta.dirname, "..", "..");
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");

  it("sends receipt photos to the 4090 and does not default the helper to Modalix", () => {
    const ingest = read("src/lib/ingest.ts");
    const screen = read("src/components/modalix-receipts.tsx");
    const expense = read("src/routes/expense.tsx");
    const helper = read("src/lib/helper-brain-core.ts");
    const banner = read("src/components/receipt-wait.tsx");
    assert.match(ingest, /modalixServesReceipts\(\)/);
    assert.match(screen, /Receipts are not served by the Modalix/);
    assert.match(expense, /receiptTotalBlocked/);
    assert.match(expense, /expenseFieldSuggestions/);
    assert.match(expense, /Confirm this total, then accept/);
    assert.match(banner, /check it and accept/);
    assert.match(banner, /suggested/);
    assert.match(helper, /HELPER_LLM_URL/);
    assert.match(helper, /qwen3-vl:30b-a3b-instruct/);
    assert.match(helper, /DEFAULT_HELPER_BACKEND: HelperBackend = "ollama"/);
    assert.doesNotMatch(helper, /Qwen2\.5-1\.5B-Instruct/);
    assert.doesNotMatch(helper, /receiptMoneyConflict/);
  });
});
