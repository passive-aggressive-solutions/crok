import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { cfAccessHeaders } from "@/lib/cf-access";

export type AccountRow = {
  code: string;
  label: string;
  kind: string;
  debit: string;
  credit: string;
};

export type AccountBooks = {
  period: { id: string; starts_on: string; ends_on: string; status: string } | null;
  accounts: AccountRow[];
};

// account.crok.us.com/books (the accounting container) answers only with this bearer token. Fail closed without it.
export const listAccountBooks = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async (): Promise<AccountBooks> => {
    const token = (process.env.BOOKS_TOKEN || "").trim();
    if (!token) throw new Error("Books token (BOOKS_TOKEN) is not set on the desk.");
    const res = await fetch("https://account.crok.us.com/books", {
      headers: { accept: "application/json", authorization: `Bearer ${token}`, ...cfAccessHeaders() },
    });
    if (res.status === 401 || res.status === 403) throw new Error(`Account books refused the desk's token (${res.status}).`);
    if (!res.ok) throw new Error("Account books are not up.");
    return (await res.json()) as AccountBooks;
  });
