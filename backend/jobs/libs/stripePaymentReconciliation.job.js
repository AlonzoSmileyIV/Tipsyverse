import cron from "node-cron";
import Stripe from "stripe";
import { PaymentRequestModel as PaymentRequest } from "../../models/index.js";
import { reconcileEventWithStripe } from "../../utils/libs/stripeReconciliation.js";

export async function reconcileUnresolvedStripePayments() {
  if (String(process.env.STRIPE_ENABLED).toLowerCase() !== "true" || !process.env.STRIPE_SECRET_KEY) return;
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const unresolved = await PaymentRequest.find({
    provider: "stripe",
    status: { $in: ["sent", "failed"] },
    $or: [
      { stripePaymentIntentId: { $exists: true, $ne: "" } },
      { stripeCheckoutSessionId: { $exists: true, $ne: "" } },
    ],
  }).select("event").limit(100).lean();
  for (const eventId of new Set(unresolved.map((row) => String(row.event)))) {
    try {
      await reconcileEventWithStripe({
        stripe, eventId, deliverReceipt: true,
        actor: { type: "Cron", label: { fullName: "Stripe reconciliation" } },
      });
    } catch (error) {
      console.error("Stripe background reconciliation failed:", eventId, error.message);
    }
  }
}

export default function stripePaymentReconciliationJob() {
  return cron.schedule("*/15 * * * *", reconcileUnresolvedStripePayments);
}
