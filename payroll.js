const { randomUUID } = require("node:crypto");
const METHODS = ["Per mile", "Percentage of load", "Hourly", "Salary"];
const completed = new Set(["completed", "delivered", "paid"]);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

function text(value, required = true) {
  const result = typeof value === "string" ? value.trim() : "";
  if (result.length > 180 || (required && !result)) fail("Enter text of 1–180 characters in required fields.");
  return result;
}

function decimal(value, digits, field, max = 10_000_000) {
  const raw = String(value ?? 0).trim() || "0";
  const parts = /^(\d{1,9})(?:\.(\d{1,12}))?$/.exec(raw);
  if (!parts || Number(raw) > max || (parts[2] || "").replace(/0+$/, "").length > digits) {
    fail(`Enter a valid ${field.toLowerCase()} with up to ${digits} decimal places.`);
  }
  return Number(parts[1]) * 10 ** digits + Number((parts[2] || "").slice(0, digits).padEnd(digits, "0"));
}

function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) fail("Enter valid pay period dates.");
  return value;
}

function rounded(a, b, denominator) {
  const divisor = BigInt(denominator);
  return Number((BigInt(a) * BigInt(b) + divisor / 2n) / divisor);
}

function snapshot(company) {
  return company.payroll || { profiles: [], statements: [] };
}

function saveProfile(company, payroll, body) {
  if (!["Employee", "Contractor"].includes(body.classification) || !METHODS.includes(body.method)) fail("Choose a worker type and pay method.");
  const name = text(body.name), driverId = text(body.driverId, false);
  const loadBased = ["Per mile", "Percentage of load"].includes(body.method);
  if (loadBased && !driverId) fail("Link an existing driver for load-based pay.");
  if (driverId && !(company.drivers || []).some(driver => driver.id === driverId)) fail("Driver not found in this company.", 404);
  const existing = payroll.profiles.find(profile => profile.id === body.id);
  if (body.id && !existing) fail("Payroll profile not found.", 404);
  if (driverId && payroll.profiles.some(profile => profile.driverId === driverId && profile.id !== body.id)) fail("This driver already has a payroll profile.", 409);
  const rate = decimal(body.rate, body.method === "Per mile" ? 4 : 2, "Rate", body.method === "Percentage of load" ? 100 : 10_000_000);
  if (rate <= 0) fail("Enter a rate greater than zero.");
  const periods = body.method === "Salary" ? Number(body.periods) : 0;
  if (body.method === "Salary" && ![12, 24, 26, 52].includes(periods)) fail("Choose the number of pay periods per year.");
  const profile = existing || { id: randomUUID() };
  Object.assign(profile, { name, driverId, classification: body.classification, method: body.method, rate, periods });
  if (!existing) payroll.profiles.push(profile);
  return profile;
}

