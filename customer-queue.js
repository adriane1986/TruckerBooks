const crypto = require("node:crypto");
const fs = require("node:fs");

const kinds = ["contract", "invite", "payment", "renewal", "capacity"];
const dayMs = 86400_000;
const initial = () => ({ prospects: [], followUps: {}, manualPayments: {}, stripe: {}, lastStripeSync: "" });
const day = value => value ? String(value).slice(0, 10) : "";
const dateLabel = (value, defaultValue = "") => day(value) || defaultValue;

function load(file) {
  try {
    return { ...initial(), ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (error) {
    if (error.code === "ENOENT") return initial();
    throw error;
  }
}

function save(file, data) {
  const temporary = file + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function build(data, companies, today, defaultAssignee, stripeConfigured) {
  const items = [];
  const linked = new Set(companies.map(company => company.prospectId).filter(Boolean));
  const soon = date => {
    const remaining = (Date.parse(date) - Date.parse(today)) / dayMs;
    return Number.isFinite(remaining) && remaining <= 60;
  };
  const add = item => items.push({
    ...item,
    followUp: data.followUps[item.id] || { assignee: defaultAssignee, lastContact: "", nextDate: item.deadline || "", note: "" }
  });
  for (const prospect of data.prospects) {
    if (linked.has(prospect.id) || prospect.closedAt) continue;
    add({ id: `contract:${prospect.id}`, kind: "contract", prospectId: prospect.id, name: prospect.businessName, email: prospect.email,
      administrator: prospect.adminName, requestedTrucks: prospect.truckLimit, edition: "Commercial", title: "Agreement awaiting signature",
      detail: prospect.truckLimit ? `${prospect.truckLimit} requested trucks` : "Truck count to confirm", deadline: "" });
  }
  for (const company of companies) {
    const { id, license, invite, setupPending, trucks, cap, subscriptionId } = company;
    const common = { companyId: id, name: company.name, email: company.email, edition: license ? "Commercial" : "Standard" };
    if (license && invite) {
      const expired = Date.parse(invite.expiresAt) <= Date.now();
      add({ ...common, id: `invite:${id}`, kind: "invite", title: expired ? "Administrator invite expired" : "Administrator invite unaccepted",
        detail: expired ? "Generate a replacement link" : "Waiting for the administrator to accept",
        deadline: dateLabel(invite.expiresAt), canInvite: license.status === "Active", setupPending: Boolean(setupPending) });
    } else if (license?.status === "Active" && setupPending) {
      add({ ...common, id: `invite:${id}`, kind: "invite", title: "Administrator needs an invitation",
        detail: "Account setup is pending", deadline: "", canInvite: true, setupPending: true });
    }
    const billing = subscriptionId && data.stripe["subscription:" + subscriptionId];
    const failed = Object.values(billing?.invoices || {}).filter(invoice => invoice.status === "failed");
    const manual = data.manualPayments["company:" + id];
    if (failed.length || manual?.status === "failed") {
      const nextRetry = failed.map(invoice => dateLabel(invoice.nextAttempt)).filter(Boolean).sort()[0];
      add({ ...common, id: `payment:${id}`, kind: "payment", title: "Payment failed",
        detail: [failed.length ? `Stripe · ${failed.length} failed ${failed.length === 1 ? "invoice" : "invoices"}` : "",
          manual?.status === "failed" ? "Recorded by RUNVARA" : ""].filter(Boolean).join(" / "),
        deadline: nextRetry || dateLabel(manual?.date), canClearManual: manual?.status === "failed" });
    }
    if (license && ["Active", "Expired"].includes(license.status) && license.endsOn && soon(license.endsOn)) {
      add({ ...common, id: `renewal:${id}:${license.endsOn}`, kind: "renewal",
        title: license.endsOn < today ? "Commercial license expired" : "Commercial license renewal",
        detail: `${license.truckLimit} licensed trucks`, deadline: license.endsOn });
    } else if (!license && billing?.renewalDate >= today && soon(billing.renewalDate) && !billing.cancelAtEnd && ["active", "trialing", "past_due"].includes(billing.status)) {
      add({ ...common, id: `renewal:${id}:${billing.renewalDate}`, kind: "renewal", title: "Subscription renewal",
        detail: "Next billing period from Stripe", deadline: billing.renewalDate });
    }
    if (Number.isFinite(cap) && trucks > cap) {
      add({ ...common, id: `capacity:${id}`, kind: "capacity", title: "Over truck limit",
        detail: `${trucks} trucks registered · ${cap} allowed`, deadline: "" });
    }
  }
  const due = item => item.followUp.nextDate || item.deadline || "9999-99-99";
  items.sort((a, b) => due(a).localeCompare(due(b)) || a.name.localeCompare(b.name));
  return {
    items, counts: Object.fromEntries(kinds.map(kind => [kind, items.filter(item => item.kind === kind).length])),
    billing: { configured: stripeConfigured, lastSync: data.lastStripeSync }
  };
}

function validStripeSignature(raw, header, secret, now = Date.now()) {
  const entries = String(header || "").split(",").map(part => part.trim().split("="));
  const timestamp = entries.find(([key]) => key === "t")?.[1];
  if (!/^\d{1,12}$/.test(timestamp || "") || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) return false;
  const digest = crypto.createHmac("sha256", secret).update(timestamp + ".").update(raw).digest();
  return entries.some(([key, value]) => key === "v1" && /^[a-f0-9]{64}$/i.test(value || "") &&
    crypto.timingSafeEqual(digest, Buffer.from(value, "hex")));
}

const invoiceStatus = { "invoice.payment_failed": "failed", "invoice.paid": "paid", "invoice.voided": "voided" };
const subscriptionEvents = new Set(["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"]);
const stripeId = object => typeof object === "string" ? object : object?.id;
const validId = (value, prefix) => typeof value === "string" && value.startsWith(prefix) && /^[\w-]{1,120}$/.test(value);
const epochDate = value => Number.isSafeInteger(value) && value > 0 && value < 253402300799 ? new Date(value * 1000).toISOString() : "";

function applyStripe(data, event, companies) {
  const object = event?.data?.object;
  if (!object || !Number.isSafeInteger(event.created) || !epochDate(event.created) || !validId(event.id, "evt_")) return false;
  const subscriptionEvent = subscriptionEvents.has(event.type);
  const status = Object.hasOwn(invoiceStatus, event.type) ? invoiceStatus[event.type] : "";
  if (!subscriptionEvent && !status) return false;
  const subscriptionId = subscriptionEvent ? object.id : stripeId(object.parent?.subscription_details?.subscription || object.subscription);
  if (!validId(subscriptionId, "sub_") || !companies.some(company => !company.license && company.subscriptionId === subscriptionId &&
    (!company.stripeCustomerId || company.stripeCustomerId === stripeId(object.customer)))) return false;
  const key = "subscription:" + subscriptionId;
  const ledger = data.stripe[key] || { invoices: {} };
  if (subscriptionEvent) {
    if (ledger.subscriptionEvent === event.id || ledger.subscriptionUpdated > event.created ||
        ledger.subscriptionUpdated === event.created && ledger.status === "canceled") return false;
    const itemEnds = (Array.isArray(object.items?.data) ? object.items.data : []).map(item => epochDate(item.current_period_end)).filter(Boolean).sort();
    ledger.renewalDate = day(epochDate(object.current_period_end) || itemEnds[0]);
    ledger.status = event.type === "customer.subscription.deleted" ? "canceled" : String(object.status || "");
    ledger.cancelAtEnd = Boolean(object.cancel_at_period_end || object.cancel_at);
    ledger.subscriptionEvent = event.id;
    ledger.subscriptionUpdated = event.created;
  } else {
    if (!validId(object.id, "in_")) return false;
    const previous = ledger.invoices[object.id];
    if (previous && (previous.eventId === event.id || previous.created > event.created ||
        previous.created === event.created && previous.status !== "failed" && status === "failed")) return false;
    ledger.invoices[object.id] = { status, created: event.created, eventId: event.id, nextAttempt: epochDate(object.next_payment_attempt) };
  }
  data.stripe[key] = ledger;
  data.lastStripeSync = new Date().toISOString();
  return true;
}

module.exports = { load, save, build, validStripeSignature, applyStripe };
