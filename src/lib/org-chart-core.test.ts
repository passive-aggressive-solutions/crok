import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ORG_CARD_W,
  ORG_CHART_DENIED,
  applyOrgView,
  buildOrgChart,
  buildStaffOrg,
  canArrangeOrgChart,
  canReadOrgChart,
  fitScale,
  layoutOrgChart,
  orgCardHeight,
  orgChartOps,
  orgChartSvg,
  orgIcon,
  orgMoveError,
  roleLevel,
  roleMeetsViewer,
  type OrgRoleInput,
  type StaffPerson,
} from "./org-chart-core.ts";

const roles: OrgRoleInput[] = [
  { slug: "owner", label: "Owner", rank: null },
  { slug: "admin", label: "Admin", rank: null },
  { slug: "president", label: "President", rank: 80 },
  { slug: "project_manager", label: "Project Manager", rank: null },
  { slug: "estimator", label: "Estimator", rank: null },
  { slug: "viewer", label: "Viewer", rank: null },
  { slug: "empty_role", label: "Bench", rank: 12 },
];

describe("org chart access", () => {
  it("lets viewer and above read, and refuses a seat with no role", () => {
    assert.equal(roleMeetsViewer("viewer"), true);
    assert.equal(roleMeetsViewer("Estimator"), true);
    assert.equal(roleMeetsViewer("project manager"), true);
    assert.equal(roleMeetsViewer(""), false);
    assert.equal(roleMeetsViewer("none"), false);
    assert.equal(canReadOrgChart({ role: "viewer", isOwner: false, isDeveloper: false, employeeId: 4 }), true);
    assert.equal(canReadOrgChart({ role: "developer", isOwner: false, isDeveloper: true, employeeId: 0 }), true);
    assert.equal(canReadOrgChart({ role: "owner", isOwner: true, isDeveloper: false, employeeId: 0 }), true);
    assert.equal(canReadOrgChart({ role: "viewer", isOwner: false, isDeveloper: false, employeeId: 0 }), false);
    assert.equal(ORG_CHART_DENIED.includes("viewer"), true);
  });

  it("the server function requires sign-in and does not use the owner gate", () => {
    const src = readFileSync(join(import.meta.dirname, "org-chart.ts"), "utf8");
    assert.match(src, /authMiddleware/);
    assert.match(src, /canReadOrgChart/);
    assert.match(src, /where e\.shop_id = \$1/);
    assert.match(src, /e\.active = true/);
    assert.doesNotMatch(src, /crokpitMiddleware/);
    assert.doesNotMatch(src, /e\.email/);
    const desk = readFileSync(join(import.meta.dirname, "../routes/desk.tsx"), "utf8");
    assert.match(desk, /orgOnly/);
    assert.match(desk, /if \(!allowed\) return <CrokpitLocked \/>/);
  });
});

