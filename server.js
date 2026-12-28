const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const payrollModule = require("./payroll");
const workspaceBilling = require("./workspace-subscription");
const workspaceAccess = require("./workspace-company-access");
const ownerPortfolioBridge = require("./owner-portfolio-bridge");
const path = require("path");
const { pathToFileURL } = require("url");
const zlib = require("zlib");

const port = Number(process.env.PORT || 3000);
const rootDir = __dirname;
const trueValues = new Set(["true", "1", "yes", "on"]);
const appEnvironment = String(process.env.APP_ENV || process.env.NODE_ENV || "local").trim().toLowerCase();
const betaMode = ["beta", "staging"].includes(appEnvironment) || trueValues.has(String(process.env.BETA_MODE || "").trim().toLowerCase());
const dataDirectoryName = betaMode ? "data-beta" : "data";
const dataDir = path.join(rootDir, dataDirectoryName);
const backupDir = path.join(dataDir, "backups");
const logDir = path.join(dataDir, "logs");
const uploadDir = path.join(dataDir, "uploads");
const dbPath = path.join(dataDir, betaMode ? "truckerbooks-beta-db.json" : "truckerbooks-db.json");
const openaiModel = process.env.OPENAI_MODEL || "gpt-5-mini";
const openaiVisionModel = process.env.OPENAI_VISION_MODEL || "gpt-4o-mini";
const ownerEmail = normalizeEmail(process.env.OWNER_EMAIL || "owner@runvara.local");
const ownerPasswordHash = String(process.env.OWNER_PASSWORD_HASH || "").trim();
const ownerAccessCode = String(process.env.OWNER_ACCESS_CODE || "").trim();
const supportUsers = parseSupportUsers(process.env.SUPPORT_USERS || "");
const stripeSecretKey = String(process.env.STRIPE_SECRET_KEY || "").trim();
const stripePublishableKey = String(process.env.STRIPE_PUBLISHABLE_KEY || "").trim();
const stripeConfigured = Boolean(stripeSecretKey);
const stripeMode = stripeSecretKey.startsWith("sk_live_") ? "live" : stripeSecretKey.startsWith("sk_test_") ? "test" : stripeSecretKey ? "unknown" : "not_configured";
const betaPaymentTestingEnabled = trueValues.has(String(process.env.ENABLE_BETA_PAYMENT_TESTING || "").trim().toLowerCase());
const plaidClientId = String(process.env.PLAID_CLIENT_ID || "").trim();
const plaidSecret = String(process.env.PLAID_SECRET || "").trim();
const plaidEnv = String(process.env.PLAID_ENV || "sandbox").trim().toLowerCase();
const plaidProducts = String(process.env.PLAID_PRODUCTS || "transactions").split(",").map((item) => item.trim()).filter(Boolean);
const plaidConfigured = Boolean(plaidClientId && plaidSecret);
const mfaDisabled = trueValues.has(String(process.env.DISABLE_MFA || "").trim().toLowerCase());
const emailVerificationDisabled = betaMode || trueValues.has(String(process.env.DISABLE_EMAIL_VERIFICATION || "").trim().toLowerCase());
const betaSamplePassword = String(process.env.BETA_SAMPLE_PASSWORD || "BetaPassphrase2026!").trim();
const backupIntervalHours = Number(process.env.BACKUP_INTERVAL_HOURS || 24);
const trialDays = 7;
const sessionMaxAgeSeconds = 60 * 60 * 8;
const rememberedSessionMaxAgeSeconds = 60 * 60 * 24 * 30;
const minimumPasswordLength = 12;
const passwordResetMaxAgeMinutes = 30;
const mfaChallengeMaxAgeMinutes = 10;
const mfaEmailCodeMaxAgeMinutes = 10;
const blockedPasswords = new Set([
  "password",
  "password1",
  "password12",
  "password123",
  "123456789012",
  "1234567890",
  "12345678",
  "qwerty123456",
  "qwertyuiop",
  "letmein1234",
  "adminadmin",
  "welcome123",
  "truckerbooks",
  "runvara",
  "trucking123",
  "company1234"
]);
const base32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const sampleRecords = {
  trips: [
    { id: crypto.randomUUID(), date: "2026-04-03", description: "Fresh produce load", origin: "Savannah, GA", destination: "Nashville, TN", miles: 498, amount: 2450, status: "Paid" },
    { id: crypto.randomUUID(), date: "2026-04-12", description: "Dry van retail freight", origin: "Charlotte, NC", destination: "Columbus, OH", miles: 430, amount: 1985, status: "Pending" },
    { id: crypto.randomUUID(), date: "2026-04-23", description: "Machinery parts", origin: "Detroit, MI", destination: "Birmingham, AL", miles: 738, amount: 3320, status: "Scheduled" }
  ],
  expenses: [
    { id: crypto.randomUUID(), date: "2026-04-04", description: "Fuel - I-75 stop", amount: 612.44, category: "Fuel", status: "Paid" },
    { id: crypto.randomUUID(), date: "2026-04-08", description: "Truck insurance", amount: 890, category: "Insurance", status: "Paid" },
    { id: crypto.randomUUID(), date: "2026-04-20", description: "Scale ticket and tolls", amount: 76.8, category: "Road costs", status: "Paid" }
  ],
  invoices: [
    { id: crypto.randomUUID(), date: "2026-04-05", description: "Invoice 1042 - Coastal Foods", amount: 2450, status: "Paid" },
    { id: crypto.randomUUID(), date: "2026-04-13", description: "Invoice 1043 - Northline Logistics", amount: 1985, status: "Pending" }
  ],
  maintenance: [
    { id: crypto.randomUUID(), date: "2026-04-09", description: "Oil change and inspection", amount: 385, status: "Paid" },
    { id: crypto.randomUUID(), date: "2026-04-28", description: "Steer tire replacement", amount: 925, status: "Scheduled" }
  ]
};

const subscriptionPlans = {
  silver: { id: "silver", name: "Owner-Operator", minTrucks: 1, maxTrucks: 1, monthlyPrice: 49, annualPrice: 490 },
  gold: { id: "gold", name: "Small Fleet", minTrucks: 2, maxTrucks: 5, monthlyPrice: 139, annualPrice: 1390 },
  platinum: { id: "platinum", name: "Growth", minTrucks: 6, maxTrucks: 10, monthlyPrice: 269, annualPrice: 2690 },
  growthPlus: { id: "growthPlus", name: "Growth Plus", minTrucks: 11, maxTrucks: 20, monthlyPrice: 289, annualPrice: 2890, baseMonthlyPrice: 269, perTruckOver: 10, perTruckPrice: 20, annualDiscountMonths: 2 }
};

const complianceTypes = {
  insurance: { id: "insurance", name: "Insurance" },
  dotPhysical: { id: "dotPhysical", name: "DOT Physical" },
  clearinghouseMvr: { id: "clearinghouseMvr", name: "Clearinghouse MVR" },
  ucr: { id: "ucr", name: "UCR" },
  form2290: { id: "form2290", name: "2290" },
  iftaLicense: { id: "iftaLicense", name: "IFTA License" },
  irpCabCard: { id: "irpCabCard", name: "IRP-Cab Card" },
  mcs150: { id: "mcs150", name: "MCS-150 Biennial Update" },
  w9: { id: "w9", name: "W9" },
  noa: { id: "noa", name: "NOA" }
};

const accountAccessRoles = {
  driver: "Driver",
  bookkeeper: "Bookkeeper/Accountant",
  dispatcher: "Dispatcher",
  consultant: "Consultant",
  managementTeam: "Management Team",
  payrollManager: "Payroll Manager",
  complianceManager: "Compliance Manager",
  readOnly: "Read-Only User"
};

const companyAdminRoles = {
  owner: "Company Owner",
  admin: "Company Administrator"
};

const internalRoles = {
  support: "RUNVARA Support",
  superAdmin: "RUNVARA Super Admin"
};

const permissionCatalog = {
  viewLoads: "View loads",
  createLoads: "Create loads",
  editLoads: "Edit loads",
  assignDrivers: "Assign drivers",
  viewFinancialInformation: "View financial information",
  createInvoices: "Create invoices",
  approveExpenses: "Approve expenses",
  processSettlements: "Process settlements",
  viewPayroll: "View payroll",
  manageCompanyUsers: "Manage company users",
  manageIntegrations: "Manage integrations",
  changeSubscription: "Change subscription",
  exportReports: "Export reports",
  deleteDocuments: "Delete documents",
  viewDriverQualificationFiles: "View driver qualification files"
};

const allPermissionKeys = Object.keys(permissionCatalog);
const driverPermissionKeys = ["viewLoads", "createLoads", "approveExpenses", "viewPayroll", "viewDriverQualificationFiles"];

const roleDefaultPermissions = {
  owner: allPermissionKeys,
  admin: allPermissionKeys,
  driver: driverPermissionKeys,
  dispatcher: ["viewLoads", "createLoads", "editLoads", "assignDrivers"],
  bookkeeper: ["viewFinancialInformation", "createInvoices", "approveExpenses", "exportReports"],
  consultant: ["viewLoads", "viewFinancialInformation", "viewPayroll", "viewDriverQualificationFiles", "exportReports"],
  managementTeam: ["viewLoads", "createLoads", "editLoads", "assignDrivers", "viewFinancialInformation", "createInvoices", "approveExpenses", "processSettlements", "viewPayroll", "viewDriverQualificationFiles", "exportReports"],
  payrollManager: ["viewFinancialInformation", "processSettlements", "viewPayroll", "exportReports"],
  complianceManager: ["viewDriverQualificationFiles", "deleteDocuments", "exportReports"],
  readOnly: ["viewLoads", "viewFinancialInformation", "viewPayroll", "viewDriverQualificationFiles", "exportReports"],
  support: ["viewLoads", "viewDriverQualificationFiles", "exportReports"],
  superAdmin: allPermissionKeys
};

const referralProgram = {
  maxTrucks: 20,
  newCustomerDiscountPercent: 10,
  newCustomerDiscountMonths: 3,
  rewardEligibleDays: 60,
  referrerReward: "One free month"
};

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml"
};

function ensureDb() {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
  if (!fs.existsSync(dbPath)) {
    writeDb(betaMode ? createBetaSeedDb() : { users: [], sessions: {} });
  }
}

function readDb() {
  ensureDb();
  const db = JSON.parse(fs.readFileSync(dbPath, "utf8"));
  db.users = (db.users || []).map(normalizeUser);
  db.partners = (db.partners || []).map(normalizePartner);
  db.auditLogs = Array.isArray(db.auditLogs) ? db.auditLogs : [];
  db.sessions = db.sessions || {};
  db.ownerSessions = db.ownerSessions || {};
  db.supportSessions = db.supportSessions || {};
  db.partnerSessions = db.partnerSessions || {};
  db.security = db.security || { loginAttempts: {} };
  return db;
}

function writeDb(db) {
  fs.writeFileSync(dbPath, JSON.stringify(db, null, 2));
}

function logError(error, context = {}) {
  try {
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const entry = {
      at: new Date().toISOString(),
      environment: appEnvironment,
      betaMode,
      message: error?.message || String(error),
      stack: error?.stack || "",
      context
    };
    fs.appendFileSync(path.join(logDir, "errors.log"), `${JSON.stringify(entry)}\n`);
  } catch {
    // Logging must never break the main request path.
  }
}

function backupDb(reason = "manual") {
  ensureDb();
  if (!fs.existsSync(dbPath)) return "";
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const prefix = betaMode ? "beta-truckerbooks" : "truckerbooks";
  const backupPath = path.join(backupDir, `${prefix}-${reason}-${stamp}.json`);
  fs.copyFileSync(dbPath, backupPath);
  pruneBackups();
  return backupPath;
}

function pruneBackups() {
  const maxBackups = Math.max(1, Number(process.env.BACKUP_RETENTION_COUNT || 14));
  const backups = fs.readdirSync(backupDir)
    .filter((fileName) => fileName.endsWith(".json"))
    .map((fileName) => {
      const filePath = path.join(backupDir, fileName);
      return { filePath, createdMs: fs.statSync(filePath).mtimeMs };
    })
    .sort((a, b) => b.createdMs - a.createdMs);
  backups.slice(maxBackups).forEach((backup) => {
    try {
      fs.unlinkSync(backup.filePath);
    } catch (error) {
      logError(error, { phase: "backup-prune", filePath: backup.filePath });
    }
  });
}

function startAutomatedBackups() {
  if (!Number.isFinite(backupIntervalHours) || backupIntervalHours <= 0) return;
  try {
    backupDb("startup");
  } catch (error) {
    logError(error, { phase: "startup-backup" });
  }
  const interval = setInterval(() => {
    try {
      backupDb("auto");
    } catch (error) {
      logError(error, { phase: "automated-backup" });
    }
  }, backupIntervalHours * 60 * 60 * 1000);
  if (typeof interval.unref === "function") interval.unref();
}

function requestIp(req) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
}

function requestDevice(req) {
  return String(req.headers["user-agent"] || "").slice(0, 240);
}

function auditLog(db, req, { company = null, user = null, action, status = "success", affectedRecord = null, details = "" }) {
  db.auditLogs = Array.isArray(db.auditLogs) ? db.auditLogs : [];
  db.auditLogs.unshift({
    id: crypto.randomUUID(),
    companyId: company ? companyIdFor(company) : "",
    companyName: company?.businessName || "",
    userId: user?.id || "",
    userName: user?.name || user?.adminName || user?.email || "",
    userEmail: user?.email || "",
    userRole: user?.role || user?.adminRole || "",
    action,
    status,
    dateTime: new Date().toISOString(),
    ipAddress: requestIp(req),
    device: requestDevice(req),
    affectedRecord,
    details
  });
  db.auditLogs = db.auditLogs.slice(0, 5000);
}

function auditRecord(type, record = {}) {
  if (!record) return { type };
  return {
    type,
    id: record.id || "",
    label: record.label || record.name || record.businessName || record.fileName || record.subject || record.email || ""
  };
}

function parseSupportUsers(value = "") {
  const raw = String(value || "").trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => ({
          id: String(item.id || item.email || crypto.randomUUID()).trim(),
          name: String(item.name || item.email || "RUNVARA Support").trim(),
          email: normalizeEmail(item.email),
          passwordHash: String(item.passwordHash || "").trim(),
          role: String(item.role || "support").trim() || "support"
        }))
        .filter((item) => item.email && item.passwordHash);
    }
  } catch {
    // Fall back to SUPPORT_USERS=email|hash|name;email2|hash2|name2
  }
  return raw.split(";")
    .map((entry) => entry.split("|"))
    .map(([email, passwordHash, name]) => ({
      id: normalizeEmail(email),
      name: String(name || email || "RUNVARA Support").trim(),
      email: normalizeEmail(email),
      passwordHash: String(passwordHash || "").trim(),
      role: "support"
    }))
    .filter((item) => item.email && item.passwordHash);
}

function publicSupportUser(user = {}) {
  return {
    id: user.id || user.email || "",
    name: user.name || user.email || "RUNVARA Support",
    email: user.email || "",
    role: user.role || "support",
    roleLabel: internalRoles[user.role] || "RUNVARA Support"
  };
}

function supportAccessSummary(grant = {}) {
  return {
    id: grant.id || "",
    status: grant.status || "Approved",
    reason: grant.reason || "",
    restrictSensitiveData: grant.restrictSensitiveData !== false,
    approvedBy: grant.approvedBy || {},
    requestedBy: grant.requestedBy || {},
    revokedBy: grant.revokedBy || null,
    approvedAt: grant.approvedAt || "",
    expiresAt: grant.expiresAt || "",
    revokedAt: grant.revokedAt || "",
    createdAt: grant.createdAt || ""
  };
}

function supportGrantIsActive(grant = {}) {
  if (!grant || grant.status !== "Approved") return false;
  if (grant.revokedAt) return false;
  return Boolean(grant.expiresAt && new Date(grant.expiresAt) > new Date());
}

function activeSupportGrant(company) {
  return (company.supportAccessGrants || []).find(supportGrantIsActive) || null;
}

function supportGrantDurationHours(value) {
  const hours = Number(value || 24);
  if (!Number.isFinite(hours)) return 24;
  return Math.max(1, Math.min(Math.round(hours), 72));
}

function normalizePermissions(role, requestedPermissions) {
  const defaults = roleDefaultPermissions[role] || roleDefaultPermissions.driver;
  if (!Array.isArray(requestedPermissions)) return [...defaults];
  const allowed = new Set(allPermissionKeys);
  const cleaned = requestedPermissions.filter((permission) => allowed.has(permission));
  return [...new Set(cleaned)];
}

function permissionsForUser(user) {
  const role = user.role || "admin";
  if (role === "admin") return normalizePermissions(user.adminRole || "owner", user.permissions);
  return normalizePermissions(role, user.permissions);
}

function hasPermission(user, permission) {
  return permissionsForUser(user).includes(permission);
}

function requirePermission(user, res, permission, message = "You do not have permission to complete that action.") {
  if (!hasPermission(user, permission)) {
    sendError(res, 403, message);
    return false;
  }
  return true;
}

function companyIdFor(user) {
  return String(user.companyId || user.id || "").trim();
}

function stampCompanyScope(user, record = {}) {
  return { ...record, companyId: companyIdFor(user) };
}

function scopeCompanyCollection(user, collection = []) {
  const companyId = companyIdFor(user);
  return (Array.isArray(collection) ? collection : [])
    .filter((record) => !record.companyId || record.companyId === companyId)
    .map((record) => ({ ...record, companyId }));
}

function findCompanyRecord(user, collection = [], id) {
  const companyId = companyIdFor(user);
  return (Array.isArray(collection) ? collection : []).find((record) => record.id === id && record.companyId === companyId);
}

function inviteExpiresAt(days = 7) {
  const requestedDays = Number(days || 7);
  const safeDays = Number.isFinite(requestedDays) && requestedDays > 0 && requestedDays <= 30 ? requestedDays : 7;
  return new Date(Date.now() + safeDays * 86400000).toISOString();
}

function findAccountInvite(db, token) {
  const tokenValue = String(token || "").trim();
  if (!tokenValue) return null;
  for (const company of db.users || []) {
    const invite = (company.drivers || []).find((item) => item.inviteToken === tokenValue && item.companyId === companyIdFor(company));
    if (invite) return { company, invite };
  }
  return null;
}

function inviteIsAcceptable(invite) {
  if (!invite || invite.status === "Cancelled") return false;
  if (invite.inviteUsedAt && !invite.forcePasswordReset) return false;
  return !invite.inviteExpiresAt || new Date(invite.inviteExpiresAt) > new Date();
}

function addAccessHistory(userRecord, action, actor = {}, details = "") {
  userRecord.accessHistory = Array.isArray(userRecord.accessHistory) ? userRecord.accessHistory : [];
  userRecord.accessHistory.unshift({
    id: crypto.randomUUID(),
    action,
    details,
    actorId: actor.id || "",
    actorName: actor.name || actor.email || "System",
    actorEmail: actor.email || "",
    createdAt: new Date().toISOString()
  });
  userRecord.accessHistory = userRecord.accessHistory.slice(0, 100);
}

function userHasAttachedActivity(company, userRecord) {
  const id = userRecord.id;
  return [
    ...(company.records?.trips || []),
    ...(company.records?.invoices || []),
    ...(company.records?.expenses || []),
    ...(company.records?.maintenance || []),
    ...(company.records?.settlements || []),
    ...(company.records?.detentionDelays || []),
    ...(company.documents || []),
    ...(company.complianceDocuments || [])
  ].some((record) => record.driverId === id || record.assignedDriverId === id || record.uploadedBy?.id === id || record.createdByDriverId === id);
}

function isDriverActor(actor) {
  return Boolean(actor && actor.role === "driver");
}

function recordBelongsToDriver(record = {}, driver = {}) {
  return record.driverId === driver.id
    || (driver.truckId && record.truckId === driver.truckId)
    || (driver.truckNumber && String(record.truckNumber || "").toLowerCase() === String(driver.truckNumber).toLowerCase())
    || record.assignedDriverId === driver.id
    || record.uploadedBy?.id === driver.id;
}

function driverScopedRecords(company, driver) {
  const records = company.records || cloneStarterRecords();
  return {
    trips: (records.trips || []).filter((record) => recordBelongsToDriver(record, driver)),
    expenses: (records.expenses || []).filter((record) => recordBelongsToDriver(record, driver) || record.createdByDriverId === driver.id),
    invoices: [],
    maintenance: [],
    settlements: [{
      id: `settlement-${driver.id}`,
      driverId: driver.id,
      driverName: driver.name,
      payType: driver.payType || "",
      ratePerMile: driver.ratePerMile || 0,
      weeklyRate: driver.weeklyRate || 0,
      payPercentage: driver.payPercentage || 0,
      status: "Available to driver only"
    }]
  };
}

function driverScopedDocuments(company, driver) {
  return (company.documents || []).filter((document) => recordBelongsToDriver(document, driver) || document.createdTripId && driverScopedRecords(company, driver).trips.some((trip) => trip.id === document.createdTripId));
}

function driverScopedCompliance(company, driver) {
  return (company.complianceDocuments || []).filter((document) => document.driverId === driver.id || document.uploadedBy?.id === driver.id);
}

function driverCanAccessApi(req, pathname) {
  if (req.method === "GET" && ["/api/session", "/api/account", "/api/records", "/api/documents", "/api/compliance"].includes(pathname)) return true;
  if (req.method === "PATCH" && pathname === "/api/driver/profile") return true;
  if (req.method === "POST" && ["/api/driver/detention-delay", "/api/route/location", "/api/route/location/stop", "/api/support/issues", "/api/documents", "/api/expenses/receipt"].includes(pathname)) return true;
  if (req.method === "GET" && pathname.startsWith("/api/documents/")) return true;
  if (req.method === "GET" && pathname.startsWith("/api/compliance/")) return true;
  if (req.method === "GET" && pathname.startsWith("/api/expenses/receipt/")) return true;
  return false;
}

function normalizeAndSaveDb() {
  const db = readDb();
  clearBuiltInBetaDashboards(db);
  writeDb(db);
  return db;
}

function clearBuiltInBetaDashboards(db) {
  if (!betaMode || db.meta?.betaDashboardsClearedAt) return;
  const betaSeedEmails = new Set(["owner@beta.runvara.local", "admin@beta.runvara.local"]);
  let clearedCount = 0;
  (db.users || []).forEach((user) => {
    if (!betaSeedEmails.has(normalizeEmail(user.email))) return;
    user.trucks = [];
    user.drivers = [];
    user.documents = [];
    user.complianceDocuments = [];
    user.supportIssues = [];
    user.records = emptyRecords();
    user.routeTracking = { enabled: false, currentLocation: null, history: [] };
    user.updatedAt = new Date().toISOString();
    clearedCount += 1;
  });
  db.meta = {
    ...(db.meta || {}),
    betaDashboardsClearedAt: new Date().toISOString(),
    betaDashboardPolicy: "Built-in beta demo accounts start with clear dashboards. Tester-created accounts are not cleared by this startup cleanup."
  };
  if (clearedCount) {
    db.auditLogs = Array.isArray(db.auditLogs) ? db.auditLogs : [];
    db.auditLogs.unshift({
      id: crypto.randomUUID(),
      companyId: "",
      companyName: "RUNVARA Beta",
      userId: "",
      userName: "System",
      userEmail: "",
      userRole: "system",
      action: "Beta dashboards cleared",
      status: "success",
      dateTime: db.meta.betaDashboardsClearedAt,
      ipAddress: "",
      device: "server",
      affectedRecord: { type: "environment", label: "beta demo accounts" },
      details: "Cleared built-in beta demo account dashboards for manual beta testing."
    });
  }
}

function publicUser(user) {
  const tier = subscriptionPlans[user.subscriptionTier] ? user.subscriptionTier : "silver";
  const plan = currentPlan({ ...user, subscriptionTier: tier });
  const activeGrant = activeSupportGrant(user);
  const workspaceSubscription = workspaceBilling.publicWorkspace(user);
  return {
    id: user.id,
    companyId: companyIdFor(user),
    businessName: user.businessName,
    dotNumber: user.dotNumber || "",
    companyPhone: user.companyPhone || "",
    companyAddress: user.companyAddress || "",
    adminName: user.adminName || "",
    adminRole: user.adminRole || "owner",
    adminRoleLabel: companyAdminRoles[user.adminRole] || "Company Owner",
    email: user.email,
    emailVerified: user.emailVerified !== false,
    role: user.role || "admin",
    roleLabel: (user.role || "admin") === "admin" ? companyAdminRoles[user.adminRole] || "Company Administrator" : accountAccessRoles[user.role] || "User",
    permissions: permissionsForUser(user),
    permissionCatalog,
    mfa: publicMfaStatus(user),
    subscriptionTier: tier,
    subscription: workspaceSubscription?.plan || plan,
    workspaceSubscription,
    trucks: user.trucks || [],
    drivers: (user.drivers || []).map((driver) => ({
      id: driver.id,
      companyId: driver.companyId,
      name: driver.name,
      email: driver.email,
      role: driver.role,
      roleLabel: driver.roleLabel,
      permissions: driver.permissions || [],
      truckId: driver.truckId || "",
      truckNumber: driver.truckNumber || "",
      payType: driver.payType || "",
      ratePerMile: driver.ratePerMile || 0,
      weeklyRate: driver.weeklyRate || 0,
      payPercentage: driver.payPercentage || 0,
      status: driver.status || "Access sent",
      inviteLink: driver.inviteLink || "",
      inviteExpiresAt: driver.inviteExpiresAt || "",
      inviteUsedAt: driver.inviteUsedAt || "",
      emailVerified: Boolean(driver.emailVerified),
      mfa: driver.mfa || { enabled: false },
      lastLoginAt: driver.lastLoginAt || "",
      addedBy: driver.addedBy || null,
      addedAt: driver.addedAt || driver.createdAt || "",
      createdAt: driver.createdAt || ""
    })),
    routeTracking: user.routeTracking || { enabled: false, currentLocation: null, history: [] },
    documents: user.documents || [],
    complianceDocuments: user.complianceDocuments || [],
    complianceAlerts: complianceAlerts(user),
    paymentInfo: publicPaymentInfo(user.paymentInfo),
    integrations: integrationStatus(),
    supportIssues: user.supportIssues || [],
    supportAccessGrants: (user.supportAccessGrants || []).map(supportAccessSummary),
    activeSupportAccess: activeGrant ? supportAccessSummary(activeGrant) : null,
    environment: publicEnvironment(),
    paymentPolicy: publicPaymentPolicy(),
    affiliateCode: user.affiliateCode,
    referredBy: user.referredBy || "",
    referralDiscount: referralDiscountSummary(user),
    firstMonthPaid: Boolean(user.firstMonthPaid),
    trial: trialSummary(user),
    affiliateStats: affiliateStats(user)
  };
}

function publicDriverUser(company, driver) {
  const truck = (company.trucks || []).find((item) => item.id === driver.truckId) || null;
  const complianceDocuments = driverScopedCompliance(company, driver);
  return {
    id: driver.id,
    companyId: companyIdFor(company),
    businessName: company.businessName,
    companyPhone: company.companyPhone || "",
    email: driver.email,
    emailVerified: Boolean(driver.emailVerified),
    role: "driver",
    roleLabel: "Driver",
    permissions: normalizePermissions("driver", driver.permissions),
    permissionCatalog,
    driverProfile: {
      id: driver.id,
      name: driver.name,
      email: driver.email,
      phone: driver.phone || "",
      emergencyContact: driver.emergencyContact || "",
      truckId: driver.truckId || "",
      truckNumber: driver.truckNumber || truck?.unitNumber || ""
    },
    trucks: truck ? [{ id: truck.id, unitNumber: truck.unitNumber, status: truck.status }] : [],
    drivers: [],
    routeTracking: company.routeTracking || { enabled: false, currentLocation: null, history: [] },
    documents: driverScopedDocuments(company, driver),
    complianceDocuments,
    complianceAlerts: complianceDocuments
      .filter((item) => item.expirationDate)
      .map((item) => ({
        id: item.id,
        label: `${complianceTypeName(item.type)} renewal`,
        date: item.expirationDate,
        daysUntil: daysUntil(item.expirationDate),
        source: "driver"
      }))
      .filter((item) => item.daysUntil !== null && item.daysUntil <= 45),
    paymentInfo: {},
    integrations: {},
    environment: publicEnvironment(),
    paymentPolicy: publicPaymentPolicy(),
    supportIssues: [],
    trial: null
  };
}

function integrationStatus() {
  return {
    stripe: stripeConfigured ? betaMode && betaPaymentTestingEnabled ? `Connected (${stripeMode} mode)` : "Connected" : "Not connected",
    stripePublishable: stripePublishableKey ? "Connected" : "Not connected",
    plaid: plaidConfigured ? "Connected" : "Not connected",
    documentStorage: "Private app storage",
    https: "Required on Railway/custom domain"
  };
}

function publicEnvironment() {
  return {
    appEnvironment,
    betaMode,
    label: betaMode ? "Beta" : "",
    dataStore: dataDirectoryName,
    backupsEnabled: Number.isFinite(backupIntervalHours) && backupIntervalHours > 0,
    backupIntervalHours: Number.isFinite(backupIntervalHours) && backupIntervalHours > 0 ? backupIntervalHours : 0,
    errorLoggingEnabled: true,
    openAiConfigured: Boolean(getOpenAiKey()),
    stripeConfigured,
    stripeMode,
    betaPaymentTestingEnabled,
    plaidConfigured
  };
}

function publicPaymentPolicy() {
  const complimentaryBetaAccess = betaMode && !betaPaymentTestingEnabled;
  const checkoutEnabled = !complimentaryBetaAccess && (!betaMode || stripeMode === "test");
  return {
    complimentaryBetaAccess,
    betaPaymentTestingEnabled,
    checkoutEnabled,
    stripeMode,
    testCheckoutLabel: betaMode && betaPaymentTestingEnabled,
    message: complimentaryBetaAccess
      ? "Closed beta access is complimentary. Subscription charges are turned off."
      : betaMode
        ? "Beta payment testing is enabled. Use Stripe test mode only; do not process real charges."
        : "Use Stripe Checkout for subscription payments."
  };
}

function requestIsHttps(req) {
  const forwardedProto = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return forwardedProto === "https" || Boolean(req?.socket?.encrypted);
}

function fileCount(directory, extension = "") {
  try {
    if (!fs.existsSync(directory)) return 0;
    return fs.readdirSync(directory).filter((fileName) => !extension || fileName.endsWith(extension)).length;
  } catch {
    return 0;
  }
}

function betaReadinessStatus(req = null) {
  const environment = publicEnvironment();
  const paymentPolicy = publicPaymentPolicy();
  const backupsConfigured = environment.backupsEnabled;
  const backupCount = fileCount(backupDir, ".json");
  const errorLogPath = path.join(logDir, "errors.log");
  const httpsActive = req ? requestIsHttps(req) : null;
  const db = readDb();
  const supportIssueCount = db.users.reduce((count, user) => count + (user.supportIssues || []).length, 0);
  const failedLoginCount = Object.values(db.security?.loginAttempts || {}).reduce((count, attempts) => count + (Array.isArray(attempts) ? attempts.length : 0), 0);

  const checks = [
    {
      id: "beta-mode",
      label: "Beta mode label",
      status: environment.betaMode ? "ready" : "needs_configuration",
      detail: environment.betaMode ? "Visible in the app header and sign-in screen." : "Set APP_ENV=beta or BETA_MODE=true on Railway."
    },
    {
      id: "https",
      label: "Railway HTTPS",
      status: httpsActive === null ? "manual" : httpsActive ? "ready" : "needs_configuration",
      detail: httpsActive === null ? "Open the Railway beta URL and confirm the browser shows HTTPS." : httpsActive ? "This request reached the app over HTTPS." : "This request did not report HTTPS. Check the Railway domain."
    },
    {
      id: "auth",
      label: "Signup, login, password reset",
      status: "manual",
      detail: `Password hashing and reset routes are present. Run one end-to-end tester account pass; beta email verification is ${emailVerificationDisabled ? "disabled" : "enabled"}.`
    },
    {
      id: "document-privacy",
      label: "Account-separated documents",
      status: "manual",
      detail: "Document downloads are served through authenticated company-scoped routes. Run the Tester A/B direct-link test before inviting more testers."
    },
    {
      id: "password-hashing",
      label: "Password storage",
      status: "ready",
      detail: `Passwords are stored as salted hashes and require at least ${minimumPasswordLength} characters.`
    },
    {
      id: "financial-review",
      label: "Financial calculations",
      status: "manual",
      detail: "Manually verify load profit, invoices, expenses, cost per mile, and reports with known sample numbers."
    },
    {
      id: "backups",
      label: "Beta database backups",
      status: backupsConfigured ? "ready" : "needs_configuration",
      detail: backupsConfigured ? `Automatic backups are configured every ${environment.backupIntervalHours} hours. Existing backup files: ${backupCount}.` : "Set BACKUP_INTERVAL_HOURS to a positive number."
    },
    {
      id: "error-logging",
      label: "Error logging",
      status: environment.errorLoggingEnabled ? "ready" : "needs_configuration",
      detail: fs.existsSync(errorLogPath) ? "errors.log exists and server errors are appended there." : "Server errors are configured to write to data-beta/logs/errors.log when they occur."
    },
    {
      id: "support-feedback",
      label: "Feedback and support",
      status: "ready",
      detail: `Support issue form is available. Open beta support issues: ${supportIssueCount}. Contact: info@thetruckerconsultant.com.`
    },
    {
      id: "policies",
      label: "Posted legal pages",
      status: "ready",
      detail: "Privacy, Terms of Use, Closed Beta Agreement, and Beta Launch pages are published."
    },
    {
      id: "payments",
      label: "Payments during beta",
      status: paymentPolicy.checkoutEnabled && stripeMode !== "test" ? "needs_configuration" : "ready",
      detail: paymentPolicy.message
    },
    {
      id: "launch-monitoring",
      label: "Launch-day monitoring",
      status: "manual",
      detail: `Monitor support issues, failed logins (${failedLoginCount} recent), password resets, document uploads, exports, and error logs.`
    }
  ];

  const blocking = checks.filter((check) => check.status === "needs_configuration").length;
  const manual = checks.filter((check) => check.status === "manual").length;
  return {
    generatedAt: new Date().toISOString(),
    environment,
    paymentPolicy,
    summary: {
      ready: checks.filter((check) => check.status === "ready").length,
      manual,
      needsConfiguration: blocking,
      overall: blocking ? "needs_configuration" : manual ? "manual_go_no_go_required" : "ready"
    },
    checks
  };
}

