import { Router } from "express";
import { paymentCtrl } from "../../controllers/index.js";
import { auth, dedupeSuccessfulRequests } from "../../middleware/index.js";

const paymentRouter = Router();
const paymentDedupe = dedupeSuccessfulRequests({ ttlMs: 45 * 1000 });

// CREATE
paymentRouter.post("/", auth, paymentDedupe, paymentCtrl.createPayment);
paymentRouter.post(
  "/stripe/payment-intent",
  auth,
  paymentDedupe,
  paymentCtrl.createStripePaymentIntent
);
paymentRouter.post(
  "/stripe/saved-method",
  auth,
  paymentDedupe,
  paymentCtrl.chargeSavedPaymentMethod
);

// READ
paymentRouter.get("/", auth, paymentCtrl.viewPayments);
paymentRouter.get("/event/:eventId", auth, paymentCtrl.viewPaymentsByEvent);
paymentRouter.get("/request/:paymentRequestId", auth, paymentCtrl.viewPaymentsByPaymentRequest);
paymentRouter.get("/event/:eventId/receipts", auth, paymentCtrl.viewReceiptsByEvent);
paymentRouter.get("/receipts/:receiptId/pdf", auth, paymentCtrl.downloadReceipt);
paymentRouter.post("/event/:eventId/sync-stripe", auth, paymentDedupe, paymentCtrl.syncEventWithStripe);
paymentRouter.post("/receipts/:receiptId/resend", auth, paymentDedupe, paymentCtrl.resendReceipt);
paymentRouter.get("/:id", auth, paymentCtrl.viewPaymentById);

// UPDATE
paymentRouter.patch("/:id", auth, paymentCtrl.updatePayment);
paymentRouter.post("/:id/verify-manual", auth, paymentDedupe, paymentCtrl.verifyManualPayment);
paymentRouter.patch("/:id/void", auth, paymentCtrl.voidPayment);
paymentRouter.patch("/:id/refund", auth, paymentCtrl.refundPayment);

// DELETE
paymentRouter.delete("/:id", auth, paymentCtrl.deletePayment);

export default paymentRouter;
