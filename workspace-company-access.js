const { randomUUID } = require("node:crypto");
const workspaceBilling = require("./workspace-subscription");

const sections = {
  trips: { label: "Trips and loads", fields: ["date", "description", "origin", "destination", "miles", "status"] },
  expenses: { label: "Expenses", fields: ["date", "description", "amount", "status"] },
  invoices: { label: "Invoices", fields: ["date", "description", "amount", "status"] },
  maintenance: { label: "Maintenance", fields: ["date", "description", "amount", "status"] }
};
const permissions = Object.entries(sections).map(([id, section]) => ({ id, label: section.label }));

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function dotNumber(input) {
  const value = String(input ?? "").trim().replace(/^(?:US)?DOT\s*#?\s*/i, "");
  return /^\d{1,10}$/.test(value) ? value.replace(/^0+(?=\d)/, "") : "";
}

function isCarrier(company) {
  return company && !workspaceBilling.publicWorkspace(company);
}

function requestView(row, company) {
  const result = { id: row.id, status: row.status, dot: row.dot, permissions: row.permissions, requestedAt: row.requestedAt };
  if (row.status === "Approved" && isCarrier(company)) result.companyName = company.businessName;
  return result;
}

function isOpen(row) {
  return row.status === "Pending" || row.status === "Approved";
}

function list(db, account, requests, workspace) {
  if (workspace) {
    const rows = requests.filter(row => row.workspaceId === account.id);
    return { permissions, requests: rows.map(row => requestView(row, db.users.find(user => user.id === row.companyId))) };
  }
  const rows = requests.filter(row => row.companyId === account.id)
    .map(row => {
      const requester = db.users.find(user => user.id === row.workspaceId);
      return { ...requestView(row, account), workspaceName: requester?.businessName || "Multi-Company workspace",
        workspaceEmail: requester?.email || "" };
    });
  return { permissions, requests: rows };
}

function apply({ db, account, delegated, method, action, id, body, scopeCompanyCollection }) {
  if (!account) fail(401, "Sign in to manage company access.");
  if (delegated || (account.adminRole || "owner") !== "owner") fail(403, "Company owner access is required.");
  const workspace = workspaceBilling.publicWorkspace(account);
  if (workspace && !workspace.active) fail(403, "An active Multi-Company subscription or a test access grant is required.");
  const requests = db.workspaceCompanyAccess || [];

  if (action === "requests" && method === "GET" && !id) {
    return { payload: list(db, account, requests, workspace) };
  }

  if (action === "requests" && method === "POST" && !id && workspace) {
    const dot = dotNumber(body?.dot);
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!dot || dot === "0" || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      fail(400, "Enter the carrier's USDOT number and the owner account email.");
    }
    const company = db.users.find(user => isCarrier(user) && dotNumber(user.dotNumber) === dot &&
      String(user.email || "").toLowerCase() === email);
    if (!company) fail(404, "No carrier was found with that DOT number and owner email.");
    const open = requests.filter(row => row.workspaceId === account.id && isOpen(row));
    const existing = open.find(row => row.companyId === company.id);
    if (existing) return { payload: requestView(existing, company) };
    if (open.length >= workspace.plan.companyLimit) fail(409, "The workspace has reached its company limit. Pending requests count toward the limit.");
    const row = { id: randomUUID(), workspaceId: account.id, companyId: company.id, dot, status: "Pending",
      permissions: [], requestedAt: new Date().toISOString() };
    requests.push(row);
    db.workspaceCompanyAccess = requests;
    return { payload: requestView(row, company), changed: true, audit: "Multi-Company access requested", company };
  }

  if (action === "requests" && method === "PATCH" && !workspace) {
    const row = requests.find(item => item.id === id && item.companyId === account.id);
    if (!row) fail(404, "Access request not found.");
    const decision = body?.decision;
    const allowed = { Pending: ["approve", "decline"], Approved: ["update", "revoke"] };
    if (!allowed[row.status]?.includes(decision)) fail(409, "This request cannot be changed with that action.");
    const scopes = body?.permissions;
    if (decision === "approve" || decision === "update") {
      if (!Array.isArray(scopes) || !scopes.length || scopes.some(scope => typeof scope !== "string" || !Object.hasOwn(sections, scope))) {
        fail(400, "Select at least one permission from the list.");
      }
      row.permissions = [...new Set(scopes)];
      row.status = "Approved";
    } else {
      row.permissions = [];
      row.status = decision === "revoke" ? "Revoked" : "Declined";
    }
    row.updatedAt = new Date().toISOString();
    return { changed: true, audit: decision === "update" ? "Multi-Company permissions updated" : "Multi-Company access " + row.status.toLowerCase(),
      company: account, payload: requestView(row, account) };
  }

  if (action === "companies" && method === "GET" && workspace) {
    const row = requests.find(item => item.id === id && item.workspaceId === account.id && item.status === "Approved");
    const company = row && db.users.find(user => user.id === row.companyId);
    if (!isCarrier(company)) fail(404, "Approved company not found.");
    const records = row.permissions.filter(scope => Object.hasOwn(sections, scope)).map(scope => {
      const section = sections[scope];
      const rows = scopeCompanyCollection(company, company.records?.[scope]).slice(-50).reverse()
        .map(record => Object.fromEntries(section.fields.map(field => {
          const value = record[field];
          return [field, typeof value === "string" || typeof value === "number" ? value : ""];
        })));
      return { label: section.label, id: scope, fields: section.fields, rows };
    });
    return { payload: { company: requestView(row, company), records } };
  }

  fail(403, "This account cannot perform that company access action.");
}

module.exports = { apply };