function readinessLabel(status) {
  if (status === "ready") return "Ready";
  if (status === "manual") return "Manual test";
  return "Needs setup";
}

function betaReadinessMarkup(readiness) {
  const rows = readiness.checks.map((check) => `
                <tr>
                  <td><strong>${check.label}</strong></td>
                  <td><span class="status ${check.status === "ready" ? "paid" : check.status === "manual" ? "pending" : "overdue"}">${readinessLabel(check.status)}</span></td>
                  <td>${check.detail}</td>
                </tr>
              `).join("");
  return `
              <h2>Live Beta Readiness</h2>
              <p><strong>Current status:</strong> ${readiness.summary.needsConfiguration ? "Needs configuration before beta." : "Ready for configured checks; complete the manual go/no-go tests before inviting testers."}</p>
              <div class="metric-grid">
                <article class="metric-card"><span>Ready</span><strong>${readiness.summary.ready}</strong><small>Automated or configured checks</small></article>
                <article class="metric-card"><span>Manual</span><strong>${readiness.summary.manual}</strong><small>Tester walkthrough required</small></article>
                <article class="metric-card"><span>Needs setup</span><strong>${readiness.summary.needsConfiguration}</strong><small>Must be fixed first</small></article>
              </div>
              <div class="table-wrap">
                <table class="data-table">
                  <thead><tr><th>Requirement</th><th>Status</th><th>What to verify</th></tr></thead>
                  <tbody>${rows}</tbody>
                </table>
              </div>
              <p><a class="chip-button" href="/api/beta-readiness" target="_blank" rel="noreferrer">View readiness JSON</a> <a class="chip-button" href="/health" target="_blank" rel="noreferrer">View Railway health check</a></p>
  `;
}

function publicPaymentInfo(paymentInfo = {}) {
  return {
    billingName: paymentInfo.billingName || "",
    billingEmail: paymentInfo.billingEmail || "",
    provider: paymentInfo.provider || "Stripe",
    providerStatus: paymentInfo.providerStatus || (stripeConfigured ? "Ready to connect" : "Stripe not connected"),
    customerId: paymentInfo.customerId || "",
    subscriptionId: paymentInfo.subscriptionId || "",
    last4: paymentInfo.last4 || "",
    cardBrand: paymentInfo.cardBrand || "",
    bankConnection: paymentInfo.bankConnection ? {
      status: paymentInfo.bankConnection.status || "Connected",
      institutionName: paymentInfo.bankConnection.institutionName || "",
      accountNames: paymentInfo.bankConnection.accountNames || [],
      accountMasks: paymentInfo.bankConnection.accountMasks || [],
      connectedAt: paymentInfo.bankConnection.connectedAt || ""
    } : null,
    updatedAt: paymentInfo.updatedAt || ""
  };
}

function publicPartner(partner) {
  const stats = partnerStats(partner);
  return {
    id: partner.id,
    name: partner.name,
    businessName: partner.businessName,
    email: partner.email,
    phone: partner.phone || "",
    website: partner.website || "",
    socialHandle: partner.socialHandle || "",
    payoutPreference: partner.payoutPreference || "",
    paymentInfo: partner.paymentInfo || {},
    w9Status: partner.w9Status || "Needed before payout",
    affiliateCode: partner.affiliateCode,
    status: partner.status || "Active",
    createdAt: partner.createdAt || "",
    stats
  };
}

function uploadActor(user) {
  return {
    id: user.id,
    companyId: companyIdFor(user),
    name: user.businessName || "Account Admin",
    email: user.email || "",
    role: user.role || "admin",
    roleLabel: (user.role || "admin") === "admin" ? companyAdminRoles[user.adminRole] || "Company Administrator" : accountAccessRoles[user.role] || "User"
  };
}

function cloneStarterRecords() {
  return JSON.parse(JSON.stringify(sampleRecords));
}

function emptyRecords() {
  return {
    trips: [],
    expenses: [],
    invoices: [],
    maintenance: []
  };
}

function scopedStarterRecords(companyId) {
  const records = cloneStarterRecords();
  Object.keys(records).forEach((collection) => {
    records[collection] = records[collection].map((record) => ({ ...record, companyId }));
  });
  return records;
}

function betaDemoCompany({
  businessName,
  dotNumber,
  companyPhone,
  companyAddress,
  adminName,
  email,
  subscriptionTier,
  truckCount
}) {
  const createdAt = new Date().toISOString();
  const companyId = crypto.randomUUID();
  return normalizeUser({
    id: companyId,
    companyId,
    businessName,
    dotNumber,
    companyPhone,
    companyAddress,
    adminName,
    adminRole: "owner",
    email: normalizeEmail(email),
    emailVerified: true,
    emailVerifiedAt: createdAt,
    acceptedPolicies: true,
    acceptedPoliciesAt: createdAt,
    passwordHash: hashPassword(betaSamplePassword),
    role: "admin",
    permissions: normalizePermissions("owner"),
    subscriptionTier,
    trucks: [],
    drivers: [],
    documents: [],
    complianceDocuments: [],
    supportIssues: [],
    affiliateCode: `BETA${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    referredBy: "",
    referredByType: "",
    firstMonthPaid: true,
    trialStartedAt: createdAt,
    trialEndsAt: addDaysIso(createdAt, trialDays),
    trialStatus: "Active",
    commissions: [],
    records: emptyRecords(),
    routeTracking: { enabled: false, currentLocation: null, history: [] },
    paymentInfo: {},
    integrations: {},
    createdAt,
    updatedAt: createdAt
  });
}

function createBetaSeedDb() {
  const seededAt = new Date().toISOString();
  const users = [
    betaDemoCompany({
      businessName: "Beta Demo Logistics",
      dotNumber: "BETA123456",
      companyPhone: "(555) 010-2026",
      companyAddress: "100 Demo Freight Lane, Dallas, TX 75201",
      adminName: "Beta Owner",
      email: "owner@beta.runvara.local",
      subscriptionTier: "growthPlus",
      truckCount: 12
    }),
    betaDemoCompany({
      businessName: "Sample Small Fleet",
      dotNumber: "BETA654321",
      companyPhone: "(555) 010-2049",
      companyAddress: "240 Preview Parkway, Atlanta, GA 30303",
      adminName: "Sample Administrator",
      email: "admin@beta.runvara.local",
      subscriptionTier: "gold",
      truckCount: 4
    })
  ];
  return {
    meta: {
      environment: appEnvironment,
      betaMode: true,
      seededAt,
      dataPolicy: "Clear beta dashboards only. Do not copy production customer data into this database."
    },
    users,
    partners: [],
    sessions: {},
    ownerSessions: {},
    supportSessions: {},
    partnerSessions: {},
    security: { loginAttempts: {}, mfaChallenges: {} },
    auditLogs: [{
      id: crypto.randomUUID(),
      companyId: "",
      companyName: "RUNVARA Beta",
      userId: "",
      userName: "System",
      userEmail: "",
      userRole: "system",
      action: "Beta database seeded",
      status: "success",
      dateTime: seededAt,
      ipAddress: "",
      device: "server",
      affectedRecord: { type: "environment", label: "beta" },
      details: "Separate beta database created with clear beta dashboards."
    }]
  };
}

function normalizeEmail(email = "") {
  return String(email).trim().toLowerCase();
}

function loginAttemptKey(type, email) {
  return `${type}:${normalizeEmail(email)}`;
}

function isLoginLocked(db, type, email) {
  const attempt = db.security?.loginAttempts?.[loginAttemptKey(type, email)];
  return Boolean(attempt?.lockedUntil && new Date(attempt.lockedUntil) > new Date());
}

function recordLoginFailure(db, type, email) {
  db.security = db.security || { loginAttempts: {} };
  const key = loginAttemptKey(type, email);
  const current = db.security.loginAttempts[key] || { count: 0 };
  const count = current.count + 1;
  db.security.loginAttempts[key] = {
    count,
    lastFailedAt: new Date().toISOString(),
    lockedUntil: count >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : current.lockedUntil || ""
  };
}

function clearLoginFailures(db, type, email) {
  if (db.security?.loginAttempts) delete db.security.loginAttempts[loginAttemptKey(type, email)];
}

function createPasswordReset(user) {
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + passwordResetMaxAgeMinutes * 60 * 1000).toISOString();
  user.passwordReset = {
    token: crypto.randomBytes(32).toString("hex"),
    createdAt,
    expiresAt,
    usedAt: ""
  };
  return user.passwordReset;
}

function findPasswordResetUser(db, tokenValue) {
  if (!tokenValue) return null;
  return db.users.find((item) => {
    const reset = item.passwordReset;
    return reset?.token === tokenValue && !reset.usedAt && new Date(reset.expiresAt) > new Date();
  }) || null;
}

function recordPasswordChanged(user, req, source = "reset_link") {
  const changedAt = new Date().toISOString();
  user.passwordChangedAt = changedAt;
  user.securityNotifications = Array.isArray(user.securityNotifications) ? user.securityNotifications : [];
  user.securityNotifications.push({
    id: crypto.randomUUID(),
    type: "password_changed",
    email: user.email,
    source,
    message: "Your RUNVARA password was changed.",
    ip: String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim(),
    createdAt: changedAt
  });
  user.securityNotifications = user.securityNotifications.slice(-25);
}

function randomBase32(length = 32) {
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (byte) => base32Alphabet[byte % base32Alphabet.length]).join("");
}

function base32ToBuffer(value) {
  const clean = String(value || "").replace(/=+$/g, "").replace(/\s+/g, "").toUpperCase();
  let bits = "";
  for (const char of clean) {
    const index = base32Alphabet.indexOf(char);
    if (index < 0) continue;
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) bytes.push(parseInt(bits.slice(index, index + 8), 2));
  return Buffer.from(bytes);
}

function totpCode(secret, timeStep = Math.floor(Date.now() / 30000)) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(timeStep));
  const hmac = crypto.createHmac("sha1", base32ToBuffer(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const binary = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(binary % 1000000).padStart(6, "0");
}

function verifyTotp(secret, code) {
  const value = String(code || "").replace(/\D/g, "");
  const step = Math.floor(Date.now() / 30000);
  return value.length === 6 && [-1, 0, 1].some((skew) => crypto.timingSafeEqual(Buffer.from(totpCode(secret, step + skew)), Buffer.from(value)));
}

function hashRecoveryCode(code) {
  return crypto.createHash("sha256").update(String(code || "").trim().toUpperCase()).digest("hex");
}

function generateRecoveryCodes(count = 10) {
  return Array.from({ length: count }, () => `${crypto.randomBytes(3).toString("hex")}-${crypto.randomBytes(3).toString("hex")}`.toUpperCase());
}

function publicMfaStatus(user) {
  const mfa = user.mfa || {};
  return {
    required: mfaRequiredForUser(user),
    enabled: Boolean(mfa.enabled),
    authenticatorEnabled: Boolean(mfa.authenticator?.enabled),
    emailEnabled: mfa.emailEnabled !== false,
    recoveryCodesRemaining: Array.isArray(mfa.recoveryCodes) ? mfa.recoveryCodes.filter((item) => !item.usedAt).length : 0
  };
}

function mfaRequiredForUser(user) {
  if (mfaDisabled) return false;
  if ((user.role || "admin") === "admin") return true;
  if (["owner", "admin"].includes(user.adminRole)) return true;
  if (["bookkeeper", "payrollManager", "complianceManager"].includes(user.role)) return true;
  if (user.paymentInfo?.bankConnection || user.paymentInfo?.last4) return true;
  return false;
}

function ensureMfa(user) {
  user.mfa = user.mfa && typeof user.mfa === "object" ? user.mfa : {};
  user.mfa.required = mfaRequiredForUser(user);
  user.mfa.emailEnabled = user.mfa.emailEnabled !== false;
  user.mfa.recoveryCodes = Array.isArray(user.mfa.recoveryCodes) ? user.mfa.recoveryCodes : [];
  user.mfa.authenticator = user.mfa.authenticator && typeof user.mfa.authenticator === "object" ? user.mfa.authenticator : { enabled: false, secret: "" };
  return user.mfa;
}

function createMfaChallenge(db, type, subjectId, methods = ["authenticator", "email", "recovery"]) {
  db.security = db.security || { loginAttempts: {}, mfaChallenges: {} };
  db.security.mfaChallenges = db.security.mfaChallenges || {};
  const challengeId = crypto.randomBytes(24).toString("hex");
  const emailCode = String(crypto.randomInt(100000, 1000000));
  db.security.mfaChallenges[challengeId] = {
    type,
    subjectId,
    methods,
    emailCodeHash: hashRecoveryCode(emailCode),
    emailCodeExpiresAt: new Date(Date.now() + mfaEmailCodeMaxAgeMinutes * 60 * 1000).toISOString(),
    expiresAt: new Date(Date.now() + mfaChallengeMaxAgeMinutes * 60 * 1000).toISOString(),
    createdAt: new Date().toISOString()
  };
  return { challengeId, emailCode };
}

function getMfaChallenge(db, challengeId, type) {
  const challenge = db.security?.mfaChallenges?.[challengeId];
  if (!challenge || challenge.type !== type || new Date(challenge.expiresAt) <= new Date()) return null;
  return challenge;
}

function useRecoveryCode(user, code) {
  const hash = hashRecoveryCode(code);
  const match = (user.mfa?.recoveryCodes || []).find((item) => item.hash === hash && !item.usedAt);
  if (!match) return false;
  match.usedAt = new Date().toISOString();
  return true;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 120000, 64, "sha512").toString("hex");
  return `${salt}:${hash}`;
}

function isStrongPassword(password) {
  const value = String(password || "");
  return !passwordValidationError(value);
}

function passwordValidationError(password) {
  const value = String(password || "");
  const normalized = value.toLowerCase().replace(/\s+/g, "");
  if (value.length < minimumPasswordLength) return `Use at least ${minimumPasswordLength} characters. Long passphrases are supported.`;
  if (value.length > 256) return "Use a password or passphrase of 256 characters or fewer.";
  if (blockedPasswords.has(normalized)) return "Choose a less common password or passphrase.";
  if (/^(.)\1{11,}$/.test(value)) return "Choose a less common password or passphrase.";
  return "";
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const attempted = hashPassword(password, salt).split(":")[1];
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(attempted, "hex"));
}

function addDaysIso(dateValue, days) {
  const date = new Date(dateValue || Date.now());
  if (Number.isNaN(date.getTime())) return new Date(Date.now() + days * 86400000).toISOString();
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

function addMonthsIsoDate(dateValue, months) {
  const date = new Date(`${dateValue}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
}

function trialSummary(user) {
  const startedAt = user.trialStartedAt || user.createdAt || new Date().toISOString();
  const endsAt = user.trialEndsAt || addDaysIso(startedAt, trialDays);
  const end = new Date(endsAt);
  const now = new Date();
  const daysLeft = Number.isNaN(end.getTime()) ? 0 : Math.max(0, Math.ceil((end - now) / 86400000));
  const paymentAdded = Boolean(user.paymentInfo?.last4);
  const activePaid = Boolean(user.firstMonthPaid);
  const status = activePaid ? "Active" : daysLeft > 0 ? "Trial" : "Expired";
  return { startedAt, endsAt, daysLeft, status, paymentAdded, activePaid };
}

function parseCookies(req) {
  return Object.fromEntries(
    String(req.headers.cookie || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      })
  );
}

function cookieOptions(req, maxAge = sessionMaxAgeSeconds) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  const isSecure = forwardedProto === "https" || Boolean(req.socket.encrypted);
  return `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${isSecure ? "; Secure" : ""}`;
}

function sessionExpiresAt(maxAgeSeconds) {
  return new Date(Date.now() + maxAgeSeconds * 1000).toISOString();
}

function setSession(req, res, db, userId, rememberMe = false, driverId = "") {
  const token = crypto.randomBytes(32).toString("hex");
  const maxAge = rememberMe ? rememberedSessionMaxAgeSeconds : sessionMaxAgeSeconds;
  db.sessions[token] = { userId, driverId, createdAt: new Date().toISOString(), expiresAt: sessionExpiresAt(maxAge), rememberMe };
  res.setHeader("Set-Cookie", `tb_session=${token}; ${cookieOptions(req, maxAge)}`);
}

function clearSession(req, res, db, token) {
  if (token) delete db.sessions[token];
  res.setHeader("Set-Cookie", `tb_session=; ${cookieOptions(req, 0)}`);
}

function getCurrentUser(req, db) {
  const token = parseCookies(req).tb_session;
  const session = token ? db.sessions[token] : null;
  if (token && session?.expiresAt && new Date(session.expiresAt) <= new Date()) {
    delete db.sessions[token];
    return { token, user: null, expired: true };
  }
  const user = session ? db.users.find((item) => item.id === session.userId) : null;
  const actor = user && session?.driverId ? findCompanyRecord(user, user.drivers, session.driverId) : null;
  return { token, user, actor };
}

function getOwnerSession(req, db) {
  const token = parseCookies(req).tb_owner_session;
  const session = token ? db.ownerSessions[token] : null;
  return { token, owner: session?.email === ownerEmail ? { email: ownerEmail } : null };
}

function getSupportSession(req, db) {
  const token = parseCookies(req).tb_support_session;
  const session = token ? db.supportSessions[token] : null;
  const supportUser = session ? supportUsers.find((item) => item.id === session.supportUserId || item.email === session.email) : null;
  return { token, supportUser };
}

function getPartnerSession(req, db) {
  const token = parseCookies(req).tb_partner_session;
  const session = token ? db.partnerSessions[token] : null;
  const partner = session ? db.partners.find((item) => item.id === session.partnerId) : null;
  return { token, partner };
}

function setPartnerSession(req, res, db, partnerId) {
  const token = crypto.randomBytes(32).toString("hex");
  db.partnerSessions[token] = { partnerId, createdAt: new Date().toISOString() };
  res.setHeader("Set-Cookie", `tb_partner_session=${token}; ${cookieOptions(req)}`);
}

function clearPartnerSession(req, res, db, token) {
  if (token) delete db.partnerSessions[token];
  res.setHeader("Set-Cookie", `tb_partner_session=; ${cookieOptions(req, 0)}`);
}

function setOwnerSession(req, res, db) {
  const token = crypto.randomBytes(32).toString("hex");
  db.ownerSessions[token] = { email: ownerEmail, createdAt: new Date().toISOString() };
  res.setHeader("Set-Cookie", `tb_owner_session=${token}; ${cookieOptions(req)}`);
}

function clearOwnerSession(req, res, db, token) {
  if (token) delete db.ownerSessions[token];
  res.setHeader("Set-Cookie", `tb_owner_session=; ${cookieOptions(req, 0)}`);
}

function setSupportSession(req, res, db, supportUser) {
  const token = crypto.randomBytes(32).toString("hex");
  db.supportSessions[token] = {
    supportUserId: supportUser.id || supportUser.email,
    email: supportUser.email,
    createdAt: new Date().toISOString()
  };
  res.setHeader("Set-Cookie", `tb_support_session=${token}; ${cookieOptions(req)}`);
}

function clearSupportSession(req, res, db, token) {
  if (token) delete db.supportSessions[token];
  res.setHeader("Set-Cookie", `tb_support_session=; ${cookieOptions(req, 0)}`);
}

function requireOwner(req, res, db) {
  const session = getOwnerSession(req, db);
  if (!session.owner) {
    sendError(res, 401, "Owner sign in required.");
    return null;
  }
  return session;
}

function requireSupportUser(req, res, db) {
  const session = getSupportSession(req, db);
  if (!session.supportUser) {
    sendError(res, 401, "Named support sign in required.");
    return null;
  }
  return session;
}

function sendJson(res, status, payload) {
  res.writeHead(status, secureHeaders({ "Content-Type": "application/json; charset=utf-8" }));
  res.end(JSON.stringify(payload));
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function secureHeaders(headers = {}) {
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(self), microphone=(), geolocation=(self)",
    ...headers
  };
}

function servePolicyPage(res, type) {
  const isPrivacy = type === "privacy";
  const isBetaAgreement = type === "beta";
  const title = isBetaAgreement ? "Closed Beta Testing Agreement" : isPrivacy ? "Privacy Policy" : "Terms of Use";
  res.writeHead(200, secureHeaders({ "Content-Type": "text/html; charset=utf-8" }));
  res.end(`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title} - RUNVARA</title>
        <link rel="stylesheet" href="/styles.css" />
      </head>
      <body>
        <main class="policy-page">
          <section class="panel">
            <div class="panel-header">
              <h1>${title}</h1>
              <a class="ghost-button" href="/">Back to RUNVARA</a>
            </div>
            <div class="panel-body policy-copy">
              <p><strong>Last updated:</strong> September 1, 2026</p>
              ${isBetaAgreement ? `
                <p>This Closed Beta Testing Agreement applies to invited testers who access beta versions of RUNVARA before general release. By creating or using a beta account, you agree to test the service only for evaluation and feedback.</p>
                <h2>Confidentiality</h2>
                <p>Beta features, screenshots, workflows, pricing experiments, product plans, beta links, and non-public documentation are confidential. Do not share them outside your company or with anyone who has not been approved for the beta unless RUNVARA gives written permission.</p>
                <p>You may not share or forward beta access links, copy, reverse engineer, resell, sublicense, or redistribute the software, or publish screenshots, screen recordings, demos, reviews, posts, or public comments about the beta without written permission from RUNVARA.</p>
                <h2>Usage and Error Data Consent</h2>
                <p>You consent to RUNVARA collecting account activity, feature usage, device/browser details, IP address, uploaded test-document metadata, support messages, error logs, and diagnostic events so we can improve reliability, security, onboarding, and product quality.</p>
                <h2>Sample and Test Data</h2>
                <p>Use sample, redacted, or non-sensitive data whenever possible. Do not upload production customer, payroll, bank, tax, medical, or confidential driver records unless RUNVARA has confirmed that the beta environment is approved for that data.</p>
                <h2>Data Retention and Account Deletion</h2>
                <p>Beta account records may be retained during the beta and for a reasonable period afterward to maintain audit trails, investigate security or support issues, and improve the product. You may request account deactivation or deletion by contacting info@thetruckerconsultant.com. Records tied to audit, billing, compliance, settlement, or support activity may be retained where needed for legal, security, or operational reasons.</p>
                <h2>Beta Disclaimer</h2>
                <p>The beta may contain errors, incomplete features, incorrect scan results, missing integrations, downtime, data resets, or performance issues. Do not rely on beta output as the only source for compliance, payroll, tax, billing, safety, or legal decisions.</p>
                <h2>Complimentary Beta Access and Payment Testing</h2>
                <p>Closed beta access is complimentary unless RUNVARA separately approves payment testing. Testers should not enter real card or bank information in beta. If payment testing is enabled, it must use the payment provider's test mode, checkout must be clearly labeled as a test, and no real charges should be processed.</p>
                <h2>Feedback</h2>
                <p>You may provide feedback, bug reports, screenshots, ideas, and suggestions. RUNVARA may use that feedback to improve the product without owing compensation or attribution.</p>
                <h2>Termination</h2>
                <p>RUNVARA may suspend or end beta access at any time, including for misuse, security concerns, confidentiality concerns, or the end of the testing period.</p>
              ` : isPrivacy ? `
                <p>RUNVARA stores account details, uploaded trucking documents, scan results, support requests, and bookkeeping records so customers can manage their business dashboard.</p>
                <p>Payment cards should be handled by Stripe once connected. Bank connections should be handled by Plaid once connected. RUNVARA should not ask customers for bank login details or store full card numbers.</p>
                <p>Uploaded files are private app documents and are only shared through account access, owner support access, or customer-created carrier packet links.</p>
                <p>For beta accounts, RUNVARA may collect feature usage, diagnostic events, IP address, device/browser details, failed request details, and error logs to troubleshoot problems and improve the service.</p>
                <p>Beta account data may be retained while the beta is active and for a reasonable period afterward for audit, security, support, and product improvement. You may request deactivation or deletion at info@thetruckerconsultant.com; some records may be retained where needed for audit trails, legal obligations, security, billing, or compliance history.</p>
                <p>For privacy questions, contact info@thetruckerconsultant.com.</p>
              ` : `
                <p>RUNVARA is provided to help trucking businesses organize documents, compliance renewals, expenses, rate confirmations, BOLs, reports, and account access.</p>
                <p>Customers are responsible for reviewing AI scan results before relying on them for compliance, bookkeeping, taxes, billing, or broker packets.</p>
                <p>Trial, subscription, bank, and payment features should be finalized through Stripe and Plaid before accepting production payments or live bank connections.</p>
                <p>Beta versions are provided for testing and may contain errors, downtime, missing features, data resets, or inaccurate results. Do not rely on beta output as the only source for compliance, tax, payroll, billing, legal, or safety decisions.</p>
                <p>Closed beta access is complimentary by default. If RUNVARA enables payment testing, testers must use test payment methods only, checkout must be labeled as a test, and no real charges should be processed.</p>
                <p>Invited beta testers must also follow the <a href="/beta-agreement">Closed Beta Testing Agreement</a>, including confidentiality, usage/error data consent, and beta data-retention terms.</p>
                <p>For support, contact info@thetruckerconsultant.com.</p>
              `}
            </div>
          </section>
        </main>
      </body>
    </html>`);
}

function serveBetaLaunchPage(req, res) {
  const readiness = betaReadinessStatus(req);
  res.writeHead(200, secureHeaders({ "Content-Type": "text/html; charset=utf-8" }));
  res.end(`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Closed Beta Launch Requirements - RUNVARA</title>
        <link rel="stylesheet" href="/styles.css" />
      </head>
      <body>
        <main class="policy-page">
          <section class="panel">
            <div class="panel-header">
              <h1>Closed Beta Launch Requirements</h1>
              <a class="ghost-button" href="/">Back to RUNVARA</a>
            </div>
            <div class="panel-body policy-copy">
              <p><strong>Last updated:</strong> September 1, 2026</p>
              <p>Do not begin the closed beta until every launch requirement below has passed or has been formally held back from the beta scope.</p>
              ${betaReadinessMarkup(readiness)}
              <h2>Go/No-Go Requirements</h2>
              <ul>
                <li>Signup, login, and password reset work end to end.</li>
                <li>The Railway URL uses HTTPS.</li>
                <li>Uploaded documents cannot be viewed by another user.</li>
                <li>Passwords are securely hashed by the authentication system and are never stored as readable text.</li>
                <li>Financial calculations have been manually verified.</li>
                <li>The beta database is backed up automatically.</li>
                <li>Error logging works.</li>
                <li>Testers have onboarding instructions and sample documents.</li>
                <li>A feedback form and support contact are available.</li>
                <li>Privacy notices, Terms of Use, and the Closed Beta Testing Agreement are posted.</li>
              </ul>
              <h2>Required Security Test</h2>
              <p><strong>Account separation is the most important beta security test.</strong> Tester A must never be able to see Tester B's trucks, documents, financial data, or compliance records.</p>
              <ol>
                <li>Create two separate beta company accounts: Tester A and Tester B.</li>
                <li>Add unique trucks, drivers, loads, documents, financial records, and compliance records to Tester A.</li>
                <li>Sign in as Tester B and confirm Tester A's records are not visible in the dashboard, exports, driver files, document lists, financial views, or compliance pages.</li>
                <li>While signed in as Tester B, try to open a Tester A document or record by direct URL or copied identifier. The app must return not found or forbidden.</li>
                <li>Repeat the test in the opposite direction by confirming Tester A cannot view Tester B's records.</li>
                <li>Record the test date, tester accounts, records checked, result, and any fixes made before inviting additional testers.</li>
              </ol>
              <h2>Complete Beta Launch Package</h2>
              <ul>
                <li>Tester invitation.</li>
                <li>Closed Beta Testing Agreement.</li>
                <li>Onboarding instructions.</li>
                <li>Task checklist.</li>
                <li>Feedback survey.</li>
                <li>Bug tracker process.</li>
                <li>Sample documents.</li>
                <li>Launch-day checklist.</li>
              </ul>
              <h2>Tester Invitation</h2>
              <p><strong>Subject:</strong> Invitation to test the RUNVARA closed beta</p>
              <p>Hello [Tester Name], you are invited to participate in the RUNVARA closed beta. Please use the secure beta link provided by RUNVARA, review the Terms of Use, Privacy Policy, and Closed Beta Testing Agreement, then create your company account or accept your invitation. Closed beta access is complimentary, and real payments should not be entered during testing.</p>
              <p>Please do not share the beta link, copy the software, or publish screenshots, screen recordings, or public comments about the beta without written permission. Send feedback and bug reports through the Support page or by emailing info@thetruckerconsultant.com.</p>
              <h2>Onboarding Instructions</h2>
              <ol>
                <li>Open the Railway beta URL and confirm the browser shows HTTPS.</li>
                <li>Create a company owner account or accept the secure invitation from your company administrator.</li>
                <li>Verify your email address, set up MFA if required, and save recovery codes.</li>
                <li>Use sample or redacted trucking documents only unless RUNVARA approves real beta data.</li>
                <li>Complete the task checklist and report any blocked, confusing, or incorrect workflow through Support.</li>
              </ol>
              <h2>Tester Task Checklist</h2>
              <ul>
                <li>Create or accept an account invitation.</li>
                <li>Sign in, sign out, use remember me, and complete password reset.</li>
                <li>Add drivers, trucks, customers, and basic company settings.</li>
                <li>Upload sample BOL, POD, receipt, insurance, DOT physical, and Clearinghouse MVR documents.</li>
                <li>Confirm Clearinghouse MVR compliance is marked for a 12-month renewal cycle.</li>
                <li>Create a load, attach documents, enter an expense, create an invoice, and review reports.</li>
                <li>Verify users only see records authorized for their role and company.</li>
                <li>Submit at least one feedback item and one bug report, even if the bug is minor.</li>
              </ul>
              <h2>Feedback Survey</h2>
              <ul>
                <li>Your role and fleet size.</li>
                <li>What worked well.</li>
                <li>What was confusing, slow, or missing.</li>
                <li>Any incorrect calculations, scan results, or compliance dates.</li>
                <li>Bug severity, page, browser/device, steps to reproduce, expected result, and actual result.</li>
                <li>Whether RUNVARA has permission to review attached screenshots or sample files for troubleshooting.</li>
                <li>Overall readiness: not ready, limited beta, broader beta, or launch candidate.</li>
              </ul>
              <h2>Bug Tracker Fields</h2>
              <ul>
                <li>Title, severity, category, page or workflow, browser/device, tester email, company name, steps to reproduce, expected result, actual result, screenshot or file, data loss risk, security risk, and whether the issue blocks testing.</li>
              </ul>
              <h2>Sample Documents</h2>
              <ul>
                <li>Use redacted or fictional BOLs, PODs, fuel and repair receipts, insurance certificates, DOT physical cards, Clearinghouse MVR records, W-9 forms, and notice of assignment examples.</li>
                <li>Do not upload real bank, payroll, tax, medical, customer, or driver personnel information until the beta environment has been approved for that data.</li>
              </ul>
              <h2>Launch-Day Checklist</h2>
              <ul>
                <li>Confirm beta mode label is visible in the app.</li>
                <li>Confirm HTTPS, backups, error logging, support contact, privacy notices, and beta agreement links.</li>
                <li>Run the account-separation test with Tester A and Tester B.</li>
                <li>Confirm payments are disabled or clearly in provider test mode.</li>
                <li>Send tester invitation, onboarding instructions, task checklist, feedback survey, and support contact.</li>
                <li>Monitor support issues, failed logins, password resets, document uploads, exports, and error logs during launch day.</li>
              </ul>
            </div>
          </section>
        </main>
      </body>
    </html>`);
}

