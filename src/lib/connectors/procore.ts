/**
 * Procore standard company REST API.
 * OAuth token, projects and cost codes only. DMSA, marketplace and partner admin APIs are not called.
 */
import { ImportError } from "../shared-import-meta.ts";
import { asList, asRecord, needCred, publicFetch, refreshAccessToken, toCsv } from "../import-connect-core.ts";
import { registerConnector } from "./registry.ts";
import type { ConnectAdapter, PullSheet } from "./types.ts";

export const PROCORE_ALLOW = {
  hosts: ["login.procore.com", "api.procore.com"],
  paths: ["/oauth/token", "/rest/v1.0/projects", "/rest/v1.0/cost_codes"],
};

const PROJECT_CAP = 25;

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function listOf(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  const rec = asRecord(body);
  const data = asList(rec.data);
  if (data.length) return data;
  return asList(rec.results);
}

export async function pullProcore(creds: Record<string, string>, fetchImpl: typeof fetch): Promise<PullSheet[]> {
  const clientId = needCred(creds, "clientId", "Client ID");
  const clientSecret = needCred(creds, "clientSecret", "Client secret");
  const refreshToken = needCred(creds, "refreshToken", "Refresh token");
  const companyId = needCred(creds, "companyId", "Company ID");
  if (!/^\d{1,20}$/.test(companyId)) throw new ImportError("Company ID must be the Procore company number.");
  const access = await refreshAccessToken({
    url: "https://login.procore.com/oauth/token",
    allow: PROCORE_ALLOW,
    clientId,
    clientSecret,
    refreshToken,
    basic: false,
    creds,
    fetchImpl,
  });
  const headers = { Authorization: `Bearer ${access}`, Accept: "application/json", "Procore-Company-Id": companyId };
  const projectsBody = await publicFetch(
    `https://api.procore.com/rest/v1.0/projects?company_id=${companyId}`,
    PROCORE_ALLOW,
    { headers },
    fetchImpl,
  );
  const projects = listOf(projectsBody).slice(0, PROJECT_CAP).map((row) => {
    const rec = asRecord(row);
    const id = text(rec.id);
    const number = text(rec.project_number) || (id ? `P-${id}` : "");
    return { id, number: number.slice(0, 40), name: text(rec.name).slice(0, 200) };
  }).filter((row) => /^\d+$/.test(row.id) && row.number && row.name);
  const sheets: PullSheet[] = [];
  if (projects.length) {
    sheets.push({
      kind: "jobs",
      filename: "procore-projects.csv",
      csv: toCsv(["Job number", "Name", "Client"], projects.map((row) => [row.number, row.name, ""])),
      sourceFormat: "procore",
    });
  }
  for (const project of projects) {
    const codesBody = await publicFetch(
      `https://api.procore.com/rest/v1.0/cost_codes?project_id=${project.id}`,
      PROCORE_ALLOW,
      { headers },
      fetchImpl,
    );
    const codes = listOf(codesBody)
      .map((row) => {
        const rec = asRecord(row);
        return [text(rec.full_code) || text(rec.code), text(rec.name) || text(rec.description)];
      })
      .filter((row) => row[0]);
    if (!codes.length) continue;
    sheets.push({
      kind: "cost_codes",
      filename: `procore-cost-codes-${project.number}.csv`,
      csv: toCsv(["Code", "Description"], codes),
      sourceFormat: "procore",
      options: { jobNumber: project.number },
    });
  }
  return sheets;
}

export const procoreConnector = {
  id: "procore",
  label: "Procore",
  allow: PROCORE_ALLOW,
  fields: [
    { key: "clientId", label: "Client ID", secret: false },
    { key: "clientSecret", label: "Client secret", secret: true },
    { key: "refreshToken", label: "Refresh token", secret: true },
    { key: "companyId", label: "Company ID", secret: false },
  ],
  pull: pullProcore,
} satisfies ConnectAdapter;

registerConnector(procoreConnector);
