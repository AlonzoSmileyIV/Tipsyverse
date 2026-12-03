import Stripe from "stripe";
import { UserModel as User } from "../../models/index.js";
import { publicAppUrl } from "../../utils/libs/publicAppUrl.js";

let stripeFactory = (secret) => new Stripe(secret);
export const setStripeConnectFactoryForTests = (factory) => {
  stripeFactory = factory || ((secret) => new Stripe(secret));
};

const stripeClient = () => {
  if (
    String(process.env.STRIPE_ENABLED).toLowerCase() !== "true" ||
    !process.env.STRIPE_SECRET_KEY
  ) {
    return null;
  }
  return stripeFactory(process.env.STRIPE_SECRET_KEY);
};

export const connectStateFromAccount = (account = {}) => {
  const requirementsDue = [
    ...(account.requirements?.currently_due || []),
    ...(account.requirements?.past_due || []),
  ].filter((value, index, all) => value && all.indexOf(value) === index);
  const payoutsEnabled = account.payouts_enabled === true;
  const detailsSubmitted = account.details_submitted === true;
  const disabledReason = account.requirements?.disabled_reason || "";
  const status = payoutsEnabled
    ? "enabled"
    : disabledReason || account.requirements?.past_due?.length
      ? "restricted"
      : detailsSubmitted
        ? "pending"
        : "pending";

  return {
    status,
    detailsSubmitted,
    payoutsEnabled,
    chargesEnabled: account.charges_enabled === true,
    requirementsDue,
    updatedAt: new Date(),
  };
};

const publicConnectState = (state = {}) => ({
  status: state.status || "not_started",
  detailsSubmitted: state.detailsSubmitted === true,
  payoutsEnabled: state.payoutsEnabled === true,
  chargesEnabled: state.chargesEnabled === true,
  requirementsDue: Array.isArray(state.requirementsDue)
    ? state.requirementsDue
    : [],
  updatedAt: state.updatedAt || null,
});

export const CONNECT_ACCOUNT_SELECT =
  "+bartenderProfile.stripeConnect.accountId";

const loadUser = (userId) =>
  User.findById(userId)
    // The rest of the user document is selected normally. Selecting both the
    // parent `bartenderProfile` path and this hidden child causes MongoDB to
    // reject the projection as a path collision.
    .select(CONNECT_ACCOUNT_SELECT)
    .exec();

const ensureBartenderProfile = (user) => {
  if (!user.bartenderProfile) {
    user.bartenderProfile = {
      status: user.role === "employee" ? "approved" : "applicant",
      licenses: [],
    };
  }
};

const saveAccountState = async (user, account) => {
  ensureBartenderProfile(user);
  user.bartenderProfile.stripeConnect = {
    accountId: account.id,
    ...connectStateFromAccount(account),
  };
  user.markModified("bartenderProfile.stripeConnect");
  await user.save({ validateModifiedOnly: true });
  return publicConnectState(user.bartenderProfile.stripeConnect);
};

const getAccount = async (stripe, user) => {
  const accountId = user.bartenderProfile?.stripeConnect?.accountId;
  if (accountId) return stripe.accounts.retrieve(accountId);

  const account = await stripe.accounts.create(
    {
      type: "express",
      country: process.env.STRIPE_CONNECT_COUNTRY || "US",
      email: user.email,
      business_type: "individual",
      capabilities: { transfers: { requested: true } },
      business_profile: {
        product_description: "Bartending services provided through Tipsyverse",
      },
      metadata: { tipsyverseUserId: String(user._id) },
    },
    { idempotencyKey: `tipsyverse-connect-account-${user._id}` }
  );
  await saveAccountState(user, account);
  return account;
};

const unavailable = (res) =>
  res.status(503).json({
    success: false,
    message: "Stripe Connect is not configured for this environment.",
  });

const stripeConnectCtrl = {
  getStatus: async (req, res) => {
    try {
      const user = await loadUser(req.user?.id || req.user?._id);
      if (!user) return res.status(404).json({ message: "User not found." });
      const accountId = user.bartenderProfile?.stripeConnect?.accountId;
      if (!accountId) {
        return res.json({ success: true, data: publicConnectState() });
      }
      const stripe = stripeClient();
      if (!stripe) return unavailable(res);
      const state = await saveAccountState(
        user,
        await stripe.accounts.retrieve(accountId)
      );
      return res.json({ success: true, data: state });
    } catch (error) {
      console.error("Stripe Connect status failed:", error);
      return res.status(error.statusCode || 502).json({
        success: false,
        message: "Unable to retrieve payout setup status.",
      });
    }
  },

  createOnboardingLink: async (req, res) => {
    try {
      const stripe = stripeClient();
      if (!stripe) return unavailable(res);
      const user = await loadUser(req.user?.id || req.user?._id);
      if (!user) return res.status(404).json({ message: "User not found." });
      const account = await getAccount(stripe, user);
      const baseUrl = publicAppUrl();
      const link = await stripe.accountLinks.create({
        account: account.id,
        refresh_url: `${baseUrl}/bartend/earnings?stripe_connect=refresh`,
        return_url: `${baseUrl}/bartend/earnings?stripe_connect=return`,
        type: "account_onboarding",
        collection_options: { fields: "eventually_due" },
      });
      await req.logActivity?.({
        action: "update",
        target: { model: "User", id: user._id },
        summary: "Started Stripe Connect payout onboarding",
      });
      return res.json({ success: true, data: { url: link.url } });
    } catch (error) {
      console.error("Stripe Connect onboarding failed:", error);
      return res.status(error.statusCode || 502).json({
        success: false,
        message: "Unable to start Stripe payout setup.",
      });
    }
  },

  createDashboardLink: async (req, res) => {
    try {
      const stripe = stripeClient();
      if (!stripe) return unavailable(res);
      const user = await loadUser(req.user?.id || req.user?._id);
      const accountId = user?.bartenderProfile?.stripeConnect?.accountId;
      if (!user || !accountId) {
        return res.status(409).json({
          success: false,
          message: "Complete Stripe payout setup first.",
        });
      }
      const link = await stripe.accounts.createLoginLink(accountId);
      return res.json({ success: true, data: { url: link.url } });
    } catch (error) {
      console.error("Stripe Connect dashboard link failed:", error);
      return res.status(error.statusCode || 502).json({
        success: false,
        message: "Unable to open Stripe payout settings.",
      });
    }
  },
};

export default stripeConnectCtrl;