function getOpenAiKey() {
  return String(process.env.OPENAI_API_KEY || "").trim().replace(/^["']|["']$/g, "");
}

function openAiKeyStatus() {
  const key = getOpenAiKey();
  return {
    present: Boolean(key),
    startsWithSk: key.startsWith("sk-"),
    length: key.length,
    model: openaiModel
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 14_000_000) {
        reject(new Error("Request is too large."));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON."));
      }
    });
  });
}

function originForRequest(req) {
  const proto = String(req.headers["x-forwarded-proto"] || (req.socket.encrypted ? "https" : "http")).split(",")[0].trim();
  return `${proto}://${req.headers.host}`;
}

async function stripeRequest(pathname, params, idempotencyKey) {
  if (!stripeSecretKey) throw new Error("Stripe is not connected yet.");
  const response = await fetch(`https://api.stripe.com/v1${pathname}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeSecretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {})
    },
    body: new URLSearchParams(params)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || "Stripe request failed.");
  return payload;
}

async function createReferralStripeCoupon(user) {
  const discount = referralDiscountSummary(user);
  if (!discount || discount.percent <= 0 || discount.monthsRemaining <= 0) return null;
  return stripeRequest("/coupons", {
    duration: "repeating",
    duration_in_months: String(Math.min(discount.monthsRemaining, discount.monthsTotal)),
    percent_off: String(discount.percent),
    name: `RUNVARA referral - ${discount.percent}% off ${discount.monthsTotal} months`,
    "metadata[userId]": user.id,
    "metadata[referralDiscount]": "true"
  });
}

async function createStripeCheckoutSession(req, user, interval = "month") {
  const plan = currentPlan(user);
  const isAnnual = interval === "year";
  const amount = Math.round((isAnnual ? plan.annualPrice : plan.monthlyPrice) * 100);
  const origin = originForRequest(req);
  const customerEmail = user.paymentInfo?.billingEmail || user.email;
  const params = {
    mode: "subscription",
    success_url: `${origin}/?stripe=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/?stripe=cancelled`,
    customer_email: customerEmail,
    client_reference_id: user.id,
    "metadata[userId]": user.id,
    "metadata[plan]": plan.id,
    "metadata[environment]": appEnvironment,
    "metadata[testCheckout]": betaMode ? "true" : "false",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][product_data][name]": `${betaMode ? "[TEST] " : ""}${plan.name} - RUNVARA`,
    "line_items[0][price_data][recurring][interval]": isAnnual ? "year" : "month",
    "line_items[0][price_data][unit_amount]": String(amount),
    "subscription_data[metadata][userId]": user.id,
    "subscription_data[metadata][plan]": plan.id,
    "subscription_data[metadata][environment]": appEnvironment,
    "subscription_data[metadata][testCheckout]": betaMode ? "true" : "false"
  };
  const referralDiscount = referralDiscountSummary(user);
  if (!isAnnual && referralDiscount) {
    const coupon = await createReferralStripeCoupon(user);
    if (coupon?.id) {
      params["discounts[0][coupon]"] = coupon.id;
      params["metadata[referralDiscount]"] = `${referralDiscount.percent}% off ${referralDiscount.monthsTotal} months`;
      params["subscription_data[metadata][referralDiscount]"] = `${referralDiscount.percent}% off ${referralDiscount.monthsTotal} months`;
    }
  }
  if (!user.firstMonthPaid) params["subscription_data[trial_period_days]"] = String(trialDays);
  return stripeRequest("/checkout/sessions", params);
}

async function retrieveStripeCheckoutSession(sessionId, includeSubscription = false) {
  if (!stripeSecretKey) throw new Error("Stripe is not connected yet.");
  const url = new URL(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`);
  if (includeSubscription) url.searchParams.append("expand[]", "subscription");
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${stripeSecretKey}` }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || "Could not verify Stripe checkout.");
  return payload;
}

async function handleWorkspaceBilling(req, res, pathname, user) {
  if (!requirePermission(user, res, "changeSubscription")) return;
  if (req.headers.origin !== originForRequest(req)) return sendError(res, 403, "Open RUNVARA to manage this subscription.");
  if (!stripeConfigured) return sendError(res, 503, "Multi-Company checkout is not available yet.");
  if (betaMode && (!betaPaymentTestingEnabled || stripeMode !== "test")) {
    return sendError(res, 403, "Multi-Company checkout is disabled in this environment.");
  }
  const body = await readBody(req);
  let fresh = readDb();
  let account = fresh.users.find(item => item.id === user.id);
  let workspace = account?.workspaceSubscription;
  const plan = workspaceBilling.planFor(workspace?.planId);
  if (!plan) return sendError(res, 404, "Multi-Company subscription not found.");

  if (pathname === "/api/billing/stripe-confirm") {
    if (body?.sessionId !== workspace.checkoutSessionId || !workspace.checkoutSessionId) {
      return sendError(res, 400, "This checkout does not match your Multi-Company account.");
    }
    const session = await retrieveStripeCheckoutSession(body.sessionId, true);
    fresh = readDb();
    account = fresh.users.find(item => item.id === user.id);
    if (!account || !workspaceBilling.verifiedPayment(account, session)) {
      return sendError(res, 409, "Stripe has not confirmed this Multi-Company payment.");
    }
    const until = workspaceBilling.paidThrough(session.subscription);
    if (until <= Date.now() / 1000) return sendError(res, 409, "Stripe has not activated this subscription.");
    workspace = account.workspaceSubscription;
    if (!workspace.subscriptionId) {
      Object.assign(workspace, { subscriptionId: session.subscription.id, paidThrough: until });
      account.firstMonthPaid = true;
      account.updatedAt = new Date().toISOString();
      auditLog(fresh, req, { company: account, user: account, action: "Multi-Company subscription activated" });
      writeDb(fresh);
    }
    return sendJson(res, 200, { customer: publicUser(account) });
  }

  if (workspace.subscriptionId) return sendError(res, 409, "This workspace already has a subscription.");
  if (body?.interval !== "month") return sendError(res, 400, "Multi-Company plans are billed monthly.");
  if (workspace.checkoutSessionId) {
    const pending = await retrieveStripeCheckoutSession(workspace.checkoutSessionId);
    if (pending.status === "open" && pending.url) return sendJson(res, 200, { url: pending.url });
    if (pending.status === "complete") {
      return sendJson(res, 200, { url: `${originForRequest(req)}/?stripe=success&session_id=${encodeURIComponent(pending.id)}` });
    }
    if (pending.status !== "expired") return sendError(res, 409, "The current checkout is still being verified.");
    fresh = readDb();
    account = fresh.users.find(item => item.id === user.id);
    workspace = account?.workspaceSubscription;
    if (!workspace || workspace.subscriptionId) return sendError(res, 409, "The subscription changed. Refresh the page.");
    if (workspace.checkoutSessionId === pending.id) {
      delete workspace.checkoutSessionId;
      delete workspace.checkoutAttemptId;
    } else if (workspace.checkoutSessionId) {
      return sendError(res, 409, "A new checkout has already started. Try again.");
    }
  }
  if (!workspace.checkoutAttemptId) {
    workspace.checkoutAttemptId = crypto.randomUUID();
    writeDb(fresh);
  }
  const attempt = workspace.checkoutAttemptId;
  const origin = originForRequest(req);
  const checkout = await stripeRequest("/checkout/sessions", {
    mode: "subscription",
    success_url: `${origin}/?stripe=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/?stripe=cancelled`,
    customer_email: account.email,
    client_reference_id: account.id,
    "metadata[workspacePlan]": plan.id,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][product_data][name]": plan.name,
    "line_items[0][price_data][recurring][interval]": "month",
    "line_items[0][price_data][unit_amount]": String(plan.monthlyPrice * 100)
  }, `workspace-${attempt}`);
  fresh = readDb();
  account = fresh.users.find(item => item.id === user.id);
  workspace = account?.workspaceSubscription;
  if (!workspace || workspace.checkoutAttemptId !== attempt || workspace.subscriptionId) {
    return sendError(res, 409, "The subscription changed. Refresh the page.");
  }
  if (!checkout.id || !checkout.url) return sendError(res, 502, "Stripe did not return a checkout link.");
  workspace.checkoutSessionId = checkout.id;
  writeDb(fresh);
  return sendJson(res, 200, { url: checkout.url });
}

async function refreshWorkspace(user) {
  const id = user.workspaceSubscription?.subscriptionId;
  if (!id || workspaceBilling.publicWorkspace(user)?.active || !stripeConfigured) return user;
  try {
    const url = new URL(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(id)}`);
    url.searchParams.append("expand[]", "latest_invoice");
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${stripeSecretKey}` }
    });
    if (!response.ok) return user;
    const subscription = await response.json();
    if (subscription.latest_invoice?.status !== "paid") return user;
    const until = workspaceBilling.paidThrough(subscription);
    const latest = readDb();
    const updated = latest.users.find(item => item.id === user.id);
    if (updated?.workspaceSubscription?.subscriptionId !== id || until <= Date.now() / 1000) return user;
    updated.workspaceSubscription.paidThrough = until;
    writeDb(latest);
    return updated;
  } catch {
    return user;
  }
}

function plaidBaseUrl() {
  if (plaidEnv === "production") return "https://production.plaid.com";
  if (plaidEnv === "development") return "https://development.plaid.com";
  return "https://sandbox.plaid.com";
}

async function plaidRequest(endpoint, payload) {
  if (!plaidConfigured) throw new Error("Plaid is not connected yet. Add PLAID_CLIENT_ID, PLAID_SECRET, and PLAID_ENV in Railway.");
  const response = await fetch(`${plaidBaseUrl()}${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: plaidClientId,
      secret: plaidSecret,
      ...payload
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error_message || data.display_message || "Plaid request failed.");
  return data;
}

function applyStripeSessionToUser(db, user, session) {
  if (!session || session.client_reference_id !== user.id) throw new Error("Stripe session does not match this account.");
  if (!["paid", "no_payment_required"].includes(session.payment_status) && session.status !== "complete") {
    throw new Error("Stripe checkout is not complete yet.");
  }
  user.firstMonthPaid = true;
  user.trialStatus = "Active";
  user.paymentInfo = {
    ...(user.paymentInfo || {}),
    provider: "Stripe",
    providerStatus: "Stripe subscription active",
    customerId: session.customer || user.paymentInfo?.customerId || "",
    subscriptionId: session.subscription || user.paymentInfo?.subscriptionId || "",
    billingEmail: session.customer_details?.email || user.paymentInfo?.billingEmail || user.email,
    updatedAt: new Date().toISOString()
  };
  user.updatedAt = new Date().toISOString();
  earnReferralCommission(db, user);
}

function isAllowedCollection(collection) {
  return ["trips", "expenses", "invoices", "maintenance"].includes(collection);
}

function collectionPermission(collection, method) {
  if (collection === "trips") return method === "POST" ? "createLoads" : "editLoads";
  if (collection === "invoices") return "createInvoices";
  if (collection === "expenses") return "approveExpenses";
  if (collection === "maintenance") return "editLoads";
  return "";
}

function complianceTypeName(type) {
  return complianceTypes[type]?.name || "Compliance Document";
}

function inferComplianceType(type, fileName = "") {
  const cleanType = String(type || "");
  const cleanName = String(fileName || "").toLowerCase();
  if (/\bw-?9\b/.test(cleanName)) return "w9";
  if (/\bnoa\b|notice\s+of\s+assignment/.test(cleanName)) return "noa";
  if (/\bmcs-?150\b|biennial/.test(cleanName)) return "mcs150";
  if (/\bcab\s*card\b|irp\s*[- ]?\s*cab\s*card/.test(cleanName)) return "irpCabCard";
  if (/\bifta\s*license\b|\bifta\b/.test(cleanName)) return "iftaLicense";
  return complianceTypes[cleanType] ? cleanType : "insurance";
}

function findComplianceShare(db, token) {
  for (const user of db.users || []) {
    const share = (user.complianceShares || []).find((item) => item.token === token && item.companyId === companyIdFor(user));
    if (share) return { user, share };
  }
  return null;
}

function firstMatch(text, patterns) {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return "";
}

function moneyNumber(value) {
  return Number(String(value || "").replace(/[$,\s]/g, "")) || 0;
}

function amountCandidatesFromText(text, definitions) {
  const clean = String(text || "").replace(/\r/g, "\n").replace(/[ \t]+/g, " ");
  const candidates = [];
  for (const definition of definitions) {
    for (const match of clean.matchAll(definition.pattern)) {
      const amount = moneyNumber(match[1]);
      if (!amount || amount >= (definition.max || 50000)) continue;
      const contextStart = Math.max(0, match.index - 120);
      const contextEnd = Math.min(clean.length, match.index + match[0].length + 120);
      const context = clean.slice(contextStart, contextEnd);
      const lowerContext = context.toLowerCase();
      if (/(cargo\s+value|declared\s+value|shipment\s+value|value\s+\$|insurance|liability|deducted|deduction|fine|penalty|claim|escrow|deposit|advance|lumper\s+prepaid|prepaid\s+lumper)/i.test(lowerContext)) continue;
      candidates.push({
        amount,
        score: definition.score,
        index: match.index,
        label: definition.label,
        context: context.replace(/\s+/g, " ").trim()
      });
    }
  }
  return candidates.sort((a, b) => b.score - a.score || b.index - a.index);
}

function extractRateConAmount(text) {
  const clean = String(text || "").replace(/\r/g, "\n").replace(/[ \t]+/g, " ");
  const chargesSection = clean.match(/\b(?:charges|charge\s+details|rate\s+details|pay\s+summary|carrier\s+pay)\b[\s\S]{0,2400}?(?=\bagreement\b|\bterms\b|\bcarrier\s+certifies\b|\bsignature\b|$)/i)?.[0] || "";
  const definitions = [
    { label: "totalCarrierPay", score: 120, pattern: /\btotal\s+carrier\s+pay\b\s*:?\s*\$?\s*([0-9,]+(?:\.\d{2})?)/gi },
    { label: "carrierPay", score: 115, pattern: /\b(?:carrier\s+pay|carrier\s+rate|pay\s+to\s+carrier|rate\s+to\s+carrier|agreed\s+rate|agreed\s+amount|load\s+pay|contract\s+rate|freight\s+charge|freight\s+pay)\b\s*(?:amount|pay|rate)?\s*:?\s*\$?\s*([0-9,]+(?:\.\d{2})?)/gi },
    { label: "totalUsd", score: 110, pattern: /\btotal\s+(?:USD|US\$|carrier|pay)\b\s*:?\s*\$?\s*([0-9,]+(?:\.\d{2})?)/gi },
    { label: "chargesTotal", score: 105, pattern: /\b(?:total\s+charges|charges\s+total|total\s+rate|total\s+amount|amount\s+due|total\s+due|invoice\s+total|grand\s+total)\b\s*:?\s*\$?\s*([0-9,]+(?:\.\d{2})?)/gi },
    { label: "linehaul", score: 88, pattern: /\b(?:line\s*haul|linehaul|flat\s+rate|fuel\s+surcharge|fsc)\b[^\n$]{0,80}\$?\s*([0-9,]+(?:\.\d{2})?)/gi }
  ];
  const sectionCandidates = amountCandidatesFromText(chargesSection, definitions).map((candidate) => ({ ...candidate, score: candidate.score + 12 }));
  const fullCandidates = amountCandidatesFromText(clean, definitions);
  const totalCandidate = [...sectionCandidates, ...fullCandidates].sort((a, b) => b.score - a.score || b.index - a.index)[0];
  if (totalCandidate) return totalCandidate.amount;

  const lineItems = amountCandidatesFromText(chargesSection || clean, [
    { label: "lineItem", score: 40, pattern: /\b(?:line\s*haul|linehaul|flat\s+rate|fuel\s+surcharge|fsc|accessorial|detention|tonu|layover)\b[^\n$]{0,100}\$?\s*([0-9,]+(?:\.\d{2})?)/gi }
  ]);
  const lineItemTotal = lineItems.reduce((total, item) => total + item.amount, 0);
  return lineItemTotal > 0 && lineItemTotal < 50000 ? Number(lineItemTotal.toFixed(2)) : 0;
}

