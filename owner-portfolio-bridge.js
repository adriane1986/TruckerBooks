const { timingSafeEqual } = require("node:crypto");
const { join } = require("node:path");
const queue = require("./customer-queue");
const key = Buffer.from(process.env.RUNVARA_OWNER_BRIDGE_KEY || "");
const base = "/api/owner/customer-queue";

function referralRows(users, isActive) {
  const customers = new Map(users.map(user => [user.id, user]));
  return users.flatMap(user => (user.commissions || []).map(reward => {
    const referred = customers.get(reward.referredUserId);
    const freeMonth = reward.rewardType === "free_month";
    return {
      id: reward.id, subscriber: user.businessName, subscriberEmail: user.email,
      referred: referred?.businessName || reward.referredBusinessName || "Unknown customer",
      referredStatus: referred ? (isActive(referred) ? "Paid and active" : "Payment or active status pending") : "Account unavailable",
      reward: freeMonth ? "One free month" : (reward.rewardLabel || "Legacy referral"), status: reward.status,
      eligibleAt: reward.eligibleAt || "", earnedAt: reward.earnedAt || "",
      billingStatus: freeMonth && reward.status === "earned" ? "Stripe disconnected · not verified" : ""
    };
  }));
}

async function handle(req, res, pathname, context) {
  const { sendJson, sendError, readBody, readDb, writeDb, releaseEligibleBonuses, dataDir, ownerEmail,
    ownerCustomerSummary, isActiveReferralCustomer } = context;
  const supplied = Buffer.from(String(req.headers["x-runvara-owner-bridge"]));
  const read = req.method === "GET" && ["/api/owner/portfolio", base].includes(pathname);
  const payment = req.method === "POST" && pathname === base + "/payment";
  res.setHeader("Cache-Control", "no-store");
  if ((!read && !payment) || key.length < 32 || key.length !== supplied.length || !timingSafeEqual(key, supplied)) {
    return sendError(res, 403, "Owner connection is unavailable for this request.");
  }
  const input = payment ? await readBody(req) : null;
  const db = readDb();
  const { users } = db;
  const records = users.map(user => {
    const { id, businessName, email, status, subscriptionName, trucksUsed, trucksAllowed } = ownerCustomerSummary(user);
    return { id, name: businessName, email, status, subscriptionName, trucksUsed, trucksAllowed,
      subscriptionStatus: user.firstMonthPaid ? "Payment recorded in RUNVARA" : "No payment recorded in RUNVARA", license: null };
  });
  if (pathname === "/api/owner/portfolio") {
    if (releaseEligibleBonuses(db, true)) writeDb(db);
    return sendJson(res, 200, { edition: "runvara", customers: records, referrals: referralRows(users, isActiveReferralCustomer) });
  }
  const file = join(dataDir, "customer-follow-up.json");
  const data = queue.load(file);
  const today = new Date().toISOString().slice(0, 10);
  if (payment) {
    if (!records.some(record => record.id === input?.companyId)) return sendError(res, 404, "Customer not found.");
    const key = "company:" + input.companyId;
    if (input.status === "failed") {
      const date = input.date;
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
          new Date(date).toISOString().slice(0, 10) !== date || date > today) return sendError(res, 400, "Enter a failure date on or before today.");
      data.manualPayments[key] = { status: "failed", date };
    } else if (input.status === "cleared") {
      delete data.manualPayments[key];
    } else {
      return sendError(res, 400, "Choose a payment follow-up status.");
    }
    queue.save(file, data);
  }
  return sendJson(res, 200, queue.build(data, records.map(record => ({ ...record, trucks: record.trucksUsed, cap: record.trucksAllowed })),
    today, ownerEmail, false));
}

module.exports = { handle };
