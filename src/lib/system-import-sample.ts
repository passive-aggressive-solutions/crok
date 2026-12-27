/**
 * A fully made-up small business for demos and tests of system import.
 * Every name, number, and row here is invented. Nothing comes from a real
 * customer, a real shop, or a real workbook.
 */
import * as XLSX from "xlsx";
import type { InterviewAnswers } from "./system-import-core.ts";

export const SAMPLE_BUSINESS = "Bright Paws Grooming (sample)";

export const SAMPLE_ANSWERS: InterviewAnswers = {
  summary: "A two-van mobile pet grooming business that visits customers' homes. Made-up sample.",
  records: "Customers\nPets\nAppointments\nServices\nInvoices",
  workflow: "Customer books an appointment\nConfirm the appointment the day before\nGroom the pet at the visit\nSend the invoice\nTake payment",
  roles: "Front desk: books appointments, confirms visits, takes payment\nGroomer: grooms pets, notes coat condition\nOwner: sets service prices, reviews invoices",
  calculations: "Price = Minutes / 60 * Hourly rate\nInvoice total = Price + Travel fee",
  pain: "Prices are worked out by hand from a spreadsheet, and appointments are typed twice.",
  autonomy: "supervised",
};

const enc = new TextEncoder();

function priceSheet(): Uint8Array {
  const rows: (string | number)[][] = [
    ["Service", "Minutes", "Hourly rate", "Price"],
    ["Bath and brush", 45, 60, 0],
    ["Full groom", 90, 60, 0],
    ["Nail trim", 15, 60, 0],
  ];
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  for (let r = 2; r <= 4; r++) {
    sheet["D" + r] = { t: "n", f: "B" + r + "/60*C" + r, v: (Number(rows[r - 1]![1]) / 60) * Number(rows[r - 1]![2]) };
  }
  const travel = XLSX.utils.aoa_to_sheet([
    ["Zone", "Travel fee"],
    ["Inside the loop", 10],
    ["Outside the loop", 20],
  ]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Services");
  XLSX.utils.book_append_sheet(book, travel, "Travel fees");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

/** The sample bundle: a price sheet, two exports, and the owner's notes. */
export function sampleFiles(): { filename: string; bytes: Uint8Array }[] {
  return [
    { filename: "sample-price-sheet.xlsx", bytes: priceSheet() },
    {
      filename: "customers.csv",
      bytes: enc.encode("Customer name,Phone,Street,Zone,Active\nAvery Sample,555-0101,1 Example Way,Inside the loop,yes\nJordan Placeholder,555-0102,2 Test Street,Outside the loop,yes\n"),
    },
    {
      filename: "appointments.csv",
      bytes: enc.encode("Appointment date,Customer name,Pet name,Service,Groomer,Status\n2026-01-05,Avery Sample,Biscuit,Full groom,Van 1,Booked\n2026-01-06,Jordan Placeholder,Pepper,Nail trim,Van 2,Done\n"),
    },
    {
      filename: "how-we-work.md",
      bytes: enc.encode("# How we work (sample notes)\n\nThe front desk books a visit, texts a reminder the day before, and the groomer marks the visit done.\nInvoices add the travel fee for the customer's zone.\n"),
    },
  ];
}