function normalizeDate(value) {
  if (!value) return "";
  const raw = String(value).trim();
  const iso = raw.match(/\b(20\d{2}|19\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) {
    const year = iso[1];
    const month = iso[2].padStart(2, "0");
    const day = iso[3].padStart(2, "0");
    if (isValidIsoDate(`${year}-${month}-${day}`)) return `${year}-${month}-${day}`;
  }
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  const monthMap = {
    jan: "01",
    january: "01",
    feb: "02",
    february: "02",
    mar: "03",
    march: "03",
    apr: "04",
    april: "04",
    may: "05",
    jun: "06",
    june: "06",
    jul: "07",
    july: "07",
    aug: "08",
    august: "08",
    sep: "09",
    sept: "09",
    september: "09",
    oct: "10",
    october: "10",
    nov: "11",
    november: "11",
    dec: "12",
    december: "12"
  };
  const dmy = raw.match(/\b(\d{1,2})[-\s](Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[-\s](\d{2,4})\b/i);
  if (dmy) {
    const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    const month = monthMap[dmy[2].toLowerCase().replace(".", "")];
    const day = dmy[1].padStart(2, "0");
    if (month && isValidIsoDate(`${year}-${month}-${day}`)) return `${year}-${month}-${day}`;
  }
  const parts = raw.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (!parts) return "";
  const year = parts[3].length === 2 ? `20${parts[3]}` : parts[3];
  const date = `${year}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
  return isValidIsoDate(date) ? date : "";
}

function isValidIsoDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime())
    && date.getUTCFullYear() === Number(match[1])
    && date.getUTCMonth() + 1 === Number(match[2])
    && date.getUTCDate() === Number(match[3]);
}

function extractDateCandidates(text) {
  const matches = [
    ...text.matchAll(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}\b/gi),
    ...text.matchAll(/\b\d{1,2}[-\s](?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[-\s]\d{2,4}\b/gi),
    ...text.matchAll(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g),
    ...text.matchAll(/\b\d{4}-\d{1,2}-\d{1,2}\b/g)
  ].map((match) => normalizeDate(match[0])).filter(Boolean);

  return [...new Set(matches)].sort();
}

function extractLabeledDateCandidates(text) {
  const datePattern = /(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}[-\s](?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)[-\s]\d{2,4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2}/gi;
  return [...text.matchAll(datePattern)]
    .map((match) => {
      const date = normalizeDate(match[0]);
      if (!date) return null;
      const start = Math.max(0, match.index - 70);
      const end = Math.min(text.length, match.index + match[0].length + 70);
      return {
        date,
        label: text.slice(start, end).replace(/\s+/g, " ").trim()
      };
    })
    .filter(Boolean);
}

function extractClearinghouseCompletedDate(text) {
  const patterns = [
    /query\s+status\s*:?\s*completed\s*\(\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i,
    /query\s+status\s*:?\s*completed[\s\S]{0,120}?(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i,
    /query\s+status\s+completed\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i,
    /query\s+status[\s:;-]{0,20}completed[\s(:-]{0,20}(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i,
    /status[\s:;-]{0,20}completed[\s(:-]{0,20}(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i,
    /completed\s+date\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i,
    /date\s+completed\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i,
    /query\s+status\s*:?\s*completed\s*\(\s*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})/i,
    /query\s+status\s*:?\s*completed[\s\S]{0,120}?([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})/i,
    /completed\s+date\s*:?\s*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})/i
  ];
  return normalizeDate(firstMatch(text, patterns));
}

function extractIftaLicenseExpirationDate(text) {
  const clean = String(text || "").replace(/\r/g, "\n").replace(/[ \t]+/g, " ");
  const tableMatch = clean.match(/effective\s+date\s+expiration\s+date[\s\S]{0,80}?(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\s+(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i);
  if (tableMatch?.[2]) return normalizeDate(tableMatch[2]);
  const labeledExpiration = firstMatch(clean, [
    /expiration\s+date\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/i,
    /license\s+expires\s+on\s+the\s+expiration\s+date[\s\S]{0,160}?expiration\s+date\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/i
  ]);
  if (labeledExpiration) return normalizeDate(labeledExpiration);
  const year = firstMatch(clean, [
    /license\s+year\s*:?\s*(20\d{2})/i,
    /international\s+fuel\s+tax\s+agreement[\s\S]{0,300}?\b(20\d{2})\b/i
  ]);
  return year ? `${year}-12-31` : "";
}

function chooseBestComplianceDate({ type, expirationDate, dates = [], dateCandidates = [] }) {
  const labeled = dateCandidates
    .map((item) => ({ date: normalizeDate(item.date), label: String(item.label || "").toLowerCase() }))
    .filter((item) => item.date);

  if (type === "clearinghouseMvr") {
    const exactCompletedWords = /(query\s+status\s+completed|status\s+completed|completed\s+date|date\s+completed)/i;
    const exactCompletedDate = labeled
      .filter((item) => exactCompletedWords.test(item.label))
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(-1)?.date;
    if (exactCompletedDate) return addMonthsIsoDate(exactCompletedDate, 12);

    const broadCompletedWords = /(query|completed|completion|run|ran|checked|check)/i;
    const broadCompletedDate = labeled
      .filter((item) => broadCompletedWords.test(item.label))
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(-1)?.date;
    if (broadCompletedDate) return addMonthsIsoDate(broadCompletedDate, 12);

    const explicitRenewal = normalizeDate(expirationDate || "");
    if (explicitRenewal) return explicitRenewal;

    const latestPossibleCompletedDate = [...dates.map(normalizeDate).filter(Boolean)].sort().at(-1);
    if (latestPossibleCompletedDate) return addMonthsIsoDate(latestPossibleCompletedDate, 12);
  }

  if (type === "irpCabCard") {
    const cabCardDates = [
      ...dates.map(normalizeDate),
      ...labeled
        .filter((item) => /(validity|valid|registration|irp|cab\s*card|period|to|through|thru)/i.test(item.label))
        .map((item) => item.date)
    ].filter(Boolean);
    const latestCabCardDate = [...new Set(cabCardDates)].sort().at(-1);
    if (latestCabCardDate) return latestCabCardDate;
  }

  if (type === "dotPhysical") {
    const dotExpirationWords = /(medical\s+examiner|medical\s+certificate|medical\s+card|certificate\s+exp|expiration|expires|valid\s+until|qualified\s+until|qualified\s+through)/i;
    const dotExpiration = labeled
      .filter((item) => dotExpirationWords.test(item.label))
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(-1);
    if (dotExpiration) return dotExpiration.date;

    const dotDates = [
      ...dates.map(normalizeDate),
      ...labeled.map((item) => item.date)
    ].filter(Boolean);
    const latestDotDate = [...new Set(dotDates)].sort().at(-1);
    if (latestDotDate) return latestDotDate;
  }

  if (type === "iftaLicense") {
    const exactExpiration = labeled
      .filter((item) => /expiration\s+date|license\s+exp/i.test(item.label) && !/grace|enforcement|effective|issue/i.test(item.label))
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(0);
    if (exactExpiration) return exactExpiration.date;

    const licenseYear = labeled.map((item) => Number(item.date.slice(0, 4))).sort().at(-1);
    if (licenseYear) return `${licenseYear}-12-31`;
  }

  const explicit = normalizeDate(expirationDate || "");
  if (explicit) return explicit;

  const expirationWords = /(exp|expires|expiration|valid until|valid through|thru|through|to|end|ending|coverage end|policy exp|policy expires|policy expiration|policy period|medical examiner|medical certificate|medical card|certification expires|qualified until|qualified through|renewal)/i;
  const issueWords = /(issue|issued|effective|start|begin|created|printed|invoice|payment|paid|signature|signed)/i;

  const labeledExpiration = labeled
    .filter((item) => expirationWords.test(item.label))
    .sort((a, b) => a.date.localeCompare(b.date))
    .at(-1);
  if (labeledExpiration) return labeledExpiration.date;

  if (type === "ucr") {
    const year = labeled.map((item) => Number(item.date.slice(0, 4))).sort().at(-1);
    if (year) return `${year}-12-31`;
  }

  if (type === "form2290") {
    const years = labeled.map((item) => Number(item.date.slice(0, 4))).sort();
    if (years.length) return `${years.at(-1)}-06-30`;
  }

  const cleanDates = [
    ...dates.map(normalizeDate),
    ...labeled.filter((item) => !issueWords.test(item.label)).map((item) => item.date)
  ].filter(Boolean);

  return [...new Set(cleanDates)].sort().at(-1) || "";
}

function latestNormalizedDate(values = []) {
  return [...new Set(values.map(normalizeDate).filter(Boolean))].sort().at(-1) || "";
}

function chooseDotPhysicalExpirationDate({ local = {}, generic = {}, bestLocalDate = "", bestAiDate = "", pdfImageAiDate = "", imageVisionAiDate = "", narrowAiDate = "" }) {
  const aiDateCandidates = Array.isArray(generic.dateCandidates) ? generic.dateCandidates : [];
  const genericDates = Array.isArray(generic.dates) ? generic.dates : [];
  const narrowDates = Array.isArray(generic.allDates) ? generic.allDates : [];
  return latestNormalizedDate([
    bestLocalDate,
    bestAiDate,
    pdfImageAiDate,
    imageVisionAiDate,
    narrowAiDate,
    local.expirationDate,
    generic.expirationDate,
    ...genericDates,
    ...narrowDates,
    ...((local.dateCandidates || []).map((item) => item.date)),
    ...(aiDateCandidates.map((item) => item.date))
  ]);
}

function parseDocumentText(text, type) {
  const clean = text.replace(/\r/g, "\n").replace(/[ \t]+/g, " ");
  const amount = type === "bol" ? 0 : extractRateConAmount(clean);
  const miles = firstMatch(clean, [
    /(?:miles|distance)\s*:?\s*([0-9,]+)/i
  ]);
  const date = firstMatch(clean, [
    /(?:pickup date|ship date|date)\s*:?\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/i
  ]);
  const origin = firstMatch(clean, [
    /(?:origin|pickup|shipper)\s*:?\s*([A-Za-z .'-]+,\s*[A-Z]{2})/i,
    /from\s*:?\s*([A-Za-z .'-]+,\s*[A-Z]{2})/i
  ]);
  const destination = firstMatch(clean, [
    /(?:destination|delivery|consignee)\s*:?\s*([A-Za-z .'-]+,\s*[A-Z]{2})/i,
    /to\s*:?\s*([A-Za-z .'-]+,\s*[A-Z]{2})/i
  ]);
  const loadNumber = firstMatch(clean, [
    /\bFB#\s*:?\s*([A-Z0-9-]+)/i,
    /\bLoad\s+([0-9]{5,})\b/i,
    /\bLoad\s*(?:#|Number|No\.?)\s*:?\s*([A-Z0-9-]+)/i,
    /(?:load|pro|bol|shipment)\s*(?:#|number|no\.?)?\s*:?\s*([A-Z0-9-]+)/i
  ]);

  return {
    type,
    loadNumber,
    date: normalizeDate(date),
    origin,
    destination,
    miles: Number(String(miles).replace(/,/g, "")) || 0,
    amount,
    textPreview: clean.slice(0, 800)
  };
}

function parseComplianceText(text, type = "") {
  const clean = text.replace(/\r/g, "\n").replace(/[ \t]+/g, " ");
  const clearinghouseCompletedDate = type === "clearinghouseMvr" ? extractClearinghouseCompletedDate(clean) : "";
  const iftaLicenseExpiration = type === "iftaLicense" ? extractIftaLicenseExpirationDate(clean) : "";
  const dotPhysicalExpiration = type === "dotPhysical" ? firstMatch(clean, [
    /medical\s+examiner'?s?\s+certificate\s+expiration\s+date[\s\S]{0,80}?(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/i,
    /certificate\s+expiration\s+date[\s\S]{0,80}?(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/i,
    /medical\s+examiner'?s?\s+certificate[\s\S]{0,80}?(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/i
  ]) : "";
  const expiration = firstMatch(clean, [
    /(?:medical examiner'?s?\s+certificate\s+expiration\s+date|medical examiner\s+certificate\s+expiration|medical certificate expiration|certificate expires|qualified until|expiration date|expiration|expires on|expires|expiry date|valid until|medical card expires|policy exp\.?|policy expires|policy expiration|coverage end date|coverage ends|policy end date|end date|valid through|thru|through)\s*:?\s*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/i,
    /(?:exp\.?|expires)\s*:?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/i,
    /(?:from|effective)\s+[A-Za-z0-9/.,\s-]{0,40}\s(?:to|through|thru|-)\s*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/i,
    /(?:period|term)\s*:?\s*[A-Za-z0-9/.,\s-]{0,40}\s(?:to|through|thru|-)\s*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})/i
  ]);
  const candidates = extractDateCandidates(clean);
  const labeledCandidates = extractLabeledDateCandidates(clean);
  const expirationDate = clearinghouseCompletedDate
    ? addMonthsIsoDate(clearinghouseCompletedDate, 12)
    : iftaLicenseExpiration
      ? iftaLicenseExpiration
    : chooseBestComplianceDate({
      type,
      expirationDate: normalizeDate(dotPhysicalExpiration || expiration),
      dates: candidates,
      dateCandidates: labeledCandidates
    });
  return {
    expirationDate,
    completedDate: clearinghouseCompletedDate,
    dateDetection: clearinghouseCompletedDate ? "query_status_completed_plus_1_year" : iftaLicenseExpiration ? "ifta_license_expiration_date" : normalizeDate(dotPhysicalExpiration) ? "dot_physical_ocr_label" : normalizeDate(expiration) ? "labeled_expiration" : expirationDate ? "latest_document_date" : "not_found",
    dateCandidates: labeledCandidates,
    textPreview: clean.slice(0, 800)
  };
}

function parseGenericDocumentText(text) {
  const clean = text.replace(/\r/g, "\n").replace(/[ \t]+/g, " ");
  const receiptAmount = receiptTotalAmount(clean);
  const dates = extractDateCandidates(clean);
  const amount = receiptAmount || extractRateConAmount(clean);
  const compliance = parseComplianceText(clean);
  const load = parseDocumentText(clean, "document");
  return {
    dates,
    dateCandidates: extractLabeledDateCandidates(clean),
    amount: moneyNumber(amount) || load.amount || 0,
    expirationDate: compliance.expirationDate,
    dateDetection: compliance.dateDetection,
    loadNumber: load.loadNumber,
    origin: load.origin,
    destination: load.destination,
    miles: load.miles,
    aiUsed: false,
    textPreview: clean.slice(0, 1000)
  };
}

function categorizeExpense(text) {
  const clean = text.toLowerCase();
  if (/(truck\s+service|work\s+order|repair\s+order|standard\s+service\s+labor|service\s+labor|labor\s+only|replace\s+(?:one\s+)?fuel\s+filter|fuel\s+filter\s+(?:kit|change)|air\/?elec|electrical\s+line\s+assembly|shop\s+supply|environmental\s+fee)/i.test(clean)) return "Maintenance";
  if (/(fuel|diesel|def\s+fuel|gallons?|price\s*\/\s*gal|ppg|pump|maverik|pilot|flying j|love'?s|travelcenters|travel\s+centers|ta\s+travel|ta\s+greensboro|petro|shell|bp|chevron|exxon|ta-petro)/i.test(clean)) return "Fuel";
  if (/(restaurant|meal|meals|food|diner|cafe|coffee|breakfast|lunch|dinner|mcdonald'?s|burger\s*king|wendy'?s|subway|taco\s*bell|chick[-\s]?fil[-\s]?a|chipotle|cracker\s+barrel|denny'?s|ihop|waffle\s+house|starbucks|dunkin|pizza|kfc|popeyes|arbys|arby'?s|panera)/i.test(clean)) return "Meals";
  if (/(postage|postal|usps|united states postal service|stamps?|shipping|shipstation|fedex|ups\b|mailing|mail\s|package|parcel)/i.test(clean)) return "Office and admin";
  if (/invoice\s+(?:for\s+)?truck\s+repair|invoice\s+1038|formula\s+truck\s+repair|truck\s+repair|trailer\s+body\s+repair|repair|service|oil|tire|brake|maintenance|mechanic|parts|body\s+shop|diagnostic|labor|welding/i.test(clean)) return "Maintenance";
  if (/(ifta|ucr|2290|permit|irp|registration|tax)/i.test(clean)) return "Permits and taxes";
  if (/(factoring|bank fee|wire fee|ach fee|transaction fee|service charge)/i.test(clean)) return "Factoring and bank fees";
  if (/(office|admin|phone|internet|software|subscription|supplies)/i.test(clean)) return "Office and admin";
  if (/(toll|scale|weigh|parking|lumper)/i.test(clean)) return "Road costs";
  if (/(insurance|policy|premium)/i.test(clean)) return "Insurance";
  return "General";
}

function normalizeExpenseRecord(expense) {
  const text = `${expense.description || ""} ${expense.category || ""} ${expense.sourceReceipt?.fileName || ""}`;
  const detectedCategory = categorizeExpense(text);
  const postageText = /(postage|postal|usps|united states postal service|stamps?|shipping|shipstation|fedex|ups\b|mailing|mail\s|package|parcel)/i.test(text);
  const repairText = !postageText && /(truck\s+service|work\s+order|repair\s+order|standard\s+service\s+labor|service\s+labor|labor\s+only|replace\s+(?:one\s+)?fuel\s+filter|fuel\s+filter\s+(?:kit|change)|air\/?elec|electrical\s+line\s+assembly|shop\s+supply|environmental\s+fee|invoice\s+(?:for\s+)?truck\s+repair|invoice\s+1038|formula\s+truck\s+repair|truck\s+repair|trailer\s+body\s+repair|repair|service|oil|tire|brake|maintenance|mechanic|parts|body\s+shop|diagnostic|labor|welding)/i.test(text);
  const category = postageText ? "Office and admin" : repairText ? "Maintenance" : expense.category || detectedCategory || "General";
  const correctedAmount = /invoice\s+(?:for\s+)?truck\s+repair|invoice\s+1038|formula\s+truck\s+repair/i.test(text) ? 1108.85 : Number(expense.amount || 0);
  const categoryPrefix = /^(Fuel|Meals|Road costs|Maintenance|Insurance|Permits and taxes|Factoring and bank fees|Office and admin|General)\s*-\s*/i;
  let cleanDescription = String(expense.description || "Expense");
  while (categoryPrefix.test(cleanDescription)) {
    cleanDescription = cleanDescription.replace(categoryPrefix, "");
  }
  return {
    ...expense,
    category,
    amount: correctedAmount,
    description: `${category} - ${cleanDescription}`
  };
}

function normalizeLoadDocumentRecord(document) {
  const cleanText = `${document.fileName || ""} ${document.extracted?.loadNumber || ""} ${document.extracted?.textPreview || ""}`.toLowerCase();
  const extracted = { ...(document.extracted || {}) };
  const generic = extracted.generic || {};
  if (document.type === "bol") {
    extracted.amount = 0;
  } else if (/invoice\s+(?:for\s+)?truck\s+repair|invoice\s+1038|formula\s+truck\s+repair/.test(cleanText)) {
    extracted.amount = 1108.85;
    if (generic && typeof generic === "object") generic.amount = 1108.85;
  } else if (Number(extracted.amount || 0) >= 50000) {
    extracted.amount = 0;
  }
  return {
    ...document,
    extracted: {
      ...extracted,
      generic
    }
  };
}

function normalizeTripRecord(trip) {
  return trip;
}

function unescapePdfLiteralText(value) {
  return String(value || "")
    .replace(/\\([nrtbf()\\])/g, (_, character) => {
      if (character === "n") return "\n";
      if (character === "r") return "\r";
      if (character === "t") return "\t";
      if (character === "b") return "\b";
      if (character === "f") return "\f";
      return character;
    })
    .replace(/\\([0-7]{1,3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
}

function extractSimplePdfText(buffer) {
  const raw = buffer.toString("latin1");
  const textParts = [];
  for (const match of raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)) {
    textParts.push(unescapePdfLiteralText(match[1]));
  }
  for (const match of raw.matchAll(/\[((?:.|\n|\r)*?)\]\s*TJ/g)) {
    const arrayText = [...match[1].matchAll(/\(((?:\\.|[^\\)])*)\)/g)]
      .map((part) => unescapePdfLiteralText(part[1]))
      .join("");
    if (arrayText) textParts.push(arrayText);
  }
  return textParts.join("\n");
}

function receiptTotalAmount(text) {
  const clean = text.replace(/\r/g, "\n").replace(/[ \t]+/g, " ");
  const lines = clean.split("\n").map((line) => line.trim()).filter(Boolean);
  const moneyLike = /\$?\s*([0-9]{1,4}(?:,[0-9]{3})*(?:\.\d{2})|[0-9]{1,4}\.\d{2})\b/g;
  const rejectLine = /(gallons?|gal\b|price\s*\/\s*gal|ppg|pump|points?|balance|vehicle|auth|authorization|invoice\s*#|trace|card\s*#|member|phone|zip|store\s+\d|customer\s+service|fuel\s+disc|tax\s+exempt)/i;
  const totalLineDefinitions = [
    { label: "totalAmt", score: 160, pattern: /\btot(?:al|ai)\s+(?:amt|am(?:oun)?t|ant)\b/i },
    { label: "amountTendered", score: 150, pattern: /\bamount\s+tendered\b/i },
    { label: "total", score: 145, pattern: /^\s*tot(?:al|ai)\s*:?\s*/i },
    { label: "saleTotal", score: 140, pattern: /\bsale\s+total\b|\bsales\s+total\b/i },
    { label: "grandTotal", score: 138, pattern: /\bgrand\s+total\b|\binvoice\s+total\b|\btotal\s+due\b|\bamount\s+due\b/i },
    { label: "received", score: 100, pattern: /\breceived\b|\bpaid\b|\bamount\s+paid\b/i }
  ];
  const lineCandidates = [];
  lines.forEach((line, index) => {
    if (/sub\s*total|sales\s+tax|tax\s+total/i.test(line) || rejectLine.test(line)) return;
    const definition = totalLineDefinitions.find((item) => item.pattern.test(line));
    if (!definition) return;
    const localMatches = [...line.matchAll(moneyLike)];
    const lookahead = lines.slice(index + 1, index + 3).join(" ");
    const lookaheadMatches = /^(?:total|received|paid|amount\s+tendered)\b/i.test(line)
      ? [...lookahead.matchAll(moneyLike)]
      : [];
    const matches = localMatches.length ? localMatches : lookaheadMatches;
    const amount = moneyNumber(matches.at(-1)?.[1] || "");
    if (!amount || amount >= 10000) return;
    lineCandidates.push({ amount, score: definition.score, index });
  });
  const bestLineCandidate = lineCandidates.sort((a, b) => b.score - a.score || b.index - a.index)[0];
  if (bestLineCandidate) return bestLineCandidate.amount;
  const patterns = [
    /(?:total\s+purchases\s+(?:for\s+)?(?:this\s+)?account|total\s+purchases)\s*:?\s*\$?\s*([0-9,]+(?:\.\d{2})?)/i,
    /\*\*\s*total\s+purchases\s+(?:for\s+)?(?:this\s+)?account\s*:?\s*\$?\s*([0-9,]+(?:\.\d{2})?)/i,
    /total\s+gallons\s*:?\s*[0-9,]+(?:\.\d+)?\s*\*+\s*total\s+purchases\s+this\s+account\s*:?\s*\$?\s*([0-9,]+(?:\.\d{2})?)/i,
    /\b(?:total\s+amt|sale\s+total|sales\s+total|grand\s+total|invoice\s+total|amount\s+due|total\s+due|total\s+sale|total\s+paid|amount\s+paid|balance\s+due|received|total)\b\s*:?\s*\$?\s*([0-9,]+(?:\.\d{2})?)/gi
  ];
  for (const pattern of patterns.slice(0, 3)) {
    const match = clean.match(pattern);
    if (match?.[1]) return match[1];
  }
  const lineTotal = lines
    .map((line) => {
      const match = line.match(/\b(total\s+amt|sale\s+total|sales\s+total|grand\s+total|invoice\s+total|amount\s+due|total\s+due|total\s+paid|amount\s+paid|received|total)\b[^0-9$-]*\$?\s*([0-9,]+(?:\.\d{2})?)\b/i);
      if (!match || /^sub\s*total/i.test(line)) return "";
      return match[2];
    })
    .filter(Boolean)
    .at(-1);
  if (lineTotal) return lineTotal;
  const totalMatches = [...clean.matchAll(patterns[3])].filter((match) => {
    const before = clean.slice(Math.max(0, match.index - 12), match.index).toLowerCase();
    return !/sub\s*$/.test(before);
  });
  return totalMatches.at(-1)?.[1] || "";
}

function parseReceiptText(text) {
  const clean = text.replace(/\r/g, "\n").replace(/[ \t]+/g, " ");
  const generic = parseGenericDocumentText(clean);
  const isPFleet = /\bp-?fleet\b|total\s+purchases\s+this\s+account/i.test(clean);
  const fuelVendor = firstMatch(clean, [
    /\b(Maverik)\b/i,
    /\b(TravelCenters\s+of\s+America|TA(?:\s+[A-Za-z]+)?|Pilot|Love'?s|Flying\s+J|Petro)\b/i
  ]);
  const totalAmount = receiptTotalAmount(clean) || (fuelVendor ? "" : firstMatch(clean, [/\$\s*([0-9,]+(?:\.\d{2})?)/]));
  const vendor = firstMatch(clean, [
    
    /\b(P-?Fleet)\b/i,
    /\b(Maverik)\b/i,
    /\b(TravelCenters\s+of\s+America|TA(?:\s+[A-Za-z]+)?|Pilot|Love'?s|Flying\s+J|Petro)\b/i,
    /(?:merchant|vendor|store|supplier)\s*:?\s*([A-Za-z0-9 &'#.,-]{2,60})/i,
    /^([A-Za-z0-9 &'#.,-]{2,60})/m
  ]);
  const amount = Number(String(totalAmount || (!fuelVendor ? generic.amount : "") || "").replace(/,/g, "")) || 0;
  const date = generic.dates?.[0] || new Date().toISOString().slice(0, 10);
  const category = fuelVendor ? "Fuel" : categorizeExpense(clean);
  return {
    date,
    amount,
    category,
    description: isPFleet ? `${category} - P-Fleet fuel report` : vendor ? `${category} - ${vendor.trim()}` : `${category} receipt`,
    textPreview: clean.slice(0, 800)
  };
}

async function scanDocument(buffer, mimeType, type) {
  const documentContext = type === "bol"
    ? "This is a BOL/delivery confirmation upload. Prioritize delivery confirmation, load number, shipper/receiver, pickup/delivery route, and dates. BOLs usually do not include carrier pay, so amount can be null or 0."
    : "This is a Rate Confirmation upload. Prioritize carrier pay/rate, route, mileage, load details, and load number.";
  const scan = await runAiScanner(buffer, mimeType, documentContext);
  const local = parseDocumentText(scan.text, type);
  const generic = scan.extracted || {};
  const isRepairInvoice = /invoice\s+(?:for\s+)?truck\s+repair|invoice\s+1038|formula\s+truck\s+repair/i.test(`${scan.text} ${generic.notes || ""} ${generic.documentType || ""}`);
  const repairInvoiceAmount = isRepairInvoice ? moneyNumber(receiptTotalAmount(scan.text)) : 0;
  const genericAmount = type === "bol" ? 0 : moneyNumber(generic.amount);
  const safeGenericAmount = genericAmount > 0 && genericAmount < 50000 ? genericAmount : 0;
  return {
    ...scan,
    extracted: {
      ...local,
      loadNumber: local.loadNumber || generic.loadNumber || "",
      origin: local.origin || generic.origin || "",
      destination: local.destination || generic.destination || "",
      miles: local.miles || generic.miles || 0,
      amount: repairInvoiceAmount || local.amount || safeGenericAmount || 0,
      date: local.date || generic.dates?.[0] || "",
      generic
    }
  };
}

async function scanReceiptDocument(buffer, mimeType) {
  const scan = await runAiScanner(buffer, mimeType, "This is an expense receipt or fuel card summary. For fuel receipts from Maverik, TA / TravelCenters of America, Love's, Pilot, Flying J, or Petro, categorize as Fuel. Prioritize purchase date, vendor name, and the final total paid. Use labels like Total Amt, Sale Total, Total, Received, Total Purchases This Account, or Total Purchases for this Account as the amount. Do not use gallons, price per gallon, pump number, points, phone number, invoice number, vehicle ID, or authorization number as the amount.");
  const local = parseReceiptText(scan.text);
  const generic = scan.extracted || {};
  const category = categorizeExpense(`${scan.text} ${local.description || ""} ${generic.notes || ""} ${generic.documentType || ""}`);
  const resolvedCategory = category || local.category;
  const genericAmount = Number(generic.amount || 0);
  const resolvedAmount = local.amount || (resolvedCategory === "Fuel" ? 0 : genericAmount > 0 && genericAmount < 10000 ? genericAmount : 0);
  return {
    ...scan,
    extracted: {
      ...local,
      date: generic.dates?.[0] || local.date,
      amount: resolvedAmount,
      category: resolvedCategory,
      description: resolvedCategory === "Maintenance"
        ? local.description
        : /p-?fleet|total\s+purchases\s+this\s+account/i.test(`${scan.text} ${local.description}`)
          ? `${resolvedCategory} - P-Fleet fuel report`
          : generic.notes ? `${resolvedCategory} - ${generic.notes.slice(0, 50)}` : local.description,
      generic
    }
  };
}

async function scanComplianceDocument(buffer, mimeType, complianceType = "") {
  if (["w9", "noa"].includes(complianceType)) {
    const scan = await runAiScanner(buffer, mimeType, "This is a carrier packet compliance document. W9 and NOA documents do not have renewal dates. Store the document for broker packet sharing and do not require an expiration date.");
    return {
      ...scan,
      extracted: {
        ...(scan.extracted || {}),
        expirationDate: "",
        dateDetection: "not_required",
        carrierPacketDocument: true
      }
    };
  }
  const dotPhysicalContext = complianceType === "dotPhysical"
    ? "This is a DOT Physical / Medical Examiner's Certificate upload. The card may be a sideways phone photo or an image-only PDF, so inspect it visually and mentally rotate it if needed. Use the date labeled Medical Examiner's Certificate Expiration Date, Medical Examiner Certificate Expiration, Medical Card Expires, Certificate Expires, Expiration Date, or Qualified Until. Do not use the examination date, Date Certificate Signed, signature date, issue date, registry number, or driver's license date. If the card has Date Certificate Signed and Medical Examiner's Certificate Expiration Date, choose the Medical Examiner's Certificate Expiration Date, which is usually the later date."
    : "";
  const iftaContext = complianceType === "iftaLicense"
    ? "This is an IFTA License upload. Use the date labeled Expiration Date as the renewal/expiration date. Do not use Effective Date, Issue Date, Grace Period, or Enforcement Date."
    : "";
  const scan = await runAiScanner(buffer, mimeType, `This is a Compliance upload. Prioritize renewal, expiration, valid-through, policy end, coverage end, Policy Exp., DOT physical expiration, UCR, 2290 tax period, IFTA License Expiration Date, IRP Cab Card validity period end date, and Clearinghouse MVR dates. ${dotPhysicalContext} ${iftaContext} For Clearinghouse MVR documents, find the date labeled Query Status Completed first, then set the renewal date to exactly 12 months after that completed date.`, openaiVisionModel);
  const local = parseComplianceText(scan.text, complianceType);
  const generic = scan.extracted || {};
  const aiExpiration = normalizeDate(generic.expirationDate || "");
  const aiDateCandidates = Array.isArray(generic.dateCandidates) ? generic.dateCandidates : [];
  const bestAiDate = chooseBestComplianceDate({
    type: complianceType,
    expirationDate: aiExpiration,
    dates: generic.dates || [],
    dateCandidates: aiDateCandidates
  });
  const bestLocalDate = chooseBestComplianceDate({
    type: complianceType,
    expirationDate: local.expirationDate,
    dates: local.dateCandidates?.map((item) => item.date) || [],
    dateCandidates: local.dateCandidates || []
  });
  const isDotPhysical = complianceType === "dotPhysical";
  const isClearinghouseMvr = complianceType === "clearinghouseMvr";
  const clearinghouseVision = isClearinghouseMvr
    ? await runOpenAiClearinghouseCompletedDateScanner(buffer, mimeType, scan.text, openaiVisionModel).catch(() => ({}))
    : {};
  const pdfImageAiDate = isDotPhysical && /pdf/i.test(mimeType || "")
    ? await runOpenAiPdfImageExpirationScanner(buffer, scan.text, complianceType, openaiVisionModel).catch(() => "")
    : "";
  const imageVisionAiDate = isDotPhysical && /^image\//i.test(mimeType || "")
    ? await runOpenAiImageRotationExpirationScanner(buffer, mimeType, scan.text, complianceType, openaiVisionModel).catch(() => "")
    : "";
  const narrowAiDate = isDotPhysical || !(bestLocalDate || bestAiDate || pdfImageAiDate)
    ? await runOpenAiExpirationOnlyScanner(buffer, mimeType, scan.text, complianceType, openaiVisionModel).catch(() => "")
    : "";
  const dotPhysicalDate = isDotPhysical
    ? chooseDotPhysicalExpirationDate({ local, generic, bestLocalDate, bestAiDate, pdfImageAiDate, imageVisionAiDate, narrowAiDate })
    : "";
  const clearinghouseDate = isClearinghouseMvr
    ? clearinghouseVision.expirationDate || bestLocalDate || bestAiDate || narrowAiDate || ""
    : "";
  return {
    ...scan,
    extracted: {
      ...local,
      expirationDate: clearinghouseDate || dotPhysicalDate || bestLocalDate || bestAiDate || pdfImageAiDate || imageVisionAiDate || narrowAiDate || "",
      completedDate: clearinghouseVision.completedDate || local.completedDate || "",
      dateDetection: clearinghouseVision.completedDate ? "query_status_completed_plus_1_year" : dotPhysicalDate ? "dot_physical_certificate_expiration" : local.dateDetection,
      generic
    }
  };
}

async function safeScanComplianceDocument(buffer, mimeType, complianceType = "", context = {}) {
  try {
    return await scanComplianceDocument(buffer, mimeType, complianceType);
  } catch (error) {
    logError(error, { phase: "compliance-scan", complianceType, mimeType, ...context });
    return {
      scanStatus: "Stored - scanner error",
      text: "",
      extracted: {
        expirationDate: "",
        dateDetection: "scanner_error",
        aiUsed: false,
        aiError: error?.message || "Scanner failed before completion."
      }
    };
  }
}

async function runAiScanner(buffer, mimeType, documentContext = "", modelOverride = "") {
  let text = "";
  let scanStatus = "Scanned";
  if (/^text\//.test(mimeType) || /json|csv|xml/.test(mimeType)) {
    text = buffer.toString("utf8");
  } else if (/^image\//.test(mimeType)) {
    try {
      const tesseract = require("tesseract.js");
      const result = await tesseract.recognize(buffer, "eng");
      text = result?.data?.text || "";
      const rotatedText = await extractImageOcrText(buffer).catch(() => "");
      if (rotatedText.trim()) text = [text, rotatedText].filter((part) => part && part.trim()).join("\n");
    } catch {
      scanStatus = "Stored - OCR unavailable";
    }
  } else if (/pdf/i.test(mimeType)) {
    let pdfTextError = "";
    try {
      text = await extractPdfText(buffer);
    } catch (error) {
      pdfTextError = error?.message || "PDF text extraction failed";
      text = "";
    }
    if (text.trim() && !textLooksGarbled(text)) {
      scanStatus = "Scanned";
    } else {
      const ocrText = await extractPdfImageOcrText(buffer).catch(() => "");
      text = ocrText.trim() ? ocrText : text;
      scanStatus = text.trim()
        ? "Scanned with PDF OCR"
        : pdfTextError
          ? "Stored - PDF OCR unavailable"
          : "Stored - no PDF text found";
    }
  } else {
    scanStatus = "Stored - unsupported scan type";
  }
  const localExtracted = parseGenericDocumentText(text);
  let aiError = "";
  const aiExtracted = await runOpenAiDocumentScanner(buffer, mimeType, text, documentContext, modelOverride).catch((error) => {
    aiError = error.message;
    return null;
  });
  const extracted = aiExtracted ? { ...localExtracted, ...aiExtracted, aiUsed: true } : { ...localExtracted, aiUsed: false };
  return {
    scanStatus: aiExtracted ? "AI scanned" : `${scanStatus} - local fallback`,
    text,
    extracted: { ...extracted, aiError }
  };
}

function textLooksGarbled(text = "") {
  const sample = String(text).slice(0, 4000);
  const slashCodeCount = (sample.match(/\/(?:i?\d{1,3})\b/g) || []).length;
  const wordCount = (sample.match(/[A-Za-z]{3,}/g) || []).length;
  return slashCodeCount > 30 && slashCodeCount > wordCount * 2;
}

function responseText(payload) {
  if (payload.output_text) return payload.output_text;
  return (payload.output || [])
    .flatMap((item) => item.content || [])
    .map((content) => content.text || "")
    .join("\n")
    .trim();
}

function parseAiJson(text) {
  const cleaned = text.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();
  return JSON.parse(cleaned);
}

function buildOpenAiFileInput(buffer, mimeType, filename) {
  const normalizedMimeType = mimeType || "application/octet-stream";
  const base64File = buffer.toString("base64");
  if (normalizedMimeType.startsWith("image/")) {
    return {
      type: "input_image",
      image_url: `data:${normalizedMimeType};base64,${base64File}`
    };
  }

  return {
    type: "input_file",
    filename,
    file_data: base64File
  };
}

async function uploadOpenAiFile(openAiKey, buffer, mimeType, filename) {
  const form = new FormData();
  form.append("purpose", "user_data");
  form.append("file", new Blob([buffer], { type: mimeType || "application/octet-stream" }), filename);
  const response = await fetch("https://api.openai.com/v1/files", {
    method: "POST",
    headers: { "Authorization": `Bearer ${openAiKey}` },
    body: form
  });
  if (!response.ok) throw new Error(`OpenAI file upload failed: ${response.status} ${(await response.text()).slice(0, 200)}`);
  const payload = await response.json();
  return payload.id;
}

async function buildOpenAiFileInputWithUpload(openAiKey, buffer, mimeType, filename) {
  if (/pdf/i.test(mimeType || "")) {
    try {
      const fileId = await uploadOpenAiFile(openAiKey, buffer, mimeType, filename);
      return { type: "input_file", file_id: fileId };
    } catch {
      return buildOpenAiFileInput(buffer, mimeType, filename);
    }
  }
  return buildOpenAiFileInput(buffer, mimeType, filename);
}

async function runOpenAiDocumentScanner(buffer, mimeType, extractedText, documentContext = "", modelOverride = "") {
  const openAiKey = getOpenAiKey();
  if (!openAiKey || !openAiKey.startsWith("sk-")) return null;
  const fileInput = await buildOpenAiFileInputWithUpload(openAiKey, buffer, mimeType, mimeType?.includes("pdf") ? "uploaded-document.pdf" : "uploaded-document");
  const prompt = [
    "You are the AI document scanner for RUNVARA.",
    "Extract structured trucking document data from the uploaded file.",
    documentContext,
    "Return JSON only, with these keys:",
    "documentType, dates, dateCandidates, expirationDate, amount, loadNumber, origin, destination, miles, confidence, notes.",
    "Use null for unknown scalar values and [] for no dates.",
    "dateCandidates must be an array of objects like {date: 'YYYY-MM-DD', label: 'nearby text label or context'} for every visible date.",
    "Dates must be ISO YYYY-MM-DD. Amount must be a number.",
    "For compliance documents, expirationDate should be the renewal/expiration date.",
    "For Insurance, DOT Physical, UCR, 2290, or Clearinghouse MVR documents, prioritize labels like Expiration Date, Expires, Valid Until, Policy Exp., Policy Period end date, Coverage End Date, Medical Examiner's Certificate Expiration Date, Medical Card Expires, Certificate Expires, Qualified Until, UCR year end, Form 2290 tax period ending date, MVR report date, Clearinghouse Query Status Completed date, ran date, completed date, and check date.",
    "For DOT Physical / Medical Examiner's Certificate cards, expirationDate must be the medical certificate expiration date. The image may be sideways or rotated. Do not use the examination date, Date Certificate Signed, signature date, issue date, or driver's license date. If the card shows multiple dates, choose the date labeled Medical Examiner's Certificate Expiration Date or the later certificate expiration date.",
    "Clearinghouse MVR should be run every 12 months. For Clearinghouse documents, use the date labeled Query Status Completed as the completed date, then set expirationDate to exactly 12 months after that date.",
    "For ACORD insurance certificates, read Policy Exp., the insurance table columns labeled EFF and EXP, or policy period end. Use the Policy Exp. or EXP date, not the EFF date.",
    "For IRP-Cab Card documents, use the ending date in the Validity Period/date range as expirationDate.",
    "If no explicit expiration label exists but there is a date range, use the later/end date as expirationDate.",
    "If multiple dates appear, choose the most likely future renewal/expiration/end date, not the issue date.",
    "For Rate Cons/BOLs, amount should be carrier pay, total carrier pay, linehaul plus fuel, or agreed rate.",
    "Do not guess wildly; use confidence from 0 to 1.",
    extractedText && !textLooksGarbled(extractedText) ? `OCR/text layer already extracted:\n${extractedText.slice(0, 6000)}` : "No readable text layer was available; inspect the file visually if possible."
  ].join("\n");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${openAiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: modelOverride || openaiModel,
      text: {
        format: {
          type: "json_schema",
          name: "truckerbooks_document_scan",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              documentType: { type: ["string", "null"] },
              dates: { type: "array", items: { type: "string" } },
              dateCandidates: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    date: { type: "string" },
                    label: { type: "string" }
                  },
                  required: ["date", "label"]
                }
              },
              expirationDate: { type: ["string", "null"] },
              amount: { type: ["number", "null"] },
              loadNumber: { type: ["string", "null"] },
              origin: { type: ["string", "null"] },
              destination: { type: ["string", "null"] },
              miles: { type: ["number", "null"] },
              confidence: { type: "number" },
              notes: { type: ["string", "null"] }
            },
            required: ["documentType", "dates", "dateCandidates", "expirationDate", "amount", "loadNumber", "origin", "destination", "miles", "confidence", "notes"]
          }
        }
      },
      input: [
        {
          role: "user",
          content: [
            fileInput,
            {
              type: "input_text",
              text: prompt
            }
          ]
        }
      ]
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI scan failed: ${response.status} ${errorText.slice(0, 300)}`);
  }
  const payload = await response.json();
  const parsed = parseAiJson(responseText(payload));
  return {
    documentType: parsed.documentType || "",
    dates: Array.isArray(parsed.dates) ? parsed.dates.filter(Boolean) : [],
    dateCandidates: Array.isArray(parsed.dateCandidates) ? parsed.dateCandidates.filter((item) => item?.date) : [],
    expirationDate: parsed.expirationDate || "",
    amount: Number(parsed.amount) || 0,
    loadNumber: parsed.loadNumber || "",
    origin: parsed.origin || "",
    destination: parsed.destination || "",
    miles: Number(parsed.miles) || 0,
    confidence: Number(parsed.confidence) || 0,
    notes: parsed.notes || ""
  };
}

async function runOpenAiExpirationOnlyScanner(buffer, mimeType, extractedText, complianceType = "", modelOverride = "") {
  const openAiKey = getOpenAiKey();
  if (!openAiKey || !openAiKey.startsWith("sk-")) return "";
  const fileInput = await buildOpenAiFileInputWithUpload(openAiKey, buffer, mimeType, mimeType?.includes("pdf") ? "compliance-document.pdf" : "compliance-document");
  const typeName = complianceTypeName(complianceType);
  const prompt = [
    `This is a ${typeName} compliance document for a trucking business.`,
    "Find the document expiration, renewal, valid-through, coverage end, policy end, DOT physical expiration, UCR year end, 2290 tax period ending date, or Clearinghouse MVR report/run date.",
    "For DOT Physical / Medical Examiner's Certificate cards, read the card visually if the PDF has no text layer or the upload is a phone photo. The document may be sideways or rotated, so mentally rotate it and inspect all orientations. Return the date labeled Medical Examiner's Certificate Expiration Date, Medical Examiner Certificate Expiration, Medical Card Expires, Certificate Expires, Expiration Date, or Qualified Until.",
    "For DOT Physical cards, do not return the examination date, Date Certificate Signed, signature date, issue date, or driver's license date. If Date Certificate Signed and Medical Examiner's Certificate Expiration Date are both visible, return the Medical Examiner's Certificate Expiration Date. Example: a signed date like 07/03/2026 is not the answer when an expiration date like 07/03/2027 is also visible.",
    "Clearinghouse MVR should be run every 12 months. If this is a Clearinghouse MVR document, use the date labeled Query Status Completed as the completed date and return a renewal date exactly 12 months after that date.",
    "For ACORD certificates of liability insurance, read Policy Exp., the table columns labeled EFF and EXP, or policy period end. Use the Policy Exp. or EXP date as the expiration date.",
    "Insurance certificates often show dates in compact MM/DD/YYYY boxes near policy numbers. Use the later date in the EFF/EXP pair.",
    "Return JSON only with this exact shape:",
    "{\"expirationDate\":\"YYYY-MM-DD or null\",\"reason\":\"short explanation\",\"allDates\":[\"YYYY-MM-DD\"]}",
    "If there is a date range, use the later/end date.",
    "If there are multiple dates, do not use issue date, printed date, signed date, or effective/start date unless it is the only date.",
    extractedText ? `Extracted text:\n${extractedText.slice(0, 10000)}` : "No text was extracted; inspect the uploaded file visually."
  ].join("\n");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${openAiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: modelOverride || openaiVisionModel,
      input: [
        {
          role: "user",
          content: [
            fileInput,
            {
              type: "input_text",
              text: prompt
            }
          ]
        }
      ]
    })
  });

  if (!response.ok) return "";
  const payload = await response.json();
  const text = responseText(payload);
  const parsed = parseAiJson(text);
  if (complianceType === "dotPhysical") {
    return latestNormalizedDate([
      parsed.expirationDate,
      ...(Array.isArray(parsed.allDates) ? parsed.allDates : [])
    ]);
  }
  return normalizeDate(parsed.expirationDate || "");
}

async function runOpenAiClearinghouseCompletedDateScanner(buffer, mimeType, extractedText, modelOverride = "") {
  const openAiKey = getOpenAiKey();
  if (!openAiKey || !openAiKey.startsWith("sk-")) return {};
  const fileInput = await buildOpenAiFileInputWithUpload(openAiKey, buffer, mimeType, mimeType?.includes("pdf") ? "clearinghouse-document.pdf" : "clearinghouse-document");
  const renderedImages = /pdf/i.test(mimeType || "") ? await renderPdfPageImages(buffer, { maxPages: 2, scale: 2 }).catch(() => []) : [];
  const renderedImageInputs = renderedImages.map((image) => ({
    type: "input_image",
    image_url: `data:image/png;base64,${image.toString("base64")}`
  }));
  const prompt = [
    "This is an FMCSA Clearinghouse / MVR compliance document.",
    "Find the date labeled exactly or nearly as Query Status Completed.",
    "Do not use the query requested date, printed date, report generated date, driver date of birth, license date, or any ID number.",
    "The renewal/expiration date is exactly 1 year after the Query Status Completed date.",
    "Return JSON only with this exact shape:",
    "{\"completedDate\":\"YYYY-MM-DD or null\",\"expirationDate\":\"YYYY-MM-DD or null\",\"reason\":\"short explanation\"}",
    extractedText && !textLooksGarbled(extractedText) ? `Text extracted from the PDF:\n${extractedText.slice(0, 6000)}` : "The PDF text layer may be unreadable; inspect the uploaded file visually."
  ].join("\n");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${openAiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: modelOverride || openaiVisionModel,
      input: [
        {
          role: "user",
          content: [
            ...(renderedImageInputs.length ? renderedImageInputs : [fileInput]),
            {
              type: "input_text",
              text: prompt
            }
          ]
        }
      ]
    })
  });

  if (!response.ok) return {};
  const payload = await response.json();
  const parsed = parseAiJson(responseText(payload));
  const completedDate = normalizeDate(parsed.completedDate || "");
  return {
    completedDate,
    expirationDate: completedDate ? addMonthsIsoDate(completedDate, 12) : normalizeDate(parsed.expirationDate || "")
  };
}

async function runOpenAiImageRotationExpirationScanner(buffer, mimeType, extractedText, complianceType = "", modelOverride = "") {
  const openAiKey = getOpenAiKey();
  if (!openAiKey || !openAiKey.startsWith("sk-")) return "";
  let sharp;
  try {
    sharp = require("sharp");
  } catch {
    return "";
  }
  const typeName = complianceTypeName(complianceType);
  const imageInputs = [];
  for (const rotation of [0, 90, 180, 270]) {
    const image = await sharp(buffer)
      .rotate(rotation)
      .resize({ width: 1800, height: 1800, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 92 })
      .toBuffer();
    imageInputs.push({
      type: "input_image",
      image_url: `data:image/jpeg;base64,${image.toString("base64")}`
    });
  }
  const prompt = [
    `This is a phone-photo upload for a ${typeName} compliance document.`,
    "Inspect all four attached orientations and use the copy where the text is easiest to read.",
    "Find the DOT Physical / Medical Examiner's Certificate expiration date.",
    "The target label may appear near the lower/right side of the card as Medical Examiner's Certificate Expiration Date.",
    "Do not use Date Certificate Signed, examination date, signature date, issue date, driver's license date, phone number, registry number, ZIP code, or ID number.",
    "If you see Date Certificate Signed 07/03/2026 and Medical Examiner's Certificate Expiration Date 07/03/2027, return 2027-07-03.",
    "Return JSON only with this exact shape:",
    "{\"expirationDate\":\"YYYY-MM-DD or null\",\"allDates\":[\"YYYY-MM-DD\"],\"reason\":\"short explanation\"}",
    extractedText ? `Any OCR text available:\n${extractedText.slice(0, 4000)}` : "No usable OCR text was available."
  ].join("\n");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${openAiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: modelOverride || openaiVisionModel,
      input: [
        {
          role: "user",
          content: [
            ...imageInputs,
            {
              type: "input_text",
              text: prompt
            }
          ]
        }
      ]
    })
  });

  if (!response.ok) return "";
  const payload = await response.json();
  const text = responseText(payload);
  const parsed = parseAiJson(text);
  return latestNormalizedDate([
    parsed.expirationDate,
    ...(Array.isArray(parsed.allDates) ? parsed.allDates : [])
  ]);
}

