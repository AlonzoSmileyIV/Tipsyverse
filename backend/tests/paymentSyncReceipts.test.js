import assert from "node:assert/strict";
import test from "node:test";
import paymentRouter from "../routers/libs/payment.routers.js";
import { PaymentModel, PaymentReceiptModel } from "../models/index.js";
import { internalReceiptRecipients } from "../utils/libs/paymentReceipts.js";
import { buildStripeSettlementUpdate } from "../utils/libs/stripeReconciliation.js";

const route = (method, path) => paymentRouter.stack.find(
  (layer) => layer.route?.path === path && layer.route?.methods?.[method]
);

test("Stripe reconciliation and receipt routes require authentication", () => {
  for (const [method, path] of [
    ["post", "/event/:eventId/sync-stripe"],
    ["get", "/event/:eventId/receipts"],
    ["get", "/receipts/:receiptId/pdf"],
    ["post", "/receipts/:receiptId/resend"],
  ]) {
    const layer = route(method, path);
    assert.ok(layer, `${method.toUpperCase()} ${path}`);
    assert.equal(layer.route.stack[0].name, "auth");
  }
});

test("provider money and webhook identifiers use durable schema fields", () => {
  assert.ok(PaymentModel.schema.path("amountCents"));
  assert.ok(PaymentModel.schema.path("stripe.feeCents"));
  assert.ok(PaymentModel.schema.path("stripe.netCents"));
  assert.ok(PaymentModel.schema.path("stripe.webhookEventIds"));
  assert.ok(PaymentReceiptModel.schema.path("receiptNumber").options.unique);
  assert.ok(PaymentReceiptModel.schema.path("payment").options.unique);
});

test("internal receipt recipients are configurable and normalized", () => {
  const prior = process.env.PAYMENT_RECEIPT_INTERNAL_RECIPIENTS;
  process.env.PAYMENT_RECEIPT_INTERNAL_RECIPIENTS = " FINANCE@example.com,ops@example.com ";
  try {
    assert.deepEqual(internalReceiptRecipients(), ["finance@example.com", "ops@example.com"]);
  } finally {
    if (prior == null) delete process.env.PAYMENT_RECEIPT_INTERNAL_RECIPIENTS;
    else process.env.PAYMENT_RECEIPT_INTERNAL_RECIPIENTS = prior;
  }
});

test("Stripe settlement upserts never write the same path in set and setOnInsert", () => {
  const update = buildStripeSettlementUpdate({
    intent: {
      id: "pi_existing",
      amount_received: 32906,
      currency: "usd",
      customer: "cus_existing",
      created: 1_796_000_000,
    },
    eventId: "6ade83a982337e49ab1fad30",
    paymentRequest: { _id: "6ade83a982337e49ab1fad31" },
    fees: { chargeId: "ch_existing", feeCents: 984, netCents: 31922 },
    checkoutSessionId: "cs_existing",
    webhookEventId: "evt_existing",
  });
  const insertPaths = new Set(Object.keys(update.$setOnInsert));
  const conflicting = Object.keys(update.$set).filter((path) => insertPaths.has(path));
  assert.deepEqual(conflicting, []);
  assert.equal(update.$set.amount, 329.06);
  assert.equal(update.$set.amountCents, 32906);
});