function startDraft(company, payroll, body, actor) {
  const profile = payroll.profiles.find(worker => worker.id === body.profileId);
  if (!profile) fail("Payroll profile not found.", 404);
  const start = date(body.start), end = date(body.end);
  if (end < start) fail("The start date must be on or before the end date.");
  const samePeriod = payroll.statements.find(row => row.status !== "Voided" && row.profile.id === profile.id && row.start === start && row.end === end);
  if (samePeriod) return samePeriod;
  if (payroll.statements.some(row => row.status !== "Voided" && row.profile.id === profile.id && start <= row.end && end >= row.start)) {
    fail("This worker already has a settlement that overlaps that period.", 409);
  }
  let earnings = 0, hours = 0, loads = [];
  if (profile.method === "Hourly") {
    hours = decimal(body.hours, 2, "Hours", 999);
    if (!hours) fail("Enter the hours worked for the period.");
    earnings = rounded(hours, profile.rate, 100);
  } else if (profile.method === "Salary") {
    earnings = rounded(profile.rate, 1, profile.periods);
  } else {
    const eligible = (company.records?.trips || []).filter(load => {
      const day = String(load.completedAt || load.deliveredAt || load.date || "").slice(0, 10);
      return load.id && profile.driverId && [load.driverId, load.assignedDriverId].includes(profile.driverId) &&
        completed.has(String(load.status || "").trim().toLowerCase()) && day >= start && day <= end;
    });
    const used = new Set(payroll.statements.filter(row => row.status !== "Voided").flatMap(row => row.loads.map(load => load.id)));
    if (!eligible.length) fail("No completed loads assigned to this driver are in the selected period.");
    if (eligible.some(load => used.has(load.id))) fail("A completed load already appears in a settlement.", 409);
    loads = [...new Map(eligible.map(load => [load.id, load])).values()].map(load => {
      const miles = decimal(load.miles, 2, "Load miles");
      const revenue = decimal(load.amount ?? load.revenue, 2, "Load revenue");
      const pay = profile.method === "Per mile" ? rounded(miles, profile.rate, 10000) : rounded(revenue, profile.rate, 10000);
      return { id: load.id, description: String(load.description || "Completed load"), miles, revenue, pay };
    });
    earnings = loads.reduce((sum, load) => sum + load.pay, 0);
  }
  const bonus = decimal(body.bonus, 2, "Bonus");
  const supplemental = decimal(body.supplemental, 2, "Supplemental earnings");
  const reimbursement = decimal(body.reimbursement, 2, "Reimbursement");
  const deduction = decimal(body.deduction, 2, "Authorized deduction");
  const note = text(body.note, Boolean(bonus || supplemental || reimbursement || deduction));
  if (deduction && body.authorizedDeduction !== true) fail("Confirm that the deduction is authorized.");
  const gross = earnings + bonus + supplemental;
  if (deduction > gross) fail("Deductions cannot exceed gross earnings.");
  const total = gross + reimbursement - deduction;
  if (!Number.isSafeInteger(total)) fail("The total is outside the supported range.");
  const record = { id: randomUUID(), profile: { ...profile }, start, end, loads, hours, earnings, bonus, supplemental, reimbursement,
    deduction, gross, total, note, status: "Draft", createdBy: actor, createdAt: new Date().toISOString() };
  payroll.statements.push(record);
  return record;
}

function change(company, body, actor, canApprove) {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail("Enter a payroll action.");
  const payroll = snapshot(company);
  let result;
  if (body.action === "profile") result = saveProfile(company, payroll, body);
  else if (body.action === "draft") result = startDraft(company, payroll, body, actor);
  else if (["approve", "void"].includes(body.action)) {
    if (!canApprove) fail("Employer approval is required.", 403);
    const row = payroll.statements.find(statement => statement.id === body.id);
    if (!row) fail("Settlement not found.", 404);
    const status = body.action === "approve" ? "Approved" : "Voided";
    if (row.status !== status) {
      if (row.status !== "Draft") fail("Only drafts can be approved or voided.", 409);
      Object.assign(row, { status, reviewedAt: new Date().toISOString(), reviewedBy: actor });
    }
    result = row;
  } else fail("Unknown payroll action.");
  company.payroll = payroll;
  return result;
}

function csv(statements) {
  const quote = value => {
    const field = String(value ?? "");
    return '"' + (/^\s*[=+@-]|^[\t\r\n]/.test(field) ? "'" : "") + field.replaceAll('"', '""') + '"';
  };
  const dollars = value => (value / 100).toFixed(2);
  return [
    ["Settlement", "Worker", "Worker type", "Period start", "Period end", "Base earnings", "Supplemental", "Bonus",
      "Gross", "Reimbursement", "Authorized deduction", "Reviewed total", "Approved by", "Approved at"],
    ...statements.filter(row => row.status === "Approved").map(row => [row.id, row.profile.name, row.profile.classification,
      row.start, row.end, ...[row.earnings, row.supplemental, row.bonus, row.gross, row.reimbursement, row.deduction, row.total].map(dollars),
      row.reviewedBy, row.reviewedAt])
  ].map(row => row.map(quote).join(",")).join("\r\n");
}

module.exports = { snapshot, change, csv };
