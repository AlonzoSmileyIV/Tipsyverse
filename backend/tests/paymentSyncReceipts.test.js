import assert from "node:assert/strict";
import test from "node:test";
import paymentRouter from "../routers/libs/payment.routers.js";
import { PaymentModel, PaymentReceiptModel } from "../models/index.js";
import { internalReceiptRecipients } from "../utils/libs/paymentReceipts.js";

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
