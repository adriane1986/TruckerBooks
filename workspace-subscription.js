const packages = Object.freeze({
  multiCompanyStarter: { id: "multiCompanyStarter", name: "Multi-Company Starter", companyLimit: 5, monthlyPrice: 149 },
  multiCompanyPro: { id: "multiCompanyPro", name: "Multi-Company Pro", companyLimit: 15, monthlyPrice: 299 }
});

function planFor(id) {
  return typeof id === "string" && Object.hasOwn(packages, id) ? packages[id] : null;
}

function publicWorkspace(user) {
  const stored = user.workspaceSubscription;
  const plan = planFor(stored?.planId);
  if (!plan) return null;
  const active = Boolean(stored.subscriptionId && stored.paidThrough > Date.now() / 1000);
  return { plan, active, hasSubscription: Boolean(stored.subscriptionId) };
}

function verifiedPayment(user, session) {
  const workspace = user.workspaceSubscription;
  const plan = planFor(workspace?.planId);
  const subscriptionId = session?.subscription?.id;
  return Boolean(plan && session?.id === workspace.checkoutSessionId &&
    session.client_reference_id === user.id && session.metadata?.workspacePlan === plan.id &&
    session.mode === "subscription" && session.status === "complete" &&
    session.payment_status === "paid" && session.currency === "usd" &&
    session.amount_total === plan.monthlyPrice * 100 &&
    typeof subscriptionId === "string" && subscriptionId.startsWith("sub_"));
}

function paidThrough(subscription) {
  if (subscription?.status !== "active") return 0;
  const end = subscription.items?.data?.[0]?.current_period_end ?? subscription.current_period_end;
  return Number.isSafeInteger(end) ? end : 0;
}

module.exports = { planFor, publicWorkspace, verifiedPayment, paidThrough };
