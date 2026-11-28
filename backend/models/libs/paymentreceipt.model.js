import mongoose from "mongoose";

const DeliverySchema = new mongoose.Schema(
  {
    recipient: { type: String, required: true, lowercase: true, trim: true },
    kind: { type: String, enum: ["customer", "internal"], required: true },
    status: { type: String, enum: ["pending", "sent", "failed"], default: "pending" },
    attempts: { type: Number, default: 0 },
    lastAttemptAt: Date,
    deliveredAt: Date,
    lastError: String,
  },
  { _id: false }
);

const PaymentReceiptSchema = new mongoose.Schema(
  {
    receiptNumber: { type: String, required: true, unique: true },
    event: { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true, index: true },
    payment: { type: mongoose.Schema.Types.ObjectId, ref: "Payment", required: true, unique: true },
    transactionReference: { type: String, required: true },
    amountCents: { type: Number, required: true, min: 1 },
    totalCents: { type: Number, required: true, min: 0 },
    cumulativePaidCents: { type: Number, required: true, min: 0 },
    remainingCents: { type: Number, required: true, min: 0 },
    feeCents: { type: Number, min: 0, default: 0 },
    netCents: Number,
    currency: { type: String, default: "usd", lowercase: true },
    paymentStatus: { type: String, required: true },
    generatedAt: { type: Date, default: Date.now },
    deliveries: { type: [DeliverySchema], default: [] },
  },
  { timestamps: true }
);

PaymentReceiptSchema.index({ event: 1, generatedAt: -1 });
PaymentReceiptSchema.index(
  { payment: 1, "deliveries.recipient": 1 },
  { name: "receipt_delivery_lookup" }
);

export default mongoose.model("PaymentReceipt", PaymentReceiptSchema);
