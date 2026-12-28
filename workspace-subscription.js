const packages = Object.freeze({
  multiCompanyStarter: { id: "multiCompanyStarter", name: "Multi-Company Starter", companyLimit: 5, monthlyPrice: 149 },
  multiCompanyPro: { id: "multiCompanyPro", name: "Multi-Company Pro", companyLimit: 15, monthlyPrice: 299 }
});
const previewEmail = process.env.RUNVARA_WORKSPACE_PREVIEW_EMAIL?.trim().toLowerCase();
const previewExpiresAt = Date.parse(process.env.RUNVARA_WORKSPACE_PREVIEW_UNTIL || "");

function planFor(id) {
  return typeof id === "string" && Object.hasOwn(packages, id) ? packages[id] : null;
}

function publicWorkspace(user) {
  const stored = user.workspaceSubscription;
  const plan = planFor(stored?.planId);
  if (!plan) return null;
  const now = Date.now();
  const paid = Boolean(stored.subscriptionId && stored.paidThrough > now / 1000);
  const previewEndsAt = !paid && previewEmail && user.emailVerified === true &&
    user.email === previewEmail && previewExpiresAt > now ? new Date(previewExpiresAt).toISOString() : null;
  return { plan, active: paid || Boolean(previewEndsAt), hasSubscription: Boolean(stored.subscriptionId), previewEndsAt };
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
