"use strict";
const byId = id => document.getElementById(id);
const money = cents => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
let data;
async function request(body) {
  const res = await fetch("/api/payroll", body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  } : {});
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error || "Payroll request failed.");
  return payload;
}
function options(rows, placeholder) {
  return `<option value="">${placeholder}</option>` + rows.map(row => `<option value="${escape(row.id)}">${escape(row.name)}</option>`).join("");
}
function rateFields() {
  const method = byId("method").value;
  byId("rate-label").textContent = ({ "Per mile": "$ per mile", "Percentage of load": "Percent of load revenue",
    Hourly: "$ per hour", Salary: "Annual salary in dollars" })[method];
  byId("period-field").hidden = method !== "Salary";
  const rate = byId("rate");
  rate.step = method === "Per mile" ? "0.0001" : "0.01";
  rate.min = rate.step;
}
function hoursField() {
  byId("hours-field").hidden = data?.profiles.find(profile => profile.id === byId("profile").value)?.method !== "Hourly";
}
function render() {
  const { profiles, drivers, statements, canApprove } = data;
  const pick = byId("profile"), value = pick.value;
  pick.innerHTML = options(profiles, "Select a worker");
  pick.value = value;
  byId("driver").innerHTML = options(drivers, "No driver link");
  byId("edit-profile").innerHTML = options(profiles, "New payroll profile");
  hoursField();
  const approved = statements.filter(row => row.status === "Approved");
  byId("report").textContent = `${approved.length} approved · ${money(approved.reduce((total, row) => total + row.gross, 0))} gross earnings · ${money(approved.reduce((total, row) => total + row.total, 0))} reviewed total`;
  byId("statements").innerHTML = statements.slice().reverse().map(row => `<details class="panel">
    <summary class="panel-header">${escape(row.profile.name)} · ${escape(row.start)} to ${escape(row.end)} · ${escape(row.status)} · ${money(row.total)}</summary>
    <div class="panel-body">
      <p>${escape(row.profile.classification)} · ${escape(row.profile.method)}${row.hours ? ` · ${row.hours / 100} hours` : ""}</p>
      <p>Base ${money(row.earnings)} · Supplemental ${money(row.supplemental)} · Bonuses ${money(row.bonus)} · Gross ${money(row.gross)}</p>
      <p>Reimbursements ${money(row.reimbursement)} · Authorized deductions ${money(row.deduction)} · Reviewed total ${money(row.total)}</p>
      ${row.loads.length ? `<ul>${row.loads.map(load => `<li>${escape(load.description)} · ${load.miles / 100} mi · ${money(load.revenue)} revenue · ${money(load.pay)} pay</li>`).join("")}</ul>` : ""}
      ${row.note ? `<p>${escape(row.note)}</p>` : ""}
      <p>Prepared by ${escape(row.createdBy)} · ${escape(row.createdAt)}</p>
      ${row.reviewedAt ? `<p>Reviewed by ${escape(row.reviewedBy)} · ${escape(row.reviewedAt)}</p>` : ""}
      ${canApprove && row.status === "Draft" ? `<button class="primary-button" data-action="approve" data-id="${escape(row.id)}">Approve settlement</button>
         <button class="secondary-button" data-action="void" data-id="${escape(row.id)}">Void draft</button>` : ""}
    </div></details>`).join("") || "<p>No settlements yet.</p>";
}
async function refresh() {
  data = await request();
  render();
  byId("workspace").hidden = false;
}
async function submit(form, action) {
  const body = Object.fromEntries(new FormData(form));
  body.action = action;
  if (action === "draft") body.authorizedDeduction = byId("authorization").checked;
  await request(body);
  form.reset();
  await refresh();
  rateFields();
}
function run(task, control) {
  byId("notice").textContent = "";
  if (control) control.disabled = true;
  task().catch(error => { byId("notice").textContent = error.message; }).finally(() => { if (control) control.disabled = false; });
}
byId("profile-form").addEventListener("submit", event => { event.preventDefault(); run(() => submit(event.target,"profile"), event.submitter); });
byId("draft-form").addEventListener("submit", event => { event.preventDefault(); run(() => submit(event.target,"draft"), event.submitter); });
byId("method").addEventListener("change", rateFields);
byId("profile").addEventListener("change", hoursField);
byId("edit-profile").addEventListener("change", event => {
  const item = data.profiles.find(profile => profile.id === event.target.value);
  const form = byId("profile-form");
  for (const key of ["name", "driverId", "classification", "method", "periods"]) if (item?.[key]) form.elements[key].value = item[key];
  else if (key === "name" || key === "driverId") form.elements[key].value = "";
  byId("rate").value = item ? item.rate / (item.method === "Per mile" ? 10000 : 100) : "";
  rateFields();
});
byId("statements").addEventListener("click", event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  run(async () => { await request({ action: button.dataset.action, id: button.dataset.id }); await refresh(); }, button);
});
rateFields();
run(refresh);