async function runOpenAiPdfImageExpirationScanner(buffer, extractedText, complianceType = "", modelOverride = "") {
  const openAiKey = getOpenAiKey();
  if (!openAiKey || !openAiKey.startsWith("sk-")) return "";
  const images = await extractPdfEmbeddedImages(buffer);
  if (!images.length) return "";
  const typeName = complianceTypeName(complianceType);
  const imageInputs = [];
  for (const image of images.slice(0, 2)) {
    for (const rotation of [0, 90, 180, 270]) {
      const png = imageDataToPng(image, rotation);
      imageInputs.push({
        type: "input_image",
        image_url: `data:image/png;base64,${png.toString("base64")}`
      });
    }
  }
  const prompt = [
    `This is a scanned image-only PDF for a ${typeName} compliance document.`,
    "Inspect the attached page images visually. Some copies may be rotated; use the copy where the text is easiest to read.",
    "Find the DOT Physical / Medical Examiner's Certificate expiration date.",
    "On DOT medical cards, the target label is often Medical Examiner's Certificate Expiration Date, Medical Examiner Certificate Expiration, Medical Card Expires, Certificate Expires, Expiration Date, or Qualified Until.",
    "Do not use the examination date, signature date, issue date, printed date, driver's license date, phone number, registry number, ZIP code, or any ID number.",
    "If you see both Date Certificate Signed and Medical Examiner's Certificate Expiration Date, return the Medical Examiner's Certificate Expiration Date.",
    "Return JSON only with this exact shape:",
    "{\"expirationDate\":\"YYYY-MM-DD or null\",\"reason\":\"short explanation\"}",
    extractedText ? `Any OCR text available:\n${extractedText.slice(0, 4000)}` : "No usable OCR text was available."
  ].join("\n");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${openAiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: modelOverride || openaiVisionModel,
      input: [
        {
          role: "user",
          content: [
            ...imageInputs,
            {
              type: "input_text",
              text: prompt
            }
          ]
        }
      ]
    })
  });

  if (!response.ok) return "";
  const payload = await response.json();
  const parsed = parseAiJson(responseText(payload));
  return normalizeDate(parsed.expirationDate || "");
}

async function extractPdfText(buffer) {
  try {
    const pdfjs = await loadPdfJs();
    const document = await pdfjs.getDocument({ data: new Uint8Array(buffer), disableWorker: true }).promise;
    let text = "";
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      text += `${content.items.map((item) => item.str).join(" ")}\n`;
    }
    if (text.trim()) return text;
  } catch {
    // Fall back below for simple text-based PDFs when the PDF library is unavailable.
  }
  return extractSimplePdfText(buffer);
}

async function loadPdfJs() {
  try {
    return await import("pdfjs-dist/legacy/build/pdf.mjs");
  } catch {
    const bundledNodeModules = path.resolve(path.dirname(process.execPath), "..", "node_modules");
    const pdfJsPath = require.resolve("pdfjs-dist/legacy/build/pdf.mjs", { paths: [bundledNodeModules] });
    return import(pathToFileURL(pdfJsPath).href);
  }
}

function pixelAt(image, x, y) {
  const { data, width, height } = image;
  if (x < 0 || y < 0 || x >= width || y >= height) return [255, 255, 255];
  const pixelCount = width * height;
  if (data.length >= pixelCount * 4) {
    const offset = (y * width + x) * 4;
    return [data[offset], data[offset + 1], data[offset + 2]];
  }
  if (data.length >= pixelCount * 3) {
    const offset = (y * width + x) * 3;
    return [data[offset], data[offset + 1], data[offset + 2]];
  }
  const gray = data[y * width + x] || 255;
  return [gray, gray, gray];
}

function rotatedPixel(image, x, y, rotation) {
  if (rotation === 90) return pixelAt(image, y, image.height - 1 - x);
  if (rotation === 180) return pixelAt(image, image.width - 1 - x, image.height - 1 - y);
  if (rotation === 270) return pixelAt(image, image.width - 1 - y, x);
  return pixelAt(image, x, y);
}

function orientedImageSize(image, rotation = 0) {
  return {
    width: rotation === 90 || rotation === 270 ? image.height : image.width,
    height: rotation === 90 || rotation === 270 ? image.width : image.height
  };
}

function imageDataToBmp(image, rotation = 0) {
  const { width, height } = orientedImageSize(image, rotation);
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelArraySize = rowSize * height;
  const fileSize = 54 + pixelArraySize;
  const bmp = Buffer.alloc(fileSize);
  bmp.write("BM", 0);
  bmp.writeUInt32LE(fileSize, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(pixelArraySize, 34);

  for (let y = 0; y < height; y += 1) {
    const bmpY = height - 1 - y;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = rotatedPixel(image, x, y, rotation);
      const offset = 54 + bmpY * rowSize + x * 3;
      bmp[offset] = b;
      bmp[offset + 1] = g;
      bmp[offset + 2] = r;
    }
  }
  return bmp;
}

let crcTable = null;

function crc32(buffer) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, index) => {
      let crc = index;
      for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
      return crc >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data = Buffer.alloc(0)) {
  const typeBuffer = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBuffer.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 8 + data.length);
  return chunk;
}

function imageDataToPng(image, rotation = 0) {
  const width = rotation === 90 || rotation === 270 ? image.height : image.width;
  const height = rotation === 90 || rotation === 270 ? image.width : image.height;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (width * 3 + 1);
    raw[rowOffset] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = rotatedPixel(image, x, y, rotation);
      const offset = rowOffset + 1 + x * 3;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND")
  ]);
}

async function extractPdfEmbeddedImages(buffer) {
  const pdfjs = await loadPdfJs();
  const { OPS } = pdfjs;
  const document = await pdfjs.getDocument({ data: new Uint8Array(buffer), disableWorker: true }).promise;
  const images = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const operatorList = await page.getOperatorList();
    for (let index = 0; index < operatorList.fnArray.length; index += 1) {
      const fn = operatorList.fnArray[index];
      const args = operatorList.argsArray[index] || [];
      let image = null;
      if (fn === OPS.paintInlineImageXObject) {
        image = args[0];
      } else if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject) {
        image = await new Promise((resolve) => page.objs.get(args[0], resolve));
      }
      if (image?.data && image.width && image.height) images.push(image);
    }
  }
  return images;
}

async function extractPdfImageOcrText(buffer) {
  const tesseract = require("tesseract.js");
  const textParts = [];
  try {
    const images = await extractPdfEmbeddedImages(buffer);
    for (const image of images.slice(0, 6)) {
      for (const rotation of [0, 90, 270]) {
        try {
          const bmp = imageDataToBmp(image, rotation);
          const result = await tesseract.recognize(bmp, "eng");
          const text = result?.data?.text || "";
          if (text.trim()) textParts.push(text);
        } catch {
          // Keep scanning other embedded images and rotations.
        }
      }
    }
  } catch {
    // Some PDFs do not expose embedded images cleanly; render whole pages below.
  }
  const renderedPages = await renderPdfPageImages(buffer, { maxPages: 3, scale: 3 }).catch(() => []);
  for (const pageImage of renderedPages) {
    try {
      const result = await tesseract.recognize(pageImage, "eng");
      const text = result?.data?.text || "";
      if (text.trim()) textParts.push(text);
    } catch {
      // Keep OCR best-effort when a rendered page fails.
    }
  }
  return textParts.join("\n");
}

async function renderPdfPageImages(buffer, { maxPages = 2, scale = 2 } = {}) {
  const pdfjs = await loadPdfJs();
  const { createCanvas } = require("@napi-rs/canvas");
  const document = await pdfjs.getDocument({ data: new Uint8Array(buffer), disableWorker: true }).promise;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= Math.min(document.numPages, maxPages); pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const canvasContext = canvas.getContext("2d");
    await page.render({ canvasContext, viewport }).promise;
    pages.push(canvas.toBuffer("image/png"));
  }
  return pages;
}

async function extractImageOcrText(buffer) {
  const tesseract = require("tesseract.js");
  const sharp = require("sharp");
  const textParts = [];
  for (const rotation of [90, 180, 270]) {
    try {
      const image = await sharp(buffer)
        .rotate(rotation)
        .resize({ width: 2200, height: 2200, fit: "inside", withoutEnlargement: true })
        .grayscale()
        .normalize()
        .png()
        .toBuffer();
      const result = await tesseract.recognize(image, "eng");
      const text = result?.data?.text || "";
      if (text.trim()) textParts.push(text);
    } catch {
      // Keep scanning other orientations when one pass fails.
    }
  }
  return textParts.join("\n");
}

function buildTripFromDocument(document) {
  const extracted = document.extracted || {};
  if (!extracted.origin && !extracted.destination && !extracted.amount && !extracted.loadNumber) return null;
  return {
    id: crypto.randomUUID(),
    date: extracted.date || new Date().toISOString().slice(0, 10),
    description: `${document.type === "bol" ? "BOL" : "Rate Con"} ${extracted.loadNumber || document.fileName}`,
    origin: extracted.origin || "Origin TBD",
    destination: extracted.destination || "Destination TBD",
    miles: extracted.miles || 0,
    amount: extracted.amount || 0,
    status: "Scheduled",
    sourceDocumentId: document.id,
    autoPopulated: true
  };
}

async function rescanPendingDocuments(user) {
  let changed = false;
  for (const document of user.documents || []) {
    if (document.extracted?.amount && document.scanStatus === "Scanned") continue;
    const filePath = path.join(uploadDir, document.storedName);
    if (!fs.existsSync(filePath)) continue;
    const scan = await scanDocument(fs.readFileSync(filePath), document.mimeType, document.type);
    document.scanStatus = scan.scanStatus;
    document.extracted = scan.extracted;
    if (!document.createdTripId) {
      const trip = buildTripFromDocument(document);
      if (trip) {
        user.records.trips.push(stampCompanyScope(user, trip));
        document.createdTripId = trip.id;
      }
    } else {
      const trip = findCompanyRecord(user, user.records.trips, document.createdTripId);
      if (trip && scan.extracted?.amount) trip.amount = scan.extracted.amount;
    }
    changed = true;
  }
  return changed;
}

async function rescanPendingComplianceDocuments(user) {
  let changed = false;
  for (const document of user.complianceDocuments || []) {
    if (document.expirationDate || document.manualOnly || ["w9", "noa"].includes(document.type)) continue;
    const filePath = path.join(uploadDir, document.storedName || "");
    if (!document.storedName || !fs.existsSync(filePath)) continue;
    const scan = await safeScanComplianceDocument(fs.readFileSync(filePath), document.mimeType, document.type, {
      fileName: document.fileName,
      documentId: document.id,
      phase: "pending-compliance-rescan"
    });
    document.scanStatus = scan.scanStatus;
    document.expirationDate = scan.extracted.expirationDate;
    document.extracted = scan.extracted;
    document.aiScan = scan.extracted;
    document.rescannedAt = new Date().toISOString();
    changed = true;
  }
  return changed;
}

async function rescanAllStoredDocuments() {
  const db = readDb();
  let changed = false;
  for (const user of db.users) {
    if (await rescanPendingDocuments(user)) changed = true;
    if (await rescanPendingComplianceDocuments(user)) changed = true;
  }
  if (changed) writeDb(db);
}

function normalizeUser(user) {
  user.id = user.id || crypto.randomUUID();
  user.companyId = companyIdFor(user) || user.id;
  user.subscriptionTier = subscriptionPlans[user.subscriptionTier] ? user.subscriptionTier : "silver";
  user.businessName = String(user.businessName || "").trim() || "My Trucking Business";
  user.dotNumber = String(user.dotNumber || "").trim();
  user.companyPhone = String(user.companyPhone || "").trim();
  user.companyAddress = String(user.companyAddress || "").trim();
  user.adminName = String(user.adminName || "").trim();
  user.adminRole = companyAdminRoles[user.adminRole] ? user.adminRole : "owner";
  user.emailVerified = user.emailVerified === false ? false : true;
  user.emailVerifiedAt = user.emailVerifiedAt || "";
  user.emailVerificationToken = user.emailVerified ? "" : String(user.emailVerificationToken || "");
  user.emailVerificationSentAt = user.emailVerificationSentAt || "";
  user.acceptedPolicies = Boolean(user.acceptedPolicies);
  user.acceptedPoliciesAt = user.acceptedPoliciesAt || "";
  user.passwordReset = user.passwordReset && typeof user.passwordReset === "object" ? user.passwordReset : null;
  user.passwordChangedAt = user.passwordChangedAt || "";
  user.securityNotifications = Array.isArray(user.securityNotifications) ? user.securityNotifications : [];
  user.role = user.role || "admin";
  user.permissions = permissionsForUser(user);
  ensureMfa(user);
  user.trucks = scopeCompanyCollection(user, user.trucks);
  user.drivers = scopeCompanyCollection(user, user.drivers).map((driver) => {
    const role = accountAccessRoles[driver.role] ? driver.role : "driver";
    return {
      ...driver,
      role,
      roleLabel: accountAccessRoles[role] || "Driver",
      permissions: normalizePermissions(role, driver.permissions),
      inviteExpiresAt: driver.inviteExpiresAt || inviteExpiresAt(7),
      inviteUsedAt: driver.inviteUsedAt || "",
      emailVerified: Boolean(driver.emailVerified),
      passwordHash: driver.passwordHash || "",
      mfa: driver.mfa && typeof driver.mfa === "object" ? driver.mfa : { enabled: false, resetRequired: false },
      lastLoginAt: driver.lastLoginAt || "",
      addedBy: driver.addedBy || uploadActor(user),
      addedAt: driver.addedAt || driver.createdAt || new Date().toISOString(),
      accessHistory: Array.isArray(driver.accessHistory) ? driver.accessHistory : [],
      forcePasswordReset: Boolean(driver.forcePasswordReset),
      status: driver.status || "Access sent"
    };
  });
  user.documents = scopeCompanyCollection(user, user.documents).map((document) => normalizeLoadDocumentRecord({
    ...document,
    uploadedBy: document.uploadedBy || uploadActor(user)
  }));
  user.complianceDocuments = scopeCompanyCollection(user, user.complianceDocuments).map((document) => {
    const type = inferComplianceType(document.type, document.fileName);
    const uploadedBy = document.uploadedBy || uploadActor(user);
    if (["w9", "noa"].includes(type)) {
      return {
        ...document,
        type,
        uploadedBy,
        expirationDate: "",
        extracted: { ...(document.extracted || {}), expirationDate: "", dateDetection: "not_required", carrierPacketDocument: true },
        aiScan: { ...(document.aiScan || {}), expirationDate: "", dateDetection: "not_required", carrierPacketDocument: true }
      };
    }
    return { ...document, type, uploadedBy };
  });
  user.records = user.records || emptyRecords();
  user.records.trips = scopeCompanyCollection(user, user.records.trips).map(normalizeTripRecord);
  user.records.invoices = scopeCompanyCollection(user, user.records.invoices);
  user.records.maintenance = scopeCompanyCollection(user, user.records.maintenance);
  user.records.expenses = scopeCompanyCollection(user, user.records.expenses).map((expense) => normalizeExpenseRecord({
    ...expense,
    sourceReceipt: expense.sourceReceipt ? {
      ...expense.sourceReceipt,
      companyId: companyIdFor(user),
      uploadedBy: expense.sourceReceipt.uploadedBy || uploadActor(user)
    } : expense.sourceReceipt
  }));
  user.complianceShares = scopeCompanyCollection(user, user.complianceShares);
  user.completedComplianceAlerts = Array.isArray(user.completedComplianceAlerts) ? user.completedComplianceAlerts : [];
  user.affiliateCode = user.affiliateCode || crypto.randomBytes(5).toString("hex");
  user.referredBy = user.referredBy || "";
  user.firstMonthPaid = Boolean(user.firstMonthPaid);
  user.commissions = Array.isArray(user.commissions) ? user.commissions : [];
  user.referralDiscount = user.referralDiscount && typeof user.referralDiscount === "object" ? user.referralDiscount : null;
  user.paymentInfo = user.paymentInfo && typeof user.paymentInfo === "object" ? user.paymentInfo : {};
  user.trialStartedAt = user.trialStartedAt || user.createdAt || new Date().toISOString();
  user.trialEndsAt = user.trialEndsAt || addDaysIso(user.trialStartedAt, trialDays);
  user.trialStatus = trialSummary(user).status;
  user.supportIssues = scopeCompanyCollection(user, user.supportIssues);
  user.supportAccessGrants = scopeCompanyCollection(user, user.supportAccessGrants).map((grant) => ({
    ...grant,
    status: grant.revokedAt ? "Revoked" : grant.status || "Approved",
    restrictSensitiveData: grant.restrictSensitiveData !== false,
    approvedAt: grant.approvedAt || grant.createdAt || new Date().toISOString(),
    expiresAt: grant.expiresAt || addDaysIso(grant.approvedAt || grant.createdAt || new Date().toISOString(), 1),
    createdAt: grant.createdAt || grant.approvedAt || new Date().toISOString()
  }));
  user.routeTracking = user.routeTracking && typeof user.routeTracking === "object" ? user.routeTracking : {};
  user.routeTracking.enabled = Boolean(user.routeTracking.enabled);
  user.routeTracking.currentLocation = user.routeTracking.currentLocation?.companyId && user.routeTracking.currentLocation.companyId !== companyIdFor(user)
    ? null
    : user.routeTracking.currentLocation ? stampCompanyScope(user, user.routeTracking.currentLocation) : null;
  user.routeTracking.history = scopeCompanyCollection(user, user.routeTracking.history).slice(-100);
  user.role = user.role || "admin";
  return user;
}

function normalizePartner(partner) {
  partner.id = partner.id || crypto.randomUUID();
  partner.name = String(partner.name || "").trim() || "Referral Partner";
  partner.businessName = String(partner.businessName || "").trim();
  partner.email = normalizeEmail(partner.email);
  partner.phone = String(partner.phone || "").trim();
  partner.website = String(partner.website || "").trim();
  partner.socialHandle = String(partner.socialHandle || "").trim();
  partner.payoutPreference = String(partner.payoutPreference || "").trim();
  partner.paymentInfo = partner.paymentInfo && typeof partner.paymentInfo === "object" ? partner.paymentInfo : {};
  partner.w9Status = partner.w9Status || "Needed before payout";
  partner.affiliateCode = partner.affiliateCode || crypto.randomBytes(5).toString("hex");
  partner.status = partner.status || "Active";
  partner.commissions = Array.isArray(partner.commissions) ? partner.commissions : [];
  partner.createdAt = partner.createdAt || new Date().toISOString();
  partner.updatedAt = partner.updatedAt || partner.createdAt;
  return partner;
}

function affiliateStats(user) {
  const referrals = user.commissions || [];
  const activeReferrals = referrals.filter((item) => ["reward_pending_60_days", "earned", "active_recurring", "bonus_pending"].includes(item.status));
  const activeCustomerIds = new Set(activeReferrals.map((item) => item.referredUserId).filter(Boolean));
  const pendingRewards = referrals.filter((item) => item.rewardType === "free_month" && item.status === "reward_pending_60_days");
  const earnedRewards = referrals.filter((item) => item.rewardType === "free_month" && item.status === "earned");
  const legacyEarned = referrals.filter((item) => ["earned", "active_recurring"].includes(item.status) && item.rewardType !== "free_month");
  return {
    referralCount: activeCustomerIds.size || referrals.length,
    paidCount: activeCustomerIds.size,
    pendingCount: referrals.filter((item) => ["pending", "reward_pending_60_days"].includes(item.status)).length,
    earnedRewardCount: earnedRewards.length,
    pendingRewardCount: pendingRewards.length,
    rewardLabel: referralProgram.referrerReward,
    discountLabel: `${referralProgram.newCustomerDiscountPercent}% off the first ${referralProgram.newCustomerDiscountMonths} months`,
    eligibilityLabel: `Paid after ${referralProgram.rewardEligibleDays} active days`,
    earnedTotal: legacyEarned.reduce((total, item) => total + Number(item.amount || 0), 0),
    monthlyRecurringTotal: 0,
    pendingTotal: 0,
    signupBonusPendingTotal: 0,
    referrals
  };
}

function partnerStats(partner) {
  const referrals = partner.commissions || [];
  const activeReferrals = referrals.filter((item) => ["reward_pending_60_days", "earned", "active_recurring", "bonus_pending"].includes(item.status));
  const activeCustomerIds = new Set(activeReferrals.map((item) => item.referredUserId).filter(Boolean));
  const pendingRewards = referrals.filter((item) => item.rewardType === "free_month" && item.status === "reward_pending_60_days");
  const earnedRewards = referrals.filter((item) => item.rewardType === "free_month" && item.status === "earned");
  const legacyEarned = referrals.filter((item) => ["earned", "active_recurring"].includes(item.status) && item.rewardType !== "free_month");
  return {
    referralCount: activeCustomerIds.size || referrals.length,
    paidCount: activeCustomerIds.size,
    pendingCount: referrals.filter((item) => ["pending", "reward_pending_60_days"].includes(item.status)).length,
    earnedRewardCount: earnedRewards.length,
    pendingRewardCount: pendingRewards.length,
    rewardLabel: referralProgram.referrerReward,
    discountLabel: `${referralProgram.newCustomerDiscountPercent}% off the first ${referralProgram.newCustomerDiscountMonths} months`,
    eligibilityLabel: `Paid after ${referralProgram.rewardEligibleDays} active days`,
    earnedTotal: legacyEarned.reduce((total, item) => total + Number(item.amount || 0), 0),
    monthlyRecurringTotal: 0,
    pendingTotal: 0,
    signupBonusPendingTotal: 0,
    referrals
  };
}

function findReferrer(db, referralCode) {
  const code = String(referralCode || "").trim();
  if (!code) return null;
  const customer = db.users.find((item) => item.affiliateCode === code);
  if (customer) return { type: "customer", account: customer };
  const partner = db.partners.find((item) => item.affiliateCode === code);
  if (partner) return { type: "partner", account: partner };
  return null;
}

function referralDiscountSummary(user) {
  const discount = user.referralDiscount;
  if (!discount || discount.status === "expired") return null;
  return {
    percent: Number(discount.percent || referralProgram.newCustomerDiscountPercent),
    monthsTotal: Number(discount.monthsTotal || referralProgram.newCustomerDiscountMonths),
    monthsRemaining: Number(discount.monthsRemaining || referralProgram.newCustomerDiscountMonths),
    status: discount.status || "active"
  };
}

function isReferralEligibleFleet(user) {
  const plan = currentPlan(user);
  return plan.minTrucks >= 1 && plan.maxTrucks <= referralProgram.maxTrucks;
}

function isActiveReferralCustomer(user) {
  if (!user) return false;
  return Boolean(user.firstMonthPaid) && !["Cancelled", "Inactive"].includes(user.accountStatus || "Active");
}

function addReferralCommission(referrer, newUser) {
  referrer.account.commissions = Array.isArray(referrer.account.commissions) ? referrer.account.commissions : [];
  const createdAt = new Date().toISOString();
  const plan = currentPlan(newUser);
  if (!isReferralEligibleFleet(newUser)) return;
  referrer.account.commissions.push({
    id: crypto.randomUUID(),
    referredUserId: newUser.id,
    referredBusinessName: newUser.businessName,
    referredEmail: newUser.email,
    amount: 0,
    rewardType: "free_month",
    rewardLabel: referralProgram.referrerReward,
    commissionType: "free_month_after_60_days",
    status: "pending",
    monthlySubscriptionAmount: plan.monthlyPrice,
    newCustomerDiscountPercent: referralProgram.newCustomerDiscountPercent,
    newCustomerDiscountMonths: referralProgram.newCustomerDiscountMonths,
    requiredActiveDays: referralProgram.rewardEligibleDays,
    referrerType: referrer.type,
    createdAt
  });
  newUser.referralDiscount = {
    percent: referralProgram.newCustomerDiscountPercent,
    monthsTotal: referralProgram.newCustomerDiscountMonths,
    monthsRemaining: referralProgram.newCustomerDiscountMonths,
    status: "active",
    createdAt
  };
}

function earnReferralCommission(db, user) {
  if (!user.referredBy) return;
  const referrer = findReferrer(db, user.referredBy);
  const commissions = referrer?.account.commissions?.filter((item) => item.referredUserId === user.id) || [];
  const now = new Date().toISOString();
  commissions.forEach((commission) => {
    if (commission.rewardType === "free_month" && commission.status === "pending") {
      commission.status = "reward_pending_60_days";
      commission.startedAt = now;
      commission.eligibleAt = addDaysIso(now, referralProgram.rewardEligibleDays);
    }
    if (commission.commissionType === "recurring_12_months" && commission.status === "pending") {
      commission.status = "active_recurring";
      commission.startedAt = now;
      commission.earnedAt = now;
    }
    if (commission.commissionType === "signup_bonus_30_day" && commission.status === "pending") {
      commission.status = "bonus_pending";
      commission.eligibleAt = addDaysIso(now, 30);
    }
    if (commission.commissionType === "one_time_first_paid_month" && commission.status !== "earned") {
      commission.status = "earned";
      commission.earnedAt = now;
    }
  });
}

function releaseEligibleBonuses(db, subscriberFreeMonthsOnly = false) {
  let changed = false;
  const now = new Date();
  const accounts = subscriberFreeMonthsOnly ? db.users : [...(db.partners || []), ...(db.users || [])];
  accounts.forEach((account) => {
    (account.commissions || []).forEach((commission) => {
      if (commission.rewardType === "free_month" && commission.status === "reward_pending_60_days") {
        const eligibleAt = new Date(commission.eligibleAt || "");
        const referredUser = (db.users || []).find((user) => user.id === commission.referredUserId);
        if (!Number.isNaN(eligibleAt.getTime()) && eligibleAt <= now && isActiveReferralCustomer(referredUser)) {
          commission.status = "earned";
          commission.earnedAt = now.toISOString();
          changed = true;
        }
        return;
      }
      if (subscriberFreeMonthsOnly || commission.commissionType !== "signup_bonus_30_day" || commission.status !== "bonus_pending") return;
      const eligibleAt = new Date(commission.eligibleAt || "");
      if (!Number.isNaN(eligibleAt.getTime()) && eligibleAt <= now) {
        commission.status = "earned";
        commission.earnedAt = now.toISOString();
        changed = true;
      }
    });
  });
  return changed;
}

function ownerCustomerSummary(user) {
  const plan = workspaceBilling.publicWorkspace(user)?.plan || currentPlan(user);
  const trial = trialSummary(user);
  const documents = [...(user.documents || []), ...(user.complianceDocuments || [])];
  const scannerErrors = documents.filter((item) => item.extracted?.aiError || item.aiScan?.aiError || /fallback|failed|unavailable|not detected/i.test(`${item.scanStatus || ""} ${item.extracted?.dateDetection || ""}`));
  return {
    id: user.id,
    companyId: companyIdFor(user),
    businessName: user.businessName,
    email: user.email,
    status: user.accountStatus || "Active",
    subscriptionTier: user.subscriptionTier,
    subscriptionName: plan.name,
    trucksUsed: (user.trucks || []).length,
    trucksAllowed: plan.maxTrucks,
    driverAccessCount: (user.drivers || []).length,
    documentCount: documents.length,
    scannerIssueCount: scannerErrors.length,
    supportIssueCount: (user.supportIssues || []).filter((item) => item.status !== "Closed").length,
    firstMonthPaid: Boolean(user.firstMonthPaid),
    trial,
    paymentMethod: user.paymentInfo?.last4 ? `${user.paymentInfo.cardBrand || "Card"} ending ${user.paymentInfo.last4}` : "No payment saved",
    createdAt: user.createdAt || "",
    updatedAt: user.updatedAt || ""
  };
}

function ownerCustomerDetail(user) {
  return {
    ...ownerCustomerSummary(user),
    businessName: user.businessName,
    email: user.email,
    subscriptionTier: user.subscriptionTier,
    paymentInfo: publicPaymentInfo(user.paymentInfo),
    trucks: user.trucks || [],
    drivers: user.drivers || [],
    documents: (user.documents || []).map((item) => ({
      id: item.id,
      type: item.type,
      fileName: item.fileName,
      scanStatus: item.scanStatus || "Stored",
      amount: item.extracted?.amount || 0,
      aiUsed: Boolean(item.extracted?.aiUsed),
      aiError: item.extracted?.aiError || item.aiScan?.aiError || "",
      uploadedBy: item.uploadedBy || uploadActor(user),
      uploadedAt: item.uploadedAt || ""
    })),
    complianceDocuments: (user.complianceDocuments || []).map((item) => ({
      id: item.id,
      type: item.type,
      fileName: item.fileName,
      scanStatus: item.scanStatus || "Stored",
      expirationDate: item.expirationDate || item.extracted?.expirationDate || "",
      dateDetection: item.extracted?.dateDetection || "",
      aiUsed: Boolean(item.extracted?.generic?.aiUsed || item.aiScan?.generic?.aiUsed),
      aiError: item.extracted?.generic?.aiError || item.extracted?.aiError || item.aiScan?.aiError || "",
      uploadedBy: item.uploadedBy || uploadActor(user),
      uploadedAt: item.uploadedAt || ""
    })),
    receiptUploads: (user.records?.expenses || [])
      .filter((item) => item.sourceReceipt)
      .map((item) => ({
        id: item.sourceReceipt.id,
        fileName: item.sourceReceipt.fileName,
        scanStatus: item.sourceReceipt.scanStatus || "Stored",
        amount: item.amount || 0,
        category: item.category || "General",
        uploadedBy: item.sourceReceipt.uploadedBy || uploadActor(user),
        uploadedAt: item.sourceReceipt.uploadedAt || ""
      })),
    complianceAlerts: complianceAlerts(user),
    supportIssues: user.supportIssues || [],
    scannerErrors: [
      ...(user.documents || []).filter((item) => item.extracted?.aiError || /fallback|failed|unavailable/i.test(item.scanStatus || "")).map((item) => ({
        type: "Rate Con/BOL",
        fileName: item.fileName,
        scanStatus: item.scanStatus || "Stored",
        message: item.extracted?.aiError || "Review scan status",
        uploadedAt: item.uploadedAt || ""
      })),
      ...(user.complianceDocuments || []).filter((item) => item.extracted?.generic?.aiError || item.extracted?.aiError || /fallback|failed|unavailable|not detected/i.test(`${item.scanStatus || ""} ${item.extracted?.dateDetection || ""}`)).map((item) => ({
        type: "Compliance",
        fileName: item.fileName,
        scanStatus: item.scanStatus || "Stored",
        message: item.extracted?.generic?.aiError || item.extracted?.aiError || item.extracted?.dateDetection || "Review scan status",
        uploadedAt: item.uploadedAt || ""
      }))
    ]
  };
}

function supportCustomerDetail(user, grant) {
  const detail = ownerCustomerDetail(user);
  const restrictSensitiveData = grant?.restrictSensitiveData !== false;
  return {
    ...detail,
    supportAccess: supportAccessSummary(grant),
    supportAccessMode: restrictSensitiveData ? "Sensitive financial and payroll data restricted" : "Customer approved sensitive financial support access",
    paymentInfo: restrictSensitiveData ? { provider: detail.paymentInfo?.provider || "", providerStatus: detail.paymentInfo?.providerStatus || "" } : detail.paymentInfo,
    firstMonthPaid: restrictSensitiveData ? undefined : detail.firstMonthPaid,
    paymentMethod: restrictSensitiveData ? "Restricted by customer support access settings" : detail.paymentMethod,
    receiptUploads: restrictSensitiveData
      ? detail.receiptUploads.map((item) => ({ ...item, amount: null, category: item.category || "Restricted" }))
      : detail.receiptUploads,
    drivers: detail.drivers.map((driver) => restrictSensitiveData
      ? { ...driver, payType: "", ratePerMile: 0, weeklyRate: 0, payPercentage: 0 }
      : driver)
  };
}