describe("org chart tree", () => {
  it("orders by rank, uses reports-to, and notes a person who holds two roles", () => {
    assert.equal(roleLevel("owner", "Owner", null), 100);
    assert.equal(roleLevel("viewer", "Viewer", null), 10);
    assert.equal(roleLevel("project_manager", "Project Manager", null), 50);
    assert.equal(roleLevel("owner", "Owner", 5), 5);
    assert.equal(orgIcon("owner", "Owner"), "crown");
    assert.equal(orgIcon("viewer", "Viewer"), "eye");
    assert.equal(orgIcon("project_manager", "Project Manager"), "clipboard");

    const chart = buildOrgChart(
      roles.map((role) => (role.slug === "estimator" ? { ...role, reportsTo: "project_manager" } : role)),
      [
        { id: 1, name: "Avery Chen", office: "Main", roleSlug: "owner" },
        { id: 1, name: "Avery Chen", office: "Main", roleSlug: "admin" },
        { id: 2, name: "Blake <Nguyen>", office: "Field", roleSlug: "estimator" },
        { id: 3, name: "Casey Ortiz", office: "", roleSlug: "viewer" },
      ],
    );
    const by = new Map(chart.map((node) => [node.slug, node]));
    assert.equal(by.get("admin")?.parentSlug, null);
    assert.equal(by.get("president")?.parentSlug, "owner");
    assert.ok((by.get("president")?.level ?? 0) > (by.get("project_manager")?.level ?? 0));
    assert.ok((by.get("project_manager")?.level ?? 0) > (by.get("viewer")?.level ?? 0));
    assert.equal(by.get("estimator")?.parentSlug, "project_manager");
    assert.deepEqual(by.get("owner")?.people[0]?.alsoIn, ["Admin"]);
    assert.deepEqual(by.get("admin")?.people[0]?.alsoIn, ["Owner"]);
    assert.equal(by.get("owner")?.people[0]?.initials, "AC");
    assert.equal(by.get("estimator")?.people[0]?.office, "Field");
    assert.equal(by.get("empty_role")?.empty, true);
    assert.equal(by.get("viewer")?.icon, "eye");

    const hidden = applyOrgView(chart, { hideEmpty: true, collapsed: new Set() });
    assert.equal(hidden.some((node) => node.slug === "empty_role"), false);
    const collapsed = applyOrgView(chart, { hideEmpty: false, collapsed: new Set(["owner"]) });
    assert.equal(collapsed.some((node) => node.slug === "owner"), true);
    assert.equal(collapsed.some((node) => node.slug === "president"), false);
    assert.equal(collapsed.some((node) => node.slug === "admin"), true);
  });

  it("keeps card widths equal and fits a wide monitor and a narrow pane", () => {
    const chart = buildOrgChart(roles, [
      { id: 1, name: "Avery Chen", office: "Main", roleSlug: "owner" },
      { id: 2, name: "Blake <Nguyen>", office: "Field", roleSlug: "estimator" },
    ]);
    assert.equal(orgCardHeight(0, true, false), orgCardHeight(1, false, false));
    const layout = layoutOrgChart(chart, new Set());
    assert.ok(layout.nodes.every((node) => node.w === ORG_CARD_W));
    assert.ok(layout.edges.length > 0);
    const owner = layout.nodes.find((node) => node.slug === "owner");
    const president = layout.nodes.find((node) => node.slug === "president");
    assert.ok(owner && president && president.y > owner.y);
    const wide = fitScale(layout.width, layout.height, 5120, 1440);
    const narrow = fitScale(layout.width, layout.height, 420, 700);
    assert.ok(wide > narrow);
    assert.ok(wide <= 1 && layout.width * wide <= 5120);
    assert.ok(narrow < 1 && layout.width * narrow <= 420);
    const svg = orgChartSvg(chart, layout, "Blake", { bg: "#fff", card: "#fff", border: "#111", fg: "#111", muted: "#444", line: "#111" }, new Set());
    assert.match(svg, /Blake &lt;Nguyen&gt;/);
    assert.match(svg, /Match/);
    const ops = orgChartOps(chart, layout, "Avery", { bg: "#fff", card: "#fff", border: "#111", fg: "#111", muted: "#444", line: "#111" }, new Set());
    assert.ok(ops.some((op) => op.kind === "text" && op.text === "Empty"));
    assert.ok(ops.some((op) => op.kind === "line"));
  });

  it("drops a reports-to cycle instead of looping", () => {
    const chart = buildOrgChart(
      [
        { slug: "a", label: "Alpha", rank: 40, reportsTo: "b" },
        { slug: "b", label: "Beta", rank: 20, reportsTo: "a" },
      ],
      [],
    );
    const by = new Map(chart.map((node) => [node.slug, node]));
    const seen = new Set<string>();
    let cursor: string | null = "b";
    while (cursor) {
      assert.equal(seen.has(cursor), false);
      seen.add(cursor);
      cursor = by.get(cursor)?.parentSlug ?? null;
    }
  });
});

function staff(partial: Partial<StaffPerson> & Pick<StaffPerson, "id" | "name" | "isManager">): StaffPerson {
  return {
    office: "",
    roleSlug: "viewer",
    roleLabel: "Viewer",
    supervisorId: null,
    ...partial,
  };
}

