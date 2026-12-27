/**
 * Synthetic receipt transcripts for the slip parser.
 * Not customer data. The Grok layout matches the expense-screen screenshot:
 * a title line, one unlabeled currency amount, a Paid date, and a card last-4.
 */

/** the owner's screenshot. No Total label. The lone $300.00 is the amount paid. */
export const GROK_XAI_RECEIPT = [
  "Receipt from Grok xAI",
  "$300.00",
  "Paid September 9, 2026",
  "Download invoice Download receipt",
  "Receipt number 2338-3362",
  "Invoice number KTACVS5A-0002",
  "Payment method AMERICAN EXPRESS - 5735",
].join("\n");

/** Printed TOTAL beats item prices, tax, and subtotal. */
export const LABELED_TOTAL_RECEIPT = [
  "MARKET",
  "BREAD 12.99",
  "MILK 3.00",
  "SUBTOTAL 15.99",
  "TAX 0.96",
  "TOTAL 16.95",
  "VISA",
].join("\n");

/** Amount paid is the payable label when no Total / Amount due is printed. */
export const AMOUNT_PAID_RECEIPT = [
  "ONLINE DESK",
  "Seat 1 48.10",
  "Amount paid $48.10",
  "VISA",
].join("\n");

/** Amount due, with a colon and a currency symbol. */
export const AMOUNT_DUE_RECEIPT = ["HARBOR SUPPLY", "Bolt 4.50", "Amount due: $42.00"].join("\n");

/** Several unlabeled prices. The largest is the suggestion. */
export const MULTI_AMOUNT_RECEIPT = ["PARTS COUNTER", "Nut 1.25", "Bolt 2.50", "$18.75"].join("\n");

/** Amt. Paid variant, and a masked card. */
export const AMT_PAID_MASKED_RECEIPT = [
  "RIVER PARTS",
  "Filter 12.00",
  "Amt. Paid 12.00",
  "VISA XXXXXXXXXXXX1234",
].join("\n");
