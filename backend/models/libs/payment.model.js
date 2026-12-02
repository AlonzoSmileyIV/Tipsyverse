import mongoose from "mongoose";

const PaymentSchema = new mongoose.Schema(
  {
    event: { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
    paymentRequest: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentRequest" },

    amount: { type: Number, required: true },
    // Integer minor units are authoritative for provider-originated money.
    // `amount` remains for compatibility with existing finance projections.
    amountCents: { type: Number, min: 0 },
    method: {
      type: String,
      enum: ["stripe", "square", "paypal", "venmo", "cashapp", "zelle", "cash", "check", "other"],
      required: true,
    },

    reference: String,
    notes: String,
    receivedAt: Date,
    collectedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },

    status: {
      type: String,
      enum: ["processing", "requires_action", "pending_verification", "recorded", "failed", "voided", "refunded"],
      default: "recorded",
    },
    manualVerification: {
      required: { type: Boolean, default: false },
      checkNumber: { type: String, trim: true, maxlength: 64 },
      submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      submittedAt: Date,
      verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      verifiedAt: Date,
    },
    failureCode: { type: String, trim: true },
    failureMessage: { type: String, trim: true },
    customerAuthorizedAt: Date,
    customerAuthorizedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },

    // Partial refunds remain attached to the original payment so the ledger
    // can retain the gross receipt while balance calculations use its net.
    refundedAmount: { type: Number, min: 0, default: 0 },
    refunds: [
      {
        amount: { type: Number, min: 0, required: true },
        notes: String,
        method: {
          type: String,
          enum: ["credit_card", "square", "paypal", "venmo", "cashapp", "zelle", "cash", "check", "other"],
        },
        refundedAt: { type: Date, default: Date.now },
        refundedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        providerRefundId: String,
        status: {
          type: String,
          enum: ["pending", "succeeded", "failed"],
          default: "succeeded",
        },
        failureReason: String,
      },
    ],
    refundMethod: {
      type: String,
      enum: ["credit_card", "square", "paypal", "venmo", "cashapp", "zelle", "cash", "check", "other"],
    },

    voidReason: String,
    voidedAt: Date,
    voidedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },

    editedAt: Date,
    editedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },

    stripe: {
      paymentIntentId: String,
      checkoutSessionId: String,
      chargeId: String,
      customerId: String,
      refundId: String,
      currency: { type: String, default: "usd", lowercase: true },
      feeCents: { type: Number, min: 0, default: 0 },
      netCents: { type: Number },
      webhookEventIds: [{ type: String }],
    },
  },
  { timestamps: true, optimisticConcurrency: true }
);

PaymentSchema.index({ "stripe.paymentIntentId": 1 }, { unique: true, sparse: true });
PaymentSchema.index({ "stripe.checkoutSessionId": 1 }, { sparse: true });
PaymentSchema.index({ "stripe.chargeId": 1 }, { sparse: true });
PaymentSchema.index({ event: 1, status: 1, receivedAt: -1 });
PaymentSchema.index({ paymentRequest: 1, status: 1 });

export const PaymentModel = mongoose.model("Payment", PaymentSchema);
export default PaymentModel;