describe("org chart staff groups", () => {
  const people: StaffPerson[] = [
    staff({ id: 1, name: "Lead Quinn", roleSlug: "owner", roleLabel: "Owner", isManager: true, weight: 100 }),
    staff({ id: 2, name: "Riley North", roleSlug: "admin", roleLabel: "Admin", isManager: true, supervisorId: 1, weight: 100 }),
    staff({ id: 3, name: "Jordan South", roleSlug: "admin", roleLabel: "Admin", isManager: true, supervisorId: 1, weight: 50 }),
    staff({ id: 4, name: "Casey East", isManager: false, supervisorId: 1, weight: 100 }),
    staff({ id: 5, name: "Avery West", isManager: false, supervisorId: 1, weight: 50 }),
  ];

  it("gives managers their own cards and groups everyone else by manager and role", () => {
    const heavy = layoutOrgChart(buildStaffOrg(people), new Set(), { coequalRoots: true });
    const flipped = people.map((person) => ({ ...person, weight: person.weight === 100 ? 50 : 100 }));
    const light = layoutOrgChart(buildStaffOrg(flipped), new Set(), { coequalRoots: true });
    assert.deepEqual(heavy, light);

    const nodes = buildStaffOrg(people);
    assert.equal(nodes.filter((node) => node.kind === "manager").length, 3);
    const group = nodes.find((node) => node.kind === "group");
    assert.equal(group?.caption, "Group · 2");
    assert.deepEqual(group?.people.map((person) => person.name), ["Avery West", "Casey East"]);
    assert.equal(group?.parentSlug, "m-1");
    assert.equal(nodes.some((node) => node.kind === "manager" && node.people.length !== 1), false);

    const layout = layoutOrgChart(nodes, new Set(), { coequalRoots: true });
    const north = layout.nodes.find((node) => node.slug === "m-2");
    const south = layout.nodes.find((node) => node.slug === "m-3");
    assert.equal(north?.w, ORG_CARD_W);
    assert.equal(south?.w, ORG_CARD_W);
    assert.equal(north?.y, south?.y);
    const bracket = layout.edges.some((edge) => edge.y1 === edge.y2 && edge.x1 !== edge.x2);
    assert.equal(bracket, true);
  });

  it("draws one bracket over co-equal leads", () => {
    const nodes = buildStaffOrg([
      staff({ id: 1, name: "Riley North", isManager: true, weight: 100 }),
      staff({ id: 2, name: "Jordan South", isManager: true, weight: 50 }),
    ]);
    const layout = layoutOrgChart(nodes, new Set(), { coequalRoots: true });
    const north = layout.nodes.find((node) => node.slug === "m-1");
    const south = layout.nodes.find((node) => node.slug === "m-2");
    assert.ok(north && south);
    assert.equal(north.y, south.y);
    assert.equal(north.w, south.w);
    const bracket = layout.edges.find((edge) => edge.y1 === edge.y2 && edge.y1 < north.y && edge.x1 !== edge.x2);
    assert.ok(bracket);
  });

  it("refuses a reporting loop and a supervisor who is not a manager", () => {
    const links = [
      { id: 1, supervisorId: null, isManager: true },
      { id: 2, supervisorId: 1, isManager: true },
      { id: 3, supervisorId: 1, isManager: false },
    ];
    assert.equal(orgMoveError(links, 3, 1), null);
    assert.equal(orgMoveError(links, 3, null), null);
    assert.match(orgMoveError(links, 1, 2) ?? "", /loop/);
    assert.match(orgMoveError(links, 2, 3) ?? "", /manager/);
    assert.equal(canArrangeOrgChart({ isOwner: true, role: "viewer" }), true);
    assert.equal(canArrangeOrgChart({ isOwner: false, role: "admin" }), true);
    assert.equal(canArrangeOrgChart({ isOwner: false, role: "estimator" }), false);
  });
});