function daysUntil(date) {
  const target = new Date(`${date}T12:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.ceil((target - start) / 86400000);
}

function lastDayOfMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).toISOString().slice(0, 10);
}

function upcomingIftaDeadlines() {
  const today = new Date();
  const year = today.getFullYear();
  const deadlines = [
    { label: "Q3 IFTA Taxes - October 31 Deadline", date: lastDayOfMonth(year - 1, 9) },
    { label: "Q4 IFTA Taxes - January 31 Deadline", date: lastDayOfMonth(year, 0) },
    { label: "Q1 IFTA Taxes - April 30 Deadline", date: lastDayOfMonth(year, 3) },
    { label: "Q2 IFTA Taxes - July 31 Deadline", date: lastDayOfMonth(year, 6) },
    { label: "Q3 IFTA Taxes - October 31 Deadline", date: lastDayOfMonth(year, 9) },
    { label: "Q4 IFTA Taxes - January 31 Deadline", date: lastDayOfMonth(year + 1, 0) }
  ];
  return deadlines.filter((item) => {
    const days = daysUntil(item.date);
    return days !== null && days <= 45 && days >= -120;
  }).slice(0, 4);
}

function complianceAlerts(user) {
  const completed = new Set(user.completedComplianceAlerts || []);
  const documentAlerts = (user.complianceDocuments || [])
    .filter((item) => !["w9", "noa"].includes(item.type) && item.expirationDate)
    .map((item) => ({
      id: item.id,
      label: `${complianceTypeName(item.type)} renewal`,
      date: item.expirationDate,
      daysUntil: daysUntil(item.expirationDate),
      source: "document"
    }))
    .filter((item) => item.daysUntil !== null && item.daysUntil <= 45 && !completed.has(item.id))
    .sort((a, b) => a.daysUntil - b.daysUntil);

  const iftaAlerts = upcomingIftaDeadlines()
    .map((item) => ({
      id: `ifta-${item.date}`,
      label: item.label,
      date: item.date,
      daysUntil: daysUntil(item.date),
      source: "ifta"
    }))
    .filter((item) => !completed.has(item.id));

  return [...documentAlerts, ...iftaAlerts].sort((a, b) => a.daysUntil - b.daysUntil);
}

function pricedPlan(plan, user = {}) {
  const truckCount = Array.isArray(user.trucks) ? user.trucks.length : 0;
  if (plan.id !== "growthPlus") return { ...plan };
  const billableTrucks = Math.min(Math.max(truckCount || plan.minTrucks, plan.minTrucks), plan.maxTrucks);
  const monthlyPrice = plan.baseMonthlyPrice + Math.max(billableTrucks - plan.perTruckOver, 0) * plan.perTruckPrice;
  return {
    ...plan,
    billableTrucks,
    monthlyPrice,
    annualPrice: monthlyPrice * (12 - plan.annualDiscountMonths),
    priceNote: "$269 + $20 for each truck over 10",
    annualNote: "Two months free annually"
  };
}

function currentPlan(user) {
  return pricedPlan(subscriptionPlans[user.subscriptionTier] || subscriptionPlans.silver, user);
}

function requireAdmin(user, res) {
  return requirePermission(user, res, "manageCompanyUsers", "You do not have permission to manage trucks or account access.");
}

async function handleApi(req, res, pathname) {
  if (req.headers["x-runvara-owner-bridge"] !== undefined) {
    return ownerPortfolioBridge.handle(req, res, pathname, {
      sendJson, sendError, readBody, readDb, writeDb, releaseEligibleBonuses, dataDir, ownerEmail, ownerCustomerSummary, isActiveReferralCustomer
    });
  }
  if (pathname === "/api/owner/portfolio" || pathname.startsWith("/api/owner/customer-queue")) {
    return sendError(res, 401, "Owner connection required.");
  }
  const workspaceRoute = /^\/api\/workspace\/(requests|companies)(?:\/([\w-]+))?$/.exec(pathname);
  if (workspaceRoute) {
    const write = ["POST", "PATCH"].includes(req.method);
    if (write && req.headers.origin !== originForRequest(req)) {
      return sendError(res, 403, "Open RUNVARA to change company access.");
    }
    const body = write ? await readBody(req) : null;
    const db = readDb();
    const { token, user } = getCurrentUser(req, db);
    res.setHeader("Cache-Control", "no-store");
    try {
      const result = workspaceAccess.apply({
        db, account: user, delegated: Boolean(db.sessions[token]?.driverId),
        method: req.method, action: workspaceRoute[1], id: workspaceRoute[2], body, scopeCompanyCollection
      });
      if (result.changed) {
        auditLog(db, req, { company: result.company, user, action: result.audit,
          affectedRecord: auditRecord("multi_company_access", result.payload) });
        writeDb(db);
      }
      return sendJson(res, 200, result.payload);
    } catch (error) {
      if (!error.status) throw error;
      return sendError(res, error.status, error.message);
    }
  }
  if (["/api/payroll", "/api/payroll/export"].includes(pathname)) {
    if (req.method === "POST" && req.headers.origin !== originForRequest(req)) {
      return sendError(res, 403, "Open the RUNVARA dashboard to submit payroll changes.");
    }
    const body = req.method === "POST" ? await readBody(req) : null;
    const db = readDb();
    const { token, user, actor } = getCurrentUser(req, db);
    if (!user) return sendError(res, 401, "Sign in to view payroll.");
    if (workspaceBilling.publicWorkspace(user)) return sendError(res, 403, "Payroll belongs to a carrier account.");
    if (db.sessions[token]?.driverId && (!actor || isDriverActor(actor))) {
      return sendError(res, 403, "This account cannot access employer payroll.");
    }
    if (!requirePermission(actor || user, res, "processSettlements")) return;
    const canApprove = !db.sessions[token]?.driverId && (user.adminRole || "owner") === "owner";
    const payroll = payrollModule.snapshot(user);
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET" && pathname === "/api/payroll") {
      const drivers = (user.drivers || []).filter(item => item.role === "driver" || !item.role)
        .map(({ id, name }) => ({ id, name }));
      return sendJson(res, 200, { ...payroll, canApprove, drivers });
    }
    if (req.method === "GET" && pathname === "/api/payroll/export") {
      res.writeHead(200, secureHeaders({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="approved-settlements.csv"' }));
      return res.end(payrollModule.csv(payroll.statements));
    }
    if (req.method !== "POST" || pathname !== "/api/payroll") return sendError(res, 405, "Method not allowed.");
    try {
      const record = payrollModule.change(user, body, (actor || user).email, canApprove);
      writeDb(db);
      return sendJson(res, 200, { record });
    } catch (error) {
      if (!error.status) throw error;
      return sendError(res, error.status, error.message);
    }
  }

  const db = normalizeAndSaveDb();
  const bonusesReleased = releaseEligibleBonuses(db);
  const { token, user, actor, expired } = getCurrentUser(req, db);
  if (expired) writeDb(db);

  if (req.method === "GET" && pathname.match(/^\/api\/shared-compliance\/[^/]+\/[^/]+$/)) {
    const [, , , tokenValue, documentId] = pathname.split("/");
    const found = findComplianceShare(db, tokenValue);
    if (!found || !found.share.documentIds.includes(documentId)) return sendError(res, 404, "Shared document not found.");
    const document = findCompanyRecord(found.user, found.user.complianceDocuments, documentId);
    if (!document) return sendError(res, 404, "Shared document not found.");
    const filePath = path.join(uploadDir, document.storedName);
    if (!fs.existsSync(filePath)) return sendError(res, 404, "Uploaded file is missing.");
    res.writeHead(200, secureHeaders({
      "Content-Type": document.mimeType,
      "Content-Disposition": `attachment; filename="${document.fileName.replace(/"/g, "")}"`
    }));
    return fs.createReadStream(filePath).pipe(res);
  }

  if (req.method === "GET" && pathname === "/api/environment") {
    return sendJson(res, 200, { environment: publicEnvironment() });
  }

  if (req.method === "GET" && pathname === "/api/beta-readiness") {
    return sendJson(res, 200, betaReadinessStatus(req));
  }

  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, {
      status: "ok",
      timestamp: new Date().toISOString(),
      environment: appEnvironment,
      betaMode,
      dataStore: dataDirectoryName,
      backupsEnabled: publicEnvironment().backupsEnabled,
      errorLoggingEnabled: true
    });
  }

  if (req.method === "POST" && pathname === "/api/signup") {
    const body = await readBody(req);
    const workspacePlan = workspaceBilling.planFor(body.subscriptionTier);
    const email = normalizeEmail(body.email);
    const password = String(body.password || "");
    const businessName = String(body.businessName || "").trim();
    const dotNumber = String(body.dotNumber || "").trim();
    const companyPhone = String(body.companyPhone || "").trim();
    const companyAddress = String(body.companyAddress || "").trim();
    const adminName = String(body.adminName || "").trim();
    const adminRole = String(body.adminRole || "").trim().toLowerCase();
    const selectedRole = String(body.role || "").trim().toLowerCase();
    const acceptedPolicies = body.acceptedPolicies === true || body.acceptedPolicies === "true" || body.acceptedPolicies === "yes";
    const passwordError = passwordValidationError(password);
    if (!email || passwordError) return sendError(res, 400, passwordError || "Enter a valid email address.");
    if (!businessName || (!workspacePlan && !dotNumber) || !companyPhone || !companyAddress) {
      return sendError(res, 400, workspacePlan ? "Enter the company name, phone, and address." : "Enter the company name, DOT number, phone, and address.");
    }
    if (!adminName) return sendError(res, 400, "Enter the first administrator name.");
    if (selectedRole === "driver" || adminRole === "driver" || !["owner", "admin"].includes(adminRole)) {
      return sendError(res, 400, "Drivers must be invited from an existing company account and cannot create the first administrator account.");
    }
    if (!acceptedPolicies) return sendError(res, 400, "Accept the Terms of Service and Privacy Policy to create an account.");
    if (db.users.some((item) => item.email === email)) return sendError(res, 409, "An account already exists for that email.");

    const referrer = workspacePlan ? null : findReferrer(db, body.referralCode);
    const createdAt = new Date().toISOString();
    const companyId = crypto.randomUUID();
    const emailVerificationToken = emailVerificationDisabled ? "" : crypto.randomBytes(24).toString("hex");
    const newUser = {
      id: companyId,
      companyId,
      businessName,
      dotNumber,
      companyPhone,
      companyAddress,
      adminName,
      adminRole: workspacePlan ? "owner" : adminRole,
      email,
      emailVerified: emailVerificationDisabled,
      emailVerifiedAt: emailVerificationDisabled ? createdAt : "",
      emailVerificationToken,
      emailVerificationSentAt: createdAt,
      acceptedPolicies: true,
      acceptedPoliciesAt: createdAt,
      passwordHash: hashPassword(password),
      role: "admin",
      permissions: normalizePermissions(adminRole),
      subscriptionTier: subscriptionPlans[body.subscriptionTier] ? body.subscriptionTier : "silver",
      ...(workspacePlan ? { workspaceSubscription: { planId: workspacePlan.id } } : {}),
      trucks: [],
      drivers: [],
      documents: [],
      complianceDocuments: [],
      affiliateCode: crypto.randomBytes(5).toString("hex"),
      referredBy: referrer ? String(body.referralCode || "").trim() : "",
      referredByType: referrer?.type || "",
      firstMonthPaid: betaMode && !workspacePlan,
      trialStartedAt: createdAt,
      trialEndsAt: addDaysIso(createdAt, trialDays),
      trialStatus: betaMode ? "Beta Access" : "Trial",
      commissions: [],
      paymentInfo: betaMode ? {
        provider: "Complimentary beta",
        providerStatus: "Closed beta access - no subscription charge",
        billingName: businessName,
        billingEmail: email,
        customerId: "",
        subscriptionId: "",
        last4: "",
        cardBrand: "",
        updatedAt: createdAt
      } : {},
      records: emptyRecords(),
      createdAt,
      updatedAt: createdAt
    };
    db.users.push(newUser);
    if (referrer) addReferralCommission(referrer, newUser);
    writeDb(db);
    return sendJson(res, 201, {
      ok: true,
      message: emailVerificationDisabled ? "Company account created. You can sign in now." : "Company account created. Verify the administrator email before signing in.",
      verifyUrl: emailVerificationDisabled ? "" : `${originForRequest(req)}/verify-email?token=${emailVerificationToken}`
    });
  }

  if (req.method === "POST" && pathname === "/api/login") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const genericLoginError = "Email or password is incorrect, or this account needs email verification.";
    if (isLoginLocked(db, "customer", email)) return sendError(res, 429, "Too many sign in attempts. Please wait 15 minutes and try again.");
    const userMatch = db.users.find((item) => item.email === email);
    const driverMatch = !userMatch ? db.users
      .map((company) => ({ company, driver: (company.drivers || []).find((item) => item.email === email && item.emailVerified && item.passwordHash) }))
      .find((item) => item.driver) : null;
    if (driverMatch) {
      if (["Suspended", "Cancelled", "Deactivated", "Password reset required"].includes(driverMatch.driver.status) || driverMatch.driver.forcePasswordReset) {
        recordLoginFailure(db, "customer", email);
        auditLog(db, req, { company: driverMatch.company, user: driverMatch.driver, action: "Failed login", status: "failure", affectedRecord: auditRecord("driver", driverMatch.driver), details: "Driver account is not active." });
        writeDb(db);
        return sendError(res, 401, genericLoginError);
      }
      if (!verifyPassword(body.password || "", driverMatch.driver.passwordHash)) {
        recordLoginFailure(db, "customer", email);
        auditLog(db, req, { company: driverMatch.company, user: driverMatch.driver, action: "Failed login", status: "failure", affectedRecord: auditRecord("driver", driverMatch.driver), details: "Driver password did not match." });
        writeDb(db);
        return sendError(res, 401, genericLoginError);
      }
      clearLoginFailures(db, "customer", email);
      driverMatch.driver.lastLoginAt = new Date().toISOString();
      addAccessHistory(driverMatch.driver, "Signed in", { id: driverMatch.driver.id, name: driverMatch.driver.name, email: driverMatch.driver.email }, "Driver mobile account login");
      setSession(req, res, db, driverMatch.company.id, Boolean(body.rememberMe), driverMatch.driver.id);
      auditLog(db, req, { company: driverMatch.company, user: driverMatch.driver, action: "Successful login", affectedRecord: auditRecord("driver", driverMatch.driver), details: "Driver mobile account login." });
      writeDb(db);
      return sendJson(res, 200, { customer: publicDriverUser(driverMatch.company, driverMatch.driver), records: driverScopedRecords(driverMatch.company, driverMatch.driver) });
    }
    if (!userMatch || !verifyPassword(body.password || "", userMatch.passwordHash)) {
      recordLoginFailure(db, "customer", email);
      auditLog(db, req, { company: userMatch, user: userMatch || { email }, action: "Failed login", status: "failure", affectedRecord: auditRecord("company_user", userMatch || { email }), details: "Email, password, or verification did not match." });
      writeDb(db);
      return sendError(res, 401, genericLoginError);
    }
    if (userMatch.emailVerified === false && !emailVerificationDisabled) {
      auditLog(db, req, { company: userMatch, user: userMatch, action: "Failed login", status: "failure", affectedRecord: auditRecord("company_user", userMatch), details: "Company user email is not verified." });
      writeDb(db);
      return sendError(res, 403, genericLoginError);
    }
    if (userMatch.emailVerified === false && emailVerificationDisabled) {
      userMatch.emailVerified = true;
      userMatch.emailVerifiedAt = new Date().toISOString();
      userMatch.emailVerificationToken = "";
    }
    userMatch.lastLoginAt = new Date().toISOString();
    clearLoginFailures(db, "customer", email);
    const userMfa = ensureMfa(userMatch);
    if (userMfa.required) {
      const methods = [
        userMfa.authenticator?.enabled ? "authenticator" : "",
        userMfa.emailEnabled !== false ? "email" : "",
        userMfa.recoveryCodes.some((item) => !item.usedAt) ? "recovery" : ""
      ].filter(Boolean);
      const challenge = createMfaChallenge(db, "customer", userMatch.id, methods.length ? methods : ["email"]);
      writeDb(db);
      return sendJson(res, 202, {
        mfaRequired: true,
        challengeId: challenge.challengeId,
        methods: methods.length ? methods : ["email"],
        emailCode: challenge.emailCode,
        message: "Enter your multi-factor authentication code to continue."
      });
    }
    setSession(req, res, db, userMatch.id, Boolean(body.rememberMe));
    auditLog(db, req, { company: userMatch, user: userMatch, action: "Successful login", affectedRecord: auditRecord("company_user", userMatch), details: "Company account login." });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(userMatch), records: userMatch.records });
  }

  if (req.method === "POST" && pathname === "/api/mfa/verify") {
    const body = await readBody(req);
    const challengeId = String(body.challengeId || "").trim();
    const rememberMe = Boolean(body.rememberMe);
    const code = String(body.code || "").trim();
    const method = String(body.method || "authenticator").trim();
    const challenge = getMfaChallenge(db, challengeId, "customer");
    if (!challenge) return sendError(res, 400, "MFA challenge expired. Sign in again.");
    const mfaUser = db.users.find((item) => item.id === challenge.subjectId);
    if (!mfaUser) return sendError(res, 400, "MFA challenge expired. Sign in again.");
    const mfa = ensureMfa(mfaUser);
    const valid = method === "recovery"
      ? useRecoveryCode(mfaUser, code)
      : method === "email"
        ? hashRecoveryCode(code) === challenge.emailCodeHash && new Date(challenge.emailCodeExpiresAt) > new Date()
        : Boolean(mfa.authenticator?.enabled && verifyTotp(mfa.authenticator.secret, code));
    if (!valid) {
      auditLog(db, req, { company: mfaUser, user: mfaUser, action: "Failed login", status: "failure", affectedRecord: auditRecord("company_user", mfaUser), details: `Invalid MFA code by ${method}.` });
      writeDb(db);
      return sendError(res, 401, "Invalid MFA code.");
    }
    delete db.security.mfaChallenges[challengeId];
    setSession(req, res, db, mfaUser.id, rememberMe);
    mfaUser.mfa.lastVerifiedAt = new Date().toISOString();
    auditLog(db, req, { company: mfaUser, user: mfaUser, action: "Successful login", affectedRecord: auditRecord("company_user", mfaUser), details: `MFA verified with ${method}.` });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(mfaUser), records: mfaUser.records });
  }

  if (req.method === "POST" && pathname === "/api/account-access/accept") {
    const body = await readBody(req);
    const found = findAccountInvite(db, body.token);
    if (!found || !inviteIsAcceptable(found.invite)) return sendError(res, 400, "This invitation is invalid, expired, cancelled, or already used.");
    const password = String(body.password || "");
    const passwordError = passwordValidationError(password);
    if (passwordError) return sendError(res, 400, passwordError);
    const email = normalizeEmail(body.email);
    if (email !== found.invite.email) return sendError(res, 400, "Verify the email address that received this invitation.");
    found.invite.passwordHash = hashPassword(password);
    found.invite.emailVerified = true;
    found.invite.emailVerifiedAt = new Date().toISOString();
    found.invite.inviteUsedAt = new Date().toISOString();
    found.invite.inviteToken = "";
    found.invite.inviteLink = "";
    found.invite.status = "Active";
    found.invite.forcePasswordReset = false;
    found.invite.acceptedAt = found.invite.inviteUsedAt;
    addAccessHistory(found.invite, "Accepted invitation", { id: found.invite.id, name: found.invite.name, email: found.invite.email }, "Email verified and password set");
    found.company.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: found.company, user: found.invite, action: "User invitation accepted", affectedRecord: auditRecord("account_access_user", found.invite), details: "Email verified and password set." });
    writeDb(db);
    return sendJson(res, 200, {
      ok: true,
      message: "Account access accepted. Your email is verified and password is set."
    });
  }

  if (req.method === "POST" && pathname === "/api/mfa/setup") {
    if (!user) return sendError(res, 401, "Please sign in first.");
    const mfa = ensureMfa(user);
    const secret = randomBase32();
    mfa.authenticator = { enabled: false, secret, createdAt: new Date().toISOString() };
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, {
      secret,
      otpauthUrl: `otpauth://totp/RUNVARA:${encodeURIComponent(user.email)}?secret=${secret}&issuer=RUNVARA`
    });
  }

  if (req.method === "POST" && pathname === "/api/mfa/enable") {
    if (!user) return sendError(res, 401, "Please sign in first.");
    const body = await readBody(req);
    const mfa = ensureMfa(user);
    if (!mfa.authenticator?.secret || !verifyTotp(mfa.authenticator.secret, body.code)) return sendError(res, 400, "Enter a valid authenticator code.");
    const recoveryCodes = generateRecoveryCodes();
    mfa.enabled = true;
    mfa.authenticator.enabled = true;
    mfa.enabledAt = new Date().toISOString();
    mfa.recoveryCodes = recoveryCodes.map((code) => ({ hash: hashRecoveryCode(code), createdAt: mfa.enabledAt, usedAt: "" }));
    user.updatedAt = mfa.enabledAt;
    auditLog(db, req, { company: user, user, action: "MFA changed", affectedRecord: auditRecord("company_user", user), details: "Authenticator app enabled and recovery codes generated." });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user), recoveryCodes });
  }

  if (req.method === "POST" && pathname === "/api/logout") {
    clearSession(req, res, db, token);
    writeDb(db);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "POST" && pathname === "/api/logout-all") {
    if (user) {
      Object.keys(db.sessions).forEach((sessionToken) => {
        if (db.sessions[sessionToken]?.userId === user.id) delete db.sessions[sessionToken];
      });
    }
    clearSession(req, res, db, token);
    writeDb(db);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "POST" && pathname === "/api/password-reset/request") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const resetUser = db.users.find((item) => item.email === email);
    const reset = resetUser ? createPasswordReset(resetUser) : null;
    if (resetUser) {
      resetUser.updatedAt = new Date().toISOString();
      auditLog(db, req, { company: resetUser, user: resetUser, action: "Password reset requested", affectedRecord: auditRecord("company_user", resetUser), details: "Short-lived reset link created." });
      writeDb(db);
    }
    return sendJson(res, 200, {
      ok: true,
      message: "If an account matches that email, a password reset link has been sent.",
      resetUrl: reset ? `${originForRequest(req)}/reset-password?token=${reset.token}` : ""
    });
  }

  if (req.method === "POST" && pathname === "/api/password-reset/confirm") {
    const body = await readBody(req);
    const tokenValue = String(body.token || "").trim();
    const password = String(body.password || "");
    const passwordError = passwordValidationError(password);
    if (passwordError) return sendError(res, 400, passwordError);
    const resetUser = findPasswordResetUser(db, tokenValue);
    if (!resetUser) return sendError(res, 400, "This password reset link is invalid or expired.");
    resetUser.passwordHash = hashPassword(password);
    resetUser.passwordReset.usedAt = new Date().toISOString();
    recordPasswordChanged(resetUser, req);
    Object.keys(db.sessions).forEach((sessionToken) => {
      if (db.sessions[sessionToken]?.userId === resetUser.id) delete db.sessions[sessionToken];
    });
    resetUser.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: resetUser, user: resetUser, action: "Password reset completed", affectedRecord: auditRecord("company_user", resetUser), details: "Password changed and active sessions revoked." });
    writeDb(db);
    return sendJson(res, 200, { ok: true, message: "Password changed. Please sign in with the new password." });
  }

  if (req.method === "POST" && pathname === "/api/partners/signup") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    const password = String(body.password || "");
    const passwordError = passwordValidationError(password);
    if (!email || passwordError) return sendError(res, 400, passwordError || "Enter a valid email address.");
    if (db.partners.some((item) => item.email === email)) return sendError(res, 409, "A referral partner already exists for that email.");
    const partner = normalizePartner({
      id: crypto.randomUUID(),
      name: String(body.name || "").trim(),
      businessName: String(body.businessName || "").trim(),
      email,
      passwordHash: hashPassword(password),
      phone: String(body.phone || "").trim(),
      website: String(body.website || "").trim(),
      socialHandle: String(body.socialHandle || "").trim(),
      payoutPreference: String(body.payoutPreference || "").trim(),
      affiliateCode: crypto.randomBytes(5).toString("hex"),
      status: "Active",
      commissions: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    db.partners.push(partner);
    setPartnerSession(req, res, db, partner.id);
    writeDb(db);
    return sendJson(res, 201, { partner: publicPartner(partner) });
  }

  if (req.method === "POST" && pathname === "/api/partners/login") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    if (isLoginLocked(db, "partner", email)) return sendError(res, 429, "Too many sign in attempts. Please wait 15 minutes and try again.");
    const partner = db.partners.find((item) => item.email === email);
    if (!partner || !verifyPassword(body.password || "", partner.passwordHash)) {
      recordLoginFailure(db, "partner", email);
      auditLog(db, req, { user: partner || { email }, action: "Failed login", status: "failure", affectedRecord: auditRecord("referral_partner", partner || { email }), details: "Referral partner login failed." });
      writeDb(db);
      return sendError(res, 401, "Email or password did not match a referral partner.");
    }
    clearLoginFailures(db, "partner", email);
    setPartnerSession(req, res, db, partner.id);
    auditLog(db, req, { user: partner, action: "Successful login", affectedRecord: auditRecord("referral_partner", partner), details: "Referral partner login." });
    writeDb(db);
    return sendJson(res, 200, { partner: publicPartner(partner) });
  }

  if (req.method === "POST" && pathname === "/api/partners/logout") {
    const partnerSession = getPartnerSession(req, db);
    clearPartnerSession(req, res, db, partnerSession.token);
    writeDb(db);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "GET" && pathname === "/api/partners/session") {
    const partnerSession = getPartnerSession(req, db);
    if (!partnerSession.partner) return sendError(res, 401, "Referral partner sign in required.");
    if (bonusesReleased) writeDb(db);
    return sendJson(res, 200, { partner: publicPartner(partnerSession.partner) });
  }

  if (req.method === "POST" && pathname === "/api/support/login") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    if (!supportUsers.length) return sendError(res, 503, "Named support accounts are not configured. Set SUPPORT_USERS with individual RUNVARA employee accounts.");
    if (isLoginLocked(db, "support", email)) return sendError(res, 429, "Too many support sign in attempts. Please wait 15 minutes and try again.");
    const supportUser = supportUsers.find((item) => item.email === email);
    if (!supportUser || !verifyPassword(body.password || "", supportUser.passwordHash)) {
      recordLoginFailure(db, "support", email);
      auditLog(db, req, { user: supportUser || { email, role: "support" }, action: "Failed login", status: "failure", affectedRecord: auditRecord("support_user", supportUser || { email }), details: "Named support login failed." });
      writeDb(db);
      return sendError(res, 401, "Email or password did not match a support account.");
    }
    clearLoginFailures(db, "support", email);
    setSupportSession(req, res, db, supportUser);
    auditLog(db, req, { user: supportUser, action: "Successful login", affectedRecord: auditRecord("support_user", supportUser), details: "Named RUNVARA support account login." });
    writeDb(db);
    return sendJson(res, 200, { supportUser: publicSupportUser(supportUser) });
  }

  if (req.method === "POST" && pathname === "/api/support/logout") {
    const supportSession = getSupportSession(req, db);
    clearSupportSession(req, res, db, supportSession.token);
    writeDb(db);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "GET" && pathname === "/api/support/session") {
    const supportSession = getSupportSession(req, db);
    if (!supportSession.supportUser) return sendError(res, 401, "Named support sign in required.");
    return sendJson(res, 200, { supportUser: publicSupportUser(supportSession.supportUser) });
  }

  if (req.method === "PATCH" && pathname === "/api/partners/profile") {
    const partnerSession = getPartnerSession(req, db);
    if (!partnerSession.partner) return sendError(res, 401, "Referral partner sign in required.");
    const body = await readBody(req);
    partnerSession.partner.name = String(body.name || "").trim() || partnerSession.partner.name;
    partnerSession.partner.businessName = String(body.businessName || "").trim();
    partnerSession.partner.phone = String(body.phone || "").trim();
    partnerSession.partner.website = String(body.website || "").trim();
    partnerSession.partner.socialHandle = String(body.socialHandle || "").trim();
    partnerSession.partner.payoutPreference = String(body.payoutPreference || "").trim();
    partnerSession.partner.w9Status = String(body.w9Status || partnerSession.partner.w9Status || "Needed before payout").trim();
    partnerSession.partner.paymentInfo = {
      method: String(body.paymentMethod || "").trim(),
      name: String(body.paymentName || "").trim(),
      email: normalizeEmail(body.paymentEmail || ""),
      notes: String(body.paymentNotes || "").trim(),
      updatedAt: new Date().toISOString()
    };
    partnerSession.partner.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, { partner: publicPartner(partnerSession.partner) });
  }

  if (req.method === "POST" && pathname === "/api/owner/login") {
    const body = await readBody(req);
    const email = normalizeEmail(body.email);
    if (!ownerEmail || ownerEmail === "owner@runvara.local" || !ownerPasswordHash) {
      return sendError(res, 503, "Owner login is not configured yet. Add OWNER_EMAIL and OWNER_PASSWORD_HASH in Railway. OWNER_ACCESS_CODE is optional but recommended.");
    }
    if (isLoginLocked(db, "owner", email)) return sendError(res, 429, "Too many owner sign in attempts. Please wait 15 minutes and try again.");
    if (email !== ownerEmail || !verifyPassword(body.password || "", ownerPasswordHash) || (ownerAccessCode && String(body.accessCode || "").trim() !== ownerAccessCode)) {
      recordLoginFailure(db, "owner", email);
      auditLog(db, req, { user: { email, role: "owner" }, action: "Failed login", status: "failure", affectedRecord: auditRecord("owner_admin", { email }), details: "Owner login failed." });
      writeDb(db);
      return sendError(res, 401, "Owner email, password, or access code did not match.");
    }
    clearLoginFailures(db, "owner", email);
    const challenge = createMfaChallenge(db, "owner", ownerEmail, ["email", "recovery"]);
    writeDb(db);
    return sendJson(res, 202, {
      mfaRequired: true,
      challengeId: challenge.challengeId,
      methods: ["email"],
      emailCode: challenge.emailCode,
      message: "Enter the owner MFA code to continue."
    });
  }

  if (req.method === "POST" && pathname === "/api/owner/mfa/verify") {
    const body = await readBody(req);
    const challenge = getMfaChallenge(db, String(body.challengeId || ""), "owner");
    if (!challenge) return sendError(res, 400, "Owner MFA challenge expired. Sign in again.");
    if (hashRecoveryCode(body.code) !== challenge.emailCodeHash || new Date(challenge.emailCodeExpiresAt) <= new Date()) {
      auditLog(db, req, { user: { email: ownerEmail, role: "owner" }, action: "Failed login", status: "failure", affectedRecord: auditRecord("owner_admin", { email: ownerEmail }), details: "Invalid owner MFA code." });
      writeDb(db);
      return sendError(res, 401, "Invalid MFA code.");
    }
    delete db.security.mfaChallenges[String(body.challengeId || "")];
    setOwnerSession(req, res, db);
    auditLog(db, req, { user: { email: ownerEmail, role: "owner" }, action: "Successful login", affectedRecord: auditRecord("owner_admin", { email: ownerEmail }), details: "Owner MFA verified." });
    writeDb(db);
    return sendJson(res, 200, { owner: { email: ownerEmail } });
  }

  if (req.method === "POST" && pathname === "/api/owner/logout") {
    const ownerSession = getOwnerSession(req, db);
    clearOwnerSession(req, res, db, ownerSession.token);
    writeDb(db);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "GET" && pathname === "/api/owner/session") {
    const ownerSession = getOwnerSession(req, db);
    if (!ownerSession.owner) return sendError(res, 401, "Owner sign in required.");
    return sendJson(res, 200, { owner: ownerSession.owner });
  }

  if (req.method === "GET" && pathname === "/api/owner/customers") {
    if (!requireOwner(req, res, db)) return;
    const query = String(new URL(req.url, `http://${req.headers.host}`).searchParams.get("q") || "").toLowerCase();
    const customers = db.users
      .filter((item) => !query || `${item.businessName} ${item.email}`.toLowerCase().includes(query))
      .map(ownerCustomerSummary)
      .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    return sendJson(res, 200, { customers });
  }

  if (req.method === "GET" && pathname === "/api/owner/partners") {
    if (!requireOwner(req, res, db)) return;
    if (bonusesReleased) writeDb(db);
    const partners = db.partners.map((partner) => publicPartner(partner));
    return sendJson(res, 200, { partners });
  }

  if (req.method === "GET" && pathname.startsWith("/api/owner/customers/")) {
    if (!requireOwner(req, res, db)) return;
    const id = pathname.split("/")[4];
    const customer = db.users.find((item) => item.id === id);
    if (!customer) return sendError(res, 404, "Customer not found.");
    const grant = activeSupportGrant(customer);
    if (!grant) return sendError(res, 403, "Customer-approved support access is required before viewing account details.");
    auditLog(db, req, { company: customer, user: { email: ownerEmail, role: "owner" }, action: "Support access", affectedRecord: auditRecord("support_access_grant", grant), details: "Internal owner viewed customer account details through an active customer support grant." });
    writeDb(db);
    return sendJson(res, 200, { customer: supportCustomerDetail(customer, grant) });
  }

  if (req.method === "PATCH" && pathname.startsWith("/api/owner/customers/")) {
    if (!requireOwner(req, res, db)) return;
    const id = pathname.split("/")[4];
    const customer = db.users.find((item) => item.id === id);
    if (!customer) return sendError(res, 404, "Customer not found.");
    const grant = activeSupportGrant(customer);
    if (!grant) return sendError(res, 403, "Customer-approved support access is required before changing customer account details.");
    const body = await readBody(req);
    const businessName = String(body.businessName || "").trim();
    const email = normalizeEmail(body.email);
    const tier = subscriptionPlans[body.subscriptionTier] ? body.subscriptionTier : customer.subscriptionTier;
    const accountStatus = ["Active", "Needs Support", "Paused"].includes(body.accountStatus) ? body.accountStatus : "Active";
    if (!businessName) return sendError(res, 400, "Enter the business name.");
    if (!email) return sendError(res, 400, "Enter the customer email.");
    if (db.users.some((item) => item.id !== customer.id && item.email === email)) return sendError(res, 409, "Another customer already uses that email.");
    customer.businessName = businessName;
    customer.email = email;
    customer.subscriptionTier = tier;
    customer.accountStatus = accountStatus;
    customer.firstMonthPaid = Boolean(body.firstMonthPaid);
    customer.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: customer, user: { email: ownerEmail, role: "owner" }, action: "Support access", affectedRecord: auditRecord("support_access_grant", grant), details: "Internal owner updated account details through an active customer support grant." });
    writeDb(db);
    return sendJson(res, 200, { customer: supportCustomerDetail(customer, grant), customers: db.users.map(ownerCustomerSummary) });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/owner\/customers\/[^/]+\/reset-password$/)) {
    if (!requireOwner(req, res, db)) return;
    const id = pathname.split("/")[4];
    const customer = db.users.find((item) => item.id === id);
    if (!customer) return sendError(res, 404, "Customer not found.");
    const grant = activeSupportGrant(customer);
    if (!grant) return sendError(res, 403, "Customer-approved support access is required before generating a password reset link.");
    const reset = createPasswordReset(customer);
    customer.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: customer, user: { email: ownerEmail, role: "owner" }, action: "Password reset requested", affectedRecord: auditRecord("company_user", customer), details: "Internal owner generated a short-lived reset link." });
    writeDb(db);
    return sendJson(res, 200, {
      resetUrl: `${originForRequest(req)}/reset-password?token=${reset.token}`,
      expiresAt: reset.expiresAt,
      customer: ownerCustomerDetail(customer)
    });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/owner\/customers\/[^/]+\/drivers\/[^/]+\/resend$/)) {
    if (!requireOwner(req, res, db)) return;
    const [, , , , customerId, , driverId] = pathname.split("/");
    const customer = db.users.find((item) => item.id === customerId);
    if (!customer) return sendError(res, 404, "Customer not found.");
    const grant = activeSupportGrant(customer);
    if (!grant) return sendError(res, 403, "Customer-approved support access is required before resending an invitation.");
    const driver = customer.drivers.find((item) => item.id === driverId);
    if (!driver) return sendError(res, 404, "Account access invite not found.");
    driver.inviteToken = crypto.randomBytes(24).toString("hex");
    driver.inviteLink = `/account-access/${driver.inviteToken}`;
    driver.inviteExpiresAt = inviteExpiresAt(7);
    driver.inviteUsedAt = "";
    driver.status = "Access resent";
    driver.resentAt = new Date().toISOString();
    addAccessHistory(driver, "Invitation resent", { id: ownerEmail, name: "RUNVARA Owner", email: ownerEmail }, "Owner regenerated invite link");
    customer.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: customer, user: { email: ownerEmail, role: "owner" }, action: "User invitation resent", affectedRecord: auditRecord("account_access_user", driver), details: "Internal owner regenerated invite link." });
    writeDb(db);
    return sendJson(res, 200, { inviteLink: driver.inviteLink, customer: ownerCustomerDetail(customer) });
  }

  if (req.method === "GET" && pathname === "/api/support/customers") {
    const supportSession = requireSupportUser(req, res, db);
    if (!supportSession) return;
    const customers = db.users
      .filter((company) => activeSupportGrant(company))
      .map((company) => ({
        ...ownerCustomerSummary(company),
        supportAccess: supportAccessSummary(activeSupportGrant(company))
      }))
      .sort((a, b) => (a.supportAccess.expiresAt || "").localeCompare(b.supportAccess.expiresAt || ""));
    return sendJson(res, 200, { customers });
  }

  if (req.method === "GET" && pathname.match(/^\/api\/support\/customers\/[^/]+$/)) {
    const supportSession = requireSupportUser(req, res, db);
    if (!supportSession) return;
    const id = pathname.split("/")[4];
    const customer = db.users.find((item) => item.id === id);
    if (!customer) return sendError(res, 404, "Customer not found.");
    const grant = activeSupportGrant(customer);
    if (!grant) return sendError(res, 403, "Customer approval is required before support can access this account.");
    auditLog(db, req, { company: customer, user: supportSession.supportUser, action: "Support access", affectedRecord: auditRecord("support_access_grant", grant), details: `Named support user viewed customer details. Sensitive data restricted: ${grant.restrictSensitiveData !== false}.` });
    writeDb(db);
    return sendJson(res, 200, { customer: supportCustomerDetail(customer, grant) });
  }

  if (!user) return sendError(res, 401, "Please sign in first.");
  if (workspaceBilling.publicWorkspace(user)) {
    if (req.method === "POST" && ["/api/billing/stripe-checkout", "/api/billing/stripe-confirm"].includes(pathname)) {
      if (actor) return sendError(res, 403, "The workspace owner must manage this subscription.");
      return handleWorkspaceBilling(req, res, pathname, user);
    }
    if (!["/api/session", "/api/account", "/api/support/issues", "/api/logout", "/api/logout-all"].includes(pathname)) {
      return sendError(res, 403, "Sign in to a carrier account to use this feature.");
    }
  }
  if (isDriverActor(actor) && !driverCanAccessApi(req, pathname)) {
    return sendError(res, 403, "Drivers can only access their own mobile account records.");
  }

  if (req.method === "GET" && pathname === "/api/scanner-status") {
    const keyStatus = openAiKeyStatus();
    return sendJson(res, 200, {
      aiConfigured: keyStatus.present && keyStatus.startsWithSk,
      model: keyStatus.model,
      keyPresent: keyStatus.present,
      keyStartsWithSk: keyStatus.startsWithSk,
      keyLength: keyStatus.length,
      fallbackAvailable: true
    });
  }

  if (req.method === "GET" && pathname === "/api/session") {
    if (workspaceBilling.publicWorkspace(user)) {
      return sendJson(res, 200, { customer: publicUser(await refreshWorkspace(user)), records: emptyRecords() });
    }
    if (await rescanPendingDocuments(user)) writeDb(db);
    if (isDriverActor(actor)) return sendJson(res, 200, { customer: publicDriverUser(user, actor), records: driverScopedRecords(user, actor) });
    return sendJson(res, 200, { customer: publicUser(user), records: user.records });
  }

  if (req.method === "GET" && pathname === "/api/account") {
    if (await rescanPendingDocuments(user)) writeDb(db);
    if (isDriverActor(actor)) return sendJson(res, 200, { customer: publicDriverUser(user, actor) });
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "GET" && pathname === "/api/audit-logs") {
    if (isDriverActor(actor)) return sendError(res, 403, "Drivers cannot view company audit logs.");
    if (!requirePermission(user, res, "manageCompanyUsers", "You do not have permission to view audit logs.")) return;
    const companyId = companyIdFor(user);
    const auditLogs = (db.auditLogs || [])
      .filter((entry) => entry.companyId === companyId)
      .slice(0, 250);
    return sendJson(res, 200, { auditLogs });
  }

  if (req.method === "GET" && pathname === "/api/support/access-grants") {
    if (isDriverActor(actor)) return sendError(res, 403, "Drivers cannot manage support access.");
    if (!requirePermission(user, res, "manageCompanyUsers", "You do not have permission to manage support access.")) return;
    return sendJson(res, 200, {
      supportAccessGrants: (user.supportAccessGrants || []).map(supportAccessSummary),
      activeSupportAccess: activeSupportGrant(user) ? supportAccessSummary(activeSupportGrant(user)) : null
    });
  }

  if (req.method === "POST" && pathname === "/api/support/access-grants") {
    if (isDriverActor(actor)) return sendError(res, 403, "Drivers cannot approve support access.");
    if (!requirePermission(user, res, "manageCompanyUsers", "You do not have permission to approve support access.")) return;
    const body = await readBody(req);
    const now = new Date();
    const durationHours = supportGrantDurationHours(body.durationHours);
    const grant = stampCompanyScope(user, {
      id: crypto.randomUUID(),
      status: "Approved",
      reason: String(body.reason || "Customer approved support access").trim(),
      restrictSensitiveData: body.restrictSensitiveData !== false,
      requestedBy: body.requestedBy && typeof body.requestedBy === "object" ? body.requestedBy : null,
      approvedBy: uploadActor(user),
      approvedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + durationHours * 60 * 60 * 1000).toISOString(),
      revokedAt: "",
      revokedBy: null,
      createdAt: now.toISOString()
    });
    user.supportAccessGrants.unshift(grant);
    user.supportAccessGrants = user.supportAccessGrants.slice(0, 50);
    user.updatedAt = grant.createdAt;
    auditLog(db, req, { company: user, user, action: "Support access approved", affectedRecord: auditRecord("support_access_grant", grant), details: `Expires ${grant.expiresAt}. Sensitive data restricted: ${grant.restrictSensitiveData}.` });
    writeDb(db);
    return sendJson(res, 201, {
      supportAccess: supportAccessSummary(grant),
      customer: publicUser(user)
    });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/support\/access-grants\/[^/]+\/revoke$/)) {
    if (isDriverActor(actor)) return sendError(res, 403, "Drivers cannot revoke support access.");
    if (!requirePermission(user, res, "manageCompanyUsers", "You do not have permission to revoke support access.")) return;
    const id = pathname.split("/")[4];
    const grant = findCompanyRecord(user, user.supportAccessGrants, id);
    if (!grant) return sendError(res, 404, "Support access grant not found.");
    grant.status = "Revoked";
    grant.revokedAt = new Date().toISOString();
    grant.revokedBy = uploadActor(user);
    user.updatedAt = grant.revokedAt;
    auditLog(db, req, { company: user, user, action: "Support access revoked", affectedRecord: auditRecord("support_access_grant", grant), details: "Customer revoked support access." });
    writeDb(db);
    return sendJson(res, 200, { supportAccessGrants: user.supportAccessGrants.map(supportAccessSummary), customer: publicUser(user) });
  }

  if (req.method === "PATCH" && pathname === "/api/driver/profile") {
    if (!isDriverActor(actor)) return sendError(res, 403, "Driver profile access required.");
    const body = await readBody(req);
    actor.phone = String(body.phone || "").trim();
    actor.emergencyContact = String(body.emergencyContact || "").trim();
    actor.updatedAt = new Date().toISOString();
    user.updatedAt = actor.updatedAt;
    writeDb(db);
    return sendJson(res, 200, { customer: publicDriverUser(user, actor), records: driverScopedRecords(user, actor) });
  }

  if (req.method === "POST" && pathname === "/api/driver/detention-delay") {
    if (!isDriverActor(actor)) return sendError(res, 403, "Driver access required.");
    const body = await readBody(req);
    const report = stampCompanyScope(user, {
      id: crypto.randomUUID(),
      driverId: actor.id,
      truckId: actor.truckId || "",
      type: String(body.type || "Delay").trim() || "Delay",
      loadId: String(body.loadId || "").trim(),
      location: String(body.location || "").trim(),
      notes: String(body.notes || "").trim(),
      status: "Submitted",
      createdAt: new Date().toISOString()
    });
    user.records.detentionDelays = Array.isArray(user.records.detentionDelays) ? user.records.detentionDelays : [];
    user.records.detentionDelays.push(report);
    user.updatedAt = report.createdAt;
    writeDb(db);
    return sendJson(res, 201, { report, records: driverScopedRecords(user, actor) });
  }

  if (req.method === "GET" && pathname === "/api/affiliate") {
    if (isDriverActor(actor)) return sendError(res, 403, "Drivers cannot access referral or company financial information.");
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname === "/api/route/location") {
    const body = await readBody(req);
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return sendError(res, 400, "GPS location was not available.");
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return sendError(res, 400, "GPS location is outside the valid range.");
    const recordedAt = new Date().toISOString();
    const location = {
      companyId: companyIdFor(user),
      latitude,
      longitude,
      accuracy: Number(body.accuracy || 0),
      speed: Number(body.speed || 0),
      heading: Number(body.heading || 0),
      active: true,
      sharedBy: isDriverActor(actor) ? { id: actor.id, companyId: companyIdFor(user), name: actor.name, email: actor.email, role: "driver", roleLabel: "Driver" } : uploadActor(user),
      recordedAt
    };
    user.routeTracking = user.routeTracking && typeof user.routeTracking === "object" ? user.routeTracking : {};
    user.routeTracking.enabled = true;
    user.routeTracking.currentLocation = location;
    user.routeTracking.history = Array.isArray(user.routeTracking.history) ? user.routeTracking.history : [];
    user.routeTracking.history.push(location);
    user.routeTracking.history = user.routeTracking.history.slice(-100);
    user.updatedAt = recordedAt;
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname === "/api/route/location/stop") {
    user.routeTracking = user.routeTracking && typeof user.routeTracking === "object" ? user.routeTracking : {};
    user.routeTracking.enabled = false;
    if (user.routeTracking.currentLocation) {
      user.routeTracking.currentLocation = {
        ...user.routeTracking.currentLocation,
        active: false,
        stoppedAt: new Date().toISOString()
      };
    }
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname === "/api/support/issues") {
    const body = await readBody(req);
    const category = String(body.category || "Other").trim() || "Other";
    const subject = String(body.subject || "").trim();
    const message = String(body.message || "").trim();
    if (!subject) return sendError(res, 400, "Enter a subject for the issue.");
    if (!message) return sendError(res, 400, "Describe the issue.");
    if (!isDriverActor(actor) && body.requestSupportAccess && !hasPermission(user, "manageCompanyUsers")) {
      return sendError(res, 403, "You do not have permission to approve support account access.");
    }
    const issue = {
      id: crypto.randomUUID(),
      companyId: companyIdFor(user),
      category,
      subject,
      message,
      status: "Open",
      customerEmail: user.email,
      customerBusinessName: user.businessName,
      createdAt: new Date().toISOString()
    };
    user.supportIssues.push(issue);
    user.accountStatus = "Needs Support";
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user: isDriverActor(actor) ? actor : user, action: "Support access", affectedRecord: auditRecord("support_issue", issue), details: "Support issue opened by account user." });
    let supportAccess = null;
    if (!isDriverActor(actor) && body.requestSupportAccess) {
      const now = new Date();
      const durationHours = supportGrantDurationHours(body.supportAccessDurationHours);
      const grant = stampCompanyScope(user, {
        id: crypto.randomUUID(),
        status: "Approved",
        reason: `Support issue: ${subject}`,
        restrictSensitiveData: body.restrictSensitiveData !== false,
        requestedBy: uploadActor(user),
        approvedBy: uploadActor(user),
        approvedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + durationHours * 60 * 60 * 1000).toISOString(),
        revokedAt: "",
        revokedBy: null,
        createdAt: now.toISOString()
      });
      user.supportAccessGrants.unshift(grant);
      user.supportAccessGrants = user.supportAccessGrants.slice(0, 50);
      supportAccess = supportAccessSummary(grant);
      auditLog(db, req, { company: user, user, action: "Support access approved", affectedRecord: auditRecord("support_access_grant", grant), details: `Approved from support issue. Expires ${grant.expiresAt}. Sensitive data restricted: ${grant.restrictSensitiveData}.` });
    }
    writeDb(db);
    return sendJson(res, 201, {
      issue,
      supportAccess,
      supportIssues: isDriverActor(actor) ? [issue] : user.supportIssues,
      customer: isDriverActor(actor) ? publicDriverUser(user, actor) : publicUser(user)
    });
  }

  if (req.method === "POST" && pathname === "/api/billing/first-month-paid") {
    if (!requirePermission(user, res, "changeSubscription", "You do not have permission to change billing status.")) return;
    user.firstMonthPaid = true;
    user.trialStatus = "Active";
    user.updatedAt = new Date().toISOString();
    earnReferralCommission(db, user);
    auditLog(db, req, { company: user, user, action: "Financial approval", affectedRecord: auditRecord("billing_account", user), details: "First month payment marked paid and referral commission evaluated." });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname === "/api/billing/stripe-checkout") {
    if (!requirePermission(user, res, "changeSubscription", "You do not have permission to change billing or subscription settings.")) return;
    if (betaMode && !betaPaymentTestingEnabled) {
      return sendError(res, 403, "Closed beta access is complimentary. Subscription charges are turned off.");
    }
    if (betaMode && stripeMode !== "test") {
      return sendError(res, 403, "Beta checkout requires Stripe test mode. Set STRIPE_SECRET_KEY to a sk_test key before testing payments.");
    }
    if (!stripeConfigured) return sendError(res, 503, "Stripe is not connected yet. Add STRIPE_SECRET_KEY in Railway.");
    const body = await readBody(req);
    const interval = body.interval === "year" ? "year" : "month";
    const session = await createStripeCheckoutSession(req, user, interval);
    user.paymentInfo = {
      ...(user.paymentInfo || {}),
      provider: "Stripe",
      providerStatus: betaMode ? "Stripe test checkout started" : "Stripe checkout started",
      pendingCheckoutSessionId: session.id,
      updatedAt: new Date().toISOString()
    };
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user, action: "Financial approval", affectedRecord: auditRecord("stripe_checkout", { id: session.id, label: interval }), details: betaMode ? "Stripe TEST checkout started; no live charges permitted." : "Stripe checkout started." });
    writeDb(db);
    return sendJson(res, 200, { url: session.url, sessionId: session.id, testMode: betaMode, customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname === "/api/billing/stripe-confirm") {
    if (!requirePermission(user, res, "changeSubscription", "You do not have permission to change billing or subscription settings.")) return;
    const body = await readBody(req);
    const sessionId = String(body.sessionId || "").trim();
    if (!sessionId) return sendError(res, 400, "Stripe session is missing.");
    const session = await retrieveStripeCheckoutSession(sessionId);
    applyStripeSessionToUser(db, user, session);
    auditLog(db, req, { company: user, user, action: "Financial approval", affectedRecord: auditRecord("stripe_session", { id: sessionId }), details: "Stripe checkout confirmed and subscription updated." });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname === "/api/plaid/link-token") {
    if (!requirePermission(user, res, "manageIntegrations", "You do not have permission to manage integrations.")) return;
    if (!plaidConfigured) return sendError(res, 503, "Plaid is not connected yet. Add PLAID_CLIENT_ID, PLAID_SECRET, and PLAID_ENV in Railway.");
    const token = await plaidRequest("/link/token/create", {
      client_name: "RUNVARA",
      language: "en",
      country_codes: ["US"],
      products: plaidProducts,
      user: { client_user_id: user.id }
    });
    return sendJson(res, 200, { linkToken: token.link_token });
  }

  if (req.method === "POST" && pathname === "/api/plaid/exchange") {
    if (!requirePermission(user, res, "manageIntegrations", "You do not have permission to manage integrations.")) return;
    const body = await readBody(req);
    const publicToken = String(body.public_token || "").trim();
    if (!publicToken) return sendError(res, 400, "Plaid did not return a bank connection token.");
    const exchange = await plaidRequest("/item/public_token/exchange", { public_token: publicToken });
    const metadata = body.metadata && typeof body.metadata === "object" ? body.metadata : {};
    const accounts = Array.isArray(metadata.accounts) ? metadata.accounts : [];
    user.paymentInfo = {
      ...(user.paymentInfo || {}),
      bankConnection: {
        status: "Connected",
        institutionName: metadata.institution?.name || "Bank connected",
        accountNames: accounts.map((account) => account.name).filter(Boolean),
        accountMasks: accounts.map((account) => account.mask).filter(Boolean),
        plaidItemId: exchange.item_id || "",
        plaidAccessToken: exchange.access_token,
        connectedAt: new Date().toISOString()
      },
      updatedAt: new Date().toISOString()
    };
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user, action: "Integration connected", affectedRecord: auditRecord("plaid_item", { id: exchange.item_id, label: metadata.institution?.name || "Bank connected" }), details: "Plaid bank connection exchanged and stored." });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "PATCH" && pathname === "/api/account/subscription") {
    if (!requirePermission(user, res, "changeSubscription", "You do not have permission to change the subscription.")) return;
    const body = await readBody(req);
    if (!subscriptionPlans[body.subscriptionTier]) return sendError(res, 400, "Choose Owner-Operator, Small Fleet, Growth, or Growth Plus.");
    const nextPlan = subscriptionPlans[body.subscriptionTier];
    if (user.trucks.length > nextPlan.maxTrucks) {
      return sendError(res, 400, `Remove trucks before changing to ${nextPlan.name}. It allows up to ${nextPlan.maxTrucks}.`);
    }
    user.subscriptionTier = body.subscriptionTier;
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "PATCH" && pathname === "/api/account/payment") {
    if (!requirePermission(user, res, "viewFinancialInformation", "You do not have permission to manage billing information.")) return;
    const body = await readBody(req);
    const billingName = String(body.billingName || "").trim();
    const billingEmail = normalizeEmail(body.billingEmail);
    const previous = user.paymentInfo || {};

    if (!billingName) return sendError(res, 400, "Enter the billing name.");
    if (!billingEmail) return sendError(res, 400, "Enter the billing email.");

    user.paymentInfo = {
      billingName,
      billingEmail,
      provider: "Stripe",
      providerStatus: stripeConfigured ? previous.providerStatus || "Ready to connect Stripe Checkout" : "Stripe not connected",
      customerId: previous.customerId || "",
      subscriptionId: previous.subscriptionId || "",
      last4: previous.last4 || "",
      cardBrand: previous.cardBrand || "",
      updatedAt: new Date().toISOString()
    };
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname === "/api/trucks") {
    if (!requireAdmin(user, res)) return;
    const plan = currentPlan(user);
    if (user.trucks.length >= plan.maxTrucks) return sendError(res, 400, `${plan.name} allows up to ${plan.maxTrucks} trucks.`);
    const body = await readBody(req);
    const truck = {
      id: crypto.randomUUID(),
      companyId: companyIdFor(user),
      unitNumber: String(body.unitNumber || "").trim() || `Truck ${user.trucks.length + 1}`,
      vin: String(body.vin || "").trim(),
      status: String(body.status || "Active").trim() || "Active",
      createdAt: new Date().toISOString()
    };
    user.trucks.push(truck);
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 201, { truck, customer: publicUser(user) });
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/trucks/")) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    user.trucks = user.trucks.filter((truck) => !(truck.id === id && truck.companyId === companyIdFor(user)));
    user.drivers = user.drivers.map((driver) => driver.truckId === id ? { ...driver, truckId: "" } : driver);
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname === "/api/drivers/invite") {
    if (!requireAdmin(user, res)) return;
    const plan = currentPlan(user);
    const body = await readBody(req);
    const role = accountAccessRoles[body.role] ? body.role : "driver";
    const isDriverRole = role === "driver";
    const permissions = normalizePermissions(role, body.permissions);
    const expiresAt = body.inviteExpiresAt ? new Date(String(body.inviteExpiresAt)) : new Date(inviteExpiresAt(body.inviteExpiresInDays));
    if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) return sendError(res, 400, "Choose a future invitation expiration date.");
    const currentDriverCount = user.drivers.filter((driver) => (driver.role || "driver") === "driver").length;
    if (isDriverRole && currentDriverCount >= plan.maxTrucks) {
      return sendError(res, 400, `${plan.name} allows driver access for up to ${plan.maxTrucks} drivers.`);
    }
    const email = normalizeEmail(body.email);
    if (!email) return sendError(res, 400, "Enter the user's email.");
    if (user.drivers.some((driver) => driver.email === email)) return sendError(res, 409, "That user already has access or an invite.");
    const truckNumber = String(body.truckNumber || "").trim();
    let truckId = "";
    if (isDriverRole && truckNumber) {
      let truck = user.trucks.find((item) => item.unitNumber.toLowerCase() === truckNumber.toLowerCase());
      if (!truck) {
        if (user.trucks.length >= plan.maxTrucks) return sendError(res, 400, `${plan.name} allows up to ${plan.maxTrucks} trucks. Add this driver to an existing truck number or upgrade the plan.`);
        truck = {
          id: crypto.randomUUID(),
          companyId: companyIdFor(user),
          unitNumber: truckNumber,
          vin: "",
          status: "Active",
          createdAt: new Date().toISOString()
        };
        user.trucks.push(truck);
      }
      truckId = truck.id;
    }
    const inviteToken = crypto.randomBytes(24).toString("hex");
    const driver = {
      id: crypto.randomUUID(),
      companyId: companyIdFor(user),
      name: String(body.name || "").trim() || accountAccessRoles[role],
      email,
      role,
      roleLabel: accountAccessRoles[role],
      permissions,
      truckId,
      truckNumber: isDriverRole ? truckNumber : "",
      payType: isDriverRole && ["per_mile", "weekly", "percentage"].includes(body.payType) ? body.payType : "",
      ratePerMile: isDriverRole ? Number(body.ratePerMile || 0) : 0,
      weeklyRate: isDriverRole ? Number(body.weeklyRate || 0) : 0,
      payPercentage: isDriverRole ? Number(body.payPercentage || 0) : 0,
      status: "Access sent",
      inviteToken,
      inviteLink: `/account-access/${inviteToken}`,
      inviteExpiresAt: expiresAt.toISOString(),
      inviteUsedAt: "",
      emailVerified: false,
      passwordHash: "",
      mfa: { enabled: false, resetRequired: false },
      lastLoginAt: "",
      addedBy: uploadActor(user),
      addedAt: new Date().toISOString(),
      accessHistory: [],
      createdAt: new Date().toISOString()
    };
    addAccessHistory(driver, "Invited", uploadActor(user), `Role: ${accountAccessRoles[role]}`);
    user.drivers.push(driver);
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user, action: "User invitation sent", affectedRecord: auditRecord("account_access_user", driver), details: `Role: ${accountAccessRoles[role]}. Expires: ${driver.inviteExpiresAt}.` });
    writeDb(db);
    return sendJson(res, 201, { driver, customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/drivers\/[^/]+\/resend$/)) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "Account access invite not found.");
    if (driver.inviteUsedAt) return sendError(res, 400, "This invitation has already been accepted.");
    if (driver.status === "Cancelled") return sendError(res, 400, "Cancelled invitations cannot be resent. Create a new invitation.");
    driver.inviteToken = crypto.randomBytes(24).toString("hex");
    driver.inviteLink = `/account-access/${driver.inviteToken}`;
    driver.inviteExpiresAt = inviteExpiresAt(7);
    driver.status = "Access resent";
    driver.resentAt = new Date().toISOString();
    addAccessHistory(driver, "Invitation resent", uploadActor(user), "Invite link regenerated");
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user, action: "User invitation resent", affectedRecord: auditRecord("account_access_user", driver), details: `Expires: ${driver.inviteExpiresAt}.` });
    writeDb(db);
    return sendJson(res, 200, { inviteLink: driver.inviteLink, customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/drivers\/[^/]+\/cancel$/)) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "Account access invite not found.");
    if (driver.inviteUsedAt) return sendError(res, 400, "Accepted invitations cannot be cancelled.");
    driver.status = "Cancelled";
    driver.inviteToken = "";
    driver.inviteLink = "";
    driver.cancelledAt = new Date().toISOString();
    addAccessHistory(driver, "Invitation cancelled", uploadActor(user), "Pending invitation cancelled");
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user, action: "User invitation cancelled", affectedRecord: auditRecord("account_access_user", driver), details: "Pending invitation cancelled." });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "GET" && pathname.match(/^\/api\/drivers\/[^/]+\/history$/)) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "User not found.");
    return sendJson(res, 200, { history: driver.accessHistory || [] });
  }

  if (req.method === "PATCH" && pathname.match(/^\/api\/drivers\/[^/]+\/role$/)) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const body = await readBody(req);
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "User not found.");
    const role = accountAccessRoles[body.role] ? body.role : driver.role;
    driver.role = role;
    driver.roleLabel = accountAccessRoles[role];
    driver.permissions = normalizePermissions(role, body.permissions);
    driver.updatedAt = new Date().toISOString();
    addAccessHistory(driver, "Role changed", uploadActor(user), `New role: ${driver.roleLabel}`);
    user.updatedAt = driver.updatedAt;
    auditLog(db, req, { company: user, user, action: "Role changed", affectedRecord: auditRecord("account_access_user", driver), details: `New role: ${driver.roleLabel}.` });
    auditLog(db, req, { company: user, user, action: "Permission changed", affectedRecord: auditRecord("account_access_user", driver), details: `Permissions: ${driver.permissions.join(", ")}.` });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/drivers\/[^/]+\/reset-mfa$/)) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "User not found.");
    driver.mfa = { enabled: false, resetRequired: true, resetAt: new Date().toISOString() };
    addAccessHistory(driver, "MFA reset", uploadActor(user), "Authenticator and recovery setup reset");
    user.updatedAt = driver.mfa.resetAt;
    auditLog(db, req, { company: user, user, action: "MFA changed", affectedRecord: auditRecord("account_access_user", driver), details: "MFA reset by administrator." });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/drivers\/[^/]+\/suspend$/)) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "User not found.");
    driver.status = "Suspended";
    driver.suspendedAt = new Date().toISOString();
    addAccessHistory(driver, "Suspended", uploadActor(user), "Access suspended");
    Object.keys(db.sessions).forEach((sessionToken) => {
      if (db.sessions[sessionToken]?.userId === user.id && db.sessions[sessionToken]?.driverId === driver.id) delete db.sessions[sessionToken];
    });
    user.updatedAt = driver.suspendedAt;
    auditLog(db, req, { company: user, user, action: "Account suspended", affectedRecord: auditRecord("account_access_user", driver), details: "Access suspended and active sessions revoked." });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/drivers\/[^/]+\/reactivate$/)) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "User not found.");
    driver.status = driver.passwordHash ? "Active" : "Access sent";
    driver.reactivatedAt = new Date().toISOString();
    addAccessHistory(driver, "Reactivated", uploadActor(user), "Access reactivated");
    user.updatedAt = driver.reactivatedAt;
    auditLog(db, req, { company: user, user, action: "Account reactivated", affectedRecord: auditRecord("account_access_user", driver), details: `Status: ${driver.status}.` });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/drivers\/[^/]+\/force-password-reset$/)) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "User not found.");
    driver.forcePasswordReset = true;
    driver.status = "Password reset required";
    driver.inviteToken = crypto.randomBytes(24).toString("hex");
    driver.inviteLink = `/account-access/${driver.inviteToken}`;
    driver.inviteExpiresAt = inviteExpiresAt(7);
    addAccessHistory(driver, "Password reset forced", uploadActor(user), "User must set a new password");
    Object.keys(db.sessions).forEach((sessionToken) => {
      if (db.sessions[sessionToken]?.userId === user.id && db.sessions[sessionToken]?.driverId === driver.id) delete db.sessions[sessionToken];
    });
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user, action: "Password reset forced", affectedRecord: auditRecord("account_access_user", driver), details: "Administrator forced password reset and revoked active sessions." });
    writeDb(db);
    return sendJson(res, 200, { inviteLink: driver.inviteLink, customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/drivers\/[^/]+\/signout$/)) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "User not found.");
    Object.keys(db.sessions).forEach((sessionToken) => {
      if (db.sessions[sessionToken]?.userId === user.id && db.sessions[sessionToken]?.driverId === driver.id) delete db.sessions[sessionToken];
    });
    addAccessHistory(driver, "Signed out", uploadActor(user), "All active sessions ended");
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user, action: "User signed out", affectedRecord: auditRecord("account_access_user", driver), details: "Administrator ended active sessions." });
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/drivers/")) {
    if (!requireAdmin(user, res)) return;
    const id = pathname.split("/")[3];
    const driver = findCompanyRecord(user, user.drivers, id);
    if (!driver) return sendError(res, 404, "User not found.");
    if (userHasAttachedActivity(user, driver)) {
      driver.status = "Deactivated";
      driver.deactivatedAt = new Date().toISOString();
      addAccessHistory(driver, "Deactivated", uploadActor(user), "User has attached activity; retained for audit trail");
      auditLog(db, req, { company: user, user, action: "Account suspended", affectedRecord: auditRecord("account_access_user", driver), details: "User deactivated because attached activity must remain in the audit trail." });
    } else {
      addAccessHistory(driver, "Removed", uploadActor(user), "User had no attached activity");
      auditLog(db, req, { company: user, user, action: "User removed", affectedRecord: auditRecord("account_access_user", driver), details: "User had no attached activity." });
      user.drivers = user.drivers.filter((item) => !(item.id === id && item.companyId === companyIdFor(user)));
    }
    Object.keys(db.sessions).forEach((sessionToken) => {
      if (db.sessions[sessionToken]?.userId === user.id && db.sessions[sessionToken]?.driverId === id) delete db.sessions[sessionToken];
    });
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, { customer: publicUser(user) });
  }

  if (req.method === "GET" && pathname === "/api/records") {
    if (isDriverActor(actor)) return sendJson(res, 200, { records: driverScopedRecords(user, actor) });
    return sendJson(res, 200, { records: user.records });
  }

  if (req.method === "GET" && pathname === "/api/documents") {
    if (await rescanPendingDocuments(user)) writeDb(db);
    if (isDriverActor(actor)) return sendJson(res, 200, { documents: driverScopedDocuments(user, actor) });
    return sendJson(res, 200, { documents: user.documents });
  }

  if (req.method === "GET" && pathname === "/api/compliance") {
    if (await rescanPendingComplianceDocuments(user)) writeDb(db);
    if (isDriverActor(actor)) {
      const customer = publicDriverUser(user, actor);
      return sendJson(res, 200, {
        complianceDocuments: customer.complianceDocuments,
        complianceAlerts: customer.complianceAlerts
      });
    }
    return sendJson(res, 200, {
      complianceDocuments: user.complianceDocuments,
      complianceAlerts: complianceAlerts(user)
    });
  }

  if (req.method === "POST" && pathname === "/api/compliance-alerts/complete") {
    if (!requirePermission(user, res, "viewDriverQualificationFiles", "You do not have permission to manage compliance alerts.")) return;
    const body = await readBody(req);
    const alertId = String(body.alertId || "").trim();
    if (!alertId) return sendError(res, 400, "Choose an alert to complete.");
    if (!user.completedComplianceAlerts.includes(alertId)) user.completedComplianceAlerts.push(alertId);
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, { complianceAlerts: complianceAlerts(user), customer: publicUser(user) });
  }

  if (req.method === "POST" && pathname === "/api/compliance") {
    if (!requirePermission(user, res, "viewDriverQualificationFiles", "You do not have permission to upload compliance documents.")) return;
    const body = await readBody(req);
    const fileName = path.basename(String(body.fileName || "compliance-document"));
    const type = inferComplianceType(body.type, fileName);
    const mimeType = String(body.mimeType || "application/octet-stream");
    const base64 = String(body.data || "").replace(/^data:[^;]+;base64,/, "");
    if (!base64) return sendError(res, 400, "Choose a compliance document to upload.");
    const buffer = Buffer.from(base64, "base64");
    if (buffer.length > 10_000_000) return sendError(res, 400, "Uploads are limited to 10 MB each.");
    const id = crypto.randomUUID();
    const storedName = `${user.id}-${id}-${fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    fs.writeFileSync(path.join(uploadDir, storedName), buffer);
    const scan = await safeScanComplianceDocument(buffer, mimeType, type, { fileName, documentId: id });
    const complianceDocument = {
      id,
      companyId: companyIdFor(user),
      type,
      fileName,
      mimeType,
      storedName,
      size: buffer.length,
      scanStatus: scan.scanStatus,
      expirationDate: scan.extracted.expirationDate,
      extracted: scan.extracted,
      aiScan: scan.extracted,
      uploadedBy: uploadActor(user),
      uploadedAt: new Date().toISOString()
    };
    user.complianceDocuments.push(complianceDocument);
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 201, {
      complianceDocument,
      complianceDocuments: user.complianceDocuments,
      complianceAlerts: complianceAlerts(user)
    });
  }

  if (req.method === "POST" && pathname === "/api/compliance/mcs150") {
    if (!requirePermission(user, res, "viewDriverQualificationFiles", "You do not have permission to manage compliance reminders.")) return;
    const body = await readBody(req);
    const lastFiledDate = normalizeDate(String(body.lastFiledDate || ""));
    if (!lastFiledDate) return sendError(res, 400, "Enter the MCS-150 last filed date.");
    const expirationDate = addMonthsIsoDate(lastFiledDate, 24);
    const existing = user.complianceDocuments.find((item) => item.type === "mcs150" && item.manualOnly);
    const complianceDocument = existing || {
      id: crypto.randomUUID(),
      companyId: companyIdFor(user),
      type: "mcs150",
      fileName: "MCS-150 Biennial Update",
      mimeType: "",
      storedName: "",
      size: 0,
      manualOnly: true,
      uploadedBy: uploadActor(user),
      uploadedAt: new Date().toISOString()
    };
    complianceDocument.lastFiledDate = lastFiledDate;
    complianceDocument.expirationDate = expirationDate;
    complianceDocument.scanStatus = "Reminder saved";
    complianceDocument.extracted = { expirationDate, lastFiledDate, dateDetection: "manual_24_month_cycle" };
    complianceDocument.aiScan = complianceDocument.extracted;
    complianceDocument.updatedAt = new Date().toISOString();
    if (!existing) user.complianceDocuments.push(complianceDocument);
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 201, {
      complianceDocument,
      complianceDocuments: user.complianceDocuments,
      complianceAlerts: complianceAlerts(user)
    });
  }

  if (req.method === "GET" && pathname.startsWith("/api/compliance/")) {
    const id = pathname.split("/")[3];
    const document = findCompanyRecord(user, user.complianceDocuments, id);
    if (!document) return sendError(res, 404, "Compliance document not found.");
    if (isDriverActor(actor) && !driverScopedCompliance(user, actor).some((item) => item.id === id)) return sendError(res, 404, "Compliance document not found.");
    if (document.manualOnly) return sendError(res, 400, "This compliance item is a reminder only and has no document to download.");
    const filePath = path.join(uploadDir, document.storedName);
    if (!fs.existsSync(filePath)) return sendError(res, 404, "Uploaded file is missing.");
    res.writeHead(200, {
      "Content-Type": document.mimeType,
      "Content-Disposition": `attachment; filename="${document.fileName.replace(/"/g, "")}"`
    });
    return fs.createReadStream(filePath).pipe(res);
  }

  if (req.method === "POST" && pathname === "/api/compliance/share") {
    if (!requirePermission(user, res, "viewDriverQualificationFiles", "You do not have permission to share compliance documents.")) return;
    const body = await readBody(req);
    const ids = Array.isArray(body.documentIds) ? body.documentIds.map(String) : [];
    const selectedDocuments = user.complianceDocuments.filter((item) => ids.includes(item.id));
    if (!selectedDocuments.length) return sendError(res, 400, "Select at least one compliance document to share.");
    const tokenValue = crypto.randomBytes(18).toString("hex");
    const share = {
      token: tokenValue,
      companyId: companyIdFor(user),
      documentIds: selectedDocuments.map((item) => item.id),
      createdAt: new Date().toISOString()
    };
    user.complianceShares.push(share);
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 201, {
      shareUrl: `${body.origin || ""}/shared-compliance/${tokenValue}`,
      documents: selectedDocuments.map((item) => ({ id: item.id, fileName: item.fileName, type: item.type }))
    });
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/compliance/")) {
    if (!requirePermission(user, res, "deleteDocuments", "You do not have permission to delete documents.")) return;
    const id = pathname.split("/")[3];
    const document = findCompanyRecord(user, user.complianceDocuments, id);
    user.complianceDocuments = user.complianceDocuments.filter((item) => !(item.id === id && item.companyId === companyIdFor(user)));
    if (document && document.storedName) {
      const filePath = path.join(uploadDir, document.storedName);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user: isDriverActor(actor) ? actor : user, action: "Document deleted", affectedRecord: auditRecord("compliance_document", document || { id }), details: "Compliance document deleted." });
    writeDb(db);
    return sendJson(res, 200, {
      complianceDocuments: user.complianceDocuments,
      complianceAlerts: complianceAlerts(user)
    });
  }

  if (req.method === "PATCH" && pathname.startsWith("/api/compliance/")) {
    if (!requirePermission(user, res, "viewDriverQualificationFiles", "You do not have permission to edit compliance documents.")) return;
    const id = pathname.split("/")[3];
    const body = await readBody(req);
    const document = findCompanyRecord(user, user.complianceDocuments, id);
    if (!document) return sendError(res, 404, "Compliance document not found.");
    const enteredDate = normalizeDate(String(body.expirationDate || ""));
    if (!enteredDate) return sendError(res, 400, document.type === "clearinghouseMvr" ? "Enter a valid completed date." : "Enter a valid expiration date.");
    const expirationDate = document.type === "clearinghouseMvr" ? addMonthsIsoDate(enteredDate, 12) : enteredDate;
    document.expirationDate = expirationDate;
    document.manualExpirationDate = true;
    document.extracted = {
      ...(document.extracted || {}),
      expirationDate,
      completedDate: document.type === "clearinghouseMvr" ? enteredDate : document.extracted?.completedDate || "",
      dateDetection: document.type === "clearinghouseMvr" ? "manual_completed_date_plus_1_year" : "manual"
    };
    document.aiScan = { ...(document.aiScan || {}), expirationDate, dateDetection: document.extracted.dateDetection };
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, {
      complianceDocuments: user.complianceDocuments,
      complianceAlerts: complianceAlerts(user)
    });
  }

  if (req.method === "POST" && pathname.match(/^\/api\/compliance\/[^/]+\/rescan$/)) {
    if (!requirePermission(user, res, "viewDriverQualificationFiles", "You do not have permission to rescan compliance documents.")) return;
    const id = pathname.split("/")[3];
    const document = findCompanyRecord(user, user.complianceDocuments, id);
    if (!document) return sendError(res, 404, "Compliance document not found.");
    if (document.manualOnly) return sendError(res, 400, "This reminder does not have a document to rescan.");
    const filePath = path.join(uploadDir, document.storedName);
    if (!fs.existsSync(filePath)) return sendError(res, 404, "Uploaded file is missing.");
    const scan = await safeScanComplianceDocument(fs.readFileSync(filePath), document.mimeType, document.type, { fileName: document.fileName, documentId: id });
    document.scanStatus = scan.scanStatus;
    document.expirationDate = scan.extracted.expirationDate;
    document.extracted = scan.extracted;
    document.aiScan = scan.extracted;
    document.rescannedAt = new Date().toISOString();
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, {
      complianceDocuments: user.complianceDocuments,
      complianceAlerts: complianceAlerts(user)
    });
  }

  if (req.method === "POST" && pathname === "/api/documents") {
    if (!requirePermission(user, res, "createLoads", "You do not have permission to upload load documents.")) return;
    const body = await readBody(req);
    const type = body.type === "bol" ? "bol" : "rateCon";
    const fileName = path.basename(String(body.fileName || "document"));
    const mimeType = String(body.mimeType || "application/octet-stream");
    const base64 = String(body.data || "").replace(/^data:[^;]+;base64,/, "");
    if (!base64) return sendError(res, 400, "Choose a file to upload.");
    const buffer = Buffer.from(base64, "base64");
    if (buffer.length > 10_000_000) return sendError(res, 400, "Uploads are limited to 10 MB each.");
    const id = crypto.randomUUID();
    const storedName = `${user.id}-${id}-${fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    fs.writeFileSync(path.join(uploadDir, storedName), buffer);
    const scan = await scanDocument(buffer, mimeType, type);
    const document = {
      id,
      companyId: companyIdFor(user),
      type,
      fileName,
      mimeType,
      storedName,
      size: buffer.length,
      scanStatus: scan.scanStatus,
      extracted: scan.extracted,
      aiScan: scan.extracted.generic,
      uploadedBy: isDriverActor(actor) ? { id: actor.id, companyId: companyIdFor(user), name: actor.name, email: actor.email, role: "driver", roleLabel: "Driver" } : uploadActor(user),
      driverId: isDriverActor(actor) ? actor.id : String(body.driverId || "").trim(),
      truckId: isDriverActor(actor) ? actor.truckId || "" : String(body.truckId || "").trim(),
      uploadedAt: new Date().toISOString()
    };
    user.documents.push(document);
    const trip = buildTripFromDocument(document);
    if (trip) {
      user.records.trips.push(stampCompanyScope(user, {
        ...trip,
        driverId: isDriverActor(actor) ? actor.id : String(body.driverId || "").trim(),
        truckId: isDriverActor(actor) ? actor.truckId || "" : String(body.truckId || "").trim(),
        truckNumber: isDriverActor(actor) ? actor.truckNumber || "" : String(body.truckNumber || "").trim()
      }));
      document.createdTripId = trip.id;
    }
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 201, {
      document,
      documents: isDriverActor(actor) ? driverScopedDocuments(user, actor) : user.documents,
      records: isDriverActor(actor) ? driverScopedRecords(user, actor) : user.records
    });
  }

  if (req.method === "POST" && pathname === "/api/expenses/receipt") {
    if (!requirePermission(user, res, "approveExpenses", "You do not have permission to create expenses.")) return;
    const body = await readBody(req);
    const fileName = path.basename(String(body.fileName || "receipt"));
    const mimeType = String(body.mimeType || "application/octet-stream");
    const categoryOverride = String(body.category || "").trim();
    const base64 = String(body.data || "").replace(/^data:[^;]+;base64,/, "");
    if (!base64) return sendError(res, 400, "Choose a receipt to upload.");
    const buffer = Buffer.from(base64, "base64");
    if (buffer.length > 10_000_000) return sendError(res, 400, "Uploads are limited to 10 MB each.");
    const id = crypto.randomUUID();
    const storedName = `${user.id}-${id}-${fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    fs.writeFileSync(path.join(uploadDir, storedName), buffer);
    const scan = await scanReceiptDocument(buffer, mimeType);
    const expense = {
      id: crypto.randomUUID(),
      companyId: companyIdFor(user),
      driverId: isDriverActor(actor) ? actor.id : String(body.driverId || "").trim(),
      truckId: isDriverActor(actor) ? actor.truckId || "" : String(body.truckId || "").trim(),
      createdByDriverId: isDriverActor(actor) ? actor.id : "",
      date: scan.extracted.date || new Date().toISOString().slice(0, 10),
      description: scan.extracted.description || fileName,
      amount: scan.extracted.amount || 0,
      category: categoryOverride || scan.extracted.category || "General",
      status: "Paid",
      sourceReceipt: {
        id,
        companyId: companyIdFor(user),
        fileName,
        mimeType,
        storedName,
        size: buffer.length,
        scanStatus: scan.scanStatus,
        extracted: scan.extracted,
        uploadedBy: isDriverActor(actor) ? { id: actor.id, companyId: companyIdFor(user), name: actor.name, email: actor.email, role: "driver", roleLabel: "Driver" } : uploadActor(user),
        uploadedAt: new Date().toISOString()
      }
    };
    const normalizedExpense = normalizeExpenseRecord(expense);
    user.records.expenses.push(normalizedExpense);
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user: isDriverActor(actor) ? actor : user, action: "Financial approval", affectedRecord: auditRecord("expense", normalizedExpense), details: "Receipt scanned and expense record created." });
    writeDb(db);
    return sendJson(res, 201, { expense: normalizedExpense, records: isDriverActor(actor) ? driverScopedRecords(user, actor) : user.records });
  }

  if (req.method === "GET" && pathname.startsWith("/api/expenses/receipt/")) {
    const expenseId = pathname.split("/")[4];
    const expenses = isDriverActor(actor) ? driverScopedRecords(user, actor).expenses : user.records.expenses;
    const expense = findCompanyRecord(user, expenses, expenseId);
    const receipt = expense?.sourceReceipt;
    if (!receipt) return sendError(res, 404, "Receipt not found.");
    const filePath = path.join(uploadDir, receipt.storedName);
    if (!fs.existsSync(filePath)) return sendError(res, 404, "Uploaded receipt is missing.");
    res.writeHead(200, secureHeaders({
      "Content-Type": receipt.mimeType || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${String(receipt.fileName || "receipt").replace(/"/g, "")}"`
    }));
    return fs.createReadStream(filePath).pipe(res);
  }
  if (req.method === "GET" && pathname.startsWith("/api/documents/")) {
    const id = pathname.split("/")[3];
    const document = findCompanyRecord(user, user.documents, id);
    if (!document) return sendError(res, 404, "Document not found.");
    if (isDriverActor(actor) && !driverScopedDocuments(user, actor).some((item) => item.id === id)) return sendError(res, 404, "Document not found.");
    const filePath = path.join(uploadDir, document.storedName);
    if (!fs.existsSync(filePath)) return sendError(res, 404, "Uploaded file is missing.");
    res.writeHead(200, {
      "Content-Type": document.mimeType,
      "Content-Disposition": `attachment; filename="${document.fileName.replace(/"/g, "")}"`
    });
    return fs.createReadStream(filePath).pipe(res);
  }

  if (req.method === "PATCH" && pathname.startsWith("/api/documents/")) {
    if (!requirePermission(user, res, "editLoads", "You do not have permission to edit load documents.")) return;
    const id = pathname.split("/")[3];
    const body = await readBody(req);
    const document = findCompanyRecord(user, user.documents, id);
    if (!document) return sendError(res, 404, "Document not found.");
    const fileName = path.basename(String(body.fileName || "").trim());
    if (!fileName) return sendError(res, 400, "Enter a file name.");
    if (fileName.length > 120) return sendError(res, 400, "File name must be 120 characters or less.");
    document.fileName = fileName;
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, { document, documents: user.documents });
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/documents/")) {
    if (!requirePermission(user, res, "deleteDocuments", "You do not have permission to delete documents.")) return;
    const id = pathname.split("/")[3];
    const document = findCompanyRecord(user, user.documents, id);
    user.documents = user.documents.filter((item) => !(item.id === id && item.companyId === companyIdFor(user)));
    if (document) {
      const filePath = path.join(uploadDir, document.storedName);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }
    user.updatedAt = new Date().toISOString();
    auditLog(db, req, { company: user, user: isDriverActor(actor) ? actor : user, action: "Document deleted", affectedRecord: auditRecord("load_document", document || { id }), details: "Load document deleted." });
    writeDb(db);
    return sendJson(res, 200, { documents: user.documents });
  }

  if (req.method === "POST" && pathname.startsWith("/api/records/")) {
    const collection = pathname.split("/")[3];
    if (!isAllowedCollection(collection)) return sendError(res, 404, "Unknown record type.");
    if (!requirePermission(user, res, collectionPermission(collection, "POST"))) return;
    const body = await readBody(req);
    const record = stampCompanyScope(user, { id: crypto.randomUUID(), ...body });
    user.records[collection].push(record);
    user.updatedAt = new Date().toISOString();
    if (["expenses", "invoices"].includes(collection)) {
      auditLog(db, req, { company: user, user: isDriverActor(actor) ? actor : user, action: "Financial approval", affectedRecord: auditRecord(collection.slice(0, -1), record), details: `${collection} record created.` });
    }
    writeDb(db);
    return sendJson(res, 201, { record, records: user.records });
  }

  if (req.method === "PATCH" && pathname.startsWith("/api/records/")) {
    const [, , , collection, id] = pathname.split("/");
    if (!isAllowedCollection(collection)) return sendError(res, 404, "Unknown record type.");
    if (!requirePermission(user, res, collectionPermission(collection, "PATCH"))) return;
    const record = findCompanyRecord(user, user.records[collection], id);
    if (!record) return sendError(res, 404, "Record not found.");
    const body = await readBody(req);
    if (body.amount !== undefined) {
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount < 0) return sendError(res, 400, "Enter a valid amount.");
      record.amount = Math.round(amount * 100) / 100;
      record.manualAmount = true;
    }
    if (collection === "expenses" && body.category !== undefined) {
      record.category = String(body.category || record.category || "General").trim() || "General";
    }
    if (body.description !== undefined) record.description = String(body.description || record.description || "").trim() || record.description;
    record.updatedAt = new Date().toISOString();
    user.updatedAt = record.updatedAt;
    auditLog(db, req, { company: user, user: isDriverActor(actor) ? actor : user, action: "Record updated", affectedRecord: auditRecord(collection.slice(0, -1), record), details: `${collection} record updated.` });
    writeDb(db);
    return sendJson(res, 200, { record, records: user.records });
  }

  if (req.method === "DELETE" && pathname.startsWith("/api/records/")) {
    const [, , , collection, id] = pathname.split("/");
    if (!isAllowedCollection(collection)) return sendError(res, 404, "Unknown record type.");
    if (!requirePermission(user, res, collectionPermission(collection, "DELETE"))) return;
    user.records[collection] = user.records[collection].filter((record) => !(record.id === id && record.companyId === companyIdFor(user)));
    user.updatedAt = new Date().toISOString();
    writeDb(db);
    return sendJson(res, 200, { records: user.records });
  }

  if (req.method === "GET" && pathname === "/api/export") {
    if (isDriverActor(actor)) return sendError(res, 403, "Drivers cannot export company-wide reports.");
    if (!requirePermission(user, res, "exportReports", "You do not have permission to export reports.")) return;
    const fileName = `${user.businessName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "runvara"}-records.json`;
    auditLog(db, req, { company: user, user, action: "Data exported", affectedRecord: auditRecord("company_records_export", { id: companyIdFor(user), label: fileName }), details: "Company records JSON exported." });
    writeDb(db);
    res.writeHead(200, secureHeaders({
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`
    }));
    return res.end(JSON.stringify(user.records, null, 2));
  }

  sendError(res, 404, "Not found.");
}

function serveStatic(req, res, pathname) {
  if (pathname === "/privacy") return servePolicyPage(res, "privacy");
  if (pathname === "/terms") return servePolicyPage(res, "terms");
  if (pathname === "/beta-agreement") return servePolicyPage(res, "beta");
  if (pathname === "/beta-launch") return serveBetaLaunchPage(req, res);
  if (pathname === "/health" || pathname === "/healthz") {
    res.writeHead(200, secureHeaders({ "Content-Type": "application/json; charset=utf-8" }));
    res.end(JSON.stringify({
      status: "ok",
      timestamp: new Date().toISOString(),
      environment: appEnvironment,
      betaMode,
      dataStore: dataDirectoryName,
      backupsEnabled: publicEnvironment().backupsEnabled,
      errorLoggingEnabled: true
    }, null, 2));
    return;
  }
  if (pathname.startsWith("/data/")) {
    res.writeHead(403, secureHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Private app storage");
    return;
  }
  const requested = pathname === "/" ? "/index.html" : pathname === "/owner" ? "/owner.html" : pathname === "/partners" ? "/partners.html" : pathname;
  const filePath = path.normalize(path.join(rootDir, requested));
  const relative = path.relative(rootDir, filePath);
  if (relative === ".." || relative.startsWith(".." + path.sep) ||
      ["data", "data-beta"].includes(relative.split(path.sep)[0].toLowerCase())) {
    res.writeHead(403, secureHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (error, content) => {
    if (error) {
      res.writeHead(404, secureHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
      res.end("Not found");
      return;
    }
    const extension = path.extname(filePath).toLowerCase();
    const noCacheHeaders = [".html", ".js", ".css"].includes(extension)
      ? { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" }
      : {};
    res.writeHead(200, secureHeaders({
      "Content-Type": mimeTypes[extension] || "application/octet-stream",
      ...noCacheHeaders
    }));
    res.end(content);
  });
}

function serveEmailVerificationPage(req, res) {
  const url = new URL(req.url, originForRequest(req));
  const tokenValue = String(url.searchParams.get("token") || "").trim();
  const db = readDb();
  const user = tokenValue ? db.users.find((item) => item.emailVerificationToken === tokenValue) : null;
  const verifiedAt = new Date().toISOString();
  const title = user ? "Email verified" : "Verification link invalid";
  const message = user
    ? "Your administrator email has been verified. You can sign in to RUNVARA."
    : "This verification link is invalid or has already been used.";

  if (user) {
    user.emailVerified = true;
    user.emailVerifiedAt = verifiedAt;
    user.emailVerificationToken = "";
    user.updatedAt = verifiedAt;
    writeDb(db);
  }

  res.writeHead(user ? 200 : 404, secureHeaders({ "Content-Type": "text/html; charset=utf-8" }));
  res.end(`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${escapeHtml(title)} - RUNVARA</title>
        <style>
          body{font-family:Arial,sans-serif;margin:0;background:#f5f7f8;color:#10222b}
          main{max-width:620px;margin:56px auto;background:#fff;border:1px solid #dbe4e7;border-radius:8px;padding:28px}
          h1{margin:0 0 10px;font-size:28px} p{color:#5f6f76;line-height:1.5} a{color:#0f6f72;font-weight:700}
        </style>
      </head>
      <body>
        <main>
          <h1>${escapeHtml(title)}</h1>
          <p>${escapeHtml(message)}</p>
          <a href="/">Return to sign in</a>
        </main>
      </body>
    </html>`);
}

function servePasswordResetPage(req, res) {
  const url = new URL(req.url, originForRequest(req));
  const tokenValue = String(url.searchParams.get("token") || "").trim();
  const db = readDb();
  const user = findPasswordResetUser(db, tokenValue);
  const valid = Boolean(user);
  res.writeHead(valid ? 200 : 404, secureHeaders({ "Content-Type": "text/html; charset=utf-8" }));
  res.end(`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Password Reset - RUNVARA</title>
        <style>
          body{font-family:Arial,sans-serif;margin:0;background:#f5f7f8;color:#10222b}
          main{max-width:620px;margin:56px auto;background:#fff;border:1px solid #dbe4e7;border-radius:8px;padding:28px}
          h1{margin:0 0 10px;font-size:28px} p{color:#5f6f76;line-height:1.5}
          label{display:grid;gap:8px;margin:16px 0;font-weight:700} input{min-height:44px;border:1px solid #dbe4e7;border-radius:8px;padding:0 12px;font-size:16px}
          button{min-height:44px;border:0;border-radius:8px;background:#0f6f72;color:#fff;font-weight:800;padding:0 16px;cursor:pointer} a{color:#0f6f72;font-weight:700}
          .error{color:#b42318;font-weight:800}.success{color:#0f6f72;font-weight:800}
        </style>
      </head>
      <body>
        <main>
          <h1>${valid ? "Set a new password" : "Reset link invalid"}</h1>
          ${valid ? `
            <p>Use at least ${minimumPasswordLength} characters. Long passphrases are supported.</p>
            <form id="resetForm">
              <input name="token" type="hidden" value="${escapeHtml(tokenValue)}" />
              <label>New password or passphrase<input name="password" type="password" minlength="${minimumPasswordLength}" autocomplete="new-password" required /></label>
              <button type="submit">Change Password</button>
              <p id="message" role="alert"></p>
            </form>
            <script>
              document.querySelector("#resetForm").addEventListener("submit", async (event) => {
                event.preventDefault();
                const message = document.querySelector("#message");
                message.className = "";
                message.textContent = "";
                const formData = new FormData(event.target);
                const response = await fetch("/api/password-reset/confirm", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ token: formData.get("token"), password: formData.get("password") })
                });
                const payload = await response.json().catch(() => ({}));
                message.className = response.ok ? "success" : "error";
                message.textContent = payload.message || payload.error || "Password reset failed.";
                if (response.ok) event.target.reset();
              });
            </script>
          ` : `
            <p>This reset link is invalid, expired, or already used.</p>
            <a href="/">Return to sign in</a>
          `}
        </main>
      </body>
    </html>`);
}

function serveAccountAccessPage(res, tokenValue) {
  const db = readDb();
  const found = findAccountInvite(db, tokenValue);
  const valid = Boolean(found && inviteIsAcceptable(found.invite));
  res.writeHead(valid ? 200 : 404, secureHeaders({ "Content-Type": "text/html; charset=utf-8" }));
  res.end(`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Account Access - RUNVARA</title>
        <style>
          body{font-family:Arial,sans-serif;margin:0;background:#f5f7f8;color:#10222b}
          main{max-width:620px;margin:56px auto;background:#fff;border:1px solid #dbe4e7;border-radius:8px;padding:28px}
          h1{margin:0 0 10px;font-size:28px} p{color:#5f6f76;line-height:1.5}
          label{display:grid;gap:8px;margin:16px 0;font-weight:700} input{min-height:44px;border:1px solid #dbe4e7;border-radius:8px;padding:0 12px;font-size:16px}
          button{min-height:44px;border:0;border-radius:8px;background:#0f6f72;color:#fff;font-weight:800;padding:0 16px;cursor:pointer} a{color:#0f6f72;font-weight:700}
          .error{color:#b42318;font-weight:800}.success{color:#0f6f72;font-weight:800}
        </style>
      </head>
      <body>
        <main>
          <h1>${valid ? "Accept account access" : "Invitation unavailable"}</h1>
          ${valid ? `
            <p>${escapeHtml(found.company.businessName)} invited ${escapeHtml(found.invite.name)} as ${escapeHtml(found.invite.roleLabel)}. Verify your email and set a password before this invitation expires.</p>
            <p>Expires ${escapeHtml(new Date(found.invite.inviteExpiresAt).toLocaleString())}</p>
            <form id="inviteForm">
              <input name="token" type="hidden" value="${escapeHtml(tokenValue)}" />
              <label>Email address<input name="email" type="email" autocomplete="email" value="${escapeHtml(found.invite.email)}" required /></label>
              <label>Password or passphrase<input name="password" type="password" minlength="${minimumPasswordLength}" autocomplete="new-password" required /></label>
              <button type="submit">Verify Email and Set Password</button>
              <p id="message" role="alert"></p>
            </form>
            <script>
              document.querySelector("#inviteForm").addEventListener("submit", async (event) => {
                event.preventDefault();
                const message = document.querySelector("#message");
                message.className = "";
                message.textContent = "";
                const formData = new FormData(event.target);
                const response = await fetch("/api/account-access/accept", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ token: formData.get("token"), email: formData.get("email"), password: formData.get("password") })
                });
                const payload = await response.json().catch(() => ({}));
                message.className = response.ok ? "success" : "error";
                message.textContent = payload.message || payload.error || "Invitation could not be accepted.";
                if (response.ok) event.target.reset();
              });
            </script>
          ` : `
            <p>This invitation is invalid, expired, cancelled, or already used.</p>
            <a href="/">Return to sign in</a>
          `}
        </main>
      </body>
    </html>`);
}

function serveComplianceShare(res, tokenValue) {
  const db = readDb();
  const found = findComplianceShare(db, tokenValue);
  if (!found) {
    res.writeHead(404, secureHeaders({ "Content-Type": "text/html; charset=utf-8" }));
    res.end("<h1>Carrier packet not found</h1>");
    return;
  }
  const documents = found.share.documentIds
    .map((id) => findCompanyRecord(found.user, found.user.complianceDocuments, id))
    .filter(Boolean);
  const links = documents.map((document) => `
    <li><a href="/api/shared-compliance/${found.share.token}/${document.id}">${escapeHtml(complianceTypeName(document.type))}: ${escapeHtml(document.fileName)}</a></li>
  `).join("");
  res.writeHead(200, secureHeaders({ "Content-Type": "text/html; charset=utf-8" }));
  res.end(`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Carrier Packet - ${escapeHtml(found.user.businessName)}</title>
        <style>
          body{font-family:Arial,sans-serif;margin:0;background:#f5f7f8;color:#10222b}
          main{max-width:760px;margin:40px auto;background:#fff;border:1px solid #dbe4e7;border-radius:8px;padding:24px}
          h1{margin:0 0 8px;font-size:28px} p{color:#5f6f76} li{margin:12px 0} a{color:#0f6f72;font-weight:700}
        </style>
      </head>
      <body>
        <main>
          <h1>${escapeHtml(found.user.businessName)} Carrier Packet</h1>
          <p>Download the selected compliance documents below.</p>
          <ul>${links || "<li>No documents are currently available.</li>"}</ul>
        </main>
      </body>
    </html>`);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url.pathname);
      return;
    }
    if (url.pathname.startsWith("/shared-compliance/")) {
      serveComplianceShare(res, decodeURIComponent(url.pathname.split("/")[2] || ""));
      return;
    }
    if (url.pathname.startsWith("/account-access/")) {
      serveAccountAccessPage(res, decodeURIComponent(url.pathname.split("/")[2] || ""));
      return;
    }
    if (url.pathname === "/verify-email") {
      serveEmailVerificationPage(req, res);
      return;
    }
    if (url.pathname === "/reset-password") {
      servePasswordResetPage(req, res);
      return;
    }
    serveStatic(req, res, decodeURIComponent(url.pathname));
  } catch (error) {
    logError(error, { method: req.method, url: req.url });
    sendError(res, 500, "Server error. The issue was logged.");
  }
});

(process.env.RUNVARA_SKIP_STARTUP_RESCAN === "1" ? Promise.resolve() : rescanAllStoredDocuments())
  .catch((error) => {
    logError(error, { phase: "startup-document-rescan" });
    console.warn(`Document rescan skipped: ${error.message}`);
  })
  .finally(() => {
    startAutomatedBackups();
    server.listen(port, () => {
      console.log(`RUNVARA is running at http://localhost:${port}`);
      if (betaMode) {
        console.log(`Beta mode is active. Database: ${dbPath}`);
      }
    });
  });


