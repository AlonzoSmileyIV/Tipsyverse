import PDFDocument from "pdfkit";
import {
  EventModel as Event,
  PaymentModel as Payment,
  PaymentReceiptModel as PaymentReceipt,
} from "../../models/index.js";
import sendEmail from "./sendEmail.js";
import { getEventPaymentTotal } from "./eventSummary.js";
import { netRecordedPayments } from "./paymentLedger.js";
import { logActivity } from "./logActivity.js";

const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(2)}`;
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

export const internalReceiptRecipients = () =>
  String(process.env.PAYMENT_RECEIPT_INTERNAL_RECIPIENTS || "admin@tipsyverse.com,alonzo.smiley@tipsyverse.com,zosmiley4@gmail.com")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

const statusLabel = ({ totalCents, paidCents }) =>
  paidCents >= totalCents && totalCents > 0
    ? "Paid in Full"
    : paidCents > 0
      ? "Partially Paid"
      : "Unpaid";

const receiptNumberFor = (payment) =>
  `TV-${new Date(payment.receivedAt || payment.createdAt || Date.now()).toISOString().slice(0, 10).replaceAll("-", "")}-${String(payment._id).slice(-8).toUpperCase()}`;

const receiptHtml = ({ receipt, event, payment, internal }) => {
  const eventUrl = `${String(process.env.ADMIN_PORTAL_URL || process.env.PUBLIC_APP_URL || "").replace(/\/$/, "")}/admin/events/${event._id}/payment`;
  return `
    <p>Thank you for your payment to Tipsyverse.</p>
    <h3>Receipt ${esc(receipt.receiptNumber)}</h3>
    <p><strong>Event ID:</strong> ${esc(event.shortCode || event._id)}</p>
    <p><strong>Customer:</strong> ${esc(event.contact?.fullName || "Customer")}</p>
    <p><strong>Event:</strong> ${esc(event.type || "Event")} — ${esc(new Date(event.startAt).toLocaleDateString("en-US"))}</p>
    <p><strong>Payment date:</strong> ${esc(new Date(payment.receivedAt || payment.createdAt).toLocaleString("en-US"))}</p>
    <p><strong>Payment amount:</strong> ${money(receipt.amountCents)}</p>
    <p><strong>Payment method:</strong> ${esc(payment.method)}</p>
    <p><strong>Transaction reference:</strong> ${esc(receipt.transactionReference)}</p>
    <p><strong>Event total:</strong> ${money(receipt.totalCents)}</p>
    <p><strong>Cumulative paid:</strong> ${money(receipt.cumulativePaidCents)}</p>
    <p><strong>Remaining balance:</strong> ${money(receipt.remainingCents)}</p>
    <p><strong>Status:</strong> ${esc(receipt.paymentStatus)}</p>
    ${internal ? `<p><strong>Stripe fee:</strong> ${money(receipt.feeCents)}<br/><strong>Net revenue:</strong> ${money(receipt.netCents)}</p><p><a href="${esc(eventUrl)}">Open event Payment tab</a></p>` : ""}
    <p>Questions? Contact support@tipsyverse.com.</p>`;
};

export async function generateReceiptPdf(receipt) {
  const populated = receipt.event?.shortCode
    ? receipt
    : await PaymentReceipt.findById(receipt._id).populate("event").populate("payment").lean();
  const doc = new PDFDocument({ margin: 54, size: "LETTER" });
  const chunks = [];
  doc.on("data", (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.fillColor("#7B0323").fontSize(24).text("Tipsyverse Payment Receipt");
  doc.moveDown().fillColor("#222").fontSize(11);
  const rows = [
    ["Receipt", populated.receiptNumber],
    ["Event", populated.event?.shortCode || populated.event?._id],
    ["Customer", populated.event?.contact?.fullName || "Customer"],
    ["Payment date", new Date(populated.payment?.receivedAt || populated.generatedAt).toLocaleString("en-US")],
    ["Payment amount", money(populated.amountCents)],
    ["Method", populated.payment?.method || "stripe"],
    ["Transaction", populated.transactionReference],
    ["Event total", money(populated.totalCents)],
    ["Cumulative paid", money(populated.cumulativePaidCents)],
    ["Remaining", money(populated.remainingCents)],
    ["Status", populated.paymentStatus],
  ];
  rows.forEach(([label, value]) => doc.text(`${label}: ${value ?? "—"}`).moveDown(0.35));
  doc.moveDown().fillColor("#7B0323").text("support@tipsyverse.com");
  doc.end();
  return done;
}

export async function ensurePaymentReceipt(paymentId, { deliver = true, actor } = {}) {
  const payment = await Payment.findById(paymentId).lean();
  if (!payment || payment.status !== "recorded") return null;
  const event = await Event.findById(payment.event).lean();
  if (!event) throw new Error("Receipt event not found.");
  const [paid, total] = await Promise.all([
    netRecordedPayments(event._id),
    Promise.resolve(getEventPaymentTotal(event)),
  ]);
  const totalCents = Math.max(0, Math.round(Number(total || 0) * 100));
  const paidCents = Math.max(0, Math.round(Number(paid || 0) * 100));
  const amountCents = payment.amountCents ?? Math.round(Number(payment.amount) * 100);
  const recipients = [
    ...(event.contact?.email ? [{ recipient: event.contact.email, kind: "customer" }] : []),
    ...internalReceiptRecipients().map((recipient) => ({ recipient, kind: "internal" })),
  ].filter((row, index, all) => all.findIndex((item) => item.recipient.toLowerCase() === row.recipient.toLowerCase()) === index);
  let receipt = await PaymentReceipt.findOneAndUpdate(
    { payment: payment._id },
    {
      $setOnInsert: {
        receiptNumber: receiptNumberFor(payment), event: event._id, payment: payment._id,
        transactionReference: payment.reference || payment.stripe?.chargeId || payment.stripe?.paymentIntentId,
        amountCents, totalCents, cumulativePaidCents: paidCents,
        remainingCents: Math.max(0, totalCents - paidCents),
        feeCents: payment.stripe?.feeCents || 0,
        netCents: payment.stripe?.netCents ?? amountCents - (payment.stripe?.feeCents || 0),
        currency: payment.stripe?.currency || "usd",
        paymentStatus: statusLabel({ totalCents, paidCents }), deliveries: recipients,
      },
    },
    { upsert: true, new: true }
  );
  if (!deliver) return receipt;
  for (const delivery of receipt.deliveries) {
    if (delivery.status === "sent") continue;
    const internal = delivery.kind === "internal";
    const result = await sendEmail({
      to: delivery.recipient,
      subject: `Tipsyverse receipt ${receipt.receiptNumber}`,
      title: "Payment Receipt",
      html: receiptHtml({ receipt, event, payment, internal }),
    });
    delivery.attempts += 1;
    delivery.lastAttemptAt = new Date();
    delivery.status = result.success ? "sent" : "failed";
    delivery.deliveredAt = result.success ? new Date() : undefined;
    delivery.lastError = result.success ? "" : result.message;
    await logActivity({
      action: "other", target: { model: "Event", id: event._id }, actor,
      summary: result.success ? "Receipt email delivered" : "Receipt email failed",
      meta: { receiptNumber: receipt.receiptNumber, transactionReference: receipt.transactionReference, recipient: delivery.recipient },
    }, { failSilently: true });
  }
  await receipt.save();
  await logActivity({
    action: "create", target: { model: "Event", id: event._id }, actor,
    summary: "Receipt generated",
    meta: { receiptNumber: receipt.receiptNumber, transactionReference: receipt.transactionReference },
  }, { failSilently: true });
  return receipt;
}
