import mongoose from "mongoose";
import {
  EventModel as Event,
  PaymentModel as Payment,
  PaymentRequestModel as PaymentRequest,
} from "../../models/index.js";
import { syncEventPaymentPolicy } from "./syncEventPaymentPolicy.js";
import { netRecordedPayments } from "./paymentLedger.js";
import { ensurePaymentReceipt } from "./paymentReceipts.js";
import { logActivity } from "./logActivity.js";

const validId = (value) => mongoose.isValidObjectId(value);

export async function resolveStripeAssociation(intent, { expectedEventId } = {}) {
  const requestId = intent.metadata?.paymentRequestId;
  const paymentRequest = requestId && validId(requestId)
    ? await PaymentRequest.findById(requestId).lean()
    : await PaymentRequest.findOne({ stripePaymentIntentId: intent.id, provider: "stripe" }).lean();
  const candidates = new Set(
    [paymentRequest?.event, intent.metadata?.eventId, expectedEventId]
      .filter(Boolean)
      .map(String)
  );
  if (requestId && !paymentRequest) throw Object.assign(new Error("Stripe payment request not found."), { code: "UNMATCHED" });
  if (candidates.size !== 1) throw Object.assign(new Error("Stripe transaction association is missing or ambiguous."), { code: "AMBIGUOUS" });
  const eventId = [...candidates][0];
  if (!validId(eventId) || !(await Event.exists({ _id: eventId }))) {
    throw Object.assign(new Error("Stripe payment event not found."), { code: "UNMATCHED" });
  }
  return { eventId, paymentRequest };
}

async function stripeFeeSnapshot(stripe, intent) {
  const chargeId = typeof intent.latest_charge === "string" ? intent.latest_charge : intent.latest_charge?.id;
  if (!chargeId) return { chargeId: "", feeCents: 0, netCents: intent.amount_received };
  try {
    const charge = await stripe.charges.retrieve(chargeId, { expand: ["balance_transaction"] });
    const balance = charge.balance_transaction;
    return {
      chargeId,
      feeCents: typeof balance === "object" ? Number(balance.fee) || 0 : 0,
      netCents: typeof balance === "object" ? Number(balance.net) : intent.amount_received,
    };
  } catch {
    return { chargeId, feeCents: 0, netCents: intent.amount_received };
  }
}

export function buildStripeSettlementUpdate({
  intent,
  eventId,
  paymentRequest,
  fees,
  checkoutSessionId,
  webhookEventId,
}) {
  return {
    $setOnInsert: {
      event: eventId,
      ...(paymentRequest ? { paymentRequest: paymentRequest._id } : {}),
      method: "stripe",
      reference: fees.chargeId || intent.id,
      receivedAt: new Date((intent.created || Math.floor(Date.now() / 1000)) * 1000),
    },
    $set: {
      status: "recorded",
      amount: intent.amount_received / 100,
      amountCents: intent.amount_received,
      "stripe.paymentIntentId": intent.id,
      "stripe.chargeId": fees.chargeId,
      "stripe.customerId": typeof intent.customer === "string" ? intent.customer : intent.customer?.id || "",
      "stripe.currency": String(intent.currency).toLowerCase(),
      "stripe.feeCents": fees.feeCents,
      "stripe.netCents": fees.netCents,
      ...(checkoutSessionId ? { "stripe.checkoutSessionId": checkoutSessionId } : {}),
    },
    ...(webhookEventId ? { $addToSet: { "stripe.webhookEventIds": webhookEventId } } : {}),
  };
}

export async function reconcileSucceededIntent({
  stripe,
  intent,
  checkoutSessionId,
  webhookEventId,
  expectedEventId,
  actor,
  deliverReceipt = true,
}) {
  if (intent.status !== "succeeded") throw new Error("Stripe intent not settled.");
  if (String(intent.currency).toLowerCase() !== "usd" || !Number.isSafeInteger(intent.amount_received) || intent.amount_received <= 0) {
    throw new Error("Invalid Stripe settlement.");
  }
  const { eventId, paymentRequest } = await resolveStripeAssociation(intent, { expectedEventId });
  const fees = await stripeFeeSnapshot(stripe, intent);
  const update = buildStripeSettlementUpdate({
    intent, eventId, paymentRequest, fees, checkoutSessionId, webhookEventId,
  });
  const payment = await Payment.findOneAndUpdate(
    { "stripe.paymentIntentId": intent.id }, update, { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  if (paymentRequest) {
    const paid = await netRecordedPayments(eventId, { paymentRequest: paymentRequest._id });
    if (Math.round(paid * 100) >= Math.round(paymentRequest.amountRequested * 100)) {
      await PaymentRequest.updateOne(
        { _id: paymentRequest._id },
        { $set: { status: "completed", stripePaymentIntentId: intent.id, ...(checkoutSessionId ? { stripeCheckoutSessionId: checkoutSessionId } : {}) } }
      );
    }
  }
  await syncEventPaymentPolicy(eventId);
  await logActivity({
    action: "upsert", target: { model: "Event", id: eventId }, actor,
    summary: "Successful payment received",
    context: { transactionReference: fees.chargeId || intent.id, webhookEventId },
  }, { failSilently: true });
  await ensurePaymentReceipt(payment._id, { deliver: deliverReceipt, actor });
  return { payment, eventId, paymentRequest };
}

export async function reconcileEventWithStripe({ stripe, eventId, actor, deliverReceipt = true }) {
  const event = await Event.findById(eventId).lean();
  if (!event) throw Object.assign(new Error("Event not found."), { statusCode: 404 });
  const requests = await PaymentRequest.find({ event: eventId, provider: "stripe" }).lean();
  const intentIds = new Set(requests.map((row) => row.stripePaymentIntentId).filter(Boolean));
  const sessionIds = requests.map((row) => row.stripeCheckoutSessionId).filter(Boolean);
  for (const sessionId of sessionIds) {
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.payment_intent) intentIds.add(typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent.id);
  }
  // Metadata search recovers intents whose webhook arrived before the local
  // request was updated (or whose request link was created by an older app).
  // Amount-only matching is deliberately forbidden.
  if (stripe.paymentIntents.search) {
    const page = await stripe.paymentIntents.search({
      query: `metadata['eventId']:'${String(eventId)}'`,
      limit: 100,
    });
    page.data.forEach((intent) => intentIds.add(intent.id));
  }
  const results = [];
  const discrepancies = [];
  for (const intentId of intentIds) {
    const intent = await stripe.paymentIntents.retrieve(intentId);
    if (intent.status !== "succeeded") {
      discrepancies.push({ paymentIntentId: intent.id, reason: `status:${intent.status}` });
      continue;
    }
    try {
      const result = await reconcileSucceededIntent({ stripe, intent, expectedEventId: eventId, actor, deliverReceipt });
      results.push(String(result.payment._id));
    } catch (error) {
      discrepancies.push({ paymentIntentId: intent.id, reason: error.message });
    }
  }
  await logActivity({
    action: discrepancies.length ? "other" : "update", target: { model: "Event", id: eventId }, actor,
    summary: discrepancies.length ? "Payment discrepancy detected" : "Payment synchronization completed",
    context: { transactionReferences: [...intentIds], discrepancies },
  }, { failSilently: true });
  return { reconciled: results.length, paymentIds: results, discrepancies };
}
